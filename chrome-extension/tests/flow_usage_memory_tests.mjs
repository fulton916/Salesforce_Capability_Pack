// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for what "Where is it used?" keeps for the life of the page, the cost line, the low-calls warning and the
// plain words for REQUEST_LIMIT_EXCEEDED (issue #313). Called from run_tests.mjs with its shared `test` function. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  MemoryApi, keepableFailure, readLimits, limitsOf, isLow, LOW_CALLS, costLine, lowCallsText, keptLine, LIMIT_BANNER, CONNECT_LIMIT_TEXT, isLimitError,
} from "../tools/flow-usage/flow-usage-memory.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");

const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });

/** A MemoryApi over a fake network. `answers[path]` is a body, or {status, body}, or a function of the call number. */
function fakeOrg(answers = {}) {
  const log = [];
  const fetchImpl = async (url) => {
    await new Promise((r) => setTimeout(r, 1));
    const p = url.replace("https://test.example.com", "");
    log.push(p);
    const a = typeof answers[p] === "function" ? answers[p](log.filter((x) => x === p).length) : answers[p];
    if (a === undefined) return jsonRes(404, [{ message: "no such thing", errorCode: "NOT_FOUND" }]);
    if (a && a.status) return jsonRes(a.status, a.body);
    return jsonRes(200, a);
  };
  const api = new MemoryApi({ apiHost: "test.example.com", sessionId: "sid", fetchImpl });
  return { api, log };
}
const fail = (status, message, errorCode) => ({ status, body: [{ message, errorCode }] });
const thrown = async (p) => { try { await p; } catch (e) { return e; } return null; };

export async function run(test) {
  await test("memory: a second read of the same address makes no call and is counted as from memory", async () => {
    const { api, log } = fakeOrg({ "/a": { n: 1 } });
    assert.deepEqual(await api.get("/a"), { n: 1 });
    assert.equal(api.calls, 1);
    assert.deepEqual(await api.get("/a"), { n: 1 });
    assert.equal(api.calls, 1, "memory does not add to calls");
    assert.equal(api.hits, 1);
    assert.equal(log.length, 1);
    await api.get("/b").catch(() => {});
    assert.equal(api.calls, 2, "another address is a real call");
    assert.ok(api.firstReadAt instanceof Date);
  });

  await test("memory: two reads of the same address at the same time share one call", async () => {
    const { api, log } = fakeOrg({ "/a": { n: 1 } });
    const [x, y] = await Promise.all([api.get("/a"), api.get("/a")]);
    assert.deepEqual(x, { n: 1 });
    assert.deepEqual(y, { n: 1 });
    assert.equal(log.length, 1);
    assert.equal(api.calls, 1);
    assert.equal(api.hits, 1);
  });

  await test("memory: each reader gets its own copy, so changing an answer does not change what is kept", async () => {
    const { api } = fakeOrg({ "/a": { list: [1] } });
    const first = await api.get("/a");
    first.list.push(2);
    assert.deepEqual(await api.get("/a"), { list: [1] });
  });

  await test("memory: query, describe and describeGlobal go through the memory (a second search reuses them)", async () => {
    const v = "67.0";
    const { api, log } = fakeOrg({
      [`/services/data/v${v}/query/?q=${encodeURIComponent("SELECT Id FROM ListView")}`]: { done: true, totalSize: 1, records: [{ Id: "1" }] },
      [`/services/data/v${v}/sobjects/Account/describe/`]: { fields: [] },
      [`/services/data/v${v}/sobjects/`]: { sobjects: [] },
    });
    for (let i = 0; i < 2; i++) {
      assert.equal((await api.query("SELECT Id FROM ListView")).records.length, 1);
      await api.describe("Account");
      await api.describeGlobal();
    }
    assert.equal(log.length, 3);
    assert.equal(api.calls, 3);
    api.forget();
    await api.describe("Account");
    assert.equal(log.length, 4, "after forget, the describe is read again");
  });

  await test("memory: failures that will not change are kept and thrown again with no call", async () => {
    const answers = {
      "/invalid": fail(400, "not supported in describeSoqlListViews", "INVALID_TYPE"),
      "/forbidden": fail(403, "You do not have access", "INSUFFICIENT_ACCESS"),
      "/missing": fail(404, "Not found", "NOT_FOUND"),
      "/layout": fail(500, "Cannot retrieve layout from object", "UNKNOWN_EXCEPTION"),
    };
    const { api, log } = fakeOrg(answers);
    for (const p of Object.keys(answers)) {
      const e1 = await thrown(api.get(p));
      const e2 = await thrown(api.get(p));
      assert.ok(e1 && e2, p);
      assert.equal(e2.status, e1.status);
      assert.equal(e2.message, e1.message);
      assert.equal(e2.errorCode, e1.errorCode);
    }
    assert.equal(log.length, 4, "one real call each");
    assert.equal(api.calls, 4);
    assert.equal(api.hits, 4);
  });

  await test("memory: 401, REQUEST_LIMIT_EXCEEDED, other 400s and 5xx, and network errors are never kept", async () => {
    const answers = {
      "/expired": fail(401, "Session expired or invalid", "INVALID_SESSION_ID"),
      "/limit403": fail(403, "TotalRequests Limit exceeded.", "REQUEST_LIMIT_EXCEEDED"),
      "/limit": fail(500, "TotalRequests Limit exceeded.", "REQUEST_LIMIT_EXCEEDED"),
      "/bad": fail(400, "malformed", "MALFORMED_QUERY"),
      "/other500": fail(500, "Something else broke", "UNKNOWN_EXCEPTION"),
      "/unavail": fail(503, "Server unavailable", "SERVER_UNAVAILABLE"),
    };
    const { api, log } = fakeOrg(answers);
    for (const p of Object.keys(answers)) {
      assert.ok(await thrown(api.get(p)), p);
      assert.ok(await thrown(api.get(p)), p);
    }
    assert.equal(log.length, 12, "every one asked Salesforce twice");
    assert.equal(api.hits, 0);
    assert.equal(api.memory.size, 0, "nothing was kept");
    assert.equal(api.limitHits, 4, "the limit answers were noticed (2 addresses, twice)");
    assert.match(api.limitRaw, /Limit exceeded/);
    // a network error (no answer at all) is not kept either
    let n = 0;
    const flaky = new MemoryApi({ apiHost: "x.example.com", sessionId: "s", fetchImpl: async () => { if (++n === 1) throw new TypeError("Failed to fetch"); return jsonRes(200, { ok: 1 }); } });
    assert.ok(await thrown(flaky.get("/a")));
    assert.deepEqual(await flaky.get("/a"), { ok: 1 }, "tried again");
  });

  await test("memory: a failure shared in flight is still not kept when it may not repeat", async () => {
    let n = 0;
    const { api } = fakeOrg({ "/a": () => (++n === 1 ? fail(503, "busy", "SERVER_UNAVAILABLE") : { ok: 1 }) });
    const both = await Promise.all([thrown(api.get("/a")), thrown(api.get("/a"))]);
    assert.ok(both[0] && both[1], "both got the failure of the one call");
    assert.equal(api.calls, 1);
    assert.deepEqual(await api.get("/a"), { ok: 1 });
  });

  await test("memory: Read again empties the memory and starts the first-read time over", async () => {
    const { api, log } = fakeOrg({ "/a": { n: 1 } });
    await api.get("/a");
    assert.equal(api.memory.size, 1);
    assert.ok(api.firstReadAt);
    api.forget();
    assert.equal(api.memory.size, 0);
    assert.equal(api.firstReadAt, null);
    await api.get("/a");
    assert.equal(log.length, 2);
  });

  await test("memory: GET /limits is read fresh every time, counted, never kept, and reads no more than the two numbers", async () => {
    const { api, log } = fakeOrg({ "/services/data/v67.0/limits": (n) => ({ DailyApiRequests: { Max: 15000, Remaining: 15000 - n * 100 }, Other: { Max: 1 } }) });
    assert.deepEqual(await readLimits(api), { max: 15000, remaining: 14900 });
    assert.deepEqual(await readLimits(api), { max: 15000, remaining: 14800 });
    assert.equal(api.calls, 2);
    assert.equal(api.memory.size, 0);
    assert.equal(log.length, 2);
    const none = fakeOrg({ "/services/data/v67.0/limits": fail(403, "no access", "INSUFFICIENT_ACCESS") });
    assert.equal(await readLimits(none.api), null, "no error when the limits cannot be read");
    const odd = fakeOrg({ "/services/data/v67.0/limits": { DailyApiRequests: { Max: "x" } } });
    assert.equal(await readLimits(odd.api), null);
    assert.deepEqual(limitsOf({ Max: 15000, Remaining: 1500 }), { max: 15000, remaining: 1500 }, "the demo sample shape");
  });

  await test("memory: which failures are kept (the pure rule)", () => {
    const e = (status, errorCode, message = "x") => ({ status, errorCode, message });
    assert.equal(keepableFailure(e(400, "INVALID_TYPE")), true);
    assert.equal(keepableFailure(e(400, "MALFORMED_QUERY")), false);
    assert.equal(keepableFailure(e(403, "INSUFFICIENT_ACCESS")), true);
    assert.equal(keepableFailure(e(403, "REQUEST_LIMIT_EXCEEDED")), false);
    assert.equal(keepableFailure(e(404, "NOT_FOUND")), true);
    assert.equal(keepableFailure(e(500, "UNKNOWN_EXCEPTION", "Cannot retrieve layout from object")), true);
    assert.equal(keepableFailure(e(500, "UNKNOWN_EXCEPTION", "An unexpected error")), false);
    assert.equal(keepableFailure(e(401, "INVALID_SESSION_ID")), false);
    assert.equal(keepableFailure(e(503, "SERVER_UNAVAILABLE")), false);
    assert.equal(keepableFailure(new TypeError("Failed to fetch")), false);
    assert.equal(keepableFailure(null), false);
    assert.equal(isLimitError(e(403, "REQUEST_LIMIT_EXCEEDED")), true);
    assert.equal(isLimitError(e(403, "OTHER")), false);
  });

  await test("cost line: used calls and the calls the org has left, in plain words; only the count when the limits are unknown", () => {
    assert.equal(costLine({ used: 899, usedAfterLimits: 898, limits: { max: 15000, remaining: 13239 } }),
      "This search used 899 calls to Salesforce. The org has about 12,341 of 15,000 API calls left today.");
    assert.equal(costLine({ used: 1, limits: { max: 15000, remaining: 14000 } }), "This search used 1 call to Salesforce. The org has about 13,999 of 15,000 API calls left today.");
    assert.equal(costLine({ used: 3, usedAfterLimits: 2, limits: null }), "This search used 3 calls to Salesforce.");
    assert.equal(costLine({ used: 0, limits: { max: 15000, remaining: 1500 } }), "This search used 0 calls to Salesforce. The org has about 1,500 of 15,000 API calls left today.");
    assert.match(costLine({ used: 5000, limits: { max: 15000, remaining: 100 } }), /about 0 of 15,000/, "never below zero");
  });

  await test("kept line: when it was first read (local time) and how many of this search's answers came from memory", () => {
    const at = new Date(2026, 11, 17, 14, 5, 9);
    assert.equal(keptLine(at), "Read from Salesforce at 14:05 and kept while this page is open. Press Read again for changes made since.");
    assert.equal(keptLine(at, { fromMemory: 893, answers: 896 }), "Read from Salesforce at 14:05 and kept while this page is open. Press Read again for changes made since. 893 of this search's 896 answers came from memory.");
    assert.match(keptLine(new Date(2026, 0, 1, 9, 3)), /at 09:03/);
  });

  await test("low calls: the warning starts below 2,000 (a named constant) and says the numbers", () => {
    assert.equal(LOW_CALLS, 2000);
    assert.equal(isLow({ max: 15000, remaining: 1999 }), true);
    assert.equal(isLow({ max: 15000, remaining: 2000 }), false);
    assert.equal(isLow(null), false, "unknown limits never block a search");
    assert.equal(lowCallsText({ max: 15000, remaining: 1500 }, 899),
      "The org has 1,500 of 15,000 API calls left today. A search that is not in memory yet can use hundreds of calls (the last one on this page used 899).");
    assert.equal(lowCallsText({ max: 15000, remaining: 1500 }, 0), "The org has 1,500 of 15,000 API calls left today. A search that is not in memory yet can use hundreds of calls.");
  });

  await test("demo: the kept line says it is sample data, not a read from Salesforce", () => {
    const line = keptLine(new Date(2026, 11, 17, 14, 6), { fromMemory: 5, answers: 9, demo: true });
    assert.match(line, /made-up sample data/);
    assert.ok(!/Read from Salesforce at/.test(line));
    assert.match(text("tools", "flow-usage", "flow-usage.js"), /demo: DEMO \}/, "the page passes DEMO");
  });

  await test("low-calls warning: clearing the object closes it, Read again keeps memory until the search goes ahead, one close function", () => {
    const page = text("tools", "flow-usage", "flow-usage.js");
    const css = text("tools", "flow-usage", "flow-usage.css");
    const body = (name) => { const i = page.indexOf(`function ${name}`); return page.slice(i, page.indexOf("\n}\n", i)); };
    assert.match(body("closeLowAsk"), /state\.lowAsk = null;\s*\+\+state\.gate;\s*\$\("#lowWarn"\)\.hidden = true/);
    assert.match(body("clearObject"), /closeLowAsk\(\)/);
    assert.match(page, /\$\("#lowCancel"\)\.addEventListener\("click", closeLowAsk\)/);
    assert.match(page, /const a = state\.lowAsk;\s*closeLowAsk\(\);/, "Search anyway drops the question");
    assert.match(page, /anyway: true, forget: a\.forget/);
    assert.match(page, /isLow\(lim\) && \(forget \|\| !isInMemory\(target\)\)/, "Read again counts as not in memory");
    assert.match(page, /state\.lowAsk = \{ target, limits: lim, begin: b, forget \}/);
    const run = body("search");
    assert.ok(run.indexOf("if (forget) forgetKept()") > run.indexOf("state.lowAsk = {"), "memory is emptied after the warning");
    const again = page.slice(page.indexOf('$("#readAgain").addEventListener'));
    assert.ok(!/forgetKept\(\);\s*\n\s*if \(state\.target\)/.test(again), "no forgetting before search asks");
    assert.match(again, /state\.againBusy/, "a double click does nothing");
    assert.match(css, /#lowWarn \{ white-space: normal; \}/);
  });

  await test("limit words: plain, no raw Salesforce text in the main message", () => {
    assert.equal(LIMIT_BANNER, "Salesforce stopped answering: the org has used its API calls for the last 24 hours. Places read after that show as not checked or could not be read. Try again later.");
    assert.equal(CONNECT_LIMIT_TEXT, "The org has used its API calls for the last 24 hours, so this page cannot read it now. Try again later.");
    assert.ok(!/REQUEST_LIMIT_EXCEEDED/.test(LIMIT_BANNER + CONNECT_LIMIT_TEXT));
  });

  await test("page: uses the memory api, asks the limits once per search, warns inline (no dialog), never keeps a limited search, says the limit plainly", () => {
    const page = text("tools", "flow-usage", "flow-usage.js");
    const html = text("tools", "flow-usage", "flow-usage.html");
    const mem = text("tools", "flow-usage", "flow-usage-memory.js");
    assert.match(page, /state\.api = new MemoryApi\(session\)/);
    for (const id of ["lowWarn", "lowWarnText", "lowGo", "lowCancel", "costBox", "limitBanner", "cost", "kept", "readAgain"]) assert.ok(html.includes(`id="${id}"`), id);
    assert.match(html, /Search anyway/);
    assert.match(html, />Read again</);
    assert.ok(!/\b(alert|confirm|prompt)\(/.test(page), "no dialogs");
    assert.ok(!/innerHTML|insertAdjacentHTML/.test(page + mem));
    assert.ok(!/localStorage|sessionStorage|chrome\.storage|indexedDB/.test(page + mem), "memory only");
    assert.match(page, /!anyway && isLow\(lim\) && \(forget \|\| !isInMemory\(target\)\)/);
    assert.match(page, /begin: a\.begin, anyway: true/, "Search anyway runs the search, it does not ask again");
    assert.match(page, /limited = \(state\.api\?\.limitHits \?\? 0\) !== limit0/);
    assert.match(page, /isLimitError\(e\) \? CONNECT_LIMIT_TEXT/);
    assert.match(page, /\$\("#readAgain"\)\.addEventListener/);
    assert.match(page, /again\.disabled = state\.running/, "Read again waits while a search runs");
    // Read again empties every cache the page holds
    const forget = page.slice(page.indexOf("function forgetKept"), page.indexOf('$("#readAgain").addEventListener'));
    for (const part of ["state.api?.forget()", "readersCache.clear()", "placesCache.clear()", "state.cache.clear()", "state.scans.clear()", "state.describes.clear()", "state.defs = null", "state.readCalls = 0"]) assert.ok(forget.includes(part), part);
    // GET only
    assert.ok(!/method:|POST|PATCH|DELETE|PUT/.test(mem.replace(/\/\/.*$/gm, "")), "read-only");
  });

  await test("sample: demo mode looks normal by default; ?demo=1&lowcalls=1 shows the warning", () => {
    const s = JSON.parse(text("samples", "flow_usage.json"));
    assert.deepEqual(limitsOf(s.limits), { max: 15000, remaining: 12340 });
    assert.equal(isLow(limitsOf(s.limits)), false);
    assert.equal(isLow(limitsOf({ ...s.limits, Remaining: 1500 })), true);
    const page = text("tools", "flow-usage", "flow-usage.js");
    assert.match(page, /const DEMO_LOW_CALLS = DEMO && params\.has\("lowcalls"\)/, "lowcalls counts only in demo mode");
    assert.match(page, /if \(DEMO\) \{\s*const lim = \(await sample\(\)\)\.limits;\s*return limitsOf\(DEMO_LOW_CALLS \?/, "only the demo branch of limits() reads it");
    assert.equal((page.match(/DEMO_LOW_CALLS/g) || []).length, 2, "used nowhere else");
  });
}

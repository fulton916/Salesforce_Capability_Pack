// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the reads of shared/org-write.js: a read that is not complete (a page that says "not done" and has no next address, no list of
// records, an empty answer, a total larger or smaller than the rows, a repeated or invalid next address, too many pages, an assignment that belongs
// to nobody) must never be taken as the whole answer: nothing is planned and nothing is sent. Tried at the preview and again right before sending.
// Also the strict form of the Einstein Activity Capture page's own read (shared/eac-read.js). Synthetic data only.
import assert from "node:assert/strict";

import { ALLOW_KEY, useDevStorage } from "../shared/menu-settings.js";
import { planCreate, planUpdate, savePlan } from "../shared/org-write.js";
import { queryPaged, readEacRaw, readEacAccessUserIds } from "../shared/eac-read.js";
import { fakeId, createFakeOrg } from "../dev/fake-org.js";
import { createEacOrg } from "../tools/eac/eac-demo-org.js";
import { ADD_ACTION } from "../tools/eac/eac-add-logic.js";

function withSwitch(on = true) {
  const data = { [ALLOW_KEY]: on };
  useDevStorage({ async get(k) { const keys = Array.isArray(k) ? k : [k]; return Object.fromEntries(keys.filter((x) => x in data).map((x) => [x, data[x]])); }, async set(o) { Object.assign(data, o); } });
}
const U = (n) => fakeId("005", n), CONF = fakeId("063", 1), CONF2 = fakeId("063", 2);
const person = (n) => ({ Id: U(n), Name: `Person ${n}`, Username: `person${n}@example.test`, IsActive: true, ProfileId: fakeId("00e", 900 + n) });
const rec = (n, config = CONF) => ({ AssignedId: U(n), ConfigurationId: config });
const add = (list) => ({ object: "UserEmailCalendarSync", action: ADD_ACTION, records: list });
const typed = (n) => ({ count: String(n), orgName: "" });
const code = async (p) => { try { await p; } catch (e) { return e.code; } return null; };
const json = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });

/** The org's api with one change: `change(kind, n, body, url)` is called for each answer to a read of `kind` ("assignments", "users", "organization",
 *  "next" for a following page), n counting the reads of that kind from 1. It returns the body to use, or undefined to keep it. */
function tampered(org, change) {
  const count = { assignments: 0, users: 0, organization: 0 };
  const { base, sessionId, apiVersion } = org.api;
  return {
    base, sessionId, apiVersion,
    fetch: async (url, init) => {
      const res = await org.api.fetch(url, init);
      const u = new URL(url), q = u.searchParams.get("q") || "";
      const kind = /\/query\/01g/.test(u.pathname) ? "next" : /FROM UserEmailCalendarSync/.test(q) ? "assignments" : /FROM User /.test(q) ? "users" : /FROM Organization/.test(q) ? "organization" : null;
      if (!kind) return res;
      const n = kind === "next" ? 0 : ++count[kind];
      const out = change(kind, n, JSON.parse(await res.text()), url);
      return out === undefined ? res : out instanceof Error ? Promise.reject(out) : typeof out === "object" && "ok" in out ? out : json(200, out);
    },
  };
}
const without = (o, key) => { const c = { ...o }; delete c[key]; return c; };

// every form of an answer that is not the whole answer, as a change of one full page
const BAD_PAGES = {
  "not done and no next address": (b) => ({ ...without(b, "nextRecordsUrl"), done: false }),
  "no list of records": (b) => without(b, "records"),
  "an empty answer": () => ({}),
  "no body at all": () => null,
  "a list instead of an object": () => [],
  "records that is not a list": (b) => ({ ...b, records: { 0: b.records[0], length: 1 } }),
  "records as text": (b) => ({ ...b, records: "none" }),
  "a record that is null": (b) => ({ ...b, records: [null, ...b.records.slice(1)] }),
  "a record that is a list": (b) => ({ ...b, records: [[], ...b.records.slice(1)] }),
  "done missing": (b) => without(b, "done"),
  "done as text": (b) => ({ ...b, done: "true" }),
  "done as a number": (b) => ({ ...b, done: 1 }),
  "done null": (b) => ({ ...b, done: null }),
  "a total larger than the rows": (b) => ({ ...b, totalSize: b.records.length + 1 }),
  "a total smaller than the rows": (b) => ({ ...b, totalSize: Math.max(0, b.records.length - 1) }),
  "a total as text": (b) => ({ ...b, totalSize: String(b.records.length) }),
  "a total of minus one": (b) => ({ ...b, totalSize: -1 }),
  "a fraction as total": (b) => ({ ...b, totalSize: b.records.length + 0.5 }),
};

const rowsOrg = (over = {}) => createEacOrg({ sandbox: true, users: [person(1), person(2), person(3)], assignments: [{ AssignedId: U(2), ConfigurationId: CONF2 }], ...over });

export async function run(test) {
  console.log("org write: reads must be complete");

  for (const kind of ["assignments", "users", "organization"]) {
    for (const [what, make] of Object.entries(BAD_PAGES)) {
      await test(`read at the preview (${kind}): ${what} means nothing is planned`, async () => {
        withSwitch(true);
        const org = rowsOrg();
        const api = tampered(org, (k, n, body) => (k === kind && n === 1 ? make(body) : undefined));
        const c = await code(planCreate(api, add([rec(1), rec(2)])));
        // a read that is not whole is "could not be read" (or, for the org itself, "could not tell which org this is"): never a plan, never a crash
        assert.ok(c === "NO_READ" || c === "NO_IDENTITY", `${kind} / ${what}: ${c}`);
        assert.equal(org.sends().length, 0);
      });
    }
  }

  // the same pages hit the second read: right before sending
  for (const kind of ["assignments", "users"]) {
    for (const [what, make] of Object.entries(BAD_PAGES)) {
      await test(`read right before sending (${kind}): ${what} means nothing is sent`, async () => {
        withSwitch(true);
        const org = rowsOrg();
        const api = tampered(org, (k, n, body) => (k === kind && n === 2 ? make(body) : undefined));
        const plan = await planCreate(api, add([rec(1), rec(3)]));
        assert.equal(plan.counts.toSave, 2);
        const res = await savePlan(plan, typed(2));
        assert.match(res.stopped, /could not be read again before saving/, `${kind} / ${what}`);
        assert.equal(org.sends().length, 0);
        assert.deepEqual(res.rows.map((r) => r.status), ["notsent", "notsent"]);
        assert.equal(org.assignments.length, 1, "nobody was added");
      });
    }
  }

  // pages
  const manyAssigned = Array.from({ length: 7 }, (_, i) => ({ AssignedId: U(100 + i), ConfigurationId: CONF2 }));
  const paged = (over = {}) => createEacOrg({ sandbox: true, users: [person(1), person(2)], assignments: manyAssigned, pageSize: 2, ...over });
  const PAGE_CASES = {
    "the same next address twice": (k, n, b, url) => (k === "next" && /-4$/.test(url) ? { ...b, nextRecordsUrl: url.replace(/^https:\/\/[^/]+/, "") } : undefined),
    "a next address of another host": (k, n, b) => (k === "assignments" ? { ...b, nextRecordsUrl: "https://evil.example/services/data/v62.0/query/01g1-2" } : undefined),
    "a next address that is not a query address": (k, n, b) => (k === "assignments" ? { ...b, nextRecordsUrl: "/services/data/v62.0/sobjects/User/describe/" } : undefined),
    "a next address that is a number": (k, n, b) => (k === "assignments" ? { ...b, nextRecordsUrl: 7 } : undefined),
    "a next address that is empty": (k, n, b) => (k === "assignments" ? { ...b, nextRecordsUrl: "" } : undefined),
    "a later page that is empty": (k, n, b) => (k === "next" ? {} : undefined),
    "a later page without records": (k, n, b) => (k === "next" ? without(b, "records") : undefined),
    "a later page that says not done and has no next address": (k, n, b) => (k === "next" ? without({ ...b, done: false }, "nextRecordsUrl") : undefined),
    "a later page whose total is another": (k, n, b) => (k === "next" ? { ...b, totalSize: b.totalSize + 1 } : undefined),
    "a read that fails on the second page": (k) => (k === "next" ? new TypeError("down") : undefined),
    "an answer that is an error on the second page": (k) => (k === "next" ? { ok: false, status: 503, text: async () => "down" } : undefined),
  };
  for (const [what, change] of Object.entries(PAGE_CASES)) {
    await test(`pages: ${what} means nothing is planned and nothing is sent`, async () => {
      withSwitch(true);
      const org = paged();
      const api = tampered(org, change);
      assert.equal(await code(planCreate(api, add([rec(1), rec(2)]))), "NO_READ", what);
      assert.equal(org.sends().length, 0);
    });
  }

  await test("pages: more than the allowed number of pages is an error, a number within it is fine", async () => {
    withSwitch(true);
    const lots = Array.from({ length: 120 }, (_, i) => ({ AssignedId: U(1000 + i), ConfigurationId: CONF2 }));
    const tooMany = createEacOrg({ sandbox: true, users: [person(1)], assignments: lots, pageSize: 2 }); // 60 pages
    assert.equal(await code(planCreate(tooMany.api, add([rec(1)]))), "NO_READ");
    const fine = createEacOrg({ sandbox: true, users: [person(1)], assignments: lots.slice(0, 80), pageSize: 2 }); // 40 pages
    const plan = await planCreate(fine.api, add([rec(1)]));
    assert.equal(plan.counts.toSave, 1);
  });

  await test("pages: a complete read in pages with a right total is read whole", async () => {
    withSwitch(true);
    const org = paged();
    const plan = await planCreate(org.api, add([rec(1), rec(2)]));
    assert.equal(plan.counts.toSave, 2);
  });

  await test("pages: a total that is missing or null is allowed (only a number is compared)", async () => {
    withSwitch(true);
    for (const make of [(b) => without(b, "totalSize"), (b) => ({ ...b, totalSize: null })]) {
      const org = paged();
      const api = tampered(org, (k, n, b) => (k === "assignments" || k === "next" ? make(b) : undefined));
      assert.equal((await planCreate(api, add([rec(1)]))).counts.toSave, 1);
    }
  });

  // an assignment that belongs to nobody known
  const odd = {
    "no user (null)": { Id: fakeId("0fm", 1), AssignedId: null, ConfigurationId: CONF },
    "no user (missing)": { Id: fakeId("0fm", 1), ConfigurationId: CONF },
    "a user that is a number": { Id: fakeId("0fm", 1), AssignedId: 5, ConfigurationId: CONF },
    "an empty user": { Id: fakeId("0fm", 1), AssignedId: "", ConfigurationId: CONF },
    "no configuration (null)": { Id: fakeId("0fm", 1), AssignedId: U(9), ConfigurationId: null },
    "no configuration (missing)": { Id: fakeId("0fm", 1), AssignedId: U(9) },
    "a configuration that is a number": { Id: fakeId("0fm", 1), AssignedId: U(9), ConfigurationId: 7 },
    "an empty configuration": { Id: fakeId("0fm", 1), AssignedId: U(9), ConfigurationId: "" },
  };
  for (const [what, row] of Object.entries(odd)) {
    await test(`assignments: a row with ${what} makes the read unusable (nobody can be judged as in no configuration)`, async () => {
      withSwitch(true);
      const org = rowsOrg();
      const api = tampered(org, (k, n, body) => (k === "assignments" && n === 1 ? { ...body, totalSize: body.records.length + 1, records: [...body.records, row] } : undefined));
      assert.equal(await code(planCreate(api, add([rec(1)]))), "NO_READ", what);
      assert.equal(org.sends().length, 0);
    });
    await test(`assignments: a row with ${what} that shows up right before sending stops the save`, async () => {
      withSwitch(true);
      const org = rowsOrg();
      const api = tampered(org, (k, n, body) => (k === "assignments" && n === 2 ? { ...body, totalSize: body.records.length + 1, records: [...body.records, row] } : undefined));
      const plan = await planCreate(api, add([rec(1)]));
      const res = await savePlan(plan, typed(1));
      assert.match(res.stopped, /could not be read again before saving/);
      assert.equal(org.sends().length, 0);
    });
  }

  await test("a sound answer in the usual shape still plans and saves (nothing got stricter than it has to be)", async () => {
    withSwitch(true);
    const org = rowsOrg();
    const plan = await planCreate(org.api, add([rec(1), rec(2), rec(3)]));
    assert.deepEqual(plan.rows.map((r) => r.code), [null, "otherConfig", null]);
    const res = await savePlan(plan, typed(2));
    assert.equal(res.summary.saved, 2);
  });

  // the other tools that save use the same query: every one of them fails with a true sentence, never a crash
  const fakeUpdate = (org) => ({ object: "Account", changes: [{ id: [...org.records.keys()][0], values: { Phone: "555" } }] });
  const tamperFake = (org, change) => {
    const { base, sessionId, apiVersion } = org.api;
    let n = 0;
    return { base, sessionId, apiVersion, fetch: async (url, init) => {
      const res = await org.api.fetch(url, init);
      const q = new URL(url).searchParams.get("q");
      if (!q) return res;
      const out = change(++n, q, JSON.parse(await res.text()));
      return out === undefined ? res : json(200, out);
    } };
  };
  for (const [what, make] of Object.entries({ "not done, no next address": (b) => ({ ...without(b, "nextRecordsUrl"), done: false }), "no list of records": (b) => without(b, "records"), "a total larger than the rows": (b) => ({ ...b, totalSize: b.records.length + 1 }), "an empty answer": () => ({}) })) {
    await test(`other tools: an update read with ${what} gives a plain sentence at the preview, never a crash`, async () => {
      withSwitch(true);
      for (const hit of [1, 2, 3, 4]) { // who is signed in (2 reads), the org, the records, the edit access: each one in turn
        const org = createFakeOrg({ records: [{ Name: "ZZ One", Phone: "1" }] });
        const api = tamperFake(org, (n, q, b) => (n === hit ? make(b) : undefined));
        let error = null, plan = null;
        try { plan = await planUpdate(api, fakeUpdate(org)); } catch (e) { error = e; }
        if (error) { assert.ok(typeof error.code === "string" && typeof error.plain === "string" && error.plain.length > 10, `read ${hit}: ${error && error.stack}`); }
        else assert.ok(plan, "a plan only when the read that failed was not needed to decide");
        assert.equal(org.sends().length, 0);
      }
    });
    await test(`other tools: an update read again right before saving with ${what} stops the save and says so`, async () => {
      withSwitch(true);
      const org = createFakeOrg({ records: [{ Name: "ZZ One", Phone: "1" }] });
      let reads = 0;
      const api = tamperFake(org, (n, q, b) => (/FROM Account/.test(q) && ++reads === 2 ? make(b) : undefined));
      const plan = await planUpdate(api, fakeUpdate(org));
      const res = await savePlan(plan, { count: String(plan.confirm.count) });
      assert.match(res.stopped, /could not be read again before saving/);
      assert.equal(org.sends().length, 0);
    });
  }

  // the Einstein Activity Capture page's own read
  const fakeGet = (pages) => ({ apiVersion: "62.0", get: async (p) => { const r = pages.shift(); if (r instanceof Error) throw r; return r; } });
  await test("page read: strict reading refuses every partial answer; the plain one keeps its old behaviour", async () => {
    const rows = [{ Id: "a" }, { Id: "b" }];
    const whole = { totalSize: 2, done: true, records: rows };
    assert.equal((await queryPaged(fakeGet([whole]), "SELECT Id FROM X", () => {}, { strict: true })).length, 2);
    const bad = [{ totalSize: 3, done: true, records: rows }, { done: false, records: rows }, { ...whole, done: undefined }, {}, { done: true }, { ...whole, records: [null] },
      { totalSize: 2, done: false, nextRecordsUrl: "https://evil.example/x", records: rows }, { totalSize: 2, done: false, nextRecordsUrl: 5, records: rows }];
    for (const b of bad) {
      await assert.rejects(queryPaged(fakeGet([b]), "SELECT Id FROM X", () => {}, { strict: true }), /incomplete/i, JSON.stringify(b));
    }
    // the same next address twice, and a later page that is not whole
    const next = "/services/data/v62.0/query/01gAAA-1";
    await assert.rejects(queryPaged(fakeGet([{ totalSize: 3, done: false, nextRecordsUrl: next, records: [{ Id: "a" }] }, { totalSize: 3, done: false, nextRecordsUrl: next, records: [{ Id: "b" }] }, { totalSize: 3, done: true, records: [{ Id: "c" }] }]), "SELECT Id FROM X", () => {}, { strict: true }), /incomplete/i);
    await assert.rejects(queryPaged(fakeGet([{ totalSize: 2, done: false, nextRecordsUrl: next, records: [{ Id: "a" }] }, { done: true }]), "SELECT Id FROM X", () => {}, { strict: true }), /incomplete/i);
    // not strict: as before (the pages of this tool are not all of the same shape in every org)
    assert.equal((await queryPaged(fakeGet([{ totalSize: 3, done: true, records: rows }]), "SELECT Id FROM X")).length, 2);
  });

  await test("page read: with strict on, a partial answer to the assignments is a part that could not be read, never an empty or short list", async () => {
    const full = (soql) => { const records = soql.includes("UserEmailCalendarSync") ? [{ Id: "x", AssignedId: U(1), ConfigurationId: CONF }] : []; return { totalSize: records.length, done: true, records }; };
    const api = (cut) => ({ apiVersion: "62.0", describeGlobal: async () => ({ sobjects: [] }), query: async () => ({ records: [] }), get: async (p) => { const soql = decodeURIComponent(new URL(p, "https://x.example").searchParams.get("q") || ""); const b = full(soql); return soql.includes("UserEmailCalendarSync") && cut ? { ...b, totalSize: 5 } : b; } });
    const good = await readEacRaw(api(false), { strict: true });
    assert.equal(good.partial, "");
    assert.equal(good.assignments.length, 1);
    await assert.rejects(readEacRaw(api(true), { strict: true }), /incomplete/i); // no assignments, no "who is in no configuration": the whole read is an error
    const lenient = await readEacRaw(api(true)); // the other pages keep the old reading
    assert.equal(lenient.partial, "");
    // only the connection statuses cut: the lists are drawn, with the note that part could not be read
    const statusCut = { ...api(false), get: async (p) => { const soql = decodeURIComponent(new URL(p, "https://x.example").searchParams.get("q") || ""); const b = full(soql); return soql.includes("ActivityUsrConnectionStatus") ? { ...b, totalSize: 5 } : b; } };
    const part = await readEacRaw(statusCut, { strict: true });
    assert.match(part.partial, /could not be read/);
    assert.ok(part.warnings.some((w) => /connection status/.test(w)));
    const access = await readEacAccessUserIds({ apiVersion: "62.0", get: async () => ({ totalSize: 2, done: true, records: [{ AssigneeId: U(1) }] }) }, { strict: true });
    assert.equal(access.ids, null, "an access list that is short is not used");
  });
}

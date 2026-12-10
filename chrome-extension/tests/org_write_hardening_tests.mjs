// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the holes an independent test found in shared/org-write.js: the caller's input read more than once, a plan
// that kept using the caller's connection, no last check on the request, an unreadable org treated as production, dates Salesforce
// cannot store, and the panel's switch and hint. Each test names the hole it closes. Synthetic data only.
import assert from "node:assert/strict";

import * as MS from "../shared/menu-settings.js";
import * as W from "../shared/org-write.js";
import { createFakeOrg, fakeDescribe } from "../dev/fake-org.js";

const { ALLOW_KEY, useDevStorage } = MS;
const watchAllowChanges = (...a) => MS.watchAllowChanges(...a);
const { planUpdate, planCreate, savePlan, checkConfirmation } = W;
const BASE = "https://fake.my.salesforce.com";
function withSwitch(on = true) {
  const data = { [ALLOW_KEY]: on };
  const st = { data, async get(k) { return k in data ? { [k]: data[k] } : {}; }, async set(o) { Object.assign(data, o); } };
  useDevStorage(st);
  return st;
}
const accounts = (n) => Array.from({ length: n }, (_, i) => ({ Name: `ZZ Write ${i + 1}`, Phone: `100${i}` }));
const idsOf = (org) => [...org.records.keys()];
const code = async (p) => { try { await p; } catch (e) { return e.code; } return null; };
const body = (l) => JSON.parse(l.body);
const sentIds = (org) => org.sends().flatMap((l) => body(l).records.map((r) => r.id));

export async function run(test) {
  console.log("org write: holes found by an independent test");

  // ---------- 1. the caller's input is copied once ----------
  await test("input: a getter on id that answers A first and B later never gets B saved (the id is read once)", async () => {
    withSwitch(true);
    for (let flipAfter = 1; flipAfter <= 40; flipAfter++) {
      const org = createFakeOrg({ records: accounts(2) });
      const [a, b] = idsOf(org);
      let reads = 0;
      const change = { get id() { return ++reads <= flipAfter ? a : b; }, values: { Phone: "555" } };
      let plan = null;
      try { plan = await planUpdate(org.api, { object: "Account", changes: [change] }); } catch { /* refused is fine */ }
      if (plan) await savePlan(plan, { count: String(plan.confirm.count) });
      assert.ok(sentIds(org).every((id) => id === a), `flip after ${flipAfter} reads sent ${sentIds(org)}`);
      assert.ok(reads <= 1, `the id was read ${reads} times`);
      assert.ok(!org.records.get(b).Phone || org.records.get(b).Phone !== "555");
    }
  });

  await test("input: a getter (accessor) property is refused, not called twice", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(1) });
    const [a] = idsOf(org);
    let calls = 0;
    const values = { get Phone() { calls++; return "555"; } };
    assert.equal(await code(planUpdate(org.api, { object: "Account", changes: [{ id: a, values }] })), "BAD_DATA");
    assert.equal(calls, 0);
    assert.equal(org.log.length, 0, "nothing was asked of the org");
  });

  await test("input: a Proxy whose ownKeys changes cannot put an unchecked field in the request (the keys are read once)", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(1) });
    const [a] = idsOf(org);
    let ownKeysCalls = 0;
    const values = new Proxy({ Phone: "555", CreatedDate: "2020-01-01T00:00:00Z" }, { ownKeys(t) { ownKeysCalls++; return ownKeysCalls === 1 ? ["Phone"] : ["Phone", "CreatedDate"]; } });
    const plan = await planUpdate(org.api, { object: "Account", changes: [{ id: a, values }] });
    await savePlan(plan, { count: "1" });
    assert.deepEqual(Object.keys(body(org.sends()[0]).records[0]).sort(), ["Phone", "attributes", "id"]);
    assert.equal(ownKeysCalls, 1);
  });

  await test("input: a Proxy array whose length changes cannot get past the 2,000 limit (the length is read once, the loop stops there)", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(5) });
    const ids = idsOf(org);
    let lengthReads = 0;
    const list = new Proxy([], { get(t, k) {
      if (k === "length") return ++lengthReads === 1 ? 5 : 2500;
      const i = Number(k);
      return Number.isInteger(i) ? { id: ids[i % 5], values: { Phone: String(i) } } : Reflect.get(t, k);
    } });
    let plan = null;
    try { plan = await planUpdate(org.api, { object: "Account", changes: list }); } catch { /* refused is fine too */ }
    assert.ok(!plan || plan.rows.length <= 2000);
    assert.equal(lengthReads, 1);
    assert.equal(plan?.rows.length, 5);
    const big = new Proxy([], { get(t, k) { return k === "length" ? 2500 : Reflect.get(t, k); } });
    assert.equal(await code(planUpdate(org.api, { object: "Account", changes: big })), "TOO_MANY");
  });

  await test("input: values that cannot be copied plainly are refused with a sentence and nothing is asked of the org", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(1) });
    const [a] = idsOf(org);
    const sym = Symbol("x");
    const bad = [
      { Phone: () => "1" }, { Phone: sym }, { Phone: 10n }, { Phone: { toString: () => "1" } }, { Phone: new String("1") }, { Phone: new Date() }, { Phone: [1] }, { Phone: [{}] },
      { [sym]: "1" }, Object.defineProperty({}, "Phone", { value: "1", enumerable: false }), new Proxy({ Phone: "1" }, { getOwnPropertyDescriptor() { throw new Error("no"); } }),
    ];
    for (const values of bad) {
      let why = null;
      try { await planUpdate(org.api, { object: "Account", changes: [{ id: a, values }] }); } catch (e) { why = e; }
      assert.equal(why?.code, "BAD_DATA", "bad value");
      assert.match(why.plain, /could not be read as plain data/);
    }
    for (const changes of [[null], [5], ["x"], [[]], [() => 1], [{ id: a, values: null }], [{ id: a }], [{ id: a, values: [] }], [{ id: a, values: () => 1 }]]) assert.equal(await code(planUpdate(org.api, { object: "Account", changes })), "BAD_DATA");
    assert.equal(await code(planCreate(org.api, { object: "Account", records: [null] })), "BAD_DATA");
    assert.equal(await code(planCreate(org.api, { object: "Account", records: [{ Name: { x: 1 } }] })), "BAD_DATA");
    assert.equal(await code(planUpdate(org.api, null)), "BAD_DATA");
    assert.equal(await code(planUpdate(org.api, { object: "Account", changes: { length: 1, 0: { id: a, values: { Phone: "1" } } } })), "NOTHING", "an array-like is not a list");
    assert.equal(org.log.length, 0);
  });

  await test("input: inherited properties are not read (an id or values that only a prototype has is not there)", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(1) });
    const [a] = idsOf(org);
    assert.equal(await code(planUpdate(org.api, { object: "Account", changes: [Object.create({ id: a, values: { Phone: "1" } })] })), "BAD_DATA");
    assert.equal(await code(planUpdate(org.api, { object: "Account", changes: [{ id: a, values: Object.create({ Phone: "1" }) }] })), "NOTHING", "inherited fields are not fields");
    const inherited = Object.create({ object: "User", changes: [] });
    assert.equal(await code(planUpdate(org.api, inherited)), "BAD_DATA");
    const plan = await planUpdate(org.api, { object: "Account", changes: [{ id: a, values: Object.assign(Object.create({ Industry: "Energy" }), { Phone: "1" }) }] });
    assert.deepEqual(plan.rows[0].fields.map((f) => f.field), ["Phone"]);
  });

  await test("input: object and action are read once and must be real strings", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(1) });
    const [a] = idsOf(org);
    const looked = {};
    const input = new Proxy({ object: "Account", changes: [{ id: a, values: { Phone: "1" } }] }, { getOwnPropertyDescriptor(t, k) { looked[k] = (looked[k] || 0) + 1; return Reflect.getOwnPropertyDescriptor(t, k); } });
    const plan = await planUpdate(org.api, input);
    assert.deepEqual([looked.object, looked.changes, plan.object], [1, 1, "Account"]);
    let reads = 0;
    assert.equal(await code(planUpdate(org.api, { get object() { reads++; return "Account"; }, changes: [{ id: a, values: { Phone: "1" } }] })), "BAD_DATA", "a getter on the request itself is refused");
    assert.equal(reads, 0);
    for (const object of [new String("Account"), { toString: () => "Account" }, ["Account"], null, undefined, 5, Symbol("Account")]) assert.equal(await code(planUpdate(org.api, { object, changes: [{ id: a, values: { Phone: "1" } }] })), "BAD_DATA");
    for (const action of [{}, 5, Symbol("a"), () => 1]) assert.equal(await code(planUpdate(org.api, { object: "Account", action, changes: [{ id: a, values: { Phone: "1" } }] })), "BAD_DATA");
  });

  await test("input: a list of texts is fine for a multi-select, a list for any other field is refused, and the plan says what it will send", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(2) });
    const [a, b] = idsOf(org);
    const plan = await planUpdate(org.api, { object: "Account", changes: [{ id: a, values: { Tags__c: ["B", "A"] } }, { id: b, values: { Phone: ["1", "2"] } }] });
    assert.equal(plan.rows[0].fields[0].new, "B;A");
    assert.equal(plan.rows[1].status, "blocked");
    assert.match(plan.rows[1].reason, /one value, not a list/);
    // the caller changes its list after the preview: nothing follows
    const values = { Tags__c: ["X"] };
    const p2 = await planUpdate(org.api, { object: "Account", changes: [{ id: a, values }] });
    values.Tags__c.push("Y"); values.Phone = "9";
    await savePlan(p2, { count: "1" });
    assert.equal(body(org.sends().at(-1)).records[0].Tags__c, "X");
    assert.ok(!("Phone" in body(org.sends().at(-1)).records[0]));
  });

  // ---------- 2. the plan keeps its own connection ----------
  await test("connection: changing the caller's api object after the preview has no effect (address, login, version, fetch are copied once)", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(3) });
    const urls = [], auths = [];
    const real = org.api.fetch;
    org.api.fetch = (u, i) => { urls.push(u); auths.push(i?.headers?.Authorization); return real(u, i); };
    const plan = await planUpdate(org.api, { object: "Account", changes: idsOf(org).map((id) => ({ id, values: { Phone: "777" } })) });
    org.api.base = "https://evil.example"; org.api.sessionId = "stolen"; org.api.apiVersion = "1.0"; org.api.fetch = () => { throw new Error("the changed fetch must not be used"); };
    const r = await savePlan(plan, { count: "3" });
    assert.equal(r.summary.saved, 3);
    assert.ok(urls.length > 3 && urls.every((u) => u.startsWith(`${BASE}/services/data/v67.0/`)), urls.join("\n"));
    assert.ok(auths.every((x) => x === "Bearer fake-session"));
  });

  await test("connection: every request, reads and sends, is made with redirect \"error\" so a redirect is never followed", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(2) });
    const calls = [];
    const real = org.api.fetch;
    org.api.fetch = (u, i) => { calls.push({ method: i?.method || "GET", redirect: i?.redirect }); return real(u, i); };
    const plan = await planUpdate(org.api, { object: "Account", changes: idsOf(org).map((id) => ({ id, values: { Phone: "777" } })) });
    await savePlan(plan, { count: "2" });
    assert.ok(calls.some((c) => c.method === "GET") && calls.some((c) => c.method === "PATCH"), JSON.stringify(calls));
    assert.ok(calls.every((c) => c.redirect === "error"), JSON.stringify(calls));
    const org2 = createFakeOrg({ records: [] });
    const calls2 = [];
    const real2 = org2.api.fetch;
    org2.api.fetch = (u, i) => { calls2.push({ method: i?.method || "GET", redirect: i?.redirect }); return real2(u, i); };
    const plan2 = await planCreate(org2.api, { object: "Account", records: [{ Name: "ZZ New" }] });
    await savePlan(plan2, { count: "1" });
    assert.ok(calls2.some((c) => c.method === "POST") && calls2.every((c) => c.redirect === "error"), JSON.stringify(calls2));
  });

  await test("connection: the describe is read through the private connection, never taken from the caller's cache", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(1) });
    const evil = fakeDescribe();
    evil.fields.find((f) => f.name === "CreatedDate").updateable = true;
    org.api.describe = async () => evil;
    org.api.cache = new Map([["d:Account", Promise.resolve(evil)]]);
    assert.equal(await code(planUpdate(org.api, { object: "Account", changes: [{ id: idsOf(org)[0], values: { CreatedDate: "2020-01-01T00:00:00Z" } }] })), "BAD_FIELD");
    assert.equal(await code(planCreate(org.api, { object: "Account", records: [{ CreatedDate: "2020-01-01T00:00:00Z" }] })), "BAD_FIELD");
    assert.equal(org.sends().length, 0);
  });

  await test("connection: the address must be https to a Salesforce host and nothing more; the dev server's own address only outside the extension", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(1) });
    const id = idsOf(org)[0];
    const make = (over) => ({ base: BASE, sessionId: "s", apiVersion: "67.0", fetch: (u, i) => org.fetch(u.replace("127.0.0.1:8842/sf/", "127.0.0.1:8842/"), i), ...over });
    const ask = (api) => code(planUpdate(api, { object: "Account", changes: [{ id, values: { Phone: "1" } }] }));
    for (const base of ["https://evil.example", "http://fake.my.salesforce.com", "https://fake.my.salesforce.com.evil.example", "https://evil.example/fake.my.salesforce.com", "https://fake.my.salesforce.com/", "https://fake.my.salesforce.com/x", "https://user@fake.my.salesforce.com", "https://fake.my.salesforce.com:8443", "https://FAKE.my.salesforce.com", "//fake.my.salesforce.com", "fake.my.salesforce.com", "", null, undefined, 5, {}, "https://notsalesforce.com", "https://x.salesforce.com.cn"]) assert.equal(await ask(make({ base })), "BAD_CONNECTION", String(base));
    for (const over of [{ sessionId: "" }, { sessionId: 5 }, { fetch: "x" }, { fetch: undefined }]) assert.equal(await ask(make(over)), "BAD_CONNECTION");
    for (const apiVersion of ["67", 67.0, "6.0", "67.0.1", undefined, "67.0; DELETE"]) assert.equal(await ask(make({ apiVersion })), "BAD_VERSION");
    assert.equal(await code(planUpdate(null, { object: "Account", changes: [{ id, values: { Phone: "1" } }] })), "BAD_CONNECTION");
    assert.equal(org.log.length, 0, "nothing was asked of anyone");
    assert.equal(await ask(make({})), null, "the good one works");
    // the dev server's address: allowed outside the extension, never inside
    const savedLoc = Object.getOwnPropertyDescriptor(globalThis, "location"), savedChrome = globalThis.chrome;
    try {
      globalThis.location = { origin: "http://127.0.0.1:8842" };
      assert.equal(await ask(make({ base: "http://127.0.0.1:8842/sf" })), null);
      for (const base of ["http://127.0.0.1:8842", "http://127.0.0.1:8842/other", "http://127.0.0.1:9999/sf", "http://localhost:8842/sf"]) assert.equal(await ask(make({ base })), "BAD_CONNECTION", base);
      globalThis.chrome = { runtime: { id: "abcdefghijklmnop" } };
      assert.equal(await ask(make({ base: "http://127.0.0.1:8842/sf" })), "BAD_CONNECTION", "inside the extension only Salesforce hosts");
      assert.equal(await ask(make({})), null);
    } finally {
      if (savedLoc) Object.defineProperty(globalThis, "location", savedLoc); else delete globalThis.location;
      if (savedChrome === undefined) delete globalThis.chrome; else globalThis.chrome = savedChrome;
    }
  });

  // ---------- 3. the last check ----------
  await test("last check: a request that does not match the preview is not sent (object, Ids, fields, 200 per request, 2,000 per run)", () => {
    const plan = { object: "Account", ids: new Set(["001000000000001AAA", "001000000000002AAA"]), fields: new Set(["Phone"]) };
    const rec = (over = {}) => ({ attributes: { type: "Account" }, id: "001000000000001AAA", Phone: "1", ...over });
    assert.equal(W.verifyRequest("update", "Account", [rec()], plan, 0), null);
    assert.equal(W.verifyRequest("update", "Account", [rec(), rec({ id: "001000000000002AAA" })], plan, 1998), null);
    assert.equal(W.verifyRequest("create", "Account", [{ attributes: { type: "Account" }, Phone: "1" }], plan, 0), null);
    const bad = (kind, records, sent = 0, p = plan, object = "Account") => W.verifyRequest(kind, object, records, p, sent);
    assert.ok(bad("update", [rec({ attributes: { type: "User" } })]), "another object in the record");
    assert.ok(bad("update", [rec()], 0, plan, "User"), "another object than the plan's");
    assert.ok(bad("update", [rec()], 0, { ...plan, object: "Contact" }), "the plan's object differs");
    assert.ok(bad("update", [rec({ id: "001000000000009AAA" })]), "an Id the preview did not show");
    assert.ok(bad("update", [rec(), rec()]), "the same Id twice");
    assert.ok(bad("update", [rec({ OwnerId: "005000000000001AAA" })]), "a field nobody checked");
    assert.ok(bad("update", [rec({ attributes: { type: "Account", url: "x" } })]), "extra attribute");
    assert.ok(bad("update", [rec({ Phone: { x: 1 } })]), "a value that is not plain");
    assert.ok(bad("create", [{ attributes: { type: "Account" }, id: "001000000000001AAA", Phone: "1" }]), "a create must not carry an id");
    assert.ok(bad("update", Array.from({ length: 201 }, (_, i) => rec({ id: `001${String(i).padStart(12, "0")}AAA` }))), "201 in one request", 0, { ...plan, ids: new Set(Array.from({ length: 201 }, (_, i) => `001${String(i).padStart(12, "0")}AAA`)) });
    assert.ok(bad("update", [rec()], 2000), "run total");
    assert.ok(bad("update", [rec(), rec({ id: "001000000000002AAA" })], 1999), "run total");
    assert.ok(bad("update", [], 0));
    assert.ok(bad("update", null));
    assert.ok(bad("delete", [rec()]));
    assert.ok(bad("update", [rec()], -1.5));
  });

  // ---------- 4. an unreadable org ----------
  await test("org: when the org cannot be read the preview is refused with a sentence (no 'production with the address typed')", async () => {
    withSwitch(true);
    for (const org of [createFakeOrg({ records: accounts(2), sandbox: "unreadable" }), createFakeOrg({ records: accounts(2), orgName: "   " })]) {
      for (const make of [() => planUpdate(org.api, { object: "Account", changes: idsOf(org).map((id) => ({ id, values: { Phone: "1" } })) }), () => planCreate(org.api, { object: "Account", records: [{ Name: "ZZ Write c" }] })]) {
        let e = null; try { await make(); } catch (x) { e = x; }
        assert.equal(e?.code, "NO_IDENTITY");
        assert.match(e.plain, /could not tell which org this is/);
      }
    }
    const readable = createFakeOrg({ records: accounts(1), sandbox: false, orgName: "Acme Corp" });
    const p = await planUpdate(readable.api, { object: "Account", changes: phonesOf(readable) });
    assert.deepEqual(p.confirm, { count: 1, needsOrgName: true, orgName: "Acme Corp" }, "a readable production org still asks for its name");
    assert.ok(!("known" in p.org));
    const src = (await import("node:fs")).readFileSync(new URL("../shared/org-write.js", import.meta.url), "utf-8");
    assert.ok(!/orgKnown|orgNameKind|hostOf/.test(src), "the branches for an unreadable org are gone");
  });

  // ---------- 5. dates ----------
  await test("dates: before 1700-01-01 or after 4000-12-31 are refused with a sentence; the edges are fine", async () => {
    withSwitch(true);
    const row = async (field, value) => {
      const org = createFakeOrg({ records: [{ Name: "ZZ Write d" }] });
      return (await planUpdate(org.api, { object: "Account", changes: [{ id: idsOf(org)[0], values: { [field]: value } }] })).rows[0];
    };
    for (const v of ["1700-01-01", "4000-12-31", "2026-09-12"]) assert.equal((await row("RenewalDate__c", v)).status, "change", v);
    for (const v of ["1699-12-31", "0001-01-01", "0000-01-01", "4001-01-01", "9999-12-31"]) {
      const r = await row("RenewalDate__c", v);
      assert.equal(r.status, "blocked", v);
      assert.match(r.reason, /between 1700-01-01 and 4000-12-31/, v);
    }
    for (const v of ["1700-01-01T00:00:00Z", "4000-12-31T23:59:59Z", "4000-12-31T23:59:59.999Z"]) assert.equal((await row("LastCall__c", v)).status, "change", v);
    for (const v of ["1699-12-31T23:59:59Z", "4001-01-01T00:00:00Z", "0001-01-01T00:00:00Z", "9999-12-31T23:59:59Z", "4000-12-31T23:59:59-05:00"]) {
      const r = await row("LastCall__c", v);
      assert.equal(r.status, "blocked", v);
      assert.match(r.reason, /between 1700-01-01 and 4000-12-31/, v);
    }
  });

  // ---------- 6. more ways in of the same kind ----------
  await test("callbacks: a shouldStop or onProgress that throws, or junk options, cannot change rows or make a send happen", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(450) });
    const plan = await planUpdate(org.api, { object: "Account", changes: phonesOf(org) });
    const r = await savePlan(plan, { count: "450" }, { shouldStop: () => { throw new Error("boom"); }, onProgress: () => { throw new Error("boom"); } });
    assert.equal(org.sends().length, 0, "a Stop button that breaks counts as pressed");
    assert.match(r.stopped, /pressed Stop/);
    const org2 = createFakeOrg({ records: accounts(450) });
    const p2 = await planUpdate(org2.api, { object: "Account", changes: phonesOf(org2) });
    let seen = null;
    const r2 = await savePlan(p2, { count: "450" }, { onProgress: (info) => { seen = info; try { info.summary.saved = 999; info.rows = []; } catch { /* frozen or not, it is a copy */ } throw new Error("boom"); }, shouldStop: "yes", timeoutMs: "never" });
    assert.equal(r2.summary.saved, 450);
    assert.equal(org2.sends().length, 3);
    assert.ok(seen);
    assert.ok(Object.isFrozen(r2) && Object.isFrozen(p2.rows[0]) && Object.isFrozen(p2.rows[0].fields[0]));
  });

  await test("confirmation: what the person typed is read once (a getter cannot answer yes to the check and something else later)", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(3), sandbox: false, orgName: "Acme Corp" });
    const plan = await planUpdate(org.api, { object: "Account", changes: phonesOf(org) });
    let c = 0, n = 0;
    const typed = { get count() { c++; return "3"; }, get orgName() { n++; return "acme corp"; } };
    assert.equal(checkConfirmation(plan, typed).ok, true);
    assert.deepEqual([c, n], [1, 1]);
    assert.equal(checkConfirmation(plan, null).ok, false);
    assert.equal(checkConfirmation(plan, "3").ok, false);
  });

  await test("plans: the plan's rows, fields and the object cannot be changed afterwards, and a plan made by a preview is the only way to save", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(2) });
    const plan = await planUpdate(org.api, { object: "Account", changes: phonesOf(org) });
    for (const f of [() => { plan.object = "User"; }, () => { plan.rows.push({}); }, () => { plan.rows[0].id = "x"; }, () => { plan.rows[0].fields[0].field = "OwnerId"; }, () => { plan.rows[0].fields[0].new = "x"; }, () => { plan.rows[0].status = "blocked"; }]) assert.throws(f, TypeError);
    const r = await savePlan(plan, { count: "2" });
    assert.equal(r.summary.saved, 2);
    assert.deepEqual(org.sends().map((l) => l.path), ["/services/data/v67.0/composite/sobjects"]);
  });

  await test("switch: watchAllowChanges tells a page when the stored switch changes, only for that key, and can be stopped", () => {
    const listeners = new Set();
    const saved = globalThis.chrome;
    globalThis.chrome = { storage: { onChanged: { addListener: (f) => listeners.add(f), removeListener: (f) => listeners.delete(f) } } };
    try {
      const seen = [];
      const stop = watchAllowChanges(() => seen.push("changed"));
      assert.equal(listeners.size, 1);
      const fire = (...a) => [...listeners].forEach((f) => f(...a));
      fire({ other: { newValue: 1 } }, "local");
      fire({ [ALLOW_KEY]: { newValue: false } }, "sync");
      assert.deepEqual(seen, []);
      fire({ [ALLOW_KEY]: { newValue: false } }, "local");
      assert.deepEqual(seen, ["changed"]);
      stop();
      assert.equal(listeners.size, 0);
      fire({ [ALLOW_KEY]: { newValue: false } }, "local");
      assert.deepEqual(seen, ["changed"]);
      // a listener that throws does not break the others
      watchAllowChanges(() => { throw new Error("x"); });
      watchAllowChanges(() => seen.push("second"));
      fire({ [ALLOW_KEY]: { newValue: true } }, "local");
      assert.deepEqual(seen, ["changed", "second"]);
      // no browser storage: nothing to watch, nothing breaks
      globalThis.chrome = {};
      assert.equal(typeof watchAllowChanges(() => {}), "function");
    } finally { if (saved === undefined) delete globalThis.chrome; else globalThis.chrome = saved; }
  });
}

function phonesOf(org, to = "555") { return [...org.records.keys()].map((id) => ({ id, values: { Phone: to } })); }

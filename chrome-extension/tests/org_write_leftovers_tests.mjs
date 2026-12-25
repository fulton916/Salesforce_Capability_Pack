// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the leftovers an independent test found after the first round of fixes in shared/org-write.js and
// shared/change-panel.js: the Save button after a save, checkboxes, "5.", the confirm hint, answers about other records, lookups that
// reach the prototype, hostile paging and describe answers, the unreadable switch in Settings, the narrow table, and the docs.
// The panel is drawn on a tiny stand-in for the page (no browser). Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { ALLOW_KEY, useDevStorage, createSettingsStore } from "../shared/menu-settings.js";
import { planUpdate, planCreate, savePlan, CHANGEABLE_STANDARD, WriteError } from "../shared/org-write.js";
import { mountChangePanel, confirmHint } from "../shared/change-panel.js";
import { createAllowSwitch, ALLOW_UNREADABLE } from "../settings-logic.js";
import { TOOLS } from "../shared/tool-list.js";
import { createFakeOrg, fakeDescribe } from "../dev/fake-org.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const withSwitch = (on = true) => {
  const data = { [ALLOW_KEY]: on };
  const st = { data, async get(k) { return k in data ? { [k]: data[k] } : {}; }, async set(o) { Object.assign(data, o); } };
  useDevStorage(st);
  return st;
};
const accounts = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({ Name: `ZZ Write ${i + 1}`, Phone: `100${i}`, ...extra }));
const code = async (p) => { try { await p; } catch (e) { return e.code; } return null; };
const upd = (org, values) => ({ object: "Account", changes: [...org.records.keys()].map((id) => ({ id, values })) });
const plainText = (r) => r.rows.map((x) => `${x.status}:${x.reason}`).join(" | ");

// ---------- a tiny stand-in for the page ----------
class Node0 {}
class Text0 extends Node0 { constructor(t) { super(); this.text = String(t); } get textContent() { return this.text; } }
class El extends Node0 {
  constructor(tag) { super(); this.tagName = tag; this.attrs = new Map(); this.kids = []; this.on = {}; this.value = ""; this.className = ""; this.classList = { add() {}, remove() {}, toggle() {} }; }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  removeAttribute(k) { this.attrs.delete(k); }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  get hidden() { return this.attrs.has("hidden"); } set hidden(v) { if (v) this.attrs.set("hidden", ""); else this.attrs.delete("hidden"); }
  get disabled() { return this.attrs.has("disabled"); } set disabled(v) { if (v) this.attrs.set("disabled", ""); else this.attrs.delete("disabled"); }
  append(...k) { for (const c of k) this.kids.push(c instanceof Node0 ? c : new Text0(c)); }
  replaceChildren(...k) { this.kids = []; this.append(...k); }
  get firstChild() { return this.kids[0] ?? null; }
  get textContent() { return this.kids.map((k) => k.textContent).join(""); }
  set textContent(v) { this.kids = [new Text0(v)]; }
  addEventListener(t, f) { (this.on[t] ||= []).push(f); }
  fire(t, e = {}) { for (const f of this.on[t] || []) f({ key: "", preventDefault() {}, ...e }); }
  click() { this.fire("click", { detail: 1 }); }
  focus() {} remove() {}
}
const walk = (n, out = []) => { out.push(n); if (n.kids) n.kids.forEach((k) => walk(k, out)); return out; };
const byText = (root, tag, text) => walk(root).find((n) => n.tagName === tag && n.textContent === text);
const waitFor = async (f, ms = 3000) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 5)); assert.ok(f(), "waited too long"); };

async function withPage(fn) {
  const saved = { document: globalThis.document, window: globalThis.window, Node: globalThis.Node, chrome: globalThis.chrome };
  const listeners = new Set();
  globalThis.document = { createElement: (t) => new El(t), createTextNode: (t) => new Text0(t), addEventListener() {}, body: new El("body") };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.Node = Node0;
  globalThis.chrome = { storage: { onChanged: { addListener: (f) => listeners.add(f), removeListener: (f) => listeners.delete(f) } } };
  try { await fn({ fireStorage: () => listeners.forEach((f) => f({ [ALLOW_KEY]: {} }, "local")) }); }
  finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } }
}

export async function run(test) {
  console.log("org write: leftovers of the second independent test");

  // ---------- 1. the Save button is gone after a save ----------
  await test("panel: after a save has ended the Save button is gone (hidden, not greyed), also when the switch is turned off afterwards; results and downloads stay", async () => {
    const st = withSwitch(true);
    await withPage(async ({ fireStorage }) => {
      const org = createFakeOrg({ records: accounts(3) });
      const plan = await planUpdate(org.api, upd(org, { Phone: "555" }));
      const box = new El("div");
      let done = null;
      await mountChangePanel(box, plan, { onDone: (r) => { done = r; } });
      const save = byText(box, "button", "Save the changes");
      assert.ok(save && !save.hidden && save.disabled, "before: shown, and disabled until the boxes are right");
      const inputs = walk(box).filter((n) => n.tagName === "input");
      assert.match(walk(box).find((n) => n.className === "hint" && /^Type /.test(n.textContent))?.textContent ?? "", /Type 3/, "both boxes empty: the hint says what to type");
      inputs[0].value = "3"; inputs[0].fire("input");
      assert.ok(!save.disabled);
      save.click();
      await waitFor(() => done);
      assert.equal(done.summary.saved, 3);
      assert.ok(save.hidden, "the Save button is hidden once the save ended");
      assert.ok(byText(box, "button", "Download the results (.csv)") && byText(box, "button", "Download CSV: old values"), "downloads stay");
      assert.ok(/3 records saved/.test(box.textContent), "results stay");
      st.data[ALLOW_KEY] = false; fireStorage(); await new Promise((r) => setTimeout(r, 20));
      assert.ok(save.hidden, "still hidden after the switch is turned off");
      assert.ok(byText(box, "button", "Download the results (.csv)"), "results stay after the switch is turned off");
      assert.ok(!/Changes to Salesforce are turned off/.test(box.textContent), "a finished save is not replaced by the off note");
    });
  });

  await test("panel: a save that could not start at all also leaves no Save button", () => {
    const src = read("shared", "change-panel.js");
    assert.match(src, /else \{ saveBtn\.hidden = true; confirmBox\?\.remove\(\); \}/);
    assert.match(src, /saveBtn\.hidden = true; help\.textContent = ""/);
  });

  await test("panel: after destroy() the panel does nothing: a switch answer that arrives late draws nothing, and a Save pressed just before it sends nothing", async () => {
    const st = withSwitch(true);
    await withPage(async ({ fireStorage }) => {
      const org = createFakeOrg({ records: accounts(2) });
      const mk = async (calls) => {
        const plan = await planUpdate(org.api, upd(org, { Phone: "777" }));
        const box = new El("div");
        const handle = await mountChangePanel(box, plan, { onPress: () => calls.push("press"), onStart: () => calls.push("start"), onAbort: () => calls.push("abort"), onDone: () => calls.push("done") });
        return { box, handle };
      };
      // 1. the switch is turned off, then the panel is taken away before its own answer arrives: nothing is written into the container
      const realGet = st.get;
      let release = null;
      let calls = [];
      let m = await mk(calls);
      st.data[ALLOW_KEY] = false;
      st.get = (k) => new Promise((r) => { release = () => r(realGet.call(st, k)); });
      fireStorage();
      await waitFor(() => release);
      m.handle.destroy();
      release();
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(m.box.kids.length, 0, "no sentence is drawn after destroy");
      st.get = realGet; st.data[ALLOW_KEY] = true;
      // 2. Save is pressed (the boxes are right), the panel is taken away while the switch is read again: nothing is drawn or saved, onAbort says so
      calls = [];
      m = await mk(calls);
      [...walk(m.box)].filter((n) => n.tagName === "input")[0].value = "2";
      [...walk(m.box)].filter((n) => n.tagName === "input")[0].fire("input");
      release = null;
      st.get = (k) => new Promise((r) => { release = () => r(realGet.call(st, k)); });
      byText(m.box, "button", "Save the changes").click();
      assert.deepEqual(calls, ["press"], "the tool hears the press at once");
      await waitFor(() => release);
      m.handle.destroy();
      release();
      await new Promise((r) => setTimeout(r, 30));
      assert.deepEqual(calls, ["press", "abort"], "no start and no done");
      assert.equal(m.box.kids.length, 0);
      st.get = realGet;
      assert.ok([...org.records.values()].every((r) => r.Phone !== "777"), "nothing was saved");
    });
  });

  // ---------- 2. checkbox ----------
  await test("checkbox: clearing it (empty, null, undefined) is refused in the preview with a plain sentence, for updates and creates", async () => {
    withSwitch(true);
    for (const empty of ["", null, undefined]) {
      const org = createFakeOrg({ records: accounts(1) });
      const plan = await planUpdate(org.api, upd(org, { IsPartner: empty }));
      assert.equal(plan.rows[0].status, "blocked", String(empty));
      assert.match(plan.rows[0].reason, /^Partner is a checkbox: it needs Yes or No, it cannot be empty\.$/);
      assert.equal(plan.counts.toSave, 0);
      const c = await planCreate(org.api, { object: "Account", records: [{ Name: "ZZ Write new", IsPartner: empty }] });
      assert.match(c.rows[0].reason, /is a checkbox: it needs Yes or No, it cannot be empty/);
    }
    const org = createFakeOrg({ records: accounts(1) });
    const ok = await planUpdate(org.api, upd(org, { IsPartner: "true" }));
    assert.equal(ok.rows[0].status, "change", "true and false still work");
  });

  // ---------- 3. "5." ----------
  await test('number: "5." is refused as unclear, also when the record already has 5; a stored value with too many decimals is still not refused', async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(1, { AnnualRevenue: 5 }) });
    for (const v of ["5.", " 5. ", ".5"]) {
      const plan = await planUpdate(org.api, upd(org, { AnnualRevenue: v }));
      assert.equal(plan.rows[0].status, "blocked", v);
      assert.match(plan.rows[0].reason, /needs a number/);
    }
    const same = await planUpdate(org.api, upd(org, { AnnualRevenue: "5" }));
    assert.equal(same.rows[0].status, "unchanged");
    const many = createFakeOrg({ records: accounts(1, { AnnualRevenue: 5.123 }) });
    const p = await planUpdate(many.api, upd(many, { AnnualRevenue: "5.123" }));
    assert.equal(p.rows[0].status, "unchanged", "the stored value the record already has is not refused for its decimals");
    const d = createFakeOrg({ records: accounts(1, { RenewalDate__c: "2026-09-12" }) });
    const q = await planUpdate(d.api, upd(d, { RenewalDate__c: "09/12/2026" }));
    assert.equal(q.rows[0].status, "blocked", "a date written another way is refused even if it means the stored day");
  });

  // ---------- 4. the hint ----------
  await test("hint: with both confirm boxes empty it says what to type; a box with something in it is still named; nothing when all is right", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(4), sandbox: false, orgName: "Acme Corp" });
    const plan = await planUpdate(org.api, upd(org, { Phone: "555" }));
    const c = (count, orgName) => ({ countOk: count === "4", nameOk: orgName.toLowerCase() === "acme corp" });
    const hint = (count, orgName) => confirmHint(plan, c(count, orgName), { count, orgName });
    assert.equal(hint("", ""), "Type 4 (the number of records) to confirm. Type the org's name (Acme Corp) to confirm.");
    assert.equal(hint("4", ""), "Type the org's name (Acme Corp) to confirm.");
    assert.equal(hint("", "Acme Corp"), "Type 4 (the number of records) to confirm.");
    assert.equal(hint("3", ""), "Type 4 (the number of records) to confirm.");
    assert.equal(hint("4", "Acme Corp"), "");
    const sbx = createFakeOrg({ records: accounts(2) });
    const sp = await planUpdate(sbx.api, upd(sbx, { Phone: "555" }));
    assert.equal(confirmHint(sp, { countOk: false, nameOk: true }, { count: "", orgName: "" }), "Type 2 (the number of records) to confirm.");
  });

  // ---------- 5. answers are checked against what was sent ----------
  const save = async (org, plan) => savePlan(plan, { count: String(plan.confirm.count) });
  const forged = (body) => ({ script: [{ http: 200, body }] });
  await test("answers: an update answer about other records, or for the wrong places, is unknown (the records are read again), never saved", async () => {
    withSwitch(true);
    const probe = createFakeOrg({ records: accounts(2) });
    const [a, b] = [...probe.records.keys()];
    const cases = {
      "ids swapped": [{ id: b, success: true, errors: [] }, { id: a, success: true, errors: [] }],
      "an id of another object": [{ id: a, success: true, errors: [] }, { id: "003000000000001AAA", success: true, errors: [] }],
      "a success without an id": [{ id: a, success: true, errors: [] }, { success: true, errors: [] }],
      "a failure with another record's id": [{ id: a, success: true, errors: [] }, { id: a, success: false, errors: [{ statusCode: "X", message: "m", fields: [] }] }],
      "an id that is not text": [{ id: 7, success: true, errors: [] }, { id: b, success: true, errors: [] }],
    };
    for (const [name, answer] of Object.entries(cases)) {
      const org = createFakeOrg({ records: accounts(2), ...forged(answer) });
      const plan = await planUpdate(org.api, upd(org, { Phone: "555" }));
      const r = await save(org, plan);
      assert.ok(r.rows.every((x) => x.status === "unknown"), `${name}: ${plainText(r)}`);
      assert.equal(r.summary.saved, 0, name);
    }
  });

  await test("answers: matching ids (15 or 18 characters) are saved; a failure may carry no id or its own id", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(3), refuse: (rec, v) => (v.Phone === "BAD" ? { statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "no", fields: ["Phone"] } : null) });
    const [a, b, c] = [...org.records.keys()];
    const plan = await planUpdate(org.api, { object: "Account", changes: [{ id: a, values: { Phone: "1" } }, { id: b, values: { Phone: "BAD" } }, { id: c, values: { Phone: "3" } }] });
    const send = org.fetch;
    org.api.fetch = async (url, init) => { // the org's answer, with the 1st id cut to 15 characters and the failure without an id
      const res = await send(url, init);
      if (init?.method !== "PATCH") return res;
      const out = JSON.parse(await res.text());
      out[0].id = out[0].id.slice(0, 15);
      delete out[1].id;
      return { ok: true, status: 200, text: async () => JSON.stringify(out) };
    };
    const r = await save(org, plan);
    assert.deepEqual(r.rows.map((x) => x.status), ["saved", "failed", "saved"], plainText(r));
  });

  await test("answers: a create success needs a plausible new Id with the object's key prefix; a failure needs none", async () => {
    withSwitch(true);
    const bad = { "no id": { success: true, errors: [] }, "another prefix": { id: "003000000000001AAA", success: true, errors: [] }, "short id": { id: "001", success: true, errors: [] }, "an id with a slash": { id: "001/00000000001AAA", success: true, errors: [] } };
    for (const [name, one] of Object.entries(bad)) {
      const org = createFakeOrg(forged([one]));
      const plan = await planCreate(org.api, { object: "Account", records: [{ Name: "ZZ Write 1" }] });
      const r = await save(org, plan);
      assert.equal(r.rows[0].status, "unknown", `${name}: ${plainText(r)}`);
      assert.equal(r.rows[0].newId, null, name);
    }
    const good = createFakeOrg(forged([{ id: "001000000000001AAA", success: true, errors: [] }, { success: false, errors: [{ statusCode: "REQUIRED_FIELD_MISSING", message: "m", fields: ["Name"] }] }]));
    const plan = await planCreate(good.api, { object: "Account", records: [{ Name: "ZZ Write 1" }, { Name: "ZZ Write 2" }] });
    const r = await save(good, plan);
    assert.deepEqual(r.rows.map((x) => x.status), ["saved", "failed"]);
    assert.equal(r.rows[0].newId, "001000000000001AAA");
  });

  // ---------- 6. lookups never reach the prototype ----------
  await test("lookups: an error code such as __proto__ or constructor gets the general sentence, not a function or object", async () => {
    withSwitch(true);
    for (const statusCode of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf"]) {
      const org = createFakeOrg({ records: accounts(1), refuse: () => ({ statusCode, message: "m", fields: [] }) });
      const plan = await planUpdate(org.api, upd(org, { Phone: "555" }));
      const r = await save(org, plan);
      assert.equal(r.rows[0].status, "failed");
      assert.equal(r.rows[0].reason, "Salesforce refused this record.", statusCode);
    }
    const org = createFakeOrg({ records: accounts(1), refuse: () => ({ statusCode: "ENTITY_IS_LOCKED", message: "m", fields: [] }) });
    const r = await save(org, await planUpdate(org.api, upd(org, { Phone: "555" })));
    assert.match(r.rows[0].reason, /locked/, "a real code still gets its words");
    // other places that look something up by a name: the fields of the object (a Map), the named actions (own property only)
    const o2 = createFakeOrg({ records: accounts(1) });
    for (const name of ["__proto__", "constructor", "toString"]) assert.equal(await code(planUpdate(o2.api, upd(o2, { [name]: "x" }))), "BAD_FIELD", name);
    assert.equal(await code(planUpdate(o2.api, { ...upd(o2, { Phone: "1" }), action: "__proto__" })), "UNKNOWN_ACTION");
    assert.equal(await code(planUpdate(o2.api, { ...upd(o2, { Phone: "1" }), action: "constructor" })), "UNKNOWN_ACTION");
  });

  // ---------- 7. hostile or broken answers ----------
  const pagedApi = (org, nextUrl, { endless = false } = {}) => {
    const stats = { organization: 0 };
    const api = { base: org.api.base, sessionId: org.api.sessionId, apiVersion: org.api.apiVersion, fetch: async (url, init) => {
      const u = new URL(url);
      const q = u.searchParams.get("q") || "";
      if (/FROM Organization/.test(q) || /\/query\/[^/]+$/.test(u.pathname)) {
        stats.organization++;
        const res = await org.fetch(`${org.api.base}/services/data/v${org.api.apiVersion}/query/?q=${encodeURIComponent("SELECT Id, Name, IsSandbox, OrganizationType, TrialExpirationDate FROM Organization")}`, init);
        const body = JSON.parse(await res.text());
        const last = !endless && stats.organization > 1;
        // a read in pages must stay whole: the total is the rows of all pages (two), and no next address is used twice
        const again = typeof nextUrl === "string" && endless ? nextUrl.replace(/-\d+$/, `-${stats.organization}`) : nextUrl;
        const total = endless ? undefined : 2;
        return { ok: true, status: 200, text: async () => JSON.stringify(last ? { ...body, totalSize: total } : { ...body, totalSize: total, done: false, nextRecordsUrl: again }) };
      }
      return org.fetch(url, init);
    } };
    return { api, stats };
  };
  await test("paging: only the next-page address Salesforce really sends is followed (letters, digits, dashes after /query/), nothing else", async () => {
    withSwitch(true);
    const good = "/services/data/v67.0/query/01gAB0000000XYZIAA-2000";
    { const org = createFakeOrg({ records: accounts(1) }); const { api, stats } = pagedApi(org, good); assert.ok(await planUpdate(api, upd(org, { Phone: "555" })), "followed"); assert.equal(stats.organization, 2); }
    for (const bad of ["/services/data/v67.0/query/01g.-2000", "/services/data/v67.0/query/../sobjects/Account", "/services/data/v67.0/query/a/b", "/services/data/v67.0/query/", "/services/data/v67.0/query/01gAB-2000?x=1", "/services/data/v67.0/sobjects/Account/describe/", "/services/data/query/01gAB-2000", "https://evil.example/services/data/v67.0/query/01gAB-2000", "//evil.example/services/data/v67.0/query/01g", "/services/data/v67.0/query/01g%2e%2e", "/services/data/v67.0/query/01g\n", "/services/data/v67.0/tooling/query/01gAB-2000", 42, { a: 1 }]) {
      const org = createFakeOrg({ records: accounts(1) });
      const { api, stats } = pagedApi(org, bad);
      assert.equal(await code(planUpdate(api, upd(org, { Phone: "555" }))), "NO_IDENTITY", JSON.stringify(bad));
      assert.equal(stats.organization, 1, `${JSON.stringify(bad)} was not followed`);
    }
  });

  await test("paging: an answer that never ends stops after 50 pages and is an error, not a hang", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(1) });
    const { api, stats } = pagedApi(org, "/services/data/v67.0/query/01gAB0000000XYZIAA-2000", { endless: true });
    assert.equal(await code(planUpdate(api, upd(org, { Phone: "555" }))), "NO_IDENTITY");
    assert.ok(stats.organization >= 40 && stats.organization <= 51, `${stats.organization} pages asked`);
  });

  await test("describe: a null or odd entry in fields gives the plain cannot-be-judged refusal, not a TypeError", async () => {
    withSwitch(true);
    const fields = fakeDescribe().fields;
    for (const odd of [null, undefined, 7, "x", [], {}, { name: 5 }, { label: "no name" }]) {
      const org = createFakeOrg({ records: accounts(1), describes: { Account: { ...fakeDescribe(), fields: [...fields, odd] } } });
      let err = null;
      try { await planUpdate(org.api, upd(org, { Phone: "555" })); } catch (e) { err = e; }
      assert.ok(err instanceof WriteError, `${JSON.stringify(odd)}: ${err}`);
      assert.equal(err.code, "BLOCKED_OBJECT");
      assert.match(err.plain, /cannot be judged/);
      assert.ok(!/TypeError|undefined|null/.test(err.plain));
      assert.equal(await code(planCreate(org.api, { object: "Account", records: [{ Name: "x" }] })), "BLOCKED_OBJECT");
    }
  });

  // ---------- 8. the unreadable switch in Settings ----------
  await test("settings: a stored switch that cannot be read shows the box off and says ALLOW_UNREADABLE; a readable one says nothing", async () => {
    const mk = () => ({ shown: null, said: [], show(on) { this.shown = on; }, say(t, bad) { this.said.push([t, !!bad]); } });
    const store = createSettingsStore(TOOLS, { async get() { throw new Error("storage unreadable"); }, async set() {} });
    const ui = mk();
    await createAllowSwitch(store, ui, () => store.getAllowChangesStrict()).load();
    assert.equal(ui.shown, false);
    assert.deepEqual(ui.said, [[ALLOW_UNREADABLE, true]]);
    const good = createSettingsStore(TOOLS, { async get() { return { [ALLOW_KEY]: true }; }, async set() {} });
    const ui2 = mk();
    await createAllowSwitch(good, ui2, () => good.getAllowChangesStrict()).load();
    assert.deepEqual([ui2.shown, ui2.said.length], [true, 0]);
    const ui3 = mk();
    await createAllowSwitch(good, ui3).load(); // no probe given: as before
    assert.equal(ui3.shown, true);
    assert.match(read("settings.js"), /createAllowSwitch\(store, \{[\s\S]*?\}, \(\) => store\.getAllowChangesStrict\(\)\)/);
  });

  // ---------- 9. the narrow table ----------
  await test("css: table cells break between words, not inside them (no overflow-wrap: anywhere); the table scrolls in its own box", () => {
    const css = read("shared", "change-panel.css");
    const td = /\.change-panel td \{([^}]*)\}/.exec(css)[1];
    assert.ok(!/anywhere|break-all/.test(td) && /overflow-wrap:\s*break-word/.test(td), td);
    assert.match(css, /\.change-panel \.cp-wrap \{[^}]*overflow-x: auto/);
  });

  // ---------- 10. the words in the docs ----------
  await test("docs: nothing says a tool can change data today; the request-method line, the dev server bullet and the owner sentence are right", () => {
    const html = read("settings.html");
    const section = html.slice(html.indexOf('id="allow-section"'), html.indexOf("</section>", html.indexOf('id="allow-section"')));
    assert.ok(!/tools that offer a fix can change records/i.test(section) && /Tools that offer a change to records can save it only while this is on/.test(section));
    {
      const text = readFileSync(path.join(here, "..", "../CLAUDE.md"), "utf-8");
      const line = text.split("\n").find((l) => /^- `chrome-extension`.*Allow changes to Salesforce/.test(l));
      assert.ok(line && /Tools that offer a change can save it only while the person has turned on/.test(line) && !/read-only (against the org )?unless/.test(line), "CLAUDE.md");
    }
    {
      // The guardrails live once, in the root CLAUDE.md; the manager file only points to them.
      const pm = readFileSync(path.join(here, "..", "../.claude/agents/project-manager.md"), "utf-8");
      const section = pm.slice(pm.indexOf("## Guardrails"), pm.indexOf("## Testing the extension"));
      assert.ok(/CLAUDE\.md/.test(section) && !/read-only (against the org )?unless/.test(section), "project-manager.md points to the root CLAUDE.md guardrails");
    }
    const ext = read("docs", "tools", "record-access.md");
    assert.ok(!/It is the only place a request method is set \(/.test(ext) && /apart from the fixed saves in `shared\/org-write\.js`/.test(ext));
    const readme = read("README.md");
    assert.match(readme, /anything else gets 405 \(except the change panel's saves, and only when the server was started with `--allow-changes`/);
    assert.ok(!/does not move it to another owner/.test(readme) && /Flows and triggers in your org still run and can change an owner/.test(readme));
  });

  await test("dev server: the standard objects it allows are read from shared/org-write.js (not written twice)", () => {
    const py = read("dev", "dev_server.py");
    assert.ok(!CHANGEABLE_STANDARD.slice(0, 10).some((n) => py.includes(`"${n}"`)), "no copy of the list in the dev server");
    assert.match(py, /def standard_objects/);
  });
}

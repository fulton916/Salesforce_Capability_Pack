// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the "Allow changes to Salesforce" switch, shared/org-write.js (the only code that can send a change),
// the downloads of shared/change-panel.js, and the source scans that keep every other file read-only. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { ALLOW_KEY, HIDDEN_KEY, ORDER_KEY, SHOW_DEV_KEY, createSettingsStore, readAllowChanges, useDevStorage } from "../shared/menu-settings.js";
import { createAllowSwitch, ALLOW_SAVE_ERROR } from "../settings-logic.js";
import { TOOLS } from "../shared/tool-list.js";
import { planUpdate, planCreate, savePlan, checkConfirmation, blockedReason, blockedByName, canChangeObject, CHANGEABLE_STANDARD, CHANGED_TEXT, sameValue, WriteError, NAMED_ACTIONS, MAX_PER_RUN } from "../shared/org-write.js";
import { oldValuesCsv, resultsCsv, hideUnlessAllowed, changesAllowed, OFF_TEXT, EXACT_TEXT, NO_ACCESS_CHECK_TEXT } from "../shared/change-panel.js";
import { createFakeOrg, fakeDescribe, fakeId } from "../dev/fake-org.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);

/** A stand-in for the browser's storage, with a switch the test can turn off, break, or cut after N reads. */
function memoryStorage(initial = {}) {
  const data = { ...initial };
  const s = { data, reads: 0, fail: false, limit: Infinity, sets: [],
    async get(key) {
      s.reads++;
      if (s.fail || s.reads > s.limit) throw new Error("storage unreadable");
      const keys = Array.isArray(key) ? key : [key];
      return Object.fromEntries(keys.filter((k) => k in data).map((k) => [k, data[k]]));
    },
    async set(o) { s.sets.push(o); Object.assign(data, o); } };
  return s;
}
function withSwitch(on = true) {
  const st = memoryStorage({ [ALLOW_KEY]: on });
  useDevStorage(st);
  return st;
}
const accounts = (n, extra = {}) => Array.from({ length: n }, (_, i) => ({ Name: `ZZ Write ${i + 1}`, Phone: `100${i}`, ...extra }));
const idsOf = (org) => [...org.records.keys()];
const phones = (ids, to = "555") => ids.map((id) => ({ id, values: { Phone: to } }));
const code = async (p) => { try { await p; } catch (e) { return e.code; } return null; };
const body = (l) => JSON.parse(l.body);

export async function run(test) {
  console.log("allow changes and org write");

  // ---------- the switch ----------
  await test("switch: key allowChanges; only exactly true is on; missing, junk and an unreadable store are off", async () => {
    assert.equal(ALLOW_KEY, "allowChanges");
    for (const [v, want] of [[true, true], [false, false], ["true", false], [1, false], [null, false], [{}, false], [[], false], [undefined, false]]) {
      const st = memoryStorage(v === undefined ? {} : { [ALLOW_KEY]: v });
      assert.equal(await readAllowChanges(st), want, JSON.stringify(v));
      assert.equal(await createSettingsStore(TOOLS, st).getAllowChanges(), want);
    }
    assert.equal(await readAllowChanges(null), false, "no storage: off");
    const bad = memoryStorage({ [ALLOW_KEY]: true }); bad.fail = true;
    assert.equal(await readAllowChanges(bad), false);
  });

  await test("switch: a failed read is OFF, never the last value read", async () => {
    const st = memoryStorage({ [ALLOW_KEY]: true });
    const store = createSettingsStore(TOOLS, st);
    assert.equal(await store.getAllowChanges(), true);
    st.fail = true;
    assert.equal(await store.getAllowChanges(), false, "was true a moment ago; the read fails: off");
    st.fail = false;
    assert.equal(await store.getAllowChanges(), true);
  });

  await test("switch: stored as a strict boolean in its own key; only a real boolean is accepted; nothing else turns it on", async () => {
    const st = memoryStorage({ other: "x" });
    const store = createSettingsStore(TOOLS, st);
    assert.equal(await store.getAllowChanges(), false, "off after install");
    for (const bad of ["true", 1, null, undefined, {}, []]) await assert.rejects(() => store.setAllowChanges(bad), TypeError);
    assert.equal(st.sets.length, 0);
    await store.setAllowChanges(true);
    assert.deepEqual(st.data, { other: "x", allowChanges: true });
    await store.setAllowChanges(false);
    assert.equal(st.data.allowChanges, false);
    for (const call of st.sets) assert.deepEqual(Object.keys(call), ["allowChanges"]);
    // the other switches and buttons never write it
    const st2 = memoryStorage({});
    const s2 = createSettingsStore(TOOLS, st2);
    await s2.setShowDeveloper(true); await s2.showAll(); await s2.resetOrder(); await s2.setToolOn("hierarchy", false); await s2.moveTool("hierarchy", 1); await s2.setHidden([]);
    assert.ok(!("allowChanges" in st2.data));
    for (const call of st2.sets) assert.ok(!(ALLOW_KEY in call));
    assert.deepEqual(Object.keys(await s2.getState()).sort(), ["hidden", "order", "showDeveloper"], "getState is unchanged");
    const none = createSettingsStore(TOOLS, null);
    await assert.rejects(() => none.setAllowChanges(true));
    assert.equal(await none.getAllowChanges(), false, "no storage: stays off");
    assert.equal(HIDDEN_KEY + ORDER_KEY + SHOW_DEV_KEY, "hiddenToolstoolOrdershowDeveloperTools");
  });

  await test("switch: the Settings box shows what is really stored; a failed save says so and the box is not left on", async () => {
    const st = memoryStorage({});
    const store = createSettingsStore(TOOLS, st);
    const ui = { shown: null, said: [], show(on) { this.shown = on; }, say(t, bad) { this.said.push([t, !!bad]); } };
    const sw = createAllowSwitch(store, ui);
    await sw.load();
    assert.equal(ui.shown, false);
    await sw.set(true);
    assert.deepEqual([ui.shown, ui.said.at(-1)[1]], [true, false]);
    // a save that fails: the box goes back to the real state (off)
    const st2 = memoryStorage({});
    st2.set = async () => { throw new Error("no"); };
    const ui2 = { shown: true, said: [], show(on) { this.shown = on; }, say(t, bad) { this.said.push([t, !!bad]); } };
    await createAllowSwitch(createSettingsStore(TOOLS, st2), ui2).set(true);
    assert.equal(ui2.shown, false);
    assert.deepEqual(ui2.said.at(-1), [ALLOW_SAVE_ERROR, true]);
    // turning it off fails while it is on: the box stays on and says so
    const st3 = memoryStorage({ [ALLOW_KEY]: true });
    const real = st3.set; st3.set = async () => { throw new Error("no"); };
    const ui3 = { shown: false, said: [], show(on) { this.shown = on; }, say(t, bad) { this.said.push([t, !!bad]); } };
    await createAllowSwitch(createSettingsStore(TOOLS, st3), ui3).set(false);
    assert.equal(ui3.shown, true, "the real state is still on");
    assert.equal(ui3.said.at(-1)[1], true);
    st3.set = real;
    // a read that fails afterwards: shown off
    const st4 = memoryStorage({ [ALLOW_KEY]: true }); st4.fail = true;
    const ui4 = { shown: true, said: [], show(on) { this.shown = on; }, say() {} };
    await createAllowSwitch(createSettingsStore(TOOLS, st4), ui4).load();
    assert.equal(ui4.shown, false);
  });

  await test("switch: the settings page text is true and complete, and the box starts off", () => {
    const html = readFileSync(ext("settings.html"), "utf-8");
    const box = /<input type="checkbox" id="allow-switch"[^>]*>/.exec(html)[0];
    assert.ok(!/checked/.test(box), "off in the markup");
    const section = html.slice(html.indexOf('id="allow-section"'), html.indexOf("</section>", html.indexOf('id="allow-section"')));
    for (const need of ["Allow changes to Salesforce", "Off by default", "every Salesforce org you open in this browser, production too", "previewed", "confirmation", "your own", "automation"]) {
      assert.ok(section.replace("shown to you first", "previewed").includes(need), need);
    }
  });

  await test("switch: no address, parameter or page can turn it on in the extension (the stand-in storage is refused there)", async () => {
    const saved = globalThis.chrome;
    try {
      globalThis.chrome = { runtime: { id: "abcdefghijklmnop" } };
      assert.throws(() => useDevStorage(memoryStorage({ [ALLOW_KEY]: true })), /not allowed inside the extension/);
      // inside the extension with no stored value: off, whatever an address says
      globalThis.chrome = { runtime: { id: "abc" }, storage: { local: memoryStorage({}) } };
      assert.equal(await readAllowChanges(), false);
      // a chrome object that throws when asked: cannot tell, so refused
      globalThis.chrome = { get runtime() { throw new Error("no"); } };
      assert.throws(() => useDevStorage(memoryStorage({ [ALLOW_KEY]: true })));
    } finally {
      if (saved === undefined) delete globalThis.chrome; else globalThis.chrome = saved;
    }
    useDevStorage(null);
    assert.equal(await readAllowChanges(), false, "no storage at all: off");
    // only the definition and the dev page may mention the stand-in; no released file reads the address for it
    for (const f of sourceFiles()) {
      const rel = path.relative(ext(), f).replace(/\\/g, "/");
      const text = readFileSync(f, "utf-8");
      if (rel !== "shared/menu-settings.js") assert.ok(!text.includes("useDevStorage"), `${rel} uses the stand-in storage`);
    }
  });

  // ---------- the block list ----------
  await test("block list: users, access, sharing, setup and sync objects are blocked by name; ordinary data and custom objects pass", () => {
    const ok = (n, extra = {}) => blockedReason(n, fakeDescribe(n, n, "a00", { custom: /__c$/.test(n), ...extra }));
    for (const n of ["Account", "Case", "Lead", "Contact", "Opportunity", "Task", "Event", "Product2", "Campaign", "OpportunityContactRole", "Site_Visit__c", "Group_Booking__c", "User_Story__c", "ns__Thing__c"]) assert.equal(ok(n), null, n);
    for (const n of CHANGEABLE_STANDARD) assert.equal(ok(n), null, n);
    const names = ["User", "UserLogin", "UserRole", "Profile", "PermissionSet", "PermissionSetAssignment", "PermissionSetGroup", "PermissionSetLicense", "UserPackageLicense", "Group", "GroupMember", "QueueSobject", "Queue",
      "IPAddressRange", "IframeWhiteListUrl", "AccountTeamMember", "OpportunityTeamMember", "PaymentGateway", "PrivacyPolicy", "NamespaceRegistry", "OmniProcess", "ExpressionSet", "DevopsPipeline", "DataAction", "MessagingChannel", "account", "ACCOUNT", "Account__Share", "AccountShare", "CaseShare", "Thing__Share", "Territory2", "UserTerritory2Association", "ObjectTerritory2Association", "ConnectedApplication", "OauthToken", "AuthSession", "LoginHistory", "NamedCredential", "ExternalCredential",
      "ApexClass", "ApexTrigger", "FlowDefinitionView", "FlowInterview", "CustomObject", "Foo__mdt", "Foo__e", "Foo__b", "Foo__x", "EmailTemplate", "EmailServicesFunction", "EacConfig", "ActivityCaptureConfig", "UserAppInfo",
      "Organization", "Network", "Site", "AccountHistory", "AccountFeed", "AccountChangeEvent", "ExternalCalendarSync", "Account; DELETE", "Ac count", "../User", "", null, undefined, 5];
    for (const n of names) assert.ok(blockedByName(n), String(n));
    for (const n of names.filter((x) => typeof x === "string" && /^[A-Za-z]\w*$/.test(x))) assert.ok(blockedReason(n, fakeDescribe(n, n, "a00")), n);
  });

  await test("block list: the allow list is the 46 named business objects, frozen; a listed object needs no page layouts, a custom one does", () => {
    assert.equal(CHANGEABLE_STANDARD.length, 46);
    assert.ok(Object.isFrozen(CHANGEABLE_STANDARD) && new Set(CHANGEABLE_STANDARD).size === 46);
    assert.throws(() => { CHANGEABLE_STANDARD.push("User"); }, TypeError);
    for (const n of ["Note", "CaseComment", "OpportunityLineItemSchedule", "PricebookEntry", "Account", "Event"]) assert.equal(blockedReason(n, fakeDescribe(n, n, "a00", { layoutable: false })), null, n);
    assert.match(blockedReason("Widget__c", fakeDescribe("Widget__c", "W", "a01", { custom: true, layoutable: false })), /no page layouts/);
    for (const n of ["Widget__mdt", "Widget__e", "Widget__x", "Widget__Share", "Widget__c__Share"]) assert.ok(blockedByName(n), n);
    assert.equal(blockedByName("Widget__c"), null);
    // the function for pages: never throws, says why
    assert.deepEqual(canChangeObject("Account", fakeDescribe()), { ok: true, why: null });
    for (const [n, d] of [["IPAddressRange", fakeDescribe("IPAddressRange")], ["Account", undefined], ["Account", null], [null, {}], [undefined, undefined], ["Account", { name: "Account", get fields() { throw new Error("x"); } }], ["Account", { ...fakeDescribe(), updateable: false, createable: false }], [{}, 5]]) {
      const r = canChangeObject(n, d);
      assert.equal(r.ok, false); assert.ok(r.why.length > 10 && !/\[object|undefined/.test(r.why), String(r.why));
    }
    assert.match(canChangeObject("IPAddressRange", fakeDescribe("IPAddressRange")).why, /only changes ordinary business records .* and custom objects/);
  });

  await test("block list: fails closed on the describe (no describe, not layoutable, custom setting, a property missing, wrong name)", () => {
    const good = fakeDescribe("Widget__c", "Widget", "a01", { custom: true });
    assert.equal(blockedReason("Widget__c", good), null);
    assert.match(blockedReason("Widget__c", undefined), /cannot be judged/);
    assert.match(blockedReason("Widget__c", null), /cannot be judged/);
    assert.match(blockedReason("Widget__c", { ...good, name: "Other__c" }), /cannot be judged/);
    assert.match(blockedReason("Widget__c", { ...good, layoutable: false }), /setup object/);
    const noLayout = { ...good }; delete noLayout.layoutable;
    assert.match(blockedReason("Widget__c", noLayout), /setup object/, "a missing property is blocked");
    assert.match(blockedReason("Widget__c", { ...good, layoutable: "true" }), /setup object/, "only exactly true");
    assert.match(blockedReason("Widget__c", { ...good, customSetting: true }), /custom setting/);
    assert.match(blockedReason("Widget__c", { ...good, queryable: false }), /cannot be read/);
    assert.match(blockedReason("Widget__c", { ...good, custom: false }), /named like a custom object/);
    assert.match(blockedReason("Widget__c", { ...good, fields: [] }), /fields could not be read/);
    assert.match(blockedReason("Account", { ...fakeDescribe("Account"), custom: true }), /unusual kind/);
    assert.match(blockedReason("Account", { ...fakeDescribe("Account"), queryable: false }), /cannot be read/);
    assert.match(blockedReason("Gadget", fakeDescribe("Gadget")), /only changes ordinary business records/, "an unknown standard object is refused even with a perfect describe");
    assert.deepEqual(Object.keys(NAMED_ACTIONS), ["unfreezeUser", "unlockUser", "addToEacConfiguration"], "only the three named actions exist");
  });

  await test("a blocked or unreadable object stops the preview before any record is read, whatever the caller asks", async () => {
    withSwitch(true);
    const org = createFakeOrg({ describes: { User: fakeDescribe("User", "User", "005"), Widget__mdt: fakeDescribe("Widget__mdt", "W", "m00"), Setupish: { ...fakeDescribe("Setupish", "Setupish", "s00"), layoutable: false } } });
    for (const object of ["User", "Widget__mdt", "Setupish", "NoSuchObject", "Profile", "Account; DROP"]) {
      assert.equal(await code(planUpdate(org.api, { object, changes: [{ id: fakeId("005", 1), values: { Name: "x" } }] })), "BLOCKED_OBJECT", object);
      assert.equal(await code(planCreate(org.api, { object, records: [{ Name: "x" }] })), "BLOCKED_OBJECT", object);
    }
    assert.equal(org.sends().length, 0);
    assert.ok(!org.log.some((l) => /FROM/.test(l.search)), "no record was read");
    assert.equal(await code(planUpdate(org.api, { object: "Account", action: "unfreeze-user", changes: [{ id: fakeId("001", 1), values: { Name: "x" } }] })), "UNKNOWN_ACTION");
  });

  // ---------- comparing values ----------
  await test("values: number formats, date-time notation, empty versus null, multi-select order, Id length, line breaks", () => {
    const same = [["double", 1, "1.0"], ["currency", "1,000.50", 1000.5], ["int", " 5 ", 5], ["percent", "5e1", 50],
      ["datetime", "2026-01-01T10:00:00.000+0000", "2026-01-01T10:00:00Z"], ["datetime", "2026-01-01T12:00:00+02:00", "2026-01-01T10:00:00.000Z"], ["datetime", "2026-01-01 10:00:00Z", "2026-01-01T10:00:00.000+00:00"],
      ["date", "2026-01-01", "2026-01-01T00:00:00.000Z"], ["time", "10:00:00.000Z", "10:00"], ["boolean", true, "TRUE"],
      ["string", null, ""], ["string", undefined, null], ["double", null, ""], ["multipicklist", "B;A;C", "a;b;c".toUpperCase()], ["multipicklist", "A; B", "B;A"],
      ["reference", "001000000000001", "001000000000001AAA"], ["textarea", "a\r\nb", "a\nb"], ["string", "x", "x"]];
    for (const [t, a, b] of same) assert.ok(sameValue(t, a, b), `${t}: ${a} = ${b}`);
    const differ = [["double", 1, "1.1"], ["double", "abc", "1"], ["string", "x", "X"], ["string", "", " "], ["string", "a", null], ["datetime", "2026-01-01T10:00:00Z", "2026-01-01T10:00:01Z"], ["boolean", true, false], ["boolean", true, "yes"],
      ["multipicklist", "A;B", "A;B;C"], ["date", "2026-01-01", "2026-01-02"], ["time", "10:00", "10:01"], ["reference", "001000000000001", "001000000000002"], ["double", 0, null]];
    for (const [t, a, b] of differ) assert.ok(!sameValue(t, a, b), `${t}: ${a} != ${b}`);
  });

  // ---------- preview ----------
  await test("preview: old and new value per field, unchanged fields dropped, missing and no-edit records marked with a reason", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: [...accounts(3), { Name: "ZZ Write same", Phone: "555", Industry: "Retail", AnnualRevenue: 1000 }], sandbox: true });
    const ids = idsOf(org);
    org.state.noEdit.add(ids[1]);
    const plan = await planUpdate(org.api, { object: "Account", changes: [
      { id: ids[0], values: { Phone: "555", Industry: "Energy", AnnualRevenue: "1,000.00" } },
      { id: ids[1], values: { Phone: "555" } },
      { id: fakeId("001", 99999), values: { Phone: "555" } },
      { id: ids[3], values: { Phone: "555", Industry: "Retail", AnnualRevenue: "1000.0" } },
      { id: ids[2], values: { Phone: "BAD", AnnualRevenue: "lots" } },
    ] });
    assert.deepEqual(plan.rows.map((r) => r.status), ["change", "blocked", "blocked", "unchanged", "blocked"]);
    assert.deepEqual(plan.rows[0].fields.map((f) => [f.field, f.label, f.oldText, f.newText]), [["Phone", "Phone", "1000", "555"], ["Industry", "Industry", "", "Energy"], ["AnnualRevenue", "Annual Revenue", "", "1000"]]);
    assert.match(plan.rows[1].reason, /edit access/);
    assert.match(plan.rows[2].reason, /Not found/);
    assert.equal(plan.rows[0].name, "ZZ Write 1");
    assert.match(plan.rows[4].reason, /needs a number/);
    assert.deepEqual(plan.counts, { total: 5, toSave: 1, unchanged: 1, blocked: 3 });
    assert.deepEqual(plan.confirm, { count: 1, needsOrgName: false, orgName: "Acme Test Org" });
    assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.rows[0].fields[0]));
    assert.equal(org.sends().length, 0, "a preview sends nothing");
    assert.ok(org.log.every((l) => l.method === "GET"));
  });

  await test("preview: the field and Id checks (unknown or read-only fields, wrong object Id, duplicates, too long, empty required, switch)", async () => {
    const sw = withSwitch(true);
    const org = createFakeOrg({ records: accounts(2) });
    const [a, b] = idsOf(org);
    const pre = org.log.length;
    for (const [values, id, want] of [[{ Nope: 1 }, a, "BAD_FIELD"], [{ Id: "x" }, a, "BAD_FIELD"], [{ CreatedDate: "2026-01-01" }, a, "BAD_FIELD"], [{ "Phone; DELETE": 1 }, a, "BAD_FIELD"], [{ Phone: 1 }, "not-an-id", "BAD_ID"], [{ Phone: 1 }, fakeId("003", 1), "BAD_ID"], [{}, a, "NOTHING"]]) {
      assert.equal(await code(planUpdate(org.api, { object: "Account", changes: [{ id, values }] })), want, JSON.stringify(values));
    }
    assert.equal(await code(planUpdate(org.api, { object: "Account", changes: [{ id: a, values: { Phone: "1" } }, { id: a.slice(0, 15), values: { Phone: "1" } }] })), "BAD_ID", "the same record twice");
    assert.equal(await code(planUpdate(org.api, { object: "Account", changes: [] })), "NOTHING");
    const p = await planUpdate(org.api, { object: "Account", changes: [{ id: a, values: { Name: "" } }, { id: b, values: { Name: "x".repeat(81) } }] });
    assert.match(p.rows[0].reason, /cannot be empty/);
    assert.match(p.rows[1].reason, /never shortens/);
    sw.data.allowChanges = false;
    assert.equal(await code(planUpdate(org.api, { object: "Account", changes: [{ id: a, values: { Phone: "1" } }] })), "SWITCH_OFF");
    assert.equal(org.sends().length, 0);
    assert.ok(org.log.length >= pre);
  });

  await test("preview: 2,000 records are allowed, 2,001 are refused with a sentence and nothing is read", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(2000) });
    const ids = idsOf(org);
    const plan = await planUpdate(org.api, { object: "Account", changes: phones(ids) });
    assert.equal(plan.counts.toSave, 2000);
    const before = org.log.length;
    const extra = [...ids, fakeId("001", 5000)];
    try { await planUpdate(org.api, { object: "Account", changes: phones(extra) }); assert.fail("no refusal"); } catch (e) {
      assert.equal(e.code, "TOO_MANY");
      assert.match(e.plain, /At most 2,000 records can be changed in one run, and this has 2,001\./);
    }
    assert.equal(org.log.length, before, "no request at all for the refused run");
    assert.equal(MAX_PER_RUN, 2000);
  });

  // ---------- the confirmation ----------
  await test("confirm: exact number, org name needed unless a sandbox (trim, ignore case), an unreadable org is refused", async () => {
    withSwitch(true);
    const prod = createFakeOrg({ records: accounts(3), sandbox: false, orgName: "Acme Corp" });
    const plan = await planUpdate(prod.api, { object: "Account", changes: phones(idsOf(prod)) });
    assert.deepEqual(plan.confirm, { count: 3, needsOrgName: true, orgName: "Acme Corp" });
    const c = (count, orgName) => checkConfirmation(plan, { count, orgName }).ok;
    assert.equal(c("3", "acme corp"), true);
    assert.equal(c(" 3 ", "  ACME CORP  "), true);
    for (const [n, o] of [["2", "Acme Corp"], ["03", "Acme Corp"], ["3.0", "Acme Corp"], ["", "Acme Corp"], ["3", ""], ["3", "Acme"], ["3", "Acme Corp Inc"], [3, "Acme Corp"], ["3", undefined], [undefined, undefined]]) assert.equal(c(n, o), false, `${n} / ${o}`);
    assert.equal(await code(savePlan(plan, { count: "3", orgName: "wrong" })), "NOT_CONFIRMED");
    assert.equal(await code(savePlan(plan, { count: "2", orgName: "Acme Corp" })), "NOT_CONFIRMED");
    assert.equal(prod.sends().length, 0, "nothing sent for a wrong confirmation");
    const sbx = createFakeOrg({ records: accounts(3), sandbox: true });
    const sp = await planUpdate(sbx.api, { object: "Account", changes: phones(idsOf(sbx)) });
    assert.equal(sp.confirm.needsOrgName, false);
    assert.equal(checkConfirmation(sp, { count: "3" }).ok, true);
    assert.equal(checkConfirmation(sp, { count: "3x" }).ok, false);
    const unk = createFakeOrg({ records: accounts(3), sandbox: "unreadable" });
    assert.equal(await code(planUpdate(unk.api, { object: "Account", changes: phones(idsOf(unk)) })), "NO_IDENTITY", "an org that cannot be read is not treated as production");
    assert.equal(await code(planCreate(unk.api, { object: "Account", records: [{ Name: "ZZ Write x" }] })), "NO_IDENTITY");
    assert.match(await (async () => { try { await planUpdate(unk.api, { object: "Account", changes: phones(idsOf(unk)) }); } catch (e) { return e.plain; } })(), /could not tell which org this is/);
    assert.equal(checkConfirmation({}, { count: "3" }).ok, false);
  });

  await test("a plan used twice, copied, or made by hand is refused and sends nothing", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(3) });
    const changes = phones(idsOf(org));
    const plan = await planUpdate(org.api, { object: "Account", changes });
    for (const fake of [{ ...plan }, JSON.parse(JSON.stringify(plan)), structuredClone(plan), Object.create(plan), { kind: "update", object: "Account", confirm: { count: 3, needsOrgName: false }, rows: plan.rows, counts: plan.counts, org: plan.org }, null, undefined, "plan"]) {
      assert.equal(await code(savePlan(fake, { count: "3" })), "NOT_A_PLAN");
    }
    assert.equal(org.sends().length, 0);
    assert.throws(() => { plan.rows[0].fields[0].new = "hacked"; }, TypeError, "a plan cannot be edited");
    assert.throws(() => { plan.confirm.count = 1; }, TypeError);
    const r = await savePlan(plan, { count: "3" });
    assert.equal(r.summary.saved, 3);
    assert.equal(await code(savePlan(plan, { count: "3" })), "PLAN_USED");
    assert.equal(org.sends().length, 1, "the second try sent nothing");
  });

  await test("a run cannot be started twice: a double click, Enter twice, or two panels", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(450) });
    const plan = await planUpdate(org.api, { object: "Account", changes: phones(idsOf(org)) });
    const org2 = createFakeOrg({ records: accounts(3) });
    const plan2 = await planUpdate(org2.api, { object: "Account", changes: phones(idsOf(org2)) });
    const first = savePlan(plan, { count: "450" });
    const results = await Promise.allSettled([savePlan(plan, { count: "450" }), savePlan(plan2, { count: "3" }), savePlan(plan, { count: "450" })]);
    assert.deepEqual(results.map((r) => r.reason?.code), ["PLAN_USED", "RUN_ACTIVE", "PLAN_USED"]);
    const r = await first;
    assert.equal(r.summary.saved, 450);
    assert.equal(org.sends().length, 3, "200 + 200 + 50, once");
    assert.equal(org2.sends().length, 0);
    assert.equal((await savePlan(plan2, { count: "3" })).summary.saved, 3, "after the run ends another may start");
  });

  // ---------- saving ----------
  await test("save: the request is the one fixed PATCH with the fixed headers; 200, 201 and 450 records go in groups of at most 200", async () => {
    withSwitch(true);
    for (const [n, groups] of [[1, [1]], [200, [200]], [201, [200, 1]], [450, [200, 200, 50]]]) {
      const org = createFakeOrg({ records: accounts(n) });
      const plan = await planUpdate(org.api, { object: "Account", changes: phones(idsOf(org), "777") });
      const r = await savePlan(plan, { count: String(n) });
      const sent = org.sends();
      assert.deepEqual(sent.map((l) => body(l).records.length), groups, `${n} records`);
      for (const l of sent) {
        assert.equal(l.method, "PATCH");
        assert.equal(l.path, "/services/data/v67.0/composite/sobjects");
        assert.equal(l.search, "");
        assert.deepEqual(Object.keys(l.headers).sort(), ["Accept", "Authorization", "Content-Type", "Sforce-Auto-Assign"]);
        assert.equal(l.headers["Sforce-Auto-Assign"], "FALSE");
        assert.equal(l.headers["Content-Type"], "application/json");
        const b = body(l);
        assert.equal(b.allOrNone, false);
        assert.deepEqual(Object.keys(b).sort(), ["allOrNone", "records"]);
        for (const rec of b.records) assert.deepEqual(Object.keys(rec).sort(), ["Phone", "attributes", "id"]);
      }
      assert.equal(r.summary.saved, n);
      assert.ok([...org.records.values()].every((x) => x.Phone === "777"));
    }
  });

  await test("save: Salesforce's refusals are shown in plain words with its own message and field (validation rule, required field, lock, duplicate rule)", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: [...accounts(4), { Name: "ZZ Write locked", locked: true }],
      refuse: (rec, v) => (v.Industry === "DUP" ? { statusCode: "DUPLICATES_DETECTED", message: "Use one of these records?", fields: [] } : v.Phone === "BAD" ? { statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "Phone must be a real number.", fields: ["Phone"] } : rec.locked ? { statusCode: "ENTITY_IS_LOCKED", message: "entity is locked", fields: [] } : v.Description === "REQ" ? { statusCode: "REQUIRED_FIELD_MISSING", message: "Required fields are missing: [Rating]", fields: ["Rating"] } : null) });
    const ids = idsOf(org);
    const plan = await planUpdate(org.api, { object: "Account", changes: [
      { id: ids[0], values: { Phone: "BAD" } }, { id: ids[1], values: { Description: "REQ" } }, { id: ids[2], values: { Industry: "DUP" } }, { id: ids[3], values: { Phone: "9" } }, { id: ids[4], values: { Phone: "9" } }] });
    const r = await savePlan(plan, { count: "5" });
    assert.deepEqual(r.rows.map((x) => x.status), ["failed", "failed", "failed", "saved", "failed"]);
    assert.match(r.rows[0].reason, /validation rule/);
    assert.equal(r.rows[0].message, "Phone must be a real number.");
    assert.deepEqual(r.rows[0].salesforceFields, ["Phone"]);
    assert.match(r.rows[1].reason, /required field is empty/);
    assert.deepEqual(r.rows[1].salesforceFields, ["Rating"]);
    assert.match(r.rows[2].reason, /duplicate rule .* refused this save/);
    assert.match(r.rows[2].reason, /does not get around duplicate rules/);
    assert.match(r.rows[4].reason, /locked/);
    assert.equal(r.summary.saved, 1);
    assert.equal(org.sends().length, 1);
  });

  await test("save: a record changed since the preview is not sent (a field being changed, or only the modified stamp); equal values in other notation are not a change", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(5, { LastCall__c: "2026-02-01T10:00:00.000+0000", Tags__c: "A;B" }) });
    const ids = idsOf(org);
    const plan = await planUpdate(org.api, { object: "Account", changes: ids.map((id) => ({ id, values: { Phone: "555", LastCall__c: "2026-03-01T10:00:00Z" } })) });
    assert.equal(plan.counts.toSave, 5);
    org.records.get(ids[0]).Phone = "changed by someone";           // a field being changed
    org.records.get(ids[1]).Description = "other field";           // another field: the modified stamp moves
    org.records.get(ids[1]).SystemModstamp = "2026-01-05T10:00:00.000+0000";
    org.records.get(ids[2]).LastCall__c = "2026-02-01T10:00:00Z";  // the same moment in other notation: no change
    org.records.get(ids[3]).Phone = "1003";                        // set back to the same value: no change (same stamp)
    const r = await savePlan(plan, { count: "5" });
    assert.deepEqual(r.rows.map((x) => x.status), ["changed", "changed", "saved", "saved", "saved"]);
    assert.equal(r.rows[0].reason, "Changed since the preview (by someone else or by your org's automation), not saved.");
    assert.deepEqual(body(org.sends()[0]).records.map((x) => x.id), ids.slice(2));
    assert.equal(org.records.get(ids[0]).Phone, "changed by someone", "that record was not touched");
    assert.equal(r.summary.changed, 2);
    // a record deleted since the preview
    const org2 = createFakeOrg({ records: accounts(2) });
    const ids2 = idsOf(org2);
    const p2 = await planUpdate(org2.api, { object: "Account", changes: phones(ids2) });
    org2.records.delete(ids2[1]);
    const r2 = await savePlan(p2, { count: "2" });
    assert.deepEqual(r2.rows.map((x) => x.status), ["saved", "failed"]);
    assert.match(r2.rows[1].reason, /no longer be found/);
  });

  await test("save: three groups in a row with problems stop the run; the rest is reported as not sent; a good group resets the count", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(1000) });
    const plan = await planUpdate(org.api, { object: "Account", changes: phones(idsOf(org), "BAD") });
    const r = await savePlan(plan, { count: "1000" });
    assert.equal(org.sends().length, 3);
    assert.deepEqual([r.summary.failed, r.summary.notsent, r.summary.saved], [600, 400, 0]);
    assert.match(r.stopped, /3 groups in a row had problems/);
    assert.match(r.rows[999].reason, /^Not sent: 3 groups in a row/);
    // two bad groups, a good one, two bad ones: no stop
    const org2 = createFakeOrg({ records: accounts(1000) });
    const ids2 = idsOf(org2);
    const ch = ids2.map((id, i) => ({ id, values: { Phone: i < 400 || (i >= 600 && i < 1000) ? "BAD" : "1" } }));
    const r2 = await savePlan(await planUpdate(org2.api, { object: "Account", changes: ch }), { count: "1000" });
    assert.equal(org2.sends().length, 5);
    assert.equal(r2.stopped, null);
    assert.equal(r2.summary.saved, 200);
  });

  await test("save: the switch is read before every request; off or unreadable mid-run sends nothing more", async () => {
    const sw = withSwitch(true);
    const org = createFakeOrg({ records: accounts(450), beforeApply: (n) => { if (n === 1) sw.data.allowChanges = false; } });
    const plan = await planUpdate(org.api, { object: "Account", changes: phones(idsOf(org)) });
    const r = await savePlan(plan, { count: "450" });
    assert.equal(org.sends().length, 1, "only the first group went");
    assert.deepEqual([r.summary.saved, r.summary.notsent], [200, 250]);
    assert.match(r.stopped, /turned off in Settings/);
    // unreadable in the middle of a run
    const sw2 = withSwitch(true);
    const org2 = createFakeOrg({ records: accounts(450), beforeApply: (n) => { if (n === 1) sw2.fail = true; } });
    const r2 = await savePlan(await planUpdate(org2.api, { object: "Account", changes: phones(idsOf(org2)) }), { count: "450" });
    assert.equal(org2.sends().length, 1);
    assert.equal(r2.summary.notsent, 250);
    // off in the moment between reading the records again and sending: not even the first request goes
    const sw3 = withSwitch(true);
    const org3 = createFakeOrg({ records: accounts(10) });
    const p3 = await planUpdate(org3.api, { object: "Account", changes: phones(idsOf(org3)) });
    sw3.limit = sw3.reads + 1; // the check at the top of the group passes, the one right before the request fails
    const r3 = await savePlan(p3, { count: "10" });
    assert.equal(org3.sends().length, 0);
    assert.equal(r3.summary.notsent, 10);
    // off before the run even starts
    const sw4 = withSwitch(true);
    const org4 = createFakeOrg({ records: accounts(3) });
    const p4 = await planUpdate(org4.api, { object: "Account", changes: phones(idsOf(org4)) });
    sw4.data.allowChanges = false;
    assert.equal((await savePlan(p4, { count: "3" })).summary.notsent, 3);
    assert.equal(org4.sends().length, 0);
  });

  await test("save: stops when the signed-in user or the org is not the one from the preview", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(3) });
    const plan = await planUpdate(org.api, { object: "Account", changes: phones(idsOf(org)) });
    org.state.user = fakeId("005", 2);
    const r = await savePlan(plan, { count: "3" });
    assert.match(r.stopped, /user or the org is not the one from the preview/);
    assert.equal(org.sends().length, 0);
    const org2 = createFakeOrg({ records: accounts(3) });
    const p2 = await planUpdate(org2.api, { object: "Account", changes: phones(idsOf(org2)) });
    org2.state.org = fakeId("00D", 2);
    assert.match((await savePlan(p2, { count: "3" })).stopped, /not the one from the preview/);
    assert.equal(org2.sends().length, 0);
  });

  await test("save: the Stop button stops between groups", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(450) });
    const plan = await planUpdate(org.api, { object: "Account", changes: phones(idsOf(org)) });
    let groups = 0;
    const r = await savePlan(plan, { count: "450" }, { onProgress: (p) => { if (p.phase === "group") groups++; }, shouldStop: () => groups >= 1 });
    assert.equal(org.sends().length, 1);
    assert.deepEqual([r.summary.saved, r.summary.notsent], [200, 250]);
    assert.match(r.stopped, /pressed Stop/);
  });

  await test("save: an answer that is lost is unknown, not a failure; updates are read again; nothing is ever sent twice", async () => {
    withSwitch(true);
    // saved, but the answer never came
    const org = createFakeOrg({ records: accounts(450), script: ["lose"] });
    const r = await savePlan(await planUpdate(org.api, { object: "Account", changes: phones(idsOf(org)) }), { count: "450" });
    assert.equal(org.sends().length, 1, "never sent again");
    assert.equal(r.summary.saved, 200);
    assert.match(r.rows[0].reason, /found by reading the record again/);
    assert.equal(r.summary.notsent, 250);
    assert.match(r.stopped, /did not arrive/);
    // not saved, answer lost: unknown, with the old value still there
    const org2 = createFakeOrg({ records: accounts(3), script: ["lose-unsaved"] });
    const r2 = await savePlan(await planUpdate(org2.api, { object: "Account", changes: phones(idsOf(org2)) }), { count: "3" });
    assert.equal(r2.summary.unknown, 3);
    assert.match(r2.rows[0].reason, /We do not know whether this was saved/);
    assert.match(r2.rows[0].reason, /still has the old values/);
    assert.equal(org2.sends().length, 1);
    // the answer is an error page, or a server error: unknown
    for (const step of [{ http: 500, text: "<html>oops</html>" }, { http: 502, text: "" }, { http: 200, text: "not json" }, { http: 200, text: "[]" }, { http: 404, text: "<html>" }]) {
      const o = createFakeOrg({ records: accounts(2), script: [step] });
      const rr = await savePlan(await planUpdate(o.api, { object: "Account", changes: phones(idsOf(o)) }), { count: "2" });
      assert.equal(rr.summary.unknown, 2, JSON.stringify(step));
      assert.equal(o.sends().length, 1);
    }
    // the records cannot be read again either
    const org3 = createFakeOrg({ records: accounts(2), script: ["lose"], failReads: { afterSends: 1 } });
    const r3 = await savePlan(await planUpdate(org3.api, { object: "Account", changes: phones(idsOf(org3)) }), { count: "2" });
    assert.match(r3.rows[0].reason, /could not be read again either/);
    // a timeout counts as a lost answer
    const org4 = createFakeOrg({ records: accounts(2) });
    const realFetch = org4.api.fetch;
    org4.api.fetch = (url, init) => (init?.method === "PATCH" ? new Promise((_, reject) => init.signal.addEventListener("abort", () => reject(new Error("aborted")))) : realFetch(url, init));
    const r4 = await savePlan(await planUpdate(org4.api, { object: "Account", changes: phones(idsOf(org4)) }), { count: "2" }, { timeoutMs: 30 });
    assert.equal(r4.summary.unknown, 2);
  });

  await test("save: an expired login stops the run with nothing changed; a whole-request refusal counts as a bad group", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(450), script: [{ http: 401, body: [{ message: "Session expired", errorCode: "INVALID_SESSION_ID" }] }] });
    const r = await savePlan(await planUpdate(org.api, { object: "Account", changes: phones(idsOf(org)) }), { count: "450" });
    assert.equal(org.sends().length, 1);
    assert.match(r.stopped, /login expired/);
    assert.deepEqual([r.summary.failed, r.summary.notsent], [200, 250]);
    assert.match(r.rows[0].reason, /nothing in this group was saved/);
    const org2 = createFakeOrg({ records: accounts(450), script: [{ http: 400, body: [{ message: "Bad body", errorCode: "JSON_PARSER_ERROR" }] }, "ok", "ok"] });
    const r2 = await savePlan(await planUpdate(org2.api, { object: "Account", changes: phones(idsOf(org2)) }), { count: "450" });
    assert.equal(org2.sends().length, 3, "the run goes on after one refused group");
    assert.deepEqual([r2.summary.failed, r2.summary.saved], [200, 250]);
    assert.equal(r2.rows[0].message, "Bad body");
  });

  await test("save: the records are read again before each group (a read that fails stops the run and nothing is sent)", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(5), failReads: { afterSends: 0 } });
    const plan = await planUpdate(org.api, { object: "Account", changes: phones(idsOf(org)) }).catch((e) => e);
    // the preview itself cannot read: it fails as a whole
    assert.ok(plan instanceof Error);
    const org2 = createFakeOrg({ records: accounts(5) });
    const real = org2.api.fetch;
    let down = false;
    org2.api.fetch = (url, init) => (down && /FROM%20Account|FROM\+Account/.test(url) && init?.method === undefined ? Promise.resolve({ ok: false, status: 503, text: async () => "[]" }) : real(url, init));
    const p2 = await planUpdate(org2.api, { object: "Account", changes: phones(idsOf(org2)) });
    down = true; // reads fail from now on
    const r = await savePlan(p2, { count: "5" });
    assert.equal(org2.sends().length, 0);
    assert.match(r.stopped, /could not be read again/);
  });

  await test("create: preview marks missing required fields, save sends one fixed POST, results carry the new Ids; a lost answer is never sent again", async () => {
    withSwitch(true);
    const org = createFakeOrg({});
    const plan = await planCreate(org.api, { object: "Account", records: [{ Name: "ZZ Write new 1", Phone: "1" }, { Phone: "2" }, { Name: "ZZ Write new 3", Phone: "BAD" }, { Name: "ZZ Write new 4" }] });
    assert.deepEqual(plan.rows.map((r) => r.status), ["change", "blocked", "change", "change"]);
    assert.match(plan.rows[1].reason, /Required: Account Name/);
    assert.equal(plan.rows[0].name, "ZZ Write new 1");
    assert.equal(plan.confirm.count, 3);
    const r = await savePlan(plan, { count: "3" });
    const l = org.sends()[0];
    assert.equal(l.method, "POST");
    assert.equal(l.path, "/services/data/v67.0/composite/sobjects");
    assert.equal(l.headers["Sforce-Auto-Assign"], "FALSE");
    assert.deepEqual(body(l).records.map((x) => Object.keys(x).sort()), [["Phone", "Name", "attributes"].sort(), ["Name", "Phone", "attributes"].sort(), ["Name", "attributes"]]);
    assert.deepEqual(r.rows.map((x) => x.status), ["saved", "skipped", "failed", "saved"]);
    assert.ok(r.rows[0].newId && r.rows[3].newId && r.rows[2].newId === null);
    assert.equal(org.records.size, 2);
    const csv = resultsCsv(plan, r);
    assert.ok(csv.includes(r.rows[0].newId) && csv.includes("Saved") && csv.includes("Not saved") && csv.includes("Skipped"));
    // lost answer on a create
    const org2 = createFakeOrg({ script: ["lose"] });
    const p2 = await planCreate(org2.api, { object: "Account", records: [{ Name: "ZZ Write a" }, { Name: "ZZ Write b" }] });
    const r2 = await savePlan(p2, { count: "2" });
    assert.equal(r2.summary.unknown, 2);
    assert.match(r2.rows[0].reason, /Nothing was sent again\. Look in Salesforce/);
    assert.equal(org2.sends().length, 1);
    assert.equal(org2.records.size, 2, "they were in fact created; the tool did not know, and did not send again");
  });

  await test("create: 200, 201 records go in groups of at most 200; a Case owner is left to Salesforce's assignment switch (header FALSE)", async () => {
    withSwitch(true);
    for (const [n, groups] of [[200, [200]], [201, [200, 1]]]) {
      const org = createFakeOrg({});
      const r = await savePlan(await planCreate(org.api, { object: "Account", records: Array.from({ length: n }, (_, i) => ({ Name: `ZZ Write c${i}` })) }), { count: String(n) });
      assert.deepEqual(org.sends().map((l) => body(l).records.length), groups);
      assert.equal(r.summary.saved, n);
      assert.ok(org.sends().every((l) => l.headers["Sforce-Auto-Assign"] === "FALSE"));
    }
  });

  // ---------- strict values ----------
  /** The preview of one change of one field of one record: the row, so a test can read its status, reason and new value. */
  const oneRow = async (field, value, extra = {}, rec = {}) => {
    const org = createFakeOrg({ records: [{ Name: "ZZ Write v", ...rec }], ...extra });
    const plan = await planUpdate(org.api, { object: "Account", changes: [{ id: idsOf(org)[0], values: { [field]: value } }] });
    return { row: plan.rows[0], plan, org };
  };

  await test("values: a date must be exactly YYYY-MM-DD and a real day; a date-time ISO with a zone and real; a time real; nothing is guessed", async () => {
    withSwitch(true);
    for (const [v, want] of [["2026-09-12", "2026-09-12"], ["2028-02-29", "2028-02-29"], [" 2026-12-31 ", "2026-12-31"]]) assert.equal((await oneRow("RenewalDate__c", v)).row.fields[0].new, want, v);
    for (const v of ["09/12/2026", "12.09.2026", "2026-9-12", "2026-02-31", "2027-02-29", "2026-13-01", "2026-00-10", "2026-04-31", "2026-09-12T10:00:00Z", "12 Sep 2026", "tomorrow", 20260912]) {
      const { row } = await oneRow("RenewalDate__c", v);
      assert.equal(row.status, "blocked", String(v));
      assert.match(row.reason, /YYYY-MM-DD/, String(v));
    }
    for (const [v, want] of [["2026-09-12T14:30:00Z", "2026-09-12T14:30:00.000Z"], ["2026-09-12T14:30:00+02:00", "2026-09-12T12:30:00.000Z"], ["2026-09-12T14:30:00.5+0200", "2026-09-12T12:30:00.500Z"], ["2026-09-12T14:30Z", "2026-09-12T14:30:00.000Z"]]) assert.equal((await oneRow("LastCall__c", v)).row.fields[0]?.new, want, v);
    for (const v of ["2026-09-12T14:30:00", "2026-09-12 14:30:00", "2026-09-12", "09/12/2026 10:00", "2026-02-31T10:00:00Z", "2026-09-12T25:00:00Z", "2026-09-12T10:61:00Z", "2026-09-12T10:00:00+25:00", "2026-09-12T10:00:00+02", "nope"]) {
      const { row } = await oneRow("LastCall__c", v);
      assert.equal(row.status, "blocked", v);
      assert.match(row.reason, /time zone, written like 2026-09-12T14:30:00Z/, v);
    }
    for (const [v, want] of [["10:00", "10:00:00.000Z"], ["23:59:59.5", "23:59:59.500Z"], ["08:05:00Z", "08:05:00.000Z"]]) assert.equal((await oneRow("Hour__c", v)).row.fields[0].new, want, v);
    for (const v of ["24:00", "10:60", "10", "10:00 PM", "9:00", "10:00:61"]) { const { row } = await oneRow("Hour__c", v); assert.equal(row.status, "blocked", v); assert.match(row.reason, /HH:MM/, v); }
    // values that come from Salesforce are still compared tolerantly
    assert.ok(sameValue("datetime", "2026-01-01T10:00:00.000+0000", "2026-01-01 10:00:00Z") && sameValue("date", "2026-01-01T00:00:00.000Z", "2026-01-01"));
    // a create is just as strict
    const org = createFakeOrg({});
    const p = await planCreate(org.api, { object: "Account", records: [{ Name: "ZZ Write d", RenewalDate__c: "09/12/2026" }] });
    assert.equal(p.rows[0].status, "blocked");
  });

  await test("numbers: never rounded; decimals above scale, digits above precision, decimals for an int and a lone '1,234' are refused; unmistakable '1,234.56' is read", async () => {
    withSwitch(true);
    const num = async (field, v, rec) => (await oneRow(field, v, {}, rec)).row;
    for (const [field, v, want] of [["AnnualRevenue", "1,234.56", 1234.56], ["AnnualRevenue", "1,234,567", 1234567], ["AnnualRevenue", "1234.50", 1234.5], ["AnnualRevenue", 12.5, 12.5], ["AnnualRevenue", "-0.10", -0.1], ["AnnualRevenue", "007", 7], ["AnnualRevenue", "10.00", 10], ["NumberOfEmployees", "12.0", 12], ["NumberOfEmployees", "1,234,567", 1234567], ["Ratio__c", "123.45", 123.45], ["Ratio__c", "0.07", 0.07], ["Ratio__c", 0.3, 0.3]]) {
      const row = await num(field, v);
      assert.equal(row.fields[0]?.new, want, `${field} ${v}: ${row.reason}`);
    }
    const refused = [["AnnualRevenue", "1.005", /allows 2 decimal places, and "1.005" has 3/], ["AnnualRevenue", 0.001, /has 3/], ["NumberOfEmployees", "5.5", /whole number/], ["NumberOfEmployees", 2.5, /whole number/], ["NumberOfEmployees", "123456789", /allows 8 digits before the decimal point/],
      ["Ratio__c", "1234.5", /allows 3 digits before/], ["Ratio__c", "1.234", /has 3/], ["AnnualRevenue", "1,234", /could mean 1234 or 1\.234\. Write it without a comma/], ["AnnualRevenue", "12,5", /needs a number/], ["AnnualRevenue", "1.234,56", /needs a number/], ["AnnualRevenue", "1,23,456", /needs a number/],
      ["AnnualRevenue", "1e3", /needs a number/], ["AnnualRevenue", "12 000", /needs a number/], ["AnnualRevenue", "$5", /needs a number/], ["AnnualRevenue", "5%", /needs a number/], ["AnnualRevenue", NaN, /needs a number/]];
    for (const [field, v, re] of refused) { const row = await num(field, v); assert.equal(row.status, "blocked", `${field} ${v}`); assert.match(row.reason, re, `${field} ${v}`); }
    // counting is on the text, so floating point cannot fool it: 1.1 * 3 is 3.3000000000000003 as a number
    assert.equal((await num("AnnualRevenue", "3.30")).fields[0].new, 3.3);
    assert.equal((await num("AnnualRevenue", String(1.1 * 3))).status, "blocked");
    // an existing stored value with more decimals than the field allows still compares properly
    const stored = await oneRow("AnnualRevenue", "2.5678", {}, { AnnualRevenue: 2.5678 });
    assert.equal(stored.row.status, "unchanged", "setting the value it already has is no change, and not a refusal");
    const other = await oneRow("AnnualRevenue", "2.57", {}, { AnnualRevenue: 2.5678 });
    assert.equal(other.row.status, "change");
    assert.ok(sameValue("currency", "2.5678", 2.5678) && !sameValue("currency", "2.5678", "2.57"));
    // a field with no precision in its describe (some standard fields) is not limited by it
    const org = createFakeOrg({ records: [{ Name: "ZZ Write n" }], describes: {} });
    org.describes.Account.fields.find((f) => f.name === "AnnualRevenue").precision = 0;
    const pl = await planUpdate(org.api, { object: "Account", changes: [{ id: idsOf(org)[0], values: { AnnualRevenue: "1.23456" } }] });
    assert.equal(pl.rows[0].fields[0].new, 1.23456);
    const pl2 = await planUpdate(org.api, { object: "Account", changes: [{ id: idsOf(org)[0], values: { AnnualRevenue: "1234567890.123456" } }] });
    assert.match(pl2.rows[0].reason, /more digits than this tool can send exactly/);
  });

  await test("text: Salesforce trims spaces at both ends, so the preview says the trimmed value and a spaces-only difference is no change", async () => {
    withSwitch(true);
    const a = await oneRow("Phone", "  555 1  ", {}, { Phone: "000" });
    assert.equal(a.row.fields[0].new, "555 1");
    assert.equal((await oneRow("Phone", "555 1 ", {}, { Phone: "555 1" })).row.status, "unchanged");
    assert.equal((await oneRow("Description", " x\n ", {}, { Description: "x" })).row.status, "unchanged");
    assert.equal((await oneRow("Phone", "   ", {}, { Phone: "000" })).row.fields[0].new, null, "only spaces is empty");
    assert.match((await oneRow("Name", "   ")).row.reason, /cannot be empty/);
    assert.equal((await oneRow("Name", " " + "x".repeat(80) + " ")).row.status, "change", "the length check is on the trimmed text");
    assert.equal((await oneRow("Name", "x".repeat(81))).row.status, "blocked");
    // the lost-answer check: saved as the trimmed value counts as saved
    withSwitch(true);
    const org = createFakeOrg({ records: [{ Name: "ZZ Write t", Phone: "1" }], script: ["lose"] });
    const r = await savePlan(await planUpdate(org.api, { object: "Account", changes: [{ id: idsOf(org)[0], values: { Phone: " 555 " } }] }), { count: "1" });
    assert.equal(r.rows[0].status, "saved");
    assert.equal(org.sends().length, 1);
    assert.equal(JSON.parse(org.sends()[0].body).records[0].Phone, "555");
  });

  await test("save: every error Salesforce gives for a record is kept (message and fields), in the result and in both files; a refused whole request keeps all too", async () => {
    withSwitch(true);
    const two = [{ statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "Phone must be a real number.", fields: ["Phone"] }, { statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "Industry is needed for this rating.", fields: ["Industry", "Rating"] }, { statusCode: "REQUIRED_FIELD_MISSING", message: "Required fields are missing: [Rating]", fields: ["Rating"] }];
    const org = createFakeOrg({ records: accounts(2), refuse: (rec, v) => (v.Phone === "BAD" ? two : null) });
    const [a, b] = idsOf(org);
    const plan = await planUpdate(org.api, { object: "Account", changes: [{ id: a, values: { Phone: "BAD" } }, { id: b, values: { Phone: "7" } }] });
    const r = await savePlan(plan, { count: "2" });
    const row = r.rows[0];
    assert.equal(row.errors.length, 3);
    assert.deepEqual(row.errors.map((e) => e.message), two.map((e) => e.message));
    assert.deepEqual(row.errors[1].fields, ["Industry", "Rating"]);
    assert.equal(row.errors[0].code, "FIELD_CUSTOM_VALIDATION_EXCEPTION");
    assert.deepEqual(row.salesforceFields, ["Phone", "Industry", "Rating"]);
    assert.equal(row.message, "Phone must be a real number. | Industry is needed for this rating. | Required fields are missing: [Rating]");
    assert.match(row.reason, /validation rule .* required field is empty/);
    assert.deepEqual(r.rows[1].errors, []);
    const line = parseCsv(resultsCsv(plan, r).slice(1)).find((x) => x[0] === a);
    assert.equal(line[7], "Phone must be a real number. (field: Phone) | Industry is needed for this rating. (field: Industry, Rating) | Required fields are missing: [Rating] (field: Rating)");
    assert.equal(line[8], "Phone; Industry; Rating");
    assert.ok(Object.isFrozen(r.rows[0].errors[0]));
    // creates, too
    const org2 = createFakeOrg({ refuse: () => two });
    const p2 = await planCreate(org2.api, { object: "Account", records: [{ Name: "ZZ Write e" }] });
    const r2 = await savePlan(p2, { count: "1" });
    assert.equal(r2.rows[0].errors.length, 3);
    assert.ok(resultsCsv(p2, r2).includes("Industry is needed"));
    // the whole request refused with several errors
    const org3 = createFakeOrg({ records: accounts(2), script: [{ http: 400, body: [{ message: "Bad one", errorCode: "JSON_PARSER_ERROR" }, { message: "Bad two", errorCode: "INVALID_FIELD", fields: ["Phone"] }] }] });
    const r3 = await savePlan(await planUpdate(org3.api, { object: "Account", changes: phones(idsOf(org3)) }), { count: "2" });
    assert.deepEqual(r3.rows[0].errors.map((e) => e.message), ["Bad one", "Bad two"]);
    assert.equal(r3.rows[0].message, "Bad one | Bad two");
    assert.deepEqual(r3.rows[0].salesforceFields, ["Phone"]);
  });

  await test("save: a record changed since the preview says so in one sentence (someone else or automation), everywhere", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(2) });
    const [a, b] = idsOf(org);
    const plan = await planUpdate(org.api, { object: "Account", changes: phones([a, b]) });
    org.records.get(a).Phone = "x";
    const r = await savePlan(plan, { count: "2" });
    const SAID = "Changed since the preview (by someone else or by your org's automation), not saved.";
    assert.equal(r.rows[0].reason, SAID);
    assert.equal(CHANGED_TEXT, SAID);
    assert.ok(resultsCsv(plan, r).includes(SAID));
    assert.ok(!resultsCsv(plan, r).includes("by someone since"));
    for (const f of ["shared/change-panel.js", "shared/org-write.js"]) assert.ok(!readFileSync(ext(f), "utf-8").includes("by someone since"), f);
  });

  await test("confirm: '1,234' counts as 1234 and the number is shown plain; other forms of the number are still refused", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: accounts(1234), sandbox: true });
    const plan = await planUpdate(org.api, { object: "Account", changes: phones(idsOf(org)) }).catch((e) => e);
    assert.equal(plan.confirm.count, 1234);
    for (const [typed, want] of [["1234", true], ["1,234", true], [" 1,234 ", true], ["1 234", false], ["12,34", false], ["1,23", false], ["1,2345", false], ["1.234", false], [",1234", false], ["01,234", false]]) assert.equal(checkConfirmation(plan, { count: typed }).ok, want, typed);
    assert.match(checkConfirmation(plan, { count: "1" }).problems[0], /^Type 1234 /);
  });

  await test("preview: the org is labelled Sandbox, Developer Edition, Trial or Production, and everything but a sandbox still asks for the org's name (an unreadable org is refused)", async () => {
    withSwitch(true);
    const labels = [];
    for (const extra of [{ sandbox: true }, { sandbox: false, edition: "Developer Edition" }, { sandbox: false, trial: true }, { sandbox: false }]) {
      const org = createFakeOrg({ records: accounts(1), orgName: "Acme Corp", ...extra });
      const plan = await planUpdate(org.api, { object: "Account", changes: phones(idsOf(org)) });
      labels.push([plan.org.label, plan.confirm.needsOrgName, plan.org.isSandbox]);
    }
    assert.deepEqual(labels, [["Sandbox", false, true], ["Developer Edition (not a sandbox)", true, false], ["Trial (not a sandbox)", true, false], ["Production", true, false]]);
    // a sandbox that is also flagged Developer Edition stays a sandbox
    const org = createFakeOrg({ records: accounts(1), sandbox: true, edition: "Developer Edition" });
    assert.equal((await planUpdate(org.api, { object: "Account", changes: phones(idsOf(org)) })).org.label, "Sandbox");
  });

  await test("preview: when the access check (UserRecordAccess) cannot be read the plan says so; when it can, it does not", async () => {
    withSwitch(true);
    const bad = createFakeOrg({ records: accounts(2), noAccessRead: true });
    const p = await planUpdate(bad.api, { object: "Account", changes: phones(idsOf(bad)) });
    assert.equal(p.accessChecked, false);
    assert.equal(p.counts.toSave, 2, "the preview still works; Salesforce checks when saving");
    const good = createFakeOrg({ records: accounts(2) });
    assert.equal((await planUpdate(good.api, { object: "Account", changes: phones(idsOf(good)) })).accessChecked, true);
    assert.equal((await planCreate(good.api, { object: "Account", records: [{ Name: "ZZ Write c" }] })).accessChecked, null, "a create has nothing to check");
    assert.equal(NO_ACCESS_CHECK_TEXT, "We could not check beforehand whether you may edit these records; Salesforce checks it when saving.");
  });

  await test("panel text: the old-values note is one sentence, has no JSON, and names the column", () => {
    assert.ok(!/json/i.test(EXACT_TEXT));
    assert.equal(EXACT_TEXT, "The column \"Old value (exact)\" shows exactly what was stored, in double quotes, because a spreadsheet may change how a value looks.");
    const src = readFileSync(ext("shared", "change-panel.js"), "utf-8");
    assert.ok(src.includes("About this file") && src.includes('el("details"'));
    assert.ok(!/id: "cp-(count|name|help)"/.test(src), "no fixed input ids");
    assert.ok(src.includes("openOptionsPage") && src.includes("settings.html"));
  });

  // ---------- downloads ----------
  await test("downloads: fieldLabel (optional) renames the Field column in both files; without it, or empty, or throwing, the plan's label stays", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: [{ Name: "ZZ Lbl", Phone: "1" }] });
    const [a] = idsOf(org);
    const plan = await planUpdate(org.api, { object: "Account", changes: [{ id: a, values: { Phone: "2" } }] });
    const own = plan.rows[0].fields[0].label;
    const col = (csv, i) => parseCsv(csv.slice(1))[1][i];
    assert.equal(col(oldValuesCsv(plan, (n) => (n === "Phone" ? "Grid Phone" : undefined)), 2), "Grid Phone");
    assert.equal(col(oldValuesCsv(plan), 2), own);
    assert.equal(oldValuesCsv(plan, () => ""), oldValuesCsv(plan));
    assert.equal(oldValuesCsv(plan, () => { throw new Error("x"); }), oldValuesCsv(plan));
    assert.equal(oldValuesCsv(plan, () => undefined), oldValuesCsv(plan));
    const result = { rows: plan.rows.map((r) => ({ ...r, status: "saved", reason: "", salesforceFields: [] })) };
    assert.equal(col(resultsCsv(plan, result, () => "Grid Phone"), 2), "Grid Phone");
    assert.equal(resultsCsv(plan, result), resultsCsv(plan, result, () => ""));
    assert.equal(col(resultsCsv(plan, result), 2), own);
  });

  await test("downloads: the old-values file keeps exact values (formula guard noted, exact column decodes), the results file has Id, field, old, new, result", async () => {
    withSwitch(true);
    const org = createFakeOrg({ records: [{ Name: "ZZ Write =1+1", Phone: "=1+1", Description: "-5\nsecond \"line\", with comma", Industry: null }, { Name: "ZZ Write 2", Phone: "'quoted", Description: "@x" }] });
    const [a, b] = idsOf(org);
    const plan = await planUpdate(org.api, { object: "Account", changes: [{ id: a, values: { Phone: "1", Description: "new", Industry: "Retail" } }, { id: b, values: { Phone: "2", Description: "y" } }] });
    const csv = oldValuesCsv(plan);
    assert.ok(csv.startsWith("﻿"));
    const rows = parseCsv(csv.slice(1));
    assert.deepEqual(rows[0], ["Record Id", "Record", "Field", "Field API name", "Old value", "Old value (exact)", "New value"]);
    const find = (id, f) => rows.find((r) => r[0] === id && r[3] === f);
    assert.equal(find(a, "Phone")[4], "'=1+1", "guarded for the spreadsheet");
    assert.equal(JSON.parse(find(a, "Phone")[5]), "=1+1", "exact column gives the value back");
    assert.equal(JSON.parse(find(a, "Description")[5]), "-5\nsecond \"line\", with comma");
    assert.equal(find(a, "Industry")[5], "null");
    assert.equal(JSON.parse(find(b, "Phone")[5]), "'quoted");
    assert.equal(find(b, "Phone")[4], "'quoted");
    assert.equal(rows.length, 1 + 5);
    const result = await savePlan(plan, { count: "2" });
    const out = parseCsv(resultsCsv(plan, result).slice(1));
    assert.deepEqual(out[0], ["Record Id", "Record", "Field", "Old value", "New value", "Result", "Reason", "Salesforce message", "Salesforce field"]);
    assert.deepEqual(out[1].slice(0, 6), [a, "ZZ Write =1+1", "Phone", "'=1+1", "1", "Saved"]);
    assert.equal(out.length, 1 + 5);
    assert.ok(out.slice(1).every((r) => r[5] === "Saved"));
  });

  await test("panel helpers: the off sentence is one sentence, and tools can hide their own change buttons from the switch", async () => {
    assert.equal(OFF_TEXT.split(". ").length, 1);
    assert.ok(/turned off/.test(OFF_TEXT) && /Settings/.test(OFF_TEXT));
    const st = withSwitch(false);
    const [x, y] = [{ hidden: false }, { hidden: false }];
    assert.equal(await hideUnlessAllowed(x, [y]), false);
    assert.deepEqual([x.hidden, y.hidden], [true, true]);
    st.data.allowChanges = true;
    assert.equal(await hideUnlessAllowed(x, y), true);
    assert.deepEqual([x.hidden, y.hidden], [false, false]);
    st.fail = true;
    assert.equal(await changesAllowed(), false);
  });

  // ---------- source scans ----------
  await test("scan: org-write.js holds exactly two non-GET requests (PATCH and POST) to one fixed address, with fixed headers and no other way to write", () => {
    const code = strip(readFileSync(ext("shared", "org-write.js"), "utf-8"));
    assert.equal((code.match(/\bmethod\s*:/g) || []).length, 2);
    assert.equal((code.match(/method: "PATCH"/g) || []).length, 1);
    assert.equal((code.match(/method: "POST"/g) || []).length, 1);
    const send = code.slice(code.indexOf("async function sendBatch"), code.indexOf("export const CHANGED_TEXT"));
    assert.ok(send.includes('method: "PATCH"') && send.includes('method: "POST"'));
    assert.ok(send.includes("/composite/sobjects"));
    assert.equal((code.match(/composite\/sobjects/g) || []).length, 1, "one address");
    assert.equal((code.match(/Sforce-[A-Za-z-]+/g) || []).join(","), "Sforce-Auto-Assign");
    assert.ok(/"Sforce-Auto-Assign": "FALSE"/.test(code));
    assert.equal((code.match(/\bsend\(/g) || []).length, 3, "the private read and the two sends are the only calls of the fetch function");
    assert.equal((code.match(/\bsend\(url, \{ method/g) || []).length, 2);
    for (const re of [/\bDELETE\b/, /\bPUT\b/]) assert.ok(!re.test(code), String(re));
    for (const bad of ["upsert", "Upsert", "/tooling", "Tooling", "executeAnonymous", "/deploy", "Duplicate-Rule", "Sforce-Disable", "AllowFieldTruncation", "Sforce-Call-Options", "XMLHttpRequest", "sendBeacon", "innerHTML", "chrome.storage", "localStorage", "eval(", "new Function"]) assert.ok(!code.includes(bad), `org-write.js contains ${bad}`);
    assert.ok(!/\bAuthorization\b[^\n]*\bparams\b/.test(code));
    // every parameter of savePlan/plan* is data: none is used as an address, method or header
    for (const name of ["url", "method", "headers"]) assert.ok(!new RegExp(`\\b(plan|typed|opts|options)\\.${name}\\b`).test(code), name);
  });

  await test("scan: across the extension's source, a non-GET request is set only in metadata-read.js (one) and org-write.js (two); no other way to send exists", () => {
    const verbs = /\bmethod\s*:|["'`](POST|PUT|PATCH|DELETE)["'`]|\.method\s*=|\bXMLHttpRequest\b|sendBeacon/;
    const others = [/\bXMLHttpRequest\b/, /sendBeacon/, /\bWebSocket\b/, /\bnew\s+Request\b/, /<form\b/i, /\.submit\s*\(/, /\bReflect\.(get|apply|construct)\b/, /\[\s*["'`]method["'`]\s*\]/, /["'`]method["'`]\s*:/, /\.method\b/, /\bEventSource\b/, /\bimportScripts\b/, /\bnavigator\.serviceWorker\b/, /\bfetchLater\b/];
    const hits = [], bad = [];
    for (const f of sourceFiles()) {
      const rel = path.relative(ext(), f).replace(/\\/g, "/");
      const lines = strip(readFileSync(f, "utf-8")).split("\n");
      lines.forEach((l, i) => {
        if (verbs.test(l)) hits.push(`${rel}:${i + 1}: ${l.trim()}`);
        for (const re of others) if (re.test(l)) bad.push(`${rel}:${i + 1}: ${l.trim()}`);
      });
    }
    assert.deepEqual(bad, [], `another way to send:\n${bad.join("\n")}`);
    assert.deepEqual(hits.map((h) => h.replace(/:\d+:.*/, "")), ["shared/metadata-read.js", "shared/org-write.js", "shared/org-write.js"], hits.join(" | "));
    assert.ok(/org-write\.js:\d+: \? await send\(url, \{ method: "PATCH", redirect: "error", headers, body, signal: ctl\.signal \}\)$/.test(hits[1]) && /org-write\.js:\d+: : await send\(url, \{ method: "POST", redirect: "error", headers, body, signal: ctl\.signal \}\);$/.test(hits[2]), hits.join(" | "));
    // any call of a fetch function: only the shared connection code, the two fenced senders, live reload and the demo/sample loads of the tools
    for (const f of sourceFiles()) {
      const rel = path.relative(ext(), f).replace(/\\/g, "/");
      const code = strip(readFileSync(f, "utf-8"));
      // (a pass-through such as `api.fetch(...a)` adds no method or body)
      if (/\.fetch\((?!\.\.\.\w+\))/.test(code)) assert.ok(["shared/metadata-read.js", "shared/org-write.js", "shared/sfconn.js"].includes(rel), `${rel} calls fetch on an api`);
      assert.ok(!/\bfetch\([^)]*\{[^}]*\bbody\b/s.test(code) || rel === "shared/org-write.js" || rel === "shared/metadata-read.js", `${rel} sends a body`);
    }
  });

  await test("scan: only the tool folders on the list below use org-write, change-panel or the switch (a later piece that adds one extends the list)", () => {
    const TOOLS_USING_CHANGES = ["record-fields", "related-edit", "import-records", "login-check", "eac"]; // the tool folder names that may import shared/org-write.js and shared/change-panel.js
    const used = [];
    for (const f of sourceFiles()) {
      const rel = path.relative(ext(), f).replace(/\\/g, "/");
      if (!rel.startsWith("tools/") && !/^(menu|settings)/.test(rel)) continue;
      const text = readFileSync(f, "utf-8");
      if (/org-write|change-panel|allowChanges|readAllowChanges|planUpdate|planCreate|savePlan/.test(text)) used.push(rel);
    }
    const allowed = (rel) => TOOLS_USING_CHANGES.includes(rel.split("/")[1]);
    assert.deepEqual(used.filter((r) => !allowed(r) && r !== "settings.js" && r !== "settings-logic.js"), []);
    // and the shared files that may import them are only these
    const importers = sourceFiles().map((f) => path.relative(ext(), f).replace(/\\/g, "/")).filter((r) => /^shared\//.test(r) && /from\s+["']\.\/(org-write|change-panel)\.js["']/.test(readFileSync(ext(r), "utf-8")));
    assert.deepEqual(importers, ["shared/change-panel.js", "shared/field-edit-logic.js"]);
    // shared/field-edit-logic.js only borrows the comparison sameValue: exactly that one import, and nothing about plans, saving or the panel
    const rules = readFileSync(ext("shared/field-edit-logic.js"), "utf-8");
    assert.deepEqual(rules.match(/^import .*org-write.*$/gm), ['import { sameValue } from "./org-write.js";']);
    assert.ok(!/change-panel|planUpdate|planCreate|savePlan|mountChangePanel/.test(rules), "shared/field-edit-logic.js names the panel or a plan")
  });

  await test("scan: the new files are plain: no innerHTML, no remote code, no storage of their own, copyright line first", () => {
    for (const rel of ["shared/org-write.js", "shared/change-panel.js", "shared/change-panel.css", "dev/fake-org.js"]) {
      const text = readFileSync(ext(rel), "utf-8");
      assert.match(text.slice(0, 120), /Copyright \(c\) 2026 Sean R Fulton/);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "new Function", "localStorage", "chrome.storage", "sessionStorage", "document.cookie"]) assert.ok(!text.includes(bad), `${rel} uses ${bad}`);
      assert.ok(!/https?:\/\//.test(text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "")) || rel === "dev/fake-org.js", `${rel} has an address`);
    }
  });
}

// ---------- helpers ----------
function strip(text) { return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1"); }
function sourceFiles(dir = ext(), out = []) {
  for (const name of readdirSync(dir)) {
    if (["tests", "dev", "samples", "icons", ".git", "node_modules"].includes(name)) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(js|mjs|html)$/.test(name)) out.push(full);
  }
  return out;
}
/** A small RFC 4180 reader for the tests. */
function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\r" && text[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i++; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for changing a value on "All fields of this record" (issue 135). Called from run_tests.mjs with its shared `test` function.
// Uses the made-up org of the page's demo (it takes saves in memory); nothing here touches a real org.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { useDevStorage } from "../shared/menu-settings.js";
import { planUpdate, savePlan, WriteError, canChangeObject, sameValue } from "../shared/org-write.js";
import { valueShown, clipPair, sameBreaks, invisibleNote, INVISIBLE_TEXT, RESTORE_TEXT, mountChangePanel } from "../shared/change-panel.js";
import { createFakeOrg } from "../dev/fake-org.js";
import { readRecord } from "../tools/record-fields/record-fields-read.js";
import { buildRows } from "../tools/record-fields/record-fields-logic.js";
import { makeDemoFetch, IDS } from "../tools/record-fields/record-fields-demo.js";
import { readPicklistUi, readLookup } from "../shared/field-edit-read.js";
import {
  whyNotEditable, inputKind, compoundParents, readInput, readNumber, initialInput, wallToInstant, instantToWall, zoneLabel, picklistChoices, dependentWarnings, recordTypeFor,
  changedSinceRead, changedSinceText, refusalWords, lookupObjectOk, numberHint, longTextCount, timeText, TRIM_NOTE,
} from "../shared/field-edit-logic.js";
import {
  afterSave, pendingLine, sentFromPlan, ALTERED_NOTE, labelsWithNames, statusAfterSwitchOff, SWITCHED_OFF_NOTE, SWITCHED_OFF_SAVING_NOTE, OFF_AFTER_SAVE_NOTE, OFF_NOTES,
} from "../tools/record-fields/record-fields-edit-logic.js";
import { createEditor } from "../tools/record-fields/record-fields-edit.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");
const F = (type, o = {}) => ({ name: "X__c", label: "X", type, updateable: true, nillable: true, picklistValues: [], referenceTo: [], ...o });
const code = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""); // the source without its comments
const LA = "America/Los_Angeles", BERLIN = "Europe/Berlin";

/** An api on a fresh made-up org, with the stand-in switch on (and a page address the shared writer accepts). Calls `body(api, log)`, then puts everything back. */
async function withOrg(body, { on = true } = {}) {
  const savedLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { value: { origin: "http://127.0.0.1:1" }, configurable: true, writable: true });
  useDevStorage({ get: async () => ({ allowChanges: on }) });
  const log = [], fetchImpl = makeDemoFetch();
  const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", base: "http://127.0.0.1:1/sf", fetchImpl: async (url, init) => { log.push({ url, init }); return fetchImpl(url, init); } });
  try { return await body(api, log); } finally {
    useDevStorage(null);
    if (savedLocation) Object.defineProperty(globalThis, "location", savedLocation); else delete globalThis.location;
  }
}
const sent = (log) => log.filter((l) => l.init?.body);
const updateOne = (api, object, id, values) => planUpdate(api, { object, changes: [{ id, values }] });

export async function run(test) {
  // ===== which field may be changed, and why not =====

  await test("record-fields edit: every kind of field says if it can be changed, or why not in a few words", async () => {
    await withOrg(async (api) => {
      const facts = await readRecord(api, IDS.account);
      const parents = compoundParents(facts.fields), by = (n) => facts.fields.find((f) => f.name === n);
      const why = (n, o = {}) => whyNotEditable(by(n), { isParent: parents.has(n), ...o });
      for (const n of ["Name", "Phone", "Description", "Region__c", "Services__c", "AnnualRevenue", "Is_Active__c", "Founded__c", "Last_Review__c", "Opening_Time__c", "Website", "ParentId", "OwnerId", "Tier__c", "BillingCity", "Location__Latitude__s"]) assert.equal(why(n), null, n);
      assert.match(why("Account_Code__c"), /auto number/);
      assert.match(why("Age_Text__c"), /formula/);
      assert.match(why("Brochure__c"), /Files/);
      assert.match(why("Handbook__c"), /Rich text/);
      assert.match(why("Vault_Key__c"), /Encrypted/);
      assert.match(why("RecordTypeId"), /record type/i);
      assert.match(why("BillingAddress"), /parts/);
      assert.match(why("Location__c"), /parts/);
      assert.match(why("Id"), /Id cannot/);
      assert.match(why("CreatedDate"), /Filled in by Salesforce/);
      assert.match(why("Not_Visible__c", { returned: false }), /did not return/);
      const contact = await readRecord(api, IDS.contact);
      assert.match(whyNotEditable(contact.fields.find((f) => f.name === "Name"), { isParent: compoundParents(contact.fields).has("Name") }), /parts/, "Contact Name is made of First and Last name");
      assert.equal(whyNotEditable(contact.fields.find((f) => f.name === "LastName")), null);
      assert.match(whyNotEditable(F("string", { updateable: false })), /permission|does not allow/);
      assert.match(whyNotEditable(F("anyType")), /does not change this kind/);
      assert.match(whyNotEditable(F("textarea", { extraTypeInfo: "richtextarea" })), /Rich text/, "rich text is told by its extra type too");
    });
  });

  await test("record-fields edit: an object that cannot be changed says so once (canChangeObject), a custom or ordinary one passes", async () => {
    await withOrg(async (api) => {
      assert.equal(canChangeObject("Account", await api.describe("Account")).ok, true);
      assert.equal(canChangeObject("Wide__c", await api.describe("Wide__c")).ok, true);
      for (const o of ["User", "Group", "RecordType"]) { const c = canChangeObject(o, await api.describe(o)); assert.equal(c.ok, false, o); assert.match(c.why, /cannot be changed with this tool/); }
    });
  });

  await test("record-fields edit: the right input for each kind of field", () => {
    const kinds = { boolean: "boolean", string: "text", combobox: "text", textarea: "longtext", int: "number", long: "number", double: "number", currency: "number", percent: "number", email: "email", phone: "phone", url: "url", date: "date", datetime: "datetime", time: "time", picklist: "picklist", multipicklist: "multipicklist", reference: "lookup" };
    for (const [t, k] of Object.entries(kinds)) assert.equal(inputKind(F(t)), k, t);
  });

  // ===== what the person types =====

  await test("record-fields edit: checkbox, text with its length, email, phone and URL", () => {
    assert.deepEqual(readInput(F("boolean"), "true"), { ok: true, value: true, display: "Yes", stored: "", note: "" });
    assert.equal(readInput(F("boolean"), "false").value, false);
    assert.equal(readInput(F("boolean"), "").ok, false);
    assert.equal(readInput(F("string", { length: 5 }), "  abc ").value, "abc", "trimmed, as Salesforce does");
    const long = readInput(F("string", { length: 5, label: "Code" }), "abcdef");
    assert.equal(long.ok, false);
    assert.match(long.why, /allows 5 characters, and this has 6\. This page never shortens text/);
    assert.equal(readInput(F("textarea", { length: 20 }), "line 1\nline 2").value, "line 1\r\nline 2", "no stored value: Salesforce's own kind of line break");
    assert.match(readInput(F("string", { label: "Name", nillable: false }), "   ").why, /needs a value/);
    assert.match(readInput(F("string", { label: "Fax" }), "").why, /Make empty/, "a field that may be empty points at Make empty");
    assert.equal(readInput(F("email"), "a@example.com").ok, true);
    assert.equal(readInput(F("email"), "not an email").ok, false);
    assert.equal(readInput(F("phone"), "+1 555 0100").ok, true);
    assert.equal(readInput(F("url"), "https://example.com/a?b=1").ok, true);
    assert.equal(readInput(F("url"), "example .com").ok, false);
  });

  await test("record-fields edit: numbers are plain, keep the field's decimals and are never rounded", () => {
    const money = F("currency", { precision: 18, scale: 2, label: "Revenue" });
    assert.equal(readNumber(money, "1234.5").value, "1234.5");
    assert.equal(readNumber(money, "-0.25").ok, true);
    assert.equal(readNumber(money, "1234.567").ok, false);
    assert.match(readNumber(money, "1234.567").why, /2 decimal places.*never rounds/);
    assert.equal(readNumber(money, "1,234.5").ok, false, "no thousands separators");
    assert.equal(readNumber(money, "1e5").ok, false);
    assert.equal(readNumber(money, "12 3").ok, false);
    assert.equal(readNumber(money, "1.50").ok, true, "trailing zeros are not extra decimals");
    assert.equal(readNumber(F("int", { precision: 3, label: "N" }), "12.5").ok, false);
    assert.match(readNumber(F("int", { precision: 3, label: "N" }), "12.5").why, /whole number/);
    assert.equal(readNumber(F("int", { precision: 3 }), "1234").ok, false, "more digits than the field holds");
    assert.equal(readNumber(F("percent", { precision: 5, scale: 1 }), "12.5").ok, true);
    assert.equal(readNumber(F("double"), "0.123456789").ok, true, "a number with no stated decimals keeps what is typed");
    assert.equal(readNumber(F("double", { precision: 5, scale: 2 }), "12345.1").ok, false);
    assert.match(numberHint(money), /up to 2 decimal places/);
    assert.match(numberHint(F("int", { precision: 5 })), /whole/);
    assert.match(numberHint(F("percent", { precision: 5, scale: 1 })), /without the % sign/);
    assert.equal(readInput(money, "15").display, "15");
  });

  await test("record-fields edit: a date is a real date in the range Salesforce stores; a time is a time of day", () => {
    assert.equal(readInput(F("date"), "2026-12-09").value, "2026-12-09");
    for (const bad of ["2026-02-30", "09/12/2026", "2026-13-01", "1600-01-01", "4001-01-01"]) assert.equal(readInput(F("date"), bad).ok, false, bad);
    assert.equal(readInput(F("time"), "14:30").value, "14:30:00");
    assert.equal(readInput(F("time"), "23:59:59").value, "23:59:59");
    assert.equal(readInput(F("time"), "24:00").ok, false);
    assert.equal(readInput(F("time"), "8:30").ok, false);
  });

  await test("record-fields edit: a date and time is read in the person's own time zone and sent as an exact moment", () => {
    const f = F("datetime", { label: "Review" });
    const at = (text, zone) => readInput(f, text, { timeZone: zone, locale: "en-US" });
    assert.equal(at("2026-03-01T12:00", LA).value, "2026-03-01T20:00:00.000Z", "winter: UTC-8");
    assert.equal(at("2026-07-01T12:00", LA).value, "2026-07-01T19:00:00.000Z", "summer: UTC-7");
    assert.equal(at("2026-07-01T12:00", BERLIN).value, "2026-07-01T10:00:00.000Z");
    assert.equal(at("2026-01-15T12:00:30", "Asia/Kolkata").value, "2026-01-15T06:30:30.000Z", "half-hour zone, with seconds");
    assert.equal(at("2026-01-15T12:00", "UTC").value, "2026-01-15T12:00:00.000Z");
    assert.match(at("2026-07-01T12:00", LA).display, /Jul 1, 2026.*PDT/);
    assert.equal(at("2026-07-01T12:00", LA).stored, "2026-07-01T19:00:00.000Z");
    assert.equal(at("", LA).ok, false);
    assert.equal(at("2026-02-30T10:00", LA).ok, false);
    assert.equal(at("1600-01-01T10:00", "UTC").ok, false, "outside what Salesforce stores");
  });

  await test("record-fields edit: daylight saving changes: a time the clocks skip is refused, a time they show twice uses the first and says so", () => {
    // the clocks skip 02:00-03:00 on 2026-03-08 in Los Angeles and 02:00-03:00 on 2026-03-29 in Berlin
    for (const [text, zone] of [["2026-03-08T02:30", LA], ["2026-03-29T02:30", BERLIN], ["2026-10-04T02:15", "Australia/Lord_Howe"]]) {
      const r = readInput(F("datetime"), text, { timeZone: zone });
      assert.equal(r.ok, false, text);
      assert.match(r.why, /does not exist on that day/, text);
    }
    assert.equal(readInput(F("datetime"), "2026-03-08T03:30", { timeZone: LA }).value, "2026-03-08T10:30:00.000Z", "just after the jump: UTC-7");
    assert.equal(readInput(F("datetime"), "2026-03-08T01:30", { timeZone: LA }).value, "2026-03-08T09:30:00.000Z", "just before the jump: UTC-8");
    assert.equal(readInput(F("datetime"), "2026-03-29T03:30", { timeZone: BERLIN }).value, "2026-03-29T01:30:00.000Z");
    // the clocks show 01:00-02:00 twice on 2026-11-01 in Los Angeles and 02:00-03:00 twice on 2026-10-25 in Berlin
    const twice = readInput(F("datetime"), "2026-11-01T01:30", { timeZone: LA });
    assert.deepEqual([twice.ok, twice.value], [true, "2026-11-01T08:30:00.000Z"]);
    assert.match(twice.note, /happens twice/);
    assert.equal(readInput(F("datetime"), "2026-10-25T02:30", { timeZone: BERLIN }).value, "2026-10-25T00:30:00.000Z");
    assert.equal(readInput(F("datetime"), "2026-11-01T02:30", { timeZone: LA }).value, "2026-11-01T10:30:00.000Z", "after the second hour: UTC-8");
    assert.equal(readInput(F("datetime"), "2026-11-01T00:30", { timeZone: LA }).note, "");
    // half an hour of change at Lord Howe Island: 2026-04-05 01:45 is shown twice
    assert.match(readInput(F("datetime"), "2026-04-05T01:45", { timeZone: "Australia/Lord_Howe" }).note, /twice/);
    // the other way: a moment shown as the wall clock of the zone
    assert.equal(instantToWall(Date.UTC(2026, 2, 8, 10, 30), LA), "2026-03-08T03:30:00");
    assert.equal(instantToWall(Date.UTC(2026, 10, 1, 9, 30), LA), "2026-11-01T01:30:00");
    assert.deepEqual(wallToInstant("2026-03-01T12:00", LA), { ms: Date.UTC(2026, 2, 1, 20) });
    assert.deepEqual(wallToInstant("nonsense", LA), { bad: true });
    assert.equal(wallToInstant("2026-03-08T02:30", LA).gap, true);
  });

  await test("record-fields edit: the zone is named beside the date and time, and a stored moment starts the input in that zone", () => {
    assert.equal(zoneLabel(Date.UTC(2026, 5, 1, 12), LA), "America/Los_Angeles, PDT, UTC-07:00");
    assert.match(zoneLabel(Date.UTC(2026, 0, 1, 12), BERLIN), /^Europe\/Berlin, .*UTC\+01:00$/);
    assert.match(zoneLabel(Date.UTC(2026, 0, 1, 12), "Asia/Kolkata"), /UTC\+05:30$/);
    const f = F("datetime");
    assert.equal(initialInput(f, "2026-03-01T00:30:00.000+0000", { timeZone: LA }), "2026-02-28T16:30:00");
    assert.equal(initialInput(f, "2026-03-01T00:30:00.000Z", { timeZone: "UTC" }), "2026-03-01T00:30:00");
    assert.equal(initialInput(f, null, { timeZone: LA }), "");
    assert.equal(initialInput(F("time"), "20:00:00.000Z"), "20:00");
    assert.equal(initialInput(F("time"), "20:00:07.000Z"), "20:00:07");
    assert.equal(initialInput(F("boolean"), true), "true");
    assert.deepEqual(initialInput(F("multipicklist"), "A;B"), ["A", "B"]);
    assert.deepEqual(initialInput(F("multipicklist"), null), []);
  });

  // ===== picklists =====

  const TIER = F("picklist", { name: "Tier__c", label: "Tier", controllerName: "Region__c", picklistValues: [["Gold", "gA=="], ["Silver", "wA=="], ["Bronze", "QA=="]].map(([value, validFor]) => ({ value, label: value, active: true, validFor })) });
  const REGION = F("picklist", { name: "Region__c", label: "Region", picklistValues: [{ value: "NA", label: "North America", active: true }, { value: "EMEA", label: "Europe", active: true }] });
  const by = new Map([[REGION.name, REGION], [TIER.name, TIER]]);

  await test("record-fields edit: a picklist offers only what the record type allows (UI API), and the describe's active values with a note when it cannot be read", async () => {
    await withOrg(async (api, log) => {
      const facts = await readRecord(api, IDS.account);
      assert.equal(recordTypeFor(facts.record), facts.record.RecordTypeId);
      assert.equal(recordTypeFor({ RecordTypeId: null }), "012000000000000AAA", "no record type: the master one");
      const rating = facts.fields.find((f) => f.name === "Rating");
      const ui = await readPicklistUi(api, "Account", facts.record.RecordTypeId, "Rating");
      assert.deepEqual(picklistChoices(rating, { ui }).choices.map((c) => c.value), ["Hot", "Warm"], "the record type leaves out Cold");
      assert.deepEqual(rating.picklistValues.map((v) => v.value), ["Hot", "Warm", "Cold"], "while the describe lists all three");
      const master = await readPicklistUi(api, "Account", "012000000000000AAA", "Rating");
      assert.deepEqual(picklistChoices(rating, { ui: master }).choices.map((c) => c.value), ["Hot", "Warm", "Cold"]);
      // not readable: the describe's active values
      assert.equal(await readPicklistUi(api, "Account", facts.record.RecordTypeId, "Services__c"), null);
      const fb = picklistChoices(facts.fields.find((f) => f.name === "Services__c"), { ui: null });
      assert.deepEqual([fb.source, fb.choices.map((c) => c.value)], ["describe", ["SUP", "TRN", "CON"]]);
      const inactive = picklistChoices(F("picklist", { picklistValues: [{ value: "a", label: "A", active: true }, { value: "b", label: "B", active: false }] }), {});
      assert.deepEqual(inactive.choices.map((c) => c.value), ["a"], "an inactive value is not offered");
      assert.equal(await readPicklistUi(api, "Account'; DROP", "x", "y"), null);
      for (const l of log) assert.ok(!l.init?.body, "only GET");
      assert.ok(log.some((l) => /\/ui-api\/object-info\/Account\/picklist-values\//.test(l.url)));
    });
  });

  await test("record-fields edit: a dependent picklist offers only values that fit the controlling field as it will be after the change", async () => {
    await withOrg(async (api) => {
      const ui = await readPicklistUi(api, "Account", "012000000000000AAA", "Tier__c");
      assert.deepEqual(ui.controllerValues, { NA: 0, EMEA: 1 });
      const vals = (v, o = {}) => picklistChoices(TIER, { fieldsByName: by, controllerValue: v, ...o }).choices.map((c) => c.value);
      for (const u of [ui, null]) { // the UI API answer and the describe agree
        assert.deepEqual(vals("NA", { ui: u }), ["Gold", "Silver"]);
        assert.deepEqual(vals("EMEA", { ui: u }), ["Silver", "Bronze"]);
      }
      assert.equal(picklistChoices(TIER, { fieldsByName: by, controllerValue: "" }).needs, "Region", "no controlling value: say which field to choose first");
      assert.equal(picklistChoices(TIER, { fieldsByName: by, controllerValue: null }).choices.length, 0);
      assert.deepEqual(vals("UNKNOWN"), [], "a controlling value the list does not know fits nothing");
      // a checkbox as the controlling field: false is position 0, true is position 1 (UI API: "false": 0, "true": 1)
      const box = F("boolean", { name: "Flag__c", label: "Flag" });
      const dep = F("picklist", { name: "Dep__c", controllerName: "Flag__c", picklistValues: [{ value: "off", label: "Off", active: true, validFor: "gA==" }, { value: "on", label: "On", active: true, validFor: "QA==" }] });
      const m = new Map([["Flag__c", box]]);
      assert.deepEqual(picklistChoices(dep, { fieldsByName: m, controllerValue: true }).choices.map((c) => c.value), ["on"]);
      assert.deepEqual(picklistChoices(dep, { fieldsByName: m, controllerValue: false }).choices.map((c) => c.value), ["off"]);
      assert.deepEqual(picklistChoices(dep, { ui: { values: [{ value: "off", label: "Off", validFor: [0] }, { value: "on", label: "On", validFor: [1] }], controllerValues: { false: 0, true: 1 } }, fieldsByName: m, controllerValue: true }).choices.map((c) => c.value), ["on"]);
    });
  });

  await test("record-fields edit: a picklist value the record type does not allow is refused, a current value that is not in the list stays", () => {
    const rating = F("picklist", { label: "Rating", picklistValues: [] });
    const choices = [{ value: "Hot", label: "Hot" }, { value: "Warm", label: "Warm" }];
    assert.equal(readInput(rating, "Hot", { choices }).ok, true);
    const no = readInput(rating, "Cold", { choices, current: "Hot" });
    assert.equal(no.ok, false);
    assert.match(no.why, /does not allow "Cold" for this record/, "Salesforce would accept it for an unrestricted picklist, so this page is the check");
    assert.equal(readInput(rating, "Old", { choices, current: "Old" }).ok, true, "the current value stays, even if the list no longer has it");
    assert.equal(readInput(rating, "", { choices }).ok, false);
    const picked = readInput(F("picklist", { picklistValues: [{ value: "EMEA", label: "Europe, Middle East and Africa" }] }), "EMEA", { choices: [{ value: "EMEA", label: "Europe, Middle East and Africa" }] });
    assert.deepEqual([picked.value, picked.display, picked.stored], ["EMEA", "Europe, Middle East and Africa", "EMEA"], "the label for people, the stored value beside it");
    const multi = F("multipicklist", { label: "Services" });
    const mc = [{ value: "SUP", label: "Support" }, { value: "TRN", label: "Training" }];
    const ok = readInput(multi, ["SUP", "TRN"], { choices: mc });
    assert.deepEqual([ok.value, ok.display, ok.stored], [["SUP", "TRN"], "Support; Training", "SUP;TRN"]);
    assert.equal(readInput(multi, ["SUP", "CON"], { choices: mc }).ok, false);
    assert.equal(readInput(multi, ["SUP", "CON"], { choices: mc, current: "CON;SUP" }).ok, true, "a current value that fell out of the list is kept");
    assert.equal(readInput(multi, [], { choices: mc }).ok, false);
  });

  await test("record-fields edit: changing a controlling field points at the dependent fields whose value no longer fits", () => {
    const p = (value) => new Map([["Region__c", { name: "Region__c", value }]]);
    const choicesFor = (d, c) => picklistChoices(d, { fieldsByName: by, controllerValue: c }).choices;
    const run = (pending, record) => dependentWarnings({ pending, fields: [REGION, TIER], record, choicesFor });
    const w = run(p("NA"), { Region__c: "EMEA", Tier__c: "Bronze" });
    assert.equal(w.length, 1);
    assert.match(w[0], /Tier holds "Bronze", which does not fit Region = North America \(NA\)\. Change Tier too\./, "the label first, the stored code in brackets");
    assert.deepEqual(run(p("EMEA"), { Region__c: "NA", Tier__c: "Bronze" }), [], "Bronze fits EMEA");
    assert.deepEqual(run(p("NA"), { Region__c: "EMEA", Tier__c: null }), [], "an empty dependent field has nothing to fix");
    const both = p("NA");
    both.set("Tier__c", { name: "Tier__c", value: "Gold" });
    assert.deepEqual(run(both, { Region__c: "EMEA", Tier__c: "Bronze" }), [], "the person already changes Tier to a fitting value");
    both.set("Tier__c", { name: "Tier__c", value: "Bronze" });
    assert.equal(run(both, { Region__c: "EMEA", Tier__c: "Bronze" }).length, 1, "but not to a value that does not fit");
    assert.deepEqual(run(new Map(), { Region__c: "EMEA", Tier__c: "Bronze" }), [], "no pending controlling field, no warning");
  });

  await test("record-fields edit: the dependent value in the warning is shown by its label, with the code in brackets when they differ", () => {
    const D = F("picklist", { name: "Tier__c", label: "Tier", controllerName: "Region__c", picklistValues: [{ value: "B1", label: "Bronze", active: true, validFor: "QA==" }] });
    const R = F("picklist", { name: "Region__c", label: "Region", picklistValues: [{ value: "NA", label: "North America", active: true }, { value: "X", label: "X", active: true }] });
    const none = () => [];
    const w = dependentWarnings({ pending: new Map([["Region__c", { name: "Region__c", value: "NA" }]]), fields: [R, D], record: { Region__c: "X", Tier__c: "B1" }, choicesFor: none });
    assert.match(w[0], /Tier holds "Bronze \(B1\)", which does not fit Region = North America \(NA\)\./);
    const same = dependentWarnings({ pending: new Map([["Region__c", { name: "Region__c", value: "X" }]]), fields: [R, D], record: { Region__c: "NA", Tier__c: "B1" }, choicesFor: none });
    assert.match(same[0], /Region = X\./, "label equal to the code: the code once");
  });

  await test("record-fields edit: a switch-off after a save keeps the result of that save, and a sentence about an object is not 'a Account'", () => {
    const saved = "Saved 2 fields. The record was read again and shows what Salesforce has now.", also = "Also changed by Salesforce or your org's automation: Fax.";
    assert.deepEqual(statusAfterSwitchOff([saved, also], saved), [saved, also, SWITCHED_OFF_NOTE], "the result stays, the switched-off sentence follows");
    assert.deepEqual(statusAfterSwitchOff([saved, also, OFF_AFTER_SAVE_NOTE], saved), [saved, also, SWITCHED_OFF_NOTE], "no second sentence about the same thing");
    const refused = "Salesforce did not save this. Your changes are kept below.";
    assert.deepEqual(statusAfterSwitchOff([refused, "Phone: bad."], refused), ["Salesforce did not save this.", "Phone: bad.", SWITCHED_OFF_NOTE], "a refused save: kept, but nothing is kept below any more");
    assert.deepEqual(statusAfterSwitchOff(["Not saved. Your changes are kept below: correct them and review again."], "Not saved. Your changes are kept below: correct them and review again."), ["Not saved.", SWITCHED_OFF_NOTE]);
    assert.deepEqual(statusAfterSwitchOff(["The record was read again while the preview was being made."], saved), [SWITCHED_OFF_NOTE], "anything that is not a save result is replaced");
    assert.deepEqual(statusAfterSwitchOff([], ""), [SWITCHED_OFF_NOTE]);
    for (const f of ["tools/record-fields/record-fields-edit-logic.js", "shared/field-edit-logic.js", "shared/field-edit-read.js", "tools/record-fields/record-fields-edit.js", "tools/record-fields/record-fields.js"]) assert.ok(!/(a|an) \$\{/.test(code(read(ext(f)))), `${f}: no "a/an" in front of a label`);
  });

  await test("record-fields edit: the focus goes only to a target that can take it, after the last redraw", () => {
    const src = code(read(ext("tools/record-fields/record-fields-edit.js")));
    assert.ok(!/\$\("#editStatus"\)\.focus\(\)/.test(src), "never straight onto a status that may still be hidden");
    assert.equal(src.match(/\.focus\(\)/g).length, 1, "the only .focus() is inside focusIf");
    assert.ok(/await rerender\(\);[^}]*toStatus/.test(src), "the switch-off focus comes after the redraw");
  });

  // ===== lookups =====

  await test("record-fields edit: a lookup takes an Id or an address, reads the record with a query and shows its name before it can be used", async () => {
    await withOrg(async (api, log) => {
      const facts = await readRecord(api, IDS.account);
      const parent = facts.fields.find((f) => f.name === "ParentId");
      const hit = await readLookup(api, parent, `https://example.lightning.force.com/lightning/r/Account/${IDS.account}/view`);
      assert.deepEqual([hit.ok, hit.name, hit.objectName, hit.objectLabel, hit.id], [true, "Example Trading Co", "Account", "Account", IDS.account]);
      const short = await readLookup(api, parent, IDS.account.slice(0, 15));
      assert.equal(short.ok, true, "a 15 character Id works");
      assert.equal(short.id, IDS.account, "and the 18 character Id the org gives is the one used");
      const owner = facts.fields.find((f) => f.name === "OwnerId");
      const user = await readLookup(api, owner, "005000000001DEMOAA");
      assert.deepEqual([user.ok, user.name, user.objectLabel], [true, "Sam Sample", "User"], "an owner may be a user");
      const queue = await readLookup(api, owner, `00G${"0".repeat(8)}1DEMOAA`);
      assert.deepEqual([queue.ok, queue.name, queue.objectLabel], [true, "Support Queue", "Group"], "or a queue");
      for (const l of log) { assert.ok(!l.init?.body, "only GET"); assert.ok(!/\/sobjects\/(?!describe)[A-Za-z]+\/[A-Za-z0-9]{15}/.test(l.url), `a record GET: ${l.url}`); }
      assert.ok(log.some((l) => /\/query\/\?q=SELECT(%20|\+)Id/.test(l.url)), "a query");
    });
  });

  await test("record-fields edit: a lookup refuses another kind of record, a record that is not found, and nonsense, each with a sentence", async () => {
    await withOrg(async (api) => {
      const facts = await readRecord(api, IDS.account);
      const parent = facts.fields.find((f) => f.name === "ParentId");
      const wrong = await readLookup(api, parent, IDS.case);
      assert.equal(wrong.ok, false);
      assert.match(wrong.why, /Parent Account ID can only point to Account, not to this kind of record: Case/);
      const missing = await readLookup(api, parent, IDS.notFound);
      assert.deepEqual([missing.ok, missing.why], [false, "Salesforce found no Account record with that Id that you can see."]);
      assert.match((await readLookup(api, parent, "")).why, /Paste a record Id/);
      assert.match((await readLookup(api, parent, "hello there")).why, /not a record Id/);
      assert.match((await readLookup(api, parent, IDS.unknownPrefix)).why, /No object that you can read uses the start of that Id/);
      assert.match((await readLookup(api, parent, IDS.noAccess)).why, /did not let this page read that Account record/);
      await assert.rejects(readLookup(api, parent, IDS.expired), /expired/i, "an expired login is not told as 'not found'");
      assert.deepEqual(lookupObjectOk(parent, "Account"), { ok: true });
      assert.match(lookupObjectOk({ label: "Related To", referenceTo: ["Account", "Case"] }, "Contact", (n) => n).why, /Account or Case, not to this kind of record: Contact/);
    });
  });

  // ===== the preview, the save and what the page says after =====

  await test("record-fields edit: a change is previewed (old and new) and saved through the shared writer, and the record is then read again", async () => {
    await withOrg(async (api, log) => {
      const facts = await readRecord(api, IDS.account);
      const plan = await updateOne(api, "Account", IDS.account, { Phone: "+1 555 0123", Website: "https://example.org", Services__c: ["SUP", "CON"], Founded__c: "2024-04-01", Last_Review__c: "2026-07-01T19:00:00.000Z", Is_Active__c: true, AnnualRevenue: "2000.5", Rating: null, ParentId: IDS.account });
      assert.equal(plan.rows[0].status, "change");
      assert.deepEqual(plan.rows[0].fields.map((f) => f.field), ["Phone", "Website", "Services__c", "Founded__c", "Last_Review__c", "Is_Active__c", "AnnualRevenue", "ParentId"], "Rating was empty and stays empty: not a change");
      assert.equal(plan.org.isSandbox, true);
      assert.equal(sent(log).length, 0, "a preview sends nothing");
      const result = await savePlan(plan, { count: "1" });
      assert.equal(result.rows[0].status, "saved");
      assert.equal(sent(log).length, 1);
      const body = JSON.parse(sent(log)[0].init.body);
      assert.deepEqual([body.allOrNone, body.records.length, body.records[0].id], [false, 1, IDS.account]);
      assert.equal(body.records[0].Services__c, "SUP;CON");
      assert.equal(body.records[0].Last_Review__c, "2026-07-01T19:00:00.000Z", "an exact moment");
      const again = await readRecord(api, IDS.account);
      assert.equal(again.record.Phone, "+1 555 0123");
      assert.equal(again.record.Services__c, "SUP;CON");
      const fields = again.fields;
      const sentFields = Object.keys(body.records[0]).filter((k) => k !== "attributes" && k !== "id").map((name) => ({ name, type: fields.find((f) => f.name === name).type, value: body.records[0][name] }));
      const out = afterSave(sentFields, facts.record, again.record, fields);
      assert.deepEqual([...out.typed.values()].filter((v) => v !== "same"), [], "everything is what was typed");
    });
  });

  await test("record-fields edit: after a save, a value that ended up different is told, and other fields the org's automation changed are listed", async () => {
    await withOrg(async (api) => {
      const before = (await readRecord(api, IDS.account)).record;
      const plan = await updateOne(api, "Account", IDS.account, { Fax: "555 0199", Win_Rate__c: "60" });
      await savePlan(plan, { count: "1" });
      const now = await readRecord(api, IDS.account);
      assert.equal(now.record.Fax, "555-0199", "the org's automation tidied what was typed");
      const sentValues = [{ name: "Fax", type: "phone", value: "555 0199" }, { name: "Win_Rate__c", type: "percent", value: "60" }];
      const out = afterSave(sentValues, before, now.record, now.fields);
      assert.equal(out.typed.get("Fax"), "different");
      assert.equal(out.typed.get("Win_Rate__c"), "same");
      assert.deepEqual(out.automation, ["Rating"], "the org also rated the account Hot; the stamps are not listed");
      assert.equal(afterSave([{ name: "Services__c", type: "multipicklist", value: ["TRN", "SUP"] }], before, { ...before, Services__c: "SUP;TRN" }, now.fields).typed.get("Services__c"), "same", "a multi-select in another order is the same");
    });
  });

  await test("record-fields edit: a refusal comes in plain words with Salesforce's own message, next to the field it names, and nothing is lost", async () => {
    await withOrg(async (api) => {
      const plan = await updateOne(api, "Account", IDS.account, { Phone: "BAD 1", Website: "http://example.com", Fax: "1" });
      const result = await savePlan(plan, { count: "1" });
      const row = result.rows[0];
      assert.equal(row.status, "failed");
      const w = refusalWords(row);
      assert.deepEqual([...w.byField.keys()].sort(), ["Phone", "Website"]);
      assert.equal(w.byField.get("Phone")[0], "A validation rule or custom check in your org refused this change. Salesforce says: Phone must be a real number, such as +1 555 0100.");
      assert.deepEqual(w.general, []);
      assert.equal((await readRecord(api, IDS.account)).record.Fax, null, "nothing of the refused record was saved");
      // a locked record names no field: it is a general sentence
      const locked = await savePlan(await updateOne(api, "Contact", IDS.contact, { FirstName: "Mia" }), { count: "1" });
      const lw = refusalWords(locked.rows[0]);
      assert.deepEqual([lw.byField.size, lw.general.length], [0, 1]);
      assert.match(lw.general[0], /^The record is locked.*Salesforce says: entity is locked$/);
      assert.deepEqual(refusalWords({ status: "saved" }), { general: [], byField: new Map() });
      assert.match(refusalWords({ status: "unknown", reason: "We do not know whether this was saved", errors: [] }).general[0], /do not know/);
    });
  });

  await test("record-fields edit: no edit access, an empty required field and a decimal that is too long are stopped in the preview, with the field named", async () => {
    await withOrg(async (api) => {
      const noAccess = await updateOne(api, "Task", IDS.task, { Subject: "x" });
      assert.deepEqual([noAccess.rows[0].status, noAccess.rows[0].reason], ["blocked", "You do not have edit access to this record."]);
      const empty = await updateOne(api, "Account", IDS.account, { Name: null });
      assert.equal(empty.rows[0].status, "blocked");
      assert.match(empty.rows[0].reason, /cannot be empty/);
      const dec = await updateOne(api, "Account", IDS.account, { AnnualRevenue: "1.005" });
      assert.match(dec.rows[0].reason, /2 decimal places/);
      await assert.rejects(planUpdate(api, { object: "Account", changes: [{ id: IDS.account, values: { Id: "x" } }] }), WriteError);
    });
  });

  await test("record-fields edit: changed since the page read: the preview's old values are compared with the page's, and the person is told", async () => {
    await withOrg(async (api) => {
      const page = (await readRecord(api, IDS.account)).record; // what the page read
      await savePlan(await updateOne(api, "Account", IDS.account, { Phone: "someone else 1" }), { count: "1" }); // another person changes it
      const plan = await updateOne(api, "Account", IDS.account, { Phone: "mine", Website: "https://example.net" });
      const diff = changedSinceRead(plan, page);
      assert.deepEqual(diff.map((d) => d.field), ["Phone"], "Website was not touched by anyone");
      assert.deepEqual([diff[0].page, diff[0].now], ["+1 555 0100", "someone else 1"]);
      assert.match(changedSinceText(diff), /^Changed in Salesforce since this page read it: Account Phone \(this page showed "\+1 555 0100", Salesforce has "someone else 1"\)\./);
      assert.equal(changedSinceText([]), "");
      assert.deepEqual(changedSinceRead(plan, (await readRecord(api, IDS.account)).record), [], "nothing differs when the page read it just now");
    });
  });

  await test("record-fields edit: the panel's own check still stops a save over a record that changed since the preview", async () => {
    await withOrg(async (api) => {
      const plan = await updateOne(api, "Account", IDS.account, { Phone: "mine" });
      await savePlan(await updateOne(api, "Account", IDS.account, { Phone: "other" }), { count: "1" }); // changed after the preview was made
      const result = await savePlan(plan, { count: "1" });
      assert.equal(result.rows[0].status, "changed");
      assert.equal((await readRecord(api, IDS.account)).record.Phone, "other", "the other person's value was not saved over");
      assert.match(refusalWords(result.rows[0]).general[0], /Changed since the preview/);
    });
  });

  await test("record-fields edit: the switch off: nothing can be planned or sent, and no request with a body leaves the page", async () => {
    await withOrg(async (api, log) => {
      await assert.rejects(updateOne(api, "Account", IDS.account, { Phone: "x" }), (e) => e instanceof WriteError && e.code === "SWITCH_OFF");
      assert.equal(sent(log).length, 0);
      const facts = await readRecord(api, IDS.account); // reading still works
      assert.equal(facts.record.Phone, "+1 555 0100");
    }, { on: false });
  });

  await test("record-fields edit: the switch turned off between the preview and the save sends nothing", async () => {
    const off = { on: true };
    const savedLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
    Object.defineProperty(globalThis, "location", { value: { origin: "http://127.0.0.1:1" }, configurable: true, writable: true });
    useDevStorage({ get: async () => ({ allowChanges: off.on }) });
    try {
      const log = [], f = makeDemoFetch();
      const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", base: "http://127.0.0.1:1/sf", fetchImpl: async (u, i) => { log.push({ u, i }); return f(u, i); } });
      const plan = await updateOne(api, "Account", IDS.account, { Phone: "x" });
      off.on = false;
      const result = await savePlan(plan, { count: "1" });
      assert.equal(result.rows[0].status, "notsent");
      assert.equal(log.filter((l) => l.i?.body).length, 0);
    } finally {
      useDevStorage(null);
      if (savedLocation) Object.defineProperty(globalThis, "location", savedLocation); else delete globalThis.location;
    }
  });

  await test("record-fields edit: a record other than the one shown cannot be reached: the plan holds the shown record's Id only", async () => {
    await withOrg(async (api) => {
      await assert.rejects(planUpdate(api, { object: "Account", changes: [{ id: IDS.contact, values: { Phone: "x" } }] }), (e) => e instanceof WriteError && e.code === "BAD_ID", "an Id of another object");
      const plan = await updateOne(api, "Account", IDS.account, { Phone: "x" });
      assert.deepEqual(plan.rows.map((r) => r.id), [IDS.account]);
    });
  });

  // ===== the shared panel =====

  await test("change panel: a picklist or lookup shows what a person recognises together with the stored value, never only the tool's text", () => {
    const x = { oldText: "EMEA", newText: "NA", old: "EMEA", new: "NA" };
    const d = (f, side) => (side === "old" ? "Europe, Middle East and Africa" : "North America");
    assert.equal(valueShown(d, x, "old"), "Europe, Middle East and Africa (EMEA)");
    assert.equal(valueShown(d, x, "new"), "North America (NA)");
    assert.equal(valueShown(undefined, x, "new"), "NA", "no describer: the stored value as before");
    assert.equal(valueShown(() => "NA", x, "new"), "NA", "the same text is not repeated");
    assert.equal(valueShown(() => { throw new Error("boom"); }, x, "new"), "NA", "a describer that breaks changes nothing");
    assert.equal(valueShown(() => 5, x, "new"), "NA", "a describer that gives no text is ignored");
    assert.equal(valueShown(() => "Maria Example", { oldText: "", newText: "003000000000001DEMOAA" }, "old"), "Maria Example", "an empty old value shows the name only");
    assert.equal(valueShown(undefined, { oldText: "", newText: "x" }, "old"), "(empty)");
    assert.equal(valueShown(() => "Maria Example", { oldText: "", newText: "003000000000001DEMOAA" }, "new"), "Maria Example (003000000000001DEMOAA)", "a lookup: the name and the Id");
    const line = pendingLine({ label: "Region", display: "North America", stored: "NA" }, "Europe");
    assert.equal(line, "Region: Europe → North America (NA)");
  });

  // ===== the page and the guards =====

  await test("record-fields edit: the page draws nothing of editing unless the switch is on (the controls are made only by record-fields-edit.js, behind active())", () => {
    const edit = read(ext("tools/record-fields/record-fields-edit.js"));
    const page = read(ext("tools/record-fields/record-fields.js"));
    const html = read(ext("tools/record-fields/record-fields.html"));
    assert.ok(/function decorate[\s\S]{0,80}if \(!active\(\)\) return;/.test(edit), "decorate stops first");
    assert.ok(/\$\("#pendingBox"\)\.hidden = !on/.test(edit) && /const on = active\(\) && pending\.size > 0/.test(edit));
    for (const id of ["editNote", "pendingBox", "guardBox", "editStatus"]) assert.match(html, new RegExp(`id="${id}"[^>]*hidden`), `${id} starts hidden`);
    assert.ok(!/class="[^"]*\bmini\b[^"]*"[^>]*>Change</.test(html), "no Change button in the page's own html");
    assert.match(html, /Read-only unless you turn on changes in Settings\./, "one quiet line when the switch is off");
    assert.ok(page.includes("editor.guard(") && (page.match(/editor\.guard\(/g) || []).length >= 4, "Show, Enter, Refresh and the demo hints ask first");
    assert.equal(typeof createEditor, "function");
  });

  await test("record-fields edit: only record-fields-edit.js plans or mounts the panel; the reading files stay GET only; no creates, no savePlan in the tool", () => {
    const dir = ext("tools/record-fields");
    for (const name of readdirSync(dir)) {
      const s = code(read(path.join(dir, name)));
      if (name !== "record-fields-edit.js") assert.ok(!/planUpdate|mountChangePanel/.test(s), `${name} plans or shows a change`);
      assert.ok(!/planCreate|savePlan|NAMED_ACTIONS/.test(s), `${name} creates or saves on its own`);
    }
    for (const name of ["tools/record-fields/record-fields-read.js", "tools/record-fields/record-fields-edit-logic.js", "shared/field-edit-read.js", "shared/field-edit-logic.js"]) {
      const s = code(read(ext(name)));
      assert.ok(!/method\s*:|\.(post|patch|put|delete)\(|\bsend\(|fetch\(/.test(s), `${name} is not GET only`);
      const borrowed = name === "tools/record-fields/record-fields-edit-logic.js" ? 'import { sameValue } from "../../shared/org-write.js";' : name === "shared/field-edit-logic.js" ? 'import { sameValue } from "./org-write.js";' : "";
      assert.ok(!/org-write|change-panel/.test(borrowed ? s.replace(borrowed, "") : s), `${name} imports the writer or the panel (the logic only borrows sameValue)`);
    }
  });

  await test("record-fields edit: the new files are plain: copyright first, org text never as HTML, no storage, no remote code, no import from another tool or dev/", () => {
    for (const name of ["tools/record-fields/record-fields-edit.js", "tools/record-fields/record-fields-edit-logic.js", "shared/field-edit-read.js", "shared/field-edit-logic.js", "tools/record-fields/record-fields-demo.js"]) {
      const s = read(ext(name));
      assert.ok(s.startsWith("// Copyright (c) 2026 Sean R Fulton"), name);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "new Function", "localStorage", "chrome.storage", "sessionStorage", "document.write", "useDevStorage", "dev-changes"]) assert.ok(!s.includes(bad), `${name} uses ${bad}`);
      assert.ok(!/from\s+["'][^"']*\/dev\//.test(s) && !/from\s+["']\.\.\/(?!\.\.\/shared\/)[a-z-]+\//.test(s), `${name} imports from dev/ or another tool`);
      if (name.startsWith("shared/")) assert.ok(!/from\s+["'](\.\.\/)+tools\//.test(s), `${name} imports from a tool`);
    }
    assert.ok(read(ext("dev/dev-changes.js")).startsWith("// Copyright (c) 2026 Sean R Fulton"));
  });

  await test("dev: only menu-settings.js and the dev/ folder know about the stand-in switch; the released files do not mention the dev script", () => {
    const walk = (dir) => readdirSync(dir).flatMap((n) => {
      if (["tests", "dev", "samples", "icons", ".git", "node_modules"].includes(n)) return [];
      const full = path.join(dir, n);
      return statSync(full).isDirectory() ? walk(full) : /\.(js|mjs|html|json|css)$/.test(n) ? [full] : [];
    });
    for (const f of walk(ext("."))) {
      const rel = path.relative(ext("."), f).replace(/\\/g, "/"), s = read(f);
      assert.ok(!s.includes("dev-changes") && !s.includes("__devChanges"), `${rel} mentions the dev script`);
      if (rel !== "shared/menu-settings.js") assert.ok(!s.includes("useDevStorage"), `${rel} uses the stand-in storage`);
    }
    const dev = read(ext("dev/dev-changes.js"));
    assert.ok(dev.includes("useDevStorage"));
    const server = read(ext("dev/dev_server.py"));
    assert.ok(server.includes("dev-changes.js") && server.includes("allow_changes or (no_org and"));
  });

  // ===== review found: the review panel and the pending list, long values, late answers, leftovers =====
  await test("record-fields edit: a long value is cut at 200 characters, and when old and new start the same the shown part starts near the first difference", () => {
    const base = "x".repeat(300);
    const [o, n] = clipPair(base + "A", base + "B");
    assert.ok(o.startsWith("…") && n.startsWith("…"), "both start with an ellipsis");
    assert.ok(o.includes("A") && n.includes("B") && !n.includes("A"), "the difference is in view");
    assert.ok(o.length <= 200 + 2 && n.length <= 200 + 2);
    assert.deepEqual(clipPair("short", "other"), ["short", "other"], "short values are not cut");
    const [a, b] = clipPair("a".repeat(250), "b" + "a".repeat(249));
    assert.equal(a, "a".repeat(200) + "…", "different at the start: the plain cut");
    assert.equal(b, "b" + "a".repeat(199) + "…");
    const [c, d] = clipPair("x".repeat(250), "x".repeat(250) + "tail");
    assert.ok(d.includes("tail") && c.startsWith("…") && !c.includes("tail"), "one is the start of the other");
    const [e, f] = clipPair("x".repeat(205) + "1", "x".repeat(205) + "2");
    assert.ok(e.endsWith("1") && f.endsWith("2") && !e.endsWith("…"), "no ellipsis after the end of the text");
    const src = code(read(ext("shared/change-panel.js")));
    assert.ok(/Show all/.test(src) && /textContent = all \? full : shown/.test(src), "a cut value has a Show all that puts in the whole text, as text");
  });

  await test("record-fields edit: old and new are compared and shown with the same line breaks, and a change nobody can see is said in one line", () => {
    assert.equal(sameBreaks("a\r\nb\rc\nd"), "a\nb\nc\nd");
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i} of the text`).join("\n");
    const salesforce = (lines + "\nthe end is wrong").replace(/\n/g, "\r\n"), typed = lines + "\nthe end is right";
    const [o, n] = clipPair(salesforce, typed);
    assert.ok(!o.includes("\r") && !n.includes("\r"), "no carriage returns are shown");
    assert.ok(o.includes("wrong") && n.includes("right") && o.startsWith("…") && n.startsWith("…"), "the real difference is in view, not the first line break");
    assert.deepEqual(clipPair("a\r\nb", "a\nb"), ["a\nb", "a\nb"]);
    assert.equal(invisibleNote("one two", "one  two"), INVISIBLE_TEXT, "repeated spaces");
    assert.equal(invisibleNote("one two", "one two "), INVISIBLE_TEXT, "trailing space");
    assert.equal(invisibleNote("one two", "one\ntwo"), INVISIBLE_TEXT, "only a line break");
    assert.equal(invisibleNote("one\u00a0two", "one two"), INVISIBLE_TEXT, "kind of space");
    assert.equal(invisibleNote("one two", "one three"), "");
    assert.equal(invisibleNote("same", "same"), "");
    const src = code(read(ext("shared/change-panel.js"))), css = read(ext("shared/change-panel.css"));
    assert.ok(/class: "cp-valtext"/.test(src) && /\.cp-valtext \{[^}]*white-space: pre-wrap[^}]*overflow-wrap: break-word/.test(css), "values keep their line breaks and spaces, long words still break");
    assert.ok(/@media \(max-width: 480px\)[\s\S]*\.cp-valtext \{ overflow-wrap: anywhere/.test(css), "and on a narrow screen");
  });

  await test("record-fields edit: the list of waiting changes, a row's 'Will change to' and the announcement are cut like the review; a failed read clears focusBack and gives the focus back (source checks)", () => {
    const src = code(read(ext("tools/record-fields/record-fields-edit.js"))), page = code(read(ext("tools/record-fields/record-fields.js")));
    assert.ok(/shortPair\(name, p\.display\)\[1\]/.test(src) && /shortPair\(p\.name, p\.display\)/.test(src) && /will change to \$\{shortPair\(name, res\.display\)\[1\]\}/.test(src));
    const [co, cn] = clipPair("old", "x".repeat(32000));
    assert.equal(co, "old"); assert.equal(cn.length, 201, "a 32,000 character value is shown as 200 characters and an ellipsis");
    assert.ok(/readFailed: \(\) => \{ focusBack = ""; \}/.test(src), "the editor can forget where the focus was to go");
    assert.ok((page.match(/editor\.readFailed\(\)/g) || []).length === 2, "a read that fails (or cannot start) clears it");
    assert.ok(/from: \$\("#refresh"\)/.test(page) && /from: \$\("#show"\)/.test(page));
    assert.ok(/if \(from\) giveFocusBack\(failed \? \$\("#error"\) : from\)/.test(page) && /function giveFocusBack\(target\) \{ if \(focusLost\(\) && usable\(target\)\)/.test(page), "only when nothing usable has the focus");
    assert.ok(/id="error"[^>]*tabindex="-1"/.test(read(ext("tools/record-fields/record-fields.html"))), "the error can take focus");
  });

  await test("record-fields edit: a save is judged by what the plan held, not by what is pending later", () => {
    const snap = [{ name: "Phone" }, { name: "Website" }];
    const plan = { rows: [{ fields: [{ field: "Phone" }] }] };
    assert.deepEqual(sentFromPlan(snap, plan).map((x) => x.name), ["Phone"]);
    assert.deepEqual(sentFromPlan(snap, { rows: [{ fields: [] }] }), []);
    assert.equal(ALTERED_NOTE, "Your changes were altered, so review them again.");
  });

  await test("record-fields edit: every alteration of the pending list closes the review; late answers change nothing; a failed read after a save is told (source checks)", () => {
    const src = code(read(ext("tools/record-fields/record-fields-edit.js"))), page = code(read(ext("tools/record-fields/record-fields.js")));
    assert.equal((src.match(/\btouch\(\);/g) || []).length, 4, "add, make empty, undo and removing a value that is already there all call touch()");
    assert.ok(/function touch\(\)[\s\S]*?mounted\?\.destroy\(\)[\s\S]*?ALTERED_NOTE/.test(src));
    assert.ok(!/catch\(\(\) => \{\}\)/.test(src), "no error is thrown away");
    assert.ok(/pending\.get\(p\.name\) === p/.test(src) && !/pending\.values\(\)\]\.map\(\(p\) => \(\{ name: p\.name, type/.test(src), "only what the plan held is removed and reported");
    assert.ok(/SAVED_NOT_READ_NOTE/.test(src) && /keepResults: true/.test(page) && /read = true/.test(page), "the saved message stays when the record cannot be read again");
    assert.ok(/const stale = \(\)/.test(src) && /mine !== seq \|\| stale\(\)/.test(src) && /mine === prepSeq/.test(src) && /t === switchSeq/.test(src), "answers that come late are dropped");
    assert.ok(/getState\(\)\.facts !== facts/.test(src.slice(src.indexOf("async function updateWarnings"))), "the warnings of a record that was left are dropped");
  });

  await test("org write: each element of a list value is read once; after a lost answer the words fit what is left; the panel removes the confirm boxes after a save", async () => {
    useDevStorage({ get: async () => ({ allowChanges: true }) });
    try {
      const reads = new Map();
      const list = new Proxy(["a", "b"], { get(t, k, r) { if (typeof k === "string" && /^\d+$/.test(k)) reads.set(k, (reads.get(k) || 0) + 1); return Reflect.get(t, k, r); } });
      const org0 = createFakeOrg({ records: [{ Name: "ZZ Edit 1" }] });
      await planUpdate(org0.api, { object: "Account", changes: [{ id: [...org0.records.keys()][0], values: { Name: list } }] }).catch(() => {});
      assert.ok([...reads.values()].every((n) => n === 1) && reads.size === 2, `each element read once: ${JSON.stringify([...reads])}`);
      const phones = (org) => [...org.records.keys()].map((id) => ({ id, values: { Phone: "555" } }));
      // one group, answer lost but it was saved: nothing was left to send, so "the rest" is not mentioned and nothing is called stopped
      const one = createFakeOrg({ records: [{ Name: "ZZ Edit 1" }, { Name: "ZZ Edit 2" }], script: ["lose"] });
      const r1 = await savePlan(await planUpdate(one.api, { object: "Account", changes: phones(one) }), { count: "2" });
      assert.equal(r1.summary.saved, 2); assert.equal(r1.stopped, null);
      // one group, not saved, answer lost: unknown, said without "the rest"
      const two = createFakeOrg({ records: [{ Name: "ZZ Edit 1" }], script: ["lose-unsaved"] });
      const r2 = await savePlan(await planUpdate(two.api, { object: "Account", changes: phones(two) }), { count: "1" });
      assert.equal(r2.summary.unknown, 1); assert.match(r2.stopped, /did not arrive or could not be read$/);
    } finally { useDevStorage(null); }
    const panel = code(read(ext("shared/change-panel.js")));
    assert.ok((panel.match(/confirmBox\?\.remove\(\)/g) || []).length === 2, "the confirm boxes go with the button, after a save and after a save that could not start");
  });

  await test("record-fields edit: the demo takes saves only through the one composite request; anything else it refuses", async () => {
    const f = makeDemoFetch();
    const post = (url, body) => f(url, { body: JSON.stringify(body) });
    assert.equal((await post("https://demo.invalid/services/data/v67.0/sobjects/Account/describe/", {})).status, 405);
    const ok = await post("http://127.0.0.1:1/sf/services/data/v67.0/composite/sobjects", { allOrNone: false, records: [{ attributes: { type: "Account" }, id: IDS.account, Phone: "1" }] });
    assert.deepEqual(JSON.parse(await ok.text()), [{ id: IDS.account, success: true, errors: [] }]);
    const gone = await post("http://127.0.0.1:1/sf/services/data/v67.0/composite/sobjects", { allOrNone: false, records: [{ attributes: { type: "Account" }, id: IDS.notFound, Phone: "1" }] });
    assert.equal(JSON.parse(await gone.text())[0].errors[0].statusCode, "ENTITY_IS_DELETED");
    const rows = buildRows(await readRecord(new SfApi({ apiHost: "demo.invalid", sessionId: "d", fetchImpl: f }), IDS.account), { locale: "en-US" });
    assert.equal(rows.find((r) => r.name === "Phone").value, "1", "this demo org kept the save");
    const other = await readRecord(new SfApi({ apiHost: "demo.invalid", sessionId: "d", fetchImpl: makeDemoFetch() }), IDS.account);
    assert.equal(other.record.Phone, "+1 555 0100", "a new demo org starts clean");
  });

  // ===== the eleven fixes after the independent test =====

  await test("record-fields edit: the switch-off sentences are true at every moment (a save under way may still finish; nothing is claimed as sent or not sent without certainty)", () => {
    assert.ok(!/nothing was sent/i.test(SWITCHED_OFF_NOTE), "no claim about sending when no save was being watched");
    assert.match(SWITCHED_OFF_SAVING_NOTE, /already under way may still finish/);
    assert.match(OFF_AFTER_SAVE_NOTE, /no more editing/);
    const src = code(read(ext("tools/record-fields/record-fields-edit.js"))), panel = code(read(ext("shared/change-panel.js")));
    assert.ok(/onPress: \(\) => lock\(true\)/.test(src) && /onPress\?\.\(\)/.test(panel), "a save counts as running from the press of Save, before the request can leave");
    assert.ok(/showOff\(\); try \{ onAbort/.test(panel) && /function aborted\(\)/.test(src), "Save pressed with the switch already off: the page says nothing was sent");
    assert.ok(/if \(saving\) status = \[SWITCHED_OFF_SAVING_NOTE\]/.test(src), "off while saving: the pending list and the panel stay");
    assert.ok(/off = !allowed/.test(src) && /OFF_AFTER_SAVE_NOTE/.test(src.slice(src.indexOf("async function finished"))), "the result of a save that ended with the switch off is told, saved or not");
    assert.ok(/allowed \? "" : OFF_AFTER_SAVE_NOTE/.test(src), "the read after a save with the switch off still says the change was saved");
    for (const f of ["README.md", "CLAUDE.md", ...readdirSync(ext("docs", "tools")).map((n) => `docs/tools/${n}`)]) assert.ok(!/nothing can be sent\. Nothing is stored|editing was closed and nothing was sent/.test(read(ext(f))), `${f} does not claim nothing was sent`);
  });

  await test("record-fields edit: once the switch is on again, no panel or sentence about 'turned off' is left; an editor open during a save is locked, not lost", () => {
    const src = code(read(ext("tools/record-fields/record-fields-edit.js")));
    assert.ok(/status = status\.filter\(\(t\) => !OFF_NOTES\.includes\(t\)\)/.test(src) && /if \(unused\) \{ mounted\?\.destroy\(\)/.test(src), "an unused panel goes with the switch, the off sentences go when it is on");
    assert.ok(OFF_NOTES.includes(SWITCHED_OFF_NOTE) && OFF_NOTES.includes(SWITCHED_OFF_SAVING_NOTE));
    assert.ok(/open\.node\.inert = on/.test(src) && /what you typed stays in it/.test(src), "the open editor is locked with its text during a save");
  });

  await test("record-fields edit: the restore sentence is shown only when something was saved or may have been", async () => {
    const panel = code(read(ext("shared/change-panel.js")));
    assert.ok(/create \|\| !\(s\.saved \|\| s\.unknown\) \? null : el\("p", \{ class: "hint", text: RESTORE_TEXT/.test(panel));
    assert.ok(RESTORE_TEXT.startsWith("To put the old values back"));
  });

  await test("record-fields edit: labels the page names twice carry the API name", () => {
    const fields = [{ name: "A__c", label: "Status" }, { name: "B__c", label: "Status" }, { name: "C__c", label: "Fax" }];
    assert.deepEqual(labelsWithNames(["A__c", "B__c", "C__c", "Gone__c"], fields), ["Status (A__c)", "Status (B__c)", "Fax", "Gone__c"]);
  });

  await test("record-fields edit: a long text is sent with the line breaks the stored value has, and counted as sent", () => {
    const f = F("textarea", { length: 20, label: "Notes" });
    const crlf = "one\r\ntwo\r\nthree", lf = "one\ntwo\nthree";
    assert.equal(readInput(f, "one\ntwo\nfour", { current: crlf }).value, "one\r\ntwo\r\nfour", "stored with \\r\\n: sent with \\r\\n");
    assert.equal(readInput(f, "one\ntwo\nfour", { current: lf }).value, "one\ntwo\nfour", "stored with only \\n: sent with \\n");
    assert.equal(readInput(f, "a\nb", { current: "plain" }).value, "a\r\nb", "no line breaks stored: \\r\\n");
    assert.equal(readInput(f, "a\nb", { current: null }).value, "a\r\nb", "empty: \\r\\n");
    assert.equal(readInput(f, "one\ntwo\nfour", { current: "x\r\ny\nz" }).value, "one\r\ntwo\nfour", "mixed: each line takes the break stored at its place (more in record_fields_longtext_tests)");
    // the only change is one word: every other byte is as stored
    const old = "alpha\r\nbeta\r\n\r\ngamma delta", res = readInput(F("textarea", { length: 100 }), initialInput(F("textarea"), old).replace("delta", "omega"), { current: old });
    assert.equal(res.value, old.replace("delta", "omega"));
    assert.equal(res.note, "", "the kind of line break alone is no reason for a note about removed spaces");
    assert.equal(res.display, "alpha\nbeta\n\ngamma omega", "shown with visible line breaks");
    assert.equal(initialInput(F("textarea"), old), "alpha\nbeta\n\ngamma delta", "the box starts with \\n");
    assert.equal(readInput(F("textarea", { length: 100 }), "x\n", { current: old }).note, TRIM_NOTE, "a real trim is still told");
    assert.equal(readInput(F("textarea", { length: 100 }), "x\r\ny", { current: lf }).value, "x\ny", "a pasted \\r\\n follows the stored kind too");
    // length: a \r\n is two characters
    assert.equal(readInput(f, "123456789\n123456789", { current: crlf }).ok, true, "9 + 2 + 9 = 20");
    const over = readInput(f, "123456789\n1234567890", { current: crlf });
    assert.equal(over.ok, false);
    assert.match(over.why, /allows 20 characters, and this has 21/);
    assert.equal(readInput(f, "123456789\n1234567890", { current: lf }).ok, true, "with \\n it is 20");
    // the count under the box
    const c = longTextCount(f, "123456789\n123456789", crlf);
    assert.equal(c.n, 20); assert.equal(c.over, false);
    assert.match(c.text, /^20 of 20 characters\. Each line break counts as two characters\.$/);
    assert.equal(longTextCount(f, "123456789\n1234567890", crlf).over, true);
    assert.doesNotMatch(longTextCount(F("textarea", { length: 1000 }), "a\nb", crlf).text, /two/, "far from the limit: no hint");
    assert.doesNotMatch(longTextCount(f, "123456789\n1234567890", lf).text, /two/, "\\n counts as one: no hint");
    assert.doesNotMatch(longTextCount(f, "123456789012345678901", crlf).text, /two/, "no line break: no hint");
    assert.match(longTextCount(f, " a\n", crlf).text, /removed/);
  });

  await test("record-fields edit: a long text with line breaks that did not change is not a change", () => {
    const old = "a\r\nb";
    assert.equal(sameValue("textarea", old, readInput(F("textarea", { length: 50 }), "a\nb", { current: old }).value), true);
    const sent = [{ name: "N", type: "textarea", value: "a\r\nb2" }];
    assert.equal(afterSave(sent, { N: old }, { N: "a\r\nb2" }, [{ name: "N", type: "textarea" }]).typed.get("N"), "same");
    assert.equal(afterSave(sent, { N: old }, { N: "a\r\nb3" }, [{ name: "N", type: "textarea" }]).typed.get("N"), "different");
  });

  await test("record-fields edit: text with spaces or line breaks at its ends is told it was trimmed; a time reads 08:30", () => {
    const f = F("textarea", { length: 100 });
    assert.equal(readInput(f, "  abc\n").note, TRIM_NOTE);
    assert.equal(readInput(f, "abc").note, "");
    assert.equal(readInput(F("string"), " x ").value, "x");
    assert.equal(timeText("08:30:00.000Z"), "08:30");
    assert.equal(timeText("08:30:15.000Z"), "08:30:15");
    assert.equal(timeText("08:30"), "08:30");
    const t = readInput(F("time"), "08:30");
    assert.deepEqual([t.value, t.display, t.stored], ["08:30:00", "08:30", "08:30:00"]);
    assert.equal(readInput(F("time"), "08:30:15").display, "08:30:15");
    const src = code(read(ext("tools/record-fields/record-fields-edit.js")));
    assert.ok(/validity\.badInput/.test(src) && /needs a real \$\{kind === "datetime" \? "date and time" : "date"\}/.test(src) && /needs a real time/.test(src), "an impossible date, date and time or time is named, not 'Type a value'");
  });

  await test("record-fields edit: typing the value Salesforce has removes a waiting change and counts as altering the list; Refresh during a preview says the preview was dropped", () => {
    const src = code(read(ext("tools/record-fields/record-fields-edit.js")));
    assert.ok(/if \(pending\.has\(name\)\) return unchanged\(\);/.test(src) && /pending\.delete\(name\); refused\.delete\(name\); touch\(\);/.test(src));
    assert.ok(/if \(r\.state === "empty"\) \{ if \(pending\.has\(name\)\) return unchanged\(\)/.test(src), "Make empty on an empty field with a waiting change removes it too");
    assert.ok((src.match(/dropped\(\)/g) || []).length >= 3 && /REREAD_NOTE/.test(src));
  });

  await test("change panel: a narrow screen stacks each change; the table keeps its roles and header for screen readers", () => {
    const css = read(ext("shared/change-panel.css")), panel = read(ext("shared/change-panel.js"));
    const narrow = css.slice(css.indexOf("@media (max-width: 480px)"));
    assert.ok(/td::before \{ content: attr\(data-label\)/.test(narrow) && /tr, \.change-panel \.cp-wrap td \{ display: block/.test(narrow));
    assert.ok(!/min-width: 460px/.test(css), "no sideways scrolling table at 375px");
    assert.ok(/role: "columnheader"/.test(panel) && /"data-label": head\[i\]/.test(panel));
  });
}

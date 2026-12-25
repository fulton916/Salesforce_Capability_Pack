// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Field list for Excel". Called from run_tests.mjs with its shared `test` function.
// Every name, field and value here is made up.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi, API_VERSION } from "../shared/sfconn.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import {
  EXCEL_CELL_LIMIT, NOT_READ, NOT_AVAILABLE, NOT_RECORDED, typeInfo, isRequired, picklistInfo, buildRows, definitionsFrom, REQUIRED_NOTE, objectCellParts, descriptionCell, descriptionNote, lastChangedTitle, helpCell,
  lastChangedCell, requiredWords, formatLocal, filterRows, facetCounts, descriptionGaps, countLine, noDescriptionNote, summaryLine, problemList,
  matchObjects, pickContextObject, chunkText, fieldTable, fieldsCsv, fieldsTsv, splitNote, csvFileName, COLUMNS, hasNoDescription, sortRows, FAMILIES,
} from "../tools/field-list/field-list-logic.js";
import { readObjectList, readFields, readDefinitions, readOne, IN_FLIGHT } from "../tools/field-list/field-list-read.js";
import { demoFetch } from "../tools/field-list/field-list-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");

// ---------- helpers ----------

/** A field as describe lists it. */
const F = (name, o = {}) => ({
  name, label: name, type: "string", length: 80, precision: 0, scale: 0, digits: 0, custom: /__c$/.test(name), nillable: true, createable: true, updateable: true,
  defaultedOnCreate: false, defaultValue: null, defaultValueFormula: null, calculated: false, calculatedFormula: null, autoNumber: false, unique: false, externalId: false,
  inlineHelpText: null, picklistValues: [], referenceTo: [], controllerName: null, restrictedPicklist: false, cascadeDelete: false, extraTypeInfo: null, compoundFieldName: null, ...o,
});
const OBJ = { api: "Account", label: "Account" };
const defsOk = (entries) => ({ state: "ok", byName: definitionsFrom(entries) });
const entry = (api, o = {}) => ({ QualifiedApiName: api, Label: api, DataType: "Text(80)", Description: null, LastModifiedDate: null, LastModifiedBy: null, SecurityClassification: null, ...o });
const FAILED = { state: "failed", problem: "x", raw: "boom" };
const rowsOf = (fields, defs, obj = OBJ) => buildRows(obj, { fields }, defs);

/** Read a CSV the way Excel does: quotes, doubled quotes, line breaks inside quotes. */
function parseCsv(text) {
  assert.equal(text.charCodeAt(0), 0xfeff, "the file starts with a BOM");
  const s = text.slice(1);
  const rows = [];
  let row = [], cell = "", q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; } else if (c === "\r" && s[i + 1] === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; i++; } else cell += c;
  }
  assert.equal(cell, "", "the file ends with a line break");
  return rows;
}

/** A fake SfApi on top of the demo org that logs every request and refuses anything but a plain GET. */
function demoApi(over = {}) {
  const log = [];
  const fetchImpl = async (url, init) => {
    assert.ok(!init || (!init.method && !init.body), "only GET");
    log.push(String(url));
    if (over.fetch) { const r = await over.fetch(String(url)); if (r) return r; }
    return demoFetch(url);
  };
  const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", fetchImpl });
  api.log = log;
  return api;
}
const reply = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });

export async function run(test) {
  // ---------- registration ----------

  await test("field list: registered as a main tool that can start from the page's object, with its files, feedback entry and issue forms", () => {
    const t = TOOLS.find((x) => x.id === "field-list");
    assert.ok(t, "in TOOLS");
    assert.equal(t.title, "Field list for Excel");
    assert.equal(t.page, "tools/field-list/field-list.html");
    assert.equal(t.group, undefined, "a main tool, not a developer tool");
    assert.equal(t.context, true);
    assert.equal(FEEDBACK_TOOLS.fieldlist, `${t.title} (extension)`);
    for (const f of ["field-list.html", "field-list.js", "field-list.css", "field-list-read.js", "field-list-logic.js", "field-list-demo.js"]) assert.ok(readdirSync(ext("tools", "field-list")).includes(f), f);
    assert.ok(read(ext("tools", "field-list", "field-list.js")).includes("FEEDBACK_TOOLS.fieldlist"));
    for (const f of ["bug.yml", "enhancement.yml"]) assert.ok(read(path.join(here, "..", "..", ".github", "ISSUE_TEMPLATE", f)).includes(`- ${FEEDBACK_TOOLS.fieldlist}`), f);
    const ids = TOOLS.map((x) => x.id);
    assert.ok(ids.indexOf("field-list") === ids.indexOf("flow-usage") + 1, "right after Where is it used?");
  });

  await test("field list: every file starts with the licence comment", () => {
    for (const f of readdirSync(ext("tools", "field-list"))) {
      const head = read(ext("tools", "field-list", f)).split("\n").slice(0, 3).join("\n");
      assert.ok(head.includes("Copyright (c) 2026 Sean R Fulton. All rights reserved."), f);
    }
    assert.ok(read(ext("tools", "field-list", "field-list.html")).startsWith("<!doctype html>"));
    assert.ok(read(ext("tests", "field_list_tests.mjs")).includes("Copyright (c) 2026"));
  });

  // ---------- type words ----------

  await test("field list: the type in plain words", () => {
    const t = (o) => typeInfo(F("X", o)).text;
    assert.equal(t({ type: "string", length: 255 }), "Text (255)");
    assert.equal(t({ type: "picklist" }), "Picklist");
    assert.equal(t({ type: "picklist", restrictedPicklist: true }), "Picklist (restricted)");
    assert.equal(t({ type: "multipicklist" }), "Picklist (multi-select)");
    assert.equal(t({ type: "reference", referenceTo: ["Account"] }), "Lookup (Account)");
    assert.equal(t({ type: "reference", referenceTo: ["Contact", "Lead"] }), "Lookup (Contact, Lead)");
    assert.equal(t({ type: "reference", referenceTo: ["Account"], custom: true, cascadeDelete: true }), "Master-detail (Account)");
    assert.equal(t({ type: "reference", referenceTo: ["Account"], custom: false, cascadeDelete: true }), "Lookup (Account)", "only a custom field can be master-detail");
    assert.equal(t({ type: "reference", referenceTo: ["Thing"], extraTypeInfo: "externallookup" }), "External lookup (Thing)");
    assert.equal(t({ type: "double", calculated: true, calculatedFormula: "1+1" }), "Formula (Number)");
    assert.equal(t({ type: "string", calculated: true, calculatedFormula: "'a'" }), "Formula (Text)");
    assert.equal(t({ type: "currency", calculated: true, calculatedFormula: null }), "Calculated (Currency)");
    assert.equal(t({ type: "string", autoNumber: true }), "Auto number");
    assert.equal(t({ type: "double", precision: 18, scale: 2 }), "Number (18, 2)");
    assert.equal(t({ type: "currency", precision: 16, scale: 2 }), "Currency (16, 2)");
    assert.equal(t({ type: "percent", precision: 5, scale: 1 }), "Percent (5, 1)");
    assert.equal(t({ type: "int", digits: 9 }), "Number (9, 0)");
    assert.equal(t({ type: "boolean" }), "Checkbox");
    assert.equal(t({ type: "datetime" }), "Date/Time");
    assert.equal(t({ type: "textarea", length: 255 }), "Text area (255)");
    assert.equal(t({ type: "textarea", length: 32768, extraTypeInfo: "plaintextarea" }), "Long text area (32768)");
    assert.equal(t({ type: "textarea", length: 131072, extraTypeInfo: "richtextarea" }), "Rich text area (131072)");
    assert.equal(t({ type: "location" }), "Geolocation");
    assert.equal(t({ type: "address" }), "Address");
    assert.equal(t({ type: "encryptedstring", length: 20 }), "Text (encrypted, 20)");
    assert.equal(t({ type: "somethingnew" }), "somethingnew", "an unknown type is shown as Salesforce names it");
    for (const f of [F("a", { type: "reference", referenceTo: ["X"] }), F("b"), F("c", { type: "somethingnew" }), F("d", { calculated: true, calculatedFormula: "1" })]) assert.ok(FAMILIES.includes(typeInfo(f).family), typeInfo(f).family);
  });

  await test("field list: Required means the field setting, not a layout or a rule", () => {
    assert.equal(isRequired(F("Name", { nillable: false })), true);
    assert.equal(isRequired(F("Plain", { nillable: true })), false);
    assert.equal(isRequired(F("Created", { nillable: false, createable: false })), false, "a system field is filled in by Salesforce");
    assert.equal(isRequired(F("Flag", { type: "boolean", nillable: false })), false, "a checkbox is never empty");
    assert.equal(isRequired(F("OwnerId", { type: "reference", referenceTo: ["User"], nillable: false, defaultedOnCreate: true })), false, "Salesforce fills in the owner on create");
    assert.equal(isRequired(F("StageName", { nillable: false, defaultedOnCreate: false })), true);
    assert.equal(isRequired(F("Status", { nillable: true, defaultedOnCreate: true })), false);
    assert.match(REQUIRED_NOTE, /fills the field in by itself/, "the page's definition says the same rule");
    assert.match(REQUIRED_NOTE, /checkbox/);
    assert.equal(requiredWords({ required: true }), "Yes");
    assert.equal(requiredWords({ required: false }), "No");
    assert.equal(requiredWords({ required: null }), "Not known");
  });

  // ---------- picklists ----------

  await test("field list: picklist text names stored values, the default and the controlling field", () => {
    const f = F("Region__c", { type: "picklist", controllerName: "Country__c", picklistValues: [
      { label: "North", value: "North", active: true, defaultValue: true }, { label: "East side", value: "EAST", active: true, defaultValue: false }] });
    const byName = new Map([["country__c", F("Country__c", { label: "Country" })]]);
    const p = picklistInfo(f, byName);
    assert.equal(p.count, 2);
    assert.equal(p.text, "North (default); East side (stored as EAST)");
    assert.deepEqual(p.controller, { api: "Country__c", label: "Country" });
    assert.equal(picklistInfo(F("Plain"), byName), null, "a text field has no picklist");
    assert.equal(picklistInfo(F("Empty", { type: "picklist" })).count, 0, "an empty picklist is still a picklist");
    const row = rowsOf([f, byName.get("country__c")], defsOk([]))[1];
    const cells = fieldsCsv([row], { tz: "UTC" }).table;
    const get = (name) => cells.rows[0][cells.header.indexOf(name)];
    assert.equal(get("Picklist values"), "North (default); East side (stored as EAST)");
    assert.equal(get("Depends on (controlling field)"), "Depends on Country (Country__c)");
  });

  await test("field list: a picklist with many values is all there, in the row, the search and the file", () => {
    const values = Array.from({ length: 426 }, (_, i) => ({ label: `Zone ${i}`, value: `Z${i}`, active: true, defaultValue: false }));
    const rows = rowsOf([F("Zone__c", { type: "picklist", picklistValues: values })], defsOk([entry("Zone__c")]));
    assert.equal(rows[0].picklist.count, 426);
    assert.equal(filterRows(rows, { words: ["z425"] }).length, 1, "the last value is searchable");
    const t = fieldsCsv(rows, { tz: "UTC" }).table;
    assert.equal(t.rows[0][t.header.indexOf("Picklist values")].split("; ").length, 426);
  });

  // ---------- rows and the honesty rules ----------

  const FIELDS = [
    F("Id", { type: "id", custom: false, createable: false }),
    F("Name", { label: "Account Name", nillable: false, custom: false }),
    F("BillingAddress", { label: "Billing Address", type: "address", custom: false }),
    F("BillingCity", { label: "Billing City", custom: false, compoundFieldName: "BillingAddress" }),
    F("Documented__c", { label: "Documented", inlineHelpText: "Help, with \"quotes\"\nand a second line" }),
    F("Bare__c", { label: "Bare" }),
    F("Hidden__c", { label: "Hidden" }),
    F("Flag__c", { label: "Flag", type: "boolean" }),
  ];
  const DEFS = [
    entry("Id"), entry("Name"), entry("BillingAddress"),
    entry("Documented__c", { Description: "Counts renewals.", LastModifiedDate: "2026-11-12T22:48:53.000+0000", LastModifiedBy: { Name: "Priya Shah" } }),
    entry("Bare__c", { LastModifiedDate: "2026-10-01T10:00:00.000+0000", LastModifiedBy: { Name: "Tom Becker" }, Description: "   " }),
    entry("Flag__c", { LastModifiedDate: "2026-10-02T10:00:00.000+0000", LastModifiedBy: null }),
    entry("OnlyInDefinitions", { Label: "Only Definitions", DataType: "Lookup()" }),
  ];
  const byApi = (rows, api) => rows.find((r) => r.api === api);

  await test("field list: description and last change have a state for every case, and only 'empty' counts as no description", () => {
    const rows = rowsOf(FIELDS, defsOk(DEFS));
    assert.equal(byApi(rows, "Documented__c").description.state, "value");
    assert.equal(byApi(rows, "Bare__c").description.state, "empty", "blank text is no description");
    assert.equal(byApi(rows, "Name").description.state, "empty", "a standard field has an entry with no description");
    assert.equal(byApi(rows, "BillingCity").description.state, "part", "a part of an address has no entry of its own");
    assert.equal(byApi(rows, "BillingCity").description.text, "", "the Description cell holds only real descriptions");
    assert.equal(descriptionNote(byApi(rows, "BillingCity")).text, "Part of Billing Address");
    assert.equal(byApi(rows, "Hidden__c").description.state, "absent", "no entry in the definition list");
    assert.equal(descriptionCell(byApi(rows, "Hidden__c")).text, "");
    assert.equal(descriptionNote(byApi(rows, "Hidden__c")).text, NOT_AVAILABLE);
    assert.equal(descriptionCell(byApi(rows, "Bare__c")).text, "");
    assert.equal(descriptionNote(byApi(rows, "Bare__c")).text, "No description");
    assert.equal(descriptionNote(byApi(rows, "Name")).text, "Standard field (Salesforce keeps no description for it)", "a standard field is not said to lack a description");
    assert.equal(descriptionNote(byApi(rows, "Documented__c")).text, "");
    // last change
    assert.equal(byApi(rows, "Documented__c").lastChanged.state, "value");
    assert.equal(lastChangedCell(byApi(rows, "Documented__c"), "UTC").when, "2026-11-12 22:48");
    assert.equal(lastChangedCell(byApi(rows, "Documented__c"), "UTC").by, "Priya Shah");
    assert.equal(lastChangedCell(byApi(rows, "Flag__c"), "UTC").by, "Not recorded", "a date with nobody named");
    assert.equal(byApi(rows, "Name").lastChanged.state, "none");
    assert.equal(lastChangedCell(byApi(rows, "Name"), "UTC").when, NOT_RECORDED, "no change information says so, it is not blank");
    assert.equal(lastChangedCell(byApi(rows, "Hidden__c"), "UTC").when, NOT_AVAILABLE);
    assert.equal(lastChangedCell(byApi(rows, "BillingCity"), "UTC").when, "Part of Billing Address");
    // only "empty" is no description
    const none = filterRows(rows, { noDescription: true }).map((r) => r.api).sort();
    assert.deepEqual(none, ["Bare__c", "Flag__c"], "standard fields cannot carry a description, so they are not 'no description'");
    assert.deepEqual(descriptionGaps(rows), { failed: 0, absent: 1 });
  });

  await test("field list: a field Salesforce names as its own compound field is not 'part of' anything, a real part still is", () => {
    const fields = [
      F("Name", { label: "Account Name", nillable: false, custom: false, compoundFieldName: "Name" }),
      F("BillingAddress", { label: "Billing Address", type: "address", custom: false }),
      F("BillingCity", { label: "Billing City", custom: false, compoundFieldName: "BillingAddress" }),
    ];
    const rows = rowsOf(fields, defsOk([entry("Name"), entry("BillingAddress")]));
    const name = byApi(rows, "Name");
    assert.equal(name.partOf, "");
    assert.equal(name.description.state, "empty");
    assert.equal(descriptionNote(name).text, "Standard field (Salesforce keeps no description for it)");
    assert.notEqual(lastChangedCell(name, "UTC").when, "Part of Account Name");
    assert.equal(name.lastChanged.state, "none");
    const city = byApi(rows, "BillingCity");
    assert.equal(city.partOf, "Billing Address");
    const t = fieldsCsv(rows, { tz: "UTC" }).table;
    assert.equal(t.rows[rows.indexOf(name)][t.header.indexOf("Part of")], "");
    assert.equal(t.rows[rows.indexOf(city)][t.header.indexOf("Part of")], "Billing Address");
  });

  await test("field list: the Object cell shows the name once when label and API name are the same", () => {
    assert.deepEqual(objectCellParts({ objectLabel: "Account", object: "Account" }), ["Account"]);
    assert.deepEqual(objectCellParts({ objectLabel: "Invoice", object: "Invoice__c" }), ["Invoice", "Invoice__c"]);
  });

  await test("field list: 'custom fields with no description' counts only fields that can carry a description, and the count equals the rows shown", () => {
    const fields = [
      F("Name", { custom: false }), F("Phone", { custom: false }),
      F("A__c", { label: "A" }), F("B__c", { label: "B" }), F("C__c", { label: "C" }),
    ];
    const defs = defsOk([entry("Name"), entry("Phone", { Description: "Odd but present" }), entry("A__c"), entry("B__c", { Description: "Has one" })]);
    const rows = rowsOf(fields, defs); // C__c has no entry: not judged
    const shown = filterRows(rows, { noDescription: true });
    assert.deepEqual(shown.map((r) => r.api), ["A__c"]);
    assert.equal(facetCounts(rows, {}).noDescription, shown.length);
    assert.equal(hasNoDescription(byApi(rows, "Name")), false, "a standard field cannot be given a description in Setup");
    assert.equal(hasNoDescription(byApi(rows, "C__c")), false);
    assert.match(noDescriptionNote(rows, { noDescription: true }), /1 custom field that Salesforce gives no description entry for/);
  });

  await test("field list: the last-changed heading names the time zone, on the page and in the file", () => {
    assert.equal(lastChangedTitle("America/New_York"), "Last changed (America/New_York)");
    assert.match(lastChangedTitle(""), /time zone/);
    const rows = rowsOf(FIELDS, defsOk(DEFS));
    for (const tz of ["UTC", "America/New_York"]) {
      const t = fieldsCsv(rows, { tz }).table;
      assert.ok(t.header.includes(`Last changed (${tz})`), tz);
      assert.ok(!t.header.includes("Last changed"));
    }
    const page = read(ext("tools", "field-list", "field-list.js"));
    assert.ok(page.includes("lastChangedTitle(TZ)"));
  });

  await test("field list: a field only the definition list has is a row too, marked as such, and nothing is left out", () => {
    const rows = rowsOf(FIELDS, defsOk(DEFS));
    assert.equal(rows.length, FIELDS.length + 1);
    const extra = byApi(rows, "OnlyInDefinitions");
    assert.equal(extra.definitionOnly, true);
    assert.equal(extra.required, null);
    assert.equal(helpCell(extra).text, NOT_AVAILABLE);
    assert.equal(extra.key, "Account.OnlyInDefinitions");
    assert.equal(new Set(rows.map((r) => r.key)).size, rows.length, "rows are keyed by object and field API name");
  });

  await test("field list: when the description read failed, the cells say so and the 'no description' filter does not count those fields", () => {
    const rows = rowsOf(FIELDS, FAILED);
    assert.equal(rows.length, FIELDS.length);
    for (const r of rows) {
      assert.equal(r.description.state, "failed");
      assert.equal(descriptionCell(r).text, "", "a failed read is not shown as a description");
      assert.deepEqual(descriptionNote(r), { text: NOT_READ, kind: "warn" });
      assert.equal(lastChangedCell(r, "UTC").when, NOT_READ);
      assert.equal(lastChangedCell(r, "UTC").by, NOT_READ);
      assert.equal(r.sensitivity.text, NOT_READ);
      assert.equal(hasNoDescription(r), false);
    }
    assert.equal(filterRows(rows, { noDescription: true }).length, 0);
    assert.equal(facetCounts(rows, {}).noDescription, 0);
    assert.deepEqual(descriptionGaps(rows), { failed: FIELDS.length, absent: 0 });
    assert.match(noDescriptionNote(rows, { noDescription: true }), /4 custom fields whose description could not be read/);
    // the help text, type and required setting still come from the describe, so they stay
    assert.equal(byApi(rows, "Documented__c").helpText, "Help, with \"quotes\"\nand a second line");
    assert.equal(byApi(rows, "Name").required, true);
    // and the CSV says it, it does not leave the cells empty
    const t = fieldsCsv(rows, { tz: "UTC" }).table;
    const col = (n) => t.header.indexOf(n);
    for (const r of t.rows) { assert.equal(r[col("Description")], ""); assert.equal(r[col("Description note")], NOT_READ); assert.equal(r[col(lastChangedTitle("UTC"))], ""); assert.equal(r[col("Last changed by")], ""); assert.equal(r[col("Last changed note")], NOT_READ); }
  });

  await test("field list: the one problem list names failed objects first, then objects whose descriptions failed, with the raw text kept apart", () => {
    const result = { objects: [
      { api: "A", label: "Alpha", state: "ok", fields: 3, defsFailed: true, defsProblem: "Descriptions failed.", defsRaw: "raw-defs" },
      { api: "B", label: "Beta", state: "failed", fields: 0, problem: "Beta failed.", raw: "raw-beta" },
      { api: "C", label: "Gamma", state: "ok", fields: 4, defsFailed: false },
    ] };
    const p = problemList(result);
    assert.equal(p.length, 2);
    assert.ok(p[0].text.startsWith("Beta (B)") && p[0].text.includes("Beta failed.") && !p[0].text.includes("raw-beta"));
    assert.equal(p[0].raw, "raw-beta");
    assert.ok(p[1].text.includes("not counted as having no description") && p[1].raw === "raw-defs");
    assert.equal(summaryLine(result), "7 fields of 2 objects; 1 object could not be read.");
    assert.equal(summaryLine({ objects: [{ state: "ok", fields: 1 }] }), "1 field of 1 object.");
  });

  await test("field list: rows come out in label order (like Setup), objects in the order they were chosen", () => {
    const a = rowsOf([F("Zed__c", { label: "Zed" }), F("alpha__c", { label: "alpha" }), F("Beta__c", { label: "Beta" })], defsOk([]), { api: "Zeta", label: "Zeta" });
    const b = rowsOf([F("Mid__c", { label: "Mid" })], defsOk([]), { api: "Alpha", label: "Alpha" });
    const merged = sortRows([...a, ...b]);
    assert.deepEqual(merged.map((r) => r.api), ["alpha__c", "Beta__c", "Zed__c", "Mid__c"]);
  });

  // ---------- search and filters ----------

  await test("field list: one search box matches label, API name, description, help text and picklist values (and nothing else)", () => {
    const fields = [
      F("Region__c", { label: "Sales Region", type: "picklist", picklistValues: [{ label: "Far North", value: "FN", active: true }], inlineHelpText: "Pick the nearest depot" }),
      F("Other__c", { label: "Other", type: "string" }),
    ];
    const rows = rowsOf(fields, defsOk([entry("Region__c", { Description: "Used by the territory report" }), entry("Other__c")]));
    const n = (text) => filterRows(rows, { words: text.toLowerCase().split(/\W+/).filter(Boolean) }).length;
    assert.equal(n("sales region"), 1, "label");
    assert.equal(n("region c"), 1, "API name");
    assert.equal(n("territory report"), 1, "description");
    assert.equal(n("nearest depot"), 1, "help text");
    assert.equal(n("far north"), 1, "picklist label");
    assert.equal(n("FN"), 1, "picklist stored value");
    assert.equal(n("Account"), 0, "the object name is not searched; use the Object choice");
    assert.equal(n("text"), 0, "the type is not searched; use the Type choice");
    assert.equal(n(""), 2);
    assert.equal(n("nearest nothing"), 0, "every word must match");
  });

  await test("field list: custom only, no description, required and type, with counts that say what ticking would show", () => {
    const rows = rowsOf(FIELDS, defsOk(DEFS));
    const c0 = facetCounts(rows, {});
    assert.equal(c0.custom, 4);
    assert.equal(c0.noDescription, 2, "only custom fields with a read description that is empty");
    assert.equal(c0.required, 1);
    assert.equal(filterRows(rows, { custom: true, noDescription: true }).map((r) => r.api).sort().join(), "Bare__c,Flag__c", "the custom fields that have no description");
    // each count is what ticking that choice (with the other choices as they are) would show
    const f = { custom: true };
    const c1 = facetCounts(rows, f);
    assert.equal(c1.noDescription, filterRows(rows, { ...f, noDescription: true }).length);
    assert.equal(c1.required, filterRows(rows, { ...f, required: true }).length);
    assert.equal(c1.custom, filterRows(rows, f).length);
    const withText = { words: ["bare"], noDescription: true };
    assert.equal(facetCounts(rows, withText).custom, filterRows(rows, { ...withText, custom: true }).length);
    // types: each type's count equals the rows that choice shows
    const types = facetCounts(rows, { custom: true }).types;
    for (const [t, n] of types) assert.equal(filterRows(rows, { custom: true, type: t }).length, n, t);
    assert.equal([...types.values()].reduce((a, b) => a + b, 0), filterRows(rows, { custom: true }).length);
    // object choice
    const two = [...rows, ...rowsOf([F("X__c")], defsOk([entry("X__c")]), { api: "Case", label: "Case" })];
    assert.equal(filterRows(two, { object: "Case" }).length, 1);
    assert.equal(facetCounts(two, {}).objects.get("Account"), rows.length);
    assert.equal(countLine(3, 1234), "Showing 3 of 1,234 fields.");
    assert.equal(countLine(1, 1), "Showing 1 of 1 field.");
  });

  await test("field list: the object list search and the page's object", () => {
    const list = [{ api: "Account", label: "Account", custom: false }, { api: "Customer_Account__c", label: "Customer Account", custom: true }, { api: "Case", label: "Case", custom: false }];
    assert.deepEqual(matchObjects(list, "account").items.map((o) => o.api), ["Account", "Customer_Account__c"], "label starts first");
    assert.deepEqual(matchObjects(list, "customer account").items.map((o) => o.api), ["Customer_Account__c"]);
    assert.equal(matchObjects(list, "").total, 3);
    assert.equal(matchObjects(list, "", 2).items.length, 2);
    assert.equal(matchObjects(list, "", 2).total, 3, "the total is the number of matches, not the number listed");
    assert.equal(pickContextObject(list, { object: "case" }), "Case");
    assert.equal(pickContextObject(list, { object: "Nothing" }), "");
    assert.equal(pickContextObject(list, { object: "01Ixx0000000001" }), "");
    assert.equal(pickContextObject(list, null), "");
  });

  // ---------- CSV and Excel text ----------

  await test("field list: the CSV has a BOM, one row per field, and keeps quotes, commas and line breaks whole", () => {
    const rows = rowsOf(FIELDS, defsOk(DEFS));
    const csv = fieldsCsv(rows, { tz: "UTC" });
    assert.equal(csv.text.charCodeAt(0), 0xfeff);
    assert.ok(csv.text.endsWith("\r\n"));
    const parsed = parseCsv(csv.text);
    assert.equal(parsed.length, rows.length + 1);
    assert.deepEqual(parsed[0], COLUMNS.map((c) => (c.id === "when" ? lastChangedTitle("UTC") : c.title)));
    for (const r of parsed) assert.equal(r.length, COLUMNS.length);
    const col = (n) => parsed[0].indexOf(n);
    const doc = parsed.find((r) => r[col("API name")] === "Documented__c");
    assert.equal(doc[col("Help text")], "Help, with \"quotes\"\nand a second line");
    assert.equal(doc[col("Description")], "Counts renewals.");
    assert.equal(doc[col("Type")], "Text (80)");
    assert.equal(doc[col("Custom field")], "Yes");
    assert.equal(doc[col("Last changed (UTC)")], "2026-11-12 22:48", "the heading names the time zone");
    assert.equal(doc[col("Description note")], "");
    assert.equal(doc[col("Last changed by")], "Priya Shah");
    assert.equal(doc[col("Object")], "Account");
    assert.equal(doc[col("Object API name")], "Account");
    const name = parsed.find((r) => r[col("API name")] === "Name");
    assert.equal(name[col("Required")], "Yes");
    assert.equal(name[col("Description")], "", "a read that worked and found nothing is an empty cell");
    assert.equal(name[col("Last changed (UTC)")], "");
    assert.equal(name[col("Last changed by")], "");
    assert.equal(name[col("Last changed note")], NOT_RECORDED);
    assert.equal(name[col("Description note")], "Standard field (Salesforce keeps no description for it)");
    const city = parsed.find((r) => r[col("API name")] === "BillingCity");
    assert.equal(city[col("Description")], "", "a part of an address has no description");
    assert.equal(city[col("Description note")], "Part of Billing Address");
    assert.equal(city[col("Last changed (UTC)")], "", "a column of dates holds no sentence; Part of and the Description note say why it is empty");
    assert.equal(city[col("Last changed by")], "");
    assert.equal(city[col("Last changed note")], "Part of Billing Address");
    assert.equal(parsed.find((r) => r[col("API name")] === "BillingCity")[col("Part of")], "Billing Address");
    assert.deepEqual(csv.splits, []);
  });

  await test("field list: a value starting with = + - or @ is guarded in the CSV and in the Excel text (a plain negative number is left alone)", () => {
    const rows = rowsOf([
      F("A__c", { label: "=SUM(A1)", inlineHelpText: "+1 level above" }),
      F("B__c", { label: "@cmd", inlineHelpText: "-5" }),
      F("C__c", { label: "-note", picklistValues: [{ label: "=Bonus", value: "B", active: true }], type: "picklist" }),
    ], defsOk([entry("A__c", { Description: "=HYPERLINK(\"x\")" })]));
    const parsed = parseCsv(fieldsCsv(rows, { tz: "UTC" }).text);
    const col = (n) => parsed[0].indexOf(n);
    const get = (api, n) => parsed.find((r) => r[col("API name")] === api)[col(n)];
    assert.equal(get("A__c", "Field label"), "'=SUM(A1)");
    assert.equal(get("A__c", "Help text"), "'+1 level above");
    assert.equal(get("A__c", "Description"), "'=HYPERLINK(\"x\")");
    assert.equal(get("B__c", "Field label"), "'@cmd");
    assert.equal(get("B__c", "Help text"), "-5", "a plain negative number is a number, not a formula");
    assert.equal(get("C__c", "Field label"), "'-note");
    assert.equal(get("C__c", "Picklist values"), "'=Bonus (stored as B)");
    const tsv = fieldsTsv(rows, { tz: "UTC" }).text;
    assert.ok(tsv.includes("\t'=SUM(A1)\t") || tsv.includes("'=SUM(A1)"), "Excel text guards it too");
    assert.ok(!/(^|\t)=SUM/m.test(tsv));
  });

  await test("field list: Excel's 32,767 character limit: a longer cell continues in the next column, nothing is cut, and the page and file say so", () => {
    assert.equal(EXCEL_CELL_LIMIT, 32767);
    const values = Array.from({ length: 600 }, (_, i) => ({ label: `Service area number ${String(i).padStart(4, "0")} with a long descriptive label`, value: `S${i}`, active: true }));
    const long = "x".repeat(40000);
    const rows = rowsOf([F("Area__c", { type: "picklist", picklistValues: values }), F("Short__c", { inlineHelpText: "short" }), F("Huge__c", { inlineHelpText: `=${long}` })], defsOk([entry("Area__c"), entry("Short__c"), entry("Huge__c")]));
    const original = rows.find((r) => r.api === "Area__c").picklist.text;
    assert.ok(original.length > EXCEL_CELL_LIMIT, "the test value is longer than a cell");
    const csv = fieldsCsv(rows, { tz: "UTC" });
    const parsed = parseCsv(csv.text);
    const header = parsed[0];
    // the extra columns are named, in the file
    assert.ok(header.includes("Picklist values (part 1 of 2)") && header.includes("Picklist values (part 2 of 2)"), header.join("|"));
    assert.ok(header.includes("Help text (part 1 of 2)") && header.includes("Help text (part 2 of 2)"));
    assert.deepEqual(csv.splits.map((s) => [s.title, s.cells, s.parts]), [["Help text", 1, 2], ["Picklist values", 1, 2]]);
    // no cell passes the limit, every row has the same number of columns
    for (const r of parsed) { assert.equal(r.length, header.length); for (const cell of r) assert.ok(cell.length <= EXCEL_CELL_LIMIT, `a cell has ${cell.length} characters`); }
    // joining the parts gives back the whole text
    const area = parsed.find((r) => r[header.indexOf("API name")] === "Area__c");
    assert.equal(area[header.indexOf("Picklist values (part 1 of 2)")] + area[header.indexOf("Picklist values (part 2 of 2)")], original);
    assert.ok(area[header.indexOf("Picklist values (part 1 of 2)")].endsWith("; "), "split between two values");
    const huge = parsed.find((r) => r[header.indexOf("API name")] === "Huge__c");
    assert.equal(huge[header.indexOf("Help text (part 1 of 2)")].startsWith("'="), true, "still guarded");
    assert.equal(huge[header.indexOf("Help text (part 1 of 2)")].slice(1) + huge[header.indexOf("Help text (part 2 of 2)")], `=${long}`);
    // the short rows have empty continuation cells
    const short = parsed.find((r) => r[header.indexOf("API name")] === "Short__c");
    assert.equal(short[header.indexOf("Help text (part 2 of 2)")], "");
    // the page says so
    const note = splitNote(csv.splits);
    assert.match(note, /32,767 characters/);
    assert.match(note, /Nothing was cut/);
    assert.match(note, /"Picklist values" cell/);
    assert.equal(splitNote([]), "");
    // the Excel text follows the same rule
    const tsv = fieldsTsv(rows, { tz: "UTC" });
    assert.deepEqual(tsv.splits, csv.splits);
    assert.ok(tsv.table.header.includes("Picklist values (part 2 of 2)"));
    // chunkText: exactly at the limit stays whole, one over is split, never inside a surrogate pair
    assert.equal(chunkText("a".repeat(10), 10).length, 1);
    assert.equal(chunkText("a".repeat(11), 10).length, 2);
    const emoji = "😀".repeat(20);
    for (const p of chunkText(emoji, 7)) assert.ok(!/[\ud800-\udbff]$/.test(p) && !/^[\udc00-\udfff]/.test(p));
    assert.equal(chunkText(emoji, 7).join(""), emoji);
    assert.equal(chunkText("", 10).join(""), "");
    // a cell exactly one under the limit that starts with = still fits after the guard apostrophe
    const edge = rowsOf([F("E__c", { inlineHelpText: `=${"y".repeat(EXCEL_CELL_LIMIT - 1)}` })], defsOk([entry("E__c")]));
    const ep = parseCsv(fieldsCsv(edge, { tz: "UTC" }).text);
    for (const cell of ep[1]) assert.ok(cell.length <= EXCEL_CELL_LIMIT);
  });

  await test("field list: Excel text (tab separated) quotes a cell with a tab, a quote or a line break", () => {
    const rows = rowsOf([F("T__c", { inlineHelpText: "a\tb\n\"c\"" })], defsOk([entry("T__c")]));
    const tsv = fieldsTsv(rows, { tz: "UTC" }).text;
    assert.ok(tsv.includes('"a\tb\n""c"""'), tsv);
    const lines = tsv.split("\r\n");
    assert.equal(lines.at(-1), "");
    assert.equal(lines[0].split("\t").length, COLUMNS.length);
  });

  await test("field list: file names say the objects and whether only the shown rows are in the file", () => {
    const d = new Date(2026, 11, 12, 9, 0, 0);
    assert.equal(csvFileName(["Account", "Case"], d), "field-list_Account-Case_2026-12-12.csv");
    assert.equal(csvFileName(["Account"], d, { partial: true }), "field-list_Account_2026-12-12_shown.csv");
    assert.equal(csvFileName(["A", "B", "C", "D"], d), "field-list_4-objects_2026-12-12.csv");
    assert.equal(csvFileName(["My Odd/Name"], d), "field-list_My_Odd_Name_2026-12-12.csv");
  });

  await test("field list: times are shown in the given time zone", () => {
    assert.equal(formatLocal(Date.parse("2026-11-12T22:48:53Z"), "UTC"), "2026-11-12 22:48");
    assert.equal(formatLocal(Date.parse("2026-11-12T22:48:53Z"), "Asia/Tokyo"), "2026-11-13 07:48");
    assert.equal(formatLocal(NaN, "UTC"), "");
  });

  // ---------- the reader ----------

  await test("field list: CSV and Excel text keep dates and names clean; the reasons sit in the note columns (every demo object, failed read included)", async () => {
    const api = demoApi();
    const list = await readObjectList(api);
    const r = await readFields(api, list);
    assert.ok(r.rows.some((x) => x.lastChanged.state === "failed"), "the failed-read object is in the set");
    assert.ok(r.rows.some((x) => x.definitionOnly), "a row only the definition list has is in the set");
    const date = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
    const name = /^[^\d\s][\p{L}\p{N} .'-]*$/u;
    for (const [text, sep] of [[fieldsCsv(r.rows, { tz: "UTC" }).text, "csv"], [fieldsTsv(r.rows, { tz: "UTC" }).text, "tsv"]]) {
      const grid = sep === "csv" ? parseCsv(text) : text.trim().split("\r\n").map((l) => l.split("\t"));
      const h = grid[0];
      const iw = h.indexOf("Last changed (UTC)"), ib = h.indexOf("Last changed by"), inote = h.indexOf("Last changed note"), ihn = h.indexOf("Help text note"), ih = h.indexOf("Help text");
      assert.ok(iw >= 0 && ib >= 0 && inote >= 0 && ihn >= 0);
      let dates = 0, empty = 0;
      for (const row of grid.slice(1)) {
        assert.ok(row[iw] === "" || date.test(row[iw]), `date column holds only a date: ${row[iw]}`);
        assert.ok(row[ib] === "" || name.test(row[ib]), `by column holds only a name: ${row[ib]}`);
        if (row[iw] === "") { empty++; assert.ok(row[inote] !== "", "an empty date always has its reason beside it"); } else dates++;
        assert.ok(!/^(Not available from Salesforce|Could not be read|Not recorded by Salesforce)$/.test(row[ih]));
      }
      assert.ok(dates > 0 && empty > 0);
    }
    const t = fieldTable(r.rows, { tz: "UTC" });
    const col = (n) => t.header.indexOf(n);
    const failed = r.rows.findIndex((x) => x.lastChanged.state === "failed");
    assert.equal(t.rows[failed][col("Last changed note")], NOT_READ, "a failed read is never a checked blank");
    assert.equal(t.rows[failed][col("Last changed (UTC)")], "");
    const none = r.rows.findIndex((x) => x.lastChanged.state === "none");
    assert.equal(t.rows[none][col("Last changed note")], NOT_RECORDED);
    const part = r.rows.findIndex((x) => x.lastChanged.state === "part");
    assert.ok(t.rows[part][col("Last changed note")].startsWith("Part of "));
    const noName = r.rows.findIndex((x) => x.lastChanged.state === "value" && !x.lastChanged.by);
    if (noName >= 0) assert.equal(t.rows[noName][col("Last changed note")], "Name not recorded by Salesforce");
  });

  await test("field list: help text of a definition-only row is empty and the Help text note holds the reason", () => {
    const rows = rowsOf(FIELDS, defsOk(DEFS));
    const t = fieldTable(rows, { tz: "UTC" });
    const i = rows.findIndex((x) => x.definitionOnly);
    assert.equal(t.rows[i][t.header.indexOf("Help text")], "");
    assert.equal(t.rows[i][t.header.indexOf("Help text note")], NOT_AVAILABLE);
    const j = rows.findIndex((x) => x.api === "Documented__c");
    assert.equal(t.rows[j][t.header.indexOf("Help text note")], "");
  });

  await test("field list: the reader asks for the newest version first, then reads every chosen object with GET only", async () => {
    const api = demoApi();
    const list = await readObjectList(api);
    assert.equal(api.log[0].endsWith("/services/data/"), true, "the version list comes first");
    assert.equal(api.apiVersion, "68.0");
    assert.ok(list.length >= 20 && list.every((o) => o.api && o.label));
    const r = await readFields(api, list.filter((o) => ["Account", "Case"].includes(o.api)));
    assert.deepEqual(r.objects.map((o) => o.api), ["Account", "Case"]);
    assert.ok(api.log.slice(1).every((u) => u.includes("/v68.0/")), "every later read is at the newest version");
    assert.ok(api.log.every((u) => !/\/sobjects\/[A-Za-z_]+\/[a-z0-9]{15,18}(\/|$)/i.test(u)), "no record is read");
    assert.equal(r.rows.length, r.objects.reduce((n, o) => n + o.fields, 0));
    assert.equal(new Set(r.rows.map((x) => x.key)).size, r.rows.length, "keyed by object and field");
    assert.ok(r.rows.every((x) => x.key === `${x.object}.${x.api}`));
    assert.ok(api.log.some((u) => decodeURIComponent(u).includes("FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Account'")));
  });

  await test("field list: the demo org shows every case (picklists, formula, lookup, address, required, long text, odd characters)", async () => {
    const api = demoApi();
    const list = await readObjectList(api);
    const r = await readFields(api, list.filter((o) => o.api === "Account"));
    const rows = r.rows;
    const get = (api_) => rows.find((x) => x.api === api_);
    assert.equal(get("Territory_Code__c").picklist.count, 130);
    assert.equal(get("Service_Area__c").picklist.count, 700);
    assert.equal(get("Credit_Score__c").typeText, "Formula (Number)");
    assert.match(get("Linked_Records__c").typeText, /^Lookup \(Contact, Lead, Account\)$/);
    assert.equal(get("Primary_Contact__c").typeText, "Master-detail (Contact)");
    assert.equal(get("BillingAddress").typeText, "Address");
    assert.equal(get("BillingStreet").partOf, "Billing Address");
    assert.equal(get("Name").required, true);
    assert.ok(get("Customer_Since__c").description.text.length > 500, "a long description");
    assert.equal(get("Contract_Ref__c").unique && get("Contract_Ref__c").externalId, true);
    assert.ok(get("Contract_Ref__c").helpText.includes("\n") && get("Contract_Ref__c").helpText.includes(",") && get("Contract_Ref__c").helpText.includes("\""));
    assert.ok(get("Review_Note__c").helpText.startsWith("=") && get("Review_Note__c").description.text.startsWith("="));
    assert.equal(hasNoDescription(get("Fax_Notes__c")), true);
    assert.equal(get("Region__c").picklist.controller.label, "Billing Country Code");
    assert.ok(get("UserRecordAccessId").definitionOnly, "a field only the definition list has");
    // the whole thing goes through the CSV and comes back as it was
    const csv = fieldsCsv(rows, { tz: "UTC" });
    const parsed = parseCsv(csv.text);
    assert.equal(parsed.length, rows.length + 1);
    const h = parsed[0];
    const contract = parsed.find((x) => x[h.indexOf("API name")] === "Contract_Ref__c");
    assert.equal(contract[h.indexOf("Help text")], get("Contract_Ref__c").helpText);
    assert.ok(csv.splits.some((s) => s.title === "Picklist values"), "the 700 long values pass Excel's cell limit and are continued, not cut");
  });

  await test("field list: an object with 500 or more fields is read whole, nothing drawn-limited or cut in the data", async () => {
    const api = demoApi();
    const list = await readObjectList(api);
    const r = await readFields(api, list.filter((o) => o.api === "Big_Demo__c"));
    assert.equal(r.rows.length, 522);
    assert.equal(r.objects[0].fields, 522);
    assert.equal(fieldsCsv(r.rows, { tz: "UTC" }).table.rows.length, 522);
    assert.equal(parseCsv(fieldsCsv(r.rows, { tz: "UTC" }).text).length, 523);
  });

  await test("field list: one object whose description read fails keeps its fields, says so, and counts none of them as undocumented", async () => {
    const api = demoApi();
    const list = await readObjectList(api);
    const r = await readFields(api, list.filter((o) => o.api === "Support_Ticket__c"));
    const o = r.objects[0];
    assert.equal(o.state, "ok");
    assert.equal(o.defsFailed, true);
    assert.ok(o.defsProblem.length > 10 && o.defsRaw.includes("ErrorId"));
    assert.equal(r.rows.length, 4);
    assert.ok(r.rows.every((x) => x.description.state === "failed" && descriptionCell(x).text === "" && descriptionNote(x).text === NOT_READ));
    assert.equal(filterRows(r.rows, { noDescription: true }).length, 0);
    assert.equal(r.rows.find((x) => x.api === "Owner_Team__c").helpText, "The team that answers first.", "help text comes from the describe, so it still shows");
    assert.equal(problemList(r).length, 1);
    assert.ok(!problemList(r)[0].text.includes("ErrorId"), "raw text only under Technical details");
  });

  await test("field list: an object that fails completely is listed as failed with its reason, and the others still show", async () => {
    const api = demoApi();
    const list = await readObjectList(api);
    const r = await readFields(api, ["Account", "Archive_Entry__c", "Case"].map((n) => list.find((o) => o.api === n)));
    assert.deepEqual(r.objects.map((o) => [o.api, o.state]), [["Account", "ok"], ["Archive_Entry__c", "failed"], ["Case", "ok"]], "in the order chosen");
    const bad = r.objects[1];
    assert.equal(bad.fields, 0);
    assert.ok(/fields of this object could not be read/.test(bad.problem) && bad.raw.includes("ErrorId"));
    assert.ok(r.rows.some((x) => x.object === "Account") && r.rows.some((x) => x.object === "Case") && !r.rows.some((x) => x.object === "Archive_Entry__c"));
    assert.match(summaryLine(r), /2 objects; 1 object could not be read/);
    assert.ok(problemList(r)[0].text.startsWith("Archive Entry (Archive_Entry__c)"));
  });

  await test("field list: a partial answer, a refused read and a session that expired are told, not hidden", async () => {
    // fewer rows than Salesforce announced: the descriptions are not trusted
    const short = demoApi({ fetch: async (u) => (decodeURIComponent(u).includes("FROM FieldDefinition") ? reply(200, { done: true, totalSize: 50, records: [] }) : null) });
    const d = await readDefinitions(short, "Account");
    assert.equal(d.state, "failed");
    assert.match(d.problem, /only part/);
    // a refused read
    const denied = demoApi({ fetch: async (u) => (decodeURIComponent(u).includes("FROM FieldDefinition") ? reply(403, [{ message: "no", errorCode: "INSUFFICIENT_ACCESS" }]) : null) });
    const d2 = await readDefinitions(denied, "Account");
    assert.equal(d2.state, "failed");
    assert.match(d2.problem, /may not be allowed/);
    // the session ended: the whole read says so (it is not "Could not be read" for one object)
    const gone = demoApi({ fetch: async (u) => (decodeURIComponent(u).includes("FROM FieldDefinition") ? reply(401, [{ message: "Session expired or invalid", errorCode: "INVALID_SESSION_ID" }]) : null) });
    await assert.rejects(() => readOne(gone, { api: "Account", label: "Account" }), (e) => e.status === 401);
    await assert.rejects(() => readFields(gone, [{ api: "Account", label: "Account" }]), (e) => e.status === 401);
    // a name that is not a plain API name is never put in a query
    const odd = demoApi();
    const bad = await readDefinitions(odd, "Account' OR '1'='1");
    assert.equal(bad.state, "failed");
    assert.ok(!odd.log.some((u) => decodeURIComponent(u).includes("OR '1'")), "no request was made");
  });

  await test("field list: Stop ends the read between objects and the page can name what was not read", async () => {
    const api = demoApi();
    const list = await readObjectList(api);
    const chosen = list.filter((o) => ["Account", "Case", "Invoice__c", "Contact", "Lead", "Task", "Event", "Order", "Asset"].includes(o.api));
    assert.ok(chosen.length > IN_FLIGHT);
    const control = { cancel: false };
    const r = await readFields(api, chosen, { control, onProgress: (p) => { if (p.done >= 1) control.cancel = true; } });
    assert.equal(r.cancelled, true);
    assert.ok(r.objects.length >= 1 && r.objects.length < chosen.length, `${r.objects.length} of ${chosen.length}`);
    const got = new Set(r.objects.map((o) => o.api));
    assert.ok(chosen.some((o) => !got.has(o.api)), "some were not read");
    assert.equal(r.rows.length, r.objects.reduce((n, o) => n + o.fields, 0));
  });

  await test("field list: reading 1 to 40 objects reads each once, at most four at a time", async () => {
    let live = 0, peak = 0;
    const api = demoApi({ fetch: async (u) => { if (/\/describe\//.test(u)) { live++; peak = Math.max(peak, live); await new Promise((r) => setTimeout(r, 2)); live--; } return null; } });
    const list = await readObjectList(api);
    const r = await readFields(api, list);
    assert.equal(r.objects.length, list.length, `${list.length} of ${list.length}`);
    assert.ok(peak <= IN_FLIGHT, `peak ${peak}`);
    assert.equal(api.log.filter((u) => /\/describe\//.test(u)).length, list.length);
  });

  // ---------- the page and its files ----------

  await test("field list: the files only read, never write org data as HTML, and store nothing", () => {
    const dir = ext("tools", "field-list");
    for (const f of readdirSync(dir)) {
      const text = read(path.join(dir, f));
      const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
      if (/\.(js|html)$/.test(f)) {
        for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "new Function", "localStorage", "sessionStorage", "chrome.storage", "document.cookie", "XMLHttpRequest", "sendBeacon", "document.write", "indexedDB"]) assert.ok(!code.includes(bad), `${f} uses ${bad}`);
        assert.ok(!/\bmethod\s*:/.test(code), `${f} sets a request method`);
        assert.ok(!/["'`](POST|PUT|PATCH|DELETE)["'`]/.test(code), `${f} names a write verb`);
        assert.ok(!/\bbody\s*:/.test(code), `${f} sends a body`);
        assert.ok(!/org-write|change-panel|planUpdate|planCreate/.test(code), `${f} touches the change code`);
        assert.ok(!/from\s*["']\.\.\/(?!\.\.\/shared\/)/.test(code), `${f} imports from another tool`);
      }
    }
    const reader = read(path.join(dir, "field-list-read.js"));
    assert.ok(reader.includes("useNewestVersion"), "the reader asks for the newest version");
    assert.ok(!/append\([^)]*:\s*null\)/.test(read(path.join(dir, "field-list.js"))), "no append(... : null)");
    const page = read(path.join(dir, "field-list.js"));
    assert.ok(page.includes("No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab."));
    assert.ok(read(path.join(dir, "field-list.html")).includes('id="feedback"'));
    assert.ok(!page.includes("toolbar menu"));
    // the CSV and the Excel text come from the shared csv guard, not a copy of it
    assert.ok(read(path.join(dir, "field-list-logic.js")).includes('from "../../shared/csv.js"'));
  });

  await test("field list: the page text says what Required means, what picklist values are, and that layouts and rules are not covered", async () => {
    const logic = await import("../tools/field-list/field-list-logic.js");
    assert.match(logic.REQUIRED_NOTE, /cannot be left empty/);
    assert.match(logic.REQUIRED_NOTE, /Page layouts and validation rules/);
    assert.match(logic.REQUIRED_NOTE, /not look at them/);
    assert.match(logic.PICKLIST_NOTE, /all record types together/);
    assert.match(logic.PICKLIST_NOTE, /inactive/);
    assert.match(logic.PICKLIST_NOTE, /controlling field/);
    assert.match(logic.DEFINITION_NOTE, /standard fields/);
  });
}

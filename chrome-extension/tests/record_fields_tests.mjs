// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "All fields of this record". Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import { SfApi } from "../shared/sfconn.js";
import { toCsv, csvGuards } from "../shared/csv.js";
import {
  createRunTracker, runLookup, recordHeading, errorWords, PlainError, formatValue, formatDate, formatTime, plainFromHtml, typeWords, buildRows, filterRows, countText,
  topFacts, copyText, csvRows, guardedCount, guardNote, lookupTargets, linkProblemText, notReturnedText, versionNoteText, NO_RECORD_TYPE, EMPTY_WORD, NOT_RETURNED, HIDDEN_NOTE,
} from "../tools/record-fields/record-fields-logic.js";
import { parseInput, formatDateTime } from "../shared/field-edit-logic.js";
import { readRecord, splitFields } from "../tools/record-fields/record-fields-read.js";
import { demoFetch, IDS, DEMO_HINTS, OBJECTS } from "../tools/record-fields/record-fields-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");
const FMT = { locale: "en-US", timeZone: "America/Los_Angeles" };

function demoApi(log = []) {
  const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", fetchImpl: async (url, init) => { log.push({ url, init }); return demoFetch(url, init); } });
  return api;
}
async function load(id) {
  const facts = await readRecord(demoApi(), id);
  return { facts, rows: buildRows(facts, FMT), by: (n) => buildRows(facts, FMT).find((r) => r.name === n) };
}
const F = (type, o = {}) => ({ name: "X__c", label: "X", type, picklistValues: [], referenceTo: [], ...o });
const val = (f, v, o = {}) => formatValue(f, v, { ...FMT, ...o });

export async function run(test) {
  // ===== registration =====

  await test("record-fields: registered in the main group with the record flag and the feedback label", () => {
    const t = TOOLS.find((x) => x.id === "record-fields");
    assert.ok(t && !t.group && t.needsRecord === true && t.noRecordDescription);
    assert.equal(t.page, "tools/record-fields/record-fields.html");
    assert.equal(t.title, "All fields of this record");
    assert.equal(FEEDBACK_TOOLS.fields, "All fields of this record (extension)");
    for (const f of ["bug.yml", "enhancement.yml"]) assert.ok(read(path.join(here, "../..", ".github/ISSUE_TEMPLATE", f)).replace(/\r\n/g, "\n").includes("- All fields of this record (extension)\n"), f);
    assert.ok(read(ext("tools/record-fields/record-fields.js")).includes("FEEDBACK_TOOLS.fields"));
  });

  // ===== input =====

  await test("record-fields: an Id (15 or 18) or a record address is accepted, anything else gets a sentence", () => {
    assert.equal(parseInput("001000000000001AAA").id, "001000000000001AAA");
    assert.equal(parseInput(" 001000000000001 ").id, "001000000000001");
    assert.equal(parseInput("https://acme.lightning.force.com/lightning/r/Account/001000000000001AAA/view").id, "001000000000001AAA");
    for (const bad of ["", "   ", "hello", "001", "https://example.com/", "https://acme.lightning.force.com/lightning/o/Account/list", "001000000000001AAA; DROP"]) assert.ok(parseInput(bad).error, bad);
  });

  // ===== values =====

  await test("record-fields: picklist and multi-select show the label, and the stored value when it differs", () => {
    const pl = [{ value: "NA", label: "North America" }, { value: "Hot", label: "Hot" }, { value: "SUP", label: "Support" }, { value: "TRN", label: "Training" }];
    assert.deepEqual([val(F("picklist", { picklistValues: pl }), "NA").shown, val(F("picklist", { picklistValues: pl }), "NA").stored], ["North America", "NA"]);
    assert.equal(val(F("picklist", { picklistValues: pl }), "Hot").stored, "", "same text: no second line");
    const m = val(F("multipicklist", { picklistValues: pl }), "SUP;TRN;GONE");
    assert.deepEqual([m.shown, m.stored], ["Support; Training; GONE", "SUP;TRN;GONE"]);
    assert.equal(val(F("picklist", { picklistValues: pl }), "Old").shown, "Old", "a value no longer in the list is shown as stored");
  });

  await test("record-fields: a date without a time never moves a day; a date and time follows the viewer's clock", () => {
    for (const tz of ["Pacific/Kiritimati", "America/Los_Angeles", "UTC", "Pacific/Pago_Pago"]) {
      assert.equal(val(F("date"), "2024-03-01", { timeZone: tz }).shown, "Mar 1, 2024", tz);
    }
    assert.equal(formatDate("2026-12-31", "en-US"), "Dec 31, 2026");
    const d = val(F("datetime"), "2026-03-01T00:30:00.000+0000");
    assert.match(d.shown, /Feb 28, 2026/);
    assert.match(d.shown, /4:30/);
    assert.equal(d.stored, "2026-03-01T00:30:00.000+0000", "the exact stored value stays available");
    assert.match(formatDateTime("2026-03-01T00:30:00.000+0000", "en-US", "UTC"), /Mar 1, 2026, 12:30 AM UTC/);
    assert.equal(formatDateTime("not a date", "en-US", "UTC"), "not a date");
    assert.equal(formatTime("20:00:00.000Z", "en-US"), "8:00 PM");
    assert.equal(val(F("time"), "08:30:00.000Z").stored, "08:30:00.000Z");
  });

  await test("record-fields: numbers, percent, currency, checkboxes, empty versus 0 and No", () => {
    assert.equal(val(F("int"), 1234567).shown, "1,234,567");
    assert.equal(val(F("double", { scale: 2 }), 3).shown, "3.00");
    assert.equal(val(F("percent", { scale: 1 }), 12.5).shown, "12.5%");
    assert.equal(val(F("currency", { scale: 2 }), 1234.5).shown, "1,234.50", "no currency code when the record has none");
    const c = val(F("currency", { scale: 2 }), 1234567.891, { record: { CurrencyIsoCode: "EUR" } });
    assert.deepEqual([c.shown, c.stored], ["1,234,567.89 EUR", "1234567.891"], "the raw number only when the shown one is rounded");
    assert.equal(val(F("double", { scale: 2 }), 2.5).stored, "");
    assert.equal(val(F("boolean"), true).shown, "Yes");
    assert.equal(val(F("boolean"), false).shown, "No");
    for (const [t, v, s] of [["int", 0, "0"], ["boolean", false, "No"], ["string", "0", "0"]]) {
      const r = val(F(t), v);
      assert.deepEqual([r.empty, r.shown], [false, s], t);
    }
    for (const v of [null, undefined, ""]) assert.equal(val(F("string"), v).empty, true);
    assert.equal(val(F("double"), 0.1234567).shown, "0.123457", "a number with no place count is not cut to whole numbers");
  });

  await test("record-fields: long text keeps its line breaks, rich text loses its tags, files are not downloaded", () => {
    assert.equal(val(F("textarea"), "a\n\nb").shown, "a\n\nb");
    assert.equal(plainFromHtml("<p>Read the <b>handbook</b>.</p><p>Call &amp; confirm.</p>"), "Read the handbook.\nCall & confirm.");
    const r = val(F("textarea", { htmlFormatted: true }), "<p>Hi</p>");
    assert.deepEqual([r.shown, r.stored], ["Hi", "<p>Hi</p>"]);
    const b = val(F("base64"), "/services/data/v67.0/sobjects/Account/001/Brochure__c");
    assert.deepEqual([b.shown, b.stored], ["File content (not downloaded)", ""]);
  });

  await test("record-fields: types in plain words, formulas, auto numbers and parts of a compound field", () => {
    assert.equal(typeWords(F("textarea", { length: 32000 })), "Long text area");
    assert.equal(typeWords(F("textarea", { length: 255, htmlFormatted: true })), "Rich text area");
    assert.equal(typeWords(F("date", { calculated: true, calculatedFormula: "TODAY()" })), "Formula, date");
    assert.equal(typeWords(F("string", { autoNumber: true })), "Auto number");
    assert.equal(typeWords(F("string"), "Billing Address"), "Text, part of Billing Address");
    assert.equal(typeWords(F("multipicklist")), "Multi-select picklist");
  });

  // ===== the whole demo account =====

  await test("record-fields: the demo account covers every kind of value and nothing unread is shown as empty", async () => {
    const { facts, rows, by } = await load(IDS.account);
    assert.equal(rows.length, facts.fields.length, "one row per field of the description");
    assert.deepEqual([by("Region__c").shown, by("Region__c").stored], ["Europe, Middle East and Africa", "EMEA"]);
    assert.deepEqual([by("Services__c").shown, by("Services__c").stored], ["Support; Training", "SUP;TRN"]);
    assert.deepEqual([by("OwnerId").shown, by("OwnerId").stored], ["Support Queue (Group)", facts.record.OwnerId], "an owner that can be a queue or a user");
    assert.deepEqual([by("ParentId").shown, by("ParentId").stored], ["Example Holdings", facts.record.ParentId]);
    assert.equal(by("RecordTypeId").shown, "Enterprise");
    assert.equal(by("BillingAddress").shown, "12 Sample Road\nUnit 4, Exampleville, Texas 75001, United States");
    assert.equal(by("BillingCity").typeText, "Text, part of Billing Address");
    assert.equal(by("ShippingAddress").state, "empty");
    assert.equal(by("Location__c").shown, "32.7767, -96.797");
    assert.equal(by("AnnualRevenue").shown, "1,234,567.89 EUR");
    assert.equal(by("NumberOfEmployees").shown, "0");
    assert.equal(by("NumberOfEmployees").state, "value", "0 is a value, not empty");
    assert.equal(by("Is_Active__c").shown, "No");
    assert.equal(by("Founded__c").shown, "Mar 1, 2024");
    assert.match(by("Last_Review__c").shown, /Feb 28, 2026/);
    assert.equal(by("Opening_Time__c").shown, "8:30 AM");
    assert.equal(by("Fax").state, "empty");
    assert.equal(by("Brochure__c").shown, "File content (not downloaded)");
    assert.equal(by("Handbook__c").shown, "Read the handbook first.\nThen call us & confirm.");
    assert.ok(by("Description").long && !by("Phone").long);
    assert.equal(by("Not_Visible__c").state, "notReturned");
    assert.equal(by("Not_Visible__c").shown, NOT_RETURNED);
    assert.ok(![...rows].some((r) => r.state === "empty" && r.value !== null && r.value !== undefined && r.value !== ""), "empty only for a null or blank value");
    // a lookup whose name cannot be read shows its Id, with a note, and is never empty
    for (const n of ["Campaign__c", "Former_Contact__c"]) {
      const r = by(n);
      assert.equal(r.state, "value", n);
      assert.equal(r.shown, facts.record[n], n);
      assert.match(r.note, /could not be read/, n);
    }
    assert.equal(facts.links[facts.record.Campaign__c].state, "failed", "the Campaign describe is refused");
    assert.equal(facts.links[facts.record.Former_Contact__c].state, "missing", "a contact that could not be found");
    assert.match(linkProblemText(facts.links), /^The names of 2 linked records could not be read/);
    assert.ok(facts.problems.length >= 1 && facts.problems.every((p) => p.raw));
  });

  await test("record-fields: every row keeps the field description, including updateable", async () => {
    const { rows } = await load(IDS.account);
    const id = rows.find((r) => r.name === "Id");
    assert.equal(id.updateable, false);
    assert.equal(rows.find((r) => r.name === "Name").updateable, true);
    for (const r of rows) assert.ok(r.field && r.field.name === r.name && typeof r.updateable === "boolean");
  });

  await test("record-fields: a case is named by its number, a task's lookups can point to several objects", async () => {
    const c = await load(IDS.case);
    assert.deepEqual(topFacts(c.facts, FMT).find((x) => x.label === "Record name"), { label: "Record name", text: "00001027" });
    assert.equal(c.by("ContactId").shown, "Maria Example");
    assert.equal(c.by("Status").shown, "Escalated");
    assert.equal(c.by("Description").shown, "Steps:\n1. Press start\n2. Nothing happens");
    const t = await load(IDS.task);
    assert.equal(t.by("WhoId").shown, "Maria Example (Contact)");
    assert.equal(t.by("WhatId").shown, "Big Deal (Opportunity)");
    assert.equal(t.by("OwnerId").shown, "Alex Admin (User)");
    assert.equal(t.by("ActivityDate").shown, "Dec 31, 2026");
    const o = await load(IDS.opportunity);
    assert.equal(o.by("Amount").shown, "5,000.00", "no currency code without CurrencyIsoCode");
  });

  await test("record-fields: the top facts, with the record type and who and when", async () => {
    const { facts } = await load(IDS.account);
    const t = Object.fromEntries(topFacts(facts, FMT).map((x) => [x.label, x]));
    assert.equal(t.Object.text, "Account");
    assert.equal(t["Record name"].text, "Example Trading Co");
    assert.equal(t["Record Id"].copy, IDS.account);
    assert.equal(t["Record type"].text, "Enterprise");
    assert.match(t.Created.text, /^by Sam Sample on Nov 2, 2026, 8:45 AM PST$/);
    assert.match(t["Last modified"].text, /^by Alex Admin on Dec 1, 2026/);
    const f2 = structuredClone(facts);
    f2.links = {};
    assert.match(topFacts(f2, FMT).find((x) => x.label === "Created").text, /name could not be read/, "an unread person shows the Id");
    const noType = { ...facts, record: { Id: facts.id } };
    assert.ok(!topFacts(noType, FMT).some((x) => x.label === "Record type" || x.label === "Created"));
  });

  // ===== search, hide empty, copy, CSV =====

  await test("record-fields: search finds by label, API name, value, a lookup's name and a picklist label; hide empty; the count", async () => {
    const { rows } = await load(IDS.account);
    const names = (t, h = false) => filterRows(rows, t, h).map((r) => r.name);
    assert.ok(names("annual revenue").includes("AnnualRevenue"));
    assert.ok(names("Win_Rate__c").includes("Win_Rate__c"));
    assert.ok(names("Exampleville").includes("BillingCity") && names("Exampleville").includes("BillingAddress"));
    assert.ok(names("support queue").includes("OwnerId"), "the name shown for a lookup");
    assert.ok(names("europe africa").includes("Region__c"), "a picklist label, words in any order");
    assert.ok(names("EMEA").includes("Region__c"), "the stored value");
    assert.ok(names("2024-03-01").includes("Founded__c"), "the stored date");
    assert.equal(names("zzzznothing").length, 0);
    assert.equal(names("").length, rows.length);
    const nonEmpty = rows.filter((r) => r.state !== "empty").length;
    assert.equal(filterRows(rows, "", true).length, nonEmpty);
    assert.ok(nonEmpty < rows.length && !filterRows(rows, "", true).some((r) => r.name === "Fax"));
    assert.ok(filterRows(rows, "", true).some((r) => r.name === "NumberOfEmployees"), "0 stays when empty ones are hidden");
    assert.equal(countText(14, 212), "Showing 14 of 212 fields");
    assert.equal(countText(1, 1), "Showing 1 of 1 field");
  });

  await test("record-fields: Copy and the CSV hold exactly the shown fields, and the CSV is safe for Excel", async () => {
    const { facts, rows } = await load(IDS.account);
    const shown = filterRows(rows, "billing", true);
    const text = copyText(facts, shown, rows.length, FMT);
    assert.ok(text.includes(`Showing ${shown.length} of ${rows.length} fields`));
    assert.ok(text.includes("Billing City [BillingCity]: Exampleville"));
    assert.ok(!text.includes("[Fax]") && !text.includes("[Phone]"));
    assert.ok(text.includes(`Region [Region__c]: Europe, Middle East and Africa (stored: EMEA)`) === false, "only the shown ones");
    const all = copyText(facts, rows, rows.length, FMT);
    assert.ok(all.includes(`Account Fax [Fax]: ${EMPTY_WORD}`));
    const csv = csvRows(shown);
    assert.deepEqual(csv[0], ["Label", "API name", "Type", "Value", "Stored value"]);
    assert.equal(csv.length, shown.length + 1);
    assert.deepEqual(csvRows(rows).find((r) => r[1] === "Region__c"), ["Region", "Region__c", "Picklist", "Europe, Middle East and Africa", "EMEA"]);
    assert.equal(csvRows(rows).find((r) => r[1] === "Fax")[3], "", "an empty field is a blank cell");
    const danger = csvRows([{ label: "=HYPERLINK()", name: "A__c", typeText: "Text", state: "value", shown: "@SUM(1)", stored: "+1" }]);
    const file = toCsv(danger);
    assert.ok(file.includes("'=HYPERLINK()") && file.includes("'@SUM(1)") && file.includes("'+1"));
  });

  await test("record-fields: a plain negative number is not guarded in the file, a text that could calculate still is, and the page note counts exactly those", async () => {
    for (const ok of ["-96.797", "-1", "-1,234", "-1,234,567.5", "-5%", "-0.5%", "-12345"]) assert.equal(csvGuards(ok), false, ok);
    for (const bad of ["-1-2", "-1+cmd", "-", "-.", "--1", "-1 USD", "-1,2,3", "-1,23", "-,1", "-.5", "+1", "+1-555-0100", "=1+1", "@SUM(1)", "\tx", "\rx", "-1%%", "-1.", "-1e5"]) assert.equal(csvGuards(bad), true, bad);
    assert.equal(csvGuards("1-2"), false);
    assert.equal(csvGuards(-5), false, "only text is guarded");
    const file = toCsv([["-96.797", "+1-555-0100", "-1-2", "=A1"]]);
    assert.ok(file.includes("-96.797,'+1-555-0100,'-1-2,'=A1"), file);
    const row = (shown, stored = "") => ({ label: "L", name: "A__c", typeText: "Text", state: "value", shown, stored });
    assert.equal(guardedCount([row("-96.797"), row("hello")]), 0);
    assert.equal(guardNote(0), "");
    assert.equal(guardedCount([row("=1+1", "+1"), row("-96.797"), row("-1-2")]), 3);
    assert.equal(guardNote(2), "In the file, 2 values that start with =, +, - or @ get an apostrophe in front, so Excel shows them as text and does not calculate them.");
    assert.equal(guardNote(1), "In the file, 1 value that starts with =, +, - or @ gets an apostrophe in front, so Excel shows it as text and does not calculate it.");
  });

  await test("record-fields: a file field has no Copy button, but is still found, counted, copied all and downloaded", async () => {
    const { facts, rows } = await load(IDS.account);
    const f = rows.find((r) => r.name === "Brochure__c");
    assert.equal(f.file, true);
    assert.equal(rows.filter((r) => r.file).length, rows.filter((r) => r.type === "base64").length);
    assert.equal(filterRows(rows, "brochure", false).length, 1);
    assert.ok(copyText(facts, rows, rows.length, FMT).includes("[Brochure__c]: File content (not downloaded)"));
    assert.ok(csvRows([f])[1].includes("File content (not downloaded)"));
    assert.ok(read(ext("tools/record-fields/record-fields.js")).includes('r.state === "value" && !r.file'), "the row builds no Copy button for a file");
  });

  await test("record-fields: an object whose label equals its API name is named once", async () => {
    const o = OBJECTS.find((x) => x.name === "Archive__x");
    const saved = o.label;
    o.label = "Archive__x";
    try {
      await assert.rejects(readRecord(demoApi(), IDS.noRead), (e) => /^Archive__x records cannot be read this way/.test(e.message));
    } finally { o.label = saved; }
  });

  // ===== the reads and every error sentence =====

  await test("record-fields: the reader sends only GET requests, never a body, and only to /services/data/", async () => {
    const log = [];
    await readRecord(demoApi(log), IDS.account);
    assert.ok(log.length >= 5);
    for (const { url, init } of log) {
      assert.ok(new URL(url).pathname.startsWith("/services/data/"), url);
      assert.ok(!init.method && !init.body, "a plain GET");
    }
  });

  await test("record-fields: the page asks for the org's newest version once, before the first versioned read, and Refresh does not ask again", async () => {
    const log = [];
    const api = demoApi(log);
    await readRecord(api, IDS.account);
    await readRecord(api, IDS.account);
    const lists = log.filter((x) => new URL(x.url).pathname === "/services/data/");
    assert.equal(lists.length, 1);
    assert.equal(log.indexOf(lists[0]), 0);
    assert.equal(api.apiVersion, "67.0");
    assert.ok(log.slice(1).every((x) => /\/services\/data\/v67\.0\//.test(x.url)));
    assert.equal((await readRecord(api, IDS.account)).versionUnknown, false);
  });

  await test("record-fields: when the version list cannot be read the page says so in one plain sentence", async () => {
    const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", fetchImpl: async (url, init) => (new URL(url).pathname === "/services/data/" ? { ok: false, status: 500, text: async () => "[]" } : demoFetch(url, init)) });
    const facts = await readRecord(api, IDS.account);
    assert.equal(facts.versionUnknown, true);
    assert.equal(versionNoteText(facts), "The newest Salesforce version could not be checked, so fields added in the latest release may be missing.");
    assert.equal(versionNoteText({ versionUnknown: false }), "");
  });

  await test("record-fields: the record is read with a query only; no request goes to /sobjects/<Object>/<Id> (that sets LastViewedDate)", async () => {
    for (const id of [IDS.account, IDS.contact, IDS.case, IDS.task, IDS.opportunity, IDS.big, IDS.notFound, IDS.deleted]) {
      const log = [];
      try { await readRecord(demoApi(log), id); } catch (e) { assert.ok(e instanceof PlainError, e.message); }
      assert.ok(log.length >= 3);
      for (const { url } of log) {
        const p = new URL(url).pathname.replace(/^\/services\/data\/v[\d.]+/, "");
        assert.ok(new URL(url).pathname === "/services/data/" || p === "/sobjects/" || /^\/sobjects\/\w+\/describe\/$/.test(p) || p === "/query/" || p === "/queryAll/", `${id}: ${p}`);
      }
    }
    const log = [];
    await readRecord(demoApi(log), IDS.account);
    const q = log.map((x) => decodeURIComponent(x.url)).find((u) => u.includes("FIELDS(ALL)"));
    assert.match(q, /SELECT FIELDS\(ALL\) FROM Account WHERE Id = '001\w+' LIMIT 1$/);
  });

  await test("record-fields: when FIELDS(ALL) is refused the fields are asked for by name in several short queries and merged", async () => {
    const log = [];
    const facts = await readRecord(demoApi(log), IDS.big);
    const urls = log.map((x) => x.url).filter((u) => u.includes("/query/") && /FROM%20Wide__c/.test(u));
    assert.ok(urls.length >= 3, "the refused query and at least two named-field queries");
    assert.ok(decodeURIComponent(urls[0]).includes("FIELDS(ALL)"));
    for (const u of urls) assert.ok(u.length < 10000 && u.length < 16384, `${u.length} characters`);
    assert.equal(facts.notReturned.length, 0);
    for (const n of ["Name", "Note_002__c", "Measure_001__c", "Level_006__c", "CreatedDate"]) assert.ok(n in facts.record, n);
    const rows = buildRows(facts, FMT);
    assert.equal(rows.filter((r) => r.state === "notReturned").length, 0, "every field of the object came back");
    assert.equal(facts.record.Id, IDS.big);
  });

  await test("record-fields: splitFields keeps every query address under the limit, in order, with no field lost", () => {
    const api = demoApi();
    const names = Array.from({ length: 2000 }, (_, i) => `A_Long_Custom_Field_Name_${String(i).padStart(4, "0")}__c`);
    const parts = splitFields(api, "Wide__c", IDS.big, names);
    assert.ok(parts.length > 3);
    assert.deepEqual(parts.flat(), names);
    for (const p of parts) assert.ok(`/services/data/v${api.apiVersion}/query/?q=${encodeURIComponent(`SELECT ${["Id", ...p].join(", ")} FROM Wide__c WHERE Id = '${IDS.big}' LIMIT 1`)}`.length <= 9000);
    assert.deepEqual(splitFields(api, "Account", IDS.account, []), []);
  });

  await test("record-fields: a part that fails marks its fields 'Not returned by Salesforce' with a sentence that counts them, never empty", async () => {
    const api = demoApi();
    const real = api.fetch;
    let n = 0;
    api.fetch = async (url, init) => {
      const q = decodeURIComponent(url);
      if (/^.*SELECT Id, /.test(q) && /FROM Wide__c/.test(q) && ++n === 2) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: "bad field", errorCode: "INVALID_FIELD" }]) };
      return real(url, init);
    };
    const facts = await readRecord(api, IDS.big);
    assert.ok(facts.notReturned.length > 0);
    const rows = buildRows(facts, FMT);
    const missing = rows.filter((r) => r.state === "notReturned");
    assert.deepEqual(missing.map((r) => r.name).sort(), [...facts.notReturned].sort());
    for (const r of missing) assert.equal(r.shown, NOT_RETURNED);
    assert.ok(rows.some((r) => r.state === "value"), "the other parts are shown");
    const s = notReturnedText(facts.notReturned);
    assert.ok(s.startsWith(`${facts.notReturned.length} fields could not be read`) && s.includes(NOT_RETURNED));
    assert.equal(notReturnedText([]), "");
    assert.match(notReturnedText(["A"]), /^1 field could not be read from Salesforce this time, so it is marked/);
    // every part failing is the plain "cannot be read this way" sentence, not an empty record
    api.fetch = async (url, init) => (/FROM Wide__c/.test(decodeURIComponent(url)) ? { ok: false, status: 400, text: async () => JSON.stringify([{ message: "no", errorCode: "INVALID_FIELD" }]) } : real(url, init));
    await assert.rejects(readRecord(api, IDS.big), (e) => e instanceof PlainError && /Wide Object \(Wide__c\) records cannot be read this way/.test(e.message));
  });

  await test("record-fields: a login that expires, or a lost connection, during a part stops the read", async () => {
    for (const [res, check] of [[{ ok: false, status: 401, text: async () => "[]" }, (e) => e.status === 401], [null, (e) => /failed to fetch/i.test(e.message)]]) {
      const api = demoApi();
      const real = api.fetch;
      let n = 0;
      api.fetch = async (url, init) => {
        if (/FROM Wide__c/.test(decodeURIComponent(url)) && ++n === 3) { if (res) return res; throw new TypeError("Failed to fetch"); }
        return real(url, init);
      };
      await assert.rejects(readRecord(api, IDS.big), check);
    }
  });

  await test("record-fields: the master record type means 'No record type', and its name is never looked up", async () => {
    const log = [];
    const facts = await readRecord(demoApi(log), IDS.contact);
    assert.equal(facts.record.RecordTypeId, "012000000000000AAA");
    assert.equal(topFacts(facts, FMT).find((x) => x.label === "Record type").text, NO_RECORD_TYPE);
    const row = buildRows(facts, FMT).find((r) => r.name === "RecordTypeId");
    assert.equal(row.shown, NO_RECORD_TYPE);
    assert.equal(row.note, "");
    assert.ok(!Object.keys(facts.links).includes("012000000000000AAA"));
    assert.ok(!log.some((x) => decodeURIComponent(x.url).includes("FROM RecordType")), "no query for the record type");
    assert.equal(linkProblemText(facts.links), "", "no 'could not be read' sentence for it");
    const real = await load(IDS.account); // a real record type still gets its name
    assert.equal(topFacts(real.facts, FMT).find((x) => x.label === "Record type").text, "Enterprise");
  });

  await test("record-fields: no file in tools/record-fields requests /sobjects/<Object>/<Id>", () => {
    for (const f of readdirSync(ext("tools/record-fields"))) {
      const s = read(ext("tools/record-fields", f)).replace(/\/\/.*$/gm, "");
      assert.ok(!/sobjects\/(?!describe)[^/\s"'`]+\/(?!describe\b)[^/\s"'`]+/.test(s), `${f} builds a record GET`);
      assert.ok(!/\bapi\.get\(\s*`[^`]*sobjects/.test(s.replace(/\/sobjects\/`/g, "")) || f.endsWith("-demo.js"), f);
    }
  });

  await test("a record GET by Id (/sobjects/<Object>/<Id>) sets LastViewedDate: no file in tools/ or shared/ may request one", () => {
    const EXCEPTIONS = [
      "tools/error-tracer/error-tracer-read.js", // the debug log body (ApexLog/<Id>/Body): a log is not a record a person views
      "tools/flow-usage/flow-usage-listviews-read.js", // a list view describe (/sobjects/<Object>/listviews/<Id>/describe): not a record, does not set LastViewedDate
      "tools/query/query-demo.js", // a made-up "attributes.url" in fake query rows, not a request
    ];
    const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.name.endsWith(".js") ? [path.join(dir, d.name)] : []));
    const found = [];
    for (const file of [...walk(ext("tools")), ...walk(ext("shared"))]) {
      const rel = path.relative(ext("."), file).split(path.sep).join("/");
      const s = read(file).replace(/\/\/.*$/gm, "");
      if (/sobjects\/(?!describe)[^/\s"'`]+\/(?!describe\b)[^/\s"'`]+/.test(s) && !EXCEPTIONS.includes(rel)) found.push(rel);
    }
    assert.deepEqual(found, [], "read a record with a query (SELECT ... WHERE Id = ...), which does not change Recently viewed");
  });

  await test("record-fields: an malformed Id, an unknown Id prefix, an unreadable object, no access, deleted, not found each get their own sentence", async () => {
    const say = async (id) => {
      try { await readRecord(demoApi(), id); } catch (e) { assert.ok(e instanceof PlainError, `${id}: ${e.message}`); return e.message; }
      assert.fail(`${id} read fine`);
    };
    assert.match(await say(IDS.unknownPrefix), /No object that you can read in this org uses the Id prefix "zzz"/);
    assert.match(await say(IDS.noRead), /Archive \(Archive__x\) records cannot be read this way/);
    assert.match(await say(IDS.noAccess), /did not let you read this Account record/);
    assert.match(await say(IDS.deleted), /Case record was deleted/);
    assert.match(await say(IDS.malformed), /not a valid record Id/);
    assert.match(await say(IDS.notFound), /found no Account record/);
    assert.match(await say(IDS.notFound), /found no Account record with this Id that you can see/);
    assert.equal(new Set([IDS.unknownPrefix, IDS.noRead, IDS.noAccess, IDS.deleted, IDS.notFound, IDS.malformed]).size, 6);
  });

  await test("record-fields: an expired login and a lost connection are told truthfully and never as an empty record", async () => {
    await assert.rejects(readRecord(demoApi(), IDS.expired), (e) => {
      const w = errorWords(e);
      assert.equal(e.status, 401);
      assert.match(w.message, /Your Salesforce session has expired\. Reload the Salesforce tab/);
      return true;
    });
    await assert.rejects(readRecord(demoApi(), IDS.offline), (e) => {
      const w = errorWords(e);
      assert.match(w.message, /^Could not reach Salesforce\. Check your connection/);
      assert.equal(w.raw, "Failed to fetch");
      return true;
    });
    const other = errorWords(Object.assign(new Error("boom"), { status: 500 }));
    assert.match(other.message, /^Salesforce could not read this record/);
    assert.equal(other.raw, "boom");
  });

  await test("record-fields: an expired login while naming the lookups stops the whole read", async () => {
    const api = demoApi();
    const real = api.fetch;
    api.fetch = async (url, init) => (/query/.test(url) ? { ok: false, status: 401, text: async () => JSON.stringify([{ message: "Session expired", errorCode: "INVALID_SESSION_ID" }]) } : real(url, init));
    await assert.rejects(readRecord(api, IDS.account), (e) => e.status === 401);
  });

  await test("record-fields: lookup targets come from the Id prefix (several objects), then the single target, and ignore bad Ids", () => {
    const fields = [F("reference", { name: "WhoId", referenceTo: ["Contact", "Lead"] }), F("reference", { name: "AccountId", referenceTo: ["Account"] }),
      F("reference", { name: "Weird", referenceTo: ["A", "B"] }), F("reference", { name: "Bad", referenceTo: ["Account"] }), F("string", { name: "Name" })];
    const record = { WhoId: "003000000000001AAA", AccountId: "001000000000001AAA", Weird: "zzz000000000001AAA", Bad: "not an id", Name: "001000000000009AAA" };
    const t = lookupTargets(fields, record, (p) => ({ "003": "Contact" })[p]);
    assert.deepEqual([...t.byObject], [["Contact", ["003000000000001AAA"]], ["Account", ["001000000000001AAA"]]]);
    assert.deepEqual(t.unresolved, ["zzz000000000001AAA"]);
  });

  await test("record-fields: every demo hint is an Id of 18 characters the page can use", () => {
    for (const [id, text] of DEMO_HINTS) { assert.equal(parseInput(id).id, id); assert.ok(text.length > 10); }
    assert.ok(OBJECTS.some((o) => o.retrieveable === false));
  });

  await test("record-fields: 650 fields build and filter quickly", async () => {
    const { rows, facts } = await load(IDS.big);
    assert.ok(rows.length >= 650);
    const t0 = Date.now();
    for (let i = 0; i < 50; i++) filterRows(rows, "measure 3 sample", i % 2 === 0);
    assert.ok(Date.now() - t0 < 1000, "50 searches over 650 fields");
    assert.ok(copyText(facts, rows, rows.length, FMT).length > 1000);
  });

  // ===== newest lookup wins, years, heading =====

  const defer = () => { const d = {}; d.promise = new Promise((res, rej) => { d.resolve = res; d.reject = rej; }); return d; };
  /** Drives runLookup like the page does: one log of what reached the "screen". */
  function harness() {
    const tracker = createRunTracker();
    const ui = { shown: null, error: "", progress: "", refreshDisabled: false, log: [] };
    const reads = {};
    const start = (id) => runLookup(tracker, id, (progress) => { (reads[id] ||= []).push({ d: defer(), progress }); return reads[id].at(-1).d.promise; }, {
      onStart() { ui.refreshDisabled = true; ui.shown = null; ui.error = ""; ui.progress = ""; },
      onProgress(t) { ui.progress = t; },
      onResult(r) { ui.shown = r; ui.log.push(`ok ${r}`); },
      onError(e) { ui.error = e.message; ui.log.push(`err ${e.message}`); },
      onDone() { ui.progress = ""; ui.refreshDisabled = false; },
    });
    return { tracker, ui, reads, start };
  }

  await test("record-fields: A then B, A answers last: only B shows, buttons and progress end right", async () => {
    const h = harness();
    const a = h.start("A"), b = h.start("B");
    h.reads.A[0].progress("reading A"); assert.equal(h.ui.progress, "", "the old run's progress is dropped");
    h.reads.B[0].progress("reading B"); assert.equal(h.ui.progress, "reading B");
    h.reads.B[0].d.resolve("B"); await b;
    assert.equal(h.ui.shown, "B"); assert.equal(h.ui.refreshDisabled, false); assert.equal(h.ui.progress, "");
    h.reads.A[0].d.resolve("A"); await a;
    assert.equal(h.ui.shown, "B", "A answered last and is dropped"); assert.deepEqual(h.ui.log, ["ok B"]);
    assert.equal(h.tracker.busy, false); assert.equal(h.ui.refreshDisabled, false);
  });

  await test("record-fields: A then B, A answers first: A is dropped, B still reading keeps the page waiting", async () => {
    const h = harness();
    const a = h.start("A"), b = h.start("B");
    h.reads.A[0].d.resolve("A"); await a;
    assert.equal(h.ui.shown, null); assert.equal(h.ui.refreshDisabled, true, "B is still reading"); assert.equal(h.tracker.busy, true);
    h.reads.B[0].d.resolve("B"); await b;
    assert.equal(h.ui.shown, "B"); assert.equal(h.ui.refreshDisabled, false);
  });

  await test("record-fields: A fails after B succeeded, and B fails after A: the old error never shows", async () => {
    let h = harness();
    let a = h.start("A"), b = h.start("B");
    h.reads.B[0].d.resolve("B"); await b;
    h.reads.A[0].d.reject(new Error("A broke")); await a;
    assert.equal(h.ui.error, ""); assert.equal(h.ui.shown, "B"); assert.equal(h.ui.refreshDisabled, false);
    h = harness();
    a = h.start("A"); b = h.start("B");
    h.reads.A[0].d.resolve("A"); await a;
    h.reads.B[0].d.reject(new Error("B broke")); await b;
    assert.equal(h.ui.error, "B broke"); assert.equal(h.ui.shown, null); assert.equal(h.ui.refreshDisabled, false); assert.equal(h.tracker.busy, false);
    h = harness();
    a = h.start("A"); b = h.start("B");
    h.reads.B[0].d.reject(new Error("B broke")); await b;
    h.reads.A[0].d.resolve("A"); await a;
    assert.equal(h.ui.error, "B broke"); assert.equal(h.ui.shown, null, "an old answer does not show over the newest error");
  });

  await test("record-fields: three lookups in a row: only the last counts, in any order of answers", async () => {
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0], [2, 0, 1]]) {
      const h = harness();
      const ps = ["A", "B", "C"].map((id) => h.start(id));
      for (const i of order) { h.reads["ABC"[i]][0].d.resolve("ABC"[i]); await ps[i]; }
      assert.deepEqual(h.ui.log, ["ok C"], order.join());
      assert.equal(h.ui.refreshDisabled, false); assert.equal(h.tracker.busy, false);
    }
  });

  await test("record-fields: Refresh then a new Id: the refresh answer is dropped", async () => {
    const h = harness();
    const first = h.start("A"); h.reads.A[0].d.resolve("A"); await first;
    const refresh = h.start("A");
    const other = h.start("B");
    h.reads.B[0].d.resolve("B"); await other;
    h.reads.A[1].d.resolve("A again"); await refresh;
    assert.equal(h.ui.shown, "B"); assert.deepEqual(h.ui.log, ["ok A", "ok B"]);
  });

  await test("record-fields: showing the same record twice while it reads does one read", async () => {
    const h = harness();
    const a = h.start("A");
    assert.equal(await h.start("A"), false, "ignored");
    assert.equal(h.reads.A.length, 1);
    h.reads.A[0].d.resolve("A"); assert.equal(await a, true);
    assert.deepEqual(h.ui.log, ["ok A"]);
    const again = h.start("A"); assert.equal(h.reads.A.length, 2, "once it is done, the same Id reads again"); h.reads.A[1].d.resolve("A"); await again;
  });

  await test("record-fields: cancel (an input that is not an Id) drops the run in progress", async () => {
    const h = harness();
    const a = h.start("A");
    h.tracker.cancel();
    h.reads.A[0].d.resolve("A"); await a;
    assert.equal(h.ui.shown, null); assert.deepEqual(h.ui.log, []); assert.equal(h.tracker.busy, false);
  });

  await test("record-fields: the page uses the tracker, nonsense input hides the old results, and the headings name the record", async () => {
    const page = read(ext("tools/record-fields/record-fields.js"));
    assert.ok(page.includes("runLookup(tracker") && !page.includes("state.busy"));
    const errBranch = page.slice(page.indexOf("if (p.error) {"), page.indexOf('$("#recordInput").value = p.id;'));
    assert.ok(errBranch.includes("tracker.cancel()") && errBranch.includes('$("#results").hidden = true') && errBranch.includes("showError(p.error)"));
    assert.ok(page.includes("recordHeading(f)") && read(ext("tools/record-fields/record-fields.html")).includes('id="aboutHead"'));
    const { facts } = await load(IDS.account);
    assert.match(recordHeading(facts), /\(Account\)$/); assert.ok(recordHeading(facts).length > "(Account)".length + 1);
    const noName = { ...facts, record: { ...facts.record, Name: "" } };
    assert.ok(recordHeading(noName).startsWith(facts.id));
  });

  await test("record-fields: a year in a whole-number field has no thousands separator; other numbers keep it", () => {
    assert.equal(val(F("int"), 2026).shown, "2026");
    assert.equal(val(F("long"), 1000).shown, "1000");
    assert.equal(val(F("int"), 9999).shown, "9999");
    assert.equal(val(F("double", { scale: 0 }), 2026).shown, "2026");
    assert.equal(val(F("int"), 10000).shown, "10,000");
    assert.equal(val(F("int"), 999).shown, "999");
    assert.equal(val(F("int"), -2026).shown, "-2,026");
    assert.equal(val(F("double", { scale: 2 }), 2026).shown, "2,026.00", "a number with decimals is not a year");
    assert.equal(val(F("double"), 2026).shown, "2,026");
    assert.equal(val(F("currency", { scale: 0 }), 2026).shown, "2,026", "currency unchanged");
    assert.equal(val(F("percent", { scale: 0 }), 2026).shown, "2,026%");
  });

  // ===== the page and the guards =====

  await test("record-fields: the page, its files and the guards (no innerHTML, no storage, GET only, no import from another tool)", () => {
    const html = read(ext("tools/record-fields/record-fields.html"));
    assert.ok(html.includes("<title>All fields of this record</title>") && html.includes('id="feedback"') && html.includes("../../shared/pack.css"));
    for (const id of ["recordInput", "show", "search", "hideEmpty", "count", "copyAll", "csv", "rows", "refresh", "error", "facts"]) assert.ok(html.includes(`id="${id}"`), id);
    assert.ok(html.includes("Hide empty fields") && html.includes(">Download CSV<") && !html.includes("Download for Excel"));
    for (const f of ["record-fields.js", "record-fields-read.js", "record-fields-logic.js", "record-fields-demo.js", "record-fields-edit.js", "record-fields-edit-logic.js", "../../shared/field-edit-read.js", "../../shared/field-edit-logic.js"]) {
      const s = read(ext("tools/record-fields", f));
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "new Function", "localStorage", "chrome.storage", "sessionStorage", "document.write"]) assert.ok(!s.includes(bad), `${f} uses ${bad}`);
      assert.ok(s.startsWith("// Copyright (c) 2026 Sean R Fulton"), f);
      assert.ok(!/from\s+["']\.\.\/(?!\.\.\/shared\/)[a-z-]+\//.test(s), `${f} imports from another tool`);
    }
    for (const f of ["record-fields-read.js", "record-fields.js"]) {
      const s = read(ext("tools/record-fields", f)).replace(/\/\/.*$/gm, "");
      assert.ok(!/method:\s*["'](POST|PUT|PATCH|DELETE)/i.test(s) && !/["'`]\s*(INSERT|UPDATE|DELETE|UPSERT)\b/.test(s), f);
      assert.ok(!/\.(post|patch|put|delete)\(/.test(s), f);
    }
    assert.ok(read(ext("tools/record-fields/record-fields.css")).startsWith("/* Copyright (c) 2026 Sean R Fulton"));
  });

  await test("record-fields: the page wording (#250): box label, hints, closed demo fold with a derived count, sticky header, footer, shared org line", () => {
    const html = read(ext("tools/record-fields/record-fields.html"));
    const js = read(ext("tools/record-fields/record-fields.js"));
    assert.ok(html.includes(">Record link or Id</label>") && html.includes('placeholder="Paste a record link or Id"') && !html.includes("Record Id or record address") && !html.includes("15 or 18"));
    assert.ok(html.includes('<header class="top sticky">'));
    assert.match(html, /<details class="demo-try" id="demoHints" hidden>\s*<summary id="demoTrySummary">Things to try in this demo<\/summary>/);
    assert.ok(!/<details[^>]*\bopen\b/.test(html), "no details starts open");
    assert.ok(html.indexOf('id="demoHints"') < html.indexOf('id="recordInput"'), "the fold sits above the record box");
    assert.ok(js.includes("`Things to try in this demo (${DEMO_HINTS.length})`") && !/demo \(\d+\)/.test(html));
    assert.ok(js.includes("Filled in from the page you came from. Paste another to look at a different record.") && js.includes("No record yet. Open one in Salesforce and use the menu again, or paste a link or Id below."));
    assert.ok(/if \(!DEMO\) \{[^}]*boxHint/.test(js), "no box hint in the demo");
    assert.ok(js.includes("showError(NO_ORG)") && js.includes("showDemoOrg($(\"#org\"))") && /showOrg\(\$\("#org"\), \{ org/.test(js));
    assert.ok(!js.includes("function orgKind") && !js.includes("function showOrg") && !js.includes('text: "DEMO"'));
    assert.ok(/id="footer">Read-only unless you turn on changes in Settings\.<\/p>/.test(html));
  });

  await test("record-fields: the page says once that Salesforce hides fields the user may not see, and shows the visible text in plain words", () => {
    assert.match(HIDDEN_NOTE, /only returns the fields you are allowed to see/);
    const page = read(ext("tools/record-fields/record-fields.js"));
    assert.equal(page.split("HIDDEN_NOTE").length - 1, 2, "imported once, used once");
    const visible = [read(ext("tools/record-fields/record-fields.html")), page].join("\n");
    assert.ok(!/\bPSGs?\b/.test(visible) && !/snapshot/i.test(visible));
    assert.ok(!/>Change<|Make empty/.test(read(ext("tools/record-fields/record-fields.html"))), "the page itself holds no change button: record-fields-edit.js draws them, only when the switch is on");
  });
}

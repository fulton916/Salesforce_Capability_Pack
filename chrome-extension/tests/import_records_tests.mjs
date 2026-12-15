// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Import or update records" (tools/import-records/) and the in-memory handover between the query page and it
// (shared/records-handover.js). Synthetic data only. Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { ALLOW_KEY, useDevStorage } from "../shared/menu-settings.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import { planUpdate, savePlan, sameValue } from "../shared/org-write.js";
import { createFakeOrg, fakeDescribe, fakeId } from "../dev/fake-org.js";
import {
  MAX_ROWS, decodeBytes, detectDelimiter, parseDelimited, readTable, tableFromRows, listFields, whyNotChangeable, matchColumns, mappingProblems, idProblem, id18,
  convertDate, convertTime, convertDateTime, convertNumber, convertCell, resolvePicklistValue, questionsFor, needsZone, checkRows, summarizeCheck, checkSentence,
  rowsToSend, mayPreview, rowOutcomes, outcomeCounts, resultsCsv, notSavedCsv, problemsCsv, tableFromNotSaved, resolveObject, looksLikeLooseNumber, looksLikeLooseDate,
  checkFixed, tableToText, idOnlyMapping, createListGate, sentLongText, showInZone, ownCells, shortRowsText,
} from "../tools/import-records/import-records-logic.js";
import { readExisting, readObjectList } from "../tools/import-records/import-records-read.js";
import { demoApi, sampleText, DEMO_HINTS, demoId, SPECIAL } from "../tools/import-records/import-records-demo.js";
import { handoverCheck, makePayload, acceptPayload, startHandover, receiveHandover, newKey, isKey } from "../shared/records-handover.js";
import { newResult, addRecords, columnsOf, handoverFacts, handoverRows } from "../tools/query/query-logic.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(ext(f), "utf-8");

// ---------- helpers ----------
const field = (name, label, type, o = {}) => ({ name, label, type, changeable: true, why: "", length: 0, precision: 0, scale: 0, digits: 0, nillable: true, referenceTo: [], values: [], ...o });
const PL = (...rows) => rows.map(([value, label, active = true]) => ({ value, label, active }));
const FIELDS = [
  field("Name", "Account Name", "string", { length: 20, nillable: false }), field("Phone", "Phone", "phone", { length: 40 }), field("Rating", "Account Rating", "picklist", { values: PL(["H", "Hot"], ["W", "Warm"], ["C", "Cold"], ["X", "Old", false], ["D1", "Dup"], ["D2", "Dup"]) }),
  field("Services__c", "Services", "multipicklist", { values: PL(["SUP", "Support"], ["TRN", "Training"]) }), field("AnnualRevenue", "Annual Revenue", "currency", { precision: 18, scale: 2 }),
  field("Employees", "Employees", "int", { digits: 4 }), field("Renewal__c", "Renewal Date", "date"), field("Call__c", "Last Call", "datetime"), field("Partner__c", "Partner", "boolean", { nillable: false }),
  field("Region__c", "Region", "string"), field("Sales_Region__c", "Region", "string"), field("OwnerId", "Owner ID", "reference", { referenceTo: ["User"] }),
  field("Locked__c", "Locked", "string", { changeable: false, why: "Salesforce does not let this field be changed" }), field("Hour__c", "Opening", "time"),
];
const BY = new Map(FIELDS.map((f) => [f.name, f]));
const tsv = (rows) => rows.map((r) => r.map((c) => (/[\t"\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join("\t")).join("\n");
const A = (n) => demoId("001", n);
const tableOf = (rows) => { const r = readTable(tsv(rows)); assert.ok(r.ok, r.error); return r.table; };
function ctxFor(table, header, extra = {}) {
  const mapping = matchColumns(header, FIELDS, "account id");
  return { table, mapping, ctx: { fieldsByName: BY, mapping, choices: { blanks: "leave", dates: {}, numbers: {}, zone: "UTC", ...(extra.choices || {}) }, keyPrefix: "001", objectLabel: "Account", existing: extra.existing ?? null, refPrefixes: new Map([["User", "005"]]) } };
}
const check = (rows, extra = {}) => { const t = tableOf(rows), { ctx } = ctxFor(t, t.header, extra); return checkRows(t, ctx); };

export async function run(test) {
  console.log("import or update records");

  // ---------- reading text ----------
  await test("import: Excel text (tab separated) with quoted cells holding tabs, quotes and line breaks, and row numbers that count sheet rows", () => {
    const text = 'Id\tNote\tName\r\n' + A(1) + '\t"a\ttab, a ""quote""\nand a line break"\tX\r\n\r\n' + A(2) + '\t\tY\r\n';
    const r = readTable(text);
    assert.ok(r.ok);
    assert.equal(r.table.delimiter, "\t");
    assert.deepEqual(r.table.header, ["Id", "Note", "Name"]);
    assert.equal(r.table.rows[0].cells[1], 'a\ttab, a "quote"\nand a line break');
    assert.deepEqual(r.table.rows.map((x) => [x.no, x.empty]), [[2, false], [3, true], [4, false]], "the blank line is row 3 and is kept as an empty row");
    assert.equal(r.table.dataRows, 2); assert.equal(r.table.emptyRows, 1);
  });

  await test("import: delimiter found by itself (tab, semicolon, comma), quotes protect it, a single column gives a comma", () => {
    assert.equal(detectDelimiter("a\tb\tc\n1\t2\t3"), "\t");
    assert.equal(detectDelimiter("a;b;c\n1;2,5;3"), ";");
    assert.equal(detectDelimiter("a,b,c\n1,2,3"), ",");
    assert.equal(detectDelimiter('"a,b";c\n1;2'), ";");
    assert.equal(detectDelimiter('"a;b",c\n1,2'), ",");
    assert.equal(detectDelimiter("Id\n001"), ",");
    const r = readTable("Id;Phone\n001000000000001AAA;\"1,5\"\n");
    assert.deepEqual(r.table.rows[0].cells, ["001000000000001AAA", "1,5"]);
  });

  await test("import: a quote that is never closed, or text after a closing quote, is an error that names the row; nothing is guessed", () => {
    assert.match(parseDelimited('a\tb\n"open\tx\n', "\t").error, /starts in row 2/);
    assert.match(parseDelimited('a\tb\n"x"y\t2\n', "\t").error, /Row 2 has text right after a closing quote/);
    assert.ok(parseDelimited('say "hi"\tb\n', "\t").rows, "a quote in the middle of an unquoted cell is just text");
    assert.equal(readTable("").ok, false);
    assert.equal(readTable("\n\n").ok, false);
    assert.match(readTable("Id\tPhone\n").error, /no rows below/);
  });

  await test("import: bytes of a file: UTF-8 with and without BOM, UTF-16, and a file that is not UTF-8 is read as Windows-1252 with a note", () => {
    const utf8 = new TextEncoder().encode("Name\nCafé\n");
    assert.deepEqual([decodeBytes(utf8).text, decodeBytes(utf8).encoding, decodeBytes(utf8).note], ["Name\nCafé\n", "UTF-8", ""]);
    const bom = new Uint8Array([0xef, 0xbb, 0xbf, ...utf8]);
    assert.equal(decodeBytes(bom).text, "Name\nCafé\n"); assert.match(decodeBytes(bom).encoding, /byte order mark/);
    const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("Name\nCafé\n", "utf16le")]);
    assert.equal(decodeBytes(u16).text, "Name\nCafé\n");
    const ansi = Buffer.from([0x4e, 0x61, 0x6d, 0x65, 0x0a, 0x43, 0x61, 0x66, 0xe9, 0x0a]); // Cafe with an e-acute byte, not valid UTF-8
    const d = decodeBytes(ansi);
    assert.equal(d.text, "Name\nCafé\n"); assert.equal(d.encoding, "Windows-1252"); assert.match(d.note, /not UTF-8.*Windows-1252/);
    assert.ok(!readTable(decodeBytes(bom).text).table.header[0].includes("﻿"), "no BOM character left in the first column name");
  });

  await test("import: more than 2,000 rows is refused with the count and a way out; exactly 2,000 is read; trailing blank lines do not count", () => {
    const make = (n) => "Id\tPhone\n" + Array.from({ length: n }, (_, i) => `${A(i + 1)}\t${i}`).join("\n");
    const big = readTable(make(2345));
    assert.equal(big.ok, false); assert.match(big.error, /2,345 rows/); assert.match(big.error, /Split it into parts of 2,000/);
    assert.equal(MAX_ROWS, 2000);
    assert.equal(readTable(make(2000) + "\n\n\n").table.dataRows, 2000);
    assert.equal(tableFromRows(["Id"], Array.from({ length: 2001 }, (_, i) => [A(i + 1)])).ok, false);
    assert.equal(tableFromRows(["Id"], [[A(1)], [""]]).table.emptyRows, 1);
  });

  await test("import: 2,000 rows are read, matched and checked quickly (nothing is drawn per row here)", () => {
    const rows = [["Id", "Phone", "Annual Revenue"], ...Array.from({ length: 2000 }, (_, i) => [A(i + 1), `+1 ${i}`, `${i}.5`])];
    const t0 = Date.now();
    const t = tableOf(rows);
    const { ctx } = ctxFor(t, t.header, { existing: new Set(Array.from({ length: 2000 }, (_, i) => A(i + 1).slice(0, 15))) });
    const out = checkRows(t, ctx);
    assert.equal(summarizeCheck(out).ready, 2000);
    assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
  });

  // ---------- fields and matching ----------
  await test("import: fields that cannot be changed are listed with the reason; unknown kinds fail closed", () => {
    const d = fakeDescribe();
    d.fields.push({ name: "Calc__c", label: "Calc", type: "double", updateable: false, calculated: true }, { name: "Auto__c", label: "Auto", type: "string", updateable: false, autoNumber: true },
      { name: "File__c", label: "File", type: "base64", updateable: true }, { name: "Weird__c", label: "Weird", type: "json", updateable: true }, { name: "Bad name", label: "Bad", type: "string", updateable: true });
    const list = listFields(d), by = new Map(list.map((f) => [f.name, f]));
    assert.ok(!by.has("Id"), "the Id field is not a field to set");
    assert.equal(by.get("Name").changeable, true);
    assert.match(by.get("CreatedDate").why, /read only/);
    assert.match(by.get("Calc__c").why, /formula/); assert.match(by.get("Auto__c").why, /numbers it itself/);
    assert.match(by.get("File__c").why, /a file/); assert.match(by.get("Weird__c").why, /this kind of value \(json\)/);
    assert.match(by.get("Bad name").why, /plain API name/);
    assert.match(whyNotChangeable(null), /plain API name/);
    assert.deepEqual(list.map((f) => f.label), [...list.map((f) => f.label)].sort((a, b) => a.localeCompare(b)), "in label order");
  });

  await test("import: columns are matched by API name or label (not case-sensitive); an ambiguous label, two columns on one field, a field that cannot be changed, dotted and attributes columns are left alone with a note", () => {
    const m = matchColumns(["ID", "phone", "ACCOUNT RATING", "Region", "Locked__c", "Owner.Name", "attributes", "", "Nonsense", "Name", "account name"], FIELDS, "account id");
    assert.equal(m.idCol, 0);
    assert.deepEqual(m.fieldOf.slice(1, 3), ["Phone", "Rating"]);
    assert.equal(m.kinds[2], "label"); assert.match(m.notes[2], /Matched by label to Rating/);
    assert.equal(m.kinds[3], "ambiguous"); assert.match(m.notes[3], /Region__c, Sales_Region__c/); assert.equal(m.fieldOf[3], "");
    assert.equal(m.kinds[4], "cannot"); assert.match(m.notes[4], /cannot be changed: Salesforce does not let/); assert.equal(m.fieldOf[4], "");
    assert.equal(m.kinds[5], "dotted"); assert.match(m.notes[5], /Left out/); assert.equal(m.fieldOf[5], "");
    assert.equal(m.kinds[6], "attributes"); assert.equal(m.kinds[7], "unnamed"); assert.equal(m.kinds[8], "unknown");
    assert.deepEqual([m.fieldOf[9], m.fieldOf[10], m.kinds[9]], ["", "", "twice"], "Name and account name both match one field: neither is chosen for the person");
    assert.match(m.notes[9], /both match Name/);
    assert.equal(matchColumns(["Account ID", "Phone"], FIELDS, "account id").idCol, 0, "the Id by its label");
    assert.equal(matchColumns(["Id", "Account ID"], FIELDS, "account id").idCol, -1, "two candidates: the person chooses");
  });

  await test("import: the matching must have one Id column, at least one field, and no field twice", () => {
    const header = ["Id", "Phone", "Employees", "Phone again"];
    const ok = { idCol: 0, fieldOf: ["", "Phone", "Employees", ""], kinds: [], notes: [] };
    assert.deepEqual(mappingProblems(ok, header, BY), []);
    assert.match(mappingProblems({ ...ok, idCol: -1 }, header, BY)[0], /Choose the column that holds the record Id/);
    assert.match(mappingProblems({ ...ok, fieldOf: ["", "Phone", "", "Phone"] }, header, BY).join(" "), /Two columns are set to the field Phone: "Phone" and "Phone again"/);
    assert.match(mappingProblems({ ...ok, fieldOf: ["", "", "", ""] }, header, BY).join(" "), /at least one column/);
    assert.match(mappingProblems({ ...ok, fieldOf: ["", "Locked__c", "", ""] }, header, BY).join(" "), /cannot be changed/);
  });

  await test("import: the object is found by API name or label; a label shared by two objects is not guessed", () => {
    const list = [{ name: "Account", label: "Account" }, { name: "Foo__c", label: "Thing" }, { name: "Bar__c", label: "Thing" }];
    assert.equal(resolveObject(" account ", list).object, "Account");
    assert.match(resolveObject("thing", list).error, /Foo__c, Bar__c/);
    assert.match(resolveObject("nothing", list).error, /no kind of record/);
    assert.match(resolveObject("", list).error, /Type or choose/);
  });

  // ---------- Ids ----------
  await test("import: Id problems in words: empty, not an Id, another object, damaged ending; 15 and 18 characters both pass", () => {
    assert.equal(idProblem(A(1), "001", "Account"), "");
    assert.equal(idProblem(A(1).slice(0, 15), "001", "Account"), "");
    assert.match(idProblem("", "001", "Account"), /empty/);
    assert.match(idProblem("abc", "001", "Account"), /not a Salesforce record Id/);
    assert.match(idProblem(demoId("003", 1), "001", "Account"), /another kind of record, not a record of Account/);
    assert.equal(id18("0015g00000AbCdE").length, 18);
    const good = id18("0015g00000AbCdE");
    assert.equal(idProblem(good, "001", "Account"), "");
    assert.match(idProblem(good.toLowerCase(), "001", "Account"), /looks damaged/);
  });

  await test("import: the same record twice (15 and 18 characters) refuses both rows and names both row numbers; not found and a broken row are named", () => {
    const rows = check([["Id", "Phone"], [A(1), "1"], [A(1).slice(0, 15), "2"], [A(2), "3"], [A(3), "4"], ["junk", "5"]], { existing: new Set([A(1).slice(0, 15), A(2).slice(0, 15)]) });
    assert.deepEqual(rows.map((r) => r.status), ["problem", "problem", "ready", "problem", "problem"]);
    assert.match(rows[0].problems.join(" "), /rows 2, 3/); assert.match(rows[1].problems.join(" "), /rows 2, 3/);
    assert.match(rows[3].problems.join(" "), /Not found/);
    assert.match(rows[4].problems.join(" "), /not a Salesforce record Id/);
    assert.deepEqual(rows.map((r) => r.no), [2, 3, 4, 5, 6]);
  });

  await test("import: a row with text after the last named column is a problem, not silently cut", () => {
    const r = readTable("Id\tPhone\n" + A(1) + "\t1\textra\n" + A(2) + "\t2\t\n").table;
    const { ctx } = ctxFor(r, r.header);
    const out = checkRows(r, ctx);
    assert.match(out[0].problems.join(" "), /text after the last column/); assert.equal(out[1].status, "ready", "an empty extra cell is nothing");
  });

  // ---------- dates, times, numbers ----------
  await test("import: dates are never guessed: the three ways of writing, ISO always accepted, impossible dates and short years refused", () => {
    assert.equal(convertDate("2026-12-09").value, "2026-12-09");
    assert.equal(convertDate("12/9/2026", "mdy").value, "2026-12-09");
    assert.equal(convertDate("12/9/2026", "dmy").value, "2026-09-12");
    assert.equal(convertDate("12.9.2026", "dot").value, "2026-09-12");
    assert.equal(convertDate("12-9-2026", "mdy").value, "2026-12-09");
    assert.match(convertDate("12/9/2026").why, /not said how dates are written/);
    assert.match(convertDate("13/9/2026", "mdy").why, /not a real date/);
    assert.match(convertDate("31.2.2026", "dot").why, /not a real date/);
    assert.match(convertDate("12/9/26", "mdy").why, /four digits/);
    assert.match(convertDate("12.9.2026", "mdy").why, /does not fit/);
    assert.match(convertDate("2026/12/09", "mdy").why, /starts with the year/);
    assert.match(convertDate("tomorrow", "mdy").why, /not a date/);
    assert.match(convertDate("1500-01-01").why, /outside the dates/);
    assert.equal(convertDate("2024-02-29").ok, true); assert.equal(convertDate("2026-02-29").ok, false);
    assert.equal(looksLikeLooseDate("12/9/2026"), true); assert.equal(looksLikeLooseDate("2026-12-09"), false);
  });

  await test("import: date and time in a time zone: the browser's zone is used only when the cell has none; a skipped or repeated hour is refused", () => {
    assert.equal(convertDateTime("2026-12-09 14:30", "", "Europe/Berlin").value, "2026-12-09T13:30:00Z");
    assert.equal(convertDateTime("2026-07-09 14:30", "", "Europe/Berlin").value, "2026-07-09T12:30:00Z");
    assert.equal(convertDateTime("2026-12-09T14:30:00+0200", "", "Europe/Berlin").value, "2026-12-09T12:30:00Z", "its own zone wins");
    assert.equal(convertDateTime("2026-12-01T09:00:00.000+0000", "", "Asia/Tokyo").value, "2026-12-01T09:00:00Z", "a query result's own form");
    assert.equal(convertDateTime("12/9/2026 2:30 PM", "mdy", "UTC").value, "2026-12-09T14:30:00Z");
    assert.equal(convertDateTime("12/9/2026 12:05 AM", "mdy", "UTC").value, "2026-12-09T00:05:00Z");
    assert.match(convertDateTime("2026-03-29 02:30", "", "Europe/Berlin").why, /does not exist in Europe\/Berlin/);
    assert.match(convertDateTime("2026-10-25 02:30", "", "Europe/Berlin").why, /happens twice/);
    assert.equal(convertDateTime("2026-10-25 02:30+01:00", "", "Europe/Berlin").ok, true, "with a zone in the cell the repeated hour is clear");
    assert.match(convertDateTime("2026-12-09", "", "UTC").why, /not a date and time/, "a date alone is not a date and time");
    assert.match(convertDateTime("2026-12-09 25:00", "", "UTC").why, /time that is not real/);
    assert.match(convertDateTime("2026-12-09 10:00", "", "Nowhere/Land").why, /not known/);
    assert.equal(convertTime("2:30 PM").value, "14:30:00"); assert.equal(convertTime("14:30").value, "14:30:00"); assert.equal(convertTime("24:00").ok, false);
  });

  await test("import: numbers: plain digits need no question; 1.234,50 and 1,234.50 need the answer and never guess; 1,234 and 1.234 ask", () => {
    assert.equal(convertNumber("1234.5", "").value, "1234.5");
    assert.match(convertNumber("1.234,50", "").why, /not said which sign is the decimal sign/);
    assert.equal(convertNumber("1.234,50", "comma").value, "1234.50");
    assert.equal(convertNumber("1,234.50", "dot").value, "1234.50");
    assert.equal(convertNumber("1.234", "comma").value, "1234"); assert.equal(convertNumber("1.234", "dot").value, "1.234");
    assert.equal(convertNumber("1,234", "comma").value, "1.234"); assert.equal(convertNumber("1,234", "dot").value, "1234");
    assert.equal(convertNumber("-1 234,5", "comma").value, "-1234.5");
    assert.equal(convertNumber("12", "comma").value, "12");
    assert.equal(convertNumber("1234.5", "comma").ok, false, "a dot decimal in a comma column is refused, not guessed");
    for (const bad of ["1,2,3", "12abc", "$5", "1e3", "5%"]) assert.equal(convertNumber(bad, "dot").ok, false, bad);
    assert.equal(looksLikeLooseNumber("1.234"), true); assert.equal(looksLikeLooseNumber("1234.5"), false); assert.equal(looksLikeLooseNumber("1,5"), true); assert.equal(looksLikeLooseNumber("abc"), false);
  });

  await test("import: the questions: asked once per column that needs one, with two examples from the person's own rows, unanswered until chosen; none for ISO dates and plain numbers", () => {
    const t = tableOf([["Id", "Annual Revenue", "Renewal Date", "Phone"], [A(1), "1.234,50", "12/9/2026", "x"], [A(2), "99,9", "13/9/2026", "y"], [A(3), "", "2026-01-31", "z"]]);
    const mapping = matchColumns(t.header, FIELDS, "account id");
    let qs = questionsFor(t, mapping, BY, { dates: {}, numbers: {} });
    assert.deepEqual(qs.map((q) => [q.kind, q.col, q.answered]), [["number", 1, false], ["date", 2, false]]);
    assert.equal(qs[0].options.length, 2); assert.equal(qs[1].options.length, 3);
    assert.match(qs[1].options[0].sample, /12\/9\/2026 would be 2026-12-09/); assert.match(qs[1].options[1].sample, /12\/9\/2026 would be 2026-09-12/);
    qs = questionsFor(t, mapping, BY, { dates: { 2: "dmy" }, numbers: { 1: "comma" } });
    assert.ok(qs.every((q) => q.answered));
    assert.deepEqual(qs[0].examples, ["1.234,50 becomes 1234.50", "99,9 becomes 99.9"]); assert.deepEqual(qs[1].examples, ["12/9/2026 becomes 2026-09-12", "13/9/2026 becomes 2026-09-13"]);
    const plain = tableOf([["Id", "Annual Revenue", "Renewal Date"], [A(1), "12.5", "2026-01-31"], [A(2), "7", ""]]);
    assert.deepEqual(questionsFor(plain, matchColumns(plain.header, FIELDS, "account id"), BY, { dates: {}, numbers: {} }), []);
    const dt = tableOf([["Id", "Last Call"], [A(1), "12/9/2026 14:30"]]);
    assert.equal(needsZone(dt, matchColumns(dt.header, FIELDS, "account id"), BY), true); assert.equal(needsZone(plain, matchColumns(plain.header, FIELDS, "account id"), BY), false);
  });

  // ---------- values ----------
  await test("import: blank cells leave the field alone by default; the other choice empties it, except a checkbox or a required field, which are named as problems", () => {
    const rows = [["Id", "Phone", "Partner", "Account Name"], [A(1), "", "", "Keep"], [A(2), "", "yes", ""]];
    const leave = check(rows);
    assert.deepEqual(leave[0].values, { Name: "Keep" }); assert.equal(leave[0].status, "ready");
    assert.deepEqual(leave[1].values, { Partner__c: true }, "a blank name is left alone too");
    const empty = check(rows, { choices: { blanks: "empty" } });
    assert.match(empty[0].problems.join(" "), /Partner: a checkbox cannot be emptied/);
    assert.match(empty[1].problems.join(" "), /Account Name: cannot be emptied/);
    const ok = check([["Id", "Phone"], [A(1), ""]], { choices: { blanks: "empty" } });
    assert.deepEqual(ok[0].values, { Phone: null }); assert.equal(ok[0].status, "ready");
    const nothing = check([["Id", "Phone"], [A(1), "  "]]);
    assert.equal(nothing[0].status, "nothing"); assert.deepEqual(nothing[0].values, {});
  });

  await test("import: checkboxes take true/false, yes/no, 1/0 in any case and nothing else", () => {
    const f = BY.get("Partner__c");
    for (const [t, v] of [["TRUE", true], ["yes", true], ["1", true], ["False", false], ["No", false], ["0", false]]) assert.equal(convertCell(f, t).value, v, t);
    for (const t of ["maybe", "2", "y", "x", "truee"]) assert.equal(convertCell(f, t).ok, false, t);
  });

  await test("import: picklists: the stored value, or a label that belongs to one value (said), refused when inactive, unknown, or ambiguous; multi-select the same; unrestricted lists are held to it too", () => {
    const f = BY.get("Rating");
    assert.deepEqual(resolvePicklistValue(f, "H"), { ok: true, value: "H", from: "" });
    assert.deepEqual(resolvePicklistValue(f, "Warm"), { ok: true, value: "W", from: "Warm" });
    assert.deepEqual(resolvePicklistValue(f, "warm"), { ok: true, value: "W", from: "warm" });
    assert.match(resolvePicklistValue(f, "Old").why, /no longer active/); assert.match(resolvePicklistValue(f, "X").why, /no longer active/);
    assert.match(resolvePicklistValue(f, "Dup").why, /label of more than one value \(D1, D2\)/);
    assert.match(resolvePicklistValue(f, "Lukewarm").why, /not one of the active values/);
    assert.equal(convertCell(f, "Warm").note, "Warm -> W");
    const m = BY.get("Services__c");
    assert.deepEqual(convertCell(m, "Support; TRN").value, ["SUP", "TRN"]); assert.equal(convertCell(m, "Support; TRN").note, "Support -> SUP");
    assert.match(convertCell(m, "SUP;SUP").why, /more than once/); assert.match(convertCell(m, "SUP;Nope").why, /not one of the active values/);
    assert.deepEqual(resolvePicklistValue(field("P", "P", "picklist"), "anything"), { ok: true, value: "anything", from: "" }, "no list given by the org: nothing to check against");
  });

  await test("import: other values: too long, whole numbers, decimals and digits, references by Id and prefix, times", () => {
    assert.match(convertCell(BY.get("Name"), "x".repeat(21)).why, /too long: 21 characters, and the field takes 20/);
    assert.equal(convertCell(BY.get("Name"), "x".repeat(20)).ok, true);
    assert.match(convertCell(BY.get("Employees"), "1.5").why, /whole number/); assert.match(convertCell(BY.get("Employees"), "12345").why, /allows 4 digits/);
    assert.match(convertCell(BY.get("AnnualRevenue"), "1.234").why, /2 decimal places/);
    assert.equal(convertCell(BY.get("AnnualRevenue"), "1.2").value, "1.2");
    const own = convertCell(BY.get("OwnerId"), demoId("005", 1), { refPrefixes: new Map([["User", "005"]]) });
    assert.equal(own.ok, true);
    assert.match(convertCell(BY.get("OwnerId"), A(1), { refPrefixes: new Map([["User", "005"]]) }).why, /needs the Id of a User record/);
    assert.match(convertCell(BY.get("OwnerId"), "nope").why, /needs the Id of a record/);
    assert.equal(convertCell(BY.get("Hour__c"), "9:05").value, "09:05:00");
  });

  await test("import: every problem of a row is listed, each one with the field's label; values carry what was converted", () => {
    const out = check([["Id", "Account Name", "Account Rating", "Partner", "Employees"], [A(1), "x".repeat(30), "Lukewarm", "maybe", "1.5"]]);
    assert.equal(out[0].problems.length, 4); assert.ok(out[0].problems.every((p) => /^(Account Name|Account Rating|Partner|Employees):/.test(p)));
    const good = check([["Id", "Account Rating", "Renewal Date", "Annual Revenue"], [A(1), "Hot", "12/9/2026", "1.234,50"]], { choices: { dates: { 2: "mdy" }, numbers: { 3: "comma" } } });
    assert.deepEqual(good[0].values, { Rating: "H", Renewal__c: "2026-12-09", AnnualRevenue: "1234.50" });
    assert.deepEqual(good[0].notes, ["Account Rating: Hot -> H", "Renewal Date: 12/9/2026 -> 2026-12-09", "Annual Revenue: 1.234,50 -> 1234.50"]);
  });

  await test("import: the sentence under the check, and when the preview may start (problems must be left out first)", () => {
    const s = summarizeCheck(check([["Id", "Phone"], [A(1), "1"], [A(2), "2"], ["bad", "3"], ["", ""], [A(4), ""]]));
    assert.deepEqual(s, { total: 5, ready: 2, nothing: 1, problem: 1, empty: 1 });
    assert.equal(checkSentence(s), "2 rows are ready, 1 row has a problem, 1 row has nothing to change (every cell is blank), 1 empty row is ignored.");
    assert.equal(mayPreview(s, false).ok, false); assert.match(mayPreview(s, false).why, /tick the box to leave them out/);
    assert.equal(mayPreview(s, true).ok, true);
    assert.equal(mayPreview({ ...s, ready: 0, problem: 0 }, false).ok, false);
  });

  // ---------- results, against the fake org and the real preview and save ----------
  await test("import: every row of the file gets a result after a real preview and save (fake org): saved, unchanged, refused, Salesforce's message, changed since the preview, left out, nothing to change, empty", async () => {
    useDevStorage({ async get() { return { [ALLOW_KEY]: true }; }, async set() {} });
    try {
      const org = createFakeOrg({ noEdit: new Set() });
      const ids = [1, 2, 3, 4, 5, 6, 7].map((i) => org.addRecord({ Name: `ZZ ${i}`, Phone: i === 3 ? "same" : `old${i}` }).Id);
      org.state.noEdit.add(ids[3]);
      const t = readTable(tsv([["Id", "Phone"], [ids[0], "111"], [ids[1], "BAD1"], [ids[2], "same"], [ids[3], "444"], [ids[4], "555"], ["not an id", "666"], ["", ""], [ids[5], ""], [ids[6], "777"]])).table;
      const mapping = matchColumns(t.header, listFields(org.describes.Account), "account id");
      const fieldsByName = new Map(listFields(org.describes.Account).map((f) => [f.name, f]));
      const existing = new Set([...org.records.keys()].map((k) => k.slice(0, 15)));
      const checked = checkRows(t, { fieldsByName, mapping, choices: { blanks: "leave", dates: {}, numbers: {}, zone: "UTC" }, keyPrefix: "001", objectLabel: "Account", existing, refPrefixes: new Map() });
      assert.deepEqual(checked.map((r) => r.status), ["ready", "ready", "ready", "ready", "ready", "problem", "empty", "nothing", "ready"]);
      const sent = rowsToSend(checked);
      assert.deepEqual(sent.map((s) => s.no), [2, 3, 4, 5, 6, 10]);
      const plan = await planUpdate(org.api, { object: "Account", changes: sent.map((s) => ({ id: s.id, values: s.values })) });
      assert.deepEqual(plan.rows.map((r) => r.status), ["change", "change", "unchanged", "blocked", "change", "change"]);
      org.records.get(ids[4]).Phone = "changed by someone else"; // someone else saves between the preview and the save
      const result = await savePlan(plan, { count: String(plan.confirm.count), orgName: "" });
      const outs = rowOutcomes(t, checked, sent, plan, result, true);
      assert.deepEqual(outs.map((o) => [o.no, o.status]), [[2, "saved"], [3, "salesforce"], [4, "unchanged"], [5, "refused"], [6, "changed"], [7, "leftout"], [8, "empty"], [9, "unchanged"], [10, "saved"]]);
      assert.equal(outs.length, t.rows.length, "a result for every row of the file");
      assert.match(outs[1].says, /Phone must be a real number/); assert.match(outs[3].reason, /edit access/); assert.match(outs[4].reason, /Changed since the preview/);
      assert.match(outs[5].reason, /Left out by you.*not a Salesforce record Id/);
      assert.deepEqual(outcomeCounts(outs), { saved: 2, salesforce: 1, unchanged: 2, refused: 1, changed: 1, leftout: 1, empty: 1 });
      // the downloads: every row with its result; and only the rows that were not saved, with the original columns as they came
      const all = resultsCsv(t, outs).replace(/^﻿/, "").split("\r\n").filter(Boolean);
      assert.equal(all.length, 1 + t.rows.length); assert.equal(all[0], "Row,Result,Reason,Salesforce says,Id,Phone");
      const notSaved = notSavedCsv(t, outs).replace(/^﻿/, "").split("\r\n").filter(Boolean);
      assert.deepEqual(notSaved, ["Id,Phone", `${ids[1]},BAD1`, `${ids[3]},444`, `${ids[4]},555`, "not an id,666"]);
      assert.ok(problemsCsv(t, checked).includes("not an id"));
      // back into step 3: the rows that were not saved, renumbered, with the old numbers kept
      const back = tableFromNotSaved(t, outs);
      assert.deepEqual(back.rows.map((r) => [r.no, r.was]), [[2, 3], [3, 5], [4, 6], [5, 7]]); assert.deepEqual(back.header, t.header);
      assert.equal(org.records.get(ids[0]).Phone, "111"); assert.equal(org.records.get(ids[1]).Phone, "old2", "a refused row was not saved");
      assert.equal(org.records.get(ids[4]).Phone, "changed by someone else", "a row changed since the preview was not overwritten");
    } finally { useDevStorage(null); }
  });

  await test("import: a downloaded cell that starts with = + - @ is made safe like every other CSV of the pack, and a plain negative number is left alone", () => {
    const t = tableOf([["Id", "Phone"], [A(1), "=cmd()"], [A(2), "+1 555"], [A(3), "-5"]]);
    const outs = t.rows.map((r) => ({ no: r.no, status: "refused", reason: "x", says: "", id: r.cells[0] }));
    const csv = notSavedCsv(t, outs);
    assert.ok(csv.includes("'=cmd()") && csv.includes("'+1 555") && csv.includes(",-5"));
  });

  await test("import: the existence check reads in groups of 100 with only plain names and Ids, tells its progress, and stops when it is out of date", async () => {
    const seen = [];
    const api = { async query(soql) { seen.push(soql); const ids = [...soql.matchAll(/'([^']+)'/g)].map((m) => m[1]); return { records: ids.filter((_, i) => i % 2 === 0).map((Id) => ({ Id })) }; } };
    const ids = Array.from({ length: 250 }, (_, i) => A(i + 1));
    const prog = [];
    const found = await readExisting(api, "Account", [...ids, "bad id", "x'y"], { progress: (d, t) => prog.push([d, t]) });
    assert.equal(seen.length, 3); assert.ok(seen.every((q) => /^SELECT Id FROM Account WHERE Id IN \(('[A-Za-z0-9]{18}'(, )?)+\)$/.test(q)));
    assert.deepEqual(prog, [[100, 250], [200, 250], [250, 250]]);
    assert.equal(found.size, 125);
    let calls = 0;
    assert.equal(await readExisting(api, "Account", ids, { isStale: () => ++calls > 1 }), null);
    await assert.rejects(() => readExisting(api, "Account; DELETE", ids), /plain object name/);
  });

  await test("import: the object list read for the picker keeps names, labels and key prefixes", async () => {
    const list = await readObjectList(demoApi({ fast: true, base: "https://demo.my.salesforce.com" }));
    assert.ok(list.some((o) => o.name === "Account" && o.keyPrefix === "001" && o.updateable));
  });

  // ---------- the demo ----------
  await test("import: the demo org answers like Salesforce for the reads and the save; every hint has a sample; the ids end the way Salesforce ends them", async () => {
    useDevStorage({ async get() { return { [ALLOW_KEY]: true }; }, async set() {} });
    try {
      const api = demoApi({ fast: true, base: "https://demo.my.salesforce.com" });
      assert.equal(idProblem(A(5), "001", "Account"), ""); assert.equal(idProblem(SPECIAL.contact, "003", "Contact"), "");
      for (const [, kind] of DEMO_HINTS) { const text = sampleText(kind); assert.ok(text.includes("\t"), kind); assert.ok(readTable(text).ok || kind === "toomany", kind); }
      assert.equal(readTable(sampleText("big")).table.dataRows, 2000); assert.equal(readTable(sampleText("toomany")).ok, false);
      const found = await readExisting(api, "Account", [A(1), A(2100), SPECIAL.missing]);
      assert.deepEqual([...found].sort(), [A(1).slice(0, 15), A(2100).slice(0, 15)]);
      assert.equal((await api.query("SELECT Name FROM Organization")).records[0].Name, "Example Sandbox Org");
      assert.equal((await demoApi({ prod: true, fast: true, base: "https://demo.my.salesforce.com" }).query("SELECT IsSandbox FROM Organization")).records[0].IsSandbox, false);
      const plan = await planUpdate(api, { object: "Account", changes: [{ id: A(10), values: { Phone: "123" } }, { id: SPECIAL.locked, values: { Phone: "5" } }] });
      const res = await savePlan(plan, { count: "2", orgName: "" });
      assert.deepEqual(res.rows.map((r) => r.status), ["saved", "failed"]);
      const again = await planUpdate(api, { object: "Account", changes: [{ id: SPECIAL.changesLater, values: { Phone: "9" } }] });
      assert.equal(again.rows[0].status, "change");
      const r2 = await savePlan(again, { count: "1", orgName: "" });
      assert.equal(r2.rows[0].status, "changed", "the demo's record that someone else changes after the preview");
    } finally { useDevStorage(null); }
  });

  // ---------- the handover ----------
  await test("handover: what may be handed over: one plain object with an Id column, rows, no aggregate, no Tooling data", () => {
    const base = { tooling: false, object: "Account", hasId: true, hasAggregate: false, rowCount: 5 };
    assert.equal(handoverCheck(base).ok, true);
    for (const [change, why] of [[{ tooling: true }, /Tooling/], [{ object: "" }, /one plain object/], [{ object: "Account; DROP" }, /one plain object/], [{ hasAggregate: true }, /COUNT/], [{ hasId: false }, /Add Id/], [{ rowCount: 0 }, /no rows/]]) {
      const r = handoverCheck({ ...base, ...change }); assert.equal(r.ok, false); assert.match(r.why, why);
    }
  });

  await test("handover: from a query result: related-field, attributes and child-list columns stay behind; numbers and booleans become text; the aggregate and no-Id queries are refused", () => {
    const soql = "SELECT Id, Name, AnnualRevenue, IsActive__c, Owner.Name, (SELECT Id FROM Contacts) FROM Account";
    const res = newResult(soql);
    addRecords(res, [{ attributes: { type: "Account" }, Id: A(1), Name: "A", AnnualRevenue: 1234.5, IsActive__c: true, Owner: { attributes: {}, Name: "Sam" }, Contacts: { totalSize: 1, done: true, records: [{ Id: A(1) }] } },
      { attributes: { type: "Account" }, Id: A(2), Name: null, AnnualRevenue: null, IsActive__c: false, Owner: { attributes: {}, Name: "Pat" }, Contacts: null }]);
    const cols = columnsOf(res);
    const facts = handoverFacts({ soql, tooling: false, res, cols, shownRows: 2 });
    assert.deepEqual([facts.object, facts.hasId, facts.hasAggregate], ["Account", true, false]); assert.equal(handoverCheck(facts).ok, true);
    const h = handoverRows(res, cols, [1, 0]);
    assert.deepEqual(h.header, ["Id", "Name", "AnnualRevenue", "IsActive__c"]);
    assert.deepEqual(h.rows, [[A(2), "", "", "false"], [A(1), "A", "1234.5", "true"]], "the rows shown now, in the order shown");
    const agg = newResult("SELECT COUNT(Id) c FROM Account"); addRecords(agg, [{ c: 3 }]);
    assert.equal(handoverCheck(handoverFacts({ soql: "SELECT COUNT(Id) c FROM Account", tooling: false, res: agg, cols: columnsOf(agg), shownRows: 1 })).ok, false);
    const noId = newResult("SELECT Name FROM Account"); addRecords(noId, [{ Name: "x" }]);
    assert.match(handoverCheck(handoverFacts({ soql: "SELECT Name FROM Account", tooling: false, res: noId, cols: columnsOf(noId), shownRows: 1 })).why, /Add Id/);
  });

  await test("handover: the payload is plain text and is checked again on arrival (kind, object name, plain text cells, as wide as the header, not too large)", () => {
    const p = makePayload({ object: "Account", header: ["Id", "N"], rows: [[A(1), 5], [A(2), null]] });
    assert.deepEqual(p.rows, [[A(1), "5"], [A(2), ""]]);
    const ok = acceptPayload(JSON.parse(JSON.stringify(p)));
    assert.equal(ok.ok, true); assert.deepEqual(ok.header, ["Id", "N"]);
    for (const bad of [null, [], "x", { ...p, kind: "other" }, { ...p, object: "Account; x" }, { ...p, object: 5 }, { ...p, header: [] }, { ...p, header: [1] }, { ...p, rows: [["a"]] }, { ...p, rows: [[1, 2]] }, { ...p, rows: "x" }, { ...p, rows: [["a", { toString() {} }]] }]) assert.equal(acceptPayload(bad).ok, false, JSON.stringify(bad));
    assert.equal(acceptPayload({ ...p, header: Array.from({ length: 2000 }, (_, i) => `c${i}`), rows: Array.from({ length: 1001 }, () => Array(2000).fill("")) }).ok, false, "over the cell limit");
    assert.equal(acceptPayload(new Proxy({}, { get() { throw new Error("hostile"); } })).ok, false, "a hostile object never throws");
  });

  const ORIGIN = "chrome-extension://abcdefghijklmnop";
  function fakeWorld() {
    const listeners = [], timers = [];
    const target = { sent: [], postMessage(m, o) { target.sent.push([m, o]); } };
    const w = { target, listeners, timers, opened: [], states: [], listen: (f) => { listeners.push(f); return () => listeners.splice(listeners.indexOf(f), 1); }, open: (u) => { w.opened.push(u); return w.block ? null : target; },
      setTimer: (f) => { timers.push(f); return timers.length; }, clearTimer: (i) => { timers[i - 1] = null; }, deliver: (e) => [...listeners].forEach((f) => f(e)), block: false };
    return w;
  }
  const keyIn = (url) => /#handover=([0-9a-f]{32})$/.exec(url)[1];

  await test("handover: the opening side sends once, only to the window it opened, only for its own key and exact origin, and builds the rows only then", () => {
    const w = fakeWorld();
    let built = 0;
    startHandover({ url: "chrome-extension://abc/tools/import-records/import-records.html", build: () => { built++; return { rows: [] }; }, open: w.open, listen: w.listen, origin: ORIGIN, onState: (s) => w.states.push(s), setTimer: w.setTimer, clearTimer: w.clearTimer });
    const key = keyIn(w.opened[0]);
    assert.ok(isKey(key)); assert.equal(built, 0); assert.equal(w.target.sent.length, 0, "nothing is sent until the new page asks");
    const msg = (extra = {}) => ({ source: w.target, origin: ORIGIN, data: { type: "sf-pack-ready", key }, ...extra });
    w.deliver(msg({ source: { other: true } })); w.deliver(msg({ origin: "https://evil.example" })); w.deliver(msg({ data: { type: "sf-pack-ready", key: "0".repeat(32) } })); w.deliver(msg({ data: { type: "other", key } })); w.deliver(msg({ data: null }));
    assert.equal(w.target.sent.length, 0, "a wrong window, origin, key or type is ignored");
    w.deliver(msg());
    assert.equal(w.target.sent.length, 1); assert.equal(w.target.sent[0][1], ORIGIN, "a strict target origin, never *"); assert.equal(w.target.sent[0][0].key, key); assert.equal(built, 1);
    w.deliver(msg());
    assert.equal(w.target.sent.length, 1, "one time only"); assert.equal(w.listeners.length, 0, "the listener is removed");
    assert.match(w.states.at(-1), /handed over/);
  });

  await test("handover: a blocked tab, a tab that never asks, and rows that cannot be built each say so in plain words", () => {
    let w = fakeWorld(); w.block = true;
    startHandover({ url: "u", build: () => ({}), open: w.open, listen: w.listen, origin: ORIGIN, onState: (s) => w.states.push(s), setTimer: w.setTimer, clearTimer: w.clearTimer });
    assert.match(w.states[0], /did not open a new tab.*pop-ups/); assert.equal(w.listeners.length, 0);
    w = fakeWorld();
    startHandover({ url: "u", build: () => ({}), open: w.open, listen: w.listen, origin: ORIGIN, onState: (s) => w.states.push(s), setTimer: w.setTimer, clearTimer: w.clearTimer });
    w.timers[0]();
    assert.match(w.states.at(-1), /did not ask for the rows/); assert.equal(w.listeners.length, 0);
    w = fakeWorld();
    startHandover({ url: "u", build: () => { throw new Error("x"); }, open: w.open, listen: w.listen, origin: ORIGIN, onState: (s) => w.states.push(s), setTimer: w.setTimer, clearTimer: w.clearTimer });
    w.deliver({ source: w.target, origin: ORIGIN, data: { type: "sf-pack-ready", key: keyIn(w.opened[0]) } });
    assert.match(w.states.at(-1), /could not be put together/); assert.equal(w.target.sent.length, 0);
  });

  await test("handover: the receiving side asks its opener once, accepts only that window, that origin and that key, and explains when nothing comes", async () => {
    const key = newKey();
    const w = fakeWorld();
    const opener = w.target;
    const p = receiveHandover({ key, opener, listen: w.listen, origin: ORIGIN, setTimer: w.setTimer, clearTimer: w.clearTimer });
    assert.deepEqual(opener.sent, [[{ type: "sf-pack-ready", key }, ORIGIN]], "asks with a strict target origin");
    const payload = makePayload({ object: "Account", header: ["Id"], rows: [[A(1)]] });
    w.deliver({ source: { x: 1 }, origin: ORIGIN, data: { type: "sf-pack-rows", key, payload } });
    w.deliver({ source: opener, origin: "https://evil.example", data: { type: "sf-pack-rows", key, payload } });
    w.deliver({ source: opener, origin: ORIGIN, data: { type: "sf-pack-rows", key: "f".repeat(32), payload } });
    w.deliver({ source: opener, origin: ORIGIN, data: { type: "sf-pack-rows", key, payload } });
    const r = await p;
    assert.equal(r.ok, true); assert.deepEqual(r.rows, [[A(1)]]); assert.equal(w.listeners.length, 0);
    assert.equal((await receiveHandover({ key: "nope", opener, listen: w.listen, origin: ORIGIN })).ok, false);
    assert.match((await receiveHandover({ key, opener: null, listen: w.listen, origin: ORIGIN })).why, /not opened from the query page/);
    const w2 = fakeWorld();
    const late = receiveHandover({ key, opener: w2.target, listen: w2.listen, origin: ORIGIN, setTimer: w2.setTimer, clearTimer: w2.clearTimer });
    w2.timers[0]();
    assert.match((await late).why, /did not arrive/);
    const w3 = fakeWorld();
    const junk = receiveHandover({ key, opener: w3.target, listen: w3.listen, origin: ORIGIN, setTimer: w3.setTimer, clearTimer: w3.clearTimer });
    w3.deliver({ source: w3.target, origin: ORIGIN, data: { type: "sf-pack-rows", key, payload: { kind: "other" } } });
    assert.match((await junk).why, /not in a form/);
    assert.equal(newKey(() => new Uint8Array(16)).length, 32); assert.notEqual(newKey(), newKey());
  });

  // ---------- registration and rules ----------
  await test("import: registered as a developer tool, in the feedback list, and the files have the page's rules (copyright, textContent only, no storage, GET only, no direct save call)", () => {
    const t = TOOLS.find((x) => x.id === "import-records");
    assert.equal(t.group, "developer"); assert.equal(t.title, "Import or update records"); assert.equal(t.page, "tools/import-records/import-records.html");
    assert.equal(FEEDBACK_TOOLS.import, "Import or update records (extension)");
    for (const f of ["bug.yml", "enhancement.yml"]) assert.ok(readFileSync(path.join(here, "..", "..", ".github", "ISSUE_TEMPLATE", f), "utf-8").includes("- Import or update records (extension)"));
    for (const rel of ["tools/import-records/import-records.js", "tools/import-records/import-records-logic.js", "tools/import-records/import-records-read.js", "tools/import-records/import-records-demo.js", "tools/import-records/import-records.html", "tools/import-records/import-records.css", "shared/records-handover.js"]) {
      const text = read(rel);
      assert.match(text.slice(0, 200), /Copyright \(c\) 2026 Sean R Fulton/, rel);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "new Function", "localStorage", "sessionStorage", "chrome.storage", "document.cookie", "indexedDB"]) assert.ok(!text.includes(bad), `${rel} uses ${bad}`);
    }
    const page = read("tools/import-records/import-records.js");
    assert.ok(!/savePlan/.test(page) && !/\bfetch\(/.test(page), "the page never saves or fetches itself: only planUpdate and the shared panel");
    assert.ok(/planUpdate\(S\.api/.test(page) && /mountChangePanel\(/.test(page));
    assert.ok(!/\bmethod\b/.test(read("tools/import-records/import-records-read.js")));
    const importsOf = (rel) => read(rel).split("\n").filter((l) => /^import /.test(l)).join("\n");
    assert.ok(!/org-write|change-panel|menu-settings/.test(importsOf("tools/import-records/import-records-logic.js") + importsOf("tools/import-records/import-records-read.js")), "the pure files and the reads import nothing about saving");
    assert.ok(!/(import|from)[^\n]*tools\/(?!import-records)/.test(page), "no import from another tool");
    assert.ok(!/from "\.\.\/\.\.\/tools|from "\.\.\/(?!\.\.\/shared)/.test(page + read("tools/import-records/import-records-demo.js")), "the tool imports only shared files and its own");
  });

  await test("import: every change to the rows, the matching or a choice drops the check and closes the preview (the page's handlers all go through invalidate)", () => {
    const page = read("tools/import-records/import-records.js");
    for (const [name, re] of [["a column picker", /function onMap[\s\S]*?invalidate\(\)/], ["a date or number answer", /\(q\.kind === "number" \? S\.choices\.numbers[\s\S]*?invalidate\(\)/], ["the time zone", /S\.choices\.zone = sel\.value[\s\S]*?invalidate\(\)/],
      ["blank cells", /S\.choices\.blanks = [\s\S]*?invalidate\(\)/], ["new rows", /function loadTable[\s\S]*?invalidate\(""\)/], ["the object", /function clearRows[\s\S]*?invalidate\(""\)/]]) assert.ok(re.test(page), name);
    assert.ok(/function invalidate[\s\S]*?S\.rev\+\+[\s\S]*?S\.checked = null[\s\S]*?closePreview\(/.test(page));
    assert.ok(/if \(rev !== S\.rev\)/.test(page) && /rev !== S\.rev\) \{ panel\.destroy\(\)/.test(page), "a preview that was made while something changed is dropped, also while the panel is being drawn");
    assert.ok(/addEventListener\("beforeunload"/.test(page) && /confirm\(/.test(page), "leaving, and changing the object, with rows not saved warns");
  });
  // ---------- rows that did not come from the box, one value for every row, line breaks, wrong sentences ----------
  const NOTE = field("Description", "Account Description", "textarea", { length: 30 });
  await test("import: rows that did not come from the box go into the box with correct quoting, and reading the box again gives exactly the same cells", () => {
    const header = ["Id", "Note", "Name", "Other"];
    const cells = [[A(1), 'a\ttab, a "quote"\nand; a break', "X", ""], [A(2), "", "", ""], [A(3), "=cmd", " lead", 'ends "']];
    const back = readTable(tableToText(header, cells));
    assert.ok(back.ok, back.error);
    assert.deepEqual(back.table.header, header);
    assert.deepEqual(back.table.rows.map((r) => r.cells), cells);
    const one = readTable(tableToText(["Id"], [[A(4)], ["a,b"], ["c;d"]]));
    assert.deepEqual(one.table.rows.map((r) => r.cells), [[A(4)], ["a,b"], ["c;d"]], "a single column holding commas is not split");
    const taken = tableFromRows(["Id", "Note"], [[A(5), "one\r\ntwo"]]);
    assert.equal(taken.table.rows[0].cells[1], "one\ntwo", "line breaks are kept as \\n, the way a text box holds them");
    assert.deepEqual(readTable(tableToText(taken.table.header, taken.table.rows.map((r) => r.cells))).table.rows[0].cells, taken.table.rows[0].cells);
  });

  await test("import: a row taken back twice keeps its number from the first file", () => {
    const t = tableOf([["Id", "Name"], [A(1), "a"], [A(2), "b"], [A(3), "c"]]);
    const first = tableFromNotSaved(t, [{ no: 3, status: "refused" }, { no: 4, status: "salesforce" }, { no: 2, status: "saved" }]);
    assert.deepEqual(first.rows.map((r) => [r.no, r.was]), [[2, 3], [3, 4]]);
    const second = tableFromNotSaved(first, [{ no: 3, status: "refused" }]);
    assert.deepEqual(second.rows.map((r) => [r.no, r.was]), [[2, 4]], "was stays the number in the first file, not 3");
  });

  await test("import: rows from a query match only the Id column, and what was matched is kept for 'Use all matched columns'", () => {
    const m = matchColumns(["Id", "Account Name", "Phone", "Owner.Name"], FIELDS, "account id");
    const r = idOnlyMapping(m);
    assert.equal(r.mapping.idCol, 0);
    assert.deepEqual(r.mapping.fieldOf, ["", "", "", ""]);
    assert.deepEqual(r.held, ["", "Name", "Phone", ""]);
    assert.match(r.mapping.notes[1], /read from your org earlier/);
    assert.equal(r.mapping.kinds[1], "held");
    assert.equal(r.mapping.kinds[3], "dotted");
  });

  await test("import: one value for every row is checked like a cell, applied to every row, refused when the field has a column, and may empty", () => {
    const fixed = [{ field: "Rating", text: "Hot", empty: false }, { field: "Region__c", text: "", empty: true }, { field: "Renewal__c", text: "2026-09-12", empty: false }];
    const c = checkFixed(fixed, BY, { zone: "UTC" });
    assert.deepEqual(c.problems, []);
    assert.deepEqual(c.values, { Rating: "H", Region__c: null, Renewal__c: "2026-09-12" });
    assert.deepEqual(c.lines.map((l) => l.shown), ["H", "(emptied)", "2026-09-12"]);
    const t = tableOf([["Id", "Account Name"], [A(1), "One"], [A(2), "Two"]]), { ctx } = ctxFor(t, t.header);
    const checked = checkRows(t, { ...ctx, fixed: c });
    assert.deepEqual(checked.map((r) => r.status), ["ready", "ready"]);
    assert.deepEqual(checked[1].values, { Name: "Two", Rating: "H", Region__c: null, Renewal__c: "2026-09-12" });
    const bad = (x) => checkFixed([x], BY, { zone: "UTC" }).problems.join(" ");
    assert.match(bad({ field: "Rating", text: "Lukewarm", empty: false }), /not one of the active values/);
    assert.match(bad({ field: "Partner__c", text: "", empty: true }), /checkbox cannot be emptied/);
    assert.match(bad({ field: "Name", text: "", empty: true }), /cannot be emptied/);
    assert.match(bad({ field: "Name", text: "  ", empty: false }), /type the value, or choose "Make empty"/);
    assert.match(bad({ field: "Renewal__c", text: "12/9/2026", empty: false }), /YYYY-MM-DD/);
    assert.match(bad({ field: "AnnualRevenue", text: "1.234,5", empty: false }), /digits with a dot/);
    assert.match(bad({ field: "Locked__c", text: "x", empty: false }), /cannot be changed/);
    const mp = matchColumns(["Id", "Account Rating"], FIELDS, "account id");
    assert.match(mappingProblems(mp, ["Id", "Account Rating"], BY, [{ field: "Rating" }]).join(" "), /Account Rating is set to one value for every row and is also matched to the column "Account Rating"/);
    assert.deepEqual(mappingProblems(matchColumns(["Id"], FIELDS, "account id"), ["Id"], BY, [{ field: "Rating" }]), [], "a value for every row is enough, no column is needed");
    assert.ok(needsZone(t, ctx.mapping, BY, [{ field: "Call__c", text: "2026-09-12 10:00", empty: false }]));
    const lines = checkFixed([{ field: "Rating", text: "Hot", empty: false }], BY).lines;
    const csv = resultsCsv(t, [{ no: 2, status: "saved", reason: "ok", says: "" }, { no: 3, status: "saved", reason: "ok", says: "" }], lines);
    assert.match(csv.split("\n")[0], /Set for every row: Account Rating \(Rating\)/);
    assert.match(csv.split("\n")[1].trim(), /,H$/);
  });

  await test("import: line breaks: long text is sent with \\r\\n, the length counts the sent text, and a text that differs only in the kind of line break is unchanged", () => {
    assert.equal(sentLongText("a\nb\r\nc\rd\n"), "a\r\nb\r\nc\r\nd");
    assert.equal(convertCell(NOTE, "one\ntwo").value, "one\r\ntwo");
    assert.equal(convertCell(NOTE, "12345678901234\n12345678901234").ok, true, "29 typed, 30 sent: fits");
    const over = convertCell(NOTE, "123456789012345\n12345678901234"); // 30 typed, 31 sent
    assert.equal(over.ok, false);
    assert.match(over.why, /31 characters as sent \(each line break counts as two\)/);
    assert.ok(sameValue("textarea", "a\nb", "a\r\nb"));
    assert.ok(sameValue("textarea", "a\r\nb", convertCell(NOTE, "a\nb").value));
  });

  await test("import: a text that is not a number or a date says so, with an example, instead of 'not said which sign'", () => {
    for (const t of ["abc", "15%", "$5", ""]) { const r = convertNumber(t, ""); assert.equal(r.ok, false); assert.match(r.why, /is not a plain number.*1234\.5/, t); assert.doesNotMatch(r.why, /not said/); }
    assert.match(convertNumber("1.234,5", "").why, /is a number, but it is not said which sign/, "a real loose number still asks");
    assert.match(convertDate("99/99/2026", "").why, /is not a date\. Write it YYYY-MM-DD/);
    assert.match(convertDate("12/9/2026", "").why, /is a date, but it is not said how dates are written/);
  });

  await test("import: the samples for a date and time column show the date and time of the cell, not the converted moment", () => {
    const t = tableOf([["Id", "Last Call"], [A(1), "12/9/2026 23:00"], [A(2), "13/9/2026 9:05"]]);
    const mapping = matchColumns(t.header, FIELDS, "account id");
    const q = questionsFor(t, mapping, BY, { dates: {}, numbers: {} })[0];
    assert.equal(q.options.find((o) => o.id === "mdy").sample, "12/9/2026 23:00 would be 2026-12-09 23:00");
    assert.equal(q.options.find((o) => o.id === "dmy").sample, "12/9/2026 23:00 would be 2026-09-12 23:00");
    const done = questionsFor(t, mapping, BY, { dates: { 1: "dmy" }, numbers: {} })[0];
    assert.deepEqual(done.examples, ["12/9/2026 23:00 becomes 2026-09-12 23:00", "13/9/2026 9:05 becomes 2026-09-13 09:05"]);
    const odd = questionsFor(tableOf([["Id", "Last Call"], [A(1), "13/9/2026 9:05"]]), mapping, BY, { dates: {}, numbers: {} })[0];
    assert.match(odd.options.find((o) => o.id === "mdy").sample, /would not work/);
  });

  await test("import: encrypted text is refused, rich text is allowed with a note", () => {
    const d = { fields: [{ name: "Id", label: "ID", type: "id" }, { name: "Vault__c", label: "Vault", type: "encryptedstring", updateable: true, length: 40 },
      { name: "Doc__c", label: "Doc", type: "textarea", updateable: true, length: 500, htmlFormatted: true }, { name: "Doc2__c", label: "Doc2", type: "textarea", updateable: true, extraTypeInfo: "richtextarea" }, { name: "Plain__c", label: "Plain", type: "textarea", updateable: true }] };
    const f = new Map(listFields(d).map((x) => [x.name, x]));
    assert.equal(f.get("Vault__c").changeable, false);
    assert.match(f.get("Vault__c").why, /encrypted text.*masked.*destroy/);
    assert.deepEqual(["Doc__c", "Doc2__c", "Plain__c"].map((n) => [f.get(n).changeable, f.get(n).rich]), [[true, true], [true, true], [true, false]]);
    assert.ok(/RICH_NOTE/.test(read("tools/import-records/import-records.js")) && /saved as HTML/.test(read("tools/import-records/import-records-logic.js")));
  });

  await test("import: what is in the box must not silently differ from what is saved (the page blocks the preview, and closes an open one)", () => {
    const page = read("tools/import-records/import-records.js");
    assert.ok(/const boxDiffers = \(\) => S\.boxText !== null && \$\("#paste"\)\.value !== S\.boxText/.test(page));
    assert.ok(/&& !boxDiff;/.test(page) && /S\.phase !== "setup" \|\| boxDiffers\(\)\) return;/.test(page), "the button is off, and runPreview refuses too");
    assert.ok(/\$\("#paste"\)\.addEventListener\("input"[\s\S]*?closePreview\(/.test(page));
    assert.ok(/box: "rows", idOnly: true/.test(page) && /keep: true, box: "rows"/.test(page), "a query and a take-back both put their rows into the box");
    for (const [name, re] of [["adding a value", /function addFixed[\s\S]*?invalidate\(\)/], ["removing a value", /Remove the value for[\s\S]*?invalidate\(\)/], ["use all matched columns", /function useAllMatched[\s\S]*?invalidate\(\)/]]) assert.ok(re.test(page), name);
  });

  // ---------- numbers, dates and times: what is refused, and what a careful person would not expect ----------
  await test("import: numbers in every combination of sign, group sign, decimals and leading zeros, for both ways of writing", () => {
    const SP = [" ", " ", " "];
    for (const format of ["dot", "comma"]) {
      const dec = format === "dot" ? "." : ",", other = format === "dot" ? "," : ".";
      const groups = [other, ...SP, "'"];
      const ints = [["0", "0", "0"], ["7", "7", "7"], ["12", "12", "12"], ["123", "123", "123"], ["000", "0", "000"], ["007", "7", "007"], ["0123", "123", "0123"]];
      const grouped = [["1G234", "1234"], ["12G345", "12345"], ["123G456", "123456"], ["1G234G567", "1234567"], ["999G999G999", "999999999"]];
      for (const sign of ["", "+", "-"]) for (const frac of ["", "5", "123", "50", "000"]) {
        const tail = frac ? dec + frac : "", valueTail = frac ? "." + frac : "";
        for (const [text, value] of ints) { const r = convertNumber(sign + text + tail, format); assert.ok(r.ok, `${format} ${sign}${text}${tail}`); assert.equal(r.value, (sign === "-" ? "-" : "") + value + valueTail); }
        for (const g of groups) for (const [shape, value] of grouped) {
          const text = sign + shape.replace(/G/g, g) + tail, r = convertNumber(text, format);
          assert.ok(r.ok, `${format} ${JSON.stringify(text)}`); assert.equal(r.value, (sign === "-" ? "-" : "") + value + valueTail, text);
        }
        // a thousands group never follows a leading zero: it is not certain what the sign means, so nothing is written
        for (const g of groups) for (const lead of ["0", "00", "012", "0123"]) for (const grp of ["123", "345"]) {
          const text = sign + lead + g + grp + tail, r = convertNumber(text, format);
          assert.equal(r.ok, false, `${format} ${JSON.stringify(text)} must be refused`);
          if (g === other && !frac) assert.match(r.why, /is not certain: a thousands group cannot come after a zero/, text);
        }
        // the same sign through the whole group, groups of exactly three, the decimal sign is never a group sign
        for (const g1 of groups) for (const g2 of groups) if (g1 !== g2) assert.equal(convertNumber(sign + "1" + g1 + "234" + g2 + "567" + tail, format).ok, false, `${format} mixed ${JSON.stringify(g1 + g2)}`);
        for (const g of groups) for (const bad of ["1G23", "1G2345", "1234G567", "12G34G567", "1GG234", ...(/\s/.test(g) ? [] : ["G234", "1G234G"])]) assert.equal(convertNumber(sign + bad.replace(/G/g, g) + tail, format).ok, false, `${format} ${bad} with ${JSON.stringify(g)}`);
        assert.equal(convertNumber(sign + "1" + dec + "234" + dec + "567" + tail, format).ok, false, "the decimal sign twice");
        assert.equal(convertNumber(sign + "1" + dec + "234" + other + "5", format).ok, false);
      }
      for (const bad of ["", "+", "-", "--5", "+-5", "5-", "(5)", "−5", "１２", "1e3", "1E3", ".5", "5.", ",5", "5,", "1_234", "1;234", "1/2", "5%", "$5", "5 %", "1 234 5", "0x10", "NaN", "Infinity", "1\t234", "1  234"]) {
        const r = convertNumber(bad, format);
        assert.equal(r.ok, false, `${format} ${JSON.stringify(bad)}`); assert.ok(r.why.length > 20, bad);
      }
    }
    assert.match(convertNumber("0.123", "comma").why, /not certain.*cannot come after a zero.*0,123/);
    assert.match(convertNumber("0,123", "dot").why, /not certain.*cannot come after a zero.*0\.123/);
    assert.match(convertNumber("1.234 567", "comma").why, /more than one sign to group the thousands/);
    assert.equal(convertNumber("0,123", "comma").value, "0.123"); assert.equal(convertNumber("0.123", "dot").value, "0.123");
    // a plain number with a leading zero and a dot asks no question: nothing in it can be a thousands group
    assert.equal(looksLikeLooseNumber("0.123"), false); assert.equal(looksLikeLooseNumber("-0.123"), false); assert.equal(looksLikeLooseNumber("1.234"), true);
    assert.equal(convertNumber("0.123", "").value, "0.123");
  });

  await test("import: dates, times and dates with times in every way of writing: only a real, whole, certain value is accepted", () => {
    const date = [
      ["12/9/2026", "mdy", "2026-12-09"], ["12/9/2026", "dmy", "2026-09-12"], ["12.9.2026", "dot", "2026-09-12"], ["12-9-2026", "mdy", "2026-12-09"], ["01/02/2026", "dmy", "2026-02-01"], ["1/2/2026", "mdy", "2026-01-02"],
      ["29/2/2028", "dmy", "2028-02-29"], ["29/2/2027", "dmy", null], ["2/30/2026", "mdy", null], ["13/9/2026", "mdy", null], ["0/9/2026", "mdy", null], ["12/0/2026", "mdy", null], ["31/4/2026", "dmy", null],
      ["12/9/26", "mdy", null], ["12/9/02026", "mdy", null], ["2026/9/12", "mdy", null], ["12/9-2026", "mdy", null], ["12 / 9 / 2026", "mdy", null], ["12.9.2026", "mdy", null], ["12/9/2026", "dot", null], ["12/9/2026", "", null],
      ["1/1/1699", "dmy", null], ["1/1/4001", "dmy", null], ["2026-12-09", "", "2026-12-09"], ["2026-12-09", "dot", "2026-12-09"], ["2026-13-09", "", null], ["2026-1-9", "mdy", null], ["20261209", "mdy", null], ["12/9/2026 14:30", "mdy", null], ["Dec 9, 2026", "mdy", null],
    ];
    for (const [text, format, want] of date) { const r = convertDate(text, format); assert.equal(r.ok, want !== null, `${text} ${format}`); if (want) assert.equal(r.value, want, `${text} ${format}`); else assert.ok(r.why.length > 15); }
    const time = [["14:30", "14:30:00"], ["2:30 PM", "14:30:00"], ["2:30pm", "14:30:00"], ["12:00 AM", "00:00:00"], ["12:00 PM", "12:00:00"], ["14:30:15", "14:30:15"], ["14:30:15.000", "14:30:15"], ["0:30 AM", null], ["13:00 PM", null], ["24:00", null],
      ["09:60", null], ["9:5", null], ["14:30:60", null], ["14:30:15.5", null], ["14:30:15.000001", null], ["14:30Z", null], ["14:30 +02:00", null], ["1430", null], ["2:30 P.M.", null], ["", null], ["14", null]];
    for (const [text, want] of time) { const r = convertTime(text); assert.equal(r.ok, want !== null, text); if (want) assert.equal(r.value, want, text); }
    assert.match(convertTime("14:30:15.5").why, /fraction of a second/);
    const dt = [["2026-09-12 14:30", "", "2026-09-12T14:30:00Z"], ["2026-09-12T14:30:00Z", "", "2026-09-12T14:30:00Z"], ["2026-09-12T14:30:00+0100", "", "2026-09-12T13:30:00Z"], ["2026-09-12 14:30 +01:00", "", "2026-09-12T13:30:00Z"], ["2026-09-12 14:30 Z", "", "2026-09-12T14:30:00Z"],
      ["2026-09-12T14:30:00.000Z", "", "2026-09-12T14:30:00Z"], ["12/9/2026 14:30", "mdy", "2026-12-09T14:30:00Z"], ["12/9/2026 2:30 PM", "dmy", "2026-09-12T14:30:00Z"], ["2026-09-12T14:30:00+14:00", "", "2026-09-12T00:30:00Z"],
      ["2026-09-12T14:30:00+14:01", "", null], ["2026-09-12T14:30:00+05:99", "", null], ["2026-09-12T14:30:00-15:00", "", null], ["2026-09-12T14:30:00.500Z", "", null], ["2026-09-12 14:30:15.000001", "", null], ["2026-09-12", "", null], ["14:30", "", null],
      ["12/9/2026 14:30", "", null], ["12/9/2026 14:30", "dot", null], ["2026-09-12 24:00", "", null], ["2026-09-12 14:30 PM", "", null], ["2026-02-30 14:30", "", null], ["2026-09-12 14:30 +1", "", null], ["2026-09-12 14:30 UTC", "", null]];
    for (const [text, format, want] of dt) { const r = convertDateTime(text, format, "UTC"); assert.equal(r.ok, want !== null, `${text} ${format}`); if (want) assert.equal(r.value, want, `${text} ${format}`); }
  });

  // ---------- the apostrophe of a downloaded file ----------
  await test("import: the ' that a download puts before = + - @ is taken away when the file is read again, counted, and listed; the not-saved file reads back as exactly the first cells", () => {
    const rows = [["Id", "Phone", "Account Description"], [A(1), "+1 555 0001", "=1+1"], [A(2), "-5 degrees", "@home"], [A(3), "-5", "plain"], [A(4), "'quoted", "'abc"], [A(5), "''=double", "x"]];
    const t = tableOf(rows);
    const outs = t.rows.map((r) => ({ no: r.no, status: "refused", reason: "x", says: "", id: r.cells[0] }));
    const csv = notSavedCsv(t, outs);
    assert.ok(csv.includes("'+1 555 0001") && csv.includes("'=1+1") && csv.includes("'@home"));
    const back = readTable(csv);
    assert.ok(back.ok, back.error);
    assert.deepEqual(back.table.rows.map((r) => r.cells), t.rows.map((r) => r.cells), "exactly the first cells");
    assert.equal(back.table.apostrophes, 4, "+1 555 0001, =1+1, -5 degrees, @home"); // "-5" is a plain number and was never guarded; "'quoted" and "'abc" do not stand before a sign
    assert.equal(t.apostrophes, 0, "a ' that does not stand directly before a sign is the person's own text and stays");
    assert.equal(readTable(tsv([["Id"], [A(1)]])).table.apostrophes, 0);
    assert.equal(tableFromNotSaved(back.table, outs).apostrophes, 0, "rows taken back do not say it again");
    assert.equal(readTable("Id,Phone\r\n" + A(1) + ",\"'+1\"\r\n").table.rows[0].cells[1], "+1", "also when the cell is quoted");
    // the row's cells that were changed are listed among the values written differently, when the column is used
    const checked = check([["Id", "Phone"], [A(1), "'+1 555 0001"], [A(2), "plain"]]);
    assert.deepEqual(checked[0].notes, ["Phone: '+1 555 0001 -> +1 555 0001"]); assert.deepEqual(checked[0].values, { Phone: "+1 555 0001" }); assert.deepEqual(checked[1].notes, []);
    // the sentence under the results no longer tells the person to take it off, and the page says what it did
    const page = read("tools/import-records/import-records.js");
    assert.ok(!/take it off when you correct/.test(page) && /this page takes that ' away by itself/.test(page));
    assert.ok(/started with ' before a sign; that is how downloaded files protect a spreadsheet, so it was taken away/.test(page));
    assert.ok(/take it off when you correct/.test(read("README.md")) === false);
  });

  // ---------- leaving, focus, the preview sentence, the delays ----------
  await test("import: rows still to correct warn on leaving and on starting over until a file was downloaded or the rows were taken back; a save with nothing left does not", () => {
    const page = read("tools/import-records/import-records.js");
    assert.ok(/S\.leftBehind = S\.outcomes\.some\(\(o\) => NOT_SAVED\.has\(o\.status\)\)/.test(page), "set when the save ends with rows that were not saved (unchanged and empty rows do not count)");
    assert.ok(/S\.phase !== "saved" \|\| S\.leftBehind/.test(page.match(/addEventListener\("beforeunload"[^\n]*/)[0]));
    assert.ok(/function startOver\(\) \{\s*if \(!confirmKeepIds\("Starting over"\)\) return;\s*if \(S\.leftBehind && !confirm\(/.test(page));
    assert.ok(/resultsCsv\(S\.table[^\n]*S\.leftBehind = false/.test(page) && /notSavedCsv\(S\.table[^\n]*S\.leftBehind = false/.test(page), "either file counts");
    assert.ok(/function takeBack[\s\S]*?S\.leftBehind = false/.test(page));
    const readme = read("README.md");
    assert.match(readme, /Leaving\.[^\n]*not saved[^\n]*download/);
  });
  await test("import: the focus never falls to the page body, and is never taken from something the person is using", () => {
    const page = read("tools/import-records/import-records.js");
    assert.ok(/function settle\(targets, own = \[\]\) \{\s*const a = document\.activeElement;\s*if \(!focusLost\(\) && !own\.some/.test(page), "only when lost, or inside what the action owns");
    assert.ok(/function focusLost\(\)[\s\S]*?:disabled[\s\S]*?\[hidden\]/.test(page));
    for (const [name, re] of [["take back", /function takeBack[\s\S]*?settle\(\["#map-0"/], ["start over", /function startOver[\s\S]*?settle\(\["#paste"/], ["use all matched", /function useAllMatched[\s\S]*?settle\(/], ["add a value", /function addFixed[\s\S]*?settle\(\["#fixedField"\]/],
      ["remove a value", /Remove the value for[\s\S]*?settle\(\["#fixedField"\]/], ["a failed check", /The records could not be looked up[\s\S]*?settle\(\["#check"/], ["a check", /settle\(\["#checkSummary"\], \["#check"\]\)/], ["a closed preview", /function closePreview[\s\S]*?settle\(\["#preview"/], ["a preview", /settle\(\["#preview"\]\);\s*\}/]]) assert.ok(re.test(page), name);
    assert.ok(!/\$\("#checkSummary"\)\.focus\(\)|\$\("#resultsHead"\)\.focus\(\)|\$\("#paste"\)\.focus\(\)/.test(page), "no unconditional focus is left");
  });
  await test("import: the sentence about a closed preview stays until the next preview, check or save", () => {
    const page = read("tools/import-records/import-records.js");
    assert.ok(/if \(had \|\| note === ""\) \$\("#previewStatus"\)/.test(page), "closing when there was no preview does not erase it");
    assert.ok(/S\.checking = true; showError\(\$\("#checkError"\), ""\); \$\("#previewStatus"\)\.textContent = ""/.test(page) && /function onPress\(\) \{ S\.phase = "saving"; \$\("#previewStatus"\)\.textContent = ""/.test(page));
  });
  await test("import: step 3 says that spaces and line breaks at both ends of a cell are removed", () => {
    assert.match(read("tools/import-records/import-records.html"), /Spaces and line breaks at the start and end of a cell are removed, as Salesforce does\./);
    assert.match(read("README.md"), /Spaces and line breaks at the start and end of a cell are removed, as Salesforce does\./);
    assert.equal(convertCell(BY.get("Name"), "  Acme\n").value, "Acme");
  });
  await test("import: the demo's Use buttons are off while a save runs, the preview lists the file's row for each record, and narrow screens stack the tables", () => {
    const page = read("tools/import-records/import-records.js"), css = read("tools/import-records/import-records.css"), html = read("tools/import-records/import-records.html");
    assert.ok(/function lock\(on\) \{[^\n]*#demoHints button[^\n]*disabled = on/.test(page) && /async function useDemo\(kind\) \{\s*if \(S\.phase !== "setup"\) return;/.test(page));
    assert.ok(/id="previewRows"/.test(html) && /Row in your file, record, Id/.test(page) && /PREVIEW_LIST = 100/.test(page) && /sent\.slice\(0, PREVIEW_LIST\)/.test(page));
    for (const id of ["resultsTable", "problems", "previewRowsTable"]) assert.match(html, new RegExp(`class="tablewrap stack"[^>]*><table id="${id}"`));
    assert.ok(/@media \(max-width: 480px\) \{[\s\S]*\.tablewrap\.stack td::before \{ content: attr\(data-label\)/.test(css));
    for (const h of ["Row", "Record Id", "Result", "Why", "Salesforce says"]) assert.ok(page.includes(`"data-label": "${h}"`), h);
  });
  await test("import: first screen wording (#253): demo fold with two groups, shared org line, step count, switch note, button names, footer", () => {
    const html = read("tools/import-records/import-records.html"), page = read("tools/import-records/import-records.js"), css = read("tools/import-records/import-records.css");
    // the demo panel is the shared closed fold, under step 1's heading, with the rows in two groups
    assert.match(html, /<details class="demo-try" id="demoHints" hidden>/);
    assert.ok(!/<details class="demo-try"[^>]*\bopen\b/.test(html), "the fold is closed");
    assert.ok(html.indexOf('id="demoHints"') > html.indexOf("1. Choose what to do") && html.indexOf('id="demoHints"') < html.indexOf('id="modeChoice"'));
    assert.match(html, /<h3 class="demo-group">Update<\/h3>[\s\S]*id="demoHintListUpdate"[\s\S]*<h3 class="demo-group">Create<\/h3>[\s\S]*id="demoHintListCreate"/);
    assert.match(page, /Things to try in this demo \(\$\{DEMO_HINTS\.length\}\)/);
    assert.ok(/replace\(\/\^CREATE: \/, "Create: "\)/.test(page));
    assert.ok(/class: "mini demo-use"/.test(page) && /button\.mini\.demo-use/.test(css), "the demo buttons look like links");
    assert.ok(!/&amp;changes=1|&amp;prod=1|&amp;slow|&amp;fast|address flags/.test(html));
    // the org line is the shared one
    assert.match(page, /import \{ showOrg, showDemoOrg, orgKind \} from "\.\.\/\.\.\/shared\/org-line\.js"/);
    assert.ok(/else \{ const k = orgKind\(org\); \$\("#org"\)\.append\(" ", el\("span", \{ class: `badge \$\{k\.cls\}`, text: k\.label \}\)\); \}/.test(page), "demo adds the kind badge after the demo line");
    assert.ok(!/^function showOrg\(/m.test(page) && /showDemoOrg\(\$\("#org"\)\)/.test(page) && /showOrg\(\$\("#org"\), \{ org, host/.test(page));
    // sticky header: the class on the page, the rule only in pack.css
    assert.match(html, /<header class="top sticky">/);
    assert.ok(!/header\.top\.sticky/.test(css) && /header\.top\.sticky/.test(read("shared/pack.css")));
    // step 1 wording
    assert.match(html, /<h2 class="step">1\. Choose what to do /);
    assert.match(html, /<legend class="plain">Action<\/legend>/);
    assert.match(html, /Update existing records \(usual\): each row has the record's Id/);
    assert.match(html, /Create new records: each row becomes a new record</);
    assert.ok(!/What do you want to do/.test(html) && !/Every row must hold the Id/.test(page));
    assert.match(html, /Works for accounts, contacts, cases, opportunities and your own objects\. Not for users, profiles, permissions, groups or sharing\./);
    assert.match(html, /for="objectInput">Object<\/label>/); assert.match(html, /placeholder="For example Account"/);
    assert.match(html, /id="objectGo">Continue<\/button>/); assert.ok(!/Use this kind of record/.test(html + page));
    // step count on every step
    for (const [n, t] of [[1, "1. Choose what to do"], [2, "2. Your rows"], [3, "3. Which column goes where?"], [4, "4. Check the rows"], [5, "5. Preview and save"], [6, "6. What happened to each row"]]) assert.ok(html.includes(`${t} <span class="stepof">Step ${n} of 6</span>`), t);
    // switch note: calm, with an Open Settings link
    assert.match(html, /<p class="note-soft switch-note"/);
    assert.ok(page.includes('Saving is turned off. Turn on \\"Allow changes to Salesforce\\" in Settings to preview and save. You can still load and check rows.') && /text: "Open Settings"/.test(page));
    assert.ok(!/import \{[^}]*\bOFF_TEXT/.test(page));
    // download buttons
    for (const t of [">Download CSV</button>", ">Download CSV: rows with problems</button>", ">Download CSV: rows not saved</button>", ">Download CSV: new Ids so far</button>"]) assert.ok(html.includes(t), t);
    assert.ok(page.includes("Download CSV: rows not created") && !/\(\.csv\)/.test(html + page));
    // footer and the safety promise next to the save step
    assert.match(html, /<p class="footer">Read-only unless you turn on changes in Settings\.<\/p>/);
    assert.ok(html.indexOf("never deletes records and never sends anything twice by itself") > html.indexOf('id="stepSave"') && html.indexOf("never deletes records and never sends anything twice by itself") < html.indexOf('id="stepResults"'));
  });
  await test("import: the demo can be slowed down for reads and for the save, and says so", async () => {
    const t0 = Date.now(), api = demoApi({ slow: 60, fast: true, origin: "http://x.test" });
    await api.get("/sobjects/");
    assert.ok(Date.now() - t0 >= 55, "a read waits");
    // Count timers instead of reading the clock: a loaded machine can be slow, but only a demo that really waits sets a timer.
    const realSetTimeout = globalThis.setTimeout, waits = [];
    globalThis.setTimeout = (fn, ms, ...rest) => { if (ms > 0) waits.push(ms); return realSetTimeout(fn, ms, ...rest); };
    try {
      const quick = demoApi({ fast: true, origin: "http://x.test" });
      await quick.get("/sobjects/");
    } finally { globalThis.setTimeout = realSetTimeout; }
    assert.deepEqual(waits, [], "a fast read sets no timer");
    const demo = read("tools/import-records/import-records-demo.js"), html = read("tools/import-records/import-records.html"), page = read("tools/import-records/import-records.js");
    assert.ok(/slowsave > 0\) await new Promise\(\(r\) => setTimeout\(r, slowsave\)\)/.test(demo) && /slow=1500/.test(demo) && /slowsave=2500/.test(demo));
    assert.ok(!/slow=1500|slowsave=2500|changes=1|prod=1|fast=1/.test(html), "the page no longer shows the address flags");
    assert.ok(/params\.get\("slow"\)/.test(page) && /params\.get\("slowsave"\)/.test(page));
  });

  // ---------- short rows, time zone in the preview, preview while checking ----------
  await test("import: a row with fewer cells than the header keeps which cells are missing; a missing cell never changes its field", () => {
    const text = ["Id\tName\tPhone", `${A(1)}\tX`, `${A(2)}\tY\t`, `${A(3)}`, ""].join("\n");
    const r = readTable(text);
    assert.ok(r.ok);
    assert.deepEqual(r.table.shortRows, [2, 4], "the row with an empty cell that is there is not short");
    assert.equal(r.table.rows[0].short, 2);
    assert.equal(r.table.rows[1].short, undefined);
    assert.ok(/^2 rows end before the last column \(rows 2, 4\)/.test(shortRowsText(r.table)) && /may be normal/.test(shortRowsText(r.table)) && !/error|wrong/i.test(shortRowsText(r.table)));
    const t = r.table, mk = (blanks) => { const { ctx } = ctxFor(t, t.header, { choices: { blanks } }); return checkRows(t, ctx); };
    const keep = mk("leave");
    assert.equal(keep[0].status, "ready");
    assert.ok(keep[0].notes.some((n) => /ends after "Name", so there is no cell for "Phone"/.test(n)) && !("Phone" in keep[0].values));
    assert.ok(!("Phone" in keep[1].values), "a cell that is there and blank also leaves the field alone");
    const wipe = mk("empty");
    assert.equal(wipe[0].status, "problem");
    assert.ok(/The row ends after "Name", so there is no cell for "Phone"; add the empty cells or leave the row out/.test(wipe[0].problems.join(" ")));
    assert.equal(wipe[1].values.Phone, null, "a blank cell that is there empties the field");
    const two = readTable(["Id\tName\tPhone\tPartner", `${A(5)}\tX`].join("\n")).table, many = checkRows(two, ctxFor(two, two.header, { choices: { blanks: "empty" } }).ctx)[0];
    assert.equal(many.problems.length, 1, "said once for the row");
    assert.ok(/no cell for "Phone" and "Partner"; add the empty cells or leave the row out\./.test(many.problems[0]));
    const noId = readTable(["Name\tId", "X"].join("\n")).table;
    assert.ok(checkRows(noId, ctxFor(noId, noId.header).ctx)[0].problems.includes("The record Id is empty."));
  });
  await test("import: short rows stay short in the box after a take-back and in the downloads", () => {
    const t = readTable(["Id\tName\tPhone", `${A(1)}\tX`, `${A(2)}\tY\t1`].join("\n")).table;
    const outcomes = [{ no: 2, status: "refused" }, { no: 3, status: "refused" }];
    assert.equal(notSavedCsv(t, outcomes).split(/\r?\n/)[1], `${A(1)},X`, "no padding comma");
    assert.ok(resultsCsv(t, [{ no: 2, status: "saved", reason: "", says: "" }, { no: 3, status: "saved", reason: "", says: "" }]).split(/\r?\n/)[1].endsWith(`${A(1)},X`));
    const back = tableFromNotSaved(t, outcomes);
    assert.deepEqual(back.shortRows, [2]);
    const box = tableToText(back.header, back.rows.map((r) => ownCells(r, back.header.length)));
    assert.equal(box.split(/\r?\n/)[1], `${A(1)}\tX`);
    assert.deepEqual(readTable(box).table.shortRows, [2], "reading the box again gives the same short row");
    assert.equal(problemsCsv(t, [{ no: 2, status: "problem", problems: ["p"] }]).split(/\r?\n/)[1], `2,p.,${A(1)},X`);
  });
  await test("import: a stored date and time is shown in the chosen time zone with the zone's short name; the old value form with +0000 too", () => {
    assert.equal(showInZone("2026-12-09T23:00:00.000Z", "UTC"), "2026-12-09 23:00:00 UTC");
    assert.match(showInZone("2026-07-09T23:00:00.000+0000", "Europe/Berlin"), /^2026-07-10 01:00:00 (GMT\+2|CEST)$/);
    assert.match(showInZone("2026-12-09T23:00:00Z", "America/New_York"), /^2026-12-09 18:00:00 EST$/);
    assert.equal(showInZone("not a date", "UTC"), "");
    const page = read("tools/import-records/import-records.js");
    assert.ok(/f\.type === "datetime"\) return showInZone\(raw, S\.choices\.zone\)/.test(page), "describeValue uses the chosen zone");
    assert.ok(/const canPreview = !saving && !S\.checking/.test(page), "Preview stays disabled while the rows are checked again");
    assert.ok(/renderResults\(\); settle\(\["#resultsShowMore"/.test(page) && /renderCheck\(\); settle\(\["#problemsShowMore"/.test(page), "the focus is kept when 'Show more' shows the last rows and its button goes away");
  });
  await test("import: a choice made before the list of kinds of record has arrived waits for it; a list that failed says so and can be read again", async () => {
    const g = createListGate();
    assert.equal(g.state, "loading");
    let release;
    const first = g.load(() => new Promise((_, rej) => { release = rej; }));
    assert.equal(g.load(() => assert.fail("never read twice at once")), first);
    const waiting = g.wait();
    await Promise.resolve();
    release(new Error("no connection"));
    assert.equal(await waiting, false);
    assert.equal(g.state, "failed");
    assert.equal(g.error, "no connection");
    const again = g.load(async () => {});
    assert.equal(g.state, "loading", "a new try is under way at once");
    assert.equal(await again, true);
    assert.equal(g.state, "ready");
    assert.equal(await g.wait(), true);
    const page = read("tools/import-records/import-records.js");
    assert.ok(/listGate\.state !== "ready"[\s\S]*Reading the kinds of record in your org\.\.\.[\s\S]*await listGate\.wait\(\)[\s\S]*my !== objSeq[\s\S]*Press Continue to try again[\s\S]*resolveObject\(text/.test(page), "useObject waits for the list before it looks for the name");
  });
}

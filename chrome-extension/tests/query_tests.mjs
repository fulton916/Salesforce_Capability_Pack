// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Run a query (SOQL)". Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { toCsv } from "../shared/csv.js";
import { SalesforceError } from "../shared/sfconn.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import {
  PAUSE_AT, MAX_ROWS, EXAMPLE_QUERY, starterQuery, tokenize, rowCol, offsetOf, checkQuery, selectItems, queryObject, flattenRecord, newResult, addRecords,
  addCountAnswer, columnsOf, childSummary, cellText, childLines, cellExport, exportRows, toTsv, recordLink, sortIndices, nextSort, filterIndices,
  columnWidths, progressText, statusLine, suggestionContext, filterSuggestions, fieldSuggestions, applySuggestion, nearMatches, markPosition,
  explainError, didYouMean, fixName, rememberQuery, historyLabel, shortRead, suggestionIsTyped,
  rowsText, isIncomplete, csvFileName, incompleteNote, historyRowsText, versionNote,
} from "../tools/query/query-logic.js";
import { createReader, queryPath, readObjects, readObjectFields, followPath, resolveChain } from "../tools/query/query-read.js";
import { demoApi, DEMO_HINTS, BIG_ROWS } from "../tools/query/query-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");

const refused = (q) => { const r = checkQuery(q); assert.equal(r.ok, false, `should be refused: ${JSON.stringify(q)}`); assert.ok(r.reason.length > 10); return r; };
const accepted = (q) => { const r = checkQuery(q); assert.equal(r.ok, true, `should be accepted: ${JSON.stringify(q)} (${r.reason})`); return r; };

/** A fake REST client over a list of records, paged like Salesforce: `pageSize` rows and then nextRecordsUrl. */
function fakeApi(records, { pageSize = 2000, totalSize = records.length, failAt = -1, hold } = {}) {
  const log = [];
  return {
    apiVersion: "67.0", log,
    async get(p) {
      if (p === "/services/data/") return [{ version: "66.0" }, { version: "67.0" }]; // the list of versions (not logged: it is not a query)
      log.push(p);
      if (hold) await hold(log.length);
      const call = log.length - 1;
      if (call === failAt) throw new SalesforceError("boom", { status: 500, errorCode: "UNKNOWN_EXCEPTION" });
      const m = /-(\d+)$/.exec(p);
      const off = m ? Number(m[1]) : 0;
      const end = Math.min(off + pageSize, records.length);
      return { totalSize, done: end >= records.length, records: records.slice(off, end), ...(end < records.length ? { nextRecordsUrl: `/services/data/v67.0/query/01gX-${end}` } : {}) };
    },
  };
}
const recs = (n) => Array.from({ length: n }, (_, i) => ({ attributes: { type: "Account" }, Id: `001${String(i).padStart(12, "0")}AAA`, Name: `Row ${i + 1}` }));

export async function run(test) {
  // ---------- the check before any request ----------
  await test("query check: plain SELECT queries pass, in many shapes", () => {
    for (const q of [
      "SELECT Id FROM Account",
      "select id, name from account where name = 'x' order by name desc limit 5",
      "SELECT Id, Owner.Name, (SELECT Id, LastName FROM Contacts) FROM Account WHERE CreatedDate = LAST_N_DAYS:30",
      "SELECT COUNT() FROM Contact",
      "SELECT StageName, COUNT(Id) cnt, SUM(Amount) FROM Opportunity GROUP BY StageName HAVING COUNT(Id) > 1",
      "SELECT FIELDS(ALL) FROM Account LIMIT 200",
      "SELECT Id FROM Account WHERE Id IN (SELECT AccountId FROM Contact)",
      "SELECT Id FROM Account\nWHERE Name = 'a'\n  AND Industry != null\nORDER BY Name ASC NULLS LAST\nLIMIT 10 OFFSET 5",
      "SELECT Id FROM Account WITH SECURITY_ENFORCED",
      "SELECT Id FROM Account ALL ROWS",
      "SELECT Id FROM Account USING SCOPE Mine",
      "  \n  SELECT Id FROM Account  \n",
      "SELECT Id FROM Account;",
      "SELECT Update__c, View__c, Tracking_Number__c, For__c FROM Account__c",
      "SELECT Id FROM Account WHERE Name = 'FOR VIEW'",
      "SELECT Id FROM Account WHERE Name = 'For View'",
      "SELECT Id FROM Account WHERE Name = 'a' OR Name = 'UPDATE TRACKING; DELETE FROM Account' LIMIT 1",
      "SELECT Id FROM Account WHERE Name = 'it\\'s FOR UPDATE'",
      "SELECT Id FROM Account WHERE Name = 'Zoë – 東京'",
    ]) accepted(q);
  });

  await test("query check: FOR VIEW, FOR REFERENCE, FOR UPDATE, UPDATE TRACKING and UPDATE VIEWSTAT are refused, in any spelling", () => {
    const base = "SELECT Id FROM Account";
    for (const tail of [
      "FOR VIEW", "for view", "For View", "FOR REFERENCE", "for reference", "FOR UPDATE", "for update",
      "UPDATE TRACKING", "update tracking", "UPDATE VIEWSTAT", "update viewstat", "FOR VIEW UPDATE TRACKING",
    ]) refused(`${base} ${tail}`);
    // line breaks, tabs and odd spacing between the words
    for (const gap of ["\n", "\r\n", "\t", "   ", " \n\t \n ", "\f"]) {
      refused(`${base} FOR${gap}VIEW`);
      refused(`${base} FOR${gap}REFERENCE`);
      refused(`${base} UPDATE${gap}TRACKING`);
      refused(`${base} UPDATE${gap}VIEWSTAT`);
      refused(`${base} FOR${gap}UPDATE`);
    }
    // comments between the words, and comments that hide a quote
    refused(`${base} FOR/**/VIEW`);
    refused(`${base} FOR /* a comment */ VIEW`);
    refused(`${base} FOR /* multi\nline */ REFERENCE`);
    refused(`${base} FOR -- note\n VIEW`);
    refused(`${base} FOR // note\n VIEW`);
    refused(`${base} /* ' */ FOR VIEW /* ' */`);
    refused(`${base} -- it's\nFOR VIEW`);
    refused(`${base} WHERE Name = 'x' /* ' */ FOR VIEW`);
    // after a string, including one with an escaped quote or an escaped backslash
    refused(`${base} WHERE Name = 'a' FOR VIEW`);
    refused(`${base} WHERE Name = 'it\\'s' FOR VIEW`);
    refused(`${base} WHERE Name = 'back\\\\' FOR VIEW`);
    refused(`${base} WHERE Name = '' FOR VIEW`);
    // a number or an operator right against the word
    refused(`${base} LIMIT 5FOR VIEW`);
    refused(`${base} LIMIT 5 FOR VIEW`);
    refused(`${base} WHERE Id=null FOR VIEW`);
    refused(`SELECT Id FROM Account WHERE Id IN (SELECT AccountId FROM Contact FOR VIEW)`);
    refused(`SELECT Id, (SELECT Id FROM Contacts FOR REFERENCE) FROM Account`);
    refused(`SELECT Id FROM Account;FOR VIEW`);
    // look-alike and control characters outside quotes
    refused(`${base} FOR VIEW`);
    refused(`${base} FOR​VIEW`);
    refused(`${base} FOR　VIEW`);
    refused(`${base} FOR\u000bVIEW`);
    refused(`${base} FОR VIEW`);
    refused(`${base} FOR\u0000VIEW`);
    refused(`${base}  FOR VIEW`);
    // a stray FOR of any kind
    refused(`${base} FOR`);
    refused(`${base} FOR SOMETHING`);
  });

  await test("query check: it says why in plain words and where", () => {
    assert.match(refused("SELECT Id FROM Account FOR VIEW").reason, /recently viewed/);
    assert.match(refused("SELECT Id FROM Account FOR REFERENCE").reason, /recently viewed/);
    assert.match(refused("SELECT Id FROM Account FOR UPDATE").reason, /locks/);
    assert.match(refused("SELECT Id FROM Account UPDATE TRACKING").reason, /recently viewed/);
    const r = refused("SELECT Id\nFROM Account\nFOR VIEW");
    assert.deepEqual([r.row, r.col, r.at], [3, 1, 23]);
    assert.equal(r.word, "FOR VIEW");
    assert.match(refused("DELETE FROM Account").reason, /only reads/);
    assert.match(refused("UPDATE Account SET Name = 'x'").reason, /cannot change/);
    assert.match(refused("FIND {abc} IN ALL FIELDS").reason, /SOSL/);
    assert.match(refused("").reason, /Type a query/);
    assert.match(refused("   \n ").reason, /Type a query/);
    assert.match(refused("/* nothing */").reason, /only comments/);
    assert.match(refused("SELECT Id FROM Account WHERE Name = 'abc").reason, /quote is not closed/);
    assert.match(refused("SELECT Id FROM Account /* open").reason, /comment is not closed/);
    assert.match(refused("SELECT Id FROM Account; SELECT Id FROM Contact").reason, /one query at a time/);
    assert.match(refused("SELECT Id FROM Account;;").reason, /one query at a time/);
    assert.match(refused("SELECT Id FROM Account WHERE Name = 'x'  ").reason, /character that is not allowed/);
    assert.equal(checkQuery(undefined).ok, false);
    assert.equal(checkQuery(null).ok, false);
    assert.equal(checkQuery(42).ok, false);
  });

  await test("query check: other words that change data are refused, but not inside quotes or longer names", () => {
    for (const w of ["DELETE", "INSERT", "UPSERT", "MERGE", "UNDELETE", "UPDATE", "delete", "Merge"]) refused(`SELECT Id FROM Account ${w} Id`);
    refused("SELECT Id FROM Account WHERE Name = 'a' DELETE");
    for (const q of ["SELECT Id FROM Account WHERE Name = 'DELETE'", "SELECT Delete__c, Insert_Date__c, Merged__c FROM Account", "SELECT Id FROM UpdateLog__c"]) accepted(q);
    for (const q of ["DELETE FROM Account", "INSERT INTO Account", "MERGE Account", "UPSERT x", "CREATE TABLE x", "EXEC", "(SELECT Id FROM Account)", "WITH x AS (SELECT 1) SELECT Id FROM Account", "; SELECT Id FROM Account", "'SELECT' Id", "1 SELECT"]) refused(q);
  });

  await test("query check: what is sent has the comments and the final semicolon blanked, with the same length and line breaks", () => {
    const q = "SELECT Id /* c */ FROM Account -- end\nWHERE Name = '/* not a comment */' // x\nLIMIT 5 ;";
    const r = accepted(q);
    assert.equal(r.soql.length, q.length);
    assert.equal(r.soql.split("\n").length, q.split("\n").length);
    assert.ok(!r.soql.includes("c */") && !r.soql.includes("end") && !r.soql.includes(";") && !r.soql.includes("// x"));
    assert.ok(r.soql.includes("'/* not a comment */'"));
    assert.equal(r.hadComments, true);
    assert.equal(accepted("SELECT Id FROM Account").hadComments, false);
    assert.equal(accepted("SELECT Id FROM Account").soql, "SELECT Id FROM Account");
    // a clause hidden by a comment trick is still seen, because the check works on the same tokens
    assert.deepEqual(tokenize(r.soql).filter((t) => t.type === "comment"), []);
  });

  await test("query check: a query that is too long to send is refused with a plain reason", () => {
    const long = `SELECT ${Array.from({ length: 1200 }, (_, i) => `Field_Number_${i}__c`).join(", ")} FROM Account`;
    assert.match(refused(long).reason, /too long/);
    accepted(`SELECT ${Array.from({ length: 50 }, (_, i) => `F${i}__c`).join(", ")} FROM Account`);
  });

  await test("tokenize, rowCol and offsetOf", () => {
    const toks = tokenize("SELECT a.b, 'x\\'y' /*c*/ -- d\n FROM 5X");
    assert.deepEqual(toks.map((t) => t.type), ["word", "word", "other", "word", "other", "string", "comment", "comment", "word", "number", "word"]);
    assert.equal(toks[5].text, "'x\\'y'");
    assert.equal(tokenize("'abc")[0].closed, false);
    assert.equal(tokenize("/* abc")[0].closed, false);
    assert.equal(tokenize("é")[0].type, "bad");
    assert.deepEqual(rowCol("ab\ncd", 4), { row: 2, col: 2 });
    assert.deepEqual(rowCol("ab", 0), { row: 1, col: 1 });
    assert.equal(offsetOf("ab\ncd", 2, 2), 4);
    assert.equal(offsetOf("ab\ncd", 3, 1), -1);
    assert.equal(offsetOf("ab\ncd", 1, 0), -1);
  });

  await test("select list: fields, related fields, aliases, aggregates, child lists, FIELDS and COUNT()", () => {
    assert.deepEqual(selectItems("SELECT Id, Owner.Name, Account.Owner.Manager.Name FROM Contact").map((i) => i.path), ["Id", "Owner.Name", "Account.Owner.Manager.Name"]);
    const agg = selectItems("SELECT StageName, COUNT(Id) cnt, SUM(Amount), MAX(Amount) mx, AVG(Amount) FROM Opportunity GROUP BY StageName");
    assert.deepEqual(agg.map((i) => [i.kind, i.alias || i.path || "", i.index ?? null]), [["field", "StageName", null], ["aggregate", "cnt", null], ["aggregate", "", 0], ["aggregate", "mx", null], ["aggregate", "", 1]]);
    const kids = selectItems("SELECT Id, (SELECT Id, Name FROM Contacts), (SELECT Id FROM Opportunities WHERE Amount > 1) FROM Account");
    assert.deepEqual(kids.map((i) => i.kind + ":" + (i.name || i.path)), ["field:Id", "child:Contacts", "child:Opportunities"]);
    assert.equal(selectItems("SELECT Id, FIELDS(ALL) FROM Account LIMIT 1")[1].kind, "wild");
    assert.equal(selectItems("SELECT TYPEOF What WHEN Account THEN Phone ELSE Name END FROM Event")[0].kind, "wild");
    assert.deepEqual(selectItems("SELECT COUNT() FROM Account"), [{ kind: "count" }]);
    assert.equal(selectItems("SELECT toLabel(Status), convertCurrency(Amount) FROM Case")[0].path, "Status");
    assert.equal(selectItems("SELECT Id FROM Account")[0].kind, "field");
    assert.deepEqual(selectItems("nonsense"), []);
    assert.equal(selectItems("SELECT Id /* x, y */ , Name FROM Account").length, 2);
    assert.equal(queryObject("SELECT Id, (SELECT Id FROM Contacts) FROM Account WHERE Id IN (SELECT AccountId FROM Case)"), "Account");
    assert.equal(queryObject("SELECT Id"), "");
  });

  // ---------- suggestions: the object and the cursor ----------
  await test("suggestions: the word after FROM asks for object names", () => {
    const t = "SELECT Id FROM Acc";
    const c = suggestionContext(t, t.length);
    assert.deepEqual([c.kind, c.partial, c.start, c.via], ["object", "Acc", 15, "object"]);
    assert.equal(suggestionContext("SELECT Id FROM ", 15).kind, "object");
    assert.equal(suggestionContext("SELECT Id FROM ", 15).partial, "");
    assert.equal(suggestionContext("select id from\n  ac", 19).kind, "object");
    assert.equal(suggestionContext("SELECT Id FROM Account", 22).kind, "object"); // cursor at the end of a finished name still offers names
  });

  await test("suggestions: fields for the object in the query, also when FROM comes after the cursor", () => {
    const t = "SELECT Id, Na FROM Account WHERE Name = 'x'";
    const c = suggestionContext(t, 13);
    assert.deepEqual([c.kind, c.partial, c.start, c.path], ["field", "Na", 11, []]);
    assert.deepEqual(c.chain, [{ name: "Account", via: "object" }]);
    const w = "SELECT Id FROM Account WHERE Ind";
    const cw = suggestionContext(w, w.length);
    assert.deepEqual([cw.kind, cw.partial, cw.chain[0].name], ["field", "Ind", "Account"]);
    const o = suggestionContext("SELECT Id FROM Account ORDER BY Cr", 34);
    assert.equal(o.kind, "field");
    assert.equal(suggestionContext("SELECT  FROM Account", 7).chain[0].name, "Account");
    assert.equal(suggestionContext("SELECT Na", 9).chain[0].name, ""); // no FROM yet: nothing to look up
  });

  await test("suggestions: a path through relationships, with the part after the last dot as the word", () => {
    const t = "SELECT Id, Owner.Na FROM Account";
    const c = suggestionContext(t, 19);
    assert.deepEqual([c.kind, c.partial, c.start, c.path], ["field", "Na", 17, ["Owner"]]);
    const d = suggestionContext("SELECT Account.Owner. FROM Contact", 21);
    assert.deepEqual([d.kind, d.partial, d.path], ["field", "", ["Account", "Owner"]]);
    assert.equal(suggestionContext("SELECT 1.5.x FROM Contact", 12).kind, "none");
    assert.equal(suggestionContext("SELECT Id FROM Account WHERE Name = Ow", 38).kind, "none"); // after a comparison sign
  });

  await test("suggestions: a subquery's FROM names a child list, and its fields are the child's", () => {
    const t = "SELECT Id, (SELECT Id, Na FROM Contacts) FROM Account";
    const f = suggestionContext(t, 25);
    assert.deepEqual([f.kind, f.partial], ["field", "Na"]);
    assert.deepEqual(f.chain, [{ name: "Account", via: "object" }, { name: "Contacts", via: "child" }]);
    const t2 = "SELECT Id, (SELECT Id FROM Co) FROM Account";
    const o = suggestionContext(t2, 29);
    assert.deepEqual([o.kind, o.via, o.partial], ["object", "child", "Co"]);
    assert.equal(o.chain[0].name, "Account");
    // after the outer FROM a subquery is a semi-join on a real object
    const t3 = "SELECT Id FROM Account WHERE Id IN (SELECT AccountId FROM Con)";
    const s = suggestionContext(t3, t3.length - 1);
    assert.deepEqual([s.kind, s.via], ["object", "object"]);
    const t4 = "SELECT Id FROM Account WHERE Id IN (SELECT Acc FROM Contact)";
    const s4 = suggestionContext(t4, 51);
    assert.deepEqual(s4.chain, [{ name: "Account", via: "object" }, { name: "Contact", via: "object" }]);
    // back in the outer query after the subquery closed
    const t5 = "SELECT Id, (SELECT Id FROM Contacts), Na FROM Account";
    assert.deepEqual(suggestionContext(t5, 39).chain, [{ name: "Account", via: "object" }]);
  });

  await test("suggestions: none in quotes, comments, after LIMIT, or for a bad cursor", () => {
    const t = "SELECT Id FROM Account WHERE Name = 'Ac";
    assert.equal(suggestionContext(t, t.length).kind, "none");
    assert.equal(suggestionContext("SELECT Id FROM Account WHERE Name = 'Ac' AND Na", 47).kind, "field");
    assert.equal(suggestionContext("SELECT Id /* Na */ FROM Account", 15).kind, "none");
    assert.equal(suggestionContext("SELECT Id -- Na\nFROM Account", 15).kind, "none");
    assert.equal(suggestionContext("SELECT Id FROM Account LIMIT 5", 30).kind, "none");
    assert.equal(suggestionContext("SELECT Id FROM Account WHERE Name LIKE 'a' AND Id IN (Na", 56).kind, "none");
    assert.equal(suggestionContext("SELECT Id", -1).kind, "none");
    assert.equal(suggestionContext("SELECT Id", 99).kind, "none");
    assert.equal(suggestionContext("SELECT Id", 1.5).kind, "none");
    assert.equal(suggestionContext("", 0).kind, "field");
  });

  await test("suggestions: ranking, related-record entries, FIELDS entries and accepting one", () => {
    const fields = [
      { name: "Name", label: "Account Name", type: "string" }, { name: "OwnerId", label: "Owner ID", type: "reference", relationshipName: "Owner", referenceTo: ["User"] },
      { name: "Industry", label: "Industry", type: "picklist" }, { name: "Description", label: "Name of the thing", type: "textarea" }, { name: "AnnualRevenue", label: "Annual Revenue", type: "currency" },
    ];
    const items = fieldSuggestions(fields, { withFieldsFunction: true });
    assert.ok(items.some((i) => i.name === "Owner" && i.insert === "Owner." && i.related));
    assert.ok(items.some((i) => i.name === "FIELDS(ALL)"));
    assert.equal(fieldSuggestions(fields).some((i) => i.name === "FIELDS(ALL)"), false);
    assert.deepEqual(filterSuggestions(items, "na").map((i) => i.name), ["Name", "Description"]);
    assert.deepEqual(filterSuggestions(items, "OWN").map((i) => i.name), ["Owner", "OwnerId"]);
    assert.equal(filterSuggestions(items, "").length, items.length);
    assert.deepEqual(filterSuggestions(items, "zzz"), []);
    assert.equal(filterSuggestions(Array.from({ length: 100 }, (_, i) => ({ name: `F${i}` })), "f").length, 40);
    const t = "SELECT Id, Na FROM Account";
    const ctx = suggestionContext(t, 13);
    const out = applySuggestion(t, ctx, 13, items.find((i) => i.name === "Name"));
    assert.deepEqual(out, { text: "SELECT Id, Name FROM Account", cursor: 15 });
    const rel = applySuggestion("SELECT Ow FROM Account", suggestionContext("SELECT Ow FROM Account", 9), 9, items.find((i) => i.name === "Owner"));
    assert.equal(rel.text, "SELECT Owner. FROM Account");
  });

  // ---------- rows and columns ----------
  await test("rows: related fields are their own columns, in the order of the query", () => {
    const soql = "SELECT Id, Owner.Name, Name, Account.Owner.Manager.Name FROM Contact";
    const res = newResult(soql);
    addRecords(res, [
      { attributes: { type: "Contact" }, Id: "003A", Owner: { attributes: { type: "User" }, Name: "Alex" }, Name: "C1", Account: { attributes: {}, Owner: { attributes: {}, Manager: { attributes: {}, Name: "Boss" } } } },
      { attributes: { type: "Contact" }, Id: "003B", Owner: null, Name: "C2", Account: null },
    ]);
    assert.deepEqual(columnsOf(res).map((c) => c.key), ["Id", "Owner.Name", "Name", "Account.Owner.Manager.Name"]);
    assert.equal(res.rows[0]["Account.Owner.Manager.Name"], "Boss");
    assert.equal(cellText(res.rows[1]["Owner.Name"]), "");
    assert.ok(!("attributes" in res.rows[0]));
  });

  await test("rows: a related column that is empty in every row still shows, and column names follow Salesforce's spelling", () => {
    const res = newResult("SELECT id, owner.name, NAME FROM Account");
    addRecords(res, [{ attributes: {}, Id: "1", Owner: null, Name: "A" }]);
    assert.deepEqual(columnsOf(res).map((c) => c.key), ["Id", "owner.name", "Name"]);
    const none = newResult("SELECT Id, Name FROM Account");
    assert.deepEqual(columnsOf(none).map((c) => c.label), ["Id", "Name"]); // no rows: the header is still there
  });

  await test("rows: aggregates keep their alias, unaliased ones are expr0, expr1 and say what they are", () => {
    const res = newResult("SELECT StageName, COUNT(Id) cnt, SUM(Amount), AVG(Amount) FROM Opportunity GROUP BY StageName");
    addRecords(res, [{ attributes: { type: "AggregateResult" }, StageName: "Won", cnt: 3, expr0: 900.5, expr1: 300.17 }]);
    const cols = columnsOf(res);
    assert.deepEqual(cols.map((c) => c.label), ["StageName", "cnt", "expr0", "expr1"]);
    assert.equal(cols[2].title, "SUM(Amount)");
    assert.equal(cols[1].kind, "aggregate");
  });

  await test("rows: SELECT COUNT() gives one row with the number", () => {
    const res = newResult("SELECT COUNT() FROM Contact");
    addCountAnswer(res, 25000);
    assert.deepEqual(columnsOf(res).map((c) => c.label), ["COUNT()"]);
    assert.deepEqual(res.rows, [{ "COUNT()": 25000 }]);
    assert.equal(res.countOnly, true);
  });

  await test("rows: FIELDS(ALL) columns come from the data and sit where the query put them", () => {
    const res = newResult("SELECT Owner.Name, FIELDS(STANDARD), Id FROM Account LIMIT 2");
    addRecords(res, [{ attributes: {}, Owner: { attributes: {}, Name: "A" }, Id: "1", Name: "N", Industry: "I" }]);
    assert.deepEqual(columnsOf(res).map((c) => c.key), ["Owner.Name", "Name", "Industry", "Id"]);
    const plain = newResult("not a query");
    addRecords(plain, [{ b: 1, a: 2 }]);
    assert.deepEqual(columnsOf(plain).map((c) => c.key), ["b", "a"]);
    const wrapped = newResult("SELECT toLabel(Status), format(Amount) FROM Case");
    addRecords(wrapped, [{ attributes: {}, Status: "Neu", Amount: "1.00" }]);
    assert.deepEqual(columnsOf(wrapped).map((c) => c.key), ["Status", "Amount"]);
  });

  await test("rows: columns update when later pages bring new columns", () => {
    const res = newResult("SELECT Id, Owner.Name FROM Account");
    addRecords(res, [{ attributes: {}, Id: "1", Owner: null }]);
    assert.deepEqual(columnsOf(res).map((c) => c.key), ["Id", "Owner.Name"]);
    addRecords(res, [{ attributes: {}, Id: "2", Owner: { attributes: {}, Name: "X" } }]);
    assert.deepEqual(columnsOf(res).map((c) => c.key), ["Id", "Owner.Name"]);
    assert.equal(res.rows[1]["Owner.Name"], "X");
  });

  await test("rows: a child list is one cell with its count, and says when it was cut off", () => {
    const res = newResult("SELECT Id, (SELECT Id, Name FROM Contacts) FROM Account");
    const kid = (n) => ({ attributes: {}, Id: `003${n}`, Name: `K${n}` });
    addRecords(res, [
      { attributes: {}, Id: "1", Contacts: { totalSize: 2, done: true, records: [kid(1), kid(2)] } },
      { attributes: {}, Id: "2", Contacts: null },
      { attributes: {}, Id: "3", Contacts: { totalSize: 250, done: false, records: [kid(1)], nextRecordsUrl: "/x" } },
      { attributes: {}, Id: "4", Contacts: { totalSize: 1, done: true, records: [kid(9)] } },
    ]);
    const cols = columnsOf(res);
    assert.deepEqual(cols.map((c) => [c.key, c.kind]), [["Id", "field"], ["Contacts", "child"]]);
    assert.equal(cellText(res.rows[0].Contacts), "2 records");
    assert.equal(cellText(res.rows[3].Contacts), "1 record");
    assert.equal(cellText(res.rows[1].Contacts), "");
    assert.match(cellText(res.rows[2].Contacts), /^250 records \(cut off: 1 shown/);
    assert.equal(childSummary({ total: 0, done: true, rows: [] }), "0 records");
    assert.equal(childLines(res.rows[0].Contacts), "Id=0031; Name=K1\nId=0032; Name=K2");
    assert.match(childLines(res.rows[2].Contacts), /\n\(cut off: 1 of 250 records/);
    assert.equal(cellExport(res.rows[1].Contacts), "");
    assert.equal(res.rows[0].Contacts.rows[0].Name, "K1"); // flattened child records
  });

  await test("rows: values show as Salesforce sent them, and empty values are blank, never 'null'", () => {
    const row = flattenRecord({ attributes: {}, A: null, B: "", C: 0, D: false, E: true, F: "2026-11-25T12:00:00.000+0000", G: 12.50, H: undefined,
      BillingAddress: { city: "Springfield", state: null, country: "US", geocodeAccuracy: null }, Tags: ["a", "b"] });
    assert.deepEqual(["A", "B", "C", "D", "E", "F", "G"].map((k) => cellText(row[k])), ["", "", "0", "false", "true", "2026-11-25T12:00:00.000+0000", "12.5"]);
    assert.equal(cellText(row.H), "");
    assert.equal(row.BillingAddress, "Springfield, US");
    assert.equal(row.Tags, "a; b");
    assert.ok(!Object.values(row).some((v) => v === "null"));
  });

  // ---------- sorting, filtering ----------
  await test("sort: numbers as numbers, text in a natural way, blanks last both ways, stable", () => {
    const res = newResult("SELECT Name, N FROM X");
    addRecords(res, [
      { Name: "item 10", N: 10 }, { Name: "Item 2", N: 2 }, { Name: null, N: null }, { Name: "item 1", N: 100 }, { Name: "", N: 2 }, { Name: "Item 2", N: 9 },
    ]);
    const all = res.rows.map((_, i) => i);
    assert.deepEqual(sortIndices(res, all, "Name", "asc").map((i) => res.rows[i].Name), ["item 1", "Item 2", "Item 2", "item 10", null, ""]);
    assert.deepEqual(sortIndices(res, all, "Name", "desc").map((i) => res.rows[i].Name), ["item 10", "Item 2", "Item 2", "item 1", null, ""]);
    assert.deepEqual(sortIndices(res, all, "N", "asc"), [1, 4, 5, 0, 3, 2]);
    assert.deepEqual(sortIndices(res, all, "N", "desc"), [3, 0, 5, 1, 4, 2]);
    assert.deepEqual(sortIndices(res, [3, 1], "N", "asc"), [1, 3]); // only the rows given
    assert.deepEqual(all, [0, 1, 2, 3, 4, 5]); // the input is not changed
  });

  await test("sort: a click goes ascending, descending, then back to the order Salesforce sent", () => {
    let s = nextSort(null, "A");
    assert.deepEqual(s, { key: "A", dir: "asc" });
    s = nextSort(s, "A");
    assert.deepEqual(s, { key: "A", dir: "desc" });
    assert.equal(nextSort(s, "A"), null);
    assert.deepEqual(nextSort({ key: "A", dir: "desc" }, "B"), { key: "B", dir: "asc" });
  });

  await test("sort: child lists sort by their count; mixed numbers and text keep numbers first", () => {
    const res = newResult("SELECT Id, (SELECT Id FROM Contacts) FROM Account");
    const c = (n) => ({ totalSize: n, done: true, records: Array.from({ length: n }, (_, i) => ({ Id: String(i) })) });
    addRecords(res, [{ Id: "a", Contacts: c(3) }, { Id: "b", Contacts: c(1) }, { Id: "c", Contacts: null }]);
    assert.deepEqual(sortIndices(res, [0, 1, 2], "Contacts", "asc"), [1, 0, 2]);
    const m = newResult("SELECT V FROM X");
    addRecords(m, [{ V: "abc" }, { V: 5 }, { V: "12" }]);
    assert.deepEqual(sortIndices(m, [0, 1, 2], "V", "asc"), [1, 2, 0]);
  });

  await test("filter: every word must be in some cell, not case sensitive; the cache is reused", () => {
    const res = newResult("SELECT Id, Name, Owner.Name FROM Account");
    addRecords(res, [
      { Id: "1", Name: "Acme Corp", Owner: { attributes: {}, Name: "Alex" } },
      { Id: "2", Name: "Beta", Owner: { attributes: {}, Name: "Riley" } },
      { Id: "3", Name: "Gamma ACME", Owner: null },
    ]);
    const cols = columnsOf(res);
    const cache = new Map();
    assert.deepEqual(filterIndices(res, cols, "", cache), [0, 1, 2]);
    assert.deepEqual(filterIndices(res, cols, "acme", cache), [0, 2]);
    assert.deepEqual(filterIndices(res, cols, "ACME alex", cache), [0]);
    assert.deepEqual(filterIndices(res, cols, "  ", cache), [0, 1, 2]);
    assert.deepEqual(filterIndices(res, cols, "zzz", cache), []);
    assert.equal(cache.size, 3);
    assert.deepEqual(columnWidths(res, cols).length, 3);
    assert.ok(columnWidths(res, cols).every((w) => w >= 8 && w <= 43));
  });

  // ---------- links, CSV, Excel ----------
  await test("record links: only Id-like values in Id-like columns, built from the page host", () => {
    const id = "001000000000001AAA";
    assert.equal(recordLink("org.my.salesforce.com", "Id", id), `https://org.my.salesforce.com/${id}`);
    assert.equal(recordLink("org.my.salesforce.com", "Owner.Id", id), `https://org.my.salesforce.com/${id}`);
    assert.equal(recordLink("org.my.salesforce.com", "AccountId", "001000000000001"), "https://org.my.salesforce.com/001000000000001");
    assert.equal(recordLink("org.my.salesforce.com", "Parent__c", id), `https://org.my.salesforce.com/${id}`);
    assert.equal(recordLink("org.my.salesforce.com", "Name", id), "");
    assert.equal(recordLink("org.my.salesforce.com", "Id", "ABCDEFGHIJKLMNO"), ""); // no digit
    assert.equal(recordLink("org.my.salesforce.com", "Id", "short1"), "");
    assert.equal(recordLink("", "Id", id), "");
    assert.equal(recordLink("org.my.salesforce.com", "Id", 5), "");
    assert.equal(recordLink("org.my.salesforce.com", "Id", `${id}/../x`), "");
  });

  await test("CSV and Excel text: long Ids, line breaks, quotes, non-English letters and formula starters", () => {
    const res = newResult("SELECT Id, Name, N, Flag FROM X");
    addRecords(res, [
      { Id: "001000000000001AAA", Name: 'Müller & Søn, "Quoted"', N: -5, Flag: true },
      { Id: "001000000000002AAA", Name: "=1+1", N: 1234567890123456, Flag: false },
      { Id: "001000000000003AAA", Name: "line one\nline two", N: null, Flag: null },
      { Id: "001000000000004AAA", Name: "+x", N: 0.5, Flag: true },
      { Id: "001000000000005AAA", Name: "-x", N: 2, Flag: true },
      { Id: "001000000000006AAA", Name: "@x", N: 2, Flag: true },
      { Id: "001000000000007AAA", Name: "\t=tab", N: 2, Flag: true },
      { Id: "001000000000008AAA", Name: "東京 ✓", N: 2, Flag: true },
    ]);
    const cols = columnsOf(res);
    const rows = exportRows(res, cols, res.rows.map((_, i) => i));
    assert.deepEqual(rows[0], ["Id", "Name", "N", "Flag"]);
    const csv = toCsv(rows);
    assert.ok(csv.startsWith("﻿Id,Name,N,Flag\r\n"));
    assert.ok(csv.includes('001000000000001AAA,"Müller & Søn, ""Quoted""",-5,true\r\n'));
    assert.ok(csv.includes("001000000000002AAA,'=1+1,1234567890123456,false\r\n"));
    assert.ok(csv.includes('001000000000003AAA,"line one\nline two",,\r\n'));
    assert.ok(csv.includes("001000000000004AAA,'+x,0.5,true"));
    assert.ok(csv.includes("001000000000005AAA,'-x,2"));
    assert.ok(csv.includes("001000000000006AAA,'@x,2"));
    assert.ok(csv.includes("001000000000007AAA,\"'\t=tab\",2") || csv.includes("001000000000007AAA,'\t=tab,2"));
    assert.ok(csv.includes("001000000000008AAA,東京 ✓,2,true"));
    assert.ok(!csv.includes("null"));
    const tsv = toTsv(rows);
    const lines = tsv.split("\r\n");
    assert.equal(lines[0], "Id\tName\tN\tFlag");
    assert.equal(lines[1], '001000000000001AAA\t"Müller & Søn, ""Quoted"""\t-5\ttrue');
    assert.equal(lines[2], "001000000000002AAA\t'=1+1\t1234567890123456\tfalse");
    assert.ok(tsv.includes('001000000000003AAA\t"line one\nline two"\t\t\r\n'));
    assert.ok(tsv.includes("001000000000004AAA\t'+x\t"));
    // the same inputs are made safe as shared/csv.js does for a CSV (a plain negative number such as -1 is the one exception there; the TSV still guards it)
    for (const bad of ["=1", "+1", "-1-2", "@a", "\t1", "\r1"]) {
      assert.ok(toCsv([[bad]]).includes(`'${bad}`), "csv");
      assert.ok(toTsv([[bad]]).replace(/^"|"\r\n$/g, "").startsWith(`'${bad}`), "tsv");
    }
    assert.equal(toTsv([["a", 1, "b"]]), "a\t1\tb\r\n");
  });

  await test("CSV and Excel text: a child list is one cell, one line per child, and says when it was cut off", () => {
    const res = newResult("SELECT Id, (SELECT Id, Name FROM Contacts) FROM Account");
    addRecords(res, [{ Id: "1", Contacts: { totalSize: 4, done: false, nextRecordsUrl: "/n", records: [{ Id: "a", Name: "A" }, { Id: "b", Name: null }] } }]);
    const rows = exportRows(res, columnsOf(res), [0]);
    assert.equal(rows[1][1], "Id=a; Name=A\nId=b\n(cut off: 2 of 4 records, the rest was not sent)");
    assert.ok(toCsv(rows).includes('"Id=a; Name=A\nId=b\n(cut off'));
  });

  await test("export uses the rows given, in the order given", () => {
    const res = newResult("SELECT Id FROM X");
    addRecords(res, [{ Id: "a" }, { Id: "b" }, { Id: "c" }]);
    assert.deepEqual(exportRows(res, columnsOf(res), [2, 0]), [["Id"], ["c"], ["a"]]);
    assert.deepEqual(exportRows(res, columnsOf(res), []), [["Id"]]);
  });

  await test("status lines: always 'Showing X of Y' when not everything was read", () => {
    assert.equal(statusLine({ read: 3, total: 3, status: "complete", shownRows: 3, filtered: false }), "3 rows.");
    assert.equal(statusLine({ read: 1, total: 1, status: "complete", shownRows: 1, filtered: false }), "1 row.");
    assert.match(statusLine({ read: 10000, total: 25000, status: "paused", shownRows: 10000 }), /^Showing 10,000 of 25,000 rows \(reading is paused/);
    assert.match(statusLine({ read: 4000, total: 25000, status: "stopped" }), /^Showing 4,000 of 25,000 rows \(you pressed Stop/);
    assert.match(statusLine({ read: 4000, total: 25000, status: "failed" }), /^Showing 4,000 of 25,000 rows \(reading failed/);
    assert.match(statusLine({ read: MAX_ROWS, total: 900000, status: "ceiling" }), /Showing 200,000 of 900,000 rows .*at most 200,000/);
    assert.match(statusLine({ read: 5, total: null, status: "stopped" }), /^Showing 5 rows \(the total is not known\)/);
    assert.match(statusLine({ read: 20, total: 20, status: "complete", shownRows: 4, filtered: true }), /4 of the 20 rows read match the filter/);
    assert.equal(progressText(4000, 18125), "Reading... 4,000 of 18,125 rows");
    assert.equal(progressText(4000, null), "Reading... 4,000 rows");
  });

  // ---------- reading in steps ----------
  await test("reader: reads page after page by nextRecordsUrl and delivers every row once", async () => {
    const api = fakeApi(recs(4500));
    const r = createReader(api, "SELECT Id FROM Account");
    const seen = [];
    const progress = [];
    const out = await r.readMore({ onPage: (rows, read, total) => { seen.push(...rows); progress.push([read, total]); } });
    assert.deepEqual([out.status, out.read, out.total], ["complete", 4500, 4500]);
    assert.equal(seen.length, 4500);
    assert.equal(new Set(seen.map((x) => x.Id)).size, 4500);
    assert.deepEqual(progress, [[2000, 4500], [4000, 4500], [4500, 4500]]);
    assert.equal(api.log.length, 3);
    assert.ok(api.log[0].startsWith("/services/data/v67.0/query/?q=SELECT%20Id%20FROM%20Account"));
    assert.equal(r.hasMore, false);
    assert.deepEqual((await r.readMore({})).status, "complete"); // nothing more to ask
    assert.equal(api.log.length, 3);
  });

  await test("reader: pauses at the limit (the page is split), and Read more carries on without a gap or a repeat", async () => {
    const api = fakeApi(recs(5000));
    const r = createReader(api, "SELECT Id FROM Account");
    const seen = [];
    const onPage = (rows) => seen.push(...rows);
    let out = await r.readMore({ onPage, max: 3000 });
    assert.deepEqual([out.status, out.read, out.total, r.hasMore], ["paused", 3000, 5000, true]);
    out = await r.readMore({ onPage, max: 3000 });
    assert.deepEqual([out.status, out.read], ["complete", 5000]);
    assert.deepEqual(seen.map((x) => x.Name), recs(5000).map((x) => x.Name));
    assert.equal(api.log.length, 3);
  });

  await test("reader: stopping at exactly the limit with nothing left is complete, not paused", async () => {
    const api = fakeApi(recs(4000));
    const r = createReader(api, "SELECT Id FROM Account");
    const out = await r.readMore({ max: 4000 });
    assert.deepEqual([out.status, out.read], ["complete", 4000]);
  });

  await test("reader: the default pause is at 10,000 rows", async () => {
    assert.equal(PAUSE_AT, 10000);
    const api = fakeApi(recs(12000));
    const r = createReader(api, "SELECT Id FROM Account");
    const out = await r.readMore({});
    assert.deepEqual([out.status, out.read, out.total], ["paused", 10000, 12000]);
    const more = await r.readMore({});
    assert.deepEqual([more.status, more.read], ["complete", 12000]);
  });

  await test("reader: Stop keeps what was read, and a later call continues from the same place", async () => {
    const control = { stop: false };
    const api = fakeApi(recs(6000), { hold: async (n) => { if (n === 2) control.stop = true; } });
    const r = createReader(api, "SELECT Id FROM Account");
    const seen = [];
    const out = await r.readMore({ control, onPage: (rows) => seen.push(...rows) });
    assert.equal(out.status, "stopped");
    assert.equal(seen.length, 4000);
    assert.equal(api.log.length, 2);
    assert.equal(r.hasMore, true);
    const again = await r.readMore({ control: {}, onPage: (rows) => seen.push(...rows) });
    assert.deepEqual([again.status, again.read], ["complete", 6000]);
    assert.equal(new Set(seen.map((x) => x.Id)).size, 6000);
  });

  await test("reader: Stop before the first request sends nothing; cancel delivers nothing", async () => {
    const api = fakeApi(recs(10));
    let out = await createReader(api, "SELECT Id FROM Account").readMore({ control: { stop: true } });
    assert.equal(out.status, "stopped");
    assert.equal(api.log.length, 0);
    const control = { cancel: false };
    const slow = fakeApi(recs(5000), { hold: async () => { control.cancel = true; } });
    let delivered = 0;
    out = await createReader(slow, "SELECT Id FROM Account").readMore({ control, onPage: (rows) => { delivered += rows.length; } });
    assert.equal(out.status, "cancelled");
    assert.equal(delivered, 0);
  });

  await test("reader: a failure part way keeps the rows, reports the error and stops asking", async () => {
    const api = fakeApi(recs(6000), { failAt: 2 });
    const r = createReader(api, "SELECT Id FROM Account");
    const seen = [];
    const out = await r.readMore({ onPage: (rows) => seen.push(...rows) });
    assert.equal(out.status, "failed");
    assert.equal(out.read, 4000);
    assert.equal(seen.length, 4000);
    assert.equal(out.error.errorCode, "UNKNOWN_EXCEPTION");
    const first = await createReader(fakeApi(recs(5), { failAt: 0 }), "SELECT Id FROM Account").readMore({});
    assert.deepEqual([first.status, first.read], ["failed", 0]);
  });

  await test("reader: the page holds at most the ceiling and says so", async () => {
    const api = fakeApi(recs(5000));
    const r = createReader(api, "SELECT Id FROM Account", { maxRows: 3000 });
    const out = await r.readMore({ max: 10000 });
    assert.deepEqual([out.status, out.read, out.total], ["ceiling", 3000, 5000]);
    assert.equal(MAX_ROWS, 200000);
  });

  await test("reader: COUNT() and empty answers complete with the total and no rows", async () => {
    const api = { apiVersion: "67.0", async get() { return { totalSize: 25000, done: true, records: [] }; } };
    const out = await createReader(api, "SELECT COUNT() FROM Contact").readMore({});
    assert.deepEqual([out.status, out.read, out.total], ["complete", 0, 25000]);
  });

  await test("reader: setup data uses the tooling address; only GET is ever used", () => {
    assert.equal(queryPath({ apiVersion: "67.0" }, "SELECT Id FROM ApexClass", true), "/services/data/v67.0/tooling/query/?q=SELECT%20Id%20FROM%20ApexClass");
    assert.equal(queryPath({ apiVersion: "67.0" }, "SELECT Id FROM Account"), "/services/data/v67.0/query/?q=SELECT%20Id%20FROM%20Account");
    for (const f of ["query-read.js", "query-logic.js", "query-demo.js", "query.js"]) {
      const text = read(ext("tools", "query", f));
      for (const bad of ["method:", "POST", "PATCH", "DELETE FROM", "XMLHttpRequest", "sendBeacon", "fetch(", "localStorage", "sessionStorage", "indexedDB", "document.cookie"]) {
        if (bad === "DELETE FROM" && f === "query-logic.js") continue;
        assert.ok(!text.includes(bad), `${f} uses ${bad}`);
      }
    }
  });

  // ---------- the lists behind the suggestions ----------
  await test("suggestion data: objects and fields are read once and found through relationships and child lists", async () => {
    const api = demoApi();
    const objects = await readObjects(api, false);
    assert.ok(objects.some((o) => o.name === "Account") && objects.some((o) => o.name === "Region__c" && o.custom));
    const before = api.calls;
    await readObjects(api, false);
    assert.equal(api.calls, before); // kept for this page
    const tooling = await readObjects(api, true);
    assert.deepEqual(tooling.map((o) => o.name), ["ApexClass"]);
    const acc = await readObjectFields(api, "Account", false);
    assert.ok(acc.fields.some((f) => f.name === "OwnerId" && f.relationshipName === "Owner" && f.referenceTo[0] === "User"));
    assert.deepEqual(acc.children.map((c) => c.name), ["Contacts", "Opportunities"]);
    assert.equal(await followPath(api, "Contact", ["Account", "Owner"]), "User");
    assert.equal(await followPath(api, "Contact", ["Nope"]), "");
    assert.equal(await followPath(api, "Contact", []), "Contact");
    assert.equal(await resolveChain(api, [{ name: "Account", via: "object" }, { name: "Contacts", via: "child" }]), "Contact");
    assert.equal(await resolveChain(api, [{ name: "Account", via: "object" }, { name: "Nope", via: "child" }]), "");
    assert.equal(await resolveChain(api, [{ name: "", via: "object" }]), "");
    assert.equal(await resolveChain(api, [{ name: "Account", via: "object" }, { name: "Contact", via: "object" }]), "Contact");
    await assert.rejects(readObjectFields(api, "Nothing", false), (e) => e.status === 404);
    await assert.rejects(readObjectFields(api, "Nothing", false)); // a failure is not kept
  });

  // ---------- errors ----------
  await test("errors: a wrong field is said in plain words, the position is marked, the raw text stays available", () => {
    const sent = "SELECT Id, Nme FROM Account";
    const raw = "\nSELECT Id, Nme FROM Account\n           ^\nERROR at Row:1:Column:12\nNo such column 'Nme' on entity 'Account'. If you are attempting to use a custom field, be sure to append the '__c' after the custom field name. Please reference your WSDL or the describe call for the appropriate names.";
    const e = explainError(new SalesforceError(raw, { status: 400, errorCode: "INVALID_FIELD" }), sent);
    assert.equal(e.kind, "field");
    assert.match(e.message, /does not know a field called "Nme" on Account/);
    assert.deepEqual(e.pos, { row: 1, col: 12 });
    assert.deepEqual(e.mark, { row: 1, col: 12, line: sent, caret: `${" ".repeat(11)}^` });
    assert.deepEqual(e.near, { kind: "field", name: "Nme", entity: "Account" });
    assert.equal(e.raw, raw);
    assert.ok(!e.message.includes("WSDL"));
  });

  await test("errors: a wrong object, a syntax error, FIELDS, timeout, limit, access and lost connection", () => {
    const mk = (msg, o = {}) => explainError(new SalesforceError(msg, { status: 400, ...o }), "SELECT Id FROM Acount");
    const t = mk("\nSELECT Id FROM Acount\n               ^\nERROR at Row:1:Column:16\nsObject type 'Acount' is not supported. If you are attempting to use a custom object, be sure to append the '__c' after the entity name.", { errorCode: "INVALID_TYPE" });
    assert.equal(t.kind, "object");
    assert.match(t.message, /no object called "Acount"|does not have an object called "Acount"/);
    assert.deepEqual(t.near, { kind: "object", name: "Acount", entity: "" });
    const s = mk("\nSELECT Id, FROM Account\n          ^\nERROR at Row:1:Column:11\nunexpected token: 'FROM'", { errorCode: "MALFORMED_QUERY" });
    assert.match(s.message, /did not expect "FROM"/);
    assert.deepEqual(s.pos, { row: 1, col: 11 });
    assert.match(mk("unexpected token: '<EOF>'", { errorCode: "MALFORMED_QUERY" }).message, /ends too early/);
    assert.match(mk("MALFORMED_QUERY: The query uses FIELDS(ALL) ... must have a LIMIT of at most 200", { errorCode: "MALFORMED_QUERY" }).message, /LIMIT of 200 or less/);
    assert.match(mk("Your query request was running for too long.", { errorCode: "QUERY_TIMEOUT" }).message, /too long/);
    assert.match(mk("TotalRequests Limit exceeded.", { status: 403, errorCode: "REQUEST_LIMIT_EXCEEDED" }).message, /daily API request limit/);
    assert.match(mk("The REST API is not enabled for this Organization.", { status: 403, errorCode: "API_DISABLED_FOR_ORG" }).message, /API Enabled/);
    assert.match(mk("insufficient access rights", { status: 403, errorCode: "INSUFFICIENT_ACCESS" }).message, /did not let you read/);
    assert.match(mk("Invalid query locator", { errorCode: "INVALID_QUERY_LOCATOR" }).message, /Run the query again/);
    assert.match(mk("Not found", { status: 404 }).message, /Tooling API/);
    assert.match(explainError(new TypeError("Failed to fetch"), "x").message, /connection/);
    const expired = explainError(new SalesforceError("Your Salesforce session has expired. Reload the Salesforce tab, then try again.", { status: 401, detail: "Session expired or invalid" }), "x");
    assert.match(expired.message, /session has expired/);
    assert.equal(expired.raw, "Session expired or invalid");
    const other = mk("Something odd happened\nsecond line", { errorCode: "WEIRD" });
    assert.match(other.message, /^Salesforce refused the query: Something odd happened$/);
    assert.equal(explainError(new Error(""), "x").message.length > 10, true);
  });

  await test("errors: close names for a wrong name, and a fix that replaces the right word", () => {
    assert.deepEqual(nearMatches("Nme", ["Id", "Name", "Industry", "Type"]), ["Name"]);
    assert.deepEqual(nearMatches("Acount", ["Account", "Contact", "Case"]), ["Account"]);
    assert.deepEqual(nearMatches("Regon__c", ["Region__c", "Reason__c", "Id"]).slice(0, 1), ["Region__c"]);
    assert.deepEqual(nearMatches("Region", ["Region__c", "Id"]), ["Region__c"]);
    assert.deepEqual(nearMatches("Nmae", ["Name"]), ["Name"]); // two letters swapped
    assert.deepEqual(nearMatches("name", ["Name"]), ["Name"]);
    assert.deepEqual(nearMatches("Zzzzzz", ["Name", "Id"]), []);
    assert.deepEqual(nearMatches("", ["Name"]), []);
    assert.deepEqual(nearMatches("Nme", []), []);
    assert.equal(nearMatches("Own", ["Owner", "OwnerId", "Name", "Owner2", "Owned"], 2).length, 2);
    assert.equal(didYouMean(["Name"]), "Did you mean Name?");
    assert.equal(didYouMean(["A", "B", "C"]), "Did you mean A, B or C?");
    assert.equal(didYouMean([]), "");
    const text = "SELECT Id, Nme FROM Account";
    assert.deepEqual(fixName(text, { row: 1, col: 12 }, "Nme", "Name"), { text: "SELECT Id, Name FROM Account", cursor: 15 });
    assert.deepEqual(fixName("SELECT Id,\n  Owner.Nme FROM Account", { row: 2, col: 3 }, "Nme", "Name")?.text, "SELECT Id,\n  Owner.Name FROM Account");
    assert.equal(fixName(text, { row: 5, col: 1 }, "Nme", "Name"), null);
    assert.equal(fixName(text, null, "Nme", "Name"), null);
    assert.equal(fixName("SELECT Id FROM Account", { row: 1, col: 1 }, "Nme", "Name"), null);
    assert.equal(markPosition("a\nb", 3, 1), null);
    assert.deepEqual(markPosition("a\tb\nc", 1, 3), { row: 1, col: 3, line: "a b", caret: "  ^" });
  });

  await test("history: newest first, no repeats (spacing aside), the same text in the two modes is kept apart, capped", () => {
    let h = [];
    h = rememberQuery(h, { soql: "SELECT Id FROM Account", tooling: false, rows: 3 });
    h = rememberQuery(h, { soql: "SELECT Id\n  FROM Account", tooling: true, rows: 1 });
    h = rememberQuery(h, { soql: "SELECT  Id FROM  Account", tooling: false, rows: 4 });
    assert.deepEqual(h.map((e) => [e.tooling, e.rows]), [[false, 4], [true, 1]]);
    for (let i = 0; i < 40; i++) h = rememberQuery(h, { soql: `SELECT Id FROM A${i}`, tooling: false, rows: i });
    assert.equal(h.length, 20);
    assert.equal(h[0].soql, "SELECT Id FROM A39");
    assert.equal(rememberQuery([], { soql: "x", rows: undefined }).at(0).rows, null);
    assert.equal(historyLabel({ soql: "SELECT Id\n   FROM Account" }), "SELECT Id FROM Account");
    assert.ok(historyLabel({ soql: "x".repeat(300) }).length <= 110);
  });

  await test("starter query: the object of the page the person came from, otherwise a simple example", () => {
    assert.deepEqual(starterQuery({ object: "Account", field: "" }), { soql: "SELECT FIELDS(STANDARD) FROM Account LIMIT 100", object: "Account" });
    assert.equal(starterQuery({ object: "My_Thing__c" }).object, "My_Thing__c");
    for (const ctx of [null, undefined, {}, { object: "" }, { object: "01I000000000001AAA" }, { object: "bad name; DROP" }, { object: "a b" }]) {
      assert.deepEqual(starterQuery(ctx), { soql: EXAMPLE_QUERY, object: "" });
    }
    accepted(EXAMPLE_QUERY);
    accepted(starterQuery({ object: "Case" }).soql);
  });

  // ---------- the demo ----------
  await test("demo: a small query, a related field, a child list and a cut-off child list", async () => {
    const api = demoApi();
    const soql = "SELECT Id, Name, Owner.Name, Parent.Name, (SELECT Id, Name FROM Contacts) FROM Account LIMIT 12";
    const r = createReader(api, soql);
    const res = newResult(soql);
    const out = await r.readMore({ onPage: (rows) => addRecords(res, rows) });
    assert.deepEqual([out.status, out.read], ["complete", 12]);
    assert.deepEqual(columnsOf(res).map((c) => c.key), ["Id", "Name", "Owner.Name", "Parent.Name", "Contacts"]);
    assert.equal(res.rows[0]["Owner.Name"], "Alex Example");
    assert.match(cellText(res.rows[4].Contacts), /cut off/); // Demo Account 5
    assert.equal(cellText(res.rows[3].Contacts), ""); // 4 % 4 == 0: no contacts
    assert.equal(res.rows[0].Name, 'Müller & Søn, "Quoted"');
    assert.equal(res.rows[1].Name, "=1+1 (starts with an equals sign)");
  });

  await test("demo: a large result reads in steps, pauses at 10,000 and finishes after Read more", async () => {
    const api = demoApi();
    const soql = "SELECT Id, Name, Email, Account.Name FROM Contact";
    const r = createReader(api, soql);
    const res = newResult(soql);
    const onPage = (rows) => addRecords(res, rows);
    let out = await r.readMore({ onPage });
    assert.deepEqual([out.status, out.read, out.total], ["paused", 10000, BIG_ROWS]);
    assert.match(statusLine({ read: out.read, total: out.total, status: out.status }), /^Showing 10,000 of 25,000 rows/);
    out = await r.readMore({ onPage });
    assert.deepEqual([out.status, out.read], ["paused", 20000]);
    out = await r.readMore({ onPage });
    assert.deepEqual([out.status, out.read], ["complete", 25000]);
    assert.equal(res.rows.length, 25000);
    assert.equal(new Set(res.rows.map((x) => x.Id)).size, 25000);
    assert.equal(cellText(res.rows[12]["Account.Name"]), ""); // every 13th contact has no account
  });

  await test("demo: COUNT(), an aggregate with an alias, FIELDS(STANDARD) and setup data", async () => {
    const api = demoApi();
    const count = createReader(api, "SELECT COUNT() FROM Contact");
    const o = await count.readMore({});
    assert.deepEqual([o.status, o.total, o.read], ["complete", 25000, 0]);
    const agg = "SELECT StageName, COUNT(Id) cnt, SUM(Amount) FROM Opportunity GROUP BY StageName";
    const res = newResult(agg);
    await createReader(api, agg).readMore({ onPage: (rows) => addRecords(res, rows) });
    assert.deepEqual(columnsOf(res).map((c) => c.label), ["StageName", "cnt", "expr0"]);
    assert.equal(res.rows.length, 3);
    const f = "SELECT FIELDS(STANDARD) FROM Account LIMIT 2";
    const fr = newResult(f);
    await createReader(api, f).readMore({ onPage: (rows) => addRecords(fr, rows) });
    assert.ok(columnsOf(fr).length >= 8);
    const tl = "SELECT Id, Name, ApiVersion FROM ApexClass";
    const tr = newResult(tl);
    const to = await createReader(api, tl, { tooling: true }).readMore({ onPage: (rows) => addRecords(tr, rows) });
    assert.deepEqual([to.status, to.read], ["complete", 12]);
    assert.ok(api.calls > 0);
  });

  await test("demo: Salesforce's errors for a wrong field and a wrong object, in Salesforce's shape", async () => {
    const api = demoApi();
    for (const [soql, kind, code] of [["SELECT Id, Nme FROM Account", "field", "INVALID_FIELD"], ["SELECT Id FROM Acount", "object", "INVALID_TYPE"], ["SELECT Owner.Nme FROM Account", "field", "INVALID_FIELD"], ["SELECT Id", "other", "MALFORMED_QUERY"]]) {
      const out = await createReader(api, soql).readMore({});
      assert.equal(out.status, "failed");
      assert.equal(out.error.errorCode, code);
      const e = explainError(out.error, soql);
      assert.equal(e.near ? e.near.kind : "other", kind);
      assert.ok(e.pos, soql);
      assert.ok(e.mark.line.length > 0);
    }
    const e = explainError((await createReader(api, "SELECT Id, Nme FROM Account").readMore({})).error, "SELECT Id, Nme FROM Account");
    const names = (await readObjectFields(api, e.near.entity)).fields.map((f) => f.name);
    assert.deepEqual(nearMatches(e.near.name, names), ["Name"]);
    assert.deepEqual(fixName("SELECT Id, Nme FROM Account", e.pos, e.near.name, "Name")?.text, "SELECT Id, Name FROM Account");
  });

  await test("demo: every hint shown on the page is a query the check accepts or refuses as written", () => {
    assert.ok(DEMO_HINTS.length >= 6);
    for (const q of ["SELECT Id FROM Account FOR VIEW"]) refused(q);
    for (const q of ["SELECT Id FROM Account WHERE Name = 'For View'", "SELECT Id, Nme FROM Account", "SELECT Id FROM Acount", "SELECT StageName, COUNT(Id) cnt, SUM(Amount) total FROM Opportunity GROUP BY StageName", "SELECT Id, Name, Email, Account.Name FROM Contact", "SELECT Id, Name, (SELECT Id, Name FROM Contacts) FROM Account LIMIT 10"]) accepted(q);
    for (const h of DEMO_HINTS) assert.ok(!/null/.test(h));
  });

  // ---------- fewer rows than Salesforce announced, paging, first-request failure, Enter, demo aggregates ----------
  /** A fake client whose pages have the sizes given (uneven on purpose), then nextRecordsUrl until the last. */
  const unevenApi = (records, sizes, totalSize = records.length) => {
    const starts = [];
    let at = 0;
    for (const n of sizes) { starts.push([at, Math.min(at + n, records.length)]); at += n; }
    return {
      apiVersion: "67.0",
      async get(p) {
        if (p === "/services/data/") return [{ version: "67.0" }];
        const m = /-(\d+)$/.exec(p);
        const k = m ? Number(m[1]) : 0;
        const [a, b] = starts[k];
        return { totalSize, done: k === starts.length - 1, records: records.slice(a, b), ...(k < starts.length - 1 ? { nextRecordsUrl: `/services/data/v67.0/query/01gU-${k + 1}` } : {}) };
      },
    };
  };

  await test("reader: uneven pages (a short one in the middle, a one-row one) lose and repeat nothing, also across pauses", async () => {
    const records = recs(1000);
    const api = unevenApi(records, [300, 37, 0, 400, 1, 262]);
    for (const max of [10000, 250, 7, 1]) {
      const r = createReader(api, "SELECT Id FROM Account");
      const seen = [];
      let out;
      let guard = 0;
      do { out = await r.readMore({ max, onPage: (rows) => seen.push(...rows) }); guard++; } while (out.status === "paused" && guard < 2000);
      assert.equal(out.status, "complete", `max ${max}`);
      assert.equal(out.read, 1000);
      assert.equal(seen.length, 1000);
      assert.deepEqual(seen.map((x) => x.Id), records.map((x) => x.Id), `same rows in the same order, max ${max}`);
      assert.equal(new Set(seen.map((x) => x.Id)).size, 1000);
      assert.equal(shortRead({ read: out.read, total: out.total, status: out.status, soql: "SELECT Id FROM Account", items: [] }), null);
    }
  });

  await test("reader: Salesforce announcing more rows than it sends is reported by the numbers, and the page warns", async () => {
    const soql = "SELECT Id, Field FROM FieldPermissions ORDER BY Id";
    const api = unevenApi(recs(900), [500, 100, 300], 970);
    const out = await createReader(api, soql).readMore({});
    assert.deepEqual([out.status, out.read, out.total], ["complete", 900, 970]);
    const w = shortRead({ read: out.read, total: out.total, status: out.status, soql, items: selectItems(soql) });
    assert.equal(w.missing, 70);
    assert.equal(w.line, "900 rows read, but Salesforce says there are 970.");
    assert.match(w.warning, /^Salesforce announced 970 rows but sent 900\. 70 are missing, and the page cannot tell which\. Try splitting the query into smaller parts/);
    assert.ok(!/while sending/.test(w.warning));
    const big = shortRead({ read: 22354, total: 22424, status: "complete", soql, items: selectItems(soql) });
    assert.equal(big.line, "22,354 rows read, but Salesforce says there are 22,424.");
    assert.match(big.warning, /^Salesforce announced 22,424 rows but sent 22,354\. 70 are missing/);
    assert.match(shortRead({ read: 99, total: 100, status: "complete", soql, items: selectItems(soql) }).warning, /1 is missing/);
  });

  await test("short read: no false warning for more rows, aggregates, GROUP BY, COUNT(), OFFSET, Stop, pauses, failures and the ceiling", () => {
    const ok = (soql, read, total, status = "complete") => shortRead({ read, total, status, soql, items: selectItems(soql) });
    assert.equal(ok("SELECT Id FROM Account", 105, 100), null); // more than announced
    assert.equal(ok("SELECT Id FROM Account", 100, 100), null);
    assert.equal(ok("SELECT Id FROM Account", 0, 0), null);
    assert.equal(ok("SELECT Id FROM Account", 5, null), null); // no total known
    assert.equal(ok("SELECT COUNT() FROM Account", 0, 25000), null);
    assert.equal(ok("SELECT COUNT(Id), MAX(Amount) FROM Opportunity", 1, 80), null);
    assert.equal(ok("SELECT StageName, COUNT(Id) FROM Opportunity GROUP BY StageName", 5, 80), null);
    assert.equal(ok("SELECT Id FROM Account LIMIT 10 OFFSET 20", 10, 50), null);
    assert.equal(ok("SELECT Id FROM Account", 40, 100, "stopped"), null);
    assert.equal(ok("SELECT Id FROM Account", 40, 100, "paused"), null);
    assert.equal(ok("SELECT Id FROM Account", 40, 100, "failed"), null);
    assert.equal(ok("SELECT Id FROM Account", 200000, 900000, "ceiling"), null);
    assert.ok(ok("SELECT Id FROM Account WHERE Name = 'OFFSET'", 40, 100)); // a word in quotes is not OFFSET
    assert.ok(ok("SELECT Id FROM Account LIMIT 500", 40, 100));
    assert.equal(ok("SELECT Id FROM Account", 99, 100).line, "99 rows read, but Salesforce says there are 100.");
  });

  await test("a query that fails on the first request reads no rows and the page offers nothing to export", async () => {
    const out = await createReader(fakeApi(recs(5), { failAt: 0 }), "SELECT Id FROM Account").readMore({});
    assert.deepEqual([out.status, out.read], ["failed", 0]);
    const js = read(ext("tools", "query", "query.js"));
    assert.match(js, /state\.status === "failed" && !res\.rows\.length\) \{\s*\n\s*\$\("#statusLine"\)\.textContent = ""/);
    assert.match(js, /\$\("#csv"\)\.disabled = nothingToExport/);
    assert.match(js, /\$\("#copyExcel"\)\.disabled = nothingToExport/);
    assert.match(js, /if \(!res\.rows\.length\) \$\("#results"\)\.hidden = true/);
    assert.match(js, /function download\(\) \{\s*\n\s*if \(!state\.res \|\| !state\.view\.length\) return;/);
    assert.match(js, /function copyForExcel\(\) \{\s*\n\s*if \(!state\.res \|\| !state\.view\.length\) return;|async function copyForExcel\(\) \{\s*\n\s*if \(!state\.res \|\| !state\.view\.length\) return;/);
    const html = read(ext("tools", "query", "query.html"));
    assert.ok(html.includes('id="shortWarn"') && html.includes('role="alert"'));
    assert.match(js, /shortWarn/);
  });

  await test("history list: the query text takes the full width, the button and details sit under it", () => {
    const css = read(ext("tools", "query", "query.css"));
    assert.match(css, /ul\.history li \{[^}]*flex-wrap: wrap/);
    assert.match(css, /ul\.history code \{[^}]*flex: 1 1 100%/);
  });

  await test("Enter on a suggestion that is already typed is a new line; a partly typed one is still accepted", () => {
    const item = { name: "Account", insert: "Account", label: "Account" };
    assert.equal(suggestionIsTyped(item, "Account"), true);
    assert.equal(suggestionIsTyped(item, "account"), true);
    assert.equal(suggestionIsTyped(item, "Acc"), false);
    assert.equal(suggestionIsTyped(item, ""), false);
    assert.equal(suggestionIsTyped(null, "Account"), false);
    assert.equal(suggestionIsTyped({ name: "Owner", insert: "Owner." }, "Owner"), false); // Enter adds the dot
    const text = "SELECT Id FROM Account";
    assert.equal(suggestionIsTyped(item, suggestionContext(text, text.length).partial), true);
    const part = "SELECT Id FROM Acc";
    assert.equal(suggestionIsTyped(item, suggestionContext(part, part.length).partial), false);
    const js = read(ext("tools", "query", "query.js"));
    assert.match(js, /if \(e\.key === "Enter" && \(e\.ctrlKey \|\| e\.metaKey\)\) \{ e\.preventDefault\(\); run\(\); return; \}/); // Ctrl+Enter always runs, before the list is looked at
    assert.ok(js.indexOf('e.key === "Enter" && (e.ctrlKey') < js.indexOf("suggestionIsTyped(s.items"));
  });

  await test("demo: an aggregate without GROUP BY is one made-up row, not one row per record", async () => {
    const api = demoApi();
    const soql = "SELECT COUNT(Id), MAX(Amount) FROM Opportunity";
    const res = newResult(soql);
    const out = await createReader(api, soql).readMore({ onPage: (rows) => addRecords(res, rows) });
    assert.deepEqual([out.status, out.read, out.total], ["complete", 1, 1]);
    assert.equal(res.rows.length, 1);
    assert.deepEqual(columnsOf(res).map((c) => c.label), ["expr0", "expr1"]);
    assert.equal(res.rows[0].expr0, 80);
    assert.equal(typeof res.rows[0].expr1, "number");
    const aliased = "SELECT SUM(Amount) total FROM Opportunity";
    const r2 = newResult(aliased);
    await createReader(api, aliased).readMore({ onPage: (rows) => addRecords(r2, rows) });
    assert.equal(r2.rows.length, 1);
    assert.ok("total" in r2.rows[0]);
    assert.equal(shortRead({ read: 1, total: 1, status: "complete", soql, items: selectItems(soql) }), null);
  });

  // ---------- the newest API version, incomplete results, wording ----------
  /** A fake org: its newest version is 68.0; a read through an older one silently leaves out the rows of newer objects. */
  const versionedOrg = ({ list = [{ version: "66.0" }, { version: "67.0" }, { version: "68.0" }], failList = false } = {}) => {
    const all = recs(2000);
    const calls = [];
    return {
      apiVersion: "67.0", calls,
      async get(p) {
        calls.push(p);
        if (p === "/services/data/") { if (failList) throw new SalesforceError("no", { status: 500 }); return list; }
        const v = /\/v(\d+\.\d)\//.exec(p)[1];
        if (/\/query\//.test(p)) { const rows = Number(v) >= 68 ? all : all.slice(0, 1972); return { totalSize: rows.length, done: true, records: rows }; }
        if (/\/sobjects\/?$/.test(p)) return { sobjects: [{ name: `Obj${v}`, label: v, queryable: true }] };
        return { name: "Account", label: v, fields: [{ name: `F${v}`, label: v, type: "string" }], childRelationships: [] };
      },
    };
  };

  await test("version: the first query goes through the org's newest API version, not 67.0, and gets every row", async () => {
    const api = versionedOrg();
    const out = await createReader(api, "SELECT Id FROM FieldPermissions LIMIT 2000").readMore({});
    assert.deepEqual([out.status, out.read, out.total], ["complete", 2000, 2000]);
    assert.equal(api.apiVersion, "68.0");
    assert.equal(api.calls[0], "/services/data/");
    assert.ok(api.calls[1].startsWith("/services/data/v68.0/query/"));
    assert.equal(api.calls.filter((c) => c === "/services/data/").length, 1);
    const old = versionedOrg({ list: [{ version: "67.0" }] }); // the control: through 67.0 the same org gives fewer rows
    assert.equal((await createReader(old, "SELECT Id FROM FieldPermissions").readMore({})).read, 1972);
  });

  await test("version: the object list, the describe and the setup data mode use the newest version once, and the caches never mix versions", async () => {
    const api = versionedOrg();
    const objs = await readObjects(api, false);
    assert.equal(objs[0].name, "Obj68.0");
    const d = await readObjectFields(api, "Account", true);
    assert.equal(d.fields[0].name, "F68.0");
    assert.ok(api.calls.includes("/services/data/v68.0/tooling/sobjects/Account/describe/"));
    await createReader(api, "SELECT Id FROM ApexClass", { tooling: true }).readMore({});
    assert.ok(api.calls.some((c) => c.startsWith("/services/data/v68.0/tooling/query/")));
    assert.ok(!api.calls.some((c) => c.startsWith("/services/data/v67.0/")));
    assert.equal(api.calls.filter((c) => c === "/services/data/").length, 1);
    // an answer cached under one version is not used once the page works with another
    const mixed = versionedOrg();
    mixed.apiVersion = "67.0";
    mixed.newestVersionPromise = Promise.resolve("67.0");
    assert.equal((await readObjects(mixed, false))[0].name, "Obj67.0");
    mixed.apiVersion = "68.0";
    assert.equal((await readObjects(mixed, false))[0].name, "Obj68.0");
  });

  await test("version: when the list of versions cannot be read, 67.0 is used and the note says so in plain words", async () => {
    const api = versionedOrg({ failList: true });
    const out = await createReader(api, "SELECT Id FROM FieldPermissions").readMore({});
    assert.equal(out.read, 1972);
    assert.equal(api.apiVersion, "67.0");
    assert.equal(api.versionListFailed, true);
    const n = versionNote(api.apiVersion, api.versionListFailed);
    assert.equal(n.warn, true);
    assert.equal(n.text, "The page could not find the newest version of the Salesforce API, so it used version 67.0. Rows about newer features may be missing.");
    assert.deepEqual(versionNote("68.0", false), { warn: false, text: "Read with Salesforce API version 68.0." });
  });

  await test("incomplete: pause, Stop, a failure, the ceiling and a shortfall all look incomplete; only a whole answer does not", () => {
    for (const st of ["paused", "stopped", "failed", "ceiling"]) assert.equal(isIncomplete(st, null), true, st);
    assert.equal(isIncomplete("complete", null), false);
    assert.equal(isIncomplete("complete", { read: 1, total: 2 }), true);
    assert.equal(historyRowsText({ rows: 4000, incomplete: true }), "4,000 rows read, not all");
    assert.equal(historyRowsText({ rows: 3, incomplete: false }), "3 rows read");
    assert.equal(historyRowsText({ rows: 1 }), "1 row read");
    assert.equal(historyRowsText({ rows: null, incomplete: true }), "");
    const h = rememberQuery([], { soql: "SELECT Id FROM A", tooling: false, rows: 4000, incomplete: true });
    assert.equal(h[0].incomplete, true);
    assert.equal(rememberQuery(h, { soql: "SELECT Id FROM A", tooling: false, rows: 9 })[0].incomplete, false); // a newer run replaces the entry
    assert.equal(incompleteNote({ status: "complete", read: 3, total: 3, short: null }), "");
    assert.equal(incompleteNote({ status: "paused", read: 10000, total: 25000, short: null }), " Not complete: only 10,000 of 25,000 rows were read.");
    assert.equal(incompleteNote({ status: "failed", read: 1, total: null, short: null }), " Not complete: only 1 row was read, and the total is not known.");
    assert.equal(incompleteNote({ status: "complete", read: 22354, total: 22424, short: { read: 22354, total: 22424 } }), " Not complete: Salesforce announced 22,424 rows but sent 22,354.");
    const d = new Date(2026, 11, 9, 8, 5);
    assert.equal(csvFileName(d, false), "query-20261209-0805.csv");
    assert.equal(csvFileName(d, true), "query-20261209-0805-not-all.csv");
    assert.equal(rowsText(1), "1 row");
    assert.equal(rowsText(0), "0 rows");
    assert.equal(rowsText(12345), "12,345 rows");
  });

  await test("page: a new query clears the copy-yourself box, messages and the filter; failures and filter or sort changes clear the messages; one-row wording", () => {
    const js = read(ext("tools", "query", "query.js"));
    const body = (name) => { const i = js.indexOf(`function ${name}(`); assert.ok(i >= 0, name); const j = js.indexOf("\n}\n", i); return js.slice(i, j); };
    assert.ok(/clearExportMessages\(\);\s*clearFilter\(\);/.test(body("run")), "run clears messages and filter");
    assert.ok(!/clearFilter/.test(body("readStep")), "Read more keeps the filter");
    assert.ok(/clearExportMessages\(\)/.test(body("readStep")));
    assert.ok(/status === "failed"[\s\S]*clearExportMessages\(\)/.test(body("readStep")));
    assert.ok(/clearExportMessages\(\); state\.dirty/.test(js), "a sort or a filter change clears them");
    assert.ok(/function clearExportMessages\(\) \{[^}]*copyFallback[^}]*copyText[^}]*\}/.test(js.replace(/\n/g, " ")));
    assert.ok(js.includes("rowsText(state.view.length)") && !js.includes("rows.${"), "one row is written as 1 row");
    assert.ok(js.includes("csvFileName(new Date(), incompleteNow())"));
    assert.ok(js.includes("historyRowsText(e)"));
    assert.ok(/function resetView\(\) \{[\s\S]*sort = null[\s\S]*closeChild\(\)/.test(js));
  });


  // ---------- registration ----------
  await test("registration: the tool is the first developer tool, last in the list, and starts from the page's object", () => {
    const t = TOOLS.find((x) => x.id === "query");
    assert.ok(t);
    assert.equal(t.title, "Run a query (SOQL)");
    assert.equal(t.group, "developer");
    assert.equal(t.context, true);
    assert.equal(t.page, "tools/query/query.html");
    assert.equal(FEEDBACK_TOOLS.query, "Run a query (SOQL) (extension)");
    for (const f of ["query.html", "query.js", "query-read.js", "query-logic.js", "query.css"]) assert.ok(read(ext("tools", "query", f)).length > 100, f);
    const html = read(ext("tools", "query", "query.html"));
    for (const id of ["q", "run", "stop", "feedback", "csv", "copyExcel", "filter", "readMore", "history", "error"]) assert.ok(html.includes(`id="${id}"`), id);
    assert.ok(html.includes('<p class="footer">Read-only: nothing in Salesforce is changed.</p>'));
    assert.ok(!html.includes("What this page does not do"));
    assert.ok(html.includes("Which data?") && html.includes("Business data (accounts, contacts, your own objects)") && html.includes("Setup data (Apex classes, custom fields, flows)"));
    assert.ok(!/Ordinary data|What to query/.test(html));
    assert.ok(html.includes("Tooling API") && !/Setup data \(Tooling API/.test(html));
    assert.ok(html.includes("Type after FROM for object names, or a few letters for field names."));
    assert.ok(html.includes("Queries you ran here") && html.includes("Kept only while this page is open.") && !/page session/.test(html));
  });

  await test("demo help is the shared closed fold with a count; the org line and history follow the shared rules", () => {
    const html = read(ext("tools", "query", "query.html"));
    const js = read(ext("tools", "query", "query.js"));
    const css = read(ext("tools", "query", "query.css"));
    assert.match(html, /<details class="demo-try" id="demoHints" hidden>\s*<summary id="demoTrySummary">/);
    assert.ok(!/<details class="demo-try"[^>]*\bopen\b/.test(html));
    assert.ok(html.indexOf('id="demoHints"') > html.indexOf('id="queryPanel"') && html.indexOf('id="demoHints"') < html.indexOf('id="q"'));
    assert.match(js, /Things to try in this demo \(\$\{DEMO_HINTS\.length\}\)/);
    assert.match(js, /import \{ showOrg, showDemoOrg, orgKind \} from "..\/..\/shared\/org-line\.js"/);
    assert.match(js, /showDemoOrg\(\$\("#org"\)\)/);
    assert.match(js, /showOrg\(\$\("#org"\), \{ org/);
    assert.ok(!js.includes('text: "DEMO"') && !/org\.isSandbox \? "Sandbox"/.test(js));
    assert.match(js, /orgKind\(org\)/);
    assert.match(html, /id="historyPanel" hidden>/);
    assert.ok(!html.includes('id="historyEmpty"'));
    assert.match(js, /\$\("#historyPanel"\)\.hidden = state\.history\.length === 0/);
    assert.match(css, /fieldset\.modes \.check \{ color: var\(--text\)/);
    for (const f of ["query.html", "query.css", "query.js", "query-logic.js", "query-read.js", "query-demo.js"]) assert.ok(read(ext("tools", "query", f)).includes("Copyright (c) 2026 Sean R Fulton"), f);
  });
}

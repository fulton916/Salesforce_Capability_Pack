// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the safety of "Create new records" in "Import or update records" (issue 136): Ids of records that exist in any column, this page's own results file,
// the new Ids that must not be lost, a kind of record that cannot be read, and inheritWas (the number of a row in the first file). Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { fakeDescribe } from "../dev/fake-org.js";
import { SalesforceError } from "../shared/sfconn.js";
import {
  readTable, listFields, matchColumns, checkRows, createNotices, existingNoticeText, mayPreview, resultsCsv, resultsFileInfo, markResultsColumns, resultsFileText, referencedIds,
  uncheckedLookups, uncheckedLookupsText, inheritWas, tableFromNotSaved, tableToText, ownCells, rowOutcomes, summarizeCheck,
} from "../tools/import-records/import-records-logic.js";
import { readReferenced, kindCannotBeRead } from "../tools/import-records/import-records-read.js";
import { demoId } from "../tools/import-records/import-records-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(path.join(here, "..", f), "utf-8");
const A = (n) => demoId("001", n), C = (n) => demoId("003", n);
const tsv = (rows) => rows.map((r) => r.map((c) => (/[\t"\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join("\t")).join("\n");
const tableOf = (rows) => { const r = readTable(tsv(rows), undefined, "created"); assert.ok(r.ok, r.error); return r.table; };
const csvTable = (text) => { const r = readTable(text, undefined, "created"); assert.ok(r.ok, r.error); return r.table; };

const D = fakeDescribe("Account", "Account", "001");
D.fields.push(
  { name: "Parent__c", label: "Parent Account", type: "reference", referenceTo: ["Account"], updateable: true, createable: true, nillable: true, defaultedOnCreate: false, queryable: true },
  { name: "Owner2__c", label: "Second Owner", type: "reference", referenceTo: ["User"], updateable: true, createable: true, nillable: true, defaultedOnCreate: false, queryable: true },
  { name: "Reason", label: "Reason", type: "string", updateable: true, createable: true, nillable: true, defaultedOnCreate: false, length: 80, queryable: true },
);
const FIELDS = listFields(D, "create"), BY = new Map(FIELDS.map((f) => [f.name, f]));
const PREFIXES = new Map([["Account", "001"], ["User", "005"]]);
const ctxFor = (t, extra = {}) => ({ mode: "create", mapping: matchColumns(t.header, FIELDS, "account id", "create"), fieldsByName: BY, choices: { blanks: "leave", dates: {}, numbers: {}, zone: "UTC" }, keyPrefix: "001", objectLabel: "Account", existing: null, refPrefixes: PREFIXES, refFound: null, ...extra });
const check = (t, extra) => checkRows(t, ctxFor(t, extra));

export async function run(test) {
  console.log("import or update records: the new Ids, Ids in any column, a results file, a lookup that cannot be read, row numbers");

  // ---------- 1. Ids of records that exist, in any column that is not used ----------
  await test("ids: a cell that is the Id of a record of this kind is noticed in EVERY column that is not matched to a field, whatever the column is called", () => {
    const t = tableOf([["Account Name", "Phone", "Old key", "Notes from last time"], ["A", "Gold", A(1), ""], ["B", "Gold", "", A(2)], ["C", "Gold", C(1), "plain text"], ["D", "Gold", "short", "001ABCDEFGHIJK"], ["E", "Gold", A(3), A(4)]]);
    const out = check(t);
    assert.deepEqual(out.map((r) => !!r.looksExisting), [true, true, false, false, true], "the Id of another kind (003), text and a wrong length are not Ids of this kind");
    assert.deepEqual(out[4].existingIds.map((x) => [x.name, x.id]), [["Old key", A(3)], ["Notes from last time", A(4)]]);
    const n = createNotices(out, t);
    assert.deepEqual(n.existing.map((x) => x.no), [2, 3, 6]);
    assert.deepEqual(n.columns, ["Old key", "Notes from last time"]);
    assert.match(existingNoticeText(n, "Account", 2), /3 rows hold the Id of a record of this kind \(Account\) \(rows 2, 3, 6\) in the columns "Old key", "Notes from last time"\./);
    assert.match(existingNoticeText(n, "Account", 2), /2 of those rows have Ids that are in your org right now/);
    assert.match(existingNoticeText(n, "Account", 0), /none of those Ids was found/);
    assert.equal(mayPreview({ problem: 0, ready: 5 }, false, n, {}).ok, false, "a yes is needed");
    assert.equal(mayPreview({ problem: 0, ready: 5 }, false, n, { existing: true }).ok, true);
  });

  await test("ids: a column matched to a lookup field (Parent Account) is not such a column, and a column matched to any field is never read as Ids", () => {
    const t = tableOf([["Account Name", "Phone", "Parent Account", "Reason"], ["A", "Gold", A(7), A(9)], ["B", "Gold", "", ""]]);
    const out = check(t);
    assert.ok(out.every((r) => !r.looksExisting), "the Id in the lookup is what the lookup should hold, and Reason is a field here");
    assert.equal(createNotices(out, t).existing.length, 0);
    assert.deepEqual(referencedIds(out, BY, PREFIXES).get("Account"), [A(7)]);
    // the same column left out ("Do not use") is a column that is not matched: now it counts
    const m = matchColumns(t.header, FIELDS, "account id", "create"); m.fieldOf[2] = "";
    const again = check(t, { mapping: m });
    assert.equal(again[0].looksExisting, true); assert.equal(again[1].looksExisting, undefined);
  });

  await test("ids: the Id column (matched as Id) and an unmatched short row do not break the scan; 15 and 18 character Ids both count; a row with a problem is not asked about", () => {
    const t = tableOf([["Id", "Account Name", "Phone"], [A(1).slice(0, 15), "A", "Gold"], [A(2), "B", "Gold"], ["", "C", "Gold"]]);
    const out = check(t);
    assert.deepEqual(out.map((r) => !!r.looksExisting), [true, true, false]);
    const short = readTable("Account Name\tPhone\tOld key\nA\tGold", undefined, "created").table;
    assert.doesNotThrow(() => check(short));
    assert.equal(check(short)[0].looksExisting, undefined);
  });

  await test("ids: this page's own results file is recognised in both ways of working, said plainly, never matched to fields, and needs a yes in create mode (also without the Ids)", () => {
    const base = tableOf([["Account Name", "Phone"], ["A", "Gold"], ["B", "Gold"], ["C", "Gold"]]);
    const outcomes = [{ no: 2, status: "created", newId: A(11), reason: "Created", says: "", id: "" }, { no: 3, status: "salesforce", reason: "Refused by Salesforce", says: "Phone must be real", id: "" }, { no: 4, status: "created", newId: A(12), reason: "Created", says: "", id: "" }];
    const file = resultsCsv(base, outcomes, [], { mode: "create" });
    const t = csvTable(file);
    const info = resultsFileInfo(t);
    assert.deepEqual(info, { width: 5, hasIds: true, created: 2, saved: 0, rows: 3 });
    const m = markResultsColumns(matchColumns(t.header, FIELDS, "account id", "create"), info, "create");
    assert.deepEqual(m.fieldOf.slice(0, 5), ["", "", "", "", ""], "Reason is a field of this kind, but the page's own column is not matched to it");
    assert.deepEqual(m.fieldOf.slice(5), ["Name", "Phone"]);
    const out = check(t, { mapping: m });
    assert.deepEqual(out.map((r) => !!r.looksExisting), [true, false, true], "the new Ids of the rows marked Created are noticed by column, with no help from the Id column");
    assert.equal(out[0].existingIds[0].name, "New record Id");
    const n = createNotices(out, t);
    assert.deepEqual(n.results, info);
    assert.match(existingNoticeText(n, "Account", 2), /in the column "New record Id"/);
    const text = resultsFileText(info, "create");
    assert.match(text, /results file made by this page/); assert.match(text, /2 rows are marked "Created": those records exist already/); assert.match(text, /each of those records a second time/);
    assert.match(text, /The file for another try is the other download, "Download the rows that were not created"/);
    assert.equal(mayPreview({ problem: 0, ready: 3 }, false, { ...n, existing: [] }, { existing: true }).ok, false, "a yes to the results file is a separate yes");
    assert.match(mayPreview({ problem: 0, ready: 3 }, false, { ...n, existing: [] }, {}).why, /results file/);
    assert.equal(mayPreview({ problem: 0, ready: 3 }, false, { ...n, existing: [] }, { results: true }).ok, true);
    // the Ids are gone from the file (the column deleted, or the file saved without it): still recognised, still asks
    const noIds = csvTable(file.replace(/^﻿/, "").split("\r\n").filter(Boolean).map((l) => l.split(",")).map((c) => [c[0], c[1], ...c.slice(3)].join(",")).join("\r\n"));
    const info2 = resultsFileInfo(noIds);
    assert.equal(info2.hasIds, false); assert.equal(info2.created, 2);
    const n2 = createNotices(check(noIds, { mapping: markResultsColumns(matchColumns(noIds.header, FIELDS, "account id", "create"), info2, "create") }), noIds);
    assert.ok(n2.results && !n2.existing.length);
    assert.equal(mayPreview({ problem: 0, ready: 3 }, false, n2, {}).ok, false);
    assert.match(resultsFileText(info2, "create"), /the column with the new Ids is not in this file/);
    // a results file made by an update run
    const upd = csvTable(resultsCsv(base, [{ no: 2, status: "saved", reason: "Saved", says: "", id: A(1) }, { no: 3, status: "unchanged", reason: "x", says: "", id: A(2) }, { no: 4, status: "saved", reason: "Saved", says: "", id: A(3) }], [], { mode: "update" }));
    const ui = resultsFileInfo(upd);
    assert.deepEqual(ui, { width: 4, hasIds: false, created: 0, saved: 2, rows: 3 });
    assert.match(resultsFileText(ui, "update"), /2 rows are marked "Saved"/);
    assert.match(resultsFileText(ui, "create"), /new records from all its rows/);
    assert.match(resultsFileText(info, "update"), /choose "The record Id" for the column "New record Id"/);
    // anything else is not a results file
    assert.equal(resultsFileInfo(base), null); assert.equal(resultsFileInfo(tableOf([["Row", "Result", "Reason"], ["1", "x", "y"]])), null);
    assert.equal(resultsFileInfo(tableOf([["row", " RESULT ", "new record id", "reason", "salesforce says"], ["1", "Created", A(1), "", ""]])).created, 1, "case and spaces do not matter");
  });

  await test("ids: the page asks about every file of this kind: scan of unmatched columns in the check, the results-file box and its yes, the note under the file", () => {
    const page = read("tools/import-records/import-records.js"), html = read("tools/import-records/import-records.html");
    assert.ok(/const first = checkRows\(S\.table, rowCtx\(\{\}\)\);[\s\S]*?existingIds/.test(page), "the Ids to look up come from every unmatched column");
    assert.ok(/createNotices\(S\.checked, S\.table\)/.test(page) && /markResultsColumns\(mapping, S\.fileInfo, S\.mode\)/.test(page));
    for (const id of ["resultsFileBox", "resultsFileText", "ackResultsFile", "fileKindNote", "uncheckedBox", "idsBox", "idsDownload"]) assert.match(html, new RegExp(`id="${id}"`), id);
    assert.ok(/\$\("#ackResultsFile"\)\.addEventListener\("change"[\s\S]*?closePreview\(/.test(page));
  });

  // ---------- 2. the new Ids must not be lost ----------
  await test("new ids: every download of a create run holds the Ids; the file of the next run holds the Ids of the earlier runs too; the file of Ids alone has the same first columns", () => {
    const base = tableOf([["Account Name", "Phone"], ["A", "Gold"], ["B", "Gold"]]);
    const earlier = [{ label: "Run 1, row 3", newId: A(21), object: "Account" }, { label: "Run 1, row 5 (was 7)", newId: A(22), object: "Account" }];
    const second = [{ no: 2, status: "created", newId: A(23), reason: "Created", says: "", id: "" }, { no: 3, status: "salesforce", reason: "x", says: "boom", id: "" }];
    const file = resultsCsv(base, second, [], { mode: "create", earlier }).replace(/^﻿/, "").split("\r\n").filter(Boolean);
    assert.equal(file[0], "Row,Result,New record Id,Reason,Salesforce says,Account Name,Phone");
    assert.ok(file[1].startsWith(`2,Created,${A(23)},`));
    assert.ok(file[3].startsWith(`"Run 1, row 3",Created,${A(21)},`), file[3]);
    assert.ok(file[4].includes(`Created,${A(22)},`));
    assert.equal(file.length, 5);
    const idsOnly = resultsCsv(null, [], [], { mode: "create", earlier }).replace(/^﻿/, "").split("\r\n").filter(Boolean);
    assert.equal(idsOnly[0], "Row,Result,New record Id,Reason,Salesforce says");
    assert.equal(idsOnly.length, 3);
    assert.ok(idsOnly.join("\n").includes(A(21)) && idsOnly.join("\n").includes(A(22)));
    // an update run never gets this
    assert.doesNotMatch(resultsCsv(base, [{ no: 2, status: "saved", reason: "", says: "", id: A(1) }], [], { mode: "update", earlier }), new RegExp(A(21)));
    // and the file of the earlier runs reads again as this page's results file
    assert.equal(resultsFileInfo(csvTable(resultsCsv(null, [], [], { mode: "create", earlier }))).created, 2);
  });

  await test("new ids: the page warns, in words that say what is lost and which button to press, in every case that throws the results away, and never when downloaded or nothing was created", () => {
    const page = read("tools/import-records/import-records.js");
    const fn = (name) => { const i = page.indexOf(name); assert.ok(i >= 0, name); return page.slice(i, i + 1200); };
    assert.match(page, /const idsAtRisk = \(\) => idCount\(\) > 0 && !S\.idsDownloaded;/);
    assert.match(page, /function confirmKeepIds\(what\) \{\s*if \(!idsAtRisk\(\)\) return true;/, "no question without created records, none once downloaded");
    assert.match(page, /would lose the new Ids of \$\{plural\(n, "record", "records"\)\} this page created\. They are only in the results file, and it has not been downloaded\./);
    assert.match(page, /Press Cancel, then press the button \$\{button\}/); assert.ok(page.includes('\\"Download all rows with their result (.csv)\\" in step 6')); assert.ok(page.includes('\\"Download the new Ids so far (.csv)\\" at the top of the page'));
    assert.match(fn("function startOver"), /confirmKeepIds\("Starting over"\)/);
    assert.match(fn("function onModeChange"), /confirmKeepIds\(`Switching to/);
    assert.match(fn("async function useObject"), /confirmKeepIds\("Changing the kind of record"\)/);
    assert.match(fn("function leaveResults"), /confirmKeepIds\(what\)/);
    assert.ok(/leaveResults\("Reading other rows"\)/.test(page) && /leaveResults\("Loading another file"\)/.test(page));
    assert.match(page, /addEventListener\("beforeunload", \(e\) => \{ if \(\(S\.table && \(S\.phase !== "saved" \|\| S\.leftBehind\)\) \|\| idsAtRisk\(\)\)/, "closing the page");
    // "Correct the rows": nothing is lost, the Ids are kept for the next file
    assert.match(fn("function takeBack"), /S\.earlier = \[\.\.\.S\.earlier, \.\.\.createdNow\(\)\.map/);
    assert.match(page, /if \(creating\(\) && createdNow\(\)\.length\) S\.idsDownloaded = false;/, "only a run that created something makes the Ids a risk");
    assert.match(page, /S\.leftBehind = false; S\.resultsDownloaded = true; S\.idsDownloaded = true;/);
    assert.match(page, /mode: S\.mode, earlier: S\.earlier/);
  });

  // ---------- 3. a kind of record that cannot be read ----------
  await test("lookups: one kind of record that cannot be read does not fail the check; any other failure still stops it", async () => {
    const err = (status, errorCode, message = "x") => new SalesforceError(message, { status, errorCode });
    for (const e of [err(400, "INVALID_TYPE", "sObject type 'Thing' is not supported."), err(403, "INSUFFICIENT_ACCESS"), err(404, "NOT_FOUND"), err(403, "", "You do not have access")]) assert.equal(kindCannotBeRead(e), true, e.errorCode || e.message);
    for (const e of [err(401, "INVALID_SESSION_ID"), err(500, "UNKNOWN_EXCEPTION"), err(403, "REQUEST_LIMIT_EXCEEDED"), err(400, "MALFORMED_QUERY"), err(400, ""), new TypeError("Failed to fetch"), new Error("x"), err(503, ""), err(403, "", "Your Salesforce session has expired")]) assert.equal(kindCannotBeRead(e), false, `${e.status} ${e.errorCode}`);
    assert.equal(kindCannotBeRead(null), false);
    const wanted = new Map([["Account", [A(5), A(6)]], ["Thing", [demoId("a01", 1)]]]);
    const asked = [];
    const api = { async query(q) { asked.push(q); if (/FROM Thing/.test(q)) throw err(400, "INVALID_TYPE", "sObject type 'Thing' is not supported."); return { records: [{ Id: A(5) }] }; } };
    const progress = [];
    const found = await readReferenced(api, wanted, { progress: (d, t) => progress.push([d, t]) });
    assert.ok(found instanceof Set); assert.deepEqual([...found], [A(5).slice(0, 15)]);
    assert.deepEqual(found.unchecked.map((u) => u.object), ["Thing"]); assert.match(found.unchecked[0].why, /not supported/);
    assert.equal(progress.at(-1)[0], progress.at(-1)[1], "the progress still ends at the total");
    assert.deepEqual((await readReferenced({ query: async () => ({ records: [] }) }, new Map([["Account", [A(5)]]]))).unchecked, [], "nothing unchecked when all could be read");
    // a read that fails halfway through a kind: the kind is unchecked as a whole, and nothing it found counts
    let calls = 0;
    const many = new Map([["Account", Array.from({ length: 250 }, (_, i) => A(i + 100))]]);
    const half = await readReferenced({ async query() { if (++calls === 2) throw err(403, "INSUFFICIENT_ACCESS", "no access"); return { records: [{ Id: A(100) }] }; } }, many);
    assert.equal(half.size, 0, "the found Id of the first part is not kept: the kind could not be read to the end"); assert.deepEqual(half.unchecked.map((u) => u.object), ["Account"]);
    // other failures stop the check with their own message
    for (const bad of [err(401, "INVALID_SESSION_ID", "Your Salesforce session has expired."), new TypeError("Failed to fetch"), err(500, "UNKNOWN_EXCEPTION", "boom"), err(403, "REQUEST_LIMIT_EXCEEDED", "limit")]) {
      await assert.rejects(() => readReferenced({ async query(q) { if (/FROM Thing/.test(q)) throw bad; return { records: [] }; } }, wanted), (e) => e === bad);
    }
    // stale stays null
    assert.equal(await readReferenced({ query: () => assert.fail("no") }, wanted, { isStale: () => true }), null);
  });

  await test("lookups: rows that point at the unreadable kind go on (no 'not found'), the page names the field, rows that point at a readable kind are still judged", () => {
    const t = tableOf([["Account Name", "Phone", "Parent Account", "Second Owner"], ["A", "Gold", A(5), "005000000000001AAA"], ["B", "Gold", A(6), ""], ["C", "Gold", "", "005000000000002AAA"]]);
    const out0 = check(t);
    const wanted = referencedIds(out0, BY, PREFIXES);
    assert.deepEqual([...wanted.keys()].sort(), ["Account", "User"]);
    const found = new Set([A(5).slice(0, 15)]); // Accounts could be read (A(6) is not there); Users could not
    const unchecked = [{ object: "User", why: "sObject type 'User' is not supported" }];
    const out = check(t, { refFound: found, refUnchecked: unchecked });
    assert.deepEqual(out.map((r) => r.status), ["ready", "problem", "ready"]);
    assert.match(out[1].problems.join(" "), /Parent Account: the record .* was not found/);
    const list = uncheckedLookups(out, BY, PREFIXES, unchecked);
    assert.deepEqual(list, [{ object: "User", labels: ["Second Owner"], rows: 2, why: "sObject type 'User' is not supported" }]);
    assert.match(uncheckedLookupsText(list), /Could not check that the records exist for: Second Owner \(2 rows point to User records, which could not be read: sObject type 'User' is not supported\)\. Those rows go on as they are, and Salesforce decides when saving/);
    assert.deepEqual(uncheckedLookups(out, BY, PREFIXES, []), []);
    // without the list, the old behaviour: not found is a problem
    assert.equal(check(t, { refFound: found })[0].status, "problem");
    const page = read("tools/import-records/import-records.js");
    assert.ok(/refUnchecked: refFound\?\.unchecked/.test(page) && /uncheckedLookupsText\(S\.unchecked\)/.test(page));
  });

  // ---------- 4. inheritWas never shows a wrong number ----------
  await test("row numbers: only a row with exactly the cells of one old row keeps its number; edited, added and equal rows have none; an unchanged table keeps all", () => {
    const mk = (rows) => ({ header: ["Name", "Country", "Phone"], delimiter: ",", dataRows: rows.length, emptyRows: 0, rows: rows.map((r, i) => ({ no: i + 2, cells: r.cells, empty: false, ...(r.was !== undefined ? { was: r.was } : {}) })) });
    const R = (cells, was) => ({ cells, was });
    const old = mk([R(["a", "DE", "1"], 10), R(["b", "DE", "2"], 11), R(["c", "DE", "3"], 12), R(["d", "DE", "4"], 13)]);
    const was = (rows) => { const f = mk(rows); inheritWas(old, f); return f.rows.map((r) => r.was); };
    assert.deepEqual(was([R(["a2", "DE", "1"]), R(["c2", "DE", "3"]), R(["d", "DE", "4"])]), [null, null, 13], "edited rows: no number, even when a phone number is the same");
    assert.deepEqual(was([R(["a2", "DE", "11"]), R(["c", "DE", "3"]), R(["d", "DE", "4"])]), [null, 12, 13]);
    assert.deepEqual(was([R(["a", "DE", "1"]), R(["x", "DE", "9"]), R(["c", "DE", "3"]), R(["d", "DE", "4"])]), [10, null, 12, 13], "an added row with the same country is not the deleted row");
    assert.deepEqual(was([R(["d", "DE", "4"]), R(["c", "DE", "3"]), R(["b", "DE", "2"]), R(["a", "DE", "1"])]), [13, 12, 11, 10], "moved rows are found by their cells");
    assert.deepEqual(was([R(["a", "FR", "2"]), R(["d", "DE", "4"])]), [null, 13], "a row that shares a name with one old row and a phone with another proves nothing");
    // equal rows cannot be told apart: no number for them, unless nothing changed at all
    const dup = mk([R(["a", "DE", "1"], 10), R(["a", "DE", "1"], 11), R(["z", "FR", "5"], 12)]);
    const g = (rows) => { const f = mk(rows); inheritWas(dup, f); return f.rows.map((r) => r.was); };
    assert.deepEqual(g([R(["a", "DE", "1"]), R(["z", "FR", "5"])]), [null, 12]);
    assert.deepEqual(g([R(["a", "DE", "1"]), R(["a", "DE", "1"]), R(["z", "FR", "5"])]), [10, 11, 12], "an unchanged table keeps every number");
    assert.deepEqual(g([R(["z", "FR", "5"]), R(["a", "DE", "1"]), R(["a", "DE", "1"])]), [12, null, null]);
    assert.deepEqual(g([R(["a", "DE", "1"]), R(["a", "DE", "1"]), R(["a", "DE", "1"]), R(["z", "FR", "5"])]), [null, null, null, 12]);
    // a table with nothing in common is a new file; a header that changed is a new file; an old table that was not a take-back does nothing
    const other = mk([R(["q", "IT", "8"])]); inheritWas(old, other); assert.equal(other.rows[0].was, undefined);
    const hdr = mk([R(["a", "DE", "1"])]); hdr.header = ["Name", "Land", "Phone"]; inheritWas(old, hdr); assert.equal(hdr.rows[0].was, undefined);
    const plain = mk([R(["a", "DE", "1"])]); const first = mk([R(["a", "DE", "1"])]); inheritWas(first, plain); assert.equal(plain.rows[0].was, undefined);
  });

  await test("row numbers: a random test of deleted, added, moved and edited rows with equal cells never shows a wrong number", () => {
    let seed = 20261210;
    const rnd = (n) => { seed = (seed * 1664525 + 1013904223) >>> 0; return (seed >>> 8) % n; };
    const COUNTRIES = ["DE", "FR", "US"], PHONES = ["", "+1 555 0100", "+49 30 1"], TIERS = ["Gold", "Silver"];
    let shown = 0, withheld = 0, fresh = 0;
    const header = ["Name", "Country", "Phone", "Tier"], width = header.length; // Name is unique when given; the others have few values on purpose (the same phone number or country in many rows)
    const phone = () => (rnd(4) === 0 ? `+${++fresh}` : PHONES[rnd(3)]);
    const newRow = () => [rnd(5) === 0 ? "" : `n${++fresh}`, COUNTRIES[rnd(3)], phone(), TIERS[rnd(2)]];
    for (let round = 0; round < 4000; round++) {
      const count = 1 + rnd(8), olds = Array.from({ length: count }, (_, i) => ({ cells: newRow(), was: 100 + i }));
      if (rnd(3) === 0) for (let i = 0; i < count - 1; i++) if (rnd(2)) olds[i + 1].cells = [...olds[i].cells]; // rows that are completely equal
      const old = { header, delimiter: ",", rows: olds.map((o, i) => ({ no: i + 2, cells: [...o.cells], empty: false, was: o.was })), dataRows: count, emptyRows: 0 };
      const rows = olds.map((o) => ({ cells: [...o.cells], origin: o.was })); // where each row of the new table really came from (null: added)
      for (let k = 0, ops = rnd(6); k < ops; k++) {
        const op = rnd(4);
        if (op === 0 && rows.length) rows.splice(rnd(rows.length), 1);
        else if (op === 1) rows.splice(rnd(rows.length + 1), 0, { cells: newRow(), origin: null });
        else if (op === 2 && rows.length > 1) { const [r] = rows.splice(rnd(rows.length), 1); rows.splice(rnd(rows.length + 1), 0, r); }
        else if (op === 3 && rows.length) { const r = rows[rnd(rows.length)], col = rnd(width); r.cells = [...r.cells]; r.cells[col] = col === 0 ? `e${++fresh}` : col === 1 ? COUNTRIES[rnd(3)] : col === 2 ? phone() : TIERS[rnd(2)]; }
      }
      if (!rows.length) continue;
      const parsed = readTable(tableToText(header, rows.map((r) => r.cells)), "\t", "created");
      if (!parsed.ok) continue;
      const t = parsed.table;
      assert.equal(t.rows.length, rows.length);
      inheritWas(old, t);
      t.rows.forEach((r, i) => {
        if (r.was === undefined || r.was === null) { withheld++; return; }
        shown++;
        const claimed = old.rows.find((o) => o.was === r.was);
        // right: the number of the row it came from, or of a row that has exactly its cells (rows with equal cells cannot be told apart, and the number leads to a row that reads the same)
        assert.ok(r.was === rows[i].origin || JSON.stringify(claimed.cells) === JSON.stringify(r.cells), `round ${round}: row ${i + 2} claims was ${r.was} but came from ${rows[i].origin}\nold: ${JSON.stringify(old.rows.map((o) => [o.was, o.cells]))}\nnew: ${JSON.stringify(rows.map((x) => [x.origin, x.cells]))}`);
      });
    }
    assert.ok(shown > 3000, `numbers are still shown when certain (${shown} shown, ${withheld} withheld)`);
    assert.ok(withheld > 500, `and withheld when not (${withheld})`);
  });
}

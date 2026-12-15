// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the "Create new records" half of "Import or update records" (tools/import-records/), and the small fixes of the first half.
// Synthetic data only. Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { ALLOW_KEY, useDevStorage } from "../shared/menu-settings.js";
import { TOOLS } from "../shared/tool-list.js";
import { planCreate, savePlan, WriteError } from "../shared/org-write.js";
import { createFakeOrg, fakeDescribe, fakeId } from "../dev/fake-org.js";
import {
  readTable, listFields, matchColumns, mappingProblems, checkRows, checkFixed, convertNumber, rowsToSend, mayPreview, rowOutcomes, outcomeCounts, resultsCsv, notSavedCsv, tableFromNotSaved,
  takeBackSet, createNotices, findRepeats, existingNoticeText, repeatNoticeText, referencedIds, inheritWas, tableToText, ownCells, shortRowsText, NOT_SAVED, summarizeCheck, endSentence, unusedColumnsLine, UNKNOWN_ROW_SHORT,
} from "../tools/import-records/import-records-logic.js";
import { readReferenced } from "../tools/import-records/import-records-read.js";
import { demoApi, sampleText, DEMO_HINTS, demoMode, demoObject, demoId, SPECIAL } from "../tools/import-records/import-records-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(path.join(here, "..", f), "utf-8");
const A = (n) => demoId("001", n);
const tsv = (rows) => rows.map((r) => r.map((c) => (/[\t"\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join("\t")).join("\n");
const tableOf = (rows) => { const r = readTable(tsv(rows), undefined, "created"); assert.ok(r.ok, r.error); return r.table; };

// a describe the way Salesforce gives it: Name required, owner defaulted, Id and stamps not createable, one field not createable, a lookup, a checkbox that defaults to true
const D = fakeDescribe("Account", "Account", "001");
D.fields.push(
  { name: "Locked__c", label: "Locked", type: "string", updateable: true, createable: false, nillable: true, defaultedOnCreate: false, length: 20, queryable: true },
  { name: "Active__c", label: "Active", type: "boolean", updateable: true, createable: true, nillable: false, defaultedOnCreate: true, queryable: true },
  { name: "Parent__c", label: "Parent", type: "reference", referenceTo: ["Account"], updateable: true, createable: true, nillable: true, defaultedOnCreate: false, queryable: true },
  { name: "Tier__c", label: "Tier", type: "picklist", updateable: true, createable: true, nillable: false, defaultedOnCreate: false, queryable: true, picklistValues: [{ value: "Gold", label: "Gold", active: true }] },
);
const FIELDS = listFields(D, "create"), BY = new Map(FIELDS.map((f) => [f.name, f]));
const PREFIXES = new Map([["Account", "001"], ["User", "005"]]);
const mapFor = (header) => matchColumns(header, FIELDS, "account id", "create");
function ctxFor(t, extra = {}) {
  const mapping = extra.mapping || mapFor(t.header);
  return { mode: "create", table: t, mapping, fieldsByName: BY, choices: { blanks: "leave", dates: {}, numbers: {}, zone: "UTC" }, keyPrefix: "001", objectLabel: "Account", existing: null, refPrefixes: PREFIXES, refFound: null, ...extra, mapping };
}
const checkC = (rows, extra = {}) => { const t = tableOf(rows); return { t, out: checkRows(t, ctxFor(t, extra)) }; };
const withTier = (rows) => rows; // Tier__c is required in this describe: every sample table below has a "Tier" column

export async function run(test) {
  console.log("import or update records: create new records");

  // ---------- hostile first ----------
  await test("create: an Id smuggled in as a field is never sent: the Id column is not a field, 'Id' cannot be matched by hand, and planCreate refuses it anyway", async () => {
    const { t, out } = checkC([["Account Id", "Account Name", "Tier"], [A(1), "ZZ New A", "Gold"]]);
    assert.equal(mapFor(t.header).idCol, 0);
    assert.deepEqual(Object.keys(out[0].values).sort(), ["Name", "Tier__c"], "the Id is not among the values");
    assert.equal(out[0].looksExisting, true);
    assert.equal(rowsToSend(out, "create")[0].id, null, "a new record has no Id to send");
    assert.ok(!FIELDS.some((f) => f.name === "Id"), "Id is not offered as a field");
    useDevStorage({ async get() { return { [ALLOW_KEY]: true }; }, async set() {} });
    try {
      const org = createFakeOrg();
      await assert.rejects(() => planCreate(org.api, { object: "Account", records: [{ Id: A(1), Name: "x" }] }), (e) => e instanceof WriteError && e.code === "BAD_FIELD");
      await assert.rejects(() => planCreate(org.api, { object: "Account", records: [{ Name: "x", attributes: { type: "User" } }] }), (e) => e instanceof WriteError);
      assert.equal(org.sends().length, 0);
    } finally { useDevStorage(null); }
  });

  await test("create: only fields the person may set on a new record (createable) are offered; the others say why and a column for them is not used", () => {
    const locked = FIELDS.find((f) => f.name === "Locked__c");
    assert.equal(locked.changeable, false); assert.match(locked.why, /new record.*read only/);
    for (const n of ["CreatedDate", "SystemModstamp"]) assert.equal(FIELDS.find((f) => f.name === n).changeable, false, n);
    const m = mapFor(["Account Name", "Locked", "Created Date"]);
    assert.deepEqual(m.fieldOf, ["Name", "", ""]);
    assert.match(m.notes[1], /cannot be set: Salesforce does not let a new record/);
    const update = listFields(D, "update");
    assert.equal(update.find((f) => f.name === "Locked__c").changeable, true, "the update side still uses updateable");
    const { out } = checkC([["Account Name", "Locked", "Tier"], ["ZZ", "x", "Gold"]]);
    assert.deepEqual(out[0].values, { Name: "ZZ", Tier__c: "Gold" });
  });

  await test("create: required fields with neither a column nor a fixed value are named before the check; a fixed value satisfies one; no Id column is needed", () => {
    assert.deepEqual(FIELDS.filter((f) => f.required).map((f) => f.name).sort(), ["Name", "Tier__c"], "createable, not nillable, no default on create, not a checkbox (OwnerId has a default, Active__c is a checkbox)");
    const m = mapFor(["Phone"]);
    const p = mappingProblems(m, ["Phone"], BY, [], "create");
    assert.equal(p.length, 2); assert.match(p.join(" "), /Account Name is required for a new record, and it has no column and no value set for every row/); assert.match(p.join(" "), /Tier is required/);
    assert.deepEqual(mappingProblems(mapFor(["Account Name"]), ["Account Name"], BY, [{ field: "Tier__c" }], "create"), []);
    assert.deepEqual(mappingProblems(mapFor(["Account Name", "Tier"]), ["Account Name", "Tier"], BY, [], "create"), [], "no Id column is needed");
    assert.match(mappingProblems(mapFor(["Account Name", "Tier"]), ["Account Name", "Tier"], BY, [], "update").join(" "), /Choose the column that holds the record Id/);
    assert.match(mappingProblems(mapFor(["Phone"]), ["Phone"], BY, [{ field: "Name" }, { field: "Tier__c" }, { field: "Phone" }], "create").join(" "), /Phone is set to one value for every row and is also matched/);
  });

  await test("create: an empty cell is 'not set' (a problem only in a required field); an empty or missing checkbox is left out, not false; an explicit false is sent as typed", () => {
    const { out } = checkC([["Account Name", "Phone", "Active", "Tier"], ["A", "", "", "Gold"], ["B", "1", "no", "Gold"], ["C", "1", "yes", ""], ["", "1", "", "Gold"]]);
    assert.deepEqual(out[0].values, { Name: "A", Tier__c: "Gold" }, "blank phone and blank checkbox are not in the record at all");
    assert.equal(out[1].values.Active__c, false);
    assert.equal(out[2].status, "problem"); assert.match(out[2].problems.join(" "), /Tier: is required for a new record, and the cell is empty/);
    assert.equal(out[3].status, "problem"); assert.match(out[3].problems.join(" "), /Account Name: is required/);
    assert.ok(Object.values(out).every((r) => !("Partner" in r.values)));
    const short = readTable("Account Name\tTier\tPhone\nX\tGold\nY", undefined, "created").table;
    const s = checkRows(short, ctxFor(short));
    assert.equal(s[0].status, "ready"); assert.ok(s[0].notes.some((n) => /no cell for "Phone".*not set/.test(n)));
    assert.equal(s[1].status, "problem"); assert.match(s[1].problems[0], /no cell for "Tier", and it is required for a new record/);
  });

  await test("create: rows that hold the Id of a record of this kind are named and need a yes; the Id column is not used; the sentence says so", () => {
    const { out } = checkC([["Id", "Account Name", "Tier"], [A(1), "ZZ", "Gold"], ["", "ZZ2", "Gold"], ["not an id", "ZZ3", "Gold"], [demoId("003", 1), "ZZ4", "Gold"]]);
    assert.deepEqual(out.map((r) => !!r.looksExisting), [true, false, false, false], "only the Id of this kind counts (right shape and prefix)");
    assert.ok(out.every((r) => r.status === "ready"), "an Id column never makes a row a problem when creating");
    const n = createNotices(out);
    assert.deepEqual(n.existing.map((x) => x.no), [2]);
    const text = existingNoticeText(n, "Account", 1);
    assert.match(text, /1 row holds the Id of a record of this kind \(Account\) \(row 2\)/); assert.match(text, /look like records that already exist/); assert.match(text, /a second time/); assert.match(text, /1 of those rows has an Id that is in your org right now/); assert.match(text, /in the column "Id"/);
    assert.match(existingNoticeText(n, "Account", 0), /none of those Ids was found/);
    assert.deepEqual(mayPreview({ problem: 0, ready: 4 }, false, n, {}).ok, false);
    assert.match(mayPreview({ problem: 0, ready: 4 }, false, n, {}).why, /looks like a record that already exists/);
    assert.equal(mayPreview({ problem: 0, ready: 4 }, false, n, { existing: true }).ok, true);
  });

  await test("create: two rows that are completely equal are pointed out with their row numbers and need a yes; rows that differ in one cell are not equal", () => {
    const { out } = checkC([["Account Name", "Phone", "Tier"], ["A", "1", "Gold"], ["B", "1", "Gold"], ["A", "1", "Gold"], ["A", "2", "Gold"], ["A", "1", "Gold"]]);
    const g = findRepeats(out);
    assert.deepEqual(g, [{ nos: [2, 4, 6] }]);
    const n = createNotices(out);
    const t = repeatNoticeText(n, (no) => (no === 6 ? "6 (was 9)" : String(no)));
    assert.match(t, /Some rows are completely equal: rows 2, 4, 6 \(was 9\)/); assert.match(t, /2 more records/); assert.match(t, /Nothing is ever sent twice by itself/);
    assert.equal(mayPreview({ problem: 0, ready: 5 }, false, n, { existing: true }).ok, false);
    assert.equal(mayPreview({ problem: 0, ready: 5 }, false, n, { repeats: true }).ok, true);
    // a row with a problem is not counted as equal to anything
    const bad = checkC([["Account Name", "Tier"], ["A", "Nope"], ["A", "Nope"]]);
    assert.deepEqual(findRepeats(bad.out), []);
  });

  await test("create: a lookup cell must be the Id of an allowed kind of record and must exist; each row is told which is missing; names are not looked up", async () => {
    const t = tableOf([["Account Name", "Tier", "Parent"], ["A", "Gold", A(5)], ["B", "Gold", A(6)], ["C", "Gold", "Acme Inc"], ["D", "Gold", demoId("003", 1)], ["E", "Gold", ""]]);
    const first = checkRows(t, ctxFor(t));
    assert.match(first[2].problems.join(" "), /Parent: needs the Id of a record \(15 or 18 letters and digits\), not "Acme Inc"/);
    assert.match(first[3].problems.join(" "), /needs the Id of a Account record, and 003.* is another kind. Names of related records are not looked up/);
    const wanted = referencedIds(first, BY, PREFIXES);
    assert.deepEqual([...wanted.keys()], ["Account"]); assert.deepEqual(wanted.get("Account").sort(), [A(5), A(6)]);
    const asked = [];
    const api = { async query(q) { asked.push(q); return { records: [{ Id: A(5) }] }; } };
    const found = await readReferenced(api, wanted);
    assert.ok(asked.every((q) => /^SELECT Id FROM Account WHERE Id IN \(/.test(q)));
    const out = checkRows(t, ctxFor(t, { refFound: found }));
    assert.equal(out[0].status, "ready");
    assert.equal(out[1].status, "problem"); assert.match(out[1].problems.join(" "), new RegExp(`Parent: the record ${A(6)} was not found in your org`));
    assert.equal(out[4].status, "ready", "an empty lookup is simply not set");
    assert.equal(await readReferenced({ query: () => assert.fail("stale") }, wanted, { isStale: () => true }), null);
    // an Id of a kind whose prefix this page does not know cannot be vouched for
    const odd = checkRows(t, ctxFor(t, { refPrefixes: new Map([["User", "005"]]) }));
    assert.match(odd[0].problems.join(" "), /not one this tool can check/);
  });

  // ---------- real preview and save against the fake org ----------
  const asDev = async (fn) => { useDevStorage({ async get() { return { [ALLOW_KEY]: true }; }, async set() {} }); try { await fn(); } finally { useDevStorage(null); } };

  await test("create: each row of the file gets one true result with its row number; new Ids are in the download; refusals show Salesforce's own message; a duplicate rule is not bypassed", async () => asDev(async () => {
    const org = createFakeOrg({ refuse: (rec, values) => (values.Name === "DUP" ? { statusCode: "DUPLICATES_DETECTED", message: "Use one of these records?", fields: [] } : values.Phone === "BAD" ? { statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "Phone must be real.", fields: ["Phone"] } : null) });
    org.describes.Account = D;
    const t = tableOf([["Account Name", "Phone", "Tier"], ["ZZ One", "1", "Gold"], ["DUP", "2", "Gold"], ["ZZ Bad", "BAD", "Gold"], ["", "5", "Gold"], ["ZZ Two", "", "Gold"]]);
    const checked = checkRows(t, ctxFor(t));
    const sent = rowsToSend(checked, "create");
    assert.deepEqual(sent.map((s) => s.no), [2, 3, 4, 6]);
    const plan = await planCreate(org.api, { object: "Account", records: sent.map((s) => s.values) });
    assert.equal(plan.kind, "create"); assert.equal(plan.counts.toSave, 4);
    const result = await savePlan(plan, { count: "4", orgName: "" });
    const outs = rowOutcomes(t, checked, sent, plan, result, true, { mode: "create", object: "Account", nameField: "Name" });
    assert.deepEqual(outs.map((o) => [o.no, o.status]), [[2, "created"], [3, "salesforce"], [4, "salesforce"], [5, "leftout"], [6, "created"]]);
    assert.equal(outs.length, t.rows.length, "a result for every row");
    assert.ok(outs[0].newId && /^001/.test(outs[0].newId) && outs[4].newId && outs[0].newId !== outs[4].newId);
    assert.equal(outs[1].newId, "");
    assert.match(outs[1].says, /Use one of these records\?/); assert.match(outs[1].reason, /does not get around duplicate rules/); assert.match(outs[2].says, /Phone must be real/);
    assert.equal(org.records.size, 2, "only the two accepted rows exist in the org");
    const csv = resultsCsv(t, outs, [], { mode: "create" }).replace(/^﻿/, "").split("\r\n").filter(Boolean);
    assert.equal(csv[0], "Row,Result,New record Id,Reason,Salesforce says,Account Name,Phone,Tier");
    assert.ok(csv[1].startsWith(`2,Created,${outs[0].newId},`)); assert.ok(csv[5].startsWith(`6,Created,${outs[4].newId},`));
    // the file of rows that were not created reads again in "create" mode, with the same columns
    const back = notSavedCsv(t, outs, takeBackSet("create")).replace(/^﻿/, "");
    assert.equal(back.split("\r\n").filter(Boolean).length, 4);
    const again = readTable(back, undefined, "created");
    assert.ok(again.ok); assert.deepEqual(again.table.header, t.header);
    const second = checkRows(again.table, ctxFor(again.table));
    assert.deepEqual(second.map((r) => r.status), ["ready", "ready", "problem"], "the same rows are judged the same way");
    assert.deepEqual(outcomeCounts(outs), { created: 2, salesforce: 2, leftout: 1 });
    const send = org.sends(); assert.equal(send.length, 1); assert.equal(send[0].method, "POST"); assert.equal(send[0].headers["Sforce-Auto-Assign"], "FALSE");
    assert.ok(!JSON.stringify(send[0].body).includes("allowSave") && !/DuplicateRuleHeader|Sforce-Duplicate/i.test(JSON.stringify(send[0].headers)), "no duplicate-rule bypass");
  }));

  await test("create: a lost answer is 'unknown' with how to look, nothing is sent again, and those rows do not come back by themselves; only a yes brings them back", async () => asDev(async () => {
    const org = createFakeOrg({ script: ["lose"] }); org.describes.Account = D;
    const t = tableOf([["Account Name", "Tier"], ["ZZ One", "Gold"], ["ZZ Two", "Gold"]]);
    const checked = checkRows(t, ctxFor(t));
    const sent = rowsToSend(checked, "create");
    const plan = await planCreate(org.api, { object: "Account", records: sent.map((s) => s.values) });
    const result = await savePlan(plan, { count: "2", orgName: "" });
    assert.equal(org.sends().length, 1, "nothing was sent a second time");
    const outs = rowOutcomes(t, checked, sent, plan, result, false, { mode: "create", object: "Account", nameField: "Name" });
    assert.deepEqual(outs.map((o) => o.status), ["unknown", "unknown"]);
    assert.match(outs[0].reason, /may or may not exist now/); assert.match(outs[0].reason, /SELECT Id, Name, CreatedDate FROM Account WHERE CreatedDate = TODAY/); assert.match(outs[0].reason, /otherwise it would exist twice/);
    assert.ok(outs.every((o) => NOT_SAVED.has(o.status)), "leaving the page still warns about them");
    assert.equal(tableFromNotSaved(t, outs, takeBackSet("create")).rows.length, 0, "not taken back by themselves");
    assert.equal(notSavedCsv(t, outs, takeBackSet("create")).replace(/^﻿/, "").trim(), "Account Name,Tier");
    assert.equal(tableFromNotSaved(t, outs, takeBackSet("create", true)).rows.length, 2, "only after the person says so");
    assert.equal(takeBackSet("update").has("unknown"), true, "updates are unchanged: an update can be read again to find out");
    assert.match(resultsCsv(t, outs, [], { mode: "create" }), /Unknown, check in Salesforce/);
  }));

  await test("create: what is sent is the preview: changes after it are caught by the page (acks, rows, box), and the plan can be saved once", async () => asDev(async () => {
    const org = createFakeOrg(); org.describes.Account = D;
    const plan = await planCreate(org.api, { object: "Account", records: [{ Name: "ZZ", Tier__c: "Gold" }] });
    const mutated = { object: "Account", records: [{ Name: "ZZ", Tier__c: "Gold" }] };
    const copy = JSON.parse(JSON.stringify(plan));
    await assert.rejects(() => savePlan(copy, { count: "1", orgName: "" }), (e) => e.code === "NOT_A_PLAN");
    await savePlan(plan, { count: "1", orgName: "" });
    await assert.rejects(() => savePlan(plan, { count: "1", orgName: "" }), (e) => e.code === "PLAN_USED");
    assert.equal(org.sends().length, 1); assert.ok(mutated);
    const page = read("tools/import-records/import-records.js");
    for (const [name, re] of [["answer about existing rows", /\$\("#ackExisting"\)\.addEventListener\("change"[\s\S]*?closePreview\(/], ["answer about equal rows", /\$\("#ackRepeats"\)\.addEventListener\("change"[\s\S]*?closePreview\(/], ["a new check asks again", /function invalidate[\s\S]*?S\.acks = \{ existing: false, repeats: false, results: false \}/]]) assert.ok(re.test(page), name);
    assert.ok(/rowsToSend\(S\.checked, S\.mode\)/.test(page) && /planCreate\(S\.api, \{ object: S\.object, records: sent\.map/.test(page) && /planUpdate\(S\.api/.test(page));
    assert.ok(!/savePlan/.test(page) && !/\bfetch\(/.test(page));
  }));

  await test("create: planCreate itself blocks a missing required field and a value Salesforce's rules say no to, and names the row", async () => asDev(async () => {
    const org = createFakeOrg(); org.describes.Account = D;
    const plan = await planCreate(org.api, { object: "Account", records: [{ Name: "ZZ" }, { Name: "ZZ", Tier__c: "Gold", Phone: "x".repeat(50) }] });
    assert.deepEqual(plan.rows.map((r) => r.status), ["blocked", "blocked"]);
    assert.match(plan.rows[0].reason, /Required: Tier/); assert.match(plan.rows[1].reason, /longer than/);
  }));

  // ---------- the demo ----------
  await test("create: every demo case behaves as its hint says (fine, required missing, lookup missing, validation, duplicate rule, lost answer, Ids of existing records, equal rows)", async () => asDev(async () => {
    const kinds = DEMO_HINTS.map((h) => h[1]).filter((k) => demoMode(k) === "create");
    assert.deepEqual(kinds, ["new-ok", "new-required", "new-nocolumn", "new-lookup", "new-refused", "new-lost", "new-ids", "new-equal"]);
    const run = async (kind) => {
      const api = demoApi({ fast: true, base: "https://demo.my.salesforce.com" });
      const object = demoObject(kind), d = (await api.get(`/services/data/v${api.apiVersion}/sobjects/${object}/describe/`));
      const fields = listFields(d, "create"), by = new Map(fields.map((f) => [f.name, f]));
      const t = readTable(sampleText(kind), undefined, "created").table;
      const mapping = matchColumns(t.header, fields, d.fields.find((f) => f.name === "Id").label.toLowerCase(), "create");
      const prefixes = new Map([["Account", "001"], ["Contact", "003"], ["User", "005"]]);
      const problems = mappingProblems(mapping, t.header, by, [], "create");
      const base = { mode: "create", fieldsByName: by, mapping, choices: { blanks: "leave", dates: {}, numbers: {}, zone: "UTC" }, keyPrefix: d.keyPrefix, objectLabel: object, existing: null, refPrefixes: prefixes };
      const wanted = referencedIds(checkRows(t, base), by, prefixes);
      const found = wanted.size ? await readReferenced(api, wanted) : null;
      const checked = checkRows(t, { ...base, refFound: found });
      return { api, object, t, problems, checked, sent: rowsToSend(checked, "create"), notices: createNotices(checked) };
    };
    const save = async (r) => { const plan = await planCreate(r.api, { object: r.object, records: r.sent.map((s) => s.values) }); const res = await savePlan(plan, { count: String(plan.confirm.count), orgName: "" }); return rowOutcomes(r.t, r.checked, r.sent, plan, res, true, { mode: "create", object: r.object, nameField: "Name" }); };
    let r = await run("new-ok"); assert.deepEqual(r.problems, []); assert.deepEqual((await save(r)).map((o) => o.status), Array(5).fill("created"));
    r = await run("new-required"); assert.deepEqual(r.checked.map((x) => x.status), ["ready", "problem", "ready"]); assert.match(r.checked[1].problems[0], /Last Name: is required/);
    r = await run("new-nocolumn"); assert.match(r.problems.join(" "), /Close Date is required for a new record, and it has no column/);
    r = await run("new-lookup"); assert.deepEqual(r.checked.map((x) => x.status), ["ready", "problem", "problem", "ready"]); assert.match(r.checked[1].problems[0], /was not found in your org/);
    r = await run("new-refused"); let o = await save(r); assert.deepEqual(o.map((x) => x.status), ["created", "salesforce", "salesforce", "created"]); assert.match(o[1].says, /Phone must be a real number/); assert.match(o[2].says, /Use one of these records\?/); assert.match(o[2].reason, /duplicate rule/);
    r = await run("new-lost"); o = await save(r); assert.deepEqual(o.map((x) => x.status), ["unknown", "unknown"]);
    r = await run("new-ids"); assert.deepEqual(r.notices.existing.map((x) => x.no), [2, 3]);
    r = await run("new-equal"); assert.deepEqual(r.notices.repeats, [{ nos: [2, 4] }]);
    for (const [, kind] of DEMO_HINTS) assert.ok(demoObject(kind) && readTable(sampleText(kind)).ok || kind === "toomany", kind);
  }));

  // ---------- the page ----------
  await test("create: the page has the choice before the rows, plain words, and every part of the way of working is wired", () => {
    const html = read("tools/import-records/import-records.html"), page = read("tools/import-records/import-records.js");
    assert.ok(html.indexOf('name="mode"') < html.indexOf('id="paste"'), "the choice comes before the rows");
    assert.match(html, /Update existing records \(usual\): each row has the record's Id/); assert.match(html, /name="mode" value="update" checked/); assert.match(html, /Create new records/);
    for (const id of ["existingBox", "ackExisting", "repeatBox", "ackRepeats", "ownerNote", "unknownHelp", "takeUnknown", "createNote"]) assert.match(html, new RegExp(`id="${id}"`), id);
    assert.match(html, /An empty cell means "not set"[^<]*Salesforce's own default applies/);
    assert.match(html, /names of related records are not looked up/);
    assert.ok(/function onModeChange[\s\S]*?confirm\(`You have \$\{plural\(S\.table\.dataRows[\s\S]*?clears them/.test(page) && /function switchMode[\s\S]*?clearRows\(\)/.test(page), "changing the way with rows loaded warns and clears them (check and preview are dropped by clearRows)");
    assert.ok(/\$\("#blankChoice"\)\.hidden = c/.test(page), "the blank-cell choice does not appear when creating");
    assert.ok(/if \(creating\(\)\) switchMode\("update"\); \/\/ rows from the query page are for updating only/.test(page));
    assert.ok(/Salesforce's assignment rules do not run/.test(page) && /owned by \$\{who\}/.test(page));
    assert.ok(/newIdCell/.test(page) && /rel: "noopener noreferrer"/.test(page));
    assert.ok(!/innerHTML/.test(page));
    assert.match(TOOLS.find((x) => x.id === "import-records").description, /update or create records/i);
    assert.ok(/\.filter\(\(o\) => \(creating\(\) \? o\.createable : o\.updateable\)/.test(page));
  });

  await test("create: a take-back, an edit of the box and a second take-back keep the row number of the first file in brackets", () => {
    const first = tableOf([["Account Name", "Tier", "Phone"], ["a", "Gold", "1"], ["b", "Gold", "2"], ["c", "Gold", "3"], ["d", "Gold", "4"]]); // rows 2..5
    const back1 = tableFromNotSaved(first, [{ no: 3, status: "refused" }, { no: 4, status: "refused" }, { no: 5, status: "refused" }]);
    assert.deepEqual(back1.rows.map((r) => [r.no, r.was]), [[2, 3], [3, 4], [4, 5]]);
    // nothing was changed in the box: every row keeps its number
    const same = readTable(tableToText(back1.header, back1.rows.map((r) => ownCells(r))), undefined, "created").table;
    inheritWas(back1, same);
    assert.deepEqual(same.rows.map((r) => r.was), [3, 4, 5]);
    // the person edits one cell in the box and reads it again: an edited row cannot be told from a deleted one and an added one, so it has no number; the others keep theirs
    const edited = readTable(tableToText(back1.header, back1.rows.map((r) => ownCells(r))).replace("b\tGold\t2", "b2\tGold\t2"), undefined, "created").table;
    inheritWas(back1, edited);
    assert.deepEqual(edited.rows.map((r) => r.was), [null, 4, 5], "the edited row has no number, never a wrong one");
    const back2 = tableFromNotSaved(edited, [{ no: 3, status: "refused" }, { no: 4, status: "refused" }]);
    assert.deepEqual(back2.rows.map((r) => [r.no, r.was]), [[2, 4], [3, 5]], "never the number of the second table");
    // a row deleted in the box: the others are found by their content
    const gone = readTable("Account Name\tTier\tPhone\nc\tGold\t3\nd\tGold\t4", undefined, "created").table;
    inheritWas(back1, gone);
    assert.deepEqual(gone.rows.map((r) => r.was), [4, 5]);
    // an edit and a deletion at once cannot be told apart safely: no number rather than a wrong one
    const both = readTable("Account Name\tTier\tPhone\nb2\tGold\t2\nd\tGold\t4", undefined, "created").table;
    inheritWas(back1, both);
    assert.deepEqual(both.rows.map((r) => r.was), [null, 5]);
    assert.deepEqual(tableFromNotSaved(both, [{ no: 2, status: "refused" }, { no: 3, status: "refused" }]).rows.map((r) => r.was), [null, 5]);
    // something unrelated is a new file: nothing is invented
    const other = readTable("Account Name\tTier\tPhone\nz\tSilver\t9", undefined, "created").table;
    inheritWas(back1, other);
    assert.equal(other.rows[0].was, undefined);
    assert.ok(/inheritWas\(S\.table, r\.table\)/.test(read("tools/import-records/import-records.js")));
  });

  await test("fixes: the note about short rows has one full stop, '5%' and '$5' name the sign, and a fixed '1.234' says what is unclear and what to type", () => {
    const t = readTable("Id\tName\tPhone\nx\ty", undefined).table;
    assert.ok(/never changes its field\.$/.test(shortRowsText(t)), "the sentence ends in one stop; the page joins parts without adding another");
    const page = read("tools/import-records/import-records.js");
    assert.ok(/map\(\(b\) => b\.replace\(\/\[\.!\?\]\+\$\/, ""\)\)\.join\("\. "\) \+ "\."/.test(page));
    const shown = ["a 1 cell", "x"].map((b) => b.replace(/[.!?]+$/, "")); assert.ok(shown);
    for (const [text, sign] of [["5%", "%"], ["$5", "$"], ["€5", "€"]]) for (const fmt of ["", "dot", "comma"]) {
      const r = convertNumber(text, fmt); assert.equal(r.ok, false);
      assert.ok(r.why.includes(`has the sign "${sign}" in it, which a number cannot hold`), `${text} ${fmt}: ${r.why}`);
    }
    assert.doesNotMatch(convertNumber("abc", "").why, /has the sign/);
    const f = new Map([["AnnualRevenue", { name: "AnnualRevenue", label: "Annual Revenue", type: "currency", changeable: true, precision: 18, scale: 2, nillable: true }]]);
    const one = checkFixed([{ field: "AnnualRevenue", text: "1.234", empty: false }], f).problems.join(" ");
    assert.doesNotMatch(one, /written plainly/);
    assert.match(one, /can be read two ways: as 1234 \(the dot separates thousands\) or as 1 and 234 thousandths/); assert.match(one, /Type 1234 for the first, or 1\.2340/);
    assert.equal(checkFixed([{ field: "AnnualRevenue", text: "1234", empty: false }], f).values.AnnualRevenue, "1234");
    const f4 = new Map([["AnnualRevenue", { ...f.get("AnnualRevenue"), scale: 4 }]]);
    assert.equal(checkFixed([{ field: "AnnualRevenue", text: "1.2340", empty: false }], f4).values.AnnualRevenue, "1.2340");
    assert.match(checkFixed([{ field: "AnnualRevenue", text: "1,234.5", empty: false }], f).problems[0], /not written as a plain number[\s\S]*digits with a dot/);
    assert.match(checkFixed([{ field: "AnnualRevenue", text: "x", empty: true }], f, { mode: "create" }).problems[0], /nothing to empty/);
  });

  await test("create: the files of the tool say it can create, and no longer say it only updates", () => {
    const text = ["README.md", "CLAUDE.md", "docs/tools/import-records.md"].map(read).join("\n");
    assert.ok(!/creating records comes later|never creates records yet|cannot create records yet|updates only/i.test(text + read("tools/import-records/import-records.html") + read("shared/tool-list.js")));
    assert.match(read("README.md"), /Create new records/); assert.match(read("docs/tools/import-records.md"), /Create mode/);
  });
  await test("create: sentences run together get one full stop at the cause, never two", () => {
    assert.equal(endSentence("Failed to fetch"), "Failed to fetch.");
    assert.equal(endSentence("Session expired."), "Session expired.");
    assert.equal(endSentence("Really?"), "Really?");
    assert.equal(endSentence(undefined), "");
    const page = read("tools/import-records/import-records.js");
    assert.ok(/nothing was checked: \$\{endSentence\(e\?\.message \|\| e\)\}/.test(page) && /could not be made: \$\{endSentence\(e\?\.message \|\| e\)\} If you/.test(page));
    assert.ok(!/\$\{e\?\.message \|\| e\}\. /.test(page) && !/\$\{e\?\.message \|\| e\}\$\{/.test(page), "no error text is joined to another sentence without endSentence");
  });

  await test("create: the note after a run says not to create from the results file again; the Unknown help is whole once; unused columns are named in the check", () => {
    const page = read("tools/import-records/import-records.js");
    assert.match(page, /Do not create from this results file again, also not from a copy with its first columns or the Ids taken out, because the page could then not know that the records exist already; the file for another try is the second download\./);
    assert.ok(/creating\(\) && \(counts\.created \|\| 0\) \? " Do not create/.test(page), "only after a run that created records");
    assert.ok(/creating\(\) && o\.status === "unknown" \? UNKNOWN_ROW_SHORT : o\.reason/.test(page), "the row in the table is short, the box above holds the long text");
    assert.match(UNKNOWN_ROW_SHORT, /not known whether this record was created[\s\S]*box above the table/); assert.ok(UNKNOWN_ROW_SHORT.length < 100);
    const t = tableOf([["Account Name", "x"], ["a", "1"]]);
    const csv = resultsCsv(t, [{ no: 2, id: "", status: "unknown", reason: "We do not know whether this record was created: the answer did not arrive. SELECT Id FROM Account", says: "", newId: "" }], [], { mode: "create" });
    assert.match(csv, /SELECT Id FROM Account/, "the results file keeps the long text");
    const header = ["A", "B", "C", "D", "E", "F", "G", "Id"];
    assert.equal(unusedColumnsLine(header, { idCol: 7, fieldOf: { 0: "x" } }), "Columns not used: B, C, D, E, F and 1 more.");
    assert.equal(unusedColumnsLine(["A", "B", "C"], { idCol: -1, fieldOf: { 0: "x", 1: "y", 2: "z" } }), "");
    assert.equal(unusedColumnsLine(["A", "B"], { idCol: -1, fieldOf: { 0: "x" } }), "Column not used: B.");
    assert.equal(unusedColumnsLine(["A", "B", "C"], { idCol: -1, fieldOf: {} }), "Columns not used: A, B and C.");
    assert.equal(unusedColumnsLine(["A", "B", "C", "D", "E", "F", "G", "H"], { idCol: -1, fieldOf: {} }), "Columns not used: A, B, C, D, E and 3 more.");
    assert.ok(/unusedColumnsLine\(S\.table\?\.header, S\.mapping\)/.test(page), "the same line in both ways of working");
  });
}

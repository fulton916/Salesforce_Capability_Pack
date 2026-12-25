// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "What happens if I merge these accounts?". Called from run_tests.mjs with its shared `test` function.
// Made-up accounts are read through a fake org that answers the page's own queries from tables (a very small SOQL reader
// below), so the queries, the reader and the rules are tested together.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { MARK_WORDS, RULES_NOTE, accountIdFrom, accountsFrom, analyze, contactRefusals, copyText, csvName, csvRows, csvText, groupNotCounted, reasonWords, recordStart, ruleFor, shareLosses, skipReason, summaries, NOT_CHECKED, OFF_WORDS, ROW_PARTS } from "../tools/merge-check/merge-check-logic.js";
import { readMergeFacts, splitFields, layoutFields, MAX_ENCODED_QUERY } from "../tools/merge-check/merge-check-read.js";
import { DEMO_SETS, demoFacts, emptyParts } from "../tools/merge-check/merge-check-demo.js";
import { evaluateRule } from "../tools/merge-check/merge-check-formula.js";
import { waitFor, wholePage } from "./page_stub.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const NOW = new Date("2027-01-05T12:00:00.000Z");
const id = (prefix, n) => `${prefix}${String(n).padStart(12, "0")}AAA`;
const [A, B, C] = [id("001", 1), id("001", 2), id("001", 3)];
const [ME, OTHER, THIRD] = [id("005", 1), id("005", 2), id("005", 3)];
const RT = "012000000000000AAA";

const field = (name, label, type = "string", more = {}) => ({ name, label, type, calculated: false, compoundFieldName: null, custom: name.endsWith("__c"), ...more });
const ACCOUNT_FIELDS = [
  field("Id", "Account ID", "id"), field("Name", "Account Name"), field("OwnerId", "Owner ID", "reference", { referenceTo: ["User"] }), field("ParentId", "Parent Account", "reference", { referenceTo: ["Account"] }),
  field("RecordTypeId", "Record Type", "reference", { referenceTo: ["RecordType"] }), field("Phone", "Phone"), field("Site", "Site"), field("Count__c", "Count", "double"), field("Flag__c", "Flag", "boolean"),
  field("BillingAddress", "Billing Address", "address"), field("BillingCity", "Billing City", "string", { compoundFieldName: "BillingAddress" }), field("BillingState", "Billing State", "string", { compoundFieldName: "BillingAddress" }),
  field("Formula__c", "Formula", "string", { calculated: true }), field("Secret__c", "Secret", "encryptedstring"), field("Description", "Description", "textarea"),
  field("CreatedDate", "Created Date", "datetime"), field("LastModifiedDate", "Last Modified", "datetime"),
];
const account = (Id, more) => ({ ...Object.fromEntries(ACCOUNT_FIELDS.map((f) => [f.name, f.type === "boolean" ? false : null])), Id, RecordTypeId: null, ...more });
const CHILDREN = [
  ["Contact", "AccountId"], ["Opportunity", "AccountId"], ["Case", "AccountId"], ["Asset", "AccountId"], ["Asset", "AssetProvidedById"], ["Visit__c", "Account__c"], ["Widget", "AccountId"],
  ["ContactPointEmail", "ParentId"], ["AccountFeed", "ParentId"], ["Account", "ParentId"], ["ExtlRecShrStagedRecord", "RecordId"],
  ["AccountTeamMember", "AccountId"], ["AccountShare", "AccountId"], ["ContentDocumentLink", "LinkedEntityId"], ["Partner", "AccountFromId"], ["Partner", "AccountToId"],
  ["ActivityHistory", "AccountId"], ["Task", "WhatId"], ["ContactChangeEvent", "AccountId"],
].map(([childSObject, f]) => ({ childSObject, field: f }));

function tables() {
  const rows = (...list) => list;
  const child = (f, ...owners) => owners.map((o, i) => ({ Id: id("0XX", i), [f]: o }));
  return {
    Account: [
      account(A, { Name: "Alpha", OwnerId: ME, Phone: "1", Count__c: null, Flag__c: false, BillingCity: "Here", CreatedDate: "2025-05-01T00:00:00.000+0000", LastModifiedDate: "x", Formula__c: "a", Description: "" }),
      account(B, { Name: "Beta", OwnerId: OTHER, Phone: "2", Site: "north", Count__c: 0, BillingCity: "There", CreatedDate: "2024-01-01T00:00:00.000+0000", LastModifiedDate: "y", Formula__c: "b", Secret__c: "***", Description: null }),
      account(C, { Name: "Gamma", OwnerId: ME, Phone: "1", Site: "south", Flag__c: true, BillingCity: "Here", CreatedDate: "2026-01-01T00:00:00.000+0000", Formula__c: "a" }),
    ],
    User: rows({ Id: ME, Name: "Mo Me" }, { Id: OTHER, Name: "Ola Other" }, { Id: THIRD, Name: "Tia Third" }),
    Contact: child("AccountId", A, B, B, C), Opportunity: child("AccountId", B), Case: child("AccountId"), Asset: [...child("AccountId", B), ...child("AssetProvidedById", C)], Visit__c: child("Account__c", B, C),
    Widget: child("AccountId", B), ContactPointEmail: child("ParentId", B), AccountFeed: child("ParentId", B, B), ExtlRecShrStagedRecord: child("RecordId"),
    AccountTeamMember: rows({ AccountId: A, UserId: OTHER, User: { Name: "Ola Other" }, TeamMemberRole: "Rep" }, { AccountId: B, UserId: OTHER, User: { Name: "Ola Other" }, TeamMemberRole: "Boss", Code__c: "K1" },
      { AccountId: B, UserId: THIRD, User: { Name: "Tia Third" }, TeamMemberRole: "Rep" }, { AccountId: C, UserId: THIRD, User: { Name: "Tia Third" }, TeamMemberRole: "Rep" }),
    ObjectTerritory2Association: rows({ ObjectId: A, Territory2Id: "t1", AssociationCause: "Territory2Manual" }, { ObjectId: B, Territory2Id: "t1", AssociationCause: "Territory2Manual" },
      { ObjectId: B, Territory2Id: "t2", AssociationCause: "Territory2Manual" }, { ObjectId: C, Territory2Id: "t3", AssociationCause: "Territory2AssignmentRule" }),
    AccountContactRole: rows({ AccountId: A, ContactId: "c1", Role: "Buyer" }, { AccountId: B, ContactId: "c1", Role: "Buyer" }, { AccountId: B, ContactId: "c1", Role: "Payer", IsPrimary: true }),
    AccountShare: rows({ AccountId: A, UserOrGroupId: THIRD, AccountAccessLevel: "Read", RowCause: "Manual" }, { AccountId: B, UserOrGroupId: THIRD, UserOrGroup: { Name: "Tia Third" }, AccountAccessLevel: "Edit", RowCause: "Manual" }, { AccountId: B, UserOrGroupId: ME, RowCause: "Owner" }),
    ContentDocumentLink: rows({ LinkedEntityId: A, ContentDocumentId: "d1" }, { LinkedEntityId: B, ContentDocumentId: "d1" }, { LinkedEntityId: B, ContentDocumentId: "d2" }, { LinkedEntityId: C, ContentDocumentId: "d2" }),
    CollaborationGroupRecord: rows({ RecordId: C, CollaborationGroupId: "g1" }),
    Partner: rows({ AccountFromId: A, AccountToId: B }, { AccountFromId: B, AccountToId: A }, { AccountFromId: B, AccountToId: id("001", 8) }),
    ProcessInstance: rows({ TargetObjectId: B, Status: "Pending" }, { TargetObjectId: A, Status: "Approved" }),
    AccountContactRelation: rows({ AccountId: B, ContactId: "c9", Contact: { Name: "Ida Indirect" }, IsDirect: false }),
    ValidationRule: rows({ Id: "03d000000000001AAA", Metadata: { errorConditionFormula: "ISBLANK(Phone)" }, ValidationName: "Need_Phone", ErrorMessage: "Phone please", Active: true, EntityDefinition: { QualifiedApiName: "Account" } }),
    UserRecordAccess: [A, B, C].map((RecordId) => ({ UserId: ME, RecordId, HasDeleteAccess: true, HasEditAccess: true })),
  };
}

const LAYOUT = { id: "L1", detailLayoutSections: [{ layoutRows: [{ layoutItems: [
  { editableForUpdate: true, layoutComponents: [{ type: "Field", value: "Phone" }] },
  { editableForUpdate: false, layoutComponents: [{ type: "Field", value: "Site" }] },
  { editableForUpdate: true, layoutComponents: [{ type: "Field", value: "BillingAddress", components: [{ type: "Field", value: "BillingCity" }, { type: "Field", value: "BillingStateCode" }] }] },
] }] }] };

const valueOf = (row, dotted) => dotted.split(".").reduce((x, k) => x?.[k], row);
function select(db, soql) {
  const m = /^SELECT (.+?) FROM (\w+)(?: WHERE (.+?))?(?: GROUP BY (\w+))?(?: LIMIT (\d+))?$/.exec(soql);
  assert.ok(m, `not understood: ${soql}`);
  const [, what, object, where, group] = m;
  if (!db[object]) throw Object.assign(new Error(`sObject type '${object}' is not supported.`), { code: "INVALID_TYPE" });
  const tests = (where ? where.split(" AND ") : []).map((c) => {
    const inn = /^([\w.]+) IN \((.*)\)$/.exec(c);
    if (inn) { const set = inn[2].split(",").map((x) => x.slice(1, -1).slice(0, 15)); return (r) => set.includes(String(valueOf(r, inn[1])).slice(0, 15)); }
    const eq = /^([\w.]+) = ('?)(.*?)\2$/.exec(c);
    assert.ok(eq, `not understood: ${c}`);
    return (r) => valueOf(r, eq[1]) === (eq[2] ? eq[3] : eq[3] === "true");
  });
  const found = db[object].filter((r) => tests.every((t) => t(r)));
  if (what === "COUNT()") return { count: found.length };
  if (group) return { rows: [...new Set(found.map((r) => r[group]))].map((p) => ({ p, n: found.filter((r) => r[group] === p).length })) };
  if (object === "Account") {
    const nest = (r, depth) => (depth && r?.ParentId ? (() => { const p = db.Account.find((x) => x.Id === r.ParentId); return p ? { ParentId: p.ParentId, Parent: nest(p, depth - 1) } : null; })() : null);
    if (what.includes("Parent.")) return { rows: found.map((r) => ({ Id: r.Id, ParentId: r.ParentId, Parent: nest(r, 4) })) };
    if (what !== "FIELDS(ALL)") return { rows: found.map((r) => Object.fromEntries(what.split(", ").map((f) => [f, r[f]]))) };
  }
  return { rows: found };
}

/** `fail`: [[regex over the query or the path, message, code, status]]. `off`: objects the org does not have. */
function fakeOrg({ change = () => {}, children = CHILDREN, off = [], fail = [], noList = false, noLayoutList = false } = {}) {
  const db = tables();
  change(db);
  for (const o of off) delete db[o];
  const org = { queries: [], requests: [], db };
  const json = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  org.fetch = async (url, opts) => {
    assert.ok(!opts?.method && !opts?.body, "only GET");
    const u = new URL(url);
    const q = u.searchParams.get("q");
    org.requests.push(url);
    if (q) org.queries.push(q);
    const bad = fail.find(([re]) => re.test(q || u.pathname));
    if (bad) return json([{ message: bad[1], errorCode: bad[2] || "UNKNOWN_EXCEPTION" }], bad[3] || 500);
    const p = u.pathname;
    if (p === "/services/data/") return json([{ version: "67.0" }]);
    if (p.endsWith("/sobjects/")) return noList ? json([{ message: "down" }], 503) : json({ sobjects: [...Object.keys(db).map((name) => ({ name, label: `${name} label`, keyPrefix: name === "User" ? "005" : name === "Account" ? "001" : undefined }))] });
    if (p.endsWith("/describe/layouts")) return json({ layouts: noLayoutList ? null : [LAYOUT], recordTypeMappings: [{ recordTypeId: RT, layoutId: "L1" }] });
    if (p.endsWith(`/describe/layouts/${RT}`)) return json(LAYOUT);
    if (p.endsWith("/Account/describe/")) return json({ fields: ACCOUNT_FIELDS, childRelationships: children });
    if (p.endsWith("/AccountShare/describe/")) return json({ fields: ["AccountAccessLevel", "OpportunityAccessLevel", "CaseAccessLevel", "ContactAccessLevel"].map((name) => ({ name })) });
    if (p.endsWith("/AccountTeamMember/describe/")) return json({ fields: [{ name: "Code__c", label: "Team code", custom: true, unique: true }] });
    if (p.endsWith("/User/describe/")) return json({ fields: [{ name: "Name", nameField: true }] });
    if (p.endsWith("/Asset/describe/")) return json({ fields: [{ name: "AccountId", label: "Account" }, { name: "AssetProvidedById", label: "Asset Provided By" }] });
    if (p.endsWith("/chatter/users/me")) return json({ id: ME });
    assert.ok(q, `unexpected ${p}`);
    try {
      const r = select(db, q);
      return r.count !== undefined ? json({ done: true, totalSize: r.count, records: [] }) : json({ done: true, totalSize: r.rows.length, records: r.rows });
    } catch (e) {
      if (e.code) return json([{ message: e.message, errorCode: e.code }], 400);
      throw e;
    }
  };
  org.api = new SfApi({ apiHost: "x.example.com", sessionId: "S", fetchImpl: org.fetch });
  return org;
}
const read = (o = {}, ids = [A, B, C], opts = {}) => readMergeFacts(fakeOrg(o).api, { ids }, { now: NOW, ...opts });
const row = (m, name) => m.rows.find((r) => r.name === name);
const lineOf = (m, label, group = "moves") => m.lines.find((l) => l.label === label && l.group === group);
const total = (m, label, group) => lineOf(m, label, group)?.total || 0;
const kind = (object, field, counts, more = {}) => ({ id: `${object}.${field}`, object, field, objectLabel: object, fieldLabel: field, state: "read", counts, ...more });

export async function run(test) {
  const org = fakeOrg();
  const facts = await readMergeFacts(org.api, { ids: [A, B, C] }, { now: NOW });
  const atA = analyze(facts, A);

  await test("merge check: two or three different accounts, 15 and 18 characters of one Id are the same account", () => {
    assert.deepEqual(accountsFrom([A, B, ""]).ids, [A, B]);
    assert.deepEqual(accountsFrom([`https://x.lightning.force.com/lightning/r/Account/${A}/view`, B.slice(0, 15), C]).ids, [A, B.slice(0, 15), C]);
    assert.match(accountsFrom([A, A.slice(0, 15), ""]).problems[1], /same account as Account 1/);
    assert.match(accountsFrom([A, id("003", 1), ""]).problems[1], /not an account/);
    assert.match(accountsFrom([A, "", ""]).problems[1], /at least two/);
    assert.match(accountIdFrom("001000000000001AAB").problem, /typing mistake/);
    assert.match(accountIdFrom("hello").problem, /No record Id/);
  });

  await test("merge check: everything is read with GET, accounts by query, and skipped views and ChangeEvents are never asked", () => {
    assert.ok(org.queries[0].startsWith("SELECT FIELDS(ALL) FROM Account WHERE Id IN ("));
    assert.ok(!org.requests.some((u) => /\/sobjects\/Account\/001/.test(u)), "no record GET");
    assert.ok(!org.queries.some((q) => /ActivityHistory|ChangeEvent|FROM Task|AccountToId IN/.test(q)));
    assert.deepEqual(facts.skipped.map((s) => `${s.object}.${s.field}`).sort(), ["ActivityHistory.AccountId", "Partner.AccountToId", "Task.WhatId"]);
    assert.equal(skipReason("FlowExecutionErrorEvent", "x"), "Salesforce does not let this be counted by account.");
    assert.equal(facts.schema, "sf-merge-check/1");
    assert.equal(facts.names[ME], "Mo Me");
    assert.equal(facts.kinds.find((k) => k.id === "Asset.AssetProvidedById").fieldLabel, "Asset Provided By");
  });

  await test("merge check: switching the kept account reads nothing again", () => {
    const before = org.requests.length;
    const s = summaries(facts);
    analyze(facts, B);
    analyze(facts, C.slice(0, 15));
    assert.equal(org.requests.length, before);
    assert.deepEqual(s.map((x) => x.name), ["Alpha", "Beta", "Gamma"]);
    assert.match(s[1].line, /values? would be lost, \d+ related records? would move/);
    assert.equal(analyze(facts, B.slice(0, 15)).accounts[0].name, "Beta");
  });

  await test("merge check: empty is empty, false and 0 are values, lost counts a field once", () => {
    assert.deepEqual(row(atA, "Phone").cells.map((c) => c.lost), [false, true, false]);
    assert.equal(row(atA, "Count__c").keptEmpty, true, "0 is a value that would be lost");
    assert.equal(row(atA, "Flag__c").lost, true);
    assert.equal(row(atA, "Flag__c").keptEmpty, false, "false is a value, not empty");
    assert.equal(row(atA, "Site").cells.filter((c) => c.lost).length, 2);
    assert.equal(atA.lost, atA.rows.filter((r) => r.lost).length);
    assert.equal(row(atA, "Description"), undefined, "\"\" and null are both empty");
    assert.ok(atA.rows.findIndex((r) => !r.keptEmpty) >= atA.rows.filter((r) => r.keptEmpty).length, "kept-empty rows come first");
  });

  await test("merge check: system fields, compound parents, formulas, encrypted text and the created date", () => {
    for (const n of ["Id", "LastModifiedDate", "CreatedDate", "BillingAddress", "Secret__c", "Formula__c"]) assert.equal(row(atA, n), undefined, n);
    assert.deepEqual(atA.formulas.map((r) => r.name), ["Formula__c"]);
    assert.deepEqual(atA.encrypted.map((f) => f.name), ["Secret__c"]);
    assert.match(atA.createdLine, /Created Date Jan 1, 2024|Created Date Dec 31, 2023/);
    assert.equal(row(atA, "OwnerId").cells[1].text, "Ola Other");
  });

  await test("merge check: the layout of the kept account marks read-only and missing fields, state codes count for the state", () => {
    assert.equal(row(atA, "Phone").layout, "");
    assert.equal(row(atA, "Site").layout, "readonly");
    assert.equal(row(atA, "Count__c").layout, "off");
    assert.equal(row(atA, "BillingCity").layout, "");
    assert.equal(layoutFields(LAYOUT).BillingState, true);
  });

  await test("merge check: a layout list without layouts is read per record type", async () => {
    const f = await read({ noLayoutList: true });
    assert.equal(f.parts.layout.state, "read");
    assert.equal(f.parts.layout.byRecordType[RT].Phone, true);
  });

  await test("merge check: account team, territories, contact roles, files and groups move or are combined", () => {
    assert.equal(total(atA, "Account team members"), 1, "Third once");
    assert.equal(total(atA, "Account team members", "removed"), 1, "Other is already on the kept team");
    assert.equal(total(atA, "Account team members", "combined"), 1, "Third on both duplicates");
    assert.equal(total(atA, "Territories assigned by hand"), 1);
    assert.equal(total(atA, "Territories assigned by hand", "combined"), 1);
    assert.equal(total(atA, "Territories assigned by a rule", "unsure"), 1);
    assert.equal(total(atA, "Contact roles"), 1);
    assert.equal(total(atA, "Contact roles", "combined"), 1);
    assert.equal(total(atA, "Files"), 1);
    assert.equal(total(atA, "Files", "combined"), 2);
    assert.equal(total(atA, "Chatter group records"), 1);
    assert.ok(atA.checks.some((c) => /Primary tick was gone/.test(c)));
  });

  await test("merge check: partners with the kept account are deleted, shares and approvals of duplicates are removed", () => {
    assert.equal(total(atA, "Partner rows with the kept account", "removed"), 2);
    assert.equal(total(atA, "Partner rows"), 1);
    assert.equal(total(atA, "Manual shares", "removed"), 1, "the kept account's own share is not counted");
    assert.equal(total(atA, "Approval processes", "removed"), 1);
    assert.ok(atA.checks.some((c) => /Tia Third/.test(c)) && atA.checks.some((c) => /1 pending approval/.test(c)));
    assert.equal(total(atA, "Related contacts (not direct)"), 1);
  });

  await test("merge check: kinds move, are removed or are left behind; the kept account's own records are not counted", () => {
    assert.equal(total(atA, "Contact label"), 3);
    assert.equal(total(atA, "Contact label") + total(analyze(facts, B), "Contact label"), 3 + 2);
    assert.equal(lineOf(atA, "Visit__c label").tested, true);
    assert.equal(lineOf(atA, "Widget label").tested, false);
    assert.match(lineOf(atA, "Widget label").what, /Expected to move/);
    assert.equal(total(atA, "ContactPointEmail label", "stays"), 1);
    assert.equal(total(atA, "Chatter posts and tracked changes", "removed"), 2);
    assert.ok(atA.zeros.includes("Case label") && atA.zeros.includes("Child accounts"));
    assert.equal(ruleFor("Opportunity", "AccountId").tested, true);
    assert.equal(ruleFor("ServiceAppointment", "ParentRecordId").group, "stays");
    assert.equal(ruleFor("Contact", "Other__c").tested, false);
  });

  await test("merge check: nothing refused here, the rules and access are listed", () => {
    assert.deepEqual(atA.blockers, []);
    assert.equal(atA.partial, false, atA.gaps.join(" "));
    assert.ok(atA.checks.some((c) => /checks 1 active validation rule on the kept account.*"Validation rules on the kept account"/.test(c)));
    assert.ok(!atA.checks.some((c) => /Need_Phone/.test(c)), "no duplicated list");
    assert.ok(atA.checks[0].startsWith("A merge cannot be undone."));
  });

  await test("merge check: a unique team field is refused only for a user who is not on the kept team", () => {
    assert.ok(!atA.blockers.length, "Other (with the code) is already on Alpha's team");
    assert.match(analyze(facts, C).blockers.join(" "), /Ola Other on the account team of Beta .*Team code.*DUPLICATE_VALUE/);
  });

  await test("merge check: the kept account below a duplicate is refused, the other way round is not; long chains are followed", async () => {
    const parent = (db, child, p) => { db.Account.find((a) => a.Id === child).ParentId = p; };
    const chain = (db, n, top) => {
      let last = A;
      for (let i = 0; i < n; i++) { const x = id("001", 100 + i); db.Account.push(account(x, { Name: `P${i}` })); parent(db, last, x); last = x; }
      if (top) parent(db, last, top);
    };
    const f = await read({ change: (db) => chain(db, 12, B) });
    assert.equal(f.parts.hierarchy.chains[A].above.length, 13);
    assert.match(analyze(f, A).blockers.join(" "), /Alpha is below Beta.*does not help/);
    assert.deepEqual(analyze(f, B).blockers.filter((b) => /below/.test(b)), []);
    const loop = await read({ change: (db) => chain(db, 2, A) });
    assert.equal(loop.parts.hierarchy.chains[A].end, "loop");
    const deep = await read({ change: (db) => chain(db, 60) });
    assert.equal(deep.parts.hierarchy.chains[A].end, "limit");
    assert.ok(analyze(deep, A).gaps.some((g) => /50 levels/.test(g)));
    const hidden = await read({ change: (db) => parent(db, A, id("001", 99)) });
    assert.equal(hidden.parts.hierarchy.chains[A].end, "hidden");
    assert.ok(analyze(hidden, A).partial);
  });

  await test("merge check: related contacts and external share records refuse the merge", () => {
    const rows = [{ accountId: A, contactId: "c", contactName: "Jo", direct: true }, { accountId: B.slice(0, 15), contactId: "c", contactName: "Jo", direct: false }, { accountId: C, contactId: "d", contactName: "Di", direct: false }];
    assert.deepEqual(contactRefusals(rows, [A, B, C]), [{ contactId: "c", name: "Jo", accounts: [A, B], remove: [B], direct: A }]);
    const f = { ...facts, parts: { ...facts.parts, relations: { state: "read", rows } }, kinds: [kind("ExtlRecShrStagedRecord", "RecordId", { [A]: 1, [B]: 1 })] };
    const m = analyze(f, A);
    assert.match(m.blockers.join(" "), /Jo is related to Alpha and Beta\. Remove the contact's relationship with Beta first/);
    assert.match(m.blockers.join(" "), /Salesforce refuses to merge accounts related to the same contact \(MERGE_FAILED\), even when a relationship is inactive\. Jo is related to/);
    assert.match(m.blockers.join(" "), /external record share staged record.*DUPLICATE_VALUE/);
    assert.match(analyze(f, C).blockers.join(" "), /Alpha and Beta each have an external record share staged record/, "refused whichever is kept");
  });

  await test("merge check: the measured related contacts cases: refused or not, what to remove, what moves", () => {
    const at = (accountId, direct = false) => ({ accountId, contactId: "c", contactName: "Jo", direct });
    const run = (...rows) => analyze({ ...facts, parts: { ...facts.parts, relations: { state: "read", rows } } }, A);
    const first = (who, own) => `Remove the contact's relationship with ${who} first (${own} is the contact's own account).`;
    const allButOne = (who) => `Remove the contact's relationship with all but one of them first (${who}).`;
    const none = "Related contacts (Contacts to Multiple Accounts)";
    for (const [name, rows, fix] of [
      ["1: direct on kept, indirect on duplicate", [at(A, true), at(B)], first("Beta", "Alpha")],
      ["2: direct on duplicate, indirect on kept", [at(A), at(B, true)], first("Alpha", "Beta")],
      ["3: indirect on both", [at(A), at(B)], allButOne("Alpha and Beta")],
      ["4a: two duplicates, direct on one", [at(B, true), at(C)], first("Gamma", "Beta")],
      ["4b: two duplicates, indirect on both", [at(B), at(C)], allButOne("Beta and Gamma")],
    ]) {
      const m = run(...rows);
      const refusals = m.blockers.filter((b) => b.includes("same contact"));
      assert.equal(refusals.length, 1, name);
      assert.ok(refusals[0].endsWith(fix), `${name}: ${refusals[0]}`);
      assert.equal(lineOf(m, "Related contacts (not direct)"), undefined, name);
      assert.ok(!m.zeros.includes(none), `${name}: not "none on the duplicates"`);
    }
    const one = run(at(B));
    assert.ok(!one.blockers.some((b) => b.includes("same contact")), "5: on one duplicate only");
    const line = lineOf(one, "Related contacts (not direct)", "moves");
    assert.deepEqual([line.total, line.tested, line.what], [1, true, "Move to the kept account, with their roles."]);
    assert.ok(!run(at(B, true)).zeros.includes(none), "only a direct row on a duplicate");
    assert.ok(run(at(A)).zeros.includes(none), "only the kept account has a row");
  });

  await test("merge check: Salesforce says person and partner accounts can be refused", () => {
    const with_ = (n, v) => ({ ...facts, accounts: facts.accounts.map((a, i) => (i === n ? { ...a, values: { ...a.values, ...v } } : a)) });
    assert.match(analyze(with_(1, { IsPersonAccount: true }), A).blockers.join(" "), /Salesforce says business accounts and person accounts/);
    assert.match(analyze(with_(1, { IsPartner: true }), A).blockers.join(" "), /partner account must be the one you keep/);
    assert.deepEqual(analyze(with_(1, { IsPartner: true }), B).blockers.filter((b) => /partner account/.test(b)), []);
  });

  await test("merge check: a read that fails is named, never a 0 or an all-clear", async () => {
    const f = await read({ fail: [[/FROM Case WHERE/, "no", "INSUFFICIENT_ACCESS"], [/FROM ContentDocumentLink/, "boom"], [/describe\/layouts/, "x"], [/FROM ValidationRule/, "x"], [/FROM UserRecordAccess/, "x"], [/Parent\.ParentId/, "x"], [/FROM User WHERE/, "x"]] });
    const m = analyze(f, A);
    assert.ok(m.partial && m.headline.text.startsWith("This is not a full answer."));
    for (const re of [/2 kinds of record could not be counted/, /page layout/, /validation rules/, /delete the duplicates/, /hierarchy/, /names of linked records/]) assert.ok(m.gaps.some((g) => re.test(g)), String(re));
    assert.deepEqual(m.notCounted.map((n) => n.what).sort(), ["Case label", "Files"]);
    assert.ok(!m.zeros.includes("Case label") && !m.zeros.includes("Files") && !m.lines.some((l) => l.label === "Files"));
    assert.ok(m.rows.every((r) => !r.layout), "marks nothing");
    assert.match(summaries(f)[0].line, /at least .*not a full answer/);
    assert.ok(m.raws.some((r) => /boom/.test(r)));
  });

  await test("merge check: a refused GROUP BY is counted one account at a time", async () => {
    const o = fakeOrg({ fail: [[/FROM Contact WHERE AccountId IN .*GROUP BY/, "no", "MALFORMED_QUERY", 400]] });
    const f = await readMergeFacts(o.api, { ids: [A, B] }, { now: NOW });
    assert.deepEqual(f.kinds.find((k) => k.id === "Contact.AccountId").counts, { [A]: 1, [B]: 2 });
    assert.equal(o.queries.filter((q) => q.startsWith("SELECT COUNT() FROM Contact")).length, 2);
    const other = await read({ fail: [[/FROM Contact WHERE/, "no", "INVALID_TYPE_FOR_OPERATION", 400]] });
    assert.equal(other.kinds.find((k) => k.id === "Contact.AccountId").state, "unreadable");
  });

  await test("merge check: a feature that is not there is off, with or without the object list", async () => {
    for (const noList of [false, true]) {
      const f = await read({ off: ["AccountContactRelation", "AccountTeamMember"], noList });
      assert.equal(f.parts.relations.state, "off");
      assert.equal(f.parts.team.state, "off");
      assert.deepEqual(analyze(f, A).gaps, [], "off is not a failure");
    }
  });

  await test("merge check: Stop leaves the rest named as not read", async () => {
    let stop = false;
    const f = await read({}, [A, B], { progress: (t) => { if (/\(2 of/.test(t)) stop = true; }, shouldStop: () => stop });
    assert.ok(f.stopped);
    const m = analyze(f, A);
    assert.ok(m.partial && m.notCounted.some((n) => n.stopped && /you pressed Stop/.test(n.why)));
    assert.equal(reasonWords({ state: "stopped" }), "you pressed Stop before it was read");
  });

  await test("merge check: 401 stops everything, a missing account is named, bad Ids are never sent", async () => {
    await assert.rejects(() => read({ fail: [[/FROM Case WHERE/, "gone", "INVALID_SESSION_ID", 401]] }), (e) => e.status === 401);
    await assert.rejects(() => read({ fail: [[/\/sobjects\/$/, "gone", "INVALID_SESSION_ID", 401]] }), (e) => e.status === 401);
    await assert.rejects(() => read({}, [A, id("001", 50)]), /Account 2 \(001000000000050AAA\) was not found/);
    const o = fakeOrg();
    await assert.rejects(() => readMergeFacts(o.api, { ids: [A, "001' OR '"] }), /two or three account Ids/);
    assert.equal(o.requests.length, 0);
  });

  await test("merge check: a refused FIELDS(ALL) asks by name under the address limit, and a missing group is named", async () => {
    const api = fakeOrg().api;
    const names = Array.from({ length: 900 }, (_, i) => `A_rather_long_custom_field_name_${i}__c`);
    const groups = splitFields(api, [A, B, C], names);
    assert.ok(groups.length > 1);
    assert.deepEqual(groups.flat(), names);
    for (const g of groups) assert.ok(`/services/data/v${api.apiVersion}/query/?q=${encodeURIComponent(`SELECT Id, ${g.join(", ")} FROM Account WHERE Id IN ('${A}','${B}','${C}') LIMIT 3`)}`.length <= MAX_ENCODED_QUERY);
    const f = await read({ fail: [[/FIELDS\(ALL\)/, "too many", "MALFORMED_QUERY", 400]] });
    assert.deepEqual(f.notReturned, []);
    assert.equal(f.accounts[1].values.Site, "north");
    const gone = await read({ change: (db) => { delete db.Account[1].Site; } });
    assert.deepEqual(gone.notReturned, ["Site"]);
    const m = analyze(gone, A);
    assert.equal(row(m, "Site"), undefined);
    assert.ok(m.partial && m.gaps.some((g) => /did not return: Site/.test(g)));
  });

  await test("merge check: a merged account below another one is not counted as a child account that moves", async () => {
    const below = (child, parent) => (db) => { db.Account.find((a) => a.Id === child).ParentId = parent; };
    const extra = (db) => { below(C, B)(db); db.Account.push(account(id("001", 60), { Name: "Kid", ParentId: B })); };
    const f = await read({ change: extra });
    assert.equal(f.kinds.find((k) => k.id === "Account.ParentId").counts[B], 2);
    assert.equal(total(analyze(f, A), "Child accounts"), 1);
    const under = await read({ change: below(A, B) });
    const m = analyze(under, A);
    assert.equal(total(m, "Child accounts"), 0, "the kept account does not move");
    assert.ok(m.zeros.includes("Child accounts"));
  });

  await test("merge check: every part that is off is said in one sentence on the page, in the copy and in the CSV", () => {
    const parts = Object.keys(OFF_WORDS);
    assert.deepEqual(parts.slice().sort(), Object.keys(ROW_PARTS).sort());
    const m = analyze({ ...facts, parts: { ...facts.parts, ...Object.fromEntries(parts.map((p) => [p, { state: "off", object: ROW_PARTS[p].object }])) } }, A);
    assert.deepEqual(m.off, Object.values(OFF_WORDS));
    assert.equal(OFF_WORDS.relations, "Contacts to Multiple Accounts is not turned on in this org (or you cannot see it), so related contacts were not looked at.");
    assert.deepEqual([m.partial, m.gaps, m.notCounted], [false, [], []], "off is not a failure");
    const copy = copyText(m), rows = csvRows(m);
    for (const t of m.off) assert.ok(copy.includes(t) && rows.some((r) => r[0] === "Not checked" && r[1] === t), t);
    for (const p of parts) assert.ok(!m.zeros.includes(ROW_PARTS[p].label), "never a 0");
    assert.match(text("tools", "merge-check", "merge-check.js"), /m\.off\.map/);
  });

  await test("merge check: unread related contacts or team say the refusal could not be checked", async () => {
    const f = await read({ fail: [[/FROM AccountContactRelation/, "x"], [/FROM AccountTeamMember/, "x"]] });
    const m = analyze(f, A);
    for (const re of [/contact related to more than one of these accounts makes Salesforce refuse the merge/, /unique custom field on an account team member makes Salesforce refuse the merge/]) assert.equal(m.gaps.filter((g) => re.test(g)).length, 1, String(re));
    assert.equal(m.raws.filter((r) => /Account team members/.test(r)).length, 1, "the raw text once");
    assert.equal(m.gaps.filter((g) => /could not be counted/.test(g)).length, 1);
    const noDescribe = await read({ fail: [[/AccountTeamMember\/describe/, "x"]] });
    assert.ok(analyze(noDescribe, A).gaps.some((g) => /unique custom field on an account team member makes Salesforce refuse/.test(g)));
  });

  await test("merge check: the staged share record refusal is said once, from AccountId, whichever account is kept", () => {
    const staged = (a, b = a) => ({ ...facts, kinds: [kind("ExtlRecShrStagedRecord", "RecordId", b), kind("ExtlRecShrStagedRecord", "AccountId", a)] });
    const count = (list) => list.filter((t) => /staged record/.test(t)).length;
    assert.equal(count(analyze(staged({ [A]: 1, [B]: 1 }), A).blockers), 1);
    assert.equal(count(analyze(staged({ [A]: 0 }, { [A]: 1, [B]: 1 }), A).blockers), 0, "AccountId decides");
    const two = analyze(staged({ [B]: 1, [C]: 1 }), A);
    assert.equal(count(two.blockers), 1, "the kept account has none");
    assert.ok(two.blockers.some((t) => /Beta and Gamma each have .*refuses the merge \(DUPLICATE_VALUE\)/.test(t)));
    assert.equal(count(two.checks), 0);
    const three = analyze(staged({ [A]: 1, [B]: 1, [C]: 1 }), B).blockers.filter((t) => /staged record/.test(t));
    assert.equal(three.length, 1);
    assert.match(three[0], /Alpha.*Beta.*Gamma|Beta.*Alpha.*Gamma/);
    const one = analyze(staged({ [B]: 1 }), A);
    assert.equal(count([...one.blockers, ...one.checks]), 0);
  });

  await test("merge check: closed opportunities are not called untested, partner rows between duplicates are removed", () => {
    assert.deepEqual(ruleFor("Opportunity", "AccountId"), { group: "moves", what: "Moves to the kept account.", tested: true });
    assert.ok(!NOT_CHECKED.some((t) => /closed opportunit/i.test(t)));
    const f = { ...facts, parts: { ...facts.parts, partners: { state: "read", rows: [{ accountId: B, toId: C }, { accountId: C, toId: B }] } } };
    const line = lineOf(analyze(f, A), "Partner rows between duplicates", "removed");
    assert.deepEqual([line.total, line.tested], [2, true]);
  });

  await test("merge check: the field is named only when more than one lookup of an object is counted", async () => {
    const children = [...CHILDREN, { childSObject: "Task", field: "AccountId" }];
    const f = await read({ children, change: (db) => { db.Task = [{ AccountId: B }]; } });
    const m = analyze(f, A);
    assert.ok(lineOf(m, "Task label"), "Task.WhatId is skipped, so just the object");
    assert.ok(lineOf(m, "Asset label: Asset Provided By") && lineOf(m, "Asset label: Account"));
  });

  await test("merge check: plain labels for admins, the staged share record keeps its own", () => {
    const list = [["AccountFeed", "ParentId", "Chatter posts and tracked changes"], ["EntitySubscription", "ParentId", "Followers"], ["AccountHistory", "AccountId", "Field history"], ["TopicAssignment", "EntityId", "Topics"],
      ["UserDefinedLabelAssignment", "ItemId", "Personal labels"], ["DuplicateRecordItem", "RecordId", "Entries in duplicate record sets"], ["Account", "ParentId", "Child accounts"], ["ExtlRecShrStagedRecord", "AccountId", "ExtlRecShrStagedRecord"]];
    const m = analyze({ ...facts, kinds: list.map(([o, f]) => kind(o, f, { [B]: 1 })) }, A);
    for (const [o, , label] of list) assert.equal(m.lines.find((l) => l.object === o)?.label, label, o);
  });

  await test("merge check: copy text and CSV carry the answer, the lost values and what was not checked", () => {
    const copy = copyText(atA, { orgName: "Example", timeZone: "UTC" });
    for (const t of ["What happens if I merge these accounts? (Example)", "Kept account: Alpha", atA.headline.text, "Phone (Phone): Alpha (kept): 1 | Beta: 2 [Lost]", NOT_CHECKED[0]]) assert.ok(copy.includes(t), t);
    const rows = csvRows(atA);
    for (const s of ["Summary", "Checks", "Fields", "Related records", "Not counted", "Not checked"]) assert.ok(rows.some((r) => r[0] === s), s);
    assert.ok(csvRows(analyze(facts, C)).some((r) => r[0] === "Refusals"));
    assert.deepEqual(rows.find((r) => r[0] === "Fields" && r[2] === "Phone"), ["Fields", "Phone", "Phone", "1", "2", "1", "yes", ""]);
    assert.ok(csvText(atA).startsWith("﻿"));
    for (const t of ["Validation rules on the kept account (1):", RULES_NOTE, '- Need_Phone: Passes. Message: "Phone please". Why: Phone is "1".']) assert.ok(copy.includes(t), t);
    assert.ok(!copy.includes("ISBLANK("), "formulas are only in the CSV");
    assert.deepEqual(rows.filter((r) => r[0] === "Validation rules"), [["Validation rules", "Rule", "Mark", "Message", "Why", "Formula"], ["Validation rules", "Need_Phone", "Passes", "Phone please", 'Phone is "1"', "ISBLANK(Phone)"], ["Validation rules", "Note", RULES_NOTE]]);
    assert.equal(csvName(atA, new Date(2027, 0, 5)), "merge-check-2027-01-05.csv");
    assert.equal(csvName({ partial: true }, new Date(2027, 0, 5)), "merge-check-2027-01-05-not-complete.csv");
  });

  await test("merge check: the three demo sets show a full answer, a refusal that changes with the kept account, and failed reads", () => {
    const [mixed, refused, partial] = DEMO_SETS.map((s) => demoFacts(s.ids, NOW));
    assert.equal(demoFacts([A, id("001", 50)]), null);
    const m = analyze(mixed, mixed.accounts[0].id);
    assert.ok(m.lost && m.moving && !m.blockers.length && !m.partial);
    for (const g of ["moves", "combined", "removed", "stays", "unsure"]) assert.ok(m.lines.some((l) => l.group === g), g);
    const [first, second] = refused.accounts.map((a) => analyze(refused, a.id));
    assert.equal(first.blockers.length, 3);
    assert.equal(second.blockers.length, 1);
    const marksOf = (x) => Object.fromEntries(x.rules.map((r) => [r.name, r.mark]));
    const byAccount = mixed.accounts.map((a) => marksOf(analyze(mixed, a.id)).Big_Revenue_Needs_Staff);
    assert.deepEqual(byAccount, ["pass", "refuse", "unknown"], "switching the kept account changes a mark");
    const all = [mixed, refused, partial].flatMap((s) => s.accounts.flatMap((a) => analyze(s, a.id).rules));
    assert.deepEqual([...new Set(all.map((r) => r.mark))].sort(), ["pass", "refuse", "unknown"]);
    assert.equal([partial].flatMap((s) => s.parts.rules.rows).filter((r) => r.formulaState === "unreadable").length, 1);
    const p = analyze(partial, partial.accounts[0].id);
    assert.ok(p.partial && p.gaps.length > 3);
    assert.equal(demoFacts([...DEMO_SETS[1].ids].reverse()).accounts[0].id, DEMO_SETS[1].ids[1], "the order given is kept");
    assert.ok(Object.keys(emptyParts([A])).includes("layout"));
  });

  await test("merge check: opened on an account, Account 2 is next and there is no error; a wrong record is said by Account 1", () => {
    assert.deepEqual(recordStart(A), { problem: "", focus: 1 });
    assert.deepEqual(recordStart(`https://x.lightning.force.com/lightning/r/Account/${A}/view`), { problem: "", focus: 1 });
    for (const [value, re] of [[id("003", 1), /not an account/], ["001000000000001AAB", /typing mistake/], ["hello", /No record Id/]]) {
      assert.match(recordStart(value).problem, re);
      assert.equal(recordStart(value).focus, 0);
    }
    assert.match(text("tools", "merge-check", "merge-check.js"), /recordStart\(record\)/);
  });

  await test("merge check: the owner is never marked for the layout, and a lookup's label has no \"ID\"", () => {
    assert.deepEqual([row(atA, "OwnerId").layout, row(atA, "OwnerId").label], ["", "Owner"]);
    const readonly = { ...facts, parts: { ...facts.parts, layout: { state: "read", byRecordType: { [RT]: { OwnerId: false } } } } };
    assert.equal(row(analyze(readonly, A), "OwnerId").layout, "");
    assert.ok(copyText(atA).includes("- Owner (OwnerId): ") && csvRows(atA).some((r) => r[0] === "Fields" && r[1] === "Owner" && r[2] === "OwnerId"));
    const m = analyze({ ...facts, kinds: [kind("Asset", "AssetProvidedById", { [B]: 1 }, { multiple: true, fieldLabel: "Asset Provided By ID", objectLabel: "Asset" })] }, A);
    assert.ok(lineOf(m, "Asset: Asset Provided By"));
  });

  await test("merge check: a parent that is one of the merged accounts is not a lost value", () => {
    const with_ = (parents) => ({ ...facts, accounts: facts.accounts.map((a, i) => ({ ...a, values: { ...a.values, ParentId: parents[i] } })) });
    const m = analyze(with_([null, A, null]), A);
    const r = row(m, "ParentId");
    assert.deepEqual([r.lost, r.keptEmpty, r.layout, r.cells[1].lost], [false, false, "", false]);
    assert.equal(r.cells[1].text, "Alpha (an account in this merge)");
    assert.equal(m.lost, atA.lost);
    assert.ok(!copyText(m).includes("(ParentId)"));
    const mixedRow = row(analyze(with_([null, C.slice(0, 15), id("001", 70)]), A), "ParentId");
    assert.deepEqual(mixedRow.cells.map((c) => c.lost), [false, false, true]);
    assert.equal(mixedRow.layout, "off", "a real lost value keeps its mark");
  });

  await test("merge check: the share warning names only those who lose something", async () => {
    const share = (accountId, userOrGroupId, name, levels = {}) => ({ accountId, userOrGroupId, name, levels: { AccountAccessLevel: "Read", OpportunityAccessLevel: "None", CaseAccessLevel: "None", ...levels } });
    const rows = [
      share(B, "u1", "No Share"),
      share(A, "u2", "Same", { AccountAccessLevel: "Edit" }), share(B, "u2", "Same"),
      share(A, "u3", "Less"), share(B, "u3", "Less", { CaseAccessLevel: "Edit" }),
      share(A, "u4", "Own Only"),
      share(A, "u5", "Contact", { ContactAccessLevel: "Read" }), share(B, "u5", "Contact", { ContactAccessLevel: "All" }),
    ];
    assert.deepEqual(shareLosses(rows, A), { none: ["No Share"], more: ["Less", "Contact"], both: ["Same", "Less", "Contact"] });
    const m = analyze({ ...facts, parts: { ...facts.parts, shares: { state: "read", rows } } }, A);
    assert.ok(m.checks.some((c) => /lose the access shared by hand on a duplicate: No Share\. .*another way/.test(c)));
    assert.ok(m.checks.some((c) => /had more access through the duplicate than the kept account gives: Less, Contact\. .*another way/.test(c)));
    assert.ok(!m.checks.some((c) => /Same|Own Only/.test(c)));
    assert.ok(org.queries.some((q) => /CaseAccessLevel, ContactAccessLevel FROM AccountShare/.test(q)));
    const noDescribe = await read({ fail: [[/AccountShare\/describe/, "x"]] });
    assert.equal(noDescribe.parts.shares.state, "read");
    assert.ok(analyze(noDescribe, A).gaps.some((g) => /had more access through a duplicate/.test(g)));
  });

  await test("merge check: a staged share record's second lookup is not added to the total", () => {
    const staged = ["AccountId", "ParentRecordId"].map((f) => kind("ExtlRecShrStagedRecord", f, { [B]: 2 }, { multiple: true }));
    const m = analyze({ ...facts, parts: emptyParts([A, B, C]), kinds: staged }, A);
    assert.equal(m.lines.length, 2);
    assert.equal(m.moving, 2);
    assert.match(m.lines.find((l) => l.field === "ParentRecordId").what, /Not added to the total/);
    assert.ok(NOT_CHECKED.includes("A record that points at a duplicate through two fields is counted once for each field."));
  });

  await test("merge check: the staged share record's second lookup counts when the AccountId one was not read", () => {
    for (const state of ["unreadable", "stopped"]) {
      const kinds = [kind("ExtlRecShrStagedRecord", "AccountId", {}, { state, multiple: true }), kind("ExtlRecShrStagedRecord", "ParentRecordId", { [B]: 2 }, { multiple: true })];
      const m = analyze({ ...facts, parts: emptyParts([A, B, C]), kinds }, A);
      assert.equal(m.moving, 2, state);
      assert.ok(!/Not added to the total/.test(m.lines.find((l) => l.field === "ParentRecordId").what), state);
    }
  });

  await test("merge check: unread staged share records say which refusal could not be checked", () => {
    for (const [state, why] of [["unreadable", "Salesforce did not answer this read"], ["stopped", "you pressed Stop before it was read"]]) {
      const m = analyze({ ...facts, kinds: [kind("ExtlRecShrStagedRecord", "AccountId", {}, { state, raw: state === "stopped" ? "" : "boom" })] }, A);
      assert.ok(m.gaps.includes(`Could not be checked: whether two of these accounts each have an external record share staged record, which makes Salesforce refuse the merge (${why}).`), state);
      assert.equal(m.raws.filter((r) => /boom/.test(r)).length, state === "stopped" ? 0 : 1, "raw text once");
    }
  });

  await test("merge check: no lost value is said only of the fields the user can see", () => {
    const same = { ...facts, kinds: [], parts: emptyParts([A, B, C]), accounts: facts.accounts.map((a) => ({ ...a, values: facts.accounts[0].values })) };
    const full = analyze(same, A);
    assert.deepEqual([full.lost, full.partial], [0, false]);
    assert.match(full.headline.text, /^No value you can see would be lost if you keep Alpha\./);
    assert.match(summaries(same)[0].line, /^No value you can see would be lost, 0 related records would move\.$/);
    const part = { ...same, notReturned: ["Phone"] };
    assert.match(analyze(part, A).headline.text, /So far: No value you can see and that was read would be lost if you keep Alpha\./);
    assert.match(summaries(part)[0].line, /^No value you can see and that was read would be lost, .*\(not a full answer\)\.$/);
    assert.ok(NOT_CHECKED.includes("Fields you cannot see are not compared, and a duplicate's value in one of them would be lost too."));
  });

  await test("merge check: kinds that could not be counted are named once, and many left by Stop are folded", () => {
    const left = Array.from({ length: 11 }, (_, i) => kind(`Thing${i}__c`, "Account__c", {}, { state: "stopped" }));
    const device = kind("Device", "AccountId", {}, { state: "stopped", multiple: true });
    const m = analyze({ ...facts, kinds: [...left, device] }, A);
    assert.ok(m.gaps.includes("12 kinds of record could not be counted; they are listed under Related records."));
    assert.ok(m.notCounted.some((n) => n.what === "Device (AccountId)"));
    const g = groupNotCounted(m.notCounted);
    assert.deepEqual([g.folded.length, g.listed.length], [12, 0]);
    assert.equal(groupNotCounted(m.notCounted.slice(0, 10)).folded.length, 0);
    for (const out of [copyText(m), csvText(m)]) assert.equal(out.split("Thing3__c").length - 1, 1, "named once");
    assert.ok(csvRows(m).some((r) => r[0] === "Not checked" && /listed in the "Not counted" rows/.test(r[1])));
    assert.match(text("tools", "merge-check", "merge-check.js"), /Not reached because you pressed Stop \(/);
  });

  await test("merge check: what Salesforce says is shown only when it can matter", () => {
    const re = [/more access than you .*Modify All Data/, /owner cannot be changed when a partner/, /rule-based territories are removed/, /Manage External Users/];
    const shown = (f) => re.map((r) => analyze(f, A).checks.some((c) => r.test(c)));
    const bare = { ...facts, parts: emptyParts([A, B, C]), kinds: [kind("User", "AccountId", { [A]: 0, [B]: 0 })] };
    assert.deepEqual(shown(bare), [false, false, false, false]);
    const full = {
      ...facts, kinds: [kind("User", "AccountId", { [A]: 1 })],
      accounts: facts.accounts.map((a, i) => ({ ...a, values: { ...a.values, ...(i === 0 ? { IsPartner: true, IsExcludedFromRealign: true } : {}) } })),
    };
    assert.deepEqual(shown(full), [true, true, true, true]);
    const brands = analyze({ ...bare, kinds: [kind("AccountBrand", "AccountId", { [B]: 1 })] }, A);
    assert.deepEqual([brands.lines[0].group, brands.lines[0].tested, brands.moving], ["removed", false, 0]);
    assert.match(brands.lines[0].what, /brands of duplicates go to the Recycle Bin/);
  });

  const F = (name, type, more = {}) => ({ name, label: name.replace(/__c$/, ""), type, calculated: false, compoundFieldName: null, ...more });
  const RECORD = {
    fields: [
      F("Phone", "phone"), F("Name", "string"), F("Empty__c", "string"), F("Text__c", "string"), F("Email__c", "email"), F("Url__c", "url"), F("Short__c", "textarea", { length: 255 }), F("Long__c", "textarea", { length: 32000 }), F("Rich__c", "textarea", { length: 255, htmlFormatted: true }),
      F("Flag__c", "boolean"), F("Off__c", "boolean"), F("Count__c", "int"), F("Amount__c", "double"), F("Money__c", "currency"), F("NoNumber__c", "double"), F("Rate__c", "percent"), F("Stage__c", "picklist"), F("NoStage__c", "picklist"), F("Multi__c", "multipicklist"),
      F("Formula__c", "string", { calculated: true }), F("Secret__c", "encryptedstring"), F("Shield__c", "string", { encrypted: true }), F("BillingAddress", "address"), F("BillingCity", "string", { compoundFieldName: "BillingAddress" }), F("FirstName", "string", { compoundFieldName: "Name" }),
      F("When__c", "date"), F("At__c", "datetime"), F("ParentId", "reference"), F("OwnerId", "reference"), F("CreatedDate", "datetime"), F("LastModifiedDate", "datetime"), F("IsPartner", "boolean"), F("IsCustomerPortal", "boolean"), F("Gone__c", "string"), F("Missing__c", "string"),
    ],
    values: {
      Phone: "555 0100", Name: "Alpha", Empty__c: null, Text__c: "Hello World", Email__c: "a@b.co", Url__c: "", Short__c: "note", Long__c: "note", Rich__c: "note", Flag__c: true, Off__c: false, Count__c: 0, Amount__c: 12.5, Money__c: 100, NoNumber__c: null, Rate__c: 50,
      Stage__c: "Open", NoStage__c: null, Multi__c: "a", Formula__c: "x", Secret__c: "****", Shield__c: "x", BillingAddress: {}, BillingCity: "Here", FirstName: "A", When__c: "2025-01-01", At__c: "2025-01-01T00:00:00.000+0000", ParentId: null, OwnerId: ME,
      CreatedDate: "2025-01-01T00:00:00.000+0000", LastModifiedDate: "2025-01-01T00:00:00.000+0000", IsPartner: false, IsCustomerPortal: false, Gone__c: "x",
    },
    notReturned: ["Gone__c"],
  };
  const check = (mark, list) => {
    for (const f of list) {
      const r = evaluateRule(f, RECORD);
      assert.equal(r.mark, mark, `${f} -> ${r.mark}: ${r.why}`);
      assert.ok(r.why, f);
    }
  };

  await test("merge check rules: yes and no, AND, OR, NOT and checkboxes", () => {
    check("refuse", ["TRUE", "Flag__c", "flag__C", "!Off__c", "NOT(Off__c)", "not(off__c)", "Flag__c && !Off__c", "Off__c || Flag__c", "AND(Flag__c, NOT(Off__c))", "OR(Off__c, Flag__c)", "and(Flag__c, Flag__c)",
      "Flag__c = TRUE", "Flag__c == true", "Flag__c <> FALSE", "Flag__c != FALSE", "FALSE = Off__c", "(((Flag__c)))", "/* a \"note\" ( */ Flag__c /* more\n lines */"]);
    check("pass", ["FALSE", "Off__c", "!Flag__c", "NOT(Flag__c)", "Flag__c && Off__c", "Off__c || FALSE", "AND(Flag__c, Off__c)", "OR(Off__c, FALSE)", "Flag__c = FALSE", "Flag__c <> TRUE", "Off__c = TRUE"]);
    // one operator, or both with parentheses or the functions around them
    check("refuse", ["Flag__c || (Off__c && Off__c)", "Off__c && Off__c || Flag__c && Flag__c".replace(/(\w+ && \w+)/g, "($1)"), "OR(Flag__c && Flag__c, Off__c)", "AND(Flag__c || Off__c, Flag__c)", "OR(Flag__c, Off__c && Off__c) || Off__c"]);
    check("pass", ["(Flag__c || Off__c) && Off__c", "Flag__c && (Off__c || Off__c)", "AND(Off__c || Off__c, Flag__c && Flag__c)"]);
  });

  await test("merge check rules: && and || mixed without parentheses is never worked out", () => {
    const mixed = [
      "Flag__c || Off__c && Off__c", "Flag__c && Off__c || Flag__c", "Off__c && Off__c || Off__c", "Flag__c || Flag__c && Flag__c",
      "Off__c || Off__c || Off__c && Off__c && Off__c",
      // inside a function, parentheses or NOT
      "AND(Off__c, Flag__c || Off__c && Off__c)", "OR(Flag__c, Flag__c && Off__c || Flag__c)", "NOT(Flag__c || Off__c && Off__c)", "ISBLANK(Flag__c || Off__c && Off__c)",
      "(Flag__c || Off__c && Off__c)", "((Off__c && Flag__c || Flag__c))", "!(Flag__c || Off__c && Off__c)",
      // another part would otherwise decide
      "Off__c && (Flag__c || Off__c && Off__c)", "Flag__c || (Flag__c || Off__c && Off__c)", "(Flag__c || Off__c) && Off__c || Flag__c",
    ];
    for (const f of mixed) assert.deepEqual(evaluateRule(f, RECORD), { mark: "unknown", why: "it mixes && and || without parentheses, which this page does not work out" }, f);
  });

  await test("merge check rules: ISBLANK and ISPICKVAL handle blanks", () => {
    check("refuse", ["ISBLANK(Empty__c)", "isblank(url__c)", "ISBLANK(NoNumber__c)", "ISBLANK(ParentId)", "ISBLANK(TEXT(NoStage__c))", "ISPICKVAL(Stage__c, \"Open\")", "ISPICKVAL(Stage__c, 'Open')", "ISPICKVAL(NoStage__c, \"\")", "NOT(ISBLANK(Rate__c))", "NOT(ISBLANK(When__c))", "NOT(ISBLANK(At__c))", "NOT(ISBLANK(Long__c))", "NOT(ISBLANK(Name))", "NOT(ISBLANK(BillingCity))"]);
    check("pass", ["ISBLANK(Phone)", "ISBLANK(Count__c)", "ISBLANK(OwnerId)", "ISBLANK(TEXT(Stage__c))", "ISPICKVAL(Stage__c, \"Closed\")", "ISPICKVAL(NoStage__c, \"Open\")", "ISPICKVAL(Stage__c, \"\")"]);
    assert.equal(evaluateRule("ISBLANK(Empty__c)", RECORD).why, "Empty is empty");
    assert.equal(evaluateRule("ISBLANK(Phone)", RECORD).why, 'Phone is "555 0100"');
    assert.equal(evaluateRule("ISBLANK(OwnerId)", RECORD).why, "OwnerId is filled in", "a lookup never shows its Id");
    assert.equal(evaluateRule("ISBLANK(ParentId)", RECORD).why, "ParentId is empty");
    assert.equal(evaluateRule("Flag__c && Count__c = 0", RECORD).why, "Flag is checked; Count is 0");
    assert.equal(evaluateRule("Off__c && Flag__c", RECORD).why, "Off is not checked", "only what decided it");
  });

  await test("merge check rules: texts, TEXT(picklist) and numbers compared with a value", () => {
    check("refuse", ['Text__c = "Hello World"', '"Hello World" == Text__c', 'Text__c <> "Bye"', 'Phone = "555 0100"', 'Email__c != "x@y.co"', 'Short__c = "note"', 'TEXT(Stage__c) = "Open"', 'text(Stage__c) <> "Closed"', 'Name = "Alpha"',
      "Count__c = 0", "Count__c <> 1", "Count__c < 1", "Count__c <= 0", "Count__c > -1", "Count__c >= 0", "1 > Count__c", "-1 < Count__c", "Amount__c = 12.50", "Money__c >= 100", "Money__c = 100.0"]);
    check("pass", ['Text__c = "Bye"', 'Text__c <> "Hello World"', 'TEXT(Stage__c) = "Closed"', "Count__c > 0", "0 < Count__c", "Amount__c < 12", "Money__c != 100"]);
    const quoted = { ...RECORD, values: { ...RECORD.values, Text__c: 'say "hi" \\ it\'s' } };
    assert.equal(evaluateRule('Text__c = "say \\"hi\\" \\\\ it\\\'s"', quoted).mark, "refuse");
  });

  await test("merge check rules: everything else could not be worked out, never passes", () => {
    check("unknown", [
      // blanks in comparisons
      'Empty__c = "a"', 'Empty__c <> "a"', 'Url__c = "a"', "NoNumber__c = 0", "NoNumber__c < 5", 'TEXT(NoStage__c) = "Open"', 'TEXT(NoStage__c) <> "Open"', 'Phone = ""', 'Phone <> ""',
      // letter case and spaces
      'Text__c = "hello world"', 'Text__c <> "HELLO WORLD"', 'Text__c = " Hello World "', 'Text__c = "HelloWorld"', 'Text__c = "Hello  World"', 'Text__c = "Hello\nWorld"', 'TEXT(Stage__c) = "open"', 'ISPICKVAL(Stage__c, "OPEN")', 'ISPICKVAL(Stage__c, "Open ")',
      // field kinds
      "Rate__c = 50", "Rate__c > 0.1", "ISBLANK(Formula__c)", 'Formula__c = "x"', "ISBLANK(CreatedDate)", "ISBLANK(LastModifiedDate)", "ISBLANK(Id)", "ISBLANK(SystemModstamp)", "ISBLANK(LastActivityDate)", "IsPartner", "IsCustomerPortal = FALSE",
      "ISBLANK(Secret__c)", 'Shield__c = "x"', "ISBLANK(BillingAddress)", "ISBLANK(Nope__c)", 'Nope__c = "a"', "Nope__c", "ISBLANK(Gone__c)", "ISBLANK(Missing__c)",
      // text order, lookups, functions
      'Text__c < "b"', 'Text__c >= "b"', 'OwnerId = "005000000000001AAA"', 'ParentId <> "x"', "ISNULL(Phone)", "ISNEW()", "ISCHANGED(Phone)", 'PRIORVALUE(Phone) = "1"', "IF(Flag__c, TRUE, FALSE)", 'CASE(Stage__c, "Open", 1, 0) = 1',
      // dates, globals, other records, NULL
      "When__c > DATE(2020, 1, 1)", "When__c = When__c", "When__c > 5", '$User.ProfileId = "x"', '$Profile.Name = "Admin"', "$Permission.Skip_Rules", "$Setup.Thing__c.On__c", "Owner.IsActive", 'Parent.Name = "x"', 'Phone = NULL', "NULL",
      "LEN(Phone) > 3", 'CONTAINS(Text__c, "Hel")', 'REGEX(Phone, "x")', "TRUE()", "TODAY() > When__c",
      // types and argument counts
      "Count__c = \"0\"", "Text__c = 1", 'Flag__c = "TRUE"', "Flag__c = 1", 'Stage__c = "Open"', 'ISPICKVAL(Text__c, "a")', 'TEXT(Count__c) = "0"', "ISBLANK(TEXT(Text__c))", "ISBLANK(Flag__c)", "ISBLANK(Stage__c)", "ISBLANK(Multi__c)",
      'Long__c = "note"', 'Rich__c = "note"', "Phone", "Text__c = Email__c", '"a" = "a"', "ISBLANK()", "ISBLANK(Phone, Name)", "NOT()", "NOT(Flag__c, Off__c)", "AND()", "OR()", "ISPICKVAL(Stage__c)", "ISPICKVAL(Stage__c, Text__c)",
      "ISBLANK(Phone) = TRUE", "Flag__c = Off__c = TRUE", "Count__c = 9007199254740993", '"a"', "5", "!Phone",
      // arithmetic
      "Count__c + 1 > 0", "Count__c - 1 < 0", "Count__c * 2 = 0", "Amount__c / 0 > 1", "Count__c ^ 2 = 0", 'Text__c & "" = "Hello World"', "- Count__c = 0", "- 1 < Count__c",
    ]);
  });

  await test("merge check rules: a formula that cannot be read completely is unknown and nothing throws", () => {
    check("unknown", ["", "   ", "Flag__c Flag__c", "Flag__c &&", "AND(Flag__c,)", "(Flag__c", "Flag__c)", 'Text__c = "open', "Flag__c /* open", "// Flag__c", 'Text__c = "a\\nb"', "Flag__c; TRUE", "{Flag__c}", "1abc = 1", "Flag__c = = TRUE",
      `${"(".repeat(5000)}Flag__c${")".repeat(5000)}`, `${"!".repeat(5000)}Flag__c`, `${"NOT(".repeat(500)}Flag__c${")".repeat(500)}`, `Flag__c${" = TRUE".repeat(5000)}`]);
    assert.equal(evaluateRule("", RECORD).why, "Salesforce does not show this rule's formula");
    assert.equal(evaluateRule(undefined, RECORD).mark, "unknown");
    assert.equal(evaluateRule("Flag__c", undefined).mark, "unknown");
    check("refuse", [Array(3000).fill("Flag__c").join(" && "), `AND(${Array(3000).fill("Flag__c").join(",")})`]);
    check("unknown", [Array(3000).fill("Count__c").join(" + ")]);
  });

  await test("merge check rules: AND and OR decide past an unknown part only when that part cannot fail", () => {
    check("pass", ["AND(Off__c, ISCHANGED(Phone))", "Off__c && ISNULL(Phone)", "AND(PRIORVALUE(Phone) = \"1\", Off__c)", 'AND(Off__c, BEGINS(Text__c, "a"), CONTAINS(Text__c, "a"), INCLUDES(Multi__c, "a"), LEN(Phone) > 1, TODAY() > When__c, NOW() > At__c, ISNEW())', "AND(Off__c, Nope__c = \"a\")"]);
    check("refuse", ["OR(Flag__c, ISCHANGED(Phone))", "ISNEW() || Flag__c"]);
    check("unknown", ["AND(Flag__c, ISCHANGED(Phone))", "OR(Off__c, ISNEW())",
      "AND(Off__c, Amount__c / Count__c > 1)", "OR(Flag__c, VALUE(Text__c) > 1)", 'OR(Flag__c, REGEX(Phone, "("))', "Off__c && Count__c + 1 > 0", "AND(Off__c, NOT(IF(Flag__c, TRUE, FALSE)))", "NOT(AND(Off__c, DATEVALUE(Text__c) > TODAY()))", "OR(Flag__c, AND(Off__c, Count__c + 1 > 0))", "AND(Off__c, ISBLANK(TEXT(VALUE(Text__c))))"]);
    assert.equal(evaluateRule("AND(Flag__c, ISCHANGED(Phone), ISNEW())", RECORD).why, "it uses ISCHANGED, which this page does not work out", "the first thing that stopped it");
    assert.equal(evaluateRule("ISBLANK(Nope__c)", RECORD).why, "Nope__c is a field you cannot see or does not exist");
  });

  const RULE_ROW = (n, formula, more = {}) => ({ id: `03d${String(n).padStart(12, "0")}AAA`, name: `Rule_${n}`, message: `Message ${n}`, formulaState: "read", formula, raw: "", ...more });
  const withRules = (...rows) => ({ ...facts, parts: { ...facts.parts, rules: { state: "read", rows } } });
  const PASS = "ISBLANK(Name)", REFUSE = "NOT(ISBLANK(Name))", OPEN = "ISCHANGED(Name)";

  await test("merge check rules: the model sorts refusals, unknown, passes, and a refusal is a blocker", () => {
    const f = withRules(RULE_ROW(1, PASS), RULE_ROW(2, OPEN), RULE_ROW(3, REFUSE));
    const m = analyze(f, A);
    assert.deepEqual(m.rules.map((r) => [r.name, r.mark]), [["Rule_3", "refuse"], ["Rule_2", "unknown"], ["Rule_1", "pass"]]);
    assert.deepEqual(Object.keys(m.rules[0]).sort(), ["formula", "id", "mark", "message", "name", "why"]);
    assert.deepEqual(m.blockers, ['Alpha breaks the validation rule Rule_3 ("Message 3"): Account Name is "Alpha". This is about the values it has now: change the value first, or keep another account.']);
    assert.equal(m.headline.tone, "refused");
    assert.ok(!/validation/.test(m.headline.text));
    assert.ok(summaries(f).every((s) => s.refused && s.line.startsWith("Salesforce would refuse this.")));
    assert.equal(m.partial, false, "a formula that is not simple is not a gap");
    assert.deepEqual(MARK_WORDS, { refuse: "Would refuse the merge", unknown: "Could not be worked out", pass: "Passes" });
    const perAccount = withRules(RULE_ROW(1, 'Name = "Beta"'));
    assert.deepEqual([analyze(perAccount, A).rules[0].mark, analyze(perAccount, B).rules[0].mark], ["pass", "refuse"]);
    assert.deepEqual(analyze(withRules(), A).rules, []);
  });

  await test("merge check rules: line breaks in a value or message stay on one line; the comparison does not change", () => {
    const broken = { fields: [{ name: "Text__c", label: "Text", type: "string" }], values: { Text__c: "one\r\n\n  two\tthree" } };
    assert.deepEqual(evaluateRule('Text__c <> "x"', broken), { mark: "refuse", why: 'Text is "one two three"' });
    assert.equal(evaluateRule('Text__c = "one two three"', broken).mark, "unknown", "differs only in spaces and line breaks");
    const m = analyze(withRules(RULE_ROW(1, REFUSE, { message: "First line\r\n\nSecond line" })), A);
    assert.ok(m.blockers[0].includes('("First line Second line")'));
    assert.ok(copyText(m).includes('- Rule_1: Would refuse the merge. Message: "First line Second line". Why:'));
    assert.equal(m.rules[0].message, "First line\r\n\nSecond line", "the panel and the CSV keep the message as it is");
  });

  await test("merge check rules: the headline for one rule and many, never an all-clear while one is unknown", () => {
    const head = (...list) => analyze(withRules(...list.map((x, i) => RULE_ROW(i + 1, x))), A).headline;
    assert.match(head(PASS).text, /would move\. The kept account passes the only active validation rule with the values it has now\.$/);
    assert.match(head(PASS, PASS).text, /The kept account passes the 2 active validation rules with the values it has now\.$/);
    assert.match(head(OPEN).text, /The only active validation rule on the kept account could not be worked out, so Salesforce may still refuse the merge\.$/);
    assert.match(head(PASS, OPEN).text, /Of the 2 active validation rules on the kept account, 1 passes and 1 could not be worked out, so Salesforce may still refuse the merge\.$/);
    assert.match(head(PASS, PASS, OPEN).text, /Of the 3 active validation rules on the kept account, 2 pass and 1 could not be worked out/);
    assert.match(head(OPEN, OPEN).text, /0 pass and 2 could not be worked out/);
    assert.equal(head(PASS, OPEN).tone, "unsure");
    assert.notEqual(head(PASS).tone, "unsure");
    assert.ok(!/validation/.test(summaries(withRules(RULE_ROW(1, PASS)))[0].line));
    assert.ok(!/validation/.test(analyze(withRules(), A).headline.text));
  });

  await test("merge check rules: the line by each choice says how many rules could not be worked out", () => {
    const all = (...list) => summaries(withRules(...list.map((x, i) => RULE_ROW(i + 1, x))));
    const lines = (...list) => all(...list).map((s) => s.line);
    // the third account is refused for another reason, so it never gets the sentence
    const open = (...list) => all(...list).filter((s) => !s.refused).map((s) => s.line);
    assert.equal(open(PASS).length, 2);
    assert.ok(all(OPEN).filter((s) => s.refused).every((s) => !/worked out/.test(s.line)));
    assert.ok(lines(PASS, PASS).every((l) => !/validation|worked out/.test(l)));
    assert.ok(open(PASS, OPEN).every((l) => /would move\. 1 validation rule could not be worked out\.$/.test(l)));
    assert.ok(open(OPEN, PASS, OPEN).every((l) => /would move\. 2 validation rules could not be worked out\.$/.test(l)));
    assert.ok(lines(OPEN, REFUSE).every((l) => l.startsWith("Salesforce would refuse this.") && !/worked out/.test(l)));
    const stopped = summaries(withRules(RULE_ROW(1, "", { formulaState: "stopped" })))[0].line;
    assert.match(stopped, /\(not a full answer\)\. 1 validation rule could not be worked out\.$/);
    // the count follows the choice
    const perAccount = summaries(withRules(RULE_ROW(1, 'Name = "beta"')));
    assert.deepEqual(perAccount.slice(0, 2).map((s) => /1 validation rule could not/.test(s.line)), [false, true]);
  });

  await test("merge check rules: a formula that was not read is unknown and a gap, raw text in the technical details", () => {
    const f = withRules(RULE_ROW(1, PASS), RULE_ROW(2, "", { formulaState: "unreadable", raw: "UNKNOWN_EXCEPTION: boom" }), RULE_ROW(3, "", { formulaState: "stopped" }), RULE_ROW(4, ""));
    const m = analyze(f, A);
    assert.deepEqual(m.rules.map((r) => r.mark), ["unknown", "unknown", "unknown", "pass"]);
    assert.ok(m.partial && m.headline.text.startsWith("This is not a full answer."));
    assert.ok(m.gaps.includes("Could not be checked: whether the kept account passes the validation rule Rule_2 (Salesforce did not answer this read)."));
    assert.ok(m.gaps.includes("Could not be checked: whether the kept account passes the validation rule Rule_3 (you pressed Stop before it was read)."));
    assert.equal(m.gaps.length, 2, "a hidden formula is not a gap");
    assert.ok(m.raws.includes("Formula of the validation rule Rule_2: UNKNOWN_EXCEPTION: boom"));
    assert.equal(m.rules.find((r) => r.name === "Rule_4").why, "Salesforce does not show this rule's formula");
  });

  await test("merge check rules: the reader lists with Id, then one query per rule, and each fails on its own", async () => {
    const rule = (n, more = {}) => ({ Id: `03d00000000000${n}AAA`, ValidationName: `R${n}`, ErrorMessage: "m", Active: true, EntityDefinition: { QualifiedApiName: "Account" }, Metadata: { errorConditionFormula: "ISBLANK(Phone)" }, ...more });
    const change = (db) => { db.ValidationRule = [rule(1), rule(2), rule(3, { Metadata: { errorConditionFormula: null } }), rule(4, { Metadata: null }), ...[5, 6, 7, 8, 9].map((n) => rule(n))]; };
    const o = fakeOrg({ change, fail: [[/Metadata FROM ValidationRule WHERE Id = '03d000000000002AAA'/, "boom"]] });
    const said = [];
    const f = await readMergeFacts(o.api, { ids: [A, B] }, { now: NOW, progress: (t) => said.push(t) });
    assert.ok(o.queries.includes("SELECT Id, ValidationName, ErrorMessage FROM ValidationRule WHERE Active = true AND EntityDefinition.QualifiedApiName = 'Account'"));
    assert.equal(o.queries.filter((q) => /^SELECT Id, Metadata FROM ValidationRule WHERE Id = '03d/.test(q)).length, 9, "every rule, no cap");
    assert.ok(o.requests.filter((u) => /ValidationRule/.test(u)).every((u) => u.includes("/tooling/")));
    const [one, two, three, four] = f.parts.rules.rows;
    assert.deepEqual(one, { id: "03d000000000001AAA", name: "R1", message: "m", formulaState: "read", formula: "ISBLANK(Phone)", raw: "" });
    assert.deepEqual([two.formulaState, two.formula, two.raw], ["unreadable", "", "UNKNOWN_EXCEPTION: boom"]);
    assert.deepEqual([three.formulaState, three.formula, four.formulaState, four.formula], ["read", "", "read", ""]);
    assert.ok(said.includes("Reading the validation rule formulas (9 of 9)…"));
    assert.equal(f.stopped, false);
    assert.equal(analyze(f, A).rules.filter((r) => r.mark === "unknown").length, 3);
  });

  await test("merge check rules: Stop leaves the rest of the formulas unread, a 401 stops everything", async () => {
    const change = (db) => { db.ValidationRule = Array.from({ length: 20 }, (_, i) => ({ ...db.ValidationRule[0], Id: `03d${String(i + 1).padStart(12, "0")}AAA`, ValidationName: `R${i}` })); };
    let stop = false;
    const f = await read({ change }, [A, B], { progress: (t) => { if (/formulas \(1 of/.test(t)) stop = true; }, shouldStop: () => stop });
    const states = f.parts.rules.rows.map((r) => r.formulaState);
    assert.ok(states.includes("read") && states.includes("stopped") && f.stopped, states.join());
    assert.ok(analyze(f, A).rules.filter((r) => r.mark === "unknown").every((r) => /you pressed Stop/.test(r.why)));
    const o = fakeOrg({ change, fail: [[/Metadata FROM ValidationRule/, "gone", "INVALID_SESSION_ID", 401]] });
    await assert.rejects(() => readMergeFacts(o.api, { ids: [A, B] }, { now: NOW }), (e) => e.status === 401);
    assert.ok(o.queries.filter((q) => /Metadata FROM/.test(q)).length <= 6, "nothing more is started");
  });

  await test("merge check rules: the page has its own panel after the checks, the formula folded, org text as text", () => {
    const html = text("tools", "merge-check", "merge-check.html");
    assert.ok(html.indexOf('id="checkPanel"') < html.indexOf('id="rulesPanel"') && html.indexOf('id="rulesPanel"') < html.indexOf('id="fieldsPanel"'));
    const js = text("tools", "merge-check", "merge-check.js");
    for (const x of ['el("summary", { text: "Formula" })', 'class: "formula", text: r.formula', "text: MARK_WORDS[r.mark]", "RULES_NOTE"]) assert.ok(js.includes(x), x);
  });

  await test("merge check: the page is read-only, inserts no HTML, stores nothing and imports no other tool", () => {
    const dir = path.join("tools", "merge-check");
    const js = ["merge-check.js", "merge-check-read.js", "merge-check-logic.js", "merge-check-formula.js", "merge-check-demo.js"];
    for (const f of [...js, "merge-check.html", "merge-check.css"]) {
      const t = text(dir, f);
      assert.ok(t.includes("Copyright (c) 2026 Sean R Fulton"), f);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.storage", "document.write", "eval(", "new Function", "org-write", "change-panel", "method:"]) assert.ok(!t.includes(bad), `${f} uses ${bad}`);
      for (const [, target] of t.matchAll(/(?:from|href=|src=)\s*"(\.[^"]+)"/g)) assert.ok(!target.startsWith("..") || target.startsWith("../../shared/"), `${f} imports ${target}`);
    }
    for (const f of ["merge-check-logic.js", "merge-check-formula.js", "merge-check-demo.js"]) for (const bad of ["document.", "window.", "fetch(", "chrome.", "location.", "navigator"]) assert.ok(!text(dir, f).includes(bad), `${f} contains ${bad}`);
    const html = text(dir, "merge-check.html");
    for (const x of ["<title>What happens if I merge these accounts?</title>", "<legend>Which account will you keep?</legend>", '<p class="footer" id="footer">Read-only: nothing in Salesforce is changed.</p>', 'id="headline" role="status"']) assert.ok(html.includes(x), x);
  });

  // ---------- the whole page: merge-check.js against a stand-in document, on the demo ----------

  const PAGE = "../tools/merge-check/merge-check.js";
  const answerFor = (set, keep) => analyze(demoFacts(set.ids), set.ids[keep]).headline.text;

  await test("merge check, the whole page: the demo is answered on load, another kept account redraws, an edit clears the answer", async () => {
    await wholePage(PAGE, "?demo=1", async ({ $, all, copied }) => {
      const set = DEMO_SETS[0];
      await waitFor(() => !$("#results").hidden, "for the answer");
      assert.deepEqual([1, 2, 3].map((i) => $(`#account${i}`).value), set.ids);
      assert.equal($("#headline").textContent, answerFor(set, 0));
      const radios = () => all("#keepList").filter((n) => n.tagName === "INPUT");
      assert.deepEqual(radios().map((r) => [r.value, r.checked]), set.ids.map((x, i) => [x, i === 0]));
      assert.ok(all("#relatedList").some((n) => n.tagName === "TABLE"), "related records are listed");
      assert.ok(all("#fieldTable").some((n) => n.tagName === "TABLE"), "lost values are listed");
      radios()[1].fire("change");
      assert.equal($("#headline").textContent, answerFor(set, 1));
      $("#allDiffer").click();
      assert.deepEqual([$("#onlyLost").getAttribute("aria-pressed"), $("#allDiffer").getAttribute("aria-pressed")], ["false", "true"]);
      $("#filter").value = "no such field";
      $("#filter").fire("input");
      assert.equal($("#fieldTable").textContent, "No field matches the filter.");
      $("#copy").click();
      await waitFor(() => $("#copied").textContent !== "", "for the copy");
      assert.equal(copied.length, 1);
      assert.ok(copied[0].includes(answerFor(set, 1)), copied[0]);
      assert.equal($("#copied").textContent, "Copied. Paste it into your ticket.");
      $("#account1").fire("input");
      assert.equal($("#results").hidden, true);
    });
  });

  await test("merge check, the whole page: a demo hint shows the refused set; `?record=` fills Account 1 and waits", async () => {
    await wholePage(PAGE, "?demo=1", async ({ $, all }) => {
      await waitFor(() => !$("#results").hidden, "for the first answer");
      const set = DEMO_SETS[1];
      all("#demoHintList").find((n) => n.tagName === "BUTTON" && n.textContent === set.button).click();
      await waitFor(() => !$("#results").hidden && $("#headline").textContent === answerFor(set, 0), "for the refused set");
      assert.equal($("#refusedPanel").hidden, false);
      assert.ok($("#refusedList").kids.length > 0);
      assert.equal($("#account3").value, "");
    });
    await wholePage(PAGE, `?demo=1&record=${DEMO_SETS[0].ids[0]}`, async ({ $ }) => {
      await waitFor(() => $("#account1").value === DEMO_SETS[0].ids[0], "for the first field");
      assert.equal($("#account2").value, "");
      assert.equal($("#results").hidden, true);
      assert.equal($("#show").disabled, true);
    });
  });
}

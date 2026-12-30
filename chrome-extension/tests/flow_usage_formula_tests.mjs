// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the "Where is it used?" readers for standard fields in validation rules and formula fields (issue #281).
// Called from run_tests.mjs with its shared `test` function. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { matchFormula, matchRollup, stripFormula, formulaTokens, isStandardField, customFieldApiName, makeLookup } from "../tools/flow-usage/flow-usage-formula-match.js";
import { validationRulesReader, formulaFieldsReader, readValidationRules, readFormulaFields } from "../tools/flow-usage/flow-usage-formula-read.js";
import { READERS, runReaders } from "../tools/flow-usage/flow-usage-readers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const sample = () => JSON.parse(text("samples", "flow_usage.json"));

const IND = { object: "Account", field: "Industry" };
const D = {
  Account: { label: "Account", fields: [
    { name: "Industry", label: "Industry" },
    { name: "ParentId", relationshipName: "Parent", referenceTo: ["Account"] },
    { name: "OwnerId", relationshipName: "Owner", referenceTo: ["User"] },
  ] },
  Contact: { label: "Contact", fields: [
    { name: "AccountId", relationshipName: "Account", referenceTo: ["Account"] },
    { name: "Partner__c", relationshipName: "Partner__r", referenceTo: ["Account"] },
    { name: "ReportsToId", relationshipName: "ReportsTo", referenceTo: ["Contact"] },
  ] },
  Task: { label: "Task", fields: [{ name: "WhatId", relationshipName: "What", referenceTo: ["Account", "Opportunity", "Case"] }] },
  Lead: { label: "Lead", fields: [{ name: "Industry" }] },
  User: { label: "User", fields: [{ name: "Department" }, { name: "ManagerId", relationshipName: "Manager", referenceTo: ["User"] }] },
};
const lookup = makeLookup(D);
const m = (formula, home, target = IND, lk = lookup) => matchFormula(formula, { home, target, lookup: lk });
const hit = (formula, home, target, lk) => m(formula, home, target, lk).found;

export async function run(test) {
  // ---------- the pure matching ----------

  await test("formula match: ISPICKVAL(Industry, ...) on Account is a use; the word in text is not", () => {
    assert.deepEqual(hit('AND(ISPICKVAL(Industry, "Banking"), ISBLANK(Name))', "Account"), { how: "mentions", why: "Industry on this object" });
    assert.equal(hit('ISPICKVAL(Type, "Industry")', "Account"), null);
    assert.equal(hit("ISPICKVAL(Type, 'Industry')", "Account"), null);
    assert.equal(hit('ISPICKVAL(Industry, "Industry")', "Account")?.how, "mentions");
  });

  await test("formula match: a same-named field on another object is not the target (Lead.Industry)", () => {
    assert.equal(hit("TEXT(Industry)", "Lead"), null);
    assert.equal(hit("TEXT(Industry)", "Contact"), null);
    assert.equal(hit("TEXT(Industry)", "Account")?.how, "mentions");
  });

  await test("formula match: Account.Industry from Contact, and through the parent account", () => {
    assert.deepEqual(hit("TEXT(Account.Industry)", "Contact"), { how: "mentions", why: "Account.Industry through Account" });
    assert.deepEqual(hit("TEXT(Account.Parent.Industry)", "Contact"), { how: "mentions", why: "Account.Industry through Account.Parent" });
    assert.deepEqual(hit("TEXT(Parent.Industry)", "Account"), { how: "mentions", why: "Account.Industry through Parent" });
    assert.equal(hit("TEXT(Account.Name)", "Contact"), null);
    assert.equal(hit("TEXT(ReportsTo.Industry)", "Contact"), null, "Contact to Contact is not Account");
    assert.equal(hit("TEXT(Partner__r.Industry)", "Contact")?.how, "mentions", "a custom relationship ends __r");
  });

  await test("formula match: comments and quoted text never match; escaped quotes stay inside the text", () => {
    assert.equal(hit("/* ISPICKVAL(Industry, 'x') */ ISBLANK(Name)", "Account"), null);
    assert.equal(hit('IF(ISBLANK(Name), "Industry", "a \\" Industry")', "Account"), null);
    assert.equal(hit('"say \\"hi\\"" & Industry', "Account")?.how, "mentions");
    assert.equal(hit("/* never closed Industry", "Account"), null);
    assert.equal(hit('/* a */ Industry /* b */', "Account")?.how, "mentions");
    assert.equal(stripFormula('a "b" /* c */ d').replace(/\s+/g, " "), "a d");
  });

  await test("formula match: a function name is not a field; case does not matter", () => {
    const fn = { object: "Account", field: "Text" };
    assert.equal(hit("TEXT(Name)", "Account", fn), null);
    assert.equal(hit("TEXT (Name)", "Account", fn), null);
    assert.equal(hit("TEXT(Account.Industry)", "Contact", { object: "Account", field: "Industry" })?.how, "mentions");
    assert.equal(hit("ispickval(INDUSTRY, 'x')", "ACCOUNT")?.how, "mentions");
    assert.equal(hit("text(account.parent.industry)", "contact")?.how, "mentions");
    assert.equal(hit("5Industry + 1.5", "Account"), null, "a name glued to a number is not a name");
    assert.deepEqual(formulaTokens("IF(a.b > 1, $User.X, 2.5)"), [["a", "b"], ["$User", "X"]]);
  });

  await test("formula match: polymorphic paths are 'may'; unresolvable paths are 'may' with a reason", () => {
    const poly = hit("TEXT(What.Industry)", "Task");
    assert.equal(poly.how, "may");
    assert.match(poly.why, /^What can point to Account, Opportunity, Case/);
    assert.equal(hit("TEXT(What.Industry)", "Task", { object: "Lead", field: "Industry" }), null);
    const lk = makeLookup({}); // nothing is known
    const un = hit("TEXT(Account.Industry)", "Contact", IND, lk);
    assert.equal(un.how, "may");
    assert.match(un.why, /could not follow the path Account/);
    assert.equal(hit("TEXT(Owner.Industry)", "Contact", IND, lk), null, "the segment before the field is not the target object");
    assert.equal(hit("TEXT(Account.Name)", "Contact", IND, lk), null, "another field is not a match");
    // the missing describes are named so the reader can fetch them
    assert.deepEqual([...m("TEXT(Account.Parent.Industry)", "Contact", IND, makeLookup({})).missing], ["Contact"]);
    // a sure use wins over a may
    assert.equal(hit("TEXT(What.Industry) & Industry", "Account", IND, lookup)?.how, "mentions");
    assert.equal(hit("TEXT(Industry) & TEXT(What.Industry)", "Task", IND, lookup)?.how, "may");
  });

  await test("formula match: $User.Department and the other standard globals; other globals never match", () => {
    const dep = { object: "User", field: "Department" };
    assert.deepEqual(hit("$User.Department = 'x'", "Account", dep), { how: "mentions", why: "User.Department through $User" });
    assert.equal(hit("$User.Department = 'x'", "Account", IND), null);
    assert.equal(hit("$User.Manager.Department", "Account", dep)?.why, "User.Department through $User.Manager");
    for (const [g, o] of [["$Organization", "Organization"], ["$Profile", "Profile"], ["$UserRole", "UserRole"], ["$RecordType", "RecordType"]]) {
      assert.equal(hit(`${g}.Name`, "Account", { object: o, field: "Name" })?.how, "mentions", g);
    }
    for (const g of ["$Setup", "$Label", "$Permission", "$Api", "$ObjectType"]) assert.equal(hit(`${g}.Industry`, "Account", IND), null, g);
    assert.equal(hit("$user.department", "Account", dep)?.how, "mentions", "case does not matter");
    assert.equal(hit("$User", "Account", dep), null);
  });

  await test("roll-up match: the summarized field and every filter item, case-insensitive; nothing else", () => {
    const t = { object: "Opportunity", field: "StageName" };
    assert.deepEqual(matchRollup({ summarizedField: "Opportunity.StageName" }, t), { how: "uses", why: "adds up Opportunity.StageName" });
    assert.deepEqual(matchRollup({ summarizedField: "Opportunity.Amount", summaryFilterItems: [{ field: "Opportunity.IsClosed" }, { field: "opportunity.stagename" }] }, t), { how: "uses", why: "filters on Opportunity.StageName" });
    assert.equal(matchRollup({ summarizedField: "Opportunity.Amount", summaryFilterItems: [{ field: "Opportunity.IsClosed" }] }, t), null);
    assert.equal(matchRollup({ summarizedField: "Case.StageName" }, t), null);
    assert.equal(matchRollup({ summarizedField: "ns__Opportunity__c.StageName" }, t), null);
    assert.equal(matchRollup(null, t), null);
    assert.equal(matchRollup({}, t), null);
  });

  await test("formula match: standard field and namespace helpers", () => {
    assert.ok(isStandardField("Industry"));
    assert.ok(!isStandardField("Status__c"));
    assert.ok(!isStandardField("ns__Thing__c"));
    assert.ok(!isStandardField(""));
    assert.equal(customFieldApiName({ DeveloperName: "Thing", NamespacePrefix: null }), "Thing__c");
    assert.equal(customFieldApiName({ DeveloperName: "Thing", NamespacePrefix: "ns" }), "ns__Thing__c");
    assert.equal(matchFormula(null, { home: "Account", target: IND, lookup }).found, null);
  });

  // ---------- the readers, with a fake API ----------

  /** A fake SfApi: `routes` are [regex on the SOQL, handler(soql, tooling)]. Records every query. */
  const fakeApi = (routes, log = []) => ({
    query: async (soql, opts = {}) => {
      log.push({ soql, tooling: !!opts.tooling });
      for (const [re, fn] of routes) if (re.test(soql)) return fn(soql);
      throw new Error(`no route for ${soql}`);
    },
  });
  const fail403 = () => Object.assign(new Error("insufficient access"), { status: 403, errorCode: "INSUFFICIENT_ACCESS" });
  const vrRow = (id, name, object, extra = {}) => ({ Id: id, ValidationName: name, Active: true, NamespacePrefix: null, EntityDefinition: { QualifiedApiName: object, Label: object }, ...extra });
  const FORMULAS = {
    "03d1": 'AND(ISPICKVAL(Industry, "Banking"), ISBLANK(Name))',
    "03d2": "ISPICKVAL(Account.Industry, 'Energy')",
    "03d3": 'ISPICKVAL(Industry, "x")', // inactive
    "03d4": "ISPICKVAL(Industry, 'y')", // on Lead: not the target
    "03d5": "ISBLANK(Name)",
  };
  const VR_ROWS = [vrRow("03d1", "Needs_Country", "Account"), vrRow("03d2", "Contact_Rule", "Contact"), vrRow("03d3", "Old_Rule", "Account", { Active: false, NamespacePrefix: "pkg" }), vrRow("03d4", "Lead_Rule", "Lead"), vrRow("03d5", "Name_Rule", "Account")];
  const vrRoutes = (over = {}) => [
    [/FROM ValidationRule$/, () => ({ records: VR_ROWS })],
    [/Metadata FROM ValidationRule WHERE Id = '(\w+)'/, (q) => {
      const id = q.match(/'(\w+)'/)[1];
      if (over[id]) return over[id]();
      return { records: [{ Id: id, Metadata: { errorConditionFormula: FORMULAS[id] } }] };
    }],
  ];
  const describeFn = async (o) => D[o] || null;

  await test("readers: both apply to standard fields only", () => {
    assert.deepEqual(READERS.map((r) => r.place).slice(0, 2), ["validationRules", "formulaFields"]);
    for (const r of [validationRulesReader, formulaFieldsReader]) {
      assert.equal(r.applies({ kind: "field", object: "Account", field: "Industry" }), true);
      assert.equal(r.applies({ kind: "field", object: "Account", field: "Status__c" }), false);
      assert.equal(r.applies({ kind: "field", object: "Account", field: "ns__Status__c" }), false);
      assert.equal(r.applies({ kind: "object", object: "Account" }), false);
      assert.equal(r.applies(null), false);
    }
  });

  await test("validation rules: every rule is read; found lists name, object, kind, how and why (inactive says so)", async () => {
    const log = [];
    const lines = [];
    const r = await readValidationRules(fakeApi(vrRoutes(), log), { kind: "field", ...IND }, { describe: describeFn, progress: (t) => lines.push(t) });
    assert.equal(r.state, "checked");
    assert.deepEqual(r.found, [
      { name: "Needs_Country", objectLabel: "Account", kind: "Validation rule", how: "mentions", why: "validation rule; Industry on this object" },
      { name: "Contact_Rule", objectLabel: "Contact", kind: "Validation rule", how: "mentions", why: "validation rule; Account.Industry through Account" },
      { name: "pkg__Old_Rule", objectLabel: "Account", kind: "Validation rule", how: "mentions", why: "validation rule (inactive); Industry on this object" },
    ]);
    assert.equal(r.read, 5);
    assert.equal(r.of, 5);
    assert.deepEqual(r.unread, []);
    assert.ok(log.every((q) => q.tooling), "Tooling queries only");
    assert.ok(log.every((q) => /^SELECT /.test(q.soql)));
    assert.equal(log.filter((q) => /WHERE Id/.test(q.soql)).length, 5, "one read per rule, no sample");
    assert.ok(lines.includes("Reading validation rules: 5 of 5"));
    assert.equal(lines[0], "Reading validation rules: 0 of 5");
  });

  await test("validation rules: a failed read, a 403 and a hidden formula are unread, counted X of Y", async () => {
    const routes = vrRoutes({
      "03d2": () => { throw new Error("boom"); },
      "03d4": () => { throw fail403(); },
      "03d5": () => ({ records: [{ Id: "03d5", Metadata: null }] }),
    });
    const r = await readValidationRules(fakeApi(routes), { kind: "field", ...IND }, { describe: describeFn });
    assert.equal(r.state, "checked");
    assert.deepEqual(r.found.map((f) => f.name), ["Needs_Country", "pkg__Old_Rule"]);
    assert.deepEqual(r.unread, [{ name: "Contact_Rule (validation rule)", reason: "failed" }, { name: "Lead_Rule (validation rule)", reason: "noPermission" }, { name: "Name_Rule (validation rule; its formula is hidden)", reason: "noPermission" }]);
    assert.equal(r.read, 2);
    assert.equal(r.of, 5);
  });

  await test("validation rules: the first list failing is notChecked with the raw text; 403 is noPermission", async () => {
    const bad = await readValidationRules(fakeApi([[/FROM ValidationRule$/, () => { throw new Error("INVALID_TYPE: nope"); }]]), { kind: "field", ...IND }, { describe: describeFn });
    assert.equal(bad.state, "notChecked");
    assert.equal(bad.reason, "failed");
    assert.match(bad.raw, /INVALID_TYPE: nope/);
    const no = await readValidationRules(fakeApi([[/FROM ValidationRule$/, () => { throw fail403(); }]]), { kind: "field", ...IND }, { describe: describeFn });
    assert.equal(no.reason, "noPermission");
    assert.match(no.raw, /insufficient access/);
  });

  await test("validation rules: a path that needs a describe fetches it (Account.Parent.Industry from Contact); a failing describe gives a may", async () => {
    const rows = [vrRow("03d9", "Deep", "Contact")];
    const routes = [[/FROM ValidationRule$/, () => ({ records: rows })], [/WHERE Id/, () => ({ records: [{ Metadata: { errorConditionFormula: "TEXT(Account.Parent.Industry)" } }] })]];
    const asked = [];
    const r = await readValidationRules(fakeApi(routes), { kind: "field", ...IND }, { describe: async (o) => { asked.push(o); return D[o] || null; } });
    assert.equal(r.found[0].why, "validation rule; Account.Industry through Account.Parent");
    assert.deepEqual([...new Set(asked)].sort(), ["Account", "Contact"]);
    const routes2 = [[/FROM ValidationRule$/, () => ({ records: rows })], [/WHERE Id/, () => ({ records: [{ Metadata: { errorConditionFormula: "TEXT(Account.Industry)" } }] })]];
    const r2 = await readValidationRules(fakeApi(routes2), { kind: "field", ...IND }, { describe: async () => { throw new Error("no"); } });
    assert.equal(r2.found[0].how, "may");
    assert.match(r2.found[0].why, /could not follow the path/);
  });

  const CF_ROWS = [
    { Id: "00N1", DeveloperName: "Group", NamespacePrefix: null, EntityDefinition: { QualifiedApiName: "Account" } },
    { Id: "00N2", DeveloperName: "Note", NamespacePrefix: null, EntityDefinition: { QualifiedApiName: "Account" } },
    { Id: "00N3", DeveloperName: "WonAmt", NamespacePrefix: "ns", EntityDefinition: { QualifiedApiName: "Account" } },
    { Id: "00N4", DeveloperName: "Other", NamespacePrefix: null, EntityDefinition: { QualifiedApiName: "Account" } },
    { Id: "00N5", DeveloperName: "AcctInd", NamespacePrefix: null, EntityDefinition: { QualifiedApiName: "Contact" } },
    { Id: "00N6", DeveloperName: "LeadInd", NamespacePrefix: null, EntityDefinition: { QualifiedApiName: "Lead" } },
  ];
  const FD = {
    Account: { label: "Account", fields: [
      { name: "Industry__c", label: "Dummy" },
      { name: "Group__c", label: "Group", calculated: true, calculatedFormula: "ISPICKVAL(Industry, 'a')" },
      { name: "Note__c", label: "Note", defaultValueFormula: "TEXT(Industry)" },
      { name: "ns__WonAmt__c", label: "Won", calculated: true },
      { name: "Other__c", label: "Other", calculated: true },
      { name: "Auto__c", label: "Auto", calculated: true, autoNumber: true },
      { name: "ParentId", relationshipName: "Parent", referenceTo: ["Account"] },
    ] },
    Contact: { label: "Contact", fields: [{ name: "AccountId", relationshipName: "Account", referenceTo: ["Account"] }, { name: "AcctInd__c", label: "Acct Ind", calculated: true, calculatedFormula: "TEXT(Account.Industry)" }] },
    Lead: { label: "Lead", fields: [{ name: "LeadInd__c", label: "Lead Ind", calculated: true, calculatedFormula: "TEXT(Industry)" }] },
  };
  const ROLLUPS = {
    "00N3": { summarizedField: "Opportunity.Amount", summaryForeignKey: "Opportunity.AccountId", summaryFilterItems: [{ field: "Opportunity.StageName" }] },
    "00N4": { summarizedField: "Opportunity.Amount", summaryFilterItems: [{ field: "Opportunity.IsClosed" }] },
  };
  const cfRoutes = (over = {}) => [
    [/FROM CustomField$/, () => ({ records: CF_ROWS })],
    [/Metadata FROM CustomField WHERE Id = '(\w+)'/, (q) => {
      const id = q.match(/'(\w+)'/)[1];
      if (over[id]) return over[id]();
      return { records: [{ Id: id, Metadata: ROLLUPS[id] }] };
    }],
  ];
  const fdesc = async (o) => FD[o] || null;

  await test("formula fields: formulas, default values and cross-object formulas are found; same-named Lead field is not; roll-ups read once each", async () => {
    const log = [];
    const lines = [];
    const r = await readFormulaFields(fakeApi(cfRoutes(), log), { kind: "field", ...IND }, { describe: fdesc, progress: (t) => lines.push(t) });
    assert.equal(r.state, "checked");
    assert.deepEqual(r.found, [
      { name: "Group (Group__c)", objectLabel: "Account", kind: "Formula field", how: "mentions", why: "formula field; Industry on this object" },
      { name: "Note (Note__c)", objectLabel: "Account", kind: "Default value", how: "mentions", why: "default value; Industry on this object" },
      { name: "Acct Ind (AcctInd__c)", objectLabel: "Contact", kind: "Formula field", how: "mentions", why: "formula field; Account.Industry through Account" },
    ]);
    // 3 objects described + 2 roll-ups read of 3 objects + 2 roll-ups (the auto number is not a roll-up)
    assert.equal(r.read, 5);
    assert.equal(r.of, 5);
    assert.deepEqual(r.unread, []);
    assert.ok(log.every((q) => q.tooling && /^SELECT /.test(q.soql)));
    assert.equal(log.filter((q) => /WHERE Id/.test(q.soql)).length, 2);
    assert.ok(lines.some((l) => /Reading roll-up summary fields: 2 of 2/.test(l)));
  });

  await test("formula fields: a roll-up filtered on or adding up the target is found (namespace-aware Id lookup)", async () => {
    const t = { kind: "field", object: "Opportunity", field: "StageName" };
    const r = await readFormulaFields(fakeApi(cfRoutes()), t, { describe: fdesc });
    assert.deepEqual(r.found, [{ name: "Won (ns__WonAmt__c)", objectLabel: "Account", kind: "Roll-up summary", how: "uses", why: "roll-up summary; filters on Opportunity.StageName" }]);
    const t2 = { kind: "field", object: "Opportunity", field: "Amount" };
    const r2 = await readFormulaFields(fakeApi(cfRoutes()), t2, { describe: fdesc });
    assert.deepEqual(r2.found.map((f) => f.name), ["Won (ns__WonAmt__c)", "Other (Other__c)"]);
    assert.ok(r2.found.every((f) => f.kind === "Roll-up summary" && f.why === "roll-up summary; adds up Opportunity.Amount"));
  });

  await test("formula fields: a describe that fails or is null leaves that object unread; a roll-up read failing is unread; X of Y", async () => {
    const desc = async (o) => { if (o === "Lead") return null; if (o === "Contact") throw fail403(); return FD[o]; };
    const r = await readFormulaFields(fakeApi(cfRoutes({ "00N3": () => { throw new Error("boom"); }, "00N4": () => ({ records: [{ Metadata: null }] }), "00N5": () => ({ records: [{ Metadata: { formula: "TEXT(Account.Industry)" } }] }), "00N6": () => ({ records: [{ Metadata: { formula: "TEXT(Industry)" } }] }) })), { kind: "field", ...IND }, { describe: desc });
    // Contact and Lead could not be described, so their one custom field each is read on its own (Metadata: no formula, so no find)
    assert.deepEqual(r.found.map((f) => f.name), ["Group (Group__c)", "Note (Note__c)", "AcctInd__c"]);
    assert.deepEqual(r.unread.sort((a, b) => a.name.localeCompare(b.name)), [
      { name: "Contact (its field list could not be read)", reason: "noPermission" }, { name: "Lead (its field list could not be read)", reason: "failed" },
      { name: "Other (Other__c) (roll-up summary)", reason: "noPermission" }, { name: "Won (ns__WonAmt__c) (roll-up summary)", reason: "failed" },
    ]);
    assert.equal(r.read, 3, "Account described + 2 hidden-field reads (Contact and Lead)");
    assert.equal(r.of, 7, "3 objects + 2 roll-ups + 2 fields read on their own");
  });

  await test("formula fields: a field with no object definition is named by its table; an object with no describe says what could not be read", async () => {
    // Seen live (2026-12-16): EntityDefinition null with TableEnumOrId "Goal" (OrigGoalId) and "Metric" (OrigMetricId), and "Activity" with no describe.
    const rows = [
      { Id: "00Q1", DeveloperName: "OrigGoalId", NamespacePrefix: null, TableEnumOrId: "Goal", EntityDefinition: null },
      { Id: "00Q2", DeveloperName: "Mystery", NamespacePrefix: null, TableEnumOrId: "01I000000000001AAA", EntityDefinition: null },
      { Id: "00Q3", DeveloperName: "Chan", NamespacePrefix: null, TableEnumOrId: "Activity", EntityDefinition: { QualifiedApiName: "Activity" } },
    ];
    const r = await readFormulaFields(fakeApi([[/FROM CustomField$/, () => ({ records: rows })]]), { kind: "field", ...IND }, { describe: async () => { throw new Error("NOT_FOUND"); } });
    const names = r.unread.map((u) => u.name).sort();
    assert.ok(names.includes("Goal (its field list could not be read)"));
    assert.ok(names.includes("Activity (its field list could not be read)"));
    assert.ok(names.includes("Mystery (custom field; the object it belongs to is not known)"));
    assert.ok(names.every((n) => / \(.+\)$/.test(n)), "no bare API name is left");
  });

  await test("formula fields: the name shows once when the label equals the API name", async () => {
    const desc = async () => ({ label: "Account", fields: [{ name: "Same__c", label: "Same__c", calculatedFormula: "TEXT(Industry)" }, { name: "Diff__c", label: "Different", calculatedFormula: "TEXT(Industry)" }] });
    const r = await readFormulaFields(fakeApi([[/FROM CustomField$/, () => ({ records: [CF_ROWS[0]] })]]), { kind: "field", ...IND }, { describe: desc });
    assert.deepEqual(r.found.map((f) => f.name), ["Same__c", "Different (Diff__c)"]);
  });

  await test("formula fields: the first list failing is notChecked with the raw text; 403 is noPermission", async () => {
    const bad = await readFormulaFields(fakeApi([[/FROM CustomField$/, () => { throw new Error("weird failure"); }]]), { kind: "field", ...IND }, { describe: fdesc });
    assert.deepEqual([bad.state, bad.reason], ["notChecked", "failed"]);
    assert.match(bad.raw, /weird failure/);
    const no = await readFormulaFields(fakeApi([[/FROM CustomField$/, () => { throw fail403(); }]]), { kind: "field", ...IND }, { describe: fdesc });
    assert.equal(no.reason, "noPermission");
  });

  await test("formula fields: a roll-up with no CustomField Id is unread, a non-custom calculated field is ignored", async () => {
    const desc = async () => ({ label: "Account", fields: [{ name: "Ghost__c", label: "Ghost", calculated: true }, { name: "Name", label: "Name", calculated: true }] });
    const r = await readFormulaFields(fakeApi([[/FROM CustomField$/, () => ({ records: [CF_ROWS[1]] })]]), { kind: "field", ...IND }, { describe: desc });
    assert.deepEqual(r.unread, [{ name: "Ghost (Ghost__c) (roll-up summary; not found in the custom field list)", reason: "failed" }, { name: "Note__c (a field hidden from you)", reason: "failed" }]);
    assert.equal(r.of, 2);
  });

  await test("readers through runReaders: the results are in the page's normal shape; a missing api and no demo is notChecked", async () => {
    const out = await runReaders(fakeApi([...vrRoutes(), ...cfRoutes()]), { kind: "field", ...IND }, { describe: async (o) => D[o] || FD[o] || null }, [validationRulesReader, formulaFieldsReader]);
    assert.deepEqual(out.map((o) => [o.place, o.result.state]), [["validationRules", "checked"], ["formulaFields", "checked"]]);
    const none = await runReaders(null, { kind: "field", ...IND }, { describe: describeFn, demo: {} });
    assert.ok(none.every((o) => o.result.state === "notChecked" && o.result.reason === "failed"));
    assert.deepEqual(await runReaders(fakeApi([]), { kind: "field", object: "Account", field: "Status__c" }, {}, [validationRulesReader, formulaFieldsReader]), [], "for these two places custom fields stay on the dependency list");
  });

  // ---------- fields the describe leaves out (no field access) ----------

  const HID_ROWS = [
    ...CF_ROWS,
    { Id: "00H1", DeveloperName: "HidF", NamespacePrefix: null, EntityDefinition: { QualifiedApiName: "Account" } },
    { Id: "00H2", DeveloperName: "HidD", NamespacePrefix: null, EntityDefinition: { QualifiedApiName: "Account" } },
    { Id: "00H3", DeveloperName: "HidR", NamespacePrefix: null, EntityDefinition: { QualifiedApiName: "Account" } },
    { Id: "00H4", DeveloperName: "HidPlain", NamespacePrefix: null, EntityDefinition: { QualifiedApiName: "Account" } },
  ];
  const HID_META = {
    "00H1": { label: "Hid F", formula: "ISPICKVAL(Industry, 'a')" },
    "00H2": { defaultValue: "TEXT(Industry)" },
    "00H3": { summarizedField: "Opportunity.Amount", summaryFilterItems: [{ field: "Opportunity.StageName" }] },
    "00H4": { label: "Plain", formula: "Name & 'x'" },
  };
  const hidRoutes = (over = {}) => [
    [/FROM CustomField$/, () => ({ records: HID_ROWS })],
    [/Metadata FROM CustomField WHERE Id = '(\w+)'/, (q) => {
      const id = q.match(/'(\w+)'/)[1];
      if (over[id]) return over[id]();
      return { records: [{ Id: id, Metadata: HID_META[id] ?? ROLLUPS[id] }] };
    }],
  ];

  await test("formula fields: a custom field missing from the describe is read through Metadata (formula, default value, roll-up)", async () => {
    const log = [];
    const lines = [];
    const r = await readFormulaFields(fakeApi(hidRoutes(), log), { kind: "field", ...IND }, { describe: fdesc, progress: (t) => lines.push(t) });
    const note = "(you cannot see this field: no field access)";
    assert.deepEqual(r.found.slice(2, 4), [
      { name: "Hid F (HidF__c)", objectLabel: "Account", kind: "Formula field", how: "mentions", why: `formula field; Industry on this object ${note}` },
      { name: "HidD__c", objectLabel: "Account", kind: "Default value", how: "mentions", why: `default value; Industry on this object ${note}` },
    ]);
    const t = { kind: "field", object: "Opportunity", field: "StageName" };
    const r2 = await readFormulaFields(fakeApi(hidRoutes()), t, { describe: fdesc });
    assert.deepEqual(r2.found.map((f) => [f.name, f.kind, f.how]), [["Won (ns__WonAmt__c)", "Roll-up summary", "uses"], ["HidR__c", "Roll-up summary", "uses"]]);
    assert.match(r2.found[1].why, /filters on Opportunity\.StageName .*no field access/);
    // 3 objects + 2 roll-ups + 4 hidden fields, all read
    assert.equal(r.of, 9);
    assert.equal(r.read, 9);
    assert.deepEqual(r.unread, []);
    assert.equal(log.filter((q) => /WHERE Id/.test(q.soql)).length, 6, "2 roll-ups + 4 hidden, one query each");
    assert.ok(log.every((q) => q.tooling && /^SELECT /.test(q.soql)));
    assert.ok(lines.includes("Reading fields hidden from you: 4 of 4"));
  });

  await test("formula fields: a hidden field whose Metadata read fails or is empty is unread and counted X of Y", async () => {
    const r = await readFormulaFields(fakeApi(hidRoutes({ "00H1": () => { throw new Error("boom"); }, "00H2": () => { throw fail403(); }, "00H3": () => ({ records: [{ Metadata: null }] }) })), { kind: "field", ...IND }, { describe: fdesc });
    assert.deepEqual(r.found.map((f) => f.name), ["Group (Group__c)", "Note (Note__c)", "Acct Ind (AcctInd__c)"]);
    assert.deepEqual(r.unread.sort((a, b) => a.name.localeCompare(b.name)), [
      { name: "HidD__c (a field hidden from you)", reason: "noPermission" }, { name: "HidF__c (a field hidden from you)", reason: "failed" }, { name: "HidR__c (a field hidden from you)", reason: "noPermission" },
    ]);
    assert.equal(r.of, 9);
    assert.equal(r.read, 6);
  });

  await test("formula fields: a field that IS in the describe is not read again through Metadata", async () => {
    const log = [];
    await readFormulaFields(fakeApi(cfRoutes(), log), { kind: "field", ...IND }, { describe: fdesc });
    const ids = log.map((q) => q.soql.match(/WHERE Id = '(\w+)'/)?.[1]).filter(Boolean).sort();
    assert.deepEqual(ids, ["00N3", "00N4"], "only the two roll-ups, once each; Group, Note, Industry and the others are not re-read");
  });

  await test("formula fields: an object whose describe failed still has its listed custom fields read through Metadata; the object stays unread", async () => {
    const desc = async (o) => { if (o === "Account") throw new Error("no describe"); return FD[o] || null; };
    const log = [];
    const r = await readFormulaFields(fakeApi(hidRoutes(), log), { kind: "field", ...IND }, { describe: desc });
    assert.ok(r.unread.some((u) => u.name === "Account (its field list could not be read)" && u.reason === "failed"));
    assert.deepEqual(r.found.filter((f) => f.objectLabel === "Account").map((f) => f.name), ["Hid F (HidF__c)", "HidD__c"]);
    assert.match(r.found.find((f) => f.name.startsWith("Hid F")).why, /field list could not be read/);
    // Account has 8 listed custom fields (4 + 4 hidden test ones), none described, so all 8 are read by Id
    assert.equal(log.filter((q) => /WHERE Id/.test(q.soql)).length, 8);
  });

  // ---------- the demo ----------

  await test("demo: the same matching runs on the synthetic data; Account.Industry finds the expected rules and fields", async () => {
    const demo = sample().readers;
    const out = Object.fromEntries((await runReaders(null, { kind: "field", ...IND }, { describe: async () => null, demo })).map((o) => [o.place, o.result]));
    const vr = out.validationRules;
    assert.equal(vr.state, "checked");
    assert.deepEqual(vr.found.map((f) => [f.name, f.objectLabel, f.how]), [["Industry_Needs_Country", "Account", "mentions"], ["Contact_Account_Industry_Energy", "Contact", "mentions"], ["Old_Industry_Rule", "Account", "mentions"]]);
    assert.match(vr.found[2].why, /^validation rule \(inactive\); /);
    assert.equal(vr.read, 5);
    assert.equal(vr.of, 6);
    assert.deepEqual(vr.unread, [{ name: "pkg__Hidden_Package_Rule (validation rule; its formula is hidden)", reason: "noPermission" }]);
    const ff = out.formulaFields;
    assert.deepEqual(ff.found.map((f) => [f.name, f.kind, f.objectLabel]), [
      ["Industry Group (Industry_Group__c)", "Formula field", "Account"],
      ["Segment Note (Segment_Note__c)", "Default value", "Account"],
      ["Hidden Industry Flag (Hidden_Industry_Flag__c)", "Formula field", "Account"],
      ["Account Industry Text (Account_Industry_Text__c)", "Formula field", "Contact"],
    ]);
    assert.deepEqual(ff.unread, []);
    assert.match(ff.found[2].why, /you cannot see this field/, "the hidden demo field says why");
    assert.equal(ff.read, ff.of, "everything read");
    // the roll-up filtered on Opportunity.StageName
    const st = (await runReaders(null, { kind: "field", object: "Opportunity", field: "StageName" }, { demo })).find((o) => o.place === "formulaFields").result;
    assert.deepEqual(st.found.map((f) => [f.name, f.kind, f.how]), [["Won Amount (Won_Amount__c)", "Roll-up summary", "uses"]]);
    assert.ok(ff.found.every((f) => f.how === "mentions"), "formula text is a mention");
    // a custom field is skipped by both readers
    assert.deepEqual(await runReaders(null, { kind: "field", object: "Account", field: "Status__c" }, { demo }, [validationRulesReader, formulaFieldsReader]), []);
  });

  // ---------- guards ----------

  await test("formula reader files: read-only, no fetch, no HTML insertion, no write verbs; the match file is pure", () => {
    for (const f of ["tools/flow-usage/flow-usage-formula-match.js", "tools/flow-usage/flow-usage-formula-read.js"]) {
      const t = text(...f.split("/"));
      assert.ok(t.startsWith("// Copyright (c) 2026 Sean R Fulton."), `${f} has the licence comment first`);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.", "document.", "window.", "fetch(", "XMLHttpRequest", "eval(", "method:"]) assert.ok(!t.includes(bad), `${f} contains ${bad}`);
      const code = t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT|POST|PATCH|PUT)\b/.test(code), `${f} has a write verb`);
    }
    const match = text("tools", "flow-usage", "flow-usage-formula-match.js");
    assert.ok(!/^import /m.test(match), "the match file imports nothing");
    const read = text("tools", "flow-usage", "flow-usage-formula-read.js");
    assert.ok(!/\bapi\.(get|post|patch|delete|put|fetch)\b/i.test(read), "only api.query is used");
    assert.equal((read.match(/api\.query\(/g) || []).length, 4);
    assert.ok(read.split("\n").filter((l) => /api\.query\(/.test(l)).every((l) => /tooling: true/.test(l)), "every query is a Tooling query");
  });
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the "Where is it used?" readers for standard fields in lookup filters and workflow rules / field updates
// (issue #281), and for the structured field matcher they share with the formula readers.
// Called from run_tests.mjs with its shared `test` function. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { matchFieldRef, makeLookup } from "../tools/flow-usage/flow-usage-formula-match.js";
import { lookupFiltersReader, workflowRulesReader, readLookupFilters, readWorkflowRules } from "../tools/flow-usage/flow-usage-rules-read.js";
import { READERS, runReaders } from "../tools/flow-usage/flow-usage-readers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const sample = () => JSON.parse(text("samples", "flow_usage.json"));

const IND = { kind: "field", object: "Account", field: "Industry" };
const D = {
  Account: { label: "Account", fields: [{ name: "Industry", label: "Industry" }, { name: "ParentId", relationshipName: "Parent", referenceTo: ["Account"] }] },
  Contact: { label: "Contact", fields: [
    { name: "AccountId", label: "Account ID", relationshipName: "Account", referenceTo: ["Account"] },
    { name: "Partner__c", relationshipName: "Partner__r", referenceTo: ["Account"] },
  ] },
  Lead: { label: "Lead", fields: [{ name: "Industry", label: "Industry" }] },
  Opportunity: { label: "Opportunity", fields: [{ name: "AccountId", label: "Account ID", relationshipName: "Account", referenceTo: ["Account"] }] },
  Task: { label: "Task", fields: [{ name: "WhatId", label: "Related To ID", relationshipName: "What", referenceTo: ["Account", "Opportunity"] }] },
  Widget__c: { label: "Widget", fields: [
    { name: "Account__c", label: "Account", relationshipName: "Account__r", referenceTo: ["Account"] },
    { name: "Primary_Contact__c", label: "Primary Contact", relationshipName: "Primary_Contact__r", referenceTo: ["Contact"] },
  ] },
  User: { label: "User", fields: [{ name: "Department", label: "Department" }] },
};
const describeFn = async (o) => D[o] || null;
const lookup = makeLookup(D);

export async function run(test) {
  // ---------- the structured field matcher ----------

  await test("field ref: the target object's prefix, $Source paths, globals and relationship hops are uses; other things are not", () => {
    const roots = { Account: { object: "Account", shown: "" }, $Source: { object: "Contact", shown: "$Source" } };
    const f = (ref, over = {}) => matchFieldRef(ref, { roots, target: IND, lookup, ...over }).found;
    assert.deepEqual(f("Account.Industry"), { how: "uses", why: "Industry on this object" });
    assert.deepEqual(f("account.industry"), { how: "uses", why: "Industry on this object" });
    assert.deepEqual(f("Account.Parent.Industry"), { how: "uses", why: "Account.Industry through Parent" });
    assert.deepEqual(f("$Source.Account.Industry"), { how: "uses", why: "Account.Industry through $Source.Account" });
    assert.equal(f("$Source.Partner__r.Industry")?.how, "uses");
    assert.equal(f("Account.Name"), null);
    assert.equal(f("Lead.Industry"), null, "not a root");
    assert.equal(f("Industry"), null, "no object part");
    assert.equal(f(""), null);
    assert.equal(f(null), null);
    assert.equal(f("$Source.Industry"), null, "Contact has no Industry of its own here");
    const dep = { object: "User", field: "Department" };
    assert.equal(f("$User.Department", { target: dep })?.how, "uses");
    assert.equal(f("$Profile.Name", { target: dep }), null);
    // a path that cannot be followed, and an unknown source object
    assert.equal(f("$Source.Account.Industry", { lookup: makeLookup({}) })?.how, "may");
    const unknown = matchFieldRef("$Source.Account__r.Industry", { roots: { $Source: { object: null, shown: "$Source" } }, target: IND, lookup });
    assert.equal(unknown.found.how, "may");
    assert.match(unknown.found.why, /could not tell which object \$Source is/);
    assert.equal(matchFieldRef("$Source.Account__r.Name", { roots: { $Source: { object: null, shown: "$Source" } }, target: IND, lookup }).found, null);
    // a polymorphic path is a may
    const poly = matchFieldRef("$Source.What.Industry", { roots: { $Source: { object: "Task", shown: "$Source" } }, target: IND, lookup });
    assert.equal(poly.found.how, "may");
    assert.match(poly.found.why, /What can point to Account, Opportunity/);
  });

  // ---------- a fake API ----------

  /** A fake SfApi: `routes` are [regex on the SOQL, handler(soql)]. Records every query. */
  const fakeApi = (routes, log = []) => ({
    query: async (soql, opts = {}) => {
      log.push({ soql, tooling: !!opts.tooling });
      for (const [re, fn] of routes) if (re.test(soql)) return fn(soql);
      throw new Error(`no route for ${soql}`);
    },
  });
  const fail403 = () => Object.assign(new Error("insufficient access"), { status: 403, errorCode: "INSUFFICIENT_ACCESS" });
  const idIn = (q) => q.match(/'(\w+)'/)[1];

  // ---------- lookup filters ----------

  const lf = (id, source, target, extra = {}) => ({ Id: id, DeveloperName: `nf_${id}`, SourceFieldDefinitionId: source, TargetEntityDefinitionId: target, Active: true, ...extra });
  const item = (field, valueField = null) => ({ field, operation: "equals", value: valueField ? null : "x", valueField });
  const LF_ROWS = [
    lf("0JZ1", "Contact.AccountId", "Account"),
    lf("0JZ2", "Opportunity.Account", "Account"),
    lf("0JZ3", "01Iaj00000GZTsL.00Naj00006P2h7V", "Contact"),
    lf("0JZ4", "Contact.Partner__c", "Contact", { Active: false }),
    lf("0JZ5", "Contact.AccountId", "Lead"),
    lf("0JZ6", "01Iaj00000GZTsL.00Naj00006P2h7W", "01Iaj00000GZTsXXXX"),
    lf("0JZ7", "Task.WhatId", "Contact"),
  ];
  const LF_META = {
    "0JZ1": { active: true, filterItems: [item("Account.Industry")] },
    "0JZ2": { active: true, filterItems: [item("Account.Name")] },
    "0JZ3": { active: true, filterItems: [item("Contact.Title", "$Source.Account__r.Industry")] },
    "0JZ4": { active: false, filterItems: [item("Contact.Account.Industry")] },
    "0JZ5": { active: true, filterItems: [item("Lead.Industry")] }, // another object's Industry
    "0JZ6": { active: true, filterItems: [item("Widget__c.Name")] }, // a custom target
    "0JZ7": { active: true, filterItems: [item("Contact.Title", "$Source.What.Industry")] },
  };
  const lfRoutes = (over = {}, extra = []) => [
    [/FROM LookupFilter$/, () => ({ records: LF_ROWS })],
    [/Metadata FROM LookupFilter WHERE Id = '(\w+)'/, (q) => {
      const id = idIn(q);
      if (over[id]) return over[id]();
      return { records: [{ Id: id, Metadata: LF_META[id] }] };
    }],
    [/FROM CustomField WHERE Id IN/, () => ({ records: [
      { Id: "00Naj00006P2h7VEAR", DeveloperName: "Primary_Contact", NamespacePrefix: null, EntityDefinition: { QualifiedApiName: "Widget__c", Label: "Widget" } },
      { Id: "00Naj00006P2h7WEAR", DeveloperName: "Gone", NamespacePrefix: "ns", EntityDefinition: { QualifiedApiName: "Widget__c", Label: "Widget" } },
    ] })],
    [/FROM EntityDefinition WHERE DurableId IN/, () => ({ records: [
      { DurableId: "01Iaj00000GZTsL", QualifiedApiName: "Widget__c", Label: "Widget" },
      { DurableId: "01Iaj00000GZTsX", QualifiedApiName: "Gadget__c", Label: "Gadget" },
    ] })],
    ...extra,
  ];

  await test("lookup filters: each match form is found with name, object, kind, how and why; the other-object field, the custom target and a plain field are not", async () => {
    const log = [];
    const lines = [];
    const r = await readLookupFilters(fakeApi(lfRoutes(), log), IND, { describe: describeFn, progress: (t) => lines.push(t) });
    assert.equal(r.state, "checked");
    assert.deepEqual(r.found, [
      { name: "Account ID (AccountId)", objectLabel: "Contact", kind: "Lookup filter", how: "uses", why: "lookup filter; Account.Industry" },
      { name: "Primary Contact (Primary_Contact__c)", objectLabel: "Widget", kind: "Lookup filter", how: "uses", why: "lookup filter; Account.Industry through $Source.Account__r" },
      { name: "Partner__c", objectLabel: "Contact", kind: "Lookup filter", how: "uses", why: "lookup filter (inactive); Account.Industry through Account" },
      { name: "Related To ID (WhatId)", objectLabel: "Task", kind: "Lookup filter", how: "may", why: "lookup filter; $Source.What can point to Account, Opportunity" },
    ]);
    assert.equal(r.read, 7);
    assert.equal(r.of, 7);
    assert.deepEqual(r.unread, []);
    assert.ok(log.every((q) => q.tooling && /^SELECT /.test(q.soql)), "Tooling SELECTs only");
    assert.equal(log.filter((q) => /Metadata FROM LookupFilter WHERE Id/.test(q.soql)).length, 7, "one read per filter, no sample");
    assert.equal(lines[0], "Reading lookup filters: 0 of 7");
    assert.ok(lines.includes("Reading lookup filters: 7 of 7"));
  });

  await test("lookup filters: a filter whose lookup field cannot be named keeps its raw name instead of being dropped", async () => {
    const routes = lfRoutes({}, []).filter(([re]) => !/CustomField|EntityDefinition/.test(String(re)));
    routes.push([/FROM CustomField WHERE Id IN/, () => { throw new Error("no"); }], [/FROM EntityDefinition WHERE/, () => { throw new Error("no"); }]);
    const r = await readLookupFilters(fakeApi(routes), IND, { describe: describeFn });
    assert.equal(r.state, "checked");
    const w = r.found.find((f) => f.how === "may" && /Widget|\$Source/.test(f.why) === false);
    assert.ok(r.found.some((f) => f.name === "01Iaj00000GZTsL.00Naj00006P2h7V"), "raw source name shown");
    assert.ok(!w || w.name);
    assert.equal(r.found.find((f) => f.name === "01Iaj00000GZTsL.00Naj00006P2h7V").how, "may", "the unplaced $Source path is a may");
    assert.equal(r.of, 7);
  });

  await test("lookup filters: a failed read, a 403 and a hidden Metadata are unread, counted X of Y", async () => {
    const r = await readLookupFilters(fakeApi(lfRoutes({
      "0JZ1": () => { throw new Error("boom"); },
      "0JZ3": () => { throw fail403(); },
      "0JZ4": () => ({ records: [{ Metadata: null }] }),
    })), IND, { describe: describeFn });
    assert.equal(r.state, "checked");
    assert.deepEqual(r.unread, [
      { name: "Account ID (AccountId) (lookup filter)", reason: "failed" },
      { name: "Primary Contact (Primary_Contact__c) (lookup filter)", reason: "noPermission" },
      { name: "Partner__c (lookup filter)", reason: "noPermission" },
    ]);
    assert.equal(r.read, 4);
    assert.equal(r.of, 7);
    assert.deepEqual(r.found.map((f) => f.how), ["may"]);
  });

  await test("lookup filters: the first list failing is notChecked with the raw text; 403 is noPermission", async () => {
    const bad = await readLookupFilters(fakeApi([[/FROM LookupFilter$/, () => { throw new Error("INVALID_TYPE: nope"); }]]), IND, { describe: describeFn });
    assert.deepEqual([bad.state, bad.reason], ["notChecked", "failed"]);
    assert.match(bad.raw, /INVALID_TYPE: nope/);
    const no = await readLookupFilters(fakeApi([[/FROM LookupFilter$/, () => { throw fail403(); }]]), IND, { describe: describeFn });
    assert.equal(no.reason, "noPermission");
  });

  await test("lookup filters: a $User field matches a User field; valueField is checked too", async () => {
    const rows = [lf("0JZ8", "Contact.AccountId", "Account")];
    const routes = [[/FROM LookupFilter$/, () => ({ records: rows })], [/WHERE Id/, () => ({ records: [{ Metadata: { filterItems: [item("Account.Name", "$User.Department")] } }] })]];
    const r = await readLookupFilters(fakeApi(routes), { kind: "field", object: "User", field: "Department" }, { describe: describeFn });
    assert.deepEqual(r.found.map((f) => [f.how, f.why]), [["uses", "lookup filter; User.Department through $User"]]);
  });

  // ---------- workflow rules and field updates ----------

  const WR_ROWS = [
    { Id: "01Q1", Name: "Banking_Rule", TableEnumOrId: "Account", NamespacePrefix: null },
    { Id: "01Q2", Name: "Contact_Rule", TableEnumOrId: "Contact", NamespacePrefix: null },
    { Id: "01Q3", Name: "Lead_Rule", TableEnumOrId: "Lead", NamespacePrefix: null },
    { Id: "01Q4", Name: "Formula_Rule", TableEnumOrId: "Account", NamespacePrefix: "pkg" },
    { Id: "01Q5", Name: "Plain_Rule", TableEnumOrId: "Account", NamespacePrefix: null },
  ];
  const crit = (field, valueField = null) => ({ field, operation: "equals", value: valueField ? null : "x", valueField });
  const WR_META = {
    "01Q1": { active: true, criteriaItems: [crit("Account.Name"), crit("Account.Industry")] },
    "01Q2": { active: true, criteriaItems: [crit("Contact.Account.Industry")] },
    "01Q3": { active: true, criteriaItems: [crit("Lead.Industry")] },
    "01Q4": { active: false, formula: 'ISPICKVAL(Industry, "Retail")' },
    "01Q5": { active: true, criteriaItems: [crit("Account.Name")] },
  };
  const WF_ROWS = [
    { Id: "04Y1", Name: "Set_Industry", SourceTableEnumOrId: "Account", FieldDefinitionId: "Account.Industry", NamespacePrefix: null },
    { Id: "04Y2", Name: "Set_Lead_Industry", SourceTableEnumOrId: "Lead", FieldDefinitionId: "Lead.Industry", NamespacePrefix: null },
    { Id: "04Y3", Name: "Note_From_Parent", SourceTableEnumOrId: "Account", FieldDefinitionId: "Account.Description", NamespacePrefix: null },
    { Id: "04Y4", Name: "Set_Name_From_Industry", SourceTableEnumOrId: "Account", FieldDefinitionId: "Account.Name", NamespacePrefix: null },
    { Id: "04Y5", Name: "Set_Priority", SourceTableEnumOrId: "Case", FieldDefinitionId: "Case.Priority", NamespacePrefix: null },
    { Id: "04Y6", Name: "No_Definition", SourceTableEnumOrId: "Account", FieldDefinitionId: null, NamespacePrefix: null },
  ];
  const WF_META = {
    "04Y1": { field: "Industry", operation: "Literal", literalValue: "Other" },
    "04Y2": { field: "Industry", operation: "Literal", literalValue: "Other" },
    "04Y3": { field: "Description", operation: "Formula", formula: "TEXT(Parent.Industry)" },
    "04Y4": { field: "Name", operation: "Formula", formula: 'TEXT(Industry) & " Inc"' },
    "04Y5": { field: "Priority", operation: "Literal", literalValue: "High" },
    "04Y6": { field: "Industry", operation: "Literal", literalValue: "x" },
  };
  const wfRoutes = (over = {}) => [
    [/FROM WorkflowRule$/, () => ({ records: WR_ROWS })],
    [/FROM WorkflowFieldUpdate$/, () => ({ records: WF_ROWS })],
    [/Metadata FROM WorkflowRule WHERE Id = '(\w+)'/, (q) => { const id = idIn(q); return over[id] ? over[id]() : { records: [{ Id: id, Metadata: WR_META[id] }] }; }],
    [/Metadata FROM WorkflowFieldUpdate WHERE Id = '(\w+)'/, (q) => { const id = idIn(q); return over[id] ? over[id]() : { records: [{ Id: id, Metadata: WF_META[id] }] }; }],
  ];

  await test("workflow rules: criteria are uses, a formula is a mention, a set field is uses 'sets', inactive says so; the Lead field and a plain rule are not", async () => {
    const log = [];
    const lines = [];
    const r = await readWorkflowRules(fakeApi(wfRoutes(), log), IND, { describe: describeFn, progress: (t) => lines.push(t) });
    assert.equal(r.state, "checked");
    assert.deepEqual(r.found, [
      { id: "01Q1", name: "Banking_Rule", objectLabel: "Account", kind: "Workflow rule", how: "uses", why: "workflow rule criteria; Account.Industry" },
      { id: "01Q2", name: "Contact_Rule", objectLabel: "Contact", kind: "Workflow rule", how: "uses", why: "workflow rule criteria; Account.Industry through Account" },
      { id: "01Q4", name: "pkg__Formula_Rule", objectLabel: "Account", kind: "Workflow rule", how: "mentions", why: "workflow rule formula (inactive); Industry on this object" },
      { id: "04Y1", name: "Set_Industry", objectLabel: "Account", kind: "Field update", how: "uses", why: "field update; sets Industry" },
      { id: "04Y3", name: "Note_From_Parent", objectLabel: "Account", kind: "Field update", how: "mentions", why: "field update formula; Account.Industry through Parent" },
      { id: "04Y4", name: "Set_Name_From_Industry", objectLabel: "Account", kind: "Field update", how: "mentions", why: "field update formula; Industry on this object" },
      { id: "04Y6", name: "No_Definition", objectLabel: "Account", kind: "Field update", how: "uses", why: "field update; sets Industry" },
    ]);
    assert.equal(r.read, 11);
    assert.equal(r.of, 11);
    assert.deepEqual(r.unread, []);
    assert.ok(log.every((q) => q.tooling && /^SELECT /.test(q.soql)));
    assert.equal(log.filter((q) => /Metadata FROM/.test(q.soql)).length, 11, "Metadata of every rule and every field update");
    assert.equal(lines[0], "Reading workflow rules and field updates: 0 of 11");
    assert.ok(lines.includes("Reading workflow rules and field updates: 11 of 11"));
  });

  await test("workflow rules: Priority on Case is a 'sets' use and nothing else matches", async () => {
    const r = await readWorkflowRules(fakeApi(wfRoutes()), { kind: "field", object: "Case", field: "Priority" }, { describe: describeFn });
    assert.deepEqual(r.found.map((f) => [f.name, f.how, f.why]), [["Set_Priority", "uses", "field update; sets Priority"]]);
  });

  await test("workflow rules: a failed read, a 403 and hidden Metadata are unread, counted X of Y", async () => {
    const r = await readWorkflowRules(fakeApi(wfRoutes({
      "01Q1": () => { throw new Error("boom"); },
      "01Q4": () => { throw fail403(); },
      "04Y1": () => ({ records: [{ Metadata: null }] }),
    })), IND, { describe: describeFn });
    assert.deepEqual(r.unread, [{ name: "Banking_Rule (workflow rule)", reason: "failed" }, { name: "pkg__Formula_Rule (workflow rule)", reason: "noPermission" }, { name: "Set_Industry (field update)", reason: "noPermission" }]);
    assert.equal(r.read, 8);
    assert.equal(r.of, 11);
    assert.deepEqual(r.found.map((f) => f.name), ["Contact_Rule", "Note_From_Parent", "Set_Name_From_Industry", "No_Definition"]);
  });

  await test("workflow rules: either first list failing is notChecked with the raw text; 403 is noPermission", async () => {
    const bad = await readWorkflowRules(fakeApi([[/FROM WorkflowRule$/, () => { throw new Error("weird failure"); }]]), IND, { describe: describeFn });
    assert.deepEqual([bad.state, bad.reason], ["notChecked", "failed"]);
    assert.match(bad.raw, /weird failure/);
    const no = await readWorkflowRules(fakeApi([[/FROM WorkflowRule$/, () => ({ records: [] })], [/FROM WorkflowFieldUpdate$/, () => { throw fail403(); }]]), IND, { describe: describeFn });
    assert.equal(no.reason, "noPermission");
    const none = await readWorkflowRules(fakeApi([[/FROM WorkflowRule$/, () => ({ records: [] })], [/FROM WorkflowFieldUpdate$/, () => ({ records: [] })]]), IND, { describe: describeFn });
    assert.deepEqual([none.state, none.found, none.read, none.of], ["checked", [], 0, 0]);
  });

  await test("workflow rules: a custom object given as an Id is resolved, and a cross-object field update names its target object", async () => {
    const routes = [
      [/FROM WorkflowRule$/, () => ({ records: [{ Id: "01Q9", Name: "Widget_Rule", TableEnumOrId: "01Iaj00000GZTsLEAX", NamespacePrefix: null }] })],
      [/FROM WorkflowFieldUpdate$/, () => ({ records: [{ Id: "04Y9", Name: "Cross", SourceTableEnumOrId: "Contact", FieldDefinitionId: null, NamespacePrefix: null }] })],
      [/FROM WorkflowRule WHERE Id/, () => ({ records: [{ Metadata: { active: true, formula: "TEXT(Account__r.Industry)" } }] })],
      [/FROM WorkflowFieldUpdate WHERE Id/, () => ({ records: [{ Metadata: { field: "Industry", targetObject: "Account", operation: "Literal" } }] })],
      [/FROM EntityDefinition WHERE DurableId IN/, () => ({ records: [{ DurableId: "01Iaj00000GZTsL", QualifiedApiName: "Widget__c", Label: "Widget" }] })],
    ];
    const r = await readWorkflowRules(fakeApi(routes), IND, { describe: describeFn });
    assert.deepEqual(r.found.map((f) => [f.name, f.objectLabel, f.how, f.why]), [
      ["Widget_Rule", "Widget", "mentions", "workflow rule formula; Account.Industry through Account__r"],
      ["Cross", "Contact", "uses", "field update; sets Industry"],
    ]);
  });

  await test("workflow rules: a time trigger's date field is a use, and says it is a time trigger's date", async () => {
    const trigger = (offsetFromField) => ({ actions: [], offsetFromField, timeLength: "1", workflowTimeTriggerUnit: "Days" });
    const meta = {
      "01QA": { active: true, criteriaItems: [crit("Opportunity.Name")], workflowTimeTriggers: [trigger(null), trigger("Opportunity.CloseDate")] },
      "01QB": { active: false, formula: "ISNEW()", workflowTimeTriggers: [trigger("Opportunity.CloseDate")] },
      "01QC": { active: true, criteriaItems: [crit("Opportunity.CloseDate")], workflowTimeTriggers: [trigger("Opportunity.CloseDate")] },
      "01QD": { active: true, criteriaItems: [], workflowTimeTriggers: [trigger(null), trigger(undefined), trigger("Opportunity.CreatedDate")] },
      "01QE": { active: true, formula: "ISBLANK(CloseDate)", workflowTimeTriggers: [trigger("Opportunity.CloseDate")] },
    };
    const routes = [
      [/FROM WorkflowRule$/, () => ({ records: Object.keys(meta).map((id) => ({ Id: id, Name: id, TableEnumOrId: "Opportunity", NamespacePrefix: null })) })],
      [/FROM WorkflowFieldUpdate$/, () => ({ records: [] })],
      [/FROM WorkflowRule WHERE Id/, (q) => ({ records: [{ Metadata: meta[idIn(q)] }] })],
    ];
    const r = await readWorkflowRules(fakeApi(routes), { kind: "field", object: "Opportunity", field: "CloseDate" }, { describe: describeFn });
    assert.deepEqual(r.found.map((f) => [f.name, f.how, f.why]), [
      ["01QA", "uses", "workflow rule time trigger date; Opportunity.CloseDate"],
      ["01QB", "uses", "workflow rule time trigger date (inactive); Opportunity.CloseDate"],
      ["01QC", "uses", "workflow rule criteria; Opportunity.CloseDate"],
      ["01QE", "uses", "workflow rule time trigger date; Opportunity.CloseDate"], // a sure use outranks the formula's mention
    ]);
    assert.deepEqual(Object.keys(r.found[0]), ["id", "name", "objectLabel", "kind", "how", "why"]);
  });

  await test("workflow field updates: a definition that holds Ids falls back to Metadata.field, and the object is resolved; a cross-object update by its lookup", async () => {
    const WD = { ...D, Rec__c: { label: "Rec", fields: [{ name: "Status__c" }, { name: "Parent__c", relationshipName: "Parent__r", referenceTo: ["Account"] }] } };
    const rows = [
      { Id: "04YA", Name: "By_Field_Id", SourceTableEnumOrId: "Rec__c", FieldDefinitionId: "Rec__c.00N000000000001", NamespacePrefix: null },
      { Id: "04YB", Name: "By_Object_Id", SourceTableEnumOrId: "01I000000000001AAA", FieldDefinitionId: "01I000000000001.00N000000000001", NamespacePrefix: null },
      { Id: "04YC", Name: "To_Parent", SourceTableEnumOrId: "Rec__c", FieldDefinitionId: null, NamespacePrefix: null },
      { Id: "04YD", Name: "Packaged", SourceTableEnumOrId: "Rec__c", FieldDefinitionId: "Rec__c.00N000000000002", NamespacePrefix: null },
    ];
    const meta = { "04YA": { field: "Status__c" }, "04YB": { field: "Status__c" }, "04YC": { field: "Status__c", targetObject: "Parent__c" }, "04YD": { field: "ns__Status__c" } };
    const routes = [
      [/FROM WorkflowRule$/, () => ({ records: [] })], [/FROM WorkflowFieldUpdate$/, () => ({ records: rows })],
      [/FROM WorkflowFieldUpdate WHERE Id/, (q) => ({ records: [{ Metadata: { operation: "Literal", ...meta[idIn(q)] } }] })],
      [/FROM EntityDefinition WHERE DurableId IN/, () => ({ records: [{ DurableId: "01I000000000001", QualifiedApiName: "Rec__c", Label: "Rec" }] })],
    ];
    const go = async (object, field) => (await readWorkflowRules(fakeApi(routes), { kind: "field", object, field }, { describe: async (o) => WD[o] || null })).found.map((f) => f.name);
    assert.deepEqual(await go("Rec__c", "Status__c"), ["By_Field_Id", "By_Object_Id"]);
    assert.deepEqual(await go("Account", "Status__c"), ["To_Parent"]);
    assert.deepEqual(await go("Rec__c", "ns__Status__c"), ["Packaged"]);
  });

  // ---------- the readers together ----------

  await test("both readers are registered: lookup filters apply to standard fields only, workflow rules to custom fields too", () => {
    assert.deepEqual(READERS.map((r) => r.place).slice(0, 4), ["validationRules", "formulaFields", "lookupFilters", "workflowRules"]);
    for (const r of [lookupFiltersReader, workflowRulesReader]) {
      assert.equal(r.applies(IND), true);
      assert.equal(r.applies({ kind: "field", object: "Account", field: "Status__c" }), r === workflowRulesReader);
      assert.equal(r.applies({ kind: "field", object: "Account", field: "ns__Status__c" }), r === workflowRulesReader);
      assert.equal(r.applies({ kind: "text", text: "Status__c" }), false);
      assert.equal(r.applies({ kind: "object", object: "Account" }), false);
      assert.equal(r.applies(null), false);
    }
  });

  await test("through runReaders: normal result shape; no api and no demo is notChecked; a custom field runs the workflow reader only", async () => {
    const out = await runReaders(fakeApi([...lfRoutes(), ...wfRoutes()]), IND, { describe: describeFn }, [lookupFiltersReader, workflowRulesReader]);
    assert.deepEqual(out.map((o) => [o.place, o.result.state]), [["lookupFilters", "checked"], ["workflowRules", "checked"]]);
    const none = await runReaders(null, IND, { describe: describeFn, demo: {} }, [lookupFiltersReader, workflowRulesReader]);
    assert.ok(none.every((o) => o.result.state === "notChecked" && o.result.reason === "failed"));
    assert.deepEqual((await runReaders(fakeApi(wfRoutes()), { kind: "field", object: "Account", field: "Status__c" }, { describe: describeFn }, [lookupFiltersReader, workflowRulesReader])).map((o) => [o.place, o.result.state]), [["workflowRules", "checked"]]);
  });

  // ---------- the demo ----------

  await test("demo: the same matching runs on the synthetic data; Account.Industry finds the expected places, Lead.Industry is not a match", async () => {
    const demo = sample().readers;
    const out = Object.fromEntries((await runReaders(null, IND, { describe: async () => null, demo })).map((o) => [o.place, o.result]));
    const lfd = out.lookupFilters;
    assert.equal(lfd.state, "checked");
    assert.deepEqual(lfd.found.map((f) => [f.name, f.objectLabel, f.how]), [
      ["Account ID (AccountId)", "Contact", "uses"],
      ["Primary Contact (Primary_Contact__c)", "Widget", "uses"],
      ["Contact ID (ContactId)", "Case", "uses"],
    ]);
    assert.match(lfd.found[2].why, /^lookup filter \(inactive\); /);
    assert.equal(lfd.read, 5);
    assert.equal(lfd.of, 6);
    assert.deepEqual(lfd.unread, [{ name: "ReportsToId (lookup filter)", reason: "noPermission" }]);
    const wr = out.workflowRules;
    assert.deepEqual(wr.found.map((f) => [f.name, f.kind, f.how]), [
      ["Industry_Is_Banking", "Workflow rule", "uses"],
      ["Contact_Of_Energy_Account", "Workflow rule", "uses"],
      ["Formula_Rule", "Workflow rule", "mentions"],
      ["Set_Industry_Other", "Field update", "uses"],
      ["Note_From_Parent_Industry", "Field update", "mentions"],
    ]);
    assert.ok(!wr.found.some((f) => /Lead/.test(f.name)), "Lead.Industry is not Account.Industry");
    assert.equal(wr.read, 9);
    assert.equal(wr.of, 10);
    assert.deepEqual(wr.unread, [{ name: "pkg__Hidden_Package_Rule (workflow rule)", reason: "noPermission" }]);
    // the Lead field finds the Lead items instead
    const lead = Object.fromEntries((await runReaders(null, { kind: "field", object: "Lead", field: "Industry" }, { demo })).map((o) => [o.place, o.result]));
    assert.deepEqual(lead.workflowRules.found.map((f) => f.name), ["Lead_Industry_Check", "Set_Lead_Industry"]);
    assert.deepEqual(lead.lookupFilters.found.map((f) => f.name), ["Lead (Lead__c)"]);
    // the custom demo field: a rule on it, and a field update whose definition holds the field's Id
    const custom = await runReaders(null, { kind: "field", object: "Account", field: "Status__c" }, { demo }, [lookupFiltersReader, workflowRulesReader]);
    assert.deepEqual(custom.map((o) => [o.place, o.result.found.map((f) => [f.name, f.how, f.why])]), [["workflowRules", [
      ["Account_Status_Closed", "uses", "workflow rule criteria; Account.Status__c"], ["Reopen_Account", "uses", "field update; sets Status__c"]]]]);
  });

  await test("demo: placeholder ids only (no real Salesforce Ids) in the new sections", () => {
    const r = sample().readers;
    const ids = JSON.stringify({ a: r.lookupFilters, b: r.workflowRules }).match(/\b[0-9A-Za-z]{18}\b/g) || [];
    assert.ok(ids.length > 0);
    for (const id of ids.filter((x) => /^(00J|00Q|00Y|00N|01I)/.test(x))) assert.match(id, /^[0-9A-Z]{3}0{9}\d{3}AAA$/, id);
  });

  // ---------- guards ----------

  await test("rules reader file: licence first, read-only, no fetch, no HTML insertion, no write verbs, only Tooling queries", () => {
    const f = "tools/flow-usage/flow-usage-rules-read.js";
    const t = text(...f.split("/"));
    assert.ok(t.startsWith("// Copyright (c) 2026 Sean R Fulton."), "licence comment first");
    for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.", "document.", "window.", "fetch(", "XMLHttpRequest", "eval(", "method:"]) assert.ok(!t.includes(bad), `${f} contains ${bad}`);
    const code = t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT|POST|PATCH|PUT)\b/.test(code), "a write verb");
    assert.ok(!/\bapi\.(get|post|patch|delete|put|fetch)\b/i.test(t), "only api.query is used");
    const calls = t.split("\n").filter((l) => /api\.query\(/.test(l));
    assert.equal(calls.length, 1, "one place calls api.query");
    assert.ok(calls.every((l) => /tooling: true/.test(l)), "every query is a Tooling query");
    assert.ok(!/\.Name\s*=\s*\w+\.value\b|textContent|createElement/.test(code), "no page code here");
  });
}

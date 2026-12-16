// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the "Where is it used?" readers for standard fields on page layouts (and compact layouts), Lightning
// pages and quick actions (issue #282). Called from run_tests.mjs with its shared `test` function. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { pageLayoutsReader, readPageLayouts, matchColumnToken, matchLayout, matchCompactLayout, compoundOf } from "../tools/flow-usage/flow-usage-layouts-read.js";
import { lightningPagesReader, quickActionsReader, readLightningPages, readQuickActions, collectPageRefs } from "../tools/flow-usage/flow-usage-pages-read.js";
import { READERS, runReaders } from "../tools/flow-usage/flow-usage-readers.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const sample = () => JSON.parse(text("samples", "flow_usage.json"));

const IND = { kind: "field", object: "Account", field: "Industry" };
const STAGE = { kind: "field", object: "Opportunity", field: "StageName" };
const D = {
  Account: { label: "Account", fields: [{ name: "Industry", label: "Industry" }, { name: "ParentId", relationshipName: "Parent", referenceTo: ["Account"] }] },
  Contact: { label: "Contact", fields: [{ name: "AccountId", label: "Account ID", relationshipName: "Account", referenceTo: ["Account"] }] },
  Lead: { label: "Lead", fields: [{ name: "Industry", label: "Industry" }] },
  Task: { label: "Task", fields: [{ name: "WhatId", relationshipName: "What", referenceTo: ["Account", "Opportunity"] }] },
};
const describeFn = async (o) => D[o] || null;

const fakeApi = (routes, log = []) => ({
  query: async (soql, opts = {}) => {
    log.push({ soql, tooling: !!opts.tooling });
    for (const [re, fn] of routes) if (re.test(soql)) return fn(soql);
    throw new Error(`no route for ${soql}`);
  },
});
const idIn = (q) => q.match(/'(\w+)'/)[1];
const item = (field) => ({ field, behavior: "Edit" });
const section = (...fields) => ({ layoutColumns: [{ layoutItems: fields.map(item) }] });

export async function run(test) {
  // ---------- layout matching ----------

  await test("related list column tokens: object and field must match with capitals and underscores ignored; a token with no object part never matches", () => {
    assert.equal(matchColumnToken("OPPORTUNITY.STAGE_NAME", STAGE), true);
    assert.equal(matchColumnToken("opportunity.stagename", STAGE), true);
    assert.equal(matchColumnToken("OPPORTUNITY.NAME", STAGE), false);
    assert.equal(matchColumnToken("CONTACT.STAGE_NAME", STAGE), false);
    assert.equal(matchColumnToken("STAGE_NAME", STAGE), false, "no object part");
    assert.equal(matchColumnToken("", STAGE), false);
    assert.equal(matchColumnToken("CORE.OPPORTUNITY.STAGE_NAME", STAGE), true, "the last two parts");
    assert.equal(matchColumnToken("ACCOUNT.INDUSTRY", IND), true);
  });

  await test("compound fields: a part of Name or an address maps to the compound field", () => {
    assert.equal(compoundOf("Contact", "FirstName"), "Name");
    assert.equal(compoundOf("Lead", "LastName"), "Name");
    assert.equal(compoundOf("Account", "BillingCity"), "BillingAddress");
    assert.equal(compoundOf("Account", "ShippingCountry"), "ShippingAddress");
    assert.equal(compoundOf("Contact", "MailingStreet"), "MailingAddress");
    assert.equal(compoundOf("Lead", "City"), "Address");
    assert.equal(compoundOf("Account", "City"), null);
    assert.equal(compoundOf("Account", "Industry"), null);
  });

  await test("page layout: a field on the object's own layout is uses; the same name on another object is not; related list columns on any layout are may", () => {
    const own = matchLayout({ layoutSections: [section("Name", "Industry")] }, "Account", IND);
    assert.deepEqual(own, { how: "uses", why: "shows it" });
    assert.equal(matchLayout({ layoutSections: [section("Name", "Industry")] }, "Lead", IND), null, "Lead's Industry is another field");
    const high = matchLayout({ layoutSections: [section("Name")], summaryLayout: { summaryLayoutItems: [{ field: "Industry" }] } }, "Account", IND);
    assert.deepEqual(high, { how: "uses", why: "shows it in the highlights panel" });
    const mini = matchLayout({ layoutSections: [], miniLayout: { fields: ["Industry"] }, multilineLayoutFields: ["Industry"] }, "Account", IND);
    assert.equal(mini.how, "uses");
    assert.match(mini.why, /mini layout/);
    assert.match(mini.why, /multiline/);
    const rel = matchLayout({ layoutSections: [section("Name")], relatedLists: [{ relatedList: "RelatedOpportunityList", fields: ["OPPORTUNITY.NAME", "OPPORTUNITY.STAGE_NAME"] }] }, "Account", STAGE);
    assert.deepEqual(rel, { how: "may", why: "related list RelatedOpportunityList: column OPPORTUNITY.STAGE_NAME may be Opportunity.StageName" });
    // the strongest wins, both whys are kept
    const both = matchLayout({ layoutSections: [section("Industry")], relatedLists: [{ relatedList: "RelatedAccountList", fields: ["ACCOUNT.INDUSTRY"] }] }, "Account", IND);
    assert.equal(both.how, "uses");
    assert.match(both.why, /^shows it; related list RelatedAccountList/);
    // a compound field
    const compound = matchLayout({ layoutSections: [section("Name")] }, "Contact", { kind: "field", object: "Contact", field: "FirstName" });
    assert.deepEqual(compound, { how: "may", why: "shows Name, which includes FirstName" });
    assert.equal(matchLayout(null, "Account", IND), null);
    assert.equal(matchLayout({}, "Account", IND), null);
  });

  await test("compact layout: fields as names or {field}; only the target's object counts", () => {
    assert.equal(matchCompactLayout({ fields: ["Name", "Industry"] }, "Account", IND).how, "uses");
    assert.equal(matchCompactLayout({ fields: [{ field: "Industry" }] }, "Account", IND).how, "uses");
    assert.equal(matchCompactLayout({ fields: ["Industry"] }, "Lead", IND), null);
    assert.equal(matchCompactLayout({}, "Account", IND), null);
    assert.equal(matchCompactLayout({ fields: "Industry" }, "Account", IND), null);
  });

  // ---------- the page layout reader against a fake org ----------

  const LAYOUTS = [
    { Id: "00h1", Name: "Account Layout", TableEnumOrId: "Account" },
    { Id: "00h2", Name: "Account (Marketing) Layout", TableEnumOrId: "Account" },
    { Id: "00h3", Name: "Lead Layout", TableEnumOrId: "Lead" },
    { Id: "00h4", Name: "Widget Layout", TableEnumOrId: "01Iaj00000GZTsL" },
    { Id: "00h5", Name: "Task Layout", TableEnumOrId: "Task" },
    { Id: "00h6", Name: "Hidden Layout", TableEnumOrId: "Account" },
  ];
  const LMETA = {
    "00h1": { layoutSections: [section("Name", "Industry")], relatedLists: [{ relatedList: "RelatedOpportunityList", fields: ["OPPORTUNITY.STAGE_NAME"] }] },
    "00h2": { layoutSections: [section("Name")] },
    "00h3": { layoutSections: [section("Industry")] },
    "00h4": { layoutSections: [section("Name")], relatedLists: [{ relatedList: "RelatedAccountList", fields: ["ACCOUNT.INDUSTRY"] }] },
  };
  const layoutRoutes = (over = {}, compactRows = [], compactMeta = {}) => [
    [/FROM Layout$/, () => ({ records: LAYOUTS })],
    [/Metadata FROM Layout WHERE Id = '(\w+)'/, (q) => {
      const id = idIn(q);
      if (over[id]) return over[id]();
      return { records: [{ Id: id, Metadata: LMETA[id] ?? null }] };
    }],
    [/FROM CompactLayout$/, () => ({ records: compactRows })],
    [/Metadata FROM CompactLayout WHERE Id = '(\w+)'/, (q) => ({ records: [{ Id: idIn(q), Metadata: compactMeta[idIn(q)] ?? null }] })],
    [/FROM EntityDefinition WHERE DurableId IN/, () => ({ records: [{ DurableId: "01Iaj00000GZTsL", QualifiedApiName: "Widget__c", Label: "Widget" }] })],
  ];
  const failTask = () => { throw new Error("Cannot retrieve layout from object"); };

  await test("page layout reader: lists ALL layouts, reads every one, finds uses and may, counts X of Y, never drops an unreadable layout", async () => {
    const log = [];
    const lines = [];
    const r = await readPageLayouts(fakeApi(layoutRoutes({ "00h5": failTask }), log), IND, { describe: describeFn, progress: (t) => lines.push(t) });
    assert.equal(r.state, "checked");
    assert.deepEqual(r.found.map((f) => [f.name, f.kind, f.how, f.objectLabel]), [
      ["Account Layout", "Page layout", "uses", "Account"],
      ["Widget Layout", "Page layout", "may", "Widget__c"],
    ]);
    assert.match(r.found[0].why, /^page layout; shows it$/);
    assert.match(r.found[1].why, /related list RelatedAccountList: column ACCOUNT\.INDUSTRY/);
    assert.equal(r.of, 6);
    assert.equal(r.read, 4, "6 layouts, 1 failed, 1 with no Metadata");
    assert.deepEqual(r.unread, [
      { name: "Task Layout (page layout; Salesforce would not return it)", reason: "failed" },
      { name: "Hidden Layout (page layout; Salesforce returned no details)", reason: "noPermission" },
    ]);
    assert.equal(lines[0], "Reading page layouts: 0 of 6");
    assert.equal(lines.at(-1), "Reading page layouts: 6 of 6");
    // every layout (not only the target object's) got its own Metadata read, and nothing but Tooling reads happened
    assert.equal(log.filter((l) => /Metadata FROM Layout WHERE/.test(l.soql)).length, 6);
    assert.ok(log.every((l) => l.tooling && /^SELECT /.test(l.soql)));
  });

  await test("page layout reader: the 01I table is resolved; an Opportunity column is found on an Account layout", async () => {
    const r = await readPageLayouts(fakeApi(layoutRoutes()), STAGE, { describe: describeFn });
    assert.equal(r.found.length, 1);
    assert.equal(r.found[0].name, "Account Layout");
    assert.equal(r.found[0].how, "may");
  });

  await test("page layout reader: compact layouts are listed under the same place, kind Compact layout; a failed compact list is unread, not dropped", async () => {
    const rows = [{ Id: "0AH1", DeveloperName: "Account_Compact", SobjectType: "Account" }, { Id: "0AH2", DeveloperName: "Lead_Compact", SobjectType: "Lead" }];
    const r = await readPageLayouts(fakeApi(layoutRoutes({ "00h5": failTask }, rows, { "0AH1": { fields: ["Name", "Industry"] }, "0AH2": { fields: ["Industry"] } })), IND, { describe: describeFn });
    assert.equal(r.of, 8);
    assert.deepEqual(r.found.filter((f) => f.kind === "Compact layout").map((f) => [f.name, f.how, f.why]), [["Account_Compact", "uses", "compact layout; shows it"]]);
    const routes = layoutRoutes({ "00h5": failTask });
    routes.splice(2, 1, [/FROM CompactLayout$/, () => { throw Object.assign(new Error("denied"), { status: 403, errorCode: "INSUFFICIENT_ACCESS" }); }]);
    const bad = await readPageLayouts(fakeApi(routes), IND, { describe: describeFn });
    assert.equal(bad.of, 7);
    assert.ok(bad.unread.some((u) => /compact layouts/.test(u.name) && u.reason === "noPermission"));
    assert.ok(bad.read < bad.of);
  });

  await test("page layout reader: a failed first list is notChecked; no api and no demo is notChecked", async () => {
    const r = await readPageLayouts(fakeApi([[/FROM Layout$/, () => { throw Object.assign(new Error("denied"), { status: 403 }); }]]), IND, { describe: describeFn });
    assert.equal(r.state, "notChecked");
    assert.equal(r.reason, "noPermission");
    assert.equal((await readPageLayouts(null, IND, { demo: {} })).state, "notChecked");
  });

  // ---------- Lightning pages ----------

  const fieldInstance = (fieldItem) => ({ fieldInstance: { fieldInstanceProperties: [{ name: "uiBehavior", value: "required" }], fieldItem, identifier: "x", visibilityRule: null }, componentInstance: null });
  const component = (props = [], visibilityRule = null) => ({ componentInstance: { componentInstanceProperties: props, componentName: "c:x", identifier: "y", visibilityRule }, fieldInstance: null });
  const rule = (leftValue, rightValue = "Banking") => ({ booleanFilter: null, criteria: [{ leftValue, operator: "EQUAL", rightValue }] });
  const region = (...itemInstances) => ({ name: "r", type: "Region", itemInstances });

  await test("page references: field items, visibility rules and text are collected from the whole tree", () => {
    const refs = collectPageRefs({ flexiPageRegions: [
      region(fieldInstance("Record.Status")),
      region(component([{ name: "body", value: "Facet-1" }, { name: "t", value: "Hello {!Record.Name} and {!$User.Department}", valueList: null }], rule("{!Record.Industry}", "{!$User.Department}"))),
      region({ fieldInstance: { fieldItem: "Record.Phone", visibilityRule: rule("{!Record.Rating}") }, componentInstance: null }),
    ] });
    const key = (r) => `${r.source}:${r.ref}`;
    assert.deepEqual(refs.map(key).sort(), ["field:Record.Phone", "field:Record.Status", "rule:$User.Department", "rule:Record.Industry", "rule:Record.Rating", "text:$User.Department", "text:Record.Name"]);
    assert.deepEqual(collectPageRefs(null), []);
    assert.deepEqual(collectPageRefs({ identifier: "RecordStatusField", note: "SomeRecord.Industry and Record" }), [], "not part of a longer name, and needs a field part");
  });

  const accountPage = (regions, over = {}) => ({ sobjectType: "Account", flexiPageRegions: regions, ...over });
  const PAGES = [
    { Id: "0M01", DeveloperName: "Acct_Dynamic", MasterLabel: "Account Dynamic", Type: "RecordPage", EntityDefinitionId: "Account" },
    { Id: "0M02", DeveloperName: "Acct_Rule", MasterLabel: "Account Rule", Type: "RecordPage", EntityDefinitionId: "Account" },
    { Id: "0M03", DeveloperName: "Contact_Rule", MasterLabel: "Contact Rule", Type: "RecordPage", EntityDefinitionId: "Contact" },
    { Id: "0M04", DeveloperName: "Acct_Text", MasterLabel: "Account Text", Type: "RecordPage", EntityDefinitionId: "Account" },
    { Id: "0M05", DeveloperName: "Lead_Dynamic", MasterLabel: "Lead Dynamic", Type: "RecordPage", EntityDefinitionId: "Lead" },
    { Id: "0M06", DeveloperName: "Home", MasterLabel: "Home", Type: "HomePage", EntityDefinitionId: null },
    { Id: "0M07", DeveloperName: "Widget_Page", MasterLabel: "Widget Page", Type: "RecordPage", EntityDefinitionId: "01Iaj00000GZTsL" },
    { Id: "0M08", DeveloperName: "Broken", MasterLabel: "Broken", Type: "RecordPage", EntityDefinitionId: "Account" },
    { Id: "0M09", DeveloperName: "Hidden", MasterLabel: "Hidden", Type: "RecordPage", EntityDefinitionId: "Account" },
    { Id: "0M10", DeveloperName: "App_Rule", MasterLabel: "App Rule", Type: "AppPage", EntityDefinitionId: null },
  ];
  const PMETA = {
    "0M01": accountPage([{ name: "outer", type: "Region", itemInstances: [component([{ name: "body", value: "Facet-1" }])] }, { name: "Facet-1", type: "Facet", itemInstances: [fieldInstance("Record.Name"), fieldInstance("Record.Industry")] }]),
    "0M02": accountPage([region(component([], rule("{!Record.Industry}")))]),
    "0M03": { sobjectType: "Contact", flexiPageRegions: [region(component([], rule("{!Record.Account.Industry}")))] },
    "0M04": accountPage([region(component([{ name: "richTextValue", value: "Works in {!Record.Industry}." }]))]),
    "0M05": { sobjectType: "Lead", flexiPageRegions: [region(fieldInstance("Record.Industry"))] },
    "0M06": { flexiPageRegions: [region(component([{ name: "t", value: "{!Record.Industry}" }], rule("{!Record.Industry}")))] },
    "0M07": { flexiPageRegions: [region(fieldInstance("Record.Industry"))] },
    "0M09": null,
    "0M10": { flexiPageRegions: [region(component([], rule("{!$User.Department}")))] },
  };
  const pageRoutes = (over = {}) => [
    [/FROM FlexiPage$/, () => ({ records: PAGES })],
    [/Metadata FROM FlexiPage WHERE Id = '(\w+)'/, (q) => {
      const id = idIn(q);
      if (over[id]) return over[id]();
      return { records: [{ Id: id, Metadata: PMETA[id] ?? null }] };
    }],
    [/FROM EntityDefinition WHERE DurableId IN/, () => ({ records: [{ DurableId: "01Iaj00000GZTsL", QualifiedApiName: "Widget__c", Label: "Widget" }] })],
  ];

  await test("Lightning pages: Dynamic Forms field, visibility rule (own and through a lookup), text mention; other objects and non-record pages are not matches; X of Y", async () => {
    const log = [];
    const lines = [];
    const broken = () => { throw new Error("boom"); };
    const r = await readLightningPages(fakeApi(pageRoutes({ "0M08": broken }), log), IND, { describe: describeFn, progress: (t) => lines.push(t) });
    assert.equal(r.state, "checked");
    assert.deepEqual(r.found.map((f) => [f.name, f.how, f.why, f.kind]), [
      ["Account Dynamic (Acct_Dynamic)", "uses", "Lightning page; shows it (Dynamic Forms)", "Lightning page"],
      ["Account Rule (Acct_Rule)", "uses", "Lightning page; visibility rule; Industry on this object", "Lightning page"],
      ["Contact Rule (Contact_Rule)", "uses", "Lightning page; visibility rule; Account.Industry through Account", "Lightning page"],
      ["Account Text (Acct_Text)", "mentions", "Lightning page; text mentions Industry on this object", "Lightning page"],
    ]);
    assert.equal(r.found[0].objectLabel, "Account");
    assert.equal(r.of, 10, "every Lightning page is read");
    assert.equal(r.read, 8);
    assert.deepEqual(r.unread.map((u) => u.name), ["Broken (Lightning page)", "Hidden (Lightning page; Salesforce returned no details)"]);
    assert.equal(lines.at(-1), "Reading Lightning pages: 10 of 10");
    assert.ok(log.every((l) => l.tooling));
  });

  await test("Lightning pages: $User fields in a visibility rule on a non-record page are found; Record. on a non-record page is not followed", async () => {
    const user = { kind: "field", object: "User", field: "Department" };
    const rows = [{ Id: "0M20", DeveloperName: "Home", MasterLabel: "Home", Type: "HomePage", EntityDefinitionId: null }];
    const routes = [[/FROM FlexiPage$/, () => ({ records: rows })], [/Metadata FROM FlexiPage/, () => ({ records: [{ Id: "0M20", Metadata: { flexiPageRegions: [region(component([], rule("{!$User.Department}")))] } }] })]];
    const r = await readLightningPages(fakeApi(routes), user, { describe: describeFn });
    assert.deepEqual(r.found.map((f) => [f.how, f.why]), [["uses", "Lightning page; visibility rule; User.Department through $User"]]);
  });

  await test("Lightning pages: a cross-object path that cannot be followed is may; one that points at several objects is may", async () => {
    const rows = [{ Id: "0M30", DeveloperName: "Task_Page", MasterLabel: "Task Page", Type: "RecordPage", EntityDefinitionId: "Task" }, { Id: "0M31", DeveloperName: "Case_Page", MasterLabel: "Case Page", Type: "RecordPage", EntityDefinitionId: "Case" }];
    const metas = { "0M30": { flexiPageRegions: [region(component([], rule("{!Record.What.Industry}")))] }, "0M31": { flexiPageRegions: [region(component([], rule("{!Record.Account.Industry}")))] } };
    const routes = [[/FROM FlexiPage$/, () => ({ records: rows })], [/Metadata FROM FlexiPage WHERE Id = '(\w+)'/, (q) => ({ records: [{ Id: idIn(q), Metadata: metas[idIn(q)] }] })]];
    const r = await readLightningPages(fakeApi(routes), IND, { describe: describeFn });
    assert.deepEqual(r.found.map((f) => [f.name, f.how]), [["Task Page (Task_Page)", "may"], ["Case Page (Case_Page)", "may"]]);
    assert.match(r.found[0].why, /What can point to Account, Opportunity/);
    assert.match(r.found[1].why, /could not follow the path/);
  });

  // ---------- quick actions ----------

  const qLayout = (...fields) => ({ quickActionLayoutColumns: [{ quickActionLayoutItems: fields.map((f) => ({ field: f, uiBehavior: "Edit" })) }] });
  const ACTIONS = [
    { Id: "09D1", DeveloperName: "NewAccount", MasterLabel: "New Account", SobjectType: "Global", Type: "Create" },
    { Id: "09D2", DeveloperName: "Set_Banking", MasterLabel: "Set Banking", SobjectType: "Account", Type: "Update" },
    { Id: "09D3", DeveloperName: "New_Banker", MasterLabel: "New Banker", SobjectType: "Account", Type: "Create" },
    { Id: "09D4", DeveloperName: "Update_Lead", MasterLabel: "Update Lead", SobjectType: "Lead", Type: "Update" },
    { Id: "09D5", DeveloperName: "LogACall", MasterLabel: "Log a Call", SobjectType: "Global", Type: "LogACall" },
    { Id: "09D6", DeveloperName: "Hidden", MasterLabel: "Hidden", SobjectType: "Account", Type: "Update" },
    { Id: "09D7", DeveloperName: "Broken", MasterLabel: "Broken", SobjectType: "01Iaj00000GZTsL", Type: "Update" },
    { Id: "09D8", DeveloperName: "Parent_Link", MasterLabel: "Parent Link", SobjectType: "Account", Type: "Create" },
  ];
  const AMETA = {
    "09D1": { targetObject: "Account", quickActionLayout: qLayout("Name", "Industry") },
    "09D2": { quickActionLayout: qLayout("Name"), fieldOverrides: [{ field: "Industry", formula: null, literalValue: "Banking" }] },
    "09D3": { targetObject: "Contact", quickActionLayout: qLayout("Name"), fieldOverrides: [{ field: "Description", formula: 'IF(ISPICKVAL(Account.Industry, "Banking"), "B", "")', literalValue: null }] },
    "09D4": { quickActionLayout: qLayout("Industry") },
    "09D5": { type: "LogACall" },
    "09D6": null,
    "09D8": { targetObject: "Account", targetParentField: "Industry" },
  };
  const actionRoutes = (over = {}) => [
    [/FROM QuickActionDefinition$/, () => ({ records: ACTIONS })],
    [/Metadata FROM QuickActionDefinition WHERE Id = '(\w+)'/, (q) => {
      const id = idIn(q);
      if (over[id]) return over[id]();
      return { records: [{ Id: id, Metadata: AMETA[id] ?? null }] };
    }],
    [/FROM EntityDefinition WHERE DurableId IN/, () => ({ records: [{ DurableId: "01Iaj00000GZTsL", QualifiedApiName: "Widget__c", Label: "Widget" }] })],
  ];

  await test("quick actions: form field, predefined value, formula mention and parent link are found; other objects are not; X of Y", async () => {
    const lines = [];
    const r = await readQuickActions(fakeApi(actionRoutes({ "09D7": () => { throw new Error("boom"); } })), IND, { describe: describeFn, progress: (t) => lines.push(t) });
    assert.equal(r.state, "checked");
    assert.deepEqual(r.found.map((f) => [f.name, f.objectLabel, f.how, f.why]), [
      ["New Account (NewAccount)", "Account", "uses", "quick action; shows it on the action's form"],
      ["Set Banking (Account.Set_Banking)", "Account", "uses", "quick action; sets it: predefined value"],
      ["New Banker (Account.New_Banker)", "Contact", "mentions", "quick action; a predefined value formula (for Description) mentions Account.Industry through Account"],
      ["Parent Link (Account.Parent_Link)", "Account", "uses", "quick action; links the new record to its parent"],
    ]);
    assert.equal(r.of, 8);
    assert.equal(r.read, 6);
    assert.deepEqual(r.unread.map((u) => u.name), ["Hidden (Account.Hidden) (quick action; Salesforce returned no details)", "Broken (Widget__c.Broken) (quick action)"]);
    assert.equal(lines.at(-1), "Reading quick actions: 8 of 8");
  });

  // ---------- the readers together ----------

  await test("the three readers apply to standard fields only and are registered after the #281 readers", () => {
    assert.deepEqual(READERS.map((r) => r.place).slice(4, 7), ["pageLayouts", "lightningPages", "quickActions"]);
    for (const r of [pageLayoutsReader, lightningPagesReader, quickActionsReader]) {
      assert.equal(r.applies(IND), true);
      assert.equal(r.applies({ kind: "field", object: "Account", field: "Status__c" }), false);
      assert.equal(r.applies({ kind: "object", object: "Account" }), false);
      assert.equal(r.applies(null), false);
    }
  });

  await test("through runReaders: normal result shape, and a custom field is left to the dependency list", async () => {
    const api = fakeApi([...layoutRoutes(), ...pageRoutes(), ...actionRoutes()]);
    const out = await runReaders(api, IND, { describe: describeFn }, [pageLayoutsReader, lightningPagesReader, quickActionsReader]);
    assert.deepEqual(out.map((o) => [o.place, o.result.state]), [["pageLayouts", "checked"], ["lightningPages", "checked"], ["quickActions", "checked"]]);
    assert.deepEqual(await runReaders(api, { kind: "field", object: "Account", field: "Status__c" }, {}, [pageLayoutsReader, lightningPagesReader, quickActionsReader]), []);
  });

  // ---------- the demo ----------

  await test("demo: Account.Industry finds layouts, pages and actions through the same matching, and counts what could not be read", async () => {
    const demo = sample().readers;
    const out = Object.fromEntries((await runReaders(null, IND, { describe: async () => null, demo })).map((o) => [o.place, o.result]));
    const pl = out.pageLayouts;
    assert.equal(pl.state, "checked");
    assert.deepEqual(pl.found.map((f) => [f.name, f.kind, f.how]), [
      ["Account Layout", "Page layout", "uses"],
      ["Account (Marketing) Layout", "Page layout", "uses"],
      ["Contact Layout", "Page layout", "may"],
      ["Account_Compact", "Compact layout", "uses"],
    ]);
    assert.match(pl.found[2].why, /related list RelatedAccountList: column ACCOUNT\.INDUSTRY/);
    assert.equal(pl.of, 10);
    assert.equal(pl.read, 8);
    assert.equal(pl.unread.length, 2);
    assert.ok(pl.unread.some((u) => /Task Layout .*would not return it/.test(u.name)));
    const lp = out.lightningPages;
    assert.deepEqual(lp.found.map((f) => [f.name, f.how]), [
      ["Account Record Page (Account_Record_Page)", "uses"],
      ["Account Banking Page (Account_Banking_Page)", "uses"],
      ["Contact Record Page (Contact_Record_Page)", "uses"],
      ["Account Summary Page (Account_Summary_Page)", "mentions"],
    ]);
    assert.equal(lp.of, 9);
    assert.equal(lp.read, 8);
    const qa = out.quickActions;
    assert.deepEqual(qa.found.map((f) => [f.name, f.how]), [
      ["New Account (NewAccount)", "uses"],
      ["Set Banking (Account.Set_Banking)", "uses"],
      ["New Banker (Account.New_Banker)", "mentions"],
    ]);
    assert.equal(qa.of, 6);
    assert.equal(qa.read, 5);
    // the Lead field finds the Lead items only
    const lead = Object.fromEntries((await runReaders(null, { kind: "field", object: "Lead", field: "Industry" }, { describe: async () => null, demo })).map((o) => [o.place, o.result]));
    assert.deepEqual(lead.lightningPages.found.map((f) => f.name), ["Lead Record Page (Lead_Record_Page)"]);
    assert.deepEqual(lead.quickActions.found.map((f) => f.name), ["Update Lead (Lead.Update_Lead)"]);
  });

  await test("demo: placeholder ids only (no real Salesforce Ids) in the new sections", () => {
    const r = sample().readers;
    const ids = JSON.stringify({ a: r.pageLayouts, b: r.lightningPages, c: r.quickActions }).match(/\b[0-9A-Za-z]{18}\b/g) || [];
    assert.ok(ids.length > 0);
    for (const id of ids.filter((x) => /^(00h|0M0|09D|0AH|01I)/.test(x))) assert.match(id, /^[0-9A-Za-z]{3}0{9}\d{3}AAA$/, id);
  });

  // ---------- guards ----------

  await test("layout, page and action reader files: licence first, read-only, no fetch, no HTML insertion, no write verbs, only Tooling queries", () => {
    for (const f of ["tools/flow-usage/flow-usage-layouts-read.js", "tools/flow-usage/flow-usage-pages-read.js"]) {
      const t = text(...f.split("/"));
      assert.ok(t.startsWith("// Copyright (c) 2026 Sean R Fulton."), "licence comment first");
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.", "document.", "window.", "fetch(", "XMLHttpRequest", "eval(", "method:"]) assert.ok(!t.includes(bad), `${f} contains ${bad}`);
      const code = t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT|POST|PATCH|PUT)\b/.test(code), `${f}: a write verb`);
      assert.ok(!/\bapi\.(get|post|patch|delete|put|fetch)\b/i.test(t), "only api.query is used");
      const calls = t.split("\n").filter((l) => /api\.query\(/.test(l));
      assert.ok(calls.length <= 1 && calls.every((l) => /tooling: true/.test(l)), "every query is a Tooling query");
      assert.ok(!/\.Name\s*=\s*\w+\.value\b|textContent|createElement/.test(code), "no page code here");
    }
  });
}

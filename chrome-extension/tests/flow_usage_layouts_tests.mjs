// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the "Where is it used?" readers for standard fields on page layouts (and compact layouts), Lightning
// pages and quick actions (issue #282), and the related list column mapping (issue #300). Called from run_tests.mjs with its shared `test` function. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { pageLayoutsReader, readPageLayouts, matchColumnToken, matchLayout, matchCompactLayout, compoundOf, columnInfo, columnVerdict, checkLayout, unmappedNote, PREFIX_OBJECTS, LIST_OBJECTS, FIELD_ALIASES, NOT_A_FIELD, COLUMN_TOKEN_FIELDS, LAYOUT_TABLE_OBJECTS, ACTIVITY_VIEW_LISTS, ACTIVITY_OWNER_TOKEN } from "../tools/flow-usage/flow-usage-layouts-read.js";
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

  // ---------- related list columns (issue #300); made-up objects and fields ----------

  // made-up describes: Gizmo__c has a child relationship Cogs (Cog__c) and a record name field GizmoNumber__c
  const CD = {
    Account: { fields: [{ name: "Name" }, { name: "Industry" }, { name: "Phone" }, { name: "BillingState" }, { name: "OwnerId", relationshipName: "Owner" }] },
    Contact: { fields: [{ name: "Name" }, { name: "Email" }, { name: "MailingState" }, { name: "Phone" }] },
    Case: { fields: [{ name: "CaseNumber" }, { name: "Status" }, { name: "OwnerId", relationshipName: "Owner" }, { name: "ContactId", relationshipName: "Contact" }] },
    Task: { fields: [{ name: "Subject" }, { name: "Priority" }, { name: "ActivityDate" }] },
    Event: { fields: [{ name: "Subject" }, { name: "ActivityDate" }] },
    User: { fields: [{ name: "Name" }, { name: "Alias" }] },
    Gizmo__c: { fields: [{ name: "GizmoNumber__c", nameField: true }], childRelationships: [{ relationshipName: "Cogs", childSObject: "Cog__c" }, { relationshipName: "Gizmos", childSObject: "Gizmo__c" }] },
    Cog__c: { fields: [{ name: "Name", nameField: true }, { name: "Product2Id", relationshipName: "Product2" }, { name: "Spin__c" }] },
  };
  const t = (object, field) => ({ kind: "field", object, field });
  const lookupOf = (book, asked = []) => (o) => { asked.push(o); return book[o] || null; };
  const verdict = (token, list, layoutObject, target, book = CD, asked) => columnVerdict(token, list, layoutObject, target, lookupOf(book, asked)).verdict;

  await test("columns, style A (prefix): alias prefixes, CORE., Task and Event, field aliases, 3 parts", () => {
    assert.equal(verdict("CASES.STATUS", "RelatedCaseList", "Account", t("Case", "Status")), "match");
    assert.equal(verdict("CASES.CREATED_DATE_DATE_ONLY", "RelatedCaseList", "Account", t("Case", "CreatedDate")), "match");
    assert.equal(verdict("CORE.USERS.FULL_NAME", "RelatedActivityList", "Account", t("User", "Name")), "match", "CORE. dropped, USERS = User, FULL_NAME = Name");
    assert.equal(verdict("CREATEDBY_USER.NAME", "RelatedFooList", "Account", t("User", "Name")), "match");
    for (const o of ["Task", "Event"]) {
      assert.equal(verdict("TASK.DUE_DATE", "RelatedHistoryList", "Account", t(o, "ActivityDate")), "match", `${o}: TASK = Task and Event`);
      assert.equal(verdict("ACTIVITY.SUBJECT", "RelatedEmailStatusList", "Contact", t(o, "Subject")), "match", `${o}: ACTIVITY = Task and Event`);
      assert.equal(verdict("TASK.WHAT_NAME", "RelatedActivityList", "Account", t(o, "WhatId")), "match");
    }
    assert.equal(verdict("ACCOUNT.PHONE1", "RelatedAccountList", "Gizmo__c", t("Account", "Phone")), "match");
    assert.equal(verdict("ACCOUNT.ADDRESS1_STATE", "RelatedAccountList", "Gizmo__c", t("Account", "BillingState")), "match");
    assert.equal(verdict("CONTACT.ADDRESS1_STATE", "RelatedContactList", "Account", t("Contact", "MailingState")), "match");
    assert.equal(verdict("CONTACT.ADDRESS1_STATE", "RelatedContactList", "Account", t("Account", "BillingState")), "other", "Contact's, not Account's");
    assert.equal(verdict("QUOTE_LI.PRODUCT2", "RelatedQuoteLineItemList", "Quote", t("QuoteLineItem", "Product2Id")), "match", "relationship name -> Id field");
    // 3 parts (not CORE.): the last two are object.field, so CONTACT.ACCOUNT.NAME may be Account.Name
    assert.equal(verdict("CONTACT.ACCOUNT.NAME", "RelatedContactList", "Gizmo__c", t("Account", "Name")), "match");
    assert.equal(verdict("CONTACT.ACCOUNT.NAME", "RelatedContactList", "Gizmo__c", t("Contact", "Name")), "other");
    // a prefix of another object is not the target, and needs no describe
    const asked = [];
    assert.equal(verdict("OPPORTUNITY.STAGE_NAME", "RelatedOpportunityList", "Account", t("Account", "Industry"), CD, asked), "other");
    assert.deepEqual(asked, []);
  });

  await test("columns, style B (no prefix, old-style list name): the list gives the object; an unknown list is counted", () => {
    assert.equal(verdict("FULL_NAME", "RelatedContactList", "Account", t("Contact", "Name")), "match");
    assert.equal(verdict("FULL_NAME", "RelatedLeadListIndividual", "Individual", t("Lead", "Name")), "match");
    assert.equal(verdict("FULL_NAME", "RelatedLeadListIndividual", "Individual", t("Contact", "Name")), "other");
    assert.equal(verdict("OWNER_NAME", "RelatedCaseList", "Account", t("Case", "OwnerId")), "match");
    assert.equal(verdict("NAME", "RelatedCaseList", "Account", t("Case", "ContactId")), "match", "the case list's Contact Name column");
    assert.equal(verdict("NAME", "RelatedCaseList", "Account", t("Case", "CaseNumber"), { Case: { fields: [{ name: "CaseNumber", nameField: true }] } }), "other", "the alias wins over the record name field");
    assert.equal(verdict("MEMBER_TYPE", "RelatedCampaignMemberList", "Campaign", t("CampaignMember", "Type")), "match");
    assert.equal(verdict("TOT_NUM_SENT", "RelatedCampaignHierarchyList", "Campaign", t("Campaign", "NumberSent")), "match");
    assert.equal(verdict("FULL_NAME", "RelatedGizmoPeopleList", "Gizmo__c", t("Account", "Industry")), "unmapped", "a list not in the table: object unknown");
  });

  await test("columns, style C (API names): Object.Lookup lists, Activity = Task and Event, child relationships read lazily", () => {
    assert.equal(verdict("Spin__c", "Cog__c.Gizmo__c", "Gizmo__c", t("Cog__c", "Spin__c")), "match");
    assert.equal(verdict("NAME", "Cog__c.Gizmo__c", "Gizmo__c", t("Cog__c", "Name")), "match", "a capital token on an Object.Lookup list");
    for (const o of ["Task", "Event"]) assert.equal(verdict("Subject", "Activity.Gizmo__c", "Gizmo__c", t(o, "Subject")), "match");
    // a child relationship of the layout's object: read only for a token that could be the target
    let asked = [];
    assert.equal(verdict("Product2", "Cogs", "Gizmo__c", t("Cog__c", "Product2Id"), CD, asked), "match", "relationship name -> Id field");
    assert.ok(asked.includes("Gizmo__c"));
    asked = [];
    assert.equal(verdict("Spin__c", "Cogs", "Gizmo__c", t("Cog__c", "Product2Id"), CD, asked), "other", "another API name is never the target");
    assert.deepEqual(asked, [], "no describe for a column that cannot be the target");
    // an unknown relationship: counted only when the token could be the target field
    assert.equal(verdict("Product2", "Mystery__r", "Gizmo__c", t("Cog__c", "Product2Id")), "unmapped");
    assert.equal(verdict("Spin__c", "Mystery__r", "Gizmo__c", t("Cog__c", "Product2Id")), "other");
    assert.equal(verdict("Product2", "Cogs", "Nowhere__c", t("Cog__c", "Product2Id")), "unmapped", "the layout object's describe fails");
    // "Name" shows the record name field (GizmoNumber__c on Gizmo__c)
    assert.equal(verdict("Name", "Gizmos", "Gizmo__c", t("Gizmo__c", "GizmoNumber__c")), "match");
    assert.equal(verdict("Name", "Gizmos", "Gizmo__c", t("Cog__c", "Spin__c")), "other");
    // an alias to another object's field (a contact role list shows the contact's email)
    assert.equal(verdict("ContactEmail", "RelatedContactRoleList", "Opportunity", t("Contact", "Email")), "match");
    assert.equal(verdict("ContactEmail", "RelatedContactRoleList", "Opportunity", t("Contact", "Phone")), "other");
  });

  await test("columns: unknown prefixes, tokens that are no field, not-a-field tokens and describe failures", () => {
    assert.equal(verdict("GIZMO.SIZE", "RelatedGizmoList", "Account", t("Account", "Industry")), "unmapped", "a prefix not in the table");
    assert.equal(verdict("GIZMO__C.SPIN", "RelatedGizmoList", "Account", t("Gizmo__c", "Spin")), "match", "a prefix equal to the target's object");
    assert.equal(verdict("ACCOUNT.TIER_CODE", "RelatedAccountList", "Gizmo__c", t("Account", "Industry")), "unmapped", "no field of Account");
    assert.equal(verdict("ACCOUNT.NAME", "RelatedAccountList", "Gizmo__c", t("Account", "Industry")), "other", "Account.Name, another field");
    assert.equal(verdict("ACTIVITY.TASK", "RelatedActivityList", "Account", t("Task", "Subject")), "other", "IsTask of another object, not this target");
    assert.equal(verdict("ACTIVITY.TASK", "RelatedActivityList", "Account", t("Event", "Subject")), "other");
    assert.equal(verdict("ACTIVITY.TASK", "RelatedActivityList", "Account", t("Task", "IsTask")), "other", "Task has no such field");
    assert.equal(verdict("ACTIVITY.TASK", "RelatedActivityList", "Account", t("OpenActivity", "IsTask")), "match");
    assert.equal(verdict("ACTIVITY.TASK", "RelatedHistoryList", "Account", t("ActivityHistory", "IsTask")), "match");
    assert.equal(verdict("activity.task", "RelatedHistoryList", "Account", t("activityhistory", "istask")), "match", "capitals ignored");
    assert.equal(verdict("ACTIVITY.TASK", "RelatedActivityList", "Account", t("OpenActivity", "Subject")), "other");
    assert.equal(verdict("M.CRITERIA", "RelatedMilestoneList", "Entitlement", t("Account", "Industry")), "other");
    assert.equal(verdict("TASK.PRIORITY", "RelatedActivityList", "Account", t("Event", "Subject")), "other", "a Task field, not on Event");
    assert.equal(verdict("TASK.NOPE", "RelatedActivityList", "Account", t("Event", "Subject")), "unmapped");
    // the target object's describe fails: a token that maps to the target still matches; every other column of it is counted
    const none = {};
    assert.equal(verdict("ACCOUNT.INDUSTRY", "RelatedAccountList", "Gizmo__c", t("Account", "Industry"), none), "match");
    assert.equal(verdict("ACCOUNT.NAME", "RelatedAccountList", "Gizmo__c", t("Account", "Industry"), none), "unmapped");
    assert.equal(verdict("ACCOUNT.PHONE1", "RelatedAccountList", "Gizmo__c", t("Account", "Industry"), none), "other", "an alias needs no describe");
    assert.equal(verdict("", "RelatedAccountList", "Gizmo__c", t("Account", "Industry")), "other");
    // the info alone
    assert.deepEqual(columnInfo("CORE.USERS.ALIAS", "RelatedSolutionList"), { token: "CORE.USERS.ALIAS", style: "prefix", field: "ALIAS", objects: ["User"], unknownPrefix: null });
    assert.equal(columnInfo("Spin__c", "Cogs").byRelationship, true);
    assert.equal(columnInfo("SPIN", "Cogs").byRelationship, false, "a capital token never goes to a child relationship");
  });

  await test("columns: the documented tables are plain data", () => {
    for (const table of [PREFIX_OBJECTS, LIST_OBJECTS]) for (const v of Object.values(table)) assert.ok(Array.isArray(v) && v.length && v.every((x) => typeof x === "string"));
    for (const t2 of Object.values(FIELD_ALIASES)) for (const v of Object.values(t2)) assert.ok(Array.isArray(v) && v.every((x) => typeof x === "string"));
    assert.deepEqual(NOT_A_FIELD, ["M.CRITERIA", "M.MINUTES_TO_COMPLETE"]);
    assert.deepEqual(COLUMN_TOKEN_FIELDS, { "ACTIVITY.TASK": ["OpenActivity.IsTask", "ActivityHistory.IsTask"] });
    assert.deepEqual(LAYOUT_TABLE_OBJECTS, { UserAlt: "User" });
    assert.equal(matchColumnToken("FULL_NAME", t("Contact", "Name"), { list: "RelatedContactList" }), true);
  });

  await test("one layout: finds, columns that could not be mapped (each once) and the describes a column asks for", () => {
    const meta = { layoutSections: [section("Name")], relatedLists: [
      { relatedList: "RelatedAccountList", fields: ["ACCOUNT.NAME", "ACCOUNT.PHONE1", "ACCOUNT.TIER_CODE", "GIZMO.SIZE"] },
      { relatedList: "RelatedGizmoPeopleList", fields: ["FULL_NAME"] },
    ], miniLayout: { relatedLists: [{ relatedList: "RelatedAccountList", fields: ["ACCOUNT.TIER_CODE"] }] } };
    const r = checkLayout(meta, "Gizmo__c", t("Account", "Phone"), lookupOf(CD));
    assert.deepEqual(r.found, { how: "may", why: "related list RelatedAccountList: column ACCOUNT.PHONE1 may be Account.Phone" });
    assert.deepEqual(r.unmapped, [{ token: "ACCOUNT.TIER_CODE", list: "RelatedAccountList" }, { token: "GIZMO.SIZE", list: "RelatedAccountList" }, { token: "FULL_NAME", list: "RelatedGizmoPeopleList" }]);
    assert.deepEqual(checkLayout(meta, "Gizmo__c", t("Account", "Phone")).missing, ["Account"], "Account's describe would settle ACCOUNT.NAME and ACCOUNT.TIER_CODE");
  });

  await test("the note: every token with its list and how many layouts, plain words; none when nothing is left", () => {
    assert.equal(unmappedNote([]), null);
    assert.equal(unmappedNote([{ token: "QUOTE_LI.FOO", list: "RelatedQuoteLineItemList", layouts: 2 }, { token: "BAR", list: "RelatedBarList", layouts: 1 }]),
      "3 related-list columns could not be matched to a field, so they were not checked: BAR in RelatedBarList (1 layout), QUOTE_LI.FOO in RelatedQuoteLineItemList (2 layouts).");
    assert.equal(unmappedNote([{ token: "BAR", list: "RelatedBarList", layouts: 1 }]), "1 related-list column could not be matched to a field, so it was not checked: BAR in RelatedBarList (1 layout).");
    const many = Array.from({ length: 40 }, (_, i) => ({ token: `T${String(i).padStart(2, "0")}.X`, list: "L", layouts: 1 }));
    const text40 = unmappedNote(many);
    assert.match(text40, /^40 related-list columns/);
    for (const m of many) assert.ok(text40.includes(`${m.token} in L (1 layout)`), "no cap: every token is listed");
  });

  await test("page layout reader: the note counts unmapped columns per layout; describes are read lazily, only for columns that need one", async () => {
    const rows = [
      { Id: "00h11", Name: "Gizmo A", TableEnumOrId: "Gizmo__c" },
      { Id: "00h12", Name: "Gizmo B", TableEnumOrId: "Gizmo__c" },
      { Id: "00h13", Name: "Cog Layout", TableEnumOrId: "Cog__c" },
    ];
    const metas = {
      "00h11": { relatedLists: [{ relatedList: "RelatedAccountList", fields: ["ACCOUNT.NAME", "ACCOUNT.TIER_CODE"] }, { relatedList: "Cogs", fields: ["Spin__c", "Product2"] }] },
      "00h12": { relatedLists: [{ relatedList: "RelatedAccountList", fields: ["ACCOUNT.TIER_CODE", "ACCOUNT.PHONE1"] }, { relatedList: "RelatedGizmoPeopleList", fields: ["FULL_NAME"] }] },
      "00h13": { relatedLists: [{ relatedList: "Sprockets", fields: ["Spin__c"] }] },
    };
    const routes = [[/FROM Layout$/, () => ({ records: rows })], [/Metadata FROM Layout WHERE Id = '(\w+)'/, (q) => ({ records: [{ Id: idIn(q), Metadata: metas[idIn(q)] }] })], [/FROM CompactLayout$/, () => ({ records: [] })]];
    const asked = [];
    const describe = async (o) => { asked.push(o); return CD[o] || null; };
    const r = await readPageLayouts(fakeApi(routes), t("Account", "Phone"), { describe });
    assert.deepEqual(r.found.map((f) => [f.name, f.how]), [["Gizmo B", "may"]]);
    assert.deepEqual(r.notes, ["3 related-list columns could not be matched to a field, so they were not checked: ACCOUNT.TIER_CODE in RelatedAccountList (2 layouts), FULL_NAME in RelatedGizmoPeopleList (1 layout)."]);
    assert.deepEqual([...new Set(asked)].sort(), ["Account", "Gizmo__c"], "Account for its columns, Gizmo__c for the label; never Cog__c (Spin__c and Product2 cannot be Account.Phone)");
    // a column that could be the target: the layout object's describe is read for its child relationship
    asked.length = 0;
    const cog = await readPageLayouts(fakeApi(routes), t("Cog__c", "Product2Id"), { describe });
    assert.deepEqual(cog.found.map((f) => f.name), ["Gizmo A"]);
    assert.deepEqual([...new Set(asked)], ["Gizmo__c"], "only the layout object with the Cogs list (and its label); no Account, no Cog__c");
    assert.deepEqual(cog.notes, ["1 related-list column could not be matched to a field, so it was not checked: FULL_NAME in RelatedGizmoPeopleList (1 layout)."], "Sprockets: no such relationship, but Spin__c cannot be Product2Id; the unknown list still counts");
    // every describe fails: a token that maps to the target still matches, the other Account columns are counted
    const failing = await readPageLayouts(fakeApi(routes), t("Account", "Phone"), { describe: async () => { throw new Error("boom"); } });
    assert.deepEqual(failing.found.map((f) => f.name), ["Gizmo B"]);
    assert.match(failing.notes[0], /^4 related-list columns .*ACCOUNT\.NAME in RelatedAccountList \(1 layout\), ACCOUNT\.TIER_CODE in RelatedAccountList \(2 layouts\), FULL_NAME/);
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
    assert.equal(r.notes, undefined, "every column was mapped: no note");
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

  await test("#307: a UserAlt layout is a layout of User; ACTIVITY.TASK may be IsTask on OpenActivity and ActivityHistory, with no unmapped note", async () => {
    const demo = (layouts) => ({ pageLayouts: { layouts, compactLayouts: [], objects: [] }, describes: { OpenActivity: { fields: [{ name: "IsTask" }, { name: "Subject" }] }, ActivityHistory: { fields: [{ name: "IsTask" }, { name: "Subject" }] } } });
    const userLayouts = [
      { id: "00h000000000001AAA", name: "User Layout", table: "User", metadata: { layoutSections: [section("Name")] } },
      { id: "00h000000000002AAA", name: "User Profile Layout", table: "UserAlt", metadata: { layoutSections: [section("Name")] } },
      { id: "00h000000000003AAA", name: "Gizmo Alt Layout", table: "GizmoAlt", metadata: { layoutSections: [section("Name")] } },
    ];
    const r = await readPageLayouts(null, { kind: "field", object: "User", field: "Name" }, { describe: async (o) => (o === "User" ? { label: "User", fields: [] } : null), demo: demo(userLayouts) });
    assert.deepEqual(r.found.map((f) => [f.name, f.how, f.objectLabel]), [["User Layout", "uses", "User"], ["User Profile Layout", "uses", "User"]], "GizmoAlt is not mapped");
    const act = [{ id: "00h000000000004AAA", name: "Account Layout", table: "Account", metadata: { layoutSections: [section("Name")], relatedLists: [
      { relatedList: "RelatedActivityList", fields: ["ACTIVITY.TASK", "TASK.SUBJECT"] }, { relatedList: "RelatedHistoryList", fields: ["ACTIVITY.TASK"] }] } }];
    for (const object of ["OpenActivity", "ActivityHistory"]) {
      const a = await readPageLayouts(null, { kind: "field", object, field: "IsTask" }, { describe: async (o) => ({ label: o, fields: [{ name: "IsTask" }, { name: "Subject" }] }), demo: demo(act) });
      assert.equal(a.found.length, 1);
      assert.equal(a.found[0].how, "may");
      assert.match(a.found[0].why, /related list Related(Activity|History)List: column ACTIVITY\.TASK may be (OpenActivity|ActivityHistory)\.IsTask/);
      assert.equal(a.notes, undefined, "no unmapped note");
    }
    const o = await readPageLayouts(null, { kind: "field", object: "Task", field: "Subject" }, { describe: async () => null, demo: demo(act) });
    assert.equal(o.found.length, 1, "TASK.SUBJECT only");
    assert.doesNotMatch(o.found[0].why, /ACTIVITY\.TASK/);
    assert.equal(o.notes, undefined, "ACTIVITY.TASK is never unmapped");
  });

  await test("#316: activity lists also stand for OpenActivity and ActivityHistory, only for those two targets", async () => {
    const book = { ...CD, OpenActivity: { fields: [{ name: "Subject" }, { name: "Priority" }, { name: "IsTask" }, { name: "OwnerId", relationshipName: "Owner" }, { name: "Status" }] }, ActivityHistory: { fields: [{ name: "Subject" }, { name: "IsTask" }, { name: "OwnerId", relationshipName: "Owner" }, { name: "Status" }] } };
    const oa = (f) => t("OpenActivity", f);
    const ah = (f) => t("ActivityHistory", f);
    assert.equal(verdict("TASK.SUBJECT", "RelatedActivityList", "Account", oa("Subject"), book), "match");
    assert.equal(verdict("TASK.SUBJECT", "RelatedHistoryList", "Account", oa("Subject"), book), "other", "the history list is not OpenActivity");
    assert.equal(verdict("TASK.SUBJECT", "RelatedHistoryList", "Account", ah("Subject"), book), "match");
    assert.equal(verdict("TASK.SUBJECT", "RelatedActivityList", "Account", ah("Subject"), book), "other");
    assert.equal(verdict("TASK.SUBJECT", "Activity.Widget__c", "Account", oa("Subject"), book), "match", "a lookup on Activity: not known which");
    assert.equal(verdict("TASK.SUBJECT", "Activity.Widget__c", "Account", ah("Subject"), book), "match");
    assert.equal(verdict("ACTIVITY.SUBJECT", "RelatedEmailStatusList", "Account", oa("Subject"), book), "other", "not on another list");
    assert.equal(verdict("TASK.SUBJECT", "RelatedEmailStatusList", "Account", oa("Subject"), book), "other");
    assert.equal(verdict("TASK.PRIORITY", "RelatedActivityList", "Account", oa("Subject"), book), "other", "another field of the object");
    assert.equal(verdict("TASK.PRIORITY", "RelatedActivityList", "Account", oa("Priority"), book), "match");
    assert.equal(verdict("TASK.NOPE", "RelatedActivityList", "Account", oa("Subject"), book), "unmapped", "no field of the object: still counted");
    // aliases
    assert.equal(verdict("TASK.DUE_DATE", "RelatedActivityList", "Account", oa("ActivityDate"), book), "match");
    assert.equal(verdict("TASK.WHAT_NAME", "RelatedHistoryList", "Account", ah("WhatId"), book), "match");
    assert.equal(verdict("TASK.WHO_NAME", "RelatedHistoryList", "Account", ah("WhoId"), book), "match");
    assert.equal(verdict("TASK.WHO_NAME", "RelatedHistoryList", "Account", ah("Subject"), book), "other");
    assert.equal(verdict("TASK.LAST_UPDATE", "RelatedHistoryList", "Account", ah("LastModifiedDate"), book), "match");
    // the Assigned To column
    assert.equal(ACTIVITY_OWNER_TOKEN, "CORE.USERS.FULL_NAME");
    assert.equal(verdict("CORE.USERS.FULL_NAME", "RelatedActivityList", "Account", oa("OwnerId"), book), "match");
    assert.equal(verdict("CORE.USERS.FULL_NAME", "RelatedHistoryList", "Account", ah("OwnerId"), book), "match");
    assert.equal(verdict("CORE.USERS.FULL_NAME", "RelatedHistoryList", "Account", oa("OwnerId"), book), "other", "history list, not OpenActivity");
    assert.equal(verdict("CORE.USERS.FULL_NAME", "RelatedSolutionList", "Account", oa("OwnerId"), book), "other", "not on another list");
    assert.equal(verdict("CORE.USERS.FULL_NAME", "RelatedActivityList", "Account", oa("Subject"), book), "other");
    assert.equal(verdict("CORE.USERS.FULL_NAME", "RelatedActivityList", "Account", t("User", "Name"), book), "match", "User.Name keeps matching");
    // every other target is unchanged
    assert.equal(verdict("TASK.SUBJECT", "RelatedActivityList", "Account", t("Task", "Subject"), book), "match");
    assert.equal(verdict("TASK.SUBJECT", "RelatedHistoryList", "Account", t("Event", "Subject"), book), "match");
    const asked = [];
    assert.equal(verdict("TASK.NOPE", "RelatedActivityList", "Account", t("Task", "Subject"), book, asked), "unmapped");
    assert.ok(!asked.includes("OpenActivity") && !asked.includes("ActivityHistory"), "no extra describe for a Task search");
    assert.equal(verdict("ACTIVITY.TASK", "RelatedActivityList", "Account", oa("IsTask"), book), "match", "ACTIVITY.TASK as before");
    assert.deepEqual(ACTIVITY_VIEW_LISTS, { RelatedActivityList: ["OpenActivity"], RelatedHistoryList: ["ActivityHistory"], "Activity.*": ["OpenActivity", "ActivityHistory"] });
  });

  await test("#316: a failing layout read for OpenActivity is 'not checked' or unread, never 'none found'", async () => {
    const target = { kind: "field", object: "OpenActivity", field: "Subject" };
    const bad = await readPageLayouts(fakeApi([[/FROM Layout$/, () => { throw new Error("boom"); }]]), target, { describe: async () => null });
    assert.equal(bad.state, "notChecked");
    const act = { id: "00h000000000004AAA", name: "Account Layout", table: "Account", metadata: { layoutSections: [], relatedLists: [{ relatedList: "RelatedActivityList", fields: ["TASK.SUBJECT"] }] } };
    const one = await readPageLayouts(null, target, { describe: async () => null, demo: { pageLayouts: { layouts: [act, { id: "00h000000000005AAA", name: "Bad", table: "Account", error: "Cannot retrieve layout from object" }], compactLayouts: [], objects: [] } } });
    assert.equal(one.found.length, 1);
    assert.deepEqual([one.read, one.of, one.unread.length], [1, 2, 1], "the unread layout is counted, not dropped");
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
    assert.equal(pl.of, 12);
    assert.equal(pl.read, 10);
    assert.equal(pl.unread.length, 2);
    assert.ok(pl.unread.some((u) => /Task Layout .*would not return it/.test(u.name)));
    assert.deepEqual(pl.notes ?? [], [], "every column the demo has for Account was mapped");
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

  await test("demo: User.Name lists the User Layout and the UserAlt User Profile Layout as uses (#307)", async () => {
    const demo = sample().readers;
    const [pl] = (await runReaders(null, { kind: "field", object: "User", field: "Name" }, { describe: async () => null, demo }, [pageLayoutsReader])).map((o) => o.result);
    assert.deepEqual(pl.found.map((f) => [f.name, f.how]), [["User Layout", "uses"], ["User Profile Layout", "uses"]]);
    assert.ok(sample().objects.User.fields.some((f) => f.name === "Name"), "the User demo describe has Name");
  });

  await test("demo: Case.Status finds the old-style case list column through the CASES alias, and the note names the column that could not be mapped", async () => {
    const demo = sample().readers;
    const [pl] = (await runReaders(null, { kind: "field", object: "Case", field: "Status" }, { describe: async () => null, demo }, [pageLayoutsReader])).map((o) => o.result);
    assert.equal(pl.state, "checked");
    assert.deepEqual(pl.found.map((f) => [f.name, f.how, f.why]), [["Account (Support) Layout", "may", "page layout; related list RelatedCaseList: column CASES.STATUS may be Case.Status"]]);
    assert.deepEqual(pl.notes, ["1 related-list column could not be matched to a field, so it was not checked: CASES.SLA_TIER in RelatedCaseList (1 layout)."]);
    const [owner] = (await runReaders(null, { kind: "field", object: "Case", field: "OwnerId" }, { describe: async () => null, demo }, [pageLayoutsReader])).map((o) => o.result);
    assert.match(owner.found[0].why, /column OWNER_NAME may be Case\.OwnerId/);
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

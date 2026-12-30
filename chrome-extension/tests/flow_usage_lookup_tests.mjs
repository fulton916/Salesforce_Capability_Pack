// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Where is it used?" (issue #367): a lookup used through its relationship name in flows, formulas and list views,
// and the columns of a Dynamic Related List on a Lightning page. Called from run_tests.mjs with its shared `test` function. Synthetic
// data only.
import assert from "node:assert/strict";

import { scanFlow, stepLineText } from "../shared/flow-scan.js";
import { matchFormula, matchFieldRef, pinnedTokens, formulaTokens } from "../tools/flow-usage/flow-usage-formula-match.js";
import { describeBook, resolveWithBook, readValidationRules } from "../tools/flow-usage/flow-usage-formula-read.js";
import { matchListView, resolvePath, neededObjects, readListViews } from "../tools/flow-usage/flow-usage-listviews-read.js";
import { dynamicLists, readLightningPages } from "../tools/flow-usage/flow-usage-pages-read.js";
import { columnInfo, columnVerdict, checkLayout } from "../tools/flow-usage/flow-usage-layouts-read.js";

const look = (name, relationshipName, ...referenceTo) => ({ name, relationshipName, referenceTo });
const D = {
  Account: { label: "Account", fields: [{ name: "Name" }, { name: "Status__c" }, look("OwnerId", "Owner", "User"), look("ParentId", "Parent", "Account"), look("Partner__c", "Partner__r", "Partner__c")] },
  Contact: { label: "Contact", fields: [{ name: "Name" }, look("AccountId", "Account", "Account"), look("OwnerId", "Owner", "User")] },
  Opportunity: { label: "Opportunity", fields: [{ name: "Name" }, look("AccountId", "Account", "Account"), look("OwnerId", "Owner", "User")] },
  Case: { label: "Case", fields: [{ name: "Status" }, look("OwnerId", "Owner", "User", "Group"), look("AccountId", "Account", "Account")] },
  Task: { label: "Task", fields: [look("WhatId", "What", "Account", "Opportunity"), look("WhoId", "Who", "Contact", "Lead")] },
  Partner__c: { label: "Partner", fields: [{ name: "Name" }, { name: "Status__c" }] },
  User: { label: "User", fields: [{ name: "Name" }, look("ManagerId", "Manager", "User")] },
};
const byName = (o) => Object.entries(D).find(([k]) => k.toLowerCase() === String(o).toLowerCase())?.[1] || null;
const describe = async (o) => byName(o);
const T = (object, field) => ({ kind: "field", object, field, objectLabel: object, fieldLabel: field });
const scan = (meta, target, d = describe) => scanFlow({ processType: "AutoLaunchedFlow", ...meta }, target, { describe: d });
const words = (r, target) => r.hits.map((h) => stepLineText(h, target));
const texts = (...list) => ({ textTemplates: list.map((t, i) => ({ name: `t${i}`, text: t })) });

export async function run(test) {
  // ---------- flows ----------

  await test("lookup in a flow: $Record.Owner.Name uses OwnerId, sure even when Owner can be a user or a queue; the step line reads well", async () => {
    const start = { object: "Case", triggerType: "RecordAfterSave" };
    const r = await scan({ start, ...texts("Hi {!$Record.Owner.Name}") }, T("Case", "OwnerId"));
    assert.deepEqual(words(r, T("Case", "OwnerId")), ["Text template 't0': uses OwnerId (written as $Record.Owner.Name)"]);
    assert.equal(r.hits[0].confidence, "sure");
    assert.equal(r.possible.length, 0);
    const opp = await scan({ start: { object: "Opportunity" }, ...texts("{!$Record.Account.Owner.Name}") }, T("Account", "OwnerId"));
    assert.deepEqual(opp.hits.map((h) => h.refs || h.ref).flat(), ["$Record.Account.Owner.Name"], "Account.OwnerId, reached from the Opportunity");
    const own = await scan({ start: { object: "Opportunity" }, ...texts("{!$Record.Account.Owner.Name}") }, T("Opportunity", "OwnerId"));
    assert.equal(own.hits.length + own.possible.length, 0, "that is not the Opportunity's own owner");
    const acc = await scan({ start: { object: "Opportunity" }, ...texts("{!$Record.Account.Owner.Name}") }, T("Opportunity", "AccountId"));
    assert.equal(acc.hits.length, 1, "but it does go through the Opportunity's account");
    const custom = await scan({ start: { object: "Account" }, ...texts("{!$Record.Partner__r.Status__c}") }, T("Account", "Partner__c"));
    assert.equal(custom.hits.length, 1);
  });

  await test("lookup in a flow: a pinned relationship counts; a step that cannot be followed or is polymorphic is only possible", async () => {
    const pinned = await scan({ start: { object: "Task" }, ...texts("{!$Record.What:Account.Name}") }, T("Task", "WhatId"));
    assert.equal(pinned.hits.length, 1);
    const poly = await scan({ start: { object: "Task" }, ...texts("{!$Record.What.Owner.Name}") }, T("Account", "OwnerId"));
    assert.deepEqual([poly.hits.length, poly.possible.length], [0, 1], "What can be an Account or an Opportunity");
    const lost = await scan({ start: { object: "Task" }, ...texts("{!$Record.Missing__r.Owner.Name}") }, T("Account", "OwnerId"));
    assert.deepEqual([lost.hits.length, lost.possible.length], [0, 1]);
    const plain = await scan({ start: { object: "Case" }, ...texts("{!$Record.Owner.Name}") }, T("Case", "Status"));
    assert.equal(plain.hits.length + plain.possible.length, 0, "a field that is not a lookup is not changed");
  });

  await test("lookup in a flow: a check is 'checks', a path in a filter counts, nothing is ever 'sets', and one reference is one hit", async () => {
    const meta = {
      start: { object: "Contact" },
      decisions: [{ name: "Is_Acme", label: "Is Acme", rules: [{ name: "Yes", conditions: [{ leftValueReference: "$Record.Account.Name", operator: "EqualTo", rightValue: { stringValue: "Acme" } }] }] }],
      recordLookups: [{ name: "Get_Contacts", label: "Get Contacts", object: "Contact", filters: [{ field: "Account.Name", operator: "EqualTo", value: { stringValue: "Acme" } }] }],
      assignments: [{ name: "Change", label: "Change", assignmentItems: [{ assignToReference: "$Record.Account.Name", operator: "Assign", value: { stringValue: "x" } }] }],
    };
    const r = await scan(meta, T("Contact", "AccountId"));
    const by = Object.fromEntries(r.hits.map((h) => [h.element, h.action]));
    assert.deepEqual(by, { Is_Acme: "checks", Get_Contacts: "checks", Change: "uses" });
    assert.ok(r.hits.every((h) => h.field === "AccountId"));
    const both = await scan({ start: { object: "User" }, ...texts("{!$Record.Manager.ManagerId}") }, T("User", "ManagerId"));
    assert.equal(both.hits.length + both.possible.length, 1, "names the field and the relationship: one hit");
  });

  await test("lookup in a flow: the target object's describe is asked for only when a longer path could go through a lookup", async () => {
    const asked = [];
    const d = async (o) => { asked.push(o); return byName(o); };
    await scan({ start: { object: "Case" }, ...texts("{!$Record.Status} {!$Record.Id}") }, T("Case", "OwnerId"), d);
    assert.deepEqual(asked, []);
    await scan({ start: { object: "Case" }, ...texts("{!$Record.Account.Name}") }, T("Case", "Status"), d);
    assert.deepEqual(asked, [], "Status cannot be a lookup");
  });

  // ---------- formulas ----------

  const lookup = (o) => byName(o);
  const formula = (text, home, target) => matchFormula(text, { home, target, lookup }).found;

  await test("lookup in a formula: Account.Name on a Contact uses AccountId, and says which path; sure when the relationship itself is polymorphic", () => {
    assert.deepEqual(formula('Account.Name = "Acme"', "Contact", T("Contact", "AccountId")), { how: "mentions", why: "Contact.AccountId through Account.Name" });
    assert.equal(formula("Account.Name", "Opportunity", T("Contact", "AccountId")), null, "another object's account");
    assert.deepEqual(formula("Partner__r.Status__c", "Account", T("Account", "Partner__c")), { how: "mentions", why: "Account.Partner__c through Partner__r.Status__c" });
    assert.deepEqual(formula("Account.Partner__r.Status__c", "Contact", T("Account", "Partner__c")), { how: "mentions", why: "Account.Partner__c through Account.Partner__r.Status__c" });
    assert.deepEqual(formula("Owner:User.Name", "Case", T("Case", "OwnerId")), { how: "mentions", why: "Case.OwnerId through Owner:User.Name" });
    assert.deepEqual(formula("$User.Manager.Name", "Account", T("User", "ManagerId")), { how: "mentions", why: "User.ManagerId through $User.Manager.Name" });
    assert.equal(formula("What.Owner.Name", "Task", T("Account", "OwnerId")).how, "may", "the step before it can point to several objects");
    assert.equal(formula('"Account.Name"', "Contact", T("Contact", "AccountId")), null, "text in quotes");
    assert.equal(formula("Name", "Contact", T("Contact", "AccountId")), null);
    assert.deepEqual(pinnedTokens("Owner:User.Name & Name"), [["Owner:User", "Name"]]);
    assert.ok(formulaTokens("Owner:User.Name").every((s) => !s.join().includes(":")), "the plain tokens are as before");
  });

  await test("lookup in a structured reference: 'uses', also behind $Source; unknown $Source is only may", () => {
    const go = (ref, target, roots = {}) => matchFieldRef(ref, { roots, target, lookup }).found;
    assert.equal(go("Contact.Account.Industry", T("Contact", "AccountId"), { Contact: { object: "Contact", shown: "Contact" } }).how, "uses");
    assert.equal(go("$Source.Account.Name", T("Contact", "AccountId"), { $Source: { object: "Contact", shown: "$Source" } }).how, "uses");
    assert.equal(go("$Source.Account.Name", T("Contact", "AccountId"), { $Source: { object: "", shown: "$Source" } }).how, "may");
    assert.equal(go("$Source.Name.Other", T("Contact", "AccountId"), { $Source: { object: "", shown: "$Source" } }), null);
  });

  await test("lookup in formulas: only the target's object is described when no path has its relationship name; none for a field that is no lookup", async () => {
    const asked = [];
    const book = () => describeBook(async (o) => { asked.push(o); return byName(o); });
    const go = (text, home, target) => { const b = book(); return resolveWithBook(b, (l) => matchFormula(text, { home, target, lookup: l })); };
    assert.equal(await go("Parent.Owner.Name & Partner__r.Name", "Account", T("Contact", "AccountId")), null);
    assert.deepEqual(asked, ["Contact"]);
    asked.length = 0;
    assert.equal(await go("Parent.Owner.Name & Partner__r.Name", "Account", T("Case", "Status")), null);
    assert.deepEqual(asked, [], "as before");
    assert.equal((await go("Account.Name", "Contact", T("Contact", "AccountId"))).how, "mentions");
  });

  await test("lookup in a validation rule: the reader finds it", async () => {
    const api = { query: async (q) => (/WHERE Id =/.test(q)
      ? { records: [{ Id: "03d1", Metadata: { errorConditionFormula: 'Account.Name = "Acme"' } }] }
      : { records: [{ Id: "03d1", ValidationName: "Acme_Only", Active: true, NamespacePrefix: null, EntityDefinition: { QualifiedApiName: "Contact", Label: "Contact" } }] }) };
    const r = await readValidationRules(api, T("Contact", "AccountId"), { describe });
    assert.deepEqual(r.found.map((f) => [f.name, f.how, f.why]), [["Acme_Only", "mentions", "validation rule; Contact.AccountId through Account.Name"]]);
  });

  // ---------- list views ----------

  await test("lookup in a list view: a column, filter or sort through the relationship is a use of the lookup", async () => {
    const PARTNER = T("Account", "Partner__c");
    assert.deepEqual(resolvePath("Partner__r.Name", "Account", PARTNER, byName), { how: "uses" });
    assert.deepEqual(resolvePath("Account.Partner__r.Name", "Contact", PARTNER, byName), { how: "uses" });
    assert.equal(resolvePath("Partner__r.Name", "Account", T("Contact", "AccountId"), byName), null);
    assert.deepEqual(resolvePath("What.Name", "Task", T("Task", "WhatId"), byName), { how: "uses" }, "the lookup itself is certain");
    assert.deepEqual(resolvePath("What.Owner.Name", "Task", T("Opportunity", "OwnerId"), byName), { how: "may" });
    const view = { columns: [{ fieldNameOrPath: "Partner__r.Name", hidden: false }], whereCondition: { field: "Partner__r.Status__c", operator: "equals", values: [] } };
    const m = matchListView(view, "Account", PARTNER, byName);
    assert.equal(m.how, "uses");
    assert.match(m.why, /column \(Partner__r\.Name\) and filter \(Partner__r\.Status__c\)/);
    assert.deepEqual([...neededObjects([{ path: "Partner__r.Name" }], "Account", () => undefined, PARTNER)], ["Account"]);
    assert.deepEqual([...neededObjects([{ path: "Name" }], "Account", () => undefined, PARTNER)], []);
    const demo = { describes: D, listViews: { objects: ["Account"], views: [{ id: "00B000000000001AAA", name: "By Partner", developerName: "ByPartner", object: "Account", describe: { columns: [{ fieldNameOrPath: "Partner__r.Name", hidden: false }], whereCondition: null } }] } };
    const r = await readListViews(null, PARTNER, { demo, describe });
    assert.deepEqual(r.found.map((f) => [f.id, f.name, f.how]), [["00B000000000001AAA", "By Partner", "uses"]]);
  });

  // ---------- Dynamic Related Lists ----------

  const prop = (name, value) => ({ name, value, valueList: null });
  const list = (values) => ({ name: "relatedListFieldAliases", value: null, valueList: { valueListItems: values.map((value) => ({ value })) } });
  const page = (parent, rel, columns, sort) => ({ flexiPageRegions: [{ itemInstances: [{ componentInstance: { componentName: "lst:dynamicRelatedList", componentInstanceProperties: [prop("parentFieldApiName", parent), prop("relatedListApiName", rel), list(columns), prop("sortFieldAlias", sort)] }, fieldInstance: null }] }] });
  const PD = {
    Widget__c: { label: "Widget", fields: [look("Maker__c", "Maker__r", "Account")], childRelationships: [{ relationshipName: "Guest_Reviews__r", childSObject: "Guest_Review__c" }] },
    Account: { label: "Account", fields: [{ name: "Industry" }], childRelationships: [{ relationshipName: "Contacts", childSObject: "Contact" }] },
    Guest_Review__c: { label: "Guest Review", fields: [{ name: "Name", nameField: true }, { name: "CreatedDate" }, { name: "Rating__c" }], childRelationships: [] },
    Contact: { label: "Contact", fields: [{ name: "Name", nameField: true }, { name: "Email" }], childRelationships: [] },
  };
  const readPages = (metas, target) => readLightningPages(null, target, { describe, demo: { describes: PD, lightningPages: { objects: [], pages: metas.map((metadata, i) => ({ id: `0M000000000000${i}AAA`, developerName: `Page_${i}`, label: `Page ${i}`, type: "RecordPage", entity: "Widget__c", metadata })) } } });
  const COLS = ["NAME", "Contact.CNTC_FIRST_NAME", "Contact.NAME", "Rating__c"];

  await test("Dynamic Related List: a column and the sort are 'may', matched like related list columns on a page layout", async () => {
    const meta = page("Widget__c.Id", "Guest_Reviews__r", COLS, "CREATED_DATE");
    assert.deepEqual(dynamicLists(meta), [{ parentObject: "Widget__c", parentField: "Id", list: "Guest_Reviews__r", tokens: [...COLS.map((token) => ({ token, sort: false })), { token: "CREATED_DATE", sort: true }] }]);
    const name = await readPages([meta], T("Guest_Review__c", "Name"));
    assert.deepEqual(name.found.map((f) => [f.how, f.why]), [["may", "Lightning page; related list Guest_Reviews__r: column NAME may be Guest_Review__c.Name"]]);
    const sort = await readPages([meta], T("Guest_Review__c", "CreatedDate"));
    assert.deepEqual(sort.found.map((f) => [f.how, f.why]), [["may", "Lightning page; related list Guest_Reviews__r: sort CREATED_DATE may be Guest_Review__c.CreatedDate"]]);
    const contact = await readPages([meta], T("Contact", "Name"));
    assert.deepEqual(contact.found.map((f) => f.why), ["Lightning page; related list Guest_Reviews__r: column Contact.NAME may be Contact.Name"]);
    assert.deepEqual((await readPages([meta], T("Account", "Name"))).found, [], "the page's own object or another one is not claimed");
  });

  await test("Dynamic Related List: a list that hangs under a lookup uses that object; a column that cannot be mapped is counted per page", async () => {
    const under = page("Widget__c.Maker__c", "Contacts", ["NAME"], "");
    assert.equal((await readPages([under], T("Contact", "Name"))).found.length, 1);
    const odd = page("Widget__c.Id", "Unknown__r", ["NAME"], "");
    const r = await readPages([odd, odd, under], T("Contact", "Name"));
    assert.equal(r.found.length, 1);
    assert.equal(r.notes.length, 1);
    assert.match(r.notes[0], /NAME in Unknown__r \(2 pages\)/);
    assert.deepEqual([r.read, r.of], [3, 3]);
  });

  await test("Dynamic Related List: page layouts read a column without a prefix as before", () => {
    const l = (o) => PD[o] || null;
    const target = T("Guest_Review__c", "Name");
    assert.equal(columnInfo("NAME", "Guest_Reviews__r").byRelationship, false);
    assert.equal(columnInfo("NAME", "Guest_Reviews__r", { capsByRelationship: true }).byRelationship, true);
    assert.notEqual(columnVerdict("NAME", "Guest_Reviews__r", "Widget__c", target, l).verdict, "match");
    assert.equal(columnVerdict("NAME", "Guest_Reviews__r", "Widget__c", target, l, { capsByRelationship: true }).verdict, "match");
  });

  // ---------- contact name columns ----------

  const PEOPLE = {
    ...PD,
    Contact: { label: "Contact", fields: [{ name: "Name", nameField: true }, { name: "FirstName" }, { name: "LastName" }, { name: "Email" }, { name: "MailingCity" }, { name: "MailingAddress" }], childRelationships: [] },
    Lead: { label: "Lead", fields: [{ name: "Name", nameField: true }, { name: "FirstName" }], childRelationships: [] },
    Account: { label: "Account", fields: [{ name: "Name", nameField: true }, { name: "Industry" }], childRelationships: [{ relationshipName: "Contacts", childSObject: "Contact" }] },
  };
  const whys = async (columns, target) => {
    const r = await readLightningPages(null, target, { describe: async (o) => PEOPLE[o] || null, demo: { describes: PEOPLE, lightningPages: { objects: [], pages: [{ id: "0M0000000000009AAA", developerName: "P", label: "P", type: "RecordPage", entity: "Widget__c", metadata: page("Widget__c.Id", "Guest_Reviews__r", columns, "") }] } } });
    return { whys: r.found.map((f) => f.why.replace("Lightning page; ", "").replaceAll("related list Guest_Reviews__r: ", "")), notes: r.notes || [] };
  };

  await test("contact columns: CNTC_FIRST_NAME is FirstName and CNTC_LAST_NAME is LastName, on Contact only; an unknown rest stays unmapped", async () => {
    const first = await whys(["Contact.CNTC_FIRST_NAME"], T("Contact", "FirstName"));
    assert.deepEqual(first, { whys: ["column Contact.CNTC_FIRST_NAME may be Contact.FirstName"], notes: [] });
    assert.deepEqual((await whys(["Contact.CNTC_LAST_NAME"], T("Contact", "LastName"))).whys, ["column Contact.CNTC_LAST_NAME may be Contact.LastName"]);
    assert.deepEqual(await whys(["Contact.CNTC_LAST_NAME"], T("Contact", "FirstName")), { whys: [], notes: [] }, "another field of Contact: not counted");
    assert.match((await whys(["Contact.CNTC_SHOE_SIZE"], T("Contact", "FirstName"))).notes[0], /CNTC_SHOE_SIZE/);
    assert.match((await whys(["Lead.CNTC_FIRST_NAME"], T("Lead", "FirstName"))).notes[0], /CNTC_FIRST_NAME/, "not a Lead token");
    const l = (o) => PEOPLE[o] || null;
    const layout = checkLayout({ relatedLists: [{ relatedList: "RelatedContactList", fields: ["CNTC_FIRST_NAME", "CNTC_LAST_NAME"] }] }, "Account", T("Contact", "FirstName"), l);
    assert.deepEqual([layout.found?.why, layout.unmapped], ["related list RelatedContactList: column CNTC_FIRST_NAME may be Contact.FirstName", []]);
  });

  await test("Dynamic Related List: a compound column may be its part; only on the part's object, and not on a page layout", async () => {
    assert.deepEqual((await whys(["Contact.CNTC_FIRST_NAME", "Contact.NAME"], T("Contact", "FirstName"))).whys, ["column Contact.CNTC_FIRST_NAME may be Contact.FirstName; column Contact.NAME may be Contact.Name, which includes FirstName"]);
    assert.deepEqual((await whys(["Contact.MailingAddress"], T("Contact", "MailingCity"))).whys, ["column Contact.MailingAddress may be Contact.MailingAddress, which includes MailingCity"]);
    for (const column of ["Lead.NAME", "Account.NAME"]) assert.deepEqual((await whys([column], T("Contact", "FirstName"))).whys, [], column);
    const l = (o) => PEOPLE[o] || null;
    for (const [list, token] of [["RelatedContactList", "NAME"], ["Contacts", "Contact.NAME"]]) {
      const r = checkLayout({ relatedLists: [{ relatedList: list, fields: [token] }] }, "Account", T("Contact", "FirstName"), l);
      assert.deepEqual([r.found, r.unmapped], [null, []], `page layout ${token}`);
    }
  });
}

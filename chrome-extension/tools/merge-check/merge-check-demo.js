// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// A made-up org for ?demo=1 and the tests: three sets of accounts and the facts the reader would return for each (schema
// "sf-merge-check/1"). Pure: no browser, no network. Every name and Id is invented.

import { FACTS_SCHEMA, MASTER_RECORD_TYPE, ROW_PARTS, sameId } from "./merge-check-logic.js";

export const DEMO_ORG = { name: "Example Company (made up)" };

const id = (prefix, n) => `${prefix}${String(n).padStart(12, "0")}AAA`;
const PAT = id("005", 1);
const SAM = id("005", 2);
const RILEY = id("005", 3);

export const DEMO_SETS = [
  { key: "mixed", button: "Show Example Corp (3 accounts)", ids: [id("001", 1), id("001", 2), id("001", 3)], text: "Three duplicates with a bit of everything: values that would be lost, records that move, combine, are removed or are left behind, and validation rules. Change which account you keep: one rule passes for one account and would refuse the merge for another." },
  { key: "refused", button: "Show Sample Ltd (refused)", ids: [id("001", 4), id("001", 5)], text: "A merge Salesforce refuses: the kept account is below the duplicate, one contact is related to both, and the kept account breaks a validation rule. Keep the other account and see what changes." },
  { key: "partial", button: "Show Quiet Industries (failed reads)", ids: [id("001", 6), id("001", 7)], text: "Several reads failed or are off in this org. Nothing is shown as \"none\" for those, and the answer says it is not full." },
];

const f = (name, label, type = "string", more = {}) => ({ name, label, type, calculated: false, compoundFieldName: null, ...more });
const FIELDS = [
  f("Id", "Account ID", "id"), f("IsDeleted", "Deleted", "boolean"), f("Name", "Account Name"), f("OwnerId", "Owner ID", "reference"), f("RecordTypeId", "Record Type ID", "reference"),
  f("ParentId", "Parent Account ID", "reference"), f("Phone", "Phone", "phone"), f("Website", "Website", "url"), f("Industry", "Industry", "picklist"),
  f("AnnualRevenue", "Annual Revenue", "currency"), f("NumberOfEmployees", "Employees", "int"), f("BillingCity", "Billing City", "string", { compoundFieldName: "BillingAddress" }),
  f("BillingAddress", "Billing Address", "address"), f("Description", "Account Description", "textarea"), f("Rating", "Account Rating", "picklist"),
  f("Customer_Since__c", "Customer Since", "date"), f("Do_Not_Call__c", "Do Not Call", "boolean"), f("Erp_Number__c", "ERP Number"), f("Secret_Code__c", "Secret Code", "encryptedstring"),
  f("Summary__c", "Account Summary", "string", { calculated: true }), f("CreatedDate", "Created Date", "datetime"), f("LastModifiedDate", "Last Modified Date", "datetime"),
];
const BLANK = Object.fromEntries(FIELDS.map((x) => [x.name, x.type === "boolean" ? false : null]));
const account = (n, more) => ({ id: id("001", n), values: { ...BLANK, Id: id("001", n), ...more } });

const LONG = "Buys through two divisions. Renewal every March. Ask for the purchasing team, not the front desk. ".repeat(3).trim();

const ON_LAYOUT = { Name: true, OwnerId: false, Phone: true, Website: true, Industry: true, AnnualRevenue: true, NumberOfEmployees: true, BillingCity: true, BillingAddress: true, Description: true, ParentId: true, Do_Not_Call__c: true, CreatedDate: false };

const NAMES = { [PAT]: "Pat Example", [SAM]: "Sam Sample", [RILEY]: "Riley Demo" };

/** Every part read, with nothing in it. */
export function emptyParts(ids) {
  return {
    layout: { state: "read", byRecordType: { [MASTER_RECORD_TYPE]: ON_LAYOUT } },
    hierarchy: { state: "read", chains: Object.fromEntries(ids.map((i) => [i, { above: [], end: "top" }])) },
    rules: { state: "read", rows: [] },
    access: { state: "read", rows: Object.fromEntries(ids.map((i) => [i, { delete: true, edit: true }])) },
    ...Object.fromEntries(Object.keys(ROW_PARTS).map((p) => [p, { state: "read", rows: [] }])),
    team: { state: "read", rows: [], uniqueFields: [], uniqueRaw: "" },
  };
}

const rule = (n, name, message, formula, more = {}) => ({ id: id("03d", n), name, message, formulaState: "read", formula, raw: "", ...more });
const kind = (object, field, objectLabel, counts, more = {}) => ({ id: `${object}.${field}`, object, field, objectLabel, fieldLabel: field, multiple: false, state: "read", counts, ...more });
const perAccount = (ids, ...n) => Object.fromEntries(ids.map((i, at) => [i, n[at] || 0]));

function mixed(ids) {
  const [a, b, c] = ids;
  const accounts = [
    account(1, { Name: "Example Corp", OwnerId: PAT, Phone: "555-0100", Industry: "Retail", AnnualRevenue: 250000, NumberOfEmployees: 40, BillingCity: "Springfield", CreatedDate: "2025-03-04T15:00:00.000+0000", Summary__c: "Retail, 40" }),
    account(2, { Name: "Example Corporation", OwnerId: SAM, Phone: "555-0199", Website: "https://example.com", Industry: "Retail", AnnualRevenue: 300000, NumberOfEmployees: 0, BillingCity: "Springfield", Description: LONG, Rating: "Hot", Customer_Since__c: "2021-06-01", Do_Not_Call__c: true, Erp_Number__c: "ERP-42", Secret_Code__c: "****", CreatedDate: "2022-01-10T09:00:00.000+0000", Summary__c: "Retail, 0" }),
    account(3, { Name: "Example Corp.", OwnerId: RILEY, Phone: "555-0100", Website: "https://www.example.com", BillingCity: "Shelbyville", Erp_Number__c: "ERP-77", ParentId: a, CreatedDate: "2024-08-20T12:00:00.000+0000", Summary__c: "" }),
  ];
  const parts = emptyParts(ids);
  parts.hierarchy.chains[c] = { above: [a], end: "top" };
  parts.rules.rows = [
    rule(1, "Require_Phone", "Enter a phone number.", "ISBLANK(Phone)"),
    rule(2, "Big_Revenue_Needs_Staff", "An account with this revenue needs at least 10 employees.", "AND(AnnualRevenue > 100000, NumberOfEmployees < 10)"),
    rule(3, "Keep_Industry", "The industry cannot be changed.", "ISCHANGED(Industry)"),
  ];
  parts.team.rows = [
    { accountId: a, userId: SAM, userName: "Sam Sample", role: "Sales Engineer", unique: {} }, { accountId: b, userId: SAM, userName: "Sam Sample", role: "Account Manager", unique: {} },
    { accountId: b, userId: RILEY, userName: "Riley Demo", role: "Executive Sponsor", unique: {} }, { accountId: c, userId: RILEY, userName: "Riley Demo", role: "", unique: {} },
  ];
  const territory = (accountId, n, cause) => ({ accountId, territoryId: id("0MI", n), name: `Territory ${n}`, cause });
  parts.territories.rows = [territory(a, 1, "Territory2Manual"), territory(b, 1, "Territory2Manual"), territory(b, 2, "Territory2Manual"), territory(c, 3, "Territory2AssignmentRule")];
  const role = (accountId, n, name, primary = false) => ({ accountId, contactId: id("003", n), role: name, primary });
  parts.roles.rows = [role(a, 1, "Decision Maker"), role(b, 1, "Decision Maker"), role(b, 2, "Buyer", true)];
  const share = (accountId, userOrGroupId, level) => ({ accountId, userOrGroupId, name: NAMES[userOrGroupId], levels: { AccountAccessLevel: level, OpportunityAccessLevel: "None", CaseAccessLevel: "None" } });
  parts.shares.rows = [share(b, RILEY, "Read"), share(a, SAM, "Read"), share(b, SAM, "Edit")];
  const file = (accountId, n) => ({ accountId, documentId: id("069", n) });
  parts.files.rows = [file(a, 1), file(b, 1), file(b, 2), file(c, 3)];
  parts.groups.rows = [{ accountId: c, groupId: id("0F9", 1) }];
  parts.partners.rows = [{ accountId: a, toId: b }, { accountId: b, toId: a }, { accountId: b, toId: id("001", 90) }];
  parts.approvals.rows = [{ accountId: b, status: "Pending" }, { accountId: c, status: "Approved" }];
  parts.relations.rows = [{ accountId: c, contactId: id("003", 9), contactName: "Casey Contact", direct: false, roles: "" }];
  const kinds = [
    kind("Contact", "AccountId", "Contact", perAccount(ids, 5, 4, 1)),
    kind("Opportunity", "AccountId", "Opportunity", perAccount(ids, 3, 2, 0)),
    kind("Case", "AccountId", "Case", perAccount(ids, 1, 1, 2)),
    kind("Task", "AccountId", "Task", perAccount(ids, 6, 3, 0)),
    kind("Visit__c", "Account__c", "Visit", perAccount(ids, 0, 7, 0)),
    kind("Lead", "ConvertedAccountId", "Lead", perAccount(ids, 1, 0, 0)),
    kind("Survey", "AccountId", "Survey", perAccount(ids, 0, 1, 0)),
    kind("AccountFeed", "ParentId", "Account Feed", perAccount(ids, 2, 4, 1)),
    kind("EntitySubscription", "ParentId", "Follower", perAccount(ids, 1, 2, 0)),
    kind("AccountHistory", "AccountId", "Account History", perAccount(ids, 3, 5, 0)),
    kind("ContactPointEmail", "ParentId", "Contact Point Email", perAccount(ids, 0, 1, 0)),
    kind("Asset", "AccountId", "Asset", perAccount(ids, 0, 0, 0), { multiple: true, fieldLabel: "Account" }),
    kind("Order", "AccountId", "Order", perAccount(ids, 2, 0, 0)),
  ];
  return { accounts, parts, kinds, names: NAMES };
}

function refused(ids) {
  const [a, b] = ids;
  const accounts = [
    account(4, { Name: "Sample Ltd", OwnerId: PAT, ParentId: b, Phone: "555-0200", CreatedDate: "2024-02-02T10:00:00.000+0000" }),
    account(5, { Name: "Sample Limited", OwnerId: SAM, Phone: "555-0200", Website: "https://sample.example.com", CreatedDate: "2023-05-05T10:00:00.000+0000" }),
  ];
  const parts = emptyParts(ids);
  parts.hierarchy.chains[a] = { above: [b], end: "top" };
  parts.rules.rows = [rule(4, "Require_Website", "Enter the website.", "ISBLANK(Website)")];
  const contact = id("003", 40);
  parts.relations.rows = [{ accountId: a, contactId: contact, contactName: "Jamie Shared", direct: true, roles: "" }, { accountId: b, contactId: contact, contactName: "Jamie Shared", direct: false, roles: "Business User" }];
  return { accounts, parts, kinds: [kind("Contact", "AccountId", "Contact", perAccount(ids, 2, 3))], names: { ...NAMES, [b]: "Sample Limited" } };
}

function partial(ids) {
  const accounts = [
    account(6, { Name: "Quiet Industries", OwnerId: PAT, Phone: "555-0300", CreatedDate: "2025-01-15T10:00:00.000+0000" }),
    account(7, { Name: "Quiet Industry", OwnerId: PAT, Phone: "555-0300", Industry: "Energy", CreatedDate: "2025-04-15T10:00:00.000+0000" }),
  ];
  const parts = emptyParts(ids);
  const failed = (raw) => ({ state: "unreadable", raw });
  parts.layout = failed("UNKNOWN_EXCEPTION: example failure text");
  parts.rules.rows = [
    rule(5, "Phone_Or_Website", "Enter a phone number or a website.", "ISBLANK(Phone) && ISBLANK(Website)"),
    rule(6, "Energy_Accounts_Need_Owner_Review", "Ask for a review first.", "", { formulaState: "unreadable", raw: "UNKNOWN_EXCEPTION: example failure text" }),
  ];
  parts.files = failed("UNKNOWN_EXCEPTION: example failure text");
  parts.team = { state: "off", object: "AccountTeamMember" };
  parts.territories = { state: "off", object: "ObjectTerritory2Association" };
  parts.relations = { state: "off", object: "AccountContactRelation" };
  const kinds = [
    kind("Contact", "AccountId", "Contact", perAccount(ids, 1, 0)),
    kind("Case", "AccountId", "Case", undefined, { state: "unreadable", raw: "INSUFFICIENT_ACCESS: example failure text" }),
  ];
  return { accounts, parts, kinds, names: NAMES, notReturned: ["Rating"] };
}

const BUILD = { mixed, refused, partial };

/** The facts of one demo set, with the accounts in the order asked for, or null when the Ids are not one set. */
export function demoFacts(ids, now = new Date()) {
  const set = DEMO_SETS.find((s) => s.ids.length === ids.length && s.ids.every((i) => ids.some((x) => sameId(x, i))));
  if (!set) return null;
  const made = BUILD[set.key](set.ids);
  return {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: "67.0", versionListFailed: false, objectListRaw: "", stopped: false,
    fields: FIELDS, notReturned: [], nameProblems: [], skipped: [{ object: "ActivityHistory", field: "AccountId", why: "Only another view of records that are counted elsewhere." }], ...made,
    accounts: ids.map((i) => made.accounts.find((a) => sameId(a.id, i))),
  };
}

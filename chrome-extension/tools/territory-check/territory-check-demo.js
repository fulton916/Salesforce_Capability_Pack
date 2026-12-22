// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// A made-up org for ?demo=1 and the tests: four accounts and the facts the reader would return for each (schema
// "sf-territory-check/1"). Pure: no browser, no network. Every name and Id is invented.

import { FACTS_SCHEMA, describeAccount } from "./territory-check-logic.js";

export const DEMO_ORG = { name: "Example Company (made up)" };

const id = (prefix, n) => `${prefix}${String(n).padStart(12, "0")}AAA`;
const ACTIVE = id("0MA", 1);
const PLANNING = id("0MA", 2);
const terr = (n) => id("0MI", n);
const rule = (n) => id("0Ir", n);

export const DEMO_ACCOUNTS = [
  { id: id("001", 1), name: "Example Energy" },
  { id: id("001", 2), name: "Sample Bank" },
  { id: id("001", 3), name: "Northwind Sample" },
  { id: id("001", 4), name: "Another Org Account" },
];

export const DEMO_TERRITORY = {
  global: terr(1), west: terr(2), east: terr(3), strategic: terr(4), central: terr(5), centralLarge: terr(6),
  named: terr(7), campaign: terr(8), partner: terr(9), owners: terr(10), renewals: terr(11), finance: terr(12), desk: terr(13), centralBanks: terr(14), plan: terr(20),
};
const T = DEMO_TERRITORY;

export const DEMO_HINTS = [
  { text: "By a rule: Example Energy matches both rules of Strategic.", account: DEMO_ACCOUNTS[0].id, territory: T.strategic },
  { text: "Taken by a lower territory: Central passes Example Energy down to Central Large.", account: DEMO_ACCOUNTS[0].id, territory: T.central },
  { text: "A rule from an upper territory fails: Sample Bank matches the own rule of Central Banks, but not the rule of Central.", account: DEMO_ACCOUNTS[1].id, territory: T.centralBanks },
  { text: "Added by hand: Example Energy in Named accounts.", account: DEMO_ACCOUNTS[0].id, territory: T.named },
  { text: "May match: a rule of Renewals compares a date with TODAY.", account: DEMO_ACCOUNTS[0].id, territory: T.renewals },
  { text: "Fails on one line: Sample Bank is not in West.", account: DEMO_ACCOUNTS[1].id, territory: T.west },
  { text: "OR logic: the rule of East needs line 1, and line 2 or 3.", account: DEMO_ACCOUNTS[1].id, territory: T.east },
  { text: "Two rules, one fails: Strategic.", account: DEMO_ACCOUNTS[1].id, territory: T.strategic },
  { text: "A switched-off rule: Old campaign.", account: DEMO_ACCOUNTS[1].id, territory: T.campaign },
  { text: "Matches but is not there: Finance.", account: DEMO_ACCOUNTS[1].id, territory: T.finance },
  { text: "There but no longer matches: Texas desk.", account: DEMO_ACCOUNTS[1].id, territory: T.desk },
  { text: "A multi-select rule written with a label: Partner.", account: DEMO_ACCOUNTS[1].id, territory: T.partner },
  { text: "A rule that holds an Id instead of a name: Key owners.", account: DEMO_ACCOUNTS[1].id, territory: T.owners },
  { text: "A failed read: the lines of the rules could not be read for Northwind Sample.", account: DEMO_ACCOUNTS[2].id, territory: T.west },
  { text: "Territory Management is not turned on.", account: DEMO_ACCOUNTS[3].id },
];

const picks = (...list) => list.map((v) => (Array.isArray(v) ? { value: v[0], label: v[1] } : { value: v, label: v }));
const DESCRIBE = {
  fields: [
    { name: "Name", label: "Account Name", type: "string" },
    { name: "Industry", label: "Industry", type: "picklist", picklistValues: picks("Energy", ["Banking", "Banking Services"], "Retail") },
    { name: "Rating", label: "Account Rating", type: "picklist", picklistValues: picks("Hot", "Warm", "Cold") },
    { name: "BillingState", label: "Billing State/Province", type: "string" },
    { name: "NumberOfEmployees", label: "Employees", type: "int" },
    { name: "AnnualRevenue", label: "Annual Revenue", type: "currency" },
    { name: "Partner_Tags__c", label: "Partner Tags", type: "multipicklist", picklistValues: picks(["Gold", "Gold Tier"], ["Silver", "Silver Tier"]) },
    { name: "Renewal_Date__c", label: "Renewal Date", type: "date" },
    { name: "OwnerId", label: "Owner ID", type: "reference", relationshipName: "Owner" },
  ],
};

const territories = () => [
  [T.global, "Global", ""], [T.west, "West", T.global], [T.east, "East", T.global], [T.strategic, "Strategic", T.global],
  [T.central, "Central", T.global], [T.centralLarge, "Central Large", T.central], [T.centralBanks, "Central Banks", T.central], [T.named, "Named accounts", T.global],
  [T.campaign, "Old campaign", T.global], [T.partner, "Partner", T.global], [T.owners, "Key owners", T.global],
  [T.renewals, "Renewals", T.global], [T.finance, "Finance", T.global], [T.desk, "Texas desk", T.global],
].map(([i, name, parentId]) => ({ id: i, name, developerName: name.replace(/\W+/g, "_"), parentId }));

const CHANGED = "2026-11-02T10:00:00.000+0000";
const NEWER = "2026-12-15T16:30:00.000+0000"; // after the demo accounts were last saved

/** [rule number, name, territory, lines, {filter, inherited, active, changed}] */
const RULES = [
  [1, "West energy", T.west, [["Industry", "equals", "Energy"], ["BillingState", "equals", "California,Washington,Oregon"]]],
  [2, "East big or hot", T.east, [["BillingState", "equals", "New York,Massachusetts"], ["AnnualRevenue", "greaterThan", "1000000"], ["Rating", "equals", "Hot"]], { filter: "1 AND (2 OR 3)" }],
  [3, "Strategic size", T.strategic, [["NumberOfEmployees", "greaterThan", "500"]]],
  [4, "Strategic industry", T.strategic, [["Industry", "equals", "Energy,Banking"]]],
  [5, "Central states", T.central, [["BillingState", "equals", "Texas,Oklahoma"]], { inherited: true }],
  [6, "Central large", T.centralLarge, [["BillingState", "equals", "Texas"], ["NumberOfEmployees", "greaterThan", "1,000"]]],
  [13, "Banking customers", T.centralBanks, [["Industry", "equals", "Banking"]]],
  [7, "Spring campaign", T.campaign, [["Rating", "equals", "Warm"]], { active: false }],
  [8, "Gold partners", T.partner, [["Partner_Tags__c", "includes", "Gold Tier"]]],
  [9, "Pat's accounts", T.owners, [["OwnerId", "equals", id("005", 1)]]],
  [10, "Renewing soon", T.renewals, [["Renewal_Date__c", "lessThan", "TODAY"]]],
  [11, "Banks", T.finance, [["Industry", "equals", "Banking"]], { changed: NEWER }],
  [12, "Texas only", T.desk, [["BillingState", "equals", "Texas"]], { changed: NEWER }],
];

const EMPTY_VALUES = { Name: null, Industry: null, Rating: null, BillingState: null, NumberOfEmployees: null, AnnualRevenue: null, Partner_Tags__c: null, Renewal_Date__c: null, "Owner.Name": "Pat Example" };
const VALUES = [
  { Industry: "Energy", Rating: "Hot", BillingState: "Texas", NumberOfEmployees: 2400, AnnualRevenue: 5200000, Partner_Tags__c: "Silver", Renewal_Date__c: "2027-03-01" },
  { Industry: "Banking", Rating: "Warm", BillingState: "California", NumberOfEmployees: 80, AnnualRevenue: 900000, Partner_Tags__c: "Gold" },
  { Industry: "Energy", Rating: "Cold", BillingState: "Oregon", NumberOfEmployees: 40 },
  {},
];
const SAM = "Sam Sample";
const member = (territoryId, cause, by = SAM, at = "2026-12-01T09:15:00.000+0000") => ({ territoryId, cause, lastModified: at, by });
const AUTO = "Territory2AssignmentRule";
const MEMBERS = [
  [member(T.centralLarge, AUTO), member(T.strategic, AUTO), member(T.named, "Territory2Manual", "Riley Demo", "2026-10-07T13:40:00.000+0000"), member(T.plan, AUTO)],
  [member(T.desk, AUTO)],
  [member(T.west, AUTO)],
  [],
];

/** The facts of one demo account, or null when the Id is not a demo account. */
export function demoFacts(accountId, modelId = "", now = new Date()) {
  const at = DEMO_ACCOUNTS.findIndex((a) => a.id.slice(0, 15) === String(accountId || "").slice(0, 15));
  if (at < 0) return null;
  const read = { state: "read" };
  const facts = {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: "67.0", tm: "on",
    account: { id: DEMO_ACCOUNTS[at].id, name: DEMO_ACCOUNTS[at].name, created: "2026-09-01T08:00:00.000+0000", lastModified: "2026-12-10T11:00:00.000+0000", values: {} },
    models: [], modelId: "", territories: [], rules: [], items: [], links: [], members: [], otherTerritories: [], describe: null, parts: {},
  };
  if (at === 3) {
    facts.tm = "off";
    facts.parts.models = { state: "unreadable", raw: "INVALID_TYPE: sObject type 'Territory2Model' is not supported." };
    return facts;
  }
  facts.models = [
    { id: ACTIVE, name: "FY27 Sales territories", state: "Active", lastRun: "2026-11-05T02:00:00.000+0000", activated: "2026-10-01T00:00:00.000+0000", created: "2026-08-01T00:00:00.000+0000" },
    { id: PLANNING, name: "FY28 Planning", state: "Planning", lastRun: "", activated: "", created: "2026-12-01T00:00:00.000+0000" },
  ];
  facts.modelId = facts.models.some((m) => m.id === modelId) ? modelId : ACTIVE;
  facts.members = MEMBERS[at].map((m) => ({ ...m }));
  facts.describe = describeAccount(DESCRIBE);
  facts.account.values = { ...EMPTY_VALUES, ...VALUES[at], Name: DEMO_ACCOUNTS[at].name };
  facts.parts = { models: read, members: read, territories: read, rules: read, items: read, links: read, describe: read, values: read, names: read };
  if (facts.modelId === PLANNING) {
    facts.territories = [{ id: T.plan, name: "Planned West", developerName: "Planned_West", parentId: "" }];
    facts.rules = [{ id: rule(20), name: "Planned energy", developerName: "Planned_energy", active: true, filter: "", objectType: "Account", lastModified: CHANGED }];
    facts.items = [{ ruleId: rule(20), field: "Account.Industry", op: "equals", value: "Energy", sortOrder: 1, lastModified: CHANGED }];
    facts.links = [{ ruleId: rule(20), territoryId: T.plan, inherited: false, lastModified: CHANGED }];
  } else {
    facts.territories = territories();
    for (const [n, name, territoryId, lines, o = {}] of RULES) {
      const changed = o.changed || CHANGED;
      facts.rules.push({ id: rule(n), name, developerName: name.replace(/\W+/g, "_"), active: o.active !== false, filter: o.filter || "", objectType: "Account", lastModified: changed });
      lines.forEach(([field, op, value], i) => facts.items.push({ ruleId: rule(n), field: `Account.${field}`, op, value, sortOrder: i + 1, lastModified: changed }));
      facts.links.push({ ruleId: rule(n), territoryId, inherited: o.inherited === true, lastModified: changed });
    }
  }
  const known = new Set(facts.territories.map((t) => t.id));
  const all = [...territories().map((t) => [t.id, [t.name, ACTIVE]]), [T.plan, ["Planned West", PLANNING]]];
  const names = Object.fromEntries(all);
  facts.otherTerritories = facts.members.filter((m) => !known.has(m.territoryId)).map((m) => ({ id: m.territoryId, name: names[m.territoryId][0], modelId: names[m.territoryId][1] }));
  if (at === 2) {
    facts.items = [];
    facts.parts.items = { state: "unreadable", raw: "INSUFFICIENT_ACCESS: example failure text" };
  }
  return facts;
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "All fields of this record": made-up data for the demo (?demo=1) and the tests. A fake org that answers the same
// GET requests the page sends (queries only: a record GET would change "Recently viewed"), so the real reader runs on it. Nothing here comes from a real org.

const mk = (prefix, n) => `${prefix}${String(n).padStart(9, "0")}DEMOAA`; // an 18 character Id
export const IDS = {
  account: mk("001", 1), contact: mk("003", 1), case: mk("500", 1), task: mk("00T", 1), opportunity: mk("006", 1), big: mk("a02", 1),
  notFound: mk("001", 404), deleted: mk("500", 9), noAccess: mk("001", 403), expired: mk("001", 401), offline: mk("001", 500),
  unknownPrefix: mk("zzz", 1), malformed: mk("001", 400), noRead: mk("x01", 1),
};
const U1 = mk("005", 1), U2 = mk("005", 2), G1 = mk("00G", 1), RT1 = mk("012", 1), A2 = mk("001", 2), C2 = mk("003", 2), OPP2 = mk("006", 2);
const GONE_CONTACT = mk("003", 77), CAMP = mk("701", 1);

const F = (name, label, type, o = {}) => ({ name, label, type, updateable: true, nillable: true, referenceTo: [], picklistValues: [], ...o });
const PL = (...pairs) => pairs.map(([value, label]) => ({ value, label, active: true }));
const STAMPS = [
  F("CreatedById", "Created By ID", "reference", { referenceTo: ["User"], updateable: false }), F("CreatedDate", "Created Date", "datetime", { updateable: false }),
  F("LastModifiedById", "Last Modified By ID", "reference", { referenceTo: ["User"], updateable: false }), F("LastModifiedDate", "Last Modified Date", "datetime", { updateable: false }),
];
const ID = F("Id", "Record ID", "id", { updateable: false });
const OWNER = F("OwnerId", "Owner ID", "reference", { referenceTo: ["Group", "User"] });

const bigFields = Array.from({ length: 650 }, (_, i) => {
  const n = String(i + 1).padStart(3, "0");
  return i % 7 === 0 ? F(`Measure_${n}__c`, `Measure ${n}`, "double", { scale: 2 }) : i % 5 === 0
    ? F(`Level_${n}__c`, `Level ${n}`, "picklist", { picklistValues: PL(["L", "Low"], ["H", "High"]) }) : F(`Note_${n}__c`, `Note ${n}`, "string", { length: 80 });
});
const bigRecord = { Id: IDS.big, Name: "Wide object sample", CreatedById: U1, CreatedDate: "2026-11-02T16:45:12.000+0000", LastModifiedById: U1, LastModifiedDate: "2026-12-01T09:00:00.000+0000" };
bigFields.forEach((f, i) => { bigRecord[f.name] = i % 3 === 0 ? null : f.type === "double" ? i * 1.5 : f.type === "picklist" ? "H" : `Sample text ${i}`; });

export const OBJECTS = [
  { name: "Account", label: "Account", keyPrefix: "001", retrieveable: true }, { name: "Contact", label: "Contact", keyPrefix: "003", retrieveable: true },
  { name: "Case", label: "Case", keyPrefix: "500", retrieveable: true }, { name: "Task", label: "Task", keyPrefix: "00T", retrieveable: true },
  { name: "Opportunity", label: "Opportunity", keyPrefix: "006", retrieveable: true }, { name: "User", label: "User", keyPrefix: "005", retrieveable: true },
  { name: "Group", label: "Group", keyPrefix: "00G", retrieveable: true }, { name: "RecordType", label: "Record Type", keyPrefix: "012", retrieveable: true },
  { name: "Campaign", label: "Campaign", keyPrefix: "701", retrieveable: true }, { name: "Wide__c", label: "Wide Object", keyPrefix: "a02", retrieveable: true },
  { name: "Archive__x", label: "Archive", keyPrefix: "x01", retrieveable: false },
];

const DESCRIBE = {
  Account: [ID, F("Name", "Account Name", "string", { nameField: true, length: 255 }),
    F("RecordTypeId", "Record Type ID", "reference", { referenceTo: ["RecordType"] }), OWNER, F("ParentId", "Parent Account ID", "reference", { referenceTo: ["Account"] }),
    F("Region__c", "Region", "picklist", { picklistValues: PL(["NA", "North America"], ["EMEA", "Europe, Middle East and Africa"]) }),
    F("Rating", "Account Rating", "picklist", { picklistValues: PL(["Hot", "Hot"], ["Warm", "Warm"]) }),
    F("Services__c", "Services", "multipicklist", { picklistValues: PL(["SUP", "Support"], ["TRN", "Training"], ["CON", "Consulting"]) }),
    F("BillingAddress", "Billing Address", "address", { updateable: false }),
    F("BillingStreet", "Billing Street", "textarea", { length: 255, compoundFieldName: "BillingAddress" }), F("BillingCity", "Billing City", "string", { compoundFieldName: "BillingAddress" }),
    F("BillingState", "Billing State/Province", "string", { compoundFieldName: "BillingAddress" }), F("BillingPostalCode", "Billing Zip/Postal Code", "string", { compoundFieldName: "BillingAddress" }),
    F("BillingCountry", "Billing Country", "string", { compoundFieldName: "BillingAddress" }),
    F("ShippingAddress", "Shipping Address", "address", { updateable: false }), F("ShippingCity", "Shipping City", "string", { compoundFieldName: "ShippingAddress" }),
    F("Location__c", "Location", "location", { updateable: false }), F("Location__Latitude__s", "Location (Latitude)", "double", { scale: 15, compoundFieldName: "Location__c" }),
    F("Location__Longitude__s", "Location (Longitude)", "double", { scale: 15, compoundFieldName: "Location__c" }),
    F("CurrencyIsoCode", "Currency ISO Code", "picklist", { picklistValues: PL(["EUR", "Euro"], ["USD", "U.S. Dollar"]) }),
    F("AnnualRevenue", "Annual Revenue", "currency", { scale: 2 }), F("Win_Rate__c", "Win Rate", "percent", { scale: 1 }), F("NumberOfEmployees", "Employees", "int"),
    F("Renewals__c", "Renewals", "double", { scale: 0 }), F("Is_Active__c", "Active", "boolean"), F("Is_Partner__c", "Partner", "boolean"),
    F("Founded__c", "Founded", "date"), F("Last_Review__c", "Last Review", "datetime"), F("Opening_Time__c", "Opening Time", "time"),
    F("Description", "Account Description", "textarea", { length: 32000 }), F("Handbook__c", "Handbook", "textarea", { length: 32000, htmlFormatted: true }),
    F("Website", "Website", "url"), F("Phone", "Account Phone", "phone"), F("Fax", "Account Fax", "phone"), F("Brochure__c", "Brochure", "base64"),
    F("Account_Code__c", "Account Code", "string", { autoNumber: true, updateable: false }), F("Age_Text__c", "Age Text", "string", { calculated: true, calculatedFormula: "TEXT(1)", updateable: false }),
    F("Vault_Key__c", "Vault Key", "encryptedstring"), F("Campaign__c", "Campaign", "reference", { referenceTo: ["Campaign"] }),
    F("Former_Contact__c", "Former Contact", "reference", { referenceTo: ["Contact"] }), F("Not_Visible__c", "Extra Note", "string"), ...STAMPS],
  Contact: [ID, F("Name", "Full Name", "string", { nameField: true }), F("FirstName", "First Name", "string", { compoundFieldName: "Name" }), F("LastName", "Last Name", "string", { compoundFieldName: "Name" }),
    F("AccountId", "Account ID", "reference", { referenceTo: ["Account"] }), F("ReportsToId", "Reports To ID", "reference", { referenceTo: ["Contact"] }), OWNER,
    F("RecordTypeId", "Record Type ID", "reference", { referenceTo: ["RecordType"] }), F("Email", "Email", "email"), F("Birthdate", "Birthdate", "date"), ...STAMPS],
  Case: [ID, F("CaseNumber", "Case Number", "string", { nameField: true, autoNumber: true, updateable: false }), F("Subject", "Subject", "string"),
    F("Status", "Status", "picklist", { picklistValues: PL(["New", "New"], ["Esc", "Escalated"]) }), F("Priority", "Priority", "picklist", { picklistValues: PL(["High", "High"]) }),
    F("ContactId", "Contact ID", "reference", { referenceTo: ["Contact"] }), F("AccountId", "Account ID", "reference", { referenceTo: ["Account"] }), OWNER,
    F("Description", "Description", "textarea", { length: 32000 }), F("IsEscalated", "Escalated", "boolean"), ...STAMPS],
  Task: [ID, F("Subject", "Subject", "combobox", { nameField: true }), F("WhoId", "Name ID", "reference", { referenceTo: ["Contact", "Lead"] }),
    F("WhatId", "Related To ID", "reference", { referenceTo: ["Account", "Opportunity", "Case"] }), F("ActivityDate", "Due Date Only", "date"), OWNER, ...STAMPS],
  Opportunity: [ID, F("Name", "Name", "string", { nameField: true }), F("Amount", "Amount", "currency", { scale: 2 }), F("Probability", "Probability (%)", "percent", { scale: 0 }),
    F("CloseDate", "Close Date", "date"), F("AccountId", "Account ID", "reference", { referenceTo: ["Account"] }), ...STAMPS],
  User: [ID, F("Name", "Full Name", "string", { nameField: true })], Group: [ID, F("Name", "Name", "string", { nameField: true })], RecordType: [ID, F("Name", "Record Type Name", "string", { nameField: true })],
  Wide__c: [ID, F("Name", "Wide Object Name", "string", { nameField: true }), ...bigFields, ...STAMPS],
};

const STAMP_VALUES = { CreatedById: U1, CreatedDate: "2026-11-02T16:45:12.000+0000", LastModifiedById: U2, LastModifiedDate: "2026-12-01T09:00:00.000+0000" };
const RECORDS = {
  [IDS.account]: ["Account", {
    Id: IDS.account, Name: "Example Trading Co", RecordTypeId: RT1, OwnerId: G1, ParentId: A2, Region__c: "EMEA", Rating: null, Services__c: "SUP;TRN",
    BillingAddress: { street: "12 Sample Road\nUnit 4", city: "Exampleville", state: "Texas", stateCode: "TX", postalCode: "75001", country: "United States", countryCode: "US", latitude: null, longitude: null },
    BillingStreet: "12 Sample Road\nUnit 4", BillingCity: "Exampleville", BillingState: "Texas", BillingPostalCode: "75001", BillingCountry: "United States",
    ShippingAddress: null, ShippingCity: null, Location__c: { latitude: 32.7767, longitude: -96.797 }, Location__Latitude__s: 32.7767, Location__Longitude__s: -96.797,
    CurrencyIsoCode: "EUR", AnnualRevenue: 1234567.891, Win_Rate__c: 12.5, NumberOfEmployees: 0, Renewals__c: 0, Is_Active__c: false, Is_Partner__c: true,
    Founded__c: "2024-03-01", Last_Review__c: "2026-03-01T00:30:00.000+0000", Opening_Time__c: "08:30:00.000Z",
    Description: "First line of a long note.\nSecond line.\n\nFourth line after a blank one.\n" + "More words to make this note long enough to fold. ".repeat(6),
    Handbook__c: "<p>Read the <b>handbook</b> first.</p><p>Then call us &amp; confirm.</p>", Website: "https://example.com", Phone: "+1 555 0100", Fax: null,
    Brochure__c: "/services/data/v67.0/sobjects/Account/" + IDS.account + "/Brochure__c", Account_Code__c: "AC-0042", Age_Text__c: "1", Vault_Key__c: "XXXXXXXX",
    Campaign__c: CAMP, Former_Contact__c: GONE_CONTACT, ...STAMP_VALUES }],
  [IDS.contact]: ["Contact", { Id: IDS.contact, Name: "Maria Example", FirstName: "Maria", LastName: "Example", AccountId: IDS.account, ReportsToId: null, OwnerId: U1, RecordTypeId: "012000000000000AAA", Email: "maria@example.com", Birthdate: "1990-12-31", ...STAMP_VALUES }],
  [IDS.case]: ["Case", { Id: IDS.case, CaseNumber: "00001027", Subject: "Printer will not start", Status: "Esc", Priority: "High", ContactId: IDS.contact, AccountId: IDS.account, OwnerId: G1, Description: "Steps:\n1. Press start\n2. Nothing happens", IsEscalated: true, ...STAMP_VALUES }],
  [IDS.task]: ["Task", { Id: IDS.task, Subject: "Call back", WhoId: IDS.contact, WhatId: OPP2, ActivityDate: "2026-12-31", OwnerId: U2, ...STAMP_VALUES }],
  [IDS.opportunity]: ["Opportunity", { Id: IDS.opportunity, Name: "Renewal 2027", Amount: 5000, Probability: 60, CloseDate: "2027-01-15", AccountId: IDS.account, ...STAMP_VALUES }],
  [IDS.big]: ["Wide__c", bigRecord],
};
const NAMES = { // Ids of linked records and their names (the account and contact above name themselves)
  [U1]: ["User", "Sam Sample"], [U2]: ["User", "Alex Admin"], [G1]: ["Group", "Support Queue"], [RT1]: ["RecordType", "Enterprise"], [A2]: ["Account", "Example Holdings"],
  [C2]: ["Contact", "Pat Placeholder"], [OPP2]: ["Opportunity", "Big Deal"], [IDS.account]: ["Account", "Example Trading Co"], [IDS.contact]: ["Contact", "Maria Example"],
};
const SAME_ID = new Set([IDS.deleted]);
const WIDE_OBJECT = "Wide__c"; // Salesforce refuses FIELDS(ALL) for this one, so the reader names its fields

/** What to try in the demo: the Id to paste and what it shows. */
export const DEMO_HINTS = [
  [IDS.account, "An Account with every kind of value: picklists, a multi-select, lookups, an address, a time near midnight, a file and a lookup whose name cannot be read."],
  [IDS.case, "A Case: its name is the case number, and its owner may be a queue."],
  [IDS.task, "A Task: the name and the related record can each point to more than one kind of record."],
  [IDS.contact, "A Contact with no record type (Salesforce gives it the \"master\" record type)."],
  [IDS.big, "An object with 650 fields, which Salesforce will not read in one go: read in several queries; search and the empty-fields box stay quick."],
  [IDS.deleted, "A deleted record."],
  [IDS.notFound, "An Id that no visible record has."],
  [IDS.noAccess, "A record Salesforce will not let you read."],
  [IDS.unknownPrefix, "An Id that no object here uses."],
  [IDS.malformed, "An Id with a typo in it."],
  [IDS.noRead, "An object whose fields cannot be read this way."],
  [IDS.expired, "An expired login."],
  [IDS.offline, "A lost connection."],
];

const reply = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
const fail = (status, message, errorCode) => reply(status, [{ message, errorCode }]);

/** A stand-in for fetch: answers the GET requests the page sends. */
export async function demoFetch(url) {
  const u = new URL(url, "https://demo.invalid");
  const p = u.pathname.replace(/^\/services\/data\/v[\d.]+/, "");
  if (u.pathname === "/services/data/") return reply(200, [{ version: "66.0" }, { version: "67.0" }]);
  if (p === "/sobjects/") return reply(200, { sobjects: OBJECTS });
  let m = /^\/sobjects\/([^/]+)\/describe\/$/.exec(p);
  if (m) return DESCRIBE[m[1]] ? reply(200, { name: m[1], label: OBJECTS.find((o) => o.name === m[1])?.label, fields: DESCRIBE[m[1]] }) : fail(403, "You do not have access to this object.", "INSUFFICIENT_ACCESS");
  if (p === "/query/") {
    // The record itself: a query, never a record GET (that would set LastViewedDate).
    m = /^SELECT (FIELDS\(ALL\)|Id(?:, \w+)*) FROM (\w+) WHERE Id = '([A-Za-z0-9]+)' LIMIT 1$/.exec(u.searchParams.get("q") || "");
    if (m) {
      const [, select, obj, id] = m;
      if (id === IDS.expired) return fail(401, "Session expired or invalid", "INVALID_SESSION_ID");
      if (id === IDS.offline) throw new TypeError("Failed to fetch");
      if (id === IDS.malformed) return fail(400, `\nSELECT Id FROM ${obj} WHERE Id = '${id}'\n                             ^\nERROR at Row:1:Column:30\ninvalid ID field: ${id}`, "INVALID_QUERY_FILTER_OPERATOR");
      if (id === IDS.noAccess) return fail(403, "You do not have access to this record.", "INSUFFICIENT_ACCESS");
      if (!DESCRIBE[obj]) return fail(400, `sObject type '${obj}' is not supported.`, "INVALID_TYPE");
      const rec = RECORDS[id];
      const row = rec && rec[0] === obj ? rec[1] : null;
      if (select === "FIELDS(ALL)") {
        if (obj === WIDE_OBJECT) return fail(400, "The SOQL FIELDS function is not allowed for this object.", "MALFORMED_QUERY");
        return reply(200, { done: true, totalSize: row ? 1 : 0, records: row ? [{ attributes: { type: obj }, ...row }] : [] });
      }
      const names = select.split(", ");
      const unknown = names.find((n) => !DESCRIBE[obj].some((f) => f.name === n));
      if (unknown) return fail(400, `No such column '${unknown}' on entity '${obj}'.`, "INVALID_FIELD");
      return reply(200, { done: true, totalSize: row ? 1 : 0, records: row ? [{ attributes: { type: obj }, ...Object.fromEntries(names.filter((n) => n in row).map((n) => [n, row[n]])) }] : [] });
    }
  }
  if (p === "/query/" || p === "/queryAll/") {
    const q = u.searchParams.get("q") || "";
    if (/FROM Organization/.test(q)) return reply(200, { done: true, totalSize: 1, records: [{ Id: "00D000000000000AAA", Name: "Demo Org", IsSandbox: true }] });
    if (p === "/queryAll/") {
      const id = /Id = '([A-Za-z0-9]+)'/.exec(q)?.[1];
      const hit = SAME_ID.has(id) ? [{ Id: id }] : [];
      return reply(200, { done: true, totalSize: hit.length, records: hit });
    }
    m = /^SELECT Id, (\w+) FROM (\w+) WHERE Id IN \((.*)\)$/.exec(q);
    if (m) {
      if (!DESCRIBE[m[2]]) return fail(403, "You do not have access to this object.", "INSUFFICIENT_ACCESS");
      const ids = [...m[3].matchAll(/'([A-Za-z0-9]+)'/g)].map((x) => x[1]);
      const records = ids.filter((id) => NAMES[id]?.[0] === m[2]).map((id) => ({ Id: id, [m[1]]: NAMES[id][1] }));
      for (const id of ids) if (RECORDS[id]?.[0] === m[2] && !records.some((r) => r.Id === id)) records.push({ Id: id, [m[1]]: RECORDS[id][1][m[1]] });
      return reply(200, { done: true, totalSize: records.length, records });
    }
  }
  return fail(404, `The demo does not answer ${p}`, "NOT_FOUND");
}

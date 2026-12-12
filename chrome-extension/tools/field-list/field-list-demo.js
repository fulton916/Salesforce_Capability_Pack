// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The made-up org for ?demo=1: a stand-in for fetch that answers the same GET requests the page sends (the version list, the
// list of objects, an object's describe and the FieldDefinition query), so the real reader runs on invented data.
// Every name, label and value here is made up. Pure: no browser, no network.

export const DEMO_ORG = { name: "Demo org (made up)", host: "demo.invalid" };

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });
const fail = (status, message, errorCode) => reply(status, [{ message, errorCode }]);

/** A field as an object's describe lists it (only what the page reads, plus the usual neighbours). */
function F(name, label, type, o = {}) {
  return {
    name, label, type, length: 0, precision: 0, scale: 0, digits: 0, custom: /__c$/.test(name), nillable: true, createable: true, updateable: true,
    defaultedOnCreate: false, defaultValue: null, defaultValueFormula: null, calculated: false, calculatedFormula: null, autoNumber: false,
    unique: false, externalId: false, inlineHelpText: null, picklistValues: [], referenceTo: [], controllerName: null, dependentPicklist: false,
    restrictedPicklist: false, cascadeDelete: false, extraTypeInfo: null, compoundFieldName: null, ...o,
  };
}
const text = (name, label, length, o = {}) => F(name, label, "string", { length, ...o });
const pick = (name, label, values, o = {}) => F(name, label, "picklist", { picklistValues: values.map((v) => (typeof v === "string" ? { label: v, value: v, active: true, defaultValue: false } : { active: true, defaultValue: false, ...v })), ...o });
const lookup = (name, label, to, o = {}) => F(name, label, "reference", { length: 18, referenceTo: to, ...o });
const sys = (name, label, type, o = {}) => F(name, label, type, { createable: false, updateable: false, nillable: false, ...o });

// A picklist with many values (a country list), one with so many long values that one cell passes Excel's limit.
const countries = Array.from({ length: 130 }, (_, i) => `Country ${String(i + 1).padStart(3, "0")}`);
const manyLong = Array.from({ length: 700 }, (_, i) => ({ label: `Service area ${String(i + 1).padStart(4, "0")}: coastal and inland districts`, value: `AREA_${i + 1}` }));

const ACCOUNT = [
  sys("Id", "Account ID", "id", { length: 18 }),
  text("Name", "Account Name", 255, { nillable: false, createable: true, updateable: true, extraTypeInfo: null, compoundFieldName: "Name" }), // Salesforce names the field itself as its compound field
  pick("Type", "Account Type", ["Prospect", "Customer - Direct", "Customer - Channel", { label: "Partner", value: "PARTNER", defaultValue: true }]),
  pick("Industry", "Industry", ["Agriculture", "Banking", "Construction", "Education", "Energy", "Healthcare", "Retail", "Technology"]),
  F("AnnualRevenue", "Annual Revenue", "currency", { precision: 18, scale: 0 }),
  F("Website", "Website", "url", { length: 255 }),
  F("Phone", "Account Phone", "phone", { length: 40 }),
  F("BillingAddress", "Billing Address", "address", { createable: false, updateable: false }),
  F("BillingStreet", "Billing Street", "textarea", { length: 255, compoundFieldName: "BillingAddress" }),
  text("BillingCity", "Billing City", 40, { compoundFieldName: "BillingAddress" }),
  pick("BillingCountryCode", "Billing Country Code", countries.slice(0, 5), { compoundFieldName: "BillingAddress" }),
  pick("BillingStateCode", "Billing State/Province Code", ["Alberta", "Ontario", "Quebec"], { compoundFieldName: "BillingAddress", controllerName: "BillingCountryCode", dependentPicklist: true }),
  lookup("ParentId", "Parent Account", ["Account"]),
  lookup("OwnerId", "Owner ID", ["User"], { nillable: false, defaultedOnCreate: true }),
  sys("CreatedDate", "Created Date", "datetime"),
  F("IsPartner", "Partner Account", "boolean", { nillable: false, defaultedOnCreate: true, defaultValue: false }),
  F("Customer_Since__c", "Customer Since", "date", { inlineHelpText: "The day the first order was signed, not the day the account was created." }),
  F("Credit_Score__c", "Credit Score", "double", { precision: 18, scale: 0, calculated: true, calculatedFormula: "IF(AnnualRevenue > 1000000, 800, 600)", createable: false, updateable: false }),
  F("Contract_Ref__c", "Contract Reference", "string", { length: 20, unique: true, externalId: true, nillable: false, inlineHelpText: "Use the format C-0000, then the year.\nExample: \"C-0042-2026\", never with spaces, or commas." }),
  F("Legacy_Code__c", "Legacy Code", "string", { length: 10 }),
  F("Fax_Notes__c", "Fax Notes", "textarea", { length: 32768, extraTypeInfo: "plaintextarea" }),
  F("Review_Note__c", "Review Note", "string", { length: 100, inlineHelpText: "=Check with finance first, +1 level of approval above 10,000" }),
  pick("Territory_Code__c", "Territory Code", countries, { inlineHelpText: "One of the sales territories." }),
  pick("Service_Area__c", "Service Area", manyLong, { restrictedPicklist: true }),
  pick("Region__c", "Region", ["North", "South", "East", "West"], { controllerName: "BillingCountryCode", dependentPicklist: true }),
  F("Primary_Contact__c", "Primary Contact", "reference", { referenceTo: ["Contact"], length: 18, custom: true, cascadeDelete: true, nillable: false }),
  F("Linked_Records__c", "Linked Record", "reference", { referenceTo: ["Contact", "Lead", "Account"], length: 18, custom: true }),
  F("Site_Location__c", "Site Location", "location", { custom: true, createable: true }),
  F("Site_Location__Latitude__s", "Site Location (Latitude)", "double", { custom: true, precision: 18, scale: 15, compoundFieldName: "Site_Location__c" }),
];

const CASE = [
  sys("Id", "Case ID", "id", { length: 18 }),
  text("CaseNumber", "Case Number", 30, { createable: false, updateable: false, autoNumber: true }),
  pick("Status", "Status", ["New", "Working", "Escalated", "Closed"], { nillable: false, defaultedOnCreate: true }),
  pick("Priority", "Priority", ["High", "Medium", "Low"]),
  text("Subject", "Subject", 255),
  F("Description", "Description", "textarea", { length: 32000, extraTypeInfo: "plaintextarea" }),
  lookup("AccountId", "Account ID", ["Account"]),
  lookup("ContactId", "Contact ID", ["Contact"]),
  lookup("OwnerId", "Owner ID", ["User", "Group"], { nillable: false, defaultedOnCreate: true }),
  F("IsClosed", "Closed", "boolean", { nillable: false, createable: false, updateable: false, defaultedOnCreate: true, defaultValue: false }),
  F("Resolution_Hours__c", "Resolution Hours", "double", { precision: 6, scale: 2, inlineHelpText: "Working hours from the first reply to the close." }),
  pick("Product_Area__c", "Product Area", ["Billing", "Login", "Mobile", "Reports"], { inlineHelpText: "Pick the area the customer named, not the one you think it is." }),
  F("Customer_Notes__c", "Customer Notes", "textarea", { length: 131072, extraTypeInfo: "richtextarea" }),
  F("Escalation_Contact__c", "Escalation Contact", "email", { length: 80 }),
];

const INVOICE = [
  sys("Id", "Record ID", "id", { length: 18 }),
  text("Name", "Invoice Number", 80, { nillable: false }),
  F("Amount__c", "Amount", "currency", { precision: 16, scale: 2, nillable: false }),
  F("Due_On__c", "Due On", "date"),
  pick("Stage__c", "Stage", ["Draft", "Sent", "Paid"]),
];

const BROKEN_DEFS = [
  sys("Id", "Record ID", "id", { length: 18 }),
  text("Name", "Ticket Name", 80),
  F("Severity__c", "Severity", "string", { length: 20 }),
  F("Owner_Team__c", "Owner Team", "string", { length: 40, inlineHelpText: "The team that answers first." }),
];

/** An object with many fields (the page must list every one of them). */
function bigFields() {
  const out = [sys("Id", "Record ID", "id", { length: 18 }), text("Name", "Name", 80)];
  for (let i = 1; i <= 520; i++) {
    const n = String(i).padStart(3, "0");
    out.push(i % 4 === 0 ? pick(`Choice_${n}__c`, `Choice ${n}`, ["Yes", "No", "Maybe"]) : text(`Field_${n}__c`, `Field ${n}`, 50, i % 7 === 0 ? { inlineHelpText: `Help for field ${n}.` } : {}));
  }
  return out;
}

const SPECIAL = {
  Account: { label: "Account", fields: ACCOUNT },
  Case: { label: "Case", fields: CASE },
  Invoice__c: { label: "Invoice", fields: INVOICE },
  Big_Demo__c: { label: "Big Demo Object", fields: bigFields() },
  Support_Ticket__c: { label: "Support Ticket", fields: BROKEN_DEFS, definitionsFail: true },
  Archive_Entry__c: { label: "Archive Entry", describeFails: true },
};
const PLAIN = ["Contact", "Lead", "Opportunity", "Task", "Event", "User", "Product2", "Campaign", "Contract", "Order", "Asset", "Quote", "Document", "Note"];

function objectsList() {
  const list = Object.entries(SPECIAL).map(([name, o]) => ({ name, label: o.label, custom: /__c$/.test(name) }));
  for (const n of PLAIN) list.push({ name: n, label: n, custom: false });
  return list;
}

function plainFields(name) {
  return [sys("Id", `${name} ID`, "id", { length: 18 }), text("Name", `${name} Name`, 80), F("Created_Reason__c", "Created Reason", "string", { length: 40 })];
}

/** What FieldDefinition says: custom fields have a description and a change date, standard ones do not; compound parts and a few system fields have no entry. */
const DESCRIPTIONS = {
  "Account.Customer_Since__c": "Used by the renewals report to work out how long a customer has been with us. Set by the sales team when the first order is signed, and corrected by finance if the order date was wrong. Do not change it after the first renewal without telling the account owner. Includes accounts moved from the old CRM in 2019: for those the date is the date of the first invoice in the old system, not the signing date. Finance reviews the field at year end and fixes dates that look wrong, using the order history in the billing system. The renewals dashboard, the churn report and the quarterly review all read this field, so a wrong date shows up in three places.",
  "Account.Credit_Score__c": "Calculated from yearly revenue. Not entered by hand.",
  "Account.Contract_Ref__c": "Contract number from the contracts system, used to match invoices.",
  "Account.Review_Note__c": "=SUM of the reviews: a note that starts with an equals sign.",
  "Account.Territory_Code__c": "Sales territory, one of the country list.",
  "Account.Region__c": "Sales region, depends on the billing country.",
  "Account.Primary_Contact__c": "The one contact who signs orders.",
  "Case.Resolution_Hours__c": "Working hours between the first reply and the close.",
  "Case.Product_Area__c": "Where the customer says the problem is.",
  "Invoice__c.Amount__c": "Gross amount, with tax, in the invoice currency.",
  "Support_Ticket__c.Severity__c": "How bad it is, 1 to 5.",
};
const CHANGED = { "Account.Customer_Since__c": "2026-10-01T09:30:00.000+0000", "Account.Credit_Score__c": "2026-11-12T22:48:53.000+0000", "Account.Contract_Ref__c": "2026-03-04T14:05:10.000+0000", "Account.Legacy_Code__c": "2025-06-30T08:00:00.000+0000", "Account.Fax_Notes__c": "2025-06-30T08:00:00.000+0000", "Account.Review_Note__c": "2026-12-01T10:15:00.000+0000" };
const SENSITIVE = { "Account.Credit_Score__c": "Confidential", "Account.AnnualRevenue": "" };

function definitionRows(name, fields) {
  const rows = [];
  for (const f of fields) {
    if (f.compoundFieldName && f.compoundFieldName !== f.name) continue; // the definition list has no entry for the parts of an address or location
    const k = `${name}.${f.name}`;
    const custom = f.custom;
    rows.push({
      QualifiedApiName: f.name, Label: f.label, DataType: f.type,
      Description: DESCRIPTIONS[k] || null,
      LastModifiedDate: custom ? (CHANGED[k] || "2026-11-12T22:48:53.000+0000") : null,
      LastModifiedBy: custom ? { Name: k.endsWith("Legacy_Code__c") ? "Old Admin" : "Priya Shah" } : null,
      SecurityClassification: SENSITIVE[k] || null,
    });
  }
  if (name === "Account") rows.push({ QualifiedApiName: "UserRecordAccessId", Label: "User Record Access", DataType: "Lookup()", Description: null, LastModifiedDate: null, LastModifiedBy: null, SecurityClassification: null });
  return rows;
}

/** A stand-in for fetch. `base` is where the page thinks the org is; any path under /services/data/ is understood. */
export function demoFetch(url) {
  const u = new URL(url, "https://demo.invalid");
  const p = u.pathname.replace(/^\/sf(?=\/services\/)/, "");
  if (p === "/services/data/") return Promise.resolve(reply(200, [{ version: "66.0" }, { version: "67.0" }, { version: "68.0" }]));
  const rest = p.replace(/^\/services\/data\/v[\d.]+/, "");
  if (rest === "/sobjects/") return Promise.resolve(reply(200, { sobjects: objectsList() }));
  let m = /^\/sobjects\/([^/]+)\/describe\/$/.exec(rest);
  if (m) {
    const name = m[1];
    const s = SPECIAL[name];
    if (s?.describeFails) return Promise.resolve(fail(500, "An unexpected error occurred (demo). ErrorId: 1234567890-1", "UNKNOWN_EXCEPTION"));
    const o = objectsList().find((x) => x.name === name);
    if (!o) return Promise.resolve(fail(404, `The requested resource does not exist`, "NOT_FOUND"));
    return Promise.resolve(reply(200, { name, label: o.label, custom: o.custom, fields: s ? s.fields : plainFields(name) }));
  }
  if (rest === "/query/") {
    const q = decodeURIComponent(String(u.searchParams.get("q") || "").replace(/\+/g, " "));
    const mm = /FROM FieldDefinition WHERE EntityDefinition\.QualifiedApiName = '([A-Za-z0-9_]+)'/.exec(q);
    if (!mm) return Promise.resolve(fail(400, "The demo answers only the field definition query.", "INVALID_QUERY"));
    const s = SPECIAL[mm[1]];
    if (s?.definitionsFail) return Promise.resolve(fail(500, "An unexpected error occurred (demo). ErrorId: 1234567890-2", "UNKNOWN_EXCEPTION"));
    const fields = s ? (s.fields || []) : plainFields(mm[1]);
    const records = definitionRows(mm[1], fields);
    return Promise.resolve(reply(200, { done: true, totalSize: records.length, records }));
  }
  return Promise.resolve(fail(404, `The demo does not answer ${rest}.`, "NOT_FOUND"));
}

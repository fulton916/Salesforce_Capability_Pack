// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The made-up org for ?demo=1: a stand-in for fetch that answers the same GET requests the page sends (the version list, the
// list of objects, an object's describe, the FieldDefinition query and the COUNT queries), so the real reader runs on invented data.
// Every name, label and value here is made up. Pure: no browser, no network.

export const DEMO_ORG = { name: "Demo org (made up)", host: "demo.invalid" };

const reply = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });
const fail = (status, message, errorCode) => reply(status, [{ message, errorCode }]);

/** How long a count query takes in the demo, so the Stop button can be tried. Tests set `ms` to 0. */
export const DEMO_DELAY = { ms: 350 };
const wait = (ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());

/** A field as an object's describe lists it (only what the page reads, plus the usual neighbours). */
function F(name, label, type, o = {}) {
  const f = {
    name, label, type, length: 0, precision: 0, scale: 0, digits: 0, custom: /__c$/.test(name), nillable: true, createable: true, updateable: true,
    defaultedOnCreate: false, defaultValue: null, defaultValueFormula: null, calculated: false, calculatedFormula: null, autoNumber: false,
    unique: false, externalId: false, inlineHelpText: null, picklistValues: [], referenceTo: [], controllerName: null, dependentPicklist: false,
    restrictedPicklist: false, cascadeDelete: false, extraTypeInfo: null, compoundFieldName: null, ...o,
  };
  if (o.aggregatable === undefined) f.aggregatable = canAggregate(f);
  if (o.filterable === undefined) f.filterable = canFilter(f);
  return f;
}
/** What Salesforce's describe says about COUNT (checked in a real org): not for a checkbox, multi-select picklist, whole address or geolocation,
 *  file data, encrypted text, rich text or long text. */
function canAggregate(f) {
  if (["boolean", "multipicklist", "address", "location", "base64", "encryptedstring", "anyType", "complexvalue"].includes(f.type)) return false;
  if (f.type === "textarea" && (f.extraTypeInfo === "richtextarea" || f.length > 255)) return false;
  return true;
}
/** What Salesforce's describe says about filtering (checked in a real org): not for long text, rich text, file data, encrypted text or a geolocation. */
function canFilter(f) {
  if (["base64", "encryptedstring", "anyType", "complexvalue", "location"].includes(f.type)) return false;
  if (f.type === "textarea" && (f.extraTypeInfo === "richtextarea" || f.length > 255)) return false;
  return true;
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
  F("Billing_Tier__c", "Billing Tier", "string", { length: 20, nillable: false, defaultedOnCreate: true, defaultValueFormula: "\"Standard\"" }),
  F("Legacy_Code__c", "Legacy Code", "string", { length: 10 }),
  F("Fax_Notes__c", "Fax Notes", "textarea", { length: 32768, extraTypeInfo: "plaintextarea" }),
  F("Review_Note__c", "Review Note", "string", { length: 100, inlineHelpText: "=Check with finance first, +1 level of approval above 10,000" }),
  pick("Territory_Code__c", "Territory Code", countries, { inlineHelpText: "One of the sales territories." }),
  pick("Service_Area__c", "Service Area", manyLong, { restrictedPicklist: true }),
  pick("Region__c", "Region", ["North", "South", "East", "West"], { controllerName: "BillingCountryCode", dependentPicklist: true }),
  F("Primary_Contact__c", "Primary Contact", "reference", { referenceTo: ["Contact"], length: 18, custom: true, cascadeDelete: true, nillable: false }),
  F("Linked_Records__c", "Linked Record", "reference", { referenceTo: ["Contact", "Lead", "Account"], length: 18, custom: true }),
  F("Is_VIP__c", "VIP", "boolean", { nillable: false, defaultedOnCreate: true, defaultValue: false }),
  F("Do_Not_Call__c", "Do Not Call", "boolean", { nillable: false, defaultedOnCreate: true, defaultValue: false }),
  F("Legacy_Flag__c", "Legacy Flag", "boolean", { nillable: false, defaultedOnCreate: true, defaultValue: false }),
  F("Is_Hidden_Flag__c", "Hidden Flag", "boolean", { nillable: false, defaultedOnCreate: true, defaultValue: false, filterable: false }),
  F("Interests__c", "Interests", "multipicklist", { picklistValues: ["Golf", "Sailing", "Opera"].map((v) => ({ label: v, value: v, active: true, defaultValue: false })) }),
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
  F("Reviewed__c", "Reviewed", "boolean", { nillable: false, defaultedOnCreate: true, defaultValue: false }),
];

const INVOICE = [
  sys("Id", "Record ID", "id", { length: 18 }),
  text("Name", "Invoice Number", 80, { nillable: false }),
  F("Amount__c", "Amount", "currency", { precision: 16, scale: 2, nillable: false }),
  F("Due_On__c", "Due On", "date"),
  pick("Stage__c", "Stage", ["Draft", "Sent", "Paid"]),
];

const EVENT_LOG = [
  sys("Id", "Record ID", "id", { length: 18 }),
  text("Name", "Event Name", 80, { nillable: false }),
  pick("Level__c", "Level", ["Info", "Warning", "Error"]),
  text("Source__c", "Source", 60),
  F("Occurred__c", "Occurred", "datetime"),
  F("Is_Test__c", "Test Entry", "boolean", { nillable: false, defaultedOnCreate: true, defaultValue: false }),
  F("Message__c", "Message", "textarea", { length: 32768, extraTypeInfo: "plaintextarea" }),
  F("Channels__c", "Channels", "multipicklist", { picklistValues: ["Email", "Phone", "Chat", "Post"].map((v) => ({ label: v, value: v, active: true, defaultValue: false })) }),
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
  Event_Log__c: { label: "Event Log", fields: EVENT_LOG, countTimesOut: true },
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

/** FieldDefinition's ValueTypeId (not translated) for a describe type. */
const VALUE_TYPE = { reference: "id", id: "id", boolean: "boolean", int: "integer", double: "double", currency: "double", percent: "double", date: "date", datetime: "datetime", time: "time", address: "address", location: "location" };

function definitionRows(name, fields) {
  const rows = [];
  for (const f of fields) {
    if (f.compoundFieldName && f.compoundFieldName !== f.name) continue; // the definition list has no entry for the parts of an address or location
    const k = `${name}.${f.name}`;
    const custom = f.custom;
    rows.push({
      QualifiedApiName: f.name, Label: f.label, ValueTypeId: VALUE_TYPE[f.type] || "string", ExtraTypeInfo: f.extraTypeInfo || null, ReferenceTo: { referenceTo: f.referenceTo?.length ? f.referenceTo : null }, IsCalculated: !!f.calculated,
      Description: DESCRIPTIONS[k] || null,
      LastModifiedDate: custom ? (CHANGED[k] || "2026-11-12T22:48:53.000+0000") : null,
      LastModifiedBy: custom ? { Name: k.endsWith("Legacy_Code__c") ? "Old Admin" : "Priya Shah" } : null,
      SecurityClassification: SENSITIVE[k] || null,
    });
  }
  if (name === "Account") rows.push({ QualifiedApiName: "UserRecordAccessId", Label: "Object Access Level", ValueTypeId: "id", ExtraTypeInfo: null, ReferenceTo: { referenceTo: ["UserRecordAccess"] }, IsCalculated: false, Description: null, LastModifiedDate: null, LastModifiedBy: null, SecurityClassification: null });
  return rows;
}


// ---------- the counts ----------

/** How many records each object has (all the demo user can see). The other objects have 200. */
const TOTALS = { Account: 5000, Case: 40000, Invoice__c: 0, Big_Demo__c: 90000, Support_Ticket__c: 120 };
/** Chosen counts, so the page shows every case: all, almost all, less than 1%, none at all. */
const FILLED = {
  "Account.Id": 5000, "Account.Name": 5000, "Account.Type": 4100, "Account.Industry": 3103, "Account.AnnualRevenue": 1204, "Account.Phone": 4985,
  "Account.Website": 49, "Account.Customer_Since__c": 3, "Account.Legacy_Code__c": 0, "Account.Review_Note__c": 0, "Account.Contract_Ref__c": 5000,
  "Account.IsPartner": 310, "Account.Is_VIP__c": 4, "Account.Do_Not_Call__c": 0, "Account.Legacy_Flag__c": 0, "Account.Interests__c": 87,
  "Case.IsClosed": 31000, "Case.Subject": 39000, "Case.Priority": 20000, "Case.Product_Area__c": 15, "Case.Resolution_Hours__c": 0,
};
/** Fields the demo org refuses to count although the description says they can be (the reason is then told for that field only). */
const REFUSED = new Set(["Case.Escalation_Contact__c"]);
/** Fields the demo org refuses to filter on, although the description says they can be (a field-only refusal in the one-by-one questions). */
const REFUSED_FILTER = new Set(["Case.Reviewed__c"]);

const hash = (t) => { let h = 7; for (const c of t) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };
function filledOf(obj, field, total) {
  const k = `${obj}.${field}`;
  if (k in FILLED) return FILLED[k];
  if (field === "Id" || field === "Name") return total;
  return Math.floor((total * (hash(k) % 101)) / 100);
}
const aliasCount = /COUNT\(([A-Za-z0-9_]+)\) (c\d+)/g;

/** The three kinds of COUNT query the page sends; null for anything else. */
async function countAnswer(q) {
  await wait(DEMO_DELAY.ms);
  const t = /^SELECT COUNT\(\) FROM ([A-Za-z0-9_]+)$/.exec(q);
  const f = /^SELECT ((?:COUNT\([A-Za-z0-9_]+\) c\d+(?:, )?)+) FROM ([A-Za-z0-9_]+)$/.exec(q);
  const one = /^SELECT COUNT\(\) FROM ([A-Za-z0-9_]+) WHERE ([A-Za-z0-9_]+) (= true|!= null)$/.exec(q);
  const obj = t ? t[1] : f ? f[2] : one ? one[1] : "";
  const s = SPECIAL[obj];
  if (s?.countTimesOut) return fail(500, "Your query request was running for too long. (demo)", "QUERY_TIMEOUT");
  const total = TOTALS[obj] ?? 200;
  if (t) return reply(200, { totalSize: total, done: true, records: [] });
  const fields = s ? (s.fields || []) : plainFields(obj);
  if (one) {
    const d = fields.find((x) => x.name === one[2]);
    if (!d) return fail(400, `\nSELECT COUNT() FROM ${obj} WHERE ${one[2]} ${one[3]}\n             ^\nERROR at Row:1:Column:14\nInvalid field: '${one[2]}'`, "INVALID_FIELD");
    if (!d.filterable || REFUSED_FILTER.has(`${obj}.${one[2]}`)) return fail(400, `\nSELECT COUNT() FROM ${obj} WHERE ${one[2]} ${one[3]}\n             ^\nERROR at Row:1:Column:14\nNo such column '${one[2]}' on entity '${obj}'.`, "INVALID_FIELD");
    return reply(200, { totalSize: filledOf(obj, one[2], total), done: true, records: [] });
  }
  const row = { attributes: { type: "AggregateResult" } };
  for (const m of f[1].matchAll(aliasCount)) {
    const d = fields.find((x) => x.name === m[1]);
    if (!d) return fail(400, `\nSELECT COUNT(${m[1]}) c FROM ${obj}\n             ^\nERROR at Row:1:Column:14\nInvalid field: '${m[1]}'`, "INVALID_FIELD");
    if (!d.aggregatable || REFUSED.has(`${obj}.${m[1]}`)) return fail(400, `\nSELECT COUNT(${m[1]}) c FROM ${obj}\n             ^\nERROR at Row:1:Column:14\nfield ${m[1]} does not support aggregate operator COUNT`, "MALFORMED_QUERY");
    row[m[2]] = filledOf(obj, m[1], total);
  }
  return reply(200, { totalSize: 1, done: true, records: [row] });
}

// ---------- the value counts (issue 273) ----------

/** Records per stored value for the picklists the demo fills by hand (a value missing here has none; the rest of the records have no value). */
const VALUE_DATA = {
  "Account.Industry": { Technology: 1180, Banking: 640, Healthcare: 510, Retail: 402, Education: 188, Energy: 97, Construction: 55, Telecom: 31 }, // Telecom is not an active value
};
/** A stored value that is no longer active: its label (what toLabel gives). */
const INACTIVE_LABELS = { "Account.Industry": { Telecom: "Telecommunications" } };
/** Multi-select counts: records holding each value (a record can hold several), records with no value, and records holding only values outside the known list. */
const MULTI_DATA = {
  "Account.Interests__c": { values: { Golf: 41, Sailing: 30, Opera: 22, Polo: 4 }, none: 4913, onlyOutside: 2, onlyInactive: 1 },
};
/** What the records of Account.Interests__c hold (87 records, each as Salesforce stores it): the counts above come out of these. Polo is inactive;
 *  Croquet was never in the list, and sits alone on two records and in a mixed record with Golf on two more. */
function interestRecords() {
  const rec = [];
  const add = (n, v) => { for (let i = 0; i < n; i++) rec.push(v); };
  add(1, "Polo"); add(2, "Croquet"); add(3, "Golf;Polo"); add(2, "Golf;Croquet"); add(9, "Sailing;Opera");
  add(36, "Golf"); add(21, "Sailing"); add(13, "Opera");
  return rec;
}
const STORED = { "Account.Interests__c": interestRecords };
export const DEMO_PAGE_SIZE = 10; // the demo gives this many records a page (a real org gives up to 2,000), so Stop can be tried part way
const STORED_KEYS = Object.keys(STORED);

/** The inactive values the fake Tooling API lists for a custom multi-select picklist. */
const INACTIVE_META = { "Account.Interests__c": [{ label: "Polo", valueName: "Polo" }] };

/** Every active value gets a share of 80% of the records (by a fixed weight), so a picklist the demo does not fill by hand still shows something. */
function shareOf(obj, field, values, total) {
  const w = values.map((v) => 1 + (hash(`${obj}.${field}.${v.value}`) % 5));
  const sum = w.reduce((a, b) => a + b, 0) || 1;
  const nonNull = Math.floor(total * 0.8);
  const counts = new Map(values.map((v, i) => [v.value, Math.floor((nonNull * w[i]) / sum)]));
  return counts;
}

/** One page of a record read, with the address of the next one in the form Salesforce uses (`/services/data/vNN.N/query/<locator>`); the locator holds the field and the offset. */
function page(all, key, from, ver) {
  const records = all.slice(from, from + DEMO_PAGE_SIZE);
  const end = from + DEMO_PAGE_SIZE;
  if (key < 0 || end >= all.length) return reply(200, { totalSize: all.length, done: true, records });
  return reply(200, { totalSize: all.length, done: false, nextRecordsUrl: `/services/data/v${ver}/query/01gDEMO${key}-${end}`, records });
}

/** The GROUP BY question, the multi-select questions and the Tooling questions; null for anything else. */
async function valueAnswer(q, tooling, ver = "66.0", from = null) {
  await wait(DEMO_DELAY.ms);
  const rd = /^SELECT ([A-Za-z0-9_]+) FROM ([A-Za-z0-9_]+) WHERE \1 != null$/.exec(q); // "Find values outside the list": the field on every record that has a value
  if (rd) {
    const s0 = SPECIAL[rd[2]];
    if (s0?.countTimesOut) return fail(500, "Your query request was running for too long. (demo)", "QUERY_TIMEOUT");
    const list = STORED[`${rd[2]}.${rd[1]}`];
    const all = list ? list().map((v) => ({ attributes: { type: rd[2] }, [rd[1]]: v })) : [];
    return page(all, STORED_KEYS.indexOf(`${rd[2]}.${rd[1]}`), from || 0, ver);
  }
  let m = /^SELECT ([A-Za-z0-9_]+) v, toLabel\(\1\) l, COUNT\(Id\) c FROM ([A-Za-z0-9_]+) GROUP BY \1$/.exec(q);
  const multi = /^SELECT COUNT\(\) FROM ([A-Za-z0-9_]+) WHERE ([A-Za-z0-9_]+) (INCLUDES \('((?:[^'\\]|\\.)*)'\)|= null|!= null((?: AND \2 EXCLUDES \('(?:[^'\\]|\\.)*'\))+))$/.exec(q);
  const obj = m ? m[2] : multi ? multi[1] : "";
  const s = SPECIAL[obj];
  if (s?.countTimesOut) return fail(500, "Your query request was running for too long. (demo)", "QUERY_TIMEOUT");
  const total = TOTALS[obj] ?? 200;
  const fields = s ? (s.fields || []) : plainFields(obj);
  if (m) {
    const d = fields.find((x) => x.name === m[1]);
    if (!d || d.type !== "picklist") return fail(400, `No such column '${m[1]}' on entity '${obj}'.`, "INVALID_FIELD");
    const key = `${obj}.${m[1]}`;
    const active = d.picklistValues.filter((v) => v.active);
    const counts = VALUE_DATA[key] ? new Map(Object.entries(VALUE_DATA[key])) : shareOf(obj, m[1], active, total);
    const records = [];
    let used = 0;
    for (const [value, n] of counts) {
      if (!n) continue;
      used += n;
      const lab = INACTIVE_LABELS[key]?.[value] || active.find((v) => v.value === value)?.label || value;
      records.push({ attributes: { type: "AggregateResult" }, v: value, l: lab, c: n });
    }
    if (total - used > 0) records.push({ attributes: { type: "AggregateResult" }, v: null, l: null, c: total - used });
    return reply(200, { totalSize: records.length, done: true, records });
  }
  if (multi) {
    const d = fields.find((x) => x.name === multi[2]);
    const data = MULTI_DATA[`${obj}.${multi[2]}`];
    if (!d || d.type !== "multipicklist") return fail(400, `No such column '${multi[2]}' on entity '${obj}'.`, "INVALID_FIELD");
    let n;
    if (multi[4] !== undefined) {
      const v = multi[4].replace(/\\(.)/g, "$1");
      n = data ? (data.values[v] ?? 0) : hash(`${obj}.${multi[2]}.${v}`) % 50;
    } else if (multi[3] === "= null") n = data ? data.none : total;
    else {
      const list = [...(multi[5] || "").matchAll(/EXCLUDES \('((?:[^'\\]|\\.)*)'\)/g)].map((x) => x[1].replace(/\\(.)/g, "$1"));
      n = data ? data.onlyOutside + (list.includes("Polo") ? 0 : data.onlyInactive) : 0;
    }
    return reply(200, { totalSize: n, done: true, records: [] });
  }
  return null;
}

/** The Tooling questions for the inactive values of a custom picklist. */
function toolingAnswer(q) {
  const f = /^SELECT Id, NamespacePrefix FROM CustomField WHERE DeveloperName = '([A-Za-z0-9_]+)' AND EntityDefinition\.QualifiedApiName = '([A-Za-z0-9_]+)'$/.exec(q);
  if (f) {
    const key = `${f[2]}.${f[1]}__c`;
    const records = INACTIVE_META[key] ? [{ Id: "00N000000000001AAA", NamespacePrefix: null }] : [];
    return reply(200, { totalSize: records.length, done: true, records });
  }
  const md = /^SELECT Metadata FROM CustomField WHERE Id = '(00N000000000001AAA)'$/.exec(q);
  if (md) {
    const value = [{ label: "Golf", valueName: "Golf", isActive: null }, { label: "Sailing", valueName: "Sailing", isActive: null }, { label: "Opera", valueName: "Opera", isActive: null }, ...INACTIVE_META["Account.Interests__c"].map((v) => ({ ...v, isActive: false }))];
    return reply(200, { totalSize: 1, done: true, records: [{ Metadata: { valueSet: { valueSetDefinition: { value } } } }] });
  }
  return fail(400, "The demo answers only the custom field questions.", "INVALID_QUERY");
}

/** A stand-in for fetch. `base` is where the page thinks the org is; any path under /services/data/ is understood. */
export function demoFetch(url) {
  const u = new URL(url, "https://demo.invalid");
  const p = u.pathname.replace(/^\/sf(?=\/services\/)/, "");
  if (p === "/services/data/") return Promise.resolve(reply(200, [{ version: "66.0" }, { version: "67.0" }, { version: "68.0" }]));
  const rest = p.replace(/^\/services\/data\/v[\d.]+/, "");
  const ver = (/^\/services\/data\/v([\d.]+)/.exec(p) || [])[1] || "66.0";
  const next = /^\/query\/01gDEMO(\d+)-(\d+)$/.exec(rest); // the next page of a record read
  if (next) {
    const [obj, fld] = String(STORED_KEYS[Number(next[1])] || "").split(".");
    if (!fld) return Promise.resolve(fail(404, "The query cursor is not valid. (demo)", "INVALID_QUERY_LOCATOR"));
    return valueAnswer(`SELECT ${fld} FROM ${obj} WHERE ${fld} != null`, false, ver, Number(next[2]));
  }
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
  if (rest === "/tooling/query/") {
    return Promise.resolve(toolingAnswer(decodeURIComponent(String(u.searchParams.get("q") || "").replace(/\+/g, " "))));
  }
  if (rest === "/query/") {
    const q = decodeURIComponent(String(u.searchParams.get("q") || "").replace(/\+/g, " "));
    if (/^SELECT .* (GROUP BY |INCLUDES |EXCLUDES )/.test(q) || /^SELECT [A-Za-z0-9_]+ FROM [A-Za-z0-9_]+ WHERE [A-Za-z0-9_]+ != null$/.test(q) || / WHERE [A-Za-z0-9_]+ = null$/.test(q)) return valueAnswer(q, false, ver).then((r) => r || fail(400, "The demo does not answer this question.", "INVALID_QUERY"));
    if (/^SELECT COUNT/.test(q)) return countAnswer(q);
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

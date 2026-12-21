// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Edit a related list": made-up data for the demo (?demo=1) and the tests. A fake org that answers the same requests the page sends (reads, the
// UI API related-list calls, allowed picklist values, and the one kind of save, in memory), so the real reader and the real shared panel run on it.
// Nothing here comes from a real org.

const mk = (prefix, n) => `${prefix}${String(n).padStart(9, "0")}DEMOAA`; // an 18 character Id
export const IDS = { account: mk("001", 1), big: mk("001", 2), noContacts: mk("001", 3), user: mk("005", 1), notFound: mk("001", 404), expired: mk("001", 401), unknownPrefix: mk("zzz", 1) };
const U1 = mk("005", 1), U2 = mk("005", 2), RT_BUS = mk("012", 1), RT_PARTNER = mk("012", 2), RT_ACCT = mk("012", 3), QUEUE = mk("00G", 1);
export const CONTACT = (n) => mk("003", n);
const OPP = (n) => mk("006", n), CASE = (n) => mk("500", n);
export const LOCKED_CONTACT = CONTACT(4), NO_EDIT_CONTACT = CONTACT(5), BEHIND_CONTACT = CONTACT(3);

const F = (name, label, type, o = {}) => ({ name, label, type, updateable: true, nillable: true, referenceTo: [], picklistValues: [], ...o });
const PL = (...pairs) => pairs.map(([value, label]) => ({ value, label: label || value, active: true }));
const ID = F("Id", "Record ID", "id", { updateable: false });
const STAMP = F("SystemModstamp", "System Modstamp", "datetime", { updateable: false });
const OWNER = F("OwnerId", "Owner ID", "reference", { referenceTo: ["User"], relationshipName: "Owner" });

// State and Country picklists, as an org with them turned on has them. Position 0 = US, 1 = CA, 2 = AU; a state's validFor is a base64 bit list.
// "WA" is a state in two of the countries, as in a real org.
const COUNTRIES = PL(["US", "United States"], ["CA", "Canada"], ["AU", "Australia"]);
const STATES = [["TX", "Texas", "gA=="], ["CO", "Colorado", "gA=="], ["WA", "Washington", "gA=="], ["ON", "Ontario", "QA=="], ["NSW", "New South Wales", "IA=="], ["WA", "Western Australia", "IA=="]].map(([value, label, validFor]) => ({ value, label, validFor, active: true }));
const PART_FIELDS = [["Street", "Street", "textarea", 255], ["City", "City", "string", 40], ["PostalCode", "Zip/Postal Code", "string", 20], ["State", "State/Province", "string", 80], ["Country", "Country", "string", 80], ["StateCode", "State/Province Code", "picklist", 10], ["CountryCode", "Country Code", "picklist", 10], ["Latitude", "Latitude", "double", 0], ["Longitude", "Longitude", "double", 0]];
const address = (p) => [F(`${p}Address`, `${p} Address`, "address", { updateable: false }), ...PART_FIELDS.map(([name, label, type, length]) => F(`${p}${name}`, `${p} ${label}`, type, { length, compoundFieldName: `${p}Address`,
  ...(name === "StateCode" ? { controllerName: `${p}CountryCode`, picklistValues: STATES } : name === "CountryCode" ? { picklistValues: COUNTRIES } : {}) }))];
// Fields that are on the account and on the contact under the same API name (some can be copied, some not).
const SHARED = (o = {}) => [F("Phone", o.phone || "Phone", "phone", { length: 40 }), F("Fax", "Fax", "phone", { length: 40 }), F("Description", "Description", "textarea", { length: 32000 }),
  F("Tier__c", "Tier", "picklist", { picklistValues: PL(["Gold"], ["Silver"], ["Bronze"]) }), F("Region_Code__c", "Region Code", "string", { length: 20, updateable: o.region !== false }), F("Nickname__c", "Nickname", "string", { length: o.nickname || 80 })];

const DESCRIBE = {
  Account: [ID, F("Name", "Account Name", "string", { nameField: true, nillable: false, length: 255 }), F("RecordTypeId", "Record Type ID", "reference", { referenceTo: ["RecordType"], relationshipName: "RecordType" }), OWNER,
    ...SHARED(), F("Level__c", "Level", "string", { length: 40 }), ...address("Billing"), ...address("Shipping"), STAMP],
  Contact: [ID, F("Name", "Full Name", "string", { nameField: true, updateable: false, compoundFieldName: "Name" }), F("FirstName", "First Name", "string", { compoundFieldName: "Name", length: 40 }), F("LastName", "Last Name", "string", { compoundFieldName: "Name", nillable: false, length: 80 }),
    F("Title", "Title", "string", { length: 128 }), F("Email", "Email", "email", { length: 80 }), F("Department", "Department", "string", { length: 80 }),
    ...SHARED({ phone: "Business Phone", region: false, nickname: 10 }), ...address("Mailing"), ...address("Other"),
    F("AccountId", "Account ID", "reference", { referenceTo: ["Account"], relationshipName: "Account" }), F("ReportsToId", "Reports To ID", "reference", { referenceTo: ["Contact"], relationshipName: "ReportsTo" }),
    F("RecordTypeId", "Record Type ID", "reference", { referenceTo: ["RecordType"], relationshipName: "RecordType" }), OWNER,
    F("Level__c", "Level", "picklist", { picklistValues: PL(["Gold"], ["Silver"], ["Bronze"]) }),
    F("Channel__c", "Preferred Channel", "picklist", { picklistValues: PL(["Email"], ["Phone"], ["Post"]) }),
    // depends on Channel (position 0 = Email, 1 = Phone, 2 = Post): validFor is a base64 bit list, as in a real describe
    F("Channel_Detail__c", "Channel Detail", "picklist", { controllerName: "Channel__c", picklistValues: [["Work email", "gA=="], ["Home email", "gA=="], ["Mobile", "QA=="], ["Desk", "QA=="], ["Letter", "IA=="]].map(([value, validFor]) => ({ value, label: value, active: true, validFor })) }),
    F("Last_Contacted__c", "Last Contacted", "datetime"), F("Birthdate", "Birthdate", "date"), F("Employee_No__c", "Employee Number", "string", { updateable: false }),
    F("Age_Text__c", "Age Text", "string", { calculated: true, calculatedFormula: "TEXT(1)", updateable: false }), STAMP],
  Opportunity: [ID, F("Name", "Name", "string", { nameField: true, nillable: false }), F("StageName", "Stage", "picklist", { nillable: false, picklistValues: PL(["Prospecting"], ["Negotiation"], ["Closed Won"], ["Closed Lost"]) }),
    F("Amount", "Amount", "currency", { precision: 18, scale: 2 }), F("CloseDate", "Close Date", "date", { nillable: false }), F("AccountId", "Account ID", "reference", { referenceTo: ["Account"], relationshipName: "Account" }), STAMP],
  Case: [ID, F("CaseNumber", "Case Number", "string", { nameField: true, autoNumber: true, updateable: false }), F("ContactId", "Contact ID", "reference", { referenceTo: ["Contact"], relationshipName: "Contact" }),
    F("Subject", "Subject", "string", { length: 255 }), F("Priority", "Priority", "picklist", { picklistValues: PL(["High"], ["Medium"], ["Low"]) }), F("CreatedDate", "Created Date", "datetime", { updateable: false }),
    F("Status", "Status", "picklist", { picklistValues: PL(["New"], ["Working"], ["Closed"]) }), OWNER, F("AccountId", "Account ID", "reference", { referenceTo: ["Account"], relationshipName: "Account" }), STAMP],
  User: [ID, F("Name", "Full Name", "string", { nameField: true }), F("IsActive", "Active", "boolean")], RecordType: [ID, F("Name", "Record Type Name", "string", { nameField: true })],
  Group: [ID, F("Name", "Name", "string", { nameField: true })],
};
export const OBJECTS = [
  { name: "Account", label: "Account", keyPrefix: "001" }, { name: "Contact", label: "Contact", keyPrefix: "003" }, { name: "Opportunity", label: "Opportunity", keyPrefix: "006" },
  { name: "Case", label: "Case", keyPrefix: "500" }, { name: "User", label: "User", keyPrefix: "005" }, { name: "RecordType", label: "Record Type", keyPrefix: "012" },
  { name: "Group", label: "Group", keyPrefix: "00G" },
];

// ---------- the records ----------
const STAMP_AT = "2026-12-01T09:00:00.000+0000";
const NAMES = { [U1]: ["User", "Sam Sample"], [U2]: ["User", "Alex Admin"], [RT_BUS]: ["RecordType", "Business Contact"], [RT_PARTNER]: ["RecordType", "Partner Contact"], [RT_ACCT]: ["RecordType", "Enterprise"], [QUEUE]: ["Group", "Support queue"] };
/** An address as a record holds it: with State and Country picklists, the text beside each code is the code's own name. */
const at = (p, Street, City, PostalCode, CountryCode, StateCode = null, o = {}) => Object.fromEntries(Object.entries({ Street, City, PostalCode, CountryCode, StateCode,
  Country: COUNTRIES.find((c) => c.value === CountryCode)?.label || null, State: stateName(CountryCode, StateCode), ...o }).map(([k, v]) => [`${p}${k}`, v]));
const stateName = (country, state) => STATES.find((x) => x.value === state && x.validFor === ["gA==", "QA==", "IA=="][COUNTRIES.findIndex((c) => c.value === country)])?.label || null;
const BILLING = ["1 Harbor Way\nSuite 400", "Austin", "73301", "US", "TX"];
const ACCOUNTS = {
  [IDS.account]: { Id: IDS.account, Name: "Example Trading Co", RecordTypeId: RT_ACCT, OwnerId: U2, Phone: "+1 555 0100", Fax: null, Description: "Key account.\nRenewal due in March.", Tier__c: "Gold", Region_Code__c: "EMEA", Nickname__c: "Example Trading of Austin", Level__c: "Enterprise",
    ...at("Billing", ...BILLING), ...at("Shipping", "20 Dock Road", "Sydney", "2000", "AU") },
  [IDS.big]: { Id: IDS.big, Name: "Big Accounts Ltd", RecordTypeId: null, OwnerId: QUEUE, Phone: "+1 555 0900",
    ...at("Shipping", "9 Yard Lane", "Leeds", "LS1 4AA", null, null, { State: "Yorks", Country: "United Kingdom" }) },
  [IDS.noContacts]: { Id: IDS.noContacts, Name: "Quiet Co", RecordTypeId: null, OwnerId: U2 },
};
for (const a of Object.values(ACCOUNTS)) NAMES[a.Id] = ["Account", a.Name];
const person = (n, first, last, o = {}) => ({ Id: CONTACT(n), Name: `${first} ${last}`.trim(), FirstName: first, LastName: last, Title: null, Email: null, Phone: null, Department: null, AccountId: IDS.account, ReportsToId: null, RecordTypeId: RT_BUS, OwnerId: U1,
  Level__c: null, Channel__c: null, Channel_Detail__c: null, Last_Contacted__c: null, Birthdate: null, Employee_No__c: `E-${100 + n}`, Age_Text__c: "1", SystemModstamp: STAMP_AT, ...o });
const CONTACTS = [
  person(1, "Maria", "Example", { ...at("Mailing", "1 Harbor Way\r\nSuite 400", "Austin", "73301", "US", "TX"), Tier__c: "Gold", Description: "Key account.\r\nRenewal due in March.", Title: "Buyer", Email: "maria@example.com", Phone: "+1 555 0101", Level__c: "Gold", Channel__c: "Email", Channel_Detail__c: "Work email", Last_Contacted__c: "2026-11-20T14:30:00.000+0000", Birthdate: "1990-12-31" }),
  person(2, "Sam", "Sample", { ...at("Mailing", "5 Oak Ave", "Denver", "80014", "US", "CO"), Fax: "+1 555 0900", OwnerId: U2, RecordTypeId: RT_PARTNER, Title: "Reseller", Email: "sam@example.com", Phone: "+1 555 0102", Level__c: "Silver", Channel__c: "Phone", Channel_Detail__c: "Mobile", Last_Contacted__c: "2026-10-02T09:00:00.000+0000" }),
  person(3, "Pat", "Placeholder", { Tier__c: "Silver", Title: "Analyst", Email: "pat@example.com", Phone: "+1 555 0103", Level__c: "Bronze", Channel__c: "Post", Channel_Detail__c: "Letter" }),
  person(4, "Lee", "Locked", { ...at("Mailing", "77 Elm St", "Dallas", "75201", "US", "TX"), Title: "Auditor", Email: "lee@example.com", Phone: "+1 555 0104", Level__c: "Gold", Channel__c: "Email", Channel_Detail__c: "Home email" }),
  person(5, "Rhea", "Readonly", { RecordTypeId: RT_PARTNER, Title: "Observer", Email: "rhea@example.com", Phone: "+1 555 0105", Level__c: "Bronze" }),
  person(6, "Kim", "Kowalski", { ...at("Mailing", "8 Pine Rd", "Houston", null, "US", null, { State: "Tex." }), Email: "kim@example.com" }), // a state typed as text, with no code
  person(7, "Omar", "Oak", { ...at("Mailing", null, "Austin", null, "US"), Title: "Buyer", Email: "omar@example.com", Phone: "+1 555 0107", Level__c: "Silver", ReportsToId: CONTACT(1) }),
  person(8, "Nia", "North", { ...at("Mailing", "3 Swan St", "Perth", "6000", "AU", "WA"), RecordTypeId: RT_PARTNER, Title: "Agent", Email: "nia@example.com", Level__c: "Silver", Channel__c: "Phone", Channel_Detail__c: "Desk" }),
  person(9, "Zed", "Zimmer", { OwnerId: U2, Title: "Manager", Email: "zed@example.com", Phone: "+1 555 0109", Level__c: "Gold" }),
];
for (let i = 0; i < 230; i++) CONTACTS.push(person(100 + i, `Contact ${String(i + 1).padStart(3, "0")}`, `Big${String(i + 1).padStart(3, "0")}`, { AccountId: IDS.big, Title: i % 3 ? "Clerk" : null, Email: `big${i + 1}@example.com`, Level__c: i % 2 ? "Silver" : "Gold" }));
for (const c of CONTACTS) NAMES[c.Id] = ["Contact", c.Name];
const OPPS = [["Renewal 2027", "Negotiation", 12000, "2027-01-15"], ["Training pack", "Prospecting", 3500.5, "2027-03-01"], ["Support upgrade", "Closed Won", 8000, "2026-11-30"], ["Pilot", "Closed Lost", 1000, "2026-09-12"], ["Expansion", "Prospecting", null, "2027-06-30"]]
  .map(([Name, StageName, Amount, CloseDate], i) => ({ Id: OPP(i + 1), Name, StageName, Amount, CloseDate, AccountId: IDS.account, SystemModstamp: STAMP_AT }));
const CASES = [["00001027", CONTACT(1), "Printer will not start", "High", "2026-12-02T10:00:00.000+0000", "New"], ["00001028", CONTACT(2), "Invoice question", "Medium", "2026-12-04T08:15:00.000+0000", "Working"], ["00001029", null, "Password reset", "Low", "2026-11-28T16:40:00.000+0000", "Closed"]]
  .map(([CaseNumber, ContactId, Subject, Priority, CreatedDate, Status], i) => ({ Id: CASE(i + 1), CaseNumber, ContactId, Subject, Priority, CreatedDate, Status, OwnerId: i % 2 ? U2 : U1, AccountId: IDS.account, SystemModstamp: STAMP_AT }));
const TABLE = { Contact: CONTACTS, Opportunity: OPPS, Case: CASES, Account: Object.values(ACCOUNTS) };
for (const o of ["User", "RecordType", "Group"]) TABLE[o] = Object.entries(NAMES).filter(([, v]) => v[0] === o).map(([Id, v]) => ({ Id, Name: v[1], ...(o === "User" ? { IsActive: true } : {}) })); // the records that lookups point to
const BEHIND = { Title: "Changed by a colleague", Phone: "+1 555 9999", Department: "Moved to Sales", SystemModstamp: "2026-12-10T10:00:00.000+0000" }; // what someone else saved on BEHIND_CONTACT after the page read it (seen from the first check before a preview; Phone and Department are fields the person did not edit)

// ---------- the lists ----------
const col = (fieldApiName, label, dataType = "string", lookupId = null) => ({ fieldApiName, label, dataType, lookupId });
const LISTS = {
  Contacts: { entity: "Contacts", object: "Contact", field: "AccountId", label: "Contacts", columns: [col("Name", "Name"), col("Title", "Title"), col("Email", "Email", "email"), col("Phone", "Phone", "phone"), col("Level__c", "Level", "picklist"), col("Channel__c", "Preferred Channel", "picklist"), col("Channel_Detail__c", "Channel Detail", "picklist"), col("Last_Contacted__c", "Last Contacted", "datetime"), col("Employee_No__c", "Employee Number")], order: [{ fieldApiName: "LastName", isAscending: true }] },
  Opportunities: { entity: "Opportunities", object: "Opportunity", field: "AccountId", label: "Opportunities", columns: [col("Name", "Name"), col("StageName", "Stage", "picklist"), col("Amount", "Amount", "currency"), col("CloseDate", "Close Date", "date")], order: [{ fieldApiName: "CloseDate", isAscending: false }] },
  Cases: { entity: "Cases", object: "Case", field: "AccountId", label: "Cases", columns: [col("CaseNumber", "Case Number"), col("Contact.Name", "Contact Name", "string", "Contact.Id"), col("Subject", "Subject"), col("Priority", "Priority", "picklist"), col("CreatedDate", "Date/Time Opened", "datetime"), col("Status", "Status", "picklist"), col("Owner.Name", "Case Owner", "string", "Owner.Id")], order: [{ fieldApiName: "CreatedDate", isAscending: false }] },
};
// What the UI API lists for an account. Labels come back HTML-escaped ("Notes &amp; Attachments").
const LIST_ENTRIES = [
  { relatedListId: "Contacts", label: "Contacts", objectApiName: "Contact", fieldApiName: "AccountId", entityLabel: "Contact" },
  { relatedListId: "Opportunities", label: "Opportunities", objectApiName: "Opportunity", fieldApiName: "AccountId", entityLabel: "Opportunity" },
  { relatedListId: "Cases", label: "Cases", objectApiName: "Case", fieldApiName: "AccountId", entityLabel: "Case" },
  { relatedListId: "OpenActivities", label: "Open Activities", objectApiName: "OpenActivity", fieldApiName: "WhatId", entityLabel: "Open Activity" },
  { relatedListId: "ActivityHistories", label: "Activity History", objectApiName: "ActivityHistory", fieldApiName: "WhatId", entityLabel: "Activity History" },
  { relatedListId: "CombinedAttachments", label: "Notes &amp; Attachments", objectApiName: "CombinedAttachment", fieldApiName: "ParentId", entityLabel: "Note &amp; Attachment" },
  { relatedListId: "AccountPartnersFrom", label: "Partners", objectApiNames: ["AccountPartner"], fieldApiName: "AccountFromId", entityLabel: "Partner" },
  { relatedListId: "Site_Visits", label: "Site Visits", objectApiName: "Site_Visit__c", entityLabel: "Site Visit" },
];

/** What to try in the demo: [parent Id, list, what it shows]. */
export const DEMO_HINTS = [
  [IDS.account, "Contacts", "Nine contacts: change a Title or a Phone, a picklist that depends on the record type (Level), a picklist that depends on another (Channel Detail), a date and time, and press Undo. The name and the Employee Number cannot be changed here: hover over them or tab to them to see why."],
  [IDS.account, "Contacts", "Review and save the whole list: Lee Locked is refused (the record is locked), a Phone that starts with BAD is refused by a validation rule and shown on its cell, Rhea Readonly cannot be edited by you, and Pat Placeholder was changed by someone else after this page read it, so Pat is left out of the preview and the row says which values differ (edit only Pat's Email, for example: the Title and Phone that changed behind the page are named). Press Review and save again and Pat is included."],
  [IDS.account, "Opportunities", "Opportunities: Stage is a picklist, Amount a number, Close Date a date."],
  [IDS.account, "Cases", "Cases: the contact and owner names are other records' fields, so they are read only; add the column Contact ID to change which contact a case points to."],
  [IDS.account, "Contacts", "Copy from the parent (changes must be on): tick Maria Example, Sam Sample and Zed Zimmer, press Copy from the Account and choose Billing address \u2192 Mailing address: one already matches, one is replaced, one is filled. Also try Owner, Phone, Fax (empty on the account, so it empties) and Tier (a Partner contact cannot be Gold)."],
  [IDS.big, "Contacts", "An account with 230 contacts: only 200 are read and shown, and the page says \"Showing 200 of 230\". It is owned by a queue and has a state written as text, so Copy from the parent does not offer the owner or the address, and says why."],
  [IDS.account, "CombinedAttachments", "A list Salesforce will not describe: it is shown in the list as one that cannot be edited here."],
  [IDS.noContacts, "Contacts", "An account with no contacts."],
];

// ---------- the org's answers ----------
const reply = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
const fail = (status, message, errorCode) => reply(status, [{ message, errorCode }]);
const key15 = (id) => String(id).slice(0, 15);
const RECORD_TYPE_VALUES = { [RT_PARTNER]: { Level__c: ["Silver", "Bronze"], Tier__c: ["Silver", "Bronze"] } }; // Partner contacts have no Gold

/** The org's own answer to a save: locked records, a validation rule on Phone and Email, automation that tidies a phone number. Returns {errors} or {values}. */
function demoSave(id, values) {
  if (id === LOCKED_CONTACT) return { errors: [{ statusCode: "ENTITY_IS_LOCKED", message: "entity is locked", fields: [] }] };
  const errors = [];
  if (typeof values.Phone === "string" && values.Phone.startsWith("BAD")) errors.push({ statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "Phone must be a real number, such as +1 555 0100.", fields: ["Phone"] });
  if (typeof values.Email === "string" && /@blocked\.test$/.test(values.Email)) errors.push({ statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "Email addresses at blocked.test are not allowed.", fields: ["Email"] });
  if (values.LastName === null) errors.push({ statusCode: "REQUIRED_FIELD_MISSING", message: "Required fields are missing: [LastName]", fields: ["LastName"] });
  if (errors.length) return { errors };
  const out = { ...values };
  if (typeof out.Phone === "string") out.Phone = out.Phone.replace(/\s+/g, "-"); // automation: the saved number can differ from what was typed
  return { values: out };
}

/** What Salesforce does with State and Country picklists on a save: a new country code with no state code empties the state, and the text
 *  beside a code becomes the code's own name. */
function withAddressNames(before, values) {
  const out = { ...values };
  for (const p of ["Mailing", "Other", "Billing", "Shipping"]) {
    const sc = `${p}StateCode`, cc = `${p}CountryCode`;
    if (!(sc in values) && !(cc in values)) continue;
    if (cc in values && !(sc in values) && values[cc] !== before[cc]) out[sc] = null;
    const country = cc in values ? values[cc] : before[cc], state = sc in out ? out[sc] : before[sc];
    if (cc in values) out[`${p}Country`] = COUNTRIES.find((c) => c.value === country)?.label || null;
    if (sc in out) out[`${p}State`] = stateName(country, state);
  }
  return out;
}

/** A made-up org, fresh for each call (no saves yet). Nothing leaves the browser. `statePicklists: false`: an org without State and Country
 *  picklists (no code fields; the address parts are text only). */
export function makeDemoFetch({ statePicklists = true } = {}) {
  const edits = new Map(); // key15(Id) -> values saved in this demo
  let clock = 0, behindApplied = false, saved = false;
  const q0 = () => new URLSearchParams(globalThis.location?.search || "");
  const slowSave = Number(q0().get("slowsave")) || 0; // ?slowsave=2500: the save answers late, so a save can be seen running
  const lostReads = q0().has("lostreads"); // ?lostreads=1: after the first save every read fails
  const codes = statePicklists && !q0().has("nostatecodes"); // ?nostatecodes=1: an org without State and Country picklists
  const described = (obj) => (codes ? DESCRIBE[obj] : DESCRIBE[obj]?.filter((f) => !/(State|Country)Code$/.test(f.name)));
  const find = (obj, id) => { const r = (TABLE[obj] || []).find((x) => key15(x.Id) === key15(id)); return r ? { ...r, ...(edits.get(key15(id)) || {}), ...(behindApplied && key15(id) === key15(BEHIND_CONTACT) ? BEHIND : {}) } : null; };
  const objOf = (id) => OBJECTS.find((o) => o.keyPrefix === String(id).slice(0, 3))?.name;
  const nameOf = (id) => { const o = objOf(id); const r = o && find(o, id); return r ? r[DESCRIBE[o].find((f) => f.nameField)?.name] : NAMES[id]?.[1] ?? null; };
  const valueAt = (obj, row, c) => {
    if (!c.includes(".")) return row[c];
    const [rel, f] = c.split(".");
    const field = DESCRIBE[obj].find((x) => x.relationshipName === rel);
    const id = field && row[field.name];
    return id ? { __rel: rel, value: f === "Name" ? nameOf(id) : null } : null;
  };

  return async function demoFetch(url, init) {
    if (lostReads && saved && !init?.body) throw new TypeError("Failed to fetch");
    const u = new URL(url, "https://demo.invalid");
    const p = u.pathname.replace(/^\/sf(?=\/services\/)/, "").replace(/^\/services\/data\/v[\d.]+/, "");
    if (init?.body) { // the one save: composite/sobjects
      if (p !== "/composite/sobjects") return fail(405, "The demo does not take that request.", "METHOD_NOT_ALLOWED");
      const body = JSON.parse(init.body);
      if (slowSave) await new Promise((r) => setTimeout(r, slowSave));
      return reply(200, body.records.map((r) => {
        const { attributes, id, ...values } = r, obj = attributes?.type, hit = id && DESCRIBE[obj] ? find(obj, id) : null;
        if (!hit) return { id: id || null, success: false, errors: [{ statusCode: "ENTITY_IS_DELETED", message: "entity is deleted", fields: [] }] };
        const bad = Object.keys(values).find((k) => !described(obj).some((f) => f.name === k && f.updateable));
        if (bad) return { id, success: false, errors: [{ statusCode: "INVALID_FIELD_FOR_INSERT_UPDATE", message: `Unable to create/update fields: ${bad}. Please check the security settings of this field and verify that it is read/write for your profile.`, fields: [bad] }] };
        const done = demoSave(id, values);
        if (done.errors) return { id, success: false, errors: done.errors };
        edits.set(key15(id), { ...(edits.get(key15(id)) || {}), ...(codes ? withAddressNames(hit, done.values) : done.values), SystemModstamp: new Date(Date.UTC(2026, 11, 10, 12, 0, ++clock)).toISOString().replace("Z", "+0000") });
        saved = true;
        return { id, success: true, errors: [] };
      }));
    }
    if (u.pathname === "/services/data/") return reply(200, [{ version: "66.0" }, { version: "67.0" }]);
    if (p === "/sobjects/") return reply(200, { sobjects: OBJECTS });
    let m = /^\/sobjects\/([^/]+)\/describe\/$/.exec(p);
    if (m) {
      const o = OBJECTS.find((x) => x.name === m[1]);
      return DESCRIBE[m[1]] ? reply(200, { name: m[1], label: o?.label, keyPrefix: o?.keyPrefix, custom: false, customSetting: false, layoutable: true, queryable: true, updateable: !["User", "RecordType"].includes(m[1]), createable: true, fields: described(m[1]) }) : fail(403, "You do not have access to this object.", "INSUFFICIENT_ACCESS");
    }
    m = /^\/ui-api\/related-list-info\/(\w+)$/.exec(p);
    if (m) return m[1] === "Account" ? reply(200, { relatedLists: LIST_ENTRIES }) : fail(400, "The related lists are not available for this object.", "INVALID_TYPE");
    m = /^\/ui-api\/related-list-info\/(\w+)\/(\w+)$/.exec(p);
    if (m) {
      const l = LISTS[m[2]];
      if (m[1] !== "Account" || !l) return fail(400, "The related lists UI API does not currently support this entity", "INVALID_TYPE");
      return reply(200, { relatedListId: m[2], fieldApiName: l.field, objectApiNames: [l.object], entityLabel: l.entity, displayColumns: l.columns, orderedByInfo: l.order, label: l.label });
    }
    m = /^\/ui-api\/object-info\/(\w+)\/picklist-values\/(\w+)\/(\w+)$/.exec(p);
    if (m) {
      const f = DESCRIBE[m[1]]?.find((x) => x.name === m[3]);
      if (!f || f.type !== "picklist") return fail(404, "The requested resource does not exist", "NOT_FOUND");
      const only = RECORD_TYPE_VALUES[m[2]]?.[m[3]];
      const ctl = f.controllerName ? DESCRIBE[m[1]].find((x) => x.name === f.controllerName) : null;
      const fits = (v) => (v.validFor ? [0, 1, 2, 3, 4, 5, 6, 7].filter((i) => (atob(v.validFor).charCodeAt(0) & (0x80 >> i)) !== 0) : []);
      return reply(200, { controllerValues: ctl ? Object.fromEntries(ctl.picklistValues.map((v, i) => [v.value, i])) : {}, defaultValue: null, url: p,
        values: f.picklistValues.filter((v) => !only || only.includes(v.value)).map((v) => ({ attributes: { closed: false }, label: v.label, validFor: fits(v), value: v.value })) });
    }
    if (p === "/chatter/users/me") return reply(200, { id: U1, username: "demo@example.test" });
    if (p === "/query/") {
      const q = u.searchParams.get("q") || "";
      if (/FROM Organization/.test(q)) return reply(200, { done: true, totalSize: 1, records: [{ Id: "00D000000000000AAA", Name: "Demo Org", IsSandbox: true, OrganizationType: "Developer Edition", TrialExpirationDate: null }] });
      if (/FROM UserRecordAccess/.test(q)) { const ids = [...q.matchAll(/'([A-Za-z0-9]+)'/g)].map((x) => x[1]).slice(1); return reply(200, { done: true, totalSize: ids.length, records: ids.map((id) => ({ RecordId: id, HasEditAccess: id !== NO_EDIT_CONTACT })) }); }
      if (/^SELECT Id FROM QueueSobject WHERE /.test(q)) return reply(200, { done: true, totalSize: 0, records: [] }); // the made-up queue owns cases only
      m = /^SELECT COUNT\(\) FROM (\w+) WHERE (\w+) = '([A-Za-z0-9]+)'$/.exec(q);
      if (m) return reply(200, { done: true, totalSize: (TABLE[m[1]] || []).filter((r) => key15(r[m[2]] || "") === key15(m[3])).length, records: [] });
      // The rows of a list: one query with the list's own order and LIMIT 201.
      m = /^SELECT ([\w.]+(?:, [\w.]+)*) FROM (\w+) WHERE (\w+) = '([A-Za-z0-9]+)' ORDER BY (.+) LIMIT (\d+)$/.exec(q);
      if (m) {
        const [, select, obj, wf, pid, order, limit] = m, names = select.split(", ");
        if (!DESCRIBE[obj]) return fail(400, `sObject type '${obj}' is not supported.`, "INVALID_TYPE");
        const bad = names.find((n) => (n.includes(".") ? !described(obj).some((f) => f.relationshipName === n.split(".")[0]) : !described(obj).some((f) => f.name === n)));
        if (bad) return fail(400, `No such column '${bad}' on entity '${obj}'.`, "INVALID_FIELD");
        const parts = order.split(", ").map((x) => x.split(" "));
        const rows = (TABLE[obj] || []).map((r) => find(obj, r.Id)).filter((r) => key15(r[wf] || "") === key15(pid));
        rows.sort((a, b) => { for (const [f, dir] of parts) { const x = a[f] ?? "", y = b[f] ?? ""; if (x !== y) return (x < y ? -1 : 1) * (dir === "DESC" ? -1 : 1); } return 0; });
        const out = rows.slice(0, Number(limit)).map((r) => {
          const rec = { attributes: { type: obj } };
          for (const n of names) {
            const v = valueAt(obj, r, n);
            if (n.includes(".")) { const [rel, f] = n.split("."); rec[rel] = v ? { attributes: { type: "Rel" }, [f]: v.value } : null; } else rec[n] = v === undefined ? null : v;
          }
          return rec;
        });
        return reply(200, { done: true, totalSize: rows.length, records: out });
      }
      // The parent record, the records a preview reads, names and a pasted Id: SELECT <fields> FROM <Object> WHERE Id = '..' LIMIT 1 or WHERE Id IN (..)
      m = /^SELECT (\w+(?:, \w+)*) FROM (\w+) WHERE Id (?:= '([A-Za-z0-9]+)' LIMIT 1|IN \((.*)\))$/.exec(q);
      if (m) {
        const [, select, obj, one, many] = m, names = select.split(", ");
        if (!DESCRIBE[obj]) return fail(403, "You do not have access to this object.", "INSUFFICIENT_ACCESS");
        const unknown = names.find((n) => !described(obj).some((f) => f.name === n));
        if (unknown) return fail(400, `No such column '${unknown}' on entity '${obj}'.`, "INVALID_FIELD");
        if (one === IDS.expired) return fail(401, "Session expired or invalid", "INVALID_SESSION_ID");
        const ids = one ? [one] : [...many.matchAll(/'([A-Za-z0-9]+)'/g)].map((x) => x[1]);
        if (many && obj === "Contact" && ids.some((id) => key15(id) === key15(BEHIND_CONTACT))) behindApplied = true; // someone else changed this one before the preview read it
        const records = ids.flatMap((id) => { const r = find(obj, id); return r ? [Object.fromEntries([["attributes", { type: obj }], ...names.map((n) => [n, r[n] ?? null])])] : []; });
        return reply(200, { done: true, totalSize: records.length, records });
      }
    }
    return fail(404, `The demo does not answer ${p}`, "NOT_FOUND");
  };
}

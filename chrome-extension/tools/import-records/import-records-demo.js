// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Import or update records: the made-up org behind `?demo=1` (it takes updates and new records) (add `&changes=1` to turn the changes switch on in the dev server, `&prod=1` to make the
// org a production org, `&fast=1` for no wait on a save, `&slow=1500` to make every read take that many milliseconds longer, `&slowsave=2500` to make the save
// take that many milliseconds instead of the usual 1800: for trying what happens when something is changed during a check, a preview or a save). A fake REST client in memory that answers the requests the page and shared/org-write.js make
// (object list, describe, queries, who is signed in, the save of up to 200 records). All data is invented; nothing leaves the page.
// Ids are written the way Salesforce writes them (15 characters and the 3 character ending), so the page's check of the ending passes on them.
import { SfApi } from "../../shared/sfconn.js";

export const DEMO_ORG = { name: "Example Sandbox Org", prodName: "Example Production Co", host: "demo.invalid" };

const pad = (n, w = 12) => String(n).padStart(w, "0");
export const demoId = (prefix, n) => `${prefix}${pad(n)}AAA`; // digits only, so the 3 character ending is always AAA
export const ACCOUNTS = 2100;
const CONTACTS = 40, OPPS = 40;
export const SPECIAL = { locked: demoId("001", 1), validation: demoId("001", 2), changesLater: demoId("001", 3), noEdit: demoId("001", 4), missing: demoId("001", 9404), contact: demoId("003", 1) };

const F = (name, label, type, extra = {}) => ({ name, label, type, updateable: true, createable: extra.updateable !== false, nillable: true, queryable: true, nameField: false, length: 0, precision: 0, scale: 0, digits: 0, referenceTo: [], picklistValues: [], calculated: false, autoNumber: false, ...extra });
const PL = (...rows) => rows.map(([value, label, active = true]) => ({ value, label, active }));
const STAMPS = [F("CreatedDate", "Created Date", "datetime", { updateable: false }), F("LastModifiedDate", "Last Modified Date", "datetime", { updateable: false }), F("SystemModstamp", "System Modstamp", "datetime", { updateable: false })];
const ID = (label) => F("Id", label, "id", { updateable: false, nillable: false });

const DESCRIBES = {
  Account: {
    name: "Account", label: "Account", keyPrefix: "001", custom: false, customSetting: false, layoutable: true, queryable: true, updateable: true, createable: true,
    fields: [ID("Account ID"), F("Name", "Account Name", "string", { nameField: true, nillable: false, length: 40 }), F("Phone", "Account Phone", "phone", { length: 40 }),
      F("Industry", "Industry", "picklist", { picklistValues: PL(["Technology", "Technology"], ["Finance", "Finance"], ["Retail", "Retail"]) }),
      F("Rating", "Account Rating", "picklist", { picklistValues: PL(["H", "Hot"], ["W", "Warm"], ["C", "Cold"], ["X", "Old rating", false]) }),
      F("Services__c", "Services", "multipicklist", { picklistValues: PL(["SUP", "Support"], ["TRN", "Training"], ["CON", "Consulting"]) }),
      F("Region__c", "Region", "string", { length: 40 }), F("Sales_Region__c", "Region", "string", { length: 40 }),
      F("AnnualRevenue", "Annual Revenue", "currency", { precision: 18, scale: 2 }), F("NumberOfEmployees", "Employees", "int", { digits: 8 }),
      F("Renewal__c", "Renewal Date", "date"), F("Last_Call__c", "Last Call", "datetime"), F("Opening__c", "Opening Time", "time"),
      F("Partner__c", "Partner", "boolean", { nillable: false }), F("Description", "Account Description", "textarea", { length: 2000 }),
      F("Notes__c", "Handbook", "textarea", { length: 2000, htmlFormatted: true, extraTypeInfo: "richtextarea" }), F("Vault_Key__c", "Vault Key", "encryptedstring", { length: 40 }),
      F("OwnerId", "Owner ID", "reference", { referenceTo: ["User"], nillable: false, defaultedOnCreate: true }), F("Margin__c", "Margin", "double", { calculated: true, updateable: false, precision: 5, scale: 2 }),
      F("AccountNumber", "Account Number", "string", { autoNumber: true, updateable: false }), F("Logo__c", "Logo", "base64"), ...STAMPS],
  },
  Contact: {
    name: "Contact", label: "Contact", keyPrefix: "003", custom: false, customSetting: false, layoutable: true, queryable: true, updateable: true, createable: true,
    fields: [ID("Contact ID"), F("Name", "Full Name", "string", { nameField: true, updateable: false }), F("LastName", "Last Name", "string", { nillable: false, length: 80 }), F("Email", "Email", "email", { length: 80 }),
      F("Phone", "Business Phone", "phone", { length: 40 }), F("Birthdate", "Birthdate", "date"), F("AccountId", "Account ID", "reference", { referenceTo: ["Account"] }), ...STAMPS],
  },
  Opportunity: {
    name: "Opportunity", label: "Opportunity", keyPrefix: "006", custom: false, customSetting: false, layoutable: true, queryable: true, updateable: true, createable: true,
    fields: [ID("Opportunity ID"), F("Name", "Name", "string", { nameField: true, nillable: false, length: 120 }), F("StageName", "Stage", "picklist", { nillable: false, picklistValues: PL(["Prospecting", "Prospecting"], ["Closed Won", "Closed Won"]) }),
      F("Amount", "Amount", "currency", { precision: 18, scale: 2 }), F("CloseDate", "Close Date", "date", { nillable: false }), ...STAMPS],
  },
  User: { name: "User", label: "User", keyPrefix: "005", custom: false, customSetting: false, layoutable: true, queryable: true, updateable: true, createable: true, fields: [ID("User ID"), F("Name", "Full Name", "string", { nameField: true })] },
};
const GLOBAL = ["Account", "Contact", "Opportunity", "User"].map((n) => ({ name: n, label: DESCRIBES[n].label, custom: false, updateable: true, createable: true, queryable: true, keyPrefix: DESCRIBES[n].keyPrefix }))
  .concat([{ name: "Profile", label: "Profile", custom: false, updateable: true, createable: true, queryable: true, keyPrefix: "00e" }, { name: "AccountHistory", label: "Account History", custom: false, updateable: false, createable: false, queryable: true, keyPrefix: "017" }]);

const stamp = (n) => new Date(Date.UTC(2026, 0, 1, 10, 0, 0) + n * 1000).toISOString().replace("Z", "+0000");

function seed() {
  const records = new Map();
  let clock = 1;
  const add = (obj, id, values) => records.set(id, { __obj: obj, Id: id, CreatedDate: stamp(0), LastModifiedDate: stamp(clock), SystemModstamp: stamp(clock++), ...values });
  for (let i = 1; i <= ACCOUNTS; i++) add("Account", demoId("001", i), { Name: `Demo Account ${i}`, Phone: `+1 555 ${pad(i, 4)}`, Industry: "Technology", Rating: "C", Services__c: "SUP", Region__c: null, Sales_Region__c: null, AnnualRevenue: 1000 + i, NumberOfEmployees: i, Renewal__c: "2026-01-31", Last_Call__c: "2026-02-03T09:00:00.000+0000", Opening__c: "08:00:00.000Z", Partner__c: false, Description: null, OwnerId: demoId("005", 1) });
  for (let i = 1; i <= CONTACTS; i++) add("Contact", demoId("003", i), { Name: `Demo Contact ${i}`, LastName: `Contact ${i}`, Email: `contact${i}@example.test`, Phone: null, Birthdate: null, AccountId: demoId("001", i) });
  for (let i = 1; i <= 3; i++) add("User", demoId("005", i), { Name: `Demo User ${i}` });
  for (let i = 1; i <= OPPS; i++) add("Opportunity", demoId("006", i), { Name: `Demo Deal ${i}`, StageName: "Prospecting", Amount: 5000, CloseDate: "2026-12-31" });
  return { records, tick: () => clock++ };
}

/** What to try in the demo: [text, kind] where `kind` names the sample that the page puts into the paste box. */
export const DEMO_HINTS = [
  ["A few accounts from Excel, tab separated, with dates and numbers written the European way: the page asks how they are written.", "excel"],
  ["Rows with every kind of problem: a wrong Id, a contact's Id, the same account twice (15 and 18 characters), a record that is not there, a value that is too long, a label that is not a picklist value, a bad checkbox.", "problems"],
  ["Three accounts the org refuses at save time (a locked record, a validation rule, no edit access) and one that someone else changes after the preview.", "refusals"],
  ["2,000 accounts in one go (the most one run takes). The save takes a few seconds.", "big"],
  ["2,100 accounts: more than one run takes, so the page refuses and says how many.", "toomany"],
  ["Contacts with a last name that is blank in some rows: leave the blanks alone, or empty the field and see what is refused.", "contacts"],
  ["CREATE: five new accounts, all fine (choose \"Create new records\" in step 1; dates, a checkbox, a picklist, a long text).", "new-ok"],
  ["CREATE: a required field with an empty cell: contacts where one last name is blank.", "new-required"],
  ["CREATE: a required field with no column at all: opportunities without a Close Date column (named before the check).", "new-nocolumn"],
  ["CREATE: a lookup that does not exist: contacts pointing at an account that is not there, and at an Id that is not an account.", "new-lookup"],
  ["CREATE: a refusal by a validation rule, and a refusal by a duplicate rule (Salesforce's own message is shown).", "new-refused"],
  ["CREATE: an answer that gets lost: the record may or may not have been created (the result says unknown).", "new-lost"],
  ["CREATE: rows that hold the Ids of accounts that exist (they would be created a second time).", "new-ids"],
  ["CREATE: two rows that are completely equal.", "new-equal"],
];
/** Which way of working a demo sample is for: "create" or "update". */
export const demoMode = (kind) => (String(kind).startsWith("new-") ? "create" : "update");
/** Which object a demo sample is for. */
export const demoObject = (kind) => (kind === "contacts" || kind === "new-lookup" ? "Contact" : kind === "new-required" ? "Contact" : kind === "new-nocolumn" ? "Opportunity" : "Account");

const csvQuote = (s) => (/[\t"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
const tsv = (rows) => rows.map((r) => r.map(csvQuote).join("\t")).join("\n");

/** The text a hint puts into the paste box. */
export function sampleText(kind) {
  const a = (n) => demoId("001", n);
  switch (kind) {
    case "excel": return tsv([["Id", "Account Rating", "Annual Revenue", "Renewal Date", "Partner", "Last Call", "Services", "Account Description"],
      [a(10), "Hot", "1.234,50", "12.9.2026", "yes", "12.9.2026 14:30", "Support;Training", "Line one\nLine two with a \"quote\""], [a(11), "Warm", "2.000", "31.12.2026", "no", "13.9.2026 9:00", "Consulting", ""], [a(12), "Cold", "99,9", "1.1.2027", "1", "", "", "Plain note"]]);
    case "problems": return tsv([["Id", "Account Name", "Account Rating", "Partner", "Employees"],
      [a(20), "Fine row", "Hot", "yes", "10"], ["not an id", "x", "Hot", "yes", "1"], [SPECIAL.contact, "Contact id", "Hot", "yes", "1"], [a(21), "Twice, 18 characters", "Warm", "no", "2"], [a(21).slice(0, 15), "Twice, 15 characters", "Warm", "no", "3"],
      [SPECIAL.missing, "Not there", "Hot", "yes", "4"], [a(22), "A name that is much too long for this field, it goes on and on", "Hot", "yes", "5"], [a(23), "Bad rating", "Lukewarm", "yes", "6"], [a(24), "Old rating", "Old rating", "yes", "7"], [a(25), "Bad checkbox", "Cold", "maybe", "8"], [a(26), "Fraction", "Cold", "no", "1.5"]]);
    case "refusals": return tsv([["Id", "Account Phone", "Account Description"],
      [SPECIAL.locked, "+1 555 0001", "locked record"], [SPECIAL.validation, "BAD 555", "validation rule"], [SPECIAL.changesLater, "+1 555 0003", "changed after the preview"], [SPECIAL.noEdit, "+1 555 0004", "no edit access"], [a(30), "+1 555 0030", "fine"], [a(31), "+1 555 0031", "fine"]]);
    case "big": case "toomany": {
      const n = kind === "big" ? 2000 : 2100;
      return tsv([["Id", "Account Phone", "Industry"], ...Array.from({ length: n }, (_, i) => [a(i + 1), `+1 555 9${pad(i + 1, 4)}`, i % 3 ? "Finance" : "Retail"])]);
    }
    case "contacts": return tsv([["Id", "Last Name", "Email", "Birthdate"], [demoId("003", 1), "Newname", "", "1990-12-31"], [demoId("003", 2), "", "two@example.test", ""], [demoId("003", 3), "Third", "", "03/04/1985"]]);
    case "new-ok": return tsv([["Account Name", "Phone", "Industry", "Renewal Date", "Partner", "Account Description", "Annual Revenue"],
      ["ZZ New Alpha", "+1 555 0101", "Technology", "2026-09-12", "yes", "First line\nSecond line", "1200.50"], ["ZZ New Beta", "+1 555 0102", "Finance", "2026-10-01", "", "", "99"], ["ZZ New Gamma", "", "Retail", "", "no", "Plain note", ""],
      ["ZZ New Delta", "+1 555 0104", "", "2027-01-31", "true", "", "5000"], ["ZZ New Epsilon", "+1 555 0105", "Finance", "2026-12-24", "", "Last one", "1.5"]]);
    case "new-required": return tsv([["Last Name", "Email", "Birthdate"], ["Newname One", "one@example.test", "1990-01-31"], ["", "two@example.test", ""], ["Newname Three", "", "1985-04-03"]]);
    case "new-nocolumn": return tsv([["Name", "Stage", "Amount"], ["ZZ New Deal One", "Prospecting", "5000"], ["ZZ New Deal Two", "Closed Won", "7000.25"]]);
    case "new-lookup": return tsv([["Last Name", "Account ID"], ["Has account", a(5)], ["Missing account", SPECIAL.missing], ["Wrong kind of Id", SPECIAL.contact], ["No account", ""]]);
    case "new-refused": return tsv([["Account Name", "Phone"], ["ZZ New Fine", "+1 555 0201"], ["ZZ New Validation", "BAD 555"], ["Demo Account 7", "+1 555 0203"], ["ZZ New Also Fine", "+1 555 0204"]]);
    case "new-lost": return tsv([["Account Name", "Phone"], ["Lost Answer Co", "+1 555 0301"], ["ZZ New Other", "+1 555 0302"]]);
    case "new-ids": return tsv([["Id", "Account Name", "Phone"], [a(40), "Demo Account 40", "+1 555 0040"], [a(41), "Demo Account 41", "+1 555 0041"], ["", "ZZ New Without Id", "+1 555 0042"]]);
    case "new-equal": return tsv([["Account Name", "Phone"], ["ZZ New Twin", "+1 555 0401"], ["ZZ New Single", "+1 555 0402"], ["ZZ New Twin", "+1 555 0401"]]);
    default: return "";
  }
}

/** The fake client. `options`: { prod, fast, slow (ms added to every read), slowsave (ms the save takes) }. Returns the SfApi to use (base is this page's own address plus /sf, which org-write.js accepts outside the extension). */
export function demoApi({ prod = false, fast = false, slow = 0, slowsave = 0, origin = globalThis.location?.origin, base = `${origin}/sf` } = {}) {
  const { records, tick } = seed();
  const reads = new Map(); // how many times a record was read by Id
  let sends = 0;
  const json = (status, body) => ({ ok: status < 400, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  const err = (status, message, errorCode) => json(status, [{ message, errorCode }]);
  const org = { Id: "00D000000000001AAA", Name: prod ? DEMO_ORG.prodName : DEMO_ORG.name, IsSandbox: !prod, OrganizationType: "Enterprise Edition", TrialExpirationDate: null };

  function query(soql) {
    const m = /^SELECT (.+?) FROM (\w+)(?: WHERE (.*))?$/.exec(soql);
    if (!m) return err(400, "bad query", "MALFORMED_QUERY");
    const [, sel, from, where = ""] = m;
    const fields = sel.split(",").map((s) => s.trim());
    const ids = [...where.matchAll(/'([^']*)'/g)].map((x) => x[1]);
    if (from === "Organization") return json(200, { totalSize: 1, done: true, records: [Object.fromEntries(fields.map((f) => [f, org[f] ?? null]))] });
    if (from === "UserRecordAccess") return json(200, { totalSize: ids.length - 1, done: true, records: ids.slice(1).map((id) => ({ RecordId: id, HasEditAccess: id !== SPECIAL.noEdit })) });
    const d = DESCRIBES[from];
    if (!d) return err(400, `sObject type '${from}' is not supported`, "INVALID_TYPE");
    for (const f of fields) if (!d.fields.some((x) => x.name === f)) return err(400, `No such column '${f}' on entity '${from}'`, "INVALID_FIELD");
    const rows = [];
    for (const id of ids) {
      const r = [...(id.length === 15 ? [records.get(id + "AAA")] : [records.get(id)])].find(Boolean);
      if (!r || r.__obj !== from) continue;
      if (fields.length > 1 && (id === SPECIAL.changesLater || id === SPECIAL.changesLater.slice(0, 15))) { // someone else changes this one after the preview read it
        const n = (reads.get(r.Id) || 0) + 1;
        reads.set(r.Id, n);
        if (n === 2) { r.Phone = "+1 555 CHANGED"; r.SystemModstamp = stamp(tick()); r.LastModifiedDate = r.SystemModstamp; }
      }
      rows.push(Object.fromEntries(fields.map((f) => [f, r[f] ?? null])));
    }
    return json(200, { totalSize: rows.length, done: true, records: rows });
  }

  let made = 0, lostAnswer = false;
  const REQUIRED = { Account: ["Name"], Contact: ["LastName"], Opportunity: ["Name", "StageName", "CloseDate"] };
  const createOne = (rec) => { // a new record: Salesforce decides the Id; its own rules refuse some
    const { attributes, ...values } = rec;
    const d = DESCRIBES[attributes.type];
    if (!d) return { id: null, success: false, errors: [{ statusCode: "INVALID_TYPE", message: "unknown kind of record", fields: [] }] };
    const miss = (REQUIRED[attributes.type] || []).filter((n) => values[n] === undefined || values[n] === null || values[n] === "");
    if (miss.length) return { id: null, success: false, errors: [{ statusCode: "REQUIRED_FIELD_MISSING", message: `Required fields are missing: [${miss.join(", ")}]`, fields: miss }] };
    if (typeof values.Phone === "string" && values.Phone.startsWith("BAD")) return { id: null, success: false, errors: [{ statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "Phone must be a real number, such as +1 555 0100.", fields: ["Phone"] }] };
    if (typeof values.AccountId === "string" && !records.has(values.AccountId.length === 15 ? values.AccountId + "AAA" : values.AccountId)) return { id: null, success: false, errors: [{ statusCode: "INVALID_CROSS_REFERENCE_KEY", message: "invalid cross reference id", fields: ["AccountId"] }] };
    if (attributes.type === "Account" && [...records.values()].some((r) => r.__obj === "Account" && r.Name === values.Name)) return { id: null, success: false, errors: [{ statusCode: "DUPLICATES_DETECTED", message: "Use one of these records?", fields: [] }] };
    if (values.Name === "Lost Answer Co") lostAnswer = true; // saved, but the answer never arrives
    const id = demoId(d.keyPrefix, 50000 + ++made);
    records.set(id, { __obj: attributes.type, Id: id, CreatedDate: stamp(tick()), LastModifiedDate: stamp(tick()), SystemModstamp: stamp(tick()), OwnerId: demoId("005", 1), ...values });
    return { id, success: true, errors: [] };
  };

  async function save(body) {
    sends++;
    if (slowsave > 0) await new Promise((r) => setTimeout(r, slowsave));
    else if (!fast) await new Promise((r) => setTimeout(r, 1800));
    const list = JSON.parse(body).records;
    if (list.every((rec) => rec.id === undefined)) { // no Id in any record: these are new records
      lostAnswer = false;
      const out = list.map(createOne);
      if (lostAnswer) throw new TypeError("Failed to fetch");
      return json(200, out);
    }
    const results = list.map((rec) => {
      const { attributes, id, ...values } = rec;
      const r = records.get(id);
      if (!r || r.__obj !== attributes.type) return { id, success: false, errors: [{ statusCode: "ENTITY_IS_DELETED", message: "entity is deleted", fields: [] }] };
      if (id === SPECIAL.locked) return { id, success: false, errors: [{ statusCode: "ENTITY_IS_LOCKED", message: "entity is locked", fields: [] }] };
      if (typeof values.Phone === "string" && values.Phone.startsWith("BAD")) return { id, success: false, errors: [{ statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "Phone must be a real number, such as +1 555 0100.", fields: ["Phone"] }] };
      if (values.LastName === null) return { id, success: false, errors: [{ statusCode: "REQUIRED_FIELD_MISSING", message: "Required fields are missing: [LastName]", fields: ["LastName"] }] };
      Object.assign(r, values, { SystemModstamp: stamp(tick()) });
      r.LastModifiedDate = r.SystemModstamp;
      return { id, success: true, errors: [] };
    });
    return json(200, results);
  }

  async function fetchImpl(url, init = {}) {
    const u = new URL(url);
    if (slow > 0 && init.body === undefined) await new Promise((r) => setTimeout(r, slow));
    const p = u.pathname.replace(/^\/sf/, "").replace(/^\/services\/data\/v\d+\.\d/, "");
    if (init.body !== undefined) return p === "/composite/sobjects" ? save(init.body) : err(405, "not allowed here", "METHOD_NOT_ALLOWED"); // a request with a body is a save of up to 200 records
    if (p === "/sobjects/" || p === "/sobjects") return json(200, { sobjects: GLOBAL });
    const d = /^\/sobjects\/(\w+)\/describe\/?$/.exec(p);
    if (d) return DESCRIBES[d[1]] ? json(200, DESCRIBES[d[1]]) : err(404, "The requested resource does not exist", "NOT_FOUND");
    if (p === "/query/" || p === "/query") return query(u.searchParams.get("q"));
    if (p === "/chatter/users/me") return json(200, { id: demoId("005", 1), username: "demo@example.test", name: "Demo User 1" });
    return err(404, `no such path ${p}`, "NOT_FOUND");
  }
  const api = new SfApi({ apiHost: DEMO_ORG.host, sessionId: "demo", base, fetchImpl });
  api.demoSends = () => sends;
  api.demoRecords = records;
  return api;
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// A made-up org for ?demo=1. It answers the page's own reads (record-finder-read.js): it reads the LIKE patterns, the
// Created filter and the LIMIT out of each query and applies them the way Salesforce does (capitals do not matter,
// accents do), so the demo runs the real reader and search rules. Every name, number and address is invented
// (example.com, 555 numbers).

export const DEMO_CASES = [
  { id: "", text: "Everything works." },
  { id: "slow", text: "A slow search: the “still searching” line and the Stop button." },
  { id: "timeout", text: "Salesforce stops a search that takes too long (choosing a shorter time works)." },
  { id: "page-failed", text: "A search of many records fails part of the way." },
  { id: "refused", text: "Salesforce refuses to search an object." },
  { id: "describe-failed", text: "The fields of Cases cannot be read." },
  { id: "objects-failed", text: "The list of objects cannot be read." },
];
export const DEMO_TIPS = [
  "Contacts, part 555 123: one number stored in many ways, and look-alikes that are left out.",
  "Contacts, part muller, then müller: accents matter.",
  "Contacts, part 555 01: more than 50 records match.",
  "Accounts, part north: a text formula field can be ticked too.",
  "Content Document Link: an object with nothing to search.",
  "List View, part open: Salesforce may have no record page for it, and the page says so.",
  "Record names are links only when the page is opened from a Salesforce tab.",
];

/** Rows in one page of a search (Salesforce gives 2,000; small here so that paging happens). */
export const DEMO_PAGE = 25;

const field = (name, label, type, more = {}) => ({ name, label, type, filterable: true, custom: name.endsWith("__c"), calculated: false, nameField: false, ...more });
const ID = field("Id", "Record ID", "id");
const CREATED = field("CreatedDate", "Created Date", "datetime");
/** What a describe holds for an object with a record page; one without a page has an empty `urls`. */
const PAGE = { uiDetailTemplate: "https://demo.invalid/{ID}" };

const DESCRIBES = {
  Account: {
    name: "Account", label: "Account", urls: PAGE,
    fields: [ID, field("Name", "Account Name", "string", { nameField: true }), field("Phone", "Account Phone", "phone"), field("Fax", "Account Fax", "phone"),
      field("Website", "Website", "url"), field("AccountNumber", "Account Number", "string"), field("BillingStreet", "Billing Street", "textarea"),
      field("BillingCity", "Billing City", "string"), field("Support_Line__c", "Support line (text formula)", "string", { calculated: true }),
      field("Region_Code__c", "Region code (formula)", "string", { calculated: true }), field("Description", "Account Description", "textarea", { filterable: false }),
      field("Industry", "Industry", "picklist"), field("NumberOfEmployees", "Employees", "int"), CREATED],
  },
  Contact: {
    name: "Contact", label: "Contact", urls: PAGE,
    fields: [ID, field("Name", "Full Name", "string", { nameField: true }), field("FirstName", "First Name", "string"), field("LastName", "Last Name", "string"),
      field("Phone", "Business Phone", "phone"), field("MobilePhone", "Mobile Phone", "phone"), field("HomePhone", "Home Phone", "phone"),
      field("OtherPhone", "Other Phone", "phone"), field("AssistantPhone", "Assistant Phone", "phone"), field("Fax", "Business Fax", "phone"),
      field("Email", "Email", "email"), field("Title", "Title", "string"), field("Department", "Department", "string"),
      field("MailingStreet", "Mailing Street", "textarea"), field("MailingCity", "Mailing City", "string"), field("SupplierReference__c", "Supplier reference", "string"),
      field("Description", "Contact Description", "textarea", { filterable: false }), field("AccountId", "Account ID", "reference"),
      field("LeadSource", "Lead Source", "picklist"), field("Birthdate", "Birthdate", "date"), CREATED],
  },
  Case: {
    name: "Case", label: "Case", urls: PAGE,
    fields: [ID, field("CaseNumber", "Case Number", "string", { nameField: true, autoNumber: true }), field("Subject", "Subject", "string"),
      field("SuppliedName", "Web Name", "string"), field("SuppliedPhone", "Web Phone", "string"), field("SuppliedEmail", "Web Email", "email"),
      field("Description", "Description", "textarea", { filterable: false }), field("Status", "Status", "picklist"), field("ContactId", "Contact ID", "reference"), CREATED],
  },
  ContentDocumentLink: {
    name: "ContentDocumentLink", label: "Content Document Link", urls: {},
    fields: [ID, field("LinkedEntityId", "Linked Entity ID", "reference"), field("ContentDocumentId", "ContentDocument ID", "reference"), field("ShareType", "Share Type", "picklist")],
  },
  ListView: {
    name: "ListView", label: "List View", urls: {},
    fields: [ID, field("Name", "List View Name", "string", { nameField: true }), field("DeveloperName", "List View Unique Name", "string"), field("SobjectType", "Sobject Type", "picklist"), CREATED],
  },
};

const id = (prefix, n) => `${prefix}${String(n).padStart(12, "0")}AAA`;

/** The date `n` days before `now`, never in the future. */
const daysAgo = (now, n) => new Date(now.getTime() - n * 86400000).toISOString();

function makeRows(now) {
  // Ages in days: a few each of this month, the last 90 days, last year and older.
  const ages = [1, 20, 75, 200, 400, 900];
  const age = (n) => daysAgo(now, ages[n % ages.length]);
  const contact = (n, FirstName, LastName, more = {}) => ({ Id: id("003", n), Name: `${FirstName} ${LastName}`, FirstName, LastName, CreatedDate: age(n), ...more });
  const contacts = [
    contact(1, "Avery", "Stone", { Phone: "(555) 123-4567", Email: "avery.stone@example.com", Title: "Buyer" }),
    contact(2, "Blake", "Rivera", { MobilePhone: "555-123-4567", Email: "blake.rivera@example.com" }),
    contact(3, "Casey", "Nguyen", { HomePhone: "555.123.4567" }),
    contact(4, "Devon", "Okafor", { Phone: "5551234567" }),
    contact(5, "Emery", "Kowalski", { Phone: "+1 (555) 123-4567" }),
    contact(6, "Finley", "Haddad", { OtherPhone: "555\u00a0123\u00a04567" }),
    contact(7, "Gray", "Moreau", { Phone: "555\u2013123\u20134567" }),
    contact(8, "Harper", "Lindqvist", { Phone: "555 123 4567 ext. 56" }),
    contact(9, "Indigo", "Sato", { Phone: "555-765-4321 / 555-123-4567" }),
    contact(10, "Jordan", "Price", { Phone: "455-505-1234", Title: "Look-alike number" }),
    contact(11, "Kai", "Bennett", { Phone: "555-000-1234 / 567-000-0000" }),
    contact(12, "Jürgen", "Müller", { Phone: "+44 (0)20 7946 0958", MailingCity: "München", Email: "juergen.mueller@example.com" }),
    contact(13, "Jurgen", "Muller", { Phone: "+44 20 7946 0958" }),
    contact(14, "Alexandra-Marguerite", "Featherstonehaugh-Villaseñor of the Northern Territories Regional Procurement Office", {
      Phone: "+1 (555) 987-6543 (switchboard, ask for the regional procurement office on the fourth floor)",
      Email: "procurement.team.for.the.northern.region.and.territories@a-very-long-company-domain-name.example.com",
      SupplierReference__c: `REF-${"NORTHERNTERRITORIES".repeat(5)}-0001`,
      MailingStreet: "Unit 14, The Old Ropeworks\nNorthern Quay Industrial Estate",
    }),
  ];
  for (let n = 1; n <= 60; n++) {
    contacts.push(contact(100 + n, "Caller", `Sample ${String(n).padStart(2, "0")}`, { Phone: `(206) 555-01${String(n).padStart(2, "0")}`, Email: `caller${n}@example.com` }));
  }
  const account = (n, Name, more = {}) => ({ Id: id("001", n), Name, CreatedDate: age(n), ...more });
  const accounts = [
    account(1, "Northwind Traders (sample)", { Phone: "(555) 123-4567", Fax: "(555) 123-4568", Website: "https://northwind.example.com", AccountNumber: "NW-0042", Support_Line__c: "Support 555.222.3333", Region_Code__c: "NORTH-01", BillingCity: "Leeds" }),
    account(2, "Contoso Freight (sample)", { Phone: "555-222-3333", Website: "https://contoso.example.com", Support_Line__c: "Support 555 444 5555", Region_Code__c: "SOUTH-02", BillingStreet: "12 North Road" }),
    account(3, "Müller Maschinenbau GmbH (sample)", { Phone: "+49 30 1234567", Website: "https://mueller.example.com", BillingCity: "Berlin" }),
    account(4, "The Extraordinarily Long Named Cooperative Society of Independent Northern Hill Farmers and Associated Rural Businesses Limited (sample)", { Phone: "+44 (0)1632 960000", Website: "https://the-extraordinarily-long-named-cooperative-society.example.com/members/northern-hill-farmers", AccountNumber: "CS-000000000000000000001" }),
  ];
  const kase = (n, Subject, more = {}) => ({ Id: id("500", n), CaseNumber: String(1286 + n).padStart(8, "0"), Subject, CreatedDate: age(n), ...more });
  const cases = [
    kase(1, "Cannot sign in", { SuppliedName: "Avery Stone", SuppliedPhone: "(555) 123-4567", SuppliedEmail: "avery.stone@example.com" }),
    kase(2, "Invoice 4567 is wrong", { SuppliedName: "Blake Rivera", SuppliedPhone: "+1 555.123.4567" }),
    kase(3, "Delivery to Northern Quay is late", { SuppliedName: "Jürgen Müller", SuppliedEmail: "juergen.mueller@example.com" }),
    kase(4, "Please call back", { SuppliedPhone: "455-505-1234" }),
  ];
  const views = ["All Open Cases", "My Open Cases"].map((Name, n) => ({ Id: id("00B", n + 1), Name, DeveloperName: Name.replace(/ /g, "_"), CreatedDate: age(n) }));
  return { Account: accounts, Contact: contacts, Case: cases, ContentDocumentLink: [], ListView: views };
}

/** A LIKE pattern as it stands in the query (still escaped) to a regular expression. */
function likeRegex(pattern) {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    let c = pattern[i];
    if (c === "%") { out += "[\\s\\S]*"; continue; }
    if (c === "_") { out += "[\\s\\S]"; continue; }
    if (c === "\\") c = pattern[++i];
    out += c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`, "iu");
}

const QUERY = /^SELECT ([\w, ]+) FROM (\w+) WHERE (?:CreatedDate = (\w+(?::\d+)?) AND )?\((.*)\)(?: LIMIT (\d+))?$/s;
const LIKE = /(\w+) LIKE '((?:\\.|[^'\\])*)'(?: OR |$)/y;

function inPeriod(value, literal, now) {
  const d = new Date(value);
  const y = now.getUTCFullYear();
  if (literal === "THIS_MONTH") return d.getUTCFullYear() === y && d.getUTCMonth() === now.getUTCMonth();
  if (literal === "LAST_N_DAYS:90") return now - d <= 90 * 86400000;
  if (literal === "THIS_YEAR") return d.getUTCFullYear() === y;
  if (literal === "LAST_YEAR") return d.getUTCFullYear() === y - 1;
  return true;
}

/** Answer one search query as Salesforce would: {records} or {error: [errorCode, message]}. */
export function demoSelect(soql, rows, now = new Date()) {
  const m = QUERY.exec(soql);
  if (!m) return { error: ["MALFORMED_QUERY", "The demo does not know this query."] };
  const [, select, object, literal, conditions, limit] = m;
  const describe = DESCRIBES[object];
  if (!describe) return { error: ["INVALID_TYPE", `sObject type '${object}' is not supported.`] };
  const likes = [];
  LIKE.lastIndex = 0;
  while (LIKE.lastIndex < conditions.length) {
    const hit = LIKE.exec(conditions);
    if (!hit) return { error: ["MALFORMED_QUERY", "The demo does not know this condition."] };
    const f = describe.fields.find((x) => x.name === hit[1]);
    if (!f) return { error: ["INVALID_FIELD", `No such column '${hit[1]}'.`] };
    if (!f.filterable || ["id", "reference", "picklist", "int", "date", "datetime"].includes(f.type)) return { error: ["INVALID_FIELD", `Field '${hit[1]}' cannot be searched with LIKE.`] };
    likes.push([hit[1], likeRegex(hit[2])]);
  }
  let found = rows[object].filter((r) => inPeriod(r.CreatedDate, literal, now) && likes.some(([name, re]) => r[name] != null && re.test(r[name])));
  if (limit) found = found.slice(0, Number(limit));
  const names = select.split(", ");
  return { records: found.map((r) => Object.fromEntries(names.map((n) => [n, r[n] ?? null]))) };
}

/** A fetch for SfApi that answers from the made-up org. `wait` is how long the slow case takes per answer, in ms. */
export function demoFetch(caseId = "", { now = new Date(), wait = 20000 } = {}) {
  const rows = makeRows(now);
  const rest = new Map(); // next-page address -> the records still to give
  let pages = 0;
  const answer = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
  const refuse = (status, errorCode, message) => answer(status, [{ errorCode, message }]);
  const page = (records, total) => {
    const body = { totalSize: total, done: records.length <= DEMO_PAGE, records: records.slice(0, DEMO_PAGE) };
    if (!body.done) {
      body.nextRecordsUrl = `/services/data/v68.0/query/demo-${++pages}`;
      rest.set(body.nextRecordsUrl, { records: records.slice(DEMO_PAGE), total });
    }
    return answer(200, body);
  };
  const delay = () => new Promise((r) => setTimeout(r, wait));
  return async (address) => {
    const url = new URL(address);
    const path = url.pathname;
    if (path === "/services/data/") return answer(200, [{ version: "68.0" }]);
    if (/\/sobjects\/$/.test(path)) {
      if (caseId === "objects-failed") return refuse(500, "UNKNOWN_EXCEPTION", "An unexpected error occurred (demo).");
      return answer(200, { sobjects: Object.values(DESCRIBES).map((d) => ({ name: d.name, label: d.label, queryable: true })) });
    }
    const describe = /\/sobjects\/(\w+)\/describe\/$/.exec(path);
    if (describe) {
      if (caseId === "describe-failed" && describe[1] === "Case") return refuse(500, "UNKNOWN_EXCEPTION", "The describe did not answer (demo).");
      return DESCRIBES[describe[1]] ? answer(200, DESCRIBES[describe[1]]) : refuse(404, "NOT_FOUND", "The requested resource does not exist");
    }
    if (rest.has(path)) {
      if (caseId === "page-failed") return refuse(500, "UNKNOWN_EXCEPTION", "The next page did not answer (demo).");
      if (caseId === "slow") await delay();
      const more = rest.get(path);
      return page(more.records, more.total);
    }
    const soql = url.searchParams.get("q") || "";
    if (caseId === "refused") return refuse(400, "MALFORMED_QUERY", "Implementation restriction: this object requires a filter by a single Id (demo).");
    if (caseId === "timeout" && !/CreatedDate = (THIS_YEAR|THIS_MONTH|LAST_N_DAYS:90) /.test(soql)) return refuse(400, "QUERY_TIMEOUT", "Your query request was running for too long.");
    // the slow case: a query with a LIMIT takes long as a whole; a paged one gives its first page at once
    if (caseId === "slow" && / LIMIT \d+$/.test(soql)) await delay();
    const out = demoSelect(soql, rows, now);
    return out.error ? refuse(400, out.error[0], out.error[1]) : page(out.records, out.records.length);
  };
}

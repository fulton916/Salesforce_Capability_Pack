// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Why can't this user see this field?": a made-up org in memory for the demo (?demo=1) and the offline tests. It answers the
// same reads the real org does (SOQL, Tooling SOQL, describe) behind a real SfApi, so the real reader runs on it. It talks to no
// network and every name is invented. It refuses a query shape the reader should not send (a Metadata query that is not one row,
// field access without a DurableId, a column named twice) and keeps a log of every query.
//
// Users (made up):
//   Ada Demo  (profile Sales Rep, last app Sales): the five causes, see DEMO_HINTS.
//   Ben Demo  (profile Support Agent, no last app): the org default page cannot be known.
//   Cy Demo   (profile Sales Rep, one extra permission set): record types in permission sets cannot be read.
import { SfApi } from "../../shared/sfconn.js";

const pad = (p, n) => `${p}${String(n).padStart(12, "0")}AAA`;
export const DEMO_IDS = { ada: pad("005", 1), ben: pad("005", 2), cy: pad("005", 3), retail: pad("012", 1), wholesale: pad("012", 2) };
const PROFILES = { 1: { id: pad("00e", 1), name: "Sales Rep", full: "SalesRep" }, 2: { id: pad("00e", 2), name: "Support Agent", full: "SupportAgent" } };

const USERS = [
  { Id: DEMO_IDS.ada, Name: "Ada Demo", Username: "ada@demo.example", IsActive: true, p: 1, app: "Sales", sets: [] },
  { Id: DEMO_IDS.ben, Name: "Ben Demo", Username: "ben@demo.example", IsActive: true, p: 2, app: null, sets: [] },
  { Id: DEMO_IDS.cy, Name: "Cy Demo", Username: "cy@demo.example", IsActive: true, p: 1, app: "Sales", sets: ["Wholesale Extras"] },
];

const OBJECTS = {
  Account: { label: "Account", entity: "Account", fields: [["Name", "Account Name"], ["Rating", "Rating"], ["Credit_Limit__c", "Credit Limit"], ["Region__c", "Region"], ["Renewal_Date__c", "Renewal Date"], ["Internal_Notes__c", "Internal Notes"], ["Type", "Type"]] },
  Warranty__c: { label: "Warranty", entity: pad("01I", 1).slice(0, 15), fields: [["Name", "Warranty Name"], ["Term__c", "Term"]] },
  Invoice__c: { label: "Invoice", entity: pad("01I", 2).slice(0, 15), fields: [["Name", "Invoice Number"], ["Discount__c", "Discount"], ["Terms__c", "Payment Terms"]] },
  Project__c: { label: "Project", entity: pad("01I", 3).slice(0, 15), fields: [["Name", "Project Name"], ["Budget__c", "Budget"]] },
};
const RECORD_TYPES = [
  { Id: DEMO_IDS.retail, Name: "Retail", DeveloperName: "Retail", NamespacePrefix: null, SobjectType: "Invoice__c", IsActive: true },
  { Id: DEMO_IDS.wholesale, Name: "Wholesale", DeveloperName: "Wholesale", NamespacePrefix: null, SobjectType: "Invoice__c", IsActive: true },
];
// Object access: the objects a profile cannot read.
const NO_OBJECT = { 1: ["Warranty__c"], 2: [] };
// Field access: "<Object>.<Field>" the profile cannot read.
const NO_FIELD = { 1: ["Account.Credit_Limit__c"], 2: [] };
// Record types a profile can use.
const PROFILE_RT = { 1: ["Invoice__c.Retail"], 2: ["Invoice__c.Retail", "Invoice__c.Wholesale"] };
// Page layouts: key "<Object>|<profile>|<record type id or ''>".
const LAYOUTS = {
  "Account|1|": "Account Sales Layout", "Account|2|": "Account Sales Layout",
  [`Invoice__c|1|${DEMO_IDS.retail}`]: "Invoice Retail Layout", [`Invoice__c|1|${DEMO_IDS.wholesale}`]: "Invoice Wholesale Layout",
  [`Invoice__c|2|${DEMO_IDS.retail}`]: "Invoice Retail Layout", [`Invoice__c|2|${DEMO_IDS.wholesale}`]: "Invoice Wholesale Layout",
  "Warranty__c|1|": "Warranty Layout", "Warranty__c|2|": "Warranty Layout", "Project__c|1|": "Project Layout", "Project__c|2|": "Project Layout",
};
const LAYOUT_FIELDS = {
  "Account Sales Layout": ["Name", "Rating", "Credit_Limit__c", "Region__c"],
  "Invoice Retail Layout": ["Name", "Terms__c"], "Invoice Wholesale Layout": ["Name", "Discount__c", "Terms__c"],
  "Warranty Layout": ["Name", "Term__c"], "Project Layout": ["Name", "Budget__c"],
};
const layoutMeta = (fields) => ({ layoutSections: [{ label: "Information", layoutColumns: [{ layoutItems: fields.map((f) => ({ field: f, behavior: f === "Name" ? "Required" : "Edit" })) }, { layoutItems: [] }] }] });

const userRule = { booleanFilter: null, criteria: [{ leftValue: "{!$User.Profile.Name}", operator: "EQUAL", rightValue: "Support Agent" }] };
const recordRule = { booleanFilter: null, criteria: [{ leftValue: "{!Record.Type}", operator: "EQUAL", rightValue: "Customer" }] };
const detail = { componentInstance: { componentName: "force:detailPanel", componentInstanceProperties: [], visibilityRule: null }, fieldInstance: null };
const fieldItem = (f, rule = null) => ({ componentInstance: null, fieldInstance: { fieldItem: `Record.${f}`, fieldInstanceProperties: [], visibilityRule: rule } });
const dynamicPage = (items) => ({
  flexiPageRegions: [
    { name: "Facet-col", type: "Facet", itemInstances: items },
    { name: "Facet-cols", type: "Facet", itemInstances: [{ componentInstance: { componentName: "flexipage:column", componentInstanceProperties: [{ name: "body", value: "Facet-col" }], visibilityRule: null }, fieldInstance: null }] },
    { name: "main", type: "Region", itemInstances: [{ componentInstance: { componentName: "flexipage:fieldSection", componentInstanceProperties: [{ name: "columns", value: "Facet-cols" }], visibilityRule: null }, fieldInstance: null }] },
  ],
});
const detailPage = () => ({ flexiPageRegions: [{ name: "Facet-detail", type: "Facet", itemInstances: [detail] }, { name: "main", type: "Region", itemInstances: [{ componentInstance: { componentName: "flexipage:tabset", componentInstanceProperties: [{ name: "tabs", value: "Facet-detail" }], visibilityRule: null }, fieldInstance: null }] }] });

const PAGES = [
  { Id: pad("0M0", 1), DeveloperName: "Account_Dynamic_Page", MasterLabel: "Account Dynamic Page", object: "Account", meta: dynamicPage([fieldItem("Rating"), fieldItem("Credit_Limit__c"), fieldItem("Renewal_Date__c", recordRule), fieldItem("Internal_Notes__c", userRule)]) },
  { Id: pad("0M0", 2), DeveloperName: "Account_Standard_Page", MasterLabel: "Account Standard Page", object: "Account", meta: detailPage() },
  { Id: pad("0M0", 3), DeveloperName: "Invoice_Record_Page", MasterLabel: "Invoice Record Page", object: "Invoice__c", meta: detailPage() },
  { Id: pad("0M0", 4), DeveloperName: "Project_Detail_Page", MasterLabel: "Project Detail Page", object: "Project__c", meta: detailPage() },
  { Id: pad("0M0", 5), DeveloperName: "Project_Dynamic_Page", MasterLabel: "Project Dynamic Page", object: "Project__c", meta: dynamicPage([fieldItem("Budget__c")]) },
];
const APPS = { Sales: { appId: pad("06m", 1), caId: pad("02u", 1), meta: { profileActionOverrides: [{ actionName: "View", content: "Account_Dynamic_Page", formFactor: "Large", pageOrSobjectType: "Account", profile: "SalesRep", recordType: null, type: "Flexipage" }], actionOverrides: [] } } };

export const DEMO_HINTS = [
  "Ada Demo, Warranty, Term: hidden because she cannot read the Warranty object.",
  "Ada Demo, Account, Credit Limit: hidden by field-level security.",
  "Ada Demo, Invoice, record type Wholesale, Payment Terms: the record type is not hers (it applies to creating records); existing Wholesale invoices still show it.",
  "Ada Demo, Invoice, record type Retail, Discount: not on her page layout for Retail.",
  "Ada Demo, Account, Internal Notes: her Lightning page shows it only for the Support Agent profile. Renewal Date: shown only when the record's Type is Customer (it depends). Region: not on her Lightning page at all. Rating: shown.",
  "Ben Demo, Project, Budget: not sure, because the page Ben gets cannot be told. Cy Demo, Invoice, Wholesale, Payment Terms: not sure, because record types inside permission sets cannot be read.",
];

/** What Salesforce puts after the object in a field's DurableId: the API name for a standard field, a 00N Id for a custom one. */
const fieldKey = (obj, fld) => (/__c$/.test(fld) ? pad("00N", OBJECTS[obj].fields.findIndex((f) => f[0] === fld) + 1).slice(0, 15) : fld);

const json = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });
const bad = (status, message, errorCode) => json(status, [{ message, errorCode }]);

/** The made-up org. `opts.fail(soql, tooling)` may return true to make that read fail. Returns {api, queries, unknown}. */
export function createDemoOrg(opts = {}) {
  const org = { queries: [], unknown: [], bodies: [] };
  const byEntity = (e) => Object.entries(OBJECTS).find(([, o]) => o.entity === e)?.[0];
  const user = (id) => USERS.find((x) => x.Id === id);
  const nest = (rec, cols) => {
    const out = {};
    for (const c of cols) {
      if (c.includes(".")) { const [a, b] = c.split("."); out[a] = { ...(out[a] || {}), [b]: rec[c] ?? rec[a]?.[b] ?? null }; } else out[c] = rec[c] === undefined ? null : rec[c];
    }
    return out;
  };

  function run(soql, tooling) {
    org.queries.push({ soql, tooling });
    const m = /^SELECT (.+?) FROM (\w+)(?: WHERE (.*?))?(?: ORDER BY .*?)?(?: LIMIT \d+)?$/.exec(soql);
    if (!m) return bad(400, "bad query", "MALFORMED_QUERY");
    const cols = m[1].split(", ");
    const from = m[2];
    const where = m[3] || "";
    const strs = [...where.matchAll(/'([^']*)'/g)].map((x) => x[1]);
    const dup = cols.find((c, i) => cols.indexOf(c) !== i);
    if (dup) return bad(400, `duplicate field selected: ${dup}`, "INVALID_FIELD");
    if (opts.fail?.(soql, tooling)) return bad(500, `${from} is down`, "UNKNOWN_EXCEPTION");
    if ((cols.includes("Metadata") || cols.includes("FullName")) && !/^Id = '[^']+'$/.test(where) && !(from === "Profile" && /^Id = '[^']+'$/.test(where))) return bad(400, "When retrieving results with Metadata or FullName fields, the query qualifications must specify no more than one row for retrieval.", "MALFORMED_QUERY");
    let rows;
    if (!tooling) {
      if (from === "User" && /LIKE/.test(where)) {
        const words = [...where.matchAll(/Name LIKE '%([^']*)%'/g)].map((x) => x[1].toLowerCase());
        rows = USERS.filter((x) => words.every((w) => `${x.Name} ${x.Username}`.toLowerCase().includes(w))).map((x) => ({ ...x, "Profile.Name": PROFILES[x.p].name }));
      } else if (from === "User" && cols[0] === "Id") {
        rows = USERS.filter((x) => x.Id === strs[0]).map((x) => ({ ...x, ProfileId: PROFILES[x.p].id, "Profile.Name": PROFILES[x.p].name }));
      } else if (from === "User") {
        const x = user(strs[0]);
        rows = x ? [{ Profile: { Name: PROFILES[x.p].name }, Title: "", Name: x.Name }] : [];
        const c = cols[0].split(".");
        if (!x || !(c[0] in rows[0])) return bad(400, `No such column '${cols[0]}' on entity 'User'`, "INVALID_FIELD");
      } else if (from === "EntityDefinition") {
        const o = OBJECTS[strs[0]];
        rows = o ? [{ DurableId: o.entity, QualifiedApiName: strs[0] }] : [];
      } else if (from === "UserEntityAccess") {
        const x = user(strs[0]);
        rows = x && OBJECTS[strs[1]] ? [{ DurableId: `${OBJECTS[strs[1]].entity}.${x.Id}`, IsReadable: !NO_OBJECT[x.p].includes(strs[1]), IsCreatable: true, IsEditable: true }] : [];
      } else if (from === "FieldDefinition") {
        const o = OBJECTS[strs[0]];
        const f = o?.fields.find((x) => x[0] === strs[1]);
        rows = f ? [{ DurableId: `${o.entity}.${fieldKey(strs[0], strs[1])}` }] : [];
      } else if (from === "UserFieldAccess") {
        if (!/^DurableId = '[^']+'$/.test(where)) return bad(400, "a filter on a reified column is required [DurableId]", "MALFORMED_QUERY");
        const [ent, key, uid] = strs[0].split(".");
        const x = user(uid);
        const obj = byEntity(ent);
        if (/__c$/.test(key)) return bad(500, "An unexpected error occurred. Please include this ErrorId if you contact support: 1-2 (3)", "UNKNOWN_EXCEPTION"); // live: a custom field needs its field Id, not its API name
        const fld = obj ? OBJECTS[obj].fields.map((f) => f[0]).find((f) => fieldKey(obj, f) === key) : undefined;
        const ok = x && obj && OBJECTS[obj].fields.some((f) => f[0] === fld);
        rows = ok ? [{ DurableId: strs[0], IsAccessible: !NO_OBJECT[x.p].includes(obj) && !NO_FIELD[x.p].includes(`${obj}.${fld}`), IsUpdatable: true }] : [];
      } else if (from === "PermissionSetAssignment") {
        const x = user(strs[0]);
        rows = x ? [{ PermissionSetGroupId: null, "PermissionSet.Label": "Profile set", "PermissionSet.IsOwnedByProfile": true }, ...x.sets.map((s) => ({ PermissionSetGroupId: null, "PermissionSet.Label": s, "PermissionSet.IsOwnedByProfile": false }))] : [];
      } else if (from === "UserAppInfo") {
        const x = user(strs[0]);
        rows = x?.app ? [{ UserId: x.Id, AppDefinitionId: APPS[x.app].appId, FormFactor: "Large" }] : [];
      } else if (from === "AppDefinition") {
        const a = Object.entries(APPS).find(([, v]) => v.appId === strs[0]);
        rows = a ? [{ DurableId: a[1].appId, DeveloperName: a[0], Label: a[0], NamespacePrefix: null }] : [];
      } else if (from === "RecordType") {
        rows = RECORD_TYPES.filter((r) => r.SobjectType === strs[0]);
      } else { org.unknown.push(soql); return bad(400, `unknown object ${from}`, "INVALID_TYPE"); }
    } else if (from === "Profile") {
      const p = Object.values(PROFILES).find((x) => x.id === strs[0]);
      const n = Object.values(PROFILES).indexOf(p) + 1;
      rows = p ? [{ FullName: p.full, Metadata: { recordTypeVisibilities: PROFILE_RT[n].map((r) => ({ recordType: r, visible: true, default: false })) } }] : [];
    } else if (from === "ProfileLayout") {
      const obj = byEntity(strs[0]);
      const p = Object.values(PROFILES).findIndex((x) => x.id === strs[1]) + 1;
      rows = Object.entries(LAYOUTS).filter(([k]) => k.startsWith(`${obj}|${p}|`)).map(([k, name]) => ({ ProfileId: strs[1], RecordTypeId: k.split("|")[2] || null, LayoutId: pad("00h", Object.keys(LAYOUT_FIELDS).indexOf(name) + 1), TableEnumOrId: strs[0] }));
    } else if (from === "Layout") {
      const names = Object.keys(LAYOUT_FIELDS);
      const name = names.find((n, i) => pad("00h", i + 1) === strs[0]);
      rows = name ? [{ Id: strs[0], Name: name, Metadata: layoutMeta(LAYOUT_FIELDS[name]) }] : [];
    } else if (from === "FlexiPage" && cols.includes("DeveloperName")) {
      rows = PAGES.filter((p) => OBJECTS[p.object].entity === strs[1]).map((p) => ({ Id: p.Id, DeveloperName: p.DeveloperName, MasterLabel: p.MasterLabel, Type: "RecordPage", EntityDefinitionId: strs[1] }));
    } else if (from === "FlexiPage") {
      const p = PAGES.find((x) => x.Id === strs[0]);
      rows = p ? [{ Metadata: p.meta }] : [];
    } else if (from === "CustomApplication" && cols.includes("DeveloperName")) {
      rows = Object.entries(APPS).filter(([n]) => n === strs[0]).map(([n, v]) => ({ Id: v.caId, DeveloperName: n, NamespacePrefix: null }));
    } else if (from === "CustomApplication") {
      const a = Object.values(APPS).find((v) => v.caId === strs[0]);
      rows = a ? [{ Metadata: a.meta }] : [];
    } else { org.unknown.push(soql); return bad(400, `unknown object ${from}`, "INVALID_TYPE"); }
    const records = rows.map((r) => nest(r, cols));
    return json(200, { totalSize: records.length, done: true, records });
  }

  async function fetchImpl(url, init = {}) {
    org.bodies.push(init.body);
    if (init.body !== undefined) throw new Error("the demo org refuses a request with a body (it only answers reads)");
    const u = new URL(url);
    const p = u.pathname;
    if (p === "/services/data/") return json(200, [{ version: "68.0", label: "Demo", url: "/services/data/v68.0" }]);
    const rest = p.replace(/^\/services\/data\/v\d+\.\d/, "");
    if (rest === "/sobjects/") return json(200, { sobjects: Object.entries(OBJECTS).map(([n, o]) => ({ name: n, label: o.label, queryable: true, layoutable: true })) });
    const d = /^\/sobjects\/(\w+)\/describe\/$/.exec(rest);
    if (d) {
      const o = OBJECTS[d[1]];
      return o ? json(200, { name: d[1], label: o.label, fields: o.fields.map(([name, label]) => ({ name, label, type: "string" })) }) : bad(404, "no such object", "NOT_FOUND");
    }
    if (rest === "/query/") return run(u.searchParams.get("q"), false);
    if (rest === "/tooling/query/") return run(u.searchParams.get("q"), true);
    return bad(404, "no such path", "NOT_FOUND");
  }

  org.api = new SfApi({ apiHost: "demo.my.salesforce.com", sessionId: "demo-session", fetchImpl, base: "https://demo.my.salesforce.com" });
  return org;
}

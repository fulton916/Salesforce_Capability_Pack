// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Run a query (SOQL): the made-up org behind `?demo=1`. Pure: a fake REST client that answers a few queries offline. All data
// is invented. It knows the shape of a query (objects, fields, related fields, a child list, COUNT(), one GROUP BY, one summary row for an aggregate without GROUP BY) but it
// does not apply WHERE or ORDER BY. Salesforce's own error text is imitated for a wrong field and a wrong object.
import { SalesforceError } from "../../shared/sfconn.js";
import { selectItems, queryObject } from "./query-logic.js";

export const DEMO_PAGE = 2000;
export const BIG_ROWS = 25000; // Contact: enough for the "Read more" pause at 10,000

const F = (name, label, type, extra = {}) => ({ name, label, type, relationshipName: null, referenceTo: [], custom: name.endsWith("__c"), ...extra });
const REF = (name, label, rel, to) => F(name, label, "reference", { relationshipName: rel, referenceTo: [to] });

const OBJECTS = {
  Account: {
    label: "Account", prefix: "001", count: 60,
    fields: [F("Id", "Account ID", "id"), F("Name", "Account Name", "string"), F("Type", "Account Type", "picklist"), F("Industry", "Industry", "picklist"),
      F("AnnualRevenue", "Annual Revenue", "currency"), F("BillingCity", "Billing City", "string"), F("Description", "Account Description", "textarea"),
      F("CreatedDate", "Created Date", "datetime"), F("IsActive__c", "Active", "boolean"), F("Region__c", "Region", "picklist"),
      REF("OwnerId", "Owner ID", "Owner", "User"), REF("ParentId", "Parent Account ID", "Parent", "Account")],
    children: [{ relationshipName: "Contacts", childSObject: "Contact" }, { relationshipName: "Opportunities", childSObject: "Opportunity" }],
  },
  Contact: {
    label: "Contact", prefix: "003", count: BIG_ROWS,
    fields: [F("Id", "Contact ID", "id"), F("FirstName", "First Name", "string"), F("LastName", "Last Name", "string"), F("Name", "Full Name", "string"),
      F("Email", "Email", "email"), F("Phone", "Business Phone", "phone"), F("Birthdate", "Birthdate", "date"), F("CreatedDate", "Created Date", "datetime"),
      REF("AccountId", "Account ID", "Account", "Account"), REF("OwnerId", "Owner ID", "Owner", "User")],
    children: [],
  },
  Opportunity: {
    label: "Opportunity", prefix: "006", count: 80,
    fields: [F("Id", "Opportunity ID", "id"), F("Name", "Name", "string"), F("StageName", "Stage", "picklist"), F("Amount", "Amount", "currency"),
      F("CloseDate", "Close Date", "date"), F("IsClosed", "Closed", "boolean"), REF("AccountId", "Account ID", "Account", "Account"), REF("OwnerId", "Owner ID", "Owner", "User")],
    children: [],
  },
  User: {
    label: "User", prefix: "005", count: 5,
    fields: [F("Id", "User ID", "id"), F("Name", "Full Name", "string"), F("Username", "Username", "string"), F("Email", "Email", "email"),
      F("IsActive", "Active", "boolean"), REF("ManagerId", "Manager ID", "Manager", "User")],
    children: [],
  },
};
const TOOLING = {
  ApexClass: {
    label: "Apex Class", prefix: "01p", count: 12,
    fields: [F("Id", "Apex Class ID", "id"), F("Name", "Name", "string"), F("NamespacePrefix", "Namespace Prefix", "string"), F("ApiVersion", "API Version", "double"),
      F("Status", "Status", "picklist"), F("LengthWithoutComments", "Length Without Comments", "int"), F("CreatedDate", "Created Date", "datetime")],
    children: [],
  },
};

const CITIES = ["Springfield", "Rivertown", "Lakeside", "Hillview", "Brookfield", "Oakdale"];
const INDUSTRIES = ["Energy", "Retail", "Education", "Finance", null, "Healthcare"];
const STAGES = ["Prospecting", "Qualification", "Negotiation", "Closed Won", "Closed Lost"];
const idOf = (prefix, n) => `${prefix}${String(n).padStart(12, "0")}AAA`;
const iso = (i) => `2026-${String(1 + (i % 11)).padStart(2, "0")}-${String(1 + (i % 27)).padStart(2, "0")}T${String(8 + (i % 10)).padStart(2, "0")}:${String((i * 7) % 60).padStart(2, "0")}:00.000+0000`;

/** The i-th (from 1) value of a field of a demo object. */
function value(objName, def, f, i) {
  const n = f.name;
  if (n === "Id") return idOf(def.prefix, i);
  if (f.type === "reference") {
    if (n === "OwnerId") return idOf("005", ((i - 1) % 5) + 1);
    if (n === "ParentId") return i % 9 === 0 && i > 1 ? idOf("001", i - 1) : null;
    if (n === "ManagerId") return i === 1 ? null : idOf("005", 1);
    if (n === "AccountId") return i % 13 === 0 ? null : idOf("001", ((i - 1) % 60) + 1);
    return null;
  }
  if (objName === "Account") {
    if (n === "Name") return i === 1 ? "Müller & Søn, \"Quoted\"" : i === 2 ? "=1+1 (starts with an equals sign)" : `Demo Account ${i}`;
    if (n === "Description") return i === 3 ? "First line\nSecond line" : i % 4 === 0 ? null : `Made-up account number ${i}`;
  }
  if (objName === "User") {
    if (n === "Name") return ["Alex Example", "Riley Quinn", "Sam Sample", "Jo Demo", "Pat Placeholder"][(i - 1) % 5];
    if (n === "Username") return `user${i}@example.com`;
    if (n === "IsActive") return i !== 4;
  }
  if (objName === "Contact") {
    if (n === "FirstName") return `First${i}`;
    if (n === "LastName") return `Last${i}`;
    if (n === "Name") return `First${i} Last${i}`;
    if (n === "Phone") return i % 5 === 0 ? null : `555-01${String(i % 100).padStart(2, "0")}`;
  }
  if (objName === "ApexClass" && n === "Name") return ["AccountTrigger", "ContactHandler", "OpportunityService", "DemoBatch"][(i - 1) % 4] + (i > 4 ? `_${i}` : "");
  switch (n) {
    case "Type": return i % 3 === 0 ? null : ["Customer", "Partner", "Prospect"][i % 3];
    case "Industry": return INDUSTRIES[i % INDUSTRIES.length];
    case "AnnualRevenue": return i % 6 === 0 ? null : i * 12500.5;
    case "BillingCity": return CITIES[i % CITIES.length];
    case "IsActive__c": return i % 5 !== 0;
    case "Region__c": return ["North", "South", "East", "West"][i % 4];
    case "Email": return `contact${i}@example.com`;
    case "Birthdate": return `19${60 + (i % 40)}-0${1 + (i % 9)}-1${i % 9}`;
    case "StageName": return STAGES[i % STAGES.length];
    case "Amount": return i % 7 === 0 ? null : -500 * (i % 3 === 0 ? 1 : 0) + i * 1000;
    case "CloseDate": return `2026-${String(1 + (i % 12)).padStart(2, "0")}-${String(1 + (i % 27)).padStart(2, "0")}`;
    case "IsClosed": return i % 2 === 0;
    case "Name": return `Demo ${objName} ${i}`;
    case "Status": return "Active";
    case "ApiVersion": return 60 + (i % 5) + 0.0;
    case "LengthWithoutComments": return 400 + i * 37;
    case "NamespacePrefix": return null;
    default: break;
  }
  if (f.type === "datetime") return iso(i);
  if (f.type === "date") return iso(i).slice(0, 10);
  if (f.type === "boolean") return i % 2 === 0;
  if (f.type === "int" || f.type === "double" || f.type === "currency") return i;
  return `${f.label} ${i}`;
}

const fieldOf = (def, name) => def.fields.find((f) => f.name.toLowerCase() === String(name).toLowerCase());

function fail(code, text, status = 400) {
  return new SalesforceError(text, { status, errorCode: code });
}

/** Salesforce's own shape for a message with a position: the query line, a caret under the place, the row and column, then the sentence. */
function located(code, soql, offset, sentence) {
  const before = soql.slice(0, offset);
  const row = (before.match(/\n/g) || []).length + 1;
  const col = offset - (before.lastIndexOf("\n") + 1) + 1;
  const line = soql.split("\n")[row - 1];
  return fail(code, `\n${line}\n${" ".repeat(col - 1)}^\nERROR at Row:${row}:Column:${col}\n${sentence}`);
}

const wordAt = (soql, word, from = 0) => {
  const m = new RegExp(`(?<![A-Za-z0-9_])${word.replace(/\./g, "\\.")}(?![A-Za-z0-9_])`, "i").exec(soql.slice(from));
  return m ? from + m.index : 0;
};

/** One demo record for the select `items` of `objName` (index `i` from 1). Related fields become nested records. */
function buildRecord(objName, defs, items, i, soql, depth = 0) {
  const def = defs[objName];
  const rec = { attributes: { type: objName, url: `/services/data/vDEMO/sobjects/${objName}/${idOf(def.prefix, i)}` } };
  const wildNames = [];
  for (const it of items) {
    if (it.kind === "wild") { for (const f of def.fields) if (f.type !== "reference" || /^(OwnerId|AccountId|ParentId|ManagerId)$/.test(f.name)) wildNames.push(f.name); continue; }
    if (it.kind === "field" || it.kind === "wrapped") {
      const segs = it.path.split(".");
      if (segs.length === 1) {
        const f = fieldOf(def, segs[0]);
        if (f) rec[f.name] = value(objName, def, f, i);
      } else {
        // a related field: the first part is a relationship name
        const idField = def.fields.find((f) => f.relationshipName && f.relationshipName.toLowerCase() === segs[0].toLowerCase());
        const rel = idField.relationshipName;
        const refId = value(objName, def, idField, i);
        if (refId === null) { rec[rel] = null; continue; }
        const target = idField.referenceTo[0];
        const refIndex = Number(refId.slice(3, 15));
        const inner = buildRecord(target, defs, [{ kind: "field", path: segs.slice(1).join(".") }], refIndex, soql, depth + 1);
        rec[rel] = rec[rel] ? { ...rec[rel], ...inner } : inner;
      }
    } else if (it.kind === "child") {
      const rel = def.children.find((c) => c.relationshipName.toLowerCase() === String(it.name).toLowerCase());
      const inner = soql.slice(it.from, it.to);
      const innerItems = selectItems(inner);
      const n = i === 5 ? 6 : i % 4; // Demo Account 5: a child list that Salesforce cuts off
      const sent = i === 5 ? 3 : n;
      const records = Array.from({ length: sent }, (_, k) => buildRecord(rel.childSObject, defs, innerItems, i * 10 + k + 1, inner, depth + 1));
      rec[rel.relationshipName] = n === 0 ? null : { totalSize: n, done: sent === n, records, ...(sent === n ? {} : { nextRecordsUrl: "/services/data/vDEMO/query/01gDEMOcut-0" }) };
    }
  }
  for (const name of wildNames) { const f = fieldOf(def, name); if (!(name in rec)) rec[name] = value(objName, def, f, i); }
  return rec;
}

/** Look for a name the object does not have (a plain or related field in the select list or after WHERE and ORDER BY). */
function checkNames(defs, objName, items, soql) {
  const def = defs[objName];
  const bad = (word, entity) => located("INVALID_FIELD", soql, wordAt(soql, word, wordAt(soql, "SELECT")),
    `No such column '${word}' on entity '${entity}'. If you are attempting to use a custom field, be sure to append the '__c' after the custom field name. Please reference your WSDL or the describe call for the appropriate names.`);
  for (const it of items) {
    if (it.kind !== "field" && it.kind !== "wrapped") continue;
    let cur = def;
    let curName = objName;
    const segs = it.path.split(".");
    for (let k = 0; k < segs.length; k++) {
      if (k < segs.length - 1) {
        const idField = cur.fields.find((f) => f.relationshipName && f.relationshipName.toLowerCase() === segs[k].toLowerCase());
        if (!idField) throw bad(segs[k], curName);
        curName = idField.referenceTo[0];
        cur = defs[curName];
      } else if (!fieldOf(cur, segs[k])) {
        throw bad(segs[k], curName);
      }
    }
  }
}

/**
 * A fake of SfApi for the demo: `get(path)` answers the object list, describes and a handful of queries. `delayMs` makes every
 * request wait a little, so Stop can be tried. The same object serves ordinary and Tooling API paths.
 */
export function demoApi({ delayMs = 0, bigRows = BIG_ROWS } = {}) {
  const sets = new Map();
  const pageOf = (id, offset) => {
    const set = sets.get(id);
    const end = Math.min(offset + DEMO_PAGE, set.n);
    const records = [];
    for (let i = offset; i < end; i++) records.push(set.make(i + 1));
    return { totalSize: set.n, done: end >= set.n, records, ...(end < set.n ? { nextRecordsUrl: `/services/data/vDEMO/query/${id}-${end}` } : {}) };
  };
  return {
    calls: 0,
    apiVersion: "67.0",
    async get(path) {
      this.calls++;
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs));
      const u = new URL(path, "https://demo.invalid");
      const p = u.pathname;
      const tooling = /\/tooling\//.test(p);
      const defs = tooling ? TOOLING : OBJECTS;
      const q = u.searchParams.get("q");
      let m;
      if (p === "/services/data/") return [{ version: "67.0", label: "Demo", url: "/services/data/v67.0" }];
      if (q !== null) {
        const soql = q;
        const objName = queryObject(soql);
        const key = Object.keys(defs).find((k) => k.toLowerCase() === objName.toLowerCase());
        if (!objName) throw located("MALFORMED_QUERY", soql, soql.length, "unexpected token: '<EOF>'");
        if (!key) throw located("INVALID_TYPE", soql, wordAt(soql, objName), `sObject type '${objName}' is not supported. If you are attempting to use a custom object, be sure to append the '__c' after the entity name. Please reference your WSDL or the describe call for the appropriate names.`);
        const def = defs[key];
        const items = selectItems(soql);
        checkNames(defs, key, items, soql);
        const limit = /\bLIMIT\s+(\d+)/i.exec(soql);
        const cap = (n) => (limit ? Math.min(n, Number(limit[1])) : n);
        const total = key === "Contact" ? Math.min(bigRows, def.count) : def.count;
        if (items.length === 1 && items[0].kind === "count") return { totalSize: cap(total), done: true, records: [] };
        if (!/\bGROUP\s+BY\b/i.test(soql) && items.length && items.every((it) => it.kind === "aggregate" && it.aggregate)) {
          // an aggregate without GROUP BY is one row, made up: a count is the size of the object, any other function a number
          const rec = { attributes: { type: "AggregateResult" } };
          for (const it of items) rec[it.alias || `expr${it.index}`] = /^\s*COUNT/i.test(it.expr) ? total : 123456.5;
          return { totalSize: 1, done: true, records: [rec] };
        }
        if (/\bGROUP\s+BY\b/i.test(soql) && items.some((it) => it.kind === "aggregate")) {
          const groups = [["Prospecting", 12, 150000], ["Negotiation", 4, 920000.5], ["Closed Won", 7, 410000]];
          const records = groups.map(([stage, c, sum]) => {
            const rec = { attributes: { type: "AggregateResult" } };
            for (const it of items) {
              if (it.kind === "field") rec[it.path] = stage;
              else if (it.kind === "aggregate") rec[it.alias || `expr${it.index}`] = /SUM/i.test(it.expr) ? sum : c;
            }
            return rec;
          });
          return { totalSize: records.length, done: true, records };
        }
        const n = cap(total);
        const id = `01gDEMO${sets.size + 1}`;
        sets.set(id, { n, make: (i) => buildRecord(key, defs, items, i, soql) });
        return pageOf(id, 0);
      }
      if ((m = /\/query\/(01gDEMO\d+)-(\d+)$/.exec(p)) && sets.has(m[1])) return pageOf(m[1], Number(m[2]));
      if (/\/query\/01gDEMOcut/.test(p)) throw fail("INVALID_QUERY_LOCATOR", "Invalid query locator");
      if (/\/sobjects\/?$/.test(p)) {
        return { sobjects: Object.entries(defs).map(([name, d]) => ({ name, label: d.label, queryable: true, custom: false })).concat(tooling ? [] : [{ name: "Region__c", label: "Region", queryable: true, custom: true }]) };
      }
      if ((m = /\/sobjects\/([A-Za-z0-9_]+)\/describe\/?$/.exec(p))) {
        const key = Object.keys(defs).find((k) => k.toLowerCase() === m[1].toLowerCase());
        if (!key) throw fail("NOT_FOUND", `The requested resource does not exist`, 404);
        const d = defs[key];
        return { name: key, label: d.label, fields: d.fields, childRelationships: d.children };
      }
      throw fail("NOT_FOUND", "The requested resource does not exist", 404);
    },
  };
}

/** Everything to show at the top of the demo page. */
export const DEMO_ORG = { name: "Demo org (made up)", host: "demo.my.salesforce.com" };
export const DEMO_HINTS = [
  "Run the example as it is: 60 made-up accounts, with the owner's name as its own column (Owner.Name).",
  "Add a child list: SELECT Id, Name, (SELECT Id, Name FROM Contacts) FROM Account LIMIT 10. Demo Account 5 has a child list that Salesforce cuts off; the page says so.",
  "A large result: SELECT Id, Name, Email, Account.Name FROM Contact reads 25,000 rows in steps, pauses at 10,000 and offers Read more. Press Stop while it reads to keep what was read.",
  "A count: SELECT COUNT() FROM Contact. A summary row (made-up numbers): SELECT COUNT(Id), MAX(Amount) FROM Opportunity. An aggregate with an alias: SELECT StageName, COUNT(Id) cnt, SUM(Amount) total FROM Opportunity GROUP BY StageName.",
  "A mistake Salesforce reports: SELECT Id, Nme FROM Account (the page marks the place and offers Name). Or a wrong object: SELECT Id FROM Acount.",
  "A query that is refused before any request is made: SELECT Id FROM Account FOR VIEW. Text in quotes is fine: SELECT Id FROM Account WHERE Name = 'For View'.",
  "Type SELECT Id, Ow in the box for field suggestions, or SELECT Id, Owner. for the owner's fields. After FROM, object names are suggested.",
  "Account 1 has quotes, an ampersand and non-English letters in its name; Account 2's name starts with = and Account 3's description has a line break: download the CSV to see how they come out.",
  "The demo does not apply WHERE or ORDER BY; it only answers the shape of the query. Switch to Setup data (Tooling API) and run SELECT Id, Name, ApiVersion FROM ApexClass.",
];


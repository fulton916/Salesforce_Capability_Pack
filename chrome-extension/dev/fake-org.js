// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// A fake Salesforce org in memory, for the offline tests and the demo of the change panel (dev/change-panel.html).
// It answers the few requests shared/org-write.js makes: describe, query, chatter/users/me, and the composite save. It talks to
// no network. Not part of the released extension (dev/ is left out of the zip). Synthetic data only.
import { SfApi } from "../shared/sfconn.js";

const pad = (n) => String(n).padStart(12, "0");
export const fakeId = (prefix, n) => `${prefix}${pad(n)}AAA`;
const stamp = (n) => new Date(Date.UTC(2026, 0, 1, 10, 0, 0) + n * 1000).toISOString().replace("Z", "+0000").replace(/\.000/, ".000");

const F = (name, label, type, extra = {}) => ({ name, label, type, updateable: true, createable: true, nillable: true, defaultedOnCreate: false, nameField: false, queryable: true, length: 0, ...extra });
export function fakeDescribe(name = "Account", label = "Account", prefix = "001", extra = {}) {
  return {
    name, label, keyPrefix: prefix, custom: /__c$/.test(name), customSetting: false, layoutable: true, queryable: true, updateable: true, createable: true,
    fields: [
      F("Id", "Account ID", "id", { updateable: false, createable: false, nillable: false }),
      F("Name", "Account Name", "string", { nameField: true, nillable: false, length: 80 }),
      F("Phone", "Phone", "phone", { length: 40 }),
      F("Industry", "Industry", "picklist"),
      F("AnnualRevenue", "Annual Revenue", "currency", { precision: 18, scale: 2 }),
      F("NumberOfEmployees", "Employees", "int", { precision: 8, scale: 0 }),
      F("Description", "Description", "textarea", { length: 32000 }),
      F("IsPartner", "Partner", "boolean", { nillable: false, defaultedOnCreate: true }),
      F("Tags__c", "Tags", "multipicklist"),
      F("RenewalDate__c", "Renewal Date", "date"),
      F("LastCall__c", "Last Call", "datetime"),
      F("Hour__c", "Hour", "time"),
      F("Ratio__c", "Ratio", "double", { precision: 5, scale: 2 }),
      F("OwnerId", "Owner ID", "reference", { nillable: false, defaultedOnCreate: true }),
      F("CreatedDate", "Created Date", "datetime", { updateable: false, createable: false }),
      F("LastModifiedDate", "Last Modified Date", "datetime", { updateable: false, createable: false }),
      F("SystemModstamp", "System Modstamp", "datetime", { updateable: false, createable: false }),
    ],
    ...extra,
  };
}

/** Builds the fake. Options:
 *    object: "Account" (the one data object it knows, besides any in `describes`), describes: { Name: describe }
 *    sandbox: true/false/"unreadable"   (Organization.IsSandbox)
 *    edition: "Developer Edition" (Organization.OrganizationType), trial: true (a TrialExpirationDate), noAccessRead: true (UserRecordAccess cannot be read)
 *    refuse(rec, values, kind) -> { statusCode, message, fields } | [that, that ...] | null   per-record rule, default: validation, required, lock
 *    script: [...]  one entry per composite request, in order: undefined/"ok" | "lose" (saved, answer lost) | "lose-unsaved" (not saved, answer lost)
 *                   | { http: 401, body } | { http: 500, text }
 *    beforeApply(n, records)  runs when request n arrives, before it is processed (a test can change a record "in between")
 *    noEdit: Set of Ids the user cannot edit. */
export function createFakeOrg(opts = {}) {
  const object = opts.object || "Account";
  const describes = { [object]: fakeDescribe(object, object, "001"), ...(opts.describes || {}) };
  const records = new Map();
  const log = [];
  const state = { clock: 1, user: opts.user || fakeId("005", 1), org: opts.orgId || fakeId("00D", 1), orgName: opts.orgName || "Acme Test Org", sandbox: opts.sandbox ?? true, sends: 0, nextId: 1000, script: [...(opts.script || [])], noEdit: opts.noEdit || new Set() };
  const addRecord = (values, id) => {
    const rec = { Id: id || fakeId("001", state.nextId++), Name: "Account", ...values, CreatedDate: stamp(0), LastModifiedDate: stamp(state.clock), SystemModstamp: stamp(state.clock++) };
    records.set(rec.Id, rec);
    return rec;
  };
  for (const v of opts.records || []) addRecord(v, v.Id);
  const defaultRefuse = (rec, values, kind) => {
    if ("Name" in values && (values.Name === null || values.Name === "")) return { statusCode: "REQUIRED_FIELD_MISSING", message: "Required fields are missing: [Name]", fields: ["Name"] };
    if (typeof values.Phone === "string" && values.Phone.startsWith("BAD")) return { statusCode: "FIELD_CUSTOM_VALIDATION_EXCEPTION", message: "Phone must be a real number.", fields: ["Phone"] };
    if (rec?.locked) return { statusCode: "ENTITY_IS_LOCKED", message: "entity is locked", fields: [] };
    if (kind === "create" && !values.Name) return { statusCode: "REQUIRED_FIELD_MISSING", message: "Required fields are missing: [Name]", fields: ["Name"] };
    return null;
  };
  const refuse = opts.refuse || defaultRefuse;
  const json = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => (typeof body === "string" ? body : JSON.stringify(body)) });
  const err = (status, message, errorCode = "ERROR") => json(status, [{ message, errorCode }]);

  function query(soql) {
    let m = /^SELECT (.+?) FROM (\w+)(?: WHERE (.*))?$/.exec(soql);
    if (!m) return err(400, `bad query ${soql}`, "MALFORMED_QUERY");
    const [, sel, from, where = ""] = m;
    const fields = sel.split(",").map((s) => s.trim());
    const ids = [...where.matchAll(/'([^']*)'/g)].map((x) => x[1]);
    let rows;
    if (from === "Organization") {
      if (state.sandbox === "unreadable") return err(403, "no access", "INSUFFICIENT_ACCESS");
      rows = [{ Id: state.org, Name: state.orgName, IsSandbox: state.sandbox === true, OrganizationType: opts.edition || "Enterprise Edition", TrialExpirationDate: opts.trial ? "2027-01-01T00:00:00.000+0000" : null }];
    } else if (from === "UserRecordAccess") {
      if (opts.noAccessRead) return err(400, "not supported", "INVALID_TYPE");
      rows = ids.slice(1).map((id) => ({ RecordId: id, HasEditAccess: !state.noEdit.has(id) }));
    } else if (describes[from]) {
      if (opts.failReads && state.sends >= opts.failReads.afterSends) return err(503, "down", "SERVER_UNAVAILABLE");
      for (const f of fields) if (!describes[from].fields.some((x) => x.name === f)) return err(400, `No such column ${f}`, "INVALID_FIELD");
      rows = ids.map((id) => [...records.values()].find((r) => r.Id.slice(0, 15) === id.slice(0, 15))).filter(Boolean)
        .map((r) => Object.fromEntries(fields.map((f) => [f, r[f] ?? null])));
    } else return err(400, `sObject type '${from}' is not supported`, "INVALID_TYPE");
    return json(200, { totalSize: rows.length, done: true, records: rows });
  }

  async function fetch(url, init = {}) {
    const u = new URL(url);
    const entry = { method: init.method || "GET", path: u.pathname, search: u.search, headers: init.headers || {}, body: init.body, signal: init.signal };
    log.push(entry);
    const p = u.pathname.replace(/^\/services\/data\/v\d+\.\d/, "");
    if (entry.method === "GET") {
      if (p.startsWith("/sobjects/") && p.endsWith("/describe/")) {
        const d = describes[p.split("/")[2]];
        return d ? json(200, d) : err(404, "The requested resource does not exist", "NOT_FOUND");
      }
      if (p === "/query/" || p === "/query") return query(u.searchParams.get("q"));
      if (p === "/chatter/users/me") return json(200, { id: state.user, username: "demo@example.test" });
      return err(404, `no such path ${p}`, "NOT_FOUND");
    }
    if (p !== "/composite/sobjects" || !["PATCH", "POST"].includes(entry.method)) return err(405, "method not allowed here", "METHOD_NOT_ALLOWED");
    const n = ++state.sends;
    const step = state.script.shift() ?? "ok";
    opts.beforeApply?.(n, records);
    if (step?.http) return json(step.http, step.text ?? step.body ?? [{ message: "refused", errorCode: "ERROR" }]);
    if (step === "lose-unsaved") throw new TypeError("Failed to fetch");
    const body = JSON.parse(init.body);
    const results = body.records.map((r) => {
      const { attributes, id, ...values } = r;
      if (entry.method === "PATCH") {
        const rec = records.get(id);
        if (!rec) return { id, success: false, errors: [{ statusCode: "ENTITY_IS_DELETED", message: "entity is deleted", fields: [] }] };
        const bad = refuse(rec, values, "update");
        if (bad) return { id, success: false, errors: [].concat(bad) };
        Object.assign(rec, values, { LastModifiedDate: stamp(state.clock), SystemModstamp: stamp(state.clock++) });
        return { id, success: true, errors: [] };
      }
      const bad = refuse(null, values, "create");
      if (bad) return { id: null, success: false, errors: [].concat(bad) };
      return { id: addRecord(values).Id, success: true, errors: [] };
    });
    if (step === "lose") throw new TypeError("Failed to fetch");
    return json(200, results);
  }

  const api = new SfApi({ apiHost: "fake.my.salesforce.com", sessionId: "fake-session", fetchImpl: fetch, base: "https://fake.my.salesforce.com" });
  return { api, fetch, records, log, state, addRecord, describes, sends: () => log.filter((l) => l.method !== "GET") };
}

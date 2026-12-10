// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The ONLY code in the extension that can send a change to a Salesforce org. Everything else only reads.
//
// What can be sent (two fixed requests, built in `sendBatch` below, nothing else; tests scan every source file for this):
//   - update existing records: PATCH <org>/services/data/vNN.N/composite/sobjects
//   - create records:          POST  to the same address
//   both with allOrNone false, at most 200 records, and the header `Sforce-Auto-Assign: FALSE` (without it Salesforce runs
//   assignment rules on leads, cases and accounts saved through the API and silently changes their owners). No duplicate-rule
//   bypass and no truncation header is sent. There is no delete, upsert, deploy, Apex or Tooling call, and no way to pass in
//   an address, method or header.
// Before anything is sent:
//   - the switch "Allow changes to Salesforce" (Settings) is read again, right before EVERY request. Off or unreadable: nothing is sent.
//   - the object must not be on the block list (`blockedReason`, which fails closed) and must be updateable/createable in its
//     describe; each field must exist in the describe and be updateable/createable; Ids must look like Ids of that object.
//   - a change goes through steps that cannot be skipped: `planUpdate` / `planCreate` (preview: reads the records now, works out
//     old and new value, at most 2,000 records) produce a plan, remembered here in a module-private WeakMap. `savePlan` accepts only
//     such a plan, once, and only with the typed confirmation (the number of records; for an org that is not a sandbox, the org's
//     name too). A copy, a hand-made object or a plan used before is refused. Only one run at a time.
//   - per group of 200: the records are read again; any record whose value for a field being changed, or whose
//     SystemModstamp/LastModifiedDate, differs from the preview is not sent. The signed-in user and org must be the preview's.
// After a send nothing is ever retried. An answer that never arrives is reported as unknown (updates are read again to find out).
// Stops: three groups in a row with problems, an expired login, a lost connection, the switch turned off, the Stop button.
//
// Named exceptions: later pieces add fixed named actions (unfreeze a user, add to Einstein Activity Capture) in NAMED_ACTIONS.
// None exist today, so `action` is always refused.

import { readAllowChanges } from "./menu-settings.js";
import { currentUserId } from "./current-user.js";
import { chunk, soqlString } from "./sfconn.js";

export const MAX_PER_REQUEST = 200;
export const MAX_PER_RUN = 2000;
export const STOP_AFTER_BAD_GROUPS = 3;
export const NAMED_ACTIONS = Object.freeze({}); // name -> { object, kind, fields }; empty on purpose

export class WriteError extends Error {
  constructor(code, plain) { super(plain); this.code = code; this.plain = plain; }
}

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const VERSION = /^\d{2}\.\d$/;

// ---------- the block list ----------
// Objects that hold setup, access, security or sync settings are never changed here. Two layers, both must pass:
// (1) names that are blocked whatever the describe says; (2) positive evidence that this is an ordinary data object:
// the describe says it is `layoutable` (it has page layouts, which setup objects do not) and queryable, is not a custom
// setting, and a custom object is a plain `__c`. Anything that cannot be judged (no describe, a property missing) is blocked.
const BLOCK_START = /^(User|Profile|Permission|Group|Queue|Role|Territory|Connected|OAuth|Oauth|Named|External|Auth|Apex|Flow|Setup|Metadata|Login|Email|Calendar|Einstein|Eac|ActivityCapture|Sync|Organization|Network|Site|Community|Domain|Package|Installed|Certificate|Remote|Cors|Csp|Trigger|Sandbox|Session|Token|Audit|Custom(Permission|Object|Field|Tab|Label)|Business(Process|Hours)|Record(Type|Action)|Lightning|Standard|Report|Dashboard|Folder|Content(Workspace|Document|Asset)|Data(Category|Source)|Sso|Saml|Identity|Multi|Sharing|Assignment|Escalation|Queue)/;
const BLOCK_ANYWHERE = /(Share$|ShareGroup|Credential|OAuth|ConnectedApp|Login|Territory|Permission|PermSet|Profile|Apex|FlowDef|FlowVersion|FlowInterview|Metadata|Setup|AuthProvider|AuthConfig|AuthSession|Sso|Saml|Token|Certificate|EmailServices|ExternalDataSource|ChangeEvent$|History$|Feed$|UserRole|GroupMember|QueueSobject|Sync|Calendar)/;
const BLOCK_SUFFIX = /(__mdt|__e|__b|__x|__ka|__kav|__Share|__ChangeEvent|__History|__Feed)$/;

/** Why this object can never be changed here judging by its name alone, or null. A custom `__c` object is judged by its describe
 *  only (an admin's "Site_Visit__c" is data); every other name is checked against the lists above. */
export function blockedByName(object) {
  if (typeof object !== "string" || !NAME.test(object) || object.length > 80) return "that is not a plain object name";
  if (BLOCK_SUFFIX.test(object)) return "it is a setup, event, share or history object";
  if (!/__c$/.test(object) && (BLOCK_START.test(object) || BLOCK_ANYWHERE.test(object))) return "it holds users, access, sharing, setup or sync settings";
  return null;
}

/** Why this object can never be changed here, or null when it may be. `describe` is the object's describe result (or undefined). */
export function blockedReason(object, describe) {
  const early = blockedByName(object);
  if (early) return early;
  if (!describe || typeof describe !== "object" || describe.name !== object) return "its description could not be read, so it cannot be judged";
  if (describe.customSetting === true) return "it is a custom setting";
  if (describe.layoutable !== true) return "it does not look like an ordinary data object (no page layouts), so it is treated as a setup object";
  if (describe.queryable !== true) return "it cannot be read, so a change cannot be checked";
  if (describe.custom === true && !/__c$/.test(object)) return "it is a custom object of an unusual kind";
  if (describe.custom !== true && /__c$/.test(object)) return "it is named like a custom object but is not one";
  if (!Array.isArray(describe.fields) || !describe.fields.length) return "its fields could not be read";
  return null;
}

// ---------- comparing values ----------
const isEmpty = (v) => v === null || v === undefined || v === "";
const NUMERIC = new Set(["double", "currency", "percent", "int", "long"]);
export function toNumber(v) {
  if (typeof v === "number") return v;
  if (typeof v !== "string") return NaN;
  const s = v.trim().replace(/^(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?)$/, (m) => m.replace(/,/g, ""));
  return s === "" ? NaN : Number(s);
}
const toBool = (v) => (typeof v === "boolean" ? v : typeof v === "string" && /^(true|false)$/i.test(v.trim()) ? v.trim().toLowerCase() === "true" : null);
function toMs(v) {
  let s = String(v).trim().replace(/^(\d{4}-\d{2}-\d{2}) /, "$1T").replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += "T00:00:00Z";
  else if (!/(Z|[+-]\d{2}:\d{2})$/i.test(s)) s += "Z";
  return Date.parse(s);
}
const dateOnly = (v) => { const s = String(v).trim(); return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : (Number.isNaN(toMs(s)) ? s : new Date(toMs(s)).toISOString().slice(0, 10)); };
function timeKey(v) {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?/.exec(String(v).trim());
  return m ? ((+m[1] * 60 + +m[2]) * 60 + +(m[3] || 0)) * 1000 + +String(m[4] || "0").padEnd(3, "0") : String(v);
}
const pickSet = (v) => [...new Set(String(v).split(";").map((x) => x.trim()).filter(Boolean))].sort().join(";");

/** True when two values mean the same for a field of this describe type (number formats, date-time notation, empty versus null,
 *  multi-select order, 15 versus 18 character Ids, line breaks). */
export function sameValue(type, a, b) {
  if (isEmpty(a) || isEmpty(b)) return isEmpty(a) && isEmpty(b);
  if (NUMERIC.has(type)) { const x = toNumber(a), y = toNumber(b); return Number.isFinite(x) && Number.isFinite(y) ? x === y : String(a) === String(b); }
  if (type === "boolean") return toBool(a) !== null && toBool(a) === toBool(b);
  if (type === "date") return dateOnly(a) === dateOnly(b);
  if (type === "datetime") { const x = toMs(a), y = toMs(b); return Number.isNaN(x) || Number.isNaN(y) ? String(a) === String(b) : x === y; }
  if (type === "time") return timeKey(a) === timeKey(b);
  if (type === "multipicklist") return pickSet(a) === pickSet(b);
  if (type === "reference" || type === "id") return String(a).slice(0, 15) === String(b).slice(0, 15);
  if (type === "textarea") return String(a).replace(/\r\n?/g, "\n") === String(b).replace(/\r\n?/g, "\n");
  return String(a) === String(b);
}

export const showValue = (v) => (v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** A value as the caller gave it, made ready to send for a field. {ok:true, value} or {ok:false, why}. */
function prepare(f, v) {
  if (isEmpty(v)) return f.nillable === false && f.type !== "boolean" ? { ok: false, why: `${f.label} cannot be empty` } : { ok: true, value: null };
  const t = f.type;
  if (NUMERIC.has(t)) { const n = toNumber(v); return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, why: `${f.label} needs a number, not "${String(v).slice(0, 40)}"` }; }
  if (t === "boolean") { const b = toBool(v); return b === null ? { ok: false, why: `${f.label} needs true or false` } : { ok: true, value: b }; }
  if (t === "date" || t === "datetime") {
    const ms = toMs(v);
    if (Number.isNaN(ms)) return { ok: false, why: `${f.label} is not a date` };
    return { ok: true, value: t === "date" ? dateOnly(v) : /(Z|[+-]\d{2}:?\d{2})$/i.test(String(v).trim()) ? String(v).trim() : new Date(ms).toISOString() };
  }
  if (t === "multipicklist") return { ok: true, value: Array.isArray(v) ? v.join(";") : String(v) };
  const s = String(v);
  if (f.length > 0 && /^(string|textarea|url|email|phone|picklist|combobox)$/.test(t) && s.length > f.length) return { ok: false, why: `${f.label} is longer than the ${f.length} characters it allows (this tool never shortens a value)` };
  return { ok: true, value: s };
}

// ---------- plain words for Salesforce's refusals ----------
const WORDS = {
  REQUIRED_FIELD_MISSING: "A required field is empty.",
  FIELD_CUSTOM_VALIDATION_EXCEPTION: "A validation rule or custom check in your org refused this change.",
  ENTITY_IS_LOCKED: "The record is locked (for example it is waiting in an approval, or someone is saving it). Try again later.",
  UNABLE_TO_LOCK_ROW: "The record was busy (another save was using it). Try again later.",
  DUPLICATES_DETECTED: "A duplicate rule in your org refused this save because it found a record that looks the same. This tool does not get around duplicate rules.",
  INSUFFICIENT_ACCESS_OR_READONLY: "You do not have permission to change this record.",
  INSUFFICIENT_ACCESS_ON_CROSS_REFERENCE_ENTITY: "You do not have permission to use a record that one of the values points to.",
  STRING_TOO_LONG: "A value is too long for its field. This tool never shortens a value.",
  INVALID_OR_NULL_FOR_RESTRICTED_PICKLIST: "A value is not one the field allows.",
  ENTITY_IS_DELETED: "The record has been deleted.",
  INVALID_CROSS_REFERENCE_KEY: "A value points to a record that does not exist or cannot be used here.",
  CANNOT_INSERT_UPDATE_ACTIVATE_ENTITY: "Something in your org (a trigger, flow or process) stopped this save.",
  STORAGE_LIMIT_EXCEEDED: "Your org has run out of storage.",
  REQUEST_LIMIT_EXCEEDED: "Your org has reached its API limit for now.",
};
const wordsFor = (code) => WORDS[code] || "Salesforce refused this record.";

// ---------- reading ----------
const fieldMap = (desc) => new Map(desc.fields.map((f) => [f.name, f]));
const key15 = (id) => String(id).slice(0, 15);
const SOQL_FIELD = (n) => NAME.test(n);

async function readRecords(api, object, ids, fields) {
  const out = new Map();
  for (const part of chunk(ids, 100)) {
    const { records } = await api.query(`SELECT ${fields.join(", ")} FROM ${object} WHERE Id IN (${part.map(soqlString).join(", ")})`);
    for (const r of records) out.set(key15(r.Id), r);
  }
  return out;
}

async function identityNow(api) {
  const user = (await currentUserId(api)).id;
  let org = null;
  try { org = (await api.query("SELECT Id, Name, IsSandbox FROM Organization")).records[0] || null; } catch { /* org stays unknown */ }
  return { userId: user, orgId: org?.Id ?? null, orgName: org?.Name ?? null, isSandbox: org ? org.IsSandbox === true : false, orgKnown: !!org };
}

// ---------- plans ----------
const PLANS = new WeakMap(); // public plan -> private state. A plan not in here was not made by a preview.
let activeRun = false;

function deepFreeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) { Object.freeze(o); for (const k of Object.keys(o)) deepFreeze(o[k]); }
  return o;
}
const hostOf = (api) => { try { return new URL(api.base).host; } catch { return String(api.base || "this org"); } };

async function begin(api, kind, object, count, action) {
  if (!(await readAllowChanges())) throw new WriteError("SWITCH_OFF", "Changes to Salesforce are turned off. Turn them on in the extension's Settings first.");
  if (action !== undefined && action !== null) {
    if (!Object.prototype.hasOwnProperty.call(NAMED_ACTIONS, action)) throw new WriteError("UNKNOWN_ACTION", "That kind of change is not available.");
  }
  if (!VERSION.test(String(api.apiVersion))) throw new WriteError("BAD_VERSION", "The API version is not one this tool can write with.");
  if (!Number.isInteger(count) || count < 1) throw new WriteError("NOTHING", "There is nothing to change.");
  if (count > MAX_PER_RUN) throw new WriteError("TOO_MANY", `At most ${MAX_PER_RUN.toLocaleString("en-US")} records can be changed in one run, and this has ${count.toLocaleString("en-US")}. Split the list into parts of ${MAX_PER_RUN.toLocaleString("en-US")} or fewer and run them one after the other.`);
  const early = blockedByName(object);
  if (early) throw new WriteError("BLOCKED_OBJECT", `Records of ${typeof object === "string" ? object.slice(0, 60) : "that object"} cannot be changed with this tool: ${early}.`);
  let desc;
  try { desc = await api.describe(object); } catch { desc = undefined; }
  const why = blockedReason(object, desc);
  if (why) throw new WriteError("BLOCKED_OBJECT", `Records of ${typeof object === "string" ? object : "that object"} cannot be changed with this tool: ${why}.`);
  if (kind === "update" ? desc.updateable !== true : desc.createable !== true) throw new WriteError("NOT_ALLOWED", `${desc.label || object} records cannot be ${kind === "update" ? "updated" : "created"} through the API.`);
  return desc;
}

function checkFields(desc, kind, names) {
  const fields = fieldMap(desc);
  for (const n of names) {
    const f = typeof n === "string" && NAME.test(n) ? fields.get(n) : null;
    if (!f) throw new WriteError("BAD_FIELD", `${String(n).slice(0, 60)} is not a field of ${desc.label || desc.name}.`);
    if (kind === "update" ? f.updateable !== true : f.createable !== true) throw new WriteError("BAD_FIELD", `${f.label} (${f.name}) cannot be ${kind === "update" ? "changed" : "set on a new record"}: Salesforce does not allow it.`);
    if (/^(base64|address|location|anyType|complexvalue)$/.test(f.type)) throw new WriteError("BAD_FIELD", `${f.label} is a kind of field this tool does not change.`);
  }
  return fields;
}

function finishPlan(api, kind, object, desc, ident, rows, snaps, fieldNames) {
  const sendable = rows.filter((r) => r.status === "change").length;
  const orgName = ident.orgKnown && ident.orgName ? ident.orgName : hostOf(api);
  const plan = deepFreeze({
    kind, object, objectLabel: desc.label || object, apiVersion: api.apiVersion,
    org: { id: ident.orgId, name: orgName, isSandbox: ident.isSandbox === true, known: ident.orgKnown },
    user: { id: ident.userId },
    rows,
    counts: { total: rows.length, toSave: sendable, unchanged: rows.filter((r) => r.status === "unchanged").length, blocked: rows.filter((r) => r.status === "blocked").length },
    confirm: { count: sendable, needsOrgName: ident.isSandbox !== true, orgName, orgNameKind: ident.orgKnown && ident.orgName ? "name" : "address" },
  });
  PLANS.set(plan, { api, kind, object, desc, ident, rows, snaps, fieldNames, used: false });
  return plan;
}

/** PREVIEW of an update. `changes`: [{ id, values: { FieldApiName: newValue } }], one object per run.
 *  Returns a plan (frozen). Throws WriteError for the whole run (switch off, blocked object, bad field, too many records). */
export async function planUpdate(api, { object, changes, action } = {}) {
  if (!Array.isArray(changes)) throw new WriteError("NOTHING", "There is nothing to change.");
  const desc = await begin(api, "update", object, changes.length, action);
  const names = [...new Set(changes.flatMap((c) => Object.keys(c?.values || {})))];
  const fields = checkFields(desc, "update", names);
  if (!names.length) throw new WriteError("NOTHING", "There is nothing to change.");
  const seen = new Set();
  for (const c of changes) {
    if (typeof c?.id !== "string" || !ID.test(c.id)) throw new WriteError("BAD_ID", `${String(c?.id).slice(0, 30)} is not a Salesforce record Id.`);
    const prefix = desc.keyPrefix;
    if (prefix && c.id.slice(0, 3) !== prefix) throw new WriteError("BAD_ID", `${c.id} is not the Id of a ${desc.label || object} record.`);
    if (seen.has(key15(c.id))) throw new WriteError("BAD_ID", `The record ${c.id} appears twice.`);
    seen.add(key15(c.id));
  }
  const ident = await identityNow(api).catch(() => { throw new WriteError("NO_IDENTITY", "Could not tell who is signed in to which org, so nothing can be saved. Reload the Salesforce tab and try again."); });
  const nameField = desc.fields.find((f) => f.nameField === true && f.queryable !== false)?.name;
  const stamps = ["SystemModstamp", "LastModifiedDate"].filter((n) => fields.has(n));
  const readFields = [...new Set(["Id", nameField, ...stamps, ...names].filter(Boolean))];
  if (!readFields.every(SOQL_FIELD)) throw new WriteError("BAD_FIELD", "A field name is not a plain API name.");
  const current = await readRecords(api, object, changes.map((c) => c.id), readFields);
  let access = new Map(); // key15 -> HasEditAccess, only where it can be read
  try {
    for (const part of chunk(changes.map((c) => c.id), MAX_PER_REQUEST)) {
      const { records } = await api.query(`SELECT RecordId, HasEditAccess FROM UserRecordAccess WHERE UserId = ${soqlString(ident.userId)} AND RecordId IN (${part.map(soqlString).join(", ")})`);
      for (const r of records) access.set(key15(r.RecordId), r.HasEditAccess === true);
    }
  } catch { access = new Map(); }
  const rows = [], snaps = [];
  changes.forEach((c, index) => {
    const rec = current.get(key15(c.id));
    const row = { index, id: c.id, name: rec ? showValue(rec[nameField] ?? rec.Id) : c.id, status: "change", reason: "", fields: [] };
    let snap = null;
    if (!rec) { row.status = "blocked"; row.reason = "Not found (it may be deleted, or you cannot see it)."; }
    else if (access.get(key15(c.id)) === false) { row.status = "blocked"; row.reason = "You do not have edit access to this record."; }
    else {
      snap = { values: {}, stamps: Object.fromEntries(stamps.map((s) => [s, rec[s]])) };
      for (const n of Object.keys(c.values || {})) {
        const f = fields.get(n);
        const p = prepare(f, c.values[n]);
        if (!p.ok) { row.status = "blocked"; row.reason = p.why + "."; row.fields = []; break; }
        snap.values[n] = rec[n];
        if (!sameValue(f.type, rec[n], p.value)) row.fields.push({ field: n, label: f.label, type: f.type, old: rec[n] ?? null, new: p.value, oldText: showValue(rec[n]), newText: showValue(p.value) });
      }
      if (row.status === "change" && !row.fields.length) { row.status = "unchanged"; row.reason = "Already has these values."; }
    }
    rows.push(row);
    snaps.push(snap);
  });
  return finishPlan(api, "update", object, desc, ident, rows, snaps, names);
}

/** PREVIEW of a create. `records`: [{ FieldApiName: value }]. Nothing is read from the org except who and where. */
export async function planCreate(api, { object, records, action } = {}) {
  if (!Array.isArray(records)) throw new WriteError("NOTHING", "There is nothing to create.");
  const desc = await begin(api, "create", object, records.length, action);
  const names = [...new Set(records.flatMap((r) => Object.keys(r || {})))];
  const fields = checkFields(desc, "create", names);
  if (!names.length) throw new WriteError("NOTHING", "There is nothing to create.");
  const ident = await identityNow(api).catch(() => { throw new WriteError("NO_IDENTITY", "Could not tell who is signed in to which org, so nothing can be saved. Reload the Salesforce tab and try again."); });
  const required = desc.fields.filter((f) => f.createable === true && f.nillable === false && f.defaultedOnCreate !== true && f.type !== "boolean");
  const rows = records.map((r, index) => {
    const row = { index, id: null, name: `New ${desc.label || object} ${index + 1}`, status: "change", reason: "", fields: [] };
    for (const n of Object.keys(r || {})) {
      const f = fields.get(n);
      const p = prepare(f, r[n]);
      if (!p.ok) { row.status = "blocked"; row.reason = p.why + "."; row.fields = []; return row; }
      if (p.value !== null) row.fields.push({ field: n, label: f.label, type: f.type, old: null, new: p.value, oldText: "", newText: showValue(p.value) });
    }
    const missing = required.filter((f) => !row.fields.some((x) => x.field === f.name));
    if (missing.length) { row.status = "blocked"; row.reason = `Required: ${missing.map((f) => f.label).join(", ")}.`; row.fields = []; }
    else if (!row.fields.length) { row.status = "blocked"; row.reason = "No values to save."; }
    const named = row.fields.find((x) => x.field === desc.fields.find((f) => f.nameField === true)?.name);
    if (named) row.name = named.newText;
    return row;
  });
  return finishPlan(api, "create", object, desc, ident, rows, rows.map(() => null), names);
}

// ---------- confirmation ----------
/** Whether what the person typed is right for this plan. `typed`: { count, orgName } (strings). Pure; the panel calls it to
 *  enable the Save button and `savePlan` calls it again. The number must match exactly (spaces around it are ignored);
 *  the org name ignores case and spaces around it, and is needed unless the org is a sandbox. */
export function checkConfirmation(plan, typed) {
  const st = PLANS.get(plan);
  const problems = [];
  if (!st) return { ok: false, countOk: false, nameOk: false, problems: ["This is not a plan made by a preview."] };
  const countOk = typeof typed?.count === "string" && typed.count.trim() === String(plan.confirm.count);
  if (!countOk) problems.push(`Type ${plan.confirm.count} (the number of records) to confirm.`);
  const nameOk = !plan.confirm.needsOrgName || (typeof typed?.orgName === "string" && typed.orgName.trim() !== "" && typed.orgName.trim().toLowerCase() === plan.confirm.orgName.trim().toLowerCase());
  if (!nameOk) problems.push(`Type the org's ${plan.confirm.orgNameKind} (${plan.confirm.orgName}) to confirm.`);
  if (plan.confirm.count < 1) problems.push("There is nothing to save.");
  return { ok: countOk && nameOk && plan.confirm.count >= 1, countOk, nameOk, problems };
}

// ---------- the one place a change is sent ----------
async function sendBatch(api, kind, records, timeoutMs) {
  const url = `${api.base}/services/data/v${api.apiVersion}/composite/sobjects`;
  const headers = { Authorization: `Bearer ${api.sessionId}`, "Content-Type": "application/json", Accept: "application/json", "Sforce-Auto-Assign": "FALSE" };
  const body = JSON.stringify({ allOrNone: false, records });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  api.calls = (api.calls || 0) + 1;
  try {
    const res = kind === "update"
      ? await api.fetch(url, { method: "PATCH", headers, body, signal: ctl.signal })
      : await api.fetch(url, { method: "POST", headers, body, signal: ctl.signal });
    return { status: res.status, text: await res.text() };
  } finally { clearTimeout(timer); }
}

const REFUSED_WHOLE = new Set([400, 403, 404, 405, 413, 415]);
/** What an answer means: results (one per record), refused (the whole request, nothing saved), expired (login), or unknown. */
function classify(answer, n) {
  if (answer.status === 401) return { kind: "expired" };
  let body = null;
  try { body = answer.text ? JSON.parse(answer.text) : null; } catch { /* unreadable */ }
  if (answer.status >= 200 && answer.status < 300 && Array.isArray(body) && body.length === n && body.every((x) => x && typeof x === "object" && typeof x.success === "boolean")) return { kind: "results", results: body };
  if (REFUSED_WHOLE.has(answer.status) && Array.isArray(body) && body.length && body.every((x) => x && typeof x.errorCode === "string")) return { kind: "refused", error: body[0] };
  return { kind: "unknown" };
}

const blank = (st) => st.rows.map((r) => ({
  index: r.index, id: r.id, name: r.name, newId: null, fields: r.fields,
  status: r.status === "change" ? "notsent" : "skipped", reason: r.status === "change" ? "Not sent." : r.reason, message: "", salesforceFields: [],
}));
const tally = (rows) => {
  const s = { total: rows.length, saved: 0, failed: 0, changed: 0, unknown: 0, skipped: 0, notsent: 0 };
  for (const r of rows) s[r.status]++;
  return s;
};

/** SAVE a plan made by `planUpdate` / `planCreate`. `typed` is what the person typed ({count, orgName}).
 *  options: onProgress(info), shouldStop() (the Stop button), timeoutMs. Resolves to { rows, summary, stopped } and never retries a send.
 *  Throws WriteError before anything happens if the plan is not a preview's, was used, another run is going, or the confirmation is wrong. */
export async function savePlan(plan, typed, { onProgress, shouldStop, timeoutMs = 120000 } = {}) {
  const st = PLANS.get(plan);
  if (!st) throw new WriteError("NOT_A_PLAN", "This change did not come from a preview, so it will not be saved.");
  if (st.used) throw new WriteError("PLAN_USED", "This preview was already used. Make a new preview to save again.");
  if (activeRun) throw new WriteError("RUN_ACTIVE", "A save is already running. Wait for it to finish.");
  const c = checkConfirmation(plan, typed);
  if (!c.ok) throw new WriteError("NOT_CONFIRMED", c.problems.join(" "));
  st.used = true; // from here to the first await nothing can interleave: a second call stops at the checks above
  activeRun = true;
  try { return await run(st, plan, { onProgress, shouldStop, timeoutMs }); } finally { activeRun = false; }
}

async function run(st, plan, { onProgress, shouldStop, timeoutMs }) {
  const { api, kind, object, desc } = st;
  const out = blank(st);
  const todo = chunk(st.rows.filter((r) => r.status === "change").map((r) => r.index), MAX_PER_REQUEST);
  let stopped = null, badInARow = 0, settled = out.filter((r) => r.status === "skipped").length;
  const say = (extra = {}) => { try { onProgress?.({ done: settled, total: out.length, groups: todo.length, ...extra, summary: tally(out) }); } catch { /* a bad listener must not stop a save */ } };
  const setRows = (idxs, status, reason, extra = {}) => { for (const i of idxs) { Object.assign(out[i], { status, reason }, extra); } };
  const stamps = ["SystemModstamp", "LastModifiedDate"].filter((n) => desc.fields.some((f) => f.name === n));
  const types = new Map(desc.fields.map((f) => [f.name, f.type]));
  const stop = (why, from) => { stopped = why; for (const g of todo.slice(from)) setRows(g.filter((i) => out[i].status === "notsent"), "notsent", `Not sent: ${why}`); };
  say({ phase: "start" });
  for (let gi = 0; gi < todo.length; gi++) {
    const idxs = todo[gi];
    if (shouldStop?.() === true) { stop("you pressed Stop", gi); break; }
    if (!(await readAllowChanges())) { stop("changes to Salesforce were turned off in Settings", gi); break; }
    let ident = null;
    try { ident = await identityNow(api); } catch { /* handled below */ }
    if (!ident || ident.userId !== st.ident.userId || (st.ident.orgId !== null && ident.orgId !== st.ident.orgId)) {
      stop(ident ? "the signed-in user or the org is not the one from the preview" : "could not tell who is signed in", gi); break;
    }
    let send = idxs;
    if (kind === "update") {
      let now;
      try { now = await readRecords(api, object, idxs.map((i) => st.rows[i].id), ["Id", ...stamps, ...st.fieldNames]); } catch { stop("the records could not be read again before saving", gi); break; }
      send = [];
      for (const i of idxs) {
        const rec = now.get(key15(st.rows[i].id)), snap = st.snaps[i];
        let reason = null;
        if (!rec) reason = "The record can no longer be found.";
        else if (st.rows[i].fields.some((f) => !sameValue(types.get(f.field), rec[f.field], snap.values[f.field])) || stamps.some((s) => !sameValue("datetime", rec[s], snap.stamps[s]))) reason = "Changed by someone since the preview, not saved.";
        if (reason) setRows([i], reason.startsWith("Changed") ? "changed" : "failed", reason); else send.push(i);
      }
    }
    let bad = idxs.some((i) => out[i].status === "changed" || out[i].status === "failed");
    if (send.length) {
      const records = send.map((i) => {
        const r = st.rows[i], rec = { attributes: { type: object } };
        if (kind === "update") rec.id = r.id;
        for (const f of r.fields) rec[f.field] = f.new;
        return rec;
      });
      if (!(await readAllowChanges())) { setRows(send, "notsent", "Not sent: changes to Salesforce were turned off in Settings."); stop("changes to Salesforce were turned off in Settings", gi + 1); settled += idxs.length; say(); break; }
      let answer = null;
      try { answer = await sendBatch(api, kind, records, timeoutMs); } catch { /* the answer never came or could not be read */ }
      const verdict = answer ? classify(answer, records.length) : { kind: "unknown" };
      if (verdict.kind === "results") {
        send.forEach((i, k) => {
          const res = verdict.results[k], err = res.errors?.[0];
          if (res.success) setRows([i], "saved", kind === "update" ? "Saved." : "Created.", { newId: kind === "create" ? res.id ?? null : null });
          else { bad = true; setRows([i], "failed", wordsFor(err?.statusCode), { message: String(err?.message ?? "").slice(0, 400), salesforceFields: Array.isArray(err?.fields) ? err.fields.map(String) : [] }); }
        });
      } else if (verdict.kind === "refused") {
        bad = true;
        setRows(send, "failed", `Salesforce refused the whole request, nothing in this group was saved. ${wordsFor(verdict.error.errorCode)}`, { message: String(verdict.error.message ?? "").slice(0, 400) });
      } else if (verdict.kind === "expired") {
        setRows(send, "failed", "Your Salesforce login has expired, nothing in this group was saved. Reload the Salesforce tab and make a new preview.");
        stop("your Salesforce login expired", gi + 1); settled += idxs.length; say(); break;
      } else {
        await settleUnknown(st, out, send, types, timeoutMs);
        stop("the answer from Salesforce did not arrive or could not be read, so the rest was not sent", gi + 1); settled += idxs.length; say(); break;
      }
    }
    settled += idxs.length;
    badInARow = bad ? badInARow + 1 : 0;
    say({ phase: "group", group: gi + 1 });
    if (badInARow >= STOP_AFTER_BAD_GROUPS) { stop(`${STOP_AFTER_BAD_GROUPS} groups in a row had problems`, gi + 1); break; }
  }
  say({ phase: "end" });
  return deepFreeze({ kind, object, rows: out, summary: tally(out), stopped });
}

const UNKNOWN_UPDATE = "We do not know whether this was saved: the answer from Salesforce did not arrive or could not be read.";
const UNKNOWN_CREATE = "We do not know whether this was created: the answer from Salesforce did not arrive or could not be read. Nothing was sent again. Look in Salesforce for it before you try again, or it may be created twice.";

/** After a send whose answer was lost: for updates read the records again and say what is there now; for creates just say it is unknown. */
async function settleUnknown(st, out, idxs, types, timeoutMs) {
  if (st.kind !== "update") { for (const i of idxs) Object.assign(out[i], { status: "unknown", reason: UNKNOWN_CREATE }); return; }
  let now = null;
  try { now = await readRecords(st.api, st.object, idxs.map((i) => st.rows[i].id), ["Id", ...st.fieldNames]); } catch { /* cannot find out */ }
  for (const i of idxs) {
    const rec = now?.get(key15(st.rows[i].id)), fs = st.rows[i].fields;
    if (rec && fs.every((f) => sameValue(types.get(f.field), rec[f.field], f.new))) Object.assign(out[i], { status: "saved", reason: "Saved (found by reading the record again, because Salesforce's answer did not arrive)." });
    else if (rec && fs.every((f) => sameValue(types.get(f.field), rec[f.field], f.old))) Object.assign(out[i], { status: "unknown", reason: `${UNKNOWN_UPDATE} It still has the old values now; it may not have been saved, or the save may still be arriving. Check again in a minute before you try again.` });
    else Object.assign(out[i], { status: "unknown", reason: `${UNKNOWN_UPDATE} ${now ? "It has different values now." : "It could not be read again either."} Check it in Salesforce.` });
  }
}

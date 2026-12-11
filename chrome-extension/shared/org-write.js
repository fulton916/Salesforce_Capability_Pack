// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The ONLY code in the extension that can send a change to a Salesforce org. Everything else only reads.
//
// What can be sent (two fixed requests, built in `sendBatch` below, nothing else; tests scan every source file for this):
//   - update existing records: PATCH <org>/services/data/vNN.N/composite/sobjects
//   - create records:          POST  to the same address
//   both with allOrNone false, at most 200 records, and the header `Sforce-Auto-Assign: FALSE` (without it Salesforce runs
//   assignment rules on leads, cases and accounts saved through the API and silently changes their owners. Proven in a
//   developer org: without the header an update of only a case's description moved the case to a queue). No duplicate-rule
//   bypass and no truncation header is sent. There is no delete, upsert, deploy, Apex or Tooling call, and no way to pass in
//   an address, method or header.
// What the caller gives is read ONCE, as the first thing a preview does (before any wait): the object, the action and every
//   record are copied into plain frozen data (strings, numbers, true/false, empty, a list of strings for a multi-select);
//   anything else (an object, a function, a getter, a symbol) is refused. Everything after that uses the copy only. The
//   connection (address, login, API version, fetch function) is read once too and kept privately; the address must be a
//   Salesforce host over https (or the dev server's own address outside the extension). The describe is read through that
//   private connection, never from the caller's cache.
// Before anything is sent:
//   - the switch "Allow changes to Salesforce" (Settings) is read again, right before EVERY request. Off or unreadable: nothing is sent.
//   - the object must be on the allow list (a short frozen list of ordinary standard objects, or a plain `__c`; `blockedReason`,
//     which fails closed) and be updateable/createable in its describe; each field must exist in the describe and be updateable/createable; Ids must look like Ids of that object.
//   - a change goes through steps that cannot be skipped: `planUpdate` / `planCreate` (preview: reads the records now, works out
//     old and new value, at most 2,000 records) produce a plan, remembered here in a module-private WeakMap. `savePlan` accepts only
//     such a plan, once, and only with the typed confirmation (the number of records; for an org that is not a sandbox, the org's
//     name too). A copy, a hand-made object or a plan used before is refused. Only one run at a time.
//   - right before each request it is built again from the plan's own rows and checked: same object, every Id one the preview
//     showed, every field one that was checked, at most 200 records, at most 2,000 in the run. If not, nothing is sent.
//   - per group of 200: the records are read again; any record whose value for a field being changed, or whose
//     SystemModstamp/LastModifiedDate, differs from the preview is not sent. The signed-in user and org must be the preview's.
// Every request (reads and sends) is made with `redirect: "error"`, so a redirect is never followed.
// After a send nothing is ever retried. An answer that never arrives is reported as unknown (updates are read again to find out).
// Stops: three groups in a row with problems, an expired login, a lost connection, the switch turned off, the Stop button.
//
// Named actions (NAMED_ACTIONS, plain frozen data; that table is the whole list of what each action may do): the only way to change an
//   object that is not on the allow list. Three exist:
//   On UserLogin (key prefix 0Yw), the record that holds a user's frozen and locked-out state:
//     "unfreezeUser"  sets IsFrozen from true to false, "unlockUser" sets IsPasswordLocked from true to false.
//   Only that direction, only that one field, exactly one record in a run, only an update, only when the caller names the action
//   (without it UserLogin is refused like any object off the list, by `planUpdate`, `planCreate` and `canChangeObject`). The preview
//   reads who the record belongs to (name, username, active or not) from the record's own UserId, here, and shows it as the row's name
//   and in `plan.target`; the caller cannot supply it. `verifyRequest` knows the action and refuses any other request. Freezing,
//   locking, passwords, activating and every other field stay impossible.
//   On UserEmailCalendarSync (key prefix 0fm, Einstein Activity Capture's "who is in which configuration"):
//     "addToEacConfiguration"  creates rows with exactly AssignedId (a user's Id, 005, never a profile) and ConfigurationId (063), both
//   always there, the same configuration for every row, no user twice, at most 200 rows (one request). Only a create: no update, no
//   ExternalId, no other field, no delete (the object has none). Right before the preview and again right before sending, this file reads
//   the users (name, username, active) and ALL the assignments here (paged; never a WHERE or COUNT() on this object, which answer wrongly):
//   a user who is already in the configuration is "nothing to do", one in another configuration is not added, an inactive or unreadable
//   one is blocked, and whoever changed in between is not sent. What Salesforce answers to such a create has never been seen: a success
//   whose Id is the placeholder 000000000000000AAA (or has none) is accepted, but it is only "accepted": the tool must read the assignments
//   again afterwards, and only who is then in the configuration counts as added (`verifiedAfter` in the table).
// Any other action name is refused.

import { readAllowChanges } from "./menu-settings.js";
import { currentUserId } from "./current-user.js";
import { chunk, soqlString, isSalesforceHost, SalesforceError } from "./sfconn.js";

export const MAX_PER_REQUEST = 200;
export const MAX_PER_RUN = 2000;
export const STOP_AFTER_BAD_GROUPS = 3;
export const NAMED_ACTIONS = Object.freeze({ // name -> the one thing it may do. Read with `actionSpec` (own names only, so "__proto__" is nothing).
  unfreezeUser: Object.freeze({ object: "UserLogin", kind: "update", prefix: "0Yw", field: "IsFrozen", from: true, to: false }),
  unlockUser: Object.freeze({ object: "UserLogin", kind: "update", prefix: "0Yw", field: "IsPasswordLocked", from: true, to: false }),
  addToEacConfiguration: Object.freeze({
    object: "UserEmailCalendarSync", kind: "create", prefix: "0fm", maxRows: MAX_PER_REQUEST, verifiedAfter: true,
    fields: Object.freeze(["AssignedId", "ConfigurationId"]), // exactly these two, both always there
    valuePrefix: Object.freeze({ AssignedId: "005", ConfigurationId: "063" }), // a user (never a profile, 00e) and a configuration
    same: "ConfigurationId", distinct: "AssignedId", // one configuration for the whole run, nobody twice
  }),
});
/** The named action's fixed data, or null for anything that is not exactly the name of one (other types, inherited names, "__proto__"). */
export function actionSpec(action) {
  return typeof action === "string" && Object.prototype.hasOwnProperty.call(NAMED_ACTIONS, action) ? NAMED_ACTIONS[action] : null;
}
const ACTION_OBJECTS = new Set(Object.values(NAMED_ACTIONS).map((a) => a.object)); // objects only a named action may change
const USER_ID = /^005[a-zA-Z0-9]{12}(?:[a-zA-Z0-9]{3})?$/;
const actionFields = (spec) => (spec.kind === "create" ? spec.fields : [spec.field]); // the fields an action may set

export class WriteError extends Error {
  constructor(code, plain) { super(plain); this.code = code; this.plain = plain; }
}

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const ID = /^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/;
const VERSION = /^\d{2}\.\d$/;
const NEXT_PAGE = /^\/services\/data\/v\d{2}\.\d\/query\/[A-Za-z0-9-]+$/; // what Salesforce sends: /services/data/v59.0/query/01g...-2000
const MAX_PAGES = 50; // a query here asks for at most 200 records, so one page is the rule; more than this is an error

// ---------- which objects may be changed ----------
// An allow list. A standard object may be changed only when its exact name is in this short frozen list of ordinary business
// records; every other standard object (settings, access, sharing, sync, setup ...) is refused whatever its describe says. A custom
// object must be a plain `__c`. On top of that the describe must say it is an ordinary, readable object (fails closed: a missing
// describe or property blocks).
export const CHANGEABLE_STANDARD = Object.freeze(["Account", "AccountContactRelation", "Asset", "AssetRelationship", "Campaign", "CampaignMember", "Case", "CaseComment", "CaseContactRole", "ChangeRequest", "Contact", "ContactRequest", "Contract", "ContractContactRole", "ContractLineItem", "Entitlement", "Event", "Idea", "Incident", "Individual", "Lead", "Location", "Note", "Opportunity", "OpportunityContactRole", "OpportunityLineItem", "OpportunityLineItemSchedule", "Order", "OrderItem", "Pricebook2", "PricebookEntry", "Problem", "Product2", "ProductItem", "ProductRequest", "ProductRequestLineItem", "Quote", "QuoteLineItem", "ReturnOrder", "ReturnOrderLineItem", "ServiceAppointment", "ServiceContract", "Solution", "Task", "WorkOrder", "WorkOrderLineItem"]);
export const ONLY_ORDINARY = "this tool only changes ordinary business records (such as accounts, contacts, cases and opportunities) and custom objects";

/** Why this object can never be changed here judging by its name alone, or null. */
export function blockedByName(object) {
  if (typeof object !== "string" || !NAME.test(object) || object.length > 80) return "that is not a plain object name";
  return /__c$/.test(object) || CHANGEABLE_STANDARD.includes(object) ? null : ONLY_ORDINARY;
}

/** Why this object can never be changed here, or null when it may be. `describe` is the object's describe result (or undefined). */
export function blockedReason(object, describe) {
  const early = blockedByName(object);
  if (early) return early;
  if (!describe || typeof describe !== "object" || describe.name !== object) return "its description could not be read, so it cannot be judged";
  if (describe.customSetting === true) return "it is a custom setting";
  if (/__c$/.test(object) && describe.layoutable !== true) return "it does not look like an ordinary data object (no page layouts), so it is treated as a setup object";
  if (describe.queryable !== true) return "it cannot be read, so a change cannot be checked";
  if (describe.custom === true && !/__c$/.test(object)) return "it is a custom object of an unusual kind";
  if (describe.custom !== true && /__c$/.test(object)) return "it is named like a custom object but is not one";
  if (!Array.isArray(describe.fields) || !describe.fields.length) return "its fields could not be read";
  if (!describe.fields.every((f) => f && typeof f === "object" && !Array.isArray(f) && typeof f.name === "string")) return "its description could not be read, so it cannot be judged";
  return null;
}

/** For a tool's page: may records of this object be changed here? Never throws. { ok, why } (why is plain words, null when ok). */
export function canChangeObject(object, describe) {
  try {
    const why = blockedReason(object, describe);
    if (why) return { ok: false, why: `Records of ${typeof object === "string" ? object.slice(0, 60) : "that object"} cannot be changed with this tool: ${why}.` };
    if (describe.updateable !== true && describe.createable !== true) return { ok: false, why: `Salesforce does not allow ${describe.label || object} records to be changed through the API.` };
    return { ok: true, why: null };
  } catch { return { ok: false, why: "This object could not be judged, so it cannot be changed with this tool." }; }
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

// Values the caller gives are read strictly and never guessed at: a date is YYYY-MM-DD, a date-time is ISO with a zone, a time is
// HH:MM[:SS[.mmm]], a number is never rounded. (The tolerant readers above are only for comparing values that came from Salesforce.)
const TEXTY = /^(string|textarea|url|email|phone|picklist|combobox)$/;
const dayCount = (y, m) => (m === 2 ? (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31);
const realDay = (y, m, d) => m >= 1 && m <= 12 && d >= 1 && d <= dayCount(y, m);
const shortText = (v) => String(v).slice(0, 40);

const MIN_DAY = "1700-01-01", MAX_DAY = "4000-12-31"; // what Salesforce stores
const outOfRange = (f, v) => ({ ok: false, why: `${f.label} needs a date between ${MIN_DAY} and ${MAX_DAY}, not "${shortText(v)}"` });
function prepareDate(f, v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v).trim());
  if (!m || !realDay(+m[1], +m[2], +m[3])) return { ok: false, why: `${f.label} needs a real date written YYYY-MM-DD (for example 2026-09-12), not "${shortText(v)}"` };
  return m[0] < MIN_DAY || m[0] > MAX_DAY ? outOfRange(f, v) : { ok: true, value: m[0] };
}
function prepareDateTime(f, v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-](\d{2}):?(\d{2}))$/i.exec(String(v).trim());
  const real = m && realDay(+m[1], +m[2], +m[3]) && +m[4] < 24 && +m[5] < 60 && +(m[6] || 0) < 60 && (m[8].toUpperCase() === "Z" || (+m[9] < 24 && +m[10] < 60));
  if (!real) return { ok: false, why: `${f.label} needs a real date and time with its time zone, written like 2026-09-12T14:30:00Z or 2026-09-12T14:30:00+02:00, not "${shortText(v)}"` };
  const ms = Date.parse(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || "00"}.${(m[7] || "").padEnd(3, "0")}${m[8].toUpperCase() === "Z" ? "Z" : `${m[8][0]}${m[9]}:${m[10]}`}`);
  if (Number.isNaN(ms)) return { ok: false, why: `${f.label} is not a real date and time` };
  const day = new Date(ms).toISOString();
  return day.slice(0, 10) < MIN_DAY || day.slice(0, 10) > MAX_DAY ? outOfRange(f, v) : { ok: true, value: day };
}
function prepareTime(f, v) {
  const m = /^(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?Z?$/i.exec(String(v).trim());
  return m && +m[1] < 24 && +m[2] < 60 && +(m[3] || 0) < 60 ? { ok: true, value: `${m[1]}:${m[2]}:${m[3] || "00"}.${(m[4] || "").padEnd(3, "0")}Z` } : { ok: false, why: `${f.label} needs a real time written HH:MM or HH:MM:SS (24-hour), not "${shortText(v)}"` };
}
/** Works on the text, never on floating point: refuses more decimals than the field's scale, more whole digits than precision - scale,
 *  a decimal for a whole-number field, and "1,234" (a lone comma group is ambiguous). "1,234.56" and "1,234,567" are fine. */
function prepareNumber(f, v) {
  const bad = (why, stored = false) => ({ ok: false, stored, why: `${f.label} ${why}` }); // `stored`: a record that already has this value is not refused for it
  let s = typeof v === "number" ? (Number.isFinite(v) ? String(v) : "") : typeof v === "string" ? v.trim() : "";
  const grouped = /^([+-]?\d{1,3}(?:,\d{3})+)(\.\d+)?$/.exec(s);
  if (grouped) {
    if (!grouped[2] && grouped[1].split(",").length === 2) return bad(`needs a number, and "${s}" could mean ${s.replace(",", "")} or ${s.replace(",", ".")}. Write it without a comma`);
    s = grouped[1].replace(/,/g, "") + (grouped[2] || "");
  }
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return bad(`needs a number such as 1234.5 (digits and one decimal point, no other signs or letters), not "${shortText(v)}"`);
  const whole = m[2].replace(/^0+(?=\d)/, ""), frac = (m[3] || "").replace(/0+$/, "");
  const whole0 = whole === "0" ? "" : whole;
  const scale = f.precision > 0 && f.scale > 0 ? f.scale : 0;
  if (/^(int|long)$/.test(f.type) && frac) return bad(`needs a whole number, and "${shortText(v)}" has decimals. This tool never rounds a value`, true);
  if (f.precision > 0 && frac.length > scale) return bad(`allows ${scale ? `${scale} decimal place${scale === 1 ? "" : "s"}` : "no decimals"}, and "${shortText(v)}" has ${frac.length}. This tool never rounds a value`, true);
  if (f.precision > 0 && whole0.length > f.precision - scale) return bad(`allows ${f.precision - scale} digits before the decimal point, and "${shortText(v)}" has ${whole0.length}`, true);
  if (whole0.length + frac.length > 15) return bad(`has more digits than this tool can send exactly ("${shortText(v)}")`, true);
  return { ok: true, value: Number(`${m[1]}${whole}${frac ? "." + frac : ""}`) || 0 };
}

/** A value as the caller gave it, made ready to send for a field. {ok:true, value} or {ok:false, why}. */
function prepare(f, v) {
  if (typeof v === "string" && TEXTY.test(f.type)) v = v.trim(); // Salesforce trims spaces at both ends when saving, so the plan says the trimmed value
  if (isEmpty(v) && f.type === "boolean") return { ok: false, why: `${f.label} is a checkbox: it needs Yes or No, it cannot be empty` };
  if (isEmpty(v)) return f.nillable === false && f.type !== "boolean" ? { ok: false, why: `${f.label} cannot be empty` } : { ok: true, value: null };
  const t = f.type;
  if (Array.isArray(v) && t !== "multipicklist") return { ok: false, why: `${f.label} needs one value, not a list` };
  if (NUMERIC.has(t)) return prepareNumber(f, v);
  if (t === "boolean") { const b = toBool(v); return b === null ? { ok: false, why: `${f.label} needs true or false` } : { ok: true, value: b }; }
  if (t === "date") return prepareDate(f, v);
  if (t === "datetime") return prepareDateTime(f, v);
  if (t === "time") return prepareTime(f, v);
  if (t === "multipicklist") return { ok: true, value: Array.isArray(v) ? v.join(";") : String(v) };
  const s = String(v);
  if (f.length > 0 && TEXTY.test(t) && s.length > f.length) return { ok: false, why: `${f.label} is longer than the ${f.length} characters it allows (this tool never shortens a value)` };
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
const wordsFor = (code) => (typeof code === "string" && Object.hasOwn(WORDS, code) && WORDS[code]) || "Salesforce refused this record.";

// ---------- the caller's input: copied once, before anything else ----------
const refuse = (what) => new WriteError("BAD_DATA", `${what} could not be read as plain data (text, numbers, true or false, or empty), so nothing was done.`);
/** The own, enumerable data properties of a plain object as [key, value] pairs. Accessors, symbols and hidden properties are refused;
 *  inherited properties are not looked at. Each property is read once. */
function own(o, what) {
  if (typeof o !== "object" || o === null || Array.isArray(o)) throw refuse(what);
  const d = Object.getOwnPropertyDescriptors(o);
  return Reflect.ownKeys(d).map((k) => { if (typeof k === "symbol" || !("value" in d[k]) || d[k].enumerable !== true) throw refuse(what); return [k, d[k].value]; });
}
/** One value: text, a number, true/false or empty (a list of texts for a multi-select). Nothing else. */
function plain(v, what) {
  if (v === undefined || v === null) return null;
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return v;
  if (!Array.isArray(v)) throw refuse(what);
  const n = v.length, out = [];
  if (!Number.isInteger(n) || n < 0 || n > 1000) throw refuse(what);
  for (let i = 0; i < n; i++) { const x = v[i]; if (typeof x !== "string") throw refuse(what); out.push(x); } // each element is read once
  return Object.freeze(out);
}
const plainRecord = (o, what) => Object.freeze(Object.fromEntries(own(o, what).map(([k, v]) => [k, plain(v, what)])));

/** Copies the whole request once. `one` turns one list entry into plain data. Returns frozen { object, action, items }. */
function takeInput(input, listName, nothing, one) {
  try {
    const { object, action, [listName]: list } = Object.fromEntries(own(input, "The request")); // own properties only, each read once
    if (typeof object !== "string") throw refuse("The object name");
    if (action !== undefined && action !== null && typeof action !== "string") throw refuse("The kind of change");
    if (!Array.isArray(list)) throw new WriteError("NOTHING", nothing);
    const n = list.length, items = [];
    if (!Number.isInteger(n) || n < 1) throw new WriteError("NOTHING", nothing);
    if (n > MAX_PER_RUN) throw new WriteError("TOO_MANY", `At most ${MAX_PER_RUN.toLocaleString("en-US")} records can be changed in one run, and this has ${n.toLocaleString("en-US")}. Split the list into parts of ${MAX_PER_RUN.toLocaleString("en-US")} or fewer and run them one after the other.`);
    for (let i = 0; i < n; i++) items.push(one(list[i]));
    return Object.freeze({ object, action: action ?? null, items: Object.freeze(items) });
  } catch (e) { throw e instanceof WriteError ? e : refuse("The request"); }
}

// ---------- the connection: read once, kept privately ----------
const inExtension = () => { try { return !!globalThis.chrome?.runtime?.id; } catch { return true; } };
/** https to a Salesforce host and nothing more (no path, port or login in it); outside the extension also the dev server's own address. */
function goodBase(base) {
  try {
    const u = new URL(base);
    if (base === u.origin && u.protocol === "https:" && u.port === "" && isSalesforceHost(u.hostname)) return true;
    return !inExtension() && typeof globalThis.location?.origin === "string" && base === `${globalThis.location.origin}/sf`;
  } catch { return false; }
}
/** The plan's own way to read from and send to the org. Nothing here looks at the caller's api object again. */
function connect(api) {
  let base, sessionId, apiVersion, send;
  try { ({ base, sessionId, apiVersion, fetch: send } = api); } catch { throw new WriteError("BAD_CONNECTION", "There is no connection to an org to save to."); }
  if (!goodBase(base) || typeof sessionId !== "string" || !sessionId || typeof send !== "function") throw new WriteError("BAD_CONNECTION", "This tool saves only to a Salesforce address (https) that you are signed in to, and this connection is not one.");
  if (typeof apiVersion !== "string" || !VERSION.test(apiVersion)) throw new WriteError("BAD_VERSION", "The API version is not one this tool can write with.");
  const get = async (path) => {
    const res = await send(base + path, { redirect: "error", headers: { Authorization: `Bearer ${sessionId}`, Accept: "application/json" } });
    const { ok, status } = res, text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!ok) { const err = Array.isArray(body) ? body[0] : body; throw new SalesforceError(status === 401 ? "Your Salesforce session has expired. Reload the Salesforce tab, then try again." : err?.message || text || `HTTP ${status}`, { status, errorCode: err?.errorCode }); }
    return body;
  };
  // A read is the whole answer or an error. Every page must be an object with a list of records (each an object) and `done` exactly true or false;
  // not done needs a next address of the usual shape that was not used before; a total that is a number must equal the rows read; no more than
  // MAX_PAGES pages. Anything else is "could not be read": a partial answer must never look like a short but complete one.
  const unfinished = () => new Error("The answer from Salesforce was not complete.");
  const checkPage = (p) => {
    if (!p || typeof p !== "object" || Array.isArray(p) || !Array.isArray(p.records) || (p.done !== true && p.done !== false)) throw unfinished();
    if (p.totalSize !== undefined && p.totalSize !== null && (!Number.isInteger(p.totalSize) || p.totalSize < 0)) throw unfinished();
    for (const r of p.records) if (!r || typeof r !== "object" || Array.isArray(r)) throw unfinished();
  };
  const query = async (soql) => {
    let page = await get(`/services/data/v${apiVersion}/query/?q=${encodeURIComponent(soql)}`);
    checkPage(page);
    const total = page.totalSize ?? null, records = [...page.records], used = new Set();
    for (let pages = 1; !page.done; pages++) {
      if (pages >= MAX_PAGES) throw new Error("Too many pages");
      const next = page.nextRecordsUrl;
      if (typeof next !== "string" || !NEXT_PAGE.test(next) || used.has(next)) throw unfinished();
      used.add(next);
      page = await get(next);
      checkPage(page);
      if ((page.totalSize ?? null) !== total) throw unfinished();
      records.push(...page.records);
    }
    if (total !== null && records.length !== total) throw unfinished();
    return { records };
  };
  return Object.freeze({ base, sessionId, apiVersion, send, get, query, describe: (object) => get(`/services/data/v${apiVersion}/sobjects/${object}/describe/`) });
}

// ---------- reading ----------
const fieldMap = (desc) => new Map(desc.fields.map((f) => [f.name, f]));
const key15 = (id) => String(id).slice(0, 15);
const SOQL_FIELD = (n) => NAME.test(n);

async function readRecords(conn, object, ids, fields) {
  const out = new Map();
  for (const part of chunk(ids, 100)) {
    let records;
    try { ({ records } = await conn.query(`SELECT ${fields.join(", ")} FROM ${object} WHERE Id IN (${part.map(soqlString).join(", ")})`)); } catch { throw new WriteError("NO_READ", "The records could not be read completely, so nothing can be shown for confirmation or saved."); }
    for (const r of records) out.set(key15(r.Id), r);
  }
  return out;
}

/** Who is signed in and which org this is. Throws when either cannot be read (an org that cannot be read is never guessed at). */
async function identityNow(conn) {
  const userId = (await currentUserId(conn)).id;
  const org = (await conn.query("SELECT Id, Name, IsSandbox, OrganizationType, TrialExpirationDate FROM Organization")).records[0];
  if (typeof userId !== "string" || !userId || typeof org?.Id !== "string" || !org.Id || typeof org.Name !== "string" || !org.Name.trim()) throw new Error("identity unreadable");
  return { userId, orgId: org.Id, orgName: org.Name, isSandbox: org.IsSandbox === true, edition: org.OrganizationType === "Developer Edition" ? "Developer Edition" : org.TrialExpirationDate ? "Trial" : null };
}
const NO_IDENTITY = () => new WriteError("NO_IDENTITY", "We could not tell which org this is or who is signed in, so nothing can be saved. Reload the Salesforce tab and try again.");

// ---------- plans ----------
const PLANS = new WeakMap(); // public plan -> private state. A plan not in here was not made by a preview.
let activeRun = false;

function deepFreeze(o) {
  if (o && typeof o === "object" && !Object.isFrozen(o)) { Object.freeze(o); for (const k of Object.keys(o)) deepFreeze(o[k]); }
  return o;
}

async function begin(conn, kind, object, action) {
  if (!(await readAllowChanges())) throw new WriteError("SWITCH_OFF", "Changes to Salesforce are turned off. Turn them on in the extension's Settings first.");
  if (action !== null && !actionSpec(action)) throw new WriteError("UNKNOWN_ACTION", "That kind of change is not available.");
  if (action !== null) return beginAction(conn, kind, object, actionSpec(action), action);
  const early = blockedByName(object);
  if (early) throw new WriteError("BLOCKED_OBJECT", `Records of ${object.slice(0, 60)} cannot be changed with this tool: ${early}.`);
  let desc;
  try { desc = await conn.describe(object); } catch { desc = undefined; }
  const why = blockedReason(object, desc);
  if (why) throw new WriteError("BLOCKED_OBJECT", `Records of ${object} cannot be changed with this tool: ${why}.`);
  if (kind === "update" ? desc.updateable !== true : desc.createable !== true) throw new WriteError("NOT_ALLOWED", `${desc.label || object} records cannot be ${kind === "update" ? "updated" : "created"} through the API.`);
  return desc;
}

/** For a tool's page: may the signed-in person do this named action, judging by the object's describe? Never throws. { ok, why } (why is plain words). */
export function canUseAction(action, describe) {
  const unreadable = "The settings of these records could not be read, so it cannot be judged whether you may do this.";
  try {
    const spec = actionSpec(action);
    if (!spec) return { ok: false, why: "That kind of change is not available." };
    const create = spec.kind === "create", type = create ? "string" : "boolean"; // the add action's two fields are text fields
    const fs = actionFields(spec).map((n) => (Array.isArray(describe?.fields) ? describe.fields.find((x) => x && x.name === n) : null));
    if (!describe || typeof describe !== "object" || describe.name !== spec.object || describe.queryable !== true || describe.keyPrefix !== spec.prefix || fs.some((f) => !f || f.type !== type)) return { ok: false, why: unreadable };
    const may = create ? "createable" : "updateable";
    if (describe[may] !== true || fs.some((f) => f[may] !== true)) return { ok: false, why: "Your Salesforce permissions do not allow you to do this." };
    return { ok: true, why: null };
  } catch { return { ok: false, why: unreadable }; }
}

/** Like `begin`, for a named action: the object and kind must be exactly the action's, and the describe must agree (fails closed). */
async function beginAction(conn, kind, object, spec, action) {
  if (kind !== spec.kind || object !== spec.object) throw new WriteError("UNKNOWN_ACTION", "That kind of change is not available.");
  let desc;
  try { desc = await conn.describe(object); } catch { desc = undefined; }
  const can = canUseAction(action, desc);
  if (!can.ok) throw new WriteError("BLOCKED_OBJECT", `${can.why} Nothing was done.`);
  return desc;
}

/** Who a UserLogin belongs to, read from the record's own UserId: { userId, name, username, isActive } or null (not found, not exactly one). */
async function readWho(conn, userId) {
  if (typeof userId !== "string" || !USER_ID.test(userId)) return null;
  try {
    const { records } = await conn.query(`SELECT Id, Name, Username, IsActive FROM User WHERE Id = ${soqlString(userId)}`);
    const u = records.length === 1 ? records[0] : null;
    if (!u || typeof u.Id !== "string" || key15(u.Id) !== key15(userId) || typeof u.Name !== "string" || typeof u.Username !== "string" || typeof u.IsActive !== "boolean") return null;
    return { userId: u.Id, name: u.Name, username: u.Username, isActive: u.IsActive };
  } catch { return null; }
}
const whoText = (w) => `${w.name} (${w.username}), ${w.isActive ? "active user" : "inactive user"}`;

function checkFields(desc, kind, names) {
  const fields = fieldMap(desc);
  for (const n of names) {
    const f = NAME.test(n) ? fields.get(n) : null;
    if (!f) throw new WriteError("BAD_FIELD", `${n.slice(0, 60)} is not a field of ${desc.label || desc.name}.`);
    if (kind === "update" ? f.updateable !== true : f.createable !== true) throw new WriteError("BAD_FIELD", `${f.label} (${f.name}) cannot be ${kind === "update" ? "changed" : "set on a new record"}: Salesforce does not allow it.`);
    if (/^(base64|address|location|anyType|complexvalue)$/.test(f.type)) throw new WriteError("BAD_FIELD", `${f.label} is a kind of field this tool does not change.`);
  }
  return fields;
}

function finishPlan(conn, kind, object, desc, ident, rows, snaps, fieldNames, accessChecked = null, action = null, target = null) {
  const sendable = rows.filter((r) => r.status === "change").length;
  const plan = deepFreeze({
    kind, object, objectLabel: desc.label || object, apiVersion: conn.apiVersion, accessChecked, action, target,
    org: { id: ident.orgId, name: ident.orgName, isSandbox: ident.isSandbox, label: ident.isSandbox ? "Sandbox" : ident.edition ? `${ident.edition} (not a sandbox)` : "Production" },
    user: { id: ident.userId },
    rows,
    counts: { total: rows.length, toSave: sendable, unchanged: rows.filter((r) => r.status === "unchanged").length, blocked: rows.filter((r) => r.status === "blocked").length },
    confirm: { count: sendable, needsOrgName: !ident.isSandbox, orgName: ident.orgName },
  });
  const ids = new Set(rows.filter((r) => r.status === "change" && (r.id || r.userId)).map((r) => r.id || key15(r.userId))); // a named create is checked by its users (first 15 characters)
  PLANS.set(plan, { conn, kind, object, desc, ident, rows, snaps, fieldNames, ids, fields: new Set(fieldNames), used: false, action, target });
  return plan;
}

/** PREVIEW of an update. `changes`: [{ id, values: { FieldApiName: newValue } }], one object per run.
 *  Returns a plan (frozen). Throws WriteError for the whole run (switch off, blocked object, bad field, too many records).
 *  The request is copied first, synchronously; nothing below looks at the caller's objects again. */
export async function planUpdate(api, input) {
  const { object, action, items: changes } = takeInput(input, "changes", "There is nothing to change.", (c) => {
    const e = Object.fromEntries(own(c, "A change"));
    return Object.freeze({ id: typeof e.id === "string" ? e.id : null, values: plainRecord(e.values, "The values of a change") });
  });
  const spec = actionSpec(action);
  if (spec && spec.kind !== "update") throw new WriteError("UNKNOWN_ACTION", "That kind of change is not available."); // a create action is not an update
  if (spec) { // a named action does exactly one thing: one record, its one field, the one new value (a boolean, nothing like "false" or 0)
    if (changes.length !== 1) throw new WriteError("BAD_ACTION", "This kind of change is done for one record at a time.");
    const keys = Object.keys(changes[0].values);
    if (keys.length !== 1 || keys[0] !== spec.field || changes[0].values[spec.field] !== spec.to) throw new WriteError("BAD_ACTION", "This kind of change can only set one fixed value of one field.");
  }
  const conn = connect(api);
  const desc = await begin(conn, "update", object, action);
  const names = [...new Set(changes.flatMap((c) => Object.keys(c.values)))];
  const fields = checkFields(desc, "update", names);
  if (!names.length) throw new WriteError("NOTHING", "There is nothing to change.");
  const seen = new Set();
  for (const c of changes) {
    if (typeof c.id !== "string" || !ID.test(c.id)) throw new WriteError("BAD_ID", `${String(c.id).slice(0, 30)} is not a Salesforce record Id.`);
    const prefix = spec ? spec.prefix : desc.keyPrefix;
    if (prefix && c.id.slice(0, 3) !== prefix) throw new WriteError("BAD_ID", `${c.id} is not the Id of a ${desc.label || object} record.`);
    if (seen.has(key15(c.id))) throw new WriteError("BAD_ID", `The record ${c.id} appears twice.`);
    seen.add(key15(c.id));
  }
  const ident = await identityNow(conn).catch(() => { throw NO_IDENTITY(); });
  const nameField = desc.fields.find((f) => f.nameField === true && f.queryable !== false)?.name;
  const stamps = ["SystemModstamp", "LastModifiedDate"].filter((n) => fields.has(n));
  const readFields = [...new Set(["Id", nameField, spec && "UserId", ...stamps, ...names].filter(Boolean))];
  if (!readFields.every(SOQL_FIELD)) throw new WriteError("BAD_FIELD", "A field name is not a plain API name.");
  const current = await readRecords(conn, object, changes.map((c) => c.id), readFields);
  let access = new Map(), accessChecked = true; // key15 -> HasEditAccess, only where it can be read
  try {
    for (const part of chunk(changes.map((c) => c.id), MAX_PER_REQUEST)) {
      const { records } = await conn.query(`SELECT RecordId, HasEditAccess FROM UserRecordAccess WHERE UserId = ${soqlString(ident.userId)} AND RecordId IN (${part.map(soqlString).join(", ")})`);
      for (const r of records) access.set(key15(r.RecordId), r.HasEditAccess === true);
    }
  } catch { access = new Map(); accessChecked = false; }
  const who = spec ? await readWho(conn, current.get(key15(changes[0].id))?.UserId) : null; // never from the caller
  const rows = [], snaps = [];
  changes.forEach((c, index) => {
    const rec = current.get(key15(c.id));
    const row = { index, id: c.id, name: rec ? showValue(rec[nameField] ?? rec.Id) : c.id, status: "change", reason: "", fields: [] };
    let snap = null;
    if (!rec) { row.status = "blocked"; row.reason = "Not found (it may be deleted, or you cannot see it)."; }
    else if (access.get(key15(c.id)) === false) { row.status = "blocked"; row.reason = "You do not have edit access to this record."; }
    else {
      snap = { values: {}, stamps: Object.fromEntries(stamps.map((s) => [s, rec[s]])) };
      for (const n of Object.keys(c.values)) {
        const f = fields.get(n);
        const p = prepare(f, c.values[n]);
        if (!p.ok && p.stored && sameValue(f.type, rec[n], c.values[n])) continue; // the value the record already has needs no new check (a stored value may have more decimals than the field now allows)
        if (!p.ok) { row.status = "blocked"; row.reason = p.why + "."; row.fields = []; break; }
        snap.values[n] = rec[n];
        if (!sameValue(f.type, rec[n], p.value)) row.fields.push({ field: n, label: f.label, type: f.type, old: rec[n] ?? null, new: p.value, oldText: showValue(rec[n]), newText: showValue(p.value) });
      }
      if (row.status === "change" && !row.fields.length) { row.status = "unchanged"; row.reason = "Already has these values."; }
      if (spec && row.status === "change" && rec[spec.field] !== spec.from) { row.status = "unchanged"; row.reason = "Already has these values."; row.fields = []; } // only from the one old value
      if (spec && row.status === "change" && !who) { row.status = "blocked"; row.reason = "We could not read which user this belongs to, so it is not shown for confirmation and not saved."; row.fields = []; }
    }
    if (spec && who) row.name = whoText(who);
    rows.push(row);
    snaps.push(snap);
  });
  return finishPlan(conn, "update", object, desc, ident, rows, snaps, names, accessChecked, spec ? action : null, spec && who ? Object.freeze({ ...who }) : null);
}

/** PREVIEW of a create. `records`: [{ FieldApiName: value }]. Nothing is read from the org except who and where. Copied first, like planUpdate. */
export async function planCreate(api, input) {
  const { object, action, items: records } = takeInput(input, "records", "There is nothing to create.", (r) => plainRecord(r, "A record"));
  const spec = actionSpec(action);
  if (action !== null && (!spec || spec.kind !== "create")) throw new WriteError("UNKNOWN_ACTION", "That kind of change is not available."); // an update action is not a create
  if (spec) return planAdd(api, spec, action, object, records);
  const conn = connect(api);
  const desc = await begin(conn, "create", object, action);
  const names = [...new Set(records.flatMap((r) => Object.keys(r)))];
  const fields = checkFields(desc, "create", names);
  if (!names.length) throw new WriteError("NOTHING", "There is nothing to create.");
  const ident = await identityNow(conn).catch(() => { throw NO_IDENTITY(); });
  const required = desc.fields.filter((f) => f.createable === true && f.nillable === false && f.defaultedOnCreate !== true && f.type !== "boolean");
  const nameKey = desc.fields.find((f) => f.nameField === true)?.name;
  const rows = records.map((r, index) => {
    const row = { index, id: null, name: `New ${desc.label || object} ${index + 1}`, status: "change", reason: "", fields: [] };
    for (const n of Object.keys(r)) {
      const f = fields.get(n);
      const p = prepare(f, r[n]);
      if (!p.ok) { row.status = "blocked"; row.reason = p.why + "."; row.fields = []; return row; }
      if (p.value !== null) row.fields.push({ field: n, label: f.label, type: f.type, old: null, new: p.value, oldText: "", newText: showValue(p.value) });
    }
    const missing = required.filter((f) => !row.fields.some((x) => x.field === f.name));
    if (missing.length) { row.status = "blocked"; row.reason = `Required: ${missing.map((f) => f.label).join(", ")}.`; row.fields = []; }
    else if (!row.fields.length) { row.status = "blocked"; row.reason = "No values to save."; }
    const named = row.fields.find((x) => x.field === nameKey);
    if (named) row.name = named.newText;
    return row;
  });
  return finishPlan(conn, "create", object, desc, ident, rows, rows.map(() => null), names);
}

// ---------- the named create: people into one Einstein Activity Capture configuration ----------
const addRefused = (why) => new WriteError("BAD_ACTION", why);
const hasPrefix = (v, prefix) => typeof v === "string" && ID.test(v) && v.startsWith(prefix);

/** The whole request of a named create, checked against the action's table before anything is read from the org. Returns { configId, userIds }. */
function checkAddInput(spec, object, records) {
  if (object !== spec.object) throw new WriteError("UNKNOWN_ACTION", "That kind of change is not available.");
  if (records.length > spec.maxRows) throw addRefused(`At most ${spec.maxRows} people can be added in one run (one request), and this has ${records.length.toLocaleString("en-US")}. Add them in parts of ${spec.maxRows}.`);
  const want = [...spec.fields].sort().join();
  const seen = new Set();
  let configId = null;
  for (const r of records) {
    if (Object.keys(r).sort().join() !== want) throw addRefused(`Each person needs exactly ${spec.fields.join(" and ")}, nothing else.`);
    for (const f of spec.fields) if (!hasPrefix(r[f], spec.valuePrefix[f])) throw addRefused(f === spec.distinct ? "Only a user (an Id that starts with 005) can be added here, not a profile or anything else." : "The configuration needs an Id that starts with 063.");
    if (configId === null) configId = r[spec.same];
    if (key15(r[spec.same]) !== key15(configId)) throw addRefused("Everyone in one run must go into the same configuration.");
    if (seen.has(key15(r[spec.distinct]))) throw addRefused("A user appears twice in this run.");
    seen.add(key15(r[spec.distinct]));
  }
  return { configId, userIds: records.map((r) => r[spec.distinct]) };
}

/** Reads, now, who these users are and every assignment of the object (paged; never a WHERE or COUNT() on it). Throws when either cannot be read. */
async function readAddState(conn, spec, userIds) {
  try {
    const people = new Map();
    for (const part of chunk(userIds, 100)) {
      const { records } = await conn.query(`SELECT Id, Name, Username, IsActive, ProfileId FROM User WHERE Id IN (${part.map(soqlString).join(", ")})`);
      for (const u of records) people.set(key15(u.Id), u);
    }
    const { records: assignments } = await conn.query(`SELECT Id, AssignedId, ConfigurationId FROM ${spec.object}`);
    // A row that names no user or no configuration belongs to nobody known, so whether someone is "in no configuration" cannot be told from this
    // read (that row might be theirs). Fail closed: no preview and no save from such a read.
    if (assignments.some((a) => typeof a.AssignedId !== "string" || !a.AssignedId || typeof a.ConfigurationId !== "string" || !a.ConfigurationId)) throw new Error("an assignment that belongs to nobody known");
    return { people, assignments };
  } catch { throw new WriteError("NO_READ", "Who these people are, or who is in the configurations now, could not be read completely, so nothing can be shown for confirmation or saved."); }
}

/** What to do with one user right now: { status: "change" | "unchanged" | "blocked", code, reason, who }. `who` is null when the user cannot be read. */
function addVerdict(userId, state, configId) {
  const u = state.people.get(key15(userId));
  const who = u && typeof u.Id === "string" && typeof u.Name === "string" && typeof u.Username === "string" && typeof u.IsActive === "boolean" ? { userId: u.Id, name: u.Name, username: u.Username, isActive: u.IsActive } : null;
  if (!who) return { status: "blocked", code: "unreadable", reason: "This user could not be read (they may not exist, or you cannot see them), so they are not added.", who: null };
  const mine = state.assignments.filter((a) => a && typeof a.AssignedId === "string" && (key15(a.AssignedId) === key15(userId) || (typeof u.ProfileId === "string" && key15(a.AssignedId) === key15(u.ProfileId))));
  const valid = mine.filter((a) => typeof a.ConfigurationId === "string" && a.ConfigurationId);
  if (valid.some((a) => key15(a.ConfigurationId) === key15(configId))) return { status: "unchanged", code: "already", reason: "Already in this configuration.", who };
  if (valid.length) return { status: "blocked", code: "otherConfig", reason: "Already in another configuration. This does not move people: use Move.", who };
  if (mine.length) return { status: "blocked", code: "unreadable", reason: "An assignment for this person could not be understood, so they are not added.", who };
  if (!who.isActive) return { status: "blocked", code: "inactive", reason: "Inactive user: not added.", who };
  return { status: "change", code: null, reason: "", who };
}

/** PREVIEW of a named create (planCreate with an action). The rows' names come from the User records read here, never from the caller. */
async function planAdd(api, spec, action, object, records) {
  const { configId, userIds } = checkAddInput(spec, object, records);
  const conn = connect(api);
  const desc = await begin(conn, "create", object, action);
  const fields = checkFields(desc, "create", spec.fields);
  const ident = await identityNow(conn).catch(() => { throw NO_IDENTITY(); });
  const state = await readAddState(conn, spec, userIds);
  const rows = records.map((r, index) => {
    const v = addVerdict(r[spec.distinct], state, configId);
    const row = { index, id: null, userId: r[spec.distinct], name: v.who ? whoText(v.who) : r[spec.distinct], status: v.status, code: v.code, reason: v.reason, fields: [] };
    if (v.status === "change") row.fields = spec.fields.map((n) => ({ field: n, label: fields.get(n).label, type: fields.get(n).type, old: null, new: r[n], oldText: "", newText: r[n] }));
    return row;
  });
  return finishPlan(conn, "create", object, desc, ident, rows, rows.map(() => null), [...spec.fields], null, action, Object.freeze({ configId }));
}

/** Before sending: who is still to be added, read again. `idxs` are plan rows; the rest are marked changed (with the reason). */
async function recheckAdd(st, idxs, setRows) {
  const spec = actionSpec(st.action);
  const state = await readAddState(st.conn, spec, idxs.map((i) => st.rows[i].userId));
  const send = [];
  for (const i of idxs) {
    const v = addVerdict(st.rows[i].userId, state, st.target.configId);
    if (v.status === "change") send.push(i);
    else setRows([i], "changed", `Changed since the preview, not added. ${v.reason}`, { code: v.code });
  }
  return send;
}

// ---------- confirmation ----------
/** Whether what the person typed is right for this plan. `typed`: { count, orgName } (strings). Pure; the panel calls it to
 *  enable the Save button and `savePlan` calls it again. The number must match exactly (spaces around it are ignored);
 *  the org name ignores case and spaces around it, and is needed unless the org is a sandbox. */
export function checkConfirmation(plan, typed) {
  const st = PLANS.get(plan);
  const problems = [];
  if (!st) return { ok: false, countOk: false, nameOk: false, problems: ["This is not a plan made by a preview."] };
  const t = typed && typeof typed === "object" ? typed : {}, count = t.count, orgName = t.orgName; // each read once
  const said = typeof count === "string" ? count.trim().replace(/^(\d{1,3}(?:,\d{3})+)$/, (m) => m.replace(/,/g, "")) : null; // "1,234" counts as 1234
  const countOk = said !== null && said === String(plan.confirm.count);
  if (!countOk) problems.push(`Type ${plan.confirm.count} (the number of records) to confirm.`);
  const nameOk = !plan.confirm.needsOrgName || (typeof orgName === "string" && orgName.trim() !== "" && orgName.trim().toLowerCase() === plan.confirm.orgName.trim().toLowerCase());
  if (!nameOk) problems.push(`Type the org's name (${plan.confirm.orgName}) to confirm.`);
  if (plan.confirm.count < 1) problems.push("There is nothing to save.");
  return { ok: countOk && nameOk && plan.confirm.count >= 1, countOk, nameOk, problems };
}

// ---------- the one place a change is sent ----------
/** An update action (unfreeze, unlock): exactly one record, its one field, its one new value. */
function verifyUpdateAction(spec, records, plan, sentBefore) {
  if (!Array.isArray(records) || records.length !== 1 || sentBefore !== 0) return "the action changes exactly one record";
  if (!(plan.fields instanceof Set) || plan.fields.size !== 1 || !plan.fields.has(spec.field)) return "not the action's field";
  const r0 = records[0];
  if (!r0 || typeof r0 !== "object" || Object.keys(r0).sort().join() !== ["attributes", "id", spec.field].sort().join() || r0[spec.field] !== spec.to || typeof r0.id !== "string" || !r0.id.startsWith(spec.prefix)) return "not the action's one change";
  return null;
}

/** A create action (add to a configuration): one request of at most `maxRows` records, each exactly the action's fields with the right kind of Id,
 *  one configuration (the plan's), nobody twice, everybody one the preview showed. */
function verifyAddRecords(spec, records, plan, sentBefore) {
  if (!Array.isArray(records) || !records.length || records.length > spec.maxRows || sentBefore !== 0) return `an add is one request of at most ${spec.maxRows} records`;
  if (!(plan.fields instanceof Set) || plan.fields.size !== spec.fields.length || !spec.fields.every((f) => plan.fields.has(f))) return "not the action's fields";
  const config = plan.target?.configId;
  if (!hasPrefix(config, spec.valuePrefix[spec.same]) || !(plan.ids instanceof Set)) return "the configuration of the preview is unknown";
  const want = ["attributes", ...spec.fields].sort().join(), seen = new Set();
  for (const r of records) {
    if (!r || typeof r !== "object" || Object.keys(r).sort().join() !== want) return "not the action's fields";
    for (const f of spec.fields) if (!hasPrefix(r[f], spec.valuePrefix[f])) return f === spec.distinct ? "not a user" : "not a configuration";
    if (key15(r[spec.same]) !== key15(config)) return "another configuration than the preview's";
    if (seen.has(key15(r[spec.distinct]))) return "a user twice";
    seen.add(key15(r[spec.distinct]));
    if (!plan.ids.has(key15(r[spec.distinct]))) return "a user the preview did not show";
  }
  return null;
}

/** The last check, on the request itself: why it must not be sent, or null. `plan`: { object, ids (the Ids the preview showed), fields (the checked fields) }. */
export function verifyRequest(kind, object, records, plan, sentBefore) {
  if (kind !== "update" && kind !== "create") return "unknown kind";
  if (object !== plan.object) return "another object";
  const named = plan.action !== null && plan.action !== undefined;
  const spec = named ? actionSpec(plan.action) : null;
  if (named && !spec) return "an action that does not exist";
  if (!spec && typeof object === "string" && ACTION_OBJECTS.has(object)) return "an object only a named action may change";
  if (spec) {
    if (kind !== spec.kind || object !== spec.object) return "not what the action does";
    const why = spec.kind === "create" ? verifyAddRecords(spec, records, plan, sentBefore) : verifyUpdateAction(spec, records, plan, sentBefore);
    if (why) return why;
  }
  if (!Array.isArray(records) || !records.length || records.length > MAX_PER_REQUEST) return "wrong number of records";
  if (!Number.isInteger(sentBefore) || sentBefore + records.length > MAX_PER_RUN) return "too many records in the run";
  const seen = new Set();
  for (const r of records) {
    if (!r || typeof r !== "object" || Object.keys(r.attributes || {}).join() !== "type" || r.attributes.type !== object) return "another object";
    if (kind === "update" && (!plan.ids.has(r.id) || seen.has(r.id))) return "a record the preview did not show";
    seen.add(r.id);
    for (const [k, v] of Object.entries(r)) {
      if (k === "attributes" || (kind === "update" && k === "id")) continue;
      if (!plan.fields.has(k) || (v !== null && !["string", "number", "boolean"].includes(typeof v))) return "a field the preview did not check";
    }
  }
  return null;
}

/** Builds the request from the plan's own rows, checks it, sends it. Resolves to { blocked: true } (nothing sent) or { status, text }. */
async function sendBatch(st, idxs, sentBefore, timeoutMs) {
  const { conn, kind, object } = st, { send } = conn;
  const records = idxs.map((i) => {
    const r = st.rows[i], rec = { attributes: { type: object } };
    if (kind === "update") rec.id = r.id;
    for (const f of r.fields) rec[f.field] = f.new;
    return rec;
  });
  if (verifyRequest(kind, object, records, st, sentBefore)) return { blocked: true };
  const url = `${conn.base}/services/data/v${conn.apiVersion}/composite/sobjects`;
  const headers = { Authorization: `Bearer ${conn.sessionId}`, "Content-Type": "application/json", Accept: "application/json", "Sforce-Auto-Assign": "FALSE" };
  const body = JSON.stringify({ allOrNone: false, records });
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = kind === "update"
      ? await send(url, { method: "PATCH", redirect: "error", headers, body, signal: ctl.signal })
      : await send(url, { method: "POST", redirect: "error", headers, body, signal: ctl.signal });
    return { status: res.status, text: await res.text() };
  } finally { clearTimeout(timer); }
}

export const CHANGED_TEXT = "Changed since the preview (by someone else or by your org's automation), not saved.";
const REFUSED_WHOLE = new Set([400, 403, 404, 405, 413, 415]);
/** What an answer means: results (one per record), refused (the whole request, nothing saved), expired (login), or unknown. */
function classify(answer, n) {
  if (answer.status === 401) return { kind: "expired" };
  let body = null;
  try { body = answer.text ? JSON.parse(answer.text) : null; } catch { /* unreadable */ }
  if (answer.status >= 200 && answer.status < 300 && Array.isArray(body) && body.length === n && body.every((x) => x && typeof x === "object" && typeof x.success === "boolean")) return { kind: "results", results: body };
  if (REFUSED_WHOLE.has(answer.status) && Array.isArray(body) && body.length && body.every((x) => x && typeof x.errorCode === "string")) return { kind: "refused", errors: body.map((e) => ({ statusCode: e.errorCode, message: e.message, fields: e.fields })) };
  return { kind: "unknown" };
}

/** Whether the results are about what was sent. Updates: a result's id is the record sent at that place (first 15 characters); a failure
 *  may have no id. Creates: a success carries a plausible new Id (with the object's key prefix). */
function answerFits(kind, results, sentIds, prefix, spec = null) {
  return results.every((r, k) => {
    if (kind === "update") return r.id === undefined || r.id === null ? !r.success : typeof r.id === "string" && key15(r.id) === key15(sentIds[k]);
    if (!r.success) return true;
    if (spec?.verifiedAfter) return r.id === undefined || r.id === null || (typeof r.id === "string" && ID.test(r.id)); // an Id (even a placeholder) or none: the answer is only "accepted", the page reads again
    return typeof r.id === "string" && ID.test(r.id) && (typeof prefix !== "string" || prefix.length !== 3 || r.id.startsWith(prefix));
  });
}

const blank = (st) => st.rows.map((r) => ({
  index: r.index, id: r.id, userId: r.userId ?? null, code: r.code ?? null, name: r.name, newId: null, fields: r.fields,
  status: r.status === "change" ? "notsent" : "skipped", reason: r.status === "change" ? "Not sent." : r.reason, message: "", salesforceFields: [], errors: [],
}));
/** Every error Salesforce gave for one record (several validation rules can fail at once), kept whole. */
const keepErrors = (list) => {
  const errors = (Array.isArray(list) && list.length ? list : [{}]).map((e) => ({ code: String(e?.statusCode ?? ""), words: wordsFor(e?.statusCode), message: String(e?.message ?? "").slice(0, 400), fields: Array.isArray(e?.fields) ? e.fields.map(String) : [] }));
  return { errors, reason: [...new Set(errors.map((e) => e.words))].join(" "), message: errors.map((e) => e.message).filter(Boolean).join(" | "), salesforceFields: [...new Set(errors.flatMap((e) => e.fields))] };
};
const tally = (rows) => {
  const s = { total: rows.length, saved: 0, failed: 0, changed: 0, unknown: 0, skipped: 0, notsent: 0 };
  for (const r of rows) s[r.status]++;
  return s;
};

/** SAVE a plan made by `planUpdate` / `planCreate`. `typed` is what the person typed ({count, orgName}).
 *  options: onProgress(info), shouldStop() (the Stop button), timeoutMs. Resolves to { rows, summary, stopped } and never retries a send.
 *  Throws WriteError before anything happens if the plan is not a preview's, was used, another run is going, or the confirmation is wrong. */
export async function savePlan(plan, typed, { onProgress, shouldStop, timeoutMs } = {}) {
  const st = PLANS.get(plan);
  if (!st) throw new WriteError("NOT_A_PLAN", "This change did not come from a preview, so it will not be saved.");
  if (st.used) throw new WriteError("PLAN_USED", "This preview was already used. Make a new preview to save again.");
  if (activeRun) throw new WriteError("RUN_ACTIVE", "A save is already running. Wait for it to finish.");
  const c = checkConfirmation(plan, typed);
  if (!c.ok) throw new WriteError("NOT_CONFIRMED", c.problems.join(" "));
  st.used = true; // from here to the first await nothing can interleave: a second call stops at the checks above
  activeRun = true;
  const wait = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 600000) : 120000;
  try { return await run(st, { onProgress: typeof onProgress === "function" ? onProgress : null, shouldStop: typeof shouldStop === "function" ? shouldStop : null, timeoutMs: wait }); } finally { activeRun = false; }
}

async function run(st, { onProgress, shouldStop, timeoutMs }) {
  const { conn, kind, object, desc } = st;
  const out = blank(st);
  const todo = chunk(st.rows.filter((r) => r.status === "change").map((r) => r.index), MAX_PER_REQUEST);
  let stopped = null, badInARow = 0, sentTotal = 0, settled = out.filter((r) => r.status === "skipped").length;
  const stopNow = () => { try { return shouldStop?.() === true; } catch { return true; } }; // a stop button that breaks counts as pressed
  const say = (extra = {}) => { try { onProgress?.({ done: settled, total: out.length, groups: todo.length, ...extra, summary: tally(out) }); } catch { /* a bad listener must not stop a save */ } };
  const setRows = (idxs, status, reason, extra = {}) => { for (const i of idxs) { Object.assign(out[i], { status, reason }, extra); } };
  const stamps = ["SystemModstamp", "LastModifiedDate"].filter((n) => desc.fields.some((f) => f.name === n));
  const types = new Map(desc.fields.map((f) => [f.name, f.type]));
  const stop = (why, from) => { stopped = why; for (const g of todo.slice(from)) setRows(g.filter((i) => out[i].status === "notsent"), "notsent", `Not sent: ${why}`); };
  say({ phase: "start" });
  for (let gi = 0; gi < todo.length; gi++) {
    const idxs = todo[gi];
    if (stopNow()) { stop("you pressed Stop", gi); break; }
    if (!(await readAllowChanges())) { stop("changes to Salesforce were turned off in Settings", gi); break; }
    let ident = null;
    try { ident = await identityNow(conn); } catch { /* handled below */ }
    if (!ident || ident.userId !== st.ident.userId || ident.orgId !== st.ident.orgId) {
      stop(ident ? "the signed-in user or the org is not the one from the preview" : "could not tell who is signed in", gi); break;
    }
    let send = idxs;
    if (kind === "update") {
      let now;
      try { now = await readRecords(conn, object, idxs.map((i) => st.rows[i].id), ["Id", st.action && "UserId", ...stamps, ...st.fieldNames].filter(Boolean)); } catch { stop("the records could not be read again before saving", gi); break; }
      send = [];
      for (const i of idxs) {
        const rec = now.get(key15(st.rows[i].id)), snap = st.snaps[i];
        let reason = null;
        if (!rec) reason = "The record can no longer be found.";
        else if (st.action && (typeof rec.UserId !== "string" || key15(rec.UserId) !== key15(st.target?.userId ?? ""))) reason = CHANGED_TEXT; // not the user the preview showed
        else if (st.rows[i].fields.some((f) => !sameValue(types.get(f.field), rec[f.field], snap.values[f.field])) || stamps.some((s) => !sameValue("datetime", rec[s], snap.stamps[s]))) reason = CHANGED_TEXT; // by someone else, or by automation set off by an earlier group of this save
        if (reason) setRows([i], reason.startsWith("Changed") ? "changed" : "failed", reason); else send.push(i);
      }
    }
    else if (kind === "create" && st.action) { // a named create: who is still to be added, read again right now
      try { send = await recheckAdd(st, idxs, setRows); } catch { stop("the people could not be read again before saving", gi); break; }
    }
    let bad = idxs.some((i) => out[i].status === "changed" || out[i].status === "failed");
    if (send.length) {
      if (!(await readAllowChanges())) { setRows(send, "notsent", "Not sent: changes to Salesforce were turned off in Settings."); stop("changes to Salesforce were turned off in Settings", gi + 1); settled += idxs.length; say(); break; }
      let answer = null;
      const before = sentTotal;
      sentTotal += send.length;
      try { answer = await sendBatch(st, send, before, timeoutMs); } catch { /* the answer never came or could not be read */ }
      if (answer?.blocked) { setRows(send, "notsent", "Not sent: the request did not match the preview."); stop("the request did not match the preview, so nothing was sent", gi + 1); settled += idxs.length; say(); break; }
      let verdict = answer ? classify(answer, send.length) : { kind: "unknown" };
      if (verdict.kind === "results" && !answerFits(kind, verdict.results, send.map((i) => st.rows[i].id), desc.keyPrefix, actionSpec(st.action))) verdict = { kind: "unknown" }; // an answer about other records is not trusted
      if (verdict.kind === "results") {
        send.forEach((i, k) => {
          const res = verdict.results[k];
          const spec = actionSpec(st.action);
          if (res.success && spec?.verifiedAfter) setRows([i], "saved", "Accepted by Salesforce. Whether the person is really in the configuration is only known after reading it again.", { newId: typeof res.id === "string" && res.id.startsWith(spec.prefix) && !/^0{15}/.test(res.id) ? res.id : null }); // a placeholder Id is no Id
          else if (res.success) setRows([i], "saved", kind === "update" ? "Saved." : "Created.", { newId: kind === "create" ? res.id ?? null : null });
          else { bad = true; const { reason, ...rest } = keepErrors(res.errors); setRows([i], "failed", reason, rest); }
        });
      } else if (verdict.kind === "refused") {
        bad = true;
        const { reason, ...rest } = keepErrors(verdict.errors);
        setRows(send, "failed", `Salesforce refused the whole request, nothing in this group was saved. ${reason}`, rest);
      } else if (verdict.kind === "expired") {
        setRows(send, "failed", "Your Salesforce login has expired, nothing in this group was saved. Reload the Salesforce tab and make a new preview.", { expired: true }); // the flag lets a page say what it was; the words are what the other tools show
        stop("your Salesforce login expired", gi + 1); settled += idxs.length; say(); break;
      } else {
        await settleUnknown(st, out, send, types);
        const more = todo.length > gi + 1; // "the rest was not sent" is said only when there was a rest
        if (more || !send.every((i) => out[i].status === "saved")) stop(`the answer from Salesforce did not arrive or could not be read${more ? ", so the rest was not sent" : ""}`, gi + 1);
        settled += idxs.length; say(); break;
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
async function settleUnknown(st, out, idxs, types) {
  if (st.kind !== "update") { for (const i of idxs) Object.assign(out[i], { status: "unknown", reason: UNKNOWN_CREATE }); return; }
  let now = null;
  try { now = await readRecords(st.conn, st.object, idxs.map((i) => st.rows[i].id), ["Id", ...st.fieldNames]); } catch { /* cannot find out */ }
  for (const i of idxs) {
    const rec = now?.get(key15(st.rows[i].id)), fs = st.rows[i].fields;
    if (rec && fs.every((f) => sameValue(types.get(f.field), rec[f.field], f.new))) Object.assign(out[i], { status: "saved", reason: "Saved (found by reading the record again, because Salesforce's answer did not arrive)." });
    else if (rec && fs.every((f) => sameValue(types.get(f.field), rec[f.field], f.old))) Object.assign(out[i], { status: "unknown", reason: `${UNKNOWN_UPDATE} It still has the old values now; it may not have been saved, or the save may still be arriving. Check again in a minute before you try again.` });
    else Object.assign(out[i], { status: "unknown", reason: `${UNKNOWN_UPDATE} ${now ? "It has different values now." : "It could not be read again either."} Check it in Salesforce.` });
  }
}

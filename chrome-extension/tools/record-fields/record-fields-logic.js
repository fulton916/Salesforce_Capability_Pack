// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "All fields of this record": pure logic (no browser, no network). Turns a field description plus one record
// into rows an admin can read, filters them, and makes the copy text and the CSV rows.
// Each row keeps the field's whole description in `field` (including `updateable`), so later work can use it.
import { looksLikeId, recordIdFromUrl } from "../../shared/recordid.js";
import { searchWords } from "../../shared/pick.js";
import { csvGuards } from "../../shared/csv.js";

export const NAME_RE = /^[A-Za-z][A-Za-z0-9_]*$/; // an object or field API name: the only kind that goes into a path or a query
export const EMPTY_WORD = "(empty)";
export const NOT_RETURNED = "Not returned by Salesforce";
export const HIDDEN_NOTE = "Salesforce only returns the fields you are allowed to see. A field that is not in this list may be hidden from you by field-level security.";
/** The "master" record type: what Salesforce puts in RecordTypeId when the record has no record type of its own. */
export const MASTER_RECORD_TYPE_ID = "012000000000000AAA";
export const NO_RECORD_TYPE = "No record type";
const isMasterType = (v) => typeof v === "string" && v.slice(0, 15) === MASTER_RECORD_TYPE_ID.slice(0, 15);
const NAME_UNREAD = "The name of this record could not be read, so its Id is shown.";

/** An error whose message is already plain words for the person; `raw` goes under "Technical details". */
export class PlainError extends Error {
  constructor(message, raw = "") { super(message); this.raw = raw; }
}

/** The Id in what was typed or pasted (an Id of 15 or 18 characters, or the address of a record page): {id} or {error}. */
export function parseInput(text) {
  const s = String(text ?? "").trim();
  if (!s) return { error: "Paste a record Id (15 or 18 letters and digits) or the address of a record page." };
  const id = recordIdFromUrl(s);
  return id ? { id } : { error: "That is not a record Id or the address of a record page. An Id has 15 or 18 letters and digits, for example 001xx000003DGb2AAG." };
}

/** Which lookup is the current one. Only the newest lookup may change the page: an older one that answers (or fails)
 *  later is dropped. `start` returns a token; `isCurrent(token)` says whether it is still the newest. */
export function createRunTracker() {
  let latest = 0;
  let activeId = "";
  let busy = false;
  return {
    start(id) { latest += 1; activeId = id; busy = true; return latest; },
    isCurrent(token) { return token === latest; },
    /** Ends a run. True only when it was the newest (then nothing is running any more). */
    finish(token) { if (token !== latest) return false; busy = false; activeId = ""; return true; },
    /** Drops whatever is running (no answer of it will be used). */
    cancel() { latest += 1; busy = false; activeId = ""; },
    get busy() { return busy; },
    get activeId() { return activeId; },
  };
}

/** One lookup with newest-wins. `read(progress)` does the reading. Only the newest run calls onProgress, onResult, onError
 *  and onDone; onStart runs for every run that starts. A second request for the Id being read right now is ignored
 *  (returns false); anything else supersedes the run in progress. */
export async function runLookup(tracker, id, read, { onStart = () => {}, onProgress = () => {}, onResult = () => {}, onError = () => {}, onDone = () => {} } = {}) {
  if (tracker.busy && tracker.activeId === id) return false;
  const token = tracker.start(id);
  onStart();
  try {
    const result = await read((t) => { if (tracker.isCurrent(token)) onProgress(t); });
    if (tracker.isCurrent(token)) await onResult(result); // waited for: the caller learns the record was drawn (or that drawing failed)
  } catch (e) {
    if (tracker.isCurrent(token)) onError(e);
  } finally {
    if (tracker.finish(token)) onDone();
  }
  return true;
}

/** The heading that says which record the shown fields belong to: "Acme Corp (Account)", or the Id when the record has no name. */
export function recordHeading(facts) {
  const nameField = facts.fields.find((f) => f.nameField);
  const name = nameField && !isBlank(facts.record[nameField.name]) ? String(facts.record[nameField.name]) : facts.id;
  return `${name} (${facts.object.label})`;
}

/** Plain words for a failed read: {message, raw}. */
export function errorWords(e) {
  if (e instanceof PlainError) return { message: e.message, raw: e.raw };
  if (e?.status === 401) return { message: e.message, raw: e.detail || "" }; // SfApi already says the session expired
  if (!e?.status && /failed to fetch|networkerror|load failed|network request failed/i.test(e?.message || "")) {
    return { message: "Could not reach Salesforce. Check your connection, then try again. If you have been away a while, reload the Salesforce tab first.", raw: e.message };
  }
  return { message: "Salesforce could not read this record. If you have been away a while, reload the Salesforce tab and try again.", raw: e?.message || String(e) };
}

// ---------- values ----------

const TYPE_WORDS = {
  string: "Text", textarea: "Text area", picklist: "Picklist", multipicklist: "Multi-select picklist", reference: "Lookup", boolean: "Checkbox",
  int: "Number", long: "Number", double: "Number", currency: "Currency", percent: "Percent", date: "Date", datetime: "Date/Time", time: "Time",
  email: "Email", phone: "Phone", url: "URL", id: "Id", address: "Address", location: "Geolocation", base64: "File", combobox: "Combo box",
  encryptedstring: "Encrypted text", anyType: "Any type", complexvalue: "Compound value", json: "JSON",
};

/** The field's type in plain words, for example "Formula, date" or "Text, part of Billing Address". */
export function typeWords(f, parentLabel = "") {
  let t = TYPE_WORDS[f.type] || f.type || "Unknown";
  if (f.type === "textarea") t = f.htmlFormatted ? "Rich text area" : f.length > 255 ? "Long text area" : "Text area";
  if (f.autoNumber) t = "Auto number";
  else if (f.calculated) t = `${f.calculatedFormula ? "Formula" : "Calculated"}, ${t.toLowerCase()}`;
  return parentLabel ? `${t}, part of ${parentLabel}` : t;
}

/** A number with the field's decimal places (a number with no place count keeps up to 6). */
export function formatNumber(v, scale, locale, grouping = true) {
  const max = Number.isInteger(scale) ? scale : 6;
  return new Intl.NumberFormat(locale, { useGrouping: grouping, minimumFractionDigits: Number.isInteger(scale) && max <= 4 ? max : 0, maximumFractionDigits: max }).format(v);
}

/** A date with no time ("2026-12-09"): written from its own parts, so no time zone can move it to another day. */
export function formatDate(s, locale) {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(s);
  if (!m) return String(s);
  return new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])));
}

/** A date and time as the viewer's own clock shows it, with the zone's short name. */
export function formatDateTime(s, locale, timeZone) {
  const d = new Date(String(s).replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));
  if (Number.isNaN(d.getTime())) return String(s);
  return new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone }).format(d);
}

/** A time of day ("20:00:00.000Z"), as stored: there is no date, so nothing to move it by. */
export function formatTime(s, locale) {
  const m = /^(\d\d):(\d\d)(?::(\d\d))?/.exec(s);
  if (!m) return String(s);
  const opt = { hour: "numeric", minute: "2-digit", timeZone: "UTC" };
  if (+m[3]) opt.second = "2-digit";
  return new Intl.DateTimeFormat(locale, opt).format(new Date(Date.UTC(1970, 0, 1, +m[1], +m[2], +(m[3] || 0))));
}

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
/** Rich text without its tags (for reading only; the stored value keeps them). */
export function plainFromHtml(html) {
  return String(html).replace(/<\s*br\s*\/?>|<\/\s*(p|div|li|h\d)\s*>/gi, "\n").replace(/<[^>]*>/g, "")
    .replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (x) => ENTITIES[x]).replace(/\n{3,}/g, "\n\n").trim();
}

const isBlank = (v) => v === null || v === undefined || v === "";

/** What an address or geolocation object says, in one line ("" when it says nothing). */
function compoundText(v) {
  if (!v || typeof v !== "object") return String(v ?? "");
  if (!("street" in v || "city" in v) && ("latitude" in v || "longitude" in v)) return v.latitude == null || v.longitude == null ? "" : `${v.latitude}, ${v.longitude}`;
  return [v.street, v.city, [v.state || v.stateCode, v.postalCode].filter(Boolean).join(" "), v.country || v.countryCode].filter(Boolean).join(", ");
}

/** {shown, stored, empty, note} for one field value. `link` is what the reader found for a lookup's Id (or undefined).
 *  `stored` is only set when it adds something to `shown`. */
export function formatValue(f, v, { locale, timeZone, record = {}, link } = {}) {
  const out = (shown, stored = "", note = "") => ({ shown, stored: stored === shown ? "" : stored, empty: false, note });
  if (isBlank(v) || ((f.type === "address" || f.type === "location") && !compoundText(v))) return { shown: "", stored: "", empty: true, note: "" };
  switch (f.type) {
    case "boolean": return out(v === true || v === "true" ? "Yes" : "No");
    case "int": case "long": case "double": case "currency": case "percent": {
      const n = Number(v);
      if (!Number.isFinite(n)) return out(String(v));
      const scale = f.type === "int" || f.type === "long" ? 0 : Number.isInteger(f.scale) ? f.scale : f.type === "double" ? undefined : 2;
      // A whole-number field holding 1000 to 9999 is most likely a year (FiscalYear): no thousands separator, so it never reads "2,026".
      const wholeField = f.type === "int" || f.type === "long" || (f.type === "double" && f.scale === 0);
      let s = formatNumber(n, scale, locale, !(wholeField && Number.isInteger(n) && n >= 1000 && n <= 9999));
      if (f.type === "percent") s += "%";
      if (f.type === "currency" && typeof record.CurrencyIsoCode === "string" && record.CurrencyIsoCode) s += ` ${record.CurrencyIsoCode}`;
      const rounded = Number.isInteger(scale) && Number(n.toFixed(Math.min(scale, 100))) !== n;
      return out(s, rounded ? String(v) : ""); // the raw number only when the shown one is rounded
    }
    case "date": return out(formatDate(String(v), locale), String(v));
    case "datetime": return out(formatDateTime(v, locale, timeZone), String(v));
    case "time": return out(formatTime(String(v), locale), String(v));
    case "picklist": case "combobox": return out((f.picklistValues || []).find((p) => p.value === v)?.label || String(v), String(v));
    case "multipicklist": {
      const labels = String(v).split(";").map((x) => (f.picklistValues || []).find((p) => p.value === x)?.label || x);
      return out(labels.join("; "), String(v));
    }
    case "reference":
      if (f.name === "RecordTypeId" && isMasterType(v)) return out(NO_RECORD_TYPE, String(v));
      if (link && link.state === "read" && link.name) return out(f.referenceTo?.length > 1 && link.objectLabel ? `${link.name} (${link.objectLabel})` : link.name, String(v));
      return out(String(v), "", link && link.state === "blank" ? "" : NAME_UNREAD);
    case "base64": return out("File content (not downloaded)");
    case "address": case "location": return out(compoundText(v));
    default:
      if (typeof v === "object") return out(JSON.stringify(v));
      if (f.htmlFormatted) return out(plainFromHtml(v), String(v));
      return out(String(v));
  }
}

// ---------- the rows ----------

const SORT = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

/** One row per field of the object, with the value the record gave. `facts` = {fields, record, links}. Sorted by label.
 *  A field the record did not return is "notReturned", never "empty". */
export function buildRows(facts, opts = {}) {
  const { fields, record, links = {} } = facts;
  const byName = new Map(fields.map((f) => [f.name, f]));
  const rows = fields.map((f) => {
    const parent = f.compoundFieldName && f.compoundFieldName !== f.name ? byName.get(f.compoundFieldName) : null;
    const has = Object.prototype.hasOwnProperty.call(record, f.name);
    const v = has ? record[f.name] : undefined;
    const link = f.type === "reference" && typeof v === "string" ? links[v] : undefined;
    const fv = has ? formatValue(f, v, { ...opts, record, link }) : { shown: NOT_RETURNED, stored: "", empty: false, note: "" };
    const row = {
      name: f.name, label: f.label || f.name, type: f.type, typeText: typeWords(f, parent?.label || ""), updateable: f.updateable === true, file: f.type === "base64",
      partOf: parent ? parent.name : "", field: f, value: v, state: !has ? "notReturned" : fv.empty ? "empty" : "value",
      shown: fv.shown, stored: fv.stored, note: fv.note, long: fv.shown.split("\n").length > 4 || fv.shown.length > 240,
    };
    row.search = searchWords(`${row.label} ${row.name} ${row.shown} ${row.stored}`).join(" ");
    return row;
  });
  return rows.sort((a, b) => SORT.compare(a.label, b.label) || SORT.compare(a.name, b.name));
}

/** The rows to show for the search text and the "Hide empty fields" box. Every word typed must be found (any order). */
export function filterRows(rows, text, hideEmpty) {
  const words = searchWords(text);
  return rows.filter((r) => !(hideEmpty && r.state === "empty") && words.every((w) => r.search.includes(w)));
}

export function countText(shown, total) {
  return `Showing ${shown} of ${total} field${total === 1 ? "" : "s"}`;
}

/** The facts for the top of the page: [{label, text, copy}]. Skips what the object does not have. */
export function topFacts(facts, opts = {}) {
  const { record, links = {}, object } = facts;
  const out = [{ label: "Object", text: object.label }];
  const nameField = facts.fields.find((f) => f.nameField);
  if (nameField && !isBlank(record[nameField.name])) out.push({ label: "Record name", text: String(record[nameField.name]) });
  out.push({ label: "Record Id", text: facts.id, copy: facts.id });
  const who = (id) => (links[id]?.state === "read" && links[id].name ? links[id].name : `${id} (name could not be read)`);
  if (!isBlank(record.RecordTypeId)) out.push({ label: "Record type", text: isMasterType(record.RecordTypeId) ? NO_RECORD_TYPE : who(record.RecordTypeId) });
  for (const [label, by, at] of [["Created", "CreatedById", "CreatedDate"], ["Last modified", "LastModifiedById", "LastModifiedDate"]]) {
    const text = [isBlank(record[by]) ? "" : `by ${who(record[by])}`, isBlank(record[at]) ? "" : `on ${formatDateTime(record[at], opts.locale, opts.timeZone)}`].filter(Boolean).join(" ");
    if (text) out.push({ label, text });
  }
  return out;
}

/** The text for "Copy" of the shown list. */
export function copyText(facts, shownRows, totalRows, opts = {}) {
  const head = topFacts(facts, opts).map((x) => `${x.label}: ${x.text}`);
  const lines = shownRows.map((r) => `${r.label} [${r.name}]: ${r.state === "empty" ? EMPTY_WORD : r.shown}${r.stored ? ` (stored: ${r.stored})` : ""}`);
  return [...head, countText(shownRows.length, totalRows), "", ...lines].join("\n");
}

/** Rows for the CSV: the same fields as "Copy" (the shown ones). Label, API name, type, value, stored value. */
export function csvRows(shownRows) {
  return [["Label", "API name", "Type", "Value", "Stored value"], ...shownRows.map((r) => [r.label, r.name, r.typeText, r.state === "empty" ? "" : r.shown, r.stored])];
}

/** How many values in the file get an apostrophe in front (the rule is `csvGuards` in shared/csv.js). */
export function guardedCount(shownRows) {
  return csvRows(shownRows).slice(1).reduce((n, r) => n + r.filter(csvGuards).length, 0);
}

/** The sentence by the download button, or "" when no value is changed. */
export function guardNote(n) {
  return n ? `In the file, ${n} value${n === 1 ? "" : "s"} that start${n === 1 ? "s" : ""} with =, +, - or @ get${n === 1 ? "s" : ""} an apostrophe in front, so Excel shows ${n === 1 ? "it" : "them"} as text and does not calculate ${n === 1 ? "it" : "them"}.` : "";
}

/** The Ids of the lookups to name: {byObject: Map(object API name -> [ids]), unresolved: [ids]}.
 *  `objectOfPrefix` maps a 3 character Id prefix to an object name (a lookup that can point to several objects needs it). */
export function lookupTargets(fields, record, objectOfPrefix) {
  const byObject = new Map();
  const unresolved = [];
  const seen = new Set();
  for (const f of fields) {
    const v = record[f.name];
    if (f.type !== "reference" || typeof v !== "string" || !looksLikeId(v) || seen.has(v)) continue;
    if (f.name === "RecordTypeId" && isMasterType(v)) continue; // no record type: nothing to name
    seen.add(v);
    const obj = objectOfPrefix(v.slice(0, 3)) || (f.referenceTo?.length === 1 ? f.referenceTo[0] : null);
    if (!obj || !NAME_RE.test(obj)) { unresolved.push(v); continue; }
    if (!byObject.has(obj)) byObject.set(obj, []);
    byObject.get(obj).push(v);
  }
  return { byObject, unresolved };
}

/** One sentence about the lookups whose names could not be read, or "". */
export function linkProblemText(links) {
  const n = Object.values(links).filter((l) => l.state === "failed" || l.state === "missing").length;
  return n ? `The names of ${n} linked record${n === 1 ? "" : "s"} could not be read, so ${n === 1 ? "its Id is" : "their Ids are"} shown instead. They are marked on the rows.` : "";
}

/** One sentence when the org's newest Salesforce version could not be checked, or "". */
export function versionNoteText(facts) {
  return facts?.versionUnknown ? "The newest Salesforce version could not be checked, so fields added in the latest release may be missing." : "";
}

/** One sentence about the fields Salesforce did not return (their queries failed), or "". Says how many. */
export function notReturnedText(names = []) {
  const n = names.length;
  return n ? `${n} field${n === 1 ? "" : "s"} could not be read from Salesforce this time, so ${n === 1 ? "it is" : "they are"} marked "${NOT_RETURNED}" and ${n === 1 ? "is" : "are"} not empty. Try again, or ask your administrator if it keeps happening.` : "";
}

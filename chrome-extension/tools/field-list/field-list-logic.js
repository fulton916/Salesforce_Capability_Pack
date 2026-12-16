// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Field list for Excel": pure logic (no browser, no network). Turns an object's describe and its FieldDefinition
// rows into one row per field, words for the type, the filters and their counts, and the CSV / Excel text.
//
// Honesty rules kept here (the pack never shows a guess as a fact):
//  - a description or last-change read that failed says "Could not be read" and is never counted as "no description";
//  - a field Salesforce gives no entry for says so ("Not available from Salesforce"), it is not counted either;
//  - a standard field with an entry but no change date says "Not recorded by Salesforce", not a blank;
//  - nothing is cut: a cell longer than Excel's limit is continued in an extra column and the page and file say so;
//  - a count of records with a value (issue 144) is a number only when Salesforce counted it. Not counted yet, cannot be counted,
//    refused, too slow and stopped each have their own words and are never 0 or 0%.

import { searchWords } from "../../shared/pick.js";
import { toCsv, csvGuards } from "../../shared/csv.js";

export const EXCEL_CELL_LIMIT = 32767;

export const NOT_READ = "Could not be read";
export const NOT_AVAILABLE = "Not available from Salesforce";
export const NOT_RECORDED = "Not recorded by Salesforce";
export const NO_DESCRIPTION = "No description";

export const STANDARD_NOTE = "Standard field (Salesforce keeps no description for it)";

export const REQUIRED_NOTE = "Required means the field itself cannot be left empty when a record is saved, whichever way it comes in (a page, an import or the API). It is not counted when Salesforce fills the field in by itself when a record is created (for example the owner, which becomes the person creating it) or for a checkbox (it is always checked or unchecked). A custom field marked Required in Setup that also has a default value is counted and says \"Yes (has a default)\": it cannot be left empty, but a new record gets the default. Page layouts and validation rules can make more fields required; this page does not look at them.";
export const PICKLIST_NOTE = "Picklist values are the ones Salesforce's description of the object lists, for all record types together; values that only some record types offer are not told apart. Salesforce leaves inactive values out (checked in one developer org: a value that had been made inactive was not listed), so inactive values are not shown. For a dependent picklist the page names the controlling field; it does not say which value belongs to which controlling value.";
export const DEFINITION_NOTE = "Description, last change and data sensitivity come from Salesforce's field definition list, help text and everything else from the object's own description. Salesforce records no description or change date for its standard fields, so their Description stays empty (the Description note says \"Standard field\"; only custom fields can be listed as having no description) and their last change says \"Not recorded by Salesforce\". A Description that could not be read is empty too, and its Description note says \"Could not be read\".";
export const TIME_NOTE = (tz) => `Times are in your time zone${tz ? ` (${tz})` : ""}; the heading of the last-change column names it, on the page and in the file.`;

// ---------- the type, in words ----------

const BASE = {
  string: "Text", double: "Number", int: "Number", long: "Number", currency: "Currency", percent: "Percent", boolean: "Checkbox",
  date: "Date", datetime: "Date/Time", time: "Time", email: "Email", phone: "Phone", url: "URL", picklist: "Picklist",
  multipicklist: "Picklist (multi-select)", combobox: "Combo box", textarea: "Text area", address: "Address", location: "Geolocation",
  base64: "File data", encryptedstring: "Text (encrypted)", id: "Record Id", reference: "Lookup", anyType: "Any type",
  complexvalue: "Complex value", junctionIdList: "List of Ids",
};

const FAMILY_OF = {
  Text: "Text", "Text (encrypted)": "Text", Number: "Number", Currency: "Currency", Percent: "Percent", Checkbox: "Checkbox", Date: "Date",
  "Date/Time": "Date/Time", Time: "Time", Email: "Email", Phone: "Phone", URL: "URL", Picklist: "Picklist", "Picklist (multi-select)": "Picklist",
  "Combo box": "Picklist", "Text area": "Text area", Address: "Address", Geolocation: "Geolocation", "Record Id": "Record Id",
};

/** The order of the type choice. */
export const FAMILIES = ["Text", "Text area", "Picklist", "Lookup or master-detail", "Formula", "Calculated", "Auto number", "Number", "Currency", "Percent", "Checkbox", "Date", "Date/Time", "Time", "Email", "Phone", "URL", "Address", "Geolocation", "Record Id", "Other"];

const num = (n) => (Number.isFinite(Number(n)) ? Number(n) : null);

function sizeWords(f, word) {
  const p = num(f.precision);
  const s = num(f.scale);
  if (p) return `${word} (${p}, ${s ?? 0})`;
  return word;
}

/** `{text, family}`: the type in plain words ("Text (255)", "Picklist", "Lookup (Account)", "Formula (Number)") and the family the type choice groups it in. */
export function typeInfo(f) {
  const base = BASE[f.type] || String(f.type || "Unknown");
  if (f.autoNumber) return { text: "Auto number", family: "Auto number" };
  if (f.calculated) {
    const formula = f.calculatedFormula !== null && f.calculatedFormula !== undefined;
    return { text: `${formula ? "Formula" : "Calculated"} (${base})`, family: formula ? "Formula" : "Calculated" };
  }
  if (f.type === "reference") {
    const targets = (f.referenceTo || []).join(", ");
    const extra = String(f.extraTypeInfo || "");
    let word = "Lookup";
    if (f.custom && f.cascadeDelete) word = "Master-detail";
    else if (extra === "externallookup") word = "External lookup";
    else if (extra === "indirectlookup") word = "Indirect lookup";
    return { text: targets ? `${word} (${targets})` : word, family: "Lookup or master-detail" };
  }
  let text = base;
  if (f.type === "string") text = f.length ? `Text (${f.length})` : "Text";
  else if (f.type === "encryptedstring") text = f.length ? `Text (encrypted, ${f.length})` : "Text (encrypted)";
  else if (f.type === "textarea") {
    const len = num(f.length);
    const extra = String(f.extraTypeInfo || "");
    if (extra === "richtextarea") text = `Rich text area${len ? ` (${len})` : ""}`;
    else if (extra === "plaintextarea" || (len && len > 255)) text = `Long text area${len ? ` (${len})` : ""}`;
    else text = `Text area${len ? ` (${len})` : ""}`;
  } else if (f.type === "double" || f.type === "currency" || f.type === "percent") text = sizeWords(f, base);
  else if (f.type === "int" || f.type === "long") {
    const d = num(f.digits);
    text = d ? `Number (${d}, 0)` : "Number (whole)";
  } else if (f.type === "picklist" && f.restrictedPicklist) text = "Picklist (restricted)";
  const family = FAMILY_OF[base] || (f.type === "long" || f.type === "int" ? "Number" : "Other");
  return { text, family: FAMILIES.includes(family) ? family : "Other" };
}

/** Required in the sense of REQUIRED_NOTE: Salesforce does not accept an empty value on a field you can fill in, and does not fill it in itself
 *  on create (`defaultedOnCreate`, such as OwnerId). A checkbox is never empty. */
export function isRequired(f) {
  if (f.nillable !== false || f.createable !== true || f.type === "boolean") return false;
  // A custom field Setup marks Required is `nillable: false` also when it has a default value (then `defaultedOnCreate` is true as well; checked live: a required
  // text field with the default value formula "x"). Only Salesforce's own fields that it fills in itself (OwnerId) are left out.
  return f.custom === true || f.defaultedOnCreate !== true;
}

/** True for a required custom field that has a default value, so an empty value is filled in with the default when a record is created. */
export const requiredHasDefault = (f) => isRequired(f) && f.custom === true && f.defaultedOnCreate === true;

// ---------- picklist values ----------

/** `{values: [{label, value, isDefault}], text, count, controller: {api, label}|null}` for a picklist field; null for any other field. */
export function picklistInfo(f, fieldsByName = new Map()) {
  if (!Array.isArray(f.picklistValues) || !f.picklistValues.length) {
    if (f.type !== "picklist" && f.type !== "multipicklist" && f.type !== "combobox") return null;
  }
  const values = (f.picklistValues || []).map((v) => ({ label: String(v.label ?? v.value ?? ""), value: String(v.value ?? ""), isDefault: !!v.defaultValue, active: v.active !== false }));
  const word = (v) => {
    const bits = [];
    if (v.value !== v.label) bits.push(`stored as ${v.value}`);
    if (v.isDefault) bits.push("default");
    if (!v.active) bits.push("inactive");
    return bits.length ? `${v.label} (${bits.join(", ")})` : v.label;
  };
  let controller = null;
  if (f.controllerName) {
    const c = fieldsByName.get(String(f.controllerName).toLowerCase());
    controller = { api: f.controllerName, label: c?.label || f.controllerName };
  }
  return { values, count: values.length, text: values.map(word).join("; "), word, controller };
}

export const controllerText = (c) => (c ? `Depends on ${c.label} (${c.api})` : "");

// ---------- can the field be counted? ----------

export const CHECKBOX_WHY = "Salesforce does not allow filtering on this checkbox, so the records where it is checked cannot be counted";
export const COUNT_WHO_NOTE = "The counts are of the records you are allowed to see. Salesforce leaves out the records that sharing hides from you, so a count is not \"all the records in the org\" and another person may get a different number.";
export const COUNT_COST_NOTE = "Counting asks Salesforce one question for the number of records, one for about every 50 ordinary fields, and one for each checkbox and multi-select picklist (and a few other fields), so a big object takes a while and Salesforce may refuse or time out. Press Stop at any time.";
export const COUNT_RULE_NOTE = "For most fields \"Records with a value\" is the number of records where the field is not empty. For a checkbox it is the number of records where the box is checked (a checkbox is never empty, so \"checked\" is what shows whether anyone uses it), and the file's \"What was counted\" column says which. A field is counted only when Salesforce's description of it says it can be counted or filtered on. Long text, rich text, whole addresses and geolocations, file data and encrypted fields cannot be. A field that could not be counted says why and is never shown as 0.";
/** The words for "what was counted" in the page and the file. */
export const WHAT_VALUE = "Has a value";
export const WHAT_CHECKED = "Checked";

// Types Salesforce refuses even in `WHERE field != null` (checked live: a whole address is refused although the describe says it can be filtered).
const NO_FILTER_TYPES = new Set(["address", "location", "base64", "encryptedstring", "anyType", "complexvalue", "json"]);

/** Whether Salesforce can count the field, and how: `{can, kind: "ok"|"checkbox"|"nonnull"|"type", why}`.
 *  `ok`: `COUNT(field)` in a batch (the describe says `aggregatable`). `checkbox`: one question `WHERE field = true`, the records where it is checked.
 *  `nonnull`: one question `WHERE field != null` for a field that cannot be aggregated but can be filtered on (the describe says `filterable`): multi-select
 *  picklists, times and the like. `type`: cannot be counted, with the plain reason. A describe without the flags is counted when asked, and a refusal is then told per field. */
export function countInfo(f) {
  if (f.type === "boolean") {
    if (f.filterable === false) return { can: false, kind: "type", why: CHECKBOX_WHY };
    return { can: true, kind: "checkbox", why: "" };
  }
  if (f.aggregatable !== false) return { can: true, kind: "ok", why: "" };
  const len = Number(f.length) || 0;
  let why = "Salesforce does not allow counting this field";
  if (f.type === "textarea") why = String(f.extraTypeInfo || "") === "richtextarea" ? "Rich text fields cannot be counted by Salesforce" : len > 255 || String(f.extraTypeInfo || "") === "plaintextarea" ? "Long text fields cannot be counted by Salesforce" : "Text areas of this kind cannot be counted by Salesforce";
  else if (f.type === "multipicklist") why = "Salesforce does not allow counting or filtering on this multi-select picklist";
  else if (f.type === "address" || f.type === "location") why = "Salesforce cannot count a whole address or geolocation; its parts (street, city, latitude and so on) are counted in their own rows";
  else if (f.type === "base64") why = "File data fields cannot be counted by Salesforce";
  else if (f.type === "encryptedstring") why = "Encrypted fields cannot be counted by Salesforce";
  if (f.filterable === true && !NO_FILTER_TYPES.has(f.type)) return { can: true, kind: "nonnull", why: "" };
  return { can: false, kind: "type", why };
}

/** Whether the values of a picklist can be counted one by one (issue 273): `{kind: "picklist"|"multi"|"none", can, why}`. A picklist is counted with one
 *  GROUP BY question, so Salesforce's `groupable` flag decides (a describe without it is tried); a multi-select picklist with one INCLUDES question per value,
 *  so it needs `filterable: true`. Any other field has no values to count (`none`). */
export function valueInfo(f) {
  if (f.type === "picklist") {
    if (f.groupable === false) return { kind: "picklist", can: false, why: "Salesforce does not allow grouping the records by this picklist, so its values cannot be counted" };
    return { kind: "picklist", can: true, why: "" };
  }
  if (f.type === "multipicklist") {
    if (f.filterable !== true) return { kind: "multi", can: false, why: "Salesforce does not allow filtering on this multi-select picklist, so its values cannot be counted" };
    return { kind: "multi", can: true, why: "" };
  }
  return { kind: "none", can: false, why: "" };
}

// ---------- rows ----------

const API_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
export const isApiName = (s) => API_NAME.test(String(s || ""));

function defaultText(f) {
  if (f.type === "boolean") return f.defaultValue === true ? "Checked" : f.defaultValue === false ? "Unchecked" : "";
  if (f.defaultValueFormula) return `Formula: ${f.defaultValueFormula}`;
  if (f.defaultValue !== null && f.defaultValue !== undefined && f.defaultValue !== "") return String(f.defaultValue);
  return "";
}

/** The description of a field: `{state: value|empty|part|absent|failed, text}`. `text` is only ever the real description ("" in every other state);
 *  the reason a description is missing is told by `descriptionNote`. */
function descriptionOf(defs, entry, partOf) {
  if (defs.state !== "ok") return { state: "failed", text: "" };
  if (entry) {
    const d = String(entry.description ?? "");
    return d.trim() ? { state: "value", text: d } : { state: "empty", text: "" };
  }
  if (partOf) return { state: "part", text: "" };
  return { state: "absent", text: "" };
}

function lastChangedOf(defs, entry, partOf) {
  if (defs.state !== "ok") return { state: "failed", ms: null, by: "" };
  if (entry) {
    const ms = Date.parse(entry.lastModifiedDate || "");
    if (Number.isFinite(ms)) return { state: "value", ms, by: String(entry.lastModifiedBy || "") };
    return { state: "none", ms: null, by: "" };
  }
  return { state: partOf ? "part" : "absent", ms: null, by: "" };
}

function sensitivityOf(defs, entry) {
  if (defs.state !== "ok") return { state: "failed", text: NOT_READ };
  if (!entry) return { state: "absent", text: NOT_AVAILABLE };
  const t = String(entry.sensitivity || "");
  return t ? { state: "value", text: t } : { state: "empty", text: "" };
}

function fromField(obj, f, byName, defs) {
  const entry = defs.state === "ok" ? defs.byName.get(String(f.name).toLowerCase()) : null;
  // Salesforce names the field itself as its compound field on some fields (Account.Name): that is not a part of anything
  const compound = f.compoundFieldName && String(f.compoundFieldName).toLowerCase() !== String(f.name).toLowerCase() ? f.compoundFieldName : "";
  const parent = compound ? byName.get(String(compound).toLowerCase()) : null;
  const partOf = compound ? (parent?.label || compound) : "";
  const t = typeInfo(f);
  const pick = picklistInfo(f, byName);
  const help = String(f.inlineHelpText ?? "");
  return {
    key: `${obj.api}.${f.name}`,
    object: obj.api, objectLabel: obj.label,
    label: String(f.label || f.name), api: f.name,
    typeText: t.text, family: t.family,
    required: isRequired(f), requiredDefault: requiredHasDefault(f),
    description: descriptionOf(defs, entry, partOf),
    helpText: help,
    picklist: pick,
    lastChanged: lastChangedOf(defs, entry, partOf),
    custom: !!f.custom,
    unique: !!f.unique, externalId: !!f.externalId,
    defaultText: defaultText(f),
    formulaText: f.calculated && f.calculatedFormula ? String(f.calculatedFormula) : "",
    partOf,
    sensitivity: sensitivityOf(defs, entry),
    count: countInfo(f),
    valueCount: valueInfo(f),
    definitionOnly: false,
  };
}

// The type of a field only the definition list has, in the same words as the other rows. The list's own `DataType` text ("Lookup(Campaign)") is translated into the
// language of the org ("Reference(Campagne)" in a French one), so it is never used; the columns used are ValueTypeId (checked live: id, boolean, string, double, integer,
// date, datetime, time, address ...), ExtraTypeInfo, ReferenceTo and IsCalculated, which are not translated. ValueTypeId does not tell a text from a picklist, so a
// "string" is shown as "Text or picklist" and is not put in the Text choice. What cannot be worked out is "Other".
const VALUE_TYPE = { boolean: "boolean", date: "date", datetime: "datetime", time: "time", double: "double", integer: "int", long: "long", address: "address", location: "location", base64: "base64" };

/** `{text, family}` of a definition entry (see `definitionsFrom`), from the columns that are not translated; never the raw `DataType`. */
export function definitionType(entry) {
  const vt = String(entry.valueType || "").toLowerCase();
  const targets = Array.isArray(entry.referenceTo) ? entry.referenceTo.filter((t) => typeof t === "string" && /^\w+$/.test(t)) : [];
  if (entry.calculated) return { text: "Calculated", family: "Calculated" };
  if (vt === "id") return targets.length ? typeInfo({ type: "reference", referenceTo: targets, extraTypeInfo: entry.extraTypeInfo }) : typeInfo({ type: "id" });
  if (VALUE_TYPE[vt]) return typeInfo({ type: VALUE_TYPE[vt] });
  if (vt === "string") return { text: "Text or picklist", family: "Other" };
  return { text: "Other", family: "Other" };
}

function fromDefinition(obj, entry) {
  return {
    key: `${obj.api}.${entry.api}`,
    object: obj.api, objectLabel: obj.label,
    label: String(entry.label || entry.api), api: entry.api,
    typeText: definitionType(entry).text, family: definitionType(entry).family,
    required: null,
    description: String(entry.description ?? "").trim() ? { state: "value", text: String(entry.description) } : { state: "empty", text: "" },
    helpText: "",
    picklist: null,
    lastChanged: Number.isFinite(Date.parse(entry.lastModifiedDate || "")) ? { state: "value", ms: Date.parse(entry.lastModifiedDate), by: String(entry.lastModifiedBy || "") } : { state: "none", ms: null, by: "" },
    custom: /__[A-Za-z]+$/.test(entry.api) && !/__r$/i.test(entry.api),
    unique: false, externalId: false, defaultText: "", formulaText: "", partOf: "",
    sensitivity: String(entry.sensitivity || "") ? { state: "value", text: String(entry.sensitivity) } : { state: "empty", text: "" },
    count: { can: false, kind: "type", why: "This field is not in the object's description (it is only in Salesforce's field definition list), so this page cannot put it in a count question" },
    definitionOnly: true,
  };
}

/** Rows for one object. `obj` is `{api, label}`, `describe` the object's describe, `defs` is `{state: "ok", byName: Map(lower api name -> entry)}` or `{state: "failed"}`.
 *  Every field of the describe is a row. A field only the definition list has is added as a row too (`definitionOnly`), so nothing Salesforce names is left out. */
export function buildRows(obj, describe, defs) {
  const fields = Array.isArray(describe?.fields) ? describe.fields : [];
  const byName = new Map(fields.map((f) => [String(f.name).toLowerCase(), f]));
  const rows = fields.map((f) => fromField(obj, f, byName, defs));
  if (defs.state === "ok") {
    for (const [lower, entry] of defs.byName) if (!byName.has(lower)) rows.push(fromDefinition(obj, entry));
  }
  return sortRows(rows);
}

const collator = new Intl.Collator("en", { sensitivity: "base", numeric: true });
/** Rows by field label like Setup's list (then API name), staying together by object in the order the objects were picked. */
export function sortRows(rows) {
  const order = new Map();
  for (const r of rows) if (!order.has(r.object)) order.set(r.object, order.size);
  return rows.slice().sort((a, b) => order.get(a.object) - order.get(b.object) || collator.compare(a.label, b.label) || collator.compare(a.api, b.api));
}

/** The targets of a ReferenceTo value: the data API answers `{"referenceTo": ["Campaign"]}` (an object, or its text); anything else is an empty list. */
function referenceTargets(v) {
  let x = v;
  if (typeof x === "string") { try { x = JSON.parse(x); } catch { return []; } }
  const list = x && typeof x === "object" && !Array.isArray(x) ? x.referenceTo : x;
  return Array.isArray(list) ? list.map(String) : [];
}

/** Entries of a FieldDefinition read as `{api, label, valueType, extraTypeInfo, referenceTo, calculated, description, lastModifiedDate, lastModifiedBy, sensitivity}`, keyed by lower-case API name. */
export function definitionsFrom(records) {
  const byName = new Map();
  for (const r of records || []) {
    const api = String(r.QualifiedApiName || "");
    if (!api) continue;
    byName.set(api.toLowerCase(), {
      api, label: r.Label, valueType: r.ValueTypeId, extraTypeInfo: r.ExtraTypeInfo, referenceTo: referenceTargets(r.ReferenceTo), calculated: r.IsCalculated === true,
      description: r.Description, lastModifiedDate: r.LastModifiedDate,
      lastModifiedBy: r.LastModifiedBy?.Name || "", sensitivity: r.SecurityClassification,
    });
  }
  return byName;
}

// ---------- the words on the page ----------

/** The Description cell: the real description and nothing else (empty when there is none). `{text, kind}`. */
export function descriptionCell(row) {
  const d = row.description;
  return { text: d.state === "value" ? d.text : "", kind: "value" };
}

/** The "Description note" cell: why the Description cell is empty, `{text, kind}` with kind "quiet" or "warn" (could not be read). Empty when there is a description. */
export function descriptionNote(row) {
  const d = row.description;
  if (d.state === "value") return { text: "", kind: "quiet" };
  if (d.state === "failed") return { text: NOT_READ, kind: "warn" };
  if (d.state === "part") return { text: `Part of ${row.partOf}`, kind: "quiet" };
  if (d.state === "absent") return { text: NOT_AVAILABLE, kind: "quiet" };
  return { text: row.custom ? NO_DESCRIPTION : STANDARD_NOTE, kind: "quiet" };
}

/** A name cut into pieces where a line may break on the page: after "_" and "/", between a lower-case letter or digit and a capital ("BillingGeocodeAccuracy"
 *  -> "Billing", "Geocode", "Accuracy") and before the last capital of a run of capitals that starts a word ("DandBCompany" -> "Dand", "B", "Company"). Joined again the
 *  pieces are exactly the text; the page puts a `wbr` between them, so a name breaks only there and never inside a piece. */
export function breakPieces(text) {
  const s = String(text ?? "");
  return s ? s.split(/(?<=[_\/])|(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/) : [];
}

/** The time zone as the page shows it in the column heading: "America/New York" (the underscores of the zone name are spaces, so a line breaks there or after "/"). The file keeps the real name. */
export const zoneOnPage = (tz) => String(tz ?? "").replace(/_/g, " ");

/** The pieces of the Object cell on the page: the label, and the API name only when it is a different word. */
export const objectCellParts = (row) => (row.objectLabel === row.object ? [row.objectLabel] : [row.objectLabel, row.object]);

export function helpCell(row) {
  if (row.definitionOnly) return { text: NOT_AVAILABLE, kind: "quiet" };
  return row.helpText.trim() ? { text: row.helpText, kind: "value" } : { text: "None", kind: "quiet" };
}

export function requiredWords(row) {
  return row.required === null ? "Not known" : row.required ? (row.requiredDefault ? "Yes (has a default)" : "Yes") : "No";
}

const pad2 = (n) => String(n).padStart(2, "0");
/** "2026-11-12 22:48" in time zone `tz` (the browser's own when omitted). */
export function formatLocal(ms, tz) {
  if (!Number.isFinite(ms)) return "";
  const f = new Intl.DateTimeFormat("en-US", { ...(tz ? { timeZone: tz } : {}), hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  const p = {};
  for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** `{when, by, kind}` for the last-change cell and the two CSV columns. */
export function lastChangedCell(row, tz) {
  const c = row.lastChanged;
  if (c.state === "value") return { when: formatLocal(c.ms, tz), by: c.by || "Not recorded", kind: "value" };
  if (c.state === "failed") return { when: NOT_READ, by: NOT_READ, kind: "warn" };
  if (c.state === "none") return { when: NOT_RECORDED, by: NOT_RECORDED, kind: "quiet" };
  if (c.state === "part") return { when: `Part of ${row.partOf}`, by: "", kind: "quiet" };
  return { when: NOT_AVAILABLE, by: NOT_AVAILABLE, kind: "quiet" };
}

// ---------- search and filters ----------

const hayCache = new WeakMap();
function hayOf(row) {
  let h = hayCache.get(row);
  if (h === undefined) {
    const parts = [row.label, row.api, row.description.state === "value" ? row.description.text : "", row.helpText];
    if (row.picklist) for (const v of row.picklist.values) parts.push(v.label, v.value);
    h = searchWords(parts.join(" ")).join(" ");
    hayCache.set(row, h);
  }
  return h;
}

/** Words typed in the search box. */
export const searchTerms = (text) => searchWords(text);

export function matchesSearch(row, words) {
  if (!words || !words.length) return true;
  const h = hayOf(row);
  return words.every((w) => h.includes(w));
}

/** The one definition of "custom field with no description": a field that can carry a description (a custom one; Setup gives standard fields none),
 *  the read worked and the description is empty. A failed or missing entry is not counted. */
export const hasNoDescription = (row) => row.custom && row.description.state === "empty";

function passes(row, f, skip) {
  if (skip !== "search" && !matchesSearch(row, f.words)) return false;
  if (skip !== "object" && f.object && row.object !== f.object) return false;
  if (skip !== "type" && f.type && row.family !== f.type) return false;
  if (skip !== "custom" && f.custom && !row.custom) return false;
  if (skip !== "noDescription" && f.noDescription && !hasNoDescription(row)) return false;
  if (skip !== "required" && f.required && row.required !== true) return false;
  if (skip !== "noValues" && f.noValues && !hasNoValues(row, f.counts)) return false;
  return true;
}

/** Filters: `{words, object, type, custom, noDescription, required, noValues, counts}` (all optional; `counts` is what the page holds, see `countCell`). */
export function filterRows(rows, f = {}) {
  return rows.filter((r) => passes(r, f));
}

/** How many fields each choice would show, given the other choices as they are now (what you would get by ticking it). */
export function facetCounts(rows, f = {}) {
  const out = { custom: 0, noDescription: 0, required: 0, noValues: 0, types: new Map(), objects: new Map() };
  for (const r of rows) {
    if (passes(r, f, "custom") && r.custom) out.custom++;
    if (passes(r, f, "noDescription") && hasNoDescription(r)) out.noDescription++;
    if (passes(r, f, "required") && r.required === true) out.required++;
    if (passes(r, f, "noValues") && hasNoValues(r, f.counts)) out.noValues++;
    if (passes(r, f, "type")) out.types.set(r.family, (out.types.get(r.family) || 0) + 1);
    if (passes(r, f, "object")) out.objects.set(r.object, (out.objects.get(r.object) || 0) + 1);
  }
  return out;
}

/** Fields whose description is not known (read failed, or Salesforce gives none): they are never counted as "No description". */
export function descriptionGaps(rows) {
  let failed = 0, absent = 0;
  for (const r of rows) {
    if (r.description.state === "failed") failed++;
    else if (r.description.state === "absent") absent++;
  }
  return { failed, absent };
}

const nf = (n) => Number(n).toLocaleString("en-US");

/** "Showing 12 of 1,034 fields." */
export function countLine(shown, total) {
  return `Showing ${nf(shown)} of ${nf(total)} field${total === 1 ? "" : "s"}.`;
}

/** The sentence under the filters when "Custom fields with no description" is ticked and some custom fields could not be judged. */
export function noDescriptionNote(rows, filters) {
  const g = descriptionGaps(filterRows(rows, { ...filters, noDescription: false }).filter((r) => r.custom));
  const bits = [];
  if (g.failed) bits.push(`${nf(g.failed)} custom field${g.failed === 1 ? "" : "s"} whose description could not be read`);
  if (g.absent) bits.push(`${nf(g.absent)} custom field${g.absent === 1 ? "" : "s"} that Salesforce gives no description entry for`);
  return bits.length ? `Not counted as having no description: ${bits.join(" and ")}.` : "";
}

// ---------- how many records have a value (issue 144) ----------
//
// `counts` is a Map from object API name to `{total, cells, stopped}`:
//   total: `{state: "ok", n}` or `{state: "failed", problem, raw}`;
//   cells: Map from lower-case field API name to one of
//     `{state: "counted", n, how?: "checked"}`, `{state: "norecords"}`, `{state: "type", why}`, `{state: "notasked", problem}`,
//     `{state: "failed", problem, raw}` or `{state: "stopped"}`.
// An object that is not in the Map has not been counted. Nothing here ever turns a missing or failed count into 0.

const pctOf = (n, total) => (n / total) * 100;

/** The percentage in words for the page: "24%", "less than 1%" (never "0%" while the count is above 0), "more than 99%" (never "100%" unless all
 *  records have a value). Empty when the total is not known or is 0. */
export function percentWords(n, total) {
  if (!(total > 0) || !Number.isFinite(n)) return "";
  if (n <= 0) return "0%";
  if (n >= total) return "100%";
  const p = pctOf(n, total);
  if (p < 1) return "less than 1%";
  if (p >= 99.5) return "more than 99%";
  return `${Math.round(p)}%`;
}

/** The percentage as a plain number for the CSV column ("24.08", "0.004", "99.998889"): two decimals, more when two would show 0 for a count above 0
 *  or 100 for a count below all (never "100" unless every record has a value). Empty when not known. */
export function percentNumber(n, total) {
  if (!(total > 0) || !Number.isFinite(n)) return "";
  if (n <= 0) return "0";
  if (n >= total) return "100";
  const p = pctOf(n, total);
  if (p < 0.01) return Number(p.toFixed(6)) === 0 ? "0.000001" : String(Number(p.toFixed(6)));
  let t = Number(p.toFixed(2));
  if (t >= 100) t = Number(p.toFixed(6));
  if (t >= 100) return "99.999999";
  return String(t);
}

/** What a refused or failed count means, in plain words: `{kind, wide, message, raw}`. `e` is a SalesforceError (`status`, `errorCode`, `message`) or any error.
 *  `wide` is true when the problem is about the object or the connection and not about one field (a timeout, no access, an object that cannot
 *  be queried, no connection): retrying the same fields in smaller pieces would only repeat it. `kind`: "session" (401), "timeout", "denied", "gone",
 *  "field", "refused", "network" or "other". `what` is "object" or "field", for the sentence. */
export function classifyCountError(e, what = "field") {
  const raw = String(e?.detail || e?.message || e || "");
  const status = Number(e?.status) || 0;
  const code = String(e?.errorCode || "");
  const text = `${code} ${raw}`;
  const thing = what === "object" ? "the number of records of this object" : "this field";
  if (status === 401) return { kind: "session", wide: true, message: "Your Salesforce session has expired. Reload the Salesforce tab, then try again.", raw };
  if (/QUERY_TIMEOUT|REQUEST_RUNNING_TOO_LONG|timed? ?out|running for too long|too long/i.test(text)) {
    return { kind: "timeout", wide: true, message: `Salesforce took too long to count ${what === "object" ? "the records of this object" : "this field"} (the object has many records). Try again later, for example when fewer people are using the org.`, raw };
  }
  if (status === 403 || /INSUFFICIENT_ACCESS|FORBIDDEN/i.test(code)) return { kind: "denied", wide: true, message: "You may not be allowed to count the records of this object.", raw };
  if (status === 404) return { kind: "gone", wide: true, message: "Salesforce does not have this object, or it is not visible to you.", raw };
  if (e && e.name === "TypeError") return { kind: "network", wide: true, message: "Salesforce could not be reached. Check your connection and the Salesforce tab, then try again.", raw };
  if (/BIG_OBJECT_UNSUPPORTED/i.test(text)) return { kind: "refused", wide: true, message: "Salesforce does not count the records of this kind of object (a big object).", raw };
  if (status === 400 && (/INVALID_FIELD|INVALID_TYPE/.test(code) || /does not support aggregate|Invalid field|No such column/i.test(raw))) {
    return { kind: "field", wide: false, message: what === "object" ? "Salesforce refused to count this object." : "Salesforce refused to count this field.", raw };
  }
  if (status === 400) return { kind: "refused", wide: true, message: `Salesforce refused to count ${thing}. It may need a filter, which this page does not add.`, raw };
  return { kind: "other", wide: status >= 500 || !status, message: `Salesforce answered with an error when counting ${thing}.`, raw };
}

/** The count of one field: `{state, kind: "value"|"quiet"|"warn", text, note, what, n, of, pct, raw}`.
 *  `text` is the sentence for the page cell (empty before the object is counted), `note` the reason for the file's "Count note" column, `what` what was
 *  counted ("Has a value" or "Checked"; empty unless a number was counted), `n`, `of` and `pct` the numbers for the file (empty strings unless Salesforce
 *  gave them). A counted cell has `how: "checked"` for a checkbox. */
export function countCell(row, counts) {
  const none = { n: "", of: "", pct: "", raw: "", what: "" };
  const oc = counts ? counts.get(row.object) : null;
  if (!oc) return { state: "notyet", kind: "quiet", text: "", note: "Not counted yet", ...none };
  const total = oc.total && oc.total.state === "ok" ? oc.total.n : null;
  const c = oc.cells.get(String(row.api).toLowerCase());
  if (!c) return { state: "missing", kind: "warn", text: "Not counted", note: "No count was made for this field", ...none };
  const of = total === null ? "" : String(total);
  switch (c.state) {
    case "counted": {
      const checked = c.how === "checked";
      const what = checked ? WHAT_CHECKED : WHAT_VALUE;
      if (total === null) {
        return { state: "counted", kind: "value", text: `${checked ? "Checked on " : ""}${nf(c.n)}${checked ? " records" : ""} (the number of records could not be read, so there is no percent)`, note: "The number of records could not be read, so there is no percent", what, n: String(c.n), of: "", pct: "", raw: "" };
      }
      const text = checked
        ? (c.n === 0 ? `Never checked (0 of ${nf(total)})` : `Checked on ${nf(c.n)} of ${nf(total)} (${percentWords(c.n, total)})`)
        : `${nf(c.n)} of ${nf(total)} (${percentWords(c.n, total)})`;
      return { state: "counted", kind: "value", text, note: checked ? "Number of records where the box is checked" : "", what, n: String(c.n), of, pct: percentNumber(c.n, total), raw: "" };
    }
    case "norecords":
      return { state: "norecords", kind: "quiet", text: "No records", note: "No records", n: "", of: "0", pct: "", raw: "", what: "" };
    case "type":
      return { state: "type", kind: "quiet", text: `Not counted: ${c.why}`, note: c.why, ...none, of };
    case "failed":
      return { state: "failed", kind: "warn", text: `Could not be counted: ${c.problem}`, note: `Could not be counted: ${c.problem}`, ...none, of, raw: c.raw || "" };
    case "notasked":
      return { state: "notasked", kind: "warn", text: c.problem, note: c.problem, ...none, of, raw: c.raw || "" };
    default:
      return { state: "stopped", kind: "warn", text: "Not counted (stopped)", note: "Not counted (stopped)", ...none, of };
  }
}

/** What to tell about the fields that were never asked when the reader gave up on an object (`p` is the classified error that made it give up). */
export function notAskedWords(p) {
  const why = p && p.kind === "timeout" ? "Salesforce kept taking too long on this object"
    : p && p.kind === "denied" ? "you may not be allowed to count the records of this object"
    : p && p.kind === "network" ? "Salesforce could not be reached"
    : "Salesforce kept refusing or failing on this object";
  return `Not counted: ${why}, so the rest was not asked.`;
}

/** True only for a field Salesforce counted and found empty in every record (a real 0). A field that was not counted, could not be counted or
 *  has no records never matches. */
export function hasNoValues(row, counts) {
  const c = countCell(row, counts);
  return c.state === "counted" && c.n === "0";
}

/** The sentence under the filters when "Fields with no values" is ticked: what it could not judge. */
export function noValuesNote(rows, filters) {
  const base = filterRows(rows, { ...filters, noValues: false });
  const t = { notyet: 0, other: 0 };
  for (const r of base) {
    const s = countCell(r, filters.counts).state;
    if (s === "notyet") t.notyet++;
    else if (s !== "counted") t.other++;
  }
  const bits = [];
  if (t.notyet) bits.push(`${nf(t.notyet)} field${t.notyet === 1 ? "" : "s"} of objects you have not counted yet`);
  if (t.other) bits.push(`${nf(t.other)} field${t.other === 1 ? "" : "s"} that could not be counted, were stopped, were not asked or belong to an object with no records`);
  return bits.length ? `Not counted as having no values: ${bits.join(" and ")}.` : "";
}

/** One object's result in words: `{line, problems: [{text, raw}]}`. `rows` are the object's fields. */
export function countSummary(obj, rows, counts) {
  const oc = counts.get(obj.api);
  if (!oc) return { line: "", problems: [] };
  const t = { counted: 0, none: 0, norecords: 0, type: 0, failed: 0, notasked: 0, stopped: 0, missing: 0, checked: 0 };
  for (const r of rows) {
    if (r.object !== obj.api) continue;
    const c = countCell(r, counts);
    if (c.state === "counted") { t.counted++; if (c.what === WHAT_CHECKED) t.checked++; if (c.n === "0") t.none++; } else if (t[c.state] !== undefined) t[c.state]++;
  }
  const plural = (n, one, many) => `${nf(n)} ${n === 1 ? one : many}`;
  const head = oc.total.state === "ok"
    ? (oc.total.n === 0 ? `${obj.label}: no records you can see.` : `${obj.label}: ${plural(oc.total.n, "record", "records")} you can see.`)
    : `${obj.label}: the number of records could not be read.`;
  const bits = [];
  if (t.counted) bits.push(`${plural(t.counted, "field", "fields")} counted${t.checked ? ` (${plural(t.checked, "checkbox", "checkboxes")} by how many records are checked)` : ""}${t.none ? `, ${nf(t.none)} with no values or never checked` : ""}`);
  if (t.type) bits.push(`${nf(t.type)} cannot be counted by Salesforce`);
  if (t.failed) bits.push(`${nf(t.failed)} could not be counted`);
  if (t.notasked) bits.push(`${nf(t.notasked)} not asked, because the counting of this object kept failing`);
  if (t.stopped) bits.push(`${nf(t.stopped)} not counted (stopped)`);
  if (t.missing) bits.push(`${nf(t.missing)} not counted`);
  const problems = [];
  if (oc.total.state !== "ok") problems.push({ text: `${obj.label}: the number of records could not be read (${String(oc.total.problem).replace(/\.$/, "")}).${t.counted ? " The counts have no percent." : ""}`, raw: oc.total.raw || "" });
  return { line: `${head}${bits.length ? ` ${bits.join("; ")}.` : ""}`, problems };
}

// ---------- the result of a read ----------

/** One line about every chosen object: `{api, label, state: "ok"|"failed", fields, defsFailed, problem, raw, defsProblem, defsRaw}`. */
export function summaryLine(result) {
  const ok = result.objects.filter((o) => o.state === "ok");
  const failed = result.objects.filter((o) => o.state === "failed");
  const fields = ok.reduce((n, o) => n + o.fields, 0);
  let s = `${nf(fields)} field${fields === 1 ? "" : "s"} of ${nf(ok.length)} object${ok.length === 1 ? "" : "s"}`;
  if (failed.length) s += `; ${nf(failed.length)} object${failed.length === 1 ? "" : "s"} could not be read`;
  return s + ".";
}

/** Plain problems to show in the warning box: failed objects first, then objects whose descriptions could not be read. */
export function problemList(result) {
  const out = [];
  for (const o of result.objects) {
    if (o.state === "failed") out.push({ text: `${o.label} (${o.api}): ${o.problem}`, raw: o.raw });
  }
  for (const o of result.objects) {
    if (o.state === "ok" && o.defsFailed) out.push({ text: `${o.label} (${o.api}): ${o.defsProblem} Description, last change and data sensitivity show "${NOT_READ}" for its fields, and they are not counted as having no description.`, raw: o.defsRaw });
  }
  return out;
}

/** Objects, matched by words in label and API name; label starts first, then alphabetical. Returns `{items, total}`. */
export function matchObjects(list, text, limit = 200, skip = new Set()) {
  const words = searchWords(text);
  const q = words.join(" ");
  const hits = list.filter((o) => !skip.has(o.api) && words.every((w) => searchWords(`${o.label} ${o.api}`).join(" ").includes(w)));
  const starts = (o) => (q && searchWords(o.label).join(" ").startsWith(q) ? 0 : 1);
  // The common objects come first, in the order of COMMON_OBJECTS; the rest follow, the names that start with the text first, then A to Z.
  hits.sort((x, y) => commonRank(x) - commonRank(y) || starts(x) - starts(y) || collator.compare(x.label, y.label) || collator.compare(x.api, y.api));
  return { items: hits.slice(0, limit), total: hits.length, commonTotal: hits.filter(isCommonObject).length };
}

/** The objects most people document, shown first in the list (only those the org has). */
export const COMMON_OBJECTS = ["Account", "Contact", "Lead", "Opportunity", "Case"];
export const isCommonObject = (o) => COMMON_OBJECTS.includes(o?.api);
const commonRank = (o) => { const i = COMMON_OBJECTS.indexOf(o.api); return i < 0 ? COMMON_OBJECTS.length : i; };

/**
 * The object that pressing Enter in the "Find an object" box means: the one object whose label or API name is exactly what was typed
 * (any capitals), or else the only object the text leaves. "" when the box is empty, nothing matches, or several do without one exact match.
 */
export function enterTarget(list, text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t) return "";
  const exact = list.filter((o) => String(o.label).toLowerCase() === t || String(o.api).toLowerCase() === t);
  if (exact.length === 1) return exact[0].api;
  const m = matchObjects(list, text, 2);
  return m.total === 1 ? m.items[0].api : "";
}

/** The object named in the address of the Salesforce page, when this org's list has it. */
export function pickContextObject(list, ctx) {
  const name = String(ctx?.object || "").toLowerCase();
  if (!name) return "";
  return list.find((o) => o.api.toLowerCase() === name)?.api || "";
}

// ---------- CSV and Excel text ----------

/** The title of the last-change column: it names the time zone the times are written in (the browser's own when `tz` is empty). */
export const LAST_CHANGED = "Last changed";
export const lastChangedTitle = (tz) => `${LAST_CHANGED} (${tz || "your browser's time zone"})`;
const titleOf = (col, tz) => (col.id === "when" ? lastChangedTitle(tz) : col.title);

export const COLUMNS = [
  { id: "objectLabel", title: "Object" },
  { id: "object", title: "Object API name" },
  { id: "label", title: "Field label" },
  { id: "api", title: "API name" },
  { id: "type", title: "Type" },
  { id: "required", title: "Required" },
  { id: "description", title: "Description" },
  { id: "descNote", title: "Description note" },
  { id: "help", title: "Help text" },
  { id: "helpNote", title: "Help text note" },
  { id: "picklist", title: "Picklist values" },
  { id: "controller", title: "Depends on (controlling field)" },
  { id: "when", title: LAST_CHANGED },
  { id: "by", title: "Last changed by" },
  { id: "whenNote", title: "Last changed note" },
  { id: "custom", title: "Custom field" },
  { id: "unique", title: "Unique" },
  { id: "external", title: "External Id" },
  { id: "default", title: "Default value" },
  { id: "formula", title: "Formula" },
  { id: "partOf", title: "Part of" },
  { id: "sensitivity", title: "Data sensitivity" },
];

/** The columns for the counts. They are in the file only when at least one of the objects in it has been counted (see `fieldTable`). */
export const COUNT_COLUMNS = [
  { id: "countN", title: "Records with a value, or checked" },
  { id: "countOf", title: "Of records (the ones you can see)" },
  { id: "countPct", title: "Percent with a value, or checked" },
  { id: "countWhat", title: "What was counted" },
  { id: "countNote", title: "Count note" },
];

const yesNo = (b) => (b ? "Yes" : "No");

/** The "Last changed note" cell: why the date or the name is empty. Dates and names never hold a sentence; this column does. */
function lastChangedNote(row) {
  const c = row.lastChanged;
  if (c.state === "value") return c.by ? "" : "Name not recorded by Salesforce";
  if (c.state === "failed") return NOT_READ;
  if (c.state === "none") return NOT_RECORDED;
  if (c.state === "part") return `Part of ${row.partOf}`;
  return NOT_AVAILABLE;
}

/** The cells of one row, as text. A cell that says nothing (no description, no help text) is empty; one Salesforce could not give says so. */
export function rowCells(row, tz, counts) {
  const lc = lastChangedCell(row, tz);
  const d = row.description;
  const cc = counts ? countCell(row, counts) : null;
  return {
    ...(cc ? { countN: cc.n, countOf: cc.of, countPct: cc.pct, countWhat: cc.what, countNote: cc.note } : {}),
    objectLabel: row.objectLabel, object: row.object, label: row.label, api: row.api, type: row.typeText,
    required: requiredWords(row),
    description: d.state === "value" ? d.text : "",
    descNote: descriptionNote(row).text,
    help: row.definitionOnly ? "" : row.helpText,
    helpNote: row.definitionOnly ? NOT_AVAILABLE : "",
    picklist: row.picklist ? (row.picklist.count ? row.picklist.text : "No values") : "",
    controller: row.picklist ? controllerText(row.picklist.controller) : "",
    when: row.lastChanged.state === "value" ? lc.when : "", by: row.lastChanged.state === "value" ? row.lastChanged.by : "",
    whenNote: lastChangedNote(row),
    custom: yesNo(row.custom), unique: row.definitionOnly ? "Not known" : yesNo(row.unique), external: row.definitionOnly ? "Not known" : yesNo(row.externalId),
    default: row.defaultText, formula: row.formulaText, partOf: row.partOf,
    sensitivity: row.sensitivity.state === "empty" ? "" : row.sensitivity.text,
  };
}

/** Cut `text` into pieces of at most `limit` characters, at a "; " or line break when one is near, never inside a character. Nothing is dropped. */
export function chunkText(text, limit) {
  const s = String(text ?? "");
  if (s.length <= limit) return [s];
  const parts = [];
  let i = 0;
  while (s.length - i > limit) {
    let end = i + limit;
    const window = s.slice(i, end);
    const nl = window.lastIndexOf("\n");
    const semi = window.lastIndexOf("; ");
    const at = Math.max(nl >= 0 ? nl + 1 : -1, semi >= 0 ? semi + 2 : -1);
    if (at > limit / 2) end = i + at;
    else {
      const c = s.charCodeAt(end - 1);
      if (c >= 0xd800 && c <= 0xdbff) end--; // do not split a surrogate pair
    }
    parts.push(s.slice(i, end));
    i = end;
  }
  parts.push(s.slice(i));
  return parts;
}

/** The table behind the CSV and the Excel text: `{header, rows, splits}`. One column per fact; a cell longer than `limit` continues in extra
 *  columns named "<title> (part 2 of 3)" (all of that column's parts are named, so the file says it); `splits` lists `{title, cells, parts}`.
 *  `limit` leaves one character free for the apostrophe the formula guard may add. */
export function fieldTable(rows, { tz, limit = EXCEL_CELL_LIMIT - 1, counts = null } = {}) {
  const withCounts = !!counts && rows.some((r) => counts.has(r.object));
  const cells = rows.map((r) => rowCells(r, tz, withCounts ? counts : null));
  const header = [];
  const colRows = rows.map(() => []);
  const splits = [];
  const columns = withCounts ? COLUMNS.flatMap((c) => (c.id === "whenNote" ? [c, ...COUNT_COLUMNS] : [c])) : COLUMNS;
  for (const col of columns) {
    const title = titleOf(col, tz);
    const chunks = cells.map((c) => chunkText(c[col.id], limit));
    const parts = chunks.reduce((m, p) => Math.max(m, p.length), 1);
    if (parts === 1) {
      header.push(title);
      chunks.forEach((p, i) => colRows[i].push(p[0]));
    } else {
      for (let k = 0; k < parts; k++) header.push(`${title} (part ${k + 1} of ${parts})`);
      chunks.forEach((p, i) => { for (let k = 0; k < parts; k++) colRows[i].push(p[k] ?? ""); });
      splits.push({ title, cells: chunks.filter((p) => p.length > 1).length, parts });
    }
  }
  return { header, rows: colRows, splits };
}

export function splitNote(splits) {
  if (!splits.length) return "";
  const bits = splits.map((s) => `${nf(s.cells)} "${s.title}" cell${s.cells === 1 ? "" : "s"} (in ${nf(s.parts)} columns named "${s.title} (part 1 of ${s.parts})" and so on)`);
  return `Excel holds at most ${nf(EXCEL_CELL_LIMIT)} characters in a cell. ${bits.join("; ")} ${splits.reduce((n, s) => n + s.cells, 0) === 1 ? "was" : "were"} longer, so the text continues in the next column. Nothing was cut.`;
}

/** The CSV for Excel (BOM, quotes, the formula guard of shared/csv.js) and the table it came from. */
export function fieldsCsv(rows, opts) {
  const t = fieldTable(rows, opts);
  return { text: toCsv([t.header, ...t.rows]), splits: t.splits, table: t };
}

/** Tab-separated text that pastes into Excel as cells: a cell with a tab, quote or line break is quoted, a formula-looking cell gets the same apostrophe as the CSV. */
export function fieldsTsv(rows, opts) {
  const t = fieldTable(rows, opts);
  const esc = (v) => {
    let s = String(v ?? "");
    if (csvGuards(s)) s = `'${s}`;
    return /[\t"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return { text: [t.header, ...t.rows].map((r) => r.map(esc).join("\t")).join("\r\n") + "\r\n", splits: t.splits, table: t };
}

const stamp = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const safe = (s) => String(s).replace(/[^A-Za-z0-9_-]+/g, "_");

/** "field-list_Account-Case_2026-12-12.csv"; more than three objects say how many. */
export function csvFileName(objectApis, now = new Date(), { partial = false } = {}) {
  const names = objectApis.length <= 3 ? objectApis.map(safe).join("-") : `${objectApis.length}-objects`;
  return `field-list_${names || "objects"}_${stamp(now)}${partial ? "_shown" : ""}.csv`;
}

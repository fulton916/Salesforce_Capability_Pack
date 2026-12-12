// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Field list for Excel": pure logic (no browser, no network). Turns an object's describe and its FieldDefinition
// rows into one row per field, words for the type, the filters and their counts, and the CSV / Excel text.
//
// Honesty rules kept here (the pack never shows a guess as a fact):
//  - a description or last-change read that failed says "Could not be read" and is never counted as "no description";
//  - a field Salesforce gives no entry for says so ("Not available from Salesforce"), it is not counted either;
//  - a standard field with an entry but no change date says "Not recorded by Salesforce", not a blank;
//  - nothing is cut: a cell longer than Excel's limit is continued in an extra column and the page and file say so.

import { searchWords } from "../../shared/pick.js";
import { toCsv, csvGuards } from "../../shared/csv.js";

export const EXCEL_CELL_LIMIT = 32767;

export const NOT_READ = "Could not be read";
export const NOT_AVAILABLE = "Not available from Salesforce";
export const NOT_RECORDED = "Not recorded by Salesforce";
export const NO_DESCRIPTION = "No description";

export const STANDARD_NOTE = "Standard field (Salesforce keeps no description for it)";

export const REQUIRED_NOTE = "Required means the field itself cannot be left empty when a record is saved, whichever way it comes in (a page, an import or the API). It is not counted when Salesforce fills the field in by itself when a record is created (for example the owner, which becomes the person creating it) or for a checkbox (it is always checked or unchecked). Page layouts and validation rules can make more fields required; this page does not look at them.";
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
  return f.nillable === false && f.createable === true && f.type !== "boolean" && f.defaultedOnCreate !== true;
}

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
    required: isRequired(f),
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
    definitionOnly: false,
  };
}

function fromDefinition(obj, entry) {
  return {
    key: `${obj.api}.${entry.api}`,
    object: obj.api, objectLabel: obj.label,
    label: String(entry.label || entry.api), api: entry.api,
    typeText: String(entry.dataType || "Unknown"), family: "Other",
    required: null,
    description: String(entry.description ?? "").trim() ? { state: "value", text: String(entry.description) } : { state: "empty", text: "" },
    helpText: "",
    picklist: null,
    lastChanged: Number.isFinite(Date.parse(entry.lastModifiedDate || "")) ? { state: "value", ms: Date.parse(entry.lastModifiedDate), by: String(entry.lastModifiedBy || "") } : { state: "none", ms: null, by: "" },
    custom: /__[A-Za-z]+$/.test(entry.api) && !/__r$/i.test(entry.api),
    unique: false, externalId: false, defaultText: "", formulaText: "", partOf: "",
    sensitivity: String(entry.sensitivity || "") ? { state: "value", text: String(entry.sensitivity) } : { state: "empty", text: "" },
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

/** Entries of a FieldDefinition read as `{api, label, dataType, description, lastModifiedDate, lastModifiedBy, sensitivity}`, keyed by lower-case API name. */
export function definitionsFrom(records) {
  const byName = new Map();
  for (const r of records || []) {
    const api = String(r.QualifiedApiName || "");
    if (!api) continue;
    byName.set(api.toLowerCase(), {
      api, label: r.Label, dataType: r.DataType, description: r.Description, lastModifiedDate: r.LastModifiedDate,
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

/** The pieces of the Object cell on the page: the label, and the API name only when it is a different word. */
export const objectCellParts = (row) => (row.objectLabel === row.object ? [row.objectLabel] : [row.objectLabel, row.object]);

export function helpCell(row) {
  if (row.definitionOnly) return { text: NOT_AVAILABLE, kind: "quiet" };
  return row.helpText.trim() ? { text: row.helpText, kind: "value" } : { text: "None", kind: "quiet" };
}

export function requiredWords(row) {
  return row.required === null ? "Not known" : row.required ? "Yes" : "No";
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
  return true;
}

/** Filters: `{words, object, type, custom, noDescription, required}` (all optional). */
export function filterRows(rows, f = {}) {
  return rows.filter((r) => passes(r, f));
}

/** How many fields each choice would show, given the other choices as they are now (what you would get by ticking it). */
export function facetCounts(rows, f = {}) {
  const out = { custom: 0, noDescription: 0, required: 0, types: new Map(), objects: new Map() };
  for (const r of rows) {
    if (passes(r, f, "custom") && r.custom) out.custom++;
    if (passes(r, f, "noDescription") && hasNoDescription(r)) out.noDescription++;
    if (passes(r, f, "required") && r.required === true) out.required++;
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
  hits.sort((x, y) => starts(x) - starts(y) || collator.compare(x.label, y.label) || collator.compare(x.api, y.api));
  return { items: hits.slice(0, limit), total: hits.length };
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
export function rowCells(row, tz) {
  const lc = lastChangedCell(row, tz);
  const d = row.description;
  return {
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
export function fieldTable(rows, { tz, limit = EXCEL_CELL_LIMIT - 1 } = {}) {
  const cells = rows.map((r) => rowCells(r, tz));
  const header = [];
  const colRows = rows.map(() => []);
  const splits = [];
  for (const col of COLUMNS) {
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

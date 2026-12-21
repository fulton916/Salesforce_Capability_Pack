// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Edit a related list": the pure part (no browser, no network, nothing sent). Which lists can be edited, the columns and why one cannot be changed,
// the one query that reads the rows, the 200-row cap, what a cell shows, and the plain words of the page.
// The rules for one field's value are in shared/field-edit-logic.js; the wording that belongs only to this page is here.
import { NAME_RE, whyNotEditable, compoundParents, formatDateTime, timeText, changedSinceRead, changedSinceText, picklistChoices } from "../../shared/field-edit-logic.js";
import { looksLikeId } from "../../shared/recordid.js";

/** The most rows one list shows (and edits). More rows are not drawn and not read. */
export const MAX_ROWS = 200;
export const EMPTY_WORD = "(empty)";
export const UNSUPPORTED_WHY = "Salesforce does not describe this list in a way this page can use, so it cannot be edited here.";
export const NO_FIELD_WHY = "Salesforce does not say which field links these records to this one, so it cannot be edited here.";
export const PARENT_FIELD_WHY = "This is the link that puts the record in this list. Change it on the record itself: it would leave this list.";
export const EDIT_OFF_NOTE = "Editing can be turned on in the extension's Settings (\"Allow changes to Salesforce\").";
export const HELP = "To change a value, press it. Changed values are marked and counted; nothing is sent until you review the changes and confirm.";
export const FOOTER_ON = "Changing values is turned on in Settings. This page only changes a value after you review it and confirm; nothing about the records is kept here.";
export const SWITCHED_OFF_NOTE = "Changes to Salesforce were turned off in Settings, so editing was closed and the changes that were not saved were dropped. No save was running at that moment.";
export const SWITCHED_OFF_SAVING_NOTE = "Changes to Salesforce were turned off in Settings. A save that was already under way may still finish: its result is shown here when it ends. No more editing is possible.";
export const NOT_SENT_OFF_NOTE = "Changes to Salesforce were turned off in Settings just as you pressed Save, so nothing was sent. The changes that were not saved were dropped.";
export const OFF_AFTER_SAVE_NOTE = "Changes to Salesforce were turned off in Settings meanwhile, so there is no more editing and the changes that were not saved were dropped.";
export const REREAD_NOTE = "The list was read again while the preview was being made, so the preview was dropped. Review your changes again.";
export const ALTERED_NOTE = "Your changes were altered, so review them again.";
export const SAVED_READING_NOTE = "Your changes WERE saved. The list is being read again.";
export const SAVED_NOT_READ_NOTE = "Your changes WERE saved. The list could not be read again, so the values below are from before the save and may be out of date. Reload the Salesforce tab if you have been away a while, then press Refresh.";
export const OFF_NOTES = [SWITCHED_OFF_NOTE, SWITCHED_OFF_SAVING_NOTE, NOT_SENT_OFF_NOTE];

/** Text from the UI API comes with HTML characters escaped ("Notes &amp; Attachments"). Decoded here as plain text; the page only ever shows it with textContent. */
export function decodeLabel(s) {
  const named = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
  return String(s ?? "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === "#") { const n = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m; }
    return Object.prototype.hasOwnProperty.call(named, e.toLowerCase()) ? named[e.toLowerCase()] : m;
  });
}

/** A name that may go into a path or a query: an API name, or dotted parts that are each one ("Contact.Name"). */
export const safeName = (n) => typeof n === "string" && n.length <= 120 && n.split(".").every((p) => NAME_RE.test(p));
/** A list id as the UI API gives it ("Contacts", "Cases__r"): a plain name. */
export const safeListId = (n) => typeof n === "string" && NAME_RE.test(n);

// ---------- the lists of one record ----------
/** The lists of a record as the picker needs them: {editable: [...], blocked: [{..., why}]}.
 *  `lists`: relatedLists[] of the UI API. `judge(objectName)` -> {ok, why} (canChangeObject, with the object's describe). Every entry: {id, label, entityLabel, object, parentField, ok, why}. */
export function classifyLists(lists, judge) {
  const editable = [], blocked = [];
  for (const l of Array.isArray(lists) ? lists : []) {
    if (!l || !safeListId(l.relatedListId)) continue;
    const object = typeof l.objectApiName === "string" ? l.objectApiName : Array.isArray(l.objectApiNames) && l.objectApiNames.length === 1 ? l.objectApiNames[0] : "";
    const e = { id: l.relatedListId, label: decodeLabel(l.label) || l.relatedListId, entityLabel: decodeLabel(l.entityLabel), object, parentField: typeof l.fieldApiName === "string" ? l.fieldApiName : "", ok: false, why: "" };
    if (!safeName(object) || e.object.includes(".")) e.why = UNSUPPORTED_WHY;
    else if (!safeName(e.parentField) || e.parentField.includes(".")) e.why = NO_FIELD_WHY;
    else { const j = judge(object); if (j?.ok) e.ok = true; else e.why = j?.why || UNSUPPORTED_WHY; }
    (e.ok ? editable : blocked).push(e);
  }
  return { editable, blocked };
}

// ---------- columns ----------
/** The columns of the list: [{key, label, dataType, dotted, field, editable, why, via}].
 *  `info`: the UI API's list description; `fields`: the child object's describe fields; `extra`: API names of columns the person added.
 *  A dotted column (a related record's field) is shown read-only; where its lookupId names a lookup field of the child (Contact.Id -> ContactId) that field is `via`. */
export function buildColumns(info, fields, { extra = [], parentField = "" } = {}) {
  const by = new Map(fields.map((f) => [f.name, f])), parents = compoundParents(fields);
  const shownNames = new Set();
  const wanted = [];
  for (const c of Array.isArray(info?.displayColumns) ? info.displayColumns : []) if (safeName(c?.fieldApiName)) wanted.push({ name: c.fieldApiName, label: decodeLabel(c.label), dataType: c.dataType || "", lookupId: c.lookupId || "" });
  for (const n of extra) if (safeName(n) && !wanted.some((w) => w.name === n)) wanted.push({ name: n, label: by.get(n)?.label || n, dataType: by.get(n)?.type || "", lookupId: "", added: true });
  const columns = [];
  for (const w of wanted) {
    if (shownNames.has(w.name) || w.name === "Id") continue;
    shownNames.add(w.name);
    const f = by.get(w.name) || null, dotted = w.name.includes(".");
    if (f?.type === "base64") continue; // a file's content cannot be read for many rows at once
    const col = { key: w.name, label: w.label || f?.label || w.name, dataType: w.dataType, dotted, field: f, editable: false, why: "", via: null, added: w.added === true, controller: "" };
    if (dotted) {
      const rel = (w.lookupId || "").split(".")[0].toLowerCase();
      const lk = rel ? fields.find((x) => x.type === "reference" && String(x.relationshipName || "").toLowerCase() === rel) : null;
      col.via = lk ? lk.name : null;
      col.why = `This shows a field of a related record, not of these records. Change it on that record${lk ? `, or add the column "${lk.label}" to change which record each row points to` : ""}.`;
    } else if (!f) col.why = "This page could not read the settings of this column, so it cannot be changed here.";
    else if (w.name === parentField) col.why = PARENT_FIELD_WHY;
    else col.why = whyNotEditable(f, { isParent: parents.has(w.name), returned: true }) || "";
    columns.push(col);
  }
  // A dependent picklist needs its controlling field's value. When that field is not a column it is read with the rows anyway (`controller`, not shown);
  // the picklist stays read only only when the controlling field itself cannot be read (it is not in the describe, so this person cannot see it).
  for (const c of columns) {
    if (c.why || !c.field?.controllerName) continue;
    const name = c.field.controllerName;
    if (columns.some((x) => x.key === name)) continue;
    const cf = by.get(name);
    if (cf && safeName(name) && !name.includes(".") && cf.type !== "base64") c.controller = name;
    else c.why = `This list depends on ${cf?.label || name}, which this page cannot read, so it cannot be changed here.`;
  }
  // The field that controls a dependent picklist, to name a stored code by it (a state code such as "WA" is a state in more than one country).
  for (const c of columns) c.controlling = (c.field?.controllerName && by.get(c.field.controllerName)) || null;
  for (const c of columns) c.editable = !c.why;
  return columns;
}

/** The fields the person may add as a column: not already shown, no files, no Id. [{name, label}] by label. */
export function addableColumns(fields, columns) {
  const have = new Set(columns.map((c) => c.key));
  return fields.filter((f) => safeName(f.name) && f.type !== "base64" && f.name !== "Id" && !have.has(f.name)).map((f) => ({ name: f.name, label: f.label || f.name })).sort((a, b) => a.label.localeCompare(b.label));
}

// ---------- the one query ----------
/** ORDER BY text from the list's own order ("CloseDate DESC"); every name is checked. Without an order: by Id. */
export function orderClause(orderedBy) {
  const parts = (Array.isArray(orderedBy) ? orderedBy : []).filter((o) => safeName(o?.fieldApiName)).map((o) => `${o.fieldApiName} ${o.isAscending === false ? "DESC" : "ASC"}`);
  return parts.length ? parts.join(", ") : "Id";
}

/** The query that reads the rows (one query; never a read of one record by Id). Throws when a name is not a plain API name or the Id is not an Id. */
export function buildRowsQuery({ object, columns, parentField, parentId, orderedBy, hasRecordType }) {
  if (!safeName(object) || object.includes(".")) throw new Error("The object name is not a plain API name.");
  if (!safeName(parentField)) throw new Error("The link field name is not a plain API name.");
  if (!looksLikeId(parentId)) throw new Error("The parent record Id is not a Salesforce Id.");
  const select = [...new Set(["Id", ...columns.map((c) => c.key), ...columns.map((c) => c.controller), hasRecordType ? "RecordTypeId" : "", "SystemModstamp"].filter(Boolean))];
  for (const n of select) if (!safeName(n)) throw new Error("A column name is not a plain API name.");
  const order = orderClause(orderedBy);
  return `SELECT ${select.join(", ")} FROM ${object} WHERE ${parentField} = '${parentId}' ORDER BY ${order} LIMIT ${MAX_ROWS + 1}`;
}
/** The query that counts all rows (for "Showing 200 of N"). */
export function buildCountQuery({ object, parentField, parentId }) {
  if (!safeName(object) || !safeName(parentField) || !looksLikeId(parentId)) throw new Error("A name or Id is not plain.");
  return `SELECT COUNT() FROM ${object} WHERE ${parentField} = '${parentId}'`;
}

/** The rows to draw: at most 200, and the sentence that says how many there are. `total`: the count of all rows, or null when it could not be read. */
export function capRows(records, total) {
  const all = Array.isArray(records) ? records : [];
  const over = all.length > MAX_ROWS;
  const rows = all.slice(0, MAX_ROWS);
  const count = over ? (Number.isInteger(total) && total > MAX_ROWS ? total.toLocaleString("en-US") : `more than ${MAX_ROWS}`) : null;
  return { rows, over, text: over ? `Showing ${MAX_ROWS} of ${count}` : `${rows.length.toLocaleString("en-US")} row${rows.length === 1 ? "" : "s"}`, more: over ? `The other rows are not shown and cannot be changed here. Open the list in Salesforce for them.` : "" };
}

// ---------- what a cell shows ----------
/** What a cell offers: "edit" (a button that opens the input), "locked" (text with the reason on hover and focus) or "plain" (only the text).
 *  `active`: changes are turned on in Settings and the object may be changed. With changes off every cell is plain: nothing to edit and no reasons. */
export const cellMode = ({ active, col }) => (!active ? "plain" : col.editable ? "edit" : col.why ? "locked" : "plain");

const valueAt = (record, path) => path.split(".").reduce((o, p) => (o === null || o === undefined ? undefined : o[p]), record);
/** The text of one cell: {text, empty}. `names`: Map(record Id -> name) for lookups. */
export function cellText(col, record, { locale, timeZone, names = new Map() } = {}) {
  const v = valueAt(record, col.key);
  if (v === null || v === undefined || v === "") return { text: EMPTY_WORD, empty: true };
  const f = col.field, t = f?.type;
  if (typeof v === "object") return { text: JSON.stringify(v), empty: false };
  if (t === "boolean" || v === true || v === false) return { text: v === true || v === "true" ? "Yes" : "No", empty: false };
  if (t === "picklist") {
    const same = (f.picklistValues || []).filter((p) => p.value === v);
    let hit = same[0];
    if (same.length > 1 && col.controlling) { // the same code in several countries: the one that fits this record's country, else the code itself
      const fits = picklistChoices(f, { fieldsByName: new Map([[col.controlling.name, col.controlling]]), controllerValue: record[col.controlling.name] }).choices.filter((c) => c.value === v);
      hit = fits.length === 1 ? fits[0] : null;
    }
    return { text: hit?.label || String(v), empty: false };
  }
  if (t === "multipicklist") return { text: String(v).split(";").filter(Boolean).map((x) => (f.picklistValues || []).find((p) => p.value === x)?.label || x).join("; "), empty: false };
  if (t === "datetime") return { text: formatDateTime(v, locale, timeZone), empty: false };
  if (t === "time") return { text: timeText(v), empty: false };
  if (t === "reference") return { text: names.get(String(v).slice(0, 15)) || String(v), empty: false };
  return { text: String(v), empty: false };
}
/** A name for a row in sentences and for screen readers: the name column when the list shows one, else the Id. */
export function rowLabel(row, columns, describeFields) {
  const nf = describeFields.find((f) => f.nameField === true)?.name;
  const c = nf && columns.find((x) => x.key === nf);
  const v = c ? row[nf] : null;
  return v ? String(v) : row.Id;
}
/** The reference Ids of the rows in these columns (for reading their names): [Id]. */
export function referenceIds(rows, columns) {
  const ids = new Set();
  for (const c of columns) if (!c.dotted && c.field?.type === "reference") for (const r of rows) if (typeof r[c.key] === "string" && r[c.key]) ids.add(r[c.key]);
  return [...ids];
}

// ---------- pending changes and the plan ----------
/** The changes for planUpdate from the pending map (rowId -> Map(field -> {value})): one change per edited row. */
export function planChanges(pending) {
  return [...pending].filter(([, m]) => m.size).map(([id, m]) => ({ id, values: Object.fromEntries([...m].map(([f, p]) => [f, p.value])) }));
}
/** How many cells are changed and in how many rows. */
export function pendingCounts(pending) {
  let cells = 0, rows = 0;
  for (const m of pending.values()) if (m.size) { rows++; cells += m.size; }
  return { cells, rows };
}
export const pendingHeading = (c) => `${c.cells} change${c.cells === 1 ? "" : "s"} waiting in ${c.rows} row${c.rows === 1 ? "" : "s"}`;
/** What the page read differs from what Salesforce has now, over all rows of a preview, with the row's name in front. `recordsById`: Map(Id -> the row as read).
 *  `labelOf(field API name)` gives the label of the list's column (the plan's own label is the field's, which can differ). */
export function changedSinceAll(plan, recordsById, labelOf = () => "") {
  const all = [];
  for (const r of plan.rows) {
    const rec = recordsById.get(r.id) || recordsById.get(String(r.id).slice(0, 15)) || {};
    for (const x of changedSinceRead({ rows: [r] }, rec)) all.push({ ...x, label: `${r.name}: ${labelOf(x.field) || x.label}` });
  }
  return { list: all, text: changedSinceText(all) };
}
/** Of the pending changes taken when the review began, the ones the plan really held (a save is judged by this, never by what is pending later). Map(rowId -> [field names]). */
export function sentFromPlan(snapshot, plan) {
  const out = new Map();
  for (const r of plan?.rows || []) {
    if (r.status !== "change") continue;
    const names = new Set((r.fields || []).map((f) => f.field)), mine = snapshot.get(r.id) || snapshot.get(String(r.id).slice(0, 15));
    if (mine) out.set(r.id, [...mine.keys()].filter((n) => names.has(n)));
  }
  return out;
}

// ---------- the check before a preview: rows changed in Salesforce since the page read them are left out ----------
const key15 = (id) => String(id).slice(0, 15);
const norm = (v) => (v === null || v === undefined ? "" : String(v));
export const CHANGED_LEFT_OUT = "Changed in Salesforce since this page read it, so it was not included.";
export const GONE_LEFT_OUT = "This record is no longer in this list (it was deleted, or you can no longer see it), so it was not included. Press Refresh to read the list again.";
export const MOVED_LEFT_OUT = "This record is no longer in this list (it was moved to another record), so it was not included. Press Refresh to read the list again.";
/** The field names the check reads for each edited row: Id, SystemModstamp, the link field and the shown columns that are plain names. */
export function recheckNames(columns, parentField) {
  return [...new Set(["Id", "SystemModstamp", parentField, ...columns.filter((c) => !c.dotted).map((c) => c.key)].filter((n) => safeName(n) && !n.includes(".")))];
}
/** Decides, for the rows the person edited, which are still as the page read them. `fresh`: Map(first 15 of Id -> the record Salesforce has now), `rows`: Map(Id -> row as read).
 *  Returns {include: [Id], left: [{id, kind: "changed"|"gone"|"moved", text, update}]}. `update` (changed rows only): the shown values and SystemModstamp Salesforce has now. */
export function judgeEdited({ ids, rows, fresh, columns, parentField, parentId, names = new Map(), locale, timeZone }) {
  const include = [], left = [], plain = columns.filter((c) => !c.dotted);
  for (const id of ids) {
    const row = rows.get(id) || {}, now = fresh.get(key15(id));
    if (!now) { left.push({ id, kind: "gone", text: GONE_LEFT_OUT, update: null }); continue; }
    if (parentField && key15(norm(now[parentField])) !== key15(parentId)) { left.push({ id, kind: "moved", text: MOVED_LEFT_OUT, update: null }); continue; }
    if (norm(now.SystemModstamp) && norm(now.SystemModstamp) === norm(row.SystemModstamp)) { include.push(id); continue; }
    const differs = plain.filter((c) => norm(now[c.key]) !== norm(row[c.key])).map((c) => `${c.label}: ${cellText(c, row, { locale, timeZone, names }).text} \u2192 ${cellText(c, now, { locale, timeZone, names }).text}`);
    const update = Object.fromEntries(plain.map((c) => [c.key, now[c.key] ?? null]).concat([["SystemModstamp", now.SystemModstamp ?? null]]));
    left.push({ id, kind: "changed", differs, update, text: `${CHANGED_LEFT_OUT} ${differs.length ? `Now different in Salesforce: ${differs.join("; ")}.` : "Another field or your org's automation changed it."} Your changes are kept: review again to include it.` });
  }
  return { include, left };
}
/** The one sentence about rows left out, for the status box. */
export const leftOutSentence = (n, total) => `${n} of ${total} edited row${total === 1 ? "" : "s"} ${n === 1 ? "was" : "were"} left out because ${n === 1 ? "it" : "they"} changed in Salesforce since this page read ${n === 1 ? "it" : "them"} (or ${n === 1 ? "is" : "are"} no longer in the list). The reason is shown on the row.`;
/** Column labels used by more than one column: their API names are shown in the header. Set of labels. */
export function sharedLabels(columns) {
  const seen = new Set(), dup = new Set();
  for (const c of columns) { if (seen.has(c.label)) dup.add(c.label); seen.add(c.label); }
  return dup;
}
/** Whether the list already shows the record's name column (then the first visible column names the row and no "Record" column is drawn). */
export const showsNameColumn = (columns, describeFields) => { const nf = describeFields.find((f) => f.nameField === true)?.name; return !!nf && columns.some((c) => c.key === nf); };

/** The sentence after the switch went off with no save running. */
export const statusAfterSwitchOff = (status, lastSave) => (lastSave && status.includes(lastSave) ? [...status.filter((t) => !OFF_NOTES.includes(t) && t !== OFF_AFTER_SAVE_NOTE).map((t) => t.replace(/ ?Your changes are kept below(?:: correct them and review again)?\./, "")), SWITCHED_OFF_NOTE] : [SWITCHED_OFF_NOTE]);

// ---------- errors ----------
/** Plain words for a failed read: {message, raw}. */
export function errorWords(e) {
  const raw = e?.detail || e?.message || String(e || "");
  if (e?.status === 401) return { message: "Your Salesforce session has expired. Reload the Salesforce tab, then try again.", raw };
  if (!e?.status) return { message: "Salesforce could not be reached. Check your connection, and reload the Salesforce tab if you have been away a while.", raw };
  if (e.status === 403) return { message: "Salesforce did not let you read this. Your profile or permissions do not allow it.", raw };
  if (e.status === 404) return { message: "Salesforce does not know this. Check the address or Id.", raw };
  return { message: "Salesforce could not read this.", raw };
}

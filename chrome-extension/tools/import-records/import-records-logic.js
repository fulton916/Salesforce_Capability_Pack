// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Import or update records: the rules. Pure (no browser, no network): reading pasted text and files, matching columns to fields,
// the questions about dates and numbers, turning every cell into a value, the check of every row, and what happened to each row
// after a save. The page is import-records.js, the reads are in import-records-read.js. Only updating records exists today;
// creating records is meant to come later, so a row here is "a record Id plus values" and nothing assumes the record exists.
import { toCsv } from "../../shared/csv.js";

export const MAX_ROWS = 2000; // the most org-write.js lets one run change
export const MAX_BYTES = 25 * 1024 * 1024;
export const PREVIEW_ROWS = 8;
const nf = (n) => Number(n).toLocaleString("en-US");
const OBJECT_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

// ---------------------------------------------------------------- reading text

/** Bytes of a file to text. UTF-8 with or without a BOM; UTF-16 with a BOM; anything that is not valid UTF-8 is read as Windows-1252,
 *  and `note` says so (never broken characters without a word). { text, encoding, note }. */
export function decodeBytes(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder("utf-16le").decode(bytes.subarray(2)), encoding: "UTF-16 (little endian)", note: "" };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder("utf-16be").decode(bytes.subarray(2)), encoding: "UTF-16 (big endian)", note: "" };
  const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bom ? bytes.subarray(3) : bytes);
    return { text, encoding: bom ? "UTF-8 (with a byte order mark)" : "UTF-8", note: "" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "Windows-1252", note: "This file is not UTF-8, so it was read as Windows-1252 (the usual Excel \"CSV\" on Windows). Look at the first rows below: if an accent or symbol looks wrong, save the file as \"CSV UTF-8\" and choose it again." };
  }
}

export const DELIMITER_NAMES = { "\t": "tab", ";": "semicolon", ",": "comma" };

/** Which character separates the cells: counted in the first row outside quotes. A tab wins whenever the first row has one (that is what
 *  Excel puts on the clipboard); otherwise the more frequent of semicolon and comma; a single column gives a comma. */
export function detectDelimiter(text) {
  const count = { "\t": 0, ";": 0, ",": 0 };
  let inQ = false, atStart = true;
  const s = String(text).replace(/^﻿/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) { if (c === '"') { if (s[i + 1] === '"') i++; else inQ = false; } continue; }
    if (c === '"' && atStart) { inQ = true; atStart = false; continue; }
    if (c === "\n" || c === "\r") break;
    if (c in count) { count[c]++; atStart = true; } else atStart = false;
  }
  if (count["\t"] > 0) return "\t";
  return count[";"] > count[","] ? ";" : ",";
}

/** Text to records of cells. Quotes hold tabs, delimiters, quotes ("" is one quote) and line breaks. A line break outside quotes ends a record
 *  (\r\n, \n or \r). { rows } or { error } (a quote that is never closed, or text right after a closing quote). Row numbers are positions:
 *  the first record is row 1. */
export function parseDelimited(text, delimiter) {
  const s = String(text).replace(/^﻿/, "");
  const rows = [];
  let row = [], field = "", inQ = false, quoted = false, fresh = true, startedAt = 1;
  const endField = () => { row.push(field); field = ""; quoted = false; fresh = true; };
  const endRow = () => { endField(); rows.push(row); row = []; startedAt = rows.length + 1; };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQ) {
      if (c === '"') { if (s[i + 1] === '"') { field += '"'; i++; } else { inQ = false; quoted = true; } } else field += c;
      continue;
    }
    if (quoted && c !== delimiter && c !== "\n" && c !== "\r") return { error: `Row ${rows.length + 1} has text right after a closing quote. Inside a quoted cell a quote is written twice ("").` };
    if (c === '"' && fresh && field === "") { inQ = true; fresh = false; continue; }
    if (c === delimiter) { endField(); continue; }
    if (c === "\n") { endRow(); continue; }
    if (c === "\r") { if (s[i + 1] === "\n") i++; endRow(); continue; }
    field += c;
    fresh = false;
  }
  if (inQ) return { error: `A quoted cell that starts in row ${startedAt} is never closed (a quote is missing). Nothing was read.` };
  if (field !== "" || row.length || quoted) endRow();
  return { rows };
}

const GUARDED = /^'[=+\-@]/; // a ' directly before = + - or @: what toCsv puts in front of such a cell in a download; one is taken away when the text is read again

/** The pasted or loaded text as a table: `header` (trimmed), and `rows` ({no, cells, empty}) where `no` is the row number in the sheet
 *  (the header is row 1). Rows with no text at all are kept as `empty` (and given a result at the end). More than MAX_ROWS rows is
 *  refused with the count. { ok: true, table } or { ok: false, error }. */
export function readTable(text, delimiter = detectDelimiter(text)) {
  const parsed = parseDelimited(text, delimiter);
  if (parsed.error) return { ok: false, error: parsed.error };
  const all = parsed.rows;
  while (all.length > 1 && all[all.length - 1].every((c) => c.trim() === "")) all.pop(); // blank lines at the end are not rows
  if (!all.length || all[0].every((c) => c.trim() === "")) return { ok: false, error: "There is nothing to read. The first row must hold the column names, and the rows to change come after it." };
  let width = all[0].length;
  while (width > 1 && all[0][width - 1].trim() === "") width--; // an empty trailing header cell is a column without a name only if data lives there (below)
  const header = all[0].slice(0, Math.max(width, 1)).map((h) => h.trim());
  let apostrophes = 0; // counted, so the page can say it took them away
  const rows = all.slice(1).map((cells, i) => {
    const stripped = new Set();
    cells = cells.map((c, col) => { if (GUARDED.test(c)) { stripped.add(col); apostrophes++; return c.slice(1); } return c; });
    const empty = cells.every((c) => c.trim() === "");
    return { no: i + 2, cells, empty, ...(stripped.size ? { stripped } : {}), ...(!empty && cells.length < header.length ? { short: cells.length } : {}) }; // `short`: how many cells the row really has
  });
  for (const r of rows) while (r.cells.length < header.length) r.cells.push(""); // padded for showing only: `short` keeps which cells are not there
  const shortRows = rows.filter((r) => r.short !== undefined).map((r) => r.no);
  const data = rows.filter((r) => !r.empty).length;
  if (data > MAX_ROWS) return { ok: false, error: `The data has ${nf(data)} rows. At most ${nf(MAX_ROWS)} rows can be changed in one go. Split it into parts of ${nf(MAX_ROWS)} rows or fewer (each with the same first row of column names) and do them one after the other.` };
  if (!data) return { ok: false, error: "There are column names but no rows below them." };
  return { ok: true, table: { header, rows, delimiter, dataRows: data, emptyRows: rows.length - data, apostrophes, shortRows } };
}

/** The cells a row really has (a short row is not padded with blanks): for downloads and for the box. */
export const ownCells = (r, width = r.cells.length) => r.cells.slice(0, r.short !== undefined ? Math.min(r.short, width) : width);
/** The sentence about short rows (for the page), or "". */
export function shortRowsText(table) {
  const n = table?.shortRows?.length || 0;
  if (!n) return "";
  const nums = table.shortRows.slice(0, 5).join(", ");
  return `${n === 1 ? "1 row ends" : `${nf(n)} rows end`} before the last column (row${n === 1 ? "" : "s"} ${nums}${n > 5 ? ", ..." : ""}). Excel can leave out empty cells at the end of a row when it saves a CSV, so this may be normal. A cell that is not there never changes its field.`;
}

// ---------------------------------------------------------------- fields

const SUPPORTED = new Set(["string", "textarea", "url", "email", "phone", "picklist", "multipicklist", "combobox", "boolean", "int", "long", "double", "currency", "percent", "date", "datetime", "time", "reference"]);
const NUMERIC = new Set(["int", "long", "double", "currency", "percent"]);
const TEXTY = new Set(["string", "textarea", "url", "email", "phone", "combobox"]);
const KIND_WORDS = { encryptedstring: "encrypted text (a query can show it masked, and writing that back would destroy it)", base64: "a file", address: "an address (change its parts instead)", location: "a location (change its latitude and longitude instead)", anyType: "a mixed kind", complexvalue: "a compound value" };

/** Why a field cannot be changed with this tool (plain words), or "" when it can. */
export function whyNotChangeable(f) {
  if (!f || typeof f.name !== "string" || !OBJECT_NAME.test(f.name)) return "its name is not a plain API name";
  if (f.calculated === true) return "it is a formula, Salesforce works it out";
  if (f.autoNumber === true) return "Salesforce numbers it itself";
  if (f.updateable !== true) return "Salesforce does not let this field be changed (it is read only, or you may not edit it)";
  if (!SUPPORTED.has(f.type)) return `this tool does not change fields that hold ${KIND_WORDS[f.type] || `this kind of value (${f.type})`}`;
  return "";
}

/** The fields of a describe, for the pickers: [{ name, label, type, changeable, why, ... }] in label order, without the Id field. */
export function listFields(describe) {
  const out = [];
  for (const f of Array.isArray(describe?.fields) ? describe.fields : []) {
    if (!f || typeof f.name !== "string" || f.name === "Id") continue;
    const why = whyNotChangeable(f);
    out.push({
      name: f.name, label: f.label || f.name, type: f.type, changeable: !why, why, length: f.length || 0, precision: f.precision || 0, scale: f.scale || 0, digits: f.digits || 0,
      rich: f.type === "textarea" && (f.htmlFormatted === true || f.extraTypeInfo === "richtextarea"), nillable: f.nillable !== false, referenceTo: Array.isArray(f.referenceTo) ? f.referenceTo.filter((x) => typeof x === "string") : [],
      values: Array.isArray(f.picklistValues) ? f.picklistValues.filter((v) => v && typeof v.value === "string").map((v) => ({ value: v.value, label: typeof v.label === "string" && v.label ? v.label : v.value, active: v.active !== false })) : [],
    });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label) || a.name.localeCompare(b.name));
}

export const RICH_NOTE = "This field holds rich text and is saved as HTML. Formatting that is not in the cell (bold, links, pictures) is lost.";

/** The label of the Id field ("Account ID"), for matching a column by it. */
export const idLabel = (describe) => String(describe?.fields?.find((f) => f?.name === "Id")?.label || "").toLowerCase();

// ---------------------------------------------------------------- matching columns

const DOTTED = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;

/** The first guess for every column: by API name or label (not case-sensitive); an ambiguous label is left for the person.
 *  `mapping`: { idCol (-1 when none), fieldOf: [api name or ""], notes: [text per column], kinds: [kind per column] }. */
export function matchColumns(header, fields, idFieldLabel = "") {
  const byName = new Map(fields.map((f) => [f.name.toLowerCase(), f]));
  const byLabel = new Map();
  for (const f of fields) { const k = f.label.toLowerCase(); byLabel.set(k, [...(byLabel.get(k) || []), f]); }
  const fieldOf = header.map(() => ""), notes = header.map(() => ""), kinds = header.map(() => "none");
  const idHits = [];
  header.forEach((h, i) => {
    const t = h.trim(), k = t.toLowerCase();
    if (!t) { kinds[i] = "unnamed"; notes[i] = "This column has no name in the first row, so it is not used."; return; }
    if (k === "attributes" || k.startsWith("attributes.")) { kinds[i] = "attributes"; notes[i] = "Left out: this is the query tool's \"attributes\" column, not a field."; return; }
    if (k === "id" || (idFieldLabel && k === idFieldLabel)) { idHits.push(i); return; }
    if (DOTTED.test(t)) { kinds[i] = "dotted"; notes[i] = "Left out: a related record's field (such as Owner.Name) cannot be changed here. To change who owns a record, use a column named OwnerId with the Id."; return; }
    const direct = byName.get(k);
    if (direct) {
      if (direct.changeable) { fieldOf[i] = direct.name; kinds[i] = "name"; } else { kinds[i] = "cannot"; notes[i] = `${direct.label} cannot be changed: ${direct.why}. This column is not used.`; }
      return;
    }
    const hits = byLabel.get(k) || [];
    if (hits.length === 1) {
      if (hits[0].changeable) { fieldOf[i] = hits[0].name; kinds[i] = "label"; notes[i] = `Matched by label to ${hits[0].name}.`; } else { kinds[i] = "cannot"; notes[i] = `${hits[0].label} cannot be changed: ${hits[0].why}. This column is not used.`; }
    } else if (hits.length > 1) { kinds[i] = "ambiguous"; notes[i] = `More than one field is called "${t}" (${hits.map((x) => x.name).join(", ")}). Choose the one you mean.`; }
    else { kinds[i] = "unknown"; notes[i] = "No field has this name or label. This column is not used unless you choose a field."; }
  });
  let idCol = -1;
  if (idHits.length === 1) { idCol = idHits[0]; kinds[idCol] = "id"; notes[idCol] = "The record Id."; }
  else if (idHits.length > 1) for (const i of idHits) { kinds[i] = "ambiguous"; notes[i] = "More than one column could hold the record Id. Choose the one you mean."; }
  // two columns that both match one field: neither is chosen for the person
  const seen = new Map();
  fieldOf.forEach((n, i) => { if (n) seen.set(n, [...(seen.get(n) || []), i]); });
  for (const [n, cols] of seen) if (cols.length > 1) for (const i of cols) { fieldOf[i] = ""; kinds[i] = "twice"; notes[i] = `Columns ${cols.map((c) => `"${header[c] || c + 1}"`).join(" and ")} both match ${n}. Choose which one to use.`; }
  return { idCol, fieldOf, notes, kinds };
}

/** What stops the check, as plain sentences ([] when the matching is fine). */
export function mappingProblems(mapping, header, fieldsByName, fixed = []) {
  const out = [];
  if (!(mapping.idCol >= 0)) out.push("Choose the column that holds the record Id.");
  const used = new Map();
  mapping.fieldOf.forEach((n, i) => {
    if (!n || i === mapping.idCol) return;
    if (!fieldsByName.get(n)?.changeable) { out.push(`The field ${n} cannot be changed.`); return; }
    used.set(n, [...(used.get(n) || []), i]);
  });
  for (const [n, cols] of used) if (cols.length > 1) out.push(`Two columns are set to the field ${fieldsByName.get(n).label}: ${cols.map((c) => `"${header[c] || `column ${c + 1}`}"`).join(" and ")}. Use only one of them.`);
  for (const x of fixed) if (used.has(x.field)) out.push(`${fieldsByName.get(x.field)?.label || x.field} is set to one value for every row and is also matched to the column "${header[used.get(x.field)[0]] || `column ${used.get(x.field)[0] + 1}`}". Remove one of the two.`);
  if (!used.size && !fixed.length) out.push("Choose at least one column to change, besides the Id, or set one value for every row.");
  return out;
}

/** Columns the person did not use, for the list under the matching: [{ index, name, why }]. */
export function unusedColumns(header, mapping, kinds) {
  return header.map((h, i) => ({ index: i, name: h, kind: kinds[i] })).filter((c) => c.index !== mapping.idCol && !mapping.fieldOf[c.index]);
}

// ---------------------------------------------------------------- Ids

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345";
/** The 18 character form of a 15 character Id. */
export function id18(id15) {
  let suffix = "";
  for (let b = 0; b < 3; b++) {
    let n = 0;
    for (let i = 0; i < 5; i++) { const c = id15[b * 5 + i]; if (c >= "A" && c <= "Z") n |= 1 << i; }
    suffix += B32[n];
  }
  return id15 + suffix;
}
export const key15 = (id) => String(id).slice(0, 15);
const ID_SHAPE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;

/** What is wrong with a record Id cell for this object (plain words), or "". `prefix` is the object's three character key prefix. */
export function idProblem(text, prefix, objectLabel) {
  const t = String(text).trim();
  if (!t) return "The record Id is empty.";
  if (!ID_SHAPE.test(t)) return `"${t.slice(0, 40)}" is not a Salesforce record Id (it has 15 or 18 letters and digits).`;
  if (prefix && t.slice(0, 3) !== prefix) return `${t} is the Id of another kind of record, not a record of ${objectLabel}.`;
  if (t.length === 18 && id18(t.slice(0, 15)) !== t) return `${t} looks damaged: its last three characters do not fit the first fifteen (a spreadsheet may have changed upper and lower case letters).`;
  return "";
}

// ---------------------------------------------------------------- time zones (a small copy of what the page needs)

export const browserZone = () => { try { return new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; } };
export function zoneList() {
  let list = [];
  try { list = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []; } catch { /* the short list below */ }
  return [...new Set(["UTC", browserZone(), ...list])].sort();
}
const pad = (n, w = 2) => String(n).padStart(w, "0");
function wallParts(ms, timeZone) {
  const o = {};
  for (const p of new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(ms)) o[p.type] = p.value;
  return o;
}
/** How many ms the zone is ahead of UTC at this moment. */
export function offsetAt(ms, timeZone) {
  const o = wallParts(ms, timeZone);
  return Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour % 24, +o.minute, +o.second) - Math.floor(ms / 1000) * 1000;
}
/** The moment a wall clock (y, m, d, hh, mm, ss) is in a zone: { ms } | { ms, twice: true } (shown twice when clocks go back) | { gap: true } (skipped when clocks go forward). */
export function wallToInstant(y, mo, d, hh, mi, ss, timeZone) {
  const wall = Date.UTC(y, mo - 1, d, hh, mi, ss);
  const cands = [...new Set([wall - offsetAt(wall - 864e5, timeZone), wall - offsetAt(wall + 864e5, timeZone)])].filter((c) => wall - c === offsetAt(c, timeZone));
  if (!cands.length) return { gap: true };
  return cands.length > 1 ? { ms: Math.min(...cands), twice: true } : { ms: cands[0] };
}
/** "Europe/Berlin, CET, UTC+01:00" for a moment. */
export function zoneLabel(ms, timeZone) {
  const short = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(ms).find((p) => p.type === "timeZoneName")?.value || "";
  const off = offsetAt(ms, timeZone) / 60000, a = Math.abs(off);
  return [timeZone, short, `UTC${off < 0 ? "-" : "+"}${pad(Math.floor(a / 60))}:${pad(a % 60)}`].filter(Boolean).join(", ");
}

/** A stored date and time (2026-09-12T14:30:00.000Z or ...+0000) as the wall clock of `timeZone` with the zone's short name ("2026-09-12 16:30:00 GMT+2"), or "" when it cannot be read. */
export function showInZone(raw, timeZone) {
  const s = String(raw ?? "").trim().replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return "";
  const ms = Date.parse(/(Z|[+-]\d{2}:\d{2})$/i.test(s) ? s : s + "Z");
  if (Number.isNaN(ms)) return "";
  try {
    const o = wallParts(ms, timeZone);
    const short = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(ms).find((p) => p.type === "timeZoneName")?.value || timeZone;
    return `${o.year}-${o.month}-${o.day} ${pad(+o.hour % 24)}:${o.minute}:${o.second} ${short}`;
  } catch { return ""; }
}

// ---------------------------------------------------------------- dates, times, numbers

export const DATE_FORMATS = [
  { id: "mdy", label: "Month first: 12/9/2026 is December 9, 2026", sep: /[\/-]/ },
  { id: "dmy", label: "Day first: 12/9/2026 is 12 September 2026", sep: /[\/-]/ },
  { id: "dot", label: "Day.month.year: 12.9.2026 is 12 September 2026", sep: /\./ },
];
export const NUMBER_FORMATS = [
  { id: "dot", label: "A dot is the decimal sign: 1,234.50 means one thousand two hundred thirty-four and a half" },
  { id: "comma", label: "A comma is the decimal sign: 1.234,50 means one thousand two hundred thirty-four and a half" },
];
const dayCount = (y, m) => (m === 2 ? (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28) : [4, 6, 9, 11].includes(m) ? 30 : 31);
const MIN_DAY = "1700-01-01", MAX_DAY = "4000-12-31";
const ISO_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const SLASH_DATE = /^(\d{1,4})([\/.\-])(\d{1,2})\2(\d{1,4})$/;

/** Whether this text is a date written in a way that needs the question (not yyyy-mm-dd, but day, month and year with / . or -). */
export const looksLikeLooseDate = (t) => !ISO_DAY.test(t) && SLASH_DATE.test(t);

/** A date cell to yyyy-mm-dd. `format`: "mdy" | "dmy" | "dot" | "" (no question answered). { ok, value, converted } or { ok: false, why }. */
export function convertDate(text, format) {
  const t = String(text).trim();
  const bad = (why) => ({ ok: false, why });
  let y, m, d, converted = false;
  const iso = ISO_DAY.exec(t);
  if (iso) { y = +iso[1]; m = +iso[2]; d = +iso[3]; }
  else {
    const f = DATE_FORMATS.find((x) => x.id === format);
    const p = SLASH_DATE.exec(t);
    if (!p) return bad(`"${t.slice(0, 40)}" is not a date. Write it YYYY-MM-DD (for example 2026-09-12)${f ? `, or as you said: ${f.label.split(":")[0].toLowerCase()}` : ""}`);
    if (!f) return DATE_FORMATS.some((o) => convertDate(t, o.id).ok) ? bad(`"${t.slice(0, 40)}" is a date, but it is not said how dates are written in this column`) : bad(`"${t.slice(0, 40)}" is not a date. Write it YYYY-MM-DD (for example 2026-09-12)`);
    if (p[1].length === 4) return bad(`"${t.slice(0, 40)}" starts with the year. Write it YYYY-MM-DD with dashes (for example 2026-09-12)`);
    if (!f.sep.test(p[2])) return bad(`"${t.slice(0, 40)}" does not fit "${f.label.split(":")[0]}" (it uses "${p[2]}" between the parts)`);
    if (p[4].length !== 4) return bad(`"${t.slice(0, 40)}" has a year that is not four digits. Write the whole year`);
    if (f.id === "mdy") { m = +p[1]; d = +p[3]; } else { d = +p[1]; m = +p[3]; }
    y = +p[4];
    converted = true;
  }
  if (!(m >= 1 && m <= 12 && d >= 1 && d <= dayCount(y, m))) return bad(`"${t.slice(0, 40)}" is not a real date${format && converted ? ` when written ${DATE_FORMATS.find((x) => x.id === format).label.split(":")[0].toLowerCase()}` : ""}`);
  const value = `${pad(y, 4)}-${pad(m)}-${pad(d)}`;
  if (value < MIN_DAY || value > MAX_DAY) return bad(`"${t.slice(0, 40)}" is outside the dates Salesforce keeps (${MIN_DAY} to ${MAX_DAY})`);
  return { ok: true, value, converted };
}

const TIME_PART = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s*([AaPp][Mm])?$/;
function clock(h, mi, s, ap) {
  let hh = +h;
  if (ap) { if (hh < 1 || hh > 12) return null; hh = (hh % 12) + (/p/i.test(ap) ? 12 : 0); }
  return hh < 24 && +mi < 60 && +(s || 0) < 60 ? { hh, mi: +mi, ss: +(s || 0) } : null;
}

/** A time cell (14:30, 14:30:15, 2:30 PM) to HH:MM:SS. */
export function convertTime(text) {
  const t = String(text).trim(), m = TIME_PART.exec(t);
  if (m && /[1-9]/.test(m[4] || "")) return { ok: false, why: `"${t.slice(0, 40)}" has a fraction of a second. This tool sends whole seconds only, and never rounds or cuts a value` };
  const c = m && clock(m[1], m[2], m[3], m[5]);
  if (!c) return { ok: false, why: `"${t.slice(0, 40)}" is not a time. Write it like 14:30 or 14:30:15 (or 2:30 PM)` };
  return { ok: true, value: `${pad(c.hh)}:${pad(c.mi)}:${pad(c.ss)}`, converted: !/^\d{2}:\d{2}:\d{2}$/.test(t) };
}

const DATETIME = /^(\S+?)(?:T|\s+)(\d{1,2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?)\s*([AaPp][Mm])?\s*(Z|z|[+-]\d{2}(?::?\d{2})?)?$/;
/** A date and time cell. With its own zone (Z, +02:00, +0000) it is exact; without one the chosen `zone` is used. A time the clock skips, or shows twice, is refused. */
export function convertDateTime(text, format, zone) {
  const t = String(text).trim(), bad = (why) => ({ ok: false, why });
  const m = DATETIME.exec(t);
  if (!m) return bad(`"${t.slice(0, 40)}" is not a date and time. Write it like 2026-09-12 14:30 (a date and a time, and a time zone if it is not the one you chose)`);
  const day = convertDate(m[1], format);
  if (!day.ok) return day;
  const tm = TIME_PART.exec(m[2] + (m[3] || ""));
  if (tm && /[1-9]/.test(tm[4] || "")) return bad(`"${t.slice(0, 40)}" has a fraction of a second. This tool sends whole seconds only, and never rounds or cuts a value`);
  const c = tm && clock(tm[1], tm[2], tm[3], m[3] || tm[5]);
  if (!c) return bad(`"${t.slice(0, 40)}" has a time that is not real`);
  const [y, mo, d] = day.value.split("-").map(Number);
  let ms;
  if (m[4]) {
    const z = /^[zZ]$/.test(m[4]) ? 0 : (m[4][0] === "-" ? -1 : 1) * (+m[4].slice(1, 3) * 60 + +(m[4].replace(":", "").slice(3, 5) || 0));
    if (Math.abs(z) > 14 * 60 || +(m[4].replace(":", "").slice(3, 5) || 0) > 59) return bad(`"${t.slice(0, 40)}" has a time zone that is not real`);
    ms = Date.UTC(y, mo - 1, d, c.hh, c.mi, c.ss) - z * 60000;
  } else {
    let r;
    try { r = wallToInstant(y, mo, d, c.hh, c.mi, c.ss, zone); } catch { return bad(`"${t.slice(0, 40)}" cannot be placed: the time zone ${String(zone).slice(0, 40)} is not known`); }
    if (r.gap) return bad(`"${t.slice(0, 40)}" does not exist in ${zone}: the clocks skip that hour on that day. Write another time, or put the time zone in the cell (for example +01:00)`);
    if (r.twice) return bad(`"${t.slice(0, 40)}" happens twice in ${zone}: the clocks go back through that hour. Put the time zone in the cell (for example +01:00 or +02:00)`);
    ms = r.ms;
  }
  const iso = new Date(ms).toISOString();
  if (iso.slice(0, 10) < MIN_DAY || iso.slice(0, 10) > MAX_DAY) return bad(`"${t.slice(0, 40)}" is outside the dates Salesforce keeps (${MIN_DAY} to ${MAX_DAY})`);
  return { ok: true, value: iso.replace(/\.\d{3}Z$/, "Z"), converted: !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(t) };
}

const PLAIN_NUMBER = /^[+-]?\d+(?:\.\d+)?$/;
/** Whether this text is a number that needs the question: anything but plain digits with an optional dot decimal, and also "1.234" (one dot and
 *  exactly three digits after it can be a thousands group). */
export const looksLikeLooseNumber = (t) => (!PLAIN_NUMBER.test(t) && /^[+-]?\d[\d.,'\u00a0\u202f ]*\d$/.test(t)) || /^[+-]?[1-9]\d{0,2}\.\d{3}$/.test(t);

/** A number cell to plain digits ("1234.5"). `format`: "dot" | "comma" | "" (no question was needed: only plain numbers with a dot are accepted). */
export function convertNumber(text, format) {
  const t = String(text).trim(), bad = (why) => ({ ok: false, why });
  if (!format) return PLAIN_NUMBER.test(t) ? { ok: true, value: t.replace(/^\+/, ""), converted: false } : bad(looksLikeLooseNumber(t) ? `"${t.slice(0, 40)}" is a number, but it is not said which sign is the decimal sign in this column` : `"${t.slice(0, 40)}" is not a plain number. Write only digits, with a dot for decimals (for example 1234.5), and no sign such as % or $`);
  const comma = format === "comma", dec = comma ? "," : ".", shown = t.slice(0, 40);
  const groups = [comma ? "." : ",", "\u00a0", "\u202f", " ", "'"]; // the signs a thousands group may be written with (never the decimal sign)
  const generic = `"${shown}" is not a number written ${comma ? "with a comma as the decimal sign (1.234,50)" : "with a dot as the decimal sign (1,234.50)"}`;
  const sign = /^[+-]/.test(t) ? t[0] : "", body = sign ? t.slice(1) : t;
  const parts = body.split(dec);
  if (parts.length > 2 || (parts.length === 2 && !/^\d+$/.test(parts[1]))) return bad(generic);
  let whole = parts[0];
  if (!/^\d+$/.test(whole)) {
    // a thousands group: one to three digits (not starting with 0), then groups of exactly three digits, all with the same sign
    const g = /^([1-9]\d{0,2})(\D)(\d{3})((?:\2\d{3})*)$/.exec(whole);
    if (!g || !groups.includes(g[2])) {
      if (/^0\d*[^\d]\d{3}(?!\d)/.test(whole) && groups.includes(whole.replace(/^0\d*/, "")[0])) return bad(`"${shown}" is not certain: a thousands group cannot come after a zero, so the ${whole.replace(/^0\d*/, "")[0] === "." ? "dot" : "sign"} could be meant as a decimal sign. Write the decimals with ${comma ? "a comma (0,123)" : "a dot (0.123)"}`);
      if (new Set(whole.match(/\D/g) || []).size > 1) return bad(`"${shown}" uses more than one sign to group the thousands. Use the same sign each time, or none`);
      return bad(generic);
    }
    whole = g[1] + g[3] + g[4].replace(/\D/g, "");
  }
  whole = whole.replace(/^0+(?=\d)/, "");
  const value = `${sign === "-" ? "-" : ""}${whole}${parts[1] ? "." + parts[1] : ""}`;
  return { ok: true, value, converted: value !== t };
}

/** Whether a plain number fits the field (decimals, digits). "" when it fits, else the reason. Never rounds. */
function numberFits(f, s) {
  const m = /^[+-]?(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return "is not a number";
  const whole = m[1].replace(/^0+(?=\d)/, ""), frac = (m[2] || "").replace(/0+$/, "");
  const scale = f.precision > 0 && f.scale > 0 ? f.scale : 0;
  if ((f.type === "int" || f.type === "long") && frac) return `needs a whole number, and "${s}" has decimals. This tool never rounds a value`;
  if (f.precision > 0 && frac.length > scale) return `allows ${scale ? `${scale} decimal place${scale === 1 ? "" : "s"}` : "no decimals"}, and "${s}" has ${frac.length}. This tool never rounds a value`;
  if (f.precision > 0 && (whole === "0" ? 0 : whole.length) > f.precision - scale) return `allows ${f.precision - scale} digits before the decimal point, and "${s}" has ${whole.length}`;
  if (f.digits > 0 && (f.type === "int" || f.type === "long") && whole.length > f.digits) return `allows ${f.digits} digits, and "${s}" has ${whole.length}`;
  if (whole.length + frac.length > 15) return `has more digits than this tool can send exactly ("${s}")`;
  return "";
}

// ---------------------------------------------------------------- picklists

/** A picklist cell to the stored value. Accepts the stored value, or a label that belongs to exactly one value. Only active values are accepted.
 *  { ok, value, from } (`from`: the text of the cell when it was a label or another spelling) or { ok: false, why }. */
export function resolvePicklistValue(f, text) {
  const t = String(text).trim();
  const all = f.values;
  if (!all.length) return { ok: true, value: t, from: "" }; // the org gave no list to check against
  const active = all.filter((v) => v.active);
  const exact = active.filter((v) => v.value === t);
  if (exact.length === 1) return { ok: true, value: exact[0].value, from: "" };
  const low = t.toLowerCase();
  const byValue = active.filter((v) => v.value.toLowerCase() === low);
  if (byValue.length === 1) return { ok: true, value: byValue[0].value, from: t };
  if (byValue.length > 1) return { ok: false, why: `"${t.slice(0, 40)}" matches more than one value (${byValue.map((v) => v.value).join(", ")}) when upper and lower case are ignored` };
  const byLabel = active.filter((v) => v.label.toLowerCase() === low);
  if (byLabel.length === 1) return { ok: true, value: byLabel[0].value, from: t };
  if (byLabel.length > 1) return { ok: false, why: `"${t.slice(0, 40)}" is the label of more than one value (${byLabel.map((v) => v.value).join(", ")}). Write the stored value` };
  const dead = all.find((v) => !v.active && (v.value.toLowerCase() === low || v.label.toLowerCase() === low));
  return { ok: false, why: dead ? `"${t.slice(0, 40)}" is a value that is no longer active` : `"${t.slice(0, 40)}" is not one of the active values` };
}

// ---------------------------------------------------------------- one cell

/** A long text as it is sent: line breaks as \r\n (what Salesforce stores), spaces and line breaks at both ends removed. */
export const sentLongText = (raw) => String(raw ?? "").replace(/\r\n?/g, "\n").trim().replace(/\n/g, "\r\n");

const BOOL_WORDS = new Map([["true", true], ["yes", true], ["1", true], ["false", false], ["no", false], ["0", false]]);
const say = (f, what) => `${f.label}: ${what}`;

/** What the questions of a column need: "date" | "datetime" | "number" | "" . */
export const questionKind = (f) => (f?.type === "date" ? "date" : f?.type === "datetime" ? "datetime" : NUMERIC.has(f?.type) ? "number" : "");

/** One non-blank cell for a field. `ctx`: { dateFormat, numberFormat, zone, refPrefixes (Map name -> key prefix) }.
 *  { ok: true, value, note } (`note`: a conversion worth telling about) or { ok: false, why }. */
export function convertCell(f, raw, ctx = {}) {
  const t = String(raw).trim();
  const fail = (why) => ({ ok: false, why: say(f, why) });
  switch (true) {
    case f.type === "boolean": {
      const b = BOOL_WORDS.get(t.toLowerCase());
      return b === undefined ? fail(`"${t.slice(0, 40)}" is not a yes or no. Write true or false, yes or no, 1 or 0`) : { ok: true, value: b };
    }
    case NUMERIC.has(f.type): {
      const n = convertNumber(t, ctx.numberFormat);
      if (!n.ok) return fail(n.why);
      const fits = numberFits(f, n.value);
      return fits ? fail(fits) : { ok: true, value: n.value, note: n.converted ? `${t} -> ${n.value}` : "" };
    }
    case f.type === "date": { const d = convertDate(t, ctx.dateFormat); return d.ok ? { ok: true, value: d.value, note: d.converted ? `${t} -> ${d.value}` : "" } : fail(d.why); }
    case f.type === "datetime": { const d = convertDateTime(t, ctx.dateFormat, ctx.zone); return d.ok ? { ok: true, value: d.value, note: d.converted ? `${t} -> ${d.value}` : "" } : fail(d.why); }
    case f.type === "time": { const d = convertTime(t); return d.ok ? { ok: true, value: d.value, note: d.converted ? `${t} -> ${d.value}` : "" } : fail(d.why); }
    case f.type === "picklist": {
      const p = resolvePicklistValue(f, t);
      return p.ok ? { ok: true, value: p.value, note: p.from ? `${p.from} -> ${p.value}` : "" } : fail(p.why);
    }
    case f.type === "multipicklist": {
      const parts = t.split(";").map((x) => x.trim()).filter(Boolean);
      if (!parts.length) return fail("has no value");
      const out = [], notes = [];
      for (const part of parts) {
        const p = resolvePicklistValue(f, part);
        if (!p.ok) return fail(p.why);
        if (out.includes(p.value)) return fail(`lists "${p.value}" more than once`);
        out.push(p.value);
        if (p.from) notes.push(`${p.from} -> ${p.value}`);
      }
      return { ok: true, value: out, note: notes.join(", ") };
    }
    case f.type === "reference": {
      if (!ID_SHAPE.test(t)) return fail(`needs the Id of a record (15 or 18 letters and digits), not "${t.slice(0, 40)}"`);
      const prefixes = f.referenceTo.map((n) => ctx.refPrefixes?.get(n)).filter(Boolean);
      if (prefixes.length && prefixes.length === f.referenceTo.length && !prefixes.includes(t.slice(0, 3))) return fail(`needs the Id of a ${f.referenceTo.join(" or ")} record, and ${t} is another kind`);
      if (t.length === 18 && id18(t.slice(0, 15)) !== t) return fail(`${t} looks damaged: its last three characters do not fit the first fifteen`);
      return { ok: true, value: t };
    }
    case f.type === "textarea": { // Excel gives \n inside a cell, Salesforce stores \r\n and counts it as two characters
      const sent = sentLongText(t);
      return f.length > 0 && sent.length > f.length ? fail(`is too long: ${nf(sent.length)} characters as sent (each line break counts as two), and the field takes ${nf(f.length)}. This tool never shortens a value`) : { ok: true, value: sent };
    }
    default: {
      if (f.length > 0 && TEXTY.has(f.type) && t.length > f.length) return fail(`is too long: ${nf(t.length)} characters, and the field takes ${nf(f.length)}. This tool never shortens a value`);
      return { ok: true, value: t };
    }
  }
}

// ---------------------------------------------------------------- the questions

/** How one loose cell reads in one way of writing, for the samples: "would be 2026-12-09 23:00" / "would not work". A date and time is shown as the
 *  date and time the cell says, never as the converted moment (the time zone moves that to another day). `becomes`: the wording of the examples. */
function looseAs(kind, c, format, becomes = false) {
  let r;
  if (kind === "number") r = convertNumber(c, format);
  else if (kind === "date") r = convertDate(c, format);
  else {
    const m = DATETIME.exec(c), day = m && convertDate(m[1], format), tm = m && convertTime(`${m[2]} ${m[3] || ""}`.trim());
    r = day?.ok && tm?.ok ? { ok: true, value: `${day.value} ${tm.value.replace(/:00$/, "")}` } : { ok: false };
  }
  return r.ok ? `${becomes ? "becomes" : "would be"} ${r.value}` : becomes ? "is not valid like this" : "would not work";
}

/** The questions still to answer, from the columns in use: [{ id, kind: "date" | "number", col, field, label, options, examples, answered }].
 *  A column that holds only yyyy-mm-dd dates, or plain numbers, needs none. `choices`: { dates: {col: id}, numbers: {col: id} }. */
export function questionsFor(table, mapping, fieldsByName, choices) {
  const out = [];
  mapping.fieldOf.forEach((name, col) => {
    const f = col === mapping.idCol ? null : fieldsByName.get(name);
    const kind = questionKind(f);
    if (!kind) return;
    const cells = table.rows.filter((r) => !r.empty).map((r) => String(r.cells[col] ?? "").trim()).filter(Boolean);
    const dateOf = (c) => (kind === "datetime" ? (DATETIME.exec(c)?.[1] ?? c) : c);
    const loose = kind === "number" ? cells.filter(looksLikeLooseNumber) : cells.filter((c) => looksLikeLooseDate(dateOf(c)));
    if (!loose.length) return;
    const dq = kind === "number" ? choices.numbers?.[col] || "" : choices.dates?.[col] || "";
    const options = (kind === "number" ? NUMBER_FORMATS : DATE_FORMATS).map((o) => ({ id: o.id, label: o.label, sample: loose[0] === undefined ? "" : `${loose[0]} ${looseAs(kind, loose[0], o.id)}` }));
    const chosen = dq && options.some((o) => o.id === dq) ? dq : "";
    const examples = chosen ? [...new Set(loose)].slice(0, 2).map((c) => `${c} ${looseAs(kind, c, chosen, true)}`) : [];
    out.push({ id: `${kind === "number" ? "n" : "d"}${col}`, kind: kind === "number" ? "number" : "date", col, field: f.label, label: `Column "${table.header[col] || col + 1}" (${f.label})`, options, examples, answered: !!chosen, chosen, count: loose.length });
  });
  return out;
}

/** Whether any column in use is a date and time (the time zone is then shown). */
export const needsZone = (table, mapping, fieldsByName, fixed = []) => mapping.fieldOf.some((n, c) => c !== mapping.idCol && fieldsByName.get(n)?.type === "datetime") || fixed.some((x) => !x.empty && fieldsByName.get(x.field)?.type === "datetime");

// ---------------------------------------------------------------- one value for every row

/** The "one value for every row" choices, each checked and converted like a cell (strictly: a date is YYYY-MM-DD, a number plain digits with a dot, since there is no column to
 *  ask about). `fixed`: [{ field, text, empty }]. { values: { name: value | null }, problems: [text], lines: [{ name, label, shown, value }] } */
export function checkFixed(fixed, fieldsByName, ctx = {}) {
  const out = { values: {}, problems: [], lines: [] };
  for (const x of fixed || []) {
    const f = fieldsByName.get(x.field);
    if (!f?.changeable) { out.problems.push(`The field ${x.field} cannot be changed.`); continue; }
    const t = String(x.text ?? "").trim();
    const bad = (why) => out.problems.push(why);
    if (x.empty) {
      if (f.type === "boolean") bad(`${f.label}: a checkbox cannot be emptied. Set it to true or false.`);
      else if (!f.nillable) bad(`${f.label}: cannot be emptied, Salesforce needs a value there.`);
      else { out.values[f.name] = null; out.lines.push({ name: f.name, label: f.label, shown: "(emptied)", value: null }); }
      continue;
    }
    if (!t) { bad(`${f.label}: type the value, or choose "Make empty".`); continue; }
    const kind = questionKind(f);
    const day = kind === "datetime" ? (DATETIME.exec(t)?.[1] ?? t) : t;
    if ((kind === "number" && looksLikeLooseNumber(t)) || ((kind === "date" || kind === "datetime") && looksLikeLooseDate(day))) { bad(`${f.label}: "${t.slice(0, 40)}" must be written plainly here: dates as YYYY-MM-DD (2026-09-12), numbers as digits with a dot (1234.5).`); continue; }
    const c = convertCell(f, t, { zone: ctx.zone, refPrefixes: ctx.refPrefixes });
    if (!c.ok) { bad(c.why); continue; }
    out.values[f.name] = c.value;
    out.lines.push({ name: f.name, label: f.label, shown: Array.isArray(c.value) ? c.value.join(";") : String(c.value), value: c.value, note: c.note || "" });
  }
  return out;
}

// ---------------------------------------------------------------- checking every row

/** Every row to a verdict. `ctx`: { fieldsByName, mapping, choices ({blanks, dates, numbers, zone}), keyPrefix, objectLabel, existing (Set of 15 character Ids that exist, or null when not read), refPrefixes, fixed (checkFixed's answer) }.
 *  Result rows: { no, empty, id, status: "empty" | "ready" | "nothing" | "problem", values, problems: [text], notes: [text] }. */
export function checkRows(table, ctx) {
  const { fieldsByName, mapping, choices } = ctx;
  const used = mapping.fieldOf.map((n, c) => (c === mapping.idCol || !n ? null : fieldsByName.get(n))).map((f) => f || null);
  const seen = new Map();
  const out = table.rows.map((r) => {
    if (r.empty) return { no: r.no, empty: true, id: "", status: "empty", values: {}, problems: [], notes: [] };
    const row = { no: r.no, empty: false, id: String(r.cells[mapping.idCol] ?? "").trim(), status: "ready", values: {}, problems: [], notes: [] };
    const missing = (c) => r.short !== undefined && c >= r.short;
    const endsAfter = () => { const h = table.header[r.short - 1]; return h ? `"${h}"` : `column ${r.short}`; };
    const idWhy = idProblem(row.id, ctx.keyPrefix, ctx.objectLabel);
    if (idWhy) row.problems.push(idWhy);
    else {
      const k = key15(row.id);
      seen.set(k, [...(seen.get(k) || []), row]);
      if (ctx.existing && !ctx.existing.has(k)) row.problems.push("Not found: the record may have been deleted, or you cannot see it.");
    }
    if (r.cells.slice(table.header.length).some((c) => c.trim() !== "")) row.problems.push(`The row has text after the last column named in the first row (${table.header.length} columns). A quote may be missing, or an extra tab or comma may have slipped in.`);
    used.forEach((f, col) => {
      if (!f) return;
      const raw = String(r.cells[col] ?? "");
      if (missing(col)) { // said once for the row, at the first missing column
        const gone = used.map((g, c) => (g && missing(c) ? { g, name: table.header[c] || `column ${c + 1}` } : null)).filter(Boolean);
        if (gone[0].g !== f) return;
        const names = gone.map((x) => `"${x.name}"`).join(" and ");
        if (choices.blanks === "empty") row.problems.push(`The row ends after ${endsAfter()}, so there is no cell for ${names}; add the empty cells or leave the row out.`);
        else row.notes.push(`${gone.map((x) => x.g.label).join(" and ")}: the row ends after ${endsAfter()}, so there is no cell for ${names} and the field${gone.length > 1 ? "s are" : " is"} left as ${gone.length > 1 ? "they are" : "it is"}.`);
        return;
      }
      if (r.stripped?.has(col)) row.notes.push(`${f.label}: '${raw} -> ${raw}`);
      if (raw.trim() === "") {
        if (choices.blanks !== "empty") return; // a blank cell leaves the field alone
        if (f.type === "boolean") row.problems.push(`${f.label}: a checkbox cannot be emptied. Write false, no or 0.`);
        else if (!f.nillable) row.problems.push(`${f.label}: cannot be emptied, Salesforce needs a value there.`);
        else row.values[f.name] = null;
        return;
      }
      const c = convertCell(f, raw, { dateFormat: choices.dates?.[col] || "", numberFormat: choices.numbers?.[col] || "", zone: choices.zone, refPrefixes: ctx.refPrefixes });
      if (!c.ok) row.problems.push(c.why);
      else { row.values[f.name] = c.value; if (c.note) row.notes.push(`${f.label}: ${c.note}`); }
    });
    Object.assign(row.values, ctx.fixed?.values || {}); // one value for every row (already checked once, see checkFixed)
    return row;
  });
  for (const rows of seen.values()) {
    if (rows.length < 2) continue;
    for (const row of rows) row.problems.push(`The same record appears in rows ${rows.map((x) => x.no).join(", ")} (an Id of 15 and one of 18 characters count as the same). Keep one row.`);
  }
  for (const row of out) {
    if (row.empty) continue;
    row.status = row.problems.length ? "problem" : Object.keys(row.values).length ? "ready" : "nothing";
  }
  return out;
}

/** The problems of a row as one text: every message ends with a full stop. */
export const problemText = (row) => row.problems.map((p) => (/[.!?]$/.test(p) ? p : p + ".")).join(" ");

/** Counts of a check, for the sentence under the button. */
export function summarizeCheck(rows) {
  const s = { total: rows.length, ready: 0, nothing: 0, problem: 0, empty: 0 };
  for (const r of rows) s[r.status]++;
  return s;
}

export function checkSentence(s) {
  const parts = [`${nf(s.ready)} ${s.ready === 1 ? "row is" : "rows are"} ready`];
  if (s.problem) parts.push(`${nf(s.problem)} ${s.problem === 1 ? "row has a problem" : "rows have problems"}`);
  if (s.nothing) parts.push(`${nf(s.nothing)} ${s.nothing === 1 ? "row has" : "rows have"} nothing to change (every cell is blank)`);
  if (s.empty) parts.push(`${nf(s.empty)} empty ${s.empty === 1 ? "row is" : "rows are"} ignored`);
  return parts.join(", ") + ".";
}

/** What is sent to the preview: the rows that are ready (rows with problems were left out by the person, or the preview does not start). [{ no, id, values }], in file order. */
export function rowsToSend(checked) {
  return checked.filter((r) => r.status === "ready").map((r) => ({ no: r.no, id: r.id, values: { ...r.values } }));
}

/** Whether the preview may start: nothing is ready to send, or problems are left that the person did not leave out. { ok, why }. */
export function mayPreview(summary, leftOut) {
  if (summary.problem && !leftOut) return { ok: false, why: `${nf(summary.problem)} ${summary.problem === 1 ? "row has a problem" : "rows have problems"}. Correct them and paste the rows again, or tick the box to leave them out.` };
  if (!summary.ready) return { ok: false, why: "There is no row with something to change." };
  return { ok: true, why: "" };
}

// ---------------------------------------------------------------- after the save

export const OUTCOME_WORDS = { saved: "Saved", unchanged: "Unchanged", refused: "Refused", salesforce: "Refused by Salesforce", changed: "Changed since the preview, not saved", unknown: "Unknown, check in Salesforce", notsent: "Not sent", leftout: "Left out", empty: "Empty row, ignored", problem: "Not sent (problem)" };

const salesforceSays = (r) => (r.errors?.length ? r.errors.map((e) => [e.message, e.fields?.length ? `(field: ${e.fields.join(", ")})` : ""].filter(Boolean).join(" ")).filter(Boolean).join(" | ") : r.message || "");

/** A result for EVERY row of the file. `checked`: checkRows' rows; `sent`: [{no, id}] as sent to the preview; `plan` and `result` from org-write
 *  (`result` may be null when no save happened). Returns [{ no, status, reason, says, id }] in file order. */
export function rowOutcomes(table, checked, sent, plan, result, leftOut) {
  const sentAt = new Map(sent.map((s, i) => [s.no, i]));
  return checked.map((row) => {
    const base = { no: row.no, id: row.id, says: "" };
    if (row.empty) return { ...base, status: "empty", reason: "The row has no text." };
    if (row.status === "problem") return { ...base, status: leftOut ? "leftout" : "problem", reason: leftOut ? `Left out by you. ${problemText(row)}` : problemText(row) };
    if (row.status === "nothing") return { ...base, status: "unchanged", reason: "Every cell to change was blank, so nothing was to be changed." };
    const i = sentAt.get(row.no);
    const p = i === undefined ? null : plan?.rows?.[i];
    if (!p) return { ...base, status: "notsent", reason: "This row was not part of the preview." };
    if (p.status === "unchanged") return { ...base, status: "unchanged", reason: "The record already has these values." };
    if (p.status === "blocked") return { ...base, status: "refused", reason: p.reason };
    const r = result?.rows?.[i];
    if (!r || r.id !== sent[i].id) return { ...base, status: "unknown", reason: "No result came back for this row. Check it in Salesforce." };
    switch (r.status) {
      case "saved": return { ...base, status: "saved", reason: r.reason };
      case "failed": return { ...base, status: "salesforce", reason: r.reason, says: salesforceSays(r) };
      case "changed": return { ...base, status: "changed", reason: r.reason };
      case "unknown": return { ...base, status: "unknown", reason: r.reason };
      case "skipped": return { ...base, status: "refused", reason: r.reason };
      default: return { ...base, status: "notsent", reason: r.reason };
    }
  });
}

export function outcomeCounts(outcomes) {
  const c = {};
  for (const o of outcomes) c[o.status] = (c[o.status] || 0) + 1;
  return c;
}

/** The statuses whose rows are given back to be corrected: everything that was not saved, except rows that were already right (unchanged) and empty rows. */
export const NOT_SAVED = new Set(["refused", "salesforce", "changed", "unknown", "notsent", "leftout", "problem"]);

const plainBreaks = (c) => String(c ?? "").replace(/\r\n?/g, "\n");
const original = (table, no) => { const r = table.rows.find((x) => x.no === no); return r ? ownCells(r) : []; };

/** All rows with their result, as CSV text: Row, Result, Reason, Salesforce says, then the columns as they came, then one column for each value set for every row
 *  (`fixedLines` from checkFixed; the value as it was sent). */
export function resultsCsv(table, outcomes, fixedLines = []) {
  const extra = (o) => fixedLines.map((l) => (o.status === "empty" ? "" : l.shown));
  return toCsv([["Row", "Result", "Reason", "Salesforce says", ...table.header, ...fixedLines.map((l) => `Set for every row: ${l.label} (${l.name})`)], ...outcomes.map((o) => [o.no, OUTCOME_WORDS[o.status], o.reason, o.says, ...original(table, o.no), ...extra(o)])]);
}
/** Only the rows that were not saved, with the original columns as they came (ready to correct and use again). */
export function notSavedCsv(table, outcomes) {
  return toCsv([table.header, ...outcomes.filter((o) => NOT_SAVED.has(o.status)).map((o) => original(table, o.no))]);
}
/** The rows with problems before anything is sent: Row, Problem, then the columns as they came. */
export function problemsCsv(table, checked) {
  return toCsv([["Row", "Problem", ...table.header], ...checked.filter((r) => r.status === "problem").map((r) => [r.no, problemText(r), ...original(table, r.no)])]);
}
/** The not-saved rows as a table of their own (for step 3 again): rows keep their number in the first file, so a person can find them. */
export function tableFromNotSaved(table, outcomes) {
  const keep = new Set(outcomes.filter((o) => NOT_SAVED.has(o.status)).map((o) => o.no));
  const rows = table.rows.filter((r) => keep.has(r.no)).map((r, i) => ({ no: i + 2, cells: r.cells.slice(0, table.header.length).map(plainBreaks), empty: false, ...(r.short !== undefined ? { short: r.short } : {}), was: r.was || r.no })); // `was`: the number in the first file, kept when taken back twice
  return { ...table, rows, dataRows: rows.length, emptyRows: 0, apostrophes: 0, shortRows: rows.filter((r) => r.short !== undefined).map((r) => r.no) };
}

// ---------------------------------------------------------------- the object

/** Keeps track of the one read of the list of kinds of record. `state`: "loading" (the first read has not ended), "ready" or "failed". `wait()` gives a promise that ends with true when the list
 *  is there and false when it could not be read; `load(read)` runs a read (again after a failure; never twice at once) and `error` holds what went wrong. Used so that a choice made
 *  before the list has arrived waits for it, and a list that could not be read is never taken for "there is no such kind of record". */
export function createListGate() {
  let resolve, promise = new Promise((r) => { resolve = r; });
  const gate = {
    state: "loading", error: "",
    wait: () => promise,
    load(read) {
      if (gate.state === "ready") return promise;
      if (gate.state === "failed") promise = new Promise((r) => { resolve = r; });
      else if (gate.running) return promise;
      gate.state = "loading"; gate.running = true; gate.error = "";
      const mine = resolve;
      Promise.resolve().then(read).then(() => { gate.state = "ready"; }, (e) => { gate.state = "failed"; gate.error = String(e?.message || e); })
        .then(() => { gate.running = false; mine(gate.state === "ready"); });
      return promise;
    },
    running: false,
  };
  return gate;
}

/** The object a person typed or picked, from the org's object list: by API name, else by label when exactly one has it. { object } | { error }. */
export function resolveObject(text, list) {
  const t = String(text).trim();
  if (!t) return { error: "Type or choose the kind of record to change." };
  const low = t.toLowerCase();
  const byName = list.find((o) => o.name.toLowerCase() === low);
  if (byName) return { object: byName.name };
  const byLabel = list.filter((o) => String(o.label || "").toLowerCase() === low);
  if (byLabel.length === 1) return { object: byLabel[0].name };
  if (byLabel.length > 1) return { error: `More than one kind of record is called "${t.slice(0, 60)}" (${byLabel.map((o) => o.name).join(", ")}). Type its API name.` };
  return { error: `There is no kind of record "${t.slice(0, 60)}" in this org.` };
}

/** A table from rows that are already cells (rows taken over from the query page): the same limits as readTable. `header` is the column names. */
export function tableFromRows(header, cellRows) {
  const rows = cellRows.map((cells, i) => ({ no: i + 2, cells: header.map((_, c) => plainBreaks(cells[c])), empty: cells.every((c) => String(c ?? "").trim() === "") }));
  const data = rows.filter((r) => !r.empty).length;
  if (data > MAX_ROWS) return { ok: false, error: `The query gave ${nf(data)} rows. At most ${nf(MAX_ROWS)} rows can be changed in one go. Narrow the query (for example with WHERE or LIMIT ${nf(MAX_ROWS)}) and take the rows over again, or work in parts.` };
  if (!data) return { ok: false, error: "There are no rows to take over." };
  return { ok: true, table: { header: header.map((h) => String(h).trim()), rows, delimiter: "", dataRows: data, emptyRows: rows.length - data } };
}

/** Rows that did not come from the box, as the text of the box: tab separated, a cell with a tab, quote, line break, comma or semicolon in quotes ("" for a quote).
 *  Reading it again with readTable gives exactly the same cells (line breaks inside a cell are \n, as a textarea keeps them). */
export function tableToText(header, rows) {
  const q = (c) => { const t = plainBreaks(c); return /[\t"\n,;]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  return [header, ...rows].map((r) => r.map(q).join("\t")).join("\n");
}

/** The matching for rows taken over from a query: only the Id column is used, so values read earlier are not written over newer ones by accident.
 *  `from` is matchColumns' answer; the columns it had matched are listed in `held` (for "Use all matched columns"). */
export function idOnlyMapping(from) {
  const held = from.fieldOf.map((n) => n || "");
  const fieldOf = held.map(() => ""), notes = [...from.notes], kinds = [...from.kinds];
  held.forEach((n, i) => { if (n) { kinds[i] = "held"; notes[i] = `Not used yet: these rows were read from your org earlier, so ${n} is not written back unless you choose it here.`; } });
  return { mapping: { idCol: from.idCol, fieldOf, notes, kinds }, held };
}

/** The first rows of a table, for showing: up to `n` rows, text only. */
export const previewRows = (table, n = PREVIEW_ROWS) => table.rows.slice(0, n);

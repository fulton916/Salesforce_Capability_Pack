// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The search rules of "Record Finder", and the words the page says about an answer. Pure: no page, no network, no
// browser globals, so another front end can use the same rules.
//
// A search looks for `%typed%` in every chosen field. A typed phone number (digits and separators only) is also matched
// with or without spaces, dashes and brackets: the server is asked for the typed digits with anything between them (too
// wide on purpose), and `matchValue` then keeps only rows where the digits really stand together. A bracketed trunk zero,
// "(0)", is optional both in what is typed and in what is stored.

import { soqlLike, isSalesforceHost } from "../../shared/sfconn.js";
import { searchWords, matchesWords } from "../../shared/pick.js";

export const MAX_SHOWN = 50;
/** The longest request address sent to Salesforce (it refuses about 16,000 bytes); longer searches are asked in parts. */
export const MAX_PATH = 12000;
export const MAX_TYPED = 200;
export const FIRST_OBJECTS = ["Account", "Contact", "Lead", "Opportunity", "Case"];

export const DATE_CHOICES = [
  { key: "", label: "Any time", literal: "" },
  { key: "month", label: "This month", literal: "THIS_MONTH" },
  { key: "90", label: "Last 90 days", literal: "LAST_N_DAYS:90" },
  { key: "year", label: "This year", literal: "THIS_YEAR" },
  { key: "lastyear", label: "Last year", literal: "LAST_YEAR" },
];

const nf = (n) => Number(n).toLocaleString("en-US");
export const plural = (n, one, many) => (n === 1 ? one : many);
export const recordsWords = (n) => `${nf(n)} ${plural(n, "record", "records")}`;

// ---------- objects ----------

/** Account, Contact, Lead, Opportunity and Case first (those the org has), then the rest by label. */
export function orderObjects(objects) {
  const first = (o) => { const i = FIRST_OBJECTS.indexOf(o.name); return i < 0 ? FIRST_OBJECTS.length : i; };
  return [...objects].sort((a, b) => first(a) - first(b) || (a.label || a.name).localeCompare(b.label || b.name) || a.name.localeCompare(b.name));
}

/** The objects whose label or API name hold every typed word; an exact name or label first, then ones that start with it. */
export function filterObjects(objects, typed) {
  const words = searchWords(typed);
  if (!words.length) return objects;
  const whole = typed.trim().toLowerCase();
  const rank = (o) => {
    const names = [o.label.toLowerCase(), o.name.toLowerCase()];
    return names.includes(whole) ? 0 : names.some((n) => n.startsWith(whole)) ? 1 : 2;
  };
  return objects.filter((o) => matchesWords(`${o.label} ${o.name}`, words)).map((o, i) => [rank(o), i, o]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}

// ---------- fields ----------

const SEARCHABLE = new Set(["string", "phone", "email", "url", "textarea", "combobox"]);
const PHONE_WORDS = /phone|fax|mobile/i;

/** A phone field, or a text field (also a formula) whose name or label says phone, fax or mobile. */
export function isPhoneLike(field) {
  return field.type === "phone" || PHONE_WORDS.test(field.name) || PHONE_WORDS.test(field.label || "");
}

/** A record number: an auto-number field, or one whose API name or label ends in "Number". No phone rule for these. */
export function isRecordNumber(field) {
  return !!field.autoNumber || /number(__c)?$/i.test(field.name) || /number\s*$/i.test(field.label || "");
}

/**
 * What one object offers, from its describe: {name, label, fields, nameField, hasCreated, canDate, hasPage}.
 * `hasPage` is true only when the describe gives a record page address (`urls.uiDetailTemplate`). False does not prove
 * there is no page, so it only decides the note under the results, never the links.
 * `fields` are the ones that can be searched, the ticked-by-default ones first (name fields, then phones, then record
 * numbers), then by label.
 */
export function objectInfo(describe) {
  const all = describe?.fields || [];
  const fields = all
    .filter((f) => SEARCHABLE.has(f.type) && f.filterable !== false && !f.deprecatedAndHidden && /^\w+$/.test(f.name))
    .map((f) => ({
      name: f.name, label: f.label || f.name, type: f.type, nameField: !!f.nameField,
      phoneLike: isPhoneLike(f), recordNumber: isRecordNumber(f), formula: !!f.calculated && (!!f.custom || !!f.calculatedFormula),
    }));
  const rank = (f) => (f.nameField ? 0 : f.phoneLike ? 1 : f.recordNumber ? 2 : 3);
  fields.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label) || a.name.localeCompare(b.name));
  const created = all.find((f) => f.name === "CreatedDate");
  const named = all.find((f) => f.nameField);
  return {
    name: describe?.name || "",
    label: describe?.label || describe?.name || "",
    fields,
    nameField: named ? { name: named.name, label: named.label || named.name } : null,
    hasCreated: !!created,
    canDate: !!created && created.filterable !== false,
    hasPage: !!describe?.urls?.uiDetailTemplate,
  };
}

export const defaultTicked = (info) => new Set(info.fields.filter((f) => f.nameField || f.phoneLike || f.recordNumber).map((f) => f.name));

/** "4 of 27 fields searched: ..." with every ticked field named (the API name too where two labels are alike). */
export function fieldsLine(info, ticked) {
  const chosen = info.fields.filter((f) => ticked.has(f.name));
  const total = info.fields.length;
  const word = plural(total, "field", "fields");
  if (!chosen.length) return `0 of ${total} ${word} searched. Tick at least one under “Choose fields to search”.`;
  if (chosen.length === total && total > 1) return `All ${total} ${word} searched.`;
  const seen = new Map();
  for (const f of info.fields) seen.set(f.label, (seen.get(f.label) || 0) + 1);
  return `${chosen.length} of ${total} ${word} searched: ${chosen.map((f) => (seen.get(f.label) > 1 ? `${f.label} (${f.name})` : f.label)).join(", ")}.`;
}

// ---------- what was typed, and whether a value matches it ----------

// What may stand between the digits of one phone number: spaces (the non-breaking ones too), any dash, the minus sign,
// dots, round and square brackets, plus, slash, underscore and invisible format marks.
const SEPARATOR = /[\s\p{Pd}\u2212.()[\]+/_\p{Cf}]/u;
const TWO_NUMBERS = /\s\p{Cf}*\/\p{Cf}*\s/u; // " / " holds two numbers apart

const TRUNK_ZERO = /\(\s*0\s*\)/g; // the "(0)" of "+44 (0)20": may be left out

/**
 * {text, digits, noTrunk?}: `text` is what was typed, trimmed; `digits` is set only when it reads as (part of) one phone
 * number. `noTrunk` is set only when a "(0)" was typed: the digits without it, which are looked for too.
 */
export function parseTyped(typed) {
  const text = String(typed ?? "").trim();
  let digits = "";
  for (const c of text) {
    if (c >= "0" && c <= "9") digits += c;
    else if (!SEPARATOR.test(c)) return { text, digits: "" };
  }
  if (TWO_NUMBERS.test(text)) return { text, digits: "" };
  const noTrunk = text.replace(TRUNK_ZERO, "").replace(/\D/g, "");
  return noTrunk && noTrunk !== digits ? { text, digits, noTrunk } : { text, digits };
}

/** `value` rewritten by `change(char, index)` (return "" to drop it), with the place in `value` of every unit kept. */
function rewrite(value, change) {
  let out = "";
  const from = [], to = [];
  let i = 0;
  for (const c of value) {
    const next = change(c, i);
    for (let k = 0; k < next.length; k++) { from.push(i); to.push(i + c.length); }
    out += next;
    i += c.length;
  }
  return { out, from, to };
}

function find(rewritten, needle) {
  const at = needle ? rewritten.out.indexOf(needle) : -1;
  return at < 0 ? null : { start: rewritten.from[at], end: rewritten.to[at + needle.length - 1] };
}

function findDigits(value, digits) {
  const breaks = new Set();
  for (const m of value.matchAll(new RegExp(TWO_NUMBERS.source, "gu"))) breaks.add(m.index + m[0].indexOf("/"));
  const trunk = new Set(); // a stored "(0)": also looked at without it
  for (const m of value.matchAll(TRUNK_ZERO)) for (let i = m.index; i < m.index + m[0].length; i++) trunk.add(i);
  for (const skip of trunk.size ? [new Set(), trunk] : [new Set()]) {
    const hit = find(rewrite(value, (c, i) => (breaks.has(i) ? "|" : skip.has(i) || SEPARATOR.test(c) ? "" : c)), digits);
    if (hit) return hit;
  }
  return null;
}

/**
 * Where `value` matches: {start, end} in the value, or null. It matches when it holds the typed text (capitals do not
 * matter, accents do), or, for a phone-like field and a typed number, when it holds the typed digits as one run with only
 * separators between them.
 */
export function matchValue(value, query, phoneLike) {
  if (typeof value !== "string" || !value || !query.text) return null;
  const hit = find(rewrite(value, (c) => c.toLowerCase()), query.text.toLowerCase());
  if (hit) return hit;
  if (!phoneLike || !query.digits) return null;
  return findDigits(value, query.digits) || (query.noTrunk ? findDigits(value, query.noTrunk) : null);
}

export function matchRecord(record, fields, query) {
  const out = [];
  for (const f of fields) {
    const hit = matchValue(record[f.name], query, f.phoneLike);
    if (hit) out.push({ field: f.name, label: f.label, value: record[f.name], ...hit });
  }
  return out;
}

// ---------- the queries ----------

/** The LIKE condition of one field. Without a typed "(0)" the digit pattern also covers the numbers that have it. */
export function condition(field, query) {
  return query.digits && field.phoneLike
    ? `${field.name} LIKE '%${(query.noTrunk || query.digits).split("").join("%")}%'`
    : `${field.name} LIKE '%${soqlLike(query.text)}%'`;
}

export const pathFor = (apiVersion, soql) => `/services/data/v${apiVersion}/query/?q=${encodeURIComponent(soql)}`;

/**
 * The search as SOQL: {object, query, fields, queries: [{soql, loose}]}. Normally one query. So many fields that the
 * request would be too long are asked in parts, so no chosen field is ever left out. A query with a phone condition is
 * `loose` (it returns too much, the page checks each row) and has no LIMIT; the others stop at one more than is shown.
 */
export function planSearch({ info, typed, ticked, date = "", apiVersion, maxPath = MAX_PATH }) {
  const query = parseTyped(typed);
  const fields = info.fields.filter((f) => ticked.has(f.name));
  if (!query.text || !fields.length) throw new Error("There is nothing to search for.");
  if (!/^\w+$/.test(info.name)) throw new Error("Not an object name.");
  const literal = info.canDate ? DATE_CHOICES.find((d) => d.key === date)?.literal || "" : "";
  const fixed = ["Id", info.nameField?.name, info.hasCreated ? "CreatedDate" : null].filter(Boolean);
  const listed = (more) => [...new Set([...fixed, ...more.map((f) => f.name)])];
  const build = (group, selected) => {
    const loose = !!query.digits && group.some((f) => f.phoneLike);
    const any = `(${group.map((f) => condition(f, query)).join(" OR ")})`;
    const where = literal ? `CreatedDate = ${literal} AND ${any}` : any;
    return { soql: `SELECT ${listed(selected).join(", ")} FROM ${info.name} WHERE ${where}${loose ? "" : ` LIMIT ${MAX_SHOWN + 1}`}`, loose };
  };
  const long = (q) => pathFor(apiVersion, q.soql).length > maxPath;
  // Each part reads every chosen field, so "Found in" is complete; only when that list alone is too long, its own fields.
  const readAll = encodeURIComponent(listed(fields).join(", ")).length <= maxPath * 0.6;
  const groups = [];
  let group = [];
  for (const f of fields) {
    if (group.length && long(build([...group, f], readAll ? fields : [...group, f]))) {
      groups.push(group);
      group = [];
    }
    group.push(f);
  }
  groups.push(group);
  return { object: info.name, query, fields, queries: groups.map((g) => build(g, readAll ? fields : g)) };
}

/**
 * Keeps the real matches as pages arrive. A row from a loose query counts only when the page finds the match itself.
 * `full` once there is one more match than is shown (so it is known that there are more).
 */
export function createCollector(plan) {
  const found = new Map(); // Id -> {id, record, matches}, in the order Salesforce returned them
  return {
    add(records, loose) {
      for (const record of records) {
        if (found.size > MAX_SHOWN && !found.has(record.Id)) continue;
        const matches = matchRecord(record, plan.fields, plan.query);
        const had = found.get(record.Id);
        if (had) had.matches.push(...matches.filter((m) => !had.matches.some((x) => x.field === m.field)));
        else if (matches.length || !loose) found.set(record.Id, { id: record.Id, record, matches });
      }
    },
    get size() { return found.size; },
    get full() { return found.size > MAX_SHOWN; },
    /** The first 50 Salesforce returned, sorted by name. */
    rows(nameField) {
      const title = (r) => String((nameField && r.record[nameField]) || r.id);
      return [...found.values()].slice(0, MAX_SHOWN).map((r) => ({ ...r, title: title(r) }))
        .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true }) || a.id.localeCompare(b.id));
    },
  };
}

// ---------- links and words ----------

/**
 * The address of a record's page, or null: the Id must look like one and the host must be Salesforce's.
 * `https://<host>/<Id>` is Salesforce's own redirect to the right page, a Lightning record page or a Setup page.
 */
export function recordUrl(host, id) {
  if (!isSalesforceHost(host) || !/^[a-zA-Z0-9]{15}(?:[a-zA-Z0-9]{3})?$/.test(id || "")) return null;
  return `https://${host}/${id}`;
}

export function createdWords(value) {
  const d = new Date(value || "");
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
}

/** Why a read failed: {kind, raw}. `kind` is "session", "timeout", "complicated", "limit", "refused" or "failed". */
export function classifyError(error) {
  const code = error?.errorCode || "";
  const message = error?.message || String(error || "");
  const raw = [code, error?.detail || message].filter(Boolean).join(": ");
  if (error?.status === 401) return { kind: "session", raw };
  if (/QUERY_TIMEOUT|REQUEST_RUNNING_TOO_LONG/.test(code) || /running for too long|QUERY_TIMEOUT/i.test(message)) return { kind: "timeout", raw };
  if (code === "QUERY_TOO_COMPLICATED") return { kind: "complicated", raw };
  if (code === "REQUEST_LIMIT_EXCEEDED") return { kind: "limit", raw };
  if (/^(MALFORMED_QUERY|INVALID_FIELD|INVALID_QUERY_FILTER_OPERATOR|INVALID_TYPE|INVALID_TYPE_FOR_OPERATION|INSUFFICIENT_ACCESS|EXCEEDED_ID_LIMIT|EXTERNAL_OBJECT_[A-Z_]+)$/.test(code)) return { kind: "refused", raw };
  return { kind: "failed", raw };
}

// For each Created choice, the choices that lie wholly inside it. "Last year" and "This month" have none.
const NARROWER_DATES = { "": "“This year” or “This month”", 90: "“This month”", year: "“This month”" };

/** The narrower searches to try after a search was too slow. `date` is the current Created choice. */
export function narrowerWords({ canDate, date }) {
  const ways = [];
  if (canDate && NARROWER_DATES[date]) ways.push(`choose ${NARROWER_DATES[date]} under Created`);
  ways.push("tick fewer fields", "type a longer part of the value");
  const last = ways.pop();
  return `To search less, ${ways.join(", ")} or ${last}.`;
}

/**
 * What the page says about one search: {headline, notes}. `state` is "searching", "done", "stopped", "timeout", "refused"
 * or "failed" (also for "session", "complicated" and "limit" from classifyError). "No records found" is said only for
 * a search that finished. With results for an object whose describe gives no record page, one note warns that a link
 * may show an error.
 */
export function resultWords(state, options = {}) {
  const words = stateWords(state, options);
  if (options.size && options.hasPage === false) words.notes.push(`Salesforce may have no record page for ${options.label}. If a link shows an error, that is why.`);
  return words;
}

function stateWords(state, { size = 0, label = "", text = "", digits = "", fields = 0, allFields = false, canDate = false, date = "", progress = null } = {}) {
  const shown = Math.min(size, MAX_SHOWN);
  const before = size ? `Below: ${recordsWords(shown)} found before that.${size > MAX_SHOWN ? " There are more." : ""}` : "Nothing had been found yet.";
  const unknown = "The search did not finish, so there may be matches that are not shown.";
  if (state === "searching") {
    const notes = [];
    if (progress) {
      const part = progress.parts > 1 ? `Part ${progress.part} of ${progress.parts}. ` : "";
      const of = Number.isFinite(progress.total) && progress.total >= progress.checked ? ` of ${nf(progress.total)}` : "";
      notes.push(`${part}Checked ${nf(progress.checked)}${of} possible records, ${nf(shown)} ${plural(shown, "match", "matches")} so far.`);
    }
    return { headline: `Searching ${label}…`, notes };
  }
  if (state === "done") {
    if (size > MAX_SHOWN) {
      return { headline: `More than ${MAX_SHOWN} records match in ${label}. Showing ${MAX_SHOWN}.`, notes: [`These are the first ${MAX_SHOWN} Salesforce returned, not the newest or the first by name. To see fewer, type a longer part${canDate && NARROWER_DATES[date] ? " or narrow by Created" : ""}.`] };
    }
    if (size) return { headline: `${recordsWords(size)} found in ${label}.`, notes: [] };
    const tips = ["Accents matter: muller does not find Müller."];
    if (digits) tips.push("For a phone number, try it without the country code, and without a leading 0 to find numbers stored with a country code.");
    const ways = [];
    if (!allFields) ways.push("tick more fields");
    if (date) ways.push("choose “Any time” under Created");
    if (ways.length) tips.push(`You can also ${ways.join(" or ")}.`);
    return { headline: `No records found in ${label}.`, notes: [`No ${label} record you can see has “${text}” in the ${fields === 1 ? "field" : `${fields} fields`} searched.`, tips.join(" ")] };
  }
  if (state === "stopped") return { headline: "Stopped. The search did not finish.", notes: [`${unknown} ${before}`] };
  const headlines = {
    timeout: "Salesforce stopped this search because it took too long.",
    refused: "Salesforce does not allow searching this object this way.",
    session: "Your Salesforce session has expired. Reload the Salesforce tab, then reload this page.",
    complicated: "Salesforce says this search is too complicated. Tick fewer fields, then search again.",
    limit: "This org has used up its API requests for now. Try again later.",
    failed: "The search failed.",
  };
  const notes = [`${unknown} ${before}`];
  if (state === "timeout") notes.push(narrowerWords({ canDate, date }));
  if (state === "refused") notes.push("If you ticked extra fields, try again with fewer of them.");
  if (state === "failed") notes.push("Press Search to try again.");
  return { headline: headlines[state] || headlines.failed, notes };
}

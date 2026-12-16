// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Field list for Excel", counting each value of a picklist (issue 273). GET only, through api.query (the data API and, for the inactive values of a
// custom multi-select picklist, the Tooling API). The multi-select leftover is `F != null AND F EXCLUDES ('a') AND F EXCLUDES ('b') ...`, one single-value
// EXCLUDES per known value (a list inside one EXCLUDES is undocumented, and `!= null` is needed because EXCLUDES alone also matches empty records). Facts checked read-only in a developer org (2026-12-15):
//  - `SELECT F v, toLabel(F) l, COUNT(Id) c FROM Object GROUP BY F` works in one question: `v` is the stored value (null for records with no value), `l` its
//    label in the language of the person asking (it can differ from the describe's label in another language only through the person's own language, never
//    through the org's), `c` the number. Aggregate queries have no queryMore and give at most 2,000 rows;
//  - the describe's picklistValues hold the ACTIVE values only; a stored value that is not among them is "inactive" (it still holds data);
//  - Tooling `SELECT Id, NamespacePrefix FROM CustomField WHERE DeveloperName = 'X' AND EntityDefinition.QualifiedApiName = 'Object'` finds a custom field for a
//    standard and a custom object alike (`TableEnumOrId = 'Object__c'` finds nothing for a custom object, it holds the 01I id), and `SELECT Metadata FROM
//    CustomField WHERE Id = '...'` lists every value of a custom picklist, with `isActive: false` on the inactive ones; the Metadata column needs a one-row question.

import { useNewestVersion, soqlString } from "../../shared/sfconn.js";
import { classifyCountError, isApiName, notAskedWords } from "./field-list-logic.js";
import { GIVE_UP_AFTER, GIVE_UP_AFTER_UNKNOWN, plainProblem } from "./field-list-read.js";

export const MAX_GROUPS = 2000; // Salesforce gives at most this many rows to a GROUP BY question and cannot fetch more
export const LEFTOVER_MAX_SOQL = 4000; // the leftover question lists every known value; longer than this it is not asked (it cannot be split without changing its meaning)
export const OUTSIDE_LABEL = "Records whose values are all outside the known list";
export const NO_VALUE_LABEL = "No value";

const ID = /^[A-Za-z0-9]{15,18}$/;

export const groupSoql = (o, f) => `SELECT ${f} v, toLabel(${f}) l, COUNT(Id) c FROM ${o} GROUP BY ${f}`;
export const includesSoql = (o, f, v) => `SELECT COUNT() FROM ${o} WHERE ${f} INCLUDES (${soqlString(v)})`;
export const noValueSoql = (o, f) => `SELECT COUNT() FROM ${o} WHERE ${f} = null`;
// One single-value EXCLUDES per known value: Salesforce documents EXCLUDES only for one value ("does not contain the specified string"); what a list does is not documented.
export const outsideSoql = (o, f, values) => `SELECT COUNT() FROM ${o} WHERE ${f} != null${values.map((v) => ` AND ${f} EXCLUDES (${soqlString(v)})`).join("")}`;

/** The Tooling questions that find a custom field and read its values. `api` is the field's API name ("Status__c", "ns__Status__c"). */
export function customFieldSoql(objectApi, fieldApi) {
  const dev = String(fieldApi).replace(/__c$/, "");
  const at = dev.indexOf("__");
  const name = at > 0 ? dev.slice(at + 2) : dev;
  return `SELECT Id, NamespacePrefix FROM CustomField WHERE DeveloperName = ${soqlString(name)} AND EntityDefinition.QualifiedApiName = ${soqlString(objectApi)}`;
}
const namespaceOf = (fieldApi) => {
  const dev = String(fieldApi).replace(/__c$/, "");
  const at = dev.indexOf("__");
  return at > 0 ? dev.slice(0, at) : "";
};
export const metadataSoql = (id) => `SELECT Metadata FROM CustomField WHERE Id = ${soqlString(id)}`;

const entryOf = (status, label, value) => ({ status, label, value, state: "pending", n: null, problem: "", raw: "" });

/** The inactive values of a custom picklist field, read from the Tooling API: `{values: [{label, value}]}` or `{problem, raw}` (a plain sentence for the page). Only a 401 throws. */
async function readInactive(api, objectApi, row, control, activeSet) {
  const unread = (why, raw) => ({ short: "Inactive values could not be read.", problem: `The inactive values of this field could not be read (${why}), so only its active values are counted by name. A record that holds only an inactive value is counted under "Values outside the list".`, raw: raw || "" });
  if (!row.custom) return { short: "Inactive values cannot be listed for this field.", problem: "Salesforce's own picklists have no list of inactive values this page can read, so a record that holds only an inactive value is counted under \"Values outside the list\".", raw: "" };
  try {
    if (control.cancel) return { stopped: true };
    const found = await api.query(customFieldSoql(objectApi, row.api), { tooling: true });
    const ns = namespaceOf(row.api).toLowerCase();
    const mine = found.records.filter((r) => String(r.NamespacePrefix || "").toLowerCase() === ns && ID.test(String(r.Id || "")));
    if (mine.length !== 1) return unread(mine.length ? "more than one field matched" : "the field was not found", `${found.records.length} rows`);
    if (control.cancel) return { stopped: true };
    const md = await api.query(metadataSoql(mine[0].Id), { tooling: true });
    const set = md.records[0]?.Metadata?.valueSet;
    const list = set?.valueSetDefinition?.value;
    if (!Array.isArray(list)) return { short: "Inactive values cannot be listed (shared value list).", problem: "This field uses a shared value list, so its inactive values could not be listed. A record that holds only an inactive value is counted under \"Values outside the list\".", raw: "" };
    const values = [];
    for (const v of list) {
      const value = String(v?.valueName ?? "");
      if (v?.isActive === false && value && !activeSet.has(value)) values.push({ label: String(v.label || value), value });
    }
    return { values };
  } catch (e) {
    if (e?.status === 401) throw e;
    const p = plainProblem(e, "the inactive values");
    return unread(p.message.replace(/\.$/, "").toLowerCase(), p.raw);
  }
}

/** Count the records that hold each value of one picklist or multi-select picklist field of one object (all the records the person can see).
 *  `obj` is `{api, label, queryable}`, `row` the field's row (see `buildRows`). Returns
 *  `{state, kind, field, total, entries, notes, stopped, gaveUp, problem, raw}`:
 *   - `state` is `ok`, `norecords` (the object has none; nothing else was asked) or `failed` (nothing could be counted: `problem`, `raw`);
 *   - `total` is `{state: "ok", n}` or `{state: "failed", problem, raw}`;
 *   - `entries` are `{status: active|inactive|novalue|outside, label, value, state: counted|failed|stopped|notasked, n, problem, raw}`;
 *   - `notes` are `{text, raw}` things the person must be told (a read that failed, a limit that was hit).
 *  A picklist is one GROUP BY question; a multi-select picklist one INCLUDES question per value, one for "no value" and one leftover for the records whose values
 *  are all outside the known list. Questions go one at a time, `control.cancel` is checked before each (a value not asked is `stopped`), a 401 throws, failures
 *  about the object or the connection are counted in a row as in `readCounts` and after `GIVE_UP_AFTER` the rest is `notasked`. Nothing is ever turned into 0. */
export async function readValueCounts(api, obj, row, { control = { cancel: false }, onProgress = () => {} } = {}) {
  await useNewestVersion(api);
  const info = row.valueCount || { kind: "none", can: false, why: "" };
  const res = { state: "ok", kind: info.kind, field: row.api, total: null, entries: [], notes: [], stopped: false, gaveUp: null, problem: "", raw: "" };
  const fail = (problem, raw = "") => { res.state = "failed"; res.problem = problem; res.raw = raw; return res; };
  if (info.kind === "none") return fail("This field is not a picklist, so it has no values to count.");
  if (!isApiName(obj.api)) return fail("The object name is not a plain API name, so it was not put in a query.", obj.api);
  if (!isApiName(row.api)) return fail("The field name is not a plain API name, so it was not put in a query.", row.api);
  if (obj.queryable === false) return fail("Salesforce does not let records of this object be queried, so they cannot be counted.");
  if (!info.can) return fail(info.why);
  if (control.cancel) { res.stopped = true; return fail("Not counted (stopped)."); }

  let wide = 0; // failures in a row about the object or the connection
  async function ask(soql, what, opts) {
    try {
      const r = await api.query(soql, opts);
      wide = 0;
      return { r };
    } catch (e) {
      const p = classifyCountError(e, what);
      if (p.kind === "session") throw e;
      if (p.wide) wide++; else wide = 0;
      return { p, gave: p.wide && wide >= (p.kind === "other" ? GIVE_UP_AFTER_UNKNOWN : GIVE_UP_AFTER) };
    }
  }

  const active = (row.picklist?.values || []).filter((v) => v.active !== false);
  const activeSet = new Set(active.map((v) => v.value));
  onProgress({ done: 0, total: active.length + 1, stage: "total" });
  const t = await ask(`SELECT COUNT() FROM ${obj.api}`, "object");
  if (t.r) res.total = Number.isFinite(t.r.totalSize) ? { state: "ok", n: t.r.totalSize } : { state: "failed", problem: "Salesforce gave no number of records.", raw: "" };
  else res.total = { state: "failed", problem: t.p.message, raw: t.p.raw };
  if (res.total.state === "ok" && res.total.n === 0) { res.state = "norecords"; return res; }

  // ---------- a picklist: one GROUP BY question ----------
  if (info.kind === "picklist") {
    if (control.cancel) { res.stopped = true; return fail("Not counted (stopped)."); }
    onProgress({ done: 0, total: active.length + 1, stage: "values" });
    const g = await ask(groupSoql(obj.api, row.api), "field");
    if (!g.r) return fail(g.p.message, g.p.raw);
    const groups = g.r.records || [];
    const incomplete = groups.length >= MAX_GROUPS;
    if (incomplete) {
      res.notes.push({ text: `Salesforce gives at most ${MAX_GROUPS.toLocaleString("en-US")} answers to this kind of question, and this field gave that many, so the list below may be incomplete. A value that is not shown, or shown as not counted, may still have records.`, short: "The list may be incomplete (2,000 answers).", raw: "" });
    }
    const byValue = new Map();
    let nullGroup = null;
    for (const r of groups) {
      const n = Number(r.c);
      const cell = Number.isFinite(n) ? { n } : { bad: true };
      if (r.v === null || r.v === undefined) nullGroup = cell;
      else byValue.set(String(r.v), { ...cell, label: r.l == null ? String(r.v) : String(r.l) });
    }
    const missing = (e, why) => { e.state = "failed"; e.problem = why; };
    const settle = (e, cell) => {
      if (cell && !cell.bad) { e.state = "counted"; e.n = cell.n; }
      else if (cell) missing(e, "Salesforce gave no number for this value.");
      else if (incomplete) missing(e, "This value was not among the first 2,000 answers, so it was not counted.");
      else { e.state = "counted"; e.n = 0; } // the whole answer was read and the value is not in it: no record holds it
    };
    for (const v of active) {
      const e = entryOf("active", v.label, v.value);
      settle(e, byValue.get(v.value));
      res.entries.push(e);
    }
    for (const [value, cell] of byValue) {
      if (activeSet.has(value)) continue;
      const e = entryOf("inactive", cell.label, value);
      settle(e, cell);
      res.entries.push(e);
    }
    const nv = entryOf("novalue", NO_VALUE_LABEL, "");
    settle(nv, nullGroup);
    res.entries.push(nv);
    onProgress({ done: res.entries.length, total: res.entries.length, stage: "values" });
    return res;
  }

  // ---------- a multi-select picklist: one question per value ----------
  const known = active.map((v) => entryOf("active", v.label, v.value));
  const inactive = await readInactive(api, obj.api, row, control, activeSet);
  if (inactive.stopped) { res.stopped = true; return fail("Not counted (stopped)."); }
  if (inactive.values) for (const v of inactive.values) known.push(entryOf("inactive", v.label, v.value));
  else if (inactive.problem) res.notes.push({ text: inactive.problem, short: inactive.short, raw: inactive.raw });
  const nv = entryOf("novalue", NO_VALUE_LABEL, "");
  const out = entryOf("outside", OUTSIDE_LABEL, "");
  const unsafe = (v) => /;/.test(v); // a semicolon is the separator of a multi-select answer, so such a value cannot be asked for on its own
  const names = known.map((e) => e.value);
  const asLeftover = outsideSoql(obj.api, row.api, names);
  const skipLeftover = known.some((e) => unsafe(e.value)) ? "A value contains a semicolon, which Salesforce uses to separate the values of a record, so the records outside the known list cannot be told apart from the others."
    : !known.length ? "The field has no known values to leave out."
    : asLeftover.length > LEFTOVER_MAX_SOQL ? `There are too many values (${names.length}) to put in one question, and the question cannot be split without changing its meaning.` : "";
  if (skipLeftover) {
    out.state = "failed";
    out.problem = `Not counted: ${skipLeftover}`;
  }
  const todo = [...known, nv, ...(skipLeftover ? [] : [out])];
  const all = [...known, nv, out];
  res.entries.push(...all);
  const settled = () => all.filter((e) => e.state !== "pending").length;
  onProgress({ done: settled(), total: all.length, stage: "values" });
  for (const e of todo) {
    if (res.gaveUp) { e.state = "notasked"; e.problem = notAskedWords(res.gaveUp); continue; }
    if (control.cancel) { e.state = "stopped"; e.problem = "Not counted (stopped)"; res.stopped = true; continue; }
    if (e.status === "active" || e.status === "inactive") {
      if (unsafe(e.value)) { e.state = "failed"; e.problem = "This value contains a semicolon, which Salesforce uses to separate the values of a record, so it cannot be counted on its own."; onProgress({ done: settled(), total: all.length, stage: "values" }); continue; }
    }
    const soql = e.status === "novalue" ? noValueSoql(obj.api, row.api) : e.status === "outside" ? asLeftover : includesSoql(obj.api, row.api, e.value);
    const a = await ask(soql, "field");
    if (a.r) {
      if (Number.isFinite(a.r.totalSize)) { e.state = "counted"; e.n = a.r.totalSize; }
      else { e.state = "failed"; e.problem = "Salesforce gave no number for this value."; }
    } else {
      e.state = "failed"; e.problem = a.p.message; e.raw = a.p.raw;
      if (a.gave) res.gaveUp = a.p;
    }
    onProgress({ done: settled(), total: all.length, stage: "values" });
  }
  for (const e of all) if (e.state === "pending") { e.state = "stopped"; e.problem = "Not counted (stopped)"; res.stopped = true; }
  return res;
}

// ---------- the values stored on the records of a multi-select picklist ("Find values outside the list") ----------
// On a RESTRICTED field a value made inactive stays in the field's metadata (isActive false); on an UNRESTRICTED one it leaves the metadata, so the only way to
// name the values the records still hold is to read the field on every record that has one. `SELECT F FROM Object WHERE F != null`, GET only, one page at a time
// (api.get on the first URL and then on each nextRecordsUrl, the same paging as api.query, but Stop can be checked before each page).

export const PAGE_SIZE = 2000; // records Salesforce gives per page of a query answer
// The only address a next page may have: the org's own query locator (the same rule the shared change code uses for its paging, kept here as a local copy).
export const NEXT_PAGE = /^\/services\/data\/v\d{2}\.\d\/query\/[A-Za-z0-9-]+$/;
export const readSoql = (o, f) => `SELECT ${f} FROM ${o} WHERE ${f} != null`;

/** How many records the read would cover and how many requests it would take, from the counts already made: `{n, pages}`; `n` is null when it is not known. */
export function readCost(res) {
  const total = res.total && res.total.state === "ok" ? res.total.n : null;
  const nv = res.entries.find((e) => e.status === "novalue");
  if (total === null || !nv || nv.state !== "counted") return { n: null, pages: null };
  const n = Math.max(0, total - nv.n);
  return { n, pages: Math.max(1, Math.ceil(n / PAGE_SIZE)) };
}

/** Read the field on every record that has a value and count the records per stored value (a value is split on ";").
 *  `res` is the result of `readValueCounts` for the same field (its known values and counts are used to compare). Returns
 *  `{state: "complete"|"partial"|"failed", read, expected, counts: [[value, records]], extra: [{value, n}], mismatch: [{label, value, before, now}], stopped, gaveUp, problem, raw}`:
 *   - `extra` are the stored values that no row of `res` has yet (the values to add), `counts` every stored value;
 *   - `mismatch` (only when complete) lists the known values whose count from this read differs from the INCLUDES count made before;
 *   - `partial`: Stop or a give-up came part way (`read` records of `expected`, which is null when not known): the counts are of those records only.
 *  `control.cancel` is checked before each page; a 401 throws; a failure about the object or the connection is tried again until GIVE_UP_AFTER in a row. */
export async function readOutsideValues(api, obj, row, res, { control = { cancel: false }, onProgress = () => {} } = {}) {
  await useNewestVersion(api);
  const out = { state: "failed", read: 0, expected: readCost(res).n, counts: [], extra: [], mismatch: [], stopped: false, gaveUp: null, problem: "", raw: "" };
  if (!isApiName(obj.api) || !isApiName(row.api)) { out.problem = "The object or field name is not a plain API name, so it was not put in a query."; out.raw = `${obj.api}.${row.api}`; return out; }
  const counts = new Map();
  let url = `/services/data/v${api.apiVersion}/query/?q=${encodeURIComponent(readSoql(obj.api, row.api))}`;
  let wide = 0;
  let last = null;
  let badNext = false;
  let finished = false;
  const used = new Set();
  while (true) {
    if (control.cancel) { out.stopped = true; break; }
    let page;
    try {
      page = await api.get(url);
      wide = 0;
    } catch (e) {
      const p = classifyCountError(e, "field");
      if (p.kind === "session") throw e;
      last = p;
      if (!p.wide) break; // a refusal of this field: trying again would be refused again
      wide++;
      if (wide >= (p.kind === "other" ? GIVE_UP_AFTER_UNKNOWN : GIVE_UP_AFTER)) { out.gaveUp = p; break; }
      continue; // the same page again
    }
    for (const r of page.records || []) {
      out.read++;
      for (const part of String(r[row.api] ?? "").split(";")) {
        const v = part.trim();
        if (v) counts.set(v, (counts.get(v) || 0) + 1);
      }
    }
    onProgress({ read: out.read, total: out.expected, stage: "read" });
    if (page.done !== false && !page.nextRecordsUrl) { finished = true; break; }
    if (!page.nextRecordsUrl) break;
    const next = page.nextRecordsUrl;
    if (typeof next !== "string" || !NEXT_PAGE.test(next) || used.has(next)) {
      out.problem = "Salesforce gave an address for the next page that this page does not follow, so the read stopped.";
      out.raw = typeof next === "string" ? next : `(${typeof next})`;
      badNext = true;
      break;
    }
    used.add(next);
    url = next;
  }
  out.state = finished ? "complete" : out.read > 0 ? "partial" : "failed";
  if (!finished && last && !out.stopped && !badNext) { out.problem = last.message; out.raw = last.raw; }
  if (out.state === "failed" && !out.problem) out.problem = out.stopped ? "Stopped before any record was read." : "No record could be read.";
  out.counts = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const known = new Map(res.entries.filter((e) => e.status === "active" || e.status === "inactive").map((e) => [e.value, e]));
  out.extra = out.counts.filter(([v]) => !known.has(v)).map(([value, n]) => ({ value, n }));
  if (finished) {
    for (const [value, e] of known) {
      if (e.state !== "counted") continue;
      const now = counts.get(value) || 0;
      if (now !== e.n) out.mismatch.push({ label: e.label, value, before: e.n, now });
    }
  }
  return out;
}

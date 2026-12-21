// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The place reader "reports" for a STANDARD field (issue #284; read method approved in #275). Salesforce's dependency list
// does not cover standard fields, so this reads every report the user can see, one describe each, and looks for the field.
//
// Reads (GET and SOQL only, through the `api` the page passes in; every row, no LIMIT, no cap, no sample):
//   1. REST `SELECT Id, Name, DeveloperName, FolderName, NamespacePrefix FROM Report` (`api.query` follows nextRecordsUrl).
//   2. REST `SELECT Id, Name, DeveloperName, FolderName, OwnerId FROM Report USING SCOPE allPrivate`: other users' private
//      reports. It works only with "Manage All Private Reports and Dashboards". Merged by Id. When it fails, the place still
//      runs; a note says plainly that other users' private reports could not be listed and were not checked, and the list
//      counts as one unread item (its size is unknown), so the line is "Checked X of Y", never "none found". When it works,
//      a note says how many private reports of other users were found.
//   3. Per report: GET `/services/data/vNN.N/analytics/reports/{id}/describe`, up to 4 at a time (30 KB to 470 KB each).
//
// Matching (pure, `matchReport`): every token of the report is mapped to a field with
// `reportTypeMetadata.categories[].columns[token].entityColumnName` (falling back to `reportExtendedMetadata.detailColumnInfo`
// and `groupingColumnInfo`): `STAGE_NAME` -> `Opportunity.StageName`, `Opportunity.Owner.Name` -> `User.Name`. A token whose
// field is `<Object>.<Field>` of the target (any capitals) is "uses". Tokens and their kind: `detailColumns` (column),
// `groupingsDown` / `groupingsAcross` (grouping), `reportFilters` (filter), `standardDateFilter` (date filter),
// `buckets[].sourceColumnName` (bucket field), `aggregates` such as `s!AMOUNT` (summary), `crossFilters[].criteria[].column`
// (cross filter: a column with no mapping is read as a field of the cross filter's object, which is `relatedEntity` or the
// child object its relationship name points to). The text of row-level formulas (`customDetailFormula`) and summary formulas
// (`customSummaryFormula`) is searched for the tokens that map to the target: "mentions".
// A polymorphic token whose field reads `Name.Name` (seen for `Activity.What.Name`) cannot be pinned to one object: "may",
// and only when the target field is Name (`...Who.Name` only for Contact and Lead, the objects a Who can be). A token that cannot be mapped is not a match; how many there were is said in a note.
// Issues #316 and #322: for the targets Task, Event, OpenActivity and ActivityHistory only (ACTIVITY_OBJECTS), a token whose
// field is Activity.<target field> is "may", also when a row-level or summary formula names it (isActivityViewField).
// One found item per report; its `why` lists where ("as a column and filter; report in the folder Sales").
// A describe answer FORBIDDEN (HTTP 403) is unread with the reason noPermission; NOT_FOUND or anything else is "failed". Unread
// reports are named by name and folder.
//
// Stop: `stopped()` is checked before each describe. Once it is true, no new describe starts; the result is `checked` with
// what was read so far, `read` / `of`, and every report not read in `unread` with the reason "stopped".
//
// In ?demo=1 `api` is null and the synthetic data under "readers.reports" in samples/flow_usage.json goes through the SAME
// matching.

import { reasonOf, rawOf, errorResult, appliesToStandardField, unreadName, describeSource } from "./flow-usage-formula-read.js";
import { ACTIVITY_OBJECTS } from "./flow-usage-read.js";

const lc = (s) => String(s ?? "").trim().toLowerCase();
const isObj = (x) => x && typeof x === "object" && !Array.isArray(x);
const esc = (s) => String(s ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const POOL = 4;

/** Run `fn(item, index)` over `items`, up to `size` at a time, starting no new item once `stopped()` is true. `fn` must not
 *  throw. Returns the indexes that were never started. */
export async function poolUntil(items, fn, stopped = () => false, size = POOL) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      if (stopped()) return;
      const i = next++;
      await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  const left = [];
  for (let i = next; i < items.length; i++) left.push(i);
  return left;
}

/** "a, b and c". */
export const andList = (list) => (list.length <= 1 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`);

// ---------- matching (pure) ----------

/** token -> field ("Object.Field") from a report describe. Keys are kept as given and also in lower case. */
export function tokenMap(desc) {
  const map = new Map();
  const put = (k, v) => {
    if (typeof v !== "string" || !v) return;
    if (!map.has(k)) map.set(k, v);
    if (!map.has(lc(k))) map.set(lc(k), v);
  };
  for (const c of desc?.reportTypeMetadata?.categories || []) {
    const cols = c?.columns;
    if (isObj(cols)) for (const [k, v] of Object.entries(cols)) put(k, v?.entityColumnName);
  }
  const x = desc?.reportExtendedMetadata || {};
  for (const info of [x.detailColumnInfo, x.groupingColumnInfo]) {
    if (isObj(info)) for (const [k, v] of Object.entries(info)) put(k, v?.entityColumnName);
  }
  return map;
}

/** What a field ("Object.Field") means for the target: "uses", "may" (polymorphic Name.X) or null. */
export function fieldHow(entity, target) {
  const s = String(entity ?? "");
  const dot = s.lastIndexOf(".");
  if (dot < 1) return null;
  const obj = s.slice(0, dot);
  const fld = s.slice(dot + 1);
  if (lc(fld) !== lc(target.field)) return null;
  if (lc(obj) === lc(target.object)) return "uses";
  if (lc(obj) === "name") return "may"; // Activity.What.Name -> Name.Name: the record can be of several objects
  return null;
}

/** Issue #316: a report's activity columns are named "Activity.Subject", "Activity.IsTask" ... (3 readable reports of a developer org
 *  used Activity.Subject, 2026-12-20). A report's activities are the open and past tasks and events, so for a search for
 *  Task, Event, OpenActivity or ActivityHistory such a field "may" be the target (#322 added Task and Event). Only these four targets. */
export function isActivityViewField(entity, target) {
  const s = String(entity ?? "");
  const dot = s.lastIndexOf(".");
  return dot > 0 && ACTIVITY_OBJECTS.includes(target.object) && lc(s.slice(0, dot)) === "activity" && lc(s.slice(dot + 1)) === lc(target.field);
}
const activityTail = (target) => `${target.object}.${target.field} (a report's activities are open and past tasks and events)`;
const activityWhy = (entity, target) => `${entity} may be ${activityTail(target)}`;

/** The objects an activity's Who can be (its What can be almost anything). */
const WHO_OBJECTS = ["contact", "lead"];

/** A relationship name read as an object name: "Opportunities" -> "Opportunity", "Contacts" -> "Contact". */
const singular = (s) => String(s ?? "").replace(/ies$/i, "y").replace(/s$/i, "");
const looksLikeApiName = (s) => /^[A-Za-z][A-Za-z0-9_]*$/.test(s) && /[a-z]/.test(s); // "StageName", not the old-style "STAGE_NAME"

/** Every token of a report with its kind: [{token, kind, cross?}]. Names that are not fields (formulas, buckets, RowCount) are left out. */
export function reportTokens(meta) {
  const m = meta || {};
  const skip = new Set(["rowcount", ...Object.keys(isObj(m.customDetailFormula) ? m.customDetailFormula : {}).map(lc),
    ...Object.keys(isObj(m.customSummaryFormula) ? m.customSummaryFormula : {}).map(lc),
    ...(Array.isArray(m.buckets) ? m.buckets : []).map((b) => lc(b?.developerName)).filter(Boolean)]);
  const out = [];
  const add = (token, kind, extra = {}) => {
    const t = typeof token === "string" ? token.trim() : "";
    if (t && !skip.has(lc(t))) out.push({ token: t, kind, ...extra });
  };
  for (const c of m.detailColumns || []) add(c, "column");
  for (const g of [...(m.groupingsDown || []), ...(m.groupingsAcross || [])]) add(g?.name, "grouping");
  for (const f of m.reportFilters || []) add(f?.column, "filter");
  if (m.standardDateFilter) add(m.standardDateFilter.column, "date filter");
  for (const b of m.buckets || []) add(b?.sourceColumnName, "bucket field");
  for (const a of m.aggregates || []) if (typeof a === "string") add(a.replace(/^[a-z]+!/i, ""), "summary");
  for (const cf of m.crossFilters || []) {
    for (const c of cf?.criteria || []) add(c?.column, "cross filter", { cross: cf });
  }
  return out;
}

/** The object a cross filter looks at: `relatedEntity` itself, or the child object its relationship name points to
 *  (`Opportunities` on Account -> Opportunity), from `childObjectOf(primaryObject, relationshipName)`. */
function crossObject(cf, tokens, childObjectOf) {
  const rel = String(cf?.relatedEntity ?? "").trim();
  if (!rel) return { object: "", sure: false };
  const primary = String(tokens.get(cf.primaryEntityField) || tokens.get(lc(cf.primaryEntityField)) || "").split(".")[0];
  const child = primary && childObjectOf ? childObjectOf(primary, rel) : null;
  if (child) return { object: child, sure: true };
  return { object: rel, sure: false };
}

/** The finds in one report describe. Returns {how, why, unmapped: [token]} (how/why null when the target is not found).
 *  `childObjectOf(object, relationshipName)` -> child object API name or null (optional; used for cross filters). */
export function matchReport(desc, target, { childObjectOf = null } = {}) {
  const meta = desc?.reportMetadata || {};
  const tokens = tokenMap(desc);
  const uses = [];
  const may = [];
  const mentions = [];
  const unmapped = [];
  const hits = new Set(); // tokens that map to the target, for the formula search
  const actHits = new Set(); // tokens that may be the target through Activity.<field> (issue #316)
  for (const [k, v] of tokens) {
    if (fieldHow(v, target) === "uses") hits.add(k);
    else if (isActivityViewField(v, target)) actHits.add(k);
  }
  for (const t of reportTokens(meta)) {
    let entity = tokens.get(t.token) ?? tokens.get(lc(t.token));
    let crossNote = "";
    if (!entity && t.cross) {
      const { object, sure } = crossObject(t.cross, tokens, childObjectOf);
      if (object && looksLikeApiName(t.token)) {
        if (sure || lc(object) === lc(target.object)) entity = `${object}.${t.token}`;
        else if (lc(singular(object)) === lc(target.object) && lc(t.token) === lc(target.field)) { // "Opportunities" may be Opportunity
          may.push(`cross filter on ${object}: ${t.token} may be ${target.object}.${target.field}`);
          continue;
        } else entity = `${object}.${t.token}`;
      }
      crossNote = object ? ` on ${object}` : "";
    }
    if (!entity) { unmapped.push(t.token); continue; }
    if (isActivityViewField(entity, target)) { may.push(`${t.kind} ${activityWhy(entity, target)}`); continue; }
    let how = fieldHow(entity, target);
    if (how === "may" && /(^|\.)Who\.Name$/i.test(t.token) && !WHO_OBJECTS.includes(lc(target.object))) how = null; // Who is a Contact or a Lead
    if (how === "uses") uses.push(t.kind === "cross filter" ? `cross filter${crossNote}` : t.kind);
    else if (how === "may") may.push(`${t.kind} ${t.token} may be ${target.object}.${target.field} (it can name records of several objects)`);
  }
  const formulas = [
    ["row-level formula", meta.customDetailFormula],
    ["summary formula", meta.customSummaryFormula],
  ];
  for (const [kind, set] of formulas) {
    if (!isObj(set)) continue;
    for (const [key, f] of Object.entries(set)) {
      const text = typeof f?.formula === "string" ? f.formula : "";
      if (!text) continue;
      const named = [...hits].some((h) => new RegExp(`(?<![\\w.])${esc(h)}(?![\\w])`, "i").test(text))
        || new RegExp(`(?<![\\w.])${esc(target.object)}\\.${esc(target.field)}(?![\\w])`, "i").test(text);
      if (named) mentions.push(`${kind} ${f?.label || key}`);
      else {
        const h = [...actHits].find((k) => new RegExp(`(?<![\\w.])${esc(k)}(?![\\w])`, "i").test(text));
        if (h) may.push(`${kind} ${f?.label || key} names ${tokens.get(h)}, which may be ${activityTail(target)}`);
      }
    }
  }
  const parts = [];
  const usesKinds = [...new Set(uses)];
  if (usesKinds.length) parts.push(`as a ${andList(usesKinds)}`);
  if (mentions.length) parts.push(`named in the ${andList([...new Set(mentions)])}`);
  parts.push(...new Set(may));
  const how = usesKinds.length ? "uses" : mentions.length ? "mentions" : may.length ? "may" : null;
  return { how, why: how ? parts.join("; ") : null, unmapped: [...new Set(unmapped)] };
}

// ---------- the data source ----------

export const REPORT_LIST = "SELECT Id, Name, DeveloperName, FolderName, NamespacePrefix FROM Report";
export const REPORT_PRIVATE = "SELECT Id, Name, DeveloperName, FolderName, OwnerId FROM Report USING SCOPE allPrivate";

function demoError(x) {
  const e = new Error(x?.message || "The read failed.");
  if (x?.errorCode) e.errorCode = x.errorCode;
  if (x?.status) e.status = x.status;
  return e;
}

function reportSource(api, demo) {
  if (!api) {
    const d = demo?.reports;
    if (!d || !Array.isArray(d.reports)) return null;
    const row = (r) => ({ Id: r.id, Name: r.name, DeveloperName: r.developerName, FolderName: r.folder ?? null, NamespacePrefix: r.namespace || null });
    const all = [...d.reports, ...(Array.isArray(d.privateReports) ? d.privateReports : [])];
    return {
      list: async () => d.reports.map(row),
      privateList: async () => { if (d.privateError) throw demoError(d.privateError); return (d.privateReports || []).map(row); },
      describe: async (id) => {
        const r = all.find((x) => x.id === id);
        if (!r) throw demoError({ errorCode: "NOT_FOUND", message: "Not in the sample", status: 404 });
        if (r.error) throw demoError(r.error);
        return r.describe;
      },
    };
  }
  return {
    list: async () => (await api.query(REPORT_LIST)).records,
    privateList: async () => (await api.query(REPORT_PRIVATE)).records,
    describe: (id) => api.get(`/services/data/v${api.apiVersion}/analytics/reports/${encodeURIComponent(id)}/describe`),
  };
}

const reportLabel = (row) => String(row?.Name ?? row?.DeveloperName ?? row?.Id ?? "");
const folderWords = (row) => (row?.FolderName ? `report in the folder ${row.FolderName}` : "report");

/** Child object of a relationship, from describes fetched on demand (soft: a failed describe is null). */
function childBook(getDescribe) {
  const book = new Map();
  return {
    async need(objects) {
      for (const o of objects) {
        if (!o || book.has(lc(o))) continue;
        try { book.set(lc(o), (await getDescribe(o)) || null); } catch { book.set(lc(o), null); }
      }
    },
    childObjectOf(object, rel) {
      const d = book.get(lc(object));
      const hit = (d?.childRelationships || []).find((c) => lc(c?.relationshipName) === lc(rel));
      return hit?.childSObject || null;
    },
  };
}

export const REPORTS_NOTE_UNMAPPED = (k, reports) =>
  `${k} ${k === 1 ? "column name" : "column names"} in ${reports} ${reports === 1 ? "report" : "reports"} could not be matched to a field, so ${k === 1 ? "it was" : "they were"} not counted.`;

export async function readReports(api, target, { describe, progress = () => {}, demo = null, stopped = () => false } = {}) {
  const src = reportSource(api, demo);
  if (!src) return { state: "notChecked", reason: "failed", detail: "No report data to read.", raw: "no api and no demo data" };
  progress("Reading the list of reports");
  let rows;
  try { rows = await src.list(); } catch (e) { return errorResult(e, "the list of reports"); }
  const notes = [];
  const unread = [];
  const raws = [];
  let privateFailed = false;
  try {
    const priv = await src.privateList();
    const seen = new Set(rows.map((r) => String(r.Id)));
    const extra = (priv || []).filter((r) => !seen.has(String(r.Id)));
    rows = [...rows, ...extra];
    notes.push(extra.length
      ? `Other users' private reports: ${extra.length} found and checked with the others.`
      : "Other users' private reports: none found (your user can list them).");
  } catch (e) {
    privateFailed = true;
    const why = reasonOf(e) === "noPermission"
      ? "your user does not have the permission “Manage All Private Reports and Dashboards”"
      : "the read failed";
    notes.push(`Other users' private reports could not be listed (${why}), so they were not checked. How many there are is not known.`);
    unread.push({ name: "Other users' private reports (the list could not be read)", reason: reasonOf(e) });
    raws.push(`private reports: ${rawOf(e)}`);
  }

  const total = rows.length;
  const results = new Array(total);
  let done = 0;
  progress(`Reading reports: 0 of ${total}`);
  const left = await poolUntil(rows, async (row, i) => {
    try {
      const d = await src.describe(row.Id);
      if (!d || !isObj(d.reportMetadata)) results[i] = { unread: { name: unreadName(reportLabel(row), `${folderWords(row)}; Salesforce returned no details`), reason: "failed" } };
      else results[i] = { desc: d };
    } catch (e) {
      results[i] = { unread: { name: unreadName(reportLabel(row), folderWords(row)), reason: reasonOf(e) }, raw: rawOf(e) };
    }
    progress(`Reading reports: ${++done} of ${total}`);
  }, stopped);

  // Cross filters may need a describe of the report's main object to know which object a relationship name points to.
  const getDescribe = describeSource(api, describe, demo);
  const book = childBook(getDescribe);
  const needed = new Set();
  for (const r of results) {
    const cfs = r?.desc?.reportMetadata?.crossFilters;
    if (!Array.isArray(cfs) || !cfs.length) continue;
    const tokens = tokenMap(r.desc);
    for (const cf of cfs) { const p = String(tokens.get(cf?.primaryEntityField) || tokens.get(lc(cf?.primaryEntityField)) || "").split(".")[0]; if (p) needed.add(p); }
  }
  await book.need([...needed]);

  const found = [];
  let unmappedCount = 0;
  let unmappedReports = 0;
  for (let i = 0; i < total; i++) {
    const r = results[i];
    if (!r) continue;
    if (r.unread) { unread.push(r.unread); if (r.raw) raws.push(`${reportLabel(rows[i])}: ${r.raw}`); continue; }
    const m = matchReport(r.desc, target, { childObjectOf: (o, rel) => book.childObjectOf(o, rel) });
    if (m.unmapped.length) { unmappedCount += m.unmapped.length; unmappedReports++; }
    if (m.how) found.push({ name: reportLabel(rows[i]), kind: "Report", how: m.how, why: `${m.why}; ${folderWords(rows[i])}` });
  }
  for (const i of left) unread.push({ name: unreadName(reportLabel(rows[i]), folderWords(rows[i])), reason: "stopped" });
  if (left.length) notes.push(`You pressed Stop: ${left.length} of ${total} ${total === 1 ? "report was" : "reports were"} not read.`);
  if (unmappedCount) notes.push(REPORTS_NOTE_UNMAPPED(unmappedCount, unmappedReports));
  const of = total + (privateFailed ? 1 : 0);
  const result = { state: "checked", found, read: of - unread.length, of, unread, notes };
  if (raws.length) result.raw = raws.join("\n");
  return result;
}

export const reportsReader = {
  place: "reports",
  applies: appliesToStandardField,
  read: (api, target, ctx) => readReports(api, target, ctx),
};

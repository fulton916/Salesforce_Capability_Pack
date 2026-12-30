// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The place reader "listViews" for any field, standard or custom (issues #284, #367; read method approved in #275): every list view the user
// can see, one describe each, for its columns, its filters and its sort fields.
//
// Reads (GET and SOQL only, through the `api` the page passes in; every row, no LIMIT, no cap, no sample):
//   1. REST `SELECT Id, Name, DeveloperName, SobjectType, NamespacePrefix FROM ListView` (`api.query` follows nextRecordsUrl).
//   2. The org's object list (`api.describeGlobal()`, GET, cached by the page): a view whose object is not in it is unread with
//      the reason objectNotAvailable and no describe is sent (seen live: 219 of 599 views, on 90 objects, answer 404 otherwise).
//   3. Per view: GET `/services/data/vNN.N/sobjects/{SobjectType}/listviews/{id}/describe`, up to 4 at a time.
// A row with no SobjectType is a list in Setup (sharing lists, "All Users", queues; 33 of 599 in a developer org). Salesforce
// cannot describe it (the UI API answers "fields are null: SobjectType"), so it is unread with the reason "notDescribable" and
// words that say why (so are the views Salesforce answers INVALID_TYPE for). Other users' private list views ("Only I can see this") are not returned by the API at all: a note says so;
// they cannot be counted.
//
// Matching (pure, `matchListView`): `columns[]` that are not hidden (`fieldNameOrPath`: "StageName", "Owner.Alias",
// "Account.Industry" on a Contact view) are "column"; every leaf `{field, operator, values}` of `whereCondition` (walked
// through nested `{conditions, conjunction}`) is "filter"; every `orderBy[].fieldNameOrPath` is "sort", except a bare "Id":
// Salesforce adds that one to the sort of every list view (seen live in 3 developer orgs). A path is resolved from the view's object: a plain name is a field
// of that object; `Rel.Field` follows the relationship through the object's describe (the field whose `relationshipName` is
// Rel, its `referenceTo`). One referenceTo equal to the target's object: "uses"; a polymorphic relationship with the target's
// object among several: "may". A lookup is also used by a path that goes through its relationship name (issue #367): Account.Name
// on an Opportunity view uses AccountId, Partner__r.Name uses Partner__c. A path whose relationship cannot be followed (no describe, or no such relationship) is not a
// match; how many there were is said in a note.
//
// Stop: `stopped()` is checked before each describe; once it is true no new describe starts, and every view not read is
// unread with the reason "stopped".
//
// In ?demo=1 `api` is null and the synthetic data under "readers.listViews" in samples/flow_usage.json goes through the SAME
// matching (describes from "readers.describes").

import { reasonOf, rawOf, errorResult, appliesToField, unreadName, describeSource } from "./flow-usage-formula-read.js";
import { mayBeLookup, relationshipOf } from "./flow-usage-formula-match.js";
import { poolUntil, andList } from "./flow-usage-reports-read.js";

const lc = (s) => String(s ?? "").trim().toLowerCase();

export const LIST_VIEWS_PRIVATE_NOTE = "Other users' private list views (“Only I can see this”) cannot be read through the API, so they were not checked and cannot be counted.";

/** Every path a list view uses, with its kind: [{path, kind}]. Hidden columns are left out. */
export function listViewPaths(desc) {
  const out = [];
  for (const c of Array.isArray(desc?.columns) ? desc.columns : []) {
    if (c && c.hidden !== true && typeof c.fieldNameOrPath === "string" && c.fieldNameOrPath) out.push({ path: c.fieldNameOrPath, kind: "column" });
  }
  const walk = (w, depth = 0) => {
    if (!w || typeof w !== "object" || depth > 50) return;
    if (typeof w.field === "string" && w.field) out.push({ path: w.field, kind: "filter" });
    for (const c of Array.isArray(w.conditions) ? w.conditions : []) walk(c, depth + 1);
  };
  walk(desc?.whereCondition);
  for (const o of Array.isArray(desc?.orderBy) ? desc.orderBy : []) {
    if (typeof o?.fieldNameOrPath === "string" && o.fieldNameOrPath && lc(o.fieldNameOrPath) !== "id") out.push({ path: o.fieldNameOrPath, kind: "sort" }); // Salesforce adds "Id" itself
  }
  return out;
}

/** Resolve a path ("Account.Industry") from `object` against the target. `describeOf(object)` -> describe or null (sync).
 *  Returns {how: "uses" | "may"} or {unresolved: true} or null (not the target). */
export function resolvePath(path, object, target, describeOf) {
  const parts = String(path ?? "").split(".").map((p) => p.trim()).filter(Boolean);
  if (!parts.length) return null;
  const named = lc(parts[parts.length - 1]) === lc(target.field) ? resolveSteps(parts.slice(0, -1), object, target, describeOf) : null;
  if (named?.how === "uses") return named;
  // through the target, when it is a lookup: a part before the last one is its relationship name
  const rel = parts.length > 1 && mayBeLookup(target.field) ? lc(relationshipOf(describeOf(target.object), target.field)) : "";
  const through = rel ? parts.slice(0, -1).flatMap((p, i) => (lc(p) === rel ? [resolveSteps(parts.slice(0, i), object, target, describeOf)] : [])).filter(Boolean) : [];
  const all = [named, ...through].filter(Boolean);
  return all.find((r) => r.how === "uses") || all.find((r) => r.how) || all[0] || null;
}

/** Follow relationship names from `object`: does the last one end on the target's object? Same answers as resolvePath. */
function resolveSteps(parts, object, target, describeOf) {
  let objs = [object];
  for (let i = 0; i < parts.length; i++) {
    if (objs.length !== 1) return { unresolved: true }; // a polymorphic hop in the middle cannot be followed
    const d = describeOf(objs[0]);
    if (!d || !Array.isArray(d.fields)) return { unresolved: true };
    const f = d.fields.find((x) => lc(x?.relationshipName) === lc(parts[i]));
    const refs = Array.isArray(f?.referenceTo) ? f.referenceTo.filter(Boolean) : [];
    if (!refs.length) return { unresolved: true };
    objs = refs;
  }
  if (!objs.some((o) => lc(o) === lc(target.object))) return null;
  return { how: objs.length === 1 ? "uses" : "may" };
}

/** The objects whose describes a list view's paths need, given the describes already known (`describeOf`). For a target that can be
 *  a lookup that is also the target's own object (its relationship name). */
export function neededObjects(paths, object, describeOf, target = null) {
  const need = new Set();
  if (target && mayBeLookup(target.field) && describeOf(target.object) === undefined && paths.some(({ path }) => String(path).includes("."))) need.add(target.object);
  for (const { path } of paths) {
    const parts = String(path).split(".");
    if (parts.length < 2) continue;
    let objs = [object];
    for (let i = 0; i < parts.length - 1 && objs.length === 1; i++) {
      const d = describeOf(objs[0]);
      if (d === undefined) { need.add(objs[0]); break; }
      const f = d?.fields?.find((x) => lc(x?.relationshipName) === lc(parts[i]));
      objs = Array.isArray(f?.referenceTo) ? f.referenceTo : [];
    }
  }
  return [...need];
}

/** The finds in one list view describe. Returns {how, why, unresolved: k}; how/why null when the target is not found. */
export function matchListView(desc, object, target, describeOf) {
  const uses = [];
  const may = [];
  let unresolved = 0;
  for (const { path, kind } of listViewPaths(desc)) {
    const r = resolvePath(path, object, target, describeOf);
    if (!r) continue;
    if (r.unresolved) { unresolved++; continue; }
    const plain = !path.includes(".");
    if (r.how === "uses") uses.push(plain ? kind : `${kind} (${path})`);
    else may.push(`${kind} ${path} may be ${target.object}.${target.field} (it can point to several objects)`);
  }
  const u = [...new Set(uses)];
  const how = u.length ? "uses" : may.length ? "may" : null;
  const parts = [];
  if (u.length) parts.push(`as a ${andList(u)}`);
  parts.push(...new Set(may));
  return { how, why: how ? parts.join("; ") : null, unresolved };
}

// ---------- the data source ----------

export const LIST_VIEW_LIST = "SELECT Id, Name, DeveloperName, SobjectType, NamespacePrefix FROM ListView";

function demoError(x) {
  const e = new Error(x?.message || "The read failed.");
  if (x?.errorCode) e.errorCode = x.errorCode;
  if (x?.status) e.status = x.status;
  return e;
}

function viewSource(api, demo) {
  if (!api) {
    const d = demo?.listViews;
    if (!d || !Array.isArray(d.views)) return null;
    return {
      list: async () => d.views.map((v) => ({ Id: v.id, Name: v.name, DeveloperName: v.developerName, SobjectType: v.object ?? null, NamespacePrefix: v.namespace || null })),
      objects: async () => (Array.isArray(d.objects) ? d.objects : null),
      describe: async (object, id) => {
        const v = d.views.find((x) => x.id === id);
        if (!v) throw demoError({ errorCode: "NOT_FOUND", message: "Not in the sample", status: 404 });
        if (v.error) throw demoError(v.error);
        return v.describe;
      },
    };
  }
  return {
    list: async () => (await api.query(LIST_VIEW_LIST)).records,
    objects: async () => (typeof api.describeGlobal === "function" ? ((await api.describeGlobal())?.sobjects || []).map((o) => o?.name).filter(Boolean) : null),
    describe: (object, id) => api.get(`/services/data/v${api.apiVersion}/sobjects/${encodeURIComponent(object)}/listviews/${encodeURIComponent(id)}/describe`),
  };
}

const viewLabel = (row) => String(row?.Name ?? row?.DeveloperName ?? row?.Id ?? "");

export async function readListViews(api, target, { describe, progress = () => {}, demo = null, stopped = () => false } = {}) {
  const src = viewSource(api, demo);
  if (!src) return { state: "notChecked", reason: "failed", detail: "No list view data to read.", raw: "no api and no demo data" };
  progress("Reading the list of list views");
  let rows;
  try { rows = await src.list(); } catch (e) { return errorResult(e, "the list of list views"); }
  // The objects the user can see (the org's object list, one GET the page has usually made already). A view of an object not in
  // it cannot be described (seen live: 219 of 599 views, on 90 objects of features that are off or not licensed, answer 404),
  // so it is unread with words that say why and no request is sent. When the list cannot be read, every view is asked.
  let visible = null;
  try { const o = await src.objects(); if (Array.isArray(o)) visible = new Set(o.map(lc)); } catch { visible = null; }
  const getDescribe = describeSource(api, describe, demo);
  const describes = new Map(); // lower case object -> describe or null
  const describeOf = (o) => describes.get(lc(o));
  const pending = new Map(); // lower case object -> promise, so two views never ask for the same describe at once
  const fill = async (objects) => {
    for (const o of objects) {
      if (describes.has(lc(o))) continue;
      if (!pending.has(lc(o))) {
        pending.set(lc(o), (async () => {
          try { describes.set(lc(o), (await getDescribe(o)) || null); } catch { describes.set(lc(o), null); }
        })());
      }
      await pending.get(lc(o));
    }
  };

  const total = rows.length;
  const results = new Array(total);
  let done = 0;
  progress(`Reading list views: 0 of ${total}`);
  const left = await poolUntil(rows, async (row, i) => {
    const object = String(row.SobjectType ?? "").trim();
    if (!object) {
      results[i] = { unread: { name: unreadName(viewLabel(row), `${row.DeveloperName || "list"}: a list in Setup with no object, which Salesforce cannot describe`), reason: "notDescribable" } };
    } else if (visible && !visible.has(lc(object))) {
      results[i] = { unread: { name: unreadName(viewLabel(row), `list view of ${object}; this object is not available to your user (it is not in the org's object list), so Salesforce cannot describe it`), reason: "objectNotAvailable" } };
    } else {
      try {
        const d = await src.describe(object, row.Id);
        if (!d || typeof d !== "object") results[i] = { unread: { name: unreadName(viewLabel(row), `list view of ${object}; Salesforce returned no details`), reason: "failed" } };
        else {
          const paths = listViewPaths(d);
          for (let round = 0; round < 6; round++) {
            const need = neededObjects(paths, object, describeOf, target);
            if (!need.length) break;
            await fill(need);
          }
          results[i] = { object, match: matchListView(d, object, target, describeOf) };
        }
      } catch (e) {
        // Seen live: Salesforce does not describe list views of some objects (Profile, PermissionSet, FlowDefinitionView, ContentDocument
        // ...: INVALID_TYPE "not supported in describeSoqlListViews"); say so in words.
        const unsupported = /INVALID_TYPE/i.test(String(e?.errorCode || "")) || /not supported in describeSoqlListViews/i.test(rawOf(e));
        results[i] = { unread: { name: unreadName(viewLabel(row), unsupported ? `list view of ${object}; Salesforce cannot describe list views of this object` : `list view of ${object}`), reason: unsupported ? "notDescribable" : reasonOf(e) }, raw: rawOf(e) };
      }
    }
    progress(`Reading list views: ${++done} of ${total}`);
  }, stopped);

  const found = [];
  const unread = [];
  const raws = [];
  let unresolved = 0;
  let unresolvedViews = 0;
  for (let i = 0; i < total; i++) {
    const r = results[i];
    if (!r) continue;
    if (r.unread) { unread.push(r.unread); if (r.raw) raws.push(`${viewLabel(rows[i])}: ${r.raw}`); continue; }
    if (r.match.unresolved) { unresolved += r.match.unresolved; unresolvedViews++; }
    if (r.match.how) found.push({ id: rows[i].Id, name: viewLabel(rows[i]), objectLabel: describeOf(r.object)?.label || r.object, kind: "List view", how: r.match.how, why: r.match.why });
  }
  for (const i of left) {
    const object = String(rows[i].SobjectType ?? "").trim();
    unread.push({ name: unreadName(viewLabel(rows[i]), object ? `list view of ${object}` : "a list in Setup"), reason: "stopped" });
  }
  // Labels of the objects of found views (soft: the API name stays).
  await fill([...new Set(found.map((f) => f.objectLabel))].filter((o) => !describes.has(lc(o))));
  for (const f of found) f.objectLabel = describeOf(f.objectLabel)?.label || f.objectLabel;

  const notes = [LIST_VIEWS_PRIVATE_NOTE];
  if (left.length) notes.push(`You pressed Stop: ${left.length} of ${total} list ${left.length === 1 ? "view was" : "views were"} not read.`);
  if (unresolved) notes.push(`${unresolved} ${unresolved === 1 ? "column, filter or sort field" : "columns, filters or sort fields"} in ${unresolvedViews} list ${unresolvedViews === 1 ? "view" : "views"} could not be followed to a field (the object's field list could not be read, or the path has a relationship that points to several objects), so ${unresolved === 1 ? "it was" : "they were"} not counted.`);
  const result = { state: "checked", found, read: total - unread.length, of: total, unread, notes };
  if (raws.length) result.raw = raws.join("\n");
  return result;
}

export const listViewsReader = {
  place: "listViews",
  applies: appliesToField,
  read: (api, target, ctx) => readListViews(api, target, ctx),
};

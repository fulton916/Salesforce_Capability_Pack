// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Two more place readers for a STANDARD field (issue #282): "lightningPages" and "quickActions". Salesforce's dependency list
// does not cover standard fields, so these read the metadata of every Lightning page and every quick action.
//
// Lightning pages: `SELECT Id, DeveloperName, MasterLabel, Type, EntityDefinitionId FROM FlexiPage`, then one
// `SELECT Id, Metadata FROM FlexiPage WHERE Id = ...` per page. The whole Metadata tree is walked (regions nest through facets):
// - `fieldInstance.fieldItem` ("Record.Status") on a page of the target's object: a Dynamic Forms field, "uses" (shows it).
// - `visibilityRule` on a component or a field (criteria `leftValue` / `rightValue` such as "{!Record.Industry}"): "uses".
//   A path through a lookup ("{!Record.Account.Industry}" on a Contact page) is followed with the object's describe; one that
//   cannot be followed, or that points at several kinds of object, is "may".
// - any other text on the page that holds `{!Record.Industry}` or `Record.Industry` (component properties): "mentions".
// - a Dynamic Related List (`lst:dynamicRelatedList`): its columns (`relatedListFieldAliases`) and its sort (`sortFieldAlias`) are the
//   same tokens as related list columns on a page layout ("NAME", "Contact.NAME", "Rating__c"), on the child relationship
//   `relatedListApiName` of the object in `parentFieldApiName` ("Widget__c.Id"; another field there is a lookup of that object, and
//   the list then hangs under the record it points to). They are matched with columnVerdict (flow-usage-layouts-read.js), so a match
//   is "may", and tokens that could not be mapped to a field are counted per page in a note (#367). A compound column (Contact.NAME,
//   an address) is also "may" for each of its parts (FirstName, LastName, ...).
// - `{!$User.Department}` style references to the User, Organization, Profile, UserRole objects count the same way.
// Every page is read, not only record pages: a record page is the only one that has a record, so `Record.` is followed only on
// record pages (Type RecordPage), but a visibility rule on any page can use `$User` fields, so the other pages are read too
// (home, app, utility bar and the rest). The count "X of Y" is over all Lightning pages. Whether a page is activated is not read.
// The page's object is the FlexiPage row's EntityDefinitionId (a name, or a 01I Id resolved with EntityDefinition), else the
// Metadata's `sobjectType`.
//
// Quick actions: `SELECT Id, DeveloperName, MasterLabel, SobjectType, Type FROM QuickActionDefinition`, then one Metadata read
// each. The action's object is Metadata `targetObject` (the new record's object for a Create action, and the only object of a
// global action), else SobjectType. A field in `quickActionLayout...quickActionLayoutItems[].field` is "uses" (shows it on the
// action's form); `fieldOverrides[].field` is "uses" (sets it: predefined value); a `fieldOverrides[].formula` that names the
// field is "mentions"; `targetParentField` (the lookup that ties a new record to its parent) is "uses". Actions with no form
// (a Lightning component or a flow action) are read and simply have nothing to find.
//
// Read-only: Tooling SOQL through the `api` the page passes in. In ?demo=1 `api` is null and the synthetic data under "readers"
// in samples/flow_usage.json goes through the SAME matching.

import { matchFormula, matchFieldRef } from "./flow-usage-formula-match.js";
import { pool, reasonOf, rawOf, errorResult, describeBook, resolveWithBook, describeSource, appliesToStandardField, whyWith, unreadName, nameWithApi } from "./flow-usage-formula-read.js";
import { toolingQuery, toolingMetadata, objectsById, entityRows, combine, matchListedField, fillObjectLabels, same, id15, isCustomObjectId, columnVerdict, countUnmapped, unmappedNote } from "./flow-usage-layouts-read.js";

// ---------- Lightning pages ----------

/** A merge field path: Record.Industry, Record.Account.Industry, $User.Department (not part of a longer name). */
const REF = /(?<![\w.$])(?:\$[A-Za-z]+|Record)(?:\.[A-Za-z_]\w*)+/g;
const refsIn = (text) => (typeof text === "string" ? text.match(REF) || [] : []);

/** Every field reference in a page's Metadata: [{ref, source: "field" | "rule" | "text"}]. Pure. Walks the whole tree. */
export function collectPageRefs(meta) {
  const out = [];
  const stringsOf = (v, push) => {
    if (typeof v === "string") push(v);
    else if (Array.isArray(v)) v.forEach((x) => stringsOf(x, push));
    else if (v && typeof v === "object") Object.values(v).forEach((x) => stringsOf(x, push));
  };
  const visit = (node) => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== "object") return;
    for (const [k, v] of Object.entries(node)) {
      if (k === "visibilityRule" && v && typeof v === "object") { stringsOf(v, (s) => refsIn(s).forEach((ref) => out.push({ ref, source: "rule" }))); continue; }
      if (k === "fieldItem" && typeof v === "string") { out.push({ ref: v.replace(/^\{!\s*|\s*\}$/g, ""), source: "field" }); continue; }
      if (typeof v === "string") refsIn(v).forEach((ref) => out.push({ ref, source: "text" }));
      else visit(v);
    }
  };
  visit(meta);
  return out;
}

/** The finds on one page (async: a path may need an object's describe). `pageObject` is null when it is not known;
 *  `isRecordPage` = Record. paths are followed (they mean the page's object). Returns one combined find or null. */
export async function matchPage(meta, { pageObject, isRecordPage }, target, book) {
  const roots = isRecordPage ? { Record: { object: pageObject || null, shown: "" } } : {};
  const finds = [];
  for (const r of collectPageRefs(meta)) {
    const f = await resolveWithBook(book, (lookup) => matchFieldRef(r.ref, { roots, target, lookup }));
    if (!f) continue;
    const direct = f.how === "uses" && r.ref.split(".").length === 2;
    if (r.source === "field") finds.push({ how: f.how, why: f.how === "may" ? f.why : direct ? "shows it (Dynamic Forms)" : `shows it (Dynamic Forms; ${f.why})` });
    else if (r.source === "rule") finds.push({ how: f.how, why: `visibility rule; ${f.why}` });
    else finds.push({ how: f.how === "uses" ? "mentions" : f.how, why: `text mentions ${f.why}` });
  }
  return combine(finds);
}

const DYNAMIC_LIST = "lst:dynamicRelatedList";

/** The Dynamic Related Lists of a page: [{parentObject, parentField, list, tokens: [{token, sort}]}]. Pure. Walks the whole tree. */
export function dynamicLists(meta) {
  const out = [];
  const visit = (node) => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== "object") return;
    if (same(node.componentName, DYNAMIC_LIST)) {
      const props = new Map((Array.isArray(node.componentInstanceProperties) ? node.componentInstanceProperties : []).map((p) => [p?.name, p]));
      const value = (name) => { const v = props.get(name)?.value; return typeof v === "string" ? v.trim() : ""; };
      const items = props.get("relatedListFieldAliases")?.valueList?.valueListItems;
      const columns = (Array.isArray(items) ? items : []).map((i) => i?.value).filter((v) => typeof v === "string" && v.trim());
      const [parentObject = "", parentField = ""] = value("parentFieldApiName").split(".");
      const sort = value("sortFieldAlias");
      out.push({ parentObject, parentField, list: value("relatedListApiName"), tokens: [...columns.map((token) => ({ token, sort: false })), ...(sort ? [{ token: sort, sort: true }] : [])] });
    }
    Object.values(node).forEach(visit);
  };
  visit(meta);
  return out;
}

/** The Dynamic Related Lists of one page against the target: {found: [{how, why}], unmapped: [{token, list}] (each once)}. */
export async function matchDynamicLists(meta, pageObject, target, book) {
  const found = [];
  const unmapped = new Map();
  for (const dl of dynamicLists(meta)) {
    let parent = dl.parentObject || pageObject || "";
    if (dl.parentField && !same(dl.parentField, "Id")) {
      await book.fill([parent]);
      const refs = (book.lookup(parent)?.fields || []).find((f) => same(f?.name, dl.parentField))?.referenceTo || [];
      parent = refs.length === 1 ? refs[0] : ""; // no single object: its columns are counted as not mapped
    }
    for (const { token, sort } of dl.tokens) {
      const { verdict, compound } = await resolveWithBook(book, (lookup) => {
        const v = columnVerdict(token, dl.list, parent, target, lookup, { capsByRelationship: true, compounds: true });
        return { found: v, missing: new Set(v.missing.filter(Boolean)) };
      });
      const may = compound ? `${target.object}.${compound}, which includes ${target.field}` : `${target.object}.${target.field}`;
      if (verdict === "match") found.push({ how: "may", why: `related list ${dl.list || "(unnamed)"}: ${sort ? "sort" : "column"} ${token} may be ${may}` });
      else if (verdict === "unmapped") unmapped.set(`${token}\u0000${dl.list}`, { token, list: dl.list });
    }
  }
  return { found, unmapped: [...unmapped.values()] };
}

const FP_LIST = "SELECT Id, DeveloperName, MasterLabel, Type, EntityDefinitionId FROM FlexiPage";

function pageSource(api, demo) {
  if (!api) {
    const d = demo?.lightningPages;
    if (!d || !Array.isArray(d.pages)) return null;
    return {
      list: async () => d.pages.map((p) => ({ Id: p.id, DeveloperName: p.developerName, MasterLabel: p.label, Type: p.type, EntityDefinitionId: p.entity ?? null })),
      meta: async (id) => {
        const p = d.pages.find((x) => x.id === id);
        if (!p) return null;
        if (p.error) throw new Error(p.error);
        return p.unreadable ? null : p.metadata;
      },
      objects: async (ids) => (d.objects || []).filter((o) => ids.includes(id15(o.id))).map((o) => ({ DurableId: o.id, QualifiedApiName: o.name, Label: o.label })),
    };
  }
  return {
    list: async () => (await toolingQuery(api)(FP_LIST)).records,
    meta: (id) => toolingMetadata(api, "FlexiPage", id),
    objects: entityRows(api),
  };
}

export async function readLightningPages(api, target, { describe, progress = () => {}, demo = null } = {}) {
  const src = pageSource(api, demo);
  if (!src) return { state: "notChecked", reason: "failed", detail: "No Lightning page data to read.", raw: "no api and no demo data" };
  let rows;
  try { rows = await src.list(); } catch (e) { return errorResult(e, "the list of Lightning pages"); }
  const objects = await objectsById(src.objects, rows.map((r) => r.EntityDefinitionId));
  const getDescribe = describeSource(api, describe, demo);
  const book = describeBook((o) => getDescribe(o));
  const total = rows.length;
  const results = new Array(total);
  let done = 0;
  progress(`Reading Lightning pages: 0 of ${total}`);
  await pool(rows, async (row, i) => {
    const name = nameWithApi(row.MasterLabel, row.DeveloperName);
    try {
      const meta = await src.meta(row.Id);
      if (meta == null) results[i] = { unread: { name: unreadName(name, "Lightning page; Salesforce returned no details"), reason: "noPermission" } };
      else {
        const e = String(row.EntityDefinitionId ?? "");
        const pageObject = (isCustomObjectId(e) ? objects.get(id15(e))?.name : e) || (typeof meta.sobjectType === "string" && !isCustomObjectId(meta.sobjectType) ? meta.sobjectType : "") || null;
        const lists = await matchDynamicLists(meta, pageObject, target, book);
        const m = combine([await matchPage(meta, { pageObject, isRecordPage: row.Type === "RecordPage" }, target, book), ...lists.found]);
        results[i] = { unmapped: lists.unmapped };
        if (m) results[i].found = { name, objectLabel: pageObject || "", kind: "Lightning page", how: m.how, why: whyWith("Lightning page", m.why) };
      }
    } catch (e) {
      results[i] = { unread: { name: unreadName(name, "Lightning page"), reason: reasonOf(e), raw: rawOf(e) } };
    }
    progress(`Reading Lightning pages: ${++done} of ${total}`);
  });
  const found = results.flatMap((r) => (r.found ? [r.found] : []));
  await fillObjectLabels(found.filter((f) => f.objectLabel), api, describe, demo);
  const unread = results.flatMap((r) => (r.unread ? [{ name: r.unread.name, reason: r.unread.reason }] : []));
  const result = { state: "checked", found, read: total - unread.length, of: total, unread };
  const note = unmappedNote(countUnmapped(results.map((r) => r.unmapped)), "page");
  if (note) result.notes = [note];
  return result;
}

// ---------- quick actions ----------

const QA_LIST = "SELECT Id, DeveloperName, MasterLabel, SobjectType, Type FROM QuickActionDefinition";

function actionSource(api, demo) {
  if (!api) {
    const d = demo?.quickActions;
    if (!d || !Array.isArray(d.actions)) return null;
    return {
      list: async () => d.actions.map((a) => ({ Id: a.id, DeveloperName: a.developerName, MasterLabel: a.label, SobjectType: a.object, Type: a.type })),
      meta: async (id) => {
        const a = d.actions.find((x) => x.id === id);
        if (!a) return null;
        if (a.error) throw new Error(a.error);
        return a.unreadable ? null : a.metadata;
      },
      objects: async (ids) => (d.objects || []).filter((o) => ids.includes(id15(o.id))).map((o) => ({ DurableId: o.id, QualifiedApiName: o.name, Label: o.label })),
    };
  }
  return {
    list: async () => (await toolingQuery(api)(QA_LIST)).records,
    meta: (id) => toolingMetadata(api, "QuickActionDefinition", id),
    objects: entityRows(api),
  };
}

/** The finds on one quick action. `object` = the action's object (where its form fields live). Async: a formula may need a describe. */
export async function matchQuickAction(meta, object, target, book) {
  if (!object) return null;
  const onTarget = same(object, target.object);
  const finds = [];
  if (onTarget) {
    for (const col of meta?.quickActionLayout?.quickActionLayoutColumns || []) {
      for (const it of col?.quickActionLayoutItems || []) {
        const m = it?.field ? matchListedField(it.field, target, " on the action's form") : null;
        if (m) finds.push(m);
      }
    }
    if (same(meta?.targetParentField, target.field)) finds.push({ how: "uses", why: "links the new record to its parent" });
  }
  for (const o of meta?.fieldOverrides || []) {
    if (onTarget && same(o?.field, target.field)) finds.push({ how: "uses", why: "sets it: predefined value" });
    // a formula can reach the target object from another one (Account.Industry on a Contact action)
    if (typeof o?.formula === "string" && o.formula.trim()) {
      const f = await resolveWithBook(book, (lookup) => matchFormula(o.formula, { home: object, target, lookup }));
      if (f) finds.push({ how: f.how, why: `a predefined value formula (for ${o.field || "a field"}) mentions ${f.why.replace(/^mentions /, "")}` });
    }
  }
  return combine(finds);
}

export async function readQuickActions(api, target, { describe, progress = () => {}, demo = null } = {}) {
  const src = actionSource(api, demo);
  if (!src) return { state: "notChecked", reason: "failed", detail: "No quick action data to read.", raw: "no api and no demo data" };
  let rows;
  try { rows = await src.list(); } catch (e) { return errorResult(e, "the list of quick actions"); }
  const objects = await objectsById(src.objects, rows.map((r) => r.SobjectType));
  const getDescribe = describeSource(api, describe, demo);
  const book = describeBook((o) => getDescribe(o));
  const total = rows.length;
  const results = new Array(total);
  let done = 0;
  progress(`Reading quick actions: 0 of ${total}`);
  await pool(rows, async (row, i) => {
    const owner = isCustomObjectId(row.SobjectType) ? objects.get(id15(row.SobjectType))?.name || String(row.SobjectType) : String(row.SobjectType ?? "");
    const api_ = owner && owner !== "Global" ? `${owner}.${row.DeveloperName}` : String(row.DeveloperName ?? row.Id);
    const name = nameWithApi(row.MasterLabel, api_);
    try {
      const meta = await src.meta(row.Id);
      if (meta == null) results[i] = { unread: { name: unreadName(name, "quick action; Salesforce returned no details"), reason: "noPermission" } };
      else {
        const t = typeof meta.targetObject === "string" && meta.targetObject ? meta.targetObject : owner === "Global" ? "" : owner;
        const m = await matchQuickAction(meta, t, target, book);
        results[i] = m ? { found: { name, objectLabel: t, kind: "Quick action", how: m.how, why: whyWith("quick action", m.why) } } : {};
      }
    } catch (e) {
      results[i] = { unread: { name: unreadName(name, "quick action"), reason: reasonOf(e), raw: rawOf(e) } };
    }
    progress(`Reading quick actions: ${++done} of ${total}`);
  });
  const found = results.flatMap((r) => (r.found ? [r.found] : []));
  await fillObjectLabels(found, api, describe, demo);
  const unread = results.flatMap((r) => (r.unread ? [{ name: r.unread.name, reason: r.unread.reason }] : []));
  return { state: "checked", found, read: total - unread.length, of: total, unread };
}

export const lightningPagesReader = {
  place: "lightningPages",
  applies: appliesToStandardField,
  read: (api, target, ctx) => readLightningPages(api, target, ctx),
};

export const quickActionsReader = {
  place: "quickActions",
  applies: appliesToStandardField,
  read: (api, target, ctx) => readQuickActions(api, target, ctx),
};

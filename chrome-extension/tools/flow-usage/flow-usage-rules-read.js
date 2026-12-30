// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Two more place readers (issue #281): "lookupFilters" for a STANDARD field and "workflowRules" (workflow rules and field updates)
// for any field, standard or custom (#367). Salesforce's dependency list does not cover standard fields, and it does not cover
// workflow for custom ones, so these read every lookup filter, every workflow rule and every workflow field update, and look for
// the field.
//
// - Lookup filter: its filter items name fields as structured data ("Account.Industry" on the lookup's target object,
//   "$Source.Field" on the object that holds the lookup, "$User.X" ...), so a match is "uses". A path that cannot be followed is "may".
// - Workflow rule: criteria items and the date field of a time trigger are structured ("uses"); a rule formula is text
//   ("mentions"). Inactive rules say so.
// - Workflow field update: the field it sets ("uses", why "sets Priority"); a formula it computes is text ("mentions"). A custom
//   field's FieldDefinitionId holds Ids ("Case.00N...", "01I....00N..."): the field's name then comes from Metadata.field.
//
// Read-only: SOQL through the `api` the page passes in, always the Tooling API. In ?demo=1 `api` is null and the synthetic
// data under "readers" in samples/flow_usage.json goes through the SAME matching (matching rules: flow-usage-formula-match.js).

import { soqlString } from "../../shared/sfconn.js";
import { matchFormula, matchFieldRef, customFieldApiName } from "./flow-usage-formula-match.js";
import { pool, reasonOf, rawOf, errorResult, describeBook, resolveWithBook, describeSource, appliesToStandardField, appliesToField, whyWith, unreadName, nameWithApi } from "./flow-usage-formula-read.js";

const lc = (s) => String(s ?? "").toLowerCase();
const same = (a, b) => lc(a).trim() === lc(b).trim() && lc(a).trim() !== "";
const id15 = (s) => String(s ?? "").slice(0, 15);
const isCustomObjectId = (s) => /^01I[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(String(s ?? ""));
const chunks = (list, n = 200) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));
const RANK = { uses: 0, mentions: 1, may: 2 };
/** The strongest of several finds: a sure use, then a text mention, then a may. */
const best = (finds) => finds.filter(Boolean).sort((a, b) => RANK[a.how] - RANK[b.how])[0] || null;

/** A Tooling query. The only way these readers ask Salesforce anything. */
const toolingQuery = (api) => (soql) => api.query(soql, { tooling: true });

/** Resolve object Ids (01I...) to {name, label}, soft: a failure leaves them out. Returns a Map of the first 15 characters. */
async function objectsById(src, ids) {
  const out = new Map();
  const todo = [...new Set(ids.filter(isCustomObjectId).map(id15))];
  for (const part of chunks(todo)) {
    try { for (const r of await src.objects(part)) out.set(id15(r.DurableId), { name: r.QualifiedApiName, label: r.Label || r.QualifiedApiName }); } catch { /* soft */ }
  }
  return out;
}

// ---------- lookup filters ----------

const LF_LIST = "SELECT Id, DeveloperName, SourceFieldDefinitionId, TargetEntityDefinitionId, Active FROM LookupFilter";

function lfSource(api, demo) {
  if (!api) {
    const d = demo?.lookupFilters;
    if (!d || !Array.isArray(d.filters)) return null;
    return {
      list: async () => d.filters.map((f) => ({ Id: f.id, DeveloperName: f.developerName, SourceFieldDefinitionId: f.source, TargetEntityDefinitionId: f.target, Active: f.active !== false })),
      metadata: async (id) => { const f = d.filters.find((x) => x.id === id); return f && !f.unreadable ? f.metadata : null; },
      fields: async (ids) => (d.customFields || []).filter((c) => ids.includes(id15(c.id))).map((c) => ({ Id: c.id, DeveloperName: c.developerName, NamespacePrefix: c.namespace || null, EntityDefinition: { QualifiedApiName: c.object, Label: c.objectLabel || c.object } })),
      objects: async (ids) => (d.objects || []).filter((o) => ids.includes(id15(o.id))).map((o) => ({ DurableId: o.id, QualifiedApiName: o.name, Label: o.label })),
    };
  }
  const tq = toolingQuery(api);
  return {
    list: async () => (await tq(LF_LIST)).records,
    metadata: async (id) => {
      const { records } = await tq(`SELECT Id, Metadata FROM LookupFilter WHERE Id = ${soqlString(id)}`);
      const m = records[0]?.Metadata;
      return m && typeof m === "object" ? m : null;
    },
    fields: async (ids) => (await tq(`SELECT Id, DeveloperName, NamespacePrefix, EntityDefinition.QualifiedApiName, EntityDefinition.Label FROM CustomField WHERE Id IN (${ids.map(soqlString).join(", ")})`)).records,
    objects: async (ids) => (await tq(`SELECT DurableId, QualifiedApiName, Label FROM EntityDefinition WHERE DurableId IN (${ids.map(soqlString).join(", ")})`)).records,
  };
}

/** Place a lookup filter: which object holds the lookup field, the field's API name, and the target object. Anything that
 *  cannot be resolved stays null (the name then falls back to the raw text). */
function placeFilter(row, fieldRows, objects) {
  const [left = "", right = ""] = String(row.SourceFieldDefinitionId ?? "").split(".");
  let sourceObject = null;
  let sourceObjectLabel = null;
  let fieldApi = null;
  if (/^00N/.test(right)) {
    const f = fieldRows.get(id15(right));
    if (f) {
      fieldApi = customFieldApiName(f);
      sourceObject = f.EntityDefinition?.QualifiedApiName || null;
      sourceObjectLabel = f.EntityDefinition?.Label || null;
    }
  } else if (right) fieldApi = right;
  if (!sourceObject && left && !isCustomObjectId(left)) sourceObject = left;
  if (!sourceObject && isCustomObjectId(left) && objects.get(id15(left))) {
    sourceObject = objects.get(id15(left)).name;
    sourceObjectLabel = objects.get(id15(left)).label;
  }
  const t = String(row.TargetEntityDefinitionId ?? "");
  const targetObject = isCustomObjectId(t) ? objects.get(id15(t))?.name || null : t || null;
  return { sourceObject, sourceObjectLabel, fieldApi, targetObject };
}

/** What a found item says about itself, in plain words. `direct` = the field sits right on the named object. */
function whyOf(found, direct, directText) {
  if (found.how === "may") return found.why;
  return direct ? directText : found.why;
}

export async function readLookupFilters(api, target, { describe, progress = () => {}, demo = null } = {}) {
  const src = lfSource(api, demo);
  if (!src) return { state: "notChecked", reason: "failed", detail: "No lookup filter data to read.", raw: "no api and no demo data" };
  let rows;
  try { rows = await src.list(); } catch (e) { return errorResult(e, "the list of lookup filters"); }

  // Names: the 00N and 01I parts of SourceFieldDefinitionId (and a custom target) are looked up in batches; a failure is soft.
  const fieldRows = new Map();
  const fieldIds = [...new Set(rows.flatMap((r) => String(r.SourceFieldDefinitionId ?? "").split(".").filter((p) => /^00N/.test(p)).map(id15)))];
  for (const part of chunks(fieldIds)) {
    try { for (const r of await src.fields(part)) fieldRows.set(id15(r.Id), r); } catch { /* soft: the raw name is shown */ }
  }
  const objects = await objectsById(src, rows.flatMap((r) => [String(r.SourceFieldDefinitionId ?? "").split(".")[0], r.TargetEntityDefinitionId]));

  const getDescribe = describeSource(api, describe, demo);
  const book = describeBook((o) => getDescribe(o));
  const total = rows.length;
  const results = new Array(total);
  let done = 0;
  progress(`Reading lookup filters: 0 of ${total}`);
  await pool(rows, async (row, i) => {
    const placed = placeFilter(row, fieldRows, objects);
    const fallback = String(row.SourceFieldDefinitionId || row.DeveloperName || row.Id || "");
    let name = placed.fieldApi || fallback;
    let objectLabel = placed.sourceObjectLabel || placed.sourceObject || "";
    try {
      if (placed.sourceObject) {
        await book.fill([placed.sourceObject]);
        const d = book.lookup(placed.sourceObject);
        if (d?.label) objectLabel = d.label;
        const f = (d?.fields || []).find((x) => same(x.name, placed.fieldApi) || same(x.relationshipName, placed.fieldApi));
        if (f) name = nameWithApi(f.label, f.name);
      }
      const meta = await src.metadata(row.Id);
      if (meta == null) { results[i] = { unread: { name: unreadName(name, "lookup filter"), reason: "noPermission" } }; }
      else {
        const roots = { $source: { object: placed.sourceObject, shown: "$Source" } };
        if (placed.targetObject) roots[placed.targetObject] = { object: placed.targetObject, shown: "" };
        const finds = [];
        for (const item of meta.filterItems || []) {
          for (const ref of [item?.field, item?.valueField]) {
            if (!ref) continue;
            const segs = String(ref).split(".");
            const f = await resolveWithBook(book, (lookup) => matchFieldRef(ref, { roots, target, lookup }));
            if (f) finds.push({ ...f, why: whyOf(f, segs.length === 2 && !String(ref).startsWith("$") && f.how === "uses", `${target.object}.${target.field}`) });
          }
        }
        const m = best(finds);
        const inactive = row.Active === false || meta.active === false;
        results[i] = m ? { found: { name, objectLabel, kind: "Lookup filter", how: m.how, why: whyWith("lookup filter", m.why, inactive) } } : {};
      }
    } catch (e) {
      results[i] = { unread: { name: unreadName(name, "lookup filter"), reason: reasonOf(e), raw: rawOf(e) } };
    }
    progress(`Reading lookup filters: ${++done} of ${total}`);
  });
  const found = results.flatMap((r) => (r.found ? [r.found] : []));
  const unread = results.flatMap((r) => (r.unread ? [{ name: r.unread.name, reason: r.unread.reason }] : []));
  return { state: "checked", found, read: total - unread.length, of: total, unread };
}

// ---------- workflow rules and field updates ----------

const WR_LIST = "SELECT Id, Name, TableEnumOrId, NamespacePrefix FROM WorkflowRule";
const WF_LIST = "SELECT Id, Name, SourceTableEnumOrId, FieldDefinitionId, NamespacePrefix FROM WorkflowFieldUpdate";

function wfSource(api, demo) {
  if (!api) {
    const d = demo?.workflowRules;
    if (!d || !Array.isArray(d.rules) || !Array.isArray(d.fieldUpdates)) return null;
    return {
      rules: async () => d.rules.map((r) => ({ Id: r.id, Name: r.name, TableEnumOrId: r.table, NamespacePrefix: r.namespace || null })),
      ruleMeta: async (id) => { const r = d.rules.find((x) => x.id === id); return r && !r.unreadable ? r.metadata : null; },
      updates: async () => d.fieldUpdates.map((u) => ({ Id: u.id, Name: u.name, SourceTableEnumOrId: u.table, FieldDefinitionId: u.fieldDefinitionId, NamespacePrefix: u.namespace || null })),
      updateMeta: async (id) => { const u = d.fieldUpdates.find((x) => x.id === id); return u && !u.unreadable ? u.metadata : null; },
      objects: async (ids) => (d.objects || []).filter((o) => ids.includes(id15(o.id))).map((o) => ({ DurableId: o.id, QualifiedApiName: o.name, Label: o.label })),
    };
  }
  const tq = toolingQuery(api);
  const meta = async (type, id) => {
    const { records } = await tq(`SELECT Id, Metadata FROM ${type} WHERE Id = ${soqlString(id)}`);
    const m = records[0]?.Metadata;
    return m && typeof m === "object" ? m : null;
  };
  return {
    rules: async () => (await tq(WR_LIST)).records,
    ruleMeta: (id) => meta("WorkflowRule", id),
    updates: async () => (await tq(WF_LIST)).records,
    updateMeta: (id) => meta("WorkflowFieldUpdate", id),
    objects: async (ids) => (await tq(`SELECT DurableId, QualifiedApiName, Label FROM EntityDefinition WHERE DurableId IN (${ids.map(soqlString).join(", ")})`)).records,
  };
}

const withNs = (row, name) => (row.NamespacePrefix ? `${row.NamespacePrefix}__${name}` : String(name ?? row.Id ?? ""));

/** The field a field update sets, as {object, field}. FieldDefinitionId ("Case.Priority") first; a part of it that is an Id is
 *  replaced: the object by its name (`objectName`), the field by Metadata.field. When the object is still not known, Metadata's
 *  targetObject says it for a cross-object update (the lookup it goes through, or the object), else it is the update's object. */
function updatedField(row, meta, tableName, objectName, tableDescribe) {
  const [o = "", f = ""] = String(row.FieldDefinitionId ?? "").split(".");
  const field = f && !/^00N/.test(f) ? f : meta?.field || "";
  const object = o ? objectName(o) : "";
  if (object && !isCustomObjectId(object)) return { object, field };
  const via = String(meta?.targetObject ?? "");
  const lookup = via ? (tableDescribe?.fields || []).find((x) => same(x.name, via) || same(x.relationshipName, via)) : null;
  return { object: (lookup?.referenceTo?.length === 1 ? lookup.referenceTo[0] : via) || tableName, field };
}

export async function readWorkflowRules(api, target, { describe, progress = () => {}, demo = null } = {}) {
  const src = wfSource(api, demo);
  if (!src) return { state: "notChecked", reason: "failed", detail: "No workflow rule data to read.", raw: "no api and no demo data" };
  let rules;
  try { rules = await src.rules(); } catch (e) { return errorResult(e, "the list of workflow rules"); }
  let updates;
  try { updates = await src.updates(); } catch (e) { return errorResult(e, "the list of workflow field updates"); }

  const objects = await objectsById(src, [...rules.map((r) => r.TableEnumOrId), ...updates.map((u) => u.SourceTableEnumOrId), ...updates.map((u) => String(u.FieldDefinitionId ?? "").split(".")[0])]);
  const tableName = (id) => (isCustomObjectId(id) ? objects.get(id15(id))?.name || String(id) : String(id ?? ""));
  const getDescribe = describeSource(api, describe, demo);
  const book = describeBook((o) => getDescribe(o));
  const items = [
    ...rules.map((row) => ({ row, kind: "Workflow rule", table: tableName(row.TableEnumOrId) })),
    ...updates.map((row) => ({ row, kind: "Field update", table: tableName(row.SourceTableEnumOrId) })),
  ];
  const total = items.length;
  const results = new Array(total);
  let done = 0;
  progress(`Reading workflow rules and field updates: 0 of ${total}`);
  await pool(items, async (it, i) => {
    const name = withNs(it.row, it.row.Name);
    try {
      const meta = await (it.kind === "Workflow rule" ? src.ruleMeta(it.row.Id) : src.updateMeta(it.row.Id));
      if (meta == null) { results[i] = { unread: { name: unreadName(name, it.kind === "Workflow rule" ? "workflow rule" : "field update"), reason: "noPermission" } }; }
      else {
        await book.fill([it.table]);
        const objectLabel = book.lookup(it.table)?.label || objects.get(id15(it.row.TableEnumOrId || it.row.SourceTableEnumOrId))?.label || it.table;
        const finds = [];
        const formula = typeof meta.formula === "string" && meta.formula.trim() ? meta.formula : null;
        if (formula) finds.push(await resolveWithBook(book, (lookup) => matchFormula(formula, { home: it.table, target, lookup })));
        if (it.kind === "Workflow rule") {
          const roots = { [it.table]: { object: it.table, shown: "" } };
          // Time triggers come after the criteria, so a field used by both is reported as criteria (best() keeps the first of equals).
          const refs = [
            ...(meta.criteriaItems || []).flatMap((c) => [{ ref: c?.field }, { ref: c?.valueField }]),
            ...(meta.workflowTimeTriggers || []).map((t) => ({ ref: t?.offsetFromField, part: " time trigger date" })), // empty: the rule's own trigger date
          ];
          for (const { ref, part } of refs) {
            if (!ref) continue;
            const segs = String(ref).split(".");
            const f = await resolveWithBook(book, (lookup) => matchFieldRef(ref, { roots, target, lookup }));
            if (f) finds.push({ ...f, part, why: whyOf(f, segs.length === 2 && !String(ref).startsWith("$") && f.how === "uses", `${target.object}.${target.field}`) });
          }
        } else {
          const u = updatedField(it.row, meta, it.table, tableName, book.lookup(it.table));
          if (same(u.object, target.object) && same(u.field, target.field)) finds.push({ how: "uses", why: `sets ${target.field}` });
        }
        const m = best(finds);
        const inactive = it.kind === "Workflow rule" && meta.active === false;
        // What was found: criteria, a time trigger's date, a formula, or the field the update sets.
        const thing = it.kind === "Field update" ? "field update" : "workflow rule";
        const part = m?.part ?? (m && /^sets /.test(m.why) ? "" : m && m.how === "mentions" ? " formula" : m && m.how === "uses" ? " criteria" : "");
        results[i] = m ? { found: { id: it.row.Id, name, objectLabel, kind: it.kind, how: m.how, why: whyWith(thing + part, m.why, inactive) } } : {};
      }
    } catch (e) {
      results[i] = { unread: { name: unreadName(name, it.kind === "Workflow rule" ? "workflow rule" : "field update"), reason: reasonOf(e), raw: rawOf(e) } };
    }
    progress(`Reading workflow rules and field updates: ${++done} of ${total}`);
  });
  const found = results.flatMap((r) => (r.found ? [r.found] : []));
  const unread = results.flatMap((r) => (r.unread ? [{ name: r.unread.name, reason: r.unread.reason }] : []));
  return { state: "checked", found, read: total - unread.length, of: total, unread };
}

export const lookupFiltersReader = {
  place: "lookupFilters",
  applies: appliesToStandardField,
  read: (api, target, ctx) => readLookupFilters(api, target, ctx),
};

export const workflowRulesReader = {
  place: "workflowRules",
  applies: appliesToField,
  read: (api, target, ctx) => readWorkflowRules(api, target, ctx),
};

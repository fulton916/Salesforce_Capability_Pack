// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Two place readers for a STANDARD field (issue #281): "validationRules" and "formulaFields". Salesforce's dependency list
// does not cover standard fields, so these read the formula text of every validation rule, every formula field, every
// default value formula and every roll-up summary field, and look for the field (matching rules: flow-usage-formula-match.js).
// A find in formula text is "mentions"; a find in a roll-up summary's structured metadata is "uses".
// For these two places custom fields stay on Salesforce's dependency list. Also here: what the other readers share, such as
// appliesToStandardField and appliesToField.
//
// Read-only: GET and SOQL only, through the `api` the page passes in (Tooling query and describe). In ?demo=1 `api` is null
// and the synthetic data under "readers" in samples/flow_usage.json goes through the SAME matching.

import { soqlString } from "../../shared/sfconn.js";
import { matchFormula, matchRollup, customFieldApiName, isStandardField, makeLookup } from "./flow-usage-formula-match.js";

const POOL = 4;
const lc = (s) => String(s ?? "").toLowerCase();

/** "Label (API)", or just one of them when they are the same (ignoring capitals). */
export const nameWithApi = (label, api) => (!label || lc(label) === lc(api) ? String(api ?? "") : `${label} (${api})`);

/** Run `fn(item, index)` over `items`, a few at a time. `fn` must not throw. */
export async function pool(items, fn, size = POOL) {
  let next = 0;
  const worker = async () => { while (next < items.length) { const i = next++; await fn(items[i], i); } };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

/** Why a read failed, as a reader reason. */
export function reasonOf(e) {
  const code = String(e?.errorCode || "");
  return e?.status === 403 || /INSUFFICIENT_ACCESS|NO_ACCESS|FORBIDDEN/i.test(code) ? "noPermission" : "failed";
}
export const rawOf = (e) => String(e?.message || e || "");
export const errorResult = (e, what) => ({
  state: "notChecked",
  reason: reasonOf(e),
  detail: reasonOf(e) === "noPermission" ? `Your user is not allowed to read ${what}.` : `${what[0].toUpperCase()}${what.slice(1)} could not be read.`,
  raw: rawOf(e),
});

/** Describes fetched on demand, and a sync lookup over them. A failed or missing describe is remembered as null. */
export function describeBook(getDescribe, seed = {}) {
  const map = new Map(Object.entries(seed).map(([k, v]) => [lc(k), v]));
  const lookup = makeLookup((name) => map.get(lc(name)));
  const fill = async (names) => {
    const todo = [...names].filter((n) => !map.has(lc(n)));
    await pool(todo, async (n) => {
      try { map.set(lc(n), (await getDescribe(n)) || null); } catch { map.set(lc(n), null); }
    });
    return todo.length;
  };
  return { lookup, fill, set: (n, d) => map.set(lc(n), d), has: (n) => map.has(lc(n)) };
}

/** Ask `ask(lookup)` (it returns {found, missing}), fetching the describes it says it needs and asking again
 *  (a path such as Account.Parent.Industry needs Account's describe). Returns `found`. */
export async function resolveWithBook(book, ask) {
  for (let round = 0; round < 12; round++) {
    const r = ask(book.lookup);
    const need = [...r.missing].filter((n) => !book.has(n));
    if (!need.length) return r.found;
    await book.fill(need);
  }
  return ask(book.lookup).found;
}
const matchWithBook = (book, formula, home, target) => resolveWithBook(book, (lookup) => matchFormula(formula, { home, target, lookup }));

/** The describe source: the page's cached describe in an org, the synthetic describes in the demo. */
export const describeSource = (api, describe, demo) => (api ? describe : (o) => demo?.describes?.[o] ?? null);

/** The `why` of a found item: what kind of thing it is, then where the field is in it. No verb (the page adds "uses it" / "mentions it"). */
export const whyWith = (thing, why, inactive = false) => `${thing}${inactive ? " (inactive)" : ""}; ${why}`;

/** A name for something that could not be read, with what it is, so "Activity: failed" says more. Shown once if the name already says it. */
export const unreadName = (name, what) => `${name} (${what})`;

/** For the places Salesforce's dependency list covers for a custom field: only a standard field needs this page's own read. */
export const appliesToStandardField = (target) => !!target && target.kind === "field" && isStandardField(target.field);
/** For the places that list does not cover, or covers only in part (issue #367): any field, standard or custom. */
export const appliesToField = (target) => !!target && target.kind === "field" && !!String(target.field ?? "").trim();

// ---------- validation rules ----------

const VR_LIST = "SELECT Id, ValidationName, Active, NamespacePrefix, EntityDefinition.QualifiedApiName, EntityDefinition.Label FROM ValidationRule";

/** The two ways to get at validation rules: the org (through `api`) or the demo data. Each returns plain data. */
function vrSource(api, demo) {
  if (!api) {
    const rules = demo?.validationRules?.rules;
    if (!Array.isArray(rules)) return null;
    return {
      list: async () => rules.map((r) => ({ Id: r.id, ValidationName: r.name, Active: r.active !== false, NamespacePrefix: r.namespace || null, EntityDefinition: { QualifiedApiName: r.object, Label: r.objectLabel } })),
      formula: async (id) => { const r = rules.find((x) => x.id === id); return r && !r.unreadable ? r.formula : null; },
    };
  }
  return {
    list: async () => (await api.query(VR_LIST, { tooling: true })).records,
    formula: async (id) => {
      const { records } = await api.query(`SELECT Id, Metadata FROM ValidationRule WHERE Id = ${soqlString(id)}`, { tooling: true });
      const f = records[0]?.Metadata?.errorConditionFormula;
      return f == null ? null : String(f);
    },
  };
}

const ruleName = (row) => (row.NamespacePrefix ? `${row.NamespacePrefix}__${row.ValidationName}` : String(row.ValidationName ?? row.Id ?? ""));

export async function readValidationRules(api, target, { describe, progress = () => {}, demo = null } = {}) {
  const src = vrSource(api, demo);
  if (!src) return { state: "notChecked", reason: "failed", detail: "No validation rule data to read.", raw: "no api and no demo data" };
  let rows;
  try { rows = await src.list(); } catch (e) { return errorResult(e, "the list of validation rules"); }
  const getDescribe = describeSource(api, describe, demo);
  const book = describeBook((o) => getDescribe(o));
  const total = rows.length;
  const results = new Array(total);
  let done = 0;
  progress(`Reading validation rules: 0 of ${total}`);
  await pool(rows, async (row, i) => {
    const name = ruleName(row);
    try {
      const formula = await src.formula(row.Id);
      if (formula == null) results[i] = { unread: { name: unreadName(name, "validation rule; its formula is hidden"), reason: "noPermission" } }; // hidden (managed package)
      else {
        const home = row.EntityDefinition?.QualifiedApiName || "";
        const m = await matchWithBook(book, formula, home, target);
        results[i] = m ? { found: { name, objectLabel: row.EntityDefinition?.Label || home, kind: "Validation rule", how: m.how, why: whyWith("validation rule", m.why, row.Active === false) } } : {};
      }
    } catch (e) {
      results[i] = { unread: { name: unreadName(name, "validation rule"), reason: reasonOf(e), raw: rawOf(e) } };
    }
    progress(`Reading validation rules: ${++done} of ${total}`);
  });
  const found = results.flatMap((r) => (r.found ? [r.found] : []));
  const unread = results.flatMap((r) => (r.unread ? [{ name: r.unread.name, reason: r.unread.reason }] : []));
  return { state: "checked", found, read: total - unread.length, of: total, unread };
}

// ---------- formula fields, default values and roll-up summary fields ----------

const CF_LIST = "SELECT Id, DeveloperName, NamespacePrefix, TableEnumOrId, EntityDefinition.QualifiedApiName FROM CustomField";

function cfSource(api, demo) {
  if (!api) {
    const d = demo?.formulaFields;
    if (!d || !Array.isArray(d.customFields)) return null;
    return {
      list: async () => d.customFields.map((c) => ({ Id: c.id, DeveloperName: c.developerName, NamespacePrefix: c.namespace || null, EntityDefinition: { QualifiedApiName: c.object } })),
      metadata: async (id) => { const m = d.metadata?.[id] ?? d.rollups?.[id]; return m === undefined ? null : m; },
    };
  }
  return {
    list: async () => (await api.query(CF_LIST, { tooling: true })).records,
    metadata: async (id) => {
      const { records } = await api.query(`SELECT Id, Metadata FROM CustomField WHERE Id = ${soqlString(id)}`, { tooling: true });
      const m = records[0]?.Metadata;
      return m && typeof m === "object" ? m : null;
    },
  };
}

/** A roll-up summary field in a describe: calculated, but with no formula text, and not an auto number. (Assumption; see the report of #281.) */
const isRollup = (f) => f?.calculated === true && !f.calculatedFormula && !f.autoNumber;
const nonEmpty = (s) => typeof s === "string" && s.trim() !== "";

const NOTE_FLS = "(you cannot see this field: no field access)";
const NOTE_NODESCRIBE = "(the object's field list could not be read, so this field was read on its own)";

/** Counting: `of` = the objects that have custom fields (each one described) + the roll-up summary fields found (each one's
 *  Metadata read) + the custom fields that are NOT in their object's describe (each one's Metadata read). `read` = the objects
 *  described + the roll-ups read + those fields read. An object that could not be described, a roll-up and a hidden field that
 *  could not be read are listed under `unread`.
 *  Hidden fields: the REST describe leaves out a custom field the user has no field-level security on (seen live), but the
 *  Tooling CustomField list has every one. So every listed field that the describe lacks is read through its Metadata
 *  (formula, defaultValue, summarizedField / summaryFilterItems). If an object's describe fails, all its listed custom fields are
 *  read this way; the object itself stays unread (its standard fields' formulas were not read). No cap, no sample. */
export async function readFormulaFields(api, target, { describe, progress = () => {}, demo = null } = {}) {
  const src = cfSource(api, demo);
  if (!src) return { state: "notChecked", reason: "failed", detail: "No formula field data to read.", raw: "no api and no demo data" };
  let rows;
  try { rows = await src.list(); } catch (e) { return errorResult(e, "the list of custom fields"); }

  const idOf = new Map(); // "object|apiName" (lower case) -> CustomField Id
  const objects = new Map(); // lower case -> API name
  const listed = []; // {obj, api, id}
  const unread = [];
  for (const r of rows) {
    // Seen live: a custom field can come back with no EntityDefinition (OrigGoalId on "Goal", OrigMetricId on "Metric": names
    // that have no describe in the org). Then the object is the table name when it is a name, and it is listed as unread below.
    const table = typeof r.TableEnumOrId === "string" && r.TableEnumOrId && !/^01I[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(r.TableEnumOrId) ? r.TableEnumOrId : "";
    const obj = r.EntityDefinition?.QualifiedApiName || table;
    if (!obj) { unread.push({ name: unreadName(String(r.DeveloperName || r.Id || ""), "custom field; the object it belongs to is not known"), reason: "failed" }); continue; }
    objects.set(lc(obj), obj);
    const api_ = customFieldApiName(r);
    idOf.set(`${lc(obj)}|${lc(api_)}`, r.Id);
    listed.push({ obj, api: api_, id: r.Id });
  }
  const objectList = [...objects.values()].sort((a, b) => a.localeCompare(b));
  const getDescribe = describeSource(api, describe, demo);
  const book = describeBook((o) => getDescribe(o));
  const described = new Array(objectList.length);
  let objectsRead = 0;
  let done = 0;
  progress(`Reading formula fields: 0 of ${objectList.length} objects`);
  await pool(objectList, async (obj, i) => {
    try {
      const d = await getDescribe(obj);
      if (d && Array.isArray(d.fields)) { described[i] = d; book.set(obj, d); objectsRead++; }
      else unread.push({ name: unreadName(obj, "its field list could not be read"), reason: "failed" });
    } catch (e) {
      unread.push({ name: unreadName(obj, "its field list could not be read"), reason: reasonOf(e) });
    }
    progress(`Reading formula fields: ${++done} of ${objectList.length} objects`);
  });

  const items = []; // in object order, then field order, then hidden fields
  const rollups = [];
  const hidden = [];
  for (let i = 0; i < objectList.length; i++) {
    const obj = objectList[i];
    const d = described[i];
    const objectLabel = d?.label || obj;
    const have = new Set((d?.fields || []).map((f) => lc(f.name)));
    for (const f of d?.fields || []) {
      const label = nameWithApi(f.label, f.name);
      if (nonEmpty(f.calculatedFormula)) items.push({ obj, objectLabel, label, kind: "Formula field", formula: f.calculatedFormula });
      if (nonEmpty(f.defaultValueFormula)) items.push({ obj, objectLabel, label, kind: "Default value", formula: f.defaultValueFormula });
      if (isRollup(f)) {
        const slot = { obj, objectLabel, label, id: idOf.get(`${lc(obj)}|${lc(f.name)}`) || null, custom: /__c$/i.test(f.name) };
        if (slot.id) { items.push({ ...slot, kind: "Roll-up summary", rollup: slot }); rollups.push(slot); }
        else if (slot.custom) unread.push({ name: unreadName(label, "roll-up summary; not found in the custom field list"), reason: "failed" });
      }
    }
    for (const l of listed) {
      if (lc(l.obj) !== lc(obj) || have.has(lc(l.api))) continue;
      const slot = { obj, objectLabel, api: l.api, id: l.id, note: d ? NOTE_FLS : NOTE_NODESCRIBE };
      items.push({ hiddenSlot: slot });
      hidden.push(slot);
    }
  }

  let rollupsRead = 0;
  let rdone = 0;
  progress(`Reading roll-up summary fields: 0 of ${rollups.length}`);
  await pool(rollups, async (r) => {
    try {
      const m = await src.metadata(r.id);
      if (m == null) unread.push({ name: unreadName(r.label, "roll-up summary"), reason: "noPermission" });
      else { r.meta = m; rollupsRead++; }
    } catch (e) {
      unread.push({ name: unreadName(r.label, "roll-up summary"), reason: reasonOf(e) });
    }
    progress(`Reading roll-up summary fields: ${++rdone} of ${rollups.length}`);
  });

  let hiddenRead = 0;
  let hdone = 0;
  progress(`Reading fields hidden from you: 0 of ${hidden.length}`);
  await pool(hidden, async (h) => {
    try {
      const m = await src.metadata(h.id);
      if (m == null || typeof m !== "object") unread.push({ name: unreadName(h.api, "a field hidden from you"), reason: "noPermission" });
      else { h.meta = m; hiddenRead++; }
    } catch (e) {
      unread.push({ name: unreadName(h.api, "a field hidden from you"), reason: reasonOf(e) });
    }
    progress(`Reading fields hidden from you: ${++hdone} of ${hidden.length}`);
  });

  const found = [];
  for (const it of items) {
    if (it.hiddenSlot) {
      const h = it.hiddenSlot;
      const m = h.meta;
      if (!m) continue;
      const label = nameWithApi(nonEmpty(m.label) ? m.label : h.api, h.api);
      const parts = [];
      if (nonEmpty(m.formula)) parts.push(["Formula field", () => matchWithBook(book, m.formula, h.obj, target)]);
      if (nonEmpty(m.defaultValue)) parts.push(["Default value", () => matchWithBook(book, m.defaultValue, h.obj, target)]);
      if (nonEmpty(m.summarizedField) || (Array.isArray(m.summaryFilterItems) && m.summaryFilterItems.length)) parts.push(["Roll-up summary", async () => matchRollup(m, target)]);
      for (const [kind, run] of parts) {
        const r = await run();
        if (r) found.push({ name: label, objectLabel: h.objectLabel, kind, how: r.how, why: `${whyWith(kind.toLowerCase(), r.why)} ${h.note}` });
      }
      continue;
    }
    const m = it.rollup ? matchRollup(it.rollup.meta, target) : await matchWithBook(book, it.formula, it.obj, target);
    if (m) found.push({ name: it.label, objectLabel: it.objectLabel, kind: it.kind, how: m.how, why: whyWith(it.kind.toLowerCase(), m.why) });
  }
  return { state: "checked", found, read: objectsRead + rollupsRead + hiddenRead, of: objectList.length + rollups.length + hidden.length, unread };
}

export const validationRulesReader = {
  place: "validationRules",
  applies: appliesToStandardField,
  read: (api, target, ctx) => readValidationRules(api, target, ctx),
};

export const formulaFieldsReader = {
  place: "formulaFields",
  applies: appliesToStandardField,
  read: (api, target, ctx) => readFormulaFields(api, target, ctx),
};

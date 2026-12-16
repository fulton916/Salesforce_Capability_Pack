// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The place reader "pageLayouts" for a STANDARD field (issue #282): every page layout and every compact layout, one by one.
// Salesforce's dependency list does not cover standard fields, and the REST layout describe misses layouts (it missed 1 of 5
// Account layouts in a developer org), so this reads the Tooling API instead: `SELECT Id, Name, TableEnumOrId FROM Layout`
// (ALL layouts, not only the target object's) and then one `SELECT Id, Metadata FROM Layout WHERE Id = ...` per layout.
// Compact layouts: `SELECT Id, DeveloperName, SobjectType FROM CompactLayout`, then one Metadata read each.
//
// What counts (matching rules; the page shows "uses it" / "may use it", so a `why` never repeats the verb):
// - A layout on the target's object that lists the field (sections, highlights panel, mini layout, multiline fields), or a compact
//   layout on that object whose `fields` has it: "uses" ("shows it").
// - A compound field: Contact/Lead Name stands for FirstName, LastName, MiddleName, Salutation and Suffix; BillingAddress,
//   ShippingAddress, MailingAddress, OtherAddress and a Lead's Address stand for their street, city, state ... parts. A layout
//   that shows the compound field "may" show the part: "may".
// - A related list column on ANY layout (a layout of Account lists Opportunity columns). Columns are old-style tokens
//   ("OPPORTUNITY.STAGE_NAME", "CONTACT.TITLE", "FULL_NAME") and cannot be mapped to a field for sure, so a match is "may". The
//   rule is conservative: the token needs an object part and a field part (the last two parts when there are three); the object
//   part and the field part must equal the target's object and field name when capitals and underscores are ignored
//   (STAGE_NAME ~ StageName, OPPORTUNITY ~ Opportunity). A token with no object part (FULL_NAME) is never matched.
// - A layout that Salesforce will not return ("Cannot retrieve layout from object", seen on many layouts of objects nobody
//   uses) is listed under `unread` with a plain reason and counts in "X of Y". It is never dropped.
// Compact layouts were NOT seen live (a developer org had none: system default compact layouts are not rows), so that part is
// written defensively and proved with synthetic data only.
//
// Read-only: Tooling SOQL through the `api` the page passes in. In ?demo=1 `api` is null and the synthetic data under "readers"
// in samples/flow_usage.json goes through the SAME matching.

import { soqlString } from "../../shared/sfconn.js";
import { pool, reasonOf, rawOf, errorResult, describeBook, describeSource, appliesToStandardField, whyWith, unreadName } from "./flow-usage-formula-read.js";

export const lc = (s) => String(s ?? "").toLowerCase();
export const same = (a, b) => lc(a).trim() === lc(b).trim() && lc(a).trim() !== "";
export const id15 = (s) => String(s ?? "").slice(0, 15);
export const isCustomObjectId = (s) => /^01I[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(String(s ?? ""));
export const chunks = (list, n = 200) => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, (i + 1) * n));
const RANK = { uses: 0, mentions: 1, may: 2 };

/** A Tooling query. The only way these readers ask Salesforce anything. */
export const toolingQuery = (api) => (soql) => api.query(soql, { tooling: true });

/** One Tooling Metadata object by Id, or null when the row has no Metadata. A refused read throws. */
export async function toolingMetadata(api, type, id) {
  const { records } = await toolingQuery(api)(`SELECT Id, Metadata FROM ${type} WHERE Id = ${soqlString(id)}`);
  const m = records[0]?.Metadata;
  return m && typeof m === "object" ? m : null;
}

/** Resolve object Ids (01I...) to {name, label}, soft: a failure leaves them out. `load(ids)` returns EntityDefinition rows.
 *  Returns a Map keyed by the first 15 characters. */
export async function objectsById(load, ids) {
  const out = new Map();
  const todo = [...new Set(ids.filter(isCustomObjectId).map(id15))];
  for (const part of chunks(todo)) {
    try { for (const r of await load(part)) out.set(id15(r.DurableId), { name: r.QualifiedApiName, label: r.Label || r.QualifiedApiName }); } catch { /* soft */ }
  }
  return out;
}
export const entityRows = (api) => async (ids) => (await toolingQuery(api)(`SELECT DurableId, QualifiedApiName, Label FROM EntityDefinition WHERE DurableId IN (${ids.map(soqlString).join(", ")})`)).records;

/** Combine several finds on one item into one: the strongest "how", every distinct why. */
export function combine(finds) {
  const list = finds.filter(Boolean);
  if (!list.length) return null;
  const how = list.map((f) => f.how).sort((a, b) => RANK[a] - RANK[b])[0];
  const whys = [...new Set(list.map((f) => f.why).filter(Boolean))];
  return { how, why: whys.join("; ") };
}

/** The compound field a part belongs to on an object ("FirstName" on Contact -> "Name"), or null. */
export function compoundOf(object, field) {
  const o = lc(object);
  const f = String(field ?? "");
  if ((o === "contact" || o === "lead") && /^(FirstName|LastName|MiddleName|Salutation|Suffix)$/i.test(f)) return "Name";
  const part = "(Street|City|State|PostalCode|Country|Latitude|Longitude|GeocodeAccuracy)";
  const prefixed = { account: ["Billing", "Shipping"], contact: ["Mailing", "Other"] }[o] || [];
  for (const p of prefixed) if (new RegExp(`^${p}${part}$`, "i").test(f)) return `${p}Address`;
  if (o === "lead" && new RegExp(`^${part}$`, "i").test(f)) return "Address";
  return null;
}

/** Does a field name listed on a form (layout, compact layout, quick action) on the target's object mean the target?
 *  Returns null or {how: "uses" | "may", why}. `where` is plain words for where it is listed (" in the highlights panel"). */
export function matchListedField(listed, target, where = "") {
  if (same(listed, target.field)) return { how: "uses", why: `shows it${where}` };
  const c = compoundOf(target.object, target.field);
  if (c && same(listed, c)) return { how: "may", why: `shows ${c}${where}, which includes ${target.field}` };
  return null;
}

const norm = (s) => lc(s).replace(/_/g, "");

/** Does a related list column token ("OPPORTUNITY.STAGE_NAME") plausibly mean the target? Conservative: see the file header. */
export function matchColumnToken(token, target) {
  const parts = String(token ?? "").split(".").map((x) => x.trim()).filter(Boolean);
  if (parts.length < 2) return false;
  const [obj, fld] = parts.slice(-2);
  return norm(obj) === norm(target.object) && norm(fld) === norm(target.field) && norm(fld) !== "";
}

/** Every field a layout lists on its own object: [{field, where}]. */
export function layoutListedFields(meta) {
  const out = [];
  for (const s of meta?.layoutSections || []) {
    for (const c of s?.layoutColumns || []) for (const i of c?.layoutItems || []) if (i?.field) out.push({ field: i.field, where: "" });
  }
  for (const i of meta?.summaryLayout?.summaryLayoutItems || []) if (i?.field) out.push({ field: i.field, where: " in the highlights panel" });
  const mini = meta?.miniLayout;
  const miniFields = Array.isArray(mini?.fields) ? mini.fields : [];
  for (const f of miniFields) if (typeof f === "string" && f) out.push({ field: f, where: " in the mini layout" });
  const multi = meta?.multilineLayoutFields;
  for (const f of Array.isArray(multi) ? multi : []) if (typeof f === "string" && f) out.push({ field: f, where: " in the multiline fields" });
  return out;
}

/** The finds for one page layout: its own object's fields, and related list columns on any object. */
export function matchLayout(meta, layoutObject, target) {
  const finds = [];
  if (same(layoutObject, target.object)) {
    for (const { field, where } of layoutListedFields(meta)) {
      const m = matchListedField(field, target, where);
      if (m) finds.push(m);
    }
  }
  const lists = [...(meta?.relatedLists || []), ...(Array.isArray(meta?.miniLayout?.relatedLists) ? meta.miniLayout.relatedLists : [])];
  for (const rl of lists) {
    for (const token of rl?.fields || []) {
      if (matchColumnToken(token, target)) finds.push({ how: "may", why: `related list ${rl.relatedList || "(unnamed)"}: column ${token} may be ${target.object}.${target.field}` });
    }
  }
  return combine(finds);
}

/** The fields a compact layout lists ("fields" is a list of names; objects with a `field` are accepted too). */
export function compactFields(meta) {
  return (Array.isArray(meta?.fields) ? meta.fields : []).map((f) => (typeof f === "string" ? f : f?.field)).filter(Boolean);
}
export function matchCompactLayout(meta, object, target) {
  if (!same(object, target.object)) return null;
  return combine(compactFields(meta).map((f) => matchListedField(f, target)));
}

// ---------- the data source ----------

const LAYOUT_LIST = "SELECT Id, Name, TableEnumOrId FROM Layout";
const COMPACT_LIST = "SELECT Id, DeveloperName, SobjectType FROM CompactLayout";

function layoutSource(api, demo) {
  if (!api) {
    const d = demo?.pageLayouts;
    if (!d || !Array.isArray(d.layouts)) return null;
    const pick = (list, id) => list.find((x) => x.id === id);
    const meta = async (list, id) => {
      const x = pick(list, id);
      if (!x) return null;
      if (x.error) throw new Error(x.error);
      return x.unreadable ? null : x.metadata;
    };
    return {
      layouts: async () => d.layouts.map((l) => ({ Id: l.id, Name: l.name, TableEnumOrId: l.table })),
      layoutMeta: (id) => meta(d.layouts, id),
      compacts: async () => (d.compactLayouts || []).map((c) => ({ Id: c.id, DeveloperName: c.developerName, SobjectType: c.object })),
      compactMeta: (id) => meta(d.compactLayouts || [], id),
      objects: async (ids) => (d.objects || []).filter((o) => ids.includes(id15(o.id))).map((o) => ({ DurableId: o.id, QualifiedApiName: o.name, Label: o.label })),
    };
  }
  const tq = toolingQuery(api);
  return {
    layouts: async () => (await tq(LAYOUT_LIST)).records,
    layoutMeta: (id) => toolingMetadata(api, "Layout", id),
    compacts: async () => (await tq(COMPACT_LIST)).records,
    compactMeta: (id) => toolingMetadata(api, "CompactLayout", id),
    objects: entityRows(api),
  };
}

/** Why a layout could not be read, in plain words (the raw text stays in `raw`). */
const unreadWhat = (e, what) => (/cannot retrieve layout/i.test(rawOf(e)) ? `${what}; Salesforce would not return it` : what);

/** Replace the API name in `objectLabel` of each found item by the object's label (soft: the API name stays without a describe). */
export async function fillObjectLabels(found, api, describe, demo) {
  if (!found.length) return;
  const getDescribe = describeSource(api, describe, demo);
  const book = describeBook((o) => getDescribe(o));
  await book.fill([...new Set(found.map((f) => f.objectLabel).filter(Boolean))]);
  for (const f of found) f.objectLabel = book.lookup(f.objectLabel)?.label || f.objectLabel;
}

export async function readPageLayouts(api, target, { describe, progress = () => {}, demo = null } = {}) {
  const src = layoutSource(api, demo);
  if (!src) return { state: "notChecked", reason: "failed", detail: "No page layout data to read.", raw: "no api and no demo data" };
  let layouts;
  try { layouts = await src.layouts(); } catch (e) { return errorResult(e, "the list of page layouts"); }
  const unread = [];
  let compacts = [];
  let compactListFailed = false;
  try { compacts = await src.compacts(); } catch (e) {
    compactListFailed = true;
    unread.push({ name: unreadName("compact layouts", "the list could not be read"), reason: reasonOf(e) });
  }
  const objects = await objectsById(src.objects, [...layouts.map((l) => l.TableEnumOrId), ...compacts.map((c) => c.SobjectType)]);
  const objectName = (t) => (isCustomObjectId(t) ? objects.get(id15(t))?.name || String(t ?? "") : String(t ?? ""));

  const items = [
    ...layouts.map((row) => ({ kind: "Page layout", what: "page layout", name: String(row.Name ?? row.Id), id: row.Id, object: objectName(row.TableEnumOrId), meta: src.layoutMeta, match: matchLayout })),
    ...compacts.map((row) => ({ kind: "Compact layout", what: "compact layout", name: String(row.DeveloperName ?? row.Id), id: row.Id, object: objectName(row.SobjectType), meta: src.compactMeta, match: (m, o, t) => matchCompactLayout(m, o, t) })),
  ];
  const total = items.length + (compactListFailed ? 1 : 0);
  const results = new Array(items.length);
  let done = 0;
  progress(`Reading page layouts: 0 of ${total}`);
  await pool(items, async (it, i) => {
    try {
      const meta = await it.meta(it.id);
      if (meta == null) results[i] = { unread: { name: unreadName(it.name, `${it.what}; Salesforce returned no details`), reason: "noPermission" } };
      else {
        const m = it.match(meta, it.object, target);
        results[i] = m ? { found: { name: it.name, objectLabel: it.object, kind: it.kind, how: m.how, why: whyWith(it.what, m.why) } } : {};
      }
    } catch (e) {
      results[i] = { unread: { name: unreadName(it.name, unreadWhat(e, it.what)), reason: reasonOf(e), raw: rawOf(e) } };
    }
    progress(`Reading page layouts: ${++done} of ${total}`);
  });

  const found = results.flatMap((r) => (r?.found ? [r.found] : []));
  await fillObjectLabels(found, api, describe, demo);
  for (const r of results) if (r?.unread) unread.push({ name: r.unread.name, reason: r.unread.reason });
  return { state: "checked", found, read: total - unread.length, of: total, unread };
}

export const pageLayoutsReader = {
  place: "pageLayouts",
  applies: appliesToStandardField,
  read: (api, target, ctx) => readPageLayouts(api, target, ctx),
};

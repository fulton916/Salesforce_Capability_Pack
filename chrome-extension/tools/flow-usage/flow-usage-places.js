// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The "other places" part of the "Where is it used?" page: what Salesforce's own dependency list says uses a custom
// field or a custom object (Apex, page layouts, validation rules, formulas and so on), in plain words. Pure: no browser,
// no network. The reads live in flow-usage-places-read.js.

import { flowKey } from "./flow-usage-scan.js";

/** Salesforce's component type -> the words an admin knows, in the order the page lists them. */
export const KINDS = [
  ["ApexClass", "Apex class"],
  ["ApexTrigger", "Apex trigger"],
  ["ApexPage", "Visualforce page"],
  ["ApexComponent", "Visualforce component"],
  ["Layout", "Page layout"],
  ["FlexiPage", "Lightning page"],
  ["ValidationRule", "Validation rule"],
  ["CustomField", "Formula or other field"],
  ["QuickAction", "Quick action"],
  ["WebLink", "Button or link"],
  ["EmailTemplate", "Email template"],
  ["Report", "Report"],
  ["CustomTab", "Tab"],
  ["CustomApplication", "App"],
  ["RestrictionRule", "Restriction rule"],
  ["CustomObject", "Custom object"],
  ["StandardEntity", "Standard object"],
  ["Flow", "Flow"],
];
const KIND_WORDS = new Map(KINDS.map(([t, w]) => [t, w]));
const KIND_ORDER = new Map(KINDS.map(([t], i) => [t, i]));

/** The words for a component type. A type this page does not know is split into words ("PromptVersion" -> "Prompt version"), never dropped. */
export function kindLabel(type) {
  const t = String(type ?? "").trim();
  if (KIND_WORDS.has(t)) return KIND_WORDS.get(t);
  if (!t) return "Other";
  const words = t.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_\s]+/g, " ").trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** What Salesforce says about the name of one item: a bare developer name. A custom field gets its `__c` back so it reads as the field it is. */
export function displayName(item) {
  let n = String(item.name ?? "");
  if (item.type === "CustomField" && n && !/__[a-z]+$/i.test(n)) n += "__c";
  return item.ns ? `${item.ns}__${n}` : n;
}

/** Rows of MetadataComponentDependency (or the sample) -> items. A repeated type + Id is shown once. A flow is listed once
 *  per flow, not per version: Salesforce lists every saved version of a flow as its own row (own 301 Id, same name), so
 *  Flow rows are joined by the flow they belong to (`flowDefOf`: {version Id: {defId, apiName}}, when it could be read),
 *  else by name and namespace, and `versions` counts them. Only flows do this (checked in a sandbox: every other type had
 *  one row per Id and per name). */
export function normalizeRows(rows, flowDefOf = {}) {
  const seen = new Map();
  const items = [];
  for (const r of rows || []) {
    const type = String(r.MetadataComponentType ?? "");
    const id = String(r.MetadataComponentId ?? "");
    const name = String(r.MetadataComponentName ?? "");
    const ns = r.MetadataComponentNamespace || "";
    const def = type === "Flow" ? flowDefOf[id] || null : null;
    const k = type === "Flow"
      ? (def ? `Flow|def|${id15(def.defId)}` : `Flow|${ns.toLowerCase()}|${name.trim().toLowerCase()}`)
      : `${type}|${id || name}`;
    if (seen.has(k)) {
      if (type === "Flow" && id !== seen.get(k).id) seen.get(k).versions += 1;
      continue;
    }
    const item = { type, id, name, ns, versions: 1 };
    if (def) { item.defId = def.defId; item.apiName = def.apiName; }
    seen.set(k, item);
    items.push(item);
  }
  return items;
}

const id15 = (s) => String(s ?? "").slice(0, 15);

/** " (3 versions)" for a flow Salesforce lists more than once, else "". */
export const versionsNote = (it) => (it.versions > 1 ? ` (${it.versions} versions)` : "");

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Group items by kind (known kinds in their fixed order, unknown ones after, by their words), names sorted inside.
 *  `objectOf`: {<component Id>: {api, label}} for fields and validation rules. */
export function groupItems(items, objectOf = {}) {
  const map = new Map();
  for (const it of items) {
    const o = objectOf[it.id] || null;
    const entry = { ...it, shown: displayName(it), objectLabel: o ? (o.label || o.api) : "", objectApi: o ? o.api : "" };
    if (!map.has(it.type)) map.set(it.type, { type: it.type, label: kindLabel(it.type), items: [] });
    map.get(it.type).items.push(entry);
  }
  const groups = [...map.values()];
  for (const g of groups) g.items.sort((a, b) => byText(a.shown.toLowerCase(), b.shown.toLowerCase()) || byText(a.objectLabel, b.objectLabel));
  groups.sort((a, b) => {
    const ia = KIND_ORDER.has(a.type) ? KIND_ORDER.get(a.type) : 1000;
    const ib = KIND_ORDER.has(b.type) ? KIND_ORDER.get(b.type) : 1000;
    return ia - ib || byText(a.label, b.label);
  });
  return groups;
}

export const LIST_LIMIT = 2000;

export const CAVEAT = "This is Salesforce's own dependency list, the data behind Setup's “Where is this used?”. It may not include every place (for example, not every report). Check before you change or delete anything.";
export const NOT_FOUND_TEXT = "Salesforce's dependency list could not be looked up for this one, so the other places are not shown.";
export const OBJECT_NOTE = "For an object this list is short. Pick one of its fields to see where that field is used.";

export const standardText = (what) => `Salesforce's dependency list covers custom fields and custom objects only, so it cannot list other places for ${what}. The flow results still cover it.`;
const UNSUPPORTED_KINDS = "Salesforce's dependency list is read here for custom objects (ending __c), custom metadata types (__mdt) and platform events (__e), and their fields.";
/** `what` is the object, or a field when `objectName` (the object it is on) is given: "Bar__c is on Foo__x, another kind of object". */
export const unsupportedText = (what, objectName) => `${UNSUPPORTED_KINDS} ${objectName ? `${what} is on ${objectName}, another kind of object` : `${what} is another kind of object`}, so the other places are not shown. The flow results still cover it.`;
export const failureText = "The other places (Apex, page layouts, validation rules and so on) could not be read. The flow results are not affected.";
/** A text above without its last sentence about the flow results: for when the flows could not be read. */
export const withoutFlowClaim = (s) => s.replace(/ The flow results (still cover it|are not affected)\.$/, "");
export const capText = `Salesforce's list has ${LIST_LIMIT.toLocaleString("en-US")} entries or more. This page reads the first ${LIST_LIMIT.toLocaleString("en-US")}, so the list may be incomplete.`;
export const labelsFailedText = "Which object a field or validation rule belongs to could not be read, so it is not shown.";
export const missedHeading = "Flows Salesforce lists that the flow search did not find";
export const missedHelp = "Salesforce's own list says these flows use it, but the flow search above did not find them. A flow may be inactive, may use it in a way the search cannot see, or could not be read. Open each one and check.";

const lc = (s) => String(s ?? "").trim().toLowerCase();

/** Flows the dependency list names that the flow search did not already show. `known`: [{id, label, apiName}] of every flow the search
 *  listed (`id` is the flow's 300 Id, when known). A flow counts as found when its definition Id, its API name, or its name matches,
 *  whatever version Salesforce listed. */
export function splitFlows(items, known) {
  if (!known) return { rest: items, missed: [] };
  const names = new Set();
  const ids = new Set();
  for (const k of known) {
    if (k.label) names.add(lc(k.label));
    if (k.apiName) names.add(lc(k.apiName));
    if (k.id) ids.add(id15(k.id));
  }
  const rest = [];
  const missed = [];
  for (const it of items) {
    if (it.type !== "Flow") rest.push(it);
    else if (!(it.defId && ids.has(id15(it.defId))) && !(it.apiName && names.has(lc(it.apiName))) && !names.has(lc(it.name))) missed.push(it);
  }
  return { rest, missed };
}

/** Everything the panel shows, from what the reader returned.
 *  `result`: {status: "ok" | "standard" | "unsupported" | "notfound" | "failed", rows, objectOf, flowDefOf, capped, labelsFailed, error}
 *  `target`: {kind: "field" | "object", object, objectLabel, field, fieldLabel}
 *  `known`: the flows the flow search listed (field searches only), else omit.
 *  `flowsFailed`: the flows could not be read, so the lead must not speak of flow results. */
export function placesModel(result, target, known, { flowsFailed = false } = {}) {
  const what = target.kind === "field" ? (target.fieldLabel || target.field) : (target.objectLabel || target.object);
  const m = { status: result.status, what, lead: "", notes: [], groups: [], missed: [], total: 0, capped: false, raw: "" };
  const lead = (s) => (flowsFailed ? withoutFlowClaim(s) : s);
  if (result.status === "standard") { m.lead = lead(standardText(what)); return m; }
  if (result.status === "unsupported") { m.lead = lead(target.kind === "field" ? unsupportedText(what, target.objectLabel || target.object) : unsupportedText(what)); return m; }
  if (result.status === "notfound") { m.lead = NOT_FOUND_TEXT; return m; }
  if (result.status === "failed") { m.lead = result.auth ? result.error.message : lead(failureText); m.raw = result.error?.raw || ""; return m; }
  const items = normalizeRows(result.rows, result.flowDefOf || {});
  const { rest, missed } = target.kind === "field" ? splitFlows(items, known) : { rest: items, missed: [] };
  m.groups = groupItems(rest, result.objectOf || {});
  m.missed = groupItems(missed, {}).flatMap((g) => g.items);
  m.total = rest.length + missed.length;
  m.capped = !!result.capped;
  m.lead = m.total === 0 ? `Salesforce's dependency list shows nothing else that uses ${what}.`
    : `Salesforce's dependency list names ${m.total.toLocaleString("en-US")} other ${m.total === 1 ? "place" : "places"} that ${m.total === 1 ? "uses" : "use"} ${what}.`;
  if (m.capped) m.notes.push(capText);
  if (result.labelsFailed) m.notes.push(labelsFailedText);
  if (target.kind === "object") m.notes.push(OBJECT_NOTE);
  m.notes.push(CAVEAT);
  return m;
}

const where = (it) => (it.objectLabel ? ` (on ${it.objectLabel})` : "");

/** Plain lines for a ticket. */
export function placesLines(m) {
  const out = [m.lead];
  for (const g of m.groups) {
    out.push("", `${g.label} (${g.items.length}):`);
    for (const it of g.items) out.push(`- ${it.shown}${where(it)}${versionsNote(it)}`);
  }
  if (m.missed.length) {
    out.push("", `${missedHeading} (${m.missed.length}):`);
    for (const it of m.missed) out.push(`- ${it.shown}${versionsNote(it)}`);
  }
  for (const n of m.notes) out.push("", n);
  return out;
}

/** The flows of a field result as two lists of names, each flow once (by namespace and API name, never by label): the ones that
 *  use it, then the ones that may use it and are not already in the first list. The counts equal the page's flow count. */
export function flowLists(r) {
  const seen = new Set();
  const take = (list) => {
    const out = [];
    for (const s of list) {
      const k = flowKey(s.def);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(s.def.label || s.def.apiName);
    }
    return out;
  };
  const sure = take(r.sure);
  return { sure, possible: take(r.possible) };
}

/** The text for a ticket: what was searched, the flows the flow search found, then the other places.
 *  `flowNames`: null (no flow part), a list of names (flows that use it) or `flowLists(results)`. */
export function ticketText({ title, flowNames = null, model }) {
  const out = [title, ""];
  if (flowNames) {
    const { sure, possible } = Array.isArray(flowNames) ? { sure: flowNames, possible: [] } : flowNames;
    out.push(sure.length ? `Flows that use it (${sure.length}):` : "Flows that use it: none found.");
    for (const n of sure) out.push(`- ${n}`);
    if (possible.length) {
      out.push("", `Flows that may use it (${possible.length}):`);
      for (const n of possible) out.push(`- ${n}`);
    }
    out.push("");
  }
  out.push("Other places:", ...placesLines(model));
  return out.join("\n");
}

export const PLACES_CSV_HEADER = ["Other place (from Salesforce's dependency list)", "Kind", "Name", "On object", "Note"];

/** Rows to add under the flow rows of a download. Empty when there is nothing to say. */
export function placesCsvRows(m) {
  if (!m) return [];
  const rows = [PLACES_CSV_HEADER];
  for (const g of m.groups) for (const it of g.items) rows.push(["", g.label, it.shown, it.objectLabel, it.versions > 1 ? `${it.versions} versions` : ""]);
  for (const it of m.missed) rows.push(["", kindLabel(it.type), it.shown, "", missedHeading + versionsNote(it)]);
  if (rows.length === 1) rows.push([m.lead, "", "", "", ""]);
  else if (m.capped) rows.push([capText, "", "", "", ""]);
  return rows;
}

/** Rows of a download: the flow rows, a blank line, then the other places. */
export function withPlaces(baseRows, m) {
  const extra = placesCsvRows(m);
  return extra.length ? [...baseRows, [], ...extra] : baseRows;
}

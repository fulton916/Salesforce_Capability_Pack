// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Read the places that use a custom field or custom object from Salesforce's dependency list (Tooling
// MetadataComponentDependency, the data behind Setup's "Where is this used?"). Read-only: every call is a GET query
// through SfApi. Nothing is written to the org and nothing is stored.

import { soqlString, chunk } from "../../shared/sfconn.js";
import { isObjectId, isFieldId } from "../../shared/urlcontext.js";
import { LIST_LIMIT } from "./flow-usage-places.js";
import { ACTIVITY_OBJECTS } from "./flow-usage-read.js";

const ID = /^[A-Za-z0-9]{15,18}$/;

/** The suffixes whose objects and fields Salesforce's dependency list was checked for (a sandbox gave the same answers for
 *  all three): custom objects `__c`, custom metadata types `__mdt`, platform events `__e`. */
export const SUPPORTED_SUFFIXES = ["c", "mdt", "e"];

/** "ns__Dev__c" -> {custom: true, ns: "ns", dev: "Dev", suffix: "c"}; "Dev__mdt" -> {custom: true, ns: "", dev: "Dev", suffix: "mdt"};
 *  a name with any other ending (`__b`, `__x`, `__r`...) or none is not custom here (`other: true` when it has another `__` ending). */
export function splitApiName(name) {
  const s = String(name ?? "");
  const m = /^(.*)__([A-Za-z]+)$/.exec(s);
  if (!m || !SUPPORTED_SUFFIXES.includes(m[2])) return { custom: false, other: !!m, ns: "", dev: s, suffix: m ? m[2] : "" };
  const parts = m[1].split("__");
  return parts.length === 2 ? { custom: true, other: false, ns: parts[0], dev: parts[1], suffix: m[2] } : { custom: true, other: false, ns: "", dev: parts.join("__"), suffix: m[2] };
}

const nsClause = (ns) => (ns ? `NamespacePrefix = ${soqlString(ns)}` : "NamespacePrefix = null");

export const customObjectQuery = (objectApi) => {
  const o = splitApiName(objectApi);
  return `SELECT Id FROM CustomObject WHERE DeveloperName = ${soqlString(o.dev)} AND ${nsClause(o.ns)}`;
};

/** `tableKey`: the API name of a standard object, or the 01I Id of a custom one (that is what CustomField.TableEnumOrId holds).
 *  For Task, Event, OpenActivity and ActivityHistory it is "Activity" (issue #322; readPlaces passes that). */
export const customFieldQuery = (tableKey, fieldApi) => {
  const f = splitApiName(fieldApi);
  return `SELECT Id FROM CustomField WHERE TableEnumOrId = ${soqlString(tableKey)} AND DeveloperName = ${soqlString(f.dev)} AND ${nsClause(f.ns)}`;
};

export const dependencyQuery = (refId) =>
  `SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType, MetadataComponentNamespace FROM MetadataComponentDependency WHERE RefMetadataComponentId = ${soqlString(refId)} LIMIT ${LIST_LIMIT}`;

export const labelQuery = (sobject, ids) =>
  `SELECT Id, EntityDefinition.QualifiedApiName, EntityDefinition.Label FROM ${sobject} WHERE Id IN (${ids.map(soqlString).join(", ")})`;

/** Can Salesforce's dependency list answer for this? "yes" for custom objects, custom metadata types and platform events and their custom
 *  fields; "standard" for a standard object or field (it has no dependency list); "other" for any other kind of custom object
 *  (big object `__b`, external object `__x` and so on), which was not checked. A field is judged by its object and its own name. */
export function coverage(target) {
  if (target.kind !== "field" && target.kind !== "object") return "standard";
  const o = splitApiName(target.object);
  if (o.other) return "other";
  if (target.kind === "object") return o.custom ? "yes" : "standard";
  const f = splitApiName(target.field);
  return f.custom ? "yes" : "standard";
}

export const covered = (target) => coverage(target) === "yes";

/** What to answer without any query, or null when the lists must be read. */
export function unreadResult(target) {
  const c = coverage(target);
  return c === "yes" ? null : { status: c === "other" ? "unsupported" : "standard" };
}

async function firstId(api, soql, ok) {
  const { records } = await api.query(soql, { tooling: true });
  const id = records[0]?.Id;
  return id && ok(id) ? id : "";
}

const lookupQuery = (ids) => `SELECT Id, SourceFieldDefinitionId FROM LookupFilter WHERE Id IN (${ids.map(soqlString).join(", ")})`;
const flowQuery = (ids) => `SELECT Id, DefinitionId, Definition.DeveloperName FROM Flow WHERE Id IN (${ids.map(soqlString).join(", ")})`;

const idsOf = (items, type) => [...new Set(items.filter((i) => i.MetadataComponentType === type).map((i) => String(i.MetadataComponentId)))].filter((i) => ID.test(i));

/** Which object each field, validation rule and lookup filter in the list is on: {<component Id>: {api, label}}. A failure is soft (returns {failed: true}). */
async function readObjects(api, items) {
  const objectOf = {};
  let failed = false;
  for (const [type, sobject] of [["CustomField", "CustomField"], ["ValidationRule", "ValidationRule"], ["LookupFilter", "LookupFilter"]]) {
    for (const part of chunk(idsOf(items, type), 200)) {
      try {
        if (type === "LookupFilter") {
          // the filter is on the object that holds the lookup field: SourceFieldDefinitionId reads "Opportunity.Account"; a custom object there is an 01I Id, which is left out
          const { records } = await api.query(lookupQuery(part), { tooling: true });
          for (const r of records) {
            const obj = String(r.SourceFieldDefinitionId || "").split(".")[0];
            if (/^[A-Za-z][A-Za-z0-9_]*$/.test(obj) && !isObjectId(obj)) objectOf[r.Id] = { api: obj, label: obj };
          }
          continue;
        }
        const { records } = await api.query(labelQuery(sobject, part), { tooling: true });
        for (const r of records) {
          const e = r.EntityDefinition;
          if (e) objectOf[r.Id] = { api: e.QualifiedApiName || "", label: e.Label || e.QualifiedApiName || "" };
        }
      } catch { failed = true; }
    }
  }
  return { objectOf, failed };
}

/** Which flow each Flow row belongs to: {<301 version Id>: {defId, apiName}}. Salesforce lists every saved version of a flow as its own row.
 *  A failure is soft: the page then joins versions by name. */
async function readFlowDefs(api, items) {
  const flowDefOf = {};
  for (const part of chunk(idsOf(items, "Flow"), 200)) {
    try {
      const { records } = await api.query(flowQuery(part), { tooling: true });
      for (const r of records) if (r.DefinitionId) flowDefOf[r.Id] = { defId: String(r.DefinitionId), apiName: r.Definition?.DeveloperName || "" };
    } catch { /* names are used instead */ }
  }
  return flowDefOf;
}

/** The places that use `target` ({kind: "field" | "object", object, field}). Returns
 *  {status: "ok" | "standard" | "unsupported" | "notfound" | "failed", rows, objectOf, flowDefOf, capped, labelsFailed, error: {message, raw}}.
 *  Never throws: a failed read is status "failed". */
export async function readPlaces(api, target) {
  const skip = unreadResult(target);
  if (skip) return skip;
  try {
    let refId;
    if (target.kind === "object") {
      refId = await firstId(api, customObjectQuery(target.object), isObjectId);
    } else {
      let table = ACTIVITY_OBJECTS.includes(target.object) ? "Activity" : target.object; // Salesforce keeps these four's custom fields under "Activity"
      if (splitApiName(target.object).custom) { // __c, __mdt and __e objects: a field's TableEnumOrId is the object's 01I Id
        table = await firstId(api, customObjectQuery(target.object), isObjectId);
        if (!table) return { status: "notfound" };
      }
      refId = await firstId(api, customFieldQuery(table, target.field), isFieldId);
    }
    if (!refId) return { status: "notfound" };
    const { records } = await api.query(dependencyQuery(refId), { tooling: true });
    const { objectOf, failed } = await readObjects(api, records);
    const flowDefOf = await readFlowDefs(api, records);
    return { status: "ok", rows: records, objectOf, flowDefOf, capped: records.length >= LIST_LIMIT, labelsFailed: failed };
  } catch (e) {
    return { status: "failed", error: { message: e?.message || String(e), raw: e?.status === 401 ? "" : e?.message || String(e) }, auth: e?.status === 401 };
  }
}

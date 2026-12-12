// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Field list for Excel": reads from Salesforce. GET only, through SfApi (describeGlobal, describe and one SELECT on
// FieldDefinition per object). Every read first awaits useNewestVersion(api), so fields only the org's newest API version
// has are listed (Salesforce silently leaves them out of an older version's answer).
//
// Facts checked read-only in a developer org (2026-12-12):
//  - the object's describe lists every field (compound parts such as BillingStreet included); it holds label, type, size, required
//    setting, help text (inlineHelpText) and picklist values (active ones only);
//  - FieldDefinition (data API, filtered by EntityDefinition.QualifiedApiName) gives Description, LastModifiedDate, LastModifiedBy.Name and
//    SecurityClassification for custom fields, and null for standard fields; it does NOT list compound parts or many system fields
//    (User has 192 described fields and 76 definitions), and has a few the describe lacks (UserRecordAccessId);
//  - FieldDefinition does not support queryMore, so one object per query (a whole answer comes back in one batch);
//  - the Tooling API's FieldDefinition also lists hidden internal fields the describe does not, so it is not used.

import { useNewestVersion, soqlString } from "../../shared/sfconn.js";
import { buildRows, definitionsFrom, isApiName } from "./field-list-logic.js";

export const IN_FLIGHT = 4; // objects read at once

/** A plain message and the raw text for the folded "Technical details". `e.status === 401` is the session message. */
export function plainProblem(e, what) {
  const raw = String(e?.detail || e?.message || e || "");
  if (e?.status === 401) return { message: "Your Salesforce session has expired. Reload the Salesforce tab, then try again.", raw, auth: true };
  if (e?.status === 403) return { message: `You may not be allowed to read ${what}.`, raw };
  if (e?.status === 404) return { message: `Salesforce does not have ${what}, or it is not visible to you.`, raw };
  if (e && e.name === "TypeError") return { message: `${what[0].toUpperCase()}${what.slice(1)} could not be read: Salesforce could not be reached. Check your connection and the Salesforce tab, then try again.`, raw };
  return { message: `${what[0].toUpperCase()}${what.slice(1)} could not be read.`, raw };
}

/** Every object of the org: `[{api, label, custom}]`. */
export async function readObjectList(api) {
  await useNewestVersion(api);
  const g = await api.describeGlobal();
  return (g.sobjects || [])
    .filter((o) => o && isApiName(o.name))
    .map((o) => ({ api: o.name, label: String(o.label || o.name), custom: !!o.custom }));
}

/** The FieldDefinition rows of one object: `{state: "ok", byName}` or `{state: "failed", problem, raw}`. A partial answer counts as failed. */
export async function readDefinitions(api, objectApi) {
  if (!isApiName(objectApi)) return { state: "failed", problem: "The object name is not a plain API name.", raw: objectApi };
  const soql = "SELECT QualifiedApiName, Label, DataType, Description, LastModifiedDate, LastModifiedBy.Name, SecurityClassification"
    + ` FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = ${soqlString(objectApi)}`;
  try {
    const r = await api.query(soql);
    if (Number.isFinite(r.totalSize) && r.records.length < r.totalSize) {
      return { state: "failed", problem: "Salesforce gave only part of the descriptions.", raw: `${r.records.length} of ${r.totalSize} rows` };
    }
    return { state: "ok", byName: definitionsFrom(r.records) };
  } catch (e) {
    if (e?.status === 401) throw e;
    const p = plainProblem(e, "the field descriptions and change dates");
    return { state: "failed", problem: p.message, raw: p.raw };
  }
}

/** One object: describe and definitions together. Returns `{summary, rows}`; only a 401 throws. */
export async function readOne(api, obj) {
  const [d, defs] = await Promise.all([
    api.describe(obj.api).then((value) => ({ value }), (error) => ({ error })),
    readDefinitions(api, obj.api),
  ]);
  if (d.error) {
    if (d.error.status === 401) throw d.error;
    const p = plainProblem(d.error, "the fields of this object");
    return { summary: { api: obj.api, label: obj.label, state: "failed", fields: 0, problem: p.message, raw: p.raw }, rows: [] };
  }
  const rows = buildRows(obj, d.value, defs);
  return {
    summary: {
      api: obj.api, label: obj.label, state: "ok", fields: rows.length,
      defsFailed: defs.state !== "ok",
      defsProblem: defs.state === "ok" ? "" : defs.problem,
      defsRaw: defs.state === "ok" ? "" : defs.raw,
    },
    rows,
  };
}

/** Read the chosen objects, `IN_FLIGHT` at a time. `control.cancel = true` stops starting new ones.
 *  Returns `{objects, rows, apiVersion, versionListFailed, cancelled}` with the objects in the order they were chosen. Nothing is left out. */
export async function readFields(api, objects, { control = { cancel: false }, onProgress = () => {} } = {}) {
  await useNewestVersion(api);
  const results = new Array(objects.length).fill(null);
  let next = 0;
  let done = 0;
  async function worker() {
    for (;;) {
      if (control.cancel) return;
      const i = next++;
      if (i >= objects.length) return;
      results[i] = await readOne(api, objects[i]);
      done++;
      onProgress({ done, total: objects.length, label: objects[i].label });
    }
  }
  await Promise.all(Array.from({ length: Math.min(IN_FLIGHT, objects.length) }, worker));
  const read = results.filter(Boolean);
  const cancelled = !!control.cancel && read.length < objects.length;
  const rows = [];
  for (const r of read) for (const row of r.rows) rows.push(row);
  return { objects: read.map((r) => r.summary), rows, apiVersion: api.apiVersion, versionListFailed: !!api.versionListFailed, cancelled };
}

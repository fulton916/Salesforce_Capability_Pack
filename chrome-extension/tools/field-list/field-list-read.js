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
//  - for a field only FieldDefinition lists (UserRecordAccessId on five objects, Lead.CampaignId; 6 of 6 seen were lookups) the type is built from ValueTypeId,
//    ExtraTypeInfo, ReferenceTo and IsCalculated (not translated); DataType is not asked for, because it comes back in the org's language ("Reference(Campagne)");
//  - FieldDefinition does not support queryMore, so one object per query (a whole answer comes back in one batch);
//  - the Tooling API's FieldDefinition also lists hidden internal fields the describe does not, so it is not used.
//
// Counting how many records have a value (issue 144) is also GET only, through api.query: `SELECT COUNT() FROM <Object>` for the number of
// records, then `SELECT COUNT(A) c0, COUNT(B) c1 ... FROM <Object>` for the fields, COUNT_BATCH fields per query, then one `SELECT COUNT() ... WHERE
// f = true` per checkbox and `WHERE f != null` per field that is filterable but not aggregatable (see readCounts). Checked read-only in a
// developer org (2026-12-13): a field can be counted exactly when its describe says `aggregatable: true` (40 of 40 refused had false; every
// true one answered, 1,525 queryable objects described); a refused field fails the WHOLE query (MALFORMED_QUERY "does not support aggregate
// operator COUNT"), which is why a refused batch is split and tried again.

import { useNewestVersion, soqlString, chunk } from "../../shared/sfconn.js";
import { buildRows, classifyCountError, definitionsFrom, isApiName, notAskedWords } from "./field-list-logic.js";

export const IN_FLIGHT = 4; // objects read at once
export const COUNT_BATCH = 50; // fields in one COUNT query (74 in one query worked live; 50 keeps the address short)
export const GIVE_UP_AFTER = 3; // failures in a row about the object or the connection (not one field) after which the rest is not tried
export const GIVE_UP_AFTER_UNKNOWN = 8; // the same for an error this page does not know; enough levels to find one bad field in a batch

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
  const soql = "SELECT QualifiedApiName, Label, ValueTypeId, ExtraTypeInfo, ReferenceTo, IsCalculated, Description, LastModifiedDate, LastModifiedBy.Name, SecurityClassification"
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
      api: obj.api, label: obj.label, state: "ok", fields: rows.length, queryable: d.value.queryable !== false,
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

// ---------- how many records have a value (issue 144) ----------

const cellFailed = (p) => ({ state: "failed", problem: p.message, raw: p.raw });

/** The batch question: "SELECT COUNT(A) c0, COUNT(B) c1 FROM Object" for these rows. */
export const countSoql = (objectApi, rows) => `SELECT ${rows.map((r, i) => `COUNT(${r.api}) c${i}`).join(", ")} FROM ${objectApi}`;

/** The one-field question for a checkbox (the records where it is checked) or a field that cannot be aggregated (the records where it is not empty). */
export const countOneSoql = (objectApi, row) => `SELECT COUNT() FROM ${objectApi} WHERE ${row.api} ${row.count.kind === "checkbox" ? "= true" : "!= null"}`;

/** Count how many records have a value (or, for a checkbox, are checked) in each field of one object.
 *  `obj` is `{api, label, queryable}`, `rows` the fields (of any objects; only this object's are used). Returns
 *  `{total, cells, stopped, gaveUp}`: `total` is `{state: "ok", n}` or `{state: "failed", problem, raw}`, `cells` a Map from lower-case field API name
 *  to a cell (see `countCell` in the logic file), every field of the object has one, `stopped` is true when Stop ended it early and `gaveUp` is the plain
 *  problem when the rest was not tried because the object or the connection kept failing.
 *  Fields that cannot be counted (`row.count.can` false) are never asked. Ordinary fields go first in batches (`COUNT(A) c0, ...`); a refused batch is
 *  split in halves and tried again, down to one field, so one bad field does not hide the others and the bad one gets its own reason. Then each
 *  checkbox (`WHERE f = true`) and each field Salesforce cannot aggregate but can filter on (`WHERE f != null`) is asked on its own. A failure that is
 *  about the object or the connection (a timeout, no access) is not tried further after GIVE_UP_AFTER in a row: the fields asked in that last question
 *  are `failed` with the reason, the fields never asked are `notasked` (their own words), none is left blank. Only a 401 throws.
 *  `onProgress({done, total, stage})` tells how many of the fields to count are settled. Queries go one at a time. */
export async function readCounts(api, obj, rows, { control = { cancel: false }, onProgress = () => {}, batchSize = COUNT_BATCH } = {}) {
  await useNewestVersion(api);
  const mine = rows.filter((r) => r.object === obj.api);
  const cells = new Map();
  const key = (r) => String(r.api).toLowerCase();
  const todo = []; // asked in batches
  const singles = []; // asked one by one
  for (const r of mine) {
    if (!r.count.can) cells.set(key(r), { state: "type", why: r.count.why });
    else if (!isApiName(r.api)) cells.set(key(r), cellFailed({ message: "The field name is not a plain API name, so it was not put in a query.", raw: r.api }));
    else if (r.count.kind === "ok") todo.push(r);
    else singles.push(r);
  }
  const all = [...todo, ...singles];
  const result = { total: null, cells, stopped: false, gaveUp: null };
  const settle = () => onProgress({ done: all.filter((r) => cells.has(key(r))).length, total: all.length, stage: "fields" });
  const stopAll = (list) => { for (const r of list) if (!cells.has(key(r))) cells.set(key(r), { state: "stopped" }); result.stopped = true; };

  // 1. the number of records
  if (!isApiName(obj.api)) {
    result.total = { state: "failed", problem: "The object name is not a plain API name, so it was not put in a query.", raw: obj.api };
    for (const r of all) cells.set(key(r), cellFailed({ message: result.total.problem, raw: obj.api }));
    return result;
  }
  if (obj.queryable === false) {
    const problem = "Salesforce does not let records of this object be queried, so they cannot be counted.";
    result.total = { state: "failed", problem, raw: "" };
    for (const r of all) cells.set(key(r), cellFailed({ message: problem, raw: "" }));
    return result;
  }
  if (control.cancel) { stopAll(all); result.total = { state: "failed", problem: "Not read (stopped).", raw: "" }; return result; }
  onProgress({ done: 0, total: all.length, stage: "total" });
  let wide = 0; // failures in a row about the object or the connection
  const giveUpAt = (p) => (p.kind === "other" ? GIVE_UP_AFTER_UNKNOWN : GIVE_UP_AFTER);
  try {
    const r = await api.query(`SELECT COUNT() FROM ${obj.api}`);
    if (!Number.isFinite(r.totalSize)) throw new Error("Salesforce gave no number of records.");
    result.total = { state: "ok", n: r.totalSize };
  } catch (e) {
    const p = classifyCountError(e, "object");
    if (p.kind === "session") throw e;
    result.total = { state: "failed", problem: p.message, raw: p.raw };
    if (p.wide) wide++;
  }
  if (result.total.state === "ok" && result.total.n === 0) {
    for (const r of all) cells.set(key(r), { state: "norecords" });
    settle();
    return result;
  }
  const giveUp = (p, asked, notAsked) => {
    result.gaveUp = p;
    for (const r of asked) cells.set(key(r), cellFailed(p));
    for (const r of notAsked) if (!cells.has(key(r))) cells.set(key(r), { state: "notasked", problem: notAskedWords(p), raw: p.raw });
  };

  // 2. the ordinary fields, in batches; a refused batch is split in halves
  const stack = chunk(todo, Math.max(1, batchSize)).reverse(); // the first batch is on top
  settle();
  while (stack.length) {
    if (control.cancel) { stopAll([...stack.flat(), ...singles]); break; }
    const batch = stack.pop();
    try {
      const res = await api.query(countSoql(obj.api, batch));
      const rec = (res.records || [])[0] || {};
      batch.forEach((r, i) => {
        const v = rec[`c${i}`];
        cells.set(key(r), Number.isFinite(v) ? { state: "counted", n: v } : cellFailed({ message: "Salesforce gave no number for this field.", raw: JSON.stringify(rec).slice(0, 300) }));
      });
      wide = 0;
    } catch (e) {
      const p = classifyCountError(e, "field");
      if (p.kind === "session") throw e;
      if (p.wide) wide++; else wide = 0;
      if (p.wide && wide >= giveUpAt(p)) {
        giveUp(p, batch, [...stack.flat(), ...singles]);
        stack.length = 0;
      } else if (batch.length === 1) {
        cells.set(key(batch[0]), cellFailed(p));
      } else {
        const half = Math.ceil(batch.length / 2);
        stack.push(batch.slice(half), batch.slice(0, half)); // the first half is tried next
      }
    }
    settle();
  }

  // 3. the checkboxes and the fields that can only be filtered on, one question each
  for (let i = 0; i < singles.length; i++) {
    if (result.gaveUp) break;
    const r = singles[i];
    if (cells.has(key(r))) continue; // already settled (Stop)
    if (control.cancel) { stopAll(singles.slice(i)); break; }
    try {
      const res = await api.query(countOneSoql(obj.api, r));
      cells.set(key(r), Number.isFinite(res.totalSize) ? { state: "counted", n: res.totalSize, how: r.count.kind === "checkbox" ? "checked" : "value" } : cellFailed({ message: "Salesforce gave no number for this field.", raw: "" }));
      wide = 0;
    } catch (e) {
      const p = classifyCountError(e, "field");
      if (p.kind === "session") throw e;
      if (p.wide) wide++; else wide = 0;
      if (p.wide && wide >= GIVE_UP_AFTER) giveUp(p, [r], singles.slice(i + 1));
      else cells.set(key(r), cellFailed(p));
    }
    settle();
  }
  return result;
}

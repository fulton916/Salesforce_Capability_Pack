// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Edit a related list": the reads. GET only, through SfApi: the record the lists belong to, its related lists (UI API), one list's columns (UI API),
// the child object's describe, the rows (one query), a count, and the names of the records the rows point to. Nothing is written or stored.
// Records are read with queries only: a record GET by Id would change the person's "Recently viewed".
import { soqlString, chunk, useNewestVersion } from "../../shared/sfconn.js";
import { looksLikeId } from "../../shared/recordid.js";
import { NAME_RE, MASTER_RECORD_TYPE_ID } from "../../shared/field-edit-logic.js";
import { safeListId, safeName, buildRowsQuery, buildCountQuery } from "./related-edit-logic.js";

/** A problem to tell the person in plain words (not an expired login or a lost connection: those are thrown as they are). */
export class PlainError extends Error {
  constructor(message, raw = "") { super(message); this.plain = message; this.raw = raw; }
}
const stop = (e) => e?.status === 401 || !e?.status;

/** The record whose lists are wanted: {id, object: {name, label}, name, recordTypeId, describe}. Throws PlainError or (login, connection) the raw error. */
export async function readParent(api, id) {
  await useNewestVersion(api);
  const objects = (await api.describeGlobal()).sobjects || [];
  const target = objects.find((o) => o.keyPrefix === id.slice(0, 3));
  if (!target || !NAME_RE.test(target.name)) throw new PlainError("No object that you can read uses the start of that Id, so it is not the Id of a record in this org.");
  let describe;
  try { describe = await api.describe(target.name); } catch (e) { if (stop(e)) throw e; throw new PlainError(`Salesforce did not let this page read ${target.label} records.`, e.message); }
  const nameField = (describe.fields || []).find((f) => f.nameField === true)?.name;
  const hasRt = (describe.fields || []).some((f) => f.name === "RecordTypeId");
  const select = ["Id", nameField && NAME_RE.test(nameField) ? nameField : "", hasRt ? "RecordTypeId" : ""].filter(Boolean);
  try {
    const { records } = await api.query(`SELECT ${select.join(", ")} FROM ${target.name} WHERE Id = ${soqlString(id)} LIMIT 1`);
    const r = records[0];
    if (!r) throw new PlainError(`Salesforce found no ${target.label} record with that Id that you can see.`);
    return { id: r.Id, object: { name: target.name, label: target.label }, name: String(r[nameField] ?? r.Id), recordTypeId: typeof r.RecordTypeId === "string" && r.RecordTypeId ? r.RecordTypeId : MASTER_RECORD_TYPE_ID, describe };
  } catch (e) {
    if (e instanceof PlainError || stop(e)) throw e;
    if (e?.errorCode === "MALFORMED_ID" || /invalid ID/i.test(e?.message || "")) throw new PlainError("Salesforce says that is not a valid record Id. Check it for a typo (an Id of 15 characters is case sensitive).", e.message);
    throw new PlainError(`Salesforce did not let this page read that ${target.label} record.`, e.message);
  }
}

const listsPath = (api, object, rt) => `/services/data/v${api.apiVersion}/ui-api/related-list-info/${object}?recordTypeId=${rt}`;
/** The related lists of an object (UI API): the relatedLists[] array. */
export async function readLists(api, object, recordTypeId) {
  if (!NAME_RE.test(object) || !looksLikeId(recordTypeId)) throw new PlainError("The record could not be asked about its lists.");
  try {
    const body = await api.get(listsPath(api, object, recordTypeId));
    return Array.isArray(body?.relatedLists) ? body.relatedLists : [];
  } catch (e) {
    if (stop(e)) throw e;
    throw new PlainError("Salesforce did not give the related lists of this record.", e.message);
  }
}

/** One list's columns and order (UI API). {info} or {unsupported: true} when Salesforce says it does not describe this kind of list (400 INVALID_TYPE). */
export async function readListInfo(api, object, listId, recordTypeId) {
  if (!NAME_RE.test(object) || !safeListId(listId) || !looksLikeId(recordTypeId)) throw new PlainError("That list name is not a plain name.");
  try {
    const body = await api.get(`/services/data/v${api.apiVersion}/ui-api/related-list-info/${object}/${listId}?recordTypeId=${recordTypeId}`);
    return { info: body || {} };
  } catch (e) {
    if (stop(e)) throw e;
    if (e?.status === 400 && e?.errorCode === "INVALID_TYPE") return { unsupported: true };
    throw new PlainError("Salesforce did not give the columns of this list.", e.message);
  }
}

/** Describes of the objects the lists are about, only for the names in `names` (the caller leaves out those judged by name alone). Map(name -> describe or null). */
export async function readDescribes(api, names) {
  const out = new Map();
  await Promise.all([...new Set(names)].filter((n) => NAME_RE.test(n)).map(async (n) => {
    try { out.set(n, await api.describe(n)); } catch (e) { if (stop(e)) throw e; out.set(n, null); }
  }));
  return out;
}

/** The rows of the list: ONE query (see buildRowsQuery). Returns the records (at most 201). */
export async function readRows(api, args) {
  const q = buildRowsQuery(args);
  try { return { records: (await api.query(q)).records, query: q }; } catch (e) {
    if (stop(e)) throw e;
    throw new PlainError("Salesforce could not read the rows of this list.", `${e.message}\n${q}`);
  }
}
/** How many rows the list has in all, or null when that cannot be read. */
export async function readCount(api, args) {
  try { const n = await api.count(buildCountQuery(args)); return Number.isInteger(n) ? n : null; } catch { return null; }
}

/** The parent record's values that a copy would take (one query). Throws PlainError when Salesforce cannot answer or gives no record. */
export async function readParentValues(api, object, id, names) {
  const select = [...new Set(["Id", ...names])];
  if (!safeName(object) || object.includes(".") || !looksLikeId(id) || !select.every((n) => safeName(n) && !n.includes("."))) throw new PlainError("A name or Id is not plain.");
  let records;
  try { ({ records } = await api.query(`SELECT ${select.join(", ")} FROM ${object} WHERE Id = ${soqlString(id)} LIMIT 1`)); } catch (e) {
    if (stop(e)) throw e;
    throw new PlainError("Salesforce could not read this record's values, so nothing can be copied from it.", e.message);
  }
  if (!records[0]) throw new PlainError("Salesforce gave no record to copy from (it may be deleted, or you can no longer see it), so nothing can be copied.");
  return records[0];
}

/** What matters about an owner before copying it: {name, active (a user), queueOk (a queue: may it own records of `childObject`)}.
 *  Each is null when it could not be read, never guessed. Throws only for an expired login or a lost connection. */
export async function readOwner(api, ownerId, childObject) {
  const out = { name: null, active: null, queueOk: null };
  if (!looksLikeId(ownerId) || !NAME_RE.test(childObject)) return out;
  const one = async (soql) => { try { return (await api.query(soql)).records; } catch (e) { if (stop(e)) throw e; return null; } };
  if (ownerId.startsWith("00G")) {
    out.name = (await one(`SELECT Id, Name FROM Group WHERE Id = ${soqlString(ownerId)} LIMIT 1`))?.[0]?.Name ?? null;
    const may = await one(`SELECT Id FROM QueueSobject WHERE QueueId = ${soqlString(ownerId)} AND SobjectType = ${soqlString(childObject)} LIMIT 1`);
    out.queueOk = may ? may.length > 0 : null;
  } else {
    const u = (await one(`SELECT Id, Name, IsActive FROM User WHERE Id = ${soqlString(ownerId)} LIMIT 1`))?.[0];
    out.name = u?.Name ?? null;
    out.active = typeof u?.IsActive === "boolean" ? u.IsActive : null;
  }
  return out;
}

/** The edited rows as Salesforce has them now (for the check before a preview, and before a copy): Map(first 15 characters of the Id -> record). Reads in chunks of 100 Ids.
 *  `names`: the fields to read (plain API names only). Throws PlainError when Salesforce cannot answer, so the caller never goes on without the check. */
export async function readEditedRows(api, object, ids, names, failed = "Salesforce could not say whether these rows were changed since this page read them, so nothing was reviewed.") {
  if (!safeName(object) || object.includes(".")) throw new PlainError("The object name is not a plain API name.");
  const select = [...new Set(names)];
  if (!select.length || !select.every((n) => safeName(n) && !n.includes("."))) throw new PlainError("A field name is not a plain API name.");
  if (!ids.every(looksLikeId)) throw new PlainError("A record Id is not a Salesforce Id.");
  const out = new Map();
  for (const part of chunk(ids, 100)) {
    try {
      const { records } = await api.query(`SELECT ${select.join(", ")} FROM ${object} WHERE Id IN (${part.map(soqlString).join(", ")})`);
      for (const r of records) out.set(String(r.Id).slice(0, 15), r);
    } catch (e) {
      if (stop(e)) throw e;
      throw new PlainError(failed, e.message);
    }
  }
  return out;
}

/** The names of records that rows point to (lookups): Map(first 15 characters of the Id -> name). A record whose name cannot be read is left out. */
export async function readNames(api, ids) {
  const out = new Map();
  if (!ids.length) return out;
  let objects;
  try { objects = (await api.describeGlobal()).sobjects || []; } catch (e) { if (stop(e)) throw e; return out; }
  const byPrefix = new Map();
  for (const id of ids) { if (!looksLikeId(id)) continue; const o = objects.find((x) => x.keyPrefix === id.slice(0, 3)); if (o && NAME_RE.test(o.name)) byPrefix.set(o.name, [...(byPrefix.get(o.name) || []), id]); }
  for (const [obj, list] of byPrefix) {
    try {
      const nameField = ((await api.describe(obj)).fields || []).find((f) => f.nameField === true)?.name;
      if (!nameField || !NAME_RE.test(nameField)) continue;
      for (const part of chunk(list, 100)) {
        const { records } = await api.query(`SELECT Id, ${nameField} FROM ${obj} WHERE Id IN (${part.map(soqlString).join(", ")})`);
        for (const r of records) out.set(String(r.Id).slice(0, 15), String(r[nameField] ?? r.Id));
      }
    } catch (e) { if (stop(e)) throw e; }
  }
  return out;
}

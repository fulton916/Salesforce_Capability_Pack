// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "All fields of this record": the reads. GET only, through SfApi: the list of objects, one describe, the record
// itself and one SELECT per linked object to name the lookups. The record is read with a query only
// (SELECT FIELDS(ALL), or explicit field names when Salesforce refuses that): a record GET (/sobjects/<Object>/<Id>)
// would set the record's LastViewedDate and change the person's "Recently viewed", and this page must not.
// Nothing is written or stored.
import { soqlString, chunk, useNewestVersion } from "../../shared/sfconn.js";
import { PlainError, lookupTargets } from "./record-fields-logic.js";
import { NAME_RE } from "../../shared/field-edit-logic.js";
import { looksLikeId } from "../../shared/recordid.js";

const NAME_BATCH = 100; // Ids per name query
const MAX_ENCODED_QUERY = 9000; // the encoded address of one record query stays well under Salesforce's 16,384 characters

const recordQuery = (select, obj, id) => `SELECT ${select} FROM ${obj} WHERE Id = ${soqlString(id)} LIMIT 1`;
const queryUrl = (api, soql) => `/services/data/v${api.apiVersion}/query/?q=${encodeURIComponent(soql)}`;

/** The field names split into groups whose query address stays under MAX_ENCODED_QUERY characters (Id is added to each). */
export function splitFields(api, obj, id, names) {
  const parts = [];
  let cur = [];
  const fits = (list) => queryUrl(api, recordQuery(["Id", ...list].join(", "), obj, id)).length <= MAX_ENCODED_QUERY;
  for (const n of names) {
    if (cur.length && !fits([...cur, n])) { parts.push(cur); cur = []; }
    cur.push(n);
  }
  if (cur.length) parts.push(cur);
  return parts;
}

/** Salesforce's answer to a query with a malformed Id (checked live: 400, INVALID_QUERY_FILTER_OPERATOR, "invalid ID field"). */
const isMalformedId = (e) => e?.errorCode === "MALFORMED_ID" || (e?.errorCode === "INVALID_QUERY_FILTER_OPERATOR" && /invalid ID/i.test(e?.message || ""));

/** Read one record with queries only. Returns {record|null, notReturned: [field names]}; throws for a login that expired or a lost
 *  connection, and a PlainError for an Id or object that cannot be read. record is null when no row came back. */
async function queryRecord(api, obj, id, fieldNames, what) {
  const say = (e) => {
    if (isMalformedId(e)) return new PlainError("Salesforce says this is not a valid record Id. Check it for a typo or a missing or wrong ending (an Id of 15 characters is case sensitive).", e.message);
    if (e?.status === 403) return new PlainError(`Salesforce did not let you read this ${obj.label} record. Your profile or permissions do not allow it.`, e.message);
    if (e?.errorCode === "INVALID_TYPE") return new PlainError(`${what} records cannot be read this way: Salesforce does not let this page query them.`, e.message);
    return null;
  };
  const stop = (e) => e?.status === 401 || !e?.status; // an expired login or a lost connection stops the whole read
  try {
    const { records } = await api.query(recordQuery("FIELDS(ALL)", obj.name, id));
    return { record: records[0] || null, notReturned: [] };
  } catch (e) {
    if (stop(e)) throw e;
    const plain = say(e);
    if (plain) throw plain;
    // Salesforce refused FIELDS(ALL) for this object: ask for the fields by name, in as many queries as the address needs.
  }
  const parts = splitFields(api, obj.name, id, fieldNames.filter((n) => n !== "Id"));
  let record = null;
  let answered = false;
  const notReturned = [];
  let firstError = null;
  for (const part of parts) {
    try {
      const { records } = await api.query(recordQuery(["Id", ...part].join(", "), obj.name, id));
      answered = true;
      if (records[0]) record = { ...(record || {}), ...records[0] };
    } catch (e) {
      if (stop(e)) throw e;
      const plain = say(e);
      if (plain) throw plain;
      firstError = firstError || e;
      notReturned.push(...part);
    }
  }
  if (!answered) throw new PlainError(`${what} records cannot be read this way: Salesforce did not return their fields to this page.`, firstError?.message || "");
  return { record, notReturned };
}

/** Name the lookups of one record. Returns {links: {id: {object, objectLabel, name, state}}, problems: [{what, raw}]}.
 *  state: "read" (name found), "blank" (the record has no name), "missing" (the record could not be found or seen), "failed" (the read failed). */
async function readLinks(api, fields, record, objects, progress) {
  const byPrefix = new Map(objects.filter((o) => o.keyPrefix).map((o) => [o.keyPrefix, o]));
  const { byObject, unresolved } = lookupTargets(fields, record, (p) => byPrefix.get(p)?.name);
  const labelOf = (name) => objects.find((o) => o.name === name)?.label || name;
  const links = {};
  const problems = [];
  for (const id of unresolved) links[id] = { object: "", objectLabel: "", name: null, state: "failed" };
  await Promise.all([...byObject].map(async ([obj, ids]) => {
    const base = { object: obj, objectLabel: labelOf(obj), name: null };
    const fail = (e, what) => {
      for (const id of ids) links[id] = { ...base, state: "failed" };
      problems.push({ what: `${what} (${labelOf(obj)})`, raw: e instanceof Error ? e.message : String(e) });
    };
    try {
      const d = await api.describe(obj);
      const nameField = (d.fields || []).find((f) => f.nameField)?.name;
      if (!nameField || !NAME_RE.test(nameField)) return fail("no name field", "This kind of record has no name to show");
      for (const part of chunk(ids, NAME_BATCH)) {
        const { records } = await api.query(`SELECT Id, ${nameField} FROM ${obj} WHERE Id IN (${part.map(soqlString).join(",")})`);
        const found = new Map(records.map((r) => [r.Id, r[nameField]]));
        for (const id of part) {
          const hit = [...found].find(([k]) => k === id || k.slice(0, 15) === id.slice(0, 15));
          links[id] = !hit ? { ...base, state: "missing" } : hit[1] ? { ...base, name: String(hit[1]), state: "read" } : { ...base, state: "blank" };
        }
      }
    } catch (e) {
      if (e?.status === 401) throw e; // an expired login stops the whole read
      fail(e, "The names could not be read");
    }
    progress?.(`Named the linked ${labelOf(obj)} records`);
  }));
  return { links, problems };
}

/** After "not found": was the record deleted (is it in the Recycle Bin)? False when that cannot be told. */
async function isDeleted(api, obj, id) {
  try {
    const q = `SELECT Id FROM ${obj} WHERE Id = ${soqlString(id)} AND IsDeleted = true`;
    const page = await api.get(`/services/data/v${api.apiVersion}/queryAll/?q=${encodeURIComponent(q)}`);
    return (page.records || []).length > 0;
  } catch (e) {
    if (e?.status === 401) throw e;
    return false;
  }
}

/** Read every field of one record. `id` is a 15 or 18 character Id.
 *  Returns {id, object: {name, label}, fields, record, links, problems, notReturned, readAt}.
 *  notReturned: the fields whose query failed (shown as "Not returned by Salesforce"); the rest of the record is still shown.
 *  Throws PlainError for the cases we can explain (unknown Id, an object that cannot be read this way, no access,
 *  deleted, not found) and the original error for an expired login (401) or a lost connection. */
export async function readRecord(api, id, { progress } = {}) {
  if (!looksLikeId(id)) throw new PlainError("That is not a record Id.");
  await useNewestVersion(api); // before the first versioned read (the describe cache is not keyed by version): fields only the newest version has are then listed
  progress?.("Finding which object this Id belongs to…");
  const objects = (await api.describeGlobal()).sobjects || [];
  const prefix = id.slice(0, 3);
  const obj = objects.find((o) => o.keyPrefix === prefix);
  if (!obj) {
    throw new PlainError(`No object that you can read in this org uses the Id prefix "${prefix}". The Id may belong to another org, or to an object you are not allowed to read.`);
  }
  const what = obj.label === obj.name ? obj.name : `${obj.label} (${obj.name})`; // never "Account (Account)"
  if (!NAME_RE.test(obj.name) || obj.retrieveable === false) {
    throw new PlainError(`${what} records cannot be read this way: Salesforce does not let this page read their fields.`);
  }
  progress?.(`Reading the fields of ${obj.label}…`);
  let describe;
  try { describe = await api.describe(obj.name); } catch (e) {
    if (e?.status === 401 || !e?.status) throw e;
    throw new PlainError(`${what} records cannot be read this way: Salesforce did not give this page the list of its fields.`, e.message);
  }
  const fields = (describe.fields || []).filter((f) => NAME_RE.test(f.name || ""));
  progress?.("Reading the record…");
  const { record, notReturned } = await queryRecord(api, obj, id, fields.map((f) => f.name), what);
  if (!record) {
    if (await isDeleted(api, obj.name, id)) throw new PlainError(`This ${obj.label} record was deleted. It may still be in the Recycle Bin.`);
    throw new PlainError(`Salesforce found no ${obj.label} record with this Id that you can see. The Id may have a typo, the record may be deleted for good, or you may not be allowed to see it.`);
  }
  progress?.("Naming the linked records…");
  const { links, problems } = await readLinks(api, fields, record, objects, progress);
  return { id: typeof record.Id === "string" ? record.Id : id, object: { name: obj.name, label: obj.label }, fields, record, links, problems, notReturned, versionUnknown: api.versionListFailed === true, readAt: new Date() };
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Import or update records: the org reads. GET only, through SfApi (the object list, the object's description, and one query per 100 record Ids
// to see which of them exist). Nothing is sent from here; the save goes through shared/org-write.js (planUpdate) and shared/change-panel.js
// from the page. SOQL is built only from an object name that matches the plain-name pattern and from Ids that look like Ids.
import { soqlString, chunk } from "../../shared/sfconn.js";

const NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
const ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
export const IDS_PER_QUERY = 100;

/** Every object of the org: [{ name, label, custom, updateable, createable, keyPrefix }]. */
export async function readObjectList(api) {
  const g = await api.describeGlobal();
  return (g?.sobjects || []).filter((o) => o && typeof o.name === "string").map((o) => ({ name: o.name, label: o.label || o.name, custom: o.custom === true, updateable: o.updateable === true, createable: o.createable === true, queryable: o.queryable !== false, keyPrefix: o.keyPrefix || "" }));
}

/** The description of one object (the cached one of this page). */
export async function readDescribe(api, object) {
  if (!NAME.test(object)) throw new Error("Not a plain object name");
  return api.describe(object);
}

/** Which of these Ids exist (and can be seen): a Set of their first 15 characters. Reads in groups of 100, calls `progress(done, total)` after each,
 *  and stops early (returning null) when `isStale()` says another check has started. Ids that do not look like Ids are not asked about. */
export async function readExisting(api, object, ids, { progress, isStale } = {}) {
  if (!NAME.test(object)) throw new Error("Not a plain object name");
  const found = new Set();
  const good = [...new Set(ids.filter((i) => ID.test(i)))];
  let done = 0;
  for (const part of chunk(good, IDS_PER_QUERY)) {
    if (isStale?.()) return null;
    const { records } = await api.query(`SELECT Id FROM ${object} WHERE Id IN (${part.map(soqlString).join(", ")})`);
    if (isStale?.()) return null;
    for (const r of records) found.add(String(r.Id).slice(0, 15));
    done += part.length;
    progress?.(done, good.length);
  }
  return found;
}

/** For creating: which of the records the rows point to exist (and can be seen). `byObject`: Map(object name -> [Ids]) as `referencedIds` gives it. One read per 100 Ids and kind of
 *  record, nothing but SELECT. A Set of the first 15 characters of the Ids found, or null when `isStale()` says another check has started. */
export async function readReferenced(api, byObject, { progress, isStale } = {}) {
  const found = new Set();
  found.unchecked = []; // [{ object, why }]: kinds of record that could not be read (not queryable, or no access); their Ids are not in `found` and are not to be called missing
  const total = [...byObject.values()].reduce((n, ids) => n + ids.length, 0);
  let done = 0;
  for (const [object, ids] of byObject) {
    let part;
    try { part = await readExisting(api, object, ids, { isStale, progress: (d) => progress?.(done + d, total) }); }
    catch (e) { if (!kindCannotBeRead(e)) throw e; found.unchecked.push({ object, why: String(e?.message || e) }); done += ids.length; progress?.(done, total); continue; } // any other failure (connection, login) still stops the whole check
    if (part === null) return null;
    for (const k of part) found.add(k);
    done += ids.length;
  }
  return found;
}

const CANNOT_READ_CODES = new Set(["INVALID_TYPE", "INVALID_TYPE_FOR_OPERATION", "INSUFFICIENT_ACCESS", "INSUFFICIENT_ACCESS_OR_READONLY", "NOT_FOUND", "FORBIDDEN"]);
/** Whether a failed read says that records of this ONE kind cannot be read by this person (not queryable, no access): Salesforce answered 400, 403 or 404 with a code for that.
 *  A lost connection (no status), an expired login (401), a busy or broken server (5xx), a limit (REQUEST_LIMIT_EXCEEDED) and a query Salesforce could not read (MALFORMED_QUERY) are not. */
export function kindCannotBeRead(e) {
  const status = e?.status, code = String(e?.errorCode || "");
  if (status !== 400 && status !== 403 && status !== 404) return false;
  if (code) return CANNOT_READ_CODES.has(code);
  return status !== 400 && !/session|expired|limit/i.test(String(e?.message || ""));
}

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
  const total = [...byObject.values()].reduce((n, ids) => n + ids.length, 0);
  let done = 0;
  for (const [object, ids] of byObject) {
    const part = await readExisting(api, object, ids, { isStale, progress: (d) => progress?.(done + d, total) });
    if (part === null) return null;
    for (const k of part) found.add(k);
    done += ids.length;
  }
  return found;
}

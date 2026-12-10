// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Run a query (SOQL): the org reads. GET only, through SfApi: the query itself (read in steps, following nextRecordsUrl) and,
// for the suggestions, the list of objects and the fields of one object. The query text was already checked by checkQuery
// (query-logic.js) before anything here is called. Nothing is written, nothing is kept after the page closes.
// Every read first asks the org for its newest API version (useNewestVersion, once per page). Salesforce leaves out, without
// any sign, rows about objects that exist only in a newer version than the one asked for (seen: 1,972 of 2,000 FieldPermissions
// rows with the totalSize also 1,972), so the default 67.0 is not good enough.
import { useNewestVersion } from "../../shared/sfconn.js";
import { PAUSE_AT, MAX_ROWS } from "./query-logic.js";

const svc = (tooling) => (tooling ? "tooling/" : "");

/** The address of the first page of a query. */
export function queryPath(api, soql, tooling = false) {
  return `/services/data/v${api.apiVersion}/${svc(tooling)}query/?q=${encodeURIComponent(soql)}`;
}

/**
 * A reader for one query. `readMore` reads pages until `max` more rows are delivered (a page is split when it would pass
 * the limit; the rest is kept for the next call), the answer is complete, the person pressed Stop, a read failed, or the page
 * holds `maxRows` in all. It never throws for a failed read.
 *
 *   const r = createReader(api, soql, { tooling });
 *   const out = await r.readMore({ control, onPage(records, read, total) {...}, max });
 *
 * `control` is {stop, cancel}: `stop` keeps what was read and ends this call (a later call carries on from the same place);
 * `cancel` (a newer run started) delivers nothing more. The result is {status, read, total, error?} with status "complete",
 * "paused" (the limit for this call was reached and more exists), "stopped", "ceiling" (maxRows reached and more exists),
 * "failed" or "cancelled". `read` counts every row delivered so far, over all calls.
 */
export function createReader(api, soql, { tooling = false, maxRows = MAX_ROWS } = {}) {
  let url = null; // set at the first read, after the API version is known
  let started = false;
  let carry = [];
  let read = 0;
  let total = null;
  let finished = false;
  const more = () => carry.length > 0 || !started || (!finished && !!url);
  return {
    get read() { return read; },
    get total() { return total; },
    get hasMore() { return more(); },
    async readMore({ control = {}, onPage, max = PAUSE_AT } = {}) {
      let delivered = 0;
      const result = (status, extra = {}) => ({ status, read, total, ...extra });
      const deliver = (records) => {
        const room = Math.min(max - delivered, maxRows - read);
        const take = records.slice(0, Math.max(0, room));
        carry = records.slice(take.length);
        if (take.length) { delivered += take.length; read += take.length; onPage?.(take, read, total); }
      };
      if (!started) {
        await useNewestVersion(api); // never throws: when the list cannot be read the default version stays (api.versionListFailed)
        if (control.cancel) return result("cancelled");
        started = true;
        url = queryPath(api, soql, tooling);
      }
      while (true) {
        if (control.cancel) return result("cancelled");
        if (carry.length) {
          const batch = carry;
          carry = [];
          deliver(batch);
        }
        if (read >= maxRows && more()) return result("ceiling");
        if (delivered >= max && more()) return result("paused");
        if (!carry.length && (finished || !url)) return result("complete");
        if (carry.length) continue;
        if (control.stop) return result("stopped");
        let page;
        try {
          page = await api.get(url);
        } catch (error) {
          if (control.cancel) return result("cancelled");
          return result("failed", { error });
        }
        if (control.cancel) return result("cancelled");
        if (Number.isFinite(page?.totalSize)) total = page.totalSize;
        const next = !page?.done && page?.nextRecordsUrl ? page.nextRecordsUrl : null;
        url = next;
        if (!next) finished = true;
        const records = page?.records || [];
        if (!records.length && !next) return result("complete");
        deliver(records);
      }
    },
  };
}

// ---------- the lists that suggestions use ----------

const caches = new WeakMap();
function cached(api, key, load) {
  if (!caches.has(api)) caches.set(api, new Map());
  const map = caches.get(api);
  if (!map.has(key)) {
    const p = load();
    p.catch(() => map.delete(key)); // a failure is not kept: the next try asks again
    map.set(key, p);
  }
  return map.get(key);
}

/** Every object that can be queried: [{name, label, custom}], sorted by name. One read, kept for this page (per API version). */
export async function readObjects(api, tooling = false) {
  await useNewestVersion(api);
  return cached(api, `v${api.apiVersion}:objects:${tooling}`, async () => {
    const body = await api.get(`/services/data/v${api.apiVersion}/${svc(tooling)}sobjects/`);
    return (body?.sobjects || [])
      .filter((o) => o && typeof o.name === "string" && o.queryable !== false)
      .map((o) => ({ name: o.name, label: o.label || "", custom: !!o.custom }))
      .sort((a, b) => a.name.localeCompare(b.name));
  });
}

/** The fields and child relationships of one object: {label, fields: [{name, label, type, relationshipName, referenceTo}],
 *  children: [{name, object}]}. One read per object, kept for this page. */
export async function readObjectFields(api, object, tooling = false) {
  await useNewestVersion(api); // the cache key holds the version, so a list read with one version is never used for another
  return cached(api, `v${api.apiVersion}:fields:${tooling}:${String(object).toLowerCase()}`, async () => {
    const d = await api.get(`/services/data/v${api.apiVersion}/${svc(tooling)}sobjects/${encodeURIComponent(object)}/describe/`);
    return {
      name: d?.name || object,
      label: d?.label || "",
      fields: (d?.fields || []).map((f) => ({ name: f.name, label: f.label || "", type: f.type || "", relationshipName: f.relationshipName || "", referenceTo: Array.isArray(f.referenceTo) ? f.referenceTo : [] })),
      children: (d?.childRelationships || []).filter((c) => c.relationshipName).map((c) => ({ name: c.relationshipName, object: c.childSObject })),
    };
  });
}

/**
 * Follow a path of relationship names (`["Owner"]`, `["Account", "Owner"]`) from `object` and return the name of the object
 * it ends at, or "" when a name along the way is not a relationship. A name that can point to several objects takes the first.
 */
export async function followPath(api, object, path, tooling = false) {
  let cur = object;
  for (const seg of path) {
    const d = await readObjectFields(api, cur, tooling);
    const f = d.fields.find((x) => x.relationshipName && x.relationshipName.toLowerCase() === seg.toLowerCase());
    if (!f || !f.referenceTo.length) return "";
    cur = f.referenceTo[0];
  }
  return cur;
}

/**
 * The object the cursor's query reads from, using the `chain` from suggestionContext: the first FROM names an object; a
 * subquery in a select list names a child relationship of the object around it, found in that object's describe. "" when unknown.
 * `upTo` is how many entries of the chain to use (the whole chain by default).
 */
export async function resolveChain(api, chain, tooling = false, upTo = chain.length) {
  let obj = "";
  for (let i = 0; i < upTo; i++) {
    const link = chain[i];
    if (!link.name) return "";
    if (i === 0 || link.via === "object") { obj = link.name; continue; }
    const d = await readObjectFields(api, obj, tooling);
    const c = d.children.find((x) => x.name.toLowerCase() === link.name.toLowerCase());
    if (!c) return "";
    obj = c.object;
  }
  return obj;
}

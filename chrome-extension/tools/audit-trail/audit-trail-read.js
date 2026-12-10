// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Search the Setup Audit Trail: the org reads. Read-only: SELECT pages on SetupAuditTrail, GET only, with this file's own
// pager (so changes can show as they arrive and the person can stop). One search takes the whole chosen period: the first page
// says how many changes there are (`totalSize`), and the later pages are asked for at once, up to six at a time, through the
// `-<offset>` at the end of nextRecordsUrl; they are handed to the page strictly in order, so what the page holds is always an
// unbroken run from the newest change back. Only CreatedDate, CreatedById, Action, DelegateUser and ResponsibleNamespacePrefix
// may be in a WHERE; Display and Section may not (Salesforce refuses), so words are searched in memory by the page, never in
// the query. The type of change is a fixed list of `Action LIKE` patterns (nothing typed goes into the query).
import { soqlString } from "../../shared/sfconn.js";
import { isUserId, soqlDate, entryFromRecord, typeOf, MAX_HELD } from "./audit-trail-logic.js";

export { MAX_HELD }; // the most the page holds in memory; at this number the search stops and says so
export const PARALLEL = 6; // later pages asked for at the same time
export const RETRIES = 2; // a page that fails with a lost connection or an HTTP 5xx is tried again this many times
export const RETRY_WAITS = [300, 1000]; // milliseconds before the first and the second retry

const FIELDS = "Id, Action, Section, Display, CreatedDate, CreatedById, CreatedBy.Name, CreatedBy.Username, DelegateUser, ResponsibleNamespacePrefix";

/** The `(Action LIKE '...' OR ...)` condition for a type of change from the fixed list, or "" for All changes. An unknown type is refused. */
export function typeCondition(typeId) {
  const t = typeOf(typeId || "all");
  if (!t) throw new Error("That is not a type of change.");
  return t.patterns.length ? `(${t.patterns.map((p) => `Action LIKE ${soqlString(p)}`).join(" OR ")})` : "";
}

/** The WHERE text (or "") for a period's bounds ({from, to} as Dates or null), a type of change, one person's Id (or empty) and, with it,
 * that person's username as `delegateUser` (or empty): changes they made, or changes where they are the delegate user
 * (for example an administrator using Login As). Both values go through soqlString; the Id only after the shape check.
 * `olderOrEqualMs` (a continuation, "Keep searching"): the same WHERE plus `CreatedDate <= <that second>` (UTC literal),
 * so the second the search ended in is asked for again and the caller drops the changes it already holds. */
export function buildWhere({ from, to, type, userId, delegateUser, olderOrEqualMs } = {}) {
  const parts = [];
  if (from) parts.push(`CreatedDate >= ${soqlDate(from)}`);
  if (to) parts.push(`CreatedDate < ${soqlDate(to)}`);
  if (olderOrEqualMs !== undefined && olderOrEqualMs !== null) {
    if (!Number.isFinite(olderOrEqualMs)) throw new Error("That is not a moment in time.");
    parts.push(`CreatedDate <= ${soqlDate(new Date(Math.floor(olderOrEqualMs / 1000) * 1000))}`);
  }
  const kind = typeCondition(type);
  if (kind) parts.push(kind);
  if (userId) {
    if (!isUserId(userId)) throw new Error("That is not a user Id.");
    parts.push(delegateUser ? `(CreatedById = ${soqlString(userId)} OR DelegateUser = ${soqlString(delegateUser)})` : `CreatedById = ${soqlString(userId)}`);
  } else if (delegateUser) {
    parts.push(`DelegateUser = ${soqlString(delegateUser)}`);
  }
  return parts.length ? ` WHERE ${parts.join(" AND ")}` : "";
}

export const buildQuery = (q) => `SELECT ${FIELDS} FROM SetupAuditTrail${buildWhere(q)} ORDER BY CreatedDate DESC, Id DESC`;

export const REQUEST_LIMIT_TEXT = "Salesforce turned this request away because the org has used up its daily API request limit. This is not a missing permission. Try again later, or ask your Salesforce admin to check API usage.";
/** True when Salesforce refused because the org's daily API request limit is used up (it answers 403 for this). */
export function isRequestLimit(e) {
  return /REQUEST_LIMIT_EXCEEDED/i.test(`${e?.errorCode || ""} ${e?.message || ""} ${e?.detail || ""}`);
}

/** True for a lost connection or an HTTP 5xx: the only failures that are tried again. A 401, a 403 (also the request limit) and every other 4xx are not. */
export function isTransient(e) {
  const status = e?.status;
  if (status === undefined || status === null) return e instanceof TypeError || /fetch|network|Failed to fetch|connect/i.test(String(e?.detail || e?.message || e || ""));
  return status >= 500 && status <= 599;
}

/** A failed search in plain words, with the raw Salesforce text kept for "Technical details": {message, raw}. */
export function plainProblem(e) {
  const raw = String(e?.detail || e?.message || e || "");
  const status = e?.status;
  const code = String(e?.errorCode || "");
  if (status === 401) return { message: e.message, raw };
  if (isRequestLimit(e)) return { message: REQUEST_LIMIT_TEXT, raw };
  if (status === 403 || /INSUFFICIENT_ACCESS|NO_ACCESS/i.test(code)) {
    return { message: "Salesforce did not let you look at the Setup Audit Trail. You need the permission \"View Setup and Configuration\". Ask your Salesforce administrator.", raw };
  }
  if (status === 404 || (status === 400 && /INVALID_TYPE|sObject type|not supported|INVALID_FIELD|No such column/i.test(`${code} ${raw}`))) {
    return { message: "This org does not offer the Setup Audit Trail to this page (the object is not available). It needs the permission \"View Setup and Configuration\".", raw };
  }
  if (status === undefined && (e instanceof TypeError || /fetch|network|Failed to fetch/i.test(raw))) {
    return { message: "The connection to Salesforce was lost. Check your network, then press Keep searching or Search.", raw };
  }
  return { message: "The search could not finish. Try again. If it keeps happening, open Technical details and share them.", raw };
}

/**
 * The words for a failed person search in the top panel (the user search, not the audit trail search). A 401 and a lost
 * connection keep the wording of `plainProblem`; every other failure says the user search failed.
 */
export function plainUserSearchProblem(e) {
  const p = plainProblem(e);
  const raw = String(e?.detail || e?.message || e || "");
  const status = e?.status;
  if (status === 401 || (status === undefined && (e instanceof TypeError || /fetch|network|Failed to fetch/i.test(raw)))) return p;
  if (isRequestLimit(e)) return p;
  const denied = status === 403 || /INSUFFICIENT_ACCESS|NO_ACCESS/i.test(String(e?.errorCode || ""));
  return {
    message: `Could not search for users.${denied ? " Salesforce did not let you look at the list of users." : ""} Try again. If it keeps happening, open Technical details and share them. The changes already on the page are not affected.`,
    raw,
  };
}

const defaultSleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** `api.get(url)`, tried again (after the waits) for a lost connection or an HTTP 5xx. Stops trying when the search is stopped or dropped. */
async function getWithRetry(api, url, control, sleep, waits) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await api.get(url);
    } catch (e) {
      if (attempt >= RETRIES || !isTransient(e) || control.cancel || control.stop) throw e;
      await sleep(waits[Math.min(attempt, waits.length - 1)] ?? 0);
      if (control.cancel || control.stop) throw e;
    }
  }
}

/** "/services/data/v67.0/query/01gxx-2000" -> {prefix: "/services/data/v67.0/query/01gxx", offset: 2000}, or null when it does not end in -<number>. */
export function offsetUrl(next) {
  const m = /^(.+)-(\d+)$/.exec(String(next || ""));
  return m ? { prefix: m[1], offset: Number(m[2]) } : null;
}

/**
 * Search the audit trail, newest first. `query` is {from, to, type, userId, delegateUser} and, for a continuation, `olderOrEqualMs`.
 * `control` is {stop, cancel}: set `stop` to keep what was found and stop; set `cancel` (a newer search started) and nothing
 * more is delivered. Callbacks: `onTotal(total|null)`, `onPage(changes, countSoFar)`. Never throws for a failed search: returns
 * `{status, read, total, problem?}` with status "complete", "limit" (the page's limit was reached), "stopped", "failed" (part way
 * or at the start), "short" (fewer than Salesforce counted) or "cancelled". Changes already delivered are kept whatever the status.
 *
 * `read` counts the changes delivered by this call. `total` is how many changes the period holds (for a continuation: those already
 * held plus the older ones still to come). A continuation passes `continuation: {held, skipIds, seqStart}`: how many the page already
 * holds, the Ids it holds from the boundary second (dropped here, so that second is neither lost nor doubled) and the `seq` to go on from.
 *
 * Later pages: when the first answer's nextRecordsUrl ends in -<page size> and says how many there are, pages 2, 3, ... are asked
 * for at once (up to PARALLEL) and delivered strictly in order. Otherwise nextRecordsUrl is followed one page at a time. The page
 * size is the first page's own, never assumed. A later page with fewer changes than its place needs ends the search as "short".
 * Options for tests: `limit` (default MAX_HELD), `sleep`, `retryWaits`, `parallel`.
 */
export async function readAuditTrail(api, query, { control = {}, onTotal, onPage, continuation = null, limit = MAX_HELD, sleep = defaultSleep, retryWaits = RETRY_WAITS, parallel = PARALLEL } = {}) {
  const base = `/services/data/v${api.apiVersion}/query/?q=`;
  const result = { status: "complete", read: 0, total: null };
  if (control.cancel) return { ...result, status: "cancelled" };
  const soql = buildQuery(query); // throws for a bad Id or type before anything is sent
  const skip = continuation?.skipIds || null;
  const held = continuation?.held || 0;
  let seq = continuation?.seqStart || 0;
  const room = Math.max(0, limit - held);
  const intern = new Map(); // equal texts become one string

  let first;
  try {
    first = await getWithRetry(api, base + encodeURIComponent(soql), control, sleep, retryWaits);
  } catch (e) {
    if (control.cancel) return { ...result, status: "cancelled" };
    return { ...result, status: control.stop ? "stopped" : "failed", problem: control.stop ? undefined : plainProblem(e) };
  }
  if (control.cancel) return { ...result, status: "cancelled" };
  const counted = Number.isFinite(first?.totalSize) ? first.totalSize : null;
  result.total = counted === null ? null : continuation ? held - (skip ? skip.size : 0) + counted : counted;
  onTotal?.(result.total);

  let rawCount = 0; // changes Salesforce sent, before the held ones were dropped
  let limited = false;
  /** Hand one page's changes to the page, in order. Returns false when the limit stopped it. */
  const deliver = (records) => {
    rawCount += records.length;
    const batch = [];
    for (let i = 0; i < records.length; i++) {
      const r = records[i];
      if (skip && r.Id && skip.has(r.Id)) continue; // already held: not delivered twice
      if (result.read + batch.length >= room) { limited = true; break; }
      batch.push(entryFromRecord(r, seq++, intern));
    }
    result.read += batch.length;
    if (batch.length) onPage?.(batch, result.read);
    return !limited;
  };
  const finish = () => {
    if (limited) result.status = "limit";
    else if (counted !== null && rawCount < counted) result.status = "short";
    return result;
  };

  const firstRecords = first?.records || [];
  if (!deliver(firstRecords)) return finish();
  const more = !first?.done && !!first?.nextRecordsUrl;
  if (!more) return finish();

  // Later pages through the offsets, when the answer lets us work them out. Otherwise one page at a time.
  const where = offsetUrl(first.nextRecordsUrl);
  const size = firstRecords.length;
  const pages = counted !== null && size > 0 ? Math.ceil(counted / size) : 0;
  const byOffset = !!where && where.offset === size && pages > 1;

  if (!byOffset) {
    let url = first.nextRecordsUrl;
    while (url) {
      if (control.stop) { result.status = "stopped"; return result; }
      let page;
      try {
        page = await getWithRetry(api, url, control, sleep, retryWaits);
      } catch (e) {
        if (control.cancel) return { ...result, status: "cancelled" };
        if (control.stop) { result.status = "stopped"; return result; }
        result.status = "failed";
        result.problem = plainProblem(e);
        return result;
      }
      if (control.cancel) return { ...result, status: "cancelled" };
      if (!deliver(page?.records || [])) return finish();
      url = !page?.done && page?.nextRecordsUrl ? page.nextRecordsUrl : null;
    }
    return finish();
  }

  // Pages 1 .. pages-1 (page 0 is the first answer). `window` keeps the pages waiting to be delivered in step with the page.
  const window = parallel * 2;
  const got = new Map(); // page number -> {records} or {error}
  const flying = new Map(); // page number -> promise
  let nextAsk = 1;
  let nextGive = 1;
  let failedSeen = false; // after a failed page nothing more is asked for
  const expected = (p) => Math.min(size, counted - p * size);
  const ask = (p) => {
    const url = `${where.prefix}-${p * size}`;
    flying.set(p, getWithRetry(api, url, control, sleep, retryWaits).then((page) => ({ records: page?.records || [] }), (error) => ({ error })).then((r) => { if (r.error) failedSeen = true; got.set(p, r); flying.delete(p); }));
  };
  while (nextGive < pages) {
    if (control.cancel) return { ...result, status: "cancelled" };
    while (!control.stop && !failedSeen && nextAsk < pages && flying.size < parallel && nextAsk - nextGive < window) ask(nextAsk++);
    // Deliver every page that is next in line.
    while (got.has(nextGive)) {
      const r = got.get(nextGive);
      got.delete(nextGive);
      if (r.error) {
        if (control.stop) { result.status = "stopped"; return result; }
        result.status = "failed";
        result.problem = plainProblem(r.error);
        return result;
      }
      if (!deliver(r.records)) return finish();
      if (r.records.length < expected(nextGive)) { result.status = "short"; return result; } // never "complete": a gap in the run
      nextGive++;
      if (control.stop && nextGive < pages) { result.status = "stopped"; return result; }
    }
    if (nextGive >= pages) break;
    if (control.stop) { result.status = "stopped"; return result; }
    if (flying.size === 0) {
      if (nextAsk < pages && !failedSeen) continue; // every asked page was handed over: ask for the next ones
      break; // nothing more can come
    }
    await Promise.race(flying.values());
  }
  if (control.cancel) return { ...result, status: "cancelled" };
  return finish();
}

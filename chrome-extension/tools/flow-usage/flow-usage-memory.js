// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What "Where is it used?" has already read from Salesforce, kept for the life of the page (issue #313), and the plain words
// about the org's daily API calls.
//
// One field search used about 900 calls, and 896 of them were the same for every field and object (page layouts, list views,
// reports, formula fields and so on read whole lists that do not depend on the field). `MemoryApi` is an SfApi that
// remembers every GET answer by its full address, so a second search on any field reuses them.
//
// Rules:
//   - Memory only (a Map). Nothing goes to browser storage; the session id is never kept (it is not part of an address).
//   - Two requests for the same address at the same time share one call (the promise is kept while it is in flight).
//   - Only a real request to Salesforce adds to `calls`. An answer from memory adds to `hits` instead.
//   - A failure that will not change on a retry is kept and thrown again with no call: 400 INVALID_TYPE, 403, 404 and a
//     500 whose message is "Cannot retrieve layout from object". Never kept: 401, REQUEST_LIMIT_EXCEEDED, a network
//     error, any other 5xx or 4xx (they may work next time).
//   - Read-only: only GET. `getFresh` (used for GET /limits) asks Salesforce every time and keeps nothing.
//   - readMetadata (shared/metadata-read.js, three routing-rule reads) does not go through `get`, so it is not kept.
//   - Every answer is copied on its way out, so no reader can change what is kept.

import { SfApi } from "../../shared/sfconn.js";

/** Below this many API calls left today, a search that is not in memory yet waits for a "Search anyway". */
export const LOW_CALLS = 2000;

export const LIMIT_CODE = "REQUEST_LIMIT_EXCEEDED";

export const isLimitError = (e) => e?.errorCode === LIMIT_CODE;

/** Does this failure answer the same way every time, so a later search need not ask again? */
export function keepableFailure(e) {
  if (!e || isLimitError(e)) return false;
  const status = e.status;
  if (status === 400) return e.errorCode === "INVALID_TYPE";
  if (status === 403 || status === 404) return true;
  if (status === 500) return /Cannot retrieve layout from object/i.test(String(e.message || ""));
  return false; // 401, other 4xx, other 5xx, network errors (no status)
}

const copy = (v) => (v === null || v === undefined ? v : structuredClone(v));

export class MemoryApi extends SfApi {
  constructor(session) {
    super(session);
    this.memory = new Map(); // full address -> promise of the answer (or of a kept failure)
    this.hits = 0; // answers that came from memory (or shared a call already in flight)
    this.limitHits = 0; // answers that said REQUEST_LIMIT_EXCEEDED
    this.limitRaw = ""; // Salesforce's own words for the last one
    this.firstReadAt = null; // when something was first kept (a Date)
  }

  addressOf(path) {
    return path.startsWith("http") ? path : this.base + path;
  }

  /** The real request, with the limit answer noticed. */
  async network(url) {
    try {
      return await super.get(url);
    } catch (e) {
      if (isLimitError(e)) { this.limitHits++; this.limitRaw = String(e.message || ""); }
      throw e;
    }
  }

  get(path) {
    const url = this.addressOf(path);
    const kept = this.memory.get(url);
    if (kept) {
      this.hits++;
      return kept.then(copy);
    }
    const p = this.network(url);
    this.memory.set(url, p);
    p.then(
      () => { this.firstReadAt ||= new Date(); },
      (e) => {
        if (keepableFailure(e)) this.firstReadAt ||= new Date();
        else if (this.memory.get(url) === p) this.memory.delete(url); // a failure that may not repeat is not kept
      },
    );
    return p.then(copy);
  }

  /** An ordinary GET that is not looked up or kept (GET /limits). Still counted in `calls`. */
  getFresh(path) {
    return this.network(this.addressOf(path));
  }

  /** Empty everything that was kept (the "Read again" button). */
  forget() {
    this.memory.clear();
    this.cache?.clear(); // SfApi's describe and describeGlobal answers
    this.firstReadAt = null;
  }
}

/** The org's daily API calls: {max, remaining}, or null when they cannot be read (no permission, any error). One GET. */
export async function readLimits(api) {
  try {
    const body = await api.getFresh(`/services/data/v${api.apiVersion}/limits`);
    return limitsOf(body);
  } catch {
    return null;
  }
}

/** {max, remaining} from the answer of GET /limits (or from the demo sample), or null. */
export function limitsOf(body) {
  const d = body?.DailyApiRequests || body;
  const max = Number(d?.Max);
  const remaining = Number(d?.Remaining);
  if (!Number.isFinite(max) || !Number.isFinite(remaining) || max <= 0 || remaining < 0) return null;
  return { max, remaining };
}

const fmt = (n) => Number(n).toLocaleString("en-US");

export const isLow = (limits) => !!limits && limits.remaining < LOW_CALLS;

/** "This search used 899 calls to Salesforce. The org has about 12,340 of 15,000 API calls left today."
 *  `used`: this search's calls. `usedAfterLimits`: those made after the limits were read (the org's count already had the rest). */
export function costLine({ used, usedAfterLimits, limits }) {
  const first = `This search used ${fmt(used)} ${used === 1 ? "call" : "calls"} to Salesforce.`;
  if (!limits) return first;
  const left = Math.max(0, limits.remaining - (usedAfterLimits ?? used));
  return `${first} The org has about ${fmt(left)} of ${fmt(limits.max)} API calls left today.`;
}

/** What stands in the inline warning before a search that would spend calls. */
export function lowCallsText(limits, lastUsed) {
  const last = lastUsed > 0 ? ` (the last one on this page used ${fmt(lastUsed)})` : "";
  return `The org has ${fmt(limits.remaining)} of ${fmt(limits.max)} API calls left today. A search that is not in memory yet can use hundreds of calls${last}.`;
}

const two = (n) => String(n).padStart(2, "0");

/** In demo mode: "This is made-up sample data: nothing was read from Salesforce. ..." instead.
 *  "Read from Salesforce at 14:05 and kept while this page is open. Press Read again for changes made since." (local time) */
export function keptLine(date, { fromMemory = 0, answers = 0, demo = false } = {}) {
  if (demo) return "This is made-up sample data: nothing was read from Salesforce. Press Read again to start over.";
  const at = date instanceof Date ? `${two(date.getHours())}:${two(date.getMinutes())}` : "";
  const base = `Read from Salesforce${at ? ` at ${at}` : ""} and kept while this page is open. Press Read again for changes made since.`;
  return fromMemory > 0 ? `${base} ${fmt(fromMemory)} of this search's ${fmt(answers)} answers came from memory.` : base;
}

export const LIMIT_BANNER = "Salesforce stopped answering: the org has used its API calls for the last 24 hours. Places read after that show as not checked or could not be read. Try again later.";
export const CONNECT_LIMIT_TEXT = "The org has used its API calls for the last 24 hours, so this page cannot read it now. Try again later.";

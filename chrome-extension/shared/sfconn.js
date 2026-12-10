// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Salesforce connection for extension pages.
//
// Reuses the session the user already has in the browser (the `sid` cookie), the same way
// Salesforce Inspector does. No connected app, no OAuth, no server: requests go straight from
// this page to the org's REST API. The extension's host permissions let it skip CORS.

// One tested API version for every org, one release behind the newest. A page that needs permissions only newer
// versions have asks the org for its newest with `useNewestVersion` below.
export const API_VERSION = "67.0";

// Hosts a Salesforce UI or API can be served from.
const SF_HOST = /(^|\.)(salesforce|force|salesforce-setup|cloudforce|visualforce)\.(com|mil)$|(^|\.)sfcrmproducts\.cn$/i;

// Cookie domains to search, in order, for the API-capable session of an org.
const SESSION_DOMAINS = ["salesforce.com", "salesforce-setup.com", "cloudforce.com", "salesforce.mil", "cloudforce.mil", "sfcrmproducts.cn", "force.com"];

// A plain host name: dot-separated labels of letters, digits and hyphens (no empty label, none starting or ending
// with a hyphen, at most 63 characters each, 253 in all). Nothing else (no path, port, user@, %, space, trailing dot).
const PLAIN_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/i;

export function isSalesforceHost(host) {
  return typeof host === "string" && host.length <= 253 && PLAIN_HOST.test(host) && SF_HOST.test(host);
}

// Lightning, Visualforce and help-site sessions are not valid for the REST API.
function isApiCookieDomain(domain) {
  const d = domain.replace(/^\./, "");
  return d !== "help.salesforce.com" && !/lightning\.force\.com$|\.vf\.force\.com$|visual\.force\.com$|visualforce\.com$/i.test(d);
}

/** Pick the API host and session for the org open on `uiHost`.
 *
 * `cookies` is the chrome.cookies API (passed in so tests can fake it).
 * The `sid` cookie on a Lightning host is not valid for the API, but its value starts with the
 * org Id ("00D...!"). The org's my.salesforce.com cookie carries the same prefix, so we find that.
 */
export async function findSession(uiHost, cookies) {
  if (!isSalesforceHost(uiHost)) throw new Error(`Not a Salesforce host: ${uiHost}`);
  const first = await cookies.get({ url: `https://${uiHost}`, name: "sid" });
  if (!first) {
    throw new Error(`No Salesforce session found for ${uiHost}. Log in to the org in this browser, then try again.`);
  }
  const orgId = first.value.split("!")[0];
  for (const domain of SESSION_DOMAINS) {
    const all = await cookies.getAll({ name: "sid", domain, secure: true });
    const hit = all.find((c) => c.value.startsWith(orgId + "!") && isApiCookieDomain(c.domain));
    if (hit) return { apiHost: hit.domain.replace(/^\./, ""), sessionId: hit.value, orgId };
  }
  // Classic or non-enhanced-domain orgs: the UI host is the API host.
  return { apiHost: uiHost, sessionId: first.value, orgId };
}

export class SalesforceError extends Error {
  constructor(message, { status, errorCode, url, detail } = {}) {
    super(message);
    this.detail = detail; // the raw Salesforce text, for a folded "Technical details"
    this.status = status;
    this.errorCode = errorCode;
    this.url = url;
  }
}

/** The error for a failed response (shared by `get` and `getText`). */
function failure(res, text, body, url) {
  const err = Array.isArray(body) ? body[0] : body;
  const msg = err?.message || text || `HTTP ${res.status}`;
  if (res.status === 401) {
    return new SalesforceError("Your Salesforce session has expired. Reload the Salesforce tab, then try again.", { status: 401, errorCode: err?.errorCode, url, detail: msg });
  }
  return new SalesforceError(msg, { status: res.status, errorCode: err?.errorCode, url });
}

/** Minimal REST client. `fetchImpl` is injectable for tests. */
export class SfApi {
  constructor({ apiHost, sessionId, apiVersion = API_VERSION, fetchImpl, base, metaBase }) {
    // `base` lets the local dev server stand in for the org (it adds the real login itself).
    this.base = base || `https://${apiHost}`;
    this.sessionId = sessionId;
    this.metaBase = metaBase || null; // dev server only: its narrow GET route for shared/metadata-read.js
    this.apiVersion = apiVersion;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.calls = 0;
  }

  async get(path) {
    const url = path.startsWith("http") ? path : this.base + path;
    this.calls++;
    const res = await this.fetch(url, {
      headers: { Authorization: `Bearer ${this.sessionId}`, Accept: "application/json" },
    });
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
    if (!res.ok) throw failure(res, text, body, url);
    return body;
  }

  /** GET a plain-text answer (for example one debug log's body). Same login, same errors as `get`;
   * the answer is returned as text and never parsed. Only GET: no method is ever set. */
  async getText(path) {
    const url = path.startsWith("http") ? path : this.base + path;
    this.calls++;
    const res = await this.fetch(url, {
      headers: { Authorization: `Bearer ${this.sessionId}`, Accept: "text/plain, */*" },
    });
    const text = await res.text();
    if (!res.ok) {
      let body = null;
      try { body = text ? JSON.parse(text) : null; } catch { /* the error is plain text */ }
      throw failure(res, text, body, url);
    }
    return text;
  }

  /** Run SOQL and follow nextRecordsUrl until every record is read. */
  async query(soql, { tooling = false } = {}) {
    const svc = tooling ? "tooling/query" : "query";
    let page = await this.get(`/services/data/v${this.apiVersion}/${svc}/?q=${encodeURIComponent(soql)}`);
    const records = [...(page.records || [])];
    while (!page.done && page.nextRecordsUrl) {
      page = await this.get(page.nextRecordsUrl);
      records.push(...(page.records || []));
    }
    return { records, totalSize: page.totalSize ?? records.length };
  }

  async count(soql) {
    const page = await this.get(`/services/data/v${this.apiVersion}/query/?q=${encodeURIComponent(soql)}`);
    return page.totalSize;
  }

  /** Every object's API name and label (one call, cached). */
  describeGlobal() {
    return this.cached("global", () => this.get(`/services/data/v${this.apiVersion}/sobjects/`));
  }

  /** Describe of one object (cached: both sides of a compare share it). */
  describe(sobject) {
    return this.cached(`d:${sobject}`, () => this.get(`/services/data/v${this.apiVersion}/sobjects/${sobject}/describe/`));
  }

  cached(key, load) {
    this.cache ||= new Map();
    if (!this.cache.has(key)) {
      const p = load();
      p.catch(() => this.cache.delete(key)); // do not keep failures
      this.cache.set(key, p);
    }
    return this.cache.get(key);
  }
}

/** Use the org's newest API version for this page only (the shared default `API_VERSION` is left alone).
 * The org's newest listed version is used whether it is higher or lower than the default (an org on an older release
 * does not know the default and answers 404). Zero, negative and non-numeric entries are not versions.
 * Falls back to the default when the list cannot be read (`api.versionListFailed` is then true). Safe to call more than
 * once: one shared promise per SfApi. Call it before the first versioned read; the describe cache is not keyed by version. */
export function useNewestVersion(api) {
  if (!api.newestVersionPromise) {
    api.newestVersionPromise = (async () => {
      try {
        const list = await api.get("/services/data/");
        const best = Math.max(...(Array.isArray(list) ? list : []).map((v) => Number(v?.version)).filter((n) => Number.isFinite(n) && n > 0));
        if (Number.isFinite(best)) api.apiVersion = best.toFixed(1);
        if (!Number.isFinite(best)) api.versionListFailed = true;
      } catch {
        api.versionListFailed = true; // keep the default version, but a column it lacks may exist in the org's newer one
      }
      return api.apiVersion;
    })();
  }
  return api.newestVersionPromise;
}

/** Escape a value for a SOQL string literal. */
export function soqlString(v) {
  return "'" + String(v).replace(/\\/g, "\\\\").replace(/'/g, "\\'") + "'";
}

/** Split an array into chunks of `n`. */
export function chunk(arr, n) {
  const out = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

/** Escape text for the inside of a SOQL LIKE pattern (no quotes, no wildcards added).
 * Backslash, % and _ lose their special meaning, and a single quote is escaped for the literal.
 * Use it as: `Name LIKE '%${soqlLike(text)}%'`. */
export function soqlLike(v) {
  return String(v).replace(/[\\%_']/g, (c) => "\\" + c);
}

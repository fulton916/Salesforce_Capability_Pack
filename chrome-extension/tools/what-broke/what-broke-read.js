// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke since yesterday?: the org reads shared by every section, and the runner. Read-only: GET only, through
// SfApi (shared/sfconn.js). SOQL is SELECT only. Nothing is stored.
import { chunk, soqlString, useNewestVersion } from "../../shared/sfconn.js";
import { plainProblem } from "./what-broke-logic.js";

/** A run of SOQL, following nextRecordsUrl until `cap` rows are held. {rows, capped, total}: `capped` is true only when
 * Salesforce had more rows than were kept. Throws what the API throws. */
export async function queryRows(api, soql, { tooling = false, cap = 2000 } = {}) {
  const svc = tooling ? "tooling/query" : "query";
  let page = await api.get(`/services/data/v${api.apiVersion}/${svc}/?q=${encodeURIComponent(soql)}`);
  const rows = [];
  let capped = false;
  for (;;) {
    for (const r of page?.records || []) {
      if (rows.length >= cap) { capped = true; break; }
      rows.push(r);
    }
    if (capped) break;
    if (page?.done || !page?.nextRecordsUrl) break;
    page = await api.get(page.nextRecordsUrl);
  }
  return { rows, capped, total: Number.isFinite(page?.totalSize) ? page.totalSize : null };
}

/** The names of users by Id, as a Map. Never throws: a name that could not be read is simply missing. */
export async function userNames(api, ids) {
  const names = new Map();
  const wanted = [...new Set(ids.filter((i) => /^005[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/.test(String(i || ""))))];
  for (const part of chunk(wanted, 100)) {
    try {
      const { rows } = await queryRows(api, `SELECT Id, Name FROM User WHERE Id IN (${part.map(soqlString).join(", ")})`, { cap: 200 });
      for (const r of rows) names.set(String(r.Id).slice(0, 15), r.Name);
    } catch (e) {
      if (e?.status === 401) throw e; // a lost login is not a missing name
    }
  }
  return names;
}

/** Run `fn` over `items`, `size` at a time, keeping the order of the answers. */
export async function inBatches(items, size, fn) {
  const out = [];
  for (const part of chunk(items, size)) out.push(...(await Promise.all(part.map(fn))));
  return out;
}

/**
 * Read every section side by side, each on its own: one that fails does not stop the others. Only a lost login (401)
 * stops them all. `onUpdate(id, state)` is called as each one starts and ends; a state is
 * {status: "pending"} | {status: "ok", result} | {status: "unreadable", problem} | {status: "login", problem}.
 * `isCurrent()` returns false once a newer reading has started: nothing more is delivered then.
 */
export async function runSections(api, sections, bounds, { onUpdate, onVersion, isCurrent = () => true, ctx = {} } = {}) {
  let loginLost = null;
  const say = (id, st) => { if (isCurrent()) onUpdate?.(id, st); };
  // The org's newest API version, once, before any section reads: an older version silently leaves out rows about newer features.
  // useNewestVersion never throws and does not say why a read failed, so the one read of the version list is watched here:
  // a 401 means the login is gone, which the page says in words of its own.
  // The api object itself is not changed while it is watched: a small stand-in whose `get` notes the status of the version
  // read and passes everything on is used for that one read only; what useNewestVersion sets on it is copied back.
  let versionStatus = null;
  const watched = Object.create(api);
  watched.get = async function (...args) {
    try { return await api.get(...args); } catch (e) { if (args[0] === "/services/data/") versionStatus = e?.status ?? null; throw e; }
  };
  await useNewestVersion(watched);
  for (const k of ["newestVersionPromise", "apiVersion", "versionListFailed"]) if (Object.prototype.hasOwnProperty.call(watched, k)) api[k] = watched[k];
  // Said before any section starts, so no answer is ever drawn without knowing whether an older version was used.
  const versionLogin = versionStatus === 401;
  if (isCurrent()) onVersion?.({ failed: api.versionListFailed === true, login: versionLogin, version: api.apiVersion });
  // One object for the sections of THIS reading: what they share (the viewer's permissions, read once) never outlives it.
  const shared = { ...ctx };
  await Promise.all(sections.map(async (s) => {
    say(s.id, { status: "pending" });
    try {
      const result = await s.read(api, bounds, shared);
      say(s.id, { status: "ok", result });
    } catch (e) {
      const problem = plainProblem(e, { what: s.what || s.short, needs: s.needs });
      if (problem.login) { loginLost = problem; say(s.id, { status: "login", problem }); } else say(s.id, { status: "unreadable", problem });
    }
  }));
  // Not remembered on the api: the page makes a new SfApi for every reading, so a lost login or a failed list is tried again.
  return { loginLost, versionLogin };
}

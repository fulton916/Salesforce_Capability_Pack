// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Hands rows from the query page to the "Import or update records" page, in memory only. Both pages are pages of this extension
// (one origin). Neither storage nor the address carries the rows: the query page opens the other page in a new tab, the new page
// says it is ready, and the rows go across once with postMessage. Every message is checked for the exact origin of the extension,
// for the window it came from (the page that was opened, or the page that opened it) and for a one-time random key that is in the
// new page's address after the "#" (the key is not data and is removed from the address as soon as it is read).
// Pure apart from the window functions it is given, so the tests can run it with fakes. Nothing here talks to an org.

export const HANDOVER_KIND = "sf-pack-records/1";
export const MAX_HANDOVER_CELLS = 2_000_000; // rows x columns the receiver accepts
const KEY = /^[0-9a-f]{32}$/;
const OBJECT_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** A one-time key: 32 hex characters from the browser's random source (a fake source can be given for a test). */
export function newKey(random = (a) => globalThis.crypto.getRandomValues(a)) {
  const bytes = random(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
export const isKey = (k) => typeof k === "string" && KEY.test(k);

/** Whether a query result may be handed over, in plain words. `q`: { tooling, object, hasId, hasAggregate, rowCount }. */
export function handoverCheck(q) {
  if (q.tooling) return { ok: false, why: "Setup data (Tooling API) cannot be imported." };
  if (typeof q.object !== "string" || !OBJECT_NAME.test(q.object)) return { ok: false, why: "The query does not read one plain object." };
  if (q.hasAggregate) return { ok: false, why: "A query with COUNT, SUM or GROUP BY has no records to change." };
  if (!q.hasId) return { ok: false, why: "Add Id to the query: the records are found by their Id." };
  if (!(q.rowCount > 0)) return { ok: false, why: "There are no rows to take over." };
  return { ok: true, why: "" };
}

/** What goes across: plain text only. Cells are text ("" for empty), dotted and child columns are not in `header`. */
export function makePayload({ object, header, rows }) {
  return { kind: HANDOVER_KIND, object, header: header.map(String), rows: rows.map((r) => r.map((c) => (c === null || c === undefined ? "" : String(c)))) };
}

/** The received data, checked: plain text only, one object name, rows as wide as the header. Never throws.
 *  { ok: true, object, header, rows } or { ok: false, why }. */
export function acceptPayload(p) {
  const bad = (why) => ({ ok: false, why });
  try {
    if (!p || typeof p !== "object" || Array.isArray(p) || p.kind !== HANDOVER_KIND) return bad("The rows that arrived are not in a form this page knows.");
    if (typeof p.object !== "string" || !OBJECT_NAME.test(p.object)) return bad("The object name that arrived is not a plain object name.");
    if (!Array.isArray(p.header) || !p.header.length || p.header.length > 2000 || !p.header.every((h) => typeof h === "string")) return bad("The column names that arrived could not be read.");
    if (!Array.isArray(p.rows) || p.rows.length * p.header.length > MAX_HANDOVER_CELLS) return bad("The rows that arrived are too many to take over.");
    const n = p.header.length;
    for (const r of p.rows) if (!Array.isArray(r) || r.length !== n || !r.every((c) => typeof c === "string")) return bad("The rows that arrived could not be read.");
    return { ok: true, object: p.object, header: [...p.header], rows: p.rows.map((r) => [...r]) };
  } catch { return bad("The rows that arrived could not be read."); }
}

/** The OPENING page's side. `open(url)` opens the new tab and returns its window (or null when the browser blocked it); `listen(fn)` adds a
 *  message listener and returns a function that removes it; `build()` makes the payload (called only when the new page asks, once).
 *  `onState(text)` is told in plain words what happened. Returns { cancel() }. */
export function startHandover({ url, build, open, listen, origin, timeoutMs = 20000, random, onState = () => {}, setTimer = setTimeout, clearTimer = clearTimeout }) {
  const key = newKey(random);
  let target = null, done = false, stop = () => {}, timer = 0;
  const finish = (text) => { if (done) return; done = true; stop(); clearTimer(timer); onState(text); };
  stop = listen((e) => {
    if (done || !target || e.source !== target || e.origin !== origin) return; // only the page that was opened, and only from this extension
    const d = e.data;
    if (!d || typeof d !== "object" || d.type !== "sf-pack-ready" || d.key !== key) return;
    let payload;
    try { payload = build(); } catch { finish("The rows could not be put together to take over. Nothing was handed over."); return; }
    try { target.postMessage({ type: "sf-pack-rows", key, payload }, origin); } catch { finish("The rows could not be sent to the new tab."); return; }
    finish("The rows were handed over to the new tab.");
  });
  try { target = open(`${url}#handover=${key}`); } catch { target = null; }
  if (!target) { finish("The browser did not open a new tab. Allow pop-ups for this page, or copy the rows from here (Copy for Excel) and paste them into the import page."); return { cancel() { done = true; stop(); } }; }
  timer = setTimer(() => finish("The new tab did not ask for the rows (it may have been closed, or it did not finish loading). Press the button again, or use Copy for Excel and paste the rows there."), timeoutMs);
  onState("Opening the new tab...");
  return { cancel() { if (!done) { done = true; stop(); clearTimer(timer); } } };
}

/** The RECEIVING page's side. `key` is the one from the address, `opener` the window that opened this one. Asks for the rows once and waits.
 *  Resolves to { ok: true, ... } as acceptPayload says, or { ok: false, why }. */
export function receiveHandover({ key, opener, listen, origin, timeoutMs = 10000, setTimer = setTimeout, clearTimer = clearTimeout }) {
  return new Promise((resolve) => {
    if (!isKey(key)) { resolve({ ok: false, why: "The address has no valid key for taking over rows." }); return; }
    if (!opener) { resolve({ ok: false, why: "This page was not opened from the query page (or the query page was closed), so there are no rows to take over. Go back to the query page and press the button again." }); return; }
    let done = false, stop = () => {}, timer = 0;
    const end = (r) => { if (done) return; done = true; stop(); clearTimer(timer); resolve(r); };
    stop = listen((e) => {
      if (done || e.source !== opener || e.origin !== origin) return;
      const d = e.data;
      if (!d || typeof d !== "object" || d.type !== "sf-pack-rows" || d.key !== key) return;
      end(acceptPayload(d.payload));
    });
    timer = setTimer(() => end({ ok: false, why: "The rows did not arrive from the query page. It may have been closed or reloaded. Go back to it and press the button again." }), timeoutMs);
    try { opener.postMessage({ type: "sf-pack-ready", key }, origin); } catch { end({ ok: false, why: "The query page could not be reached. Go back to it and press the button again." }); }
  });
}

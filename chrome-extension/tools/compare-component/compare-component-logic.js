// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Compare one flow, class or rule between two orgs": everything that needs no browser and no network.
// The line diff (Myers, linear space), the side-by-side rows, folding, the unified text for a ticket, the flow
// metadata turned into stable text lines, the validation rule lines, matching by API name (never by Id), the names
// list of both orgs, and the plain words for "Not in <org>" and "Could not be read in <org>".
// Pure: no DOM, no fetch, no timers. Tests call it directly.

import { searchWords, matchesWords } from "../../shared/pick.js";

// ---------- the kinds ----------

export const KINDS = [
  { id: "class", title: "Apex class", plural: "Apex classes" },
  { id: "trigger", title: "Apex trigger", plural: "Apex triggers" },
  { id: "flow", title: "Flow", plural: "flows" },
  { id: "rule", title: "Validation rule", plural: "validation rules" },
];
export const kindById = (id) => KINDS.find((k) => k.id === id) || null;

/** What Salesforce puts in place of the code of a managed package. */
export const HIDDEN_BODY = "(hidden)";
export const isHiddenBody = (body) => typeof body === "string" && body.trim() === HIDDEN_BODY;

export const HIDDEN_PLAIN = "Salesforce hides the code of managed packages, so it cannot be read here. You can still compare the other names.";

// ---------- matching by API name (never by Id) ----------

const low = (v) => String(v ?? "").trim().toLowerCase();

/** Apex class and trigger: namespace plus name. Lower case: Apex names are not case sensitive. */
export const classKey = (namespace, name) => `${low(namespace)}|${low(name)}`;
/** Flow: namespace plus the definition's API name. */
export const flowKey = (namespace, apiName) => `${low(namespace)}|${low(apiName)}`;
/** Validation rule: namespace, object API name and rule name. The same rule name on two objects is two rules. */
export const ruleKey = (namespace, object, name) => `${low(namespace)}|${low(object)}|${low(name)}`;

/** The key of a list item (the items the reader builds: {namespace, name, object?}). */
export function itemKey(kindId, it) {
  if (kindId === "rule") return ruleKey(it.namespace, it.object, it.name);
  if (kindId === "flow") return flowKey(it.namespace, it.name);
  return classKey(it.namespace, it.name);
}

/** The name as an admin or developer writes it: `ns__Name`, or `Object.Rule` for a validation rule. */
export function fullName(kindId, it) {
  const ns = it.namespace ? `${it.namespace}__` : "";
  if (kindId === "rule") return `${it.object ? `${it.object}.` : ""}${ns}${it.name}`;
  return `${ns}${it.name}`;
}

/**
 * The names of both orgs as one list (the union), so an item that exists in only one org can still be picked.
 * `la` and `lb` are {status: "ok" | "partial" | "failed", items}. Where a list was not read completely, "is it in that org?"
 * is `null` (not known), never `false`. Sorted by label, then API name. Pure.
 */
export function unionItems(kindId, la, lb) {
  const map = new Map();
  const add = (side, list) => {
    for (const it of list?.items || []) {
      const key = itemKey(kindId, it);
      if (!map.has(key)) map.set(key, { key, kindId, name: it.name, namespace: it.namespace || "", object: it.object || "", label: it.label || it.name, a: null, b: null });
      const row = map.get(key);
      row[side] = it;
      if (!row.label || row.label === row.name) row.label = it.label || row.label;
    }
  };
  add("a", la);
  add("b", lb);
  const okA = la?.status === "ok";
  const okB = lb?.status === "ok";
  const rows = [...map.values()].map((r) => ({
    ...r,
    api: fullName(kindId, r),
    inA: r.a ? true : okA ? false : null,
    inB: r.b ? true : okB ? false : null,
    search: `${r.label} ${fullName(kindId, r)} ${r.object} ${r.namespace}`,
  }));
  rows.sort((x, y) => String(x.label).localeCompare(String(y.label)) || x.api.localeCompare(y.api));
  return rows;
}

/**
 * The row that pressing Enter in the "Search" box means: the one row whose label or API name is exactly what was typed
 * (any capitals), or else the only row the text leaves. null when the box is empty, nothing matches, or several do without one exact match.
 */
export function enterRow(rows, text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t) return null;
  const exact = rows.filter((r) => String(r.label).toLowerCase() === t || String(r.api).toLowerCase() === t);
  if (exact.length === 1) return exact[0];
  const words = searchWords(t);
  const hits = rows.filter((r) => matchesWords(r.search, words));
  return hits.length === 1 ? hits[0] : null;
}

/** Which org(s) have this item, in words: "In both orgs", "Only in <name>", or a sentence saying a list could not be read. */
export function presenceText(row, names) {
  if (row.inA === true && row.inB === true) return "In both orgs";
  if (row.inA === true && row.inB === false) return `Only in ${names.a}`;
  if (row.inB === true && row.inA === false) return `Only in ${names.b}`;
  if (row.inA === true) return `In ${names.a} (the list of ${names.b} could not be read in full)`;
  if (row.inB === true) return `In ${names.b} (the list of ${names.a} could not be read in full)`;
  return "";
}

// ---------- which org is production ----------

const ORG_KIND_LABEL = {
  production: "Production", sandbox: "Sandbox", developer: "Developer Edition org (not production)", trial: "Trial or scratch org (not production)", unknown: "Type not known",
};
/** What kind of org this is. "production" only for an org that is not a sandbox, not a Developer Edition, not a trial. The same rule as the
 *  go-live page (a tool may not import another tool's folder, so the few lines are repeated here). */
export function orgKind(o) {
  if (!o) return "";
  if (o.isSandbox === true) return "sandbox";
  const edition = String(o.edition || "").trim();
  if (!edition) return "unknown";
  if (/developer/i.test(edition)) return "developer";
  if (o.trial === true) return "trial";
  if (o.trial !== false) return "unknown";
  return o.isSandbox === false ? "production" : "unknown";
}
export const orgKindLabel = (o) => ORG_KIND_LABEL[orgKind(o)] || "";

/** Which org goes on the left and which on the right. The production org is on the right when the other one is known not to be production.
 *  Otherwise the org of this tab is on the left and `note` says the person may swap. */
export function defaultSides(thisOrg, otherOrg) {
  const a = orgKind(thisOrg);
  const b = orgKind(otherOrg);
  const known = (k) => k && k !== "unknown";
  if (a === "production" && known(b) && b !== "production") return { left: otherOrg, right: thisOrg, note: "" };
  if (b === "production" && known(a) && a !== "production") return { left: thisOrg, right: otherOrg, note: "" };
  if (a === "production" && b === "production") return { left: thisOrg, right: otherOrg, note: "Both orgs are production orgs. Use Swap if you want them the other way round." };
  return { left: thisOrg, right: otherOrg, note: "The page cannot tell which of the two is production. Use Swap if you want them the other way round." };
}

/** The only other org, when exactly one was found (it is picked for the person); null for none or several. */
export function onlyOtherOrg(choices) {
  return Array.isArray(choices) && choices.length === 1 ? choices[0] : null;
}

// ---------- text lines ----------

/** The lines of a text. A trailing line break does not make an extra empty line. */
export function textLines(text) {
  const s = String(text ?? "");
  if (s === "") return [];
  const parts = s.split(/\r\n|\r|\n/);
  if (parts[parts.length - 1] === "") parts.pop();
  return parts;
}

const isPlain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const POSITION_KEYS = new Set(["locationX", "locationY"]);
const byCode = (x, y) => (x < y ? -1 : x > y ? 1 : 0);

/** One value as text lines under `label` (an empty value gives no line). Used by the flow text. */
function flowValueLines(label, v, depth, opts, top) {
  const pad = "  ".repeat(depth);
  if (v === null || v === undefined || v === "") return [];
  if (Array.isArray(v)) {
    if (!v.length) return [];
    let items = v.map((x, i) => ({ x, i }));
    // The collections of a flow (decisions, assignments, ...) have no meaningful order: sort them by name so the same flow gives the same text.
    // Lists inside an element (rules, conditions, connectors) keep the order Salesforce gives, because the order can matter there.
    if (top) items = [...items].sort((p, q) => byCode(String(p.x?.name ?? ""), String(q.x?.name ?? "")) || p.i - q.i);
    const out = [];
    items.forEach(({ x }, idx) => {
      const tag = isPlain(x) && typeof x.name === "string" && x.name ? x.name : String(idx + 1);
      out.push(...flowValueLines(`${label}[${tag}]`, x, depth, opts, false));
    });
    return out;
  }
  if (isPlain(v)) {
    const keys = Object.keys(v).filter((k) => opts.positions || !POSITION_KEYS.has(k)).sort(byCode);
    const inner = [];
    for (const k of keys) inner.push(...flowValueLines(k, v[k], depth + 1, opts, false));
    return inner.length ? [`${pad}${label}:`, ...inner] : [];
  }
  if (typeof v === "string" && /[\r\n]/.test(v)) return [`${pad}${label}: |`, ...textLines(v).map((l) => `${pad}  ${l}`)];
  return [`${pad}${label}: ${v}`];
}

/**
 * The metadata of one flow version as readable text lines: keys in alphabetical order, one value per line, indented by depth,
 * empty and missing values left out (so an org on a newer release that returns more empty keys gives the same text), the lists of
 * elements sorted by name. Canvas positions (`locationX`, `locationY`) are left out unless `positions` is true.
 * Nothing is hidden otherwise: an Id that differs between orgs shows as a difference. Pure and stable: the same flow gives the same lines.
 */
export function flowToLines(metadata, { positions = false } = {}) {
  if (!isPlain(metadata)) return [];
  const opts = { positions: !!positions };
  const out = [];
  for (const k of Object.keys(metadata).filter((x) => opts.positions || !POSITION_KEYS.has(x)).sort(byCode)) {
    out.push(...flowValueLines(k, metadata[k], 0, opts, true));
  }
  return out;
}

const yesNo = (v) => (v === true ? "yes" : v === false ? "no" : "not set");

/** A validation rule as labelled lines: active, description, error message, error location, error condition formula. */
export function ruleToLines(r) {
  const out = [];
  out.push(`Active: ${yesNo(r?.active)}`);
  out.push(`Description: ${r?.description ? String(r.description).replace(/\s*[\r\n]+\s*/g, " ") : "(none)"}`);
  out.push(`Error message: ${r?.errorMessage ? String(r.errorMessage).replace(/\s*[\r\n]+\s*/g, " ") : "(none)"}`);
  out.push(`Error location: ${r?.errorDisplayField ? `the field ${r.errorDisplayField}` : "top of the page (no field)"}`);
  const f = textLines(r?.errorConditionFormula);
  out.push("Error condition formula:");
  if (f.length) for (const l of f) out.push(`  ${l}`);
  else out.push("  (none)");
  return out;
}

// ---------- the sides ----------

/** A short note about the version shown for a flow: "Version 5 (active)" or "Not active; showing version 4 (the latest)". */
export function sideNote(side) {
  if (side?.state !== "ok") return "";
  if (side.kind === "flow") {
    const v = side.versionNumber !== null && side.versionNumber !== undefined ? `version ${side.versionNumber}` : "a version whose number was not given";
    return side.versionKind === "active" ? `Active version: ${v}` : `Not active; showing ${v} (the latest)`;
  }
  return "";
}

/** The lines to compare for a side that was read. */
export function sideLines(side, { positions = false } = {}) {
  if (side?.state !== "ok") return [];
  if (side.kind === "flow") return flowToLines(side.metadata, { positions });
  if (side.kind === "rule") return ruleToLines(side.rule);
  return textLines(side.body);
}

/** What the page says for a side that is missing or could not be read: {headline, plain, raw}. */
export function sideMessage(side, orgName) {
  if (side?.state === "missing") return { headline: `Not in ${orgName}`, plain: `${orgName} does not have it. The question was answered: there is nothing with this name there.`, raw: "" };
  if (side?.state === "unreadable") {
    return { headline: `Could not be read in ${orgName}`, plain: side.hidden ? HIDDEN_PLAIN : side.plain || "Salesforce would not let us read it.", raw: side.raw || "" };
  }
  return null;
}

/** The "other details" of two sides that were read (API version, status, object, events): the ones that differ. */
export function detailDiffs(sa, sb) {
  const da = new Map((sa?.details || []).map(([k, v]) => [k, v]));
  const db = new Map((sb?.details || []).map(([k, v]) => [k, v]));
  const out = [];
  for (const k of [...new Set([...da.keys(), ...db.keys()])]) {
    const x = da.has(k) ? String(da.get(k)) : "(not given)";
    const y = db.has(k) ? String(db.get(k)) : "(not given)";
    if (x !== y) out.push({ label: k, a: x, b: y });
  }
  return out;
}

// ---------- the line diff ----------

/**
 * Matching lines of two sequences of small integers: [[i, j], ...] with i and j rising, as long as possible (a longest common
 * subsequence, found with Myers' O(ND) algorithm in linear space: the middle snake, then the two halves).
 * `stats.work` counts the steps taken, so a test can bound the work without watching the clock.
 */
export function lcsMatches(a, b, stats = { work: 0 }) {
  const out = [];
  const rec = (aLo, aHi, bLo, bHi) => {
    while (aLo < aHi && bLo < bHi && a[aLo] === b[bLo]) { out.push([aLo, bLo]); aLo++; bLo++; stats.work++; }
    const tail = [];
    while (aLo < aHi && bLo < bHi && a[aHi - 1] === b[bHi - 1]) { aHi--; bHi--; tail.push([aHi, bHi]); stats.work++; }
    if (aLo < aHi && bLo < bHi) {
      const s = middleSnake(a, b, aLo, aHi, bLo, bHi, stats);
      if (!s.x && !s.y && !s.u && !s.v) { for (let t = tail.length - 1; t >= 0; t--) out.push(tail[t]); return; } // cannot happen; never loop
      rec(aLo, aLo + s.x, bLo, bLo + s.y);
      for (let t = 0; t < s.u - s.x; t++) out.push([aLo + s.x + t, bLo + s.y + t]);
      rec(aLo + s.u, aHi, bLo + s.v, bHi);
    }
    for (let t = tail.length - 1; t >= 0; t--) out.push(tail[t]);
  };
  rec(0, a.length, 0, b.length);
  return out;
}

/** The middle snake of a[aLo..aHi) and b[bLo..bHi) (both not empty, first and last items differ): {x, y, u, v}, relative to aLo and bLo. */
function middleSnake(a, b, aLo, aHi, bLo, bHi, stats) {
  const N = aHi - aLo;
  const M = bHi - bLo;
  const delta = N - M;
  const odd = (delta & 1) !== 0;
  const half = Math.ceil((N + M) / 2);
  const off = half + 1;
  const vf = new Int32Array(2 * half + 3);
  const vb = new Int32Array(2 * half + 3);
  for (let d = 0; d <= half; d++) {
    for (let k = -d; k <= d; k += 2) {
      stats.work++;
      let x;
      if (k === -d || (k !== d && vf[off + k - 1] < vf[off + k + 1])) x = vf[off + k + 1];
      else x = vf[off + k - 1] + 1;
      let y = x - k;
      const x0 = x;
      const y0 = y;
      while (x < N && y < M && a[aLo + x] === b[bLo + y]) { x++; y++; stats.work++; }
      vf[off + k] = x;
      const c = delta - k;
      if (odd && c >= -(d - 1) && c <= d - 1 && x + vb[off + c] >= N) return { x: x0, y: y0, u: x, v: y };
    }
    for (let k = -d; k <= d; k += 2) {
      stats.work++;
      let x;
      if (k === -d || (k !== d && vb[off + k - 1] < vb[off + k + 1])) x = vb[off + k + 1];
      else x = vb[off + k - 1] + 1;
      let y = x - k;
      const x0 = x;
      const y0 = y;
      while (x < N && y < M && a[aHi - 1 - x] === b[bHi - 1 - y]) { x++; y++; stats.work++; }
      vb[off + k] = x;
      const c = delta - k;
      if (!odd && c >= -d && c <= d && x + vf[off + c] >= N) return { x: N - x, y: M - y, u: N - x0, v: M - y0 };
    }
  }
  // Not reachable for sequences that differ at both ends; stay safe and treat the whole as one change.
  return { x: 0, y: 0, u: 0, v: 0 };
}

const spaceKey = (s) => s.replace(/\s+/g, "");

/**
 * Compare two lists of lines. Returns
 *   ops: [{t: "=" | "-" | "+", a?: n, b?: n, ta?, tb?}] in unified order (inside one change, the removed lines then the added ones; n is a 1-based line number),
 *   rows: the side-by-side rows [{type: "same" | "changed" | "removed" | "added", a, b, ta, tb, place}] where a removed run and the added run
 *         that follows it are paired into "changed" rows (a removed or added row is left only where one run is longer),
 *   summary: {lines, places, changed, removed, added}, stats: {work}.
 * With `ignoreSpace`, lines are compared with all white space taken out and lines that are empty after that are left out of both sides
 * (so they are not shown: the page says so); line numbers stay those of the full text.
 */
export function diffLines(aLines, bLines, { ignoreSpace = false } = {}) {
  const stats = { work: 0 };
  const pick = (lines) => {
    const idx = [];
    const keys = [];
    lines.forEach((l, i) => {
      const k = ignoreSpace ? spaceKey(l) : l;
      if (ignoreSpace && k === "") return;
      idx.push(i);
      keys.push(k);
    });
    return { idx, keys };
  };
  const A = pick(aLines);
  const B = pick(bLines);
  const ids = new Map();
  const idOf = (k) => { let n = ids.get(k); if (n === undefined) { n = ids.size; ids.set(k, n); } return n; };
  const ia = A.keys.map(idOf);
  const ib = B.keys.map(idOf);
  // Lines that exist on one side only can never match: leave them out of the search, which makes a rewrite cheap.
  const inA = new Set(ia);
  const inB = new Set(ib);
  const ra = [];
  const rb = [];
  const mapA = [];
  const mapB = [];
  ia.forEach((v, i) => { if (inB.has(v)) { ra.push(v); mapA.push(i); } });
  ib.forEach((v, j) => { if (inA.has(v)) { rb.push(v); mapB.push(j); } });
  stats.work += ia.length + ib.length;
  const matches = lcsMatches(ra, rb, stats).map(([i, j]) => [mapA[i], mapB[j]]);

  const ops = [];
  const rows = [];
  let places = 0;
  let changed = 0;
  let removed = 0;
  let added = 0;
  const gap = (pa, i, pb, j) => {
    const r = i - pa;
    const s = j - pb;
    if (!r && !s) return;
    places++;
    const place = places;
    for (let t = 0; t < r; t++) ops.push({ t: "-", a: A.idx[pa + t] + 1, ta: aLines[A.idx[pa + t]] });
    for (let t = 0; t < s; t++) ops.push({ t: "+", b: B.idx[pb + t] + 1, tb: bLines[B.idx[pb + t]] });
    const pairs = Math.min(r, s);
    for (let t = 0; t < pairs; t++) {
      rows.push({ type: "changed", a: A.idx[pa + t] + 1, b: B.idx[pb + t] + 1, ta: aLines[A.idx[pa + t]], tb: bLines[B.idx[pb + t]], place });
      changed++;
    }
    for (let t = pairs; t < r; t++) { rows.push({ type: "removed", a: A.idx[pa + t] + 1, b: null, ta: aLines[A.idx[pa + t]], tb: null, place }); removed++; }
    for (let t = pairs; t < s; t++) { rows.push({ type: "added", a: null, b: B.idx[pb + t] + 1, ta: null, tb: bLines[B.idx[pb + t]], place }); added++; }
  };
  let pa = 0;
  let pb = 0;
  for (const [i, j] of matches) {
    gap(pa, i, pb, j);
    ops.push({ t: "=", a: A.idx[i] + 1, b: B.idx[j] + 1, ta: aLines[A.idx[i]], tb: bLines[B.idx[j]] });
    rows.push({ type: "same", a: A.idx[i] + 1, b: B.idx[j] + 1, ta: aLines[A.idx[i]], tb: bLines[B.idx[j]], place: null });
    pa = i + 1;
    pb = j + 1;
  }
  gap(pa, A.idx.length, pb, B.idx.length);
  return { ops, rows, summary: { lines: changed + removed + added, places, changed, removed, added }, stats };
}

/**
 * Which stretches of rows to show: every changed row with `context` rows around it. A run of unchanged rows is folded when more than
 * `minHidden - 1` rows would be hidden. Returns [{from, to, fold}] covering all rows in order (to is exclusive). `isChange(row)` says
 * whether a row is a change. With no change at all the whole list is one fold.
 */
export function foldPlan(rows, { context = 3, minHidden = 3, isChange = (r) => r.type !== "same" } = {}) {
  const n = rows.length;
  if (!n) return [];
  const show = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (isChange(rows[i])) for (let j = Math.max(0, i - context); j <= Math.min(n - 1, i + context); j++) show[j] = 1;
  }
  const out = [];
  let i = 0;
  while (i < n) {
    let j = i;
    while (j < n && show[j] === show[i]) j++;
    const hidden = show[i] === 0;
    if (hidden && j - i < minHidden) out.push({ from: i, to: j, fold: false });
    else out.push({ from: i, to: j, fold: hidden });
    i = j;
  }
  // merge neighbours of the same kind (a short unfolded run next to a shown run)
  const merged = [];
  for (const s of out) {
    const last = merged[merged.length - 1];
    if (last && last.fold === s.fold) last.to = s.to;
    else merged.push({ ...s });
  }
  return merged;
}

/** Marks inside one changed pair: the part both lines share at the start and at the end, and the middle that differs. */
export function inlineParts(a, b) {
  const x = String(a ?? "");
  const y = String(b ?? "");
  let p = 0;
  const max = Math.min(x.length, y.length);
  while (p < max && x[p] === y[p]) p++;
  let s = 0;
  while (s < max - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
  return {
    pre: x.slice(0, p),
    midA: x.slice(p, x.length - s),
    midB: y.slice(p, y.length - s),
    post: x.slice(x.length - s),
  };
}

// ---------- the unified text ----------

/** Unified diff hunks of `ops` with `context` unchanged lines around each change: "@@ -a,n +b,m @@" and the lines. Pure. */
export function unifiedHunks(ops, { context = 3 } = {}) {
  const n = ops.length;
  const ranges = [];
  for (let i = 0; i < n; i++) {
    if (ops[i].t === "=") continue;
    const from = Math.max(0, i - context);
    const to = Math.min(n, i + context + 1);
    const last = ranges[ranges.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else ranges.push([from, to]);
  }
  const hunks = [];
  let lastA = 0;
  let lastB = 0;
  let cursor = 0;
  const track = (from, to) => {
    for (let i = from; i < to; i++) { if (ops[i].a) lastA = ops[i].a; if (ops[i].b) lastB = ops[i].b; }
  };
  for (const [from, to] of ranges) {
    track(cursor, from);
    let aStart = null;
    let bStart = null;
    let aCount = 0;
    let bCount = 0;
    const lines = [];
    for (let i = from; i < to; i++) {
      const o = ops[i];
      if (o.t !== "+") { if (aStart === null) aStart = o.a; aCount++; }
      if (o.t !== "-") { if (bStart === null) bStart = o.b; bCount++; }
      lines.push(o.t === "=" ? ` ${o.ta}` : o.t === "-" ? `-${o.ta}` : `+${o.tb}`);
    }
    hunks.push({ header: `@@ -${aStart ?? lastA},${aCount} +${bStart ?? lastB},${bCount} @@`, lines });
    track(from, to);
    cursor = to;
  }
  return hunks;
}

// ---------- the comparison ----------

const plural = (n, one, many) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** The summary line, in plain words. */
export function headlineFor(summary, details) {
  if (!summary.lines && !details.length) return "The two versions are the same.";
  const parts = [];
  if (summary.lines) parts.push(`${plural(summary.lines, "line differs", "lines differ")} in ${plural(summary.places, "place", "places")}.`);
  else parts.push("The text is the same.");
  if (details.length) parts.push(`${summary.lines ? "Other details also differ" : "Other details differ"}: ${details.map((d) => d.label).join(", ")}.`);
  return parts.join(" ");
}

/**
 * Compare the two sides of one item.
 *   input: {kindId, item, left: {name, kindLabel}, right: {name, kindLabel}, a, b (the sides as the reader gives them), opts: {ignoreSpace, positions, context}}
 * Returns {verdict: "same" | "differs" | "cannot", headline, breakdown, rows, ops, summary, details, messages: {a, b}, shown: {a, b} (lines of a side that can be
 * shown alone), settings: [words], stats}. A side that is missing or could not be read is never compared with an empty text: the verdict is "cannot"
 * and each such side has a message of its own.
 */
export function compareSides({ kindId, item, left, right, a, b, opts = {} }) {
  const settings = [];
  if (opts.ignoreSpace) settings.push("extra spaces, tabs and blank lines are ignored (blank lines are not shown)");
  if (kindId === "flow") settings.push(opts.positions ? "canvas positions are included" : "canvas positions are left out");
  const msgA = sideMessage(a, left.name);
  const msgB = sideMessage(b, right.name);
  const base = { kindId, item, left, right, a, b, opts, settings, messages: { a: msgA, b: msgB }, details: [], rows: [], ops: [], summary: { lines: 0, places: 0, changed: 0, removed: 0, added: 0 }, stats: { work: 0 }, shown: { a: null, b: null } };
  if (a?.state !== "ok" || b?.state !== "ok") {
    const okSide = a?.state === "ok" ? "a" : b?.state === "ok" ? "b" : null;
    if (okSide) base.shown[okSide] = sideLines(okSide === "a" ? a : b, opts);
    const NOT_SAME = ' This is not a difference and not "the same".';
    let headline;
    if (a?.state === "missing" && b?.state === "missing") headline = "It is in neither org, so there is nothing to compare.";
    else if (okSide && (okSide === "a" ? b : a)?.state === "missing") headline = `It is only in ${okSide === "a" ? left.name : right.name}. It is not in ${okSide === "a" ? right.name : left.name}, so there is nothing to compare it with.`;
    else if (okSide) headline = `It could not be read in ${okSide === "a" ? right.name : left.name}, so the two versions cannot be compared.${NOT_SAME}`;
    else if (a?.state === "unreadable" && b?.state === "unreadable") headline = `It could not be read in either org, so the two versions cannot be compared.${NOT_SAME}`;
    else {
      const part = (s, name) => (s?.state === "missing" ? `is not in ${name}` : `could not be read in ${name}`);
      headline = `It ${part(a, left.name)} and ${part(b, right.name)}, so the two versions cannot be compared.${NOT_SAME}`;
    }
    return { ...base, verdict: "cannot", headline, breakdown: "" };
  }
  const la = sideLines(a, opts);
  const lb = sideLines(b, opts);
  const d = diffLines(la, lb, { ignoreSpace: !!opts.ignoreSpace });
  const details = detailDiffs(a, b);
  const verdict = !d.summary.lines && !details.length ? "same" : "differs";
  const s = d.summary;
  const bits = [];
  if (s.changed) bits.push(`${s.changed.toLocaleString("en-US")} changed`);
  if (s.removed) bits.push(`${s.removed.toLocaleString("en-US")} only in ${left.name}`);
  if (s.added) bits.push(`${s.added.toLocaleString("en-US")} only in ${right.name}`);
  return { ...base, verdict, headline: headlineFor(s, details), breakdown: bits.join(", "), rows: d.rows, ops: d.ops, summary: s, details, stats: d.stats, la, lb };
}

/** The text to copy for a ticket (and to download). Unified-diff style with the org names as headers. Never contains anything but what is on the page. */
export function copyText(cmp, { context = 3 } = {}) {
  const kind = kindById(cmp.kindId);
  const out = [];
  out.push(`Compare: ${kind?.title || cmp.kindId} ${fullName(cmp.kindId, cmp.item)}`);
  const sideLine = (mark, s, side) => {
    const note = sideNote(side);
    return `${mark} ${s.name}${s.kindLabel ? ` (${s.kindLabel})` : ""}${note ? `: ${note}` : ""}`;
  };
  out.push(sideLine("Left  (-)", cmp.left, cmp.a));
  out.push(sideLine("Right (+)", cmp.right, cmp.b));
  if (cmp.settings.length) out.push(`Settings: ${cmp.settings.join("; ")}.`);
  out.push("");
  out.push(cmp.headline);
  if (cmp.breakdown) out.push(`(${cmp.breakdown})`);
  for (const m of [cmp.messages.a, cmp.messages.b]) if (m) out.push(`${m.headline}: ${m.plain}`);
  for (const dd of cmp.details || []) out.push(`${dd.label}: ${dd.a} in ${cmp.left.name}, ${dd.b} in ${cmp.right.name}`);
  if (cmp.verdict === "differs" && cmp.ops.length && cmp.summary.lines) {
    out.push("");
    out.push(`--- ${cmp.left.name}`);
    out.push(`+++ ${cmp.right.name}`);
    for (const h of unifiedHunks(cmp.ops, { context })) {
      out.push(h.header);
      out.push(...h.lines);
    }
  }
  return out.join("\n");
}

/** A file name for the download, with no characters a file system dislikes. */
export function diffFileName(cmp, ext = "diff") {
  const safe = (s) => String(s || "").replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 50);
  return `compare_${safe(cmp.kindId)}_${safe(fullName(cmp.kindId, cmp.item))}_${safe(cmp.left.name)}_vs_${safe(cmp.right.name)}.${ext}`;
}

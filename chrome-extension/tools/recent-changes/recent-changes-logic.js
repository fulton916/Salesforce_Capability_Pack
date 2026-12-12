// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What changed recently, with package.xml: the parts that need no browser and no network. The tests exercise this file.

import { matchesWords, searchWords } from "../../shared/pick.js";
import { toCsv } from "../../shared/csv.js";
import { TYPES, NOT_COVERED, UNNAMED_OBJECT_GROUP, UNNAMED_OBJECT_GROUP_NOTE, UNNAMED_OBJECT_COMMAND } from "./recent-changes-types.js";

// ---------- the period ----------

export const PERIODS = [
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "dates", label: "Between two dates" },
];
export const DEFAULT_PERIOD = "7d";

export function timeZoneName() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "local time"; } catch { return "local time"; }
}

const pad = (n) => String(n).padStart(2, "0");

/** "2026-11-25 14:03:07" in time zone `tz` (the browser's own when omitted). */
export function formatLocal(ms, tz) {
  if (!Number.isFinite(ms)) return "Not recorded";
  const f = new Intl.DateTimeFormat("en-US", { ...(tz ? { timeZone: tz } : {}), hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const p = {};
  for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

/** "2026-11-25 19:03:07 UTC". */
export function formatUtc(ms) {
  if (!Number.isFinite(ms)) return "Not recorded";
  const d = new Date(ms);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
}

/**
 * The period as moments. `now` is a Date; `range` is {from, to} as "YYYY-MM-DD" (the person's own days, "to" included) for "dates".
 * Returns {ok, fromMs, toMs, label, detail, error}: `fromMs` is the first moment included, `toMs` the first moment NOT included
 * (null = up to now). Days are local midnight to local midnight, so across a daylight-saving change a day can be 23 or 25 hours.
 */
export function periodBounds(period, now, range = {}, tz) {
  const known = PERIODS.find((p) => p.value === period);
  if (!known) return { ok: false, error: "Choose a period." };
  if (period === "dates") {
    const day = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); return m ? [Number(m[1]), Number(m[2]) - 1, Number(m[3])] : null; };
    const a = day(range.from);
    const b = day(range.to);
    if (!a || !b) return { ok: false, error: "Choose both a first and a last day." };
    const from = new Date(a[0], a[1], a[2]);
    const to = new Date(b[0], b[1], b[2] + 1);
    if (!(from.getTime() < to.getTime())) return { ok: false, error: "The last day must not be before the first day." };
    return { ok: true, fromMs: from.getTime(), toMs: to.getTime(), label: known.label, detail: `From ${range.from} to ${range.to}, whole days in ${tz || "your time zone"}` };
  }
  const from = new Date(now.getTime());
  if (period === "24h") from.setTime(from.getTime() - 24 * 3600 * 1000);
  else from.setDate(from.getDate() - { "7d": 7, "30d": 30, "90d": 90 }[period]);
  return { ok: true, fromMs: from.getTime(), toMs: null, label: known.label, detail: `${known.label}: from ${formatLocal(from.getTime(), tz)} until now (${tz || "your time zone"})` };
}

// ---------- what a row can do ----------

export const key = (c) => `${c.type}:${c.id}`;

/** Installed components are shown (switch) but never ticked: their names matched Salesforce's own list in nearly all cases compared (2,004 of 2,006 installed Apex classes in one org), not in all, so this page does not offer them (they are hidden by default and never ticked). */
export const INSTALLED_WHY = "It comes from an installed package. Its name matched Salesforce's own list in nearly all cases that were checked, but not in all, so this page does not offer installed components for ticking.";

/** Why this row cannot be ticked, or "" when it can. */
export function whyNotTickable(c) {
  if (!c.member) return c.why || "The name could not be built.";
  if (c.unsure) return c.why || "Whether this belongs to an installed package is not known.";
  if (c.own) return "It belongs to your own namespace; its name in a package.xml was not checked.";
  if (c.installed) return INSTALLED_WHY;
  return "";
}
export const tickable = (c) => whyNotTickable(c) === "";

// ---------- filtering and grouping ----------

/** The group that holds components with no recorded person while one person is chosen. */
export const UNKNOWN_WHO_GROUP = { id: "unknownWho", label: "Changed in this period, by whom is not known" };
export const UNKNOWN_WHO_TEXT = "Salesforce does not record who last changed these, so they cannot be matched to the person you chose. They are listed here so they are not lost.";

/** Options: { types: Set|null (null = all), words: [], showInstalled, person (a person was chosen when reading) }. */
export function filterComponents(components, opts = {}) {
  const words = opts.words || [];
  return components.filter((c) => {
    if (opts.types && !opts.types.has(c.type)) return false;
    if (!opts.showInstalled && c.installed) return false;
    if (words.length && !matchesWords(`${c.label} ${c.name} ${c.object} ${c.who} ${c.typeLabel} ${c.member || ""}`, words)) return false;
    return true;
  });
}

export const parseWords = (text) => searchWords(text);

/**
 * Groups for the page, in the order of the kind list; the "by whom is not known" group comes last and only when a person was chosen.
 * Fields of objects Salesforce gives this page no name for come together in one group of their own ("apart": true, with a `note`), just
 * before the "by whom is not known" group, so thousands of them do not bury the rest. A group with a component in Unfiled Public or in a folder that is not shared
 * carries a `note` about it.
 * Each group: { id, label, rows (newest first), unknownWho, apart, note }.
 */
export function groupComponents(components, { person = false } = {}) {
  const by = new Map();
  const unknown = [];
  const apart = [];
  for (const c of components) {
    if (person && !c.whoKnown) { unknown.push(c); continue; }
    if (c.unnamedObject) { apart.push(c); continue; }
    if (!by.has(c.type)) by.set(c.type, []);
    by.get(c.type).push(c);
  }
  const out = [];
  for (const t of TYPES) {
    const rows = by.get(t.id);
    if (rows) out.push({ id: t.id, label: t.label, rows: sortRows(rows), unknownWho: false, apart: false, note: rows.some((c) => c.warn) ? GROUP_WARN : "" });
  }
  if (apart.length) out.push({ id: UNNAMED_OBJECT_GROUP.id, label: UNNAMED_OBJECT_GROUP.label, rows: sortRows(apart), unknownWho: false, apart: true, note: UNNAMED_OBJECT_GROUP_NOTE, noteCommand: UNNAMED_OBJECT_COMMAND });
  if (unknown.length) out.push({ id: UNKNOWN_WHO_GROUP.id, label: UNKNOWN_WHO_GROUP.label, rows: sortRows(unknown), unknownWho: true, apart: false, note: "" });
  return out;
}

const GROUP_WARN = "Some of these are in Unfiled Public or in a folder that is not shared with anyone. A retrieve gives only what the person retrieving may see or run, so a ticked component there can be missing from the result. Each such row says so.";

/** The rows in the order the page shows them (group by group), for the CSV and the copied list. */
export const pageOrder = (components, { person = false } = {}) => groupComponents(components, { person }).flatMap((g) => g.rows);

/**
 * How many of these rows can go in a package.xml and why the others cannot, in plain words. `reasons` is an array of { key, count, text }
 * (only reasons that occur), `text` a sentence for the top of the result.
 */
export function tickSummary(rows) {
  const n = (x) => x.toLocaleString("en-US");
  const can = rows.filter(tickable).length;
  // every row that cannot be ticked is counted in exactly one place; an installed-package row is always counted as installed
  // (named or not), so the installed numbers add up to the number shown for installed packages on the page
  const count = { unnamedObject: 0, installed: 0, own: 0, other: 0 };
  let instNamed = 0;
  let instUnnamed = 0;
  for (const c of rows) {
    if (tickable(c)) continue;
    if (c.installed) { count.installed++; if (c.member) instNamed++; else instUnnamed++; }
    else if (c.unnamedObject) count.unnamedObject++;
    else if (c.member && c.own && !c.unsure) count.own++;
    else count.other++;
  }
  const words = {
    unnamedObject: (k) => `${n(k)} ${k === 1 ? "is a field" : "are fields"} of objects Salesforce does not name to this page, so this page cannot look up the names and does not offer them (listed apart)`,
    installed: (k) => `${n(k)} ${k === 1 ? "comes" : "come"} from installed packages and ${k === 1 ? "is" : "are"} not offered${instUnnamed ? ` (${n(instNamed)} with a name, ${n(instUnnamed)} without a name)` : ""}`,
    own: (k) => `${n(k)} ${k === 1 ? "belongs" : "belong"} to your own namespace, whose names were not checked`,
    other: (k) => `${n(k)} cannot be named or would not come back in a retrieve (each row says why)`,
  };
  const reasons = Object.keys(count).filter((k) => count[k]).map((k) => ({ key: k, count: count[k], text: words[k](count[k]) }));
  const left = rows.length - can;
  const text = `${n(rows.length)} ${rows.length === 1 ? "component is" : "components are"} shown. ${n(can)} can go in a package.xml.${left ? ` The other ${n(left)} cannot: ${reasons.map((r) => r.text).join("; ")}.` : ""}`;
  return { shown: rows.length, can, left, reasons, text };
}

/** Newest first; equal moments by name, so the order never jumps. */
export function sortRows(rows) {
  return rows.slice().sort((a, b) => (b.ms ?? -1) - (a.ms ?? -1) || String(a.name).localeCompare(String(b.name)) || String(a.object).localeCompare(String(b.object)));
}

export function typeCounts(components) {
  const m = new Map();
  for (const c of components) m.set(c.type, (m.get(c.type) || 0) + 1);
  return m;
}

// ---------- package.xml ----------

/** XML text for a name: &, <, >, " and ' become entities. Control characters that XML 1.0 forbids are dropped (they cannot be in a name). */
export function xmlEscape(text) {
  return String(text)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/** The package.xml for exactly these components (each one must be tickable; others are left out and counted). Versions as "68.0". */
export function packageXml(components, apiVersion) {
  const byType = new Map();
  let left = 0;
  for (const c of components) {
    if (!tickable(c)) { left++; continue; }
    if (!byType.has(c.meta)) byType.set(c.meta, new Set());
    byType.get(c.meta).add(c.member);
  }
  const names = [...byType.keys()].sort();
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<Package xmlns="http://soap.sforce.com/2006/04/metadata">'];
  for (const n of names) {
    lines.push("    <types>");
    for (const m of [...byType.get(n)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) lines.push(`        <members>${xmlEscape(m)}</members>`);
    lines.push(`        <name>${xmlEscape(n)}</name>`);
    lines.push("    </types>");
  }
  lines.push(`    <version>${xmlEscape(apiVersion)}</version>`);
  lines.push("</Package>");
  return { text: lines.join("\n") + "\n", types: names.length, members: [...byType.values()].reduce((n, s) => n + s.size, 0), left };
}

export function packageFileName(now = new Date()) {
  return `package-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.xml`;
}

// ---------- ticks ----------

/** The ticked components, in the order of `components`; ticks for components that are no longer in the list are ignored. */
export function tickedComponents(components, ticked) {
  return components.filter((c) => ticked.has(key(c)));
}

/** Tick or untick these rows (rows that cannot be ticked are never ticked). Returns a new Set. */
export function setTicks(ticked, rows, on) {
  const next = new Set(ticked);
  for (const c of rows) {
    if (on && tickable(c)) next.add(key(c));
    else if (!on) next.delete(key(c));
  }
  return next;
}

/** "All ticked" for a set of rows: true when every tickable row is ticked (and there is at least one). */
export function allTicked(rows, ticked) {
  const t = rows.filter(tickable);
  return t.length > 0 && t.every((c) => ticked.has(key(c)));
}

// ---------- the honest words ----------

export const LIMITS = [
  "Salesforce keeps only the LAST person who changed a component. Choosing a person therefore misses components that someone else changed after them.",
  "Components that were deleted do not appear: Salesforce no longer holds them.",
  "A changed date can move without a person editing: a deployment, a package update or a Salesforce release can touch it.",
  "Lightning pages have a changed date but no \"changed by\". With a person chosen they are listed on their own, not matched to anybody.",
  "A flow with several changed versions is one component (its newest changed version), and the package.xml names the flow, not a version.",
];

export const notCovered = () => NOT_COVERED;

/**
 * What to say about the read, never "nothing changed" while a kind is missing.
 * `kinds`: [{id, label, status, count, problem}]. Returns { complete, problems: [{label, text}], total }.
 */
export function coverage(kinds) {
  const problems = [];
  let total = 0;
  for (const k of kinds) {
    total += k.count || 0;
    if (k.status === "failed") problems.push({ id: k.id, label: k.label, text: k.problem || "Could not be read." });
    else if (k.status === "incomplete") problems.push({ id: k.id, label: k.label, text: k.problem || "Only part of it was read." });
    else if (k.status === "cancelled") problems.push({ id: k.id, label: k.label, text: k.problem || "Not read: the search was stopped." });
  }
  const read = kinds.filter((k) => k.status === "ok").length;
  const noted = kinds.filter((k) => k.note).length;
  return { complete: problems.length === 0, problems, total, read, of: kinds.length, noted, notes: kinds.filter((k) => k.note).map((k) => ({ label: k.label, text: k.note })) };
}

export function coverageLine(cov) {
  if (cov.complete) return cov.noted ? `All ${cov.of} kinds of component were asked for. ${cov.noted} ${cov.noted === 1 ? "has" : "have"} a note: not everything read there can go in a package.xml.` : `All ${cov.of} kinds of component were read.`;
  return `${cov.read} of ${cov.of} kinds of component were read completely. ${cov.problems.length} ${cov.problems.length === 1 ? "was" : "were"} not: ${cov.problems.map((p) => p.label).join(", ")}.`;
}

/** The line above the list. */
export function statusLine({ shown, found, installedHidden, cov, ticked }) {
  const parts = [];
  parts.push(shown === found ? `Found ${found.toLocaleString("en-US")} ${found === 1 ? "component" : "components"}.` : `Showing ${shown.toLocaleString("en-US")} of ${found.toLocaleString("en-US")} components.`);
  if (installedHidden) parts.push(`${installedHidden.toLocaleString("en-US")} from installed packages ${installedHidden === 1 ? "is" : "are"} left out.`);
  if (!cov.complete) parts.push(`Not everything was read (${cov.problems.length} of ${cov.of} kinds); see below.`);
  if (ticked) parts.push(`${ticked.toLocaleString("en-US")} ticked.`);
  return parts.join(" ");
}

/** The text when nothing is listed. It never says "nothing changed" when a kind could not be read. */
export function emptyText({ cov, person, filtered, installedHidden }) {
  if (filtered) return "Nothing matches the filters. Clear them to see everything that was found.";
  if (!cov.complete) return `Nothing was found in the ${cov.read} ${cov.read === 1 ? "kind" : "kinds"} that could be read, but ${cov.problems.length} could not be read completely (listed below), so this does not mean nothing changed.`;
  if (installedHidden) return `Nothing outside installed packages was found; ${installedHidden} from installed packages ${installedHidden === 1 ? "is" : "are"} left out (tick the switch to show them).`;
  return person ? "None of the kinds this page reads has a component whose last change was by this person in this period. Someone else may have changed a component after them (Salesforce keeps only the last person)." : "None of the kinds this page reads has a component changed in this period. Deleted components and the kinds listed under \"Not covered\" cannot be seen here.";
}

// ---------- copy and files ----------

export function csvRows(components, { tz, person = false } = {}) {
  const head = ["Kind", "Label", "API name", "Object", "Name in package.xml", "Can be put in a package.xml", "Changed by", `Changed (${tz || "your time"})`, "Changed (UTC)", "Versions changed (flows)", "From an installed package"];
  const rows = [head];
  for (const c of pageOrder(components, { person })) {
    const why = whyNotTickable(c);
    rows.push([c.typeLabel, c.label, c.name, c.object, c.member || "", why ? `No: ${why}` : c.warn ? `Yes, but: ${c.warn}` : "Yes", c.whoKnown ? c.who || "Not recorded" : "Not recorded by Salesforce", formatLocal(c.ms, tz), formatUtc(c.ms), c.versions > 0 ? c.versions : "", c.installed ? "Yes" : "No"]);
  }
  return rows;
}

export const csvText = (components, opts) => toCsv(csvRows(components, opts));
export const csvFileName = (now = new Date()) => `recent-changes-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}.csv`;

/** Plain text for a ticket: the period, the person, what was and was not read, and the list. */
export function ticketText({ components, periodDetail, personName, cov, tz, orgName }) {
  components = pageOrder(components, { person: !!personName });
  const lines = [];
  lines.push(`Components changed${orgName ? ` in ${orgName}` : ""}`);
  lines.push(`Period: ${periodDetail}`);
  lines.push(`Person: ${personName || "everyone"}${personName ? " (Salesforce keeps only the last person who changed a component)" : ""}`);
  lines.push(coverageLine(cov));
  for (const p of cov.problems) lines.push(`  Not read completely: ${p.label}: ${p.text}`);
  for (const p of cov.notes || []) lines.push(`  Note: ${p.label}: ${p.text}`);
  lines.push(`Times are in ${tz || "your time zone"}.`);
  lines.push("");
  for (const c of components) {
    const who = c.whoKnown ? c.who || "not recorded" : "not recorded by Salesforce";
    lines.push(`${c.typeLabel}: ${c.label}${c.name && c.name !== c.label ? ` (${c.name})` : ""}${c.object ? ` on ${c.object}` : ""} | ${formatLocal(c.ms, tz)} | ${who}`);
  }
  return lines.join("\n") + "\n";
}

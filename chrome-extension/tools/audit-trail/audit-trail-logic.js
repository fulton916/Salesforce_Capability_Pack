// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Search the Setup Audit Trail: pure logic (no browser, no network). The period bounds, the types of change, the changes
// as the page keeps them, the search words, the three pick lists with their counts, sorting, the honest "this is only
// part of it" wording, the copy text, the CSV rows and a fake org for demo mode. Every loop is a plain loop: 650,000
// changes must stay quick. The step-by-step filtering that keeps typing smooth is in audit-trail-pipeline.js.

import { isSalesforceId } from "../../shared/users-logic.js";
import { NO_KIND, kindName } from "./audit-trail-kinds.js";

export { NO_KIND };
export const PERIODS = [
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "all", label: "Everything Salesforce keeps (about 180 days)" },
  { value: "dates", label: "Choose dates" },
];
export const DEFAULT_PERIOD = "30d";
export const NO_SECTION = "No area of Setup recorded";
export const NO_USER = "No user recorded";
export const HIDDEN_USER = "A user you can't see";
export const PAGE_ROWS = 200;
export const COPY_LIMIT = 100;
export const MAX_HELD = 1000000; // the most changes the page holds in memory; at this number the search stops and says so
export const SEARCH_HINT = 'Type words in any order; changes with the words together come first. Use "quotes" for an exact phrase. Put a minus sign before a word to leave it out, for example -login.';

/**
 * The types of change in the "Type of change" box. Salesforce applies the type itself, with `Action LIKE` for each
 * pattern (see typeCondition in audit-trail-read.js), so a narrow search is quick. The patterns are fixed here; nothing a
 * person types ever goes into a query. All were tried against real orgs. LIKE is not case sensitive.
 */
export const CHANGE_TYPES = [
  { id: "all", label: "All changes", patterns: [] },
  { id: "flows", label: "Flows", patterns: ["%flow%", "%interaction%"] },
  { id: "flownames", label: "Flow name changes", patterns: ["%interactiondef%"] },
  { id: "permissions", label: "Permission sets and profiles", patterns: ["%permset%", "%permissionset%", "%profile%", "%setupentityaccess%", "%permissionselfhealing%"] },
  { id: "fields", label: "Fields and picklists", patterns: ["%CF%", "%picklist%", "%customfield%", "%unipick%"] },
  { id: "layouts", label: "Page layouts and Lightning pages", patterns: ["%layout%", "%flexipage%"] },
  { id: "code", label: "Apex and Lightning code", patterns: ["%apex%", "%trigger%", "%lightningweb%", "%aura%"] },
  { id: "loginas", label: "Logging in as another user", patterns: ["suOrgAdmin%", "suLog%"] },
];
export const DEFAULT_TYPE = "all";
/** The type that compares the names a flow had: it always reads everything Salesforce keeps and finds the changes in memory (audit-trail-flownames.js). */
export const FLOW_NAMES_TYPE = "flownames";
export const typeOf = (id) => CHANGE_TYPES.find((t) => t.id === id) || null;
export const FLOWS_TIP = "Looking for a name change? Choose Flow name changes in Type of change. It also finds names that changed without a \"Renamed\" line.";

const pad = (n, w = 2) => String(n).padStart(w, "0");
const nf = (n) => Number(n).toLocaleString("en-US");

/** A 15 or 18 character Salesforce Id (letters and digits only): the only kind of value that goes into a query. */
export const isUserId = (id) => typeof id === "string" && /^[A-Za-z0-9]{15,18}$/.test(id);

// ---------- time ----------

/** The browser's time zone name, for example "America/New_York". */
export function timeZoneName() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "local time"; } catch { return "local time"; }
}

/** "2026-11-25T19:03:07Z": the form a SOQL date-time literal takes (no quotes, no milliseconds). */
export function soqlDate(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

const formatters = new Map();
/** "2026-11-25 14:03:07" in time zone `tz` (the browser's own when omitted). */
export function formatLocal(ms, tz) {
  if (!Number.isFinite(ms)) return "Not recorded";
  const key = tz || "";
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { ...(tz ? { timeZone: tz } : {}), hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(key, f);
  }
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

/** Salesforce writes "2026-11-25T19:03:07.000+0000". Returns milliseconds, or null when it cannot be read. */
export function parseSfDate(s) {
  if (typeof s !== "string" || !s) return null;
  const ms = Date.parse(s.replace(/([+-])(\d{2})(\d{2})$/, "$1$2:$3"));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * The period as dates. `now` is a Date; `range` is {from, to} as "YYYY-MM-DD" (local days, "to" included) for "dates".
 * Returns {ok, from, to, label, detail, error}: `from` is the first moment included, `to` the first moment NOT included
 * (null = up to now); null `from` = no start. The days are the person's own days (local midnight), so across a
 * daylight-saving change a day can be 23 or 25 hours long; the query carries the exact UTC moments.
 */
export function periodBounds(period, now, range = {}) {
  const known = PERIODS.find((p) => p.value === period);
  if (!known) return { ok: false, error: "Choose a period." };
  const label = known.label;
  if (period === "all") return { ok: true, from: null, to: null, label, detail: "Everything Salesforce keeps (about 180 days)" };
  if (period === "dates") {
    const day = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "")); return m ? [Number(m[1]), Number(m[2]) - 1, Number(m[3])] : null; };
    const a = day(range.from);
    const b = day(range.to);
    if (!a || !b) return { ok: false, error: "Choose both a first and a last day." };
    const from = new Date(a[0], a[1], a[2]);
    const to = new Date(b[0], b[1], b[2] + 1);
    if (!(from.getTime() < to.getTime())) return { ok: false, error: "The last day must not be before the first day." };
    return { ok: true, from, to, label, detail: `From ${range.from} to ${range.to}, whole days in your time zone` };
  }
  const from = new Date(now.getTime());
  if (period === "24h") from.setTime(from.getTime() - 24 * 3600 * 1000);
  else from.setDate(from.getDate() - { "7d": 7, "30d": 30, "90d": 90 }[period]);
  return { ok: true, from, to: null, label, detail: `${label}, from ${formatLocal(from.getTime())} until now` };
}

// ---------- kinds ----------

/** The plain name for Salesforce's code ("createdinteractiondefversion" -> "Flow version created"); a code the table does not know is only split into words. */
export const kindLabel = kindName;

// ---------- changes as the page keeps them ----------

/**
 * One SetupAuditTrail record as the page keeps it. `seq` is its place in Salesforce's own order (newest first).
 * `intern` (a Map, optional) makes equal texts one string, and `meta` (shared by every change with the same person, area,
 * code and so on) holds the lower-case search text and the sort keys once instead of once per change. `dl` is the
 * lower-case text of the change itself; when the text has no capitals it is the same string, so no copy is kept.
 */
export function entryFromRecord(r, seq, intern = null) {
  const sh = intern ? (v) => { if (!v) return ""; const k = intern.get(v); if (k !== undefined) return k; intern.set(v, v); return v; } : (v) => v || "";
  const userId = sh(r.CreatedById);
  const userName = sh(r.CreatedBy?.Name);
  const username = sh(r.CreatedBy?.Username);
  const action = sh(r.Action);
  const section = sh(r.Section);
  const delegate = sh(r.DelegateUser);
  const namespace = sh(r.ResponsibleNamespacePrefix);
  const display = r.Display || "";
  const key = `${userId}|${userName}|${username}|${action}|${section}|${delegate}|${namespace}`;
  let meta = intern ? intern.get(`\u0000${key}`) : undefined;
  if (!meta) {
    const kind = kindLabel(action);
    meta = {
      kind,
      hay: [section, action, kind, userName, username, userId, delegate, namespace].join("\n").toLowerCase(),
      who: (userName || username || "").toLowerCase(), sectionKey: section.toLowerCase(), kindKey: kind.toLowerCase(),
    };
    if (intern) intern.set(`\u0000${key}`, meta);
  }
  const lower = display.toLowerCase();
  return {
    seq, id: r.Id || "", action, kind: meta.kind, section, display, ms: parseSfDate(r.CreatedDate), userId, userName, username, delegate, namespace,
    dl: lower === display ? display : lower, meta,
  };
}

// ---------- search ----------

/**
 * An Id typed in the search box also finds its other length. Only for Id-shaped text (an 18 character Id with at least
 * one digit and the right Salesforce checksum), so an ordinary word is left alone. Returns the lower-case other forms
 * to look for, or null. (A 15 character Id needs none: it is the start of its own 18 character form, and the search is
 * a plain substring search.)
 */
export function idAlternates(raw) {
  const s = String(raw || "");
  if (s.length === 18 && /\d/.test(s) && isSalesforceId(s)) return [s.slice(0, 15).toLowerCase()];
  return null;
}

/** Words and "quoted phrases" to find (`include`) and to leave out (`exclude`, a leading minus). All lower case.
 * `alts` (only present when an Id was typed) maps a term to the other forms of that Id. */
export function parseSearch(text) {
  let s = String(text ?? "");
  if ((s.match(/"/g) || []).length % 2 === 1) s += '"'; // an unfinished quote runs to the end
  const include = [];
  const exclude = [];
  let alts = null;
  const re = /(-?)"([^"]*)"|(-?)([^\s"]+)/g;
  let m;
  while ((m = re.exec(s))) {
    const neg = (m[1] ?? m[3]) === "-";
    const raw = (m[1] !== undefined && m[2] !== undefined ? m[2] : m[4]).trim();
    const term = raw.toLowerCase();
    if (!term || (term === "-" && !neg)) continue; // a lone minus sign is still being typed
    (neg ? exclude : include).push(term);
    const alt = idAlternates(raw);
    if (alt) { if (!alts) alts = new Map(); alts.set(term, alt); }
  }
  return alts ? { include, exclude, alts } : { include, exclude };
}

const termIn = (parsed, term, hay) => {
  if (hay.includes(term)) return true;
  const alt = parsed.alts?.get(term);
  if (alt) for (let i = 0; i < alt.length; i++) if (hay.includes(alt[i])) return true;
  return false;
};

/** True when the lower-case text has every word and none of the left-out ones. */
export function searchMatches(parsed, hay) {
  for (let i = 0; i < parsed.include.length; i++) if (!termIn(parsed, parsed.include[i], hay)) return false;
  for (let i = 0; i < parsed.exclude.length; i++) if (termIn(parsed, parsed.exclude[i], hay)) return false;
  return true;
}

/** The same for one change: the words may be in its text or in what is recorded about it (person, area of Setup, plain name and Salesforce's code). */
export function entryMatches(parsed, e) {
  const inc = parsed.include;
  const exc = parsed.exclude;
  for (let i = 0; i < inc.length; i++) if (!termIn(parsed, inc[i], e.dl) && !termIn(parsed, inc[i], e.meta.hay)) return false;
  for (let i = 0; i < exc.length; i++) if (termIn(parsed, exc[i], e.dl) || termIn(parsed, exc[i], e.meta.hay)) return false;
  return true;
}

// ---------- words together, in order (ranking only: it never changes what matches) ----------

/** True when the character at `i` is a separator: not a letter or digit, and not the line break that parts two recorded fields. */
function isSepAt(h, i) {
  const c = h.charCodeAt(i);
  if (c === 10) return false;
  if (c >= 48 && c <= 57) return false;
  if (c >= 97 && c <= 122) return false;
  if (c < 128) return true;
  return !/[\p{L}\p{N}]/u.test(h[i]);
}

/** Do terms[i..] follow, in order, from position `pos` with only separators between? */
function followsFrom(h, terms, i, pos) {
  if (i === terms.length) return true;
  const t = terms[i];
  for (let q = pos; ; q++) {
    if (h.startsWith(t, q) && followsFrom(h, terms, i + 1, q + t.length)) return true;
    if (q >= h.length || !isSepAt(h, q)) return false;
  }
}

/** Are all the words in this lower-case text together and in the order typed (only separators between)? */
export function wordsTogether(terms, h) {
  const t0 = terms[0];
  let at = h.indexOf(t0);
  while (at !== -1) {
    if (followsFrom(h, terms, 1, at + t0.length)) return true;
    at = h.indexOf(t0, at + 1);
  }
  return false;
}

/** Does the search rank? Only with two or more words to find (a quoted phrase is one word). */
export const ranksWords = (parsed) => parsed.include.length >= 2;

/** For a change that matches: are the words together, in order, in its text or in one recorded field? (Id alternates are ignored.) */
export function entryTogether(parsed, e) {
  // The line break between two recorded fields is not a separator, so a run of words never crosses it.
  return wordsTogether(parsed.include, e.dl) || wordsTogether(parsed.include, e.meta.hay);
}

/** The line under the status: how many changes have the words together (listed first). "" when nothing is ranked. */
export function rankNote(together, apart) {
  if (!together) return "";
  if (!apart && together === 1) return "The 1 change has the words together, in this order.";
  if (!apart) return `All ${nf(together)} have the words together, in this order.`;
  return `${nf(together)} ${together === 1 ? "has" : "have"} the words together, in this order, and ${together === 1 ? "is" : "are"} listed first.`;
}
export const APART_LABEL = "Words apart";

/** Cut `text` into [{text, hit}] so the page can mark what was searched for (it builds nodes; never HTML). */
export function highlightParts(text, parsed) {
  const s = String(text ?? "");
  if (!parsed || !parsed.include.length || !s) return [{ text: s, hit: false }];
  const lower = s.toLowerCase();
  if (lower.length !== s.length) return [{ text: s, hit: false }]; // some letters change length in lower case: skip marking
  const ranges = [];
  const terms = [];
  for (const t of parsed.include) { terms.push(t); const a = parsed.alts?.get(t); if (a) for (const x of a) terms.push(x); }
  for (const term of terms) {
    let at = lower.indexOf(term);
    while (at !== -1 && ranges.length < 500) {
      ranges.push([at, at + term.length]);
      at = lower.indexOf(term, at + term.length);
    }
  }
  if (!ranges.length) return [{ text: s, hit: false }];
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [ranges[0].slice()];
  for (let i = 1; i < ranges.length; i++) {
    const last = merged[merged.length - 1];
    if (ranges[i][0] <= last[1]) { if (ranges[i][1] > last[1]) last[1] = ranges[i][1]; } else merged.push(ranges[i].slice());
  }
  const out = [];
  let pos = 0;
  for (const [a, b] of merged) {
    if (a > pos) out.push({ text: s.slice(pos, a), hit: false });
    out.push({ text: s.slice(a, b), hit: true });
    pos = b;
  }
  if (pos < s.length) out.push({ text: s.slice(pos), hit: false });
  return out;
}

// ---------- the three pick lists ----------

export const FACETS = ["section", "kind", "person"];
export const FACET_TITLES = { section: "Area of Setup", kind: "Kind of change", person: "Person" };
const FACET_UNITS = { section: ["area", "areas"], kind: ["kind", "kinds"], person: ["person", "people"] };

/** "9 areas", "1 kind", "12 people", and ", 2 chosen" when some are chosen: the short line on a pick list's heading. */
export function facetCountText(facet, n, chosen = 0) {
  const [one, many] = FACET_UNITS[facet];
  return `${nf(n)} ${n === 1 ? one : many}${chosen ? `, ${chosen} chosen` : ""}`;
}

export function emptyFilters() {
  const facet = () => ({ inc: new Set(), exc: new Set() });
  return { search: "", section: facet(), kind: facet(), person: facet(), delegateOnly: false, packageOnly: false, who: null };
}

/** "A user you can't see (005...)": the Id is recorded but Salesforce does not return that user to this page. */
export const hiddenLabel = (id) => `${HIDDEN_USER} (${id})`;

/** Who made the entry, as recorded: the name, else the Id with plain words, else "No user recorded" (only when there is no Id at all). */
export const whoLabel = (e) => e.userName || (e.userId ? hiddenLabel(e.userId) : NO_USER);

/** The people in these changes, built one change at a time: `add(e)` for each, `build()` for {id -> {id, name, username, label}}. Two people with one name are told apart by username. */
export function createPeople() {
  const people = new Map();
  const byName = new Map();
  return {
    add(e) {
      if (people.has(e.userId)) return;
      people.set(e.userId, { id: e.userId, name: e.userName, username: e.username, label: "" });
      const n = (e.userName || "").toLowerCase();
      byName.set(n, (byName.get(n) || 0) + 1);
    },
    build() {
      const out = new Map();
      for (const [id, p] of people) {
        const q = { ...p };
        if (!q.id) q.label = NO_USER;
        else if (!q.name) q.label = hiddenLabel(q.id);
        else q.label = byName.get(q.name.toLowerCase()) > 1 && q.username ? `${q.name} (${q.username})` : q.name;
        out.set(id, q);
      }
      return out;
    },
  };
}

/** The people in these changes by Id. */
export function buildPeople(entries) {
  const c = createPeople();
  for (let i = 0; i < entries.length; i++) c.add(entries[i]);
  return c.build();
}

// The kind list is by the shown NAME: several of Salesforce's codes may share one name, and they are one row.
const keyOf = { section: (e) => e.section, kind: (e) => e.kind, person: (e) => e.userId };
export const facetKey = (facet, e) => keyOf[facet](e);

/** The label of one pick-list option. */
export function optionLabel(facet, key, people) {
  if (facet === "section") return key || NO_SECTION;
  if (facet === "kind") return key || NO_KIND; // the key is already the shown name
  return people?.get(key)?.label || (key ? hiddenLabel(key) : NO_USER);
}

const passes = (f, key) => (f.inc.size === 0 || f.inc.has(key)) && !f.exc.has(key);

/**
 * Applies the words, the three lists and the two ticks one change at a time: `add(e)` for each change (in order), then
 * `shown` and `counts`. `counts[facet]` is a Map key -> number of changes that pass everything EXCEPT that list, so each
 * list shows what choosing one of its options would give. The page feeds it a slice at a time; `runFilters` feeds it all.
 */
export function createTally(filters, { rank = true } = {}) {
  const parsed = parseSearch(filters.search);
  // With two or more words the matching changes are split in two: the words together and in order, then the words apart
  // (each keeps the order they came in). `shown` is the two joined; `groups` gives the two lists.
  const ranked = rank && ranksWords(parsed);
  const together = [];
  const apart = [];
  let joined = null;
  const { section, kind, person } = filters;
  const counts = { section: new Map(), kind: new Map(), person: new Map(), kindCodes: new Map() }; // kindCodes: shown name -> the codes seen under it
  const shown = [];
  const bump = (m, k) => m.set(k, (m.get(k) || 0) + 1);
  const hasWords = parsed.include.length > 0 || parsed.exclude.length > 0;
  const { delegateOnly, packageOnly } = filters;
  return {
    counts, parsed,
    get shown() {
      if (!ranked) return shown;
      if (!joined || joined.length !== together.length + apart.length) joined = together.concat(apart);
      return joined;
    },
    get groups() { return ranked ? { together, apart } : null; },
    add(e) {
      if (hasWords && !entryMatches(parsed, e)) return;
      if (delegateOnly && !e.delegate) return;
      if (packageOnly && !e.namespace) return;
      const a = passes(section, e.section);
      const b = passes(kind, e.kind);
      const c = passes(person, e.userId);
      if (b && c) bump(counts.section, e.section);
      if (a && c) {
        bump(counts.kind, e.kind);
        let cs = counts.kindCodes.get(e.kind);
        if (!cs) counts.kindCodes.set(e.kind, (cs = new Set()));
        cs.add(e.action);
      }
      if (a && b) bump(counts.person, e.userId);
      if (a && b && c) { if (ranked) (entryTogether(parsed, e) ? together : apart).push(e); else shown.push(e); }
    },
  };
}

/** Apply the words, the three lists and the two ticks in one pass. Returns {shown, counts}; `shown` keeps the order of `entries`. */
export function runFilters(entries, filters, opts) {
  const t = createTally(filters, opts);
  for (let i = 0; i < entries.length; i++) t.add(entries[i]);
  return { shown: t.shown, counts: t.counts, groups: t.groups };
}

/**
 * The options of one list: every key counted, plus every chosen key even at 0, with its label and state
 * ("include", "exclude" or ""). Newest-biggest first. `find` narrows by label (and code or username).
 */
export function facetOptions(facet, counts, filters, people, find = "") {
  const keys = new Set(counts[facet].keys());
  for (const k of filters[facet].inc) keys.add(k);
  for (const k of filters[facet].exc) keys.add(k);
  const words = String(find || "").toLowerCase().split(/\s+/).filter(Boolean);
  const out = [];
  for (const key of keys) {
    const label = optionLabel(facet, key, people);
    if (words.length) {
      const extra = facet === "kind" ? [...(counts.kindCodes?.get(key) || [])].join(" ") : facet === "person" ? `${people?.get(key)?.username || ""} ${key}` : "";
      const hay = `${label} ${extra}`.toLowerCase();
      if (!words.every((w) => hay.includes(w))) continue;
    }
    out.push({ key, label, codes: facet === "kind" ? [...(counts.kindCodes?.get(key) || [])].filter(Boolean).sort() : undefined, count: counts[facet].get(key) || 0, state: filters[facet].inc.has(key) ? "include" : filters[facet].exc.has(key) ? "exclude" : "" });
  }
  out.sort((x, y) => y.count - x.count || (x.label < y.label ? -1 : x.label > y.label ? 1 : 0));
  return out;
}

/** Change one option: mode "include", "exclude" (hide), or "only" (just this one). Choosing it again clears it. */
export function toggleChoice(filters, facet, mode, key) {
  const f = filters[facet];
  if (mode === "only") { f.inc = new Set([key]); f.exc.delete(key); return; }
  if (mode === "include") {
    if (f.inc.has(key)) f.inc.delete(key); else { f.inc.add(key); f.exc.delete(key); }
    return;
  }
  if (f.exc.has(key)) f.exc.delete(key); else { f.exc.add(key); f.inc.delete(key); }
}

export function hasFilters(filters) {
  return !!(filters.who || String(filters.search || "").trim() || filters.delegateOnly || filters.packageOnly || FACETS.some((x) => filters[x].inc.size || filters[x].exc.size));
}

/** The filters in use as short pieces for removable chips: [{text, remove: {type, facet?, mode?, key?}}]. */
export function filterChips(filters, people) {
  const chips = [];
  if (filters.who) chips.push({ text: `${CHIP_LABELS[filters.who.choice] || CHOICE_LABELS[filters.who.choice]}: ${personWords(filters.who.person)}`, remove: { type: "who" } });
  if (String(filters.search || "").trim()) chips.push({ text: `Words: ${filters.search.trim()}`, remove: { type: "search" } });
  for (const facet of FACETS) {
    for (const key of filters[facet].inc) chips.push({ text: `${FACET_TITLES[facet]}: ${optionLabel(facet, key, people)}`, remove: { type: "choice", facet, mode: "include", key } });
    for (const key of filters[facet].exc) chips.push({ text: `Hiding ${FACET_TITLES[facet]}: ${optionLabel(facet, key, people)}`, remove: { type: "choice", facet, mode: "exclude", key } });
  }
  if (filters.delegateOnly) chips.push({ text: ANOTHER_USER_ONLY, remove: { type: "delegate" } });
  if (filters.packageOnly) chips.push({ text: "Only changes from a managed package", remove: { type: "package" } });
  return chips;
}

export function removeChip(filters, remove) {
  if (remove.type === "who") filters.who = null;
  else if (remove.type === "search") filters.search = "";
  else if (remove.type === "delegate") filters.delegateOnly = false;
  else if (remove.type === "package") filters.packageOnly = false;
  else if (remove.type === "choice") toggleChoice(filters, remove.facet, remove.mode, remove.key);
}

export function clearFilters(filters) {
  const fresh = emptyFilters();
  for (const k of Object.keys(fresh)) filters[k] = fresh[k];
}

/** The Clear button says what it clears: "Clear the person, words and filters". */
export function clearLabel(filters) {
  const parts = [];
  if (filters.who) parts.push("person");
  if (String(filters.search || "").trim()) parts.push("words");
  if (filters.delegateOnly || filters.packageOnly || FACETS.some((x) => filters[x].inc.size || filters[x].exc.size)) parts.push("filters");
  if (!parts.length) return "Clear filters";
  const last = parts.pop();
  return `Clear the ${parts.length ? `${parts.join(", ")} and ` : ""}${last}`;
}

// ---------- the person: made by them, made to them ----------

export const CHOICES = ["by", "to", "either"];
export const CHOICE_LABELS = { by: "Changes made by them", to: "Changes made to them", either: "Both" };
const CHIP_LABELS = { either: "Made by or to" }; // "Both" alone says little on a chip
export const ANOTHER_USER_ONLY = "Only changes with another user recorded (for example Login As)";
export const ANOTHER_USER_TAG = "Another user is recorded (for example Login As)";
export const HOW_MAKER = "Made by them";
export const HOW_DELEGATE = "Salesforce recorded them as a second user on this change (for example Login As)";
/** The hint under "Changes made by them". It claims no more than is known: the exact meaning of the second user is not proven. */
export const BY_HINT = "This finds the changes they made. It also finds changes where Salesforce recorded them as a second user, which happens with Login As.";
export const HOW_NAME_ONLY = "Matched by name only. It may be another person with this name.";
export const HOW_NAME_ALSO = "their name is also in the text";
const HOW_TO = { id: "Matched by their Id", username: "Matched by their username", email: "Matched by their email", name: HOW_NAME_ONLY };
export const STALE_TEXT = "The list below is not for this choice of person. Press Search to search again.";
/** For "Changes made to them" and "Both": Salesforce cannot search for who a change was made to, so every change of the period is looked through. */
export const SEARCH_LIMIT_NOTE = "Salesforce cannot search for who a change was made to, so this page reads every change in the period and looks for their Id, username, email or name. A name alone may be another person.";
export const PERSON_FACET_HINT = "The person Salesforce recorded for the change. If a second user is recorded too, it is shown on the change.";

/** "Changes made by X", "Changes made to X" or "Changes made by or to X" (null with nobody picked). */
export function madeLine(who) {
  if (!who) return null;
  const how = { by: "by", to: "to", either: "by or to" }[who.choice] || "by";
  return `Changes made ${how} ${personWords(who.person)}`;
}

/** The line under the results heading: the period, the type of change, which changes (with a person) and the time zone. */
export function readLineText({ detail, typeLabel, who, tz }) {
  const made = madeLine(who);
  return `${detail}. Type of change: ${typeLabel}.${made ? ` ${made}.` : ""} Times are in ${tz || timeZoneName()}.`;
}

/** The person as one line: "Name (username)", the name alone, or the Id when nothing else is known. */
export function personWords(p) {
  if (!p) return "Everyone";
  if (p.name) return p.username ? `${p.name} (${p.username})` : p.name;
  return p.username || (p.id ? `User Id ${p.id}` : "Everyone");
}

/** Salesforce Ids differ in capitals, so only the first 15 characters are compared, exactly. */
export const id15 = (id) => String(id || "").slice(0, 15);

/**
 * Can a read that covered `cover` answer for `who` ({person, choice} or null)? `cover` is {kind: "all"} (the whole period,
 * nobody picked: any person and choice can be worked out from it) or {kind: "by", id15, username} (Salesforce was asked
 * for one person's entries as maker or delegate: it answers only "made by" for that same person).
 */
export function coverageFits(cover, who) {
  if (!cover) return false;
  if (!who) return cover.kind === "all";
  if (cover.kind === "all") return true;
  return who.choice === "by" && id15(who.person.id) === cover.id15 && String(who.person.username || "").toLowerCase() === cover.username;
}

/** What a read for `who` must ask Salesforce: only "made by" can be narrowed there (never for flow name changes, which need every flow change). */
export function readFor(who, type = "") {
  if (type === FLOW_NAMES_TYPE) return { userId: "", delegateUser: "", cover: { kind: "all" } }; // the names are compared over everything; the person is picked in memory
  if (who && who.choice === "by") return { userId: who.person.id, delegateUser: who.person.username || "", cover: { kind: "by", id15: id15(who.person.id), username: String(who.person.username || "").toLowerCase() } };
  return { userId: "", delegateUser: "", cover: { kind: "all" } };
}

const WORD = "\\p{L}\\p{N}_";
const escapeRe = (c) => c.replace(/[.*+?^${}()|[\]\\\/]/g, "\\$&");
const APOS = /['‘’ʼ´`]/;
const DASH = /[-‐‑‒–]/;

/** The regular expression for a full name as whole words: spaces collapse, apostrophes and hyphens come in several shapes. */
function nameRegex(name) {
  let body = "";
  for (const ch of name) {
    if (/\s/.test(ch)) body += "\\s+";
    else if (APOS.test(ch)) body += "['‘’ʼ´`]";
    else if (DASH.test(ch)) body += "[-‐‑‒–]";
    else body += escapeRe(ch);
  }
  return new RegExp(`(?<![${WORD}]|[\\p{L}\\p{N}]-)${body}(?![${WORD}]|-[\\p{L}\\p{N}])`, "giu");
}

/** What is needed to recognise one person in an entry: the Id, their usernames and emails, and their name. */
export function personMatcher(person) {
  const id = String(person?.id || "");
  const cands = [];
  const add = (text, kind) => {
    const t = String(text || "").trim().toLowerCase();
    if (!t || cands.some((c) => c.text === t)) return;
    cands.push({ text: t, kind });
  };
  for (const [text, kind] of [[person?.username, "username"], [person?.email, "email"]]) {
    add(text, kind);
    const t = String(text || "").trim().toLowerCase();
    if (t) add(t.endsWith(".invalid") ? t.slice(0, -8) : `${t}.invalid`, kind); // a sandbox may add or drop ".invalid"
  }
  const name = String(person?.name || "").normalize("NFC").trim().replace(/\s+/g, " ");
  const nameOk = !!name && (name.includes(" ") || [...name].length >= 4);
  return { id15: id15(id), usernameLower: String(person?.username || "").trim().toLowerCase(), cands, name, nameRe: nameOk ? nameRegex(name) : null };
}

const ID_TOKEN = /(?<![A-Za-z0-9_])[A-Za-z0-9]{15,18}(?![A-Za-z0-9_])/g;
const ADDRESS_BEFORE = /[a-z0-9._%+\-@]/;
const ADDRESS_AFTER = /[a-z0-9_@%+\-]/;
const OTHER_ID_AFTER = /^\s*\((?:UserID:\s*\[|User,\s*)([A-Za-z0-9]{15,18})(?![A-Za-z0-9])/;

/**
 * Does this entry's text mention the person? Strongest first: their Id (a whole 15 or 18 character token, the first 15
 * characters equal exactly), their username or email (a whole address, not part of a longer one), their full name as whole
 * words. A name that is directly followed by "(UserID: [<other Id>])" or "(User, <other Id>)" is somebody else and is
 * ignored. Returns null, or {how: "id" | "username" | "email" | "name"}. This looks only at the text, never at who made
 * the entry (`madeBy` does that); `personView` combines the two per choice: "made to" alone ignores the maker, so an entry
 * the person made whose text has only their name is still name-only; "either" counts a made-by entry as certain.
 */
export function matchMadeTo(display, m) {
  if (!display || !m) return null;
  if (m.id15 && display.includes(m.id15)) {
    ID_TOKEN.lastIndex = 0;
    let t;
    while ((t = ID_TOKEN.exec(display))) {
      if ((t[0].length === 15 || t[0].length === 18) && t[0].startsWith(m.id15)) return { how: "id" };
    }
  }
  if (m.cands.length) {
    const lower = display.toLowerCase();
    for (const c of m.cands) {
      let at = lower.indexOf(c.text);
      while (at !== -1) {
        const end = at + c.text.length;
        const before = at === 0 ? "" : lower[at - 1];
        const after = lower[end] || "";
        let ok = !(before && ADDRESS_BEFORE.test(before)) && !(after && ADDRESS_AFTER.test(after));
        if (ok && after === "." && /[a-z0-9]/.test(lower[end + 1] || "")) ok = false; // ".uat" and other longer endings
        if (ok) return { how: c.kind };
        at = lower.indexOf(c.text, at + 1);
      }
    }
  }
  if (m.nameRe) {
    let text = display;
    if (/[̀-ͯ]/.test(text)) text = text.normalize("NFC");
    m.nameRe.lastIndex = 0;
    let x;
    while ((x = m.nameRe.exec(text))) {
      const rest = text.slice(x.index + x[0].length, x.index + x[0].length + 60);
      const other = OTHER_ID_AFTER.exec(rest);
      if (other && other[1].slice(0, 15) !== m.id15) continue; // another person with this name
      return { how: "name" };
    }
  }
  return null;
}

/** "maker" when the recorded maker is the person, "delegate" when the delegate user is their username, else null. */
export function madeBy(e, m) {
  if (m.id15 && e.userId && e.userId.startsWith(m.id15)) return "maker";
  if (m.usernameLower && e.delegate && e.delegate.toLowerCase() === m.usernameLower) return "delegate";
  return null;
}

/**
 * One change as seen for `who` ({person, choice}): a copy with `how` (plain words: why it is here) and `viaDelegate`, or
 * null when it is not about them. `m` is `personMatcher(who.person)`.
 */
export function viewOne(e, who, m) {
  const parts = [];
  let via = false;
  let sure = false; // made by them (only for "by" and "either"), or found by Id, username or email: certain
  if (who.choice !== "to") { // "Changes made to them" never looks at the maker: being the maker does not prove the name in the text is them
    const b = madeBy(e, m);
    if (b === "maker") { parts.push(HOW_MAKER); sure = true; }
    else if (b === "delegate") { parts.push(HOW_DELEGATE); via = true; sure = true; }
  }
  if (who.choice !== "by") {
    const t = matchMadeTo(e.display, m);
    if (t) {
      // A name in the text of a change already certain (made by them) is a plain extra fact, with no warning.
      parts.push(t.how === "name" && sure ? HOW_NAME_ALSO : HOW_TO[t.how]);
      if (t.how !== "name") sure = true;
    }
  }
  return parts.length ? { ...e, how: parts.join("; "), viaDelegate: via, nameOnly: !sure } : null;
}

/** The changes that are about `who`, each through `viewOne`. With nobody picked the changes are returned as they are. Pure; one pass. */
export function personView(entries, who) {
  if (!who) return entries;
  const m = personMatcher(who.person);
  const out = [];
  for (let i = 0; i < entries.length; i++) {
    const v = viewOne(entries[i], who, m);
    if (v) out.push(v);
  }
  return out;
}

// ---------- sorting ----------

export const SORT_COLUMNS = ["when", "who", "section", "what", "kind", "how"];

const sortKey = {
  when: (e) => e.ms ?? 0,
  who: (e) => e.meta.who,
  section: (e) => e.meta.sectionKey,
  what: (e) => e.dl,
  kind: (e) => e.meta.kindKey,
  how: (e) => e.howKey || "", // flow name changes only
};

/** Compare two changes for a column and direction. Nothing recorded sorts last, whichever way the column goes; ties keep Salesforce's own order (`seq`). */
export function sortCompare(key = "when", dir = "desc") {
  const sign = dir === "asc" ? 1 : -1;
  const get = sortKey[key] || sortKey.when;
  return (x, y) => {
    const a = get(x);
    const b = get(y);
    if (a !== b) {
      if (a === "") return 1;
      if (b === "") return -1;
      return (a < b ? -1 : 1) * sign;
    }
    return x.seq - y.seq;
  };
}

/** A sorted copy. Default: newest first. */
export function sortEntries(list, key = "when", dir = "desc") {
  const n = list.length;
  const get = sortKey[key] || sortKey.when;
  const keys = new Array(n);
  const idx = new Array(n);
  for (let i = 0; i < n; i++) { idx[i] = i; keys[i] = get(list[i]); }
  const sign = dir === "asc" ? 1 : -1;
  idx.sort((x, y) => {
    const a = keys[x];
    const b = keys[y];
    if (a !== b) {
      if (a === "") return 1;
      if (b === "") return -1;
      return (a < b ? -1 : 1) * sign;
    }
    return list[x].seq - list[y].seq;
  });
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = list[idx[i]];
  return out;
}

/**
 * The first `k` changes of the sorted order, without sorting the whole list (one pass, a short sorted list kept on the
 * side). Equal to `sortEntries(list, key, dir).slice(0, k)`; the page uses it so a long list stays quick to draw.
 */
export function topEntries(list, key, dir, k) {
  if (k >= list.length || list.length <= 4000) return sortEntries(list, key, dir).slice(0, k);
  if (key === "when") {
    // Salesforce sends the changes newest first, so the list is usually already in When order: then the answer is the start
    // or the end of the list, found by one cheap look instead of 650,000 comparisons.
    let inOrder = true;
    for (let i = 1; i < list.length; i++) {
      const a = list[i - 1];
      const b = list[i];
      if ((b.ms ?? 0) > (a.ms ?? 0) || b.seq < a.seq) { inOrder = false; break; }
    }
    if (inOrder) {
      if (dir !== "asc") return list.slice(0, k); // newest first; equal moments keep Salesforce's order, which is the list's order
      let cut = list.length - k; // oldest first: the last k, widened to the start of the group with the same moment
      while (cut > 0 && (list[cut - 1].ms ?? 0) === (list[cut].ms ?? 0)) cut--;
      return sortEntries(list.slice(cut), key, dir).slice(0, k);
    }
  }
  const cmp = sortCompare(key, dir);
  const get = sortKey[key] || sortKey.when;
  const best = [];
  let worst = null; // the last of the k best so far, once there are k
  let worstKey;
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (worst !== null) {
      const kk = get(e);
      if (kk === worstKey ? e.seq > worst.seq : !(cmp(e, worst) < 0)) continue; // cannot be among the first k
    }
    let lo = 0;
    let hi = best.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cmp(best[mid], e) <= 0) lo = mid + 1; else hi = mid; }
    best.splice(lo, 0, e);
    if (best.length > k) best.pop();
    if (best.length >= k) { worst = best[best.length - 1]; worstKey = get(worst); }
  }
  return best;
}

/** `sortEntries` for a ranked search: the words together first, then the words apart, each in the chosen order. */
export function sortRanked(groups, key = "when", dir = "desc") {
  return sortEntries(groups.together, key, dir).concat(sortEntries(groups.apart, key, dir));
}

/** `topEntries` for a ranked search: equal to `sortRanked(...).slice(0, k)`, and each group keeps its own quick way. */
export function topRanked(groups, key, dir, k) {
  const first = topEntries(groups.together, key, dir, k);
  if (first.length >= k) return first;
  return first.concat(topEntries(groups.apart, key, dir, k - first.length));
}

/** The oldest and newest moment among the changes (loops, no spread). */
export function timeSpan(entries) {
  let min = null;
  let max = null;
  for (let i = 0; i < entries.length; i++) {
    const ms = entries[i].ms;
    if (!Number.isFinite(ms)) continue;
    if (min === null || ms < min) min = ms;
    if (max === null || ms > max) max = ms;
  }
  return { min, max };
}

/**
 * Where "Keep searching" continues from: the oldest second held, and the Ids held from that second (the next search asks for
 * that second again, so those changes are dropped, and none is lost or doubled). null when no change has a time.
 */
export function continuationStart(entries) {
  const { min } = timeSpan(entries);
  if (!Number.isFinite(min)) return null;
  const sec = Math.floor(min / 1000);
  const skipIds = new Set();
  for (let i = 0; i < entries.length; i++) if (entries[i].id && Math.floor(entries[i].ms / 1000) === sec) skipIds.add(entries[i].id);
  return { oldestMs: min, skipIds };
}

// ---------- keyboard focus after a redraw ----------

/**
 * Which control gets the keyboard focus after a list was rebuilt. `before` and `after` are the control keys in order, `key` is
 * the one that had focus. The same control when it still exists; else `prefer` (for example the first row a "Show more" added);
 * else the next control that survived, then the nearest one before it; else null (the caller falls back to the search box).
 */
export function chooseFocus(before, after, key, prefer = null) {
  if (key === null || key === undefined) return null;
  const has = new Set(after);
  if (has.has(key)) return key;
  if (prefer !== null && prefer !== undefined && has.has(prefer)) return prefer;
  const at = before.indexOf(key);
  if (at === -1) return after.length ? after[0] : null;
  for (let i = at + 1; i < before.length; i++) if (has.has(before[i])) return before[i];
  for (let i = at - 1; i >= 0; i--) if (has.has(before[i])) return before[i];
  return null;
}

// ---------- honest wording ----------

const changes = (n) => `${nf(n)} ${n === 1 ? "change" : "changes"}`;

/** How the changes of a picked person are described for the choice: "made by them", "about them" or "made by or about them". */
export const aboutThem = (choice) => (choice === "to" ? "about them" : choice === "either" ? "made by or about them" : "made by them");

/** The person box: true when the picked person must go now, because the box was emptied (typing, cut, select all and delete). */
export const personEmptied = (value, hasPerson) => !!hasPerson && !String(value ?? "").trim();

/**
 * Where the keyboard goes when a search ends. `stopHadFocus`: the keyboard was on Stop (or Stop was pressed and the browser
 * dropped the focus to the page body); `active`: "stop", "body" or "other" (the person moved it somewhere else: never steal it).
 * Returns "keep" (the Keep searching button, when shown), "status" (the status line), or null (leave the focus alone).
 */
export function focusAfterSearch({ stopPressed = false, active = "other", keepShown = false } = {}) {
  const had = active === "stop" || (stopPressed && active === "body");
  if (!had) return null;
  return keepShown ? "keep" : "status";
}

/** "24,000 of 104,966, back to 2026-..." (the total is left out when it is not known): how far a search got. */
export const coverageWords = (cov, tz) => {
  if (!cov || !Number.isFinite(cov.checked)) return "";
  return `${Number.isFinite(cov.total) ? `${nf(cov.checked)} of ${nf(cov.total)}` : changes(cov.checked)}${backText(cov, tz)}`;
};
const backText = (cov, tz) => (Number.isFinite(cov.oldestMs) ? `, back to ${formatLocal(cov.oldestMs, tz)}` : "");

/** Where the search can go on: the "Keep searching" button, or (in exported text, which has no button) the page. */
const goOnText = (cov, onPage, keepOk = true) => (cov.canMore
  ? (onPage
    ? (keepOk ? 'Press "Keep searching" to go on, or choose a shorter period or a type of change.' : "Press Search to search again, or choose a shorter period or a type of change.")
    : "To check them too, search again for a shorter period or one type of change.")
  : "Choose a shorter period or a type of change to see them.");

/**
 * `cov`: {status: "complete"|"stopped"|"failed"|"short"|"limit"|"running", checked, total (number or null), oldestMs, maxHeld, canMore}.
 * Returns the sentence that stays above the results whenever the list is not the whole period, or null when it is.
 * `onPage`: the sentence sits above the real button, so it can name it, and the status line right below it has the numbers, so
 * they are not said twice. In exported text (copy, CSV) there is no button and no status line, so the numbers are here.
 */
export function partialNote(cov, tz, { onPage = false, keepOk = true } = {}) {
  if (!cov || cov.status === "complete") return null;
  const date = Number.isFinite(cov.oldestMs) ? formatLocal(cov.oldestMs, tz) : null;
  const searched = cov.searched ? " Changes about this person in the part that was not checked are not in this list." : "";
  const older = `${date ? `Changes older than ${date}` : "Older changes"} were NOT checked.${searched}`;
  const numbers = onPage ? "" : ` ${Number.isFinite(cov.total) ? `${nf(cov.checked)} of ${nf(cov.total)} changes` : changes(cov.checked)} ${cov.checked === 1 ? "was" : "were"} checked${backText(cov, tz)}.`;
  if (cov.status === "running") {
    return onPage
      ? `Still searching. Older changes have not been checked yet.${searched}`
      : `This list is NOT complete. The search was still running when this was made.${numbers} ${older} Wait until the search is done, then make this again.`;
  }
  if (cov.status === "limit") {
    const at = Number.isFinite(cov.maxHeld) ? nf(cov.maxHeld) : nf(MAX_HELD);
    return `The search stopped at ${at} changes, which is the most this page can hold. ${older} Choose a shorter period or a type of change, then search again.`;
  }
  const reason = cov.status === "stopped" ? "You stopped the search."
    : cov.status === "short" ? "Salesforce sent fewer changes than it counted."
    : "The search stopped because of a problem.";
  return `${reason} Not everything was checked.${numbers} ${older} ${goOnText(cov, onPage, keepOk)}`;
}

/** "from 2026-... to 2026-..." for a finished search that looked at the whole period ("in the period" when the dates are not known). */
function datesOf(cov, tz) {
  const from = Number.isFinite(cov.fromMs) ? formatLocal(cov.fromMs, tz) : Number.isFinite(cov.oldestMs) ? formatLocal(cov.oldestMs, tz) : null;
  // Chosen dates end at the first moment NOT included (midnight after the last day): show the last second that is included.
  const to = Number.isFinite(cov.toMs) ? formatLocal(cov.toExclusive ? cov.toMs - 1000 : cov.toMs, tz) : null;
  return from && to ? `from ${from} to ${to}` : "in the period";
}
/** "25,431 changes from 2026-... to 2026-...". */
const checkedRange = (cov, tz) => `${changes(cov.checked)} ${datesOf(cov, tz)}`;

/** The sentence for a finished search that looked at the whole period: "All 25,431 changes from ... to ... were checked." */
export const allCheckedText = (cov, tz) => `All ${checkedRange(cov, tz)} ${cov.checked === 1 ? "was" : "were"} checked.`;

/** How many of these changes are certain (made by them, or found by Id, username or email) and how many only match their name. */
export function matchCounts(entries) {
  let nameOnly = 0;
  for (let i = 0; i < entries.length; i++) if (entries[i].nameOnly) nameOnly++;
  return { certain: entries.length - nameOnly, nameOnly };
}

/** "0 are certain. 6 match by name only, so they could be about another person with the same name."; "" when none is name-only. */
export function matchBreakdown(c) {
  if (!c || !c.nameOnly) return "";
  const one = c.nameOnly === 1;
  return `${nf(c.certain)} ${c.certain === 1 ? "is" : "are"} certain. ${nf(c.nameOnly)} ${one ? "matches" : "match"} by name only, so ${one ? "it" : "they"} could be about another person with the same name.`;
}

export const KEEP_DAYS = 180;
export const OLD_ALL_TEXT = "Salesforce keeps about 180 days of changes. This period is older than that, so there is nothing to search.";
export const OLD_START_TEXT = "Salesforce keeps only about 180 days, so anything older than that is not in this list.";

/**
 * The one sentence for a finished search that has nothing about the person or type asked for. `checked` is how many changes were
 * held. When Salesforce was asked for the person (`askedFor`), `checked` counts only that person's changes, so zero means
 * they made none; after a search of everyone it is every change of the period, so the sentence says none of those were theirs.
 * Never says that no changes were recorded when changes were recorded.
 */
export function noneFoundText(cov, tz, { checked = 0, typeLabel = null, person = "", choice = "by", askedFor = false } = {}) {
  if (cov?.oldAll && checked === 0) return OLD_ALL_TEXT;
  const dates = datesOf(cov || {}, tz);
  const type = typeLabel ? ` of the type ${typeLabel}` : "";
  if (!person || checked === 0) {
    if (person && askedFor) return `Nothing found. ${person} made no changes${type} ${dates}.`;
    return typeLabel ? `No changes${type} ${dates}.` : `No changes were recorded ${dates}.`;
  }
  const one = checked === 1;
  const all = one ? "The 1 change" : `None of the ${nf(checked)} changes`;
  const rest = { by: [`was not made by ${person}.`, `were made by ${person}.`], to: [`is not about ${person}.`, `are about ${person}.`], either: [`was not made by or about ${person}.`, `were made by or are about ${person}.`] }[choice] || [`is not about ${person}.`, `are about ${person}.`];
  return `Nothing found. ${all}${type} ${dates} ${one ? rest[0] : rest[1]}`;
}

/**
 * The line above the table. Without a person: "Found 12 changes. All 25,431 changes from ... to ... were checked.", or with no
 * words or filters "Showing all 25,431 changes from ... to ... ." With a person picked, `about` is how many of the changes
 * checked are about them: a number, or {certain, nameOnly}. When nothing at all was found for what was asked, this line only
 * says "Found 0 changes." and the box below it says why (`noneFoundText`), so the two never say different things.
 */
export function statusLine(shown, checked, cov, about = null, tz, choice = "by") {
  const done = !!cov && cov.status === "complete";
  const total = about !== null && typeof about === "object" ? about.certain + about.nameOnly : about;
  const split = about !== null && typeof about === "object" ? matchBreakdown(about) : "";
  const range = done ? checkedRange(cov, tz) : "";
  const older = done && cov.oldStart && !cov.oldAll ? ` ${OLD_START_TEXT}` : "";
  const checkedSentence = done ? allCheckedText(cov, tz) : cov ? `Not everything was checked: ${coverageWords(cov, tz)}.` : "";
  let s;
  if (done && (about === null ? checked === 0 : total === 0)) return `Found 0 changes.${older}`;
  if (about === null) {
    if (done && shown === checked) return `Showing all ${range}.${older}`;
    s = `Found ${changes(shown)}${done ? "" : " so far"}.`;
  } else {
    const how = aboutThem(choice);
    const lead = split ? `may be ${how}` : how;
    s = shown === total
      ? `${changes(total)} ${lead}.`
      : `Found ${nf(shown)} of the ${changes(total)} that ${split ? "may be" : total === 1 ? "is" : "are"} ${how}.`;
    if (split) s += ` ${split}`;
  }
  return `${checkedSentence ? `${s} ${checkedSentence}` : s}${older}`;
}

/** The line while the search runs: how many were found so far. */
export function readingStatusLine(shown, checked, about = null, choice = "by") {
  if (about === null) return `Found ${nf(shown)} so far.`;
  const split = matchBreakdown(about);
  const n = about.certain + about.nameOnly;
  return `So far ${changes(n)} ${split ? "may be" : "are"} ${aboutThem(choice)}.${split ? ` ${split}` : ""}`;
}

/**
 * What to say when nothing is shown. `baseCount` (with a person picked) is how many changes were about them before the words and lists.
 * `cov` (the finished coverage), `typeLabel` (null for all types), `choice` and `askedFor` (Salesforce was asked for the person)
 * let it say exactly what was and was not found; `hasWords` names the words box when it is part of what hides the changes.
 */
export function emptyText({ checked, partial, filtered, person = "", baseCount = null, baseSplit = "", cover = "", cov = null, tz, typeLabel = null, choice = "by", askedFor = false, hasWords = false }) {
  const n = baseCount ?? checked;
  const what = person ? aboutThem(choice) : "checked";
  const hid = n === 1 ? `The 1 change ${what} does not match your words and filters.` : `None of the ${nf(n)} changes ${what} match your words and filters.`;
  const gap = `Only part of the period was checked${cover ? `: ${cover}` : ""}. There may be matches in the part that was not checked.`;
  const clear = hasWords ? "Clear the words and filters" : "Clear the filters";
  const none = () => noneFoundText(cov, tz, { checked, typeLabel, person, choice, askedFor });
  if (checked === 0) return partial ? `Nothing found yet. ${gap}` : none();
  if (person && baseCount === 0) return partial
    ? `Nothing found for ${person} in the ${changes(checked)} checked. ${gap}`
    : none();
  if (filtered) return partial
    ? `Nothing found. ${hid}${baseSplit ? ` ${baseSplit}` : ""} ${gap} ${clear} to see what was found.`
    : `Nothing found. ${hid}${baseSplit ? ` ${baseSplit}` : ""} ${clear} to see them.`;
  return "No changes.";
}

/** "Looking through the changes... 48,000 of 254,127 checked. 12 found so far." (the last part only when words or filters narrow the list). */
export function progressText({ checked, total, found = null, keep = false }) {
  const done = Number.isFinite(total) ? `${nf(checked)} of ${nf(total)} checked` : `${nf(checked)} checked`;
  return `${keep ? "Searching on through older changes" : "Looking through the changes"}... ${done}.${found === null ? "" : ` ${nf(found)} found so far.`}`;
}
export const STOPPING_TEXT = "Stopping...";

/**
 * The coverage the page keeps after a search: what was checked, going back to when, and whether "Keep searching" can go on.
 * Only a stopped, failed or short search with changes held can go on (not at the limit, not when it is complete).
 */
export function buildCoverage({ status, checked, total, oldestMs, fromMs = null, toMs = null, toExclusive = false, nowMs = null }, { maxHeld = MAX_HELD } = {}) {
  const canMore = (status === "stopped" || status === "failed" || status === "short") && checked > 0 && checked < maxHeld && Number.isFinite(oldestMs);
  // Salesforce keeps about 180 days: a whole period older than that has nothing to find; a period that only starts earlier has a gap.
  const edge = Number.isFinite(nowMs) ? nowMs - KEEP_DAYS * 86400000 : null;
  const oldAll = edge !== null && Number.isFinite(toMs) && toMs <= edge;
  const oldStart = edge !== null && Number.isFinite(fromMs) && fromMs < edge;
  return { status, checked, total, oldestMs, fromMs, toMs, toExclusive, nowMs, oldAll, oldStart, maxHeld, canMore };
}

/** The two bigger searches to offer when nothing was found and everything was checked: a longer period, all types of change. */
export function widerSearches({ period, type, oldAll = false }) {
  if (oldAll) return { longer: false, allTypes: false }; // nothing is kept that far back: a wider search would find nothing either
  return { longer: period !== "all", allTypes: type !== DEFAULT_TYPE };
}

/** What the earlier search was for, in words: "Last 7 days, All changes". */
export const choiceName = (periodLabel, typeLabel) => `${periodLabel}, ${typeLabel}`;
export const earlierChoiceText = (was) => `These results are still for the earlier choice: ${was}. Press Search to look again.`;

// ---------- copy and download ----------

const whoText = (e) => (e.userName ? (e.username ? `${e.userName} (${e.username})` : e.userName) : whoLabel(e));

/** One change as plain text for a ticket. */
export function ticketText(e, { orgName = "", tz } = {}) {
  const lines = ["Setup Audit Trail change"];
  if (orgName) lines.push(`Org: ${orgName}`);
  lines.push(
    `When: ${formatLocal(e.ms, tz)} (${tz || timeZoneName()}), ${formatUtc(e.ms)}`,
    `Who: ${whoText(e)}`,
    `Area of Setup: ${e.section || NO_SECTION}`,
    `Kind of change: ${e.kind} (Salesforce's own code: ${e.action || "none"})`,
    `What changed: ${e.display}`);
  if (e.delegate) lines.push(`Another user is recorded with this change (for example through Login As): ${e.delegate}`);
  if (e.how) lines.push(`How it matched: ${e.how}`);
  if (e.namespace) lines.push(`Managed package (namespace): ${e.namespace}`);
  return lines.join("\n");
}

/** Lines that say what the list is: period, type, person, filters, how much was checked. Used by the copy text and the CSV. */
export function contextLines({ periodDetail, typeLabel = typeOf(DEFAULT_TYPE).label, who, filters, people, cov, tz }) {
  const lines = [`Period: ${periodDetail}`, `Time zone: ${tz || timeZoneName()}`, `Type of change: ${typeLabel}`, `Person searched for: ${personWords(who?.person)}`];
  if (who) {
    lines.push(`Their part in the change: ${CHOICE_LABELS[who.choice]}`);
    if (who.choice !== "by") lines.push(`How it was searched: ${SEARCH_LIMIT_NOTE}`);
  }
  const chips = filters ? filterChips(filters, people).map((c) => c.text) : [];
  lines.push(`Words and filters: ${chips.length ? chips.join("; ") : "none"}`);
  if (cov) lines.push(`Changes checked: ${cov.status === "complete" ? `all ${checkedRange(cov, tz)}.` : "NOT everything (see the note)."}`);
  if (cov?.oldAll) lines.push(`Note: ${OLD_ALL_TEXT}`);
  else if (cov?.oldStart) lines.push(`Note: ${OLD_START_TEXT}`);
  return lines;
}

/** " 7 are certain. 11 match by name only, so ..." for these changes, or "". */
function splitOf(entries, ctx) {
  const b = ctx.who ? matchBreakdown(matchCounts(entries)) : "";
  return b ? ` ${b}` : "";
}

/** "Copy the list shown": at most COPY_LIMIT changes, and it says so when there are more. */
export function shownText(entries, ctx) {
  const tz = ctx.tz;
  const lines = ["Setup Audit Trail", ...contextLines(ctx)];
  const note = partialNote(ctx.cov, tz);
  if (note) lines.push(`NOTE: ${note}`);
  lines.push("", entries.length > COPY_LIMIT
    ? `${changes(entries.length)} match.${splitOf(entries, ctx)} This text has the first ${COPY_LIMIT}. Download the CSV to get all of them.`
    : `${changes(entries.length)} ${entries.length === 1 ? "matches" : "match"}.${splitOf(entries, ctx)}`, "");
  const n = Math.min(entries.length, COPY_LIMIT);
  for (let i = 0; i < n; i++) {
    const e = entries[i];
    const extra = [e.delegate ? `another user recorded: ${e.delegate}` : "", e.how ? e.how : "", e.namespace ? `managed package ${e.namespace}` : ""].filter(Boolean).join(", ");
    lines.push(`${formatLocal(e.ms, tz)} | ${whoText(e)} | ${e.section || NO_SECTION} | ${e.kind} | ${e.display}${extra ? ` (${extra})` : ""}`);
  }
  return lines.join("\n");
}

export const CSV_HEADER = ["When (your time)", "When (UTC)", "Who", "Username", "Area of Setup", "Kind of change", "Salesforce's own code", "What changed", "Another user recorded", "Managed package (namespace)"];
export const CSV_HEADER_WITH_HOW = [...CSV_HEADER.slice(0, 8), "How it matched", ...CSV_HEADER.slice(8)];

/** Rows for toCsv: the notes first (period, time zone, type, person, filters, and the warning when not everything was checked), then every change given. */
export function csvRows(entries, ctx) {
  const tz = ctx.tz;
  const rows = [["Setup Audit Trail export"]];
  for (const l of contextLines(ctx)) { const i = l.indexOf(": "); rows.push([l.slice(0, i), l.slice(i + 2)]); }
  rows.push(["Changes in this file", String(entries.length)]);
  const split = ctx.who ? matchBreakdown(matchCounts(entries)) : "";
  if (split) rows.push(["Changes in this file by how they matched", split]);
  const note = partialNote(ctx.cov, tz);
  if (note) rows.push(["Note", note]);
  rows.push([]);
  rows.push(ctx.who ? CSV_HEADER_WITH_HOW : CSV_HEADER);
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const row = [formatLocal(e.ms, tz), formatUtc(e.ms), whoLabel(e), e.username, e.section || NO_SECTION, e.kind, e.action, e.display];
    if (ctx.who) row.push(e.how || "");
    row.push(e.delegate, e.namespace);
    rows.push(row);
  }
  return rows;
}

/** Clipboard write with a plain "not copied" answer instead of an error (`clipboard` is navigator.clipboard). */
export async function copyWithFallback(text, clipboard) {
  try {
    if (!clipboard || typeof clipboard.writeText !== "function") return { copied: false };
    await clipboard.writeText(text);
    return { copied: true };
  } catch {
    return { copied: false };
  }
}

// ---------- demo: a made-up org served through the same reads ----------

/** The demo file's changes as API records, dated `secondsAgo` before `now` (a Date). */
export function demoRecords(demo, now) {
  const users = new Map(demo.users.map((u) => [u.id, u]));
  const base = Math.floor(now.getTime() / 1000) * 1000;
  const recs = demo.entries.map((e) => {
    const u = e.userId ? users.get(e.userId) : null;
    return {
      Id: e.id, Action: e.action, Section: e.section, Display: e.display,
      CreatedDate: new Date(base - e.secondsAgo * 1000).toISOString().replace("Z", "+0000"),
      CreatedById: e.userId, CreatedBy: u ? { Name: u.name, Username: u.username } : null,
      DelegateUser: e.delegate, ResponsibleNamespacePrefix: e.namespace,
    };
  });
  recs.sort((a, b) => (a.CreatedDate < b.CreatedDate ? 1 : a.CreatedDate > b.CreatedDate ? -1 : a.Id < b.Id ? 1 : -1));
  return recs;
}

/**
 * Demo only: `count` made-up records (newest first, spread over about 170 days), made by repeating the demo file's changes
 * with a number added to each text, so a very long list can be tried (for example ?demo=1&many=650000).
 */
export function demoManyRecords(demo, now, count) {
  const users = new Map(demo.users.map((u) => [u.id, u]));
  const base = Math.floor(now.getTime() / 1000);
  const span = 170 * 86400;
  const out = new Array(count);
  for (let i = 0; i < count; i++) {
    const t = demo.entries[i % demo.entries.length];
    const u = t.userId ? users.get(t.userId) : null;
    out[i] = {
      Id: `0Ym${String(i + 1).padStart(12, "0")}AAA`, Action: t.action, Section: t.section, Display: `${t.display} (${i + 1})`,
      CreatedDate: new Date((base - Math.floor((i * span) / count)) * 1000).toISOString().replace("Z", "+0000"),
      CreatedById: t.userId, CreatedBy: u ? { Name: u.name, Username: u.username } : null,
      DelegateUser: t.delegate, ResponsibleNamespacePrefix: t.namespace,
    };
  }
  return out;
}

/**
 * A fake `api` (just `get`) that answers this tool's query from `records` (newest first), a few at a time, the way
 * Salesforce does with nextRecordsUrl (the `-<offset>` at the end of the address works too). Only for demo mode and
 * tests; it understands only the queries made here. `failAtOffset`: the first search fails (HTTP 503, every time) from
 * that place on, so "Keep searching" can be tried; later searches work.
 */
export function demoApi(records, { pageSize = 200, delayMs = 0, failAtOffset = null } = {}) {
  const lit = (q, op) => { const m = new RegExp(`CreatedDate ${op} (\\d{4}-\\d{2}-\\d{2}T[\\d:]+Z)`).exec(q); return m ? Date.parse(m[1]) : null; };
  const pick = (q) => {
    const from = lit(q, ">="); const to = lit(q, "<"); const upTo = lit(q, "<=");
    const unq = (v) => v.replace(/\\(.)/g, "$1");
    const both = /\(CreatedById = '((?:[^'\\]|\\.)*)' OR DelegateUser = '((?:[^'\\]|\\.)*)'\)/.exec(q);
    const one = /CreatedById = '((?:[^'\\]|\\.)*)'/.exec(q);
    const who = both ? unq(both[1]) : one ? unq(one[1]) : "";
    const delegate = both ? unq(both[2]).toLowerCase() : "";
    const likes = [...q.matchAll(/Action LIKE '([^']*)'/g)].map((m) => new RegExp(`^${m[1].replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*")}$`, "i"));
    return records.filter((r) => {
      const t = Date.parse(r.CreatedDate.replace(/([+-])(\d{2})(\d{2})$/, "$1$2:$3"));
      if ((from !== null && t < from) || (to !== null && t >= to) || (upTo !== null && t > upTo)) return false;
      if (likes.length && !likes.some((re) => re.test(r.Action || ""))) return false;
      if (!who) return true;
      return (r.CreatedById || "").slice(0, 15) === who.slice(0, 15) || (!!delegate && (r.DelegateUser || "").toLowerCase() === delegate);
    });
  };
  const sets = new Map();
  const page = (id, offset) => {
    const list = sets.get(id);
    const next = offset + pageSize;
    return { done: next >= list.length, totalSize: list.length, records: list.slice(offset, next), ...(next < list.length ? { nextRecordsUrl: `/services/data/vDEMO/query/${id}-${next}` } : {}) };
  };
  return {
    calls: 0,
    apiVersion: "67.0",
    async get(path) {
      this.calls++;
      if (delayMs > 0) await new Promise((r) => setTimeout(r, delayMs)); // demo only: gives the Stop button a moment to be clicked
      const u = new URL(path, "https://demo.invalid");
      const q = u.searchParams.get("q");
      if (q) {
        if (!/FROM SetupAuditTrail/.test(q)) throw new Error("The demo only knows the audit trail query.");
        const id = `demo${sets.size + 1}`;
        sets.set(id, pick(q));
        return page(id, 0);
      }
      const m = /\/query\/(demo\d+)-(\d+)$/.exec(u.pathname);
      if (!m || !sets.has(m[1])) throw new Error("Unknown demo page.");
      if (failAtOffset !== null && m[1] === "demo1" && Number(m[2]) >= failAtOffset) throw Object.assign(new Error("The demo connection was lost."), { status: 503 });
      return page(m[1], Number(m[2]));
    },
  };
}

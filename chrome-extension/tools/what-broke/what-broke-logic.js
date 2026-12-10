// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke since yesterday?: the pure parts (no browser, no network). The period and its time zone, text cleaning,
// the answer at the top of the page, the copied summary and the CSV. Every section module (what-broke-flows.js and the
// others) builds on these; the page (what-broke.js) only draws what they return.
//
// THE SECTION CONTRACT (so a section can be added as one small module, see what-broke-sections.js):
//   section = {
//     id, title,                    // "flows", "Flows"
//     short,                        // "flows": used in the top sentence ("We could not check flows.")
//     noun: [one, many],            // ["flow", "flows"]: what one thing is called, for "2 flows"
//     checked,                      // one plain sentence: what was looked at (shown when nothing failed)
//     cannotSee: [string],          // what this section cannot see (shown on the page and in the copied summary)
//     needs,                        // the permission to name when Salesforce refuses
//     setupPath, setupLabel,        // the Setup page that matches ("/lightning/setup/AsyncApexJobs/home")
//     csvHeader: [string],
//     read(api, bounds, ctx),       // async; resolves to a result, or throws (then the section is "could not be read")
//   }
//   result = {
//     things,                       // how many THINGS failed (2 flows), not how many times
//     headline,                     // one plain sentence for the section ("2 flows failed, 5 times in all.")
//     groups: [{ title, times, first, last, lines: [[label, text]] }],   // first/last in ms
//     info: [string],               // facts worth saying (where a name came from, who "recorded under" is)
//     caps: [string],               // a limit was hit: the list is not complete
//     notChecked: [string],         // a part of this section could not be read ("scheduled jobs")
//     csvRows: [[...]],
//   }

export const MAX_GROUPS_SHOWN = 50;

// ---------- the period ----------

export const PERIODS = [
  { value: "yesterday", label: "Since yesterday 12:00 AM" },
  { value: "24h", label: "Last 24 hours" },
  { value: "3d", label: "Last 3 days" },
  { value: "7d", label: "Last 7 days" },
  { value: "custom", label: "Since a date and time I choose" },
];
export const DEFAULT_PERIOD = "yesterday";

export function timeZoneName() {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
}

const formatters = new Map();
function partsOf(ms, tz, hour12) {
  const key = `${tz}|${hour12}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, ...(hour12 ? { hour12: true } : { hourCycle: "h23" }), year: "numeric", month: "2-digit", day: "2-digit", hour: "numeric", minute: "2-digit", second: "2-digit" });
    formatters.set(key, f);
  }
  const p = {};
  for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  return p;
}

/** "2026-12-08 12:00 AM" in time zone `tz`. */
export function formatClock(ms, tz = timeZoneName()) {
  if (!Number.isFinite(ms)) return "not recorded";
  const p = partsOf(ms, tz, true);
  return `${p.year}-${p.month}-${p.day} ${Number(p.hour)}:${p.minute} ${String(p.dayPeriod || "").toUpperCase()}`;
}

/** "2026-12-08 00:00:00 UTC": for CSV files. */
export function formatUtc(ms) {
  return Number.isFinite(ms) ? new Date(ms).toISOString().replace("T", " ").replace(/\.\d{3}Z$/, " UTC") : "";
}

/** How far `tz` is ahead of UTC at the moment `ms`, in milliseconds. */
function offsetAt(ms, tz) {
  const p = partsOf(ms, tz, false);
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour) % 24, Number(p.minute), Number(p.second)) - Math.floor(ms / 1000) * 1000;
}

/** The moment (ms) when the clock in `tz` shows y-mo-d h:mi (month is 0-based; days and hours may overflow). */
export function zonedToMs(y, mo, d, h, mi, tz = timeZoneName()) {
  const guess = Date.UTC(y, mo, d, h, mi);
  let t = guess - offsetAt(guess, tz);
  t = guess - offsetAt(t, tz); // once more: the offset at the answer can differ from the one at the guess (a clock change)
  return t;
}

/** The clock in `tz` at `ms`: {y, mo (0-based), d, h, mi}. */
export function clockParts(ms, tz = timeZoneName()) {
  const p = partsOf(ms, tz, false);
  return { y: Number(p.year), mo: Number(p.month) - 1, d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute) };
}

/** A SOQL date-time literal: "2026-12-08T23:00:00Z". */
export function soqlDate(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * The period. `now` is a Date; `custom` is a datetime-local value ("2026-12-08T09:30") for "custom"; `tz` is the time
 * zone (the browser's own by default). Returns {ok, from (ms), phrase ("since yesterday, 12:00 AM"), detail, error}.
 * "Since yesterday 12:00 AM" is the start of the person's own previous day, so it is right across a clock change.
 */
export function periodBounds(period, now, custom, tz = timeZoneName()) {
  const known = PERIODS.find((p) => p.value === period);
  if (!known) return { ok: false, error: "Choose a period." };
  const n = now.getTime();
  const c = clockParts(n, tz);
  let from;
  let phrase;
  if (period === "yesterday") {
    from = zonedToMs(c.y, c.mo, c.d - 1, 0, 0, tz);
    phrase = `since yesterday, ${formatClock(from, tz).split(" ").slice(1).join(" ")}`;
  } else if (period === "24h") {
    from = n - 24 * 3600 * 1000;
    phrase = "in the last 24 hours";
  } else if (period === "3d" || period === "7d") {
    const days = period === "3d" ? 3 : 7;
    from = zonedToMs(c.y, c.mo, c.d - days, c.h, c.mi, tz);
    phrase = `in the last ${days} days`;
  } else {
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(custom || ""));
    if (!m) return { ok: false, error: "Choose a date and a time to start from." };
    if (Number(m[1]) < 2000) return { ok: false, error: "Choose a start in the year 2000 or later." };
    from = zonedToMs(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), tz);
    if (!Number.isFinite(from)) return { ok: false, error: "Choose a date and a time to start from." };
    if (from >= n) return { ok: false, error: "The start must be before now." };
    phrase = `since ${formatClock(from, tz)}`;
  }
  return { ok: true, from, tz, phrase, detail: `Looking at everything from ${formatClock(from, tz)} until now. Time zone: ${tz}.` };
}

// ---------- text from the org ----------

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

const MAX_TAG = 2000; // a "tag" longer than this is just text with a < in it; keeps long odd input fast

/** Where the tag that starts at `i` (a "<" followed by a letter, "/" or "!") ends: the index of its ">", or -1 when it
 * never closes. A ">" inside quotes does not end it (<a title="x>y">), but a quote that never closes is ignored. */
function tagEnd(s, i) {
  const stop = Math.min(s.length, i + MAX_TAG);
  let quote = "";
  let quoteAt = -1;
  for (let k = i + 1; k < stop; k++) {
    const c = s[k];
    if (quote) { if (c === quote) quote = ""; continue; }
    if (c === ">") return k;
    if (c === "<") return -1; // a new tag opens before this one closed: this "<" was only text
    if ((c === '"' || c === "'") && s[k - 1] === "=") { quote = c; quoteAt = k; }
  }
  if (quote) { // an opening quote never closed: the first ">" after it counts
    for (let k = quoteAt; k < stop; k++) if (s[k] === ">") return k;
  }
  return -1;
}

/** Salesforce text with tags (the flow Error field holds links) as plain text. Only real tags are removed (a "<" followed
 * by a letter, "/" or "!", up to its ">"); "x < y and a > b <3" is kept as it is. Then the common entities are turned
 * into their letters; the answer is only ever shown with textContent, never as HTML. */
export function htmlToText(s) {
  const src = String(s ?? "");
  let out = "";
  let at = 0;
  const lastGt = src.lastIndexOf(">");
  for (let i = src.indexOf("<"); i !== -1; i = src.indexOf("<", at)) {
    const next = src[i + 1] || "";
    const end = i < lastGt && /[A-Za-z/!]/.test(next) ? tagEnd(src, i) : -1;
    if (end === -1) { out += src.slice(at, i + 1); at = i + 1; continue; }
    out += src.slice(at, i);
    if (/^<(br|\/p|\/div|\/li)(?![A-Za-z0-9])/i.test(src.slice(i, i + 12))) out += " ";
    at = end + 1;
  }
  out += src.slice(at);
  return out
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp);/gi, (m, e) => {
      if (e[0] === "#") {
        const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
      }
      return ENTITIES[e.toLowerCase()];
    })
    .replace(/\s+/g, " ")
    .trim();
}

export const cleanText = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

export function parseSfDate(s) {
  if (typeof s !== "string" || !s) return null;
  const ms = Date.parse(s.replace(/([+-])(\d{2})(\d{2})$/, "$1$2:$3"));
  return Number.isFinite(ms) ? ms : null;
}

export const nf = (n) => Number(n).toLocaleString("en-US");

/** "1 flow", "2 flows". */
export const countOf = (n, noun) => `${nf(n)} ${n === 1 ? noun[0] : noun[1]}`;

/** ["a", "b", "c"] -> "a, b and c". */
export function joinWords(list) {
  if (list.length <= 1) return list.join("");
  return `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`;
}

/** "3 times", with the first and last time when it ran more than once. */
export function whenText(g, tz) {
  if (!Number.isFinite(g.first)) return g.times > 1 ? `${nf(g.times)} times` : "once";
  if (g.times <= 1) return `at ${formatClock(g.first, tz)}`;
  return `${nf(g.times)} times: first ${formatClock(g.first, tz)}, last ${formatClock(g.last, tz)}`;
}

/** Up to `max` distinct non-empty values, in order, with "and N more" when there are more. */
export function distinctList(values, max = 3) {
  const seen = [...new Set(values.map((v) => cleanText(v)).filter(Boolean))];
  if (seen.length <= max) return seen.join(", ");
  return `${seen.slice(0, max).join(", ")} and ${seen.length - max} more`;
}

/** Group `rows` by `keyOf(row)`, keeping first-seen order. Each group: {key, rows}. */
export function groupBy(rows, keyOf) {
  const map = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!map.has(k)) map.set(k, { key: k, rows: [] });
    map.get(k).rows.push(r);
  }
  return [...map.values()];
}

/** The first and last time (ms) of a list of times (non-numbers are ignored). */
export function span(times) {
  const t = times.filter(Number.isFinite);
  return t.length ? { first: Math.min(...t), last: Math.max(...t) } : { first: null, last: null };
}

// ---------- problems ----------

export const REQUEST_LIMIT_TEXT = "Salesforce turned this request away because the org has used up its daily API request limit. This is not a missing permission. Try again later, or ask your Salesforce admin to check API usage.";

/** A failed read in plain words: {message, raw, login}. `login` is true when the session is gone (it stops every section). */
export function plainProblem(e, { what = "this", needs = "" } = {}) {
  const raw = String(e?.detail || e?.message || e || "");
  const status = e?.status;
  const code = String(e?.errorCode || "");
  if (status === 401) return { message: e.message, raw, login: true };
  if (/REQUEST_LIMIT_EXCEEDED/i.test(`${code} ${raw}`)) return { message: REQUEST_LIMIT_TEXT, raw, login: false };
  if (status === 403 || /INSUFFICIENT_ACCESS|NO_ACCESS/i.test(code)) {
    return { message: `Salesforce did not let you read ${what}.${needs ? ` You need ${needs}.` : ""} Ask your Salesforce administrator.`, raw, login: false };
  }
  if (status === 404 || (status === 400 && /INVALID_TYPE|sObject type|not supported|INVALID_FIELD|No such column/i.test(`${code} ${raw}`))) {
    return { message: `This org does not offer ${what} to this page.${needs ? ` It needs ${needs}.` : ""}`, raw, login: false };
  }
  if (status === undefined && (e instanceof TypeError || /fetch|network|Failed to fetch/i.test(raw))) {
    return { message: "The connection to Salesforce was lost. Check your network, then try again.", raw, login: false };
  }
  return { message: `Could not read ${what}. Try again; if it keeps happening, open Technical details and share them.`, raw, login: false };
}

// ---------- the answer at the top ----------

/**
 * `states` is a Map id -> {status: "pending" | "ok" | "unreadable" | "login", result?, problem?}; `sections` is the list in order.
 * What the page knows so far, in a shape the sentence and the summary both use.
 */
export function tally(sections, states) {
  const out = { total: 0, failing: [], clean: [], couldNot: [], pending: 0, capped: false, login: false, done: 0 };
  for (const s of sections) {
    const st = states.get(s.id) || { status: "pending" };
    if (st.status === "pending") { out.pending++; continue; }
    out.done++;
    if (st.status === "login") { out.login = true; out.couldNot.push(s.short); continue; }
    if (st.status === "unreadable") { out.couldNot.push(s.short); continue; }
    const r = st.result;
    for (const p of r.notChecked || []) out.couldNot.push(p);
    if (r.caps?.length) out.capped = true;
    if (r.things > 0) { out.total += r.things; out.failing.push({ section: s, things: r.things }); } else out.clean.push(s.short);
  }
  return out;
}

/** The answer in one sentence (or two). Never calls a section clean that could not be read. */
export function topSentence(sections, states, bounds) {
  const t = tally(sections, states);
  const since = bounds?.phrase || "in this period";
  if (t.login) return "Your Salesforce session has expired. Reload the Salesforce tab, then press Refresh.";
  const bits = [];
  if (t.pending) {
    bits.push(`Still checking: ${t.done} of ${sections.length} done.`);
    if (t.failing.length) bits.push(`So far ${t.total === 1 ? "1 thing" : `${nf(t.total)} things`} failed ${since}: ${joinWords(t.failing.map((f) => countOf(f.things, f.section.noun)))}.`);
    return bits.join(" ");
  }
  if (t.failing.length) {
    bits.push(`${t.total === 1 ? "1 thing" : `${nf(t.total)} things`} failed ${since}: ${joinWords(t.failing.map((f) => countOf(f.things, f.section.noun)))}.`);
  } else if (t.clean.length) {
    bits.push(t.couldNot.length ? `We found nothing that failed ${since} in ${joinWords(t.clean)}.` : `Nothing failed ${since}. We checked ${joinWords(t.clean)}.`);
  }
  if (t.couldNot.length) bits.push(`We could not check ${joinWords([...new Set(t.couldNot)])}.`);
  if (t.capped) bits.push("Some lists were cut short, so the real numbers may be higher.");
  return bits.join(" ");
}

/** One section's own sentence for its heading line. */
export function sectionHeadline(section, st) {
  if (!st || st.status === "pending") return "Checking...";
  if (st.status === "login") return "Not checked: the Salesforce session has expired.";
  if (st.status === "unreadable") return `We could not check ${section.short}. ${st.problem?.message || ""}`.trim();
  return st.result.headline;
}

/** "ok" (nothing failed), "failed", "unreadable" or "pending": drives the colour and the words next to it. */
export function sectionTone(st) {
  if (!st || st.status === "pending") return "pending";
  if (st.status !== "ok") return "unreadable";
  return st.result.things > 0 ? "failed" : (st.result.notChecked?.length ? "unreadable" : "clean");
}

export const TONE_LABEL = { pending: "Checking", failed: "Failed", clean: "Nothing failed", unreadable: "Could not check" };

// ---------- copy and CSV ----------

/** Plain text for the morning call: the same facts as the page. */
export function summaryText(sections, states, bounds, { org = "", readAt = null, tz = timeZoneName() } = {}) {
  const lines = [];
  lines.push(`What broke ${bounds.phrase}?${org ? ` (${org})` : ""}`);
  lines.push(`From ${formatClock(bounds.from, tz)} until now. Time zone: ${tz}.${readAt ? ` Read at ${formatClock(readAt, tz)}.` : ""}`);
  lines.push("");
  lines.push(topSentence(sections, states, bounds));
  for (const s of sections) {
    const st = states.get(s.id) || { status: "pending" };
    lines.push("");
    lines.push(`${s.title}: ${sectionHeadline(s, st)}`);
    if (st.status !== "ok") continue;
    const r = st.result;
    if (!r.groups.length) lines.push(`  ${s.checked}`);
    for (const g of r.groups) {
      lines.push(`  - ${g.title} (${whenText(g, tz)})`);
      for (const [label, value] of g.summaryLines || g.lines) lines.push(`      ${label}: ${value}`);
    }
    for (const c of r.caps || []) lines.push(`  Cut short: ${c}`);
    for (const c of r.notChecked || []) lines.push(`  Could not check: ${c}`);
  }
  const cannot = sections.filter((s) => s.cannotSee?.length);
  if (cannot.length) {
    lines.push("");
    lines.push("What this page cannot see:");
    for (const s of cannot) for (const c of s.cannotSee) lines.push(`  - ${s.title}: ${c}`);
  }
  return lines.join("\n");
}

/** [header, ...rows] for one section's CSV (the page passes it to toCsv). */
export function sectionCsv(section, st) {
  return [section.csvHeader, ...(st?.result?.csvRows || [])];
}

// ---------- a reading that has gone stale ----------

/** "Read at 2026-12-09 3:30 PM." and, when the day (in `tz`) is no longer the day of the reading, a prompt to refresh:
 * "since yesterday" is counted from today, so a page left open past midnight is out of date. */
export function readAtText(readAt, now, tz = timeZoneName()) {
  if (!Number.isFinite(readAt)) return "";
  const day = (ms) => { const c = clockParts(ms, tz); return `${c.y}-${c.mo}-${c.d}`; };
  const stale = Number.isFinite(now) && day(now) !== day(readAt);
  return `Read at ${formatClock(readAt, tz)}.${stale ? " The day has changed since then: press Refresh for a new reading." : ""}`;
}

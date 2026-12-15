// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke since yesterday?: the pure parts (no browser, no network). The period and its time zone, text cleaning,
// the answer at the top of the page, the copied summary and the CSV. Every section module (what-broke-flows.js and the
// others) builds on these; the page (what-broke.js) only draws what they return.
//
// THE SECTION CONTRACT (so a section can be added as one small module, see what-broke-sections.js):
//   section = {
//     id, title,                    // "flows", "Flows"
//     kind,                         // (optional) "failed" (the default: something that failed in the chosen period) or
//                                   // "attention" (a state of the org NOW, or something that needs a look: approvals, limits).
//                                   // The top sentence says "N things failed since ..." for the first and "N things need attention
//                                   // now" for the second, so a limit at 86% is never called a failure. An attention section may
//                                   // ignore the period (a fresh read gives the same answer whatever period is chosen).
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
//     things,                       // how many THINGS failed (2 flows), not how many times (for an "attention" section: how many need attention)
//     phrase,                       // (optional, "attention" sections) what the top sentence says instead of "<things> <noun>":
//                                   // "the data storage limit is 86% used"
//     phrases: [string],            // (optional, "attention" sections) the same as a list, one piece per thing. The top sentence joins
//                                   // ALL pieces of ALL sections in one flat list ("a, b and c"), so a piece never holds its own "and".
//                                   // Used instead of `phrase` when there is one.
//     stoppedText,                  // (optional) the one sentence about the stopped things ("1 load was stopped before it finished, not counted
//                                   // as failed."): the frame adds it to the headline it writes itself for a cut-short answer
//     stopped,                      // (optional) how many things were stopped before they finished (not counted in `things`): the
//                                   // badge of a section with nothing failed then says "Nothing failed, 1 stopped" (see toneLabel)
//     headline,                     // one plain sentence for the section ("2 flows failed, 5 times in all.")
//     groups: [{ title, times, first, last, lines: [[label, text]], whenText }],   // first/last in ms; `whenText` (optional) replaces
//                                   // "3 times: first ..., last ..." ("" says nothing: a limit has no time)
//     info: [string],               // facts worth saying (where a name came from, who "recorded under" is)
//     coverage,                     // (optional) what a cut-short answer covered, as a phrase: "the newest 100 of 400 data loads".
//                                   // The page says "No failure found in <coverage>." and the top sentence "only <coverage> were checked".
//                                   // Whatever `headline` says, an answer with no failure and `caps` or `notChecked` is never called clean
//                                   // (see isPartial): the frame writes those sentences, not the section.
//     caps: [string],               // a limit was hit: the list is not complete
//     notChecked: [string],         // a part of this section could not be read ("scheduled jobs")
//     gaps: [string],               // (optional) a plain sentence for anything else missing from the answer or the file
//                                   // (a reason that could not be read, a list cut at 200); said on the page, in the copy and in the CSV
//     caveats: [string],            // (optional) a fact that does not make the answer incomplete but that a reader needs
//                                   // (said on the page and in the copy)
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

/** "Dec 8, 2026, 12:00 AM" in time zone `tz`: the plain form for lines on the page (copy and CSV keep formatClock). */
export function formatPlain(ms, tz = timeZoneName()) {
  if (!Number.isFinite(ms)) return "not recorded";
  const key = `plain|${tz}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone: tz, hour12: true, year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    formatters.set(key, f);
  }
  const p = {};
  for (const x of f.formatToParts(new Date(ms))) p[x.type] = x.value;
  return `${p.month} ${p.day}, ${p.year}, ${Number(p.hour)}:${p.minute} ${String(p.dayPeriod || "").toUpperCase()}`;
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
  return { ok: true, from, tz, phrase, detail: `Looking at everything from ${formatPlain(from, tz)} until now. Time zone: ${tz}.` };
}

// ---------- text from the org ----------

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

// The HTML tag names that are removed (a fixed list). A name that is also an ordinary word in Salesforce text (Name,
// Object, Title, Label, Type, Map, List, Set, Id ...) is not on it: "<Name>" and "List<Account>" stay as typed.
const BLOCK_TAGS = new Set(["br", "p", "div", "li", "ul", "ol", "tr", "td", "th", "thead", "tbody", "tfoot", "table", "hr", "blockquote", "pre", "center", "h1", "h2", "h3", "h4", "h5", "h6"]);
const INLINE_TAGS = new Set(["a", "b", "i", "u", "s", "q", "em", "strong", "span", "code", "font", "small", "big", "sub", "sup", "mark", "del", "ins", "tt", "strike", "kbd", "cite", "abbr", "dfn", "script", "style", "img"]);
// One-letter names are too often a placeholder ("<b>"), so they are removed only when the other half of the pair is there too.
const PAIRED_TAGS = new Set(["a", "b", "i", "u", "s", "q"]);
const OPEN_TAG = /<([A-Za-z][A-Za-z0-9]*)(?=[\s/>])/y;
const CLOSE_TAG = /<\/([A-Za-z][A-Za-z0-9]*)\s*>/y;
// What may follow a tag name: attributes (name, or name = "value" / 'value' / value), then "/" and ">". Bounded, so odd input stays fast.
const TAG_REST = /(?:\s+[A-Za-z_:][-A-Za-z0-9_:.]*(?:\s*=\s*(?:"[^"]{0,2000}"|'[^']{0,2000}'|[^\s"'=<>`]{1,2000}))?){0,60}\s*\/?>/y;

/** Where the first opening tag of `name` starts in the lower-cased text, or -1. */
function firstOpenOf(lower, name) {
  for (let k = lower.indexOf(`<${name}`); k !== -1; k = lower.indexOf(`<${name}`, k + 1)) {
    if (/[\s/>]/.test(lower[k + name.length + 1] || "")) return k;
  }
  return -1;
}

/** The tag that starts at `i` as {end (index after its ">"), name (lower case), closing}, or null when what is there is
 * only text. `ctx` holds the lower-cased text and the places of tags already looked for (for the one-letter names). */
function matchTag(src, i, ctx) {
  let m;
  let end;
  let closing = false;
  if (src[i + 1] === "/") {
    CLOSE_TAG.lastIndex = i;
    m = CLOSE_TAG.exec(src);
    if (!m) return null;
    closing = true;
    end = CLOSE_TAG.lastIndex;
  } else {
    OPEN_TAG.lastIndex = i;
    m = OPEN_TAG.exec(src);
    if (!m) return null;
    TAG_REST.lastIndex = OPEN_TAG.lastIndex;
    if (!TAG_REST.exec(src)) return null;
    end = TAG_REST.lastIndex;
  }
  const raw = m[1];
  const name = raw.toLowerCase();
  if (!BLOCK_TAGS.has(name) && !INLINE_TAGS.has(name)) return null;
  if (raw !== name && raw !== raw.toUpperCase()) return null; // "<Object>", "<Name>": a placeholder, not HTML
  if (PAIRED_TAGS.has(name)) {
    ctx.lower ??= src.toLowerCase();
    if (closing) {
      if (!(name in ctx.firstOpen)) ctx.firstOpen[name] = firstOpenOf(ctx.lower, name);
      if (!(ctx.firstOpen[name] >= 0 && ctx.firstOpen[name] < i)) return null;
    } else {
      if (!(name in ctx.lastClose)) ctx.lastClose[name] = ctx.lower.lastIndexOf(`</${name}`);
      if (!(ctx.lastClose[name] > i)) return null;
    }
  }
  return { end, name, closing };
}

/** Salesforce text with HTML tags (the flow Error field holds links) as plain text. Only real tags are removed: a name
 * from a fixed list directly followed by white space, "/" or ">", well formed up to its ">" (quotes respected). Anything
 * else stays as typed ("x<y>z", "a<b) {return x>y;}", "<Account.Name> missing", "List<Account>"). Line breaks and block
 * tags become a space. Then the common entities are turned into their letters; the answer is only ever shown with
 * textContent, never as HTML. */
export function htmlToText(s) {
  const src = String(s ?? "");
  let out = "";
  let at = 0;
  const ctx = { lower: null, firstOpen: {}, lastClose: {} };
  for (let i = src.indexOf("<"); i !== -1; i = src.indexOf("<", at)) {
    const tag = matchTag(src, i, ctx);
    if (!tag) { out += src.slice(at, i + 1); at = i + 1; continue; }
    out += src.slice(at, i);
    if (BLOCK_TAGS.has(tag.name)) out += " ";
    at = tag.end;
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

/** A name that arrived URL-encoded ("SFTL Widget %28Test%29 Layout") as it reads. Only well-formed %XX runs are decoded;
 * a bad sequence ("%E0%A4%A", "%ZZ") stays as it is. */
export function decodeName(s) {
  return String(s ?? "").replace(/(?:%[0-9A-Fa-f]{2})+/g, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
}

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

/** A section's kind: "failed" unless it says "attention". */
export const kindOf = (section) => (section?.kind === "attention" ? "attention" : "failed");

/** The words under a group's title: its own `whenText` when it has one (a limit, an approval waiting since ...), else "3 times ...". */
export function groupWhen(g, tz) {
  return typeof g.whenText === "string" ? g.whenText : whenText(g, tz);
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
  if (status === 401) return { message: SESSION_EXPIRED_TEXT, raw, login: true };
  if (/REQUEST_LIMIT_EXCEEDED/i.test(`${code} ${raw}`)) return { message: REQUEST_LIMIT_TEXT, raw, login: false };
  if (status === 403 || /INSUFFICIENT_ACCESS|NO_ACCESS/i.test(code)) {
    return { message: `Salesforce did not let you read ${what}.${needs ? ` You need ${needs}.` : ""} Ask your Salesforce administrator.`, raw, login: false };
  }
  // An unknown field or object: either this login cannot see it or the API version in use is too old to know it. Not only a permission.
  if (status === 400 && /INVALID_TYPE|INVALID_FIELD|No such column|sObject type/i.test(`${code} ${raw}`)) {
    return { message: `Salesforce did not offer ${what} to this page: a field or list it needs is not available to this login or in this version of the Salesforce API.${needs ? ` One possible reason is a missing permission (${needs}).` : ""}`, raw, login: false };
  }
  // The page's own question was refused, or took longer than Salesforce allows: more than "no usable answer", and not the same advice.
  if (/QUERY_TIMEOUT/i.test(`${code} ${raw}`)) {
    return { message: `Salesforce took too long to answer the question about ${what}. A shorter period, or trying again with Refresh, can help; if it keeps happening, open Technical details and share them.`, raw, login: false };
  }
  if (/MALFORMED_QUERY/i.test(`${code} ${raw}`)) {
    return { message: `Salesforce did not give an answer this page could use: it did not accept the question this page asked about ${what}. Trying again will probably not help; open Technical details and share them.`, raw, login: false };
  }
  if (status === 404 || (status === 400 && /not supported/i.test(`${code} ${raw}`))) {
    return { message: `This org does not offer ${what} to this page.${needs ? ` It needs ${needs}.` : ""}`, raw, login: false };
  }
  if (status === undefined && (e instanceof TypeError || /fetch|network|Failed to fetch/i.test(raw))) {
    return { message: "The connection to Salesforce was lost. Check your network, then press Refresh.", raw, login: false };
  }
  // The page already says "We could not check <section>." before this: the words here do not say it again.
  return { message: "Salesforce did not give an answer this page could use. Press Refresh to try again; if it keeps happening, open Technical details and share them.", raw, login: false };
}

// ---------- the answer at the top ----------

/** The ONE rule for "nothing failed, but not everything was looked at": an answer with no failure that has a cut list
 * (`caps`) or a part not read (`notChecked`) is NOT clean. Every place that says "nothing failed" (the sentence at the top,
 * the badge, the section headline, the copy, the CSV notes) goes through this, so a section module cannot say it. */
export function isPartial(st) {
  const r = st?.status === "ok" ? st.result : null;
  return !!r && !(r.things > 0) && ((r.caps?.length || 0) > 0 || (r.notChecked?.length || 0) > 0);
}

export const NEWER_FEATURES_TEXT = "Failures in newer features may be missing.";
export const NEWER_FEATURES_ATTENTION_TEXT = "Things in newer features may be missing.";

/** What the read of the API version list means for the whole answer, from ONE place for the page, the copy and the CSV.
 * `ver` is {failed, login, version} as runSections reports it, {pending: true} while it is not known, or null/undefined when
 * there is no such information (nothing is said then). Returns {gap, note}: `gap` is true when the answer must not be called
 * clean (an older API version was used, so rows about newer features may be missing, or the version is not known yet); `note`
 * is the sentence for near "Read at", the copy and every CSV ("" when there is none).
 * A lost login on the version list while a section also lost its login is already said by the sections: no gap, no note. */
export function versionInfo(sections, states, ver) {
  if (!ver) return { gap: false, note: "" };
  if (ver.pending) return { gap: true, note: "" };
  if (ver.failed !== true) return { gap: false, note: "" };
  if (ver.login) {
    if (sections.some((s) => states.get(s.id)?.status === "login")) return { gap: false, note: "" };
    return { gap: true, note: `Your Salesforce session looks expired: the page could not find the newest version of the Salesforce API, so it used version ${ver.version}. ${NEWER_FEATURES_TEXT} Reload the Salesforce tab, then press Refresh.` };
  }
  return { gap: true, note: apiVersionNote({ versionListFailed: true }, ver.version) };
}

/**
 * `states` is a Map id -> {status: "pending" | "ok" | "unreadable" | "login", result?, problem?}; `sections` is the list in order.
 * What the page knows so far, in a shape the sentence and the summary both use. `clean` is only what was checked in full;
 * `partial` is {section, text} for a section with no failure that was cut short or partly read (`text` is "" when only a part
 * could not be read: that part is in `couldNot`); `loginShorts` are the sections that got a lost login.
 */
export function tally(sections, states) {
  const out = { total: 0, attentionTotal: 0, failing: [], attention: [], clean: [], partial: [], couldNot: [], loginShorts: [], pending: 0, capped: false, login: false, done: 0,
    // the same facts by kind, for the sentence: was the part that FAILED (and the part that NEEDS ATTENTION) looked at in full?
    by: { failed: { has: 0, clean: [], partial: 0 }, attention: { has: 0, clean: [], partial: 0 } } };
  for (const s of sections) {
    const kind = kindOf(s);
    const k = out.by[kind];
    k.has++;
    const st = states.get(s.id) || { status: "pending" };
    if (st.status === "pending") { out.pending++; continue; }
    out.done++;
    if (st.status === "login") { out.login = true; out.loginShorts.push(s.short); continue; }
    if (st.status === "unreadable") { out.couldNot.push(s.short); continue; }
    const r = st.result;
    // A section with no failure whose coverage phrase already says that some could not be read does not say it twice.
    const saidByCoverage = !(r.things > 0) && !!r.coverage;
    if (!saidByCoverage) for (const p of r.notChecked || []) out.couldNot.push(p);
    if (r.things > 0) {
      if (r.caps?.length) out.capped = true;
      if (kind === "attention") {
        out.attentionTotal += r.things;
        out.attention.push({ section: s, things: r.things, phrase: r.phrase || countOf(r.things, s.noun), phrases: r.phrases?.length ? r.phrases : [r.phrase || countOf(r.things, s.noun)] });
      } else {
        out.total += r.things;
        out.failing.push({ section: s, things: r.things });
      }
    } else if (isPartial(st)) {
      k.partial++;
      out.partial.push({ section: s, kind, text: r.coverage ? `only ${r.coverage} were checked` : r.caps?.length ? `${s.short} were only partly checked` : "" });
    } else { out.clean.push(s.short); k.clean.push(s.short); }
  }
  return out;
}

export const SESSION_EXPIRED_TEXT = "Your Salesforce session has expired. Reload the Salesforce tab, then press Refresh.";

/** The answer as up to three short lines: what failed, what needs attention, what could not be checked (only the lines that
 * apply). The all-clear and the session-expired cases are one line. Never calls a section clean that could not be read or was
 * only partly read. When only some sections lost the login, what the others found comes first and the expiry follows; when
 * all did, only the expiry. Two kinds of finding are told apart: what FAILED in the period and what NEEDS ATTENTION now. */
export function answerLines(sections, states, bounds, vi = { gap: false }) {
  const t = tally(sections, states);
  const since = bounds?.phrase || "in this period";
  if (t.login && t.loginShorts.length === sections.length) return [SESSION_EXPIRED_TEXT];
  const capTexts = t.partial.map((p) => p.text).filter(Boolean);
  const things = t.total === 1 ? "1 thing" : `${nf(t.total)} things`;
  const failed = t.failing.length ? `${things} failed ${since}: ${joinWords(t.failing.map((f) => countOf(f.things, f.section.noun)))}.` : "";
  const attn = t.attention.length ? `${t.attentionTotal === 1 ? "1 thing needs" : `${nf(t.attentionTotal)} things need`} attention now: ${joinWords(t.attention.flatMap((f) => f.phrases))}.` : "";
  const expired = t.loginShorts.length ? `Your Salesforce session expired, so we could not check ${joinWords(t.loginShorts)}. Reload the Salesforce tab, then press Refresh.` : "";
  const join = (list) => list.filter(Boolean).join(" ");
  const out = (...groups) => groups.map(join).filter(Boolean);
  if (t.pending) {
    return out([`Still checking: ${t.done} of ${sections.length} done.`], [failed && `So far ${failed}`], [attn && `${failed ? "Also" : "So far"} ${attn.charAt(0).toLowerCase()}${attn.slice(1)}`],
      [capTexts.length ? `We have not checked everything so far: ${joinWords(capTexts)}.` : "", expired]);
  }
  const notFull = capTexts.length || t.partial.length || t.couldNot.length || t.loginShorts.length;
  const fk = t.by.failed;
  const ak = t.by.attention;
  // A kind is "wholly looked at" when it has sections and every one was read in full with nothing found.
  const whole = (k) => k.has > 0 && k.clean.length === k.has;
  const g1 = []; // what failed (or the all-clear)
  const g2 = []; // what needs attention
  const g3 = []; // what could not be checked
  if (failed || attn) {
    g1.push(failed || (whole(fk) ? `Nothing failed ${since}.` : ""));
    g2.push(attn || (whole(ak) ? "Nothing needs attention now." : ""));
    if (capTexts.length) g3.push(`We did not check everything: ${joinWords(capTexts)}.`);
  } else if (t.clean.length || t.partial.length) {
    const nothing = (needsClean) => {
      const has = (k) => (needsClean ? k.clean.length > 0 : k.clean.length + k.partial > 0);
      return joinWords([has(fk) && `nothing that failed ${since}`, has(ak) && "nothing that needs attention now"].filter(Boolean));
    };
    if (!notFull && vi.gap) g1.push(`We found ${nothing(true)} in ${joinWords(t.clean)}, but ${NEWER_FEATURES_TEXT.charAt(0).toLowerCase()}${NEWER_FEATURES_TEXT.slice(1)}`);
    else if (!notFull) {
      const both = fk.has > 0 && ak.has > 0;
      g1.push(`${both ? `Nothing failed ${since} and nothing needs attention now` : fk.has > 0 ? `Nothing failed ${since}` : "Nothing needs attention now"}. We checked ${joinWords(t.clean)}.`);
    } else if (!t.partial.length) g1.push(`We found ${nothing(true)} in ${joinWords(t.clean)}.`);
    else {
      g1.push(`We found ${nothing(false)}, but we did not check everything${capTexts.length ? `: ${joinWords(capTexts)}` : ""}.`);
      if (t.clean.length) g1.push(`We checked ${joinWords(t.clean)} in full.`);
    }
  }
  if (t.couldNot.length) g3.push(`We could not check ${joinWords([...new Set(t.couldNot)])}.`);
  if (expired) g3.push(expired);
  if (t.capped) g3.push("Some lists were cut short, so the real numbers may be higher.");
  if (vi.gap && (failed || attn || notFull)) g3.push(NEWER_FEATURES_TEXT);
  return out(g1, g2, g3);
}

/** The answer as one text (the lines joined by a space): for the copy and for tests. */
export function topSentence(sections, states, bounds, vi = { gap: false }) {
  return answerLines(sections, states, bounds, vi).join(" ");
}

/** What is missing or cut from one section's answer, as the plain sentences the page shows under its heading (and the
 * copy and the CSV repeat): [] when the answer is complete. `extra` is what holds for every section (the API version). */
export function sectionNotes(st, extra = []) {
  if (!st || st.status !== "ok") return [];
  const r = st.result;
  return [
    ...(r.caps || []).map((c) => `Cut short: ${c}`),
    ...(r.notChecked || []).map((c) => `We could not check ${c}.`),
    ...(r.gaps || []),
    ...extra,
  ];
}

/** True when the headline of a section with no failure already says which parts could not be checked ("..., but X could not be
 * checked."): the note "We could not check X." and the copy's "Could not check: X" would only say it again. */
const headlineSaysNotChecked = (st) => isPartial(st) && !st.result.coverage && !(st.result.caps?.length);

/** The notes the page shows under a section's heading: `sectionNotes` without what the headline already says. (The CSV keeps all.) */
export function pageNotes(st, extra = []) {
  const said = headlineSaysNotChecked(st) ? new Set((st.result.notChecked || []).map((c) => `We could not check ${c}.`)) : new Set();
  return sectionNotes(st, extra).filter((n) => !said.has(n));
}

/** True when the CSV of this section is the whole story. */
export const csvComplete = (st, extra = []) => sectionNotes(st, extra).length === 0;

/** "what_broke_flows_20261209_0830.csv", or "...-not-complete.csv" when something was cut or not checked. */
export function csvFileName(section, st, stamp, extra = []) {
  return `what_broke_${section.id}_${stamp}${csvComplete(st, extra) ? "" : "-not-complete"}.csv`;
}

/** Said next to the Download button of a section. "" when the file is complete. */
export function csvButtonNote(st, extra = []) {
  return csvComplete(st, extra) ? "" : "Not complete (see the notes above): the file name ends in -not-complete and its last lines repeat them.";
}

/** The sentence for "Read at": the page used the default API version because the list of versions could not be read. */
export function apiVersionNote(api, version) {
  if (api?.versionListFailed !== true) return "";
  return `The page could not find the newest version of the Salesforce API, so it used version ${version}. Failures in newer features may be missing.`;
}

/** One section's own sentence for its heading line. A section with no failure that was cut short or partly read never says
 * "No X failed": the sentence is made here, from what the result says it covered (`coverage`, optional, a phrase such as
 * "the newest 100 of 400 data loads"), whatever `headline` the section module wrote. */
export function sectionHeadline(section, st, vi = { gap: false }) {
  if (!st || st.status === "pending") return "Checking...";
  if (st.status === "login") return "Not checked: the Salesforce session has expired.";
  if (st.status === "unreadable") return `We could not check ${section.short}. ${st.problem?.message || ""}`.trim();
  const attention = kindOf(section) === "attention";
  const none = attention ? "Nothing found that needs attention" : "No failure found";
  const stoppedTail = st.result?.stoppedText ? ` ${st.result.stoppedText}` : ""; // said once, here, whatever else the headline says
  if (isPartial(st)) {
    const r = st.result;
    if (r.coverage) return `${none} in ${r.coverage}.${stoppedTail}`;
    if (r.caps?.length) return `${none} in what was read, but the list was cut short.${stoppedTail}`;
    return `${none}, but ${joinWords(r.notChecked)} could not be checked.${stoppedTail}`;
  }
  const newer = attention ? NEWER_FEATURES_ATTENTION_TEXT : NEWER_FEATURES_TEXT;
  if (vi.gap && st.status === "ok" && !(st.result.things > 0)) return `${none}, but ${newer.charAt(0).toLowerCase()}${newer.slice(1)}${stoppedTail}`;
  return st.result.headline;
}

/** "clean" (nothing failed, all checked), "failed", "partial" (nothing found, not all checked), "unreadable" or "pending":
 * drives the colour and the words next to it. */
export function sectionTone(st, vi = { gap: false }) {
  if (!st || st.status === "pending") return "pending";
  if (st.status !== "ok") return "unreadable";
  if (st.result.things > 0) return "failed";
  return isPartial(st) || vi.gap ? "partial" : "clean";
}

export const TONE_LABEL = { pending: "Checking", failed: "Failed", clean: "Nothing failed", partial: "Not fully checked", unreadable: "Could not check" };
/** The words for a state section: a limit at 85% has not "Failed". */
export const TONE_LABEL_ATTENTION = { ...TONE_LABEL, failed: "Needs attention", clean: "Nothing needs attention" };
/** The badge words for this section in this tone. `st` (optional) is the section's state: a clean section that set something
 * aside as "stopped" says so in the badge ("Nothing failed, 1 stopped"), so it is not read as "nothing to see". */
export function toneLabel(section, tone, st) {
  const label = (kindOf(section) === "attention" ? TONE_LABEL_ATTENTION : TONE_LABEL)[tone];
  const stopped = tone === "clean" && st?.status === "ok" ? Number(st.result?.stopped) || 0 : 0;
  return stopped > 0 ? `${label}, ${nf(stopped)} stopped` : label;
}

// ---------- copy and CSV ----------

/** Plain text for the morning call: the same facts as the page. */
export function summaryText(sections, states, bounds, { org = "", readAt = null, tz = timeZoneName(), version = null } = {}) {
  const vi = versionInfo(sections, states, version);
  const lines = [];
  lines.push(`What broke ${bounds.phrase}?${org ? ` (${org})` : ""}`);
  lines.push(`From ${formatClock(bounds.from, tz)} until now. Time zone: ${tz}.${readAt ? ` Read at ${formatClock(readAt, tz)}.` : ""}`);
  lines.push("");
  lines.push(topSentence(sections, states, bounds, vi));
  if (vi.note) lines.push(vi.note);
  for (const s of sections) {
    const st = states.get(s.id) || { status: "pending" };
    lines.push("");
    lines.push(`${s.title}: ${sectionHeadline(s, st, vi)}`);
    if (st.status !== "ok") continue;
    const r = st.result;
    if (!r.groups.length && sectionTone(st, vi) !== "partial") lines.push(`  ${s.checked}`);
    for (const g of r.groups) {
      { const w = groupWhen(g, tz); lines.push(`  - ${g.title}${w ? ` (${w})` : ""}`); }
      for (const [label, value] of g.summaryLines || g.lines) lines.push(`      ${label}: ${value}`);
    }
    for (const c of r.caps || []) lines.push(`  Cut short: ${c}`);
    if (!headlineSaysNotChecked(st)) for (const c of r.notChecked || []) lines.push(`  Could not check: ${c}`);
    for (const c of r.gaps || []) lines.push(`  Not complete: ${c}`);
    for (const c of r.caveats || []) lines.push(`  Note: ${c}`);
  }
  const cannot = sections.filter((s) => s.cannotSee?.length);
  if (cannot.length) {
    lines.push("");
    lines.push("What this page cannot see:");
    for (const s of cannot) for (const c of s.cannotSee) lines.push(`  - ${s.title}: ${c}`);
  }
  return lines.join("\n");
}

/** [header, ...rows, ...note lines] for one section's CSV (the page passes it to toCsv). The last lines are "Note: ..."
 * and repeat what the page says was cut or not checked; a complete file has none. */
export function sectionCsv(section, st, extra = []) {
  return [section.csvHeader, ...(st?.result?.csvRows || []), ...sectionNotes(st, extra).map((n) => [`Note: ${n}`])];
}

// ---------- a reading that has gone stale ----------

/** "Read at Dec 9, 2026, 3:30 PM." and, when the day (in `tz`) is no longer the day of the reading, a prompt to refresh:
 * "since yesterday" is counted from today, so a page left open past midnight is out of date. */
export function readAtText(readAt, now, tz = timeZoneName()) {
  if (!Number.isFinite(readAt)) return "";
  const day = (ms) => { const c = clockParts(ms, tz); return `${c.y}-${c.mo}-${c.d}`; };
  const stale = Number.isFinite(now) && day(now) !== day(readAt);
  return `Read at ${formatPlain(readAt, tz)}.${stale ? " The day has changed since then: press Refresh for a new reading." : ""}`;
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Search the Setup Audit Trail, type "Flow name changes": pure logic (no browser, no network). Salesforce does not write a
// "Renamed" line for every flow name change: each version of a flow keeps its own name. So this file goes through the changes
// of each flow, oldest first, and says where a name is not the one seen before. It never names anyone as the person who did
// a change unless Salesforce says who made the one change that shows the new name. The comparison, the rows the page shows,
// the plain words, the copy text and the CSV rows for this type are all here.
//
// What was measured (read-only, two sandboxes, 2026-12-10), and why the rules are what they are:
//  - "Deleted flow version #-N" (a MINUS number) is not a deletion. It is the trace of saving over the same version: usually
//    "Created #N", then "Deleted #-N" a few seconds later, by the same person. All 277 versions whose last entry was a minus
//    deletion still existed. The minus entry may carry the old or the new name, so its name proves nothing. It is ignored
//    completely: not a change, not evidence, not the end of a version, not a "before" name.
//  - "Deleted flow version #N" (no minus) is a real deletion: 279 of 282 such versions were gone.
//  - An Activated or Deactivated entry with another name than the Created entry before it is a real name change: all 8
//    such versions that still existed carried the new name.

import {
  FLOW_NAMES_TYPE, MAX_HELD, COPY_LIMIT, formatLocal, formatUtc, hiddenLabel, personWords, coverageWords, OLD_ALL_TEXT, personMatcher, viewOne,
} from "./audit-trail-logic.js";

export { FLOW_NAMES_TYPE };
export const NOT_RECORDED = "Not recorded";
export const FLOW_KIND = "Flow name change";
export const PEOPLE_NOTE = "The people on these lines made those changes, not necessarily the name change.";
export const RENAME_TWICE_MS = 2000; // a "Renamed" line written twice, and a rename that lies between two pieces of evidence, are matched within this many milliseconds

const nf = (n) => Number(n).toLocaleString("en-US");
const names = (n) => `${nf(n)} name ${n === 1 ? "change" : "changes"}`;
const flowChanges = (n) => `${nf(n)} ${n === 1 ? "change" : "changes"}`;

// ---------- reading one text of the audit trail ----------

const API = "[A-Za-z0-9_]+";
const VERSION_RE = new RegExp(`^(Created|Activated|Deactivated|Deleted) flow version #(-?\\d+) "(.*)" for flow with Unique Name "(${API})"$`, "s");
const FLOW_RE = new RegExp(`^(Created|Activated|Deactivated|Deleted) flow with Name "(.*)" and Unique Name "(${API})"$`, "s");
const RENAMED_RE = new RegExp(`^Renamed flow from[ ]"(.*)" for flow with Unique Name "(${API})"$`, "s");
const SPLIT = '" to "';

/**
 * What one audit trail text says about a flow, or null when it says nothing about a name (for example the system mode lines,
 * which carry no name). Names are kept exactly as written (quotes, brackets, colons, line ends, double spaces).
 * Returns {kind: "version", verb, version, minus, name, api} (the version number is always positive; `minus` is true when it was
 * written with a minus sign, which is only the trace of saving over a version, see above), {kind: "flowDeleted", api}, {kind: "renamed", oldName, newName, api}, or null.
 * A "Renamed" text whose two names cannot be told apart (the names themselves contain  " to " ) is not used.
 */
export function parseFlowDisplay(display) {
  const text = typeof display === "string" ? display : "";
  let m = VERSION_RE.exec(text);
  if (m) {
    const version = Math.abs(Number.parseInt(m[2], 10));
    if (!Number.isFinite(version) || version < 1) return null;
    return { kind: "version", verb: m[1], version, minus: m[2].startsWith("-"), name: m[3], api: m[4] };
  }
  m = FLOW_RE.exec(text);
  if (m) return m[1] === "Deleted" ? { kind: "flowDeleted", api: m[3] } : null;
  m = RENAMED_RE.exec(text);
  if (m) {
    const middle = m[1];
    const at = middle.indexOf(SPLIT);
    if (at === -1 || middle.indexOf(SPLIT, at + 1) !== -1) return null;
    return { kind: "renamed", oldName: middle.slice(0, at), newName: middle.slice(at + SPLIT.length), api: m[2] };
  }
  return null;
}

const parsedCache = new WeakMap();
function parsedOf(e) {
  let p = parsedCache.get(e);
  if (p === undefined) { p = parseFlowDisplay(e.display) || false; parsedCache.set(e, p); }
  return p;
}

// ---------- the comparison ----------

const newestFirst = (a, b) => b.ms - a.ms || a.seq - b.seq;

/**
 * Every flow name change that the changes given show. `entries` are the audit trail changes as the page keeps them (any
 * order; `ms`, `seq`, `display`, `id` and the person fields). `complete`: false when the search did not reach the oldest
 * change (stopped, failed, limit, still running): then a change is only reported where it cannot be wrong because of changes
 * that were not read (the changes not read are all as old as the oldest one given, or older), so the list may miss changes
 * but never claims a wrong one.
 * Rules, per flow, oldest first (equal moments in Salesforce's own order):
 *  1 "renamed": a Renamed line with a different old and new name (the same one written twice within 2 seconds counts once).
 *  2 "again": "Created #N" with another name than the entry before it for version N, while version N is still known (no plain
 *    deletion of it, or of the flow, since). The version was saved again under a new name. When and who are those of the
 *    Created entry. Evidence: the entry before and this one.
 *  3 "next" / "gap": a Created version that is not known yet (new, or its number used again after a plain deletion) whose name
 *    differs from the closest lower version known so far (a deleted version still tells the name it had). With version N-1
 *    ("next") the person is the one who saved version N. With a lower version ("gap") the change came somewhere in between:
 *    no person, and only when the search is complete.
 *  4 "same": a later Activated or Deactivated entry of one version has another name than the entry before it, with no
 *    deletion in between. No person.
 * A minus deletion ("#-N") is ignored completely (see above). A plain deletion is never a change by itself; it ends the version
 * and "Deleted flow with Name" forgets everything known about the flow. A Renamed line with the same new name between the two
 * pieces of evidence of rule 2, 3 or 4 is shown instead of them.
 * A search that did not reach the oldest change only uses evidence newer than the oldest change read (plus 2 seconds), never a
 * "gap", and treats a Created line as a new version (rule 3) only when the version was seen deleted or the flow was seen deleted
 * (an older line not read may have made the same number before, and then the full comparison says "saved again"). So it can
 * miss changes but never says one the full comparison does not.
 * Returns changes newest first: {rule, api, oldName, newName, ms, seq, id, person (a change as the page keeps it, or null),
 * evidence (one or two changes, oldest first), version, refVersion}.
 */
export function compareFlowNames(entries, { complete = true } = {}) {
  const byFlow = new Map();
  let floor = Infinity; // the oldest moment held: anything not read is as old as this or older
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!Number.isFinite(e.ms)) continue;
    if (e.ms < floor) floor = e.ms;
    const p = parsedOf(e);
    if (!p) continue;
    let g = byFlow.get(p.api);
    if (!g) byFlow.set(p.api, (g = []));
    g.push({ e, p });
  }
  const out = [];
  for (const [api, list] of byFlow) {
    list.sort((a, b) => a.e.ms - b.e.ms || b.e.seq - a.e.seq);
    compareOne(api, list, complete ? null : floor, out);
  }
  out.sort(newestFirst);
  return out;
}

function compareOne(api, list, floor, out) {
  const complete = floor === null;
  // Not everything was read: a Renamed line up to 2 seconds before a piece of evidence could be among the changes not read, so only evidence newer than that is used.
  const sure = (ms) => complete || ms - RENAME_TWICE_MS > floor;
  // Rule 1 first: the renames also decide whether a version change is shown instead.
  const renames = [];
  let lastKey = null; // the rename just before, if it was a different one the next is a new change
  let lastMs = 0;
  for (const it of list) {
    const p = it.p;
    if (p.kind !== "renamed" || p.oldName === p.newName) continue;
    const key = `${p.oldName}\u0000${p.newName}`;
    const change = { rule: "renamed", api, oldName: p.oldName, newName: p.newName, ms: it.e.ms, seq: it.e.seq, id: it.e.id, person: it.e, evidence: [it.e], version: null, refVersion: null };
    if (key === lastKey && it.e.ms - lastMs <= RENAME_TWICE_MS) renames[renames.length - 1] = change; // the same line written twice: the newest of them stands
    else renames.push(change);
    lastKey = key;
    lastMs = it.e.ms;
  }
  for (const r of renames) out.push(r);
  const renamedTo = (name, lo, hi) => renames.some((r) => r.newName === name && r.ms >= lo - RENAME_TWICE_MS && r.ms <= hi + RENAME_TWICE_MS);

  const versions = new Map(); // version -> {name, e}: the latest name known (a deleted version too)
  const live = new Map(); // version -> {name, e}: the latest entry that is not a deletion, since the version was last deleted
  // Whether a Created line makes a NEW version can only be told from what came before it. When not everything was read that is
  // sure only if the version was seen deleted, or the flow was seen deleted (then everything after it is read): an older line that
  // was not read may have made the same number before, and then the full comparison reads this Created line as "saved again".
  let flowSeenDeleted = false;
  for (const it of list) {
    const p = it.p;
    if (p.kind === "flowDeleted") { versions.clear(); live.clear(); flowSeenDeleted = true; continue; }
    if (p.kind !== "version" || p.minus) continue; // a minus deletion is only the trace of saving over a version: it says nothing
    const v = p.version;
    const known = { name: p.name, e: it.e };
    if (p.verb === "Deleted") { versions.set(v, known); live.delete(v); continue; }
    const before = live.get(v);
    if (before) {
      if (before.name !== p.name && sure(before.e.ms) && !renamedTo(p.name, before.e.ms, it.e.ms)) {
        const again = p.verb === "Created"; // saved again: the person who saved it; a later Activated or Deactivated: only the two times
        out.push({ rule: again ? "again" : "same", api, oldName: before.name, newName: p.name, ms: it.e.ms, seq: it.e.seq, id: it.e.id, person: again ? it.e : null, evidence: [before.e, it.e], version: v, refVersion: v });
      }
    } else if (p.verb === "Created" && (complete || flowSeenDeleted || versions.has(v))) {
      let ref = null;
      let refVersion = 0;
      for (const [n, k] of versions) if (n < v && n > refVersion) { refVersion = n; ref = k; }
      if (ref && ref.name !== p.name && (refVersion === v - 1 || complete) && sure(ref.e.ms) && !renamedTo(p.name, ref.e.ms, it.e.ms)) {
        const next = refVersion === v - 1;
        out.push({ rule: next ? "next" : "gap", api, oldName: ref.name, newName: p.name, ms: it.e.ms, seq: it.e.seq, id: it.e.id, person: next ? it.e : null, evidence: [ref.e, it.e], version: v, refVersion });
      }
    }
    versions.set(v, known);
    live.set(v, known);
  }
}

// ---------- the rows the page shows ----------

/** The person as a short line: "Name (username)", the name, a hidden user's Id, or "Not recorded". */
export function flowWho(e) {
  if (e.userName) return e.username ? `${e.userName} (${e.username})` : e.userName;
  return e.userId ? hiddenLabel(e.userId) : NOT_RECORDED;
}

/** How a change is known, in plain words. */
export function howKnown(c, tz) {
  if (c.rule === "renamed") return "Salesforce recorded the rename.";
  if (c.rule === "next") return `Version ${c.version} was saved under a new name.`;
  if (c.rule === "again") return `Version ${c.version} was saved again under a new name.`;
  if (c.rule === "gap") return `Version ${c.refVersion} had the old name and version ${c.version} has the new one, so the name had changed by version ${c.version}. Salesforce did not say who did it.`;
  return `The name differs between two changes to version ${c.version}. Salesforce did not say who did it.`;
}

/** True for the rules whose change happened somewhere between two pieces of evidence ("same", "gap"): no exact time may be given for them. */
export const isBetween = (rule) => rule === "same" || rule === "gap";

/** The When of a row in words: one exact time, or for "same" and "gap" rows "Between <first time> and <second time>" (your time). */
export function whenWords(row, tz) {
  const f = row.flow;
  return isBetween(f.rule) ? `Between ${formatLocal(f.evidence[0].ms, tz)} and ${formatLocal(f.evidence[1].ms, tz)}` : formatLocal(row.ms, tz);
}

/** The same in UTC. */
export function whenUtcWords(row) {
  const f = row.flow;
  return isBetween(f.rule) ? `Between ${formatUtc(f.evidence[0].ms)} and ${formatUtc(f.evidence[1].ms)}` : formatUtc(row.ms);
}

const KIND_ORDER = { renamed: 0, next: 1, again: 2, gap: 3, same: 4 };
/** What "How it is known" sorts by: the kind first, then the version NUMBER (6 before 26), then the time. */
export const howSortKey = (c) => `${KIND_ORDER[c.rule] ?? 9}|${String(c.version ?? 0).padStart(12, "0")}|${String(Math.max(0, Math.floor(c.ms))).padStart(16, "0")}`;

/**
 * One change as a row the page can sort, filter and draw like any other change (same fields), plus `flow` (rule, names, API
 * name, how it is known, the changes it is based on). The words box looks in the old name, the new name, the API name and the
 * person. `seq` and `id` are those of the change that shows the new name, so they stay the same while more changes arrive.
 */
export function flowRow(c, tz) {
  const p = c.person;
  const userId = p?.userId || "";
  const userName = p?.userName || "";
  const username = p?.username || "";
  const how = howKnown(c, tz);
  const dl = `${c.oldName}\n${c.newName}\n${c.api}`.toLowerCase();
  const meta = { kind: FLOW_KIND, hay: [userName, username, userId].join("\n").toLowerCase(), who: (userName || username || "").toLowerCase(), sectionKey: "flows", kindKey: FLOW_KIND.toLowerCase() };
  return {
    seq: c.seq, id: c.id, action: "", kind: FLOW_KIND, section: "Flows", display: `"${c.oldName}" to "${c.newName}" (${c.api})`, ms: c.ms,
    userId, userName, username, delegate: "", namespace: "", dl, meta, howKey: howSortKey(c), howText: how,
    flow: { rule: c.rule, api: c.api, oldName: c.oldName, newName: c.newName, how, version: c.version, refVersion: c.refVersion, evidence: c.evidence },
  };
}

/** True when the moment is inside the period: `fromMs` is included, `toMs` is not (null means no limit). */
export const inPeriod = (ms, fromMs, toMs) => (fromMs === null || fromMs === undefined || ms >= fromMs) && (toMs === null || toMs === undefined || ms < toMs);

/** The rows for the changes that are inside the period (newest first). */
export function flowRows(changes, { fromMs = null, toMs = null, tz } = {}) {
  const rows = [];
  for (const c of changes) if (inPeriod(c.ms, fromMs, toMs)) rows.push(flowRow(c, tz));
  return rows;
}

/** The rows for the changes that are NOT inside the period (the ones the period leaves out). */
export function flowRowsOutside(changes, { fromMs = null, toMs = null, tz } = {}) {
  const rows = [];
  for (const c of changes) if (!inPeriod(c.ms, fromMs, toMs)) rows.push(flowRow(c, tz));
  return rows;
}

/** How many of those rows the person filter would list (all of them when nobody is picked). */
export function outsideCount(rows, who) {
  if (!who) return rows.length;
  const m = personMatcher(who.person);
  let n = 0;
  for (const r of rows) if (viewOne(r, who, m)) n++;
  return n;
}

/** How many rows have nobody recorded (they are left out when a person is picked). */
export function unrecordedCount(rows) {
  let n = 0;
  for (let i = 0; i < rows.length; i++) if (!rows[i].userId) n++;
  return n;
}

// ---------- plain words ----------

export const FLOW_TIP = "To compare names, this type reads everything Salesforce keeps (about 180 days), whatever you choose in When, and then lists only the name changes in that period.";
export const FLOW_LIMIT_TEXT = "This page only sees what Salesforce wrote in about 180 days. A name that changed before a flow's first change in the audit trail cannot be seen.";
export const FLOW_PERSON_HINT = "Only name changes that Salesforce recorded as made by this person are listed. A name change with nobody recorded is left out.";
export const FLOW_MISSING = "Name changes may be missing.";
export const FLOW_COLUMNS = [["when", "When"], ["who", "Who"], ["what", "What changed"], ["how", "How it is known"]];

/** Name changes the period leaves out: said near the results, in the nothing-found text, and in the copy and CSV. "" when none. */
export function flowOutsideNote(n, { forCopy = false } = {}) {
  if (!n) return "";
  const are = n === 1 ? "is" : "are";
  const what = `${nf(n)} more name ${n === 1 ? "change" : "changes"}`;
  return forCopy
    ? `${what} ${are} outside this period and ${n === 1 ? "is" : "are"} not in this list.`
    : `${what} ${are} outside this period. To see ${n === 1 ? "it" : "them"}, choose Everything Salesforce keeps in When and press Search.`;
}

/** True when the nothing-found text carries the outside-the-period sentence itself (so the page says it only once). */
export const emptyCarriesOutside = ({ cov, total, oldAll }) => !!cov && cov.status === "complete" && !oldAll && total === 0;

/** The sentence about people: with a person picked, name changes with nobody recorded are left out. "" when none were left out. */
export function flowPersonNote(unrecorded, who) {
  if (!who || !unrecorded) return "";
  return `${nf(unrecorded)} name ${unrecorded === 1 ? "change has" : "changes have"} no person recorded, so ${unrecorded === 1 ? "it is" : "they are"} left out while a person is picked.`;
}

const checkedRange = (cov, tz) => {
  const from = Number.isFinite(cov.fromMs) ? cov.fromMs : cov.oldestMs;
  const to = Number.isFinite(cov.toMs) ? cov.toMs : null;
  return Number.isFinite(from) && to !== null ? `from ${formatLocal(from, tz)} to ${formatLocal(to, tz)}` : "in the audit trail";
};
const allReadText = (cov, checked, tz) => `All ${flowChanges(checked)} to flows ${checkedRange(cov, tz)} ${checked === 1 ? "was" : "were"} checked.`;

/** The line above the table. `shown` after words and person, `total` all name changes inside the period; `checked` changes to flows read. */
export function flowStatusLine({ shown, total, checked, cov, tz }) {
  if (!cov) return "";
  const found = shown === total ? `Found ${names(shown)}` : `Found ${nf(shown)} of the ${names(total)}`;
  if (cov.status === "complete") return shown === 0 && total === 0 ? "Found 0 name changes." : `${found}. ${allReadText(cov, checked, tz)}`;
  return `${found} so far. Not everything was checked: ${coverageWords(cov, tz)}. ${FLOW_MISSING}`;
}

/** The line while the search runs. */
export const flowReadingLine = (shown) => `Found ${names(shown)} so far.`;

/** "Looking through the changes... 4,000 of 13,000 checked. 2 name changes found so far." */
export function flowProgressText({ checked, total, found = null, keep = false }) {
  const done = Number.isFinite(total) ? `${nf(checked)} of ${nf(total)} checked` : `${nf(checked)} checked`;
  return `${keep ? "Searching on through older changes" : "Looking through the changes"}... ${done}.${found === null ? "" : ` ${names(found)} found so far.`}`;
}

/** The sentence above the results when not everything was read (the page has the numbers in the status line, text for copy and CSV has them here). */
export function flowPartialNote(cov, tz, { onPage = false, keepOk = true } = {}) {
  if (!cov || cov.status === "complete") return null;
  const date = Number.isFinite(cov.oldestMs) ? formatLocal(cov.oldestMs, tz) : null;
  const older = `${date ? `Changes older than ${date}` : "Older changes"} were NOT checked.`;
  const numbers = onPage ? "" : ` Checked: ${coverageWords(cov, tz)}.`;
  if (cov.status === "running") {
    return onPage
      ? `Still searching. Older changes have not been checked yet. ${FLOW_MISSING}`
      : `This list is NOT complete. The search was still running when this was made.${numbers} ${older} ${FLOW_MISSING} Wait until the search is done, then make this again.`;
  }
  if (cov.status === "limit") {
    const at = Number.isFinite(cov.maxHeld) ? nf(cov.maxHeld) : nf(MAX_HELD);
    return `The search stopped at ${at} changes, which is the most this page can hold. ${older} ${FLOW_MISSING}`;
  }
  const reason = cov.status === "stopped" ? "You stopped the search." : cov.status === "short" ? "Salesforce sent fewer changes than it counted." : "The search stopped because of a problem.";
  const go = cov.canMore ? (onPage ? (keepOk ? ' Press "Keep searching" to go on.' : " Press Search to search again.") : " To check them too, search again.") : " Press Search to search again.";
  return `${reason} Not everything was checked.${numbers} ${older} ${FLOW_MISSING}${go}`;
}

/**
 * What to say when no name change is shown. Never says that no name ever changed: only that none was found, and why that is not proof.
 * `total` name changes inside the period, `base` after the person, `shown` is 0.
 */
export function flowEmptyText({ checked, cov, tz, total, base, person = "", oldAll = false, periodDetail = "", unrecorded = 0, outside = 0 }) {
  if (!cov || cov.status !== "complete") return `Nothing found yet. Only part of the audit trail was checked${cov ? `: ${coverageWords(cov, tz)}` : ""}. ${FLOW_MISSING}`;
  if (oldAll) return `${OLD_ALL_TEXT}`;
  if (total === 0) {
    const none = checked === 0 ? "No changes to flows were found in the audit trail." : `No flow name changes were found for the period you chose${periodDetail ? ` (${periodDetail})` : ""}. ${allReadText(cov, checked, tz)}`;
    const more = flowOutsideNote(outside);
    return `${none}${more ? ` ${more}` : ""} ${FLOW_LIMIT_TEXT}`;
  }
  if (person && base === 0) {
    const left = unrecorded ? ` ${flowPersonNote(unrecorded, true)}` : "";
    return `Nothing found. None of the ${names(total)} ${total === 1 ? "was" : "were"} made by ${person}.${left}`;
  }
  const hid = base === 1 ? "The 1 name change does not match" : `None of the ${nf(base)} name changes match`;
  return `Nothing found. ${hid} your words. Clear the words to see ${base === 1 ? "it" : "them"}.`;
}

// ---------- copy and CSV ----------

const oneLine = (s) => String(s).replace(/\r?\n/g, " ");
export const flowEvidenceLine = (ev, tz) => `${formatLocal(ev.ms, tz)} | ${flowWho(ev)} | ${oneLine(ev.display)}`;

/** True when the lines a change rests on name people but nobody is recorded for the change itself: then the lines need a word of care. */
export const peopleNoteApplies = (row) => !row.userId && row.flow.evidence.some((ev) => flowWho(ev) !== NOT_RECORDED);

/** One name change as plain text for a ticket. */
export function flowTicketText(row, { orgName = "", tz } = {}) {
  const f = row.flow;
  const lines = ["Flow name change (from the Setup Audit Trail)"];
  if (orgName) lines.push(`Org: ${orgName}`);
  lines.push(
    `When: ${whenWords(row, tz)} (${tz || "your time zone"}), ${whenUtcWords(row)}`,
    `Who: ${flowWho(row)}`,
    `Old name: ${oneLine(f.oldName)}`,
    `New name: ${oneLine(f.newName)}`,
    `Flow API name: ${f.api}`,
    `How it is known: ${f.how}`,
    "Based on these changes in the audit trail:");
  for (const ev of f.evidence) lines.push(`- ${flowEvidenceLine(ev, tz)}`);
  if (peopleNoteApplies(row)) lines.push(`About these people: ${PEOPLE_NOTE}`);
  lines.push(`Note: ${FLOW_LIMIT_TEXT}`);
  return lines.join("\n");
}

/** Lines that say what the list is, for the copy text and the CSV. */
export function flowContextLines({ periodDetail, who, filters, cov, tz, checked = 0, unrecorded = 0, outside = 0 }) {
  const words = String(filters?.search || "").trim();
  const lines = [
    `Period listed: ${periodDetail}`,
    `Time zone: ${tz || "your time zone"}`,
    "Type of change: Flow name changes",
    `Person: ${who ? `${personWords(who.person)} (changes made by them)` : "Everyone"}`,
    `Words: ${words || "none"}`,
    `What was read: ${FLOW_TIP}`,
    cov ? `Changes checked: ${cov.status === "complete" ? allReadText(cov, checked, tz) : "NOT everything (see the note)."}` : "",
    `Limit: ${FLOW_LIMIT_TEXT}`,
  ];
  const left = flowPersonNote(unrecorded, who);
  if (left) lines.push(`Left out: ${left}`);
  const more = flowOutsideNote(outside, { forCopy: true });
  if (more) lines.push(`Outside the period: ${more}`);
  return lines.filter(Boolean);
}

/** "Copy the list shown": at most COPY_LIMIT name changes, and it says so when there are more. */
export function flowShownText(rows, ctx) {
  const tz = ctx.tz;
  const lines = ["Setup Audit Trail: flow name changes", ...flowContextLines(ctx)];
  const note = flowPartialNote(ctx.cov, tz);
  if (note) lines.push(`NOTE: ${note}`);
  lines.push("", rows.length > COPY_LIMIT
    ? `${names(rows.length)} match. This text has the first ${COPY_LIMIT}. Download the CSV to get all of them.`
    : `${names(rows.length)} ${rows.length === 1 ? "matches" : "match"}.`, "");
  const n = Math.min(rows.length, COPY_LIMIT);
  for (let i = 0; i < n; i++) {
    const r = rows[i];
    lines.push(`${whenWords(r, tz)} | ${flowWho(r)} | Old name: ${oneLine(r.flow.oldName)} | New name: ${oneLine(r.flow.newName)} | Flow API name: ${r.flow.api} | ${r.flow.how}`);
  }
  return lines.join("\n");
}

export const FLOW_CSV_HEADER = ["When, or latest it can have changed (your time)", "When, or latest it can have changed (UTC)", "Earliest it can have changed (your time)", "Earliest it can have changed (UTC)", "Who", "Username", "Old name", "New name", "Flow API name", "How it is known", "Based on (first change in the audit trail)", "Based on (second change in the audit trail)", "About the people on these lines"];

/** Rows for toCsv: the notes first, then every name change given. */
export function flowCsvRows(rows, ctx) {
  const tz = ctx.tz;
  const out = [["Setup Audit Trail export: flow name changes"]];
  for (const l of flowContextLines(ctx)) { const i = l.indexOf(": "); out.push([l.slice(0, i), l.slice(i + 2)]); }
  out.push(["Name changes in this file", String(rows.length)]);
  const note = flowPartialNote(ctx.cov, tz);
  if (note) out.push(["Note", note]);
  out.push([]);
  out.push(FLOW_CSV_HEADER);
  for (const r of rows) {
    const ev = r.flow.evidence.map((x) => flowEvidenceLine(x, tz));
    const between = isBetween(r.flow.rule);
    out.push([formatLocal(r.ms, tz), formatUtc(r.ms), between ? formatLocal(r.flow.evidence[0].ms, tz) : "", between ? formatUtc(r.flow.evidence[0].ms) : "", flowWho(r), r.username, r.flow.oldName, r.flow.newName, r.flow.api, r.flow.how, ev[0] || "", ev[1] || "", peopleNoteApplies(r) ? PEOPLE_NOTE : ""]);
  }
  return out;
}

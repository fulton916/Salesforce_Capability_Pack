// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke: the Integrations that went quiet section ("needs attention now"). A program (an app signing in as a user)
// that used to sign in regularly and has not signed in since the chosen period began. It is a hint, not proof: an app may
// keep using a saved session. Read-only SELECTs of LoginHistory, as SUMMARIES (GROUP BY), because a real org has thousands
// of program sign-ins in a month. A summary answers at most 2,000 rows and cannot be paged: reaching 2,000 is said.
//
// THE RULE (chosen here, said on the page):
//  - a "pair" is one user + one app (the app's name; for a sign-in with no app name, how it signed in, e.g. "SOAP API").
//    Only sign-ins whose role is "program" count (shared/login-words.js), and only successful ones.
//  - the baseline is the 14 days before the period's start. A pair is judged only if it signed in on at least MIN_DAYS (5)
//    different days of those 14: weekly or monthly integrations are never judged (silence rather than a false alarm).
//  - the pair is flagged when it has NOT ONCE signed in since the period's start AND the silence is LONGER than its longest
//    gap between two sign-in days in the baseline. Silence = whole days from its last baseline sign-in day to today. So an
//    app that runs Monday to Friday (longest gap 3 days) is not flagged on a Monday morning (silence 3), but is on Tuesday
//    when it missed Monday (silence 4).
//  - days are the days of the sign-ins in UTC (what DAY_ONLY(LoginTime) gives without a time-zone conversion; checked live).
import { queryRows, userNames, inBatches } from "./what-broke-read.js";
import { chunk, soqlString } from "../../shared/sfconn.js";
import { howInfo, PROGRAM_LOGIN_TYPES } from "../../shared/login-words.js";
import { cleanText, soqlDate, formatClock, countOf, distinctList, nf } from "./what-broke-logic.js";

export const BASELINE_DAYS = 14;
export const MIN_DAYS = 5;
export const MAX_AGGREGATE_ROWS = 2000; // the most rows Salesforce answers to a summary
const USERS_AT_A_TIME = 50;
const DAY = 24 * 3600 * 1000;

const typeFilter = `LoginType IN (${PROGRAM_LOGIN_TYPES.map(soqlString).join(", ")})`;
const SUMMARY = "UserId, Application, LoginType, LoginSubType, Status";
/** The sign-ins of the 14 days before `from`, one row per user, app, type, status and day. `withTypes` false drops the filter on LoginType. */
export const baselineQuery = (from, withTypes = true) =>
  `SELECT ${SUMMARY}, DAY_ONLY(LoginTime) d, COUNT(Id) n FROM LoginHistory WHERE LoginTime >= ${soqlDate(from - BASELINE_DAYS * DAY)} AND LoginTime < ${soqlDate(from)}${withTypes ? ` AND ${typeFilter}` : ""} GROUP BY ${SUMMARY}, DAY_ONLY(LoginTime)`;
/** The same users' sign-ins since `from`: the newest one of each user, app, type and status. */
export const sinceQuery = (from, userIds) =>
  `SELECT ${SUMMARY}, MAX(LoginTime) m FROM LoginHistory WHERE LoginTime >= ${soqlDate(from)} AND UserId IN (${userIds.map(soqlString).join(", ")}) GROUP BY ${SUMMARY}`;

const USER_ID = /^005[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/;
const dayMs = (s) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ""));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : null;
};
const dayText = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The pair a sign-in belongs to: {key, user, app, how}. The app's own name; without one, how the program signed in. */
export function pairOf(r) {
  const how = howInfo({ type: r.LoginType, subType: r.LoginSubType, application: r.Application });
  const app = cleanText(r.Application);
  const named = app && app.toUpperCase() !== "N/A";
  const user = String(r.UserId || "");
  const label = named ? app : how.how;
  return { key: `${user.slice(0, 15)}|${label}`, user, label, how, role: how.role, named };
}

/** Pure: the pairs that went quiet. `baseline` are the summary rows of the 14 days before `from`, `since` the rows (summaries) of
 * the same users from `from` on, `now` ms. Returns {quiet: [{user, label, how, days, total, lastDay, silence, maxGap}], judged}. */
export function findQuiet(baseline, since, from, now) {
  const seenSince = new Set();
  for (const r of since) if (String(r.Status || "") === "Success") seenSince.add(pairOf(r).key);
  const pairs = new Map();
  for (const r of baseline) {
    if (String(r.Status || "") !== "Success") continue; // a refused sign-in is not a sign-in
    const p = pairOf(r);
    if (p.role !== "program") continue;
    const d = dayMs(r.d);
    if (d === null) continue;
    if (!pairs.has(p.key)) pairs.set(p.key, { ...p, days: new Set(), total: 0 });
    const e = pairs.get(p.key);
    e.days.add(d);
    e.total += Number(r.n) || 0;
  }
  const today = Math.floor(now / DAY) * DAY;
  const quiet = [];
  let judged = 0;
  for (const e of pairs.values()) {
    if (e.days.size < MIN_DAYS) continue; // not regular enough to judge
    judged++;
    const days = [...e.days].sort((a, b) => a - b);
    let maxGap = 1;
    for (let i = 1; i < days.length; i++) maxGap = Math.max(maxGap, Math.round((days[i] - days[i - 1]) / DAY));
    const lastDay = days[days.length - 1];
    const silence = Math.round((today - lastDay) / DAY);
    if (seenSince.has(e.key)) continue; // it signed in since the period began
    if (!(silence > maxGap)) continue; // within its usual rhythm (a weekend, a holiday)
    quiet.push({ user: e.user, label: e.label, how: e.how.how, days: days.length, total: e.total, lastDay, silence, maxGap });
  }
  quiet.sort((a, b) => b.silence - a.silence || a.label.localeCompare(b.label));
  return { quiet, judged };
}

/** Pure: the section's result. `names` is a Map of user Id (15) -> name. */
export function buildQuietResult(found, names, { from, tz, baselineCut = false, sinceCut = false, judged = found.judged } = {}) {
  const quiet = found.quiet;
  const groups = quiet.map((q) => {
    const who = names.get(String(q.user).slice(0, 15)) || (USER_ID.test(q.user) ? `a user whose name could not be read (${q.user})` : "a user that could not be identified");
    return {
      title: q.label,
      times: 1, first: q.lastDay, last: q.lastDay,
      whenText: `last signed in on ${dayText(q.lastDay)}`,
      lines: [
        ["Signs in as", who],
        ["How it signs in", q.how],
        ["Before", `signed in on ${nf(q.days)} of the ${BASELINE_DAYS} days before ${formatClock(from, tz)} (${countOf(q.total, ["sign-in", "sign-ins"])})`],
        ["Last sign-in", `${dayText(q.lastDay)} (day in UTC)`],
        ["Not signed in since", `${countOf(q.silence, ["day", "days"])} (its longest quiet spell before was ${countOf(q.maxGap, ["day", "days"])})`],
      ],
      who, q,
    };
  });
  const caps = [];
  if (baselineCut) caps.push(`Salesforce answers at most ${nf(MAX_AGGREGATE_ROWS)} rows to the summary of earlier program sign-ins and that limit was reached, so some integrations were not checked.`);
  if (sinceCut) caps.push(`The summary of sign-ins since the period began reached the limit of ${nf(MAX_AGGREGATE_ROWS)} rows for some users, so those integrations were not judged.`);
  return {
    things: quiet.length,
    headline: quiet.length
      ? `${countOf(quiet.length, ["integration that signed in regularly has", "integrations that signed in regularly have"])} not signed in since ${formatClock(from, tz)}. ${nf(judged)} regular ${judged === 1 ? "integration was" : "integrations were"} checked.`
      : `No regular integration has gone quiet. ${nf(judged)} regular ${judged === 1 ? "integration was" : "integrations were"} checked.`,
    groups,
    info: [
      `An integration is judged only if it signed in on at least ${MIN_DAYS} different days of the ${BASELINE_DAYS} days before the period began. One that runs weekly or monthly is never flagged.`,
      "It is flagged only if it has not signed in at all since the period began and has been quiet longer than its usual longest gap (so an app that runs Monday to Friday is not flagged on a Monday morning).",
      "Days are counted in UTC.",
    ],
    caps,
    caveats: quiet.length ? ["This is a hint, not proof: an app may keep using a saved session and not sign in again, or have been switched off on purpose."] : [],
    csvRows: groups.map((g) => [g.title, g.who, g.q.how, g.q.days, g.q.total, dayText(g.q.lastDay), g.q.silence, g.q.maxGap]),
  };
}

export const quietSection = {
  id: "quiet",
  kind: "attention",
  title: "Integrations that went quiet",
  short: "integrations that went quiet",
  what: "program sign-ins",
  noun: ["integration that went quiet", "integrations that went quiet"],
  checked: `We checked the programs (integrations and apps) that signed in on at least ${MIN_DAYS} different days of the ${BASELINE_DAYS} days before this period, and looked for any that have not signed in since it began.`,
  cannotSee: [
    `Only integrations that signed in on at least ${MIN_DAYS} different days of the ${BASELINE_DAYS} days before the period are judged. Weekly or monthly ones are not.`,
    "A program that keeps using a saved session may sign in rarely and still work: this page cannot tell.",
    "Only sign-ins that Login History records as a program's are looked at (not a person's browser or single sign-on).",
  ],
  needs: "the permission \"Manage Users\"",
  setupPath: "/lightning/setup/ConnectedAppsUsage/home",
  setupLabel: "Open Connected Apps OAuth Usage in Setup",
  csvHeader: ["App or way of signing in", "Signs in as", "How", "Days it signed in before", "Sign-ins before", "Last sign-in (UTC day)", "Days quiet", "Longest gap before (days)"],
  async read(api, bounds, ctx = {}) {
    const now = ctx.now ?? Date.now();
    let base;
    try {
      base = await queryRows(api, baselineQuery(bounds.from), { cap: MAX_AGGREGATE_ROWS });
    } catch (e) {
      // A filter on LoginType refused: read without it and sort afterwards (a longer answer, so a cut is more likely).
      if (e?.status === 400 && /LoginType|INVALID_FIELD|filter/i.test(`${e?.errorCode || ""} ${e?.message || ""}`)) base = await queryRows(api, baselineQuery(bounds.from, false), { cap: MAX_AGGREGATE_ROWS });
      else throw e;
    }
    const baselineCut = base.rows.length >= MAX_AGGREGATE_ROWS; // a summary cannot be paged: 2,000 rows means "maybe more"
    // Which users could be quiet: regular program sign-ins in the baseline. Only they are asked about.
    const first = findQuiet(base.rows, [], bounds.from, now);
    const users = [...new Set(first.quiet.map((q) => q.user).filter((u) => USER_ID.test(u)))];
    let since = [];
    let sinceCut = false;
    const cutUsers = new Set();
    const parts = await inBatches(chunk(users, USERS_AT_A_TIME), 3, async (ids) => {
      const r = await queryRows(api, sinceQuery(bounds.from, ids), { cap: MAX_AGGREGATE_ROWS });
      return { ids, rows: r.rows, cut: r.rows.length >= MAX_AGGREGATE_ROWS };
    });
    for (const p of parts) { since.push(...p.rows); if (p.cut) { sinceCut = true; for (const id of p.ids) cutUsers.add(id); } }
    let found = findQuiet(base.rows, since, bounds.from, now);
    if (cutUsers.size) found = { ...found, quiet: found.quiet.filter((q) => !cutUsers.has(q.user)) }; // not confirmed: not claimed
    const names = found.quiet.length ? await userNames(api, found.quiet.map((q) => q.user)) : new Map();
    return buildQuietResult(found, names, { from: bounds.from, tz: bounds.tz, baselineCut, sinceCut, judged: found.judged });
  },
};

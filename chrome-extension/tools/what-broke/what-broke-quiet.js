// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke: the Integrations that went quiet section ("needs attention now"). A program (an app signing in as a user)
// that used to sign in regularly and has not signed in since the chosen period began. It is a hint, not proof: an app may
// keep using a saved session. Read-only SELECTs of LoginHistory, as SUMMARIES (GROUP BY), because a real org has thousands
// of program sign-ins in a month. A summary answers at most 2,000 rows and cannot be paged: reaching 2,000 is said.
//
// THE RULE (chosen here, said on the page):
//  - a "pair" is one user + one app (the app's name; for a sign-in with no app name, how it signed in, e.g. "SOAP API"): `pairOf`,
//    also used by the Failed sign-ins section. Only sign-ins whose role is "program" count (shared/login-words.js), and only
//    successful ones.
//  - the baseline is the 14 days before the period's start. Something is judged only if it signed in on at least MIN_DAYS (5)
//    different days of those 14: weekly or monthly integrations are never judged (silence rather than a false alarm).
//  - WHAT is judged depends on how it signs in (checked in two real orgs: 4 of 7 flagged pairs were one PERSON who stopped using
//    an app that 15 to 31 people use, through refresh-token sign-ins of a phone or desktop app):
//      * SERVER TO SERVER (OAuth JWT Bearer, Client Credentials, SAML Bearer, Username-Password, or an API login type such as
//        SOAP): each user + app stays its own integration, as before. Flagged when it has NOT ONCE signed in since the period's
//        start AND the silence is LONGER than its longest gap between two sign-in days in the baseline.
//      * ANY OTHER (refresh token, device): the APP is judged as a whole across its users. When the app has signed in
//        successfully since the start as ANY user, it is working and nobody is flagged. It is flagged only when no user signed in
//        with it since the start and the app as a whole was regular before (the days of all its users counted together: at least
//        5 days, silence longer than its longest gap). It then says "used by N people before".
//    A pair whose baseline rows are not all server to server is judged as an app (the lenient side: fewer false alarms).
//  - silence = whole days from the last baseline sign-in day to today (days in UTC, what DAY_ONLY(LoginTime) gives; checked live).
//    So an integration that stopped only HOURS ago is not flagged yet; an app that runs Monday to Friday (longest gap 3 days) is
//    not flagged on a Monday morning (silence 3), but is on Tuesday when it missed Monday (silence 4).
//  - the "since" questions: for server-to-server pairs, by the flagged users; for apps judged as a whole, as ONE summary of the sign-ins of
//    their kind since the start (LoginType and LoginSubType, without the user: a few rows per app) whose rows are matched by app name in
//    the page, because Salesforce cannot filter LoginHistory by Application (checked live). A summary answer of 2,000 rows is a cut:
//    what could not be confirmed is not claimed quiet and the page says not everything was checked.
//  - a viewer who may not see everyone's sign-ins gets "not checked" and no reads (what-broke-viewer.js): with only their own
//    sign-ins visible, "has not signed in" and "regular" would both be wrong.
import { queryRows, userNames, inBatches } from "./what-broke-read.js";
import { chunk, soqlString } from "../../shared/sfconn.js";
import { howInfo, PROGRAM_LOGIN_TYPES } from "../../shared/login-words.js";
import { cleanText, soqlDate, formatClock, countOf, nf } from "./what-broke-logic.js";
import { viewerOf, viewerNotes } from "./what-broke-viewer.js";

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

/** The sign-ins of APPS since `from`, whoever signed in: the newest one of each app, type and status, as a summary without the
 * user (a few rows per app). `apps` are the flagged {label, type, sub}. Salesforce CANNOT filter LoginHistory by Application ("field
 * 'Application' can not be filtered in a query call", checked live), so the question is asked by HOW the apps sign in (their
 * LoginType, and their LoginSubType when all of them have one: refresh token, device) and the app names are matched in the page. */
export function appSinceQuery(from, apps) {
  const types = [...new Set(apps.map((a) => a.type).filter(Boolean))].map(soqlString);
  const subs = apps.every((a) => a.sub) ? [...new Set(apps.map((a) => a.sub))].map(soqlString) : [];
  const cols = "Application, LoginType, LoginSubType, Status";
  return `SELECT ${cols}, MAX(LoginTime) m FROM LoginHistory WHERE LoginTime >= ${soqlDate(from)} AND LoginType IN (${types.join(", ")})${subs.length ? ` AND LoginSubType IN (${subs.join(", ")})` : ""} GROUP BY ${cols}`;
}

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
  return { key: `${user.slice(0, 15)}|${label}`, user, label, how, role: how.role, named, server: serverToServer(r) };
}

/** Server to server: OAuth JWT Bearer, Client Credentials, SAML Bearer, Username-Password, or an API login type (SOAP and
 * the like). The other program sign-ins (refresh token, device) are an app on somebody's phone or desktop. */
export function serverToServer(r) {
  const t = String(r.LoginType || "").trim().toLowerCase();
  const sub = String(r.LoginSubType || "").trim().toLowerCase();
  if (/^remote access|^oauth/.test(t)) return /jwt|client credentials|saml bearer|username-password/.test(sub);
  return true;
}

const regular = (days) => days.size >= MIN_DAYS;
function rhythm(daySet, today) {
  const days = [...daySet].sort((x, y) => x - y);
  let maxGap = 1;
  for (let i = 1; i < days.length; i++) maxGap = Math.max(maxGap, Math.round((days[i] - days[i - 1]) / DAY));
  const lastDay = days[days.length - 1];
  return { days, maxGap, lastDay, silence: Math.round((today - lastDay) / DAY) };
}

/** Pure: what went quiet. `baseline` are the summary rows of the 14 days before `from`, `since` the rows (summaries) from `from`
 * on (of the flagged users and of the flagged apps), `now` ms. Returns {quiet: [{user, label, how, days, total, lastDay, silence,
 * maxGap, appLevel, people, named, type, sub}], judged}. A flagged app judged as a whole has `appLevel` true and `people` (how
 * many users used it before; `user` is the one user when it is one). */
export function findQuiet(baseline, since, from, now) {
  const seenPair = new Set();
  const seenApp = new Set();
  for (const r of since) {
    if (String(r.Status || "") !== "Success") continue;
    const p = pairOf(r);
    seenPair.add(p.key);
    seenApp.add(p.label); // an app that signed in as ANY user (any kind of sign-in) is working
  }
  const pairs = new Map();
  for (const r of baseline) {
    if (String(r.Status || "") !== "Success") continue; // a refused sign-in is not a sign-in
    const p = pairOf(r);
    if (p.role !== "program") continue;
    const d = dayMs(r.d);
    if (d === null) continue;
    if (!pairs.has(p.key)) pairs.set(p.key, { ...p, days: new Set(), total: 0, hows: new Set(), allServer: true, type: cleanText(r.LoginType), sub: cleanText(r.LoginSubType) });
    const e = pairs.get(p.key);
    e.days.add(d);
    e.total += Number(r.n) || 0;
    e.hows.add(p.how.how);
    if (!p.server) e.allServer = false;
  }
  const today = Math.floor(now / DAY) * DAY;
  const quiet = [];
  let judged = 0;
  const apps = new Map(); // label -> everything the app-level pairs of one app did
  for (const e of pairs.values()) {
    if (!e.allServer) {
      if (!apps.has(e.label)) apps.set(e.label, { label: e.label, named: e.named, type: e.type, sub: e.sub, days: new Set(), total: 0, users: new Set(), hows: new Set() });
      const a = apps.get(e.label);
      for (const d of e.days) a.days.add(d);
      a.total += e.total;
      a.users.add(String(e.user).slice(0, 15));
      for (const h of e.hows) a.hows.add(h);
      continue;
    }
    if (!regular(e.days)) continue; // not regular enough to judge
    judged++;
    const r = rhythm(e.days, today);
    if (seenPair.has(e.key)) continue; // it signed in since the period began
    if (!(r.silence > r.maxGap)) continue; // within its usual rhythm (a weekend, a holiday)
    quiet.push({ user: e.user, label: e.label, how: [...e.hows].join(", "), days: r.days.length, total: e.total, lastDay: r.lastDay, silence: r.silence, maxGap: r.maxGap, appLevel: false, people: 1, named: e.named, type: e.type, sub: e.sub });
  }
  for (const a of apps.values()) {
    if (!regular(a.days)) continue;
    judged++;
    const r = rhythm(a.days, today);
    if (seenApp.has(a.label)) continue; // somebody signed in with the app since the period began: it works
    if (!(r.silence > r.maxGap)) continue;
    const users = [...a.users];
    quiet.push({ user: users.length === 1 ? users[0] : "", label: a.label, how: [...a.hows].join(", "), days: r.days.length, total: a.total, lastDay: r.lastDay, silence: r.silence, maxGap: r.maxGap, appLevel: true, people: users.length, named: a.named, type: a.type, sub: a.sub });
  }
  quiet.sort((a, b) => b.silence - a.silence || a.label.localeCompare(b.label));
  return { quiet, judged };
}

/** Pure: the section's result. `names` is a Map of user Id (15) -> name. */
export function buildQuietResult(found, names, { from, tz, baselineCut = false, sinceCut = false, appsCut = false, judged = found.judged, viewer = null } = {}) {
  const quiet = found.quiet;
  const groups = quiet.map((q) => {
    const many = q.appLevel && q.people > 1;
    const who = many ? `${nf(q.people)} people` : names.get(String(q.user).slice(0, 15)) || (USER_ID.test(q.user) ? `a user whose name could not be read (${q.user})` : "a user that could not be identified");
    return {
      title: q.label,
      times: 1, first: q.lastDay, last: q.lastDay,
      whenText: `last signed in on ${dayText(q.lastDay)}`,
      lines: [
        many ? ["Used by", `${nf(q.people)} people before ${formatClock(from, tz)}; none of them has signed in with it since`] : ["Signs in as", who],
        ["How it signs in", q.how],
        ["Before", `signed in on ${nf(q.days)} of the ${BASELINE_DAYS} days before ${formatClock(from, tz)} (${countOf(q.total, ["sign-in", "sign-ins"])})`],
        ["Last sign-in", `${dayText(q.lastDay)} (day in UTC)`],
        ["Not signed in since", `${countOf(q.silence, ["day", "days"])} (its longest quiet spell before was ${countOf(q.maxGap, ["day", "days"])})`],
      ],
      who, q,
    };
  });
  const notes = viewer ? viewerNotes("quiet", viewer) : { notChecked: [], gaps: [] };
  const caps = [];
  if (baselineCut) caps.push(`Salesforce answers at most ${nf(MAX_AGGREGATE_ROWS)} rows to the summary of earlier program sign-ins and that limit was reached, so some integrations were not checked.`);
  if (sinceCut) caps.push(`The summary of sign-ins since the period began reached the limit of ${nf(MAX_AGGREGATE_ROWS)} rows for some users or apps, so those integrations were not judged.`);
  if (appsCut) caps.push("Salesforce did not answer the question about whether some apps signed in since the period began, so those integrations were not judged.");
  return {
    things: quiet.length,
    notChecked: notes.notChecked,
    gaps: notes.gaps,
    headline: !viewer || viewer.logins === "yes" ? (quiet.length
      ? `${countOf(quiet.length, ["integration that signed in regularly has", "integrations that signed in regularly have"])} not signed in since ${formatClock(from, tz)}. ${nf(judged)} regular ${judged === 1 ? "integration was" : "integrations were"} checked.`
      : judged
        ? `No regular integration has gone quiet. ${nf(judged)} regular ${judged === 1 ? "integration was" : "integrations were"} checked.`
        : `No integration has gone quiet: none signed in on at least ${MIN_DAYS} different days of the ${BASELINE_DAYS} days before this period, so none was regular enough to judge.`) : "Not checked.",
    groups,
    info: [
      "A server-to-server sign-in (JWT, client credentials, SAML bearer, username-password, SOAP and other API logins) is judged for each user and app. An app that people sign in to (refresh token, device) is judged as a whole: if anyone signed in with it since the period began it is working, so one person who stopped is not flagged.",
      "Flagged only if it has not signed in since the period began and has been quiet longer than its usual longest gap (an app that runs Monday to Friday is not flagged on a Monday morning). Days are counted in UTC.",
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
    `Weekly or monthly integrations (fewer than ${MIN_DAYS} sign-in days of the ${BASELINE_DAYS}) are not judged.`,
    "A program that keeps using a saved session may sign in rarely and still work: this page cannot tell.",
    "An integration that stopped only hours ago is not flagged yet: silence is counted in whole days. A blocked or suspended app usually shows under Failed sign-ins first.",
    "Only sign-ins that Login History records as a program's are looked at (not a person's browser or single sign-on).",
  ],
  needs: "the permission \"Manage Users\"",
  setupPath: "/lightning/setup/ConnectedAppsUsage/home",
  setupLabel: "Open Connected Apps OAuth Usage in Setup",
  csvHeader: ["App or way of signing in", "Signs in as", "How", "Days it signed in before", "Sign-ins before", "Last sign-in (UTC day)", "Days quiet", "Longest gap before (days)"],
  async read(api, bounds, ctx = {}) {
    const now = ctx.now ?? Date.now();
    const viewer = await viewerOf(ctx, api);
    // Without the permission only the viewer's own sign-ins may be visible: nothing is read, nothing is claimed.
    if (viewer.logins !== "yes") return buildQuietResult({ quiet: [], judged: 0 }, new Map(), { from: bounds.from, tz: bounds.tz, viewer });
    let base;
    try {
      base = await queryRows(api, baselineQuery(bounds.from), { cap: MAX_AGGREGATE_ROWS });
    } catch (e) {
      // A filter on LoginType refused: read without it and sort afterwards (a longer answer, so a cut is more likely).
      if (e?.status === 400 && /LoginType|INVALID_FIELD|filter/i.test(`${e?.errorCode || ""} ${e?.message || ""}`)) base = await queryRows(api, baselineQuery(bounds.from, false), { cap: MAX_AGGREGATE_ROWS });
      else throw e;
    }
    const baselineCut = base.rows.length >= MAX_AGGREGATE_ROWS; // a summary cannot be paged: 2,000 rows means "maybe more"
    // What could be quiet: regular program sign-ins in the baseline. Only they are asked about: the users of server-to-server
    // ones, the apps of the others (whoever signed in with them).
    const first = findQuiet(base.rows, [], bounds.from, now).quiet;
    const users = [...new Set(first.filter((q) => !q.appLevel).map((q) => q.user).filter((u) => USER_ID.test(u)))];
    const apps = first.filter((q) => q.appLevel);
    const since = [];
    let sinceCut = false;
    let appsCut = false;
    const cutUsers = new Set();
    const cutApps = new Set();
    const userParts = await inBatches(chunk(users, USERS_AT_A_TIME), 3, async (ids) => {
      const r = await queryRows(api, sinceQuery(bounds.from, ids), { cap: MAX_AGGREGATE_ROWS });
      return { ids, rows: r.rows, cut: r.rows.length >= MAX_AGGREGATE_ROWS };
    });
    for (const p of userParts) { since.push(...p.rows); if (p.cut) { sinceCut = true; for (const id of p.ids) cutUsers.add(id); } }
    if (apps.length) {
      try {
        const r = await queryRows(api, appSinceQuery(bounds.from, apps), { cap: MAX_AGGREGATE_ROWS });
        since.push(...r.rows);
        if (r.rows.length >= MAX_AGGREGATE_ROWS) { sinceCut = true; for (const a of apps) cutApps.add(a.label); }
      } catch (e) {
        if (e?.status === 401) throw e;
        appsCut = true; // not confirmed: not claimed
        for (const a of apps) cutApps.add(a.label);
      }
    }
    let found = findQuiet(base.rows, since, bounds.from, now);
    if (cutUsers.size || cutApps.size) found = { ...found, quiet: found.quiet.filter((q) => (q.appLevel ? !cutApps.has(q.label) : !cutUsers.has(q.user))) }; // not confirmed: not claimed
    const named = found.quiet.filter((q) => USER_ID.test(q.user));
    const names = named.length ? await userNames(api, named.map((q) => q.user)) : new Map();
    return buildQuietResult(found, names, { from: bounds.from, tz: bounds.tz, baselineCut, sinceCut, appsCut, judged: found.judged, viewer });
  },
};

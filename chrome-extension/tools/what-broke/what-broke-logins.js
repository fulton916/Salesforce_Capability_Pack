// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke: the Failed sign-ins section. Rows of Login History in the period whose Status is not "Success", for people
// and for programs, with the plain words of "Why can't this user log in?" (shared/login-words.js). Read-only SELECT.
//
// What the live check showed (developer org, 2026-12-10): LoginHistory.Status "can not be filtered in a query call", so every
// row of the period is read, newest first, up to MAX_ROWS, and the failed ones are picked out here. Because the rows are the
// NEWEST ones, a cut (more rows than MAX_ROWS) only loses OLD rows: a sign-in that came after a failure is always read, so
// "got in afterwards" stays true when the list was cut.
//
// The rule for what counts (chosen here, said on the page):
//  - an "actor" is who or what signs in, and a success only clears a failure of the SAME actor:
//      * a program = one user + one app: the same pair "what went quiet" uses (`pairOf` in what-broke-quiet.js: the app's own
//        name, else how it signed in). A vendor app that is refused is NOT cleared because another app signs in fine as the same
//        integration user. A refusal whose row has no app name (for example "Failed: Missing Consumer Key Parameter") is the pair
//        user + how it signed in, so only a later unnamed sign-in of the same kind clears it, never another app's success.
//      * Salesforce's own background sign-in (and the one-time login link) is a side of its own: it is never proof that a program
//        works, and a program's success never clears it.
//      * a person at the login page (browser, single sign-on, Experience site ...) is one actor per user: a later success of any of
//        those clears a failure of any of those. A person who fails through a CONNECTED APP (OAuth web server / user-agent) is user
//        + that app: only a later success through the same app clears it (a browser success does not: the app is still refused).
//    A person is never judged by a program's sign-in, nor the other way round.
//  - a person who failed and then signed in again afterwards (their newest sign-in of that actor is a success) is NOT counted as
//    failed: that is a mistyped password or the like. They are counted on their own line ("8 people failed and then got in").
//  - these DO count: a person who has not signed in since the failure, a lockout (even if they got in later), and a program
//    whose newest sign-in failed.
//  - a viewer who may not see everyone's sign-ins (no "Manage Users") gets the section marked "not checked" (what-broke-viewer.js),
//    and "No sign-in since this failure" is then not claimed: only "got in afterwards" can be said, because a success that
//    was seen is real.
import { userNames, queryRows } from "./what-broke-read.js";
import { pairOf } from "./what-broke-quiet.js";
import { viewerOf, viewerNotes } from "./what-broke-viewer.js";
import { statusInfo, howInfo, loginRole } from "../../shared/login-words.js";
import { cleanText, parseSfDate, groupBy, soqlDate, formatUtc, formatClock, countOf, distinctList, joinWords, nf } from "./what-broke-logic.js";

export const MAX_ROWS = 10000; // sign-in rows read (the newest in the period)
const SHOWN_IN_SUMMARY = 10;

export const loginQuery = (from) =>
  `SELECT UserId, LoginTime, LoginType, LoginSubType, Status, Application FROM LoginHistory WHERE LoginTime >= ${soqlDate(from)} ORDER BY LoginTime DESC LIMIT ${MAX_ROWS + 1}`;

const USER_ID = /^005[A-Za-z0-9]{12}([A-Za-z0-9]{3})?$/;

/** What Salesforce's status kind says in a few words for the line "What happened". */
function happened(status) {
  return status.words;
}

/** Pure: the section's result from the rows read and a Map of user Id (15) -> name. */
export function buildLoginResult(rows, names, { capped = false, tz, viewer = null } = {}) {
  const seesAll = !viewer || viewer.logins === "yes"; // false: "no sign-in since" cannot be claimed
  const all = rows.map((r) => {
    const status = statusInfo(r.Status);
    const how = howInfo({ type: r.LoginType, subType: r.LoginSubType, application: r.Application });
    const role = loginRole(status, how);
    const uid = String(r.UserId || "");
    const user = USER_ID.test(uid) ? uid.slice(0, 15) : "";
    const pair = pairOf(r); // the same identity "Integrations that went quiet" uses
    const viaApp = role === "person" && how.how.startsWith("Connected app");
    const actor = role === "program" ? `program|${pair.key}` : role === "background" ? `background|${pair.key}` : viaApp ? `person|app|${pair.key}` : `person|login|${user}`;
    return {
      user, status, how, role, side: role === "person" ? "person" : "program", actor, label: pair.label, viaApp,
      time: parseSfDate(r.LoginTime), app: cleanText(r.Application), asked: uid,
    };
  });
  const failures = all.filter((r) => !r.status.ok);
  const nameOf = (r) => (r.user ? names.get(r.user) || `a user whose name could not be read (${r.asked})` : "a user that could not be identified");

  // the newest success of each actor (rows are newest first, but nothing here depends on the order)
  const newestOk = new Map();
  for (const r of all) {
    if (!r.status.ok || !Number.isFinite(r.time)) continue;
    if (!(newestOk.get(r.actor) >= r.time)) newestOk.set(r.actor, r.time);
  }
  // one actor = a person at the login page, a person through one connected app, or a program (user + app); see the header
  const actors = groupBy(failures, (r) => r.actor).map((g) => {
    const mine = g.rows;
    const times = mine.map((r) => r.time).filter(Number.isFinite);
    const lastFail = times.length ? Math.max(...times) : null;
    const lastOk = newestOk.has(g.key) ? newestOk.get(g.key) : null;
    const gotIn = Number.isFinite(lastOk) && Number.isFinite(lastFail) && lastOk > lastFail;
    const locked = mine.some((r) => r.status.kind === "locked");
    const first = mine[0];
    const name = nameOf(first);
    const label = first.label;
    // how the line is called: a program by its app and who it signs in as, a person by their name (and the app they used)
    const title = first.side === "program" ? `${label}, a program signing in as ${name}` : first.viaApp ? `${name} (through the connected app ${label})` : name;
    const short = first.side === "program" ? `${label} as ${name}` : name;
    return { key: g.key, rows: mine, side: first.side, name, label, title, short, lastFail, lastOk, gotIn, locked, counted: !gotIn || locked };
  });
  const counted = actors.filter((a) => a.counted);
  const recovered = actors.filter((a) => !a.counted);
  const people = counted.filter((a) => a.side === "person");
  const programs = counted.filter((a) => a.side === "program");

  const groupsOf = (a) => groupBy(a.rows, (r) => `${r.status.own}\u0000${r.how.how}`).map((g) => {
    const t = g.rows.map((r) => r.time).filter(Number.isFinite);
    const first = g.rows[0];
    const lines = [
      ["Who", a.side === "program" ? "A program (an integration or app)" : "A person"],
      ["What happened", happened(first.status)],
      ["Salesforce says", first.status.own],
      ["How", first.how.how],
    ];
    const apps = distinctList(g.rows.map((r) => (r.app && r.app.toUpperCase() !== "N/A" ? r.app : "")));
    if (apps) lines.push(["App", apps]);
    lines.push(["Signed in afterwards", a.gotIn ? `Yes, at ${formatClock(a.lastOk, tz)}${a.locked ? " (but the account was locked)" : ""}` : seesAll ? "No sign-in since this failure in this period" : "None seen (you may not see every sign-in)"]);
    return { title: a.title, times: g.rows.length, first: t.length ? Math.min(...t) : null, last: t.length ? Math.max(...t) : null, lines, side: a.side, actor: a };
  });
  const groups = [];
  const order = [...programs.sort((x, y) => y.rows.length - x.rows.length), ...people.sort((x, y) => Number(y.locked) - Number(x.locked) || (y.lastFail ?? 0) - (x.lastFail ?? 0))];
  for (const a of order) groups.push(...groupsOf(a));

  if (recovered.length) {
    const rp = recovered.filter((a) => a.side === "person").length;
    const rg = recovered.filter((a) => a.side === "program").length;
    const parts = [rp ? countOf(rp, ["person", "people"]) : "", rg ? countOf(rg, ["program", "programs"]) : ""].filter(Boolean);
    const lines = recovered.slice(0, SHOWN_IN_SUMMARY).map((a) => [a.side === "program" ? `${a.short} (a program)` : a.title,
      `${countOf(a.rows.length, ["failed sign-in", "failed sign-ins"])} (${distinctList(a.rows.map((r) => r.status.own), 2)}), then signed in again at ${formatClock(a.lastOk, tz)}`]);
    if (recovered.length > SHOWN_IN_SUMMARY) lines.push(["And", `${nf(recovered.length - SHOWN_IN_SUMMARY)} more`]);
    const t = recovered.flatMap((a) => a.rows.map((r) => r.time)).filter(Number.isFinite);
    groups.push({
      title: `${joinWords(parts)} failed and then got in (not counted as failed)`,
      times: recovered.reduce((n, a) => n + a.rows.length, 0), first: t.length ? Math.min(...t) : null, last: t.length ? Math.max(...t) : null,
      whenText: "A failed sign-in followed by a successful one is usually a mistyped password. It is listed here so it is not lost, but it is not counted as something that failed.",
      lines, recovered: true,
    });
  }

  const things = counted.length;
  const rowsRead = all.length;
  const failedRows = failures.length;
  const recoveredWho = joinWords([recovered.filter((a) => a.side === "person").length ? countOf(recovered.filter((a) => a.side === "person").length, ["person", "people"]) : "", recovered.filter((a) => a.side === "program").length ? countOf(recovered.filter((a) => a.side === "program").length, ["program", "programs"]) : ""].filter(Boolean));
  const recoveredWords = recovered.length ? `${recoveredWho} failed and then got in (not counted as failed).` : "";
  const stuck = people.filter((a) => !a.gotIn);
  const lockedIn = people.filter((a) => a.gotIn);
  const parts = [
    stuck.length ? `${countOf(stuck.length, ["person", "people"])} ${seesAll ? "could not get in" : "failed and no later sign-in was seen"}` : "",
    lockedIn.length ? `${countOf(lockedIn.length, ["person", "people"])} ${lockedIn.length === 1 ? "was" : "were"} locked out (and got in later)` : "",
    programs.length ? `${countOf(programs.length, ["program", "programs"])} refused (${distinctList(programs.map((a) => a.short), 3)})` : "",
  ].filter(Boolean);
  const notes = viewer ? viewerNotes("logins", viewer) : { notChecked: [], gaps: [] };
  const caps = capped ? [`Only the newest ${nf(MAX_ROWS)} sign-ins in this period were read. Older failed sign-ins are missing, so the counts are at least these. Whether someone signed in afterwards is still right, because later sign-ins are always among the newest.`] : [];
  return {
    things,
    coverage: capped ? `the newest ${nf(MAX_ROWS)} sign-ins of this period` : "",
    headline: things
      ? `${joinWords(parts)}. ${nf(failedRows)} of ${countOf(rowsRead, ["sign-in", "sign-ins"])} failed.${recoveredWords ? ` ${recoveredWords}` : ""}`
      : !rowsRead ? "No sign-ins were recorded in this period."
        : `No sign-in problem found: ${nf(failedRows)} of ${countOf(rowsRead, ["sign-in", "sign-ins"])} failed${recovered.length ? `, and ${recoveredWho} failed and then got in` : ""}.`,
    groups,
    info: [
      "A person who failed and then signed in again is not counted. A lockout, a person who has not signed in since, and a program whose newest sign-in failed are counted.",
      "A program is one user and one app: another app signing in fine as the same user does not clear a refused one. A person's browser or single sign-on success clears a failure at the login page, not one through a connected app.",
      "\"Salesforce says\" is Salesforce's own text; the plain words next to it are only what that text supports.",
    ],
    caps,
    notChecked: notes.notChecked,
    gaps: notes.gaps,
    caveats: [],
    people: people.length, programs: programs.length, recovered: recovered.length, rowsRead, failedRows,
    csvRows: actors.flatMap((a) => groupsOf(a).map((g) => [a.name, a.side === "program" ? "Program" : "Person", g.lines[1][1], g.lines[2][1], g.lines[3][1], distinctList(a.rows.map((r) => (r.app && r.app.toUpperCase() !== "N/A" ? r.app : ""))), g.times, formatUtc(g.first), formatUtc(g.last), a.gotIn ? formatUtc(a.lastOk) : "", a.counted ? "Yes" : "No: signed in again"])),
  };
}

export const loginsSection = {
  id: "logins",
  title: "Failed sign-ins",
  short: "failed sign-ins",
  what: "sign-in history",
  noun: ["person or program that could not sign in", "people or programs that could not sign in"],
  checked: "We checked Login History for sign-ins in this period that Salesforce refused, for people and for programs.",
  cannotSee: [
    "A failed sign-in with a username that does not exist never gets a row in Login History, so it is not here.",
    "Single sign-on failures that never reach Salesforce (the identity provider refused first) are not here.",
    "A program's refusal that names no app (for example a missing app key) is cleared only by a later sign-in of the same kind with no app name, never by another app's success.",
  ],
  needs: "the permission \"Manage Users\"",
  setupPath: "/lightning/setup/OrgLoginHistory/home",
  setupLabel: "Open Login History in Setup",
  csvHeader: ["Who", "Person or program", "What happened", "Salesforce says", "How", "App", "Times", "First (UTC)", "Last (UTC)", "Signed in again at (UTC)", "Counted as failed"],
  async read(api, bounds, ctx) {
    const viewer = await viewerOf(ctx, api);
    const { rows, capped } = await queryRows(api, loginQuery(bounds.from), { cap: MAX_ROWS });
    const failedIds = rows.filter((r) => !statusInfo(r.Status).ok).map((r) => r.UserId);
    const names = failedIds.length ? await userNames(api, failedIds) : new Map();
    return buildLoginResult(rows, names, { capped, tz: bounds.tz, viewer });
  },
};

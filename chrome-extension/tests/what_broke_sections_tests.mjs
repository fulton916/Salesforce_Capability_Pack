// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the second half of "What broke since yesterday?" (GitHub issue 124): failed sign-ins, approvals waiting on
// inactive people, limits nearly used up and integrations that went quiet; the two kinds of finding ("failed in the period" and
// "needs attention now") in the top sentence; stopped loads and jobs. Called from run_tests.mjs with its shared `test` function.
// All data is made up (example.com, invented people and apps).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SalesforceError } from "../shared/sfconn.js";
import { statusInfo, howInfo, loginRole, PROGRAM_LOGIN_TYPES } from "../shared/login-words.js";
import {
  topSentence, sectionHeadline, sectionTone, toneLabel, groupWhen, kindOf, tally, summaryText, sectionCsv, csvFileName, sectionNotes, plainProblem,
  TONE_LABEL_ATTENTION, periodBounds, isPartial,
} from "../tools/what-broke/what-broke-logic.js";
import { runSections } from "../tools/what-broke/what-broke-read.js";
import { SECTIONS } from "../tools/what-broke/what-broke-sections.js";
import { loginsSection, buildLoginResult, loginQuery, MAX_ROWS } from "../tools/what-broke/what-broke-logins.js";
import { approvalsSection, buildApprovalResult, inactiveQuery, frozenQuery, MAX_ITEMS } from "../tools/what-broke/what-broke-approvals.js";
import { limitsSection, buildLimitsResult, plainLimitName, limitsPath, FLAG_AT } from "../tools/what-broke/what-broke-limits.js";
import { readViewer } from "../tools/what-broke/what-broke-viewer.js";
import { quietSection, findQuiet, buildQuietResult, baselineQuery, sinceQuery, appSinceQuery, pairOf, MIN_DAYS, MAX_AGGREGATE_ROWS } from "../tools/what-broke/what-broke-quiet.js";
import { buildLoadResult, loadStopped } from "../tools/what-broke/what-broke-loads.js";
import { buildJobResult, abortedQuery, jobsSection } from "../tools/what-broke/what-broke-jobs.js";
import { demoApi } from "../tools/what-broke/what-broke-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(path.join(here, "..", p), "utf-8");

const MIN = 60000;
const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 9, 15, 30, 0); // Wednesday 2026-12-09 15:30 UTC
const FROM = Date.UTC(2026, 11, 8, 0, 0); // since yesterday 12:00 AM
const BOUNDS = { from: FROM, tz: "UTC", phrase: "since yesterday, 12:00 AM" };
const iso = (ms) => new Date(ms).toISOString().replace("Z", "+0000");
const U = (n) => `005${String(n).padStart(12, "0")}`;
const NAMES = new Map([[U(1).slice(0, 15), "Riley Quinn"], [U(2).slice(0, 15), "Sam Okafor"], [U(3).slice(0, 15), "Jordan Lee"], [U(4).slice(0, 15), "Casey Brandt"]]);
const row = (minsAgo, user, type, sub, status, app = "N/A") => ({ UserId: U(user), LoginTime: iso(NOW - minsAgo * MIN), LoginType: type, LoginSubType: sub, Status: status, Application: app });
const browser = (minsAgo, user, status) => row(minsAgo, user, "Application", null, status, "Browser");
const soap = (minsAgo, user, status) => row(minsAgo, user, "Other Apex API", "SOAP API", status);

/** What the page reads about the viewer's permissions (current user, then PermissionSetAssignment): by default a person who has
 * every permission; `viewer` changes it. `monitor: true` makes the org have "Monitor Login History". */
function viewerRoutes({ manageUsers = true, monitor = null, viewAll = true, rows = null, who = "me" } = {}) {
  const set = (mu, va, mon) => ({ PermissionSet: { PermissionsManageUsers: mu, PermissionsViewAllData: va, PermissionsModifyAllData: false, ...(monitor === null ? {} : { PermissionsMonitorLoginHistory: mon }) } });
  return [
    [(p) => /chatter\/users\/me$/.test(p), who === "me" ? { id: U(77) } : err(403, "INSUFFICIENT_ACCESS")],
    [(p) => /userinfo$/.test(p), err(403, "FORBIDDEN")],
    [(p, q) => /FROM PermissionSetAssignment/.test(q), rows || rec([set(false, false, false), set(manageUsers, viewAll, monitor === true)])],
    [(p, q) => /FROM PermissionSet\b/.test(q), monitor === null ? err(400, "INVALID_FIELD") : rec([{}])],
  ];
}

function fakeApi(routes, { viewer = {} } = {}) {
  const all = [...(viewer === false ? [] : viewerRoutes(viewer)), ...routes];
  const api = {
    apiVersion: "67.0", urls: [],
    query(soql) { return api.get(`/services/data/v67.0/query/?q=${encodeURIComponent(soql)}`); }, // like SfApi.query
    async get(p) {
      api.urls.push(p);
      const url = new URL(p, "https://x.invalid");
      const q = url.searchParams.get("q") || "";
      for (const [match, answer] of all) {
        if (match(url.pathname, q)) {
          const out = typeof answer === "function" ? answer(url, q) : answer;
          if (out instanceof Error) throw out;
          return out;
        }
      }
      throw new SalesforceError(`no route ${p}`, { status: 404 });
    },
  };
  return api;
}
const rec = (records) => ({ totalSize: records.length, done: true, records });
const err = (status, errorCode) => new SalesforceError("x", { status, errorCode });

const okState = (things, extra = {}) => ({ status: "ok", result: { things, headline: "h", groups: [], info: [], caps: [], notChecked: [], csvRows: [], ...extra } });
const bad = { status: "unreadable", problem: { message: "no", raw: "" } };
const lost = { status: "login", problem: { message: "gone", raw: "", login: true } };
const ID = Object.fromEntries(SECTIONS.map((s, i) => [s.id, i]));
/** Every registered section's state, from a few overrides: `{ flows: okState(2), approvals: okState(1, {phrase}) }`; the rest nothing found. */
const states = (over = {}) => new Map(SECTIONS.map((s) => [s.id, over[s.id] || okState(0)]));
const FAILS = /\bnothing failed|\bno [a-z ]+ (failed|ended in an error)\b/i;

export async function run(test) {
  // ---------- the shared words ----------

  await test("login words: the five new texts get plain words that say only what the text says; Salesforce's own text is kept", () => {
    const n = statusInfo("Failed: Not approved");
    assert.equal(n.kind, "notApproved");
    assert.match(n.words, /connected app is not approved for this user/);
    assert.equal(n.own, "Failed: Not approved");
    assert.equal(statusInfo("No community access").kind, "noCommunity");
    assert.equal(statusInfo("Lightning Login required").kind, "lightningLogin");
    const sso = statusInfo("Failed: InResponseTo Invalid");
    assert.equal(sso.kind, "sso");
    assert.match(sso.words, /did not match the request \(often an old or bookmarked login page\)/);
    const key = statusInfo("Failed: Missing Consumer Key Parameter");
    assert.equal(key.kind, "missingKey");
    assert.equal(key.program, true);
    assert.match(key.words, /without its app key/);
    for (const t of ["Failed: Not approved", "No community access", "Lightning Login required", "Failed: InResponseTo Invalid", "Failed: Missing Consumer Key Parameter"]) assert.equal(statusInfo(t).ok, false, t);
    // an unknown text is still shown as it is
    assert.equal(statusInfo("Failed: Something New").kind, "other");
  });

  await test("login words: one place for both tools; login-check imports them and no tool imports from another tool", () => {
    const shared = read("shared/login-words.js");
    assert.ok(shared.includes("export function statusInfo") && shared.includes("export function howInfo") && shared.includes("export function loginRole"));
    const check = read("tools/login-check/login-check-logic.js");
    assert.ok(/import \{[^}]*statusInfo[^}]*\} from "\.\.\/\.\.\/shared\/login-words\.js"/.test(check));
    assert.ok(!/export function (statusInfo|howInfo)/.test(check), "moved, not copied");
    for (const f of readdirSync(path.join(here, "..", "tools", "what-broke")).filter((x) => x.endsWith(".js"))) {
      const code = read(`tools/what-broke/${f}`).replace(/\/\/.*$/gm, "");
      assert.ok(!/from\s+["']\.\.\/(?!\.\.\/shared\/)[a-z-]+\//.test(code), `${f} imports from another tool`);
    }
    assert.ok(shared.startsWith("// Copyright (c) 2026 Sean R Fulton"));
    assert.equal(loginRole(statusInfo("Failed: API security token required"), howInfo({ type: "Application" })), "program", "a refusal only a program meets stays a program's");
    assert.ok(PROGRAM_LOGIN_TYPES.includes("other apex api") && PROGRAM_LOGIN_TYPES.includes("remote access 2.0"));
  });

  // ---------- failed sign-ins ----------

  await test("sign-ins: one wrong password followed by a sign-in is NOT counted; it is counted on its own line", () => {
    const rows = [browser(10, 1, "Success"), browser(12, 1, "Invalid Password"), browser(300, 2, "Success")];
    const r = buildLoginResult(rows, NAMES, { tz: "UTC" });
    assert.equal(r.things, 0);
    assert.equal(r.recovered, 1);
    assert.match(r.headline, /^No sign-in problem found: 1 of 3 sign-ins failed, and 1 person failed and then got in\.$/);
    assert.equal(r.groups.length, 1);
    assert.match(r.groups[0].title, /^1 person failed and then got in \(not counted as failed\)$/);
    assert.equal(r.groups[0].lines[0][0], "Riley Quinn");
    // the sentence at the top is calm
    const st = states({ logins: { status: "ok", result: r } });
    assert.equal(topSentence(SECTIONS, st, BOUNDS), "Nothing failed since yesterday, 12:00 AM and nothing needs attention now. We checked flows, background jobs, data loads, deployments, failed sign-ins, approvals, limits and integrations that went quiet.");
    assert.equal(sectionTone(st.get("logins")), "clean");
  });

  await test("sign-ins: a person who has not signed in since, a lockout and a program whose newest sign-in failed ARE counted", () => {
    const rows = [
      browser(60, 1, "Invalid Password"), // Riley: failed, nothing after: counted
      browser(500, 2, "Password Lockout"), browser(400, 2, "Success"), // Sam: locked out, got in later: counted (lockout)
      soap(30, 4, "Failed: API security token required"), soap(100, 4, "Success"), // Casey, a program: newest failed: counted
      soap(50, 3, "Failed: SOAP Login Disabled"), soap(20, 3, "Success"), // Jordan, a program: failed then signed in: not counted
    ];
    const r = buildLoginResult(rows, NAMES, { tz: "UTC" });
    assert.equal(r.people, 2);
    assert.equal(r.programs, 1);
    assert.equal(r.things, 3);
    assert.equal(r.recovered, 1);
    const titles = r.groups.map((g) => g.title);
    assert.equal(titles[0], "Integration or API (SOAP API), a program signing in as Casey Brandt", "a program that fails comes first, named by its app and the user it signs in as");
    assert.ok(titles.includes("Riley Quinn") && titles.includes("Sam Okafor"));
    assert.match(r.headline, /^1 person could not get in, 1 person was locked out \(and got in later\) and 1 program refused \(Integration or API \(SOAP API\) as Casey Brandt\)\./);
    assert.match(r.headline, /1 program failed and then got in \(not counted as failed\)\.$/);
    const sam = r.groups.find((g) => g.title === "Sam Okafor");
    assert.match(sam.lines.find((l) => l[0] === "Signed in afterwards")[1], /^Yes, at .* \(but the account was locked\)$/);
    assert.equal(sam.lines.find((l) => l[0] === "Salesforce says")[1], "Password Lockout", "Salesforce's own words are always shown");
  });

  await test("sign-ins: a person is never judged by a program's sign-in, nor a program by a person's", () => {
    // Riley failed at the browser; the same user's program signs in fine afterwards: Riley still has not got in
    const a = buildLoginResult([browser(60, 1, "Invalid Password"), soap(10, 1, "Success")], NAMES, { tz: "UTC" });
    assert.equal(a.things, 1);
    assert.equal(a.people, 1);
    // a program failed; the same user signs in at the browser afterwards: the program's newest sign-in is still a failure
    const b = buildLoginResult([soap(60, 1, "Failed: SOAP Login Disabled"), browser(10, 1, "Success")], NAMES, { tz: "UTC" });
    assert.equal(b.programs, 1);
    assert.equal(b.things, 1);
  });

  await test("sign-ins: groups are by person, plain reason and how; the times and Salesforce's own text are there; an unreadable user is said", () => {
    const rows = [
      ...[5, 15, 25].map((m) => soap(m, 4, "Failed: API security token required")),
      row(40, 4, "Remote Access 2.0", "OAuth Client Credentials", "Failed: Missing Consumer Key Parameter"),
      row(70, 2, "Remote Access 2.0", "OAuth Web Server", "Failed: Not approved", "Demo Reports App"),
      row(90, 99, "SAML Idp Initiated SSO", null, "Failed: InResponseTo Invalid"),
      row(95, 2, "Chatter Communities External User", null, "No community access"),
    ];
    const r = buildLoginResult(rows, NAMES, { tz: "UTC" });
    const g = r.groups.find((x) => /^Integration or API \(SOAP API\), a program signing in as Casey Brandt$/.test(x.title) && x.times === 3);
    assert.ok(g, "three refusals of one reason by one program are one line");
    assert.ok(Number.isFinite(g.first) && Number.isFinite(g.last) && g.last > g.first);
    assert.ok(r.groups.some((x) => x.lines.some((l) => l[1] === "Failed: Missing Consumer Key Parameter")), "a different reason is a different line");
    assert.ok(r.groups.some((x) => x.title === "Sam Okafor (through the connected app Demo Reports App)" && x.lines.some((l) => l[0] === "App" && l[1] === "Demo Reports App")));
    assert.ok(r.groups.some((x) => /^a user whose name could not be read \(005000000000099\)$/.test(x.title)), "UserId that cannot be read");
    assert.deepEqual(sectionCsv(loginsSection, { status: "ok", result: r })[0], loginsSection.csvHeader);
    for (const csv of r.csvRows) assert.equal(csv.length, loginsSection.csvHeader.length);
  });

  await test("sign-ins: a cut list says it was cut; 'got in later' stays true because the rows are the newest ones", async () => {
    assert.match(loginQuery(FROM), /^SELECT UserId, LoginTime, LoginType, LoginSubType, Status, Application FROM LoginHistory WHERE LoginTime >= 2026-12-08T00:00:00Z ORDER BY LoginTime DESC LIMIT 10001$/);
    // 10,001 rows come back newest first: the 10,000 newest are kept. The oldest of them holds a failure whose success is NEWER, so it is in.
    const many = Array.from({ length: MAX_ROWS + 1 }, (_, i) => browser(i + 1, 2, "Success"));
    many[MAX_ROWS - 1] = browser(MAX_ROWS, 1, "Invalid Password"); // Riley failed 10,000 minutes ago ...
    many[3] = browser(4, 1, "Success"); // ... and got in 4 minutes ago
    const api = fakeApi([[(p) => /\/query\/?$/.test(p), (url, q) => (/FROM LoginHistory/.test(q) ? rec(many) : rec([{ Id: U(1), Name: "Riley Quinn" }]))]]);
    const r = await loginsSection.read(api, { ...BOUNDS, from: NOW - 30 * DAY });
    assert.equal(r.things, 0, "got in later is still true");
    assert.equal(r.recovered, 1);
    assert.equal(r.caps.length, 1);
    assert.match(r.caps[0], /^Only the newest 10,000 sign-ins in this period were read\. Older failed sign-ins are missing/);
    assert.match(r.coverage, /^the newest 10,000 sign-ins/);
    // a cut list with nothing found is never "nothing failed"
    const st = states({ logins: { status: "ok", result: r } });
    assert.ok(!FAILS.test(topSentence(SECTIONS, st, BOUNDS)));
    assert.equal(sectionTone(st.get("logins")), "partial");
    assert.match(sectionHeadline(loginsSection, st.get("logins")), /^No failure found in the newest 10,000 sign-ins of this period\.$/);
    // and the unlisted older failures are never claimed away
    assert.ok(sectionNotes(st.get("logins")).some((n) => /^Cut short: /.test(n)));
    assert.match(csvFileName(loginsSection, st.get("logins"), "x"), /-not-complete\.csv$/);
  });

  await test("sign-ins: no failure at all, and the permission case", async () => {
    const r = buildLoginResult([browser(5, 1, "Success")], NAMES, { tz: "UTC" });
    assert.equal(r.things, 0);
    assert.equal(r.headline, "No sign-in problem found: 0 of 1 sign-in failed.");
    const denied = fakeApi([[() => true, err(403, "INSUFFICIENT_ACCESS")]]);
    await assert.rejects(() => loginsSection.read(denied, BOUNDS), (e) => e.status === 403);
    const p = plainProblem(err(403, "INSUFFICIENT_ACCESS"), { what: loginsSection.what, needs: loginsSection.needs });
    assert.equal(p.message, "Salesforce did not let you read sign-in history. You need the permission \"Manage Users\". Ask your Salesforce administrator.");
    assert.ok(loginsSection.cannotSee.some((t) => /username that does not exist never gets a row/.test(t)));
    assert.ok(loginsSection.cannotSee.some((t) => /Single sign-on failures that never reach Salesforce/.test(t)));
  });

  // ---------- approvals ----------

  const wi = (i, actorId, actor, over = {}) => ({
    Id: `04i${String(i).padStart(12, "0")}`, ProcessInstanceId: `04g${String(i).padStart(12, "0")}`, ActorId: actorId, Actor: { Name: actor }, CreatedDate: iso(NOW - i * DAY),
    ProcessInstance: { TargetObjectId: `006${String(i).padStart(12, "0")}`, TargetObject: { Name: "Contoso renewal", Type: "Opportunity" }, ProcessDefinition: { Name: "Discount over 20%" }, SubmittedBy: { Name: "Riley Quinn" } }, ...over,
  });

  await test("approvals: the queries, the record, the approval, the person, since when and who submitted", () => {
    assert.match(inactiveQuery(), /FROM ProcessInstanceWorkitem WHERE ActorId IN \(SELECT Id FROM User WHERE IsActive = false\) ORDER BY CreatedDate ASC LIMIT 501$/);
    assert.match(frozenQuery(), /ActorId IN \(SELECT UserId FROM UserLogin WHERE IsFrozen = true\)/);
    const r = buildApprovalResult([wi(9, U(2), "Sam Okafor")], [], { tz: "UTC" });
    assert.equal(r.things, 1);
    const g = r.groups[0];
    assert.equal(g.title, "Contoso renewal (Opportunity)");
    assert.deepEqual(g.lines.map((l) => l[0]), ["Approval", "Waiting on", "Waiting since", "Submitted by"]);
    assert.equal(g.lines[1][1], "Sam Okafor (inactive)");
    assert.equal(g.lines[3][1], "Riley Quinn");
    assert.match(g.whenText, /^waiting since 2026-11-30/);
    assert.equal(r.phrase, "1 approval waiting on an inactive person");
    assert.equal(kindOf(approvalsSection), "attention");
  });

  await test("approvals: one approval with two inactive approvers is one thing; a frozen person is their own reason; both reads of one step are one step", () => {
    const a = wi(1, U(2), "Sam Okafor");
    const b = { ...wi(1, U(3), "Jordan Lee"), Id: "04i000000000999" };
    const f = wi(2, U(4), "Casey Brandt");
    const both = wi(3, U(1), "Riley Quinn");
    const r = buildApprovalResult([a, b, both], [f, both], { tz: "UTC" });
    assert.equal(r.things, 3);
    assert.match(r.groups.find((g) => g.steps.length === 2).lines[1][1], /Sam Okafor \(inactive\), Jordan Lee \(inactive\)/);
    assert.ok(r.groups.some((g) => /Casey Brandt \(frozen\)/.test(g.lines[1][1])));
    assert.ok(r.groups.some((g) => /Riley Quinn \(inactive and frozen\)/.test(g.lines[1][1])));
    assert.match(r.phrase, /^3 approvals waiting on inactive or frozen people$/);
  });

  await test("approvals: no rows is only 'none' when the frozen read worked; otherwise it is partly checked and says so", async () => {
    const none = buildApprovalResult([], [], {});
    assert.equal(none.headline, "No approval is waiting on an inactive or frozen person.");
    const unknown = buildApprovalResult([], null, { frozenFailed: true });
    assert.deepEqual(unknown.notChecked, ["approvals waiting on frozen people"]);
    assert.ok(isPartial({ status: "ok", result: unknown }));
    assert.equal(sectionHeadline(approvalsSection, { status: "ok", result: unknown }), "Nothing found that needs attention, but approvals waiting on frozen people could not be checked.");
    const api = fakeApi([[(p, q) => /FROM ProcessInstanceWorkitem/.test(q) && /IsFrozen/.test(q), err(403, "INSUFFICIENT_ACCESS")], [(p, q) => /FROM ProcessInstanceWorkitem/.test(q), rec([])]]);
    const r = await approvalsSection.read(api, BOUNDS);
    assert.deepEqual(r.notChecked, ["approvals waiting on frozen people"]);
    const lostApi = fakeApi([[(p, q) => /IsFrozen/.test(q), new SalesforceError("expired", { status: 401 })], [() => true, rec([])]]);
    await assert.rejects(() => approvalsSection.read(lostApi, BOUNDS), (e) => e.status === 401);
  });

  await test("approvals: the oldest 500 are read; a cut says so; queues are said under what this cannot see", () => {
    const many = Array.from({ length: MAX_ITEMS }, (_, i) => wi(i + 1, U(2), "Sam Okafor"));
    const r = buildApprovalResult(many, [], { capped: true });
    assert.equal(r.things, 500);
    assert.match(r.caps[0], /^Only the oldest 500 approval steps waiting on inactive people were read\./);
    assert.ok(approvalsSection.cannotSee.some((t) => /queue or a group are not checked/.test(t)));
    assert.ok(/View All Data/.test(approvalsSection.needs), "the permission is read by the page now (see the viewer tests), so it is not a standing sentence");
    assert.match(approvalsSection.checked, /waiting right now.*does not depend on the period/);
  });

  // ---------- limits ----------

  const lim = (max, remaining) => ({ Max: max, Remaining: remaining });

  await test("limits: 80% is flagged, 79% is not, 100% is 'used up', and the percentage never rounds up past what is true", () => {
    assert.equal(FLAG_AT, 0.8);
    const r = buildLimitsResult({ DailyApiRequests: lim(1000, 200), SingleEmail: lim(1000, 210), MassEmail: lim(10, 0), DataStorageMB: lim(5000, 14), FileStorageMB: lim(1000, 1000) });
    const by = (raw) => r.groups.find((g) => g.limit.raw === raw);
    assert.ok(by("DailyApiRequests"), "exactly 80% used is flagged");
    assert.equal(by("SingleEmail"), undefined, "79% is not");
    assert.match(by("MassEmail").lines[0][1], /^Used up: 10 of 10$/);
    assert.match(by("DataStorageMB").lines[0][1], /^99%: 4,986 of 5,000 MB$/, "99.7% shows as 99%, never 100%");
    assert.equal(r.things, 3);
    assert.equal(by("FileStorageMB"), undefined);
    assert.equal(r.groups[0].limit.raw, "MassEmail", "the fullest first");
  });

  await test("limits: a Remaining below 0 is over the limit, a Remaining above Max counts as nothing used, Max 0 is skipped", () => {
    const r = buildLimitsResult({ FileStorageMB: lim(100, -20), SingleEmail: lim(15, 40), PrivateConnectOutboundCalloutHourlyLimitMB: lim(0, 0), DailyApiRequests: lim(15000, 15000) });
    const over = r.groups.find((g) => g.limit.raw === "FileStorageMB");
    assert.match(over.lines[0][1], /^Over the limit: 120 of 100 MB$/);
    assert.equal(over.lines[1][1], "0 MB, 20 MB over the limit", "Left is 0 and says by how much; the file has 0 in Left and the overrun in State");
    assert.equal(r.csvRows.find((x) => x[1] === "FileStorageMB")[3], 0);
    assert.equal(r.csvRows.find((x) => x[1] === "FileStorageMB")[7], "Over the limit by 20 MB");
    assert.equal(r.groups.length, 1, "more left than the maximum is not a problem and not a negative use");
    assert.equal(r.csvRows.length, 3, "a Max of 0 is not in the file");
    assert.ok(!r.csvRows.some((x) => x[1] === "PrivateConnectOutboundCalloutHourlyLimitMB"));
    assert.equal(r.csvRows.find((x) => x[1] === "SingleEmail")[4], "0%");
  });

  await test("limits: plain names for the known ones, split words for the others, the raw name as detail, storage in MB, the window said", () => {
    assert.equal(plainLimitName("DailyApiRequests"), "Daily API requests");
    assert.equal(plainLimitName("DataStorageMB"), "Data storage");
    assert.equal(plainLimitName("ScheduledFlowRunLimit"), "Scheduled flow runs");
    assert.equal(plainLimitName("DailyApexCursorLimit"), "Daily apex cursor limit");
    assert.equal(plainLimitName("ExternalServicesObjectProperties"), "External services object properties");
    assert.equal(plainLimitName("AnalyticsExternalDataSizeMB"), "Analytics external data size (MB)");
    assert.equal(plainLimitName("HourlyODataCallout"), "OData callouts per hour");
    const r = buildLimitsResult({ DailyApexCursorLimit: lim(10000, 100), DataStorageMB: lim(5120, 716) });
    const g = r.groups.find((x) => x.limit.raw === "DailyApexCursorLimit");
    assert.equal(g.title, "Daily apex cursor limit");
    assert.equal(g.lines.find((l) => l[0] === "Salesforce's name for it")[1], "DailyApexCursorLimit");
    assert.match(g.lines.find((l) => l[0] === "Counts over")[1], /^The last 24 hours \(not the calendar day\)$/);
    const s = r.groups.find((x) => x.limit.raw === "DataStorageMB");
    assert.match(s.lines[0][1], /^86%: 4,404 of 5,120 MB$/);
    assert.equal(s.lines.find((l) => l[0] === "Counts over"), undefined, "storage is not a daily count");
    assert.ok(r.info.some((t) => /Daily limits count the last 24 hours, not the calendar day/.test(t)));
    assert.equal(r.phrase, "the daily apex cursor limit is 99% used and the data storage limit is 86% used");
  });

  await test("limits: limits that count what runs at one moment are left out with a note; no limit usable is a failed read, not 'none'", () => {
    const r = buildLimitsResult({ ConcurrentSyncReportRuns: lim(20, 0), StreamingApiConcurrentClients: lim(20, 0), DailyApiRequests: lim(100, 100) });
    assert.equal(r.things, 0);
    assert.equal(r.groups.length, 0);
    assert.match(r.caveats[0], /^2 limits count what is running at one moment .* are not judged/);
    assert.equal(r.headline, "No limit is 80% used. 1 limit was checked.");
    assert.throws(() => buildLimitsResult({}), /held no limits/);
    assert.throws(() => buildLimitsResult([]));
    assert.throws(() => buildLimitsResult(null));
    assert.throws(() => buildLimitsResult({ done: true, records: [] }));
    assert.ok(limitsSection.cannotSee.some((t) => /concurrent/.test(t)));
  });

  await test("limits: the address is fixed, it is one GET, and a refusal names the permission", async () => {
    assert.equal(limitsPath("67.0"), "/services/data/v67.0/limits");
    const api = fakeApi([[(p) => p.endsWith("/limits"), { DailyApiRequests: lim(15000, 14000), DataStorageMB: lim(5120, 900) }]]);
    const r = await limitsSection.read(api, BOUNDS);
    assert.deepEqual(api.urls, ["/services/data/v67.0/limits"]);
    assert.equal(r.things, 1);
    const p = plainProblem(err(403, "INSUFFICIENT_ACCESS"), { what: limitsSection.what, needs: limitsSection.needs });
    assert.equal(p.message, "Salesforce did not let you read the org's limits. You need the permission \"View Setup and Configuration\". Ask your Salesforce administrator.");
  });

  await test("limits: the top sentence never calls a limit a failure; one, two and many limits read well", () => {
    const one = buildLimitsResult({ DataStorageMB: lim(5120, 716) });
    assert.equal(one.phrase, "the data storage limit is 86% used");
    const three = buildLimitsResult({ DataStorageMB: lim(100, 5), DailyApiRequests: lim(100, 0), SingleEmail: lim(100, 10) });
    assert.match(three.phrase, /^3 limits at 80% or more \(the fullest: the daily API requests limit is used up\)$/);
    const top = topSentence(SECTIONS, states({ limits: { status: "ok", result: one } }), BOUNDS);
    assert.equal(top, "Nothing failed since yesterday, 12:00 AM. 1 thing needs attention now: the data storage limit is 86% used.");
    assert.ok(!/failed since yesterday, 12:00 AM: .*limit/.test(top));
    assert.equal(toneLabel(limitsSection, "failed"), "Needs attention");
    assert.equal(toneLabel(limitsSection, "clean"), "Nothing needs attention");
    assert.equal(toneLabel(SECTIONS[0], "failed"), "Failed");
  });

  // ---------- integrations that went quiet ----------

  const base = (user, app, daysAgoList, { type = "Remote Access 2.0", sub = "OAuth JWT Bearer", status = "Success", n = 10, from = FROM } = {}) =>
    daysAgoList.map((d) => ({ UserId: U(user), Application: app, LoginType: type, LoginSubType: sub, Status: status, d: new Date(from - d * DAY).toISOString().slice(0, 10), n }));
  const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

  await test("quiet: the queries are summaries (GROUP BY with DAY_ONLY), 14 days before the start, program types first", () => {
    const q = baselineQuery(FROM);
    assert.match(q, /^SELECT UserId, Application, LoginType, LoginSubType, Status, DAY_ONLY\(LoginTime\) d, COUNT\(Id\) n FROM LoginHistory WHERE LoginTime >= 2026-11-24T00:00:00Z AND LoginTime < 2026-12-08T00:00:00Z AND LoginType IN \('/);
    assert.match(q, /GROUP BY UserId, Application, LoginType, LoginSubType, Status, DAY_ONLY\(LoginTime\)$/);
    assert.ok(!/IN \(.*\) AND LoginType/.test(baselineQuery(FROM, false)) && !/LoginType IN/.test(baselineQuery(FROM, false)));
    assert.equal(sinceQuery(FROM, [U(1), U(2)]), `SELECT UserId, Application, LoginType, LoginSubType, Status, MAX(LoginTime) m FROM LoginHistory WHERE LoginTime >= 2026-12-08T00:00:00Z AND UserId IN ('${U(1)}', '${U(2)}') GROUP BY UserId, Application, LoginType, LoginSubType, Status`);
    assert.ok(!/Status\s*=/.test(q), "Salesforce cannot filter on Status");
  });

  await test("quiet: a daily integration that has not signed in since the start is flagged when the silence is longer than its longest gap", () => {
    // the 14 days before the period began: it signed in every day, the last one on 2026-12-07
    const rows = base(4, "Nightly Export", range(1, 14));
    const found = findQuiet(rows, [], FROM, NOW);
    assert.equal(found.quiet.length, 1);
    const q = found.quiet[0];
    assert.equal(q.label, "Nightly Export");
    assert.equal(q.days, 14);
    assert.equal(q.maxGap, 1);
    assert.equal(q.silence, 2, "2026-12-07 to 2026-12-09");
    const r = buildQuietResult(found, NAMES, { from: FROM, tz: "UTC" });
    assert.equal(r.things, 1);
    assert.equal(r.groups[0].lines[0][1], "Casey Brandt");
    assert.match(r.groups[0].lines[2][1], /^signed in on 14 of the 14 days before 2026-12-08 12:00 AM \(140 sign-ins\)$/);
    assert.equal(r.groups[0].whenText, "last signed in on 2026-12-07");
    assert.equal(r.caveats.length, 1);
    assert.match(r.caveats[0], /^This is a hint, not proof: an app may keep using a saved session/);
    const none = buildQuietResult({ quiet: [], judged: 2 }, NAMES, { from: FROM, tz: "UTC" });
    assert.deepEqual(none.caveats, [], "the hint is said once, only when something is flagged");
  });

  await test("quiet: an app that runs Monday to Friday is not flagged on a Monday morning, but is on the Tuesday it missed Monday", () => {
    const MON = Date.UTC(2026, 11, 14, 7, 0); // Monday 2026-12-14 07:00 UTC
    const from = Date.UTC(2026, 11, 13, 0, 0); // since yesterday = Sunday 00:00
    const weekdays = range(1, 14).filter((d) => { const wd = new Date(from - d * DAY).getUTCDay(); return wd >= 1 && wd <= 5; });
    const rows = base(2, "Weekday Reports", weekdays, { from });
    assert.ok(weekdays.length >= 9);
    const mon = findQuiet(rows, [], from, MON);
    assert.equal(mon.quiet.length, 0, "Friday to Monday morning is its usual weekend");
    assert.equal(mon.judged, 1);
    const TUE = MON + DAY;
    const tue = findQuiet(rows, [], from, TUE);
    assert.equal(tue.quiet.length, 1, "Monday was missed");
    assert.equal(tue.quiet[0].maxGap, 3);
    assert.equal(tue.quiet[0].silence, 4);
    // and the page text says when it last signed in
    assert.equal(buildQuietResult(tue, NAMES, { from, tz: "UTC" }).groups[0].whenText, "last signed in on 2026-12-11");
  });

  await test("quiet: fewer than 5 days, a weekly pattern, a sign-in since the start, a refused sign-in and a person's browser are all silent", () => {
    assert.equal(MIN_DAYS, 5);
    const four = base(1, "Four Days", [1, 2, 3, 4]);
    const weekly = base(1, "Weekly Digest", [3, 10]);
    const five = base(1, "Five Days", [3, 4, 5, 6, 7]);
    assert.equal(findQuiet([...four, ...weekly], [], FROM, NOW).quiet.length, 0, "silence, not a false alarm");
    assert.equal(findQuiet(five, [], FROM, NOW).quiet.length, 1, "exactly 5 days is judged (silence 3 days is longer than the gap of 1)");
    const since = [{ UserId: U(1), Application: "Five Days", LoginType: "Remote Access 2.0", LoginSubType: "OAuth JWT Bearer", Status: "Success", m: iso(NOW - MIN) }];
    assert.equal(findQuiet(five, since, FROM, NOW).quiet.length, 0, "it signed in since the period began");
    const refused = [{ ...since[0], Status: "Failed: Not approved" }];
    assert.equal(findQuiet(five, refused, FROM, NOW).quiet.length, 1, "a refused sign-in is not a sign-in");
    const failedBefore = base(1, "Always Refused", range(1, 14), { status: "Invalid Password" });
    assert.equal(findQuiet(failedBefore, [], FROM, NOW).quiet.length, 0, "refused sign-ins before are not 'it used to sign in'");
    const person = base(1, "Browser", range(1, 14), { type: "Application", sub: null });
    assert.equal(findQuiet(person, [], FROM, NOW).quiet.length, 0, "only programs are judged");
    const background = base(1, "Browser", range(1, 14), { sub: "OAuth OTP Login" });
    assert.equal(findQuiet(background, [], FROM, NOW).quiet.length, 0, "Salesforce's own background sign-in is not a program (the role is \"program\" only)");
  });

  await test("quiet: a gap in the baseline longer than the silence keeps it silent; a sign-in on the day the period began is silence of 0", () => {
    const gappy = base(1, "Bursty", [14, 13, 12, 11, 10, 3, 2, 1]); // a gap of 7 days inside
    assert.equal(findQuiet(gappy, [], FROM, NOW).quiet.length, 0, "silence of 2 is within its usual longest gap of 7");
    const late = findQuiet(gappy, [], FROM, NOW + 9 * DAY);
    assert.equal(late.quiet.length, 1, "but 10 days is longer");
    const today = base(1, "Today", range(1, 14));
    assert.equal(findQuiet(today, [], FROM, FROM + 1 * DAY - 1).quiet.length, 0, "silence of 1 day equals its gap of 1: not flagged");
  });

  await test("quiet: the app is the app's own name, else how it signed in; two apps of one user are two pairs", () => {
    assert.equal(pairOf({ UserId: U(1), Application: "Order Sync", LoginType: "Remote Access 2.0", LoginSubType: "OAuth JWT Bearer" }).label, "Order Sync");
    assert.equal(pairOf({ UserId: U(1), Application: "N/A", LoginType: "Other Apex API", LoginSubType: "SOAP API" }).label, "Integration or API (SOAP API)");
    assert.equal(pairOf({ UserId: U(1), Application: "", LoginType: "Other Apex API", LoginSubType: "SOAP API" }).label, "Integration or API (SOAP API)");
    const rows = [...base(1, "App A", range(1, 14)), ...base(1, "App B", range(1, 14))];
    assert.equal(findQuiet(rows, [], FROM, NOW).quiet.length, 2);
  });

  await test("quiet: an aggregate that reaches 2,000 rows is said to be cut; the filter is dropped when Salesforce refuses it; a lost login stops it", async () => {
    assert.equal(MAX_AGGREGATE_ROWS, 2000);
    const full = Array.from({ length: 2000 }, (_, i) => ({ UserId: U(1000 + i), Application: `App ${i}`, LoginType: "Other Apex API", LoginSubType: "SOAP API", Status: "Success", d: "2026-12-01", n: 1 }));
    const api = fakeApi([[(p, q) => /DAY_ONLY/.test(q), rec(full)], [(p, q) => /MAX\(LoginTime\)/.test(q), rec([])]]);
    const r = await quietSection.read(api, BOUNDS, { now: NOW });
    assert.equal(r.things, 0);
    assert.equal(r.caps.length, 1);
    assert.match(r.caps[0], /^Salesforce answers at most 2,000 rows to the summary of earlier program sign-ins and that limit was reached, so some integrations were not checked\.$/);
    const st = { status: "ok", result: r };
    assert.ok(isPartial(st), "nothing found in a cut summary is not clean");
    assert.equal(sectionTone(st), "partial");
    assert.match(sectionHeadline(quietSection, st), /^Nothing found that needs attention in what was read, but the list was cut short\.$/);
    assert.match(topSentence(SECTIONS, states({ quiet: st }), BOUNDS), /^We found nothing that failed since yesterday, 12:00 AM and nothing that needs attention now, but we did not check everything: integrations that went quiet were only partly checked\./);
    // a refused filter on LoginType: read again without it
    let n = 0;
    const refuse = fakeApi([[(p, q) => /DAY_ONLY/.test(q), (url, q) => { n++; return /LoginType IN/.test(q) ? new SalesforceError("filter", { status: 400, errorCode: "INVALID_FIELD" }) : rec(base(4, "Nightly Export", range(1, 14))); }], [(p, q) => /MAX\(LoginTime\)/.test(q), rec([])], [(p, q) => /FROM User/.test(q), rec([{ Id: U(4), Name: "Casey Brandt" }])]]);
    const again = await quietSection.read(refuse, BOUNDS, { now: NOW });
    assert.equal(n, 2);
    assert.equal(again.things, 1);
    assert.equal(again.groups[0].lines[0][1], "Casey Brandt");
    // a different refusal is not hidden
    const nope = fakeApi([[() => true, err(403, "INSUFFICIENT_ACCESS")]]);
    await assert.rejects(() => quietSection.read(nope, BOUNDS, { now: NOW }), (e) => e.status === 403);
    const lostApi = fakeApi([[() => true, new SalesforceError("expired", { status: 401 })]]);
    await assert.rejects(() => quietSection.read(lostApi, BOUNDS, { now: NOW }), (e) => e.status === 401);
  });

  await test("quiet: only the users that could be quiet are asked about since the start, 50 at a time; a cut answer for them is not claimed", async () => {
    const rows = [];
    for (let u = 1; u <= 60; u++) rows.push(...base(u, `App ${u}`, range(1, 14)));
    const asked = [];
    let cutSize = 0;
    const api = fakeApi([
      [(p, q) => /DAY_ONLY/.test(q), rec(rows)],
      [(p, q) => /MAX\(LoginTime\)/.test(q), (url, q) => { const ids = [...q.matchAll(/'(005\w+)'/g)].map((m) => m[1]); asked.push(ids.length); if (ids.includes(U(7))) cutSize = ids.length; return rec(ids.includes(U(7)) ? Array.from({ length: 2000 }, (_, i) => ({ UserId: U(7), Application: `Other ${i}`, LoginType: "Other Apex API", LoginSubType: "SOAP API", Status: "Success", m: iso(NOW) })) : []); }],
      [(p, q) => /FROM User/.test(q), rec([])],
    ]);
    const r = await quietSection.read(api, BOUNDS, { now: NOW });
    assert.deepEqual(asked.sort((a, b) => a - b), [10, 50]);
    assert.equal(r.caps.length, 1);
    assert.match(r.caps[0], /^The summary of sign-ins since the period began reached the limit/);
    assert.ok(cutSize === 10 || cutSize === 50);
    assert.equal(r.things, 60 - cutSize, "the users of the cut answer are not claimed as quiet; all the others are");
  });

  // ---------- failed sign-ins: who a success can clear ----------

  const oauth = (minsAgo, user, sub, status, app) => row(minsAgo, user, "Remote Access 2.0", sub, status, app);

  await test("sign-ins: a refused vendor app is NOT hidden by another app that signs in fine as the same integration user", () => {
    // Casey (an integration user): "Vendor Billing Sync" is refused, "Order Sync" signs in fine afterwards
    const rows = [
      oauth(120, 4, "OAuth JWT Bearer", "Failed: Not approved", "Vendor Billing Sync"),
      oauth(100, 4, "OAuth JWT Bearer", "Failed: Not approved", "Vendor Billing Sync"),
      oauth(10, 4, "OAuth JWT Bearer", "Success", "Order Sync"),
    ];
    const r = buildLoginResult(rows, NAMES, { tz: "UTC" });
    assert.equal(r.things, 1);
    assert.equal(r.programs, 1);
    assert.equal(r.recovered, 0, "not 'failed and then got in'");
    assert.equal(r.groups[0].title, "Vendor Billing Sync, a program signing in as Casey Brandt", "the app and the user are in the title");
    assert.match(r.headline, /^1 program refused \(Vendor Billing Sync as Casey Brandt\)\. 2 of 3 sign-ins failed\.$/, "the app is in the first words");
    assert.equal(r.groups[0].lines.find((l) => l[0] === "Signed in afterwards")[1], "No sign-in since this failure in this period");
    // two refused apps of two users, one working app: both named
    const two = buildLoginResult([...rows, oauth(30, 2, "OAuth JWT Bearer", "Failed: Not approved", "Other Vendor")], NAMES, { tz: "UTC" });
    assert.match(two.headline, /^2 programs refused \(.*Vendor Billing Sync as Casey Brandt.*Other Vendor as Sam Okafor.*\)\./);
    // the same app signing in afterwards DOES clear it
    const cleared = buildLoginResult([oauth(100, 4, "OAuth JWT Bearer", "Failed: Not approved", "Vendor Billing Sync"), oauth(10, 4, "OAuth JWT Bearer", "Success", "Vendor Billing Sync")], NAMES, { tz: "UTC" });
    assert.equal(cleared.things, 0);
    assert.equal(cleared.recovered, 1);
    assert.match(cleared.groups[0].lines[0][0], /^Vendor Billing Sync as Casey Brandt \(a program\)$/);
  });

  await test("sign-ins: the identity of a program is the one 'went quiet' uses (one function), and a refusal with no app name is not cleared by another app's success", () => {
    const logins = read("tools/what-broke/what-broke-logins.js");
    assert.ok(/import \{ pairOf \} from "\.\/what-broke-quiet\.js"/.test(logins) && !/function pairOf/.test(logins), "shared, not copied");
    // "Failed: Missing Consumer Key Parameter" has no app name: its pair is user + how it signed in
    const noName = (m) => row(m, 4, "Remote Access 2.0", "OAuth Client Credentials", "Failed: Missing Consumer Key Parameter", "N/A");
    const other = buildLoginResult([noName(60), oauth(10, 4, "OAuth Client Credentials", "Success", "Order Sync")], NAMES, { tz: "UTC" });
    assert.equal(other.things, 1, "another app's success does not clear it");
    assert.equal(other.groups[0].title, "Integration or API (OAuth Client Credentials), a program signing in as Casey Brandt");
    // a later sign-in of the same kind with no app name does
    const same = buildLoginResult([noName(60), row(10, 4, "Remote Access 2.0", "OAuth Client Credentials", "Success", "N/A")], NAMES, { tz: "UTC" });
    assert.equal(same.things, 0);
    assert.equal(same.recovered, 1);
    // ... and a success of the same app name for a refusal that has an app name, by ANOTHER user, clears nothing
    const user = buildLoginResult([oauth(60, 4, "OAuth JWT Bearer", "Failed: Not approved", "Vendor Billing Sync"), oauth(10, 3, "OAuth JWT Bearer", "Success", "Vendor Billing Sync")], NAMES, { tz: "UTC" });
    assert.equal(user.things, 1);
    assert.ok(loginsSection.cannotSee.some((t) => /names no app/.test(t) && /never by another app's success/.test(t)));
  });

  await test("sign-ins: Salesforce's own background sign-in is a side of its own: never proof that a program works, and a program never clears it", () => {
    const bg = (m, status) => row(m, 4, "Remote Access 2.0", "Internal Salesforce Authentication", status, "N/A");
    // a program refused, the same user's background sign-in succeeds: the program is still refused
    const a = buildLoginResult([oauth(60, 4, "OAuth JWT Bearer", "Failed: Not approved", "Vendor Billing Sync"), bg(10, "Success")], NAMES, { tz: "UTC" });
    assert.equal(a.things, 1);
    // a background sign-in refused, a program signs in: not cleared either
    const b = buildLoginResult([bg(60, "Failed: Not approved"), oauth(10, 4, "OAuth JWT Bearer", "Success", "Order Sync")], NAMES, { tz: "UTC" });
    assert.equal(b.things, 1);
    // the background sign-in's own later success clears its own failure
    const c = buildLoginResult([bg(60, "Failed: Not approved"), bg(10, "Success")], NAMES, { tz: "UTC" });
    assert.equal(c.things, 0);
  });

  await test("sign-ins: a person's browser or single sign-on success clears a browser failure; a failure through a connected app is cleared only by that app", () => {
    // failed at the login page, got in through single sign-on: cleared
    const sso = buildLoginResult([browser(60, 1, "Invalid Password"), row(10, 1, "SAML Idp Initiated SSO", null, "Success")], NAMES, { tz: "UTC" });
    assert.equal(sso.things, 0);
    assert.equal(sso.recovered, 1);
    // refused through a connected app, then got in at the browser: the app is still refused
    const app = (m, status, name = "Demo Reports App") => row(m, 1, "Remote Access 2.0", "OAuth Web Server", status, name);
    const viaBrowser = buildLoginResult([app(60, "Failed: Not approved"), browser(10, 1, "Success")], NAMES, { tz: "UTC" });
    assert.equal(viaBrowser.things, 1);
    assert.equal(viaBrowser.groups[0].title, "Riley Quinn (through the connected app Demo Reports App)");
    // another connected app does not clear it, the same one does
    assert.equal(buildLoginResult([app(60, "Failed: Not approved"), app(10, "Success", "Other App")], NAMES, { tz: "UTC" }).things, 1);
    assert.equal(buildLoginResult([app(60, "Failed: Not approved"), app(10, "Success")], NAMES, { tz: "UTC" }).things, 0);
    // a failure at the login page is not cleared by a connected app's success
    assert.equal(buildLoginResult([browser(60, 1, "Invalid Password"), app(10, "Success")], NAMES, { tz: "UTC" }).things, 1);
    assert.ok(read("tools/what-broke/what-broke-logins.js").includes("clears a failure at the login page, not one through a connected app"));
  });

  // ---------- integrations that went quiet: an app judged as a whole ----------

  const refresh = (user, app, days) => base(user, app, days, { sub: "OAuth Refresh Token" });
  const upper = (n) => Array.from({ length: n }, (_, i) => i);

  await test("quiet: one person who stopped using an app that others still use is NOT flagged (refresh-token apps are judged as a whole)", () => {
    // 15 people use the phone app every day; Riley stops (only days 8 to 14 before). Somebody else signed in since.
    const rows = [...range(2, 16).flatMap((u) => refresh(u, "Field Mobile App", range(1, 14))), ...refresh(1, "Field Mobile App", range(8, 14))];
    const someone = [{ UserId: U(5), Application: "Field Mobile App", LoginType: "Remote Access 2.0", LoginSubType: "OAuth Refresh Token", Status: "Success", m: iso(NOW) }];
    const f = findQuiet(rows, someone, FROM, NOW);
    assert.equal(f.quiet.length, 0, "the app works");
    assert.equal(f.judged, 1, "the app is judged once, not once per person");
    // the old code judged every user + app on its own and flagged Riley (silence 7 days against a longest gap of 1)
    const noOne = findQuiet(rows, [], FROM, NOW);
    assert.equal(noOne.quiet.length, 1, "nobody signed in with the app since: the app is flagged, once");
    assert.equal(noOne.quiet[0].appLevel, true);
    assert.equal(noOne.quiet[0].people, 16);
    // a failed sign-in of somebody is not a sign-in
    const failed = [{ ...someone[0], Status: "Invalid Password" }];
    assert.equal(findQuiet(rows, failed, FROM, NOW).quiet.length, 1);
  });

  await test("quiet: an app nobody uses any more is flagged once, with 'used by N people before'", () => {
    const rows = [...refresh(1, "Legacy Kiosk App", range(1, 14)), ...refresh(2, "Legacy Kiosk App", range(1, 14)), ...refresh(3, "Legacy Kiosk App", range(1, 6))];
    const found = findQuiet(rows, [], FROM, NOW);
    assert.equal(found.quiet.length, 1);
    const r = buildQuietResult(found, new Map(), { from: FROM, tz: "UTC" });
    assert.equal(r.groups[0].title, "Legacy Kiosk App");
    assert.equal(r.groups[0].lines[0][0], "Used by");
    assert.match(r.groups[0].lines[0][1], /^3 people before 2026-12-08 12:00 AM; none of them has signed in with it since$/);
    assert.equal(r.groups[0].q.days, 14, "the days of all its people are counted together");
    assert.equal(r.csvRows[0][1], "3 people");
    // one person only: named, as before
    const one = buildQuietResult(findQuiet(refresh(1, "Solo App", range(1, 14)), [], FROM, NOW), NAMES, { from: FROM, tz: "UTC" });
    assert.equal(one.groups[0].lines[0][0], "Signs in as");
    assert.equal(one.groups[0].lines[0][1], "Riley Quinn");
  });

  await test("quiet: server to server stays one integration per user and app (JWT, client credentials, SAML bearer, username-password, SOAP); a refresh token or device does not", () => {
    const kinds = [["Remote Access 2.0", "OAuth JWT Bearer", true], ["Remote Access 2.0", "OAuth Client Credentials", true], ["Remote Access 2.0", "OAuth SAML Bearer", true],
      ["Remote Access 2.0", "OAuth Username-Password", true], ["Other Apex API", "SOAP API", true], ["Partner Product", "Partner Product", true],
      ["Remote Access 2.0", "OAuth Refresh Token", false], ["Remote Access Client", "OAuth Device Flow", false]];
    for (const [type, sub, server] of kinds) assert.equal(pairOf({ UserId: U(1), Application: "App", LoginType: type, LoginSubType: sub }).server, server, `${type} / ${sub}`);
    // a JWT integration user of an app that other users sign in to fine: still flagged (its own integration)
    const jwt = [...base(1, "Order Sync", range(1, 14)), ...range(2, 9).flatMap((u) => base(u, "Order Sync", range(1, 14)))];
    const since = [{ UserId: U(2), Application: "Order Sync", LoginType: "Remote Access 2.0", LoginSubType: "OAuth JWT Bearer", Status: "Success", m: iso(NOW) }];
    const f = findQuiet(jwt, since, FROM, NOW);
    assert.equal(f.quiet.length, 8, "the 8 users that did not sign in since are each flagged; the one that did is not");
    assert.ok(f.quiet.every((q) => q.appLevel === false && q.people === 1));
    assert.equal(f.judged, 9);
    // refresh-token rows of the same user and app as JWT rows: judged as an app (the lenient side)
    const mixed = [...base(1, "Order Sync", range(1, 14)), ...refresh(1, "Order Sync", range(1, 3))];
    assert.equal(findQuiet(mixed, since.map((x) => ({ ...x, UserId: U(9) })), FROM, NOW).quiet.length, 0);
  });

  await test("quiet: judged counts, whole days of silence (an integration that stopped hours ago is not flagged yet) and the words about it", () => {
    // signed in every day to the day before the period began (the last baseline day is yesterday UTC): silence is 2 days at 15:30 on Dec 9
    const rows = base(1, "Order Sync", range(1, 14));
    assert.equal(findQuiet(rows, [], FROM, NOW).quiet.length, 1);
    // the last sign-in day is the day the period began (Dec 8) and now is Dec 9: silence 1, its usual gap is 1: not flagged
    const lastNight = base(1, "Order Sync", range(0, 13));
    assert.equal(findQuiet(lastNight, [], FROM, NOW).quiet.length, 0);
    const texts = quietSection.cannotSee.join(" ");
    assert.match(texts, /stopped only hours ago is not flagged yet: silence is counted in whole days/);
    assert.match(texts, /A blocked or suspended app usually shows under Failed sign-ins first/);
    const info = buildQuietResult({ quiet: [], judged: 3 }, NAMES, { from: FROM, tz: "UTC" }).info.join(" ");
    assert.match(info, /judged as a whole: if anyone signed in with it since the period began it is working/);
  });

  await test("quiet: the question about apps is ONE summary by how they sign in (Salesforce cannot filter by Application), matched by app name in the page", () => {
    const q = appSinceQuery(FROM, [{ label: "Field Mobile App", named: true, type: "Remote Access 2.0", sub: "OAuth Refresh Token" }, { label: "Kiosk", named: true, type: "Remote Access 2.0", sub: "OAuth Device Flow" }]);
    assert.equal(q, "SELECT Application, LoginType, LoginSubType, Status, MAX(LoginTime) m FROM LoginHistory WHERE LoginTime >= 2026-12-08T00:00:00Z AND LoginType IN ('Remote Access 2.0') AND LoginSubType IN ('OAuth Refresh Token', 'OAuth Device Flow') GROUP BY Application, LoginType, LoginSubType, Status");
    assert.ok(!/Status\s*=|Application\s*(=|IN)|UserId/.test(q), "no filter on Status or Application (Salesforce cannot), and no user");
    // an app with no sign-in subtype: only the type is asked; the values are escaped
    const t = appSinceQuery(FROM, [{ label: "X", type: "Bob's \\ Type", sub: "" }]);
    assert.match(t, /LoginType IN \('Bob\\'s \\\\ Type'\) GROUP BY/);
    assert.ok(!/LoginSubType IN/.test(t));
    // the page matches by name: a row of the answer for another app does not clear this one
    const rows = [...refresh(1, "Legacy Kiosk App", range(1, 14)), ...refresh(2, "Legacy Kiosk App", range(1, 14))];
    const other = [{ Application: "Some Other App", LoginType: "Remote Access 2.0", LoginSubType: "OAuth Refresh Token", Status: "Success", m: iso(NOW) }];
    assert.equal(findQuiet(rows, other, FROM, NOW).quiet.length, 1);
    assert.equal(findQuiet(rows, [{ ...other[0], Application: "Legacy Kiosk App" }], FROM, NOW).quiet.length, 0);
  });

  await test("quiet: read end to end: servers are asked by user, apps by how they sign in; somebody still using the app clears it; a cut or refused answer is not claimed", async () => {
    const rows = [
      ...base(1, "Order Sync", range(1, 14)), // a JWT integration: asked by its user
      ...range(2, 5).flatMap((u) => refresh(u, "Field Mobile App", range(1, 14))), // used by 4 people: still used
      ...refresh(2, "Legacy Kiosk App", range(1, 14)), ...refresh(3, "Legacy Kiosk App", range(1, 14)), // nobody uses it any more
    ];
    const asked = { users: [], apps: [] };
    const answer = (cut = false, refuse = false) => fakeApi([
      [(p, q) => /DAY_ONLY/.test(q), rec(rows)],
      [(p, q) => /MAX\(LoginTime\)/.test(q) && /UserId IN/.test(q), (url, q) => { asked.users.push(q); return rec([]); }],
      [(p, q) => /MAX\(LoginTime\)/.test(q) && !/UserId IN/.test(q), (url, q) => {
        asked.apps.push(q);
        if (refuse) return err(400, "INVALID_FIELD");
        if (cut) return rec(Array.from({ length: 2000 }, (_, i) => ({ Application: `Other ${i}`, LoginType: "Remote Access 2.0", LoginSubType: "OAuth Refresh Token", Status: "Success", m: iso(NOW) })));
        return rec([{ Application: "Field Mobile App", LoginType: "Remote Access 2.0", LoginSubType: "OAuth Refresh Token", Status: "Success", m: iso(NOW) }]);
      }],
      [(p, q) => /FROM User/.test(q), rec([{ Id: U(1), Name: "Riley Quinn" }])],
    ]);
    const r = await quietSection.read(answer(), BOUNDS, { now: NOW });
    assert.deepEqual(r.groups.map((g) => g.title).sort(), ["Legacy Kiosk App", "Order Sync"]);
    assert.equal(asked.users.length, 1);
    assert.ok(asked.users[0].includes(`'${U(1)}'`) && !asked.users[0].includes(`'${U(2)}'`), "only the flagged server-to-server user");
    assert.equal(asked.apps.length, 1);
    assert.ok(/LoginType IN \('Remote Access 2\.0'\) AND LoginSubType IN \('OAuth Refresh Token'\)/.test(asked.apps[0]), "asked by how the apps sign in, not by name (Salesforce cannot filter by Application)");
    assert.match(r.headline, /^2 integrations that signed in regularly have not signed in since 2026-12-08 12:00 AM\. 3 regular integrations were checked\.$/);
    assert.deepEqual(r.caps, []);
    // a cut answer: the apps are not claimed, and it is said
    asked.apps.length = 0;
    const cut = await quietSection.read(answer(true), BOUNDS, { now: NOW });
    assert.deepEqual(cut.groups.map((g) => g.title), ["Order Sync"], "the apps that could not be confirmed are not claimed");
    assert.equal(cut.caps.length, 1);
    assert.match(cut.caps[0], /reached the limit of 2,000 rows for some users or apps, so those integrations were not judged/);
    // a refused question: not claimed either, and said
    const refused = await quietSection.read(answer(false, true), BOUNDS, { now: NOW });
    assert.deepEqual(refused.groups.map((g) => g.title), ["Order Sync"]);
    assert.ok(refused.caps.some((c) => /did not answer the question about whether some apps signed in/.test(c)));
    assert.equal(sectionTone({ status: "ok", result: { ...refused, things: 0 } }), "partial");
    // a lost login on the question about apps is a lost login
    const gone = fakeApi([[(p, q) => /DAY_ONLY/.test(q), rec(rows)], [(p, q) => /UserId IN/.test(q), rec([])], [(p, q) => /MAX\(LoginTime\)/.test(q) && !/UserId IN/.test(q), new SalesforceError("expired", { status: 401 })]]);
    await assert.rejects(() => quietSection.read(gone, BOUNDS, { now: NOW }), (e) => e.status === 401);
  });

  // ---------- the viewer: who may see everyone's sign-ins and approvals ----------

  await test("viewer: the permissions are read once per reading with GET only: the current user, the optional permission, then the assignments", async () => {
    const api = fakeApi([]);
    const v = await readViewer(api);
    assert.deepEqual(v, { logins: "yes", approvals: "yes", loginNeed: 'the permission "Manage Users"' });
    assert.ok(api.urls.some((u) => /chatter\/users\/me$/.test(u)));
    const assignment = api.urls.find((u) => /PermissionSetAssignment/.test(decodeURIComponent(u)));
    const soql = decodeURIComponent(assignment);
    assert.match(soql, /SELECT PermissionSet\.PermissionsManageUsers, PermissionSet\.PermissionsViewAllData, PermissionSet\.PermissionsModifyAllData FROM PermissionSetAssignment WHERE AssigneeId = '005000000000077'$/);
    // once for all sections of one reading, and again for the next reading
    const run = async () => {
      const a = fakeApi([[(p, q) => /FROM (LoginHistory|ProcessInstanceWorkitem)/.test(q), rec([])], [(p) => /\/limits$/.test(p), { DailyApiRequests: { Max: 10, Remaining: 10 } }]]);
      await runSections(a, [loginsSection, approvalsSection, quietSection], BOUNDS, { ctx: { now: NOW } });
      return a.urls.filter((u) => /PermissionSetAssignment/.test(decodeURIComponent(u))).length;
    };
    assert.equal(await run(), 1, "one read for three sections");
    assert.equal(await run(), 1, "a new reading reads again");
  });

  await test("viewer: has it, lacks it, could not find out; Modify All Data counts as View All Data; an org with Monitor Login History counts it", async () => {
    const lacks = await readViewer(fakeApi([], { viewer: { manageUsers: false, viewAll: false } }));
    assert.equal(lacks.logins, "no");
    assert.equal(lacks.approvals, "no");
    const modify = await readViewer(fakeApi([], { viewer: { manageUsers: false, viewAll: false, rows: rec([{ PermissionSet: { PermissionsManageUsers: false, PermissionsViewAllData: false, PermissionsModifyAllData: true } }]) } }));
    assert.equal(modify.approvals, "yes");
    // an org that has "Monitor Login History": the field is asked for, and either permission is enough
    const withMonitor = fakeApi([], { viewer: { manageUsers: false, monitor: true } });
    const m = await readViewer(withMonitor);
    assert.equal(m.logins, "yes");
    assert.equal(m.loginNeed, 'the permission "Manage Users" or "Monitor Login History"');
    assert.ok(withMonitor.urls.some((u) => /PermissionsMonitorLoginHistory/.test(decodeURIComponent(u)) && /PermissionSetAssignment/.test(decodeURIComponent(u))));
    const neither = await readViewer(fakeApi([], { viewer: { manageUsers: false, monitor: false } }));
    assert.equal(neither.logins, "no");
    // an org without that field: it is not asked for (the read does not break)
    const without = fakeApi([], { viewer: { manageUsers: true } });
    await readViewer(without);
    assert.ok(!without.urls.some((u) => /PermissionsMonitorLoginHistory.*PermissionSetAssignment/.test(decodeURIComponent(u))));
    // could not find out: no row at all, the assignment read refused, the user not found
    assert.equal((await readViewer(fakeApi([], { viewer: { rows: rec([]) } }))).logins, "unknown");
    assert.equal((await readViewer(fakeApi([[(p, q) => /FROM PermissionSetAssignment/.test(q), err(403, "INSUFFICIENT_ACCESS")]], { viewer: { rows: err(403, "INSUFFICIENT_ACCESS") } }))).logins, "unknown");
    assert.deepEqual((await readViewer(fakeApi([], { viewer: { who: "nobody" } }))), { logins: "unknown", approvals: "unknown", loginNeed: 'the permission "Manage Users"' });
    // the probe for the optional field could not be answered: "no" is not claimed from a lacking Manage Users
    const probeFails = fakeApi([], { viewer: { manageUsers: false } });
    probeFails.query = () => { throw new TypeError("Failed to fetch"); };
    assert.equal((await readViewer(probeFails)).logins, "unknown");
  });

  await test("viewer: a lost login (401) is a lost login, in the viewer read and in the sections", async () => {
    const gone = new SalesforceError("expired", { status: 401 });
    const api = fakeApi([[(p) => /chatter\/users\/me$/.test(p), gone], [(p) => /userinfo$/.test(p), gone]], { viewer: false });
    await assert.rejects(() => readViewer(api), (e) => e.status === 401);
    const assignmentGone = fakeApi([], { viewer: { rows: gone } });
    await assert.rejects(() => readViewer(assignmentGone), (e) => e.status === 401);
    const states2 = new Map();
    await runSections(fakeApi([[(p) => /chatter\/users\/me$/.test(p), gone], [(p) => /userinfo$/.test(p), gone]], { viewer: false }), [loginsSection, quietSection, approvalsSection], BOUNDS, { onUpdate: (id, st) => states2.set(id, st), ctx: { now: NOW } });
    for (const id of ["logins", "quiet", "approvals"]) assert.equal(states2.get(id).status, "login", id);
  });

  const lackLogins = { logins: "no", approvals: "yes", loginNeed: 'the permission "Manage Users"' };
  const unknownLogins = { logins: "unknown", approvals: "unknown", loginNeed: 'the permission "Manage Users"' };

  await test("viewer without 'Manage Users': failed sign-ins are never clean; the sentence, badge, headline, copy and CSV all say so", () => {
    const own = [browser(10, 1, "Success"), browser(12, 1, "Invalid Password")];
    const r = buildLoginResult(own, NAMES, { tz: "UTC", viewer: lackLogins });
    assert.equal(r.things, 0);
    assert.deepEqual(r.notChecked, ["other people's sign-ins"]);
    assert.match(r.gaps[0], /^Only your own sign-ins may have been visible\. Without the permission "Manage Users", Salesforce may show you just your own sign-ins and does not say so\./);
    const st = states({ logins: { status: "ok", result: r } });
    assert.equal(sectionTone(st.get("logins")), "partial");
    assert.equal(sectionHeadline(loginsSection, st.get("logins")), "No failure found, but other people's sign-ins could not be checked.");
    const top = topSentence(SECTIONS, st, BOUNDS);
    assert.match(top, /We could not check other people's sign-ins\.$/);
    assert.ok(!/^Nothing failed/.test(top));
    const copy = summaryText(SECTIONS, st, BOUNDS, { tz: "UTC" });
    assert.ok(copy.includes("Failed sign-ins: No failure found, but other people's sign-ins could not be checked.") && copy.includes("Not complete: Only your own sign-ins may have been visible."));
    assert.ok(!copy.includes("Could not check: other people's sign-ins"), "the headline says it: the copy does not say it again");
    assert.match(csvFileName(loginsSection, st.get("logins"), "x"), /-not-complete\.csv$/);
    assert.ok(sectionCsv(loginsSection, st.get("logins")).some((x) => /^Note: Only your own sign-ins may have been visible/.test(x[0])));
    // with the permission it is clean as before
    const fine = buildLoginResult(own, NAMES, { tz: "UTC", viewer: { ...lackLogins, logins: "yes" } });
    assert.equal(sectionTone({ status: "ok", result: fine }), "clean");
    // a failure that was seen is still named, but "no sign-in since" is not claimed
    const failed = buildLoginResult([browser(12, 1, "Invalid Password")], NAMES, { tz: "UTC", viewer: lackLogins });
    assert.equal(failed.things, 1);
    assert.equal(failed.groups[0].lines.find((l) => l[0] === "Signed in afterwards")[1], "None seen (you may not see every sign-in)");
    assert.match(failed.headline, /^1 person failed and no later sign-in was seen\./);
    assert.ok(!/could not get in/.test(failed.headline));
    // "got in afterwards" is still true: a success that was seen is real
    assert.equal(buildLoginResult(own, NAMES, { tz: "UTC", viewer: lackLogins }).recovered, 1);
  });

  await test("viewer whose permissions could not be read: failed sign-ins say so and are not clean", () => {
    const r = buildLoginResult([browser(10, 1, "Success")], NAMES, { tz: "UTC", viewer: unknownLogins });
    assert.deepEqual(r.notChecked, ["whether you may see everyone's sign-ins"]);
    assert.match(r.gaps[0], /^We could not find out whether you have the permission "Manage Users"\. Without it Salesforce may show you only your own sign-ins and does not say so, so failed sign-ins of others may be missing\.$/);
    const st = { status: "ok", result: r };
    assert.equal(sectionTone(st), "partial");
    assert.match(sectionHeadline(loginsSection, st), /^No failure found, but whether you may see everyone's sign-ins could not be checked\.$/);
    assert.match(topSentence(SECTIONS, states({ logins: st }), BOUNDS), /We could not check whether you may see everyone's sign-ins\.$/);
  });

  await test("viewer without 'Manage Users': integrations that went quiet are NOT CHECKED and nothing is read; unreadable permissions say so too", async () => {
    const api = fakeApi([[(p, q) => /FROM LoginHistory/.test(q), rec([])]], { viewer: { manageUsers: false } });
    const r = await quietSection.read(api, BOUNDS, { now: NOW });
    assert.ok(!api.urls.some((u) => /FROM(%20|\+| )LoginHistory/.test(u)), "no sign-in is read: only the viewer's own would come back");
    assert.equal(r.things, 0);
    assert.deepEqual(r.notChecked, ["other people's sign-ins"]);
    assert.match(r.gaps[0], /^Not checked: only your own sign-ins may be visible to you, so an integration could look quiet, or fine, wrongly\. Salesforce shows only your own sign-ins without the permission "Manage Users"\./);
    const st = { status: "ok", result: r };
    assert.equal(sectionTone(st), "partial");
    assert.equal(sectionHeadline(quietSection, st), "Nothing found that needs attention, but other people's sign-ins could not be checked.");
    assert.match(csvFileName(quietSection, st, "x"), /-not-complete\.csv$/);
    const unk = await quietSection.read(fakeApi([[(p, q) => /FROM LoginHistory/.test(q), rec([])]], { viewer: { rows: rec([]) } }), BOUNDS, { now: NOW });
    assert.deepEqual(unk.notChecked, ["whether you may see everyone's sign-ins"]);
    assert.match(unk.gaps[0], /^Not checked: we could not find out whether you have the permission "Manage Users"\./);
    // both sections together say it once in the top sentence
    const both = states({ logins: { status: "ok", result: buildLoginResult([], NAMES, { tz: "UTC", viewer: lackLogins }) }, quiet: st });
    assert.equal((topSentence(SECTIONS, both, BOUNDS).match(/other people's sign-ins/g) || []).length, 1);
  });

  await test("viewer without 'View All Data': approvals say only some may have been visible and are not clean; with it, nothing changes", () => {
    const none = buildApprovalResult([], [], { tz: "UTC" });
    assert.deepEqual(none.notChecked, []);
    assert.equal(sectionTone({ status: "ok", result: none }), "clean");
    const r = buildApprovalResult([], [], { tz: "UTC", viewer: { logins: "yes", approvals: "no" } });
    assert.deepEqual(r.notChecked, ["approvals you may not be allowed to see"]);
    assert.equal(r.gaps[0], 'Only some approvals may have been visible. Without the permission "View All Data", Salesforce shows you only some approvals and does not say so. Ask an administrator to look, or for the permission.');
    const st = { status: "ok", result: r };
    assert.equal(sectionTone(st), "partial");
    assert.equal(sectionHeadline(approvalsSection, st), "Nothing found that needs attention, but approvals you may not be allowed to see could not be checked.");
    assert.match(topSentence(SECTIONS, states({ approvals: st }), BOUNDS), /We could not check approvals you may not be allowed to see\.$/);
    assert.match(csvFileName(approvalsSection, st, "x"), /-not-complete\.csv$/);
    assert.ok(summaryText(SECTIONS, states({ approvals: st }), BOUNDS, { tz: "UTC" }).includes("Not complete: Only some approvals may have been visible."));
    const unk = buildApprovalResult([], [], { tz: "UTC", viewer: { logins: "yes", approvals: "unknown" } });
    assert.deepEqual(unk.notChecked, ["whether you may see every approval"]);
    assert.match(unk.gaps[0], /^We could not find out whether you have the permission "View All Data"\./);
    // approvals that WERE found are still listed, with the same note
    const found = buildApprovalResult([{ Id: "04iA", ProcessInstanceId: "04gA", ActorId: U(1), Actor: { Name: "Riley Quinn" }, CreatedDate: iso(NOW - DAY) }], [], { tz: "UTC", viewer: { logins: "yes", approvals: "no" } });
    assert.equal(found.things, 1);
    assert.equal(found.gaps.length, 1);
  });

  await test("viewer: the sections read it through the real reads (no 'cannot see' sentence is left that the page now knows)", async () => {
    const api = fakeApi([[(p, q) => /FROM LoginHistory/.test(q), rec([])], [(p, q) => /FROM ProcessInstanceWorkitem/.test(q), rec([])]], { viewer: { manageUsers: false, viewAll: false } });
    const states3 = new Map();
    await runSections(api, [loginsSection, approvalsSection, quietSection], BOUNDS, { onUpdate: (id, st) => states3.set(id, st), ctx: { now: NOW } });
    for (const id of ["logins", "approvals", "quiet"]) assert.equal(sectionTone(states3.get(id)), "partial", id);
    for (const s of [loginsSection, approvalsSection, quietSection]) assert.ok(!s.cannotSee.some((t) => /Without the permission/.test(t)), `${s.id}: said by the read now`);
    assert.ok(read("shared/current-user.js").startsWith("// Copyright (c) 2026 Sean R Fulton"));
    const pd = read("tools/page-details/page-details-read.js");
    assert.ok(/import \{ currentUserId \} from "\.\.\/\.\.\/shared\/current-user\.js"/.test(pd) && !/async function currentUserId/.test(pd), "moved, not copied");
  });

  // ---------- the two kinds in the top sentence ----------

  const approvalsOne = okState(1, { phrase: "1 approval waiting on an inactive person" });
  const storage = okState(1, { phrase: "the data storage limit is 86% used" });
  const apiUsed = okState(1, { phrase: "the daily API requests limit is used up" });

  await test("sentence: six situations of both kinds read true", () => {
    const top = (over, vi) => topSentence(SECTIONS, states(over), BOUNDS, vi);
    // 1: nothing at all
    assert.equal(top({}), "Nothing failed since yesterday, 12:00 AM and nothing needs attention now. We checked flows, background jobs, data loads, deployments, failed sign-ins, approvals, limits and integrations that went quiet.");
    // 2: only failures
    assert.equal(top({ flows: okState(2), loads: okState(1) }), "3 things failed since yesterday, 12:00 AM: 2 flows and 1 data load. Nothing needs attention now.");
    // 3: both kinds (the example of the brief)
    assert.equal(top({ flows: okState(2), loads: okState(1), approvals: approvalsOne, limits: storage }), "3 things failed since yesterday, 12:00 AM: 2 flows and 1 data load. 2 things need attention now: 1 approval waiting on an inactive person and the data storage limit is 86% used.");
    // 4: only things that need attention: not "failed"
    assert.equal(top({ limits: storage, quiet: okState(2) }), "Nothing failed since yesterday, 12:00 AM. 3 things need attention now: the data storage limit is 86% used and 2 integrations that went quiet.");
    // 5: a failure, an attention item, a section that could not be read and one that was cut short
    assert.equal(top({ flows: okState(1), approvals: approvalsOne, logins: bad, quiet: okState(0, { caps: ["cut"] }) }),
      "1 thing failed since yesterday, 12:00 AM: 1 flow. 1 thing needs attention now: 1 approval waiting on an inactive person. We did not check everything: integrations that went quiet were only partly checked. We could not check failed sign-ins.");
    // 6: a lost login for the attention sections only
    assert.equal(top({ approvals: lost, limits: lost, quiet: lost }), "We found nothing that failed since yesterday, 12:00 AM in flows, background jobs, data loads, deployments and failed sign-ins. Your Salesforce session expired, so we could not check approvals, limits and integrations that went quiet. Reload the Salesforce tab, then press Refresh.");
  });

  await test("sentence: still checking, API version gap and cut lists keep their honesty for the new kind", () => {
    const pending = { status: "pending" };
    assert.equal(topSentence(SECTIONS, states({ flows: pending, logins: pending, approvals: approvalsOne }), BOUNDS), "Still checking: 6 of 8 done. So far 1 thing needs attention now: 1 approval waiting on an inactive person.");
    assert.equal(topSentence(SECTIONS, states({ flows: okState(1), approvals: approvalsOne, limits: pending }), BOUNDS), "Still checking: 7 of 8 done. So far 1 thing failed since yesterday, 12:00 AM: 1 flow. Also 1 thing needs attention now: 1 approval waiting on an inactive person.");
    const gap = topSentence(SECTIONS, states({ approvals: approvalsOne }), BOUNDS, { gap: true, note: "" });
    assert.match(gap, /Failures in newer features may be missing\.$/);
    const gapNone = topSentence(SECTIONS, states(), BOUNDS, { gap: true, note: "" });
    assert.match(gapNone, /^We found nothing that failed since yesterday, 12:00 AM and nothing that needs attention now in flows, .*, but failures in newer features may be missing\.$/);
    assert.equal(sectionHeadline(limitsSection, okState(0), { gap: true }), "Nothing found that needs attention, but things in newer features may be missing.");
    assert.equal(sectionTone(okState(0), { gap: true }), "partial");
    const capped = topSentence(SECTIONS, states({ approvals: okState(3, { caps: ["Only 500"], phrase: "3 approvals waiting on inactive people" }) }), BOUNDS);
    assert.match(capped, /Some lists were cut short, so the real numbers may be higher\.$/);
  });

  await test("sentence: for EVERY registered section, in every state, nothing is ever called clean that was not read in full", () => {
    for (const s of SECTIONS) {
      const mine = (st) => states({ [s.id]: st });
      for (const [label, st] of [["unreadable", bad], ["login", lost], ["pending", { status: "pending" }]]) {
        const first = topSentence(SECTIONS, mine(st));
        assert.ok(!/^Nothing failed|^Nothing needs attention/.test(first), `${s.id}/${label}: ${first}`);
        if (label === "unreadable") assert.ok(first.includes(`We could not check ${s.short}`), `${s.id}: ${first}`);
        if (label === "login") assert.ok(first.includes(`we could not check ${s.short}`), `${s.id}: ${first}`);
        assert.notEqual(sectionTone(st), "clean");
      }
      // a finding says the right kind of thing
      const found = topSentence(SECTIONS, mine(okState(1, { phrase: `one ${s.id}` })), BOUNDS);
      if (kindOf(s) === "attention") assert.ok(/1 thing needs attention now: /.test(found) && !/ failed since /.test(found.split("Nothing")[0]) && !/[1-9] things? failed/.test(found), `${s.id}: ${found}`);
      else assert.ok(/^1 thing failed since yesterday, 12:00 AM: /.test(found), `${s.id}: ${found}`);
      // the badge never says "Failed" for something that only needs attention
      assert.equal(toneLabel(s, "failed"), kindOf(s) === "attention" ? "Needs attention" : "Failed");
      assert.equal(toneLabel(s, "clean"), kindOf(s) === "attention" ? "Nothing needs attention" : "Nothing failed");
      // the copy, the headline and the CSV of a cut or partly read section
      for (const extra of [{ caps: ["cut"] }, { notChecked: ["a part"] }, { gaps: ["a gap"] }]) {
        const st = okState(0, extra);
        const text = summaryText(SECTIONS, mine(st), BOUNDS, { tz: "UTC" });
        const line = text.split("\n").find((l) => l.startsWith(`${s.title}: `));
        if (!extra.gaps) assert.ok(!FAILS.test(line) && !/: (Nothing needs attention|Nothing failed)/.test(line), `${s.id}: ${line}`);
        assert.equal(csvFileName(s, st, "x").endsWith("-not-complete.csv"), true);
      }
    }
    assert.deepEqual(TONE_LABEL_ATTENTION.partial, "Not fully checked");
  });

  await test("sentence: the order of sections is what failed first, then what needs attention", () => {
    const kinds = SECTIONS.map(kindOf);
    const firstAttention = kinds.indexOf("attention");
    assert.ok(firstAttention > 0);
    assert.ok(kinds.slice(0, firstAttention).every((k) => k === "failed"));
    assert.ok(kinds.slice(firstAttention).every((k) => k === "attention"));
    assert.deepEqual(SECTIONS.map((s) => s.title).slice(0, 5), ["Flows", "Background jobs", "Data loads", "Deployments", "Failed sign-ins"]);
  });

  await test("tally: the totals of the two kinds are kept apart", () => {
    const t = tally(SECTIONS, states({ flows: okState(2), approvals: approvalsOne, limits: storage }));
    assert.equal(t.total, 2);
    assert.equal(t.attentionTotal, 2);
    assert.equal(t.failing.length, 1);
    assert.equal(t.attention.length, 2);
    assert.equal(t.by.failed.has, 5);
    assert.equal(t.by.attention.has, 3);
  });

  // ---------- the approvals and limits do not depend on the period ----------

  await test("period: choosing another period changes only what depends on the period; approvals and limits give the same answer on a fresh read", async () => {
    const api = () => fakeApi([
      [(p, q) => /FROM ProcessInstanceWorkitem/.test(q), (url, q) => rec(/IsFrozen/.test(q) ? [] : [wi(2, U(2), "Sam Okafor")])],
      [(p) => p.endsWith("/limits"), { DataStorageMB: lim(5120, 716), DailyApiRequests: lim(15000, 14000) }],
      [(p) => p.endsWith("/services/data/") || p.endsWith("/services/data"), [{ version: "67.0" }]],
      [(p, q) => true, rec([])],
    ]);
    const readFor = async (period) => {
      const b = periodBounds(period, new Date(NOW), "", "UTC");
      const out = new Map();
      await runSections(api(), SECTIONS, b, { onUpdate: (id, st) => out.set(id, st), ctx: { now: NOW } });
      return out;
    };
    const a = await readFor("yesterday");
    const b = await readFor("7d");
    for (const id of ["approvals", "limits"]) assert.deepEqual(a.get(id), b.get(id), id);
    assert.equal(a.get("approvals").result.things, 1);
    assert.equal(a.get("limits").result.things, 1);
    const approvalsCode = read("tools/what-broke/what-broke-approvals.js") + read("tools/what-broke/what-broke-limits.js");
    assert.ok(!/bounds\.from|soqlDate/.test(approvalsCode), "neither module uses the period's start in a query");
  });

  // ---------- stopped loads and jobs ----------

  const loadDetail = (over) => ({ id: "750000000000001", numberRecordsProcessed: 10, numberRecordsFailed: 0, state: "Aborted", operation: "insert", object: "Account", createdById: U(2), _when: NOW - 90 * MIN, ...over });

  await test("loads: a stopped load (Aborted, nothing refused) is not counted, not hidden, and 'No data load failed' does not hide it", () => {
    assert.equal(loadStopped(loadDetail()), true);
    assert.equal(loadStopped(loadDetail({ numberRecordsFailed: 2 })), false, "a stopped load with refused rows is a failed one");
    assert.equal(loadStopped(loadDetail({ state: "JobComplete" })), false);
    const r = buildLoadResult([loadDetail(), loadDetail({ id: "750000000000002", state: "JobComplete" })], NAMES, { tz: "UTC" });
    assert.equal(r.things, 0);
    assert.equal(r.stopped, 1);
    assert.equal(r.headline, "No data load failed. 2 loads were checked. 1 load was stopped before it finished, not counted as failed.");
    assert.deepEqual(r.caveats, [], "said once, in the headline: no second note");
    assert.equal(r.groups.length, 1, "it has its own entry in the list");
    assert.equal(r.csvRows.length, 1, "it is in the file with its own state");
    assert.equal(r.csvRows[0][6], "Stopped before it finished, often on purpose (not counted as failed)");
    const failing = buildLoadResult([loadDetail({ numberRecordsFailed: 2 })], NAMES, { tz: "UTC" });
    assert.equal(failing.things, 1);
    assert.equal(failing.stopped, 0);
    const lines = failing.groups[0].lines;
    assert.equal(lines.find((l) => l[0] === "State")[1], "Stopped before it finished", "a stopped load with refused rows is a failed one, with the plain state");
  });

  await test("jobs: a stopped Apex job (Aborted, no errors) is shown on its own line and never counted; failing to read them is said", async () => {
    assert.match(abortedQuery(FROM), /FROM AsyncApexJob WHERE Status = 'Aborted' AND NumberOfErrors = 0 AND CreatedDate >= 2026-12-08T00:00:00Z ORDER BY CreatedDate DESC$/);
    const stopped = [1, 2].map((i) => ({ Id: `707${i}`, ApexClass: { Name: "NightlyCleanupBatch" }, JobType: "BatchApex", Status: "Aborted", NumberOfErrors: 0, CreatedDate: iso(NOW - i * 60 * MIN), CreatedBy: { Name: "Sam Okafor" } }));
    const r = buildJobResult([], [], { abortedRows: stopped });
    assert.equal(r.things, 0);
    assert.equal(r.stopped, 2);
    assert.equal(r.headline, "No background job failed. 2 Apex jobs were stopped before they finished, not counted as failed.");
    assert.deepEqual(r.caveats, [], "said once, in the headline: no second note");
    const one = buildJobResult([], [], { abortedRows: [stopped[0]] });
    assert.equal(one.headline, "No background job failed. 1 Apex job was stopped before it finished, not counted as failed.");
    // a stopped job with errors is a failed one, not a stopped one
    const withErrors = buildJobResult([{ ...stopped[0], NumberOfErrors: 3, Status: "Aborted", TotalJobItems: 5 }], [], { abortedRows: [{ ...stopped[0], NumberOfErrors: 3 }] });
    assert.equal(withErrors.things, 1);
    assert.equal(withErrors.stopped, 0);
    // the read: both queries are SELECTs; the stopped ones that cannot be read are said
    const api = fakeApi([[(p, q) => /Status = 'Aborted'/.test(q), err(403, "INSUFFICIENT_ACCESS")], [(p, q) => /FROM CronTrigger/.test(q), rec([])], [(p, q) => /FROM AsyncApexJob/.test(q), rec([])]]);
    const out = await jobsSection.read(api, BOUNDS);
    assert.deepEqual(out.notChecked, ["stopped Apex jobs"]);
    assert.ok(isPartial({ status: "ok", result: out }), "not 'No background job failed' when the stopped ones were not read");
    const good = fakeApi([[(p, q) => /Status = 'Aborted'/.test(q), rec(stopped)], [(p, q) => /FROM CronTrigger/.test(q), rec([])], [(p, q) => /FROM AsyncApexJob/.test(q), rec([])]]);
    assert.equal((await jobsSection.read(good, BOUNDS)).stopped, 2);
  });

  await test("words: an unreadable section says it once; a load that could not be read is a gap, not a cut", () => {
    for (const e of [err(500, "UNKNOWN_EXCEPTION"), new Error("odd")]) {
      const p = plainProblem(e, { what: "data loads" });
      assert.ok(!/^Could not read/.test(p.message), p.message);
      const line = sectionHeadline({ short: "data loads" }, { status: "unreadable", problem: p });
      assert.equal((line.match(/could not|Could not/gi) || []).length, 1, line);
    }
    const r = buildLoadResult([], new Map(), { inPeriod: 50, checked: 0, couldNotRead: 50 });
    assert.deepEqual(r.caps, []);
    assert.equal(r.gaps.length, 1);
    assert.equal(r.gaps[0], "50 loads could not be read, so they are not counted.");
    const st = { status: "ok", result: r };
    assert.ok(sectionNotes(st).every((n) => !/^Cut short: .*could not be read/.test(n)));
    assert.equal(topSentence([{ id: "loads", short: "data loads", noun: ["data load", "data loads"] }], new Map([["loads", st]]), BOUNDS), "We found nothing that failed since yesterday, 12:00 AM, but we did not check everything: only 0 of 50 data loads were checked.");
  });

  // ---------- gaps found by the second look: stopped jobs, odd limits, unknown fields, the file against the page ----------

  const stoppedRows = (n, cls = "NightlyCleanupBatch", who = "Sam Okafor") => Array.from({ length: n }, (_, i) => ({ Id: `707${cls}${i}`, ApexClass: { Name: cls }, JobType: "BatchApex", Status: "Aborted", NumberOfErrors: 0, CreatedDate: iso(NOW - (i + 1) * 60 * MIN), CreatedBy: { Name: who } }));

  await test("jobs: stopped jobs are their own lines by class (when, how many, who), in the copy and the file, never counted as failed", () => {
    const rows = [...stoppedRows(2), ...stoppedRows(1, "ReportExportQueueable", "Riley Quinn")];
    const r = buildJobResult([], [], { abortedRows: rows, tz: "UTC" });
    assert.equal(r.things, 0);
    assert.equal(r.stopped, 3);
    assert.match(r.headline, /^No background job failed\. 3 Apex jobs were stopped/);
    assert.ok(!/failed: /.test(r.headline), "no 'N background jobs failed:' sentence");
    const g = r.groups.find((x) => x.title === "NightlyCleanupBatch (stopped)");
    assert.ok(g && g.stopped === true);
    assert.equal(g.times, 2);
    assert.equal(g.first, NOW - 2 * 60 * MIN);
    assert.equal(g.last, NOW - 60 * MIN);
    assert.deepEqual(g.lines, [["Kind", "Batch"], ["State", "Stopped before it finished, often on purpose (not counted as failed)"], ["Started by", "Sam Okafor"]]);
    assert.equal(r.groups.length, 2);
    const csv = r.csvRows.find((x) => x[0] === "NightlyCleanupBatch (stopped)");
    assert.deepEqual(csv, ["NightlyCleanupBatch (stopped)", "Batch", "Stopped before it finished, often on purpose (not counted as failed)", "", "", "Sam Okafor", 2, "2026-12-09 13:30:00 UTC", "2026-12-09 14:30:00 UTC", "", ""]);
    const st = { status: "ok", result: r };
    const copy = summaryText([jobsSection], new Map([["jobs", st]]), BOUNDS, { tz: "UTC" });
    assert.match(copy, /- NightlyCleanupBatch \(stopped\) \(2 times: first 2026-12-09 1:30 PM, last 2026-12-09 2:30 PM\)\n\s+Kind: Batch\n\s+State: Stopped before it finished, often on purpose \(not counted as failed\)\n\s+Started by: Sam Okafor/);
    assert.equal(sectionTone(st), "clean", "stopped jobs alone are not a failure");
    assert.notEqual(toneLabel(jobsSection, "clean"), "Failed");
    // with a failed job as well: the failed count and sentence do not change
    const failedRow = { Id: "7071", ApexClass: { Name: "SyncBatch" }, JobType: "BatchApex", Status: "Failed", NumberOfErrors: 0, ExtendedStatus: "boom", CreatedDate: iso(NOW - 5 * MIN), CreatedBy: { Name: "Sam Okafor" } };
    const both = buildJobResult([failedRow], [], { abortedRows: rows, tz: "UTC" });
    const alone = buildJobResult([failedRow], [], { tz: "UTC" });
    assert.equal(both.things, alone.things);
    assert.equal(both.things, 1);
    assert.ok(both.headline.startsWith(alone.headline));
    assert.equal(both.groups.filter((x) => !x.stopped).length, 1);
  });

  await test("jobs: a cut list of stopped jobs is announced as a cut, not hidden in a note", () => {
    const r = buildJobResult([], [], { abortedRows: stoppedRows(1), abortedCapped: true, tz: "UTC" });
    assert.equal(r.caps.length, 1);
    assert.match(r.caps[0], /^Only the newest 2,000 stopped Apex jobs were read/);
    assert.ok(isPartial({ status: "ok", result: r }));
    assert.ok(sectionNotes({ status: "ok", result: r }).some((n) => /^Cut short: Only the newest 2,000 stopped/.test(n)));
  });

  await test("top sentence: only attention items and nothing failed says both, and never 'failed'", () => {
    const st = states({ approvals: okState(2, { phrase: "2 approvals wait on people who cannot act" }), limits: okState(1, { phrase: "the data storage limit is 86% used" }) });
    const t = topSentence(SECTIONS, st, BOUNDS);
    assert.equal(t, "Nothing failed since yesterday, 12:00 AM. 3 things need attention now: 2 approvals wait on people who cannot act and the data storage limit is 86% used.");
    assert.ok(!/things failed/.test(t));
    const one = topSentence(SECTIONS, states({ limits: okState(1, { phrase: "the data storage limit is 86% used" }) }), BOUNDS);
    assert.equal(one, "Nothing failed since yesterday, 12:00 AM. 1 thing needs attention now: the data storage limit is 86% used.");
  });

  await test("limits: a Max or Remaining that is null, empty or not a number is not read as 0 ('Used up'): it is skipped, counted and said", () => {
    const body = { DailyApiRequests: lim(15000, 15000), DataStorageMB: lim(null, null), FileStorageMB: lim("", 5), SingleEmail: lim(15, "n/a"), MassEmail: { Max: 10 }, HourlySyncReportRuns: lim(true, 1), DailyBulkApiBatches: lim([], []) };
    const r = buildLimitsResult(body);
    assert.equal(r.things, 0, "nothing is called used up");
    assert.equal(r.groups.length, 0);
    assert.deepEqual(r.csvRows.map((x) => x[1]), ["DailyApiRequests"]);
    assert.deepEqual(r.notChecked, ["6 limits"]);
    const st = { status: "ok", result: r };
    assert.ok(isPartial(st));
    assert.equal(sectionTone(st), "partial");
    assert.match(sectionHeadline(limitsSection, st), /6 limits could not be checked/);
    assert.ok(sectionNotes(st).includes("We could not check 6 limits."));
    assert.ok(sectionCsv(limitsSection, st).some((x) => /^Note: We could not check 6 limits\.$/.test(x[0])));
    assert.match(topSentence([limitsSection], new Map([["limits", st]]), BOUNDS), /We could not check 6 limits\./);
    // a number sent as text still counts, and a clean reading has no such note
    const text = buildLimitsResult({ DailyApiRequests: lim("100", "5") });
    assert.equal(text.groups.length, 1);
    assert.deepEqual(text.notChecked, []);
    assert.deepEqual(buildLimitsResult({ DailyApiRequests: lim(100, 100), DataStorageMB: lim(null, 0) }).notChecked, ["1 limit"]);
  });

  await test("limits: a limit that is not judged (concurrent) is a row in the file with a state that says so, not only a note", () => {
    const r = buildLimitsResult({ DailyApiRequests: lim(100, 100), ConcurrentSyncReportRuns: lim(20, 18) });
    const row = r.csvRows.find((x) => x[1] === "ConcurrentSyncReportRuns");
    assert.ok(row, "the concurrent limit is in the file");
    assert.equal(row[7], "Not judged (counts what is running at one moment)");
    assert.equal(row[2], 20);
    assert.equal(r.groups.length, 0);
    assert.equal(r.things, 0);
  });

  await test("problems: an unknown field or object names the login and the API version as well as the permission; other errors keep their words", () => {
    for (const code of ["INVALID_FIELD", "INVALID_TYPE"]) {
      const m = plainProblem(err(400, code), { what: "background jobs", needs: "the permission \"View Setup and Configuration\"" }).message;
      assert.match(m, /not available to this login or in this version of the Salesforce API/);
      assert.match(m, /One possible reason is a missing permission \(the permission "View Setup and Configuration"\)\./);
      assert.ok(!/It needs the permission/.test(m), code);
    }
    assert.ok(!/missing permission/.test(plainProblem(err(400, "INVALID_FIELD"), { what: "x" }).message), "no permission named when none is known");
    assert.match(plainProblem(err(404, "NOT_FOUND"), { what: "x", needs: "the permission \"Y\"" }).message, /^This org does not offer x to this page\. It needs the permission "Y"\.$/);
    assert.match(plainProblem(err(403, "INSUFFICIENT_ACCESS"), { what: "x", needs: "Y" }).message, /^Salesforce did not let you read x\. You need Y\./);
  });

  await test("every section, every demo org: each group on the page is also in that section's CSV (and a stopped job, a limit or an app is not only a note)", async () => {
    const asked = new Set();
    for (const kind of ["failures", "unreadable", "quiet", "partial"]) {
      const st = new Map();
      await runSections(demoApi(kind, new Date(NOW)), SECTIONS, { from: NOW - 3 * DAY, tz: "UTC", phrase: "since yesterday, 12:00 AM" }, { onUpdate: (id, x) => st.set(id, x), ctx: { now: NOW } });
      for (const s of SECTIONS) {
        const x = st.get(s.id);
        if (x?.status !== "ok") continue;
        const cells = sectionCsv(s, x).slice(1).map((r) => r.map((c) => String(c ?? "")).join(" \u0001 ").toLowerCase());
        // What the section says it set aside as "stopped" (not counted) is in the file as rows too, not only in a note.
        if (x.result.stopped > 0) {
          asked.add(`${kind}/${s.id}/stopped`);
          assert.ok(cells.filter((row) => /stopped before it finished/.test(row)).length >= 1, `${kind}/${s.id}: ${x.result.stopped} stopped but no row says so in the CSV`);
        }
        for (const g of x.result.groups) {
          asked.add(`${kind}/${s.id}`);
          // The group "N people and N programs failed and then got in" is one line on the page and one row per person in the file.
          if (s.id === "logins" && /failed and then got in/.test(g.title)) {
            assert.equal(cells.filter((row) => /no: signed in again/.test(row)).length, g.lines.length, `${kind}/logins: every person who got in again has a row`);
            continue;
          }
          // Covered: the title's words are in one row, or at least two of the group's own values are (a sign-in line is titled by who and how).
          const words = String(g.title).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
          const values = [...new Set(g.lines.map((l) => String(l[1]).toLowerCase()))];
          assert.ok(cells.some((row) => words.every((w) => row.includes(w)) || values.filter((v) => row.includes(v)).length >= Math.min(2, values.length)), `${kind}/${s.id}: "${g.title}" is on the page but not in the CSV`);
        }
      }
    }
    assert.ok(asked.has("failures/jobs") && asked.has("failures/loads") && asked.has("failures/limits") && asked.has("failures/jobs/stopped") && asked.has("failures/loads/stopped") && asked.size >= 8, [...asked].join());
  });

  // ---------- the page, the demo and the files ----------

  await test("demo: every made-up org shows its new cases through the real reads", async () => {
    const run2 = async (kind, bounds = { from: NOW - 3 * DAY, tz: "UTC", phrase: "since yesterday, 12:00 AM" }) => {
      const st = new Map();
      await runSections(demoApi(kind, new Date(NOW)), SECTIONS, bounds, { onUpdate: (id, s) => st.set(id, s), ctx: { now: NOW } });
      return st;
    };
    const f = await run2("failures");
    const lg = f.get("logins").result;
    assert.ok(lg.programs >= 1 && lg.people >= 2 && lg.recovered >= 1, "a program, people and people who got in again");
    assert.ok(lg.groups.some((g) => g.lines.some((l) => l[1] === "Failed: Not approved")));
    assert.ok(lg.groups.some((g) => g.lines.some((l) => l[1] === "Failed: InResponseTo Invalid")));
    assert.ok(f.get("approvals").result.groups.some((g) => /frozen/.test(g.lines[1][1])) && f.get("approvals").result.groups.some((g) => /inactive/.test(g.lines[1][1])));
    const lm = f.get("limits").result;
    assert.ok(lm.groups.some((g) => /^Used up/.test(g.lines[0][1])) && lm.groups.some((g) => /^Over the limit/.test(g.lines[0][1])) && lm.groups.some((g) => /^86%/.test(g.lines[0][1])));
    assert.deepEqual(f.get("quiet").result.groups.map((g) => g.title).sort(), ["Legacy Kiosk App", "Nightly Export"], "an app nobody uses and an integration that went quiet; the shared app one person left is not flagged");
    assert.ok(lg.groups.some((g) => /^Vendor Billing Sync, a program signing in as Avery Singh$/.test(g.title)), "the refused vendor app is named although another app signs in fine as the same user");
    assert.equal(f.get("logins").status, "ok");
    assert.equal(f.get("loads").result.stopped, 1);
    assert.equal(f.get("jobs").result.stopped, 2);
    const un = await run2("unreadable");
    // the person looking has no "Manage Users": the sign-in sections say so and are never clean
    assert.equal(un.get("logins").status, "ok");
    assert.deepEqual(un.get("logins").result.notChecked, ["other people's sign-ins"]);
    assert.equal(sectionTone(un.get("logins")), "partial");
    assert.deepEqual(un.get("quiet").result.notChecked, ["other people's sign-ins"]);
    assert.equal(sectionTone(un.get("quiet")), "partial");
    assert.deepEqual(un.get("approvals").result.notChecked, ["approvals waiting on frozen people"]);
    for (const kind of ["quiet", "partial"]) {
      const q = await run2(kind);
      for (const id of ["logins", "approvals", "limits", "quiet"]) assert.equal(sectionTone(q.get(id)), "clean", `${kind}/${id}`);
    }
  });

  await test("page: it draws the badge words and the group's own words; nothing about a section is named in it", () => {
    const page = read("tools/what-broke/what-broke.js");
    assert.ok(page.includes("toneLabel(section, tone, st)") && page.includes("groupWhen(g, TZ)"));
    assert.ok(page.includes("section.kind"));
    assert.equal(groupWhen({ whenText: "", times: 3 }, "UTC"), "");
    assert.equal(groupWhen({ times: 1, first: NOW, last: NOW }, "UTC"), "at 2026-12-09 3:30 PM");
    const html = read("tools/what-broke/what-broke.html");
    assert.ok(!/innerHTML/.test(page + html));
  });

  await test("files: every new source file has the copyright comment, reads only, and uses no storage or HTML insertion", () => {
    for (const f of ["what-broke-logins.js", "what-broke-approvals.js", "what-broke-limits.js", "what-broke-quiet.js"]) {
      const text = read(`tools/what-broke/${f}`);
      assert.ok(text.startsWith("// Copyright (c) 2026 Sean R Fulton"), f);
      const code = text.replace(/\/\/.*$/gm, "");
      for (const bad of ["innerHTML", "localStorage", "chrome.storage", "eval(", "fetch(", "method:"]) assert.ok(!code.includes(bad), `${f} ${bad}`);
      assert.ok(!/api\.(post|patch|put|delete)\b/i.test(code), f);
    }
    for (const q of [loginQuery(1), inactiveQuery(), frozenQuery(), baselineQuery(FROM), sinceQuery(FROM, [U(1)]), abortedQuery(FROM)]) assert.match(q, /^SELECT /);
    assert.equal(SECTIONS.length, 8);
    for (const s of SECTIONS) {
      for (const k of ["id", "title", "short", "noun", "checked", "cannotSee", "needs", "setupPath", "setupLabel", "csvHeader", "read"]) assert.ok(s[k] !== undefined, `${s.id}.${k}`);
      assert.match(s.setupPath, /^\/lightning\/setup\/[A-Za-z]+\/home$/);
    }
    assert.equal(loginsSection.setupPath, "/lightning/setup/OrgLoginHistory/home");
    assert.equal(limitsSection.setupPath, "/lightning/setup/CompanyProfileInfo/home");
    assert.equal(quietSection.setupPath, "/lightning/setup/ConnectedAppsUsage/home");
  });
}

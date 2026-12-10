// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Why can't this user log in?". Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import {
  statusInfo, howInfo, annotateLogins, hoursOf, dayWords, insideHours, ipInRanges, signInRule, analyze, copyText, copyWithFallback, demoModel,
  setupUrl, whenStamp, isSystemUserType, clock, zoneParts, errorWords, PlainError, connectErrorWords, SessionLookupError, FACTS_SCHEMA,
} from "../tools/login-check/login-check-logic.js";
import { readLoginFacts, loginHistoryQuery, profileQuery, userLoginQuery, verificationQuery, assignmentQuery } from "../tools/login-check/login-check-read.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");

const NOW = new Date("2026-12-09T20:00:00Z"); // Wednesday 12:00 in Los Angeles
const TZ = "UTC";
const demo = demoModel(NOW);
const byName = (n) => Object.values(demo.facts).find((f) => f.user.name.startsWith(n));
const A = (n, now = NOW) => analyze(byName(n), { now, timeZone: TZ });
const week = (s, e) => Object.fromEntries(["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].flatMap((d) => [[`${d}Start`, s], [`${d}End`, e]]));

// ---------- a fake org for the reader ----------

const UID = "005000000000099AAA";
function fakeApi(over = {}) {
  const seen = [];
  return {
    apiVersion: "67.0",
    seen,
    async get() { return [{ version: "67.0" }]; },
    async query(soql, opts = {}) {
      seen.push({ soql, tooling: opts.tooling === true });
      for (const [re, res] of Object.entries(over)) {
        if (new RegExp(re).test(soql)) {
          if (res instanceof Error) throw res;
          return { records: res };
        }
      }
      if (/FROM User WHERE/.test(soql)) return { records: [{ Id: UID, Name: "Test Person", Username: "test.person@example.com", IsActive: true, ProfileId: "00e000000000009AAA", Profile: { Name: "Standard User" }, LastLoginDate: null }] };
      if (/FROM UserLogin/.test(soql)) return { records: [{ UserId: UID, IsFrozen: false, IsPasswordLocked: false }] };
      if (/FROM LoginHistory/.test(soql)) return { records: [{ Id: "0Ya1", LoginTime: "2026-12-09T10:00:00.000+0000", LoginType: "Application", LoginSubType: "", SourceIp: "192.0.2.5", Status: "Success", Application: "Browser", Browser: "Chrome", Platform: "Mac", AuthMethodReference: null, CountryIso: "US" }] };
      if (/FROM VerificationHistory/.test(soql)) return { records: [] };
      if (/FROM Profile/.test(soql)) return { records: [{ Id: "00e000000000009AAA", Metadata: { loginHours: null, loginIpRanges: [] } }] };
      if (/FROM Organization/.test(soql)) return { records: [{ TimeZoneSidKey: "America/Los_Angeles" }] };
      if (/FROM PermissionSetAssignment/.test(soql)) return { records: [] };
      throw new Error(`unexpected query: ${soql}`);
    },
  };
}
const PICK = { id: UID, name: "Test Person" };

// ---------- every combination of what could be read ----------

const ROW_TIME = (min) => new Date(NOW.getTime() - min * 60000).toISOString();
const mkRow = (min, o = {}) => ({ id: `0Yb${String(min).padStart(12, "0")}`, time: ROW_TIME(min), type: "Application", subType: "", statusText: "Success", ip: "192.0.2.10", application: "Browser", browser: "Chrome", platform: "Windows", country: "US", authMethod: "", ...o });
const FAIL_TEXT = {
  wrongPassword: "Invalid Password", locked: "Password Lockout", hours: "Restricted Time", ip: "Restricted IP", sso: "Failed: SAML assertion invalid",
  verification: "Failed: Computer activation required", inactive: "Failed: user inactive", frozen: "Failed: user frozen", noAccess: "Failed: No Salesforce.com access", other: "Failed: something odd",
};
const HISTORIES = ["none", "success", "recovered", ...Object.keys(FAIL_TEXT), "programOnly", "unreadable"];
const LOCKS = ["unreadable", "free", "frozen", "locked", "both"];
const PROFILES = ["noHours", "inside", "outside", "unclearDay", "unreadable"];

function historyFacts(h) {
  if (h === "unreadable") return { state: "unreadable", rows: [], raw: "denied" };
  let rows = [];
  if (h === "success") rows = [mkRow(60)];
  else if (h === "recovered") rows = [mkRow(60), mkRow(2880, { statusText: "Invalid Password" })];
  else if (FAIL_TEXT[h]) rows = [mkRow(30, { statusText: FAIL_TEXT[h], ...(h === "sso" ? { type: "SAML Idp Initiated SSO" } : {}) }), mkRow(3000)];
  else if (h === "programOnly") rows = [mkRow(30, { type: "Other Apex API", subType: "SOAP API", statusText: "Failed: SOAP Login Disabled" })];
  return { state: "read", rows, limit: 50 };
}
function profileFacts(p) {
  if (p === "unreadable") return { state: "unreadable", loginHours: null, ipRanges: [], raw: "denied" };
  const hours = p === "inside" ? week(480, 1320) : p === "outside" ? week(60, 120) : p === "unclearDay" ? { ...week(480, 1320), wednesdayStart: 480, wednesdayEnd: null } : null;
  return { state: "read", loginHours: hours, ipRanges: [] };
}

/** Every combination as {name, facts, unread, ...}. Exported so the outputs can be read by eye. */
export function loginCombos() {
  const out = [];
  for (const active of [true, false]) for (const lock of LOCKS) for (const prof of PROFILES) for (const tzKnown of [true, false]) for (const hist of HISTORIES) {
    const facts = {
      schema: FACTS_SCHEMA, readAt: NOW.toISOString(), ...(tzKnown ? { orgTimeZone: "UTC" } : {}),
      user: { id: UID, name: "Test Person", username: "test.person@example.com", isActive: active, userType: "Standard", profile: "Standard User", profileId: "00e000000000009AAA" },
      userLogin: lock === "unreadable" ? { state: "unreadable", raw: "denied" } : { state: "read", isFrozen: lock === "frozen" || lock === "both", isPasswordLocked: lock === "locked" || lock === "both" },
      logins: historyFacts(hist), verifications: { state: "read", rows: [] }, profile: profileFacts(prof),
      grants: { state: "read", sysAdminProfile: false, items: [] }, problems: [],
    };
    const hoursSet = prof === "inside" || prof === "outside" || prof === "unclearDay";
    const unread = [];
    if (lock === "unreadable") unread.push("lock");
    if (hist === "unreadable") unread.push("logins");
    if (prof === "unreadable") unread.push("profile");
    if (prof === "unclearDay" || (hoursSet && !tzKnown)) unread.push("hoursNow");
    out.push({ name: `${active ? "active" : "inactive"}/${lock}/${prof}/${tzKnown ? "tz" : "no-tz"}/${hist}`, facts, unread, active, lock, prof, tzKnown, hist });
  }
  return out;
}

const UNREAD_WORDS = { lock: /frozen or locked out/, logins: /Login History/, profile: /login hours and IP ranges/, hoursNow: /whether now is inside the profile's login hours/ };
const CANNOT_SEE = { lock: /frozen or locked out/, logins: /Login History/, profile: /login hours and IP ranges/, hoursNow: /Whether now is inside/ };

export function checkCombo(c) {
  const r = analyze(c.facts, { now: NOW, timeZone: TZ });
  const copy = copyText(c.facts, r, { now: NOW, timeZone: TZ, orgName: "Test org" });
  const top = [r.headline.text, ...r.alsoFound].join(" ").replace(/whether the user is frozen or locked out/g, "the lock state");
  const fail = (m) => assert.fail(`${c.name}: ${m}\n${r.headline.text}`);
  // (1) every unreadable or unclear part is named in the headline block, in Cannot be seen and in the copy
  assert.deepEqual([...r.unread].sort(), [...c.unread].sort(), `${c.name}: unread parts`);
  for (const k of c.unread) {
    if (!UNREAD_WORDS[k].test(r.headline.text)) fail(`headline does not name ${k}`);
    if (!r.cannotSee.some((t) => CANNOT_SEE[k].test(t))) fail(`Cannot be seen does not name ${k}`);
  }
  if (!copy.includes(r.headline.text)) fail("the copy lacks the headline");
  for (const t of [...r.alsoFound, ...r.todo]) if (!copy.includes(t)) fail(`the copy lacks: ${t}`);
  if (!c.unread.length && /could not (read|tell)/.test(r.headline.text)) fail("says something could not be read, but everything was");
  // (2) never says frozen, locked, inactive or outside hours NOW unless the state read says so
  const lockRead = c.lock !== "unreadable";
  const frozen = lockRead && (c.lock === "frozen" || c.lock === "both");
  const locked = lockRead && (c.lock === "locked" || c.lock === "both");
  const hoursOutside = c.prof === "outside" && c.tzKnown;
  const hoursInside = c.prof === "inside" && c.tzKnown;
  if (/\bis inactive|user is inactive/.test(top) && c.active) fail("says inactive now");
  if (/\bis frozen\b/.test(top) && !frozen) fail("says frozen now");
  if (/\bis locked out\b/.test(top) && !locked) fail("says locked now");
  if (/Right now is outside|so a sign-in now is refused/.test(top) && !hoursOutside) fail("says outside the hours now");
  if (/The user is active now/.test(top) && !c.active) fail("says active now");
  if (/not frozen now/.test(top) && frozen) fail("says not frozen now");
  if (/lock has ended/.test(top) && locked) fail("says the lock ended");
  if (/Right now is inside/.test(top) && !hoursInside) fail("says inside the hours now");
  if (c.active === false && !r.claims.some((x) => x.topic === "active" && x.value === false && x.when === "now")) fail("lost the inactive claim");
  // (3) no two statements about the present contradict, and every one matches what was read
  const now = {};
  for (const x of r.claims.filter((y) => y.when === "now")) {
    if (x.topic in now && now[x.topic] !== x.value) fail(`two opposite statements about ${x.topic} now`);
    now[x.topic] = x.value;
  }
  if (now.active !== undefined && now.active !== c.active) fail("claim about active is wrong");
  if (now.frozen !== undefined && (!lockRead || now.frozen !== frozen)) fail("claim about frozen is wrong");
  if (now.locked !== undefined && (!lockRead || now.locked !== locked)) fail("claim about locked is wrong");
  if (now.hoursOpen !== undefined && !(c.prof === "noHours" || hoursInside || hoursOutside)) fail("claim about the hours is wrong");
  if (now.hoursOpen !== undefined && c.prof !== "noHours" && now.hoursOpen !== hoursInside) fail("claim about the hours is wrong");
  // history that the present state contradicts is said so, in the same breath
  const lastKind = FAIL_TEXT[c.hist] ? c.hist : null;
  const need = [];
  if (lastKind === "locked" && lockRead && !locked) need.push(/The lock has ended since/);
  if (lastKind === "inactive" && c.active) need.push(/The user is active now/);
  if (lastKind === "frozen" && lockRead && !frozen) need.push(/The user is not frozen now/);
  if (lastKind === "hours" && (hoursInside || c.prof === "noHours")) need.push(/outside the login hours then/);
  for (const re of need) if (!re.test(top)) fail(`history contradicted by the present state, but the text does not say so (${re})`);
  // (4) no broken text anywhere
  const texts = [r.headline.text, ...r.todo, ...r.alsoFound, ...r.checked, ...r.cannotSee, r.hours.text, r.ips.text];
  for (const t of texts) {
    if (typeof t !== "string" || !t.trim()) fail("an empty sentence");
    if (/undefined|null|NaN|\[object/.test(t)) fail(`broken word in: ${t}`);
    if (/\.\s*\.(?!\.)|,\s*,|\(\s*\)|\s{2,}/.test(t)) fail(`doubled punctuation or space in: ${t}`);
  }
  if (/undefined|null|NaN|\[object|\.\s*\.(?!\.)|\n- \n|\n-\s*$/.test(copy)) fail("broken copied text");
  // (5) What to do is never empty
  if (!r.todo.length || r.todo.some((t) => !String(t).trim())) fail("What to do is empty");
  return { r, copy };
}

export async function run(test) {
  // ===== plain words for statuses and sign-in types =====

  await test("login: statuses seen in a real org map to plain kinds; Salesforce's own text is kept", () => {
    assert.equal(statusInfo("Success").ok, true);
    assert.equal(statusInfo("Invalid Password").kind, "wrongPassword");
    assert.equal(statusInfo("Failed: Computer activation required").kind, "verification");
    assert.equal(statusInfo("Restricted Time").kind, "hours");
    assert.equal(statusInfo("Restricted IP").kind, "ip");
    assert.equal(statusInfo("Failed: API security token required").kind, "apiToken");
    assert.equal(statusInfo("Failed: SOAP Login Disabled").kind, "soapDisabled");
    // Texts that were not seen in a real org are still matched loosely.
    assert.equal(statusInfo("Password Lockout").kind, "locked");
    assert.equal(statusInfo("Failed: Login Hours").kind, "hours");
    assert.equal(statusInfo("Failed: Not located in a trusted IP range").kind, "ip");
    assert.equal(statusInfo("Failed: SAML assertion invalid").kind, "sso");
    assert.equal(statusInfo("Failed: Computer activation required").own, "Failed: Computer activation required");
  });

  await test("login: an unknown status is shown as it is, never as fine", () => {
    const s = statusInfo("Failed: Something New 42");
    assert.equal(s.kind, "other");
    assert.equal(s.ok, false);
    assert.ok(s.words.includes("Failed: Something New 42"));
    assert.equal(statusInfo("").ok, false);
  });

  await test("login: integration and API sign-ins are told apart from a person's browser sign-in", () => {
    assert.equal(howInfo({ type: "Application", subType: "" }).integration, false);
    assert.equal(howInfo({ type: "Application", subType: "" }).how, "Browser sign-in");
    assert.equal(howInfo({ type: "Other Apex API", subType: "SOAP API" }).integration, true);
    assert.equal(howInfo({ type: "Remote Access 2.0", subType: "OAuth JWT Bearer" }).integration, true);
    assert.equal(howInfo({ type: "Remote Access 2.0", subType: "OAuth Refresh Token" }).integration, true);
    assert.equal(howInfo({ type: "Remote Access Client", subType: "OAuth Web Server" }).integration, false);
    assert.equal(howInfo({ type: "SAML Idp Initiated SSO", subType: "" }).how, "Single sign-on");
    assert.equal(howInfo({ type: "Something Else", subType: "" }).how, "Something Else");
  });

  await test("login: sign-ins are sorted newest first", () => {
    const rows = annotateLogins([{ time: "2026-01-01T00:00:00Z", statusText: "Success" }, { time: "2026-03-01T00:00:00Z", statusText: "Invalid Password" }]);
    assert.equal(rows[0].time, "2026-03-01T00:00:00Z");
    assert.equal(rows[0].status.kind, "wrongPassword");
  });

  // ===== login hours and IP ranges =====

  await test("hours: null or empty means none set; minutes after midnight (numbers or text) read as times", () => {
    assert.equal(hoursOf(null), null);
    assert.equal(hoursOf({}), null);
    const d = hoursOf({ ...week("480", "1020") });
    assert.equal(d[3].start, 480);
    assert.equal(dayWords(d[3]).text, "8:00 AM to 5:00 PM");
    assert.equal(clock(0), "12:00 AM");
    assert.equal(clock(780), "1:00 PM");
    assert.equal(dayWords({ start: 0, end: 1440 }).kind, "allDay");
  });

  await test("hours: inside and outside are told in the org's time zone, not UTC", () => {
    const days = hoursOf(week(480, 1020)); // 8:00 to 17:00 in the org's zone
    assert.equal(insideHours(days, new Date("2026-12-09T20:00:00Z"), "America/Los_Angeles").state, "inside"); // 12:00 there
    assert.equal(insideHours(days, new Date("2026-12-10T03:00:00Z"), "America/Los_Angeles").state, "outside"); // 19:00 there
    assert.equal(insideHours(days, new Date("2026-12-09T20:00:00Z"), "UTC").state, "outside", "20:00 UTC is outside 8 to 17");
    assert.deepEqual(zoneParts(new Date("2026-12-09T20:00:00Z"), "America/Los_Angeles"), { day: 3, minutes: 720 });
  });

  await test("hours: start equal to end is CLOSED that day; both null is NO LIMIT; 0 to 1440 is all day (checked with real sign-ins)", () => {
    const days = hoursOf({ ...week("480", "1020"), saturdayStart: "0", saturdayEnd: "0", sundayStart: null, sundayEnd: null, fridayStart: "0", fridayEnd: "1440" });
    assert.equal(dayWords(days[6]).kind, "closed");
    assert.equal(dayWords(days[0]).kind, "noLimit");
    assert.equal(dayWords(days[5]).kind, "allDay");
    assert.equal(dayWords(days[1]).text, "8:00 AM to 5:00 PM");
    assert.equal(insideHours(days, new Date("2026-12-12T20:00:00Z"), "UTC").state, "outside"); // a Saturday: closed
    assert.equal(insideHours(days, new Date("2026-12-13T03:00:00Z"), "UTC").state, "inside"); // a Sunday, no limit, even at 3 AM
    assert.equal(insideHours(days, new Date("2026-12-11T03:00:00Z"), "UTC").state, "inside"); // a Friday, all day
    assert.equal(hoursOf({ ...week(null, null) }), null, "every day null means no hours set");
  });

  await test("hours: only a half-set or unreadable day is unsure, and so is an unknown zone", () => {
    const days = hoursOf({ ...week(480, 1020), saturdayStart: 480, saturdayEnd: null, sundayStart: "abc", sundayEnd: "0" });
    assert.equal(dayWords(days[6]).kind, "unclear");
    assert.equal(dayWords(days[0]).kind, "unclear");
    assert.equal(insideHours(days, new Date("2026-12-12T20:00:00Z"), "UTC").state, "unsure"); // a Saturday
    assert.equal(insideHours(days, new Date("2026-12-13T20:00:00Z"), "UTC").state, "unsure"); // a Sunday
    assert.equal(insideHours(days, NOW, "").state, "unsure");
    assert.equal(insideHours(days, NOW, "Not/AZone").state, "unsure");
    assert.equal(insideHours(null, NOW, "UTC").state, "unsure");
  });

  await test("hours: a window that passes midnight works", () => {
    const days = hoursOf(week(1320, 360)); // 22:00 to 06:00
    assert.equal(insideHours(days, new Date("2026-12-09T23:00:00Z"), "UTC").state, "inside");
    assert.equal(insideHours(days, new Date("2026-12-09T05:00:00Z"), "UTC").state, "inside");
    assert.equal(insideHours(days, new Date("2026-12-09T12:00:00Z"), "UTC").state, "outside");
  });

  await test("ip: an IPv4 address is checked against the ranges; anything else is null", () => {
    const r = [{ start: "198.51.100.0", end: "198.51.100.255" }];
    assert.equal(ipInRanges("198.51.100.7", r), true);
    assert.equal(ipInRanges("203.0.113.9", r), false);
    assert.equal(ipInRanges("2001:db8::1", r), null);
    assert.equal(ipInRanges("203.0.113.9", []), null);
    assert.equal(ipInRanges("300.1.1.1", r), null);
    assert.equal(ipInRanges("203.0.113.9", [{ start: "x", end: "y" }]), null);
  });

  // ===== the headlines =====

  await test("headline: inactive user", () => {
    const r = A("Ines");
    assert.equal(r.headline.key, "inactive");
    assert.match(r.headline.text, /inactive/);
    assert.equal(r.headline.tone, "bad");
    assert.equal(r.link, "user");
  });

  await test("headline: frozen user, with Unfreeze as the next step", () => {
    const r = A("Frank");
    assert.equal(r.headline.key, "frozen");
    assert.match(r.headline.text, /frozen/);
    assert.ok(r.todo.join(" ").includes("Unfreeze"));
  });

  await test("headline: locked out by wrong passwords, ahead of the failed sign-ins", () => {
    const r = A("Lena");
    assert.equal(r.headline.key, "locked");
    assert.match(r.headline.text, /locked out/);
    assert.ok(r.alsoFound.some((t) => /wrong password/i.test(t)), "the failed sign-in is listed as also found");
  });

  await test("headline: IsPasswordLocked wins when the history only says Invalid Password (seen after 10 wrong passwords)", () => {
    const r = A("Lena");
    assert.ok(byName("Lena").logins.rows.every((x) => x.statusText === "Invalid Password"));
    assert.equal(r.headline.key, "locked");
    assert.ok(r.todo.join(" ").includes("Unlock"));
  });

  await test("headline: a system user with no UserLogin row is said so, not 'could not be read'", async () => {
    const r = A("Automated");
    assert.equal(r.headline.key, "system");
    assert.equal(r.headline.text, "This is a system user. Nobody signs in as it.");
    assert.ok(!r.cannotSee.join("\n").includes("frozen or locked out"));
    const api = fakeApi({
      "FROM User WHERE": [{ Id: UID, Name: "Automated Process", Username: "auto@example.com", IsActive: true, UserType: "AutomatedProcess", ProfileId: "00e000000000009AAA", Profile: { Name: "Automated Process" }, LastLoginDate: null }],
      "FROM UserLogin": [],
    });
    const f = await readLoginFacts(api, PICK, { now: NOW });
    assert.equal(f.user.userType, "AutomatedProcess");
    assert.equal(f.userLogin.state, "none");
    assert.equal(analyze(f, { now: NOW, timeZone: TZ }).headline.key, "system");
    // An ordinary user with no row stays "could not be read".
    const g = await readLoginFacts(fakeApi({ "FROM UserLogin": [] }), PICK, { now: NOW });
    assert.equal(g.userLogin.state, "unreadable");
    assert.ok(isSystemUserType("AutomatedProcess") && !isSystemUserType("Standard"));
  });

  await test("headline: program sign-in refusals (security token, SOAP) are never the headline; they go under also found", () => {
    const r = A("Pete");
    assert.equal(r.headline.key, "nothing");
    assert.ok(r.alsoFound.some((t) => /integration or API failed/.test(t)));
    assert.ok(!r.alsoFound.some((t) => /wrong passwords/.test(t)), "no lock warning for refusals that are not wrong passwords");
    // Even when they are the newest rows and the person's sign-in is older.
    assert.ok(byName("Pete").logins.rows.length === 4);
    // And when a person's browser sign-in failed, that stays the headline.
    const f = structuredClone(byName("Pete"));
    f.logins.rows.push({ ...f.logins.rows[2], id: "w", time: new Date(NOW.getTime() - 5 * 60000).toISOString(), statusText: "Invalid Password" });
    assert.equal(analyze(f, { now: NOW, timeZone: TZ }).headline.key, "last-wrongPassword");
  });

  await test("headline: the last attempt had a wrong password", () => {
    const r = A("Walt");
    assert.equal(r.headline.key, "last-wrongPassword");
    assert.match(r.headline.text, /wrong password/i);
    assert.ok(r.todo.join(" ").includes("Reset Password"));
  });

  await test("headline: right now outside login hours (the profile's, in the org's time zone), with the hours listed", () => {
    const r = A("Hana");
    assert.equal(r.headline.key, "hoursNow");
    assert.match(r.headline.text, /outside the login hours/);
    assert.equal(r.link, "profile");
    assert.equal(r.hours.state, "set");
    assert.equal(r.hours.rows.length, 7);
    assert.match(r.hours.text, /America\/Los_Angeles/);
    assert.match(r.hours.text, /outside the login hours/);
  });

  await test("headline: a failed sign-in for login hours is named even when now is inside the hours, and says it was then", () => {
    const f = structuredClone(byName("Hana"));
    f.profile.loginHours = week(0, 1440);
    const r = analyze(f, { now: NOW, timeZone: TZ });
    assert.equal(r.headline.key, "last-hours-ended");
    assert.match(r.headline.text, /outside the login hours then/);
    assert.match(r.headline.text, /Right now is inside the login hours\.$/);
  });

  await test("headline: IP address not allowed, with the ranges and a comparison for the refused address", () => {
    const r = A("Ivan");
    assert.equal(r.headline.key, "last-ip");
    assert.match(r.headline.text, /IP address is not allowed/);
    assert.equal(r.ips.state, "set");
    assert.match(r.ips.note, /outside these ranges/);
    assert.ok(r.todo.join(" ").includes("trusted IP ranges"));
  });

  await test("headline: verification not finished, with the verification history line", () => {
    const r = A("Vera");
    assert.equal(r.headline.key, "last-verification");
    assert.match(r.headline.text, /Verification not finished/i);
    assert.match(r.verificationNote, /InProgress/);
  });

  await test("headline: single sign-on problem points at the identity provider", () => {
    const r = A("Sam");
    assert.equal(r.headline.key, "last-sso");
    assert.ok(r.todo.join(" ").includes("identity provider"));
  });

  await test("headline: a success after the last failure changes the story, and says so", () => {
    const r = A("Fiona");
    assert.equal(r.headline.key, "recovered");
    assert.equal(r.headline.tone, "ok");
    assert.match(r.headline.text, /last sign-in worked/);
    assert.match(r.headline.text, /after a failed attempt/);
    assert.match(r.headline.text, /wrong password/i);
  });

  await test("headline: the recovered headline says only what is known", () => {
    const r = A("Fiona");
    assert.match(r.headline.text, /^We found nothing blocking this user now\. Their last sign-in worked \(.+\), after a failed attempt on .+\(wrong password\)\.$/);
    assert.ok(!/Nothing blocks/.test(r.headline.text));
  });

  await test("headline: one unreadable part with nothing else found says which part", () => {
    const f = structuredClone(byName("Nora"));
    f.profile = { state: "unreadable", loginHours: null, ipRanges: [], raw: "x" };
    const r = analyze(f, { now: NOW, timeZone: TZ });
    assert.equal(r.headline.key, "nothing");
    assert.equal(r.headline.text, "We found nothing in what we could read, but we could not read the profile's login hours and IP ranges.");
    assert.match(r.todo.join(" "), /Setup/);
    const g = structuredClone(byName("Nora"));
    g.userLogin = { state: "unreadable", raw: "x" };
    assert.equal(analyze(g, { now: NOW, timeZone: TZ }).headline.text, "We found nothing in what we could read, but we could not read whether the user is frozen or locked out.");
  });

  await test("headline: a recovered sign-in with an unreadable lock state or profile says so; a definite reason still wins", () => {
    const f = structuredClone(byName("Fiona"));
    f.userLogin = { state: "unreadable", raw: "x" };
    const r = analyze(f, { now: NOW, timeZone: TZ });
    assert.equal(r.headline.key, "recovered");
    assert.notEqual(r.headline.tone, "ok");
    assert.match(r.headline.text, /^We found nothing blocking this user in what we could read, but we could not read whether the user is frozen or locked out\. Their last sign-in worked/);
    const g = structuredClone(byName("Fiona"));
    g.profile = { state: "unreadable", loginHours: null, ipRanges: [], raw: "x" };
    assert.match(analyze(g, { now: NOW, timeZone: TZ }).headline.text, /could not read the profile's login hours and IP ranges\. Their last sign-in worked/);
    const h = structuredClone(byName("Frank"));
    h.logins = { state: "unreadable", rows: [], raw: "x" };
    assert.equal(analyze(h, { now: NOW, timeZone: TZ }).headline.key, "frozen");
  });

  await test("checked: the lock state reads clearly for all four combinations", () => {
    const line = (isFrozen, isPasswordLocked) => {
      const f = structuredClone(byName("Nora"));
      f.userLogin = { state: "read", isFrozen, isPasswordLocked };
      return analyze(f, { now: NOW, timeZone: TZ }).checked.find((c) => /frozen/.test(c));
    };
    assert.equal(line(false, false), "The user is not frozen and not locked out.");
    assert.equal(line(true, false), "The user is frozen, but not locked out.");
    assert.equal(line(false, true), "The user is locked out, but not frozen.");
    assert.equal(line(true, true), "The user is frozen and locked out.");
  });

  await test("system user: login hours, IP ranges and other sign-in parts are not 'could not be read'", async () => {
    const r = A("Automated");
    const all = `${r.cannotSee.join("\n")}\n${r.hours.text}\n${r.ips.text}\n${r.rule.headline}`;
    assert.ok(!/could not be read|could not read/.test(all), all);
    assert.match(r.hours.text, /do not apply to a system user/);
    const queries = [];
    const api = fakeApi({
      "FROM User WHERE": [{ Id: UID, Name: "Automated Process", Username: "auto@example.com", IsActive: true, UserType: "AutomatedProcess", ProfileId: "00e000000000009AAA", Profile: { Name: "Automated Process" }, LastLoginDate: null }],
      "FROM UserLogin": [],
    });
    const q = api.query.bind(api);
    api.query = (soql, o) => { queries.push(soql); return q(soql, o); };
    const f = await readLoginFacts(api, PICK, { now: NOW });
    assert.ok(!queries.some((x) => /FROM Profile|FROM VerificationHistory|FROM PermissionSetAssignment/.test(x)));
    assert.equal(f.problems.length, 0);
    assert.ok(!analyze(f, { now: NOW, timeZone: TZ }).cannotSee.join("\n").match(/could not be read/));
  });

  await test("headline: an old failure behind a success is not the story", () => {
    const f = structuredClone(byName("Fiona"));
    f.logins.rows = f.logins.rows.map((x, i) => (i === 0 ? x : { ...x, time: new Date(NOW.getTime() - (40 + i) * 86400000).toISOString() }));
    assert.equal(analyze(f, { now: NOW, timeZone: TZ }).headline.key, "nothing");
  });

  await test("headline: nothing found says what was checked and what cannot be seen", () => {
    const r = A("Nora");
    assert.equal(r.headline.key, "nothing");
    assert.match(r.headline.text, /found nothing/);
    const checked = r.checked.join("\n");
    assert.match(checked, /active/);
    assert.match(checked, /not frozen/);
    assert.match(checked, /not locked out/);
    assert.match(checked, /Login History/);
    const cannot = r.cannotSee.join("\n");
    assert.match(cannot, /never reach Login History/);
    assert.match(cannot, /"no failed sign-ins" is not proof/);
    assert.match(cannot, /passkey/);
    assert.ok(r.todo.length >= 1);
  });

  await test("headline: parts that could not be read are said, and nothing is shown as fine", () => {
    const r = analyze(byName("Una"), { now: NOW, timeZone: TZ });
    assert.equal(r.headline.key, "unreadable");
    assert.equal(r.headline.text, "We could not read enough to say why this user cannot sign in. We could not read whether the user is frozen or locked out, Login History and the profile's login hours and IP ranges.");
    assert.match(r.todo.join(" "), /admin with more access/);
    const cannot = r.cannotSee.join("\n");
    assert.match(cannot, /frozen or locked out \(that part could not be read\)/);
    assert.match(cannot, /Login History \(it could not be read/);
    assert.match(cannot, /Verification History \(it could not be read/);
    assert.match(cannot, /login hours and IP ranges \(that part could not be read\)/);
    assert.ok(!r.checked.join("\n").match(/not frozen|no login hours|no sign-ins/), "an unreadable part is never listed as checked");
    assert.equal(r.hours.state, "unreadable");
    assert.equal(r.ips.state, "unreadable");
    assert.match(r.rule.headline, /could not read/);
    assert.equal(r.rule.state, "unsure");
  });

  await test("headline: an integration's failures are also found, not the headline, and a person's browser sign-in decides", () => {
    const f = structuredClone(byName("Nora"));
    f.logins.rows = [
      { id: "a", time: "2026-12-09T19:00:00Z", type: "Other Apex API", subType: "SOAP API", statusText: "Invalid Password", ip: "192.0.2.1", application: "N/A", browser: "CURL", platform: "Unknown", country: "US", authMethod: "" },
      { id: "b", time: "2026-12-09T08:00:00Z", type: "Application", subType: "", statusText: "Success", ip: "192.0.2.2", application: "Browser", browser: "Chrome", platform: "Mac", country: "US", authMethod: "" },
    ];
    const r = analyze(f, { now: NOW, timeZone: TZ });
    assert.equal(r.headline.key, "nothing");
    assert.ok(r.alsoFound.some((t) => /integration or API failed/.test(t)));
  });

  await test("headline: several reasons keep the most decisive first and list the rest", () => {
    const f = structuredClone(byName("Frank"));
    f.user.isActive = false;
    const r = analyze(f, { now: NOW, timeZone: TZ });
    assert.equal(r.headline.key, "inactive");
    assert.ok(r.alsoFound.some((t) => /frozen/.test(t)));
  });

  // ===== the sign-in rule (passkey) =====

  await test("rule: a privileged user is named with where the permission comes from, and no dates", () => {
    const rule = signInRule(byName("Paul"));
    assert.equal(rule.state, "yes");
    const text = rule.lines.join("\n");
    assert.match(text, /System Administrator/);
    assert.match(text, /Modify All Data from the permission set group "Platform Admin Group"/);
    assert.match(text, /no other choice/);
    assert.match(text, /extension from Salesforce/);
    assert.match(text, /cannot see whether your org has one/);
    assert.match(text, /identity provider must send/);
    assert.match(text, /005388907/);
    assert.ok(!/\b(20\d\d|January|February|March|April|May|June|July|August|September|October|November|December)\b/.test(rule.headline + text), "no enforcement dates");
  });

  await test("rule: a clone of System Administrator is recognised by its permissions only, and says so", () => {
    const f = structuredClone(byName("Nora"));
    f.grants = { state: "read", sysAdminProfile: false, items: [{ perm: "Author Apex", label: "Author Apex", via: { kind: "profile", label: "Admin Clone" } }] };
    const rule = signInRule(f);
    assert.equal(rule.state, "yes");
    assert.match(rule.lines.join("\n"), /cloned from System Administrator cannot be recognised/);
    assert.match(rule.lines.join("\n"), /Author Apex from the profile "Admin Clone"/);
  });

  await test("rule: a user without those permissions is not privileged, and the page does not claim more", () => {
    const rule = signInRule(byName("Nora"));
    assert.equal(rule.state, "no");
    assert.match(rule.headline, /does not look privileged/);
    assert.match(rule.lines.join("\n"), /other sign-in rules .* are not read here/);
  });

  // ===== the copy for a ticket =====

  const copy = (n) => { const f = byName(n); return copyText(f, analyze(f, { now: NOW, timeZone: TZ }), { orgName: "Demo org", now: NOW, timeZone: TZ }); };

  await test("copy: plain text with the user, the reason, what to do and what cannot be seen", () => {
    const t = copy("Walt");
    assert.match(t, /^Why can't this user log in\?/);
    assert.match(t, /User: Walt Wrong \(walt\.wrong@example\.com\), profile Standard User/);
    assert.match(t, /Reason: The last sign-in attempt failed/);
    assert.match(t, /What to do:\n- /);
    assert.match(t, /Salesforce's status text: Invalid Password/);
    assert.match(t, /Cannot be seen:/);
    assert.match(t, /Checked: Dec 9, 2026, 8:00 PM UTC/);
  });

  await test("copy: no IP address unless the reason is the IP address", () => {
    for (const n of ["Ines", "Frank", "Lena", "Walt", "Hana", "Vera", "Sam", "Fiona", "Nora", "Paul", "Una", "Automated", "Pete"]) {
      assert.ok(!/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/.test(copy(n)), `${n}: no IP address in the copied text`);
    }
    assert.match(copy("Ivan"), /Address that was refused: 203\.0\.113\.9/);
  });

  await test("copy: the hours are copied only when they are the reason; a read that failed is said", () => {
    assert.match(copy("Hana"), /Monday: /);
    assert.ok(!/Monday: /.test(copy("Nora")));
    assert.match(copy("Una"), /could not be read/);
  });

  await test("copy: copyWithFallback answers plainly when the clipboard fails", async () => {
    assert.deepEqual(await copyWithFallback("x", { writeText: async () => {} }), { copied: true });
    assert.deepEqual(await copyWithFallback("x", { writeText: async () => { throw new Error("no"); } }), { copied: false });
    assert.deepEqual(await copyWithFallback("x", null), { copied: false });
  });

  // ===== the reader =====

  await test("reader: every query is a SELECT, the profile read is one row through Tooling, and the user comes first", async () => {
    const api = fakeApi();
    const facts = await readLoginFacts(api, PICK, { now: NOW });
    assert.equal(facts.schema, FACTS_SCHEMA);
    assert.ok(api.seen.every((q) => /^SELECT /.test(q.soql)), "SELECT only");
    assert.match(api.seen[0].soql, /FROM User WHERE Id = '005000000000099AAA'/);
    const prof = api.seen.filter((q) => /FROM Profile/.test(q.soql));
    assert.equal(prof.length, 1);
    assert.equal(prof[0].tooling, true);
    assert.equal(prof[0].soql, "SELECT Id, Metadata FROM Profile WHERE Id = '00e000000000009AAA'");
    assert.equal(api.seen.filter((q) => q.tooling).length, 1);
    assert.equal(facts.orgTimeZone, "America/Los_Angeles");
    assert.equal(facts.user.profile, "Standard User");
    assert.equal(facts.logins.rows[0].statusText, "Success");
    assert.equal(facts.profile.state, "read");
    assert.equal(facts.profile.loginHours, null);
    assert.deepEqual(facts.problems, []);
  });

  await test("reader: the query texts name the fields from the issue", () => {
    const q = loginHistoryQuery(UID);
    for (const f of ["UserId = '005000000000099AAA'", "LoginTime", "LoginType", "LoginSubType", "SourceIp", "Status", "Application", "Browser", "Platform", "AuthMethodReference", "CountryIso", "ORDER BY LoginTime DESC LIMIT 50"]) assert.ok(q.includes(f), f);
    assert.equal(userLoginQuery(UID), "SELECT UserId, IsFrozen, IsPasswordLocked FROM UserLogin WHERE UserId = '005000000000099AAA'");
    const v = verificationQuery(UID);
    for (const f of ["VerificationTime", "VerificationMethod", "Activity", "Status", "Policy", "LoginHistoryId", "Remarks", "LIMIT 20"]) assert.ok(v.includes(f), f);
    assert.match(assignmentQuery(UID), /PermissionSet\.PermissionsModifyAllData.*PermissionSet\.PermissionsAuthorApex/);
    assert.ok(!/ExpirationDate/.test(assignmentQuery(UID, false)));
    assert.equal(profileQuery("00eX"), "SELECT Id, Metadata FROM Profile WHERE Id = '00eX'");
  });

  await test("reader: lock state, hours, IP ranges and sign-ins are read into facts", async () => {
    const api = fakeApi({
      "FROM UserLogin": [{ UserId: UID, IsFrozen: true, IsPasswordLocked: true }],
      "FROM Profile": [{ Id: "x", Metadata: { loginHours: { mondayStart: 480, mondayEnd: 1020 }, loginIpRanges: [{ startAddress: "10.0.0.0", endAddress: "10.0.0.255", description: "Office" }] } }],
    });
    const f = await readLoginFacts(api, PICK, { now: NOW });
    assert.deepEqual(f.userLogin, { state: "read", isFrozen: true, isPasswordLocked: true });
    assert.equal(f.profile.loginHours.mondayStart, 480);
    assert.deepEqual(f.profile.ipRanges, [{ start: "10.0.0.0", end: "10.0.0.255", description: "Office" }]);
    assert.equal(analyze(f, { now: NOW, timeZone: TZ }).headline.key, "frozen");
  });

  await test("reader: where the privileged permission comes from (profile, set, group), expired and revoked ones left out", async () => {
    const perm = (o) => ({ Label: "x", Type: "Regular", IsOwnedByProfile: false, Profile: null, PermissionsModifyAllData: false, PermissionsViewAllData: false, PermissionsCustomizeApplication: false, PermissionsAuthorApex: false, ...o });
    const api = fakeApi({
      "FROM PermissionSetAssignment": [
        { PermissionSetId: "0PS1", PermissionSetGroupId: null, IsActive: true, IsRevoked: false, ExpirationDate: null, PermissionSet: perm({ Label: "X", IsOwnedByProfile: true, Profile: { Name: "System Administrator" }, PermissionsModifyAllData: true }) },
        { PermissionSetId: "0PS2", PermissionSetGroupId: "0PG2", IsActive: true, IsRevoked: false, ExpirationDate: null, PermissionSet: perm({ Label: "Dev Group", Type: "Group", PermissionsAuthorApex: true }) },
        { PermissionSetId: "0PS3", PermissionSetGroupId: null, IsActive: true, IsRevoked: false, ExpirationDate: "2020-01-01T00:00:00Z", PermissionSet: perm({ Label: "Old Set", PermissionsViewAllData: true }) },
        { PermissionSetId: "0PS4", PermissionSetGroupId: null, IsActive: false, IsRevoked: true, ExpirationDate: null, PermissionSet: perm({ Label: "Revoked Set", PermissionsCustomizeApplication: true }) },
        { PermissionSetId: "0PS5", PermissionSetGroupId: null, IsActive: true, IsRevoked: false, ExpirationDate: null, PermissionSet: perm({ Label: "Session Set", Type: "Session", PermissionsViewAllData: true }) },
        { PermissionSetId: "0PS6", PermissionSetGroupId: null, IsActive: true, IsRevoked: false, ExpirationDate: null, PermissionSet: perm({ Label: "Plain Set", PermissionsCustomizeApplication: true }) },
      ],
    });
    const g = (await readLoginFacts(api, PICK, { now: NOW })).grants;
    assert.equal(g.sysAdminProfile, true);
    assert.deepEqual(g.items.map((i) => `${i.perm}|${i.via.kind}|${i.via.label}`), [
      "Modify All Data|profile|System Administrator", "Author Apex|group|Dev Group", "Customize Application|set|Plain Set",
    ]);
    assert.ok(g.notes.some((n) => /Session Set/.test(n)));
  });

  await test("reader: assignment dates the org refuses are left off and the read tried again", async () => {
    let n = 0;
    const api = fakeApi();
    const base = api.query.bind(api);
    api.query = async (soql, o) => {
      if (/FROM PermissionSetAssignment/.test(soql) && /IsRevoked/.test(soql)) { n++; throw Object.assign(new Error("No such column 'IsRevoked'"), { errorCode: "INVALID_FIELD" }); }
      return base(soql, o);
    };
    const f = await readLoginFacts(api, PICK, { now: NOW });
    assert.equal(n, 1);
    assert.equal(f.grants.state, "read");
  });

  await test("reader: each part that cannot be read becomes unreadable with its raw text; the page never shows it as fine", async () => {
    const refuse = (m) => Object.assign(new Error(m), { errorCode: "INSUFFICIENT_ACCESS" });
    const api = fakeApi({
      "FROM UserLogin": refuse("no UserLogin"), "FROM LoginHistory": refuse("no LoginHistory"), "FROM VerificationHistory": new Error("sObject type 'VerificationHistory' is not supported"),
      "FROM Profile": refuse("no Profile"), "FROM Organization": refuse("no org"), "FROM PermissionSetAssignment": refuse("no assignments"),
    });
    const f = await readLoginFacts(api, PICK, { now: NOW });
    for (const k of ["userLogin", "logins", "verifications", "profile", "grants"]) assert.equal(f[k].state, "unreadable", k);
    assert.equal(f.orgTimeZone, "");
    assert.equal(f.problems.length, 6);
    assert.ok(f.problems.every((p) => p.raw));
    const r = analyze(f, { now: NOW, timeZone: TZ });
    assert.equal(r.headline.key, "unreadable");
    assert.ok(r.cannotSee.length >= 5);
    assert.ok(!r.checked.some((c) => /not frozen|no login hours/.test(c)));
  });

  await test("reader: an empty Login History is said, and an unreadable org time zone makes login hours unsure", async () => {
    const api = fakeApi({
      "FROM LoginHistory": [], "FROM Organization": new Error("no org"),
      "FROM Profile": [{ Id: "x", Metadata: { loginHours: { mondayStart: 480, mondayEnd: 1020, wednesdayStart: 480, wednesdayEnd: 1020 }, loginIpRanges: [] } }],
    });
    const f = await readLoginFacts(api, PICK, { now: NOW });
    const r = analyze(f, { now: NOW, timeZone: TZ });
    assert.ok(r.checked.some((c) => /no sign-ins of this user were found/.test(c)));
    assert.equal(r.hours.nowState, "unsure");
    assert.equal(r.headline.key, "nothing", "unsure hours are not a reason");
    assert.match(r.hours.text, /cannot tell whether right now is inside/);
  });

  await test("reader: a user who is not found and a bad Id are plain errors; a 401 is passed on", async () => {
    await assert.rejects(readLoginFacts(fakeApi({ "FROM User WHERE": [] }), PICK), (e) => e instanceof PlainError && /could not be found/.test(e.message));
    await assert.rejects(readLoginFacts(fakeApi(), { id: "bad id" }), (e) => e instanceof PlainError);
    const e401 = Object.assign(new Error("Your Salesforce session has expired."), { status: 401 });
    await assert.rejects(readLoginFacts(fakeApi({ "FROM LoginHistory": e401 }), PICK), (e) => e.status === 401);
    assert.equal(errorWords(e401, "x").message, "Your Salesforce session has expired.");
    assert.deepEqual(errorWords(new TypeError("boom"), "Could not read."), { message: "Could not read.", raw: "boom" });
    assert.match(connectErrorWords(new SessionLookupError(""), "x.my.salesforce.com").message, /No Salesforce session found for x\.my\.salesforce\.com/);
  });

  // ===== links and times =====

  await test("links: Setup addresses only for a Salesforce host and matching Id prefixes", () => {
    assert.equal(setupUrl("acme.my.salesforce.com", "user", "005000000000099AAA"), "https://acme.my.salesforce.com/lightning/setup/ManageUsers/page?address=%2F005000000000099AAA%3Fnoredirect%3D1%26isUserEntityOverride%3D1");
    assert.equal(setupUrl("acme.my.salesforce.com", "profile", "00e000000000009AAA"), "https://acme.my.salesforce.com/lightning/setup/EnhancedProfiles/page?address=%2F00e000000000009AAA");
    assert.equal(setupUrl("evil.example.com", "user", "005000000000099AAA"), null);
    assert.equal(setupUrl("acme.my.salesforce.com/x", "user", "005000000000099AAA"), null);
    assert.equal(setupUrl("acme.my.salesforce.com", "user", "00e000000000009AAA"), null);
    assert.equal(setupUrl("acme.my.salesforce.com", "profile", "005000000000099AAA"), null);
    assert.equal(setupUrl("acme.my.salesforce.com", "user", "x"), null);
  });

  await test("times: a time always carries its time zone", () => {
    assert.equal(whenStamp(NOW, "UTC"), "Dec 9, 2026, 8:00 PM UTC");
    assert.match(whenStamp(NOW, "America/Los_Angeles"), /12:00 PM PST/);
  });

  // ===== demo =====

  await test("demo: covers every case in the brief, and every user answers", () => {
    const names = Object.values(demo.facts).map((f) => f.user.name);
    for (const n of ["Ines", "Frank", "Lena", "Walt", "Hana", "Ivan", "Vera", "Sam", "Fiona", "Nora", "Paul", "Una", "Automated", "Pete"]) assert.ok(names.some((x) => x.startsWith(n)), n);
    assert.equal(demo.users.length, 14);
    assert.equal(demo.users.filter((u) => !u.isActive).length, 1);
    const keys = Object.values(demo.facts).map((f) => analyze(f, { now: NOW, timeZone: TZ }).headline.key);
    for (const k of ["inactive", "frozen", "locked", "last-wrongPassword", "hoursNow", "last-ip", "last-verification", "last-sso", "recovered", "nothing", "system"]) assert.ok(keys.includes(k), k);
    assert.equal(demo.hints.length, 14);
    const seen = new Set(Object.values(demo.facts).flatMap((f) => f.logins.rows.map((x) => x.statusText)));
    for (const t of ["Success", "Invalid Password", "Restricted Time", "Restricted IP", "Failed: Computer activation required", "Failed: API security token required", "Failed: SOAP Login Disabled"]) assert.ok(seen.has(t), `demo uses the real text ${t}`);
  });

  await test("demo: the hours case is outside the hours at any time of day", () => {
    for (const iso of ["2026-12-09T00:30:00Z", "2026-12-09T07:10:00Z", "2026-12-09T20:00:00Z", "2026-12-09T23:45:00Z", "2026-12-09T06:59:00Z"]) {
      const now = new Date(iso);
      const hana = Object.values(demoModel(now).facts).find((x) => x.user.name.startsWith("Hana"));
      assert.equal(analyze(hana, { now, timeZone: TZ }).headline.key, "hoursNow", iso);
    }
  });

  // ===== registration, files and the read-only guards =====

  await test("login-check: registered after 'Where does a user get this permission?' with the exact feedback label", () => {
    const i = TOOLS.findIndex((t) => t.id === "login-check");
    assert.ok(i > 0);
    assert.equal(TOOLS[i - 1].id, "who-grants");
    assert.equal(TOOLS[i].page, "tools/login-check/login-check.html");
    assert.equal(TOOLS[i].title, "Why can't this user log in?");
    assert.ok(!TOOLS[i].group, "a normal tool, not a developer tool");
    assert.equal(FEEDBACK_TOOLS.login, "Why can't this user log in? (extension)");
    for (const f of ["bug.yml", "enhancement.yml"]) assert.ok(read(path.join(here, "../..", ".github/ISSUE_TEMPLATE", f)).replace(/\r\n/g, "\n").includes("- Why can't this user log in? (extension)\n"), f);
    assert.ok(read(ext("tools/login-check/login-check.js")).includes("FEEDBACK_TOOLS.login"));
  });

  await test("login-check: the page, its files and the guards (no innerHTML, no storage, SELECT only, no import from another tool)", () => {
    const html = read(ext("tools/login-check/login-check.html"));
    assert.ok(html.includes("<title>Why can't this user log in?</title>"));
    assert.ok(html.includes('id="feedback"') && html.includes("../../shared/pack.css") && html.includes("../../shared/user-picker.css"));
    for (const id of ["failedOnly", "copy", "headline", "loginTable", "ruleHeadline"]) assert.ok(html.includes(`id="${id}"`), id);
    for (const f of ["login-check.js", "login-check-read.js", "login-check-logic.js"]) {
      const s = read(ext("tools/login-check", f));
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "new Function", "localStorage", "chrome.storage", "sessionStorage"]) assert.ok(!s.includes(bad), `${f} uses ${bad}`);
      assert.ok(s.startsWith("// Copyright (c) 2026 Sean R Fulton"), f);
      assert.ok(!/from\s+["']\.\.\/(?!\.\.\/shared\/)[a-z-]+\//.test(s), `${f} imports from another tool`);
    }
    const rd = read(ext("tools/login-check/login-check-read.js")).replace(/\/\/.*$/gm, "");
    assert.ok(!/method:\s*["'](POST|PUT|PATCH|DELETE)/i.test(rd) && !/["'`]\s*(INSERT|UPDATE|DELETE|UPSERT)\b/.test(rd));
  });

  await test("login-check: the visible text is plain words (no PSG, no snapshot)", () => {
    const visible = [read(ext("tools/login-check/login-check.html")), read(ext("tools/login-check/login-check.js")), JSON.stringify(demo.hints)].join("\n");
    assert.ok(!/\bPSGs?\b/.test(visible) && !/snapshot/i.test(visible));
  });

  // ===== the rule: never claim more than was read =====

  await test(`login-check: every combination of what could be read keeps the rule (${loginCombos().length} combinations)`, () => {
    const all = loginCombos();
    assert.equal(all.length, 2 * LOCKS.length * PROFILES.length * 2 * HISTORIES.length);
    const seen = new Set();
    for (const c of all) seen.add(checkCombo(c).r.headline.key);
    for (const k of ["inactive", "frozen", "locked", "hoursNow", "last-wrongPassword", "last-locked-ended", "last-inactive-ended", "last-frozen-ended", "last-hours-ended", "recovered", "unreadable", "nothing"]) assert.ok(seen.has(k), `no combination reached ${k}`);
    console.log(`       (${all.length} combinations checked)`);
  });

  await test("login-check: a reason from the history does not hide an unreadable lock state, and a definite reason names it too", () => {
    const { r, copy: text } = checkCombo(loginCombos().find((x) => x.name === "active/unreadable/noHours/tz/wrongPassword"));
    assert.match(r.headline.text, /We could not read whether the user is frozen or locked out, so there may be another reason\.$/);
    assert.match(r.todo.join(" "), /Setup whether the user is frozen or locked out/);
    assert.ok(text.includes("so there may be another reason"));
    const d = checkCombo(loginCombos().find((x) => x.name === "inactive/unreadable/noHours/tz/success")).r;
    assert.match(d.headline.text, /This user is inactive, so they cannot sign in\. We could not read whether the user is frozen or locked out, so there may be a second reason\./);
  });

  await test("login-check: login hours that cannot be judged are a part that could not be read", () => {
    const r = checkCombo(loginCombos().find((x) => x.name === "active/free/inside/no-tz/success")).r;
    assert.match(r.headline.text, /We could not tell whether now is inside the profile's login hours, because the org's time zone could not be read\./);
    assert.ok(r.cannotSee.some((t) => /Whether now is inside the profile's login hours/.test(t)));
    assert.ok(!r.checked.some((t) => /not clear/.test(t)));
  });

  await test("login-check: a lock or a restriction that has ended since the last refused sign-in is said so", () => {
    const { r, copy: text } = checkCombo(loginCombos().find((x) => x.name === "active/free/noHours/tz/locked"));
    assert.match(r.headline.text, /^The last sign-in was refused because the account was locked out \(.+\)\. The lock has ended since\.$/);
    assert.match(r.todo.join(" "), /try again now/);
    assert.match(r.todo.join(" "), /Reset Password/);
    assert.ok(text.includes("The lock has ended since."));
    const h = checkCombo(loginCombos().find((x) => x.name === "active/free/inside/tz/hours")).r;
    assert.match(h.headline.text, /outside the login hours then .*Right now is inside the login hours\.$/);
  });
}

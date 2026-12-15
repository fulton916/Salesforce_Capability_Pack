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
  RECENT_DAYS, agoWords, annotateLogins, hoursOf, dayWords, insideHours, ipInRanges, signInRule, PASSKEY_POINTER, analyze, copyText, copyWithFallback, demoModel,
  setupUrl, whenStamp, isSystemUserType, clock, zoneParts, errorWords, PlainError, connectErrorWords, SessionLookupError, FACTS_SCHEMA,
} from "../tools/login-check/login-check-logic.js";
import { statusInfo, howInfo } from "../shared/login-words.js";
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
const HISTORIES = ["none", "success", "recovered", ...Object.keys(FAIL_TEXT), "programOnly", "programWrongPassword", "programSuccess", "backgroundOnly", "backgroundFailed", "backgroundNewerSuccess", "programAndBackground", "uiPasswordFailure", "oauthPersonFailure", "oldWrongPassword", "oldHours", "unreadable"];
const LOCKS = ["unreadable", "free", "frozen", "locked", "both"];
const PROFILES = ["noHours", "inside", "outside", "unclearDay", "unreadable"];

const BG_ROW = { type: "Remote Access 2.0", subType: "Internal Salesforce Authentication", application: "Salesforce Mobile", browser: "", platform: "" };
function historyFacts(h) {
  if (h === "unreadable") return { state: "unreadable", rows: [], raw: "denied" };
  let rows = [];
  if (h === "success") rows = [mkRow(60)];
  else if (h === "recovered") rows = [mkRow(60), mkRow(2880, { statusText: "Invalid Password" })];
  else if (FAIL_TEXT[h]) rows = [mkRow(30, { statusText: FAIL_TEXT[h], ...(h === "sso" ? { type: "SAML Idp Initiated SSO" } : {}) }), mkRow(3000)];
  else if (h === "programOnly") rows = [mkRow(30, { type: "Other Apex API", subType: "SOAP API", statusText: "Failed: SOAP Login Disabled" })];
  else if (h === "programWrongPassword") rows = [mkRow(30, { type: "Other Apex API", subType: "SOAP API", statusText: "Invalid Password" }), mkRow(90, { type: "Other Apex API", subType: "SOAP API", statusText: "Invalid Password" })];
  else if (h === "programSuccess") rows = [mkRow(30, { type: "Remote Access 2.0", subType: "OAuth JWT Bearer" })];
  else if (h === "backgroundOnly") rows = [mkRow(30, BG_ROW)];
  else if (h === "backgroundFailed") rows = [mkRow(30, { ...BG_ROW, statusText: "Invalid Password" })];
  else if (h === "backgroundNewerSuccess") rows = [mkRow(10, BG_ROW), mkRow(90, { statusText: "Invalid Password" }), mkRow(3000)];
  else if (h === "programAndBackground") rows = [mkRow(30, BG_ROW), mkRow(40, { type: "Other Apex API", subType: "SOAP API", statusText: "Invalid Password" })];
  else if (h === "uiPasswordFailure") rows = [mkRow(30, { subType: "UI Username-Password", statusText: "Invalid Password" }), mkRow(3000)];
  else if (h === "oauthPersonFailure") rows = [mkRow(30, { type: "Remote Access 2.0", subType: "OAuth Web Server", application: "Test App", statusText: "Invalid Password" }), mkRow(3000)];
  else if (h === "oldWrongPassword") rows = [mkRow(8 * 1440, { statusText: "Invalid Password" }), mkRow(9 * 1440)];
  else if (h === "oldHours") rows = [mkRow(40 * 1440, { statusText: FAIL_TEXT.hours }), mkRow(41 * 1440)];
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
  // (4b) a state that holds now is not followed by "may not be the reason now"; the same advice is never given twice
  if (/may not be the reason now/.test(top) && (frozen || locked || !c.active || hoursOutside)) fail("'may not be the reason now' while a reason holds now");
  if (r.todo.filter((t) => /^Ask them to try/.test(t)).length > 1) fail("asks them to try more than once");
  if (r.todo.some((t) => /^Ask them to try to sign in now/.test(t)) && r.todo.some((t) => /Ask them to try (their password )?again/.test(t))) fail("asks them to try twice in different words");
  // (5) What to do is never empty
  if (!r.todo.length || r.todo.some((t) => !String(t).trim())) fail("What to do is empty");
  // (6) a program's sign-ins are never the person's: no last failure or success, no "their last sign-in worked"
  const notPersonOnly = ["programOnly", "programWrongPassword", "programSuccess", "backgroundOnly", "backgroundFailed", "programAndBackground"].includes(c.hist);
  if (c.hist === "backgroundNewerSuccess") {
    if (!r.lastFailure || r.lastFailure.status.kind !== "wrongPassword") fail("the person's failure was lost behind a newer background success");
    if (r.headline.key === "recovered" || r.headline.key === "nothing") fail("a background success hid the person's failure");
    if (!r.logins.some((x) => x.role === "background")) fail("the background row is not tagged");
  } else if (c.hist === "uiPasswordFailure" || c.hist === "oauthPersonFailure") {
    if (!r.lastFailure || r.lastFailure.role !== "person") fail("a person's failure was hidden as a program's");
  } else if (notPersonOnly) {
    if (r.lastFailure || r.lastSuccess) fail("a program row became the person's last failure or success");
    if (/Their last sign-in worked|last sign-in attempt failed/i.test(r.headline.text) || (["programOnly", "nothing"].includes(r.headline.key) && /wrong password/i.test(r.headline.text))) fail("a program row was blamed on the person");
    if (r.headline.key === "recovered" || r.headline.key.startsWith("last-")) fail("a program row became the reason");
    if (r.headline.key === "programOnly") {
      if (!/No sign-in by this person was found in the \d+ sign-in rows? read/.test(r.headline.text)) fail("program-only headline lacks the plain statement");
      if (/reset/i.test(r.todo.join(" "))) fail("advice to reset the user's password for a program's failure");
      if (!/fix the password or token saved in that program/.test(r.todo.join(" ")) && c.hist === "programWrongPassword") fail("no advice for the program");
      const head = r.headline.text.split(", so we cannot")[0];
      if (c.hist.startsWith("background") && /by a program|Programs signing/.test(r.headline.text)) fail("background rows called a program");
      if (c.hist === "programAndBackground" && !/1 by a program, 1 background sign-in by Salesforce itself/.test(head)) fail("mixed rows are not described as they are");
      if (/all are by a program/.test(head) && r.logins.some((x) => x.role !== "program")) fail("'all are by a program' with background rows among them");
    }
  } else if (c.hist === "oldWrongPassword" || c.hist === "oldHours") {
    const stale = r.headline.key.startsWith("last-");
    if (stale && !/\d+ (days?|weeks?|months?) ago/.test(r.headline.text)) fail("an old failure without how long ago");
    if (stale && !/Login History shows no sign-in attempt by this person since, so this may not be the reason now/.test(r.headline.text)) fail("an old failure presented as current");
    if (stale && !/^Ask them to try to sign in now/.test(r.todo[0])) fail("an old failure does not start with try now");
    if (stale && r.headline.tone === "bad") fail("an old failure has the bad tone");
  }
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
    assert.ok(r.alsoFound.some((t) => /by a program .* failed/.test(t)));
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
    assert.ok(r.alsoFound.some((t) => /by a program .* failed/.test(t)));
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
    for (const n of ["Ines", "Frank", "Lena", "Walt", "Hana", "Vera", "Sam", "Fiona", "Nora", "Paul", "Una", "Automated", "Pete", "Olga", "Pam"]) {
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
    assert.equal(userLoginQuery(UID), "SELECT Id, UserId, IsFrozen, IsPasswordLocked FROM UserLogin WHERE UserId = '005000000000099AAA'");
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
    for (const n of ["Ines", "Frank", "Lena", "Walt", "Hana", "Ivan", "Vera", "Sam", "Fiona", "Nora", "Paul", "Una", "Automated", "Pete", "Olga", "Pam", "Bram"]) assert.ok(names.some((x) => x.startsWith(n)), n);
    assert.equal(demo.users.length, 23);
    assert.equal(demo.users.filter((u) => !u.isActive).length, 2);
    const keys = Object.values(demo.facts).map((f) => analyze(f, { now: NOW, timeZone: TZ }).headline.key);
    for (const k of ["inactive", "frozen", "locked", "last-wrongPassword", "hoursNow", "last-ip", "last-verification", "last-sso", "recovered", "nothing", "system"]) assert.ok(keys.includes(k), k);
    assert.equal(demo.hints.length, 18);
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

  await test("login-check: registered after 'Compare profiles, permission sets or groups' with the exact feedback label", () => {
    const i = TOOLS.findIndex((t) => t.id === "login-check");
    assert.ok(i > 0);
    assert.equal(TOOLS[i - 1].id, "compare-groups");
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

  await test("login-check page: list stays closed on load, demo fold closed with its count, sticky header, footer, reason, shared org line", () => {
    const html = read(ext("tools/login-check/login-check.html")), js = read(ext("tools/login-check/login-check.js")), css = read(ext("tools/login-check/login-check.css"));
    assert.match(html, /<header class="top sticky">/);
    assert.match(html, /id="footer">Read-only unless you turn on changes in Settings\.</);
    assert.match(html, /<details class="demo-try" id="demoHints" hidden>/, "the demo help is the shared closed fold");
    assert.ok(!/<details class="demo-try"[^>]*\sopen/.test(html));
    assert.ok(html.indexOf('id="demoHints"') > html.indexOf('id="panelUser"'), "the fold is inside the Choose the user panel");
    assert.match(js, /Things to try in this demo \(\$\{state\.demo\.hints\.length\}\)/, "the count comes from the hints");
    assert.match(js, /makeCombo\(/);
    assert.match(js, /render: renderUser/);
    assert.match(js, /empty: USER_NOT_FOUND/);
    assert.match(js, /combo\.focusQuietly\(\)/);
    assert.ok(!/\binput\.focus\(\)/.test(js), "no plain focus that would open the list");
    assert.match(js, /setDisabledReason\(\$\("#find"\)/);
    assert.match(js, /Choose a user first\./);
    assert.match(js, /Choose a user from the list, not typed text\./);
    assert.match(js, /from "\.\.\/\.\.\/shared\/org-line\.js"/);
    assert.match(js, /showDemoOrg\(\$\("#org"\)\)/);
    assert.ok(!/function orgKind|function showOrg\(o, host, via\)/.test(js), "no page-own org line");
    assert.ok(!/\.setup-link\s*\{/.test(css), "the shared .setup-link rule is used");
    assert.ok(!demo.hints.some((h) => /changes=1/.test(h)), "no address-bar wording in the hints");
    assert.equal(demo.hints.length, 18);
  });

  await test("login-check: the visible text is plain words (no PSG, no snapshot)", () => {
    const visible = [read(ext("tools/login-check/login-check.html")), read(ext("tools/login-check/login-check.js")), JSON.stringify(demo.hints)].join("\n");
    assert.ok(!/\bPSGs?\b/.test(visible) && !/snapshot/i.test(visible));
  });

  // ===== a program's sign-in is not the person's; an old failure is not today's problem =====

  const DAY = 86400000;
  const PROG = { type: "Other Apex API", subType: "SOAP API", application: "N/A", browser: "CURL", platform: "Unknown" };
  const at = (ms, o = {}) => mkRow(0, { time: new Date(NOW.getTime() - ms).toISOString(), id: `0Yc${ms}`, ...o });
  const withRows = (rows, over = {}) => {
    const f = structuredClone(byName("Nora"));
    f.logins = { state: "read", limit: 50, rows };
    return Object.assign(f, over);
  };
  const an = (f, now = NOW) => analyze(f, { now, timeZone: TZ });

  await test("login-check: only program rows failing is never blamed on the person, and the answer says so plainly", () => {
    const f = withRows([at(20 * 60000, { ...PROG, statusText: "Invalid Password" }), at(50 * 60000, { ...PROG, statusText: "Invalid Password" })]);
    const r = an(f);
    assert.equal(r.headline.key, "programOnly");
    assert.equal(r.lastFailure, null);
    assert.equal(r.lastSuccess, null);
    assert.equal(r.primaryRow, null);
    assert.equal(r.headline.text, "No sign-in by this person was found in the 2 sign-in rows read (all are by a program), so we cannot say why they cannot log in. Programs signing in as this user did fail (2 of 2).");
    assert.ok(!/wrong password|last sign-in attempt failed/i.test(r.headline.text));
    assert.match(r.todo.join("\n"), /Ask the person exactly what they see/);
    assert.match(r.todo.join("\n"), /fix the password or token saved in that program/);
    assert.ok(!/reset/i.test(r.todo.join(" ")), "no advice to reset the user's password");
    assert.ok(r.alsoFound.some((t) => /2 sign-ins by a program .* failed in the last 7 days/.test(t) && /Repeated wrong passwords from a program can lock this user too/.test(t)));
    const copy = copyText(f, r, { now: NOW, timeZone: TZ, orgName: "O" });
    assert.ok(copy.includes(r.headline.text) && copy.includes("fix the password or token saved in that program") && !/Salesforce's status text/.test(copy));
    assert.equal(r.ips.state, "none");
  });

  await test("login-check: only program rows succeeding says no sign-in by the person was found, and that programs did not fail", () => {
    const r = an(withRows([at(60000, { type: "Remote Access 2.0", subType: "OAuth JWT Bearer" })]));
    assert.equal(r.headline.key, "programOnly");
    assert.equal(r.headline.text, "No sign-in by this person was found in the 1 sign-in row read (it is by a program), so we cannot say why they cannot log in. Programs signing in as this user did not fail in these rows.");
    assert.equal(r.lastSuccess, null);
    assert.ok(!/worked/.test(r.headline.text) && !/fix the password or token/.test(r.todo.join(" ")));
    assert.deepEqual(r.alsoFound, []);
  });

  await test("login-check: program rows at the list's limit say older sign-ins by the person may exist", () => {
    const rows = Array.from({ length: 3 }, (_, i) => at((i + 1) * 60000, { ...PROG, statusText: "Failed: SOAP Login Disabled" }));
    const f = withRows(rows);
    f.logins.limit = 3;
    assert.match(an(f).headline.text, /The list is at its limit of 3 rows, so older sign-ins by the person may exist\.$/);
    f.logins.limit = 4;
    assert.ok(!/limit/.test(an(f).headline.text));
  });

  await test("login-check: mixed rows, a program's newer failure never replaces the person's own history", () => {
    // The person's last sign-in worked; a newer program failure is only "also found".
    const ok = an(withRows([at(60000, { ...PROG, statusText: "Invalid Password" }), at(3600000)]));
    assert.equal(ok.headline.key, "nothing");
    assert.equal(ok.lastSuccess.id, `0Yc3600000`);
    assert.ok(ok.alsoFound.some((t) => /by a program/.test(t)));
    // The person's last sign-in failed; a newer program success does not hide it, and a program's failure is not theirs.
    const bad = an(withRows([at(60000, { type: "Remote Access 2.0", subType: "OAuth JWT Bearer" }), at(3600000, { statusText: "Invalid Password" })]));
    assert.equal(bad.headline.key, "last-wrongPassword");
    assert.equal(bad.lastFailure.id, "0Yc3600000");
    // A program's failure inside a person's recovered story is not "their last failure".
    const rec = an(withRows([at(60000), at(2 * 3600000, { ...PROG, statusText: "Invalid Password" })]));
    assert.equal(rec.headline.key, "nothing");
    assert.equal(rec.lastFailure, null);
  });

  await test("login-check: a program's failure older than the limit is dated and not called recent", () => {
    const old = an(withRows([at(3600000), at(20 * DAY, { ...PROG, statusText: "Invalid Password" })]));
    const t = old.alsoFound.find((x) => /by a program/.test(x));
    assert.ok(t && !/recently|in the last/.test(t), t);
    assert.match(t, /the latest more than 7 days ago \(Wrong password \(Nov 19, 2026/);
    const edge = an(withRows([at(3600000), at(7 * DAY, { ...PROG, statusText: "Invalid Password" })]));
    assert.match(edge.alsoFound.find((x) => /by a program/.test(x)), /failed in the last 7 days/);
    const justOver = an(withRows([at(3600000), at(7 * DAY + 60000, { ...PROG, statusText: "Invalid Password" })]));
    assert.match(justOver.alsoFound.find((x) => /by a program/.test(x)), /the latest more than 7 days ago/);
  });

  await test("login-check: the person's failure 8 days, 7 days exactly and today ago (the limit is one named constant)", () => {
    assert.equal(RECENT_DAYS, 7);
    const row = (ms) => [at(ms, { statusText: "Invalid Password" }), at(ms + DAY)];
    const today = an(withRows(row(30 * 60000)));
    assert.equal(today.headline.key, "last-wrongPassword");
    assert.match(today.headline.text, /^The last sign-in attempt failed \(/);
    assert.ok(!/ago|may not be the reason/.test(today.headline.text));
    assert.equal(today.todo[0], "Ask them to try their password again. If they have forgotten it, send a password reset (Setup > Users > the user > Reset Password).");
    // exactly at the limit: still current
    const edge = an(withRows(row(7 * DAY)));
    assert.match(edge.headline.text, /^The last sign-in attempt failed \(/);
    assert.ok(!/may not be the reason/.test(edge.headline.text));
    // one minute over: old
    const over = an(withRows(row(7 * DAY + 60000)));
    assert.equal(over.headline.key, "last-wrongPassword");
    assert.match(over.headline.text, /^The last sign-in attempt by this person failed 7 days ago \(Dec 2, 2026, 7:59 PM UTC\): wrong password\. Login History shows no sign-in attempt by this person since, so this may not be the reason now\.$/);
    assert.notEqual(over.headline.tone, "bad");
    assert.equal(over.todo[0], "Ask them to try to sign in now. Then press \"Find out why\" here again to see whether that attempt worked.");
    assert.ok(over.todo.some((t) => /forgotten/.test(t)), "the advice for that kind of failure follows");
    const eight = an(withRows(row(8 * DAY)));
    assert.match(eight.headline.text, /failed 8 days ago \(Dec 1, 2026, 8:00 PM UTC\)/);
    assert.equal(eight.link, "user");
    // the demo case: five weeks
    const olga = an(byName("Olga"));
    assert.match(olga.headline.text, /failed 5 weeks ago \(Nov 4, 2026, /);
    assert.equal(olga.headline.key, "last-wrongPassword");
    // the old sign-in time is not read as old when it cannot be read
    assert.equal(an(withRows([at(0, { statusText: "Invalid Password", time: "not a date" })])).headline.key, "last-wrongPassword");
  });

  await test("login-check: recovered needs a failure inside the limit (at it counts, past it does not)", () => {
    const f = (ms) => withRows([at(60000), at(ms, { statusText: "Invalid Password" })]);
    assert.equal(an(f(7 * DAY)).headline.key, "recovered");
    assert.equal(an(f(7 * DAY + 60000)).headline.key, "nothing");
  });

  await test("login-check: agoWords says whole days, weeks, months and years", () => {
    assert.equal(agoWords(8 * DAY), "8 days ago");
    assert.equal(agoWords(13.9 * DAY), "13 days ago");
    assert.equal(agoWords(14 * DAY), "2 weeks ago");
    assert.equal(agoWords(35 * DAY), "5 weeks ago");
    assert.equal(agoWords(90 * DAY), "2 months ago");
    assert.equal(agoWords(800 * DAY), "2 years ago");
  });

  await test("login-check: what is true now still wins over an old failure, and the old failure is listed", () => {
    const rows = [at(40 * DAY, { statusText: "Invalid Password" }), at(41 * DAY)];
    const f = withRows(rows, { userLogin: { state: "read", isFrozen: true, isPasswordLocked: false } });
    const r = an(f);
    assert.equal(r.headline.key, "frozen");
    assert.equal(r.headline.text, "This user is frozen, so they cannot sign in.");
    assert.ok(r.alsoFound.some((t) => /failed 5 weeks ago/.test(t) && !/may not be the reason now|no sign-in attempt/.test(t)), "an old failure beside a current reason just says what happened");
    const i = withRows(rows); i.user.isActive = false;
    assert.equal(an(i).headline.key, "inactive");
    const h = withRows(rows, { profile: { state: "read", loginHours: week(60, 120), ipRanges: [] }, orgTimeZone: "UTC" });
    assert.equal(an(h).headline.key, "hoursNow");
    const l = withRows(rows, { userLogin: { state: "read", isFrozen: false, isPasswordLocked: true } });
    assert.equal(an(l).headline.key, "locked");
  });

  await test("login-check: an unreadable part is still announced with each new case, in the headline, what to do and the copy", () => {
    const lock = { userLogin: { state: "unreadable", raw: "denied" } };
    const progF = withRows([at(60000, { ...PROG, statusText: "Invalid Password" })], lock);
    const p = an(progF);
    assert.equal(p.headline.key, "programOnly");
    assert.ok(p.headline.text.endsWith("We could not read whether the user is frozen or locked out, so there may be a reason there."), p.headline.text);
    assert.ok(p.todo.some((t) => /Check in Setup whether the user is frozen or locked out/.test(t)));
    assert.ok(p.cannotSee.some((t) => /frozen or locked out/.test(t)));
    assert.ok(copyText(progF, p, { now: NOW, timeZone: TZ }).includes(p.headline.text));
    const oldF = withRows([at(8 * DAY, { statusText: "Invalid Password" }), at(9 * DAY)], lock);
    const o = an(oldF);
    assert.match(o.headline.text, /may not be the reason now\. We could not read whether the user is frozen or locked out, so there may be another reason\.$/);
    assert.ok(o.todo.some((t) => /Check in Setup whether the user is frozen/.test(t)));
    const c = copyText(oldF, o, { now: NOW, timeZone: TZ });
    assert.ok(c.includes(o.headline.text) && o.todo.every((t) => c.includes(t)) && /Cannot be seen:[\s\S]*frozen or locked out/.test(c));
    // login hours that cannot be judged are announced too
    const noTz = withRows([at(8 * DAY, { statusText: "Invalid Password" })], { profile: { state: "read", loginHours: week(480, 1320), ipRanges: [] }, orgTimeZone: undefined });
    assert.match(an(noTz).headline.text, /may not be the reason now\. We could not tell whether now is inside the profile's login hours/);
  });

  await test("login-check: the copied text for an old failure carries the age, the date and the try-now step", () => {
    const f = withRows([at(35 * DAY, { statusText: "Restricted IP", ip: "203.0.113.9" }), at(36 * DAY)]);
    const r = an(f);
    const c = copyText(f, r, { now: NOW, timeZone: TZ, orgName: "O" });
    assert.match(c, /Reason: The last sign-in attempt by this person failed 5 weeks ago \(Nov 4, 2026/);
    assert.ok(c.includes("Login History shows no sign-in attempt by this person since, so this may not be the reason now."));
    assert.ok(c.includes("- Ask them to try to sign in now."));
    assert.ok(c.includes("Address that was refused: 203.0.113.9"), "the address belongs to the reason, which is the address");
    assert.equal(r.ips.state, "none");
  });

  await test("login-check: the demo has an old-failure user and a program-only user, and the page-facing result agrees", () => {
    const olga = an(byName("Olga"));
    assert.equal(olga.headline.tone, "warn");
    const pam = an(byName("Pam"));
    assert.equal(pam.headline.key, "programOnly");
    assert.match(pam.headline.text, /^No sign-in by this person was found in the 3 sign-in rows read \(all are by a program\)/);
    assert.ok(!/example\.com/.test(JSON.stringify(pam.headline)));
  });

  // ===== who signed in: person, program or background, from type and subtype separately =====

  await test("login-check: every type and subtype pair seen in real orgs is sorted into person, program or background", () => {
    const person = [["Application", ""], ["Application", "UI Password Reset"], ["Application", "UI Username-Password"], ["SAML Sfdc Initiated SSO", ""],
      ["SAML Idp Initiated SSO", ""], ["Third Party SSO", ""], ["Lightning Login", ""], ["Passwordless Login", ""], ["Passwordless Login via Passkeys", ""],
      ["Certificate-based login", ""], ["Customer Portal", ""], ["Communities Login", ""], ["Remote Access 2.0", "OAuth Web Server"],
      ["Remote Access 2.0", "OAuth Web Server for Hybrid Apps"], ["Remote Access 2.0", "OAuth User-Agent"], ["Remote Access Client", "OAuth Web Server"],
      ["Brand New Type", ""], ["Remote Access 2.0", "OAuth Something New"], ["Remote Access 2.0", ""]];
    const program = [["Other Apex API", ""], ["Other Apex API", "SOAP API"], ["Partner Product", ""], ["Networks Portal API Only", ""], ["DataJunction", ""],
      ["DB Replication", ""], ["Sync", ""], ["AJAX Toolkit", ""], ["Apex Office Toolkit", ""], ["Excel Integration", ""], ["Outlook Integration", ""],
      ["Salesforce Outlook Integration", ""], ["Sales Anywhere", ""], ["Remote Access 2.0", "OAuth JWT Bearer"], ["Remote Access 2.0", "OAuth Client Credentials"],
      ["Remote Access 2.0", "OAuth SAML Bearer"], ["Remote Access 2.0", "OAuth Username-Password"], ["Remote Access 2.0", "OAuth Refresh Token"],
      ["Remote Access 2.0", "OAuth Refresh Token for Hybrid Apps"], ["Remote Access 2.0", "OAuth Device Flow"], ["Remote Access Client", "OAuth Refresh Token"]];
    const background = [["Remote Access 2.0", "Internal Salesforce Authentication"], ["Remote Access 2.0", "OAuth OTP Login"]];
    for (const [t, st] of person) { const h = howInfo({ type: t, subType: st }); assert.equal(h.role, "person", `${t} | ${st}`); assert.equal(h.integration, false, `${t} | ${st}`); }
    for (const [t, st] of program) { const h = howInfo({ type: t, subType: st }); assert.equal(h.role, "program", `${t} | ${st}`); assert.equal(h.integration, true); }
    for (const [t, st] of background) { const h = howInfo({ type: t, subType: st }); assert.equal(h.role, "background", `${t} | ${st}`); assert.equal(h.integration, true); }
    // unknown types keep Salesforce's own words; SAML Bearer is not "Single sign-on"
    assert.equal(howInfo({ type: "Brand New Type", subType: "" }).how, "Brand New Type");
    assert.ok(!/Single sign-on/.test(howInfo({ type: "Remote Access 2.0", subType: "OAuth SAML Bearer" }).how));
    assert.equal(howInfo({ type: "SAML Idp Initiated SSO", subType: "" }).how, "Single sign-on");
    assert.equal(howInfo({ type: "Application", subType: "UI Username-Password" }).how, "Browser sign-in (UI Username-Password)");
    // through what: nothing for the login page and single sign-on, the app's name for a connected app
    assert.equal(howInfo({ type: "Application", subType: "" }).via, null);
    assert.equal(howInfo({ type: "SAML Idp Initiated SSO", subType: "" }).via, null);
    assert.equal(howInfo({ type: "Remote Access 2.0", subType: "OAuth Web Server", application: "Acme Mobile" }).via, 'the connected app "Acme Mobile"');
    assert.equal(howInfo({ type: "Lightning Login", subType: "" }).via, "Lightning Login");
    // a refusal that only a program meets stays a program, even for a person's type
    const [r] = annotateLogins([{ time: NOW.toISOString(), type: "Application", subType: "", statusText: "Failed: API security token required" }]);
    assert.equal(r.role, "program");
  });

  await test("login-check: UI Username-Password with Invalid Password is the person's failure and the main answer", () => {
    const r = an(withRows([at(60000, { subType: "UI Username-Password", statusText: "Invalid Password" }), at(3600000)]));
    assert.equal(r.headline.key, "last-wrongPassword");
    assert.equal(r.lastFailure.role, "person");
    assert.equal(r.headline.text, "The last sign-in attempt failed (Dec 9, 2026, 7:59 PM UTC): wrong password.");
  });

  await test("login-check: a background or program success newer than the person's failure never hides it", () => {
    const BG = { type: "Remote Access 2.0", subType: "Internal Salesforce Authentication", application: "Salesforce Mobile" };
    const OTP = { type: "Remote Access 2.0", subType: "OAuth OTP Login", application: "Salesforce Mobile" };
    for (const newer of [BG, OTP, { type: "Remote Access 2.0", subType: "OAuth JWT Bearer", application: "Nightly sync" }, PROG]) {
      const r = an(withRows([at(10 * 60000, newer), at(90 * 60000, { statusText: "Invalid Password" }), at(3 * 3600000)]));
      assert.equal(r.headline.key, "last-wrongPassword", newer.subType);
      assert.equal(r.lastFailure.id, `0Yc${90 * 60000}`);
      assert.equal(r.lastSuccess.id, `0Yc${3 * 3600000}`, "the person's own last success, not the background one");
      assert.ok(!/worked/.test(r.headline.text));
    }
    // the list tags each row: person no tag, program, background
    const roles = an(withRows([at(10 * 60000, BG), at(20 * 60000, PROG), at(30 * 60000)])).logins.map((x) => x.role);
    assert.deepEqual(roles, ["background", "program", "person"]);
    assert.match(read(ext("tools", "login-check", "login-check.js")), /x\.role === "program"[\s\S]*"Program"[\s\S]*"Background"/);
  });

  await test("login-check: the newest attempt through a connected app says through which app", () => {
    const r = an(withRows([at(30 * 60000, { type: "Remote Access 2.0", subType: "OAuth Web Server", application: "Acme Mobile", statusText: "Invalid Password" }), at(3600000)]));
    assert.equal(r.headline.text, 'The last sign-in attempt failed (Dec 9, 2026, 7:30 PM UTC, through the connected app "Acme Mobile"): wrong password.');
    const o = an(withRows([at(30 * DAY, { type: "Remote Access 2.0", subType: "OAuth Web Server", application: "Acme Mobile", statusText: "Invalid Password" }), at(31 * DAY)]));
    assert.match(o.headline.text, /failed 4 weeks ago \(Nov 9, 2026, 8:00 PM UTC, through the connected app "Acme Mobile"\): wrong password\./);
    const sso = an(withRows([at(30 * 60000, { type: "SAML Idp Initiated SSO", statusText: "Failed: SAML assertion invalid" }), at(3600000)]));
    assert.ok(!/through/.test(sso.headline.text));
  });

  await test("login-check: only background rows, and background plus program rows, are described as they are", () => {
    const BG = { type: "Remote Access 2.0", subType: "Internal Salesforce Authentication", application: "Salesforce Mobile" };
    const one = an(withRows([at(60000, BG)]));
    assert.equal(one.headline.key, "programOnly");
    assert.equal(one.headline.text, "No sign-in by this person was found in the 1 sign-in row read (it is a background sign-in by Salesforce itself or from a one-time login link), so we cannot say why they cannot log in. Background sign-ins did not fail in these rows.");
    const two = an(withRows([at(60000, BG), at(120000, { ...BG, subType: "OAuth OTP Login", statusText: "Invalid Password" })]));
    assert.equal(two.headline.text, "No sign-in by this person was found in the 2 sign-in rows read (all are background sign-ins by Salesforce itself or from a one-time login link), so we cannot say why they cannot log in. Background sign-ins did fail (1 of 2).");
    assert.ok(!/by a program/.test(two.headline.text) && !/fix the password or token saved in that program/.test(two.todo.join(" ")));
    assert.ok(two.alsoFound.some((t) => /in the background \(by Salesforce itself or from a one-time login link\) failed in the last 7 days \(latest: a background sign-in was refused, Salesforce says: "Invalid Password"/.test(t) && /not the person typing their login/.test(t)));
    const mixed = an(withRows([at(60000, BG), at(120000, { ...PROG, statusText: "Invalid Password" })]));
    assert.equal(mixed.headline.text, "No sign-in by this person was found in the 2 sign-in rows read (1 by a program, 1 background sign-in by Salesforce itself or from a one-time login link), so we cannot say why they cannot log in. Programs signing in as this user did fail (1 of 2). Background sign-ins did not fail in these rows.");
    assert.ok(!/all are by a program/.test(mixed.headline.text));
    assert.equal(mixed.lastFailure, null);
    assert.equal(mixed.lastSuccess, null);
    const c = copyText(withRows([at(60000, BG)]), one, { now: NOW, timeZone: TZ });
    assert.ok(c.includes(one.headline.text));
  });

  await test("login-check: a refused refresh token is worded as an app renewing its own sign-in", () => {
    const r = an(withRows([at(60000, { type: "Remote Access 2.0", subType: "OAuth Refresh Token", application: "Acme Mobile", statusText: "Failed: something odd" }), at(3600000)]));
    const t = r.alsoFound.find((x) => /by a program/.test(x));
    assert.match(t, /an app's saved refresh token was refused, Salesforce says: "Failed: something odd"/);
    assert.match(t, /not the person typing a password/);
    assert.ok(!/Repeated wrong passwords/.test(t));
  });

  // ===== old failures: certainty, a state that holds now, no repeated advice =====

  await test("login-check: an old failure says Login History shows none since, not that none was tried", () => {
    const r = an(withRows([at(20 * DAY, { statusText: "Invalid Password" }), at(21 * DAY)]));
    assert.equal(r.headline.text, "The last sign-in attempt by this person failed 2 weeks ago (Nov 19, 2026, 8:00 PM UTC): wrong password. Login History shows no sign-in attempt by this person since, so this may not be the reason now.");
    assert.ok(!/There has been no sign-in/.test(r.headline.text));
    // a newer program or background row is not a sign-in by the person
    const BG = { type: "Remote Access 2.0", subType: "Internal Salesforce Authentication" };
    assert.match(an(withRows([at(60000, BG), at(20 * DAY, { statusText: "Invalid Password" })])).headline.text, /Login History shows no sign-in attempt by this person since/);
  });

  await test("login-check: a state that holds now is not followed by 'may not be the reason now' (locked, frozen, inactive, outside hours, and any other current reason)", () => {
    const old = (status) => [at(14 * DAY, { statusText: status }), at(15 * DAY)];
    const gone = (r, kind) => {
      const t = [r.headline.text, ...r.alsoFound].join(" ");
      assert.ok(!/may not be the reason now|no sign-in attempt by this person since/.test(t), `${kind}: ${t}`);
      assert.ok(r.alsoFound.some((x) => /2 weeks ago/.test(x)), `${kind}: what happened and when is still said`);
    };
    const lockedF = withRows(old("Password Lockout"), { userLogin: { state: "read", isFrozen: false, isPasswordLocked: true } });
    const lockedNow = an(lockedF);
    assert.equal(lockedNow.headline.text, "This user is locked out after too many wrong passwords.");
    assert.equal(lockedNow.alsoFound[0], "The last sign-in was refused 2 weeks ago because the account is locked out (Nov 25, 2026, 8:00 PM UTC).");
    gone(lockedNow, "locked");
    gone(an(withRows(old("Failed: user frozen"), { userLogin: { state: "read", isFrozen: true, isPasswordLocked: false } })), "frozen");
    const inactive = withRows(old("Failed: user inactive"));
    inactive.user.isActive = false;
    gone(an(inactive), "inactive");
    const hoursNow = an(withRows(old("Restricted Time"), { profile: { state: "read", loginHours: week(60, 120), ipRanges: [] }, orgTimeZone: "UTC" }));
    assert.equal(hoursNow.headline.key, "hoursNow");
    gone(hoursNow, "hours");
    // another current reason is the main answer: the old wrong password is just said, with when
    const wrongFrozen = an(withRows(old("Invalid Password"), { userLogin: { state: "read", isFrozen: true, isPasswordLocked: false } }));
    assert.equal(wrongFrozen.alsoFound[0], "The last sign-in attempt by this person failed 2 weeks ago (Nov 25, 2026, 8:00 PM UTC): wrong password.");
    gone(an(withRows(old("Invalid Password"), { userLogin: { state: "read", isFrozen: false, isPasswordLocked: true } })), "wrong password, locked");
    const copy = copyText(lockedF, lockedNow, { now: NOW, timeZone: TZ });
    for (const t of lockedNow.alsoFound) assert.ok(copy.includes(t));
    // the state is no longer true: the tail stays
    assert.match(an(withRows(old("Password Lockout"))).headline.text, /The lock has ended since\. Login History shows no sign-in attempt by this person since, so this may not be the reason now\.$/);
  });

  await test("login-check: what to do for an old failure asks them to try once, for every kind", () => {
    const kinds = { "Invalid Password": "wrongPassword", "Failed: Computer activation required": "verification", "Restricted Time": "hours", "Restricted IP": "ip",
      "Failed: SAML assertion invalid": "sso", "Failed: No Salesforce.com access": "noAccess", "Failed: something odd": "other", "Password Lockout": "locked",
      "Failed: user inactive": "inactive", "Failed: user frozen": "frozen" };
    for (const [text, kind] of Object.entries(kinds)) {
      const f = withRows([at(20 * DAY, { statusText: text }), at(21 * DAY)], { orgTimeZone: "UTC" });
      // for the hours case, the current day's hours are only half given, so we cannot tell whether now is inside
      if (kind === "hours") f.profile = { state: "read", loginHours: { ...week(0, 1440), wednesdayStart: 480, wednesdayEnd: null }, ipRanges: [] };
      const r = an(f);
      assert.ok(r.todo.length >= 1, kind);
      assert.match(r.todo[0], /^Ask them to try to sign in now\./, kind);
      const tries = r.todo.filter((t) => /\b(try|tries)\b/i.test(t));
      assert.equal(tries.length, 1, `${kind}: ${r.todo.join(" / ")}`);
    }
    const wp = an(withRows([at(20 * DAY, { statusText: "Invalid Password" }), at(21 * DAY)]));
    assert.deepEqual(wp.todo, ["Ask them to try to sign in now. Then press \"Find out why\" here again to see whether that attempt worked.",
      "If they have forgotten their password, send a password reset (Setup > Users > the user > Reset Password).", "Several wrong passwords in a row can lock the account."]);
    // a recent failure keeps the plain advice
    assert.equal(an(withRows([at(60000, { statusText: "Invalid Password" }), at(3600000)])).todo[0], "Ask them to try their password again. If they have forgotten it, send a password reset (Setup > Users > the user > Reset Password).");
  });

  await test("login-check: the demo has a background success newer than a person's failure", () => {
    const r = an(byName("Bram"));
    assert.equal(r.headline.key, "last-wrongPassword");
    assert.equal(r.logins[0].role, "background");
    assert.equal(r.logins[0].status.ok, true);
    assert.ok(!/worked/.test(r.headline.text));
    assert.ok(demo.hints.some((h) => /^Bram Background/.test(h)));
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
  await test("login-check: every button named in the advice exists on the page", () => {
    const html = read(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools", "login-check", "login-check.html"));
    const buttons = [...html.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map((m) => m[1].trim());
    const src = read(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools", "login-check", "login-check-logic.js"));
    const quoted = new Set([...src.matchAll(/press \\"(.+?)\\"/g)].map((m) => m[1]));
    assert.ok(quoted.has("Find out why"), "the advice names a button");
    for (const q of quoted) assert.ok(buttons.includes(q), `no button "${q}" on the page`);
    assert.ok(!/press Refresh/i.test(src), "no Refresh button on this page");
  });
  await test("login-check: a privileged user with nothing else found is pointed to the passkey rule, hedged, on the page text and in the copy", () => {
    const f = byName("Paul");
    const r = analyze(f, { now: NOW, timeZone: TZ });
    assert.equal(r.headline.key, "nothing");
    assert.ok(r.headline.text.startsWith("We found nothing that explains why this user cannot sign in. This user counts as privileged, so Salesforce asks them to create a passkey when they sign in directly. That may be what they are stuck on: see \"What this user must do at sign-in\" below."), r.headline.text);
    assert.ok(!/this is why/i.test(r.headline.text));
    assert.ok(r.todo.some((t) => /asked for a passkey/.test(t)));
    const copy = copyText(f, r, { now: NOW, timeZone: TZ });
    assert.ok(copy.includes(PASSKEY_POINTER));
    assert.ok(copy.indexOf("What this user must do at sign-in:") > copy.indexOf(PASSKEY_POINTER), "the copy has the named heading after the pointer");
    assert.ok(!copy.includes("Sign-in rule:"));
    assert.match(read(ext("tools", "login-check", "login-check.html")), /<h2>What this user must do at sign-in<\/h2>/, "the panel the sentence names exists");
    assert.match(read(ext("tools", "login-check", "login-check.js")), /h\.textContent = r\.headline\.text/, "the page shows the headline text as it is");
    // also when one part could not be read; not after a recovered sign-in (below)
    const unreadLock = { ...f, userLogin: { state: "unreadable", raw: "x" } };
    const u = analyze(unreadLock, { now: NOW, timeZone: TZ });
    assert.equal(u.headline.key, "nothing");
    assert.ok(u.headline.text.includes(PASSKEY_POINTER));
    const rec = { ...f, logins: { state: "read", limit: 50, rows: [mkRow(60), mkRow(2880, { statusText: "Invalid Password" })] } };
    const rr = analyze(rec, { now: NOW, timeZone: TZ });
    assert.equal(rr.headline.key, "recovered");
    assert.equal(signInRule(rec).state, "yes");
    assert.ok(!rr.headline.text.includes("passkey"), "no pointer after a recovered sign-in");
    assert.ok(!rr.todo.some((t) => /passkey/.test(t)), "no passkey todo after a recovered sign-in");
    assert.ok(!copyText(rec, rr, { now: NOW, timeZone: TZ }).includes(PASSKEY_POINTER));
  });
  await test("login-check: no passkey pointer when another reason is the answer, or the rule says no or unsure", () => {
    const f = byName("Paul");
    const frozen = analyze({ ...f, userLogin: { state: "read", isFrozen: true, isPasswordLocked: false } }, { now: NOW, timeZone: TZ });
    assert.equal(frozen.headline.key, "frozen");
    assert.ok(!frozen.headline.text.includes("passkey"));
    assert.ok(!frozen.todo.some((t) => /passkey/.test(t)));
    for (const n of ["Nora", "Una", "Walt"]) {
      const r = A(n);
      assert.ok(!r.headline.text.includes("passkey"), n);
      assert.ok(!r.todo.some((t) => /passkey/.test(t)), n);
    }
    assert.equal(signInRule(byName("Nora")).state, "no");
    const unsure = { ...f, grants: { state: "unreadable", sysAdminProfile: false, items: [] } };
    assert.equal(signInRule(unsure).state, "unsure");
    const ru = analyze(unsure, { now: NOW, timeZone: TZ });
    assert.ok(!ru.headline.text.includes("passkey") && !ru.todo.some((t) => /passkey/.test(t)));
  });
  await test("login-check: a passkey failure has its own kind and advice; computer activation stays a verification", () => {
    const p = statusInfo("Failed: Passkey required");
    assert.equal(p.kind, "passkey");
    assert.equal(p.words, "Passkey needed");
    assert.equal(p.own, "Failed: Passkey required");
    assert.equal(statusInfo("Failed: Computer activation required").kind, "verification");
    assert.equal(statusInfo("Failed: Computer activation required").words, "Verification not finished");
    const f = byName("Nora");
    const withRow = { ...f, logins: { state: "read", limit: 50, rows: [mkRow(30, { statusText: "Failed: Passkey required" }), mkRow(3000)] } };
    const r = analyze(withRow, { now: NOW, timeZone: TZ });
    assert.equal(r.headline.key, "last-passkey");
    assert.match(r.headline.text, /passkey needed/);
    assert.ok(!/verification not finished/i.test(r.headline.text));
    assert.match(r.todo.join(" "), /create a passkey/);
    assert.match(r.todo.join(" "), /verification methods/);
    const old = analyze({ ...f, logins: { state: "read", limit: 50, rows: [mkRow(20 * 1440, { statusText: "Failed: Passkey required" }), mkRow(21 * 1440)] } }, { now: NOW, timeZone: TZ });
    assert.match(old.todo[0], /^Ask them to try to sign in now\./);
    assert.match(old.todo.join(" "), /create a passkey/);
    const src = read(ext("shared", "login-words.js"));
    assert.match(src, /NOT seen in a real org/);
  });
}

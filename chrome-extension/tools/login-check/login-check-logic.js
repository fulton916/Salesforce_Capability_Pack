// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Pure logic for "Why can't this user log in?": no browser, no network. login-check-read.js reads the facts,
// this file turns them into the answer (the headline and what to do, the sign-in list, the passkey rule, the login
// hours and IP ranges, the copied text) and builds the made-up demo org.
//
// Rules the wording follows: never claim more than the data shows; a failed read is said, never shown as "fine";
// Salesforce's own status text is always kept next to our plain words; an unknown status is shown as it is.

import { isSalesforceHost } from "../../shared/sfconn.js";

export const FACTS_SCHEMA = "sf-login-check/1";

/** An error whose message is already plain words for the person. */
export class PlainError extends Error {
  constructor(message) { super(message); this.name = "PlainError"; }
}

/** `message` (plain) and `raw` (for the folded Technical details) for a failure. */
export function errorWords(e, fallback) {
  if (e?.status === 401) return { message: e.message, raw: "" };
  if (e instanceof PlainError) return { message: e.message, raw: "" };
  return { message: fallback, raw: e?.message || String(e || "") };
}

/** Raised by the page when finding the session fails, so the connect message can tell it from other failures. */
export class SessionLookupError extends Error {
  constructor(message) { super(message); this.name = "SessionLookupError"; }
}

const LOG_IN_RELOAD = "Log in to the org in this browser, then reload this page.";
export function connectErrorWords(e, host) {
  if (e?.status === 401) return { message: "Your Salesforce session has expired. Reload the Salesforce tab (log in if it asks), then reload this page.", raw: "" };
  if (e instanceof SessionLookupError) {
    const m = String(e.message || "").trim();
    if (!m || /^No Salesforce session found/.test(m)) return { message: `No Salesforce session found for ${host || "this org"}. ${LOG_IN_RELOAD}`, raw: "" };
    return { message: `${m} ${LOG_IN_RELOAD}`, raw: "" };
  }
  return { message: "Could not connect to the org. Check your connection, log in to the org in this browser, then reload this page.", raw: e?.message || String(e || "") };
}

// ---------- links ----------

const SETUP_ID = /^[A-Za-z0-9]{15,18}$/;
const SETUP_HOST = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;

/** The Lightning Setup address of a user (kind "user") or a profile (kind "profile"). null unless the host and the Id look right. */
export function setupUrl(host, kind, id) {
  if (typeof host !== "string" || !SETUP_HOST.test(host) || host.includes("..") || !isSalesforceHost(host)) return null;
  if (typeof id !== "string" || !SETUP_ID.test(id)) return null;
  if (kind === "user" && id.startsWith("005")) return `https://${host}/lightning/setup/ManageUsers/page?address=%2F${id}%3Fnoredirect%3D1%26isUserEntityOverride%3D1`;
  if (kind === "profile" && id.startsWith("00e")) return `https://${host}/lightning/setup/EnhancedProfiles/page?address=%2F${id}`;
  return null;
}

// ---------- times ----------

/** "Dec 9, 2026, 3:04 PM PST". `timeZone` is an IANA name (or undefined for the browser's). */
export function whenStamp(date, timeZone) {
  try {
    const opts = { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" };
    if (timeZone) opts.timeZone = timeZone;
    return date.toLocaleString("en-US", opts);
  } catch {
    return date.toISOString();
  }
}
const stamp = (iso, tz) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? String(iso || "unknown time") : whenStamp(d, tz); };

export const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const DAY_NAME = (d) => d[0].toUpperCase() + d.slice(1);

/** "8:00 AM" for minutes after midnight (1440 shows as "12:00 AM (end of day)"). */
export function clock(min) {
  if (min === 1440) return "12:00 AM (end of day)";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** The weekday (0 = Sunday) and minutes after midnight in `timeZone`. null when the zone is unknown. */
export function zoneParts(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
    const get = (t) => parts.find((p) => p.type === t)?.value;
    const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
    const minutes = Number(get("hour")) * 60 + Number(get("minute"));
    if (day < 0 || !Number.isFinite(minutes)) return null;
    return { day, minutes };
  } catch {
    return null;
  }
}

// ---------- system users ----------

/**
 * User types nobody signs in as (they have no UserLogin row). Seen in a real org: "AutomatedProcess" (Automated Process).
 * The others are the usual system types and were not seen.
 */
export function isSystemUserType(t) {
  return /^(AutomatedProcess|CloudIntegrationUser|Guest|SiteGuest|LightningIntegrationUser|SalesforceIntegration|InsightsUser|PlatformIntegrationUser|SystemUser)$/i.test(String(t || "").replace(/[\s_-]/g, ""));
}

// ---------- sign-in rows ----------

/**
 * Salesforce's own status text, plain-words kind and a short plain sentence for it. Unknown texts keep their own words.
 * `program: true` marks a refusal that only a program sign-in meets (not a person at a browser).
 * Texts seen in a real org (checked with real sign-ins): "Success", "Invalid Password", "Restricted Time" (outside login
 * hours), "Restricted IP" (address not in the profile's ranges), "Failed: Computer activation required",
 * "Failed: API security token required" and "Failed: SOAP Login Disabled". The other patterns (lockout, SSO, inactive,
 * frozen, no access, the older "Failed: ..." wordings) were NOT seen and are matched loosely.
 */
export function statusInfo(status) {
  const s = String(status || "").trim();
  const l = s.toLowerCase();
  const own = s || "(no status)";
  if (l === "success") return { kind: "success", ok: true, words: "Signed in", own };
  // Seen: program sign-ins only. A browser sign-in is not asked for the token and does not use SOAP.
  if (/api security token/.test(l)) return { kind: "apiToken", ok: false, program: true, words: "Refused: a program signed in from an unknown address without the security token (not a problem for browser sign-in)", own };
  if (/soap login/.test(l)) return { kind: "soapDisabled", ok: false, program: true, words: "Refused: a program used the old SOAP sign-in, which is switched off", own };
  if (/password lockout|locked out|\blocked\b/.test(l)) return { kind: "locked", ok: false, words: "Refused: the account was locked after too many wrong passwords", own }; // not seen: the history only said "Invalid Password"
  if (/invalid password|wrong password|invalid username|incorrect password/.test(l)) return { kind: "wrongPassword", ok: false, words: "Wrong password", own };
  if (/restricted time|login hour|outside.*hour|time restrict|hours/.test(l)) return { kind: "hours", ok: false, words: "Refused: outside the profile's login hours", own };
  if (/restricted ip|\bip\b|trusted|network|restricted domain|address/.test(l)) return { kind: "ip", ok: false, words: "Refused: the IP address is not allowed", own };
  if (/sso|saml|federat|assertion|identity provider|idp/.test(l)) return { kind: "sso", ok: false, words: "Single sign-on problem", own };
  if (/computer activation|verification|activation|mfa|two.?factor|passkey/.test(l)) return { kind: "verification", ok: false, words: "Verification not finished", own };
  if (/inactive/.test(l)) return { kind: "inactive", ok: false, words: "Refused: the user was inactive", own };
  if (/frozen/.test(l)) return { kind: "frozen", ok: false, words: "Refused: the user was frozen", own };
  if (/no salesforce\.?com access|no access/.test(l)) return { kind: "noAccess", ok: false, words: "Refused: no Salesforce access", own };
  return { kind: "other", ok: false, words: `Failed (Salesforce says: ${own})`, own };
}

// Sign-in types and subtypes, decided on LoginType and LoginSubType separately (pairs seen in real orgs).
// Programs: types that only programs use, and Remote Access sign-ins that need no person at a browser.
const PROGRAM_TYPES = new Set(["other apex api", "partner product", "networks portal api only", "datajunction", "db replication", "sync",
  "ajax toolkit", "apex office toolkit", "excel integration", "outlook integration", "salesforce outlook integration", "sales anywhere"]);
const PROGRAM_OAUTH = /jwt|client credentials|saml bearer|username-password|refresh token|device/;
// Background: Salesforce's own sign-in, or a one-time login link. Not proof that the person could type their login.
const BACKGROUND_OAUTH = /^(internal salesforce authentication|oauth otp login)$/;
const PERSON_OAUTH = /^oauth (web server|user-agent)/;

/**
 * How the person or system signed in, in plain words. `role`: "person" (a person at a browser; also every unknown pair, so a
 * failure is never hidden), "program" (an integration or API) or "background" (Salesforce's own sign-in or a one-time login
 * link). `integration` is true for both program and background. `via`: through what, when it was not the login page or
 * single sign-on (for a connected app, its name), else null.
 */
export function howInfo(row) {
  const type = String(row.type || "").trim();
  const sub = String(row.subType || "").trim();
  const t = type.toLowerCase();
  const s = sub.toLowerCase();
  const oauthSide = /^remote access|^oauth/.test(t);
  if (oauthSide && BACKGROUND_OAUTH.test(s)) {
    return { how: s.startsWith("oauth otp") ? `One-time login link (${sub})` : `Salesforce's own sign-in (${sub})`, role: "background", integration: true, via: null };
  }
  if (PROGRAM_TYPES.has(t) || /apex api/.test(t) || (oauthSide && PROGRAM_OAUTH.test(s))) {
    return { how: `Integration or API (${sub || type})`, role: "program", integration: true, via: null };
  }
  if (oauthSide) {
    const app = String(row.application || "").trim();
    const via = app && app.toUpperCase() !== "N/A" ? `the connected app "${app}"` : `a connected app (${sub || type})`;
    return { how: `Connected app (${sub || type})`, role: "person", integration: false, via };
  }
  if (t === "application") return { how: sub ? `Browser sign-in (${sub})` : "Browser sign-in", role: "person", integration: false, via: null };
  if (/sso|saml|single sign/.test(t)) return { how: "Single sign-on", role: "person", integration: false, via: null };
  if (/communit|portal|site|experience/.test(t)) return { how: "Experience site sign-in", role: "person", integration: false, via: null };
  const known = /lightning login|passwordless|certificate/.test(t);
  const how = type || sub || "Unknown";
  return { how, role: "person", integration: false, via: known || type ? how : null };
}

/** The sign-in rows with plain words added, newest first. Pure. */
export function annotateLogins(rows) {
  return [...(rows || [])]
    .sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime())
    .map((r) => {
      const status = statusInfo(r.statusText);
      const how = howInfo(r);
      // A refusal that only a program meets stays a program's, whatever the type says.
      const role = how.role === "background" ? "background" : how.role === "program" || status.program === true ? "program" : "person";
      return { ...r, status, ...how, role, integration: role !== "person" };
    });
}

// ---------- login hours and IP ranges ----------

// Login hours as Salesforce returns them (checked with real sign-ins): text such as "480", minutes after midnight in the
// org's time zone. Start equal to end (seen: "0" and "0") means CLOSED that day. Both null means NO LIMIT that day, even
// when other days are set. 0 to 1440 is all day. Only a half-set or unreadable day is "unclear".
const toMinutes = (v) => {
  if (v === null || v === undefined || v === "") return { value: null };
  const n = typeof v === "string" ? (v.trim() === "" ? NaN : Number(v)) : Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 1440 ? { value: n } : { value: null, bad: true };
};

/** The days of a profile's login hours (minutes after midnight, in the org's time zone). null when none are set. */
export function hoursOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  const days = DAYS.map((d) => {
    const s = toMinutes(raw[`${d}Start`]);
    const e = toMinutes(raw[`${d}End`]);
    return { day: d, start: s.value, end: e.value, bad: s.bad === true || e.bad === true };
  });
  return days.some((d) => d.start !== null || d.end !== null || d.bad) ? days : null;
}

/** One day's window in words. kind: "window" | "allDay" | "closed" | "noLimit" | "unclear". */
export function dayWords(d) {
  if (d.bad) return { kind: "unclear", text: "could not be read (we cannot tell whether that means open or closed)" };
  if (d.start === null && d.end === null) return { kind: "noLimit", text: "no limit (sign-in allowed all day)" };
  if (d.start === null || d.end === null) return { kind: "unclear", text: "only half given (we cannot tell whether that means open or closed)" };
  if (d.start === 0 && d.end === 1440) return { kind: "allDay", text: "all day" };
  if (d.start === d.end) return { kind: "closed", text: "closed (no sign-in this day)" };
  return { kind: "window", text: `${clock(d.start)} to ${clock(d.end)}` };
}

/** Is `date` inside the hours? {state: "inside"|"outside"|"unsure", day, minutes, why}. `timeZone` is the org's. */
export function insideHours(days, date, timeZone) {
  const p = timeZone ? zoneParts(date, timeZone) : null;
  if (!days) return { state: "unsure", why: "no login hours are set" };
  if (!p) return { state: "unsure", why: "the org's time zone could not be read" };
  const d = days[p.day];
  const w = dayWords(d);
  if (w.kind === "unclear") return { state: "unsure", day: p.day, minutes: p.minutes, why: `the hours for ${DAY_NAME(d.day)} are ${w.text}` };
  if (w.kind === "allDay" || w.kind === "noLimit") return { state: "inside", day: p.day, minutes: p.minutes };
  if (w.kind === "closed") return { state: "outside", day: p.day, minutes: p.minutes };
  const inside = d.start < d.end ? p.minutes >= d.start && p.minutes < d.end : p.minutes >= d.start || p.minutes < d.end;
  return { state: inside ? "inside" : "outside", day: p.day, minutes: p.minutes };
}

const ipv4 = (s) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(s || "").trim());
  if (!m) return null;
  const n = m.slice(1).map(Number);
  return n.some((x) => x > 255) ? null : ((n[0] * 256 + n[1]) * 256 + n[2]) * 256 + n[3];
};

/** true / false when an IPv4 address is inside / outside every range; null when it cannot be compared. */
export function ipInRanges(ip, ranges) {
  const a = ipv4(ip);
  if (a === null || !ranges?.length) return null;
  let comparable = false;
  for (const r of ranges) {
    const s = ipv4(r.start);
    const e = ipv4(r.end);
    if (s === null || e === null) continue;
    comparable = true;
    if (a >= s && a <= e) return true;
  }
  return comparable ? false : null;
}

// ---------- the passkey rule ----------

export const PRIVILEGED = [
  { api: "PermissionsModifyAllData", label: "Modify All Data" },
  { api: "PermissionsViewAllData", label: "View All Data" },
  { api: "PermissionsCustomizeApplication", label: "Customize Application" },
  { api: "PermissionsAuthorApex", label: "Author Apex" },
];

/** What the user must do at sign-in because of the passkey rule (Salesforce help article 005388907). Pure. */
export function signInRule(facts) {
  const g = facts.grants;
  const lines = [];
  if (g && g.state === "none") {
    return { state: "no", headline: "The passkey rule does not apply: nobody signs in as a system user.", lines: [], sources: [] };
  }
  if (!g || g.state === "unreadable") {
    return { state: "unsure", headline: "We could not read this user's permissions, so we cannot tell whether the passkey rule applies to them.", lines: [], sources: [] };
  }
  const sources = g.items || [];
  const sysAdmin = g.sysAdminProfile === true;
  if (!sysAdmin && !sources.length) {
    return {
      state: "no",
      headline: "This user does not look privileged, so the passkey rule for privileged users does not apply to them.",
      lines: ["Checked: the System Administrator profile, and the permissions Modify All Data, View All Data, Customize Application and Author Apex.",
        "Your org's other sign-in rules (for example multi-factor authentication for everyone) are not read here."],
      sources: [],
    };
  }
  const given = [];
  if (sysAdmin) given.push(`the profile "${facts.user.profile}" (System Administrator)`);
  for (const s of sources) given.push(`${s.label} from ${s.via.kind === "profile" ? "the profile" : s.via.kind === "group" ? "the permission set group" : "the permission set"} "${s.via.label}"`);
  lines.push(`Why privileged: ${given.join("; ")}.`);
  if (!sysAdmin) lines.push("A custom profile cloned from System Administrator cannot be recognised by its name here, only by the permissions it gives.");
  lines.push("A user who signs in directly (username and password) is asked to create a passkey and gets no other choice, unless your org has an extension from Salesforce. We cannot see whether your org has one.");
  lines.push("With single sign-on, the identity provider must send a sign-in signal that Salesforce accepts. If it does not, the user is asked to create a passkey too.");
  lines.push("Source: Salesforce help article 005388907.");
  return {
    state: "yes",
    headline: "This user counts as privileged, so they are asked to create a passkey when they sign in directly.",
    lines, sources: given,
  };
}

// ---------- the answer ----------

const KIND_TODO = {
  wrongPassword: ["Ask them to try their password again. If they have forgotten it, send a password reset (Setup > Users > the user > Reset Password).",
    "Several wrong passwords in a row can lock the account."],
  locked: ["Unlock the user in Setup (Users > the user > Unlock), then ask them to sign in or reset their password."],
  hours: ["Ask them to sign in during the profile's login hours, or change the hours on the profile (Setup > Profiles > Login Hours)."],
  ip: ["Ask them to sign in from an allowed network, or add their address to the profile's login IP ranges or the org's trusted IP ranges."],
  verification: ["Ask them to try again and finish the verification step (the code Salesforce sends or asks for). A new sign-in starts a new verification."],
  sso: ["Ask whoever runs your identity provider (the single sign-on service) to check this user.",
    "In Setup, the SAML Assertion Validator can show why Salesforce refused a sign-in assertion."],
  inactive: ["Activate the user if they should have access (Setup > Users > the user > Edit > Active)."],
  frozen: ["Unfreeze the user in Setup (Users > the user > Unfreeze) if they should have access. Users are often frozen on purpose, so check first."],
  noAccess: ["Check that the user's profile and licence allow them to sign in to Salesforce."],
  other: ["Open the same entry in the user's Login History in Setup and read Salesforce's own text."],
};

/** The lock state in plain words for all four combinations. */
export function lockStateWords(ul) {
  if (ul.isFrozen && ul.isPasswordLocked) return "The user is frozen and locked out.";
  if (ul.isFrozen) return "The user is frozen, but not locked out.";
  if (ul.isPasswordLocked) return "The user is locked out, but not frozen.";
  return "The user is not frozen and not locked out.";
}

/**
 * How old a sign-in may be and still count as "recent": a failed attempt older than this is not presented as today's
 * problem, and "recovered" is only said for a failure inside it. Exactly this old still counts as recent.
 */
export const RECENT_DAYS = 7;
const RECENT_MS = RECENT_DAYS * 86400000;

/** Age of a sign-in in milliseconds, or null when its time cannot be read. */
const ageMs = (iso, now) => { const t = new Date(iso).getTime(); return Number.isNaN(t) ? null : now.getTime() - t; };
const isRecent = (iso, now) => { const a = ageMs(iso, now); return a !== null && a <= RECENT_MS; };
const isOld = (iso, now) => { const a = ageMs(iso, now); return a !== null && a > RECENT_MS; };

/** "8 days ago", "5 weeks ago", "3 months ago", "2 years ago": whole units, rounded down, for a time more than a week back. */
export function agoWords(ms) {
  const days = Math.floor(ms / 86400000);
  const n = (v, w) => `${v} ${w}${v === 1 ? "" : "s"} ago`;
  if (days < 14) return n(days, "day");
  if (days < 60) return n(Math.floor(days / 7), "week");
  if (days < 730) return n(Math.floor(days / 30.4375), "month");
  return n(Math.floor(days / 365.25), "year");
}

// What to do for an old failure after the "try now" step: the same advice without asking them to try a second time.
const OLD_TODO = {
  wrongPassword: ["If they have forgotten their password, send a password reset (Setup > Users > the user > Reset Password).",
    "Several wrong passwords in a row can lock the account."],
  verification: ["At that sign-in they need to finish the verification step (the code Salesforce sends or asks for). A new sign-in starts a new verification."],
  hours: ["If it is refused again, ask them to sign in during the profile's login hours, or change the hours on the profile (Setup > Profiles > Login Hours)."],
  ip: ["If it is refused again, ask them to sign in from an allowed network, or add their address to the profile's login IP ranges or the org's trusted IP ranges."],
};

const TRY_NOW_FIRST = ["Ask them to try to sign in now. Then press Refresh (or look again) here to see whether that attempt worked."];

const isRefresh = (row) => /refresh token/i.test(String(row.subType || ""));
const failureReasonWords = (row, tz) => {
  if (row.role === "background") return `a background sign-in was refused, Salesforce says: "${row.status.own}" (${stamp(row.time, tz)})`;
  if (isRefresh(row)) return `an app's saved refresh token was refused, Salesforce says: "${row.status.own}" (${stamp(row.time, tz)})`;
  return `${row.status.own === row.status.words ? row.status.own : row.status.words} (${stamp(row.time, tz)})`;
};

/**
 * Turn the facts into the answer. `ctx`: {now: Date, timeZone: display time zone}.
 * Returns {headline: {key, tone, text}, todo, link, alsoFound, checked, cannotSee, logins, rule, hours, ips, ...}.
 */
export function analyze(facts, ctx = {}) {
  const now = ctx.now || new Date();
  const tz = ctx.timeZone;
  const u = facts.user;
  const logins = facts.logins.state === "read" ? annotateLogins(facts.logins.rows) : [];
  const verifications = facts.verifications.state === "read" ? facts.verifications.rows : [];
  const reasons = []; // most decisive first
  const checked = [];
  const cannotSee = [];
  const add = (r) => reasons.push(r);
  const claims = []; // what the answer says about the state, as data: {topic, value, when: "now" | "then"}
  const claim = (topic, value, when = "now") => claims.push({ topic, value, when });

  // 1. The user record.
  if (u.isActive === false) add({ key: "inactive", tone: "bad", text: "This user is inactive, so they cannot sign in.", todo: KIND_TODO.inactive, link: "user" });
  claim("active", u.isActive !== false);
  checked.push(`The user is ${u.isActive ? "active" : "inactive"}.`);

  // 2. Frozen and locked.
  const ul = facts.userLogin;
  if (ul.state === "read") {
    if (ul.isFrozen) add({ key: "frozen", tone: "bad", text: "This user is frozen, so they cannot sign in.", todo: KIND_TODO.frozen, link: "user" });
    if (ul.isPasswordLocked) add({ key: "locked", tone: "bad", text: "This user is locked out after too many wrong passwords.", todo: KIND_TODO.locked, link: "user" });
    claim("frozen", ul.isFrozen === true);
    claim("locked", ul.isPasswordLocked === true);
    checked.push(lockStateWords(ul));
  } else if (ul.state === "none") {
    add({ key: "system", tone: "unsure", text: "This is a system user. Nobody signs in as it.", todo: ["If a person cannot sign in, they are using a different user. Search for that user instead."], link: "user" });
    checked.push(`The user type is ${u.userType || "a system type"}, which has no sign-in record, so there is no lock state to read.`);
  } else {
    cannotSee.push("Whether the user is frozen or locked out (that part could not be read).");
  }

  // 3. Login hours right now.
  const hours = hoursOf(facts.profile.loginHours);
  const hoursNow = facts.profile.state === "read" && hours ? insideHours(hours, now, facts.orgTimeZone) : null;
  const hoursUnclear = hoursNow?.state === "unsure" ? hoursNow.why : null;
  if (hoursNow?.state === "inside" || hoursNow?.state === "outside") claim("hoursOpen", hoursNow.state === "inside");
  else if (facts.profile.state === "read" && !hours) claim("hoursOpen", true);
  if (hoursNow?.state === "outside") {
    add({ key: "hoursNow", tone: "bad", text: `Right now is outside the login hours of the profile "${u.profile}", so a sign-in now is refused.`, todo: KIND_TODO.hours, link: "profile" });
  }
  if (facts.profile.state === "none") checked.push("The profile's login hours and IP ranges do not apply to a system user.");
  else if (facts.profile.state === "read") checked.push(hours ? `The profile's login hours are set (${hoursNow.state === "unsure" ? "we could not tell whether now is inside them" : `now is ${hoursNow.state}`}).` : "The profile has no login hours set.");
  else cannotSee.push("The profile's login hours and IP ranges (that part could not be read).");
  if (hoursUnclear) cannotSee.push(`Whether now is inside the profile's login hours (${hoursUnclear}).`);

  // 4. The sign-in history: only a person's sign-ins decide. A program's sign-ins (integration or API) are never the
  // person's last failure or last success, and never "their last sign-in worked".
  let lastFailure = null;
  let lastSuccess = null;
  let newest = null;
  let programFailures = [];
  let backgroundFailures = [];
  let programs = [];
  let background = [];
  let programOnly = false;
  if (facts.logins.state === "read") {
    const people = logins.filter((r) => r.role === "person");
    programs = logins.filter((r) => r.role === "program");
    background = logins.filter((r) => r.role === "background");
    newest = people[0] || null;
    lastFailure = people.find((r) => !r.status.ok) || null;
    lastSuccess = people.find((r) => r.status.ok) || null;
    programFailures = programs.filter((r) => !r.status.ok);
    backgroundFailures = background.filter((r) => !r.status.ok);
    programOnly = !people.length && (programs.length > 0 || background.length > 0);
    if (!logins.length) checked.push("Login History: no sign-ins of this user were found.");
    else checked.push(`Login History: the last ${logins.length} sign-in${logins.length === 1 ? "" : "s"} (${logins.filter((r) => !r.status.ok).length} failed).`);
    if (newest && !newest.status.ok) {
      const k = newest.status.kind;
      const when = `${stamp(newest.time, tz)}${newest.via ? `, through ${newest.via}` : ""}`;
      const old = isOld(newest.time, now);
      const ago = old ? agoWords(ageMs(newest.time, now)) : "";
      const past = (what) => (old ? `The last sign-in was refused ${ago} because ${what} (${when}).` : `The last sign-in was refused because ${what} (${when}).`);
      const failed = old ? `The last sign-in attempt by this person failed ${ago} (${when})` : `The last sign-in attempt failed (${when})`;
      let text = `${failed}: ${newest.status.words.charAt(0).toLowerCase()}${newest.status.words.slice(1)}.`;
      if (k === "other") text = `${failed}. Salesforce says: "${newest.status.own}".`;
      let todoK = KIND_TODO[k] || KIND_TODO.other;
      let tone = "bad";
      let key = `last-${k}`;
      const tryNow = (extra) => [`Ask them to try again now. ${extra}`];
      const STILL = "If it still fails, ask what they see on screen and when.";
      if (k === "locked") {
        claim("locked", true, "then");
        if (ul.state === "read" && ul.isPasswordLocked) text = past("the account is locked out");
        else if (ul.state === "read") {
          text = `${past("the account was locked out")} The lock has ended since.`;
          todoK = tryNow("If they have forgotten the password, send a password reset (Setup > Users > the user > Reset Password).");
          tone = "warn"; key = "last-locked-ended";
        } else text = past("the account was locked out");
      } else if (k === "inactive") {
        claim("active", false, "then");
        if (u.isActive !== false) {
          text = `${past("the user was inactive")} The user is active now.`;
          todoK = tryNow(STILL); tone = "warn"; key = "last-inactive-ended";
        }
      } else if (k === "frozen") {
        claim("frozen", true, "then");
        if (ul.state === "read" && !ul.isFrozen) {
          text = `${past("the user was frozen")} The user is not frozen now.`;
          todoK = tryNow(STILL); tone = "warn"; key = "last-frozen-ended";
        }
      } else if (k === "hours") {
        claim("hoursOpen", false, "then");
        const noHours = facts.profile.state === "read" && !hours;
        if (hoursNow?.state === "inside" || noHours) {
          text = `${past("it was outside the login hours then")} ${noHours ? "The profile has no login hours set now." : "Right now is inside the login hours."}`;
          todoK = tryNow(STILL); tone = "warn"; key = "last-hours-ended";
        }
      }
      if (old) {
        // An old failure is not today's problem until someone tries again: the first step is to try now, then look again here.
        // When another reason that holds now is already the main answer (the same state, or any other), only say what happened and when.
        const otherNow = reasons.some((r) => !r.secondary);
        if (!otherNow) text += " Login History shows no sign-in attempt by this person since, so this may not be the reason now.";
        const TRY_AGAIN = "Ask them to try again now.";
        const rest = todoK === KIND_TODO[k] && OLD_TODO[k] ? OLD_TODO[k] : todoK.map((t) => (t.startsWith(TRY_AGAIN) ? t.slice(TRY_AGAIN.length).trim() : t)).filter(Boolean);
        todoK = [...TRY_NOW_FIRST, ...rest];
        tone = "warn";
      }
      add({ key, tone, text, todo: todoK, link: k === "hours" ? "profile" : "user", row: newest, history: true });
    } else if (newest && lastFailure && isRecent(lastFailure.time, now)) {
      add({
        key: "recovered", tone: "ok",
        text: `We found nothing blocking this user now. Their last sign-in worked (${stamp(newest.time, tz)}), after a failed attempt on ${stamp(lastFailure.time, tz)} (${lastFailure.status.words.charAt(0).toLowerCase()}${lastFailure.status.words.slice(1)}).`,
        todo: ["If they still cannot sign in, ask what they see on screen and when. The problem may be new, or come from something we cannot see."], link: null, row: lastFailure,
      });
    }
  } else {
    cannotSee.push("Login History (it could not be read, so failed sign-ins are not known).");
  }
  const plural = (n) => `sign-in${n === 1 ? "" : "s"}`;
  const lateRows = (rows, who, extra) => {
    const recent = rows.filter((r) => isRecent(r.time, now));
    const lead = recent.length
      ? `${recent.length} ${plural(recent.length)} ${who} failed in the last ${RECENT_DAYS} days (latest: ${failureReasonWords(recent[0], tz)}).`
      : `${rows.length} ${plural(rows.length)} ${who} failed in the rows read, the latest more than ${RECENT_DAYS} days ago (${failureReasonWords(rows[0], tz)}).`;
    return `${lead}${extra}`;
  };
  if (programFailures.length) {
    const lock = programFailures.some((r) => r.status.kind === "wrongPassword" && !isRefresh(r)) ? " Repeated wrong passwords from a program can lock this user too." : "";
    const refresh = programFailures.some(isRefresh) ? " A refused refresh token is an app trying to renew its own saved sign-in, not the person typing a password." : "";
    add({ key: "integration", tone: "warn", secondary: true, text: lateRows(programFailures, "by a program (an integration or API signing in as this user)", `${lock}${refresh}`), todo: [], link: null });
  }
  if (backgroundFailures.length) {
    add({
      key: "background", tone: "warn", secondary: true,
      text: lateRows(backgroundFailures, "in the background (by Salesforce itself or from a one-time login link)", " These are not the person typing their login."),
      todo: [], link: null,
    });
  }
  // Only sign-ins by programs, and nothing else that blocks the user: say plainly that no sign-in by the person was seen.
  if (programOnly && !reasons.some((r) => !r.secondary)) {
    const n = logins.length;
    const limit = facts.logins.limit;
    const atLimit = Boolean(limit) && n >= limit;
    const bgWords = "background sign-in" + (background.length === 1 ? "" : "s") + " by Salesforce itself or from a one-time login link";
    const who = programs.length && background.length ? `${programs.length} by a program, ${background.length} ${bgWords}`
      : programs.length ? (n === 1 ? "it is by a program" : "all are by a program")
        : (n === 1 ? `it is a ${bgWords}` : `all are ${bgWords}`);
    const said = [];
    if (programs.length) said.push(programFailures.length ? `Programs signing in as this user did fail (${programFailures.length} of ${n}).` : "Programs signing in as this user did not fail in these rows.");
    if (background.length) said.push(backgroundFailures.length ? `Background sign-ins did fail (${backgroundFailures.length} of ${n}).` : "Background sign-ins did not fail in these rows.");
    add({
      key: "programOnly", tone: "unsure", link: "user", meaning: "a reason there",
      text: `No sign-in by this person was found in the ${n} sign-in row${n === 1 ? "" : "s"} read (${who}), so we cannot say why they cannot log in. `
        + said.join(" ")
        + (atLimit ? ` The list is at its limit of ${limit} rows, so older sign-ins by the person may exist.` : ""),
      todo: [
        "Ask the person exactly what they see (the message and the time). Then look for that time in Login History and in Setup's Identity Verification History.",
        ...(programFailures.length ? ["If the program is the problem, fix the password or token saved in that program. Do not change this user's password for it: that would break the program."] : []),
        "If they sign in with single sign-on, ask whoever runs your identity provider: some failures there never reach Salesforce.",
      ],
    });
  }

  // 5. Verification history, only to explain an unfinished verification.
  let verificationNote = null;
  if (facts.verifications.state === "read") {
    const bad = verifications.filter((v) => String(v.status || "").toLowerCase() !== "succeeded");
    if (bad.length && newest && newest.status.kind === "verification") {
      verificationNote = `Verification history: the latest entry is "${verifications[0].status}" (${verifications[0].means || "unknown method"}, ${stamp(verifications[0].time, tz)}).`;
    }
    checked.push(`Verification History: ${verifications.length} recent entr${verifications.length === 1 ? "y" : "ies"}.`);
  } else if (facts.verifications.state !== "none") {
    cannotSee.push("Verification History (it could not be read).");
  }

  // 6. What is never visible.
  cannotSee.push("Some failed single sign-on attempts never reach Login History, so \"no failed sign-ins\" is not proof that none happened.",
    "The org's own trusted IP ranges and lockout settings, and whether this user has a passkey or other verification method set up.");

  // Parts that could explain the problem and could not be read (Verification History only adds a note, so it is not one).
  const unread = []; // phrases after "We could not read"
  const unreadKeys = [];
  if (ul.state === "unreadable") { unread.push("whether the user is frozen or locked out"); unreadKeys.push("lock"); }
  if (facts.logins.state === "unreadable") { unread.push("Login History"); unreadKeys.push("logins"); }
  if (facts.profile.state === "unreadable") { unread.push("the profile's login hours and IP ranges"); unreadKeys.push("profile"); }
  if (hoursUnclear) unreadKeys.push("hoursNow");
  const unreadCount = unreadKeys.length;
  const listWords = (a) => (a.length < 2 ? a.join("") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);
  const readSentence = unread.length ? `We could not read ${listWords(unread)}` : "";
  const hoursSentence = hoursUnclear ? `We could not tell whether now is inside the profile's login hours, because ${hoursUnclear}` : "";
  const unreadSentences = [readSentence, hoursSentence].filter(Boolean);
  // The unreadable parts followed by what that means: "..., so there may be another reason." or several sentences and "So there may be ...".
  const withMeaning = (meaning) => (unreadSentences.length === 1 ? `${unreadSentences[0]}, so there may be ${meaning}.` : `${unreadSentences.join(". ")}. So there may be ${meaning}.`);
  const unreadTodo = [];
  if (unreadKeys.includes("lock")) unreadTodo.push("Check in Setup whether the user is frozen or locked out (Users > the user).");
  if (unreadKeys.includes("logins")) unreadTodo.push("Look at the user's Login History in Setup.");
  if (unreadKeys.includes("profile")) unreadTodo.push("Check the profile's Login Hours and Login IP Ranges in Setup (Profiles > the profile).");
  if (unreadKeys.includes("hoursNow")) unreadTodo.push("Check the profile's Login Hours in Setup, and the org's time zone (Setup > Company Information).");
  if (unreadCount) unreadTodo.push("If you cannot look in Setup yourself, ask an admin with more access to check the user.", "Then ask the user exactly what they see (the message and the time).");

  const rule = signInRule(facts);
  const primary = reasons.find((r) => !r.secondary);
  let headline;
  let todo;
  if (primary && primary.key === "recovered" && unreadCount) {
    const t = primary.text.replace(/^We found nothing blocking this user now\. /, "");
    headline = { key: "recovered", tone: "unsure", text: `We found nothing blocking this user in what we could read${unread.length ? `, but ${readSentence.charAt(0).toLowerCase()}${readSentence.slice(1)}` : ""}. ${hoursSentence ? `${hoursSentence}. ` : ""}${t}` };
    todo = unreadTodo;
  } else if (primary) {
    const more = !unreadCount ? "" : ` ${withMeaning(primary.meaning || (primary.history || primary.key === "system" ? "another reason" : "a second reason"))}`;
    headline = { key: primary.key, tone: primary.tone, text: primary.text + more };
    if (unreadCount) todo = [...primary.todo, ...unreadTodo];
  } else if (unreadCount >= 2) {
    headline = { key: "unreadable", tone: "unsure", text: `We could not read enough to say why this user cannot sign in. ${unreadSentences.join(". ")}.` };
    todo = unreadTodo;
  } else if (unreadCount === 1) {
    headline = { key: "nothing", tone: "unsure", text: `We found nothing in what we could read${unread.length ? `, but we could not read ${unread[0]}` : `. ${hoursSentence}`}.` };
    todo = unreadTodo;
  } else {
    headline = {
      key: "nothing", tone: "unsure",
      text: "We found nothing that explains why this user cannot sign in.",
    };
  }
  if (!todo) todo = primary ? primary.todo
    : ["Ask the user exactly what they see (the message and the time). Then look for that time in Login History and in Setup's Identity Verification History.",
      "If they sign in with single sign-on, ask whoever runs your identity provider: some failures there never reach Salesforce."];
  const link = primary && !(headline.key === "recovered" && unreadCount) ? primary.link : "user";
  const alsoFound = reasons.filter((r) => r !== primary && !(r.tone === "ok")).map((r) => r.text);

  return {
    headline, todo, link, alsoFound, checked, cannotSee, logins, rule, verificationNote,
    lastFailure, lastSuccess, hours: hoursSummary(facts, hours, hoursNow, tz), ips: ipSummary(facts, newest, lastFailure),
    primaryRow: primary?.row || null, reasonKey: headline.key,
    unread: unreadKeys, claims,
  };
}

function hoursSummary(facts, days, now, tz) {
  if (facts.profile.state === "none") return { state: "none", text: "Login hours do not apply to a system user." };
  if (facts.profile.state !== "read") return { state: "unreadable", text: "The profile's login hours could not be read, so we cannot say whether login hours play a part." };
  if (!days) return { state: "none", text: "No login hours are set on this profile." };
  const tzName = facts.orgTimeZone || "the org's time zone (could not be read)";
  const rows = days.map((d) => ({ day: DAY_NAME(d.day), text: dayWords(d).text }));
  const nowText = now.state === "inside" ? "Right now is inside the login hours." : now.state === "outside" ? "Right now is outside the login hours." : `We cannot tell whether right now is inside the login hours: ${now.why}.`;
  return { state: "set", zone: tzName, rows, nowState: now.state, text: `Login hours are set (times are in the org's time zone, ${tzName}). ${nowText}` };
}

function ipSummary(facts, newest, lastFailure) {
  if (facts.profile.state === "none") return { state: "none", text: "Login IP ranges do not apply to a system user.", ranges: [] };
  if (facts.profile.state !== "read") return { state: "unreadable", text: "The profile's login IP ranges could not be read, so we cannot say whether they play a part.", ranges: [] };
  const ranges = facts.profile.ipRanges || [];
  if (!ranges.length) return { state: "none", text: "No login IP ranges are set on this profile. (The org's own trusted IP ranges are not read here.)", ranges: [] };
  let note = "";
  const ref = lastFailure && lastFailure.status.kind === "ip" ? lastFailure : null;
  if (ref && ref.ip) {
    const inside = ipInRanges(ref.ip, ranges);
    note = inside === false ? ` The address of the refused sign-in is outside these ranges.` : inside === true ? " The address of the refused sign-in is inside these ranges, so look at the org's trusted IP ranges too." : " The address of the refused sign-in could not be compared with these ranges.";
  }
  return { state: "set", ranges, text: `This profile only allows sign-in from ${ranges.length} IP range${ranges.length === 1 ? "" : "s"}.${note}`, note };
}

// ---------- copy for a ticket ----------

/** Plain text for a ticket. The user's name and username go in; no IP address unless the reason is the IP address. */
export function copyText(facts, result, ctx = {}) {
  const tz = ctx.timeZone;
  const L = [];
  L.push("Why can't this user log in?");
  L.push(`Org: ${ctx.orgName || "unknown"}`);
  L.push(`Checked: ${whenStamp(ctx.now || new Date(), tz)}`);
  L.push(`User: ${facts.user.name} (${facts.user.username}), profile ${facts.user.profile || "unknown"}`);
  L.push("");
  L.push(`Reason: ${result.headline.text}`);
  if (result.todo.length) { L.push("What to do:"); for (const t of result.todo) L.push(`- ${t}`); }
  if (result.alsoFound.length) { L.push("Also found:"); for (const t of result.alsoFound) L.push(`- ${t}`); }
  const ipReason = result.reasonKey === "last-ip";
  if (result.primaryRow && ipReason && result.primaryRow.ip) L.push(`Address that was refused: ${result.primaryRow.ip}`);
  if (result.primaryRow && !result.primaryRow.status.ok) L.push(`Salesforce's status text: ${result.primaryRow.status.own}`);
  if (result.verificationNote) L.push(result.verificationNote);
  if (result.hours.state === "set" && (result.reasonKey === "hoursNow" || result.reasonKey === "last-hours")) {
    L.push(result.hours.text);
    for (const r of result.hours.rows) L.push(`  ${r.day}: ${r.text}`);
  } else if (result.hours.state === "unreadable") L.push(result.hours.text);
  if (result.rule.state !== "no") L.push(`Sign-in rule: ${result.rule.headline}`);
  L.push("");
  L.push("Checked:");
  for (const c of result.checked) L.push(`- ${c}`);
  L.push("Cannot be seen:");
  for (const c of result.cannotSee) L.push(`- ${c}`);
  return L.join("\n");
}

/** Clipboard write with a plain "not copied" answer instead of an error. */
export async function copyWithFallback(text, clipboard) {
  try {
    if (!clipboard || typeof clipboard.writeText !== "function") return { copied: false };
    await clipboard.writeText(text);
    return { copied: true };
  } catch {
    return { copied: false };
  }
}

// ---------- demo: a made-up org ----------

const DEMO_ORG_TZ = "America/Los_Angeles";
const DEMO_HINTS = [
  "Ines Inactive: the user is inactive.",
  "Frank Frozen: the user is frozen.",
  "Lena Locked: locked out by wrong passwords.",
  "Walt Wrong: the last attempt had a wrong password.",
  "Hana Hours: outside the profile's login hours right now (the page shows the hours).",
  "Ivan IPblocked: the address was not allowed.",
  "Vera Verify: verification not finished.",
  "Sam Sso: a single sign-on problem.",
  "Fiona Fixed: a failure two days ago, then a sign-in that worked.",
  "Nora Nothing: nothing found, so the page says what it checked and what it cannot see.",
  "Paul Privileged: the passkey rule applies (System Administrator).",
  "Una Unreadable: Login History and the user's lock state could not be read.",
  "Automated Process: a system user, so nobody signs in as it.",
  "Pete Program: a program was refused (security token, old SOAP sign-in); these go under what else was found, not the headline.",
  "Olga Old: the last sign-in by the person failed five weeks ago and there has been none since, so the page says it may not be the reason now.",
  "Pam Programonly: only programs signed in as this user (wrong passwords), so the page says no sign-in by the person was found.",
  "Bram Background: a wrong password 90 minutes ago, then a newer background sign-in (Salesforce's own) that worked; the wrong password stays the headline and the background row is tagged.",
];

const mins = (n, now) => new Date(now.getTime() - n * 60000).toISOString();
const row = (now, minutesAgo, o) => ({
  id: `0Ya${String(minutesAgo).padStart(12, "0")}`, time: mins(minutesAgo, now), type: "Application", subType: "", statusText: "Success", ip: "192.0.2.10",
  application: "Browser", browser: "Chrome 131", platform: "Windows 11", country: "US", authMethod: "", ...o,
});

/** The made-up org: users with the facts the reader would return, dated from `now`. Every value is invented. */
export function demoModel(now = new Date()) {
  const hoursWindow = (() => {
    const p = zoneParts(now, DEMO_ORG_TZ) || { minutes: 600 };
    // A window that does not include now: one to two hours ahead, or the first hour of the day when that would pass midnight.
    const start = p.minutes + 60 < 1380 ? p.minutes + 60 : 0;
    const end = p.minutes + 60 < 1380 ? start + 60 : 60;
    return Object.fromEntries(DAYS.flatMap((d) => [[`${d}Start`, start], [`${d}End`, end]]));
  })();
  const base = (id, name, username, extra = {}) => ({
    schema: FACTS_SCHEMA, readAt: now.toISOString(), orgTimeZone: DEMO_ORG_TZ,
    user: { id, name, username, isActive: true, userType: "Standard", profile: "Standard User", profileId: "00e000000000001AAA" },
    userLogin: { state: "read", isFrozen: false, isPasswordLocked: false },
    logins: { state: "read", rows: [row(now, 3000), row(now, 1500)], limit: 50 },
    verifications: { state: "read", rows: [] },
    profile: { state: "read", loginHours: null, ipRanges: [] },
    grants: { state: "read", sysAdminProfile: false, items: [] },
    problems: [],
    ...extra,
  });
  const u = (n) => `005000000000${String(n).padStart(3, "0")}AAA`;
  const facts = {};
  const put = (n, name, username, extra, userExtra) => {
    const f = base(u(n), name, username, extra);
    if (userExtra) f.user = { ...f.user, ...userExtra };
    facts[f.user.id] = f;
  };
  put(1, "Ines Inactive", "ines.inactive@example.com", {}, { isActive: false });
  put(2, "Frank Frozen", "frank.frozen@example.com", { userLogin: { state: "read", isFrozen: true, isPasswordLocked: false } });
  put(3, "Lena Locked", "lena.locked@example.com", {
    userLogin: { state: "read", isFrozen: false, isPasswordLocked: true },
    logins: { state: "read", limit: 50, rows: [row(now, 30, { statusText: "Invalid Password" }), row(now, 40, { statusText: "Invalid Password" }), row(now, 45, { statusText: "Invalid Password" })] },
  });
  put(4, "Walt Wrong", "walt.wrong@example.com", {
    logins: { state: "read", limit: 50, rows: [row(now, 20, { statusText: "Invalid Password" }), row(now, 25, { statusText: "Invalid Password" }), row(now, 2000)] },
  });
  put(5, "Hana Hours", "hana.hours@example.com", {
    profile: { state: "read", loginHours: hoursWindow, ipRanges: [] },
    logins: { state: "read", limit: 50, rows: [row(now, 90, { statusText: "Restricted Time" }), row(now, 3000)] },
  }, { profile: "Office Hours Profile" });
  put(6, "Ivan IPblocked", "ivan.ipblocked@example.com", {
    profile: { state: "read", loginHours: null, ipRanges: [{ start: "198.51.100.0", end: "198.51.100.255", description: "Head office" }] },
    logins: { state: "read", limit: 50, rows: [row(now, 15, { statusText: "Restricted IP", ip: "203.0.113.9", country: "DE" }), row(now, 3000)] },
  }, { profile: "Office Network Profile" });
  put(7, "Vera Verify", "vera.verify@example.com", {
    logins: { state: "read", limit: 50, rows: [row(now, 12, { statusText: "Failed: Computer activation required" }), row(now, 4000)] },
    verifications: { state: "read", rows: [{ id: "0Qt000000000001", time: mins(11, now), means: "Email", activity: "Login", status: "InProgress", policy: "DeviceActivation", loginHistoryId: "0Ya000000000012", remarks: "" }] },
  });
  put(8, "Sam Sso", "sam.sso@example.com", {
    logins: { state: "read", limit: 50, rows: [row(now, 18, { type: "SAML Idp Initiated SSO", statusText: "Failed: SAML assertion invalid", authMethod: "" }), row(now, 5000, { type: "SAML Idp Initiated SSO" })] },
  });
  put(9, "Fiona Fixed", "fiona.fixed@example.com", {
    logins: { state: "read", limit: 50, rows: [row(now, 60), row(now, 2880, { statusText: "Invalid Password" }), row(now, 2890, { statusText: "Invalid Password" }), row(now, 9000)] },
  });
  put(10, "Nora Nothing", "nora.nothing@example.com", {});
  put(11, "Paul Privileged", "paul.privileged@example.com", {
    grants: { state: "read", sysAdminProfile: true, items: [{ perm: "Modify All Data", label: "Modify All Data", via: { kind: "group", label: "Platform Admin Group" } }] },
    logins: { state: "read", limit: 50, rows: [row(now, 100, { type: "Remote Access 2.0", subType: "OAuth JWT Bearer", application: "Nightly sync", browser: "", platform: "" }), row(now, 3000)] },
  }, { profile: "System Administrator" });
  put(12, "Una Unreadable", "una.unreadable@example.com", {
    userLogin: { state: "unreadable", raw: "INSUFFICIENT_ACCESS: no access to UserLogin" },
    logins: { state: "unreadable", rows: [], raw: "INSUFFICIENT_ACCESS: no access to LoginHistory" },
    verifications: { state: "unreadable", rows: [], raw: "sObject type 'VerificationHistory' is not supported" },
    profile: { state: "unreadable", loginHours: null, ipRanges: [], raw: "INSUFFICIENT_ACCESS" },
    grants: { state: "unreadable", sysAdminProfile: false, items: [], raw: "INSUFFICIENT_ACCESS" },
  });
  put(13, "Automated Process", "autoproc@example.com", {
    userLogin: { state: "none", system: true },
    logins: { state: "read", rows: [], limit: 50 },
    verifications: { state: "none", rows: [], system: true },
    profile: { state: "none", system: true },
    grants: { state: "none", system: true },
  }, { userType: "AutomatedProcess", profile: "Automated Process" });
  put(14, "Pete Program", "pete.program@example.com", {
    logins: { state: "read", limit: 50, rows: [
      row(now, 10, { type: "Other Apex API", subType: "SOAP API", statusText: "Failed: SOAP Login Disabled", application: "N/A", browser: "CURL", platform: "Unknown" }),
      row(now, 14, { type: "Other Apex API", subType: "SOAP API", statusText: "Failed: API security token required", application: "N/A", browser: "CURL", platform: "Unknown", ip: "203.0.113.50" }),
      row(now, 200), row(now, 3000)] },
  });
  put(15, "Olga Old", "olga.old@example.com", {
    logins: { state: "read", limit: 50, rows: [row(now, 35 * 1440, { statusText: "Invalid Password" }), row(now, 36 * 1440), row(now, 40 * 1440)] },
  });
  put(16, "Pam Programonly", "pam.programonly@example.com", {
    logins: { state: "read", limit: 50, rows: [
      row(now, 25, { type: "Other Apex API", subType: "SOAP API", statusText: "Invalid Password", application: "N/A", browser: "CURL", platform: "Unknown", ip: "203.0.113.60" }),
      row(now, 55, { type: "Other Apex API", subType: "SOAP API", statusText: "Invalid Password", application: "N/A", browser: "CURL", platform: "Unknown", ip: "203.0.113.60" }),
      row(now, 300, { type: "Remote Access 2.0", subType: "OAuth JWT Bearer", application: "Nightly sync", browser: "", platform: "" })] },
  });
  put(17, "Bram Background", "bram.background@example.com", {
    logins: { state: "read", limit: 50, rows: [
      row(now, 10, { type: "Remote Access 2.0", subType: "Internal Salesforce Authentication", application: "Salesforce Mobile", browser: "", platform: "" }),
      row(now, 90, { statusText: "Invalid Password" }),
      row(now, 3000)] },
  });
  const users = Object.values(facts).map((f) => ({ ...f.user, isActive: f.user.isActive }));
  return { org: { name: "Demo org (made up)" }, hints: DEMO_HINTS, users, facts };
}

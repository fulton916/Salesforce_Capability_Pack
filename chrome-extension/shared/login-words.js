// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Plain words for sign-in history rows, shared by "Why can't this user log in?" (tools/login-check) and "What broke since
// yesterday?" (tools/what-broke): what Salesforce's Status text means, and how a sign-in came in (browser, single sign-on,
// program ...). Pure: no browser, no network. Rules: never claim more than the text shows; Salesforce's own text is always
// kept (`own`); an unknown text is shown as it is, never as fine.

/**
 * Salesforce's own status text, plain-words kind and a short plain sentence for it. Unknown texts keep their own words.
 * `program: true` marks a refusal that only a program sign-in meets (not a person at a browser).
 * Texts seen in a real org (checked with real sign-ins): "Success", "Invalid Password", "Restricted Time" (outside login
 * hours), "Restricted IP" (address not in the profile's ranges), "Failed: Computer activation required",
 * "Failed: API security token required" and "Failed: SOAP Login Disabled". The other patterns (lockout, SSO, inactive,
 * frozen, no access, the older "Failed: ..." wordings) were NOT seen and are matched loosely. Seen later in real orgs:
 * "Failed: Not approved", "No community access", "Lightning Login required", "Failed: InResponseTo Invalid" and
 * "Failed: Missing Consumer Key Parameter".
 */
export function statusInfo(status) {
  const s = String(status || "").trim();
  const l = s.toLowerCase();
  const own = s || "(no status)";
  if (l === "success") return { kind: "success", ok: true, words: "Signed in", own };
  // Seen: program sign-ins only. A browser sign-in is not asked for the token and does not use SOAP.
  if (/api security token/.test(l)) return { kind: "apiToken", ok: false, program: true, words: "Refused: a program signed in from an unknown address without the security token (not a problem for browser sign-in)", own };
  if (/soap login/.test(l)) return { kind: "soapDisabled", ok: false, program: true, words: "Refused: a program used the old SOAP sign-in, which is switched off", own };
  // Seen in real orgs (the words say only what the text says):
  if (/not approved/.test(l)) return { kind: "notApproved", ok: false, words: "Refused: the connected app is not approved for this user", own };
  if (/community access|no (site|portal) access/.test(l)) return { kind: "noCommunity", ok: false, words: "Refused: this user has no access to the Experience Cloud site (community)", own };
  if (/lightning login/.test(l)) return { kind: "lightningLogin", ok: false, words: "Refused: Lightning Login is required for this user", own };
  if (/inresponseto/.test(l)) return { kind: "sso", ok: false, words: "Single sign-on problem: the answer from the identity provider did not match the request (often an old or bookmarked login page)", own };
  if (/missing consumer key/.test(l)) return { kind: "missingKey", ok: false, program: true, words: "Refused: a program's sign-in request came without its app key (consumer key)", own };
  if (/password lockout|locked out|\blocked\b/.test(l)) return { kind: "locked", ok: false, words: "Refused: the account was locked after too many wrong passwords", own }; // not seen: the history only said "Invalid Password"
  if (/invalid password|wrong password|invalid username|incorrect password/.test(l)) return { kind: "wrongPassword", ok: false, words: "Wrong password", own };
  if (/restricted time|login hour|outside.*hour|time restrict|hours/.test(l)) return { kind: "hours", ok: false, words: "Refused: outside the profile's login hours", own };
  if (/restricted ip|\bip\b|trusted|network|restricted domain|address/.test(l)) return { kind: "ip", ok: false, words: "Refused: the IP address is not allowed", own };
  if (/sso|saml|federat|assertion|identity provider|idp/.test(l)) return { kind: "sso", ok: false, words: "Single sign-on problem", own };
  // NOT seen in a real org: the text "Failed: Passkey required" is made up. We do not know what Salesforce writes when a passkey stops a sign-in.
  // Any status that names a passkey is told apart from the code-based verification, so it is not explained as an unfinished code.
  if (/passkey/.test(l)) return { kind: "passkey", ok: false, words: "Passkey needed", own };
  if (/computer activation|verification|activation|mfa|two.?factor/.test(l)) return { kind: "verification", ok: false, words: "Verification not finished", own };
  if (/inactive/.test(l)) return { kind: "inactive", ok: false, words: "Refused: the user was inactive", own };
  if (/frozen/.test(l)) return { kind: "frozen", ok: false, words: "Refused: the user was frozen", own };
  if (/no salesforce\.?com access|no access/.test(l)) return { kind: "noAccess", ok: false, words: "Refused: no Salesforce access", own };
  return { kind: "other", ok: false, words: `Failed (Salesforce says: ${own})`, own };
}

// Sign-in types and subtypes, decided on LoginType and LoginSubType separately (pairs seen in real orgs).
// Programs: types that only programs use, and Remote Access sign-ins that need no person at a browser.
const PROGRAM_TYPES = new Set(["other apex api", "partner product", "networks portal api only", "datajunction", "db replication", "sync",
  "ajax toolkit", "apex office toolkit", "excel integration", "outlook integration", "salesforce outlook integration", "sales anywhere"]);
/** The LoginType values a program sign-in can have (lower case; SOQL compares text without regard to case), for a filter that
 * keeps a long query short. The answer is still sorted with howInfo: a type listed here is not always a program. */
export const PROGRAM_LOGIN_TYPES = [...PROGRAM_TYPES, "remote access 2.0", "remote access client"];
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

/** "person", "program" or "background" for a sign-in: a refusal that only a program meets stays a program's, whatever the
 * type says. `status` is statusInfo(...), `how` is howInfo(...). */
export function loginRole(status, how) {
  return how.role === "background" ? "background" : how.role === "program" || status.program === true ? "program" : "person";
}

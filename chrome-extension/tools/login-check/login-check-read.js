// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "Why can't this user log in?". GET only: SOQL (and the Tooling query for the profile) through shared/sfconn.js.
//
// `readLoginFacts(api, user)` returns the facts that login-check-logic.js `analyze` turns into an answer. Only the user
// itself is fatal. Every other part (lock state, Login History, Verification History, the profile's hours and IP ranges,
// permissions, the org's time zone) is read on its own: a part that cannot be read becomes `state: "unreadable"` with
// Salesforce's raw text kept for the folded Technical details, and the answer says so instead of showing it as fine.

import { soqlString, useNewestVersion } from "../../shared/sfconn.js";
import { FACTS_SCHEMA, PlainError, PRIVILEGED, isSystemUserType } from "./login-check-logic.js";

const ID_RE = /^[A-Za-z0-9]{15,18}$/;
export const LOGIN_LIMIT = 50;
export const VERIFICATION_LIMIT = 20;

const rawOf = (e) => (e?.status === 401 ? "" : e?.message || String(e || ""));

/** Run one part of the read; a failure is returned as {state: "unreadable", raw}, never thrown (a 401 is: the session is gone). */
async function part(fn) {
  try {
    return await fn();
  } catch (e) {
    if (e?.status === 401) throw e;
    return { state: "unreadable", raw: rawOf(e) };
  }
}

/** Does this error look like "that column is not there" (an older or different org)? */
const columnMissing = (e) => /INVALID_FIELD|No such column/i.test(`${e?.errorCode || ""} ${e?.message || ""}`);

export const userQuery = (id) => `SELECT Id, Name, Username, IsActive, UserType, ProfileId, Profile.Name, LastLoginDate FROM User WHERE Id = ${soqlString(id)}`;
export const userLoginQuery = (id) => `SELECT Id, UserId, IsFrozen, IsPasswordLocked FROM UserLogin WHERE UserId = ${soqlString(id)}`;
export const loginHistoryQuery = (id) => `SELECT Id, LoginTime, LoginType, LoginSubType, SourceIp, Status, Application, Browser, Platform, AuthMethodReference, CountryIso FROM LoginHistory WHERE UserId = ${soqlString(id)} ORDER BY LoginTime DESC LIMIT ${LOGIN_LIMIT}`;
export const verificationQuery = (id) => `SELECT Id, VerificationTime, VerificationMethod, Activity, Status, Policy, LoginHistoryId, Remarks FROM VerificationHistory WHERE UserId = ${soqlString(id)} ORDER BY VerificationTime DESC LIMIT ${VERIFICATION_LIMIT}`;
export const profileQuery = (id) => `SELECT Id, Metadata FROM Profile WHERE Id = ${soqlString(id)}`;
export const orgQuery = "SELECT TimeZoneSidKey FROM Organization";
const PERM_COLUMNS = PRIVILEGED.map((p) => `PermissionSet.${p.api}`).join(", ");
export const assignmentQuery = (id, withDates = true) => `SELECT PermissionSetId, PermissionSetGroupId${withDates ? ", IsActive, IsRevoked, ExpirationDate" : ""}, PermissionSet.Label, PermissionSet.Type, PermissionSet.IsOwnedByProfile, PermissionSet.Profile.Name, ${PERM_COLUMNS} FROM PermissionSetAssignment WHERE AssigneeId = ${soqlString(id)}`;

async function readLogins(api, id) {
  const { records } = await api.query(loginHistoryQuery(id));
  return {
    state: "read", limit: LOGIN_LIMIT,
    rows: records.map((r) => ({
      id: r.Id, time: r.LoginTime, type: r.LoginType || "", subType: r.LoginSubType || "", statusText: r.Status || "", ip: r.SourceIp || "",
      application: r.Application || "", browser: r.Browser || "", platform: r.Platform || "", country: r.CountryIso || "",
      authMethod: r.AuthMethodReference || "",
    })),
  };
}

async function readVerifications(api, id) {
  const { records } = await api.query(verificationQuery(id));
  return {
    state: "read",
    rows: records.map((r) => ({ id: r.Id, time: r.VerificationTime, means: r.VerificationMethod || "", activity: r.Activity || "", status: r.Status || "", policy: r.Policy || "", loginHistoryId: r.LoginHistoryId || "", remarks: r.Remarks || "" })),
  };
}

/** The profile's login hours and IP ranges: Tooling `Metadata` can only be asked for one row at a time. */
async function readProfile(api, profileId) {
  if (!ID_RE.test(profileId || "")) return { state: "unreadable", raw: "The user's profile Id was not returned." };
  const { records } = await api.query(profileQuery(profileId), { tooling: true });
  const m = records[0]?.Metadata;
  if (!records[0] || !m) return { state: "unreadable", raw: "The profile's settings were not returned." };
  const ranges = (Array.isArray(m.loginIpRanges) ? m.loginIpRanges : []).map((r) => ({ start: r.startAddress || "", end: r.endAddress || "", description: r.description || "" }));
  return { state: "read", loginHours: m.loginHours && typeof m.loginHours === "object" ? m.loginHours : null, ipRanges: ranges };
}

/** The permissions that make a user privileged, and where each comes from (the profile's own permission set, a permission set, or a group). */
async function readGrants(api, id, profileName, now) {
  let records;
  try {
    ({ records } = await api.query(assignmentQuery(id)));
  } catch (e) {
    if (!columnMissing(e)) throw e;
    ({ records } = await api.query(assignmentQuery(id, false)));
  }
  const items = [];
  let sysAdminProfile = false;
  const notes = [];
  for (const r of records) {
    const s = r.PermissionSet;
    if (!s) continue;
    if (r.IsRevoked === true) continue;
    if (r.ExpirationDate && new Date(r.ExpirationDate).getTime() <= now.getTime()) continue;
    if (s.Type === "Session") { notes.push(`${s.Label} only counts once it is activated in a session, so it was not counted.`); continue; }
    const kind = s.IsOwnedByProfile === true ? "profile" : r.PermissionSetGroupId || s.Type === "Group" ? "group" : "set";
    const label = kind === "profile" ? s.Profile?.Name || profileName : s.Label;
    if (kind === "profile" && label === "System Administrator") sysAdminProfile = true;
    for (const p of PRIVILEGED) {
      if (s[p.api] === true) items.push({ perm: p.label, label: p.label, via: { kind, label } });
    }
  }
  return { state: "read", sysAdminProfile, items, notes };
}

/**
 * Read what the page needs about one user. `user` is a pick from the user search ({id, name, ...}).
 * Returns facts (schema "sf-login-check/1"); see login-check-logic.js `analyze`.
 */
export async function readLoginFacts(api, user, opts = {}) {
  if (!ID_RE.test(user?.id || "")) throw new PlainError("That user does not look right. Pick the user again.");
  const progress = opts.progress || (() => {});
  const now = opts.now || new Date();
  await useNewestVersion(api);

  progress("Reading the user…");
  const { records } = await api.query(userQuery(user.id));
  const u = records[0];
  if (!u) throw new PlainError("This user could not be found. They may have been deleted. Search again.");
  const profileName = u.Profile?.Name || "";

  progress("Reading sign-ins, lock state and the profile…");
  // A system user does not sign in: its profile hours, verification history and passkey rule do not apply, so they are not read.
  const system = isSystemUserType(u.UserType);
  const notApplicable = { state: "none", system: true };
  const [userLogin, logins, verifications, profile, org, grants] = await Promise.all([
    part(async () => {
      const r = (await api.query(userLoginQuery(u.Id))).records[0];
      // A system user (Automated Process and the like) has no UserLogin row: nobody signs in as it.
      if (!r && isSystemUserType(u.UserType)) return { state: "none", system: true };
      if (!r) return { state: "unreadable", raw: "No lock record was returned for this user." };
      return { state: "read", ...(typeof r.Id === "string" ? { id: r.Id } : {}), isFrozen: r.IsFrozen === true, isPasswordLocked: r.IsPasswordLocked === true }; // `id` is the UserLogin record that the unfreeze and unlock buttons change
    }),
    part(() => readLogins(api, u.Id)),
    system ? { ...notApplicable, rows: [] } : part(() => readVerifications(api, u.Id)),
    system ? notApplicable : part(() => readProfile(api, u.ProfileId)),
    part(async () => ({ state: "read", zone: (await api.query(orgQuery)).records[0]?.TimeZoneSidKey || "" })),
    system ? notApplicable : part(() => readGrants(api, u.Id, profileName, now)),
  ]);

  const problems = [];
  for (const [what, p] of [["the user's lock state", userLogin], ["Login History", logins], ["Verification History", verifications], ["the profile's login hours and IP ranges", profile], ["the org's time zone", org], ["the user's permissions", grants]]) {
    if (p.state === "unreadable") problems.push({ what, raw: p.raw || "" });
  }
  return {
    schema: FACTS_SCHEMA,
    readAt: now.toISOString(),
    apiVersion: api.apiVersion,
    orgTimeZone: org.state === "read" && org.zone ? org.zone : "",
    user: { id: u.Id, name: u.Name, username: u.Username, isActive: u.IsActive === true, userType: u.UserType || "", profile: profileName, profileId: u.ProfileId || "", lastLogin: u.LastLoginDate || null },
    userLogin, logins, verifications, profile, grants, problems,
  };
}

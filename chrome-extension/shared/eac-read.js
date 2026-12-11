// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Read Einstein Activity Capture data, for the Einstein Activity Capture page and the User access page (read-only: SOQL queries and one describeGlobal, no writes).
//
// Never use COUNT() on UserEmailCalendarSync or ActivityUsrConnectionStatus: it returns 0 even when rows
// exist. Never filter either object with a WHERE: a real org answers with a generic server error. Every row is
// read (paged) and filtered in memory, also for one user.

import { chunk, soqlString } from "./sfconn.js";
import { EAC_OFF_TEXT, buildEacRows, eacItem } from "./eac-logic.js";

const ID_CHUNK = 200;
const OFF_PATTERN = /INVALID_TYPE|not supported|sObject type/i;
export const SAFE_ID = /^[A-Za-z0-9]{15,18}$/;
const id15 = (v) => (v ? String(v).slice(0, 15) : "");
const fmt = (n) => Number(n).toLocaleString("en-US");

// UserName is the person's display name (it has spaces and no @), not a username.
const STATUS_FIELDS = "Id, UserId, UserName, ConfigurationName, EmailAddress, ConnectivityStatus, RecommendedActionTitle, RecommendedActionDescription, " +
  "IsTermsOfServiceAccepted, GlobalOauthTermsState, ContactsSynced, EventsSynced, UserOnboardingStatus";
const USER_FIELDS = "Id, Name, Username, Email, IsActive";

/** The two permissions that give access to Einstein Activity Capture ("Use Einstein Activity Capture" and "... Standard"). */
export const EAC_PERMISSION_FIELDS = ["PermissionsAutomaticActivityCapture", "PermissionsStdAutomaticActivityCapture"];

/** Only Ids that look like Ids go into a query. */
export const safeIds = (ids) => [...new Set(ids.filter((i) => typeof i === "string" && SAFE_ID.test(i)))];

function featureOff(e) {
  const err = new Error(EAC_OFF_TEXT);
  err.featureOff = true; // a feature that is off is not a problem: no warning
  err.cause = e;
  return err;
}

const NEXT_PAGE = /^\/services\/data\/v\d{2}\.\d\/query\/[A-Za-z0-9-]+$/;
const MAX_PAGES = 500; // 2,000 rows a page: a million rows; more than this is an error in the strict form
const INCOMPLETE = () => Object.assign(new Error("The answer from Salesforce was incomplete."), { incomplete: true });
/** A failure that says a field does not exist in this org (so the other permission field may still work), not a short or broken answer. */
export const fieldMissing = (e) => e?.errorCode === "INVALID_FIELD" || /No such column/i.test(e?.message || "");
/** One page as the strict form wants it: an object with a list of records (each an object) and `done` exactly true or false. */
function wholePage(p) {
  if (!p || typeof p !== "object" || Array.isArray(p) || !Array.isArray(p.records) || (p.done !== true && p.done !== false)) throw INCOMPLETE();
  if (p.totalSize !== undefined && p.totalSize !== null && (!Number.isInteger(p.totalSize) || p.totalSize < 0)) throw INCOMPLETE();
  if (p.records.some((r) => !r || typeof r !== "object" || Array.isArray(r))) throw INCOMPLETE();
}

/** Run a query and follow every page; `onCount(n)` is told the rows read so far after each page.
 *  `strict` (only for the lists the Einstein Activity Capture page decides from): the answer is whole or an error. Every page has a list of records and
 *  `done` true or false; "not done" needs a next address of the usual shape that was not used before; a total that is a number equals the rows read.
 *  Without it the old, lenient reading is kept (the User access page and the other readers are not changed). */
export async function queryPaged(api, soql, onCount = () => {}, { strict = false } = {}) {
  let page = await api.get(`/services/data/v${api.apiVersion}/query/?q=${encodeURIComponent(soql)}`);
  if (strict) wholePage(page);
  const records = [...(page.records || [])];
  onCount(records.length);
  if (!strict) {
    const seen = new Set(); // the same next address again would never end
    while (!page.done && page.nextRecordsUrl && !seen.has(page.nextRecordsUrl)) {
      seen.add(page.nextRecordsUrl);
      page = await api.get(page.nextRecordsUrl);
      records.push(...(page.records || []));
      onCount(records.length);
    }
    return records;
  }
  const total = page.totalSize ?? null, used = new Set();
  for (let pages = 1; !page.done; pages++) {
    const next = page.nextRecordsUrl;
    if (pages >= MAX_PAGES || typeof next !== "string" || !NEXT_PAGE.test(next) || used.has(next)) throw INCOMPLETE();
    used.add(next);
    page = await api.get(next);
    wholePage(page);
    if ((page.totalSize ?? null) !== total) throw INCOMPLETE();
    records.push(...page.records);
    onCount(records.length);
  }
  if (total !== null && records.length !== total) throw INCOMPLETE();
  return records;
}

async function readInChunks(api, ids, build, onCount = () => {}, strict = false) {
  const out = [];
  for (const part of chunk(ids, ID_CHUNK)) {
    out.push(...(await queryPaged(api, build(part.map(soqlString).join(", ")), () => {}, { strict })));
    onCount(out.length);
  }
  return out;
}

/**
 * The name of each configuration Id, from the object behind the 063 prefix. A harmless try: no queryable object has that
 * prefix in some orgs. The main source of names is the status rows (see buildEacRows).
 */
async function readConfigNames(api, assignments) {
  const wanted = new Set(assignments.map((a) => a.ConfigurationId).filter(Boolean));
  if (!wanted.size) return {};
  try {
    const { sobjects = [] } = await api.describeGlobal();
    const obj = sobjects.find((o) => o.keyPrefix === "063")?.name;
    if (!obj || !/^[A-Za-z0-9_]+$/.test(obj)) return {};
    const { records } = await api.query(`SELECT Id, Name FROM ${obj}`);
    return Object.fromEntries(records.map((r) => [r.Id, r.Name]));
  } catch {
    return {}; // not a problem: the names come from the status rows
  }
}

/**
 * Ids of the active users who have Einstein Activity Capture access: a permission set (also a profile's own, or a group's
 * combined one) with "Use Einstein Activity Capture" or "... Standard". If one permission field does not exist in this
 * org, the other is used; if both fail, `ids` is null and `note` says so in plain words. Read-only; paged.
 */
export async function readEacAccessUserIds(api, { onCount = () => {}, strict = false } = {}) {
  const [a, b] = EAC_PERMISSION_FIELDS;
  const sql = (cond) => `SELECT AssigneeId FROM PermissionSetAssignment WHERE Assignee.IsActive = true AND (${cond})`;
  const attempts = [
    sql(`PermissionSet.${a} = true OR PermissionSet.${b} = true`),
    sql(`PermissionSet.${a} = true`),
    sql(`PermissionSet.${b} = true`),
  ];
  let first = null;
  try {
    return { ids: safeIds((await queryPaged(api, attempts[0], onCount, { strict })).map((r) => r.AssigneeId)), note: "", error: null };
  } catch (e) { first = e; }
  // One of the two fields may not exist in this org: ask each alone and use every answer that works.
  const got = [];
  let worked = false;
  for (const s of attempts.slice(1)) {
    try { got.push(...(await queryPaged(api, s, onCount, { strict })).map((r) => r.AssigneeId)); worked = true; } catch (e) {
      // strict: only "this field does not exist" lets the other field's answer stand alone; a short or broken answer for one of them is not a list
      if (strict && !fieldMissing(e)) { worked = false; first = first || e; break; }
    }
  }
  if (worked) return { ids: safeIds(got), note: "", error: first };
  return { ids: null, note: "Who has Einstein Activity Capture access could not be read, so the list of users in no configuration is not shown.", error: first };
}

/**
 * The raw EAC data. `forUser` ({userId, profileId}) limits it to one user (and their profile); without it,
 * every row is read. Throws a `featureOff` error when the objects are not there (or not visible); if only one of
 * the two objects fails the other is still used and the problem goes to `warnings`.
 */
export async function readEacRaw(api, { forUser = null, progress = () => {}, strict = false } = {}) {
  const warnings = [];
  const failures = [];
  const ownerIds = forUser ? safeIds([forUser.userId, forUser.profileId]) : [];
  const run = async (what, fn) => {
    try { return await fn(); } catch (e) { failures.push(e); warnings.push(`${what}: ${e.message}`); return null; }
  };

  // Both EAC objects are read whole (no WHERE) and narrowed in memory.
  let statuses = await run("Einstein Activity Capture connection status", () =>
    queryPaged(api, `SELECT ${STATUS_FIELDS} FROM ActivityUsrConnectionStatus`, (n) => progress(`Reading… ${fmt(n)} connections`), { strict }));
  if (statuses && forUser) statuses = statuses.filter((s) => id15(s.UserId) === id15(forUser.userId));

  let assignments = await run("Einstein Activity Capture assignments", () =>
    queryPaged(api, "SELECT Id, AssignedId, ConfigurationId FROM UserEmailCalendarSync", (n) => progress(`Reading… ${fmt(n)} assignments`), { strict }));
  if (assignments && forUser) assignments = assignments.filter((r) => ownerIds.some((id) => id15(id) === id15(r.AssignedId)));

  if (statuses === null && assignments === null) {
    const e = failures[0];
    if (failures.every((f) => OFF_PATTERN.test(`${f?.errorCode || ""} ${f?.message || ""}`))) throw featureOff(e);
    throw e;
  }
  if (statuses === null && failures.some((f) => OFF_PATTERN.test(`${f?.errorCode || ""} ${f?.message || ""}`)) && !assignments.length) throw featureOff(failures[0]);
  if (strict && assignments === null) throw failures[0]; // without the assignments, "who is in no configuration" would be a guess
  assignments = assignments || [];

  const configs = await readConfigNames(api, assignments);
  const users = new Map(); // id15 -> user record
  const addUsers = (list) => { for (const u of list) users.set(id15(u.Id), u); };
  let profiles = {};
  const profileMembers = {};
  let accessUserIds = null;
  let accessNote = "";
  const gaps = []; // strict only: what a read of people could not give, in a sentence for the page
  let unread = false;
  if (!forUser) {
    progress("Reading… the users' names");
    const userIds = safeIds([...(statuses || []).map((s) => s.UserId), ...assignments.map((a) => a.AssignedId).filter((i) => String(i).startsWith("005"))]);
    try {
      addUsers(await readInChunks(api, userIds, (list) => `SELECT ${USER_FIELDS} FROM User WHERE Id IN (${list})`, (n) => progress(`Reading… ${fmt(n)} users`), strict));
    } catch (e) {
      warnings.push(`Could not read the user names (${e.message}).`);
      if (strict) gaps.push("The names of some users could not be read, so some people show without a name and inactive users may not be marked as inactive.");
    }

    // Everyone on an assigned profile is a member, so read each profile's users (active and inactive).
    const profileIds = safeIds(assignments.map((a) => a.AssignedId).filter((i) => String(i).startsWith("00e")));
    try {
      profiles = Object.fromEntries((await readInChunks(api, profileIds, (list) => `SELECT Id, Name FROM Profile WHERE Id IN (${list})`, () => {}, strict)).map((p) => [p.Id, p.Name]));
    } catch (e) {
      warnings.push(`Could not read the profile names (${e.message}).`);
      if (strict) gaps.push("The names of the profiles could not be read, so they show as \"A profile\".");
    }
    let readSoFar = users.size;
    for (const pid of profileIds) {
      try {
        const list = await queryPaged(api, `SELECT ${USER_FIELDS} FROM User WHERE ProfileId = ${soqlString(pid)}`, (n) => progress(`Reading… ${fmt(readSoFar + n)} users`), { strict });
        readSoFar += list.length;
        addUsers(list);
        profileMembers[pid] = list.map((u) => u.Id);
      } catch (e) {
        warnings.push(`Could not read the users of the profile ${profiles[pid] || pid} (${e.message}).`);
        if (strict) gaps.push(`The users of the profile ${profiles[pid] || "with the Id " + pid} could not be read completely, so people who are in a configuration only through this profile are missing from the lists and the counts.`);
      }
    }

    // Who has EAC access, so the ones who are in no configuration can be listed.
    progress("Reading… who has Einstein Activity Capture access");
    const access = await readEacAccessUserIds(api, { onCount: (n) => progress(`Reading… ${fmt(n)} users with access`), strict });
    accessNote = access.note;
    if (!access.ids && strict) unread = true;
    if (access.ids) {
      accessUserIds = access.ids;
      const inConfig = new Set([...(statuses || []).map((s) => id15(s.UserId)), ...userIds.map(id15), ...Object.values(profileMembers).flat().map(id15)]);
      const need = access.ids.filter((i) => !inConfig.has(id15(i)) && !users.has(id15(i)));
      try {
        addUsers(await readInChunks(api, need, (list) => `SELECT ${USER_FIELDS} FROM User WHERE Id IN (${list})`, () => {}, strict));
      } catch (e) {
        warnings.push(`Could not read the names of users with access (${e.message}).`);
        if (strict) { // a list of users in no configuration that lacks some of them must not be drawn
          accessUserIds = null; unread = true;
          accessNote = "The names of the users with Einstein Activity Capture access could not be read, so the list of users in no configuration is not shown.";
        }
      }
    }
  }
  const main = failures.length ? "Part of the Einstein Activity Capture data could not be read, so the list may be incomplete." : "";
  const partial = [main, ...gaps].filter(Boolean).join(" ");
  return { statuses: statuses || [], assignments, configs, users: [...users.values()], profiles, profileMembers, accessUserIds, accessNote, statusesRead: statuses !== null, warnings, partial, unread: unread || !!partial };
}

/** One user's EAC list items for the summary (matched later by configuration name). */
export async function readUserEac(api, { userId, profileId, profileName }) {
  const raw = await readEacRaw(api, { forUser: { userId, profileId } });
  const { rows } = buildEacRows({ ...raw, single: { userId, profileId, profileName } });
  return { items: rows.map(eacItem), warnings: raw.warnings, partial: raw.partial };
}

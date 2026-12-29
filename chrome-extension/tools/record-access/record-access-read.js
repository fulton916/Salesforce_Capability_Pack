// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Read the facts for "Why can a user see this record?" from an org (schema "sf-record-access/1").
//
// Read-only: every call is a SELECT, a COUNT or a describe through SfApi. Nothing is written to the
// org and nothing is stored. Only the record itself may throw (with a plain message); every other area
// fails softly: it is left out, a plain sentence goes to `notes` and the raw error to `warnings`.

import { chunk, soqlString } from "../../shared/sfconn.js";
import { readRoles } from "../../shared/roles-read.js";
import { ACCESS_SCHEMA, to18, looksLikeId, exactFirst } from "./record-access-logic.js";
import { neededFields } from "./record-access-rules.js";
import { readMetadata } from "../../shared/metadata-read.js";
import { describeFacts } from "../../shared/criteria.js";
import { SHARING_FIELD_TYPES, usableFields, readFieldValues } from "../../shared/criteria-read.js";
import { parseSharingRules, criteriaFields, fromGroupNames, openRecalcs, RECALC_ACTIONS, stamp } from "./record-access-sharing.js";

const ID_CHUNK = 200;
const MAX_DEPTH = 10; // levels of groups inside groups
const MAX_SHARE_ROWS = 2000;
const MAX_MEMBER_USERS = 3000; // members looked at when working out who is above a group's members
const MAX_MEMBER_GROUPS = 300; // groups inside groups
const IDENT = /^[A-Za-z0-9_]+$/;
// The account's sharing carries one access level for each kind of child record (AccountShare.CaseAccessLevel ...).
const ACCOUNT_CHILD_LEVEL = {
  Case: { share: "CaseAccessLevel", role: "CaseAccessForAccountOwner" },
  Opportunity: { share: "OpportunityAccessLevel", role: "OpportunityAccessForAccountOwner" },
  Contact: { share: "ContactAccessLevel", role: "ContactAccessForAccountOwner" },
};
const list = (ids) => ids.map(soqlString).join(", ");
const uniq = (a) => [...new Set(a.filter(Boolean))];

const isOff = (e) => /INVALID_TYPE|not supported|sObject type|INVALID_FIELD/i.test(`${e?.errorCode || ""} ${e?.message || ""}`);

/** Run `fn`; on failure leave `fallback`, put a plain sentence in notes and the raw error in warnings. With `quietIfOff` a feature
 *  that is not on in this org gives no sentence. `onUnread()` is told about every other failure, so the facts can say what was not read. */
async function soft(out, what, fn, fallback, { quietIfOff = false, onUnread } = {}) {
  try {
    return await fn();
  } catch (e) {
    const w = typeof what === "function" ? what() : what;
    out.warnings.push(`${w}: ${e?.message || e}`);
    if (!(quietIfOff && isOff(e))) {
      out.notes.push(`${w} could not be read, so it was not checked. Your user may not have permission to see it.`);
      onUnread?.();
    }
    return fallback;
  }
}

const blank = () => ({ notes: [], warnings: [] });

// ---------- retry a read that failed for a passing reason ----------

const RETRY_STATUS = new Set([500, 502, 503, 504]);
const RETRY_CODES = new Set(["SERVER_UNAVAILABLE"]); // only with a 5xx status (or none)

/** Is this failure one that is worth trying again (the network dropped, or Salesforce or a proxy was briefly unavailable)?
 *  A session that ran out (401), a bad request, no permission, no such thing and every query error are not. */
export function isTransient(e) {
  if (!e) return false;
  if (e.status === undefined || e.status === null) return !e.errorCode; // fetch itself failed: no answer at all
  if (e.status >= 400 && e.status < 500) return false; // any 4xx is never retried, whatever the errorCode
  return RETRY_STATUS.has(e.status) || RETRY_CODES.has(e.errorCode);
}

/** The same api, but each GET is tried again after a short wait when it failed for a passing reason: at most
 *  `delays.length` more tries (default two: 300 ms, then 1 s). Reads only, so trying again changes nothing in the org.
 *  `sleep` is injectable so tests do not wait. The caller's api object is left as it is. */
export function withRetry(api, { delays = [300, 1000], sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const wrapped = Object.create(api);
  wrapped.get = async (...args) => {
    for (let i = 0; ; i++) {
      try {
        return await api.get(...args);
      } catch (e) {
        if (i >= delays.length || !isTransient(e)) throw e;
        await sleep(delays[i]);
      }
    }
  };
  return wrapped;
}

// ---------- how many reads run at once, and what is kept for the page session ----------

/** How many requests may be in flight at once. Enough to overlap the waiting, few enough not to flood the org or the browser. */
export const MAX_IN_FLIGHT = 6;

/** The same api, but at most `max` GETs are on their way at once; the rest wait their turn (first come, first served).
 *  Only a single GET holds a place, never a whole query or chain, so waiting cannot deadlock. The caller's api object is left
 *  as it is. An api that is already limited is returned as it is. */
export function withLimit(api, max = MAX_IN_FLIGHT) {
  if (api.__limited) return api;
  const wrapped = Object.create(api);
  wrapped.__limited = true;
  const waiting = [];
  let active = 0;
  const release = () => { active--; const next = waiting.shift(); if (next) { active++; next(); } };
  const slot = (call) => async (...args) => {
    if (active >= max) await new Promise((r) => waiting.push(r));
    else active++;
    try {
      return await call(...args);
    } finally {
      release();
    }
  };
  wrapped.get = slot((...a) => api.get(...a));
  wrapped.fetch = slot((...a) => api.fetch(...a)); // the sharing-rule read (shared/metadata-read.js) calls fetch itself and takes a place too
  return wrapped;
}

/** The store for one record's facts, and when the first of them was read. */
const recordStore = () => ({ facts: new Map(), at: null });

/** What the page keeps between two Explains (in page memory only; nothing is stored anywhere). `org` holds the org-wide
 *  lists (roles, territories); `rec` holds the facts of one record (with its sharing and restriction rules) and is replaced
 *  by an empty one when another record is explained. It is replaced, never emptied: a run that is still reading keeps its
 *  own record's store, so it cannot put its facts where the next record's run would find them.
 *  Only reads that worked are kept: a failed read is forgotten at once, so the next Explain tries it again. */
export function createReadCache() {
  return { org: new Map(), rec: recordStore(), recId: null, hits: 0 };
}

/** Forget the facts of the record (the org-wide lists stay). */
export function clearRecordFacts(cache) {
  cache.rec = recordStore();
  cache.recId = null;
}

/** Run `load` once per key; later asks get the same answer (a copy, so a caller cannot change what is kept). */
async function remembered(cache, store, key, load) {
  if (!store.has(key)) {
    const p = (async () => load())(); // starts at once, so it takes its place in the queue in the order the caller started it
    p.catch(() => { if (store.get(key) === p) store.delete(key); }); // never keep a failure
    store.set(key, p);
  } else cache.hits++;
  return structuredClone(await store.get(key));
}

// ---------- the record ----------

/** Name of the share object and its two field names, from describe. null when the object has no share table (Salesforce
 *  answers "no such object", HTTP 404). Any other failure throws: the table may well be there, so it was not checked. */
async function shareMeta(api, objectApi) {
  const shareName = /__c$/.test(objectApi) ? objectApi.replace(/__c$/, "__Share") : `${objectApi}Share`;
  try {
    const d = await api.describe(shareName);
    const names = new Set((d.fields || []).map((f) => f.name));
    const parentField = ["ParentId", `${objectApi}Id`].find((n) => names.has(n));
    const accessField = ["AccessLevel", `${objectApi}AccessLevel`].find((n) => names.has(n));
    if (!parentField || !accessField) return null;
    return { name: shareName, parentField, accessField };
  } catch (e) {
    if (e?.status === 404) return null;
    throw e;
  }
}

async function describeById(api, id) {
  const prefix = id.slice(0, 3);
  const { sobjects = [] } = await api.describeGlobal();
  const o = sobjects.find((s) => s.keyPrefix === prefix);
  if (!o || !IDENT.test(o.name)) return null;
  const d = await api.describe(o.name);
  return { api: o.name, label: d.label || o.label || o.name, plural: d.labelPlural || o.labelPlural || d.label || o.name, describe: d, custom: !!(d.custom ?? o.custom) };
}

async function nameOf(api, obj, id) {
  const nf = obj.describe.fields.find((f) => f.nameField)?.name;
  if (!nf) return id;
  const { records } = await api.query(`SELECT ${nf} FROM ${obj.api} WHERE Id = ${soqlString(id)}`);
  return records[0]?.[nf] || id;
}

/** The record, its object and org-wide default. Throws a plain Error when the record cannot be found. */
export async function readRecordContext(api, recordId) {
  const out = blank();
  if (!looksLikeId(recordId)) throw new Error("That does not look like a record Id or a link to a record.");
  const id = to18(recordId);
  let obj;
  try {
    obj = await describeById(api, id);
  } catch (e) {
    if (e?.status === 401) throw e;
    throw new Error("Could not find out what kind of record this is. If you have been away a while, reload the Salesforce tab and try again.");
  }
  if (!obj) throw new Error("This looks like a record Id, but Salesforce does not know what kind of record it is. Check the link.");

  const owd = { internal: null, external: null };
  await soft(out, "The org-wide default", async () => {
    const { records } = await api.query(`SELECT InternalSharingModel, ExternalSharingModel FROM EntityDefinition WHERE QualifiedApiName = ${soqlString(obj.api)}`);
    owd.internal = records[0]?.InternalSharingModel || null;
    owd.external = records[0]?.ExternalSharingModel || null;
  }, null);

  const fields = obj.describe.fields;
  const nameField = fields.find((f) => f.nameField)?.name;
  const hasOwner = fields.some((f) => f.name === "OwnerId");
  let parentField = null;
  // Tasks and events point to two records: "Related to" (WhatId) and the person they are about (WhoId).
  const isActivity = fields.some((f) => f.name === "WhatId") && fields.some((f) => f.name === "WhoId");
  if (isActivity) {
    parentField = "WhatId";
  } else if (owd.internal === "ControlledByParent" || !hasOwner) {
    const refs = fields.filter((f) => f.type === "reference" && (f.referenceTo || []).length === 1);
    parentField = (refs.find((f) => f.cascadeDelete) || refs.find((f) => f.name === "AccountId") || refs.find((f) => f.name === "ParentId"))?.name || null;
  }
  // Cases, Opportunities and Contacts also get access through their account (the account's own sharing).
  const acctField = ACCOUNT_CHILD_LEVEL[obj.api] && fields.some((f) => f.name === "AccountId") ? "AccountId" : null;
  const cols = ["Id", nameField, hasOwner ? "OwnerId" : null, parentField, acctField, isActivity ? "WhoId" : null].filter(Boolean);
  const { records } = await api.query(`SELECT ${uniq(cols).join(", ")} FROM ${obj.api} WHERE Id = ${soqlString(id)}`);
  const r = records[0];
  if (!r) throw new Error("Salesforce found no such record, or your own user cannot see it. Check the link.");

  const rec = {
    id: r.Id, object: obj.api, name: (nameField && r[nameField]) || r.Id, ownerId: null, ownerKind: null, ownerName: "", ownerRoleId: null,
    parentId: parentField ? r[parentField] || null : null, parentObject: null, parentObjectLabel: "", parentName: "",
    whoId: null, whoObjectLabel: "", whoName: "",
    accountId: acctField ? r[acctField] || null : null, accountName: "",
  };
  if (isActivity) {
    // With nothing in "Related to", the person is the only related record and counts as the parent.
    if (!rec.parentId && r.WhoId) rec.parentId = r.WhoId;
    else rec.whoId = r.WhoId || null;
  }
  if (hasOwner && r.OwnerId) {
    rec.ownerId = r.OwnerId;
    if (r.OwnerId.startsWith("005")) {
      rec.ownerKind = "user";
      await soft(out, "The owner", async () => {
        const { records: u } = await api.query(`SELECT Name, UserRoleId FROM User WHERE Id = ${soqlString(r.OwnerId)}`);
        rec.ownerName = u[0]?.Name || "";
        rec.ownerRoleId = u[0]?.UserRoleId || null;
      }, null);
    } else if (r.OwnerId.startsWith("00G")) {
      rec.ownerKind = "queue";
      await soft(out, "The owner queue", async () => {
        const { records: g } = await api.query(`SELECT Name FROM Group WHERE Id = ${soqlString(r.OwnerId)}`);
        rec.ownerName = g[0]?.Name || "";
      }, null);
    }
  }
  if (rec.parentId) {
    await soft(out, "The parent record", async () => {
      const po = await describeById(api, rec.parentId);
      if (!po) return;
      rec.parentObject = po.api;
      rec.parentObjectLabel = po.label;
      rec.parentName = await nameOf(api, po, rec.parentId);
    }, null);
  }
  if (rec.accountId) {
    await soft(out, "The account of the record", async () => {
      const { records: a } = await api.query(`SELECT Name FROM Account WHERE Id = ${soqlString(rec.accountId)}`);
      rec.accountName = a[0]?.Name || "";
    }, null);
  }
  if (rec.whoId) {
    await soft(out, "The person the record is about", async () => {
      const po = await describeById(api, rec.whoId);
      if (!po) return;
      rec.whoObjectLabel = po.label;
      rec.whoName = await nameOf(api, po, rec.whoId);
    }, null);
  }
  return {
    record: rec, owd,
    object: { api: obj.api, label: obj.label, plural: obj.plural, custom: obj.custom },
    notes: out.notes, warnings: out.warnings,
  };
}

// ---------- one user ----------

async function readSf(api, userId, recordId) {
  const { records } = await api.query(
    "SELECT RecordId, HasReadAccess, HasEditAccess, HasDeleteAccess, HasTransferAccess, HasAllAccess, MaxAccessLevel FROM UserRecordAccess " +
    `WHERE UserId = ${soqlString(userId)} AND RecordId = ${soqlString(recordId)}`
  );
  const r = records[0];
  if (!r) return null;
  return { read: r.HasReadAccess === true, edit: r.HasEditAccess === true, delete: r.HasDeleteAccess === true, transfer: r.HasTransferAccess === true, all: r.HasAllAccess === true, max: r.MaxAccessLevel || null };
}

const assignmentQuery = (userId, withDates) =>
  `SELECT PermissionSetId, PermissionSetGroupId${withDates ? ", IsActive, IsRevoked, ExpirationDate" : ""}, PermissionSet.Label, PermissionSet.Type, PermissionSet.PermissionSetGroupId, PermissionSet.IsOwnedByProfile, PermissionSet.Profile.Name, ` +
  "PermissionSet.PermissionsViewAllData, PermissionSet.PermissionsModifyAllData " +
  `FROM PermissionSetAssignment WHERE AssigneeId = ${soqlString(userId)}`;
const columnMissing = (e) => /INVALID_FIELD|No such column/i.test(`${e?.errorCode || ""} ${e?.message || ""}`);

/** Why an assignment gives nothing now: "expired", "revoked", "inactive", "session" (counts only while it is activated in a session), or
 *  null when it counts. A profile's own set always counts. An expired one says "expired" also when Salesforce marks it inactive or revoked. */
function whyNotCounted(r, now) {
  if (r.PermissionSet.IsOwnedByProfile) return null;
  if (r.ExpirationDate && stamp(r.ExpirationDate) <= now.getTime()) return "expired";
  if (r.IsRevoked === true) return "revoked";
  if (r.IsActive === false) return "inactive";
  return r.PermissionSet.Type === "Session" ? "session" : null;
}

/** Object permissions of the user over profile, permission sets and permission set groups (aggregate sets). `sets` are the ones that count now;
 *  `notCounted` the ones that would give something on this object but are expired, revoked, not active or only on in a session. */
async function readObjectSets(api, userId, objectApi, now) {
  let psa;
  try {
    ({ records: psa } = await api.query(assignmentQuery(userId, true)));
  } catch (e) {
    if (!columnMissing(e)) throw e;
    ({ records: psa } = await api.query(assignmentQuery(userId, false)));
  }
  // The group's own (aggregate) set already has muting applied. A component set of a group is not counted twice.
  // A session-based group's own set has Type "Session", not "Group": only its PermissionSet.PermissionSetGroupId tells.
  const isGroupSet = (r) => !!r.PermissionSet.PermissionSetGroupId || r.PermissionSet.Type === "Group";
  const isComponent = (r) => r.PermissionSetGroupId && !isGroupSet(r);
  psa = psa.filter((r) => r.PermissionSet);
  const rows = psa.filter((r) => !isComponent(r));
  const groupNames = new Map();
  const groupIds = uniq(rows.map((r) => r.PermissionSetGroupId));
  for (const part of chunk(groupIds, ID_CHUNK)) {
    try {
      const { records } = await api.query(`SELECT Id, MasterLabel FROM PermissionSetGroup WHERE Id IN (${list(part)})`);
      for (const g of records) groupNames.set(g.Id, g.MasterLabel);
    } catch { /* the permission set label is used instead */ }
  }
  const why = new Map(psa.map((r) => [r, whyNotCounted(r, now)]));
  const counts = new Set(psa.filter((r) => !why.get(r)).map((r) => r.PermissionSetId)); // also a set the user has through a group that counts
  const sets = new Map();
  for (const r of rows) {
    if (why.get(r) && (counts.has(r.PermissionSetId) || sets.has(r.PermissionSetId))) continue; // the assignment that counts wins
    const ps = r.PermissionSet;
    const kind = ps.IsOwnedByProfile ? "profile" : isGroupSet(r) ? "group" : "permissionSet";
    const name = kind === "profile" ? ps.Profile?.Name || ps.Label : kind === "group" ? groupNames.get(r.PermissionSetGroupId) || ps.Label : ps.Label;
    sets.set(r.PermissionSetId, {
      id: r.PermissionSetId, kind, name: name || "A permission set",
      read: false, create: false, edit: false, delete: false, viewAll: false, modifyAll: false,
      viewAllData: ps.PermissionsViewAllData === true, modifyAllData: ps.PermissionsModifyAllData === true,
      ...(why.get(r) ? { why: why.get(r), expired: why.get(r) === "expired" ? r.ExpirationDate : null } : {}),
    });
  }
  const ids = [...sets.keys()];
  for (const part of chunk(ids, ID_CHUNK)) {
    const { records } = await api.query(
      "SELECT ParentId, PermissionsRead, PermissionsCreate, PermissionsEdit, PermissionsDelete, PermissionsViewAllRecords, PermissionsModifyAllRecords " +
      `FROM ObjectPermissions WHERE SobjectType = ${soqlString(objectApi)} AND ParentId IN (${list(part)})`
    );
    for (const p of records) {
      const s = sets.get(p.ParentId);
      if (!s) continue;
      Object.assign(s, { read: p.PermissionsRead === true, create: p.PermissionsCreate === true, edit: p.PermissionsEdit === true, delete: p.PermissionsDelete === true, viewAll: p.PermissionsViewAllRecords === true, modifyAll: p.PermissionsModifyAllRecords === true });
    }
  }
  const all = [...sets.values()].map(({ id, ...s }) => s);
  const gives = (s) => s.read || s.edit || s.delete || s.viewAll || s.modifyAll || s.viewAllData || s.modifyAllData;
  return { sets: all.filter((s) => !s.why), notCounted: all.filter((s) => s.why && gives(s)) };
}

const GROUP_FIELDS = "Id, Name, DeveloperName, Type, RelatedId, DoesIncludeBosses";
const toGroup = (g) => ({ id: g.Id, name: g.Name || g.DeveloperName || "", type: g.Type, relatedId: g.RelatedId || null, includeBosses: g.DoesIncludeBosses === true, developerName: g.DeveloperName || "" });

/** The groups that contain the user, working upward level by level: groups of the user, of their role
 *  (and the roles above it that include subordinates), of their territories; then groups of those groups.
 *  Returns {groups: Map id -> group, edges: [{groupId, memberId}]}. */
async function readGroupsAbove(api, userId, roleChain, terrChain) {
  const groups = new Map();
  const edges = [];
  const seeds = [];
  const relIds = uniq([...roleChain, ...terrChain]);
  for (const part of chunk(relIds, ID_CHUNK)) {
    const { records } = await api.query(
      `SELECT ${GROUP_FIELDS} FROM Group WHERE RelatedId IN (${list(part)}) AND Type IN ('Role', 'RoleAndSubordinates', 'RoleAndSubordinatesInternal', 'Territory', 'TerritoryAndSubordinates')`
    );
    for (const g of records) { groups.set(g.Id, toGroup(g)); seeds.push(g.Id); }
  }
  let frontier = [userId, ...seeds];
  const seen = new Set(frontier);
  for (let depth = 0; depth < MAX_DEPTH && frontier.length; depth++) {
    const next = [];
    for (const part of chunk(frontier, ID_CHUNK)) {
      const { records } = await api.query(`SELECT GroupId, UserOrGroupId FROM GroupMember WHERE UserOrGroupId IN (${list(part)})`);
      for (const m of records) {
        edges.push({ groupId: m.GroupId, memberId: m.UserOrGroupId });
        if (!seen.has(m.GroupId)) { seen.add(m.GroupId); next.push(m.GroupId); }
      }
    }
    const fresh = next.filter((id) => !groups.has(id));
    for (const part of chunk(fresh, ID_CHUNK)) {
      const { records } = await api.query(`SELECT ${GROUP_FIELDS} FROM Group WHERE Id IN (${list(part)})`);
      for (const g of records) groups.set(g.Id, toGroup(g));
    }
    frontier = next;
  }
  return { groups, edges };
}

/** Everything strictly below `id` in a parent map (id -> parentId), cycle-safe, including `id` itself. */
function withBelow(parentMap, id) {
  const kids = new Map();
  for (const [c, p] of parentMap) if (p) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(c); }
  const out = new Set([id]);
  const stack = [id];
  while (stack.length) for (const c of kids.get(stack.pop()) || []) if (!out.has(c)) { out.add(c); stack.push(c); }
  return out;
}

/** Ids strictly above `id` in a parent map (nearest first), cycle-safe. */
function withAbove(parentMap, id) {
  const out = [];
  const seen = new Set([id]);
  let cur = parentMap.get(id);
  while (cur && !seen.has(cur)) { seen.add(cur); out.push(cur); cur = parentMap.get(cur); }
  return out;
}

/** For groups that give access to managers (and for a queue that owns the record): which roles the members
 *  have, going down through groups inside groups, role groups, role-and-subordinates groups and territory
 *  groups. Loops are safe. Returns {[groupId]: {roles: [{roleId, example, count}], users, capped}}.
 *  At most MAX_MEMBER_USERS members are looked at in total; `capped` says so. */
export async function readMemberRoles(api, targets, roleParent, terrParent, targetInfo = new Map()) {
  const children = new Map(); // group -> member ids
  const meta = new Map(); // group -> {type, relatedId}
  let capped = false;
  let frontier = targets.filter((t) => !targetInfo.has(t)); // territory groups have no member rows
  const seen = new Set(frontier);
  for (let depth = 0; frontier.length; depth++) {
    if (depth >= MAX_DEPTH || seen.size > MAX_MEMBER_GROUPS) { capped = true; break; }
    const next = [];
    for (const part of chunk(frontier, ID_CHUNK)) {
      const { records } = await api.query(`SELECT GroupId, UserOrGroupId FROM GroupMember WHERE GroupId IN (${list(part)})`);
      for (const m of records) {
        if (!children.has(m.GroupId)) children.set(m.GroupId, []);
        children.get(m.GroupId).push(m.UserOrGroupId);
        if (m.UserOrGroupId.startsWith("00G") && !seen.has(m.UserOrGroupId)) { seen.add(m.UserOrGroupId); next.push(m.UserOrGroupId); }
      }
    }
    for (const part of chunk(next, ID_CHUNK)) {
      const { records } = await api.query(`SELECT Id, Type, RelatedId FROM Group WHERE Id IN (${list(part)})`);
      for (const g of records) meta.set(g.Id, { type: g.Type, relatedId: g.RelatedId || null });
    }
    // Role and territory groups have no member rows: their members come from the role or territory.
    frontier = next.filter((id) => !/^(Role|Territory|Organization)/.test(meta.get(id)?.type || ""));
  }

  // Walk each target's tree. A territory group has no member rows: its members are the people assigned to the territory
  // (and, for "and below", to the territories under it). `targetInfo` says which targets are territory groups.
  const per = new Map(); // target -> {userIds, roleIds, terrIds}
  for (const t of targets) {
    const acc = { userIds: new Set(), roleIds: new Set(), terrIds: new Set() };
    const ti = targetInfo.get(t);
    if (ti?.relatedId && /^Territory/.test(ti.type)) {
      // The shared territory first, then each one above it (their people get the access too, so their managers do),
      // and for "and below" the ones under it. The order decides which member is named as the example.
      acc.terrIds.add(ti.relatedId);
      for (const r of withAbove(terrParent, ti.relatedId)) acc.terrIds.add(r);
      if (ti.type === "TerritoryAndSubordinates") for (const r of withBelow(terrParent, ti.relatedId)) acc.terrIds.add(r);
    }
    const visited = new Set();
    const stack = [t];
    while (stack.length) {
      const g = stack.pop();
      if (visited.has(g)) continue;
      visited.add(g);
      for (const m of children.get(g) || []) {
        if (m.startsWith("005")) { acc.userIds.add(m); continue; }
        const mm = meta.get(m);
        if (!mm) { stack.push(m); continue; }
        if (mm.type === "Role" && mm.relatedId) acc.roleIds.add(mm.relatedId);
        else if (/^RoleAndSubordinates/.test(mm.type) && mm.relatedId) for (const r of withBelow(roleParent, mm.relatedId)) acc.roleIds.add(r);
        else if (mm.type === "Territory" && mm.relatedId) acc.terrIds.add(mm.relatedId);
        else if (mm.type === "TerritoryAndSubordinates" && mm.relatedId) for (const r of withBelow(terrParent, mm.relatedId)) acc.terrIds.add(r);
        else if (mm.type === "Organization") continue;
        else stack.push(m);
      }
    }
    per.set(t, acc);
  }

  // Look the users up, once for all targets.
  const users = new Map(); // id -> {name, roleId}
  let budget = MAX_MEMBER_USERS;
  const take = (r) => { if (!users.has(r.Id)) users.set(r.Id, { name: r.Name, roleId: r.UserRoleId || null }); };
  const allUserIds = uniq([...per.values()].flatMap((a) => [...a.userIds]));
  for (const part of chunk(allUserIds, ID_CHUNK)) {
    const { records } = await api.query(`SELECT Id, Name, UserRoleId FROM User WHERE Id IN (${list(part)}) AND IsActive = true`);
    records.forEach(take);
  }
  const roleUsers = new Map(); // role id -> [{id, name}]
  const allRoleIds = uniq([...per.values()].flatMap((a) => [...a.roleIds]));
  for (const part of chunk(allRoleIds, ID_CHUNK)) {
    if (budget <= 0) { capped = true; break; }
    const { records } = await api.query(`SELECT Id, Name, UserRoleId FROM User WHERE UserRoleId IN (${list(part)}) AND IsActive = true LIMIT ${budget}`);
    if (records.length >= budget) capped = true;
    budget -= records.length;
    for (const r of records) { if (!roleUsers.has(r.UserRoleId)) roleUsers.set(r.UserRoleId, []); roleUsers.get(r.UserRoleId).push({ id: r.Id, name: r.Name }); }
  }
  const terrUsers = new Map(); // territory id -> [user id]
  const allTerrIds = uniq([...per.values()].flatMap((a) => [...a.terrIds]));
  for (const part of chunk(allTerrIds, ID_CHUNK)) {
    if (budget <= 0) { capped = true; break; }
    const { records } = await api.query(`SELECT UserId, Territory2Id FROM UserTerritory2Association WHERE Territory2Id IN (${list(part)}) LIMIT ${budget}`);
    if (records.length >= budget) capped = true;
    budget -= records.length;
    for (const r of records) { if (!terrUsers.has(r.Territory2Id)) terrUsers.set(r.Territory2Id, []); terrUsers.get(r.Territory2Id).push(r.UserId); }
  }
  const missing = uniq([...terrUsers.values()].flat()).filter((id) => !users.has(id));
  for (const part of chunk(missing, ID_CHUNK)) {
    const { records } = await api.query(`SELECT Id, Name, UserRoleId FROM User WHERE Id IN (${list(part)}) AND IsActive = true`);
    records.forEach(take);
  }

  const out = {};
  for (const [t, acc] of per) {
    const byRole = new Map(); // role id -> {roleId, example, count}
    const seenUsers = new Set();
    const addUser = (id, name, roleId, terrId) => {
      if (seenUsers.has(id) || !roleId) return;
      seenUsers.add(id);
      const e = byRole.get(roleId);
      if (e) e.count++; else byRole.set(roleId, { roleId, example: name, ...(terrId ? { terrId } : {}), count: 1 }); // terrId: where the example is assigned (territory groups)
    };
    for (const id of acc.userIds) { const u = users.get(id); if (u) addUser(id, u.name, u.roleId); }
    for (const r of acc.roleIds) for (const u of roleUsers.get(r) || []) addUser(u.id, u.name, r);
    for (const tid of acc.terrIds) for (const id of terrUsers.get(tid) || []) { const u = users.get(id); if (u) addUser(id, u.name, u.roleId, tid); }
    out[t] = { roles: [...byRole.values()], users: seenUsers.size, capped };
  }
  return out;
}

/** Search users by name or username, an exact match first. Wraps searchUsers (the list is sorted, and an exact
 *  name that fell outside the first 50 is added). */
export async function searchUsersExactFirst(api, text, searchUsers) {
  const res = await searchUsers(api, text);
  const t = String(text || "").trim();
  let users = res.users;
  if (t.length >= 2 && !users.some((u) => u.name.toLowerCase() === t.toLowerCase())) {
    try {
      const { records } = await api.query(`SELECT Id, Name, Username, IsActive, Profile.Name FROM User WHERE Name = ${soqlString(t)} LIMIT 5`);
      const extra = records.filter((r) => !users.some((u) => u.id === r.Id)).map((r) => ({ id: r.Id, name: r.Name, username: r.Username, isActive: r.IsActive === true, profile: r.Profile?.Name || "" }));
      users = [...extra, ...users];
    } catch { /* the plain search result is still good */ }
  }
  return { ...res, users: exactFirst(users, t) };
}

/** One user by Id (to put a user back after the page address changed). null when not found or the Id is not valid. */
export async function readUserById(api, id) {
  if (!/^[a-zA-Z0-9]{15,18}$/.test(String(id || ""))) return null;
  const { records } = await api.query(`SELECT Id, Name, Username, IsActive, Profile.Name FROM User WHERE Id = ${soqlString(id)} LIMIT 1`);
  const r = records[0];
  return r ? { id: r.Id, name: r.Name, username: r.Username, isActive: r.IsActive === true, profile: r.Profile?.Name || "" } : null;
}

function chainAbove(parentMap, id) {
  const out = [];
  const seen = new Set();
  let cur = id;
  while (cur && !seen.has(cur)) { seen.add(cur); out.push(cur); cur = parentMap.get(cur); }
  return out;
}

async function readTeamRole(api, objectApi, recordId, userId) {
  if (objectApi === "Account") {
    const { records } = await api.query(`SELECT TeamMemberRole FROM AccountTeamMember WHERE AccountId = ${soqlString(recordId)} AND UserId = ${soqlString(userId)}`);
    return records[0] ? records[0].TeamMemberRole || "Team member" : null;
  }
  if (objectApi === "Opportunity") {
    const { records } = await api.query(`SELECT TeamMemberRole FROM OpportunityTeamMember WHERE OpportunityId = ${soqlString(recordId)} AND UserId = ${soqlString(userId)}`);
    return records[0] ? records[0].TeamMemberRole || "Team member" : null;
  }
  if (objectApi === "Case") {
    const { records } = await api.query(`SELECT TeamRole.Name FROM CaseTeamMember WHERE ParentId = ${soqlString(recordId)} AND MemberId = ${soqlString(userId)}`);
    return records[0] ? records[0].TeamRole?.Name || "Team member" : null;
  }
  return null;
}

/** `softly(what, fn, fallback, options)` runs one count; an object that is not on in this org is left out without a word. */
async function readChildCounts(api, recordId, userId, softly) {
  const out = {};
  for (const o of ["Opportunity", "Case", "Contact"]) {
    await softly(`Child records (${o})`, async () => {
      out[o] = await api.count(`SELECT COUNT() FROM ${o} WHERE AccountId = ${soqlString(recordId)} AND OwnerId = ${soqlString(userId)}`);
    }, null, { quietIfOff: true });
  }
  return out;
}

/** The account behind a Case or Opportunity: its sharing rows with the level they give to the account's cases (or
 *  opportunities), and its owner with the level their role gives account owners. null when the record has no
 *  account or the object is neither. Rows that give "None" are left out (they give nothing). `unread` lists what failed ("rows", "owner"). One share query,
 *  one account query, one role query; the share query and the owner query run together. `memo(key, load)` runs a
 *  read once per record (the page keeps what it read). */
async function readAccountAccess(api, rec, objectApi, out, memo) {
  const lv = ACCOUNT_CHILD_LEVEL[objectApi];
  if (!lv || !rec.accountId) return null;
  const acc = { id: rec.accountId, name: rec.accountName || "", rows: [], truncated: false, owner: null, unread: [] };
  const outRows = blank();
  const outOwner = blank();
  let ownerRowLevel = null;
  await Promise.all([
    soft(outRows, "The account's sharing rows", async () => {
      const r = await memo("acctRows", async () => {
        const { records } = await api.query(
          `SELECT UserOrGroupId, RowCause, ${lv.share} FROM AccountShare WHERE AccountId = ${soqlString(rec.accountId)} LIMIT ${MAX_SHARE_ROWS}`
        );
        return { truncated: records.length >= MAX_SHARE_ROWS, rows: records.map((x) => ({ who: x.UserOrGroupId, level: x[lv.share], cause: x.RowCause })) };
      });
      acc.truncated = r.truncated;
      ownerRowLevel = r.rows.find((x) => x.cause === "Owner")?.level || null;
      acc.rows = r.rows.filter((x) => x.cause !== "Owner" && x.level && x.level !== "None");
    }, null, { onUnread: () => acc.unread.push("rows") }),
    soft(outOwner, "The account owner", async () => {
      const a = await memo("acctOwner", async () => {
        const { records } = await api.query(`SELECT OwnerId, Owner.Name, Owner.UserRoleId, Owner.IsActive FROM Account WHERE Id = ${soqlString(rec.accountId)}`);
        return records[0] || null;
      });
      if (!a?.OwnerId) return;
      acc.owner = { id: a.OwnerId, name: a.Owner?.Name || "", roleId: a.Owner?.UserRoleId || null, level: null };
      if (typeof a.Owner?.IsActive === "boolean") acc.owner.isActive = a.Owner.IsActive;
      if (acc.owner.roleId) {
        acc.owner.level = await memo(`acctOwnerRole:${acc.owner.roleId}`, async () => {
          const { records: r } = await api.query(`SELECT ${lv.role} FROM UserRole WHERE Id = ${soqlString(acc.owner.roleId)}`);
          return r[0]?.[lv.role] || null;
        });
      }
    }, null, { quietIfOff: true, onUnread: () => { if (!acc.owner) acc.unread.push("owner"); } }),
  ]);
  // The account's Owner sharing row, when it was read, is what Salesforce worked out from the role setting.
  if (acc.owner && ownerRowLevel) acc.owner.level = ownerRowLevel;
  out.notes.push(...outRows.notes, ...outOwner.notes);
  out.warnings.push(...outRows.warnings, ...outOwner.warnings);
  return acc;
}

// ---------- everything ----------

/** Read the facts for one or two users. `users` are {id, name} picks from searchUsers.
 *
 *  Reads that do not need each other run together (at most MAX_IN_FLIGHT requests at a time): the roles, the territories,
 *  the record's sharing rows, the account's sharing, the permission count and each user's own reads, for both users at once.
 *  Only what truly needs something else waits for it (group names need the sharing rows; the members of manager groups need
 *  the groups, the roles and the territories; a user's group walk needs their role and territories). Notes and warnings are
 *  put together in a fixed order, so the answer does not depend on which read finished first.
 *
 *  `cache` (from createReadCache) keeps the org-wide lists and the record's own facts between two Explains; with none given,
 *  nothing is kept. `progress(text)` is told "Reading… (n of m)" each time one of the m parts is done. `now` is the time an
 *  assignment's expiry is held against.
 *
 *  What could not be read is in the facts, so that it is never taken for "none": `unread` on the facts ("roles", "territories") and on
 *  each user ("groups", "territories", "object", "childCounts"). */
export async function readRecordAccess(rawApi, ctx, users, { progress = () => {}, cache = createReadCache(), now = new Date() } = {}) {
  const api = withLimit(rawApi);
  const rec = ctx.record;
  const objectApi = ctx.object.api;
  const isAccount = objectApi === "Account";
  if (cache.recId !== rec.id) { clearRecordFacts(cache); cache.recId = rec.id; }
  const record = cache.rec; // this run's own store for the whole run, whatever the page clears meanwhile
  let keptUsed = false; // true when any of the record's facts came from an earlier Explain
  const orgWide = (key, load) => remembered(cache, cache.org, key, load);
  const ofRecord = (key, load) => {
    if (record.facts.has(key)) keptUsed = true;
    else record.at ??= Date.now(); // when this record's facts were first read
    return remembered(cache, record.facts, key, load);
  };

  const total = 8 + users.length;
  let done = 0;
  // Once the run has ended (answered or failed) no more progress is told: reads still under way after an early failure
  // must not write "Reading… (7 of 8)" next to the error.
  let open = true;
  const say = (t) => { if (open) progress(t); };
  const tick = (p) => p.then((v) => { done++; say(`Reading… (${done} of ${total})`); return v; });
  say(`Reading… (0 of ${total})`);

  // Org-wide lists.
  const rolesU = tick((async () => {
    const o = blank();
    let unread = false;
    const res = await soft(o, "Roles", () => orgWide("roles", () => readRoles(api)), { roles: [] }, { onUnread: () => { unread = true; } });
    const roles = res.roles.map((r) => ({ id: r.id, parentId: r.parentId, name: r.name, apiName: r.apiName || "" }));
    return { o, unread, roles, roleParent: new Map(roles.map((r) => [r.id, r.parentId])) };
  })());
  const terrU = tick((async () => {
    const o = blank();
    let territories = { on: false, items: [], record: [] };
    let unread = false; // the list itself; an org without territories has nothing to read
    await soft(o, "Territories", async () => {
      const items = await orgWide("territories", async () => {
        const { records } = await api.query("SELECT Id, Name, DeveloperName, ParentTerritory2Id, Territory2Model.DeveloperName FROM Territory2 WHERE Territory2Model.State = 'Active'");
        return records.map((t) => ({ id: t.Id, parentId: t.ParentTerritory2Id || null, name: t.Name, apiName: t.DeveloperName || "", modelApi: t.Territory2Model?.DeveloperName || "" }));
      });
      territories = { on: true, items, record: [] };
      if (isAccount) {
        territories.record = await ofRecord("recordTerritories", async () => {
          const { records: ot } = await api.query(`SELECT Territory2Id, AssociationCause FROM ObjectTerritory2Association WHERE ObjectId = ${soqlString(rec.id)}`);
          return ot.map((t) => ({ id: t.Territory2Id, cause: t.AssociationCause || "" }));
        });
      }
    }, null, { quietIfOff: true, onUnread: () => { unread = !territories.on; } });
    return { o, unread, territories, terrParent: new Map(territories.items.map((t) => [t.id, t.parentId])), activeTerr: new Set(territories.items.map((t) => t.id)) };
  })());

  // Restriction rules and scoping rules on the record's object (Tooling API RestrictionRule), kept with the record's facts (read again for
  // a newly loaded record and by "Read it again"), and the record's own values for the fields the rule filters use. `read: false` (with the cause) is told apart from "no rules".
  const rulesU = tick((async () => {
    const o = blank();
    const rules = { read: false, error: "", items: [], recordValues: null };
    try {
      rules.items = await ofRecord(`rules:${objectApi}`, async () => {
        const { records } = await api.query(
          `SELECT Id, DeveloperName, MasterLabel, IsActive, TargetEntity, EnforcementType, UserCriteria, RecordFilter, Description FROM RestrictionRule WHERE TargetEntity = ${soqlString(objectApi)} AND IsActive = true`,
          { tooling: true }
        );
        return records.map((r) => ({
          id: r.Id, devName: r.DeveloperName, label: r.MasterLabel || "", type: r.EnforcementType || "", userCriteria: r.UserCriteria || "",
          recordFilter: r.RecordFilter || "", description: r.Description || "",
        }));
      });
      rules.read = true;
    } catch (e) {
      rules.error = e?.message || String(e);
      o.warnings.push(`Restriction and scoping rules: ${rules.error}`);
    }
    if (rules.read && rules.items.length) {
      const need = neededFields(rules.items);
      rules.userFields = [];
      try {
        rules.userFields = await usableFields(api, "User", need.user);
        const recFields = await usableFields(api, objectApi, need.record);
        rules.recordValues = await ofRecord(`ruleRecord:${recFields.join(",")}`, () => readFieldValues(api, objectApi, rec.id, recFields));
      } catch (e) {
        o.warnings.push(`The record's values for restriction and scoping rules: ${e?.message || e}`);
        o.notes.push("The record's own values could not be read, so restriction and scoping rule filters were not checked against it.");
      }
    }
    return { o, rules };
  })());

  // The record's own sharing rows.
  const sharesU = tick((async () => {
    const o = blank();
    const shares = { available: false, state: "unread", rows: [], truncated: false }; // state: "read", "noTable" (the object has none) or "unread"
    const sm = await soft(o, "The record's sharing table (manual shares, sharing rules and team shares)", () => shareMeta(api, objectApi), undefined);
    if (sm === null) {
      shares.state = "noTable";
      o.notes.push(`${ctx.object.plural} have no sharing table (this is normal when everyone already has access, or when the parent record decides), so there are no manual shares, sharing rules or teams to show.`);
    } else if (sm) {
      await soft(o, "The record's sharing rows", async () => {
        const r = await ofRecord("shareRows", async () => {
          const { records } = await api.query(
            `SELECT UserOrGroupId, ${sm.accessField}, RowCause FROM ${sm.name} WHERE ${sm.parentField} = ${soqlString(rec.id)} LIMIT ${MAX_SHARE_ROWS}`
          );
          return { truncated: records.length >= MAX_SHARE_ROWS, rows: records.map((x) => ({ who: x.UserOrGroupId, level: x[sm.accessField], cause: x.RowCause })) };
        });
        shares.available = true;
        shares.state = "read";
        shares.truncated = r.truncated;
        shares.rows = r.rows;
      }, null);
      if (shares.truncated) o.notes.push(`The record has more than ${MAX_SHARE_ROWS} sharing rows. Only the first ${MAX_SHARE_ROWS} were read.`);
    }
    return { o, shares };
  })());

  // Cases and Opportunities: what the parent account's own sharing gives to its cases or opportunities.
  const accountU = tick((async () => {
    const o = blank();
    const account = await readAccountAccess(api, rec, objectApi, o, ofRecord);
    if (account?.truncated) o.notes.push(`The account has more than ${MAX_SHARE_ROWS} sharing rows. Only the first ${MAX_SHARE_ROWS} were read.`);
    return { o, account };
  })());


  // Which sharing rule made a "Rule" share row: the object's rules (Metadata API, read-only; see shared/metadata-read.js) are read only when
  // the record or its account has such a row. For criteria rules the record's own values are read (SELECT); for owner rules that share from a
  // public group, the group's direct members. A failure leaves the plain wording and says why in the notes.
  const sharingU = (async () => {
    const [{ shares }, { account }] = await Promise.all([sharesU, accountU]);
    const o = blank();
    const ruleRow = (r) => r.cause === "Rule" || r.cause === "GuestRule";
    const objects = uniq([shares.rows.some(ruleRow) ? objectApi : null, (account?.rows || []).some(ruleRow) ? "Account" : null]);
    if (!objects.length) return { o, sharing: null };
    const sharing = { rules: {}, values: {}, describes: {}, fromGroups: {}, unreadable: {} };
    await Promise.all(objects.map(async (obj) => {
      try {
        const items = await ofRecord(`sharingRules:${obj}`, async () => parseSharingRules(await readMetadata(api, "SharingRules", [obj])));
        sharing.rules[obj] = { read: true, error: "", items };
      } catch (e) {
        sharing.rules[obj] = { read: false, error: e?.reason || e?.message || String(e), items: [] };
        o.warnings.push(`Sharing rules for ${obj}: ${e?.message || e}`);
      }
    }));
    // Is Salesforce still recalculating sharing? One SELECT on the Setup Audit Trail (last 24 hours), never kept for the page session
    // (the answer changes). Only when a route can use it, i.e. some rules were read. A failure leaves `read: false`.
    if (objects.some((obj) => sharing.rules[obj].read)) {
      sharing.recalc = { read: false, error: "", open: [] };
      try {
        const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
        const { records } = await api.query(
          `SELECT Action, Display, CreatedDate FROM SetupAuditTrail WHERE CreatedDate >= ${since} AND Action IN (${list(RECALC_ACTIONS)}) ORDER BY CreatedDate DESC LIMIT 200`
        );
        sharing.recalc.open = openRecalcs(records.map((x) => ({ action: x.Action, display: x.Display, created: x.CreatedDate })));
        sharing.recalc.read = true;
      } catch (e) {
        sharing.recalc.error = e?.message || String(e);
        o.warnings.push(`Setup Audit Trail (sharing recalculation): ${sharing.recalc.error}`);
      }
    }
    for (const obj of objects) {
      const items = sharing.rules[obj].items;
      const recordId = obj === objectApi ? rec.id : rec.accountId;
      const wanted = criteriaFields(items.filter((r) => r.kind === "criteria" || r.kind === "guest"));
      if (wanted.length) {
        // the describe turns a rule's picklist LABEL or record type NAME into what the record holds; without it those comparisons stay "may match"
        await soft(o, `The field labels and picklist values of ${obj}`, async () => { sharing.describes[obj] = describeFacts(await api.describe(obj), wanted); }, null, { quietIfOff: true });
      }
      if (wanted.length && recordId) {
        await soft(o, `The ${obj === objectApi ? "record's" : "account's"} values for sharing rule criteria`, async () => {
          const fields = await usableFields(api, obj, wanted.slice(0, 60), SHARING_FIELD_TYPES);
          // fields the viewer cannot read (no field access, or not a type rules can be checked on) are named on the route, not dropped silently
          const have = new Set(fields.map((f) => f.toLowerCase()));
          sharing.unreadable[obj] = wanted.slice(0, 60).filter((f) => !have.has(f.toLowerCase()));
          sharing.values[obj] = await ofRecord(`sharingValues:${obj}:${fields.join(",")}`, () => readFieldValues(api, obj, recordId, fields));
        }, null, { quietIfOff: true });
      }
    }
    const names = fromGroupNames(objects.flatMap((obj) => sharing.rules[obj].items)).slice(0, 50);
    if (names.length) {
      await soft(o, "The members of the public groups that sharing rules share from", async () => {
        const found = await ofRecord(`sharingFrom:${names.join(",")}`, async () => {
          const byName = Object.fromEntries(names.map((n) => [n, { name: "", members: [], capped: false }]));
          const { records } = await api.query(
            `SELECT Group.DeveloperName, Group.Name, UserOrGroupId FROM GroupMember WHERE Group.Type = 'Regular' AND Group.DeveloperName IN (${list(names)}) LIMIT ${MAX_SHARE_ROWS}`
          );
          for (const m of records) {
            const g = byName[m.Group?.DeveloperName];
            if (!g) continue;
            g.name = m.Group.Name || g.name;
            g.members.push({ id: m.UserOrGroupId, isGroup: String(m.UserOrGroupId).startsWith("00G") });
          }
          if (records.length >= MAX_SHARE_ROWS) for (const g of Object.values(byName)) g.capped = true;
          return byName;
        });
        sharing.fromGroups = found;
      }, null, { quietIfOff: true });
    }
    return { o, sharing };
  })();

  // Do object permissions exist for this kind of record at all? (Task and Event have none.)
  const permU = tick((async () => {
    const o = blank();
    let permissionsApply = null;
    await soft(o, "Whether object permissions apply", async () => {
      permissionsApply = await ofRecord(`permissionsApply:${objectApi}`, async () => (await api.count(`SELECT COUNT() FROM ObjectPermissions WHERE SobjectType = ${soqlString(objectApi)}`)) > 0);
    }, null);
    return { o, permissionsApply };
  })());

  // Names of the groups and users the record is shared with (they need the sharing rows).
  const namesU = tick((async () => {
    const [{ shares }, { account }] = await Promise.all([sharesU, accountU]);
    const o1 = blank();
    const o2 = blank();
    const groups = new Map();
    const shareUsers = [];
    const allRows = [...shares.rows, ...(account?.rows || [])];
    const groupIds = uniq([...allRows.map((r) => r.who).filter((w) => w.startsWith("00G")), rec.ownerKind === "queue" ? rec.ownerId : null]);
    const userIds = uniq(allRows.map((r) => r.who).filter((w) => w.startsWith("005")));
    await Promise.all([
      soft(o1, "The groups the record is shared with", async () => {
        const found = await ofRecord(`groupNames:${groupIds.join(",")}`, async () => {
          const all = [];
          for (const part of chunk(groupIds, ID_CHUNK)) {
            const { records } = await api.query(`SELECT ${GROUP_FIELDS} FROM Group WHERE Id IN (${list(part)})`);
            all.push(...records.map(toGroup));
          }
          return all;
        });
        for (const g of found) groups.set(g.id, g);
      }, null),
      soft(o2, "The users the record is shared with", async () => {
        const found = await ofRecord(`shareUsers:${userIds.join(",")}`, async () => {
          const all = [];
          for (const part of chunk(userIds, ID_CHUNK)) {
            const { records } = await api.query(`SELECT Id, Name, UserRoleId, IsActive FROM User WHERE Id IN (${list(part)})`);
            for (const u of records) all.push({ id: u.Id, name: u.Name, roleId: u.UserRoleId || null, ...(typeof u.IsActive === "boolean" ? { isActive: u.IsActive } : {}) });
          }
          return all;
        });
        shareUsers.push(...found);
      }, null),
    ]);
    return { o: { notes: [...o1.notes, ...o2.notes], warnings: [...o1.warnings, ...o2.warnings] }, groups, shareUsers, allRows };
  })());

  // Groups that give access to managers, and a queue that owns the record: which roles their members have.
  const membersU = tick((async () => {
    const [{ groups, allRows }, { roles, roleParent }, { terrParent, territories }] = await Promise.all([namesU, rolesU, terrU]);
    const o = blank();
    const memberRoles = {};
    const isTerrGroup = (g) => /^Territory/.test(g.type) && g.relatedId && g.includeBosses;
    const bossTargets = uniq([
      ...[...groups.values()].filter((g) => (g.type === "Regular" || isTerrGroup(g)) && g.includeBosses && allRows.some((r) => r.who === g.id)).map((g) => g.id),
      rec.ownerKind === "queue" ? rec.ownerId : null,
    ]);
    const targetInfo = new Map([...groups.values()].filter(isTerrGroup).map((g) => [g.id, { type: g.type, relatedId: g.relatedId }]));
    if (bossTargets.length && roles.length) {
      const found = await soft(o, "The members of the groups that give access to managers", () =>
        ofRecord(`members:${bossTargets.join(",")}:${roles.length}:${territories.items.length}`, () => readMemberRoles(api, bossTargets, roleParent, terrParent, targetInfo)), null);
      if (found) Object.assign(memberRoles, found);
    }
    return { o, memberRoles };
  })());

  // One user. Their own reads start at once; only the group walk waits for their role and territories.
  async function readUser(pick) {
    const uo = blank();
    const soft2 = (what, fn, fb, o) => soft(uo, () => `${pick.name}: ${what}`, fn, fb, o);
    const userP = api.query(
      `SELECT Id, Name, Username, IsActive, UserType, Profile.Name, UserRoleId, UserRole.Name FROM User WHERE Id = ${soqlString(pick.id)}`
    ).then((r) => r.records[0]);
    userP.catch(() => {}); // the failure is raised below; do not report it twice
    const user = {
      id: pick.id, name: pick.name, username: "", isActive: false, userType: "Standard",
      profile: "", roleId: null, roleName: "",
      sf: null, parentSf: null, whoSf: null, object: null, memberOf: [], territoryIds: [], teamRole: null, accountTeamRole: null, childCounts: null,
      unread: [],
    };
    const unread = (what) => ({ onUnread: () => { if (!user.unread.includes(what)) user.unread.push(what); } });
    const upGroups = new Map();
    // The assignments are asked for while the territory list is still coming in (the answer is only used when territories are on).
    const assignedQ = api.query(`SELECT Territory2Id FROM UserTerritory2Association WHERE UserId = ${soqlString(pick.id)}`);
    assignedQ.catch(() => {}); // an org without territories fails this on purpose; it is looked at only when territories are on
    const terrAssignP = soft2("Territory assignments", async () => {
      const { territories, activeTerr } = await terrU;
      if (!territories.on) return [];
      const { records: a } = await assignedQ;
      return a.map((x) => x.Territory2Id).filter((id) => activeTerr.has(id));
    }, [], unread("territories")); // asked only when territories are on, so any failure means "not read"
    const ruleValuesP = soft2("Values for restriction and scoping rules", async () => {
      const { rules } = await rulesU;
      if (!rules.userFields?.length) return null;
      return readFieldValues(api, "User", pick.id, rules.userFields);
    }, null);
    const hasAccount = !!(ACCOUNT_CHILD_LEVEL[objectApi] && rec.accountId);
    const parts = [
      soft2("Salesforce's own access answer", async () => { user.sf = await readSf(api, pick.id, rec.id); }, null),
      rec.parentId && ctx.owd.internal === "ControlledByParent"
        ? soft2("Access on the parent record", async () => { user.parentSf = await readSf(api, pick.id, rec.parentId); }, null)
        : null,
      rec.whoId && ctx.owd.internal === "ControlledByParent"
        ? soft2("Access on the person the record is about", async () => { user.whoSf = await readSf(api, pick.id, rec.whoId); }, null)
        : null,
      soft2("Object access (profile and permission sets)", async () => {
        user.object = await readObjectSets(api, pick.id, objectApi, now);
      }, null, unread("object")),
      soft2("Groups and queues", async () => {
        const [u, { roleParent }, ids, { terrParent }] = await Promise.all([userP, rolesU, terrAssignP, terrU]);
        if (!u) return; // reported as "not found" below
        const roleChain = u.UserRoleId ? chainAbove(roleParent, u.UserRoleId) : [];
        const terrChain = uniq(ids.flatMap((t) => chainAbove(terrParent, t)));
        const up = await readGroupsAbove(api, pick.id, roleChain, terrChain);
        user.memberOf = up.edges;
        for (const [id, g] of up.groups) upGroups.set(id, g);
      }, null, unread("groups")),
      soft2("Team membership", async () => { user.teamRole = await readTeamRole(api, objectApi, rec.id, pick.id); }, null, { quietIfOff: true }),
      hasAccount ? soft2("Account team membership", async () => { user.accountTeamRole = await readTeamRole(api, "Account", rec.accountId, pick.id); }, null, { quietIfOff: true }) : null,
      isAccount ? readChildCounts(api, rec.id, pick.id, (what, fn, fb, o) => soft2(what, fn, fb, { ...o, ...unread("childCounts") })).then((c) => { user.childCounts = c; }) : null,
    ].filter(Boolean);
    const [u, terrIds] = await Promise.all([userP, terrAssignP]);
    await Promise.all(parts);
    user.ruleValues = await ruleValuesP;
    if (!u) throw new Error("This user could not be found. They may have been deleted. Search again.");
    if (u.Name !== pick.name) { // notes were worded with the picked name; use the name Salesforce holds
      const fix = (t) => (t.startsWith(`${pick.name}: `) ? `${u.Name}: ${t.slice(pick.name.length + 2)}` : t);
      uo.notes = uo.notes.map(fix);
      uo.warnings = uo.warnings.map(fix);
    }
    Object.assign(user, {
      id: u.Id, name: u.Name, username: u.Username, isActive: u.IsActive === true, userType: u.UserType || "Standard",
      profile: u.Profile?.Name || "", roleId: u.UserRoleId || null, roleName: u.UserRole?.Name || "", territoryIds: terrIds,
    });
    return { user, uo, upGroups };
  }
  const userUs = users.map((pick) => tick(readUser(pick)));

  // Everything is under way. Gather it, always in the same order, so the notes read the same way every time.
  let gathered;
  try {
    gathered = await Promise.all([rolesU, terrU, sharesU, accountU, namesU, membersU, permU, rulesU, sharingU, ...userUs]);
  } finally {
    open = false;
  }
  const [R, T, S, A, N, M, P, RU, SH, ...U] = gathered;
  const out = blank();
  out.notes.push(...ctx.notes);
  out.warnings.push(...ctx.warnings);
  for (const x of [R, T, S, A, N, M, P, RU, SH]) { out.notes.push(...x.o.notes); out.warnings.push(...x.o.warnings); }
  const groups = N.groups;
  for (const x of U) {
    for (const [id, g] of x.upGroups) if (!groups.has(id)) groups.set(id, g);
    out.notes.push(...x.uo.notes);
    out.warnings.push(...x.uo.warnings);
  }
  const object = { ...ctx.object, grantByHierarchy: null, permissionsApply: P.permissionsApply === false ? false : true };
  return {
    schema: ACCESS_SCHEMA,
    record: rec, owd: ctx.owd, object,
    unread: [R.unread ? "roles" : null, T.unread ? "territories" : null].filter(Boolean), // org-wide lists that could not be read
    roles: R.roles, territories: T.territories, shares: S.shares, account: A.account, groups: [...groups.values()], shareUsers: N.shareUsers, memberRoles: M.memberRoles,
    rules: { read: RU.rules.read, error: RU.rules.error, items: RU.rules.items, recordValues: RU.rules.recordValues },
    ...(SH.sharing ? { sharing: SH.sharing } : {}),
    users: U.map((x) => x.user), notes: out.notes, warnings: out.warnings,
    ...(keptUsed && record.at !== null ? { kept: { at: record.at } } : {}), // record facts served from an earlier Explain, and when the first of them was read
  };
}

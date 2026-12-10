// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "Who has this permission?". GET only: SOQL and describe through shared/sfconn.js.
//
// `readOrgGrants(api, spec, opts)` reads from the source side and never asks one question per user:
//   1. every permission set (profiles and groups' combined sets included), its groups, what is inside them and the muting sets,
//   2. the object or field permissions of the one object or field asked about (every row, no per-set questions),
//   3. the assignments of only the profiles, permission sets and groups that have the permission or could cover it, in chunks
//      of ASSIGNMENT_CHUNK Ids, page after page, with progress and a Stop.
// The people come back with the assignments (`Assignee.Name` and so on), so there is no query per user either.
// Only the permission sets are fatal; every other read that fails becomes a plain `problem`, and an assignment read that fails
// puts its places in `unreadSources`, so the page says "at least".

import { chunk, useNewestVersion } from "../../shared/sfconn.js";
import {
  ID_RE, id15, idList, qualified, rawOf, fieldNames, columnState, setRecordToSet, setColumns, validate, readPermissionRows,
} from "../../shared/permission-read.js";
import { FACTS_SCHEMA } from "./who-has-logic.js";

export const ASSIGNMENT_CHUNK = 100; // Ids per query: the SOQL text and the address stay far below Salesforce's limits
export const SOQL_LIMIT = 20000; // a query longer than this is never sent (Salesforce allows 100,000; the address is the tighter limit)

const fmt = (n) => Number(n).toLocaleString("en-US");

/** Does this permission set have the permission, or one that covers it, at any level? (It is then worth reading who is assigned.) */
function touches(s, spec) {
  if (!s) return false;
  const on = (o) => !!o && Object.values(o).some((v) => v === true);
  if (s.sys?.target === true || s.sys?.viewAllData === true || s.sys?.modifyAllData === true) return true;
  if (spec.kind === "field" && s.sys?.viewAllFieldsGlobal === true) return true;
  return on(s.obj) || on(s.fld);
}

/** Run one query and follow every page; `onRecords(records)` gets each page. Stops between pages when `shouldStop()` says so. Returns true when it was stopped. */
async function queryPages(api, soql, onRecords, shouldStop) {
  if (soql.length > SOQL_LIMIT) throw new Error(`The query is too long (${soql.length} characters).`);
  let page = await api.get(`/services/data/v${api.apiVersion}/query/?q=${encodeURIComponent(soql)}`);
  onRecords(page.records || []);
  while (!page.done && page.nextRecordsUrl) {
    if (shouldStop()) return true;
    page = await api.get(page.nextRecordsUrl);
    onRecords(page.records || []);
  }
  return false;
}

/**
 * Read who has the permission `spec` ({kind: "system", api, label} | {kind: "object", object, objectLabel} | {kind: "field", ...}).
 * `opts`: {progress(text), shouldStop() (true to stop reading), now (Date)}.
 */
export async function readOrgGrants(api, spec, opts = {}) {
  validate(spec);
  const progress = opts.progress || (() => {});
  const shouldStop = opts.shouldStop || (() => false);
  const now = opts.now || new Date();
  const problems = [];
  const notes = [];
  const problem = (text, e, { blocks = true, short, covered = false } = {}) => problems.push({ text, raw: rawOf(e), blocks, short: short || text.replace(/\.$/, ""), covered }); // `covered`: the reasons under the headline already name it, so the notes do not repeat it

  await useNewestVersion(api);
  const [aNames, setNames, groupNames, mutingNames, userNames] = await Promise.all([
    fieldNames(api, "PermissionSetAssignment"), fieldNames(api, "PermissionSet"), fieldNames(api, "PermissionSetGroup"), fieldNames(api, "MutingPermissionSet"), fieldNames(api, "User"),
  ]);
  const states = {
    activation: await columnState(api, "PermissionSet", "HasActivationRequired", setNames),
    global: await columnState(api, "PermissionSet", "PermissionsViewAllFieldsGlobal", setNames, { probe: spec.kind === "field" }),
    groupActivation: await columnState(api, "PermissionSetGroup", "HasActivationRequired", groupNames),
  };

  // 1. Every permission set (a failure here stops the read: nothing can be said without them).
  progress("Reading permission sets…");
  const sets = new Map(); // id15 -> set
  const setRows = (await api.query(`SELECT ${setColumns(setNames, spec, states, ["PermissionSetGroupId"]).join(", ")} FROM PermissionSet`)).records;
  for (const r of setRows) sets.set(id15(r.Id), setRecordToSet(r, spec, { states }));

  // 2. The groups, what is inside them, and the muting permission sets.
  progress("Reading permission set groups…");
  const groups = new Map();
  const compRows = [];
  let compsRead = false;
  const gCols = ["Id", "DeveloperName", "MasterLabel", "NamespacePrefix", "Status", ...(states.groupActivation === "yes" ? ["HasActivationRequired"] : [])];
  try {
    for (const g of (await api.query(`SELECT ${gCols.join(", ")} FROM PermissionSetGroup`)).records) {
      groups.set(g.Id, { id: g.Id, label: g.MasterLabel || g.DeveloperName, apiName: qualified(g.NamespacePrefix, g.DeveloperName || ""), status: g.Status || null, activation: g.HasActivationRequired === true });
    }
  } catch (e) {
    problem("The details of the permission set groups could not be read.", e, { short: "group details could not be read" });
  }
  try {
    compRows.push(...(await api.query("SELECT PermissionSetGroupId, PermissionSetId FROM PermissionSetGroupComponent")).records);
    compsRead = true;
  } catch (e) {
    problem("What is inside the permission set groups could not be read.", e, { short: "what is inside the groups could not be read" });
  }
  const missing = compRows.map((c) => c.PermissionSetId).filter((i) => ID_RE.test(i || "") && !sets.has(id15(i)));
  if (missing.length) {
    const cols = ["Id", "DeveloperName", "MasterLabel", ...(spec.kind === "system" && mutingNames?.has(spec.api) ? [spec.api] : [])];
    try {
      for (const r of (await api.query(`SELECT ${cols.join(", ")} FROM MutingPermissionSet`)).records) sets.set(id15(r.Id), setRecordToSet(r, spec, { muting: true }));
    } catch (e) {
      problem("The muting permission sets of the groups could not be read.", e, { short: "the muting permission sets could not be read" });
    }
  }

  // 3. The object or field permissions of the one object or field asked about, for every set at once.
  if (spec.kind !== "system") progress("Reading the permissions…");
  const objectPermissionsApply = await readPermissionRows(api, spec, sets, { problem, notes, parentIds: null });

  // Groups the way "Where does a user get this permission?" has them.
  const outGroups = {};
  for (const [gid, info] of groups) {
    const agg = [...sets.values()].find((s) => s.kind === "group" && s.groupId && id15(s.groupId) === id15(gid));
    const own = compRows.filter((c) => id15(c.PermissionSetGroupId) === id15(gid)).map((c) => c.PermissionSetId);
    const parts = own.map((i) => sets.get(id15(i)));
    const complete = compsRead && parts.every(Boolean);
    const activation = info.activation === true || agg?.activation === true;
    // Session-based or not could not be told when neither the group nor its combined set was read with the column.
    const known = (states.groupActivation === "yes") || (agg && typeof agg.activationUnknown === "boolean" && !agg.activationUnknown && states.activation === "yes") || (states.groupActivation === "no" && states.activation === "no");
    outGroups[gid] = {
      id: gid, label: info.label || agg?.label || "A permission set group", apiName: info.apiName || "", status: info.status || null,
      aggregateId15: agg ? id15(agg.id) : null, componentsRead: complete,
      components: complete ? parts.filter((s) => s.kind !== "muting").map((s) => id15(s.id)) : [],
      muting: complete ? parts.filter((s) => s.kind === "muting").map((s) => id15(s.id)) : [],
      activation, activationUnknown: !activation && !known,
    };
  }

  // 4. Which places can give it (or be muted, or not pass it on): only their assignments are read.
  const permsOk = spec.kind === "system" || [...sets.values()].filter((s) => s.kind !== "muting").every((s) => s.obj !== null && (spec.kind !== "field" || s.fld !== null));
  const wantSets = [];
  const wantGroups = [];
  if (permsOk) {
    for (const s of sets.values()) if ((s.kind === "set" || s.kind === "profile") && touches(s, spec)) wantSets.push(s);
    for (const [gid, g] of Object.entries(outGroups)) {
      const agg = sets.get(g.aggregateId15);
      const inner = (g.components || []).some((id) => touches(sets.get(id), spec));
      if (touches(agg, spec) || inner || !g.componentsRead) wantGroups.push({ id: gid, label: g.label });
    }
  }
  const places = [
    ...chunk(wantSets, ASSIGNMENT_CHUNK).map((part) => ({ column: "PermissionSetId", ids: part.map((s) => s.id), things: part.map((s) => ({ kind: s.kind, key: id15(s.id), label: s.label })) })),
    ...chunk(wantGroups, ASSIGNMENT_CHUNK).map((part) => ({ column: "PermissionSetGroupId", ids: part.map((g) => g.id), things: part.map((g) => ({ kind: "group", key: g.id, label: g.label })) })),
  ];

  // 5. The assignments, with the people, chunk after chunk and page after page.
  const aOpt = ["ExpirationDate", "IsActive", "IsRevoked"].filter((c) => (aNames ? aNames.has(c) : true));
  if (aNames && aOpt.length < 3) notes.push("This org's API version does not show every detail of an assignment (expiry, revoked, active), so an assignment that has ended may still be counted.");
  const cols = ["AssigneeId", "Assignee.Name", "Assignee.Username", "Assignee.IsActive", "Assignee.Profile.Name", ...(userNames?.has("UserType") ? ["Assignee.UserType"] : []), "PermissionSetId", "PermissionSetGroupId", ...aOpt];
  const users = {};
  const assignments = [];
  const unreadSources = [];
  let stopped = false;
  let readRows = 0;
  for (let i = 0; i < places.length; i++) {
    if (shouldStop()) { stopped = true; break; }
    const p = places[i];
    const soql = `SELECT ${cols.join(", ")} FROM PermissionSetAssignment WHERE ${p.column} IN (${idList(p.ids)})`;
    const before = assignments.length;
    try {
      const wasStopped = await queryPages(api, soql, (records) => {
        for (const r of records) {
          if (!r.AssigneeId) continue;
          if (!users[r.AssigneeId]) {
            const a = r.Assignee || {};
            users[r.AssigneeId] = { id: r.AssigneeId, name: a.Name || "", username: a.Username || "", isActive: a.IsActive !== false, profile: a.Profile?.Name || "", userType: a.UserType || "" };
          }
          const group = r.PermissionSetGroupId || null;
          assignments.push({ user: r.AssigneeId, set: group || !r.PermissionSetId ? null : id15(r.PermissionSetId), group, ExpirationDate: r.ExpirationDate || null, IsActive: r.IsActive, IsRevoked: r.IsRevoked });
        }
        readRows = assignments.length;
        progress(`Reading who is assigned: ${fmt(readRows)} assignments so far (step ${i + 1} of ${places.length}).`);
      }, shouldStop);
      if (wasStopped) { stopped = true; break; }
    } catch (e) {
      if (e?.status === 401) throw e; // the login ran out: the page says so
      assignments.length = before; // a half-read chunk is dropped whole, so a place is never counted from part of its people
      unreadSources.push(...p.things);
      problem(`The people assigned through ${p.things.length === 1 ? `"${p.things[0].label}"` : `${p.things.length} places`} could not be read.`, e, { blocks: false, covered: true, short: "some assignments could not be read" });
    }
  }

  const outSets = {};
  for (const s of sets.values()) outSets[id15(s.id)] = s;
  return {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: api.apiVersion,
    spec: { kind: spec.kind, api: spec.api, object: spec.object, field: spec.field },
    sets: outSets, groups: outGroups, users, assignments, problems, notes, unreadSources, stopped, objectPermissionsApply,
    places: places.length,
  };
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "Where does a user get this permission?". GET only: SOQL and describe through shared/sfconn.js.
//
// `readGrants(api, user, spec)` returns the facts that who-grants-logic.js `analyze` turns into an answer. Only the
// user and the assignments are fatal; every other read that fails becomes a plain `problem` (raw text kept for the
// folded Technical details) and the answer is hedged instead of saying "not given anywhere".
//
// The PermissionSet columns the org does not have (older API versions) are left out, judged from describe.

import { soqlString, chunk, useNewestVersion } from "../../shared/sfconn.js";
import { FACTS_SCHEMA, PlainError, objectItems } from "./who-grants-logic.js";
import {
  ID_CHUNK, ID_RE, id15, idList, qualified, rawOf, uniq, fieldNames, columnState, setRecordToSet, setColumns, validate, bestAssignment, readPermissionRows,
  readSystemList, readObjectList, readFieldDescribe,
} from "../../shared/permission-read.js";

// The pick-list reads moved to shared/permission-read.js (the "Who has this permission?" tool uses them too).
export { readSystemList, readObjectList, readFieldDescribe };

/**
 * Read what the page needs to say where `user` gets the permission `spec`.
 * spec: {kind: "system", api, label} | {kind: "object", object, objectLabel} | {kind: "field", object, objectLabel, field, fieldLabel}.
 * (`level` is not needed here: every level is read, so the page can change it without reading again.)
 * `opts`: {progress(text), now (Date)}.
 */
export async function readGrants(api, user, spec, opts = {}) {
  validate(spec);
  if (!ID_RE.test(user?.id || "")) throw new PlainError("That user does not look right. Pick the user again.");
  const progress = opts.progress || (() => {});
  const now = opts.now || new Date();
  const problems = [];
  const notes = [];
  const problem = (text, e, { blocks = true, short } = {}) => problems.push({ text, raw: rawOf(e), blocks, short: short || text.replace(/\.$/, "") });

  await useNewestVersion(api);

  // 1. The user and the assignments (a failure here stops the read).
  progress("Reading the user and what is assigned to them…");
  const uq = await api.query(`SELECT Id, Name, Username, IsActive, ProfileId, Profile.Name FROM User WHERE Id = ${soqlString(user.id)}`);
  const u = uq.records[0];
  if (!u) throw new PlainError("This user could not be found. They may have been deleted. Search again.");

  const [aNames, setNames, groupNames, mutingNames] = await Promise.all([
    fieldNames(api, "PermissionSetAssignment"), fieldNames(api, "PermissionSet"), fieldNames(api, "PermissionSetGroup"), fieldNames(api, "MutingPermissionSet"),
  ]);
  // The optional columns: asked for only if they are there. A failed describe or version list is never read as "not there".
  const states = {
    activation: await columnState(api, "PermissionSet", "HasActivationRequired", setNames),
    global: await columnState(api, "PermissionSet", "PermissionsViewAllFieldsGlobal", setNames, { probe: spec.kind === "field" }),
    groupActivation: await columnState(api, "PermissionSetGroup", "HasActivationRequired", groupNames),
  };
  const aOpt = ["ExpirationDate", "IsActive", "IsRevoked"].filter((c) => (aNames ? aNames.has(c) : true));
  let rows;
  try {
    rows = (await api.query(`SELECT Id, PermissionSetId, PermissionSetGroupId${aOpt.map((c) => `, ${c}`).join("")} FROM PermissionSetAssignment WHERE AssigneeId = ${soqlString(u.Id)}`)).records;
  } catch (e) {
    if (aNames) throw e; // the columns are known to exist: a real failure
    rows = (await api.query(`SELECT Id, PermissionSetId, PermissionSetGroupId FROM PermissionSetAssignment WHERE AssigneeId = ${soqlString(u.Id)}`)).records;
    notes.push("Expiry dates and whether assignments are active could not be checked.");
  }
  if (aNames && aOpt.length < 3) notes.push("This org's API version does not show every detail of an assignment (expiry, revoked, active), so an assignment that has ended may still be counted.");

  // All rows of one set or group are kept (a person can have the same one twice, for example one expired and one active);
  // the best one is chosen once the set is known. A row with no usable set key stays too, as "could not be checked".
  const directRows = new Map(); // set id15 (or "row:<assignment id>") -> rows
  const groupRows = new Map(); // group id -> rows
  const push = (m, k, r) => { if (!m.has(k)) m.set(k, []); m.get(k).push(r); };
  for (const r of rows) {
    if (r.PermissionSetGroupId) push(groupRows, r.PermissionSetGroupId, r);
    else if (r.PermissionSetId && ID_RE.test(r.PermissionSetId)) push(directRows, id15(r.PermissionSetId), r);
    else push(directRows, `row:${r.Id || directRows.size}`, r);
  }

  const sets = new Map(); // id15 -> set
  const readSets = async (ids, label) => {
    const cols = setColumns(setNames, spec, states);
    for (const part of chunk(ids, ID_CHUNK)) {
      const { records } = await api.query(`SELECT ${cols.join(", ")} FROM PermissionSet WHERE Id IN (${idList(part)})`);
      for (const r of records) sets.set(id15(r.Id), setRecordToSet(r, spec, { states }));
    }
    return label;
  };

  // 2. Permission sets given directly, and the groups (their details, their parts and their combined permission set).
  progress("Reading permission sets and groups…");
  const groups = new Map(); // group id -> group
  const groupIds = [...groupRows.keys()].filter((g) => ID_RE.test(g));
  const directIds = [...directRows.keys()].filter((k) => !k.startsWith("row:"));
  const compRows = [];
  let directReadFailed = false; // the whole read failed: say so once, not once per assignment
  const tasks = [
    readSets(directIds).catch((e) => {
      directReadFailed = true;
      problem("Some permission sets assigned to the user could not be read.", e, { short: "some permission sets could not be read" });
    }),
  ];
  if (groupIds.length) {
    const gCols = ["Id", "DeveloperName", "MasterLabel", "NamespacePrefix", "Status", ...(states.groupActivation === "yes" ? ["HasActivationRequired"] : [])];
    tasks.push((async () => {
      try {
        for (const part of chunk(groupIds, ID_CHUNK)) {
          const { records } = await api.query(`SELECT ${gCols.join(", ")} FROM PermissionSetGroup WHERE Id IN (${idList(part)})`);
          for (const g of records) groups.set(g.Id, { id: g.Id, label: g.MasterLabel || g.DeveloperName, apiName: qualified(g.NamespacePrefix, g.DeveloperName || ""), status: g.Status || null, activation: g.HasActivationRequired === true });
        }
      } catch (e) {
        problem("The details of the user's permission set groups could not be read.", e, { short: "group details could not be read" });
      }
    })());
    tasks.push((async () => {
      try {
        for (const part of chunk(groupIds, ID_CHUNK)) {
          const { records } = await api.query(`SELECT PermissionSetGroupId, PermissionSetId FROM PermissionSetGroupComponent WHERE PermissionSetGroupId IN (${idList(part)})`);
          compRows.push(...records);
        }
        compRows.read = true;
      } catch (e) {
        problem("What is inside the user's permission set groups could not be read.", e, { short: "what is inside the groups could not be read" });
      }
    })());
    tasks.push((async () => {
      const cols = setColumns(setNames, spec, states, ["PermissionSetGroupId"]);
      try {
        for (const part of chunk(groupIds, ID_CHUNK)) {
          const { records } = await api.query(`SELECT ${cols.join(", ")} FROM PermissionSet WHERE PermissionSetGroupId IN (${idList(part)}) AND Type = 'Group'`);
          for (const r of records) sets.set(id15(r.Id), setRecordToSet(r, spec, { states }));
        }
      } catch (e) {
        problem("The combined permissions of the user's groups could not be read.", e, { short: "the groups' combined permissions could not be read" });
      }
    })());
  }
  await Promise.all(tasks);

  // 3. The permission sets inside the groups; ones that are not in PermissionSet are muting permission sets.
  const compIds = uniq(compRows.map((c) => c.PermissionSetId));
  const missing = compIds.filter((i) => !sets.has(id15(i)));
  if (missing.length) {
    progress("Reading what is inside the groups…");
    const inSets = missing.filter((i) => ID_RE.test(i));
    try {
      await readSets(inSets);
    } catch (e) {
      problem("Some permission sets inside the groups could not be read.", e, { short: "some permission sets inside the groups could not be read" });
    }
    const stillMissing = inSets.filter((i) => !sets.has(id15(i)));
    if (stillMissing.length) {
      const cols = ["Id", "DeveloperName", "MasterLabel", ...(spec.kind === "system" && mutingNames?.has(spec.api) ? [spec.api] : [])];
      try {
        for (const part of chunk(stillMissing, ID_CHUNK)) {
          const { records } = await api.query(`SELECT ${cols.join(", ")} FROM MutingPermissionSet WHERE Id IN (${idList(part)})`);
          for (const r of records) sets.set(id15(r.Id), setRecordToSet(r, spec, { muting: true }));
        }
      } catch (e) {
        problem("The muting permission sets of the groups could not be read.", e, { short: "the muting permission sets could not be read" });
      }
    }
  }

  // 4. Object or field permissions of every set we know (muting permission sets included).
  if (spec.kind !== "system") progress("Reading the permissions…");
  const objectPermissionsApply = await readPermissionRows(api, spec, sets, { problem, notes, parentIds: [...sets.values()].map((s) => s.id).filter((i) => ID_RE.test(i)) });

  // 5. Put it together.
  const bestRow = (list, activation) => bestAssignment(list, activation, now);
  const units = [];
  for (const [key, list] of directRows) {
    const s = sets.get(key);
    const { row, status } = bestRow(list, s?.activation === true);
    if (!s) {
      // The read failed as a whole: the problem is listed once (and hedges the answer), not once per assignment.
      if (directReadFailed && !key.startsWith("row:")) continue;
      // Not returned although the read worked (for example the user may not see it): keep it, so it is never "not given anywhere".
      const noKey = key.startsWith("row:");
      units.push({
        kind: "set", unnamed: true, label: noKey ? "A permission set that could not be identified" : "A permission set you don't have permission to see", apiName: "",
        setId15: noKey ? null : key, status, expires: row.ExpirationDate || null, sessionBased: false,
      });
      continue;
    }
    units.push({
      kind: s.kind === "profile" ? "profile" : "set", label: s.label, apiName: s.kind === "profile" ? "" : s.apiName, setId15: key, status,
      expires: row.ExpirationDate || null, sessionBased: s.activation, activationUnknown: s.activationUnknown === true,
    });
  }
  const outGroups = {};
  for (const [gid, list] of groupRows) {
    const info = groups.get(gid);
    const agg = [...sets.values()].find((s) => s.kind === "group" && s.groupId && id15(s.groupId) === id15(gid));
    const own = compRows.filter((c) => id15(c.PermissionSetGroupId) === id15(gid)).map((c) => c.PermissionSetId);
    const parts = own.map((i) => sets.get(id15(i)));
    const complete = compRows.read === true && parts.every(Boolean);
    outGroups[gid] = {
      id: gid, label: info?.label || agg?.label || "A permission set group", apiName: info?.apiName || "", status: info?.status || null,
      aggregateId15: agg ? id15(agg.id) : null, componentsRead: complete,
      components: complete ? parts.filter((s) => s.kind !== "muting").map((s) => id15(s.id)) : [],
      muting: complete ? parts.filter((s) => s.kind === "muting").map((s) => id15(s.id)) : [],
    };
    const activation = info?.activation === true || agg?.activation === true;
    // Session-based or not could not be told when neither the group nor its combined set was read with the column.
    const known = (info && states.groupActivation === "yes") || (agg && typeof agg.activationUnknown === "boolean" && !agg.activationUnknown && states.activation === "yes") || (states.groupActivation === "no" && states.activation === "no");
    const activationUnknown = !activation && !known;
    const { row, status } = bestRow(list, activation);
    units.push({
      kind: "group", label: outGroups[gid].label, apiName: outGroups[gid].apiName, groupId: gid, status,
      expires: row.ExpirationDate || null, sessionBased: activation, activationUnknown,
    });
  }
  const order = { profile: 0, set: 1, group: 2 };
  units.sort((a, b) => order[a.kind] - order[b.kind] || a.label.localeCompare(b.label));

  const outSets = {};
  for (const s of sets.values()) outSets[id15(s.id)] = s;

  return {
    schema: FACTS_SCHEMA,
    readAt: now.toISOString(),
    apiVersion: api.apiVersion,
    user: { id: u.Id, name: u.Name, username: u.Username, isActive: u.IsActive === true, profile: u.Profile?.Name || "" },
    spec: { kind: spec.kind, api: spec.api, object: spec.object, field: spec.field },
    units, sets: outSets, groups: outGroups, problems, notes, objectPermissionsApply,
  };
}

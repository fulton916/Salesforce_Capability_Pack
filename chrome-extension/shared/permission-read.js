// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads shared by "Where does a user get this permission?" (who-grants) and "Who has this permission?" (who-has).
// GET only: SOQL and describe through shared/sfconn.js. The pick lists, which optional columns the org has, how a
// PermissionSet record becomes a set, which columns to ask for, and which of several assignment rows counts.

import { useNewestVersion, soqlString, chunk } from "./sfconn.js";
import { systemItems, objectItems, mergeObjectList, PlainError } from "./permission-logic.js";

export const ID_CHUNK = 200;
export const ID_RE = /^[A-Za-z0-9]{15,18}$/;
export const OBJECT_RE = /^[A-Za-z][A-Za-z0-9_]*$/;
export const FIELD_RE = /^[A-Za-z][A-Za-z0-9_]*\.[A-Za-z][A-Za-z0-9_]*$/;
export const SYSTEM_RE = /^Permissions[A-Za-z0-9_]+$/;

export const id15 = (id) => String(id || "").slice(0, 15);
export const idList = (ids) => ids.map(soqlString).join(", ");
export const qualified = (ns, name) => (ns ? `${ns}__${name}` : name);
export const bool = (v) => (typeof v === "boolean" ? v : null);
export const rawOf = (e) => (e?.status === 401 ? "" : e?.message || String(e || ""));
export const uniq = (a) => [...new Set(a.filter(Boolean))];

/** The field names of an object, or null when its describe cannot be read. */
export async function fieldNames(api, sobject) {
  try {
    const d = await api.describe(sobject);
    return new Set((d.fields || []).map((f) => f.name));
  } catch {
    return null;
  }
}

/**
 * Is an optional column there? "yes" (ask for it), "no" (this org's version does not have it: nothing to hedge) or
 * "unknown" (could not be told: the answer must not be a confident No). With a describe it is read from it, except that
 * when the version list could not be read the old version may be the only reason it is missing. Without a describe the
 * column is tried once on its own (`SELECT <column> FROM <object> LIMIT 1`) and left out if Salesforce refuses it.
 */
export async function columnState(api, sobject, column, names, { probe = true } = {}) {
  const versionUnknown = api.versionListFailed === true;
  if (names) return names.has(column) ? "yes" : versionUnknown ? "unknown" : "no";
  if (!probe) return "unknown";
  try {
    await api.query(`SELECT ${column} FROM ${sobject} LIMIT 1`);
    return "yes";
  } catch (e) {
    const refused = /INVALID_FIELD|No such column/i.test(`${e?.errorCode || ""} ${e?.message || ""}`);
    return refused && !versionUnknown ? "no" : "unknown";
  }
}

// ---------- the pick lists (describe, cached by SfApi) ----------

export async function readSystemList(api) {
  await useNewestVersion(api);
  return systemItems(await api.describe("PermissionSet"));
}
export async function readObjectList(api) {
  await useNewestVersion(api);
  // Both lists are asked for at once (each is cached). Failing to read the second one only means fewer extra objects.
  const [objects, fields] = await Promise.all([api.describe("ObjectPermissions"), api.describe("FieldPermissions").catch(() => null)]);
  return mergeObjectList(objectItems(objects), fields);
}
/** The FieldPermissions describe: its Field picklist has the fields that field permissions control; its SobjectType the objects. */
export async function readFieldDescribe(api) {
  await useNewestVersion(api);
  return api.describe("FieldPermissions");
}

// ---------- permission sets ----------

export function setRecordToSet(r, spec, { muting = false, states = {} } = {}) {
  const type = r.Type || (muting ? "Muting" : "");
  const kind = muting || type === "Muting" ? "muting" : r.IsOwnedByProfile === true ? "profile" : type === "Group" ? "group" : "set";
  let target;
  if (spec.kind === "system") target = muting && !(spec.api in r) ? false : bool(r[spec.api]); // a muting set without that column cannot mute it
  return {
    id: r.Id, kind, type,
    label: kind === "profile" ? r.Profile?.Name || r.Label || r.Name : r.Label || r.MasterLabel || r.Name || r.DeveloperName,
    apiName: muting && !r.Name ? r.DeveloperName || "" : qualified(r.NamespacePrefix, r.Name || ""),
    activation: r.HasActivationRequired === true || type === "Session",
    // Not asked for and not known to be absent: whether it is session-based could not be told.
    activationUnknown: !muting && kind !== "profile" && type !== "Session" && typeof r.HasActivationRequired !== "boolean" && states.activation === "unknown",
    groupId: r.PermissionSetGroupId || null,
    profileId: kind === "profile" ? r.ProfileId || null : null, // for the link to the profile's Setup page
    sys: { target, viewAllData: bool(r.PermissionsViewAllData), modifyAllData: bool(r.PermissionsModifyAllData), viewAllFieldsGlobal: viewAllFieldsGlobalOf(r, muting, states) },
    obj: null, fld: null,
  };
}

// null = could not be told; false when the column is known not to exist in this org's version (a muting set is never asked).
function viewAllFieldsGlobalOf(r, muting, states) {
  if (typeof r.PermissionsViewAllFieldsGlobal === "boolean") return r.PermissionsViewAllFieldsGlobal;
  return !muting && states.global === "no" ? false : null;
}

export const SET_BASE = ["Id", "Name", "Label", "Type", "IsOwnedByProfile", "NamespacePrefix", "Profile.Name"];

export function setColumns(names, spec, states, extra = []) {
  const wanted = ["ProfileId", "HasActivationRequired", "PermissionsViewAllData", "PermissionsModifyAllData", "PermissionsViewAllFieldsGlobal", ...(spec.kind === "system" ? [spec.api] : []), ...extra];
  // The two optional columns are asked for only when they are there (describe, or tried alone when there is no describe);
  // without a describe the rest are the columns that every API version has.
  const have = (c) => {
    if (c === "HasActivationRequired") return states.activation === "yes";
    if (c === "PermissionsViewAllFieldsGlobal") return states.global === "yes";
    return names ? names.has(c) : c === "ProfileId" || c === "PermissionsViewAllData" || c === "PermissionsModifyAllData" || c === spec.api || extra.includes(c);
  };
  // A column named twice is a 400 ("duplicate field selected"): asking about View All Data, Modify All Data or View All
  // Fields (Global) names the same column in `wanted` twice, so the list is made unique.
  return [...new Set([...SET_BASE, ...wanted.filter(have)])];
}

/** Throws a PlainError unless the permission asked about has names that are safe to put in SOQL. */
export function validate(spec) {
  if (spec.kind === "system" && SYSTEM_RE.test(spec.api || "")) return;
  if (spec.kind === "object" && OBJECT_RE.test(spec.object || "")) return;
  if (spec.kind === "field" && FIELD_RE.test(spec.field || "") && OBJECT_RE.test(spec.object || "") && spec.field.startsWith(`${spec.object}.`)) return;
  throw new PlainError("That permission name does not look right. Pick it again from the list.");
}

export { assignmentStatus, bestAssignment } from "./permission-logic.js";

// ---------- object and field permissions ----------

/**
 * Read the object permissions (and, for a field, the field permissions) of the permission sets in `sets` (a Map id15 -> set, muting sets
 * included) and put them on each set as `obj` and `fld`. Returns `objectPermissionsApply` (true / false / null as in the facts, undefined
 * for a system permission). A read that fails is added to `problems` through `problem(...)`; `notes` gets the View All Fields note.
 * `parentIds`: read only these sets, in chunks of 200 (one user); null reads every row of the object (the whole org, no ParentId filter).
 */
export async function readPermissionRows(api, spec, sets, { problem, notes, parentIds = null }) {
  if (spec.kind === "system") return undefined;
  const whole = parentIds === null;
  const ids = parentIds || [];
  const opNames = await fieldNames(api, "ObjectPermissions");
  // View All Fields on an object only matters for a field's Read. "unknown" (not told) is never read as "no".
  const vafState = await columnState(api, "ObjectPermissions", "PermissionsViewAllFields", opNames, { probe: spec.kind === "field" });
  const viewAllFields = vafState === "yes";
  const vafOff = vafState === "no" ? false : null; // the value when the column is not asked
  // Does this object take object permissions at all? Task and Event, for example, are not in ObjectPermissions' object list.
  // null = could not be told (describe unreadable or without a list).
  let applies = null;
  try {
    const listed = objectItems(await api.describe("ObjectPermissions"));
    if (listed.length) applies = listed.some((i) => i.api === spec.object);
  } catch { /* stays null */ }
  const blank = () => ({ read: false, create: false, edit: false, delete: false, viewAll: false, modifyAll: false, viewAllFields: viewAllFields ? false : vafOff });
  const parts = whole ? [null] : chunk(ids, ID_CHUNK);
  const where = (part) => (part ? ` AND ParentId IN (${idList(part)})` : "");
  try {
    const cols = `ParentId, PermissionsRead, PermissionsCreate, PermissionsEdit, PermissionsDelete, PermissionsViewAllRecords, PermissionsModifyAllRecords${viewAllFields ? ", PermissionsViewAllFields" : ""}`;
    const found = new Map();
    for (const part of parts) {
      const { records } = await api.query(`SELECT ${cols} FROM ObjectPermissions WHERE SobjectType = ${soqlString(spec.object)}${where(part)}`);
      for (const r of records) {
        found.set(id15(r.ParentId), {
          read: r.PermissionsRead === true, create: r.PermissionsCreate === true, edit: r.PermissionsEdit === true, delete: r.PermissionsDelete === true,
          viewAll: r.PermissionsViewAllRecords === true, modifyAll: r.PermissionsModifyAllRecords === true, viewAllFields: viewAllFields ? r.PermissionsViewAllFields === true : vafOff,
        });
      }
    }
    if (found.size) applies = true; // a row exists, so the object takes object permissions
    for (const s of sets.values()) s.obj = found.get(id15(s.id)) || blank();
    if (vafState === "unknown" && spec.kind === "field") notes.push(`We could not check "View All Fields" on ${spec.objectLabel || spec.object}, so access that comes only from it may be missing.`);
  } catch (e) {
    problem(`Access to the object ${spec.objectLabel || spec.object} could not be read.`, e, { short: `access to ${spec.objectLabel || spec.object} could not be read` });
  }
  if (spec.kind === "field") {
    try {
      const found = new Map();
      for (const part of parts) {
        const { records } = await api.query(`SELECT ParentId, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE SobjectType = ${soqlString(spec.object)} AND Field = ${soqlString(spec.field)}${where(part)}`);
        for (const r of records) found.set(id15(r.ParentId), { read: r.PermissionsRead === true, edit: r.PermissionsEdit === true });
      }
      for (const s of sets.values()) s.fld = found.get(id15(s.id)) || { read: false, edit: false };
    } catch (e) {
      problem(`Access to the field ${spec.fieldLabel || spec.field} could not be read.`, e, { short: `access to the field ${spec.fieldLabel || spec.field} could not be read` });
    }
  }
  return applies;
}

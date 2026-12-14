// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "Why can't this user see this field?". GET only: SOQL (REST and Tooling) and describe through shared/sfconn.js.
//
// `readFieldVisibility(api, input)` returns the facts that field-visibility-logic.js `analyze` turns into the answer.
// Only the user is fatal. Every other part is read on its own; one that fails becomes {state: "unreadable", why, raw}
// and the answer says "Not sure" for the check that needed it. Every name is checked before it goes into a query,
// and a query that returns Metadata asks for one row (Salesforce refuses more).

import { soqlString, chunk, useNewestVersion } from "../../shared/sfconn.js";
import {
  FACTS_SCHEMA, PlainError, SAFE_NAME, ID_RE, describePage, pageFromApp, userPathsIn,
} from "./field-visibility-logic.js";

const lc = (s) => String(s ?? "").toLowerCase();
const same15 = (a, b) => !!a && !!b && String(a).slice(0, 15) === String(b).slice(0, 15);
const PAGE_BATCH = 5;

// ---------- the pick lists ----------

/** Objects that have record pages: [{api, label}] by label. */
export async function readObjects(api) {
  const g = await api.describeGlobal();
  return (g.sobjects || []).filter((s) => s.queryable && s.layoutable && SAFE_NAME.test(s.name))
    .map((s) => ({ api: s.name, label: s.label || s.name })).sort((a, b) => a.label.localeCompare(b.label));
}

/** The fields and record types of one object, for the pick lists. */
export async function readObjectDetails(api, object) {
  if (!SAFE_NAME.test(object || "")) throw new PlainError("That object name does not look right. Pick the object again.");
  const d = await api.describe(object);
  const fields = (d.fields || []).filter((f) => SAFE_NAME.test(f.name)).map((f) => ({ api: f.name, label: f.label || f.name, type: f.type }))
    .sort((a, b) => a.label.localeCompare(b.label));
  let recordTypes;
  try {
    const q = await api.query(`SELECT Id, Name, DeveloperName, NamespacePrefix, SobjectType, IsActive FROM RecordType WHERE SobjectType = ${soqlString(object)}`);
    recordTypes = q.records.map((r) => ({ id: r.Id, name: r.Name, developerName: r.DeveloperName, namespace: r.NamespacePrefix || "", isActive: r.IsActive !== false }))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch (e) {
    throw new PlainError("The record types of this object could not be read. Try again, or reload the Salesforce tab.");
  }
  return { label: d.label || object, fields, recordTypes };
}

// ---------- the answer ----------

function validate({ user, object, field, recordType }) {
  if (!ID_RE.test(user?.id || "") || !String(user.id).startsWith("005")) throw new PlainError("That user does not look right. Pick the user again.");
  if (!SAFE_NAME.test(object?.api || "")) throw new PlainError("That object does not look right. Pick the object again.");
  if (!SAFE_NAME.test(field?.api || "")) throw new PlainError("That field does not look right. Pick the field again.");
  if (recordType && (!ID_RE.test(recordType.id || "") || !SAFE_NAME.test(recordType.developerName || ""))) throw new PlainError("That record type does not look right. Pick it again.");
}

const unreadable = (why, e) => ({ state: "unreadable", why, raw: e ? (e.message || String(e)) : "" });
async function attempt(why, fn) {
  try { return await fn(); } catch (e) { return unreadable(why, e); }
}

/**
 * input: {user: {id}, object: {api, label}, field: {api, label}, recordType: null | {id, name, developerName, namespace, isActive}, hasRecordTypes, fieldLabels}
 * opts: {progress(text), now}
 */
export async function readFieldVisibility(api, input, opts = {}) {
  validate(input);
  const progress = opts.progress || (() => {});
  const now = opts.now || new Date();
  const { object, field } = input;
  const rt = input.recordType || null;
  await useNewestVersion(api);

  progress("Reading the user…");
  const uq = await api.query(`SELECT Id, Name, Username, IsActive, ProfileId, Profile.Name FROM User WHERE Id = ${soqlString(input.user.id)}`);
  const u = uq.records[0];
  if (!u) throw new PlainError("This user could not be found. They may have been deleted. Search again.");
  const user = { id: u.Id, name: u.Name, username: u.Username, isActive: u.IsActive === true, profileId: u.ProfileId, profile: u.Profile?.Name || "" };
  const rtNames = rt ? [`${object.api}.${rt.developerName}`, ...(rt.namespace ? [`${object.api}.${rt.namespace}__${rt.developerName}`] : [])] : [];

  progress("Checking access…");
  const entityP = attempt("Salesforce did not give the object's details.", async () => {
    const q = await api.query(`SELECT DurableId, QualifiedApiName FROM EntityDefinition WHERE QualifiedApiName = ${soqlString(object.api)}`);
    if (!q.records[0]) throw new Error("no EntityDefinition row");
    return { state: "read", id: q.records[0].DurableId };
  });
  const objectAccessP = attempt("Salesforce did not answer the object access question.", async () => {
    const q = await api.query(`SELECT DurableId, IsReadable, IsCreatable, IsEditable FROM UserEntityAccess WHERE UserId = ${soqlString(user.id)} AND EntityDefinition.QualifiedApiName = ${soqlString(object.api)}`);
    const r = q.records[0];
    return r ? { state: "read", readable: r.IsReadable === true, creatable: r.IsCreatable === true, editable: r.IsEditable === true } : { state: "none" };
  });
  // A custom field's UserFieldAccess key is its field Id (00N...), not its API name (checked live: the API name gives an unexpected error),
  // so the key comes from FieldDefinition.DurableId ("Account.Name" for a standard field, "Lead.00N..." for a custom one).
  const fieldAccessP = attempt("Salesforce did not answer the field access question.", async () => {
    const fq = await api.query(`SELECT DurableId FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = ${soqlString(object.api)} AND QualifiedApiName = ${soqlString(field.api)}`);
    const key = fq.records[0]?.DurableId;
    if (!key) throw new Error("no FieldDefinition row");
    const q = await api.query(`SELECT DurableId, IsAccessible, IsUpdatable FROM UserFieldAccess WHERE DurableId = ${soqlString(`${key}.${user.id}`)}`);
    const r = q.records[0];
    return r ? { state: "read", accessible: r.IsAccessible === true, updatable: r.IsUpdatable === true } : { state: "none" };
  });

  // The profile (its record types and the name its app assignments use).
  const profileP = attempt("The profile could not be read.", async () => {
    if (!ID_RE.test(user.profileId || "")) throw new Error("the user has no profile Id");
    const q = await api.query(`SELECT FullName, Metadata FROM Profile WHERE Id = ${soqlString(user.profileId)}`, { tooling: true });
    const r = q.records[0];
    if (!r) throw new Error("no Profile row");
    const list = Array.isArray(r.Metadata?.recordTypeVisibilities) ? r.Metadata.recordTypeVisibilities : [];
    const hit = list.find((x) => rtNames.map(lc).includes(lc(x.recordType)));
    return { state: "read", fullName: r.FullName || "", recordTypeVisible: hit ? hit.visible === true : false };
  });
  const permSetsP = rt ? attempt("The user's permission sets could not be read.", async () => {
    const q = await api.query(`SELECT PermissionSetGroupId, PermissionSet.Label, PermissionSet.IsOwnedByProfile FROM PermissionSetAssignment WHERE AssigneeId = ${soqlString(user.id)}`);
    const extra = q.records.filter((r) => r.PermissionSet?.IsOwnedByProfile !== true).map((r) => (r.PermissionSetGroupId ? `${r.PermissionSet?.Label} (group)` : r.PermissionSet?.Label)).filter(Boolean);
    return { state: "read", extra: [...new Set(extra)].sort() };
  }) : Promise.resolve(null);

  // The page layout.
  const layoutP = Promise.all([entityP]).then(([e]) => (e.state !== "read" ? unreadable("The object's Id is needed for this and could not be read.") : attempt("The page layout could not be read.", async () => {
    const q = await api.query(`SELECT ProfileId, RecordTypeId, LayoutId, TableEnumOrId FROM ProfileLayout WHERE TableEnumOrId = ${soqlString(e.id)} AND ProfileId = ${soqlString(user.profileId)}`, { tooling: true });
    const row = q.records.find((r) => (rt ? same15(r.RecordTypeId, rt.id) : !r.RecordTypeId));
    if (!row) return { state: "none" };
    const lq = await api.query(`SELECT Id, Name, Metadata FROM Layout WHERE Id = ${soqlString(row.LayoutId)}`, { tooling: true });
    const lay = lq.records[0];
    if (!lay) throw new Error("no Layout row");
    let behavior = null;
    for (const s of lay.Metadata?.layoutSections || []) for (const c of s.layoutColumns || []) for (const it of c.layoutItems || []) if (lc(it.field) === lc(field.api)) behavior = it.behavior || "Edit";
    return { state: "read", name: lay.Name, onLayout: behavior !== null, behavior };
  })));

  // The Lightning record pages of the object, and the one the user gets.
  const candidatesP = entityP.then((e) => (e.state !== "read" ? unreadable("The object's Id is needed for this and could not be read.") : attempt("The Lightning record pages could not be read.", async () => {
    const q = await api.query(`SELECT Id, DeveloperName, MasterLabel, Type, EntityDefinitionId FROM FlexiPage WHERE Type = 'RecordPage' AND EntityDefinitionId = ${soqlString(e.id)}`, { tooling: true });
    const list = [];
    for (const part of chunk(q.records, PAGE_BATCH)) {
      list.push(...await Promise.all(part.map(async (p) => {
        const base = { id: p.Id, devName: p.DeveloperName, label: p.MasterLabel || p.DeveloperName };
        const r = await attempt("A Lightning page could not be read.", async () => {
          const mq = await api.query(`SELECT Metadata FROM FlexiPage WHERE Id = ${soqlString(p.Id)}`, { tooling: true });
          if (!mq.records[0]) throw new Error("no FlexiPage row");
          return { state: "read", ...describePage(mq.records[0].Metadata, field.api) };
        });
        return { ...base, ...r };
      })));
    }
    return { state: "read", list };
  })));

  const appP = Promise.all([profileP]).then(([prof]) => attempt("The app the user used last could not be read.", async () => {
    const q = await api.query(`SELECT UserId, AppDefinitionId, FormFactor FROM UserAppInfo WHERE UserId = ${soqlString(user.id)}`);
    const row = q.records.find((r) => lc(r.FormFactor) === "large") || q.records[0];
    if (!row) return { state: "none" };
    if (!ID_RE.test(row.AppDefinitionId || "")) throw new Error("bad app Id");
    const aq = await api.query(`SELECT DurableId, DeveloperName, Label, NamespacePrefix FROM AppDefinition WHERE DurableId = ${soqlString(row.AppDefinitionId)}`);
    const app = aq.records[0];
    if (!app || !SAFE_NAME.test(app.DeveloperName || "")) throw new Error("no AppDefinition row");
    const cq = await api.query(`SELECT Id, DeveloperName, NamespacePrefix FROM CustomApplication WHERE DeveloperName = ${soqlString(app.DeveloperName)}`, { tooling: true });
    const ca = cq.records.find((r) => lc(r.NamespacePrefix || "") === lc(app.NamespacePrefix || "")) || (cq.records.length === 1 ? cq.records[0] : null);
    if (!ca) throw new Error("no CustomApplication row");
    const mq = await api.query(`SELECT Metadata FROM CustomApplication WHERE Id = ${soqlString(ca.Id)}`, { tooling: true });
    const meta = mq.records[0]?.Metadata;
    const hit = pageFromApp(meta, { object: object.api, profileFullName: prof.state === "read" ? prof.fullName : "", profileName: user.profile, recordTypeFullNames: rtNames });
    return { state: "read", label: app.Label || app.DeveloperName, ...(hit || {}), ...(hit ? {} : { source: "none" }) };
  }));

  progress("Reading the page layout and Lightning pages…");
  const [entity, objectAccess, fieldAccess, profile, permissionSets, layout, candidates, app] = await Promise.all([entityP, objectAccessP, fieldAccessP, profileP, permSetsP, layoutP, candidatesP, appP]);

  // Values of the user that a visibility rule looks at ($User.Profile.Name and the like).
  const userValues = {};
  const extraProblems = [];
  if (candidates.state === "read") {
    const paths = userPathsIn(candidates.list.filter((p) => p.state === "read"));
    await Promise.all(paths.map(async (path) => {
      try {
        const q = await api.query(`SELECT ${path} FROM User WHERE Id = ${soqlString(user.id)}`);
        let v = q.records[0];
        for (const part of path.split(".")) v = v == null ? v : v[part];
        userValues[path] = v == null ? "" : String(v);
      } catch (e) { extraProblems.push(`$User.${path}: ${e.message || e}`); }
    }));
  }

  return {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: api.apiVersion,
    user, object: { api: object.api, label: object.label || object.api, entityId: entity.state === "read" ? entity.id : null },
    field: { api: field.api, label: field.label || field.api }, recordType: rt, hasRecordTypes: input.hasRecordTypes === true,
    fieldLabels: input.fieldLabels || {},
    objectAccess, fieldAccess, profile, permissionSets, layout,
    pages: { candidates, app }, userValues, extraProblems,
  };
}

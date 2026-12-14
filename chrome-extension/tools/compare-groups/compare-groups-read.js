// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Read one permission set group from an org into a plain, org-independent JSON snapshot.
//
// Read-only: every call is a SOQL query or a describe. Nothing is written to the org.
//
// What a PSG allows is read from its aggregate permission set (PermissionSet.Type = 'Group',
// linked by PermissionSetGroupId). Salesforce keeps that record as the calculated sum of the
// component permission sets minus the muting permission set, so it is the net access a user
// assigned to the group gets from it. It is only current when the group's Status is 'Updated'.

import { chunk, soqlString, useNewestVersion } from "../../shared/sfconn.js";
import { humanize, groupStatus, givesNothing } from "./compare-groups-logic.js";
import { kindOf, kindWords, pageTexts } from "./compare-groups-kinds.js";

// v2 adds: fieldLabels, muting.tabSettings and muting.effective (what the muting set really removes).
// v3 adds: apiVersion (the Salesforce API version the group was read with, e.g. "68.0").
// v1 and v2 files (saved earlier) are still accepted; the comparison falls back for the missing parts
// (a file with no usable apiVersion counts as "not recorded").
// v4 adds: sources (which permission set inside the group gives each thing; optional) and a Description on custom permissions.
// v1 to v3 files still load; a file with no sources says so once instead of showing empty "Comes from" answers.
// v5 adds: kind ("group" | "permissionSet" | "profile"). A file with no kind (v1 to v4) is a group. A permission set or profile
// file has the same parts as a group file (no components, no muting, no sources) and psg.license, plus psg.userLicense and psg.userType for a profile.
export const SNAPSHOT_SCHEMA = "sf-psg-snapshot/5";
export const ACCEPTED_SCHEMAS = ["sf-psg-snapshot/1", "sf-psg-snapshot/2", "sf-psg-snapshot/3", "sf-psg-snapshot/4", SNAPSHOT_SCHEMA];

// SetupEntityAccess types we can name. Anything else is kept by Id with a warning.
export const SETUP_TYPES = {
  ApexClass: { label: "Apex class", sobject: "ApexClass", name: "Name", ns: "NamespacePrefix" },
  ApexPage: { label: "Visualforce page", sobject: "ApexPage", name: "Name", ns: "NamespacePrefix" },
  CustomPermission: { label: "Custom permission", sobject: "CustomPermission", name: "DeveloperName", ns: "NamespacePrefix", display: "MasterLabel", desc: "Description" },
  // Apps: AppMenuItem names standard apps as namespace "standard" (so "standard__Sales"). Tooling CustomApplication gives the same
  // names (checked live: the same 32 of 55 and 61 of 90 apps), so it is only a second source for when AppMenuItem is refused or misses one.
  TabSet: {
    label: "App", sobject: "AppMenuItem", id: "ApplicationId", name: "Name", ns: "NamespacePrefix", display: "Label",
    also: [{ sobject: "CustomApplication", tooling: true, name: "DeveloperName", ns: "NamespacePrefix", display: "Label" }],
  },
  ConnectedApplication: { label: "Connected app", sobject: "ConnectedApplication", name: "Name" },
  NamedCredential: { label: "Named credential", sobject: "NamedCredential", name: "DeveloperName", ns: "NamespacePrefix" },
  ExternalCredential: { label: "External credential", sobject: "ExternalCredential", name: "DeveloperName", ns: "NamespacePrefix" },
  ExternalCredentialParameter: {
    label: "External credential principal", sobject: "ExternalCredentialParameter", tooling: true,
    cols: ["ParameterName", "ExternalCredential.DeveloperName"],
    nameOf: (r) => `${r.ExternalCredential?.DeveloperName ?? "?"}.${r.ParameterName}`,
  },
  ExternalClientApplication: { label: "External client app", sobject: "ExternalClientApplication", name: "DeveloperName", ns: "NamespacePrefix", display: "MasterLabel" },
  ExternalDataSource: { label: "External data source", sobject: "ExternalDataSource", name: "DeveloperName", ns: "NamespacePrefix" },
  CustomEntityDefinition: { label: "Custom setting / metadata type", sobject: "CustomObject", tooling: true, name: "DeveloperName", ns: "NamespacePrefix" },
  FlowDefinition: { label: "Flow", sobject: "FlowDefinition", tooling: true, name: "DeveloperName", ns: "NamespacePrefix" },
  ServicePresenceStatus: { label: "Presence status", sobject: "ServicePresenceStatus", name: "DeveloperName", display: "MasterLabel" },
  // No NamespacePrefix column: it was not checked against a real org, so a name that would need one is not guessed.
  BotDefinition: { label: "Einstein bot", sobject: "BotDefinition", name: "DeveloperName", display: "MasterLabel" },
};

const ID_CHUNK = 200; // Ids per IN (...) clause, keeps the URL short.
const FIELD_CHUNK = 120; // Permission fields per SELECT, same reason.
const KEY_CHUNK = 80; // Field or object names per IN (...) clause.
const OBJECTS_PER_LABEL_QUERY = 20; // Objects per FieldDefinition query.
const LABEL_QUERIES_AT_ONCE = 3;

/** Trim and collapse whitespace in a label from the org. */
function tidy(v) {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim() : v;
}

/** Run fn over items, at most n at a time. Results keep their order. */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }));
  return out;
}

function qualified(ns, name) {
  return ns ? `${ns}__${name}` : name;
}

/** Boolean Permissions* fields of an sObject, as [{name, label}]. */
async function permissionFields(api, sobject) {
  const d = await api.describe(sobject);
  return d.fields
    .filter((f) => f.type === "boolean" && f.name.startsWith("Permissions"))
    .map((f) => ({ name: f.name, label: f.label }));
}

/** Map of permission field -> label for every field that is true on record `id`. */
async function truePermissions(api, sobject, id, fields) {
  const out = {};
  for (const part of chunk(fields, FIELD_CHUNK)) {
    const soql = `SELECT Id, ${part.map((f) => f.name).join(", ")} FROM ${sobject} WHERE Id = ${soqlString(id)}`;
    const { records } = await api.query(soql);
    const rec = records[0];
    if (!rec) continue;
    for (const f of part) if (rec[f.name] === true) out[f.name] = f.label;
  }
  return out;
}

async function objectPermissions(api, parentId, flagFields) {
  const soql = `SELECT SobjectType, ${flagFields.join(", ")} FROM ObjectPermissions WHERE ParentId = ${soqlString(parentId)}`;
  const { records } = await api.query(soql);
  const out = {};
  for (const r of records) {
    const flags = {};
    for (const f of flagFields) flags[f.replace(/^Permissions/, "")] = r[f] === true;
    out[r.SobjectType] = flags;
  }
  return out;
}

async function fieldPermissions(api, parentId) {
  const soql = `SELECT Field, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE ParentId = ${soqlString(parentId)}`;
  const { records } = await api.query(soql);
  const out = {};
  for (const r of records) out[r.Field] = { Read: r.PermissionsRead === true, Edit: r.PermissionsEdit === true };
  return out;
}

async function tabSettings(api, parentId) {
  const { records } = await api.query(`SELECT Name, Visibility FROM PermissionSetTabSetting WHERE ParentId = ${soqlString(parentId)}`);
  const out = {};
  for (const r of records) out[r.Name] = r.Visibility;
  return out;
}

const lowerFirst = (t) => (/^(Apex|Visualforce)\b/.test(t) ? t : t.charAt(0).toLowerCase() + t.slice(1));

/**
 * Name raw SetupEntityAccess records, as { "<Type>|<name>": {type, typeLabel, name, label, description?, byId?} }.
 * `idKeys` (optional) is filled with { <first 15 characters of the Id>: "<Type>|<name>" }, so later reads can match by Id.
 */
async function nameSetup(api, records, warnings, idKeys = null) {
  const byType = {};
  for (const r of records) (byType[r.SetupEntityType] ||= []).push(r.SetupEntityId);

  const out = {};
  for (const [type, ids] of Object.entries(byType)) {
    const spec = SETUP_TYPES[type];
    const typeLabel = spec?.label || humanize(type);
    const names = {};
    let reason = "";
    let failed = false;
    if (spec) {
      // The main source first; a second source (spec.also) only for the Ids still unnamed. A refused source is kept as the reason.
      const errors = [];
      for (const src of [spec, ...(spec.also || [])]) {
        const todo = ids.filter((id) => !names[id.slice(0, 15)]);
        if (!todo.length) break;
        try {
          try {
            await readNames(api, src, todo, names, true);
          } catch (e) {
            // A description is a bonus: if the org refuses that column, the names must still come through.
            if (!src.desc || e?.status === 401) throw e;
            await readNames(api, src, todo, names, false);
          }
        } catch (e) {
          errors.push(e.message);
        }
      }
      // A reason only counts if some Id is still unnamed after every source was tried.
      reason = ids.some((id) => !names[id.slice(0, 15)]) ? errors[0] || "" : "";
      failed = !!reason;
    }
    let unnamed = 0;
    for (const id of ids) {
      const hit = names[id.slice(0, 15)];
      if (hit?.name) {
        out[`${type}|${hit.name}`] = { type, typeLabel, name: hit.name, label: hit.label, ...(hit.description ? { description: hit.description } : {}) };
        if (idKeys) idKeys[id.slice(0, 15)] = `${type}|${hit.name}`;
      } else {
        unnamed++;
        out[`${type}|${id}`] = { type, typeLabel, name: id, label: null, byId: true };
        if (idKeys) idKeys[id.slice(0, 15)] = `${type}|${id}`;
      }
    }
    // An item nobody could name (not an error: Salesforce does not list it for this user) is kept by Id and marked byId; the
    // comparison says what it did about it. Only a read that FAILED is a warning.
    if (unnamed && failed) {
      const noun = `${spec ? lowerFirst(typeLabel) : typeLabel.toLowerCase()}${unnamed === 1 ? "" : "s"}`;
      warnings.push(`Could not read the names of ${unnamed} ${noun} (${reason}), so ${unnamed === 1 ? "it is" : "they are"} listed by Id.`);
    }
  }
  return out;
}

/** Read the names of `ids` from one source into `names` (keyed by the Id's first 15 characters). */
async function readNames(api, spec, ids, names, withDesc) {
  const idField = spec.id || "Id";
  const cols = [...new Set([idField, spec.name, spec.ns, spec.display, withDesc ? spec.desc : null, ...(spec.cols || [])].filter(Boolean))];
  for (const part of chunk(ids, ID_CHUNK)) {
    const soql = `SELECT ${cols.join(", ")} FROM ${spec.sobject} WHERE ${idField} IN (${part.map(soqlString).join(", ")})`;
    const { records: recs } = await api.query(soql, { tooling: !!spec.tooling });
    for (const rec of recs) {
      names[rec[idField].slice(0, 15)] = {
        name: spec.nameOf ? spec.nameOf(rec) : qualified(spec.ns && rec[spec.ns], rec[spec.name]),
        label: spec.display ? tidy(rec[spec.display]) || null : null,
        description: withDesc && spec.desc ? tidy(rec[spec.desc]) || null : null,
      };
    }
  }
}

async function setupRecords(api, parentIds, extra = "") {
  const out = [];
  for (const part of chunk(parentIds, ID_CHUNK)) {
    const { records } = await api.query(
      `SELECT SetupEntityId, SetupEntityType FROM SetupEntityAccess WHERE ParentId IN (${part.map(soqlString).join(", ")})${extra}`
    );
    out.push(...records);
  }
  return out;
}

/** Real field labels, as { "Object.Field__c": "Label" }, from FieldDefinition (a few queries, not one describe per object). */
async function readFieldLabels(api, fieldKeys, warnings) {
  const wanted = new Set(fieldKeys);
  const objects = [...new Set(fieldKeys.map((k) => k.split(".")[0]))].filter(Boolean);
  const out = {};
  let failed = false;
  await pool(chunk(objects, OBJECTS_PER_LABEL_QUERY), LABEL_QUERIES_AT_ONCE, async (part) => {
    try {
      const { records } = await api.query(
        `SELECT QualifiedApiName, Label, EntityDefinition.QualifiedApiName FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName IN (${part.map(soqlString).join(", ")})`
      );
      for (const r of records) {
        const key = `${r.EntityDefinition?.QualifiedApiName}.${r.QualifiedApiName}`;
        if (wanted.has(key) && r.Label) out[key] = tidy(r.Label);
      }
    } catch {
      failed = true;
    }
  });
  if (failed) warnings.push("Could not read the names of some fields, so their API names are shown instead. Your user may be missing access in Setup.");
  return out;
}

/** Run `build(componentIds, keys)` for every chunk of components and keys; all results joined. */
async function componentGrants(api, compIds, keys, build) {
  const all = [];
  for (const ids of chunk(compIds, 50)) for (const part of chunk(keys, KEY_CHUNK)) all.push([ids, part]);
  const results = await pool(all, 4, ([ids, part]) => build(ids, part));
  return results.flat();
}

const inList = (xs) => xs.map(soqlString).join(", ");

/**
 * What the muting permission set really takes away: muted AND given by at least one component AND
 * missing from the aggregate. (Salesforce does not always apply a mute to the aggregate, so "muted"
 * alone is not enough.) Returns the effective items plus how many muted items took nothing away.
 */
async function mutedEffect(api, muting, compIds, agg, opFields, warnings, idKeys = null) {
  try {
    const eff = { userPermissions: {}, objectPermissions: {}, fieldPermissions: {}, tabSettings: {}, setupAccess: {}, nothingToTake: 0 };
    const fldMuted = Object.entries(muting.fieldPermissions || {}).filter(([, f]) => f.Read || f.Edit);
    const objMuted = Object.entries(muting.objectPermissions || {}).filter(([, f]) => Object.values(f).some(Boolean));
    const permMuted = Object.keys(muting.userPermissions || {});
    const tabMuted = Object.keys(muting.tabSettings || {});
    let total = fldMuted.length + objMuted.length + permMuted.length + tabMuted.length;
    const none = () => Promise.resolve([]);
    const has = compIds.length > 0;

    const [fRecs, oRecs, pRecs, tRecs, sMuted] = await Promise.all([
      has ? componentGrants(api, compIds, fldMuted.map(([k]) => k), async (ids, part) =>
        (await api.query(`SELECT Field, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE ParentId IN (${inList(ids)}) AND Field IN (${inList(part)})`)).records) : none(),
      has ? componentGrants(api, compIds, objMuted.map(([k]) => k), async (ids, part) =>
        (await api.query(`SELECT SobjectType, ${opFields.join(", ")} FROM ObjectPermissions WHERE ParentId IN (${inList(ids)}) AND SobjectType IN (${inList(part)})`)).records) : none(),
      (async () => {
        const out = [];
        if (!has) return out;
        for (const part of chunk(permMuted, FIELD_CHUNK)) {
          for (const ids of chunk(compIds, 100)) {
            const { records } = await api.query(`SELECT Id, ${part.join(", ")} FROM PermissionSet WHERE Id IN (${inList(ids)})`);
            out.push(...records);
          }
        }
        return out;
      })(),
      has ? componentGrants(api, compIds, tabMuted, async (ids, part) =>
        (await api.query(`SELECT Name, Visibility FROM PermissionSetTabSetting WHERE ParentId IN (${inList(ids)}) AND Name IN (${inList(part)})`)).records) : none(),
      setupRecords(api, [muting.id]),
    ]);

    // Fields: Read=true mutes Read and Edit; Edit=true mutes Edit only.
    const fGiven = {};
    for (const r of fRecs) {
      const g = (fGiven[r.Field] ||= { Read: false, Edit: false });
      g.Read ||= r.PermissionsRead === true;
      g.Edit ||= r.PermissionsEdit === true;
    }
    for (const [k, m] of fldMuted) {
      const g = fGiven[k] || {};
      const a = agg.fldPerms[k] || {};
      const Read = !!(m.Read && g.Read && !a.Read);
      const Edit = !!((m.Read || m.Edit) && g.Edit && !a.Edit);
      if (Read || Edit) eff.fieldPermissions[k] = { Read, Edit };
    }
    // Objects: the flags a component gives that the aggregate does not have.
    const oGiven = {};
    for (const r of oRecs) {
      const g = (oGiven[r.SobjectType] ||= {});
      for (const f of opFields) if (r[f] === true) g[f.replace(/^Permissions/, "")] = true;
    }
    for (const [k] of objMuted) {
      const removed = {};
      for (const f of Object.keys(oGiven[k] || {})) if (!agg.objPerms[k]?.[f]) removed[f] = true;
      if (Object.keys(removed).length) eff.objectPermissions[k] = removed;
    }
    // General permissions.
    for (const k of permMuted) {
      if (pRecs.some((r) => r[k] === true) && !(k in agg.userPermissions)) eff.userPermissions[k] = muting.userPermissions[k];
    }
    // Tabs.
    const tGiven = {};
    for (const r of tRecs) if (r.Visibility && r.Visibility !== "Hidden") tGiven[r.Name] ||= r.Visibility;
    for (const k of tabMuted) {
      const inAgg = agg.tabs[k] && agg.tabs[k] !== "Hidden";
      if (tGiven[k] && !inAgg) eff.tabSettings[k] = tGiven[k];
    }
    // Apps, pages and code (only if the muting set has any).
    if (sMuted.length) {
      total += sMuted.length;
      const given = new Set();
      if (has) {
        for (const part of chunk(sMuted.map((r) => r.SetupEntityId), ID_CHUNK)) {
          for (const ids of chunk(compIds, 50)) {
            for (const r of await setupRecords(api, ids, ` AND SetupEntityId IN (${inList(part)})`)) given.add(r.SetupEntityId.slice(0, 15));
          }
        }
      }
      const inAgg = new Set((agg.setupRecs || []).map((r) => r.SetupEntityId.slice(0, 15)));
      const removed = sMuted.filter((r) => given.has(r.SetupEntityId.slice(0, 15)) && !inAgg.has(r.SetupEntityId.slice(0, 15)));
      Object.assign(eff.setupAccess, await nameSetup(api, removed, warnings, idKeys));
    }
    const effective = Object.keys(eff.fieldPermissions).length + Object.keys(eff.objectPermissions).length +
      Object.keys(eff.userPermissions).length + Object.keys(eff.tabSettings).length + Object.keys(eff.setupAccess).length;
    eff.nothingToTake = Math.max(0, total - effective);
    return eff;
  } catch (e) {
    warnings.push(`Could not work out what the muting permission set removes, so that list may be incomplete. (${e.message})`);
    return null;
  }
}

const SOURCE_COMP_CHUNK = 50; // permission sets per IN (...) clause when asking what each one gives

/**
 * Which permission sets inside the group (the ones that are not muting sets) give each thing.
 * Read-only, SELECTs only, chunked over the components and run side by side. Stored compactly: `sets` lists the sets by API
 * name and every other part says which of them, as a text of positions ("0,2"), so the file stays small.
 * Only things the group's own aggregate (or its muting set) has are kept: the aggregate stays the truth for what the group
 * gives, this only explains it. Any failure other than a 401 gives { failed: true, error } and nothing else, so a half-read
 * answer is never shown as if it were whole.
 */
async function readSources(api, sets, wanted, opFields, psFieldNames) {
  const bad = (e) => { if (e?.status === 401) throw e; return { failed: true, error: String(e?.message || e) }; };
  try {
    const pos = new Map(sets.map((c, i) => [c.id.slice(0, 15), i]));
    const ids = sets.map((c) => c.id);
    const tasks = [];
    const hits = { user: [], obj: [], fld: [], tab: [], setup: [] };
    const q = (soql) => api.query(soql).then((r) => r.records);
    const inList = (xs) => xs.map(soqlString).join(", ");
    if (ids.length) {
      const flagFields = [...wanted.user].filter((f) => psFieldNames.has(f));
      for (const part of chunk(flagFields, FIELD_CHUNK)) {
        for (const c of chunk(ids, 100)) tasks.push(async () => hits.user.push(...await q(`SELECT Id, ${part.join(", ")} FROM PermissionSet WHERE Id IN (${inList(c)})`)));
      }
      for (const c of chunk(ids, SOURCE_COMP_CHUNK)) {
        tasks.push(async () => hits.obj.push(...await q(`SELECT ParentId, SobjectType, ${opFields.join(", ")} FROM ObjectPermissions WHERE ParentId IN (${inList(c)})`)));
        tasks.push(async () => hits.fld.push(...await q(`SELECT ParentId, Field, PermissionsRead, PermissionsEdit FROM FieldPermissions WHERE ParentId IN (${inList(c)})`)));
        tasks.push(async () => hits.tab.push(...await q(`SELECT ParentId, Name, Visibility FROM PermissionSetTabSetting WHERE ParentId IN (${inList(c)})`)));
        tasks.push(async () => hits.setup.push(...await q(`SELECT ParentId, SetupEntityId, SetupEntityType FROM SetupEntityAccess WHERE ParentId IN (${inList(c)})`)));
      }
    }
    await pool(tasks, 4, (t) => t());

    const acc = { userPermissions: {}, objectPermissions: {}, fieldPermissions: {}, setupAccess: {}, tabSettings: {} };
    const put = (area, key, sub, i) => {
      const bucket = ((acc[area][key] ||= {})[sub] ||= new Set());
      bucket.add(i);
    };
    const at = (r) => pos.get(String(r.ParentId || "").slice(0, 15));
    for (const r of hits.user) {
      const i = pos.get(String(r.Id || "").slice(0, 15));
      if (i === undefined) continue;
      for (const f of wanted.user) if (r[f] === true) put("userPermissions", f, "", i);
    }
    for (const r of hits.obj) {
      const i = at(r);
      if (i === undefined || !wanted.obj.has(r.SobjectType)) continue;
      for (const f of opFields) if (r[f] === true) put("objectPermissions", r.SobjectType, f.replace(/^Permissions/, ""), i);
    }
    for (const r of hits.fld) {
      const i = at(r);
      if (i === undefined || !wanted.fld.has(r.Field)) continue;
      if (r.PermissionsRead === true) put("fieldPermissions", r.Field, "Read", i);
      if (r.PermissionsEdit === true) put("fieldPermissions", r.Field, "Edit", i);
    }
    for (const r of hits.tab) {
      const i = at(r);
      if (i === undefined || !wanted.tab.has(r.Name) || !r.Visibility) continue;
      put("tabSettings", r.Name, r.Visibility, i);
    }
    for (const r of hits.setup) {
      const i = at(r);
      const key = wanted.setup[String(r.SetupEntityId || "").slice(0, 15)];
      if (i === undefined || !key) continue;
      put("setupAccess", key, "", i);
    }
    const text = (set) => [...set].sort((x, y) => x - y).join(",");
    const out = { sets: sets.map((c) => c.name) };
    for (const [area, byKey] of Object.entries(acc)) {
      out[area] = {};
      for (const [key, subs] of Object.entries(byKey)) {
        // Permissions and setup items have one list; objects, fields and tabs have one per right or setting.
        out[area][key] = "" in subs && Object.keys(subs).length === 1 ? text(subs[""]) : Object.fromEntries(Object.entries(subs).map(([k, v]) => [k, text(v)]));
      }
    }
    return out;
  } catch (e) {
    return bad(e);
  }
}

async function licenceNames(api, ids, warnings) {
  const out = {};
  if (!ids.length) return out;
  const list = ids.map(soqlString).join(", ");
  for (const [sobject, field] of [["UserLicense", "Name"], ["PermissionSetLicense", "MasterLabel"]]) {
    try {
      const { records } = await api.query(`SELECT Id, ${field} FROM ${sobject} WHERE Id IN (${list})`);
      for (const r of records) out[r.Id] = r[field];
    } catch (e) {
      warnings.push(`Could not read the license names, so some permission sets may not show their license. (${e.message})`);
    }
  }
  return out;
}

/** Permission set groups in the org, for the picker. */
export async function listPsgs(api) {
  await useNewestVersion(api); // before the first versioned read: the describe cache is not keyed by version
  const { records } = await api.query(
    "SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, Status FROM PermissionSetGroup ORDER BY MasterLabel"
  );
  return records.map((r) => ({
    id: r.Id,
    developerName: qualified(r.NamespacePrefix, r.DeveloperName),
    label: r.MasterLabel,
    status: r.Status,
  }));
}

/** An error whose message is already plain words for the user (the page shows it as is). */
function plain(message) {
  return Object.assign(new Error(message), { plain: true });
}

/** Read one PSG into a snapshot. (A permission set or a profile: takeKindSnapshot below.) `progress(text)` is called before each step. */
export async function takeSnapshot(api, psgId, { org, progress = () => {} } = {}) {
  const warnings = [];
  const idLit = soqlString(psgId);

  // The org's newest version, so permissions that only newer versions have are read (one shared promise per SfApi).
  await useNewestVersion(api);
  if (api.versionListFailed) {
    warnings.push("This tool could not ask Salesforce which versions it offers, so permissions added in the newest releases may be missing. Reload the page, then read this group again.");
  }

  progress("Reading the group");
  const psgRes = await api.query(
    `SELECT Id, DeveloperName, MasterLabel, NamespacePrefix, Description, Status FROM PermissionSetGroup WHERE Id = ${idLit}`
  );
  const g = psgRes.records[0];
  if (!g) throw plain("This group could not be found. It may have been deleted. Reload the page and pick it again.");

  const aggRes = await api.query(`SELECT Id, Type FROM PermissionSet WHERE PermissionSetGroupId = ${idLit}`);
  const agg = aggRes.records.find((r) => r.Type === "Group") || aggRes.records[0];
  if (!agg) throw plain("Salesforce has not finished setting up this group yet. Open it in Setup, wait for its status to say Updated, then try again.");
  if (g.Status !== "Updated") {
    warnings.push(`${groupStatus(g.Status)} Its permissions may not match its permission sets yet.`);
  }

  progress("Reading component permission sets");
  const compRes = await api.query(`SELECT PermissionSetId FROM PermissionSetGroupComponent WHERE PermissionSetGroupId = ${idLit}`);
  const compIds = compRes.records.map((r) => r.PermissionSetId);
  const components = [];
  let muting = null;
  if (compIds.length) {
    const ps = [];
    for (const part of chunk(compIds, ID_CHUNK)) {
      const { records } = await api.query(
        `SELECT Id, Name, Label, Type, NamespacePrefix, LicenseId, Description FROM PermissionSet WHERE Id IN (${part.map(soqlString).join(", ")})`
      );
      ps.push(...records);
    }
    const seen = new Set(ps.map((p) => p.Id.slice(0, 15)));
    const lic = await licenceNames(api, [...new Set(ps.map((p) => p.LicenseId).filter(Boolean))], warnings);
    for (const p of ps) {
      const c = {
        id: p.Id,
        name: qualified(p.NamespacePrefix, p.Name),
        label: tidy(p.Label),
        type: p.Type || "Regular",
        isMuting: p.Type === "Muting",
        licence: p.LicenseId ? lic[p.LicenseId] || p.LicenseId : null,
        description: p.Description || null,
      };
      components.push(c);
      if (c.isMuting) muting = { id: p.Id, sobject: "PermissionSet", name: c.name, label: c.label };
    }
    // Muting permission sets can also live in their own object.
    const rest = compIds.filter((id) => !seen.has(id.slice(0, 15)));
    if (rest.length) {
      try {
        const { records: mps } = await api.query(
          // MutingPermissionSet has no NamespacePrefix field.
          `SELECT Id, DeveloperName, MasterLabel FROM MutingPermissionSet WHERE Id IN (${rest.map(soqlString).join(", ")})`
        );
        for (const m of mps) {
          const name = m.DeveloperName;
          components.push({ id: m.Id, name, label: m.MasterLabel, type: "Muting", isMuting: true, licence: null, description: null });
          muting = { id: m.Id, sobject: "MutingPermissionSet", name, label: m.MasterLabel };
        }
      } catch (e) {
        warnings.push(`Could not read the muting permission set, so what it removes may be missing. (${e.message})`);
      }
    }
  }
  components.sort((x, y) => x.name.localeCompare(y.name));

  // The reads below do not depend on each other, so they run at the same time.
  progress("Reading permissions");
  const [psFields, opDesc] = await Promise.all([permissionFields(api, "PermissionSet"), permissionFields(api, "ObjectPermissions")]);
  const opFields = opDesc.map((f) => f.name);

  const readMuting = async () => {
    if (!muting) return;
    try {
      const mFields = muting.sobject === "PermissionSet" ? psFields : await permissionFields(api, muting.sobject);
      [muting.userPermissions, muting.objectPermissions, muting.fieldPermissions, muting.tabSettings] = await Promise.all([
        truePermissions(api, muting.sobject, muting.id, mFields),
        objectPermissions(api, muting.id, opFields),
        fieldPermissions(api, muting.id),
        tabSettings(api, muting.id),
      ]);
    } catch (e) {
      muting.userPermissions = muting.objectPermissions = muting.fieldPermissions = muting.tabSettings = undefined;
      warnings.push(`Could not read what the muting permission set removes, so that list may be incomplete. (${e.message})`);
    }
  };
  const readGlobal = api.describeGlobal().catch((e) => {
    warnings.push(`Could not read the names of some objects, so their API names are shown instead. Your user may be missing access in Setup. (${e.message})`);
    return { sobjects: [] };
  });

  // Field labels start as soon as the field lists are known, while the other reads finish.
  const fldP = fieldPermissions(api, agg.Id);
  const mutingP = readMuting();
  const labelsP = Promise.all([fldP, mutingP]).then(([f]) =>
    readFieldLabels(api, [...Object.keys(f), ...Object.keys(muting?.fieldPermissions || {})], warnings));
  const idKeys = {}; // first 15 characters of a setup item's Id -> its key, for matching what each permission set gives
  const [userPermissions, objPerms, fldPerms, setupRead, tabs, assigned, assignedActive, global] = await Promise.all([
    truePermissions(api, "PermissionSet", agg.Id, psFields),
    objectPermissions(api, agg.Id, opFields),
    fldP,
    setupRecords(api, [agg.Id]).then(async (recs) => ({ recs, named: await nameSetup(api, recs, warnings, idKeys) })),
    tabSettings(api, agg.Id),
    api.count(`SELECT COUNT() FROM PermissionSetAssignment WHERE PermissionSetGroupId = ${idLit}`),
    api.count(`SELECT COUNT() FROM PermissionSetAssignment WHERE PermissionSetGroupId = ${idLit} AND Assignee.IsActive = true`),
    readGlobal,
    mutingP,
  ]);

  const setup = setupRead.named;
  const setupRecs = setupRead.recs;
  progress("Checking what muting takes away");
  const aggregate = { userPermissions, objPerms, fldPerms, tabs, setupRecs };
  const [effective, fieldLabels] = await Promise.all([
    muting?.userPermissions
      ? mutedEffect(api, muting, components.filter((c) => !c.isMuting).map((c) => c.id), aggregate, opFields, warnings, idKeys)
      : null,
    labelsP,
  ]);
  if (muting && effective) muting.effective = effective;

  // Which permission set inside the group gives each thing. It only explains: the aggregate above stays the truth.
  progress("Finding which permission set gives each thing");
  const m = muting || {};
  const sources = await readSources(api, components.filter((c) => !c.isMuting), {
    user: new Set([...Object.keys(userPermissions), ...Object.keys(m.userPermissions || {})]),
    obj: new Set([...Object.keys(objPerms), ...Object.keys(m.objectPermissions || {})]),
    fld: new Set([...Object.keys(fldPerms), ...Object.keys(m.fieldPermissions || {})]),
    tab: new Set([...Object.keys(tabs), ...Object.keys(m.tabSettings || {})]),
    setup: idKeys,
  }, opFields, new Set(psFields.map((f) => f.name)));

  progress("Putting it together");
  const wanted = new Set([
    ...Object.keys(objPerms),
    ...Object.keys(fldPerms).map((f) => f.split(".")[0]),
    ...Object.keys(tabs).map((t) => t.replace(/^standard-/, "")),
    ...Object.keys(muting?.objectPermissions || {}),
    ...Object.keys(muting?.fieldPermissions || {}).map((f) => f.split(".")[0]),
    ...Object.keys(muting?.tabSettings || {}).map((t) => t.replace(/^standard-/, "")),
  ]);
  const objectLabels = {};
  for (const o of global.sobjects || []) if (wanted.has(o.name)) objectLabels[o.name] = tidy(o.label);

  if (givesNothing({ userPermissions, objPerms, fldPerms, tabs, setup, setupRecs, components })) {
    warnings.push("No permissions were found for this group although it has permission sets. Check the group's status in Setup.");
  }

  return {
    schema: SNAPSHOT_SCHEMA,
    kind: "group",
    takenAt: new Date().toISOString(),
    apiVersion: String(api.apiVersion),
    org: org || null,
    psg: {
      id: g.Id,
      developerName: qualified(g.NamespacePrefix, g.DeveloperName),
      label: g.MasterLabel,
      description: g.Description || null,
      status: g.Status,
      aggregatePermissionSetId: agg.Id,
    },
    components,
    muting,
    assignments: { total: assigned, active: assignedActive },
    userPermissions,
    objectPermissions: objPerms,
    fieldPermissions: fldPerms,
    setupAccess: setup,
    tabSettings: tabs,
    sources,
    objectLabels,
    fieldLabels,
    warnings,
  };
}

// ---------- one permission set, or one profile ----------

/** Permission sets that stand on their own (not a profile's own, not a group's combined set, not a muting set), for the picker. */
export async function listPermissionSets(api) {
  await useNewestVersion(api);
  const read = (cols) => api.query(`SELECT ${cols} FROM PermissionSet WHERE IsOwnedByProfile = false ORDER BY Label`);
  let records;
  try {
    ({ records } = await read("Id, Name, Label, NamespacePrefix, Type, License.Name"));
  } catch (e) {
    if (e?.status === 401) throw e;
    ({ records } = await read("Id, Name, Label, NamespacePrefix, Type, LicenseId")); // the license name is a bonus
  }
  return records
    .filter((r) => r.Type !== "Group" && r.Type !== "Muting") // a group's combined set and muting sets are not permission sets to pick
    .map((r) => ({
      id: r.Id,
      kind: "permissionSet",
      developerName: qualified(r.NamespacePrefix, r.Name),
      label: tidy(r.Label) || r.Name,
      sub: r.License?.Name || "",
      status: null,
    }));
}

/** Profiles in the org, for the picker. The key is Profile.Name: the name of the permission set a profile owns is generated and differs between orgs. */
export async function listProfiles(api) {
  await useNewestVersion(api);
  let records;
  try {
    ({ records } = await api.query("SELECT Id, Name, UserLicense.Name, UserType, CreatedDate, Description FROM Profile ORDER BY Name"));
  } catch (e) {
    if (e?.status === 401) throw e;
    ({ records } = await api.query("SELECT Id, Name, UserLicense.Name, UserType FROM Profile ORDER BY Name")); // the date and description are a bonus
  }
  return records.map((r) => ({
    id: r.Id,
    kind: "profile",
    developerName: r.Name,
    label: tidy(r.Name),
    sub: [r.UserLicense?.Name, r.UserType && r.UserType !== "Standard" ? r.UserType : ""].filter(Boolean).join(" · "),
    created: typeof r.CreatedDate === "string" ? r.CreatedDate.slice(0, 10) : "",
    description: tidy(r.Description || ""),
    status: null,
  }));
}

/** The picker list for a kind. */
export function listKind(api, kind) {
  return kind === "permissionSet" ? listPermissionSets(api) : kind === "profile" ? listProfiles(api) : listPsgs(api);
}

/**
 * Read one permission set or one profile into a snapshot (same shape as a group's, so it compares and saves the same way).
 * Permissions come from the permission set itself, or, for a profile, from the permission set the profile owns
 * (`PermissionSet WHERE ProfileId = <id> AND IsOwnedByProfile = true`). That set is only read by its Id: its generated Name is never
 * kept, because it differs between orgs. `progress(text)` is called before each step.
 */
export async function takeKindSnapshot(api, kind, id, { org, progress = () => {} } = {}) {
  if (kind !== "permissionSet" && kind !== "profile") throw new Error(`Unknown kind: ${kind}`);
  const W = kindWords(kind);
  const warnings = [];
  const idLit = soqlString(id);
  await useNewestVersion(api);
  if (api.versionListFailed) {
    warnings.push(`This tool could not ask Salesforce which versions it offers, so permissions added in the newest releases may be missing. ${pageTexts(kind).versionFix}`);
  }

  progress(`Reading the ${W.one}`);
  let psg;
  let setId;
  if (kind === "permissionSet") {
    let rec;
    try {
      ({ records: [rec] } = await api.query(`SELECT Id, Name, Label, NamespacePrefix, Description, Type, License.Name FROM PermissionSet WHERE Id = ${idLit} AND IsOwnedByProfile = false`));
    } catch (e) {
      if (e?.status === 401) throw e;
      ({ records: [rec] } = await api.query(`SELECT Id, Name, Label, NamespacePrefix, Description, Type, LicenseId FROM PermissionSet WHERE Id = ${idLit} AND IsOwnedByProfile = false`));
      if (rec?.LicenseId) rec.License = { Name: (await licenceNames(api, [rec.LicenseId], warnings))[rec.LicenseId] || null };
    }
    if (!rec || rec.Type === "Group" || rec.Type === "Muting") throw plain(pageTexts(kind).notFound);
    setId = rec.Id;
    psg = { id: rec.Id, developerName: qualified(rec.NamespacePrefix, rec.Name), label: tidy(rec.Label) || rec.Name, description: rec.Description || null, license: rec.License?.Name || null };
  } else {
    let rec;
    try {
      ({ records: [rec] } = await api.query(`SELECT Id, Name, Description, UserType, UserLicense.Name FROM Profile WHERE Id = ${idLit}`));
    } catch (e) {
      if (e?.status === 401) throw e;
      ({ records: [rec] } = await api.query(`SELECT Id, Name, UserType, UserLicense.Name FROM Profile WHERE Id = ${idLit}`)); // the description is a bonus
    }
    if (!rec) throw plain(pageTexts(kind).notFound);
    const own = await api.query(`SELECT Id FROM PermissionSet WHERE ProfileId = ${idLit} AND IsOwnedByProfile = true`);
    if (!own.records[0]) throw plain("Salesforce has no permissions on record for this profile. Reload the page and pick it again.");
    setId = own.records[0].Id;
    psg = { id: rec.Id, developerName: rec.Name, label: tidy(rec.Name), description: rec.Description || null, userLicense: rec.UserLicense?.Name || null, userType: rec.UserType || null };
  }

  progress("Reading permissions");
  const [psFields, opDesc] = await Promise.all([permissionFields(api, "PermissionSet"), permissionFields(api, "ObjectPermissions")]);
  const opFields = opDesc.map((f) => f.name);
  const readGlobal = api.describeGlobal().catch((e) => {
    warnings.push(`Could not read the names of some objects, so their API names are shown instead. Your user may be missing access in Setup. (${e.message})`);
    return { sobjects: [] };
  });
  const fldP = fieldPermissions(api, setId);
  const labelsP = fldP.then((f) => readFieldLabels(api, Object.keys(f), warnings));
  const people = kind === "profile"
    ? [`SELECT COUNT() FROM User WHERE ProfileId = ${idLit}`, `SELECT COUNT() FROM User WHERE ProfileId = ${idLit} AND IsActive = true`]
    : [`SELECT COUNT() FROM PermissionSetAssignment WHERE PermissionSetId = ${idLit}`, `SELECT COUNT() FROM PermissionSetAssignment WHERE PermissionSetId = ${idLit} AND Assignee.IsActive = true`];
  const [userPermissions, objPerms, fldPerms, setupRead, tabs, assigned, assignedActive, global, fieldLabels] = await Promise.all([
    truePermissions(api, "PermissionSet", setId, psFields),
    objectPermissions(api, setId, opFields),
    fldP,
    setupRecords(api, [setId]).then(async (recs) => ({ recs, named: await nameSetup(api, recs, warnings) })),
    tabSettings(api, setId),
    api.count(people[0]),
    api.count(people[1]),
    readGlobal,
    labelsP,
  ]);

  progress("Putting it together");
  const wanted = new Set([
    ...Object.keys(objPerms),
    ...Object.keys(fldPerms).map((f) => f.split(".")[0]),
    ...Object.keys(tabs).map((t) => t.replace(/^standard-/, "")),
  ]);
  const objectLabels = {};
  for (const o of global.sobjects || []) if (wanted.has(o.name)) objectLabels[o.name] = tidy(o.label);

  return {
    schema: SNAPSHOT_SCHEMA,
    kind,
    takenAt: new Date().toISOString(),
    apiVersion: String(api.apiVersion),
    org: org || null,
    psg: { ...psg, status: null, aggregatePermissionSetId: setId },
    components: [],
    muting: null,
    assignments: { total: assigned, active: assignedActive },
    userPermissions,
    objectPermissions: objPerms,
    fieldPermissions: fldPerms,
    setupAccess: setupRead.named,
    tabSettings: tabs,
    objectLabels,
    fieldLabels,
    warnings,
  };
}

/** Check that a parsed JSON file is a snapshot this tool can read. */
export function validateSnapshot(s) {
  if (!s || typeof s !== "object" || !ACCEPTED_SCHEMAS.includes(s.schema)) {
    throw new Error(`This is not a file saved by this page (expected schema "${SNAPSHOT_SCHEMA}").`);
  }
  if (s.kind !== undefined && !["group", "permissionSet", "profile"].includes(s.kind)) throw new Error('The saved file has an unknown "kind".');
  for (const k of ["psg", "components", "userPermissions", "objectPermissions", "fieldPermissions", "setupAccess", "tabSettings"]) {
    if (!(k in s)) throw new Error(`The saved file is missing "${k}".`);
  }
  return s;
}

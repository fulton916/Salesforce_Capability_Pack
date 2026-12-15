// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

import { searchWords, matchesWords } from "../../shared/pick.js";
import { comesFrom, sourcesState, sourcesNote } from "./compare-groups-sources.js";
import { kindOf, kindWords, isGroupKind, pageTexts, PROFILE_NOT_COMPARED } from "./compare-groups-kinds.js";

// Compare two PSG snapshots. Pure functions, no browser or network access.
//
// Every row has a status:
//   same   - both sides identical
//   onlyA  - only A has it (A grants something B does not)
//   onlyB  - only B has it
//   differ - both have it, with different settings (see aExtra / bExtra)
//
// Every row has `label` (plain words for people) and `key` (the API name).

// System permissions worth calling out. A difference in any of these is a headline.
// Labels here are fallbacks only; the org's own labels (from describe) are shown when present.
export const HIGH_RISK = {
  PermissionsModifyAllData: "Modify All Data",
  PermissionsViewAllData: "View All Data",
  PermissionsManageUsers: "Manage Users",
  PermissionsManageInternalUsers: "Manage Internal Users",
  PermissionsResetPasswords: "Reset User Passwords and Unlock Users",
  PermissionsAssignPermissionSets: "Assign Permission Sets",
  PermissionsManageProfilesPermissionsets: "Manage Profiles and Permission Sets",
  PermissionsCustomizeApplication: "Customize Application",
  PermissionsAuthorApex: "Author Apex",
  PermissionsModifyMetadata: "Modify Metadata Through Metadata API Functions",
  PermissionsManageSharing: "Manage Sharing",
  PermissionsManageRoles: "Manage Roles",
  PermissionsViewSetup: "View Setup and Configuration",
  PermissionsApiEnabled: "API Enabled",
  PermissionsExportReport: "Export Reports",
  PermissionsManageDataIntegrations: "Manage Data Integrations",
  PermissionsBulkApiHardDelete: "Bulk API Hard Delete",
  PermissionsTransferAnyEntity: "Transfer Record",
  PermissionsViewAllUsers: "View All Users",
  PermissionsManageEncryptionKeys: "Manage Encryption Keys",
  PermissionsViewEncryptedData: "View Encrypted Data",
  PermissionsManageAuthProviders: "Manage Auth. Providers",
  PermissionsManageIpAddresses: "Manage IP Addresses",
  PermissionsManageLoginAccessPolicies: "Manage Login Access Policies",
  PermissionsManagePasswordPolicies: "Manage Password Policies",
  PermissionsManageSessionPermissionSets: "Manage Session Permission Set Activations",
  PermissionsViewEventLogFiles: "View Event Log Files",
  PermissionsInstallPackaging: "Download AppExchange Packages",
  PermissionsDataExport: "Weekly Data Export",
  PermissionsManageCustomPermissions: "Manage Custom Permissions",
  PermissionsManageTranslation: "Manage Translation",
  PermissionsEditReadonlyFields: "Edit Read Only Fields",
  PermissionsFreezeUsers: "Freeze Users",
};

// What each powerful permission lets people do, in plain words, for the "Powerful access" panel and the System permissions list.
export const HIGH_RISK_DOES = {
  PermissionsModifyAllData: "See, change and delete every record in the org, whatever the sharing rules say.",
  PermissionsViewAllData: "See every record in the org, whatever the sharing rules say.",
  PermissionsManageUsers: "Create, edit and deactivate users, and change their access.",
  PermissionsManageInternalUsers: "Create and edit internal users.",
  PermissionsResetPasswords: "Reset other users' passwords and unlock their accounts.",
  PermissionsAssignPermissionSets: "Give permission sets to users, so they can hand out access.",
  PermissionsManageProfilesPermissionsets: "Change what profiles and permission sets allow.",
  PermissionsCustomizeApplication: "Change how the org is set up: objects, fields, page layouts and much more.",
  PermissionsAuthorApex: "Write and run Apex code, which can read and change data without the usual limits.",
  PermissionsModifyMetadata: "Change the org's setup with deployment tools.",
  PermissionsManageSharing: "Change the sharing settings that decide who sees which records.",
  PermissionsManageRoles: "Change the role hierarchy, which affects who sees whose records.",
  PermissionsViewSetup: "Open Setup and see how the org is configured.",
  PermissionsApiEnabled: "Connect outside tools such as Data Loader, and read or change in bulk the data they already have access to.",
  PermissionsExportReport: "Download report results to a file, so data can leave Salesforce.",
  PermissionsManageDataIntegrations: "Monitor and stop bulk data jobs.",
  PermissionsBulkApiHardDelete: "Delete records in bulk without the Recycle Bin, so they can't be restored.",
  PermissionsTransferAnyEntity: "Change the owner of records they can see, even ones they don't own.",
  PermissionsViewAllUsers: "See every user, whatever user sharing says.",
  PermissionsManageEncryptionKeys: "Manage the keys that protect encrypted data.",
  PermissionsViewEncryptedData: "See the real values in encrypted text fields instead of masked ones.",
  PermissionsManageAuthProviders: "Change how people sign in through outside services.",
  PermissionsManageIpAddresses: "Change the trusted IP address ranges for signing in.",
  PermissionsManageLoginAccessPolicies: "Change who may log in as other users.",
  PermissionsManagePasswordPolicies: "Change the org's password rules.",
  PermissionsManageSessionPermissionSets: "Turn session-based permission sets on or off for users.",
  PermissionsViewEventLogFiles: "Read event logs, which show what users did in the org.",
  PermissionsInstallPackaging: "Install packages in the org.",
  PermissionsDataExport: "Export the org's data to files.",
  PermissionsManageCustomPermissions: "Create and change custom permissions.",
  PermissionsManageTranslation: "Change translated labels and text.",
  PermissionsEditReadonlyFields: "Change fields that page layouts make read-only.",
  PermissionsFreezeUsers: "Freeze users, so they can't log in.",
};

// Object flags, weakest first, with readable labels.
export const OBJECT_FLAGS = ["Read", "Create", "Edit", "Delete", "ViewAllFields", "ViewAllRecords", "ModifyAllRecords"];
export const FLAG_LABELS = {
  Read: "Read", Create: "Create", Edit: "Edit", Delete: "Delete",
  ViewAllFields: "View All Fields", ViewAllRecords: "View All", ModifyAllRecords: "Modify All",
};

const TAB_LABELS = { DefaultOn: "Shown", DefaultOff: "Available (hidden by default)", Hidden: "Hidden" };

export const SECTION_TITLES = {
  overview: "Summary",
  components: "What's inside",
  userPermissions: "System permissions",
  customPermissions: "Custom permissions",
  objectPermissions: "Objects",
  fieldPermissions: "Fields",
  setupAccess: "Apps and other access",
  tabs: "Tab settings",
};

export const SECTION_HELP = {
  overview: "The two groups side by side.",
  components: "The permission sets each group is built from, and anything its muting permission set removes.",
  userPermissions: "System-wide permissions such as Export Reports or View All Data.",
  customPermissions: "Permissions your org made up, which flows, Apex code and page layouts can check. Each has the description the org gave it.",
  objectPermissions: "What users can do with each kind of record: read, create, edit, delete, and see or change everyone's records.",
  fieldPermissions: "Whether users can see (Read) or change (Edit) each field.",
  setupAccess: "Apps, Visualforce pages, Apex classes, Einstein bots and other things users are allowed to use. Custom permissions have their own list.",
  tabs: "How each tab is set for users: shown, available but hidden by default, or hidden.",
};

/** The help line of a list. The Summary and What's inside lines name the thing, so they follow the kind. */
export function sectionHelp(key, kind = "group") {
  const w = kindWords(kind);
  if (key === "overview") return `The two ${w.ones} side by side.`;
  if (key === "components" && !isGroupKind(kind)) return ""; // only a group has permission sets inside it
  return SECTION_HELP[key] || "";
}

/** A 15 or 18 character Salesforce Id (letters and digits, at least one digit). */
export function looksLikeId(v) {
  return /^(?=.*\d)[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/.test(String(v || ""));
}

/** Trim a label from the org and collapse inner whitespace. */
export function clean(v) {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim() : v;
}

/** Turn an API name into words: "Account_to_Account_Relation__c" -> "Account to Account Relation". */
export function humanize(api) {
  const raw = String(api || "");
  if (looksLikeId(raw)) return raw; // never split an Id into word pieces
  return raw
    .replace(/^[A-Za-z0-9]+__(?!(c|r|mdt|e|x|b|kav|ka|share|history|feed)$)(?=.)/i, "") // namespace prefix
    .replace(/__(c|r|mdt|e|x|b|kav|ka|share|history|feed)$/i, "")
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
}

function objectName(labels, api) {
  return clean(labels && labels[api]) || humanize(api);
}

/** The field's label from the snapshot, or words made from its API name. */
function fieldLabel(fieldLabels, key) {
  const dot = key.indexOf(".");
  return clean(fieldLabels && fieldLabels[key]) || humanize(dot < 0 ? key : key.slice(dot + 1));
}

function flagsOn(flags) {
  if (!flags) return [];
  const known = OBJECT_FLAGS.filter((f) => flags[f]);
  const extra = Object.keys(flags).filter((f) => flags[f] && !OBJECT_FLAGS.includes(f));
  return [...known, ...extra.sort()];
}

/** Compare two flag maps. Missing or all-false counts as no access. */
function compareFlags(a, b) {
  const aOn = new Set(flagsOn(a));
  const bOn = new Set(flagsOn(b));
  const aExtra = [...aOn].filter((f) => !bOn.has(f));
  const bExtra = [...bOn].filter((f) => !aOn.has(f));
  let status = "same";
  if (aOn.size && !bOn.size) status = "onlyA";
  else if (bOn.size && !aOn.size) status = "onlyB";
  else if (aExtra.length || bExtra.length) status = "differ";
  return { status, aExtra, bExtra };
}

function keysOf(...objs) {
  return [...new Set(objs.flatMap((o) => Object.keys(o || {})))].sort((x, y) => x.localeCompare(y));
}

function presence(inA, inB) {
  if (inA && inB) return "same";
  return inA ? "onlyA" : "onlyB";
}

function tally(rows) {
  const t = { same: 0, onlyA: 0, onlyB: 0, differ: 0, total: rows.length };
  for (const r of rows) t[r.status]++;
  return t;
}

const byLabel = (x, y) => (x.group || "").localeCompare(y.group || "") || x.label.localeCompare(y.label);

export const MUTED_GROUP = "Removed by muting";
export const MUTED_LEGACY = "Removed by muting (not confirmed, older saved file)";
export const PART_SETS = "Permission sets in each group";
export const PART_SETS_HELP = "The permission sets each group is built from. A user in the group has everything these allow, minus what the muting permission set removes.";
const MUTING_SET_GROUP = "Muting permission set";
export const PART_MUTED = "Removed by muting";

const KIND_WORDS = { user: "System permission", custom: "Custom permission", object: "Object", field: "Field", tab: "Tab", setup: "App or other access" };
const KIND_ORDER = Object.values(KIND_WORDS);
const MUTED_AREA = { user: "userPermissions", custom: "customPermissions", object: "objectPermissions", field: "fieldPermissions", tab: "tabs", setup: "setupAccess" };

function compareComponents(a, b, labels, fieldLabels) {
  const map = (s) => Object.fromEntries((s.components || []).map((c) => [c.name, c]));
  const ma = map(a);
  const mb = map(b);
  const sets = keysOf(ma, mb).map((k) => {
    const ca = ma[k] || null;
    const cb = mb[k] || null;
    const c = ca || cb;
    const sub = (x) => (x && x.licence ? `needs ${x.licence} license` : "");
    return {
      key: k,
      label: clean(c.label) || humanize(k),
      group: c.isMuting ? MUTING_SET_GROUP : "Permission set",
      part: "sets",
      status: presence(!!ca, !!cb),
      a: ca ? "In this group" : null,
      b: cb ? "In this group" : null,
      aSub: sub(ca),
      bSub: sub(cb),
    };
  });
  // What each muting permission set takes away, matched by permission (not by muting set name).
  const mutedA = mutedItems(a, labels, fieldLabels);
  const mutedB = mutedItems(b, labels, fieldLabels);
  const muted = keysOf(mutedA.items, mutedB.items).map((k) => {
    const x = mutedA.items[k];
    const y = mutedB.items[k];
    const m = x || y;
    let status = presence(!!x, !!y);
    if (x && y && x.what !== y.what) status = "differ"; // same item, different things removed
    return {
      key: m.key,
      sKey: m.sKey, // the snapshot's own key: for "Comes from"
      label: m.label,
      group: m.kind,
      kind: m.kind,
      rank: m.rank,
      part: "muted",
      area: m.area,
      rights: m.rights,
      description: m.description || null,
      // Older (v1) snapshots cannot say the item was really given, so only their side says "may not have been given".
      legacy: (!!x && mutedA.legacy) || (!!y && mutedB.legacy),
      status,
      a: x ? x.what : null,
      b: y ? y.what : null,
    };
  });
  // The specific setup kinds (Apex class, App, ...) all rank as "App or other access", then by their own word, then by name.
  const kindRank = (r) => KIND_ORDER.indexOf(r.rank);
  muted.sort((p, q) => kindRank(p) - kindRank(q) || p.kind.localeCompare(q.kind) || p.label.localeCompare(q.label));
  return [...sets.sort(byLabel), ...muted];
}

/**
 * Items of a snapshot's muting permission set, as { items, legacy }.
 * With `muting.effective` (snapshot v2) only what muting really removes is listed.
 * Without it (v1) every muted item is listed and `legacy` is true.
 */
function mutedItems(s, labels, fieldLabels) {
  const m = s.muting;
  const items = {};
  if (!m) return { items, legacy: false };
  const e = m.effective;
  const names = (flags) => flagsOn(flags).map((f) => FLAG_LABELS[f] || f);
  // `area` and `rights` say where to look up which permission set gives the item ("Comes from").
  // `k` is the key the snapshot uses ("Type|Name" for setup items and custom permissions); `api` is the real API name that is shown and exported.
  const add = (kind, k, label, list, area, rights = [], description = null, api = k, typeLabel = null) => {
    // A muted app, Apex class or page says what it is ("Apex class"); a saved file without the type label says "App or other access".
    const word = kind === "setup" && typeLabel ? clean(typeLabel) || KIND_WORDS.setup : KIND_WORDS[kind];
    items[`muted|${kind}|${k}`] = { key: api, sKey: k, label, kind: word, rank: KIND_WORDS[kind], what: list.length ? `${list.join(", ")} removed` : "Removed", area, rights, description };
  };
  const src = e || m;
  for (const [k, label] of Object.entries(src.userPermissions || {})) add("user", k, clean(label), [], "userPermissions");
  for (const [k, flags] of Object.entries(src.objectPermissions || {})) {
    if (flagsOn(flags).length) add("object", k, objectName(labels, k), names(flags), "objectPermissions", flagsOn(flags));
  }
  for (const [k, flags] of Object.entries(src.fieldPermissions || {})) {
    const on = names(flags);
    if (on.length) add("field", k, fieldName(labels, fieldLabels, k), on, "fieldPermissions", flagsOn(flags));
  }
  for (const [k, vis] of Object.entries(src.tabSettings || {})) {
    add("tab", k, objectName(labels, k.replace(/^standard-/, "")), [], "tabs", [vis]);
  }
  for (const [k, entry] of Object.entries(e?.setupAccess || {})) {
    const custom = entry.type === "CustomPermission";
    add(custom ? "custom" : "setup", k, setupLabel(entry), [], custom ? "customPermissions" : "setupAccess", [], clean(entry.description) || null, entry.name || k, entry.typeLabel);
  }
  return { items, legacy: !e };
}

function fieldName(labels, fieldLabels, key) {
  const dot = key.indexOf(".");
  if (dot < 0) return humanize(key);
  return `${objectName(labels, key.slice(0, dot))} › ${fieldLabel(fieldLabels, key)}`;
}

function compareUserPermissions(a, b) {
  const ua = a.userPermissions || {};
  const ub = b.userPermissions || {};
  return keysOf(ua, ub).map((k) => ({
    key: k,
    label: clean(ua[k] || ub[k]) || HIGH_RISK[k] || humanize(k.replace(/^Permissions/, "")),
    highRisk: k in HIGH_RISK,
    status: presence(k in ua, k in ub),
    a: k in ua,
    b: k in ub,
  })).sort((x, y) => y.highRisk - x.highRisk || x.label.localeCompare(y.label));
}

function compareObjects(a, b, labels) {
  const oa = a.objectPermissions || {};
  const ob = b.objectPermissions || {};
  const rows = [];
  for (const k of keysOf(oa, ob)) {
    if (!flagsOn(oa[k]).length && !flagsOn(ob[k]).length) continue; // all-false rows on both sides
    const { status, aExtra, bExtra } = compareFlags(oa[k], ob[k]);
    rows.push({ key: k, label: objectName(labels, k), status, a: flagsOn(oa[k]), b: flagsOn(ob[k]), aExtra, bExtra });
  }
  return rows.sort(byLabel);
}

function fieldAccess(f) {
  if (!f) return "No access";
  if (f.Edit) return "Edit";
  if (f.Read) return "Read";
  return "No access";
}

function compareFields(a, b, labels, fieldLabels) {
  const fa = a.fieldPermissions || {};
  const fb = b.fieldPermissions || {};
  const rows = [];
  for (const k of keysOf(fa, fb)) {
    if (!flagsOn(fa[k]).length && !flagsOn(fb[k]).length) continue;
    const { status, aExtra, bExtra } = compareFlags(fa[k], fb[k]);
    const dot = k.indexOf(".");
    const obj = dot > 0 ? k.slice(0, dot) : "";
    rows.push({
      key: k,
      label: fieldLabel(fieldLabels, k),
      group: objectName(labels, obj),
      status,
      a: fieldAccess(fa[k]),
      b: fieldAccess(fb[k]),
      aExtra,
      bExtra,
      more: status === "differ" ? moreSide(fa[k], fb[k]) : null,
    });
  }
  return rows.sort(byLabel);
}

const ACCESS_RANK = { "No access": 0, Read: 1, Edit: 2 };
/** Which side has more access to a field: "a", "b", or null when equal. */
function moreSide(fa, fb) {
  const d = ACCESS_RANK[fieldAccess(fa)] - ACCESS_RANK[fieldAccess(fb)];
  return d > 0 ? "a" : d < 0 ? "b" : null;
}

/** Label of a setup item: its own label, a plain note when only the Id is known, or words from its name. */
function setupLabel(e) {
  if (e.byId || looksLikeId(e.name)) return `Name not available (Id ${e.name})`;
  return clean(e.label) || humanize(e.name);
}


// ---------- setup items that could not be named (kept by Id, which differs between orgs) ----------

/** "different": both orgs known and not the same. "same": both known and equal. "unknown": an old file or demo with no org Id. */
export function orgRelation(a, b) {
  const x = a?.org?.id;
  const y = b?.org?.id;
  if (!x || !y) return "unknown";
  return String(x).slice(0, 15) === String(y).slice(0, 15) ? "same" : "different";
}

/** A name read that failed at read time (older files kept this in `warnings` with the same text for "not listed" and "refused"). */
const OLD_UNNAMED_WARNING = /could not be named in this org, so (?:it is|they are) listed by Id, which differs between orgs\.(?: \((.*)\))?$/;
const NOT_READ_BY_DESIGN = "this tool does not read names for this kind of item";

/**
 * Warnings of a group that stay warnings. An older file's "could not be named ... listed by Id" is only one when its own reason
 * is an error; "listed by Id" alone is now said by the comparison's own note (below), not as "may be incomplete".
 */
export function realWarnings(s) {
  return (s.warnings || []).filter((x) => {
    if (/^Not up to date/.test(x)) return false;
    const m = OLD_UNNAMED_WARNING.exec(x);
    return !m || (m[1] && m[1] !== NOT_READ_BY_DESIGN);
  });
}

const lowerKind = (t) => (/^(Apex|Visualforce)\b/.test(t) ? t : t.charAt(0).toLowerCase() + t.slice(1));
const nounOf = (typeLabel, n) => `${lowerKind(typeLabel)}${n === 1 ? "" : "s"}`;

/** How many setup items of this group are kept by Id, per kind: { "<type label>": n } (the access it gives and what muting removes). */
export function unnamedCounts(s) {
  const out = {};
  const add = (entries) => {
    for (const e of Object.values(entries || {})) if (e && e.byId) out[e.typeLabel || humanize(e.type || "")] = (out[e.typeLabel || humanize(e.type || "")] || 0) + 1;
  };
  add(s.setupAccess);
  add(s.muting?.effective?.setupAccess);
  return out;
}

/** A copy of the group without the items that were kept by Id (what a comparison across orgs uses). */
function withoutUnnamed(s) {
  const keep = (entries) => Object.fromEntries(Object.entries(entries || {}).filter(([, e]) => !(e && e.byId)));
  const out = { ...s, setupAccess: keep(s.setupAccess) };
  if (s.muting?.effective?.setupAccess) out.muting = { ...s.muting, effective: { ...s.muting.effective, setupAccess: keep(s.muting.effective.setupAccess) } };
  return out;
}

/**
 * The notes about items that could not be named, as [{ level: "info", text }]. Across orgs they are not compared (their Ids differ
 * between orgs); in one org (or when the org is not recorded) they are compared by Id. `sides` is [[group, name], ...].
 */
export function unnamedNotes(relation, sides) {
  const counts = sides.map(([s]) => unnamedCounts(s));
  const kinds = [...new Set(counts.flatMap((c) => Object.keys(c)))].sort();
  const out = [];
  for (const k of kinds) {
    const parts = sides.map(([, name], i) => ({ name, n: counts[i][k] || 0 })).filter((p) => p.n);
    const total = parts.reduce((t, p) => t + p.n, 0);
    const first = parts[0].n;
    const list = parts.length === 1
      ? `${first} ${nounOf(k, first)} in ${parts[0].name}`
      : `${first} ${nounOf(k, first)} in ${parts[0].name} and ${parts[1].n} in ${parts[1].name}`;
    if (sides.length === 1) {
      out.push({ level: "info", text: `${first} ${nounOf(k, first)} could not be named, so ${first === 1 ? "it is" : "they are"} shown by Id.` });
    } else if (relation === "different") {
      out.push({ level: "info", text: `${list} could not be named, so ${total === 1 ? "it was" : "they were"} not compared.` });
    } else if (relation === "same") {
      out.push({ level: "info", text: `${list} could not be named, so ${total === 1 ? "it is" : "they are"} compared by Id (the same org gives the same Ids).` });
    } else {
      out.push({ level: "info", text: `${list} could not be named, so ${total === 1 ? "it is" : "they are"} compared by Id. If the two come from different orgs, these can show as differences that are not real.` });
    }
  }
  return out;
}

export const SUB_MUTED = "Removed by muting";
/**
 * True when a group gives nothing at all although it has permission sets: the one case that deserves the
 * "No permissions were found" warning. Counts every kind a group gives: system permissions, objects, fields, tabs and
 * setup access (apps, Apex classes, pages, custom permissions), named or not (`setupRecs` are the raw records).
 */
export function givesNothing({ userPermissions, objPerms, fldPerms, tabs, setup, setupRecs, components } = {}) {
  const has = (o) => (Array.isArray(o) ? o.length : Object.keys(o || {}).length) > 0;
  if (!(components && components.length)) return false;
  return ![userPermissions, objPerms, fldPerms, tabs, setup, setupRecs].some(has);
}

const isCustomPermission = (e) => e && e.type === "CustomPermission";

/** One row per setup item. Custom permissions have their own list (`wantCustom`); everything else stays in "Apps and other access". */
function compareSetup(a, b, wantCustom = false) {
  const sa = a.setupAccess || {};
  const sb = b.setupAccess || {};
  const mutedA = a.muting?.effective?.setupAccess || {};
  const mutedB = b.muting?.effective?.setupAccess || {};
  return keysOf(sa, sb).filter((k) => isCustomPermission(sa[k] || sb[k]) === wantCustom).map((k) => {
    const e = sa[k] || sb[k];
    const row = {
      key: e.name,
      sKey: k,
      label: setupLabel(e),
      group: wantCustom ? "" : e.typeLabel || e.type,
      status: presence(k in sa, k in sb),
      a: k in sa,
      b: k in sb,
    };
    // A group that does not have it only because muting removed it says so (never a guess: the muting read must list the item).
    if (!(k in sa) && k in mutedA) row.aSub = SUB_MUTED;
    if (!(k in sb) && k in mutedB) row.bSub = SUB_MUTED;
    if (wantCustom) {
      // The org's own description of the custom permission, from the first group that has one (optional in saved files).
      const d = clean(sa[k]?.description) || clean(sb[k]?.description);
      if (d) row.description = d;
    }
    return row;
  }).sort(byLabel);
}

function compareTabs(a, b, labels) {
  const ta = a.tabSettings || {};
  const tb = b.tabSettings || {};
  return keysOf(ta, tb).map((k) => {
    const va = ta[k] || null;
    const vb = tb[k] || null;
    let status = "same";
    if (va && !vb) status = "onlyA";
    else if (vb && !va) status = "onlyB";
    else if (va !== vb) status = "differ";
    return {
      key: k,
      label: objectName(labels, k.replace(/^standard-/, "")),
      status,
      a: va ? TAB_LABELS[va] || va : null,
      b: vb ? TAB_LABELS[vb] || vb : null,
      rawA: va,
      rawB: vb,
    };
  }).sort(byLabel);
}

export const NOT_RECORDED_STATUS = "Not recorded in the saved file";

/**
 * Plain words for a group's Status. "Updated" is fine; anything else means Salesforce is still
 * recalculating the group, so what the page shows may be out of date.
 */
export function groupStatus(status, { saved = false } = {}) {
  if (status === "Updated") return "Up to date";
  // A saved file with no status says nothing about it: do not claim the group is being recalculated.
  if (saved && !(typeof status === "string" && status.trim())) return NOT_RECORDED_STATUS;
  return `Not up to date (${status || "unknown"}). In Setup, open this group and wait for its status to say Updated.`;
}

const TAB_PHRASES = { [TAB_LABELS.DefaultOn]: "shown by default", [TAB_LABELS.DefaultOff]: "available but hidden by default", [TAB_LABELS.Hidden]: "hidden" };

/**
 * For a tab set differently in the two groups: "Different: shown by default in A, hidden in B".
 * A tab hidden in one group and not set in the other says so ("hidden in A, no setting in B"): it looks the same to users.
 * Otherwise null.
 */
export function tabDiffText(r, nameA = "A", nameB = "B") {
  if (r.status === "onlyA" && r.a === TAB_LABELS.Hidden && r.b == null) return `Different: hidden in ${nameA}, no setting in ${nameB}`;
  if (r.status === "onlyB" && r.b === TAB_LABELS.Hidden && r.a == null) return `Different: no setting in ${nameA}, hidden in ${nameB}`;
  if (r.status !== "differ" || !(r.a in TAB_PHRASES) || !(r.b in TAB_PHRASES)) return null;
  return `Different: ${TAB_PHRASES[r.a]} in ${nameA}, ${TAB_PHRASES[r.b]} in ${nameB}`;
}

function orgLabel(o) {
  if (!o) return "Unknown org";
  return `${o.name || o.id}${o.isSandbox ? " (sandbox)" : ""}`;
}

function overview(a, b, sections, kind = "group") {
  const rows = [];
  // `na` / `nb` are the plain numbers behind a count row, so the Summary can say who has more.
  const add = (label, va, vb, num = null) =>
    rows.push({ key: label, label, a: va ?? "", b: vb ?? "", status: String(va ?? "") === String(vb ?? "") ? "same" : "differ", ...(num ? { na: num[0], nb: num[1] } : {}) });
  const has = (list, side) => list.filter((r) => (side === "a" ? r.status !== "onlyB" : r.status !== "onlyA")).length;
  const assigned = (s) => (s.assignments ? `${s.assignments.active ?? "?"} active (${s.assignments.total ?? "?"} in total)` : "");
  add("Org", orgLabel(a.org), orgLabel(b.org));
  add("Name", a.psg.label, b.psg.label);
  add("API name", a.psg.developerName, b.psg.developerName);
  add("Description", a.psg.description, b.psg.description);
  if (isGroupKind(kind)) add("Status", groupStatus(a.psg.status, { saved: true }), groupStatus(b.psg.status, { saved: true }));
  else if (kind === "profile") {
    add("User license", a.psg.userLicense || "Not recorded", b.psg.userLicense || "Not recorded");
    add("User type", a.psg.userType || "Not recorded", b.psg.userType || "Not recorded");
  } else add("License", a.psg.license || "None", b.psg.license || "None");
  const nActive = (s) => (typeof s.assignments?.active === "number" ? s.assignments.active : null);
  add("Users assigned", assigned(a), assigned(b), [nActive(a), nActive(b)]);
  const nSets = (s) => (s.components || []).filter((c) => !c.isMuting).length;
  if (isGroupKind(kind)) {
    add("Permission sets in the group", nSets(a), nSets(b), [nSets(a), nSets(b)]);
    add("Muting permission set", a.muting?.label || a.muting?.name || "None", b.muting?.label || b.muting?.name || "None");
  }
  add("System permissions turned on", has(sections.userPermissions, "a"), has(sections.userPermissions, "b"), [has(sections.userPermissions, "a"), has(sections.userPermissions, "b")]);
  add("Custom permissions turned on", has(sections.customPermissions, "a"), has(sections.customPermissions, "b"), [has(sections.customPermissions, "a"), has(sections.customPermissions, "b")]);
  add("Objects with access", has(sections.objectPermissions, "a"), has(sections.objectPermissions, "b"), [has(sections.objectPermissions, "a"), has(sections.objectPermissions, "b")]);
  add("Fields with access", has(sections.fieldPermissions, "a"), has(sections.fieldPermissions, "b"), [has(sections.fieldPermissions, "a"), has(sections.fieldPermissions, "b")]);
  add("Apps and other access items", has(sections.setupAccess, "a"), has(sections.setupAccess, "b"), [has(sections.setupAccess, "a"), has(sections.setupAccess, "b")]);
  add("Tabs with a setting", has(sections.tabs, "a"), has(sections.tabs, "b"), [has(sections.tabs, "a"), has(sections.tabs, "b")]);
  return rows;
}

const plural = (n, one, many = one + "s") => `${n} ${n === 1 ? one : many}`;

// ---------- who has extra: the one definition ----------

// The areas that count in the verdict sentence, in the order the page shows them. What's inside comes last and is not counted.
export const COUNTED_AREAS = ["userPermissions", "customPermissions", "objectPermissions", "fieldPermissions", "setupAccess", "tabs"];
export const AREA_ORDER = [...COUNTED_AREAS, "components"];
/** The areas a kind has: What's inside (the permission sets in a group, and muting) belongs to groups only. */
export const areasOf = (kind) => (isGroupKind(kind) ? AREA_ORDER : COUNTED_AREAS);
export const AREA_TITLES = { ...SECTION_TITLES, components: "What's inside (permission sets and muting)" };

const hasTab = (v) => !!v && v !== TAB_LABELS.Hidden;
// What users see of a tab: Shown, then Available. Hidden and no setting both see nothing.
const TAB_SEEN = { [TAB_LABELS.DefaultOn]: 2, [TAB_LABELS.DefaultOff]: 1 };

/**
 * Which group has extra in one row of a section, as { a, b } (both can be true, both can be false).
 * This is the only place that decides it: the verdict, the "What each group has extra" panel, the
 * list filters and the tab numbers all use it, so they cannot disagree.
 *  - permissions, apps and other access, What's inside: the group that has it alone (presence only);
 *  - objects: whoever has rights the other lacks;
 *  - fields: the side with more access (Edit over Read);
 *  - tabs: the side that shows the tab more (Shown over Available); Hidden and no setting are equal.
 * A row that is the same on both sides, or differs without either side having more, gives { a: false, b: false }.
 */
export function extraOf(section, r) {
  if (!r || r.status === "same") return { a: false, b: false };
  switch (section) {
    case "objectPermissions":
      return { a: r.status === "onlyA" || !!r.aExtra?.length, b: r.status === "onlyB" || !!r.bExtra?.length };
    case "fieldPermissions": {
      const side = r.status === "onlyA" ? "a" : r.status === "onlyB" ? "b" : r.more;
      return { a: side === "a", b: side === "b" };
    }
    case "tabs": {
      const d = (TAB_SEEN[r.a] || 0) - (TAB_SEEN[r.b] || 0);
      return { a: d > 0, b: d < 0 };
    }
    case "userPermissions":
    case "customPermissions":
    case "setupAccess":
    case "components":
      return { a: r.status === "onlyA", b: r.status === "onlyB" };
    default:
      return { a: false, b: false };
  }
}

/**
 * How many things each group has that the other does not, as { a, b }: rows in permissions, objects,
 * fields, apps/pages/code and tabs where `extraOf` says that side has extra. A row can count for both sides.
 */
export function givesCounts(sections) {
  const t = { a: 0, b: 0 };
  for (const k of COUNTED_AREAS) {
    for (const r of sections[k]) {
      const x = extraOf(k, r);
      if (x.a) t.a++;
      if (x.b) t.b++;
    }
  }
  return t;
}

/** Rows in the five counted areas that differ without either group having extra (the verdict's "set up differently"). */
function setUpDifferently(sections) {
  let n = 0;
  for (const k of COUNTED_AREAS) {
    for (const r of sections[k]) {
      if (r.status === "same") continue;
      const x = extraOf(k, r);
      if (!x.a && !x.b) n++;
    }
  }
  return n;
}

const isPowerRight = (f) => f === "ViewAllRecords" || f === "ModifyAllRecords";

/** The rights (or access) a side has extra in a row, as words in brackets for the panel. */
function extraWords(section, r, side) {
  if (section === "objectPermissions") {
    const extra = (side === "a" ? r.aExtra : r.bExtra) || [];
    return (extra.length ? extra : r[side] || []).map((f) => FLAG_LABELS[f] || f).join(", ");
  }
  if (section === "fieldPermissions") return String(r[side] || "");
  if (section === "tabs") return TAB_PHRASES[r[side]] || String(r[side] || "");
  if (section === "setupAccess") return String(r.group || "");
  if (section === "components") {
    if (r.part === "muted") return /^Removed/.test(r[side]) ? "" : String(r[side] || ""); // "Delete, Edit removed"; the cell already says "removed"
    return r.group === MUTING_SET_GROUP ? "muting permission set" : "permission set";
  }
  return "";
}

function extraItem(section, r, side) {
  const words = extraWords(section, r, side);
  const label = section === "fieldPermissions" ? `${r.group || ""} › ${r.label}` : r.label;
  const list = (side === "a" ? r.aExtra : r.bExtra) || [];
  const powerful = section === "userPermissions" ? !!r.highRisk : section === "objectPermissions" && list.some(isPowerRight);
  return { key: r.key, text: words ? `${label} (${words})` : label, label, powerful };
}

/** Totals for the quiet "5 vs 6": how many items each group has in an area (not only the extra ones). `part` is "sets" or "muted" on What's inside. */
function totalsOf(key, rows, part = "") {
  const has = {
    userPermissions: (v) => !!v,
    customPermissions: (v) => !!v,
    setupAccess: (v) => !!v,
    objectPermissions: (v) => Array.isArray(v) && v.length > 0,
    fieldPermissions: (v) => v === "Read" || v === "Edit",
    tabs: hasTab,
    components: (v) => !!v,
  }[key];
  const list = part === "sets" ? rows.filter((r) => r.group !== MUTING_SET_GROUP) : rows;
  return { a: list.filter((r) => has(r.a)).length, b: list.filter((r) => has(r.b)).length };
}

/** Items shown in a cell: powerful first, then alphabetical. */
const byPower = (x, y) => (y.powerful - x.powerful) || COLLATOR.compare(x.label, y.label);

/** The values of the What's inside "Type" narrowing that mean one whole part of that list. */
export const NARROW_SETS = "@sets";
export const NARROW_MUTED = "@muted";
const NARROW_PART_LABELS = { [NARROW_SETS]: "All permission sets", [NARROW_MUTED]: "All removed by muting" };
const PART_NARROW = { sets: NARROW_SETS, muted: NARROW_MUTED };
const PART_TITLES = { sets: "Permission sets in the group", muted: "Removed by muting" };

/**
 * The "What each group has extra" panel, one entry per row of the table: the five counted areas in `COUNTED_AREAS`,
 * then What's inside as two rows ("Permission sets in the group", and "Removed by muting" only when some group has
 * something removed by muting). Each entry is
 * { key, part, title, counted, differences, same, totals {a, b}, a, b, neither, narrow } where `a` and `b` are
 * { count, items (first `shown`, as { key, text, powerful }), more } and `neither` is how many differences
 * are extra for neither group. `count` equals the rows that `showMode` "a" / "b" (plus `narrow`) lists for that area.
 * Removed by muting is not "extra": those people have less, so its count is how many items only that group's muting removes.
 */
export function areaSummary(result, shown = 4) {
  const entry = (key, part = "") => {
    const all = result.sections[key];
    const rows = part ? all.filter((r) => r.part === part) : all;
    if (part === "muted" && !rows.length) return null;
    const mine = { a: [], b: [] };
    let neither = 0;
    let differences = 0;
    for (const r of rows) {
      if (r.status === "same") continue;
      differences++;
      const x = extraOf(key, r);
      if (x.a) mine.a.push(extraItem(key, r, "a"));
      if (x.b) mine.b.push(extraItem(key, r, "b"));
      if (!x.a && !x.b) neither++;
    }
    const side = (list) => {
      list.sort(byPower);
      return { count: list.length, items: list.slice(0, shown), more: Math.max(0, list.length - shown) };
    };
    return {
      key, part, title: part ? PART_TITLES[part] : AREA_TITLES[key], counted: key !== "components", differences, same: differences === 0,
      totals: totalsOf(key, rows, part), a: side(mine.a), b: side(mine.b), neither, narrow: part ? PART_NARROW[part] : "",
    };
  };
  return areasOf(result.kind).flatMap((key) => (key === "components" ? [entry(key, "sets"), entry(key, "muted")] : [entry(key)])).filter(Boolean);
}

/**
 * What one box of the panel says: { count, headline, empty, label }. `headline` is the number ("12") or, on the
 * removed-by-muting row, "5 removed"; `empty` is the quiet text when the group has none; `label` is the box's accessible name.
 */
export function cellInfo(area, side, name) {
  const c = area[side];
  const muted = area.part === "muted";
  if (!c.count) return { count: 0, headline: "", empty: muted ? "Nothing only here" : "Nothing extra", label: "" };
  const n = c.count.toLocaleString("en-US");
  return {
    count: c.count,
    headline: muted ? `${n} removed` : n,
    empty: "",
    label: muted ? `${area.title}: ${n} only in ${name}. Show them` : `${area.title}: ${name} has ${n} extra. Show them`,
  };
}

// ---------- powerful access only one group has ----------

/** A list of names for a sentence: "A", "A and B", "A, B and C", and "A, B, C and 2 more" past three. */
export function nameList(names, max = 3) {
  const num = (n) => n.toLocaleString("en-US");
  if (names.length <= max) return names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names.join("");
  return `${names.slice(0, max).join(", ")} and ${num(names.length - max)} more`;
}

/** The two filter values the panel's object links use (see `filterRows`): Modify All, or View All without Modify All. */
export const VIEW_ONLY = "ViewAllRecords-only";
const VIEW_ONLY_LABEL = "View All, without Modify All";

/**
 * Powerful access only one group has: { a, b, quiet } where a and b are { name, items, objectCount } and each item is
 * { kind: "objects" | "system", name, does, count?, link? }. An object with Modify All extra is listed only under
 * "Change every record". `link` is { show, narrow } for filterRows on the Objects list, and it holds exactly `count` rows.
 * `quiet` is the one plain line for a group that has none, or for both.
 */
export function powerfulAccess(result) {
  const [A, B] = sideNames(result.a, result.b, result.kind);
  const out = {};
  for (const side of ["a", "b"]) {
    const items = [];
    const extra = (r) => (side === "a" ? r.aExtra : r.bExtra) || [];
    const objs = result.sections.objectPermissions.filter((r) => extraOf("objectPermissions", r)[side]);
    const modify = objs.filter((r) => extra(r).includes("ModifyAllRecords"));
    const view = objs.filter((r) => extra(r).includes("ViewAllRecords") && !(r[side] || []).includes("ModifyAllRecords"));
    const order = (list) => [...list].sort((x, y) => /__/.test(x.key) - /__/.test(y.key) || COLLATOR.compare(x.label, y.label)).map((r) => r.label);
    if (modify.length) {
      items.push({ kind: "objects", name: "Change every record", count: modify.length,
        does: `Modify All on ${nameList(order(modify))}: people can change or delete every record of ${modify.length === 1 ? "this object" : "these objects"}, whatever the sharing rules say.`,
        objects: order(modify), link: { show: side, narrow: "ModifyAllRecords" } });
    }
    if (view.length) {
      items.push({ kind: "objects", name: "See every record", count: view.length,
        does: `View All on ${nameList(order(view))}: people can see every record of ${view.length === 1 ? "this object" : "these objects"}, whatever the sharing rules say.`,
        objects: order(view), link: { show: side, narrow: VIEW_ONLY } });
    }
    for (const r of result.sections.userPermissions) {
      if (!r.highRisk || !extraOf("userPermissions", r)[side]) continue;
      items.push({ kind: "system", name: r.label, key: r.key, does: HIGH_RISK_DOES[r.key] || "" });
    }
    out[side] = { name: side === "a" ? A : B, items };
  }
  const none = { a: !out.a.items.length, b: !out.b.items.length };
  out.quiet = none.a && none.b ? `Neither ${kindWords(result.kind).one} has powerful access the other lacks.`
    : none.a ? `${A} has no powerful access that ${B} lacks.`
      : none.b ? `${B} has no powerful access that ${A} lacks.` : "";
  return out;
}

// ---------- sorting ----------

const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** The text a column shows for a row, for sorting. "" means empty (shown as a dash). */
export function sortText(r, col, nameA = "A", nameB = "B") {
  const flags = (v) => v.map((f) => FLAG_LABELS[f] || f).join(", ");
  const val = (v) => (v === null || v === undefined || v === false || (Array.isArray(v) && !v.length) ? "" : v === true ? "Yes" : Array.isArray(v) ? flags(v) : String(v));
  switch (col) {
    case "item": return String(r.label ?? "");
    case "type": return String((r.kind ?? r.group) || "");
    case "a": return val(r.a);
    case "b": return val(r.b);
    case "diff": {
      if (r.status === "same") return "Same";
      if (Array.isArray(r.a) && (r.aExtra?.length || r.bExtra?.length)) {
        return [r.aExtra?.length ? `Only ${nameA}: ${flags(r.aExtra)}` : "", r.bExtra?.length ? `Only ${nameB}: ${flags(r.bExtra)}` : ""].filter(Boolean).join(" ");
      }
      if (r.status === "differ" && r.more) return `Different: ${r.more === "a" ? nameA : nameB} has more`;
      const tabText = tabDiffText(r, nameA, nameB);
      if (tabText) return tabText;
      return statusText(r.status, nameA, nameB);
    }
    case "from": return String(r.fromText ?? r.aFrom?.text ?? "");
    case "lic": return String(r.sub ?? "");
    default: return "";
  }
}

const FIELD_RANK = { "No access": 0, Read: 1, Edit: 2 };
const TAB_RANK = { [TAB_LABELS.Hidden]: 0, [TAB_LABELS.DefaultOff]: 1, [TAB_LABELS.DefaultOn]: 2 };

/**
 * How a group column (a or b) of these rows should sort: "tick" (yes/no), "object" (rights held),
 * "field" (No access, Read, Edit), "tab" (Hidden, Available, Shown), or null for plain text
 * (What's inside rows, and anything else).
 */
function accessKind(rows, col) {
  if (col !== "a" && col !== "b") return null;
  if (rows.some((r) => r.part)) return null;
  const vals = rows.flatMap((r) => [r.a, r.b]).filter((v) => v !== null && v !== undefined);
  if (!vals.length) return null;
  if (vals.every((v) => typeof v === "boolean")) return "tick";
  if (vals.every((v) => Array.isArray(v))) return "object";
  if (vals.every((v) => v in FIELD_RANK)) return "field";
  if (vals.every((v) => v in TAB_RANK)) return "tab";
  return null;
}

/** Amount of access in one cell: higher means more. Used for tick, object, field and tab columns. */
function accessRank(kind, v) {
  if (kind === "tick") return v === true ? 1 : 0;
  if (kind === "field") return FIELD_RANK[v] ?? 0;
  if (kind === "tab") return TAB_RANK[v] ?? 0;
  // Object rights: how many are held, then the strongest one. [count, strongest].
  const list = Array.isArray(v) ? v : [];
  const strongest = list.reduce((m, f) => Math.max(m, OBJECT_FLAGS.indexOf(f) + 1), 0);
  return list.length * 100 + strongest;
}

/**
 * Sort rows by a column, `dir` "asc" (A to Z) or "desc". Case does not matter and numbers sort by
 * value (Item 2 before Item 10). Empty values always come last. Returns a new array; ties keep their order.
 * Group columns showing access (yes/no, object rights, field access, tab setting) sort by amount of
 * access instead: "asc" puts a tick first, otherwise the least access first, and "desc" the reverse;
 * no access is a value there, not empty. Rows with the same amount are ordered by item name A to Z.
 */
export function sortRows(rows, col, dir = "asc", nameA = "A", nameB = "B") {
  if (!col) return rows;
  const sign = dir === "desc" ? -1 : 1;
  const kind = accessKind(rows, col);
  if (kind) {
    // A tick is the "most" access but A to Z shows it first, so the tick column runs the other way.
    const flip = kind === "tick" ? -1 : 1;
    const keyed = rows.map((r, i) => ({ r, i, n: accessRank(kind, r[col]), t: String(r.label ?? "") }));
    keyed.sort((x, y) => sign * flip * (x.n - y.n) || COLLATOR.compare(x.t, y.t) || x.i - y.i);
    return keyed.map((k) => k.r);
  }
  const keyed = rows.map((r, i) => ({ r, i, t: sortText(r, col, nameA, nameB) }));
  keyed.sort((x, y) => {
    if (!x.t !== !y.t) return x.t ? -1 : 1;
    return sign * COLLATOR.compare(x.t, y.t) || x.i - y.i;
  });
  return keyed.map((k) => k.r);
}

/** Like sortRows for rows grouped by `group` (Fields by object): sort inside each group; the item column also orders the groups. */
export function sortGrouped(rows, col, dir = "asc", nameA = "A", nameB = "B") {
  if (!col) return rows;
  const groups = new Map();
  for (const r of rows) {
    const g = r.group || "Other";
    if (!groups.has(g)) groups.set(g, []);
    groups.get(g).push(r);
  }
  let names = [...groups.keys()];
  if (col === "item") {
    const sign = dir === "desc" ? -1 : 1;
    names = names.map((n, i) => ({ n, i })).sort((x, y) => sign * COLLATOR.compare(x.n, y.n) || x.i - y.i).map((x) => x.n);
  }
  return names.flatMap((n) => sortRows(groups.get(n), col, dir, nameA, nameB));
}

/** Sort one section's rows as its list does: What's inside keeps its two parts, Fields keep their objects. */
export function sortSection(rows, section, sort, nameA = "A", nameB = "B") {
  if (!sort || !sort.col || section === "overview") return rows;
  const { col, dir } = sort;
  if (section === "components") {
    return [...sortRows(rows.filter((r) => r.part !== "muted"), col, dir, nameA, nameB), ...sortRows(rows.filter((r) => r.part === "muted"), col, dir, nameA, nameB)];
  }
  return section === "fieldPermissions" ? sortGrouped(rows, col, dir, nameA, nameB) : sortRows(rows, col, dir, nameA, nameB);
}

/**
 * The Salesforce API version a saved group was read with, as a number, or null when it is not recorded
 * (a file saved by an earlier copy, or a hand-edited value that is not a version such as "68.0" or "68").
 */
export function versionNumber(s) {
  const v = s && typeof s === "object" ? s.apiVersion : null;
  if (typeof v !== "string") return null;
  const m = /^\s*(\d{1,3})(?:\.(\d{1,2}))?\s*$/.exec(v);
  return m ? Number(`${m[1]}.${m[2] || "0"}`) : null;
}

/**
 * The two names of the sides. When both have the same label they are told apart: "Label (org name)" when the orgs differ and are
 * known, else "Label (first profile)" / "Label (second profile)" (the kind's word). One rule for the verdict, the report, the CSV and the page.
 */
export function tellApart(a, b, A, B, kind = "group") {
  if (A !== B) return [A, B];
  const diffOrgs = !!(a.org?.id && b.org?.id && a.org.id !== b.org.id);
  if (diffOrgs && orgLabel(a.org) !== orgLabel(b.org)) return [`${A} (${orgLabel(a.org)})`, `${B} (${orgLabel(b.org)})`];
  const W = kindWords(kind);
  return [`${A} (first ${W.one})`, `${B} (second ${W.one})`];
}

/** The name of each side as the page, the report and the files say it: the label, told apart when both are the same. */
export function sideNames(a, b, kind = kindOf(a)) {
  return tellApart(a, b, a.psg.label || a.psg.developerName, b.psg.label || b.psg.developerName, kind);
}

/**
 * A plain-words note when the two groups were not read with the same API version, or null.
 * When both groups have the same label the sides are told apart by org name, else "first" / "second".
 */
function versionNote(a, b, A, B, kind = "group") {
  const va = versionNumber(a);
  const vb = versionNumber(b);
  const words = (n) => n.toFixed(1);
  const diffOrgs = !!(a.org?.id && b.org?.id && a.org.id !== b.org.id);
  [A, B] = tellApart(a, b, A, B, kind);
  const W = kindWords(kind);
  if (va !== null && vb !== null) {
    if (va === vb) return null;
    const [older, newer, vo, vn] = va < vb ? [A, B, va, vb] : [B, A, vb, va];
    const fix = diffOrgs
      ? `If the org of ${older} now offers a newer version, read ${older} again (and save its file again if you use a file). If that org is on an older Salesforce release, the note stays until both orgs are on the same release.`
      : `To fix this, read ${older} again from its org (and save its file again if you use a file), then compare.`;
    return `${older} was read with Salesforce API version ${words(vo)} and ${newer} with ${words(vn)}. Permissions that exist only in the newer version can look like a difference when they are not (they show as only in ${newer}). ${fix}`;
  }
  if (va === null && vb === null) {
    return `Both files were saved by an earlier copy of this tool, which did not see the newest Salesforce permissions, so some differences may be missing. To fix this, read both ${W.ones} again from their orgs and save their files again, then compare.`;
  }
  const [old, other] = va === null ? [A, B] : [B, A];
  return `The file for ${old} was saved by an earlier copy of this tool, which did not see the newest Salesforce permissions. Permissions that exist only in newer versions can look like a difference when they are not (they show as only in ${other}). To fix this, read ${old} again from its org and save its file again, then compare.`;
}

/** Plain-language findings. kind: verdict | risk | area | note. */
function highlights(a, b, sections, kind = "group") {
  const out = [];
  const W = kindWords(kind);
  const [A, B] = sideNames(a, b, kind);
  const push = (kind, level, text) => out.push({ kind, level, text });

  const gives = givesCounts(sections);
  const num = (n) => n.toLocaleString("en-US");
  const things = (n) => `${num(n)} ${n === 1 ? "thing" : "things"}`;
  if (!gives.a && !gives.b) {
    // Nothing extra on either side, but rows can still be set up differently (a tab Hidden against no setting, muting that differs).
    const n = setUpDifferently(sections);
    const inside = sections.components.some((r) => r.status !== "same");
    if (n) push("verdict", "info", `Both ${W.ones} give the same access, but ${things(n)} ${n === 1 ? "is" : "are"} set up differently.`);
    else if (inside) push("verdict", "info", "Both groups give the same access, but they are built from different permission sets or muting.");
    else push("verdict", "good", `Both ${W.ones} have exactly the same access.`);
  }
  else if (gives.a && !gives.b) push("verdict", "info", `${A} has everything ${B} has, and ${num(gives.a)} more.`);
  else if (gives.b && !gives.a) push("verdict", "info", `${B} has everything ${A} has, and ${num(gives.b)} more.`);
  else push("verdict", "info", `${A} has ${things(gives.a)} ${B} doesn't. ${B} has ${things(gives.b)} ${A} doesn't.`);
  // Second, muted line under the verdict: what the numbers count (they do not match one card).
  out.at(-1).detail = `Counts system permissions, custom permissions, objects, fields, apps and other access, and tabs${isGroupKind(kind) ? " (not permission sets)" : ""}. If both ${W.ones} have an item but one has more, such as Edit instead of Read, it counts for that ${W.one}. A tab shown differently counts for the ${W.one} that shows it more.`;

  // System permissions first, one line each.
  for (const r of sections.userPermissions.filter((x) => x.highRisk && x.status !== "same")) {
    const side = r.status === "onlyA" ? "a" : "b";
    out.push({ kind: "risk", area: "general", level: "risk", side, text: `Only ${side === "a" ? A : B} has ${r.label}.`, short: r.label });
  }
  // Objects: at most one line per side, only for View All / Modify All.
  for (const [side, who, other] of [["a", A, B], ["b", B, A]]) {
    const hits = sections.objectPermissions.filter((r) => (side === "a" ? r.aExtra : r.bExtra).some((f) => f === "ViewAllRecords" || f === "ModifyAllRecords"));
    if (!hits.length) continue;
    // Standard objects make the clearest examples; then alphabetical.
    const ex = [...hits].sort((x, y) => /__/.test(x.key) - /__/.test(y.key) || x.label.localeCompare(y.label)).slice(0, 3).map((r) => r.label);
    const list = hits.length > ex.length ? `${ex.join(", ")} and ${num(hits.length - ex.length)} more` : ex.join(", ");
    const what = `every record on ${num(hits.length)} ${hits.length === 1 ? "object" : "objects"} (${list})`;
    out.push({ kind: "risk", area: "objects", level: "risk", side, text: `${who} can view or change ${what}, where ${other} has less. See Objects.`, short: `More access to ${what} than ${other}. See Objects.` });
  }

  const n = (k, st) => sections[k].filter((r) => r.status === st).length;
  const summary = [
    ["userPermissions", "system permission"],
    ["customPermissions", "custom permission"],
    ["objectPermissions", "object"],
    ["fieldPermissions", "field"],
    ["setupAccess", "app or other access item", "apps or other access items"],
  ];
  for (const [k, one, many] of summary) {
    const bits = [];
    if (n(k, "onlyA")) bits.push(`${plural(n(k, "onlyA"), one, many)} only in ${A}`);
    if (n(k, "onlyB")) bits.push(`${plural(n(k, "onlyB"), one, many)} only in ${B}`);
    if (n(k, "differ")) bits.push(`${plural(n(k, "differ"), one, many)} with different access`);
    if (bits.length) push("area", "info", bits.join("; ") + ".");
  }

  if (a.org?.id && b.org?.id && a.org.id !== b.org.id) {
    push("note", "info", `The ${W.ones} come from different orgs (${orgLabel(a.org)} and ${orgLabel(b.org)}). Items are matched by their API names, so a renamed item shows up as two separate items. No action needed.`);
  }
  for (const [s, name] of [[a, A], [b, B]]) {
    const n = s.muting?.effective?.nothingToTake;
    if (n) {
      push("note", "info", `${name}: the muting permission set has ${plural(n, "more item")}, but ${n === 1 ? "it removes" : "they remove"} nothing, so ${n === 1 ? "it is" : "they are"} not listed.`);
    }
  }
  const note = versionNote(a, b, A, B, kind);
  if (note) push("note", "warn", note);
  // Not "warn": nothing is missing from the access shown, only the "Comes from" lines.
  for (const t of sourceNotes([[a, A], [b, B]])) push("note", "info", t);
  if (kind === "profile") push("note", "info", PROFILE_NOT_COMPARED);
  for (const [s, name] of [[a, A], [b, B]]) {
    const st = s.psg.status;
    if (isGroupKind(kind) && st !== "Updated") {
      if (typeof st === "string" && st.trim()) {
        push("note", "warn", `${name}: Salesforce has not finished updating this group (status: ${st.trim()}), so what is shown for it may be out of date. In Setup, open the group, wait for its status to say Updated, then compare again.`);
      } else {
        push("note", "warn", `${name}: the saved file does not say whether Salesforce had finished updating this group, so what is shown for it may be out of date. To be sure, read the group again from its org, then compare.`);
      }
    }
    // Older reads put their own "Not up to date" warning here; the note above says it, so it is not said twice.
    for (const w of realWarnings(s)) push("note", "warn", `${name}: ${w}${/^Could not/.test(w) ? " These results may be incomplete. Try Compare again." : ""}`);
  }
  for (const n of unnamedNotes(orgRelation(a, b), [[a, A], [b, B]])) push("note", n.level, n.text);
  return out;
}

/**
 * Add `aFrom` / `bFrom` ({ text, short, unknown, found }) to every row a group has: which permission set inside that group gives it.
 * A group whose file has no sources gets none (the page says so once in the notes).
 */
function attachSources(sections, a, b) {
  const rightsOfField = (s, k) => flagsOn(s.fieldPermissions?.[k]);
  for (const [side, s] of [["a", a], ["b", b]]) {
    if (sourcesState(s) !== "ok") continue;
    const raw = side === "a" ? "rawA" : "rawB";
    const put = (r, area, key, rights) => { r[`${side}From`] = comesFrom(s, area, key, rights); };
    for (const r of sections.userPermissions) if (r[side]) put(r, "userPermissions", r.key);
    for (const r of sections.customPermissions) if (r[side]) put(r, "customPermissions", r.sKey);
    for (const r of sections.setupAccess) if (r[side]) put(r, "setupAccess", r.sKey);
    for (const r of sections.objectPermissions) if (r[side].length) put(r, "objectPermissions", r.key, r[side]);
    for (const r of sections.fieldPermissions) if (r[side] !== "No access") put(r, "fieldPermissions", r.key, rightsOfField(s, r.key));
    for (const r of sections.tabs) if (r[raw]) put(r, "tabs", r.key, [r[raw]]);
    // What muting takes away is given by a permission set in the group: say which one.
    for (const r of sections.components) if (r.part === "muted" && r[side] && r.area) put(r, r.area, r.sKey || r.key, r.rights);
  }
}

/** The notes about "Comes from" for one or two groups: a file with no sources, or sources that could not be read. */
export function sourceNotes(list) {
  return list.map(([s, name]) => sourcesNote(s, name)).filter(Boolean);
}

export function compareSnapshots(a, b) {
  const kind = kindOf(a);
  if (kindOf(b) !== kind) throw new Error(pageTexts(kind).kindClash(b.kind, a.kind));
  const labels = { ...(b.objectLabels || {}), ...(a.objectLabels || {}) };
  const fieldLabels = { ...(b.fieldLabels || {}), ...(a.fieldLabels || {}) };
  // Items kept by Id have a different Id in every org, so across two orgs they cannot be matched and are left out (the notes say how many).
  const across = orgRelation(a, b) === "different";
  const [ca, cb] = across ? [withoutUnnamed(a), withoutUnnamed(b)] : [a, b];
  const sections = {
    components: compareComponents(ca, cb, labels, fieldLabels),
    userPermissions: compareUserPermissions(a, b),
    customPermissions: compareSetup(ca, cb, true),
    objectPermissions: compareObjects(a, b, labels),
    fieldPermissions: compareFields(a, b, labels, fieldLabels),
    setupAccess: compareSetup(ca, cb, false),
    tabs: compareTabs(a, b, labels),
  };
  attachSources(sections, a, b);
  sections.overview = overview(a, b, sections, kind);
  const counts = Object.fromEntries(Object.entries(sections).map(([k, rows]) => [k, tally(rows)]));
  // Regular permission sets and the muting permission set itself are counted apart.
  counts.componentSets = tally(sections.components.filter((r) => r.part === "sets" && r.group !== MUTING_SET_GROUP));
  counts.componentMutingSet = tally(sections.components.filter((r) => r.part === "sets" && r.group === MUTING_SET_GROUP));
  counts.componentMuted = tally(sections.components.filter((r) => r.part === "muted"));
  const mutedLegacy = { a: !!a.muting && !a.muting.effective, b: !!b.muting && !b.muting.effective };
  return { kind, a, b, sections, counts, gives: givesCounts(sections), mutedLegacy, highlights: highlights(a, b, sections, kind) };
}

export function statusText(status, nameA = "A", nameB = "B") {
  return { same: "Same", onlyA: `Only ${nameA}`, onlyB: `Only ${nameB}`, differ: "Different" }[status];
}

/** Rows on the Summary tab that are never labelled: they always differ, the label would say nothing. */
const SUMMARY_UNLABELLED = new Set(["Name", "API name", "Description"]);

/**
 * Summary tab: the label shown next to a row's name, as { text, side }.
 * Name, API name and Description get none (they always differ). A count row says who has more
 * ("Sales Manager has 5 more", `side` "a" or "b"). Org, Status, Muting permission set, and a count
 * row with no clear winner, say "Different". A row that is the same gets no label.
 */
export function summaryInfo(row, nameA = "A", nameB = "B") {
  if (!row || row.status !== "differ" || SUMMARY_UNLABELLED.has(row.key)) return { text: "", side: null };
  if (Number.isFinite(row.na) && Number.isFinite(row.nb) && row.na !== row.nb) {
    const side = row.na > row.nb ? "a" : "b";
    return { text: `${side === "a" ? nameA : nameB} has ${Math.abs(row.na - row.nb).toLocaleString("en-US")} more`, side };
  }
  return { text: statusText("differ"), side: null };
}

export function summaryLabel(row, nameA = "A", nameB = "B") {
  return summaryInfo(row, nameA, nameB).text;
}

function cell(v) {
  if (v === null || v === undefined) return "";
  if (v === true) return "Yes";
  if (v === false) return "No";
  if (Array.isArray(v)) return v.map((f) => FLAG_LABELS[f] || f).join(", ");
  return String(v);
}

// ---------- filters: which rows a list shows ----------

/**
 * The filter object the page and the CSV share:
 *   show      "diff" (all differences) | "a" (A has extra) | "b" (B has extra) | "same" | "all" (everything)
 *             | "neither" (differences that are extra for neither group; only the panel's link uses it)
 *   search    words; every word must be in the row's key, label or group (punctuation is a separator)
 *   narrow    one value of the list's own narrowing: an object (Fields), a type (Apps and other access, What's inside),
 *             a right (Objects, or `VIEW_ONLY`)
 *   powerful  only powerful rows (System permissions, Objects)
 * `diffOnly: true` (older callers) means show "diff"; no `show` at all means every row.
 */
export const SHOW_MODES = ["diff", "a", "b", "same", "all"];

function showOf(f) {
  return f.show || (f.diffOnly ? "diff" : "all");
}

/** What kind of narrowing a section has: "right" (Objects), "object" (Fields), "type" (Apps and other access, What's inside) or null. */
export function narrowKind(section) {
  return { objectPermissions: "right", fieldPermissions: "object", setupAccess: "type", components: "type" }[section] || null;
}

const objectOf = (r) => (r.key.indexOf(".") > 0 ? r.key.slice(0, r.key.indexOf(".")) : r.key);
const typeOf = (r) => String((r.part === "muted" ? r.kind : r.group) || "");

function modeHas(mode, r, x) {
  switch (mode) {
    case "diff": return r.status !== "same";
    case "a": return x.a;
    case "b": return x.b;
    case "same": return r.status === "same";
    case "neither": return r.status !== "same" && !x.a && !x.b;
    default: return true;
  }
}

/**
 * Does an object row have this right in play, for this Show choice? (Differing rows: the right is part of the difference.)
 * `VIEW_ONLY` is "View All without Modify All": a group that has View All and, in its own full list, not Modify All.
 * In a difference it must also be View All that this group has extra, so a row never matches here
 * without also matching under "Everything".
 */
function rightIn(mode, r, right) {
  const aE = r.aExtra || [];
  const bE = r.bExtra || [];
  const a = r.a || [];
  const b = r.b || [];
  const viewOnly = (full) => full.includes("ViewAllRecords") && !full.includes("ModifyAllRecords");
  if (right === VIEW_ONLY) {
    const sideA = aE.includes("ViewAllRecords") && viewOnly(a);
    const sideB = bE.includes("ViewAllRecords") && viewOnly(b);
    if (mode === "a") return sideA;
    if (mode === "b") return sideB;
    if (mode === "diff" || mode === "neither") return sideA || sideB;
    return viewOnly(a) || viewOnly(b);
  }
  if (mode === "a") return aE.includes(right);
  if (mode === "b") return bE.includes(right);
  if (mode === "diff" || mode === "neither") return aE.includes(right) || bE.includes(right);
  return a.includes(right) || b.includes(right);
}

function narrowOk(section, mode, r, narrow) {
  if (!narrow) return true;
  switch (narrowKind(section)) {
    case "right": return rightIn(mode, r, narrow);
    case "object": return objectOf(r) === narrow;
    case "type":
      if (narrow === NARROW_SETS || narrow === NARROW_MUTED) return r.part === (narrow === NARROW_SETS ? "sets" : "muted");
      return typeOf(r) === narrow;
    default: return true;
  }
}

function powerOk(section, mode, r, powerful) {
  if (!powerful) return true;
  if (section === "userPermissions") return !!r.highRisk;
  if (section !== "objectPermissions") return true;
  return rightIn(mode, r, "ViewAllRecords") || rightIn(mode, r, "ModifyAllRecords");
}

const HAY = new WeakMap();
function hayOf(r, withValues = false) {
  let h = HAY.get(r);
  if (h === undefined) {
    // Summary rows also match what each group says ("sales" finds the Name row); other tabs match names only.
    // "Comes from" text is not searched: set names repeat object names, so it would only add noise.
    const vals = withValues ? [r.a, r.b].filter((v) => v !== null && v !== undefined && v !== "").map(String) : [];
    h = searchWords([r.key, r.label, r.group, r.description, ...vals].filter((v) => v).join(" ")).join(" ");
    HAY.set(r, h);
  }
  return h;
}

/**
 * Rows of one section as the list shows them, by the filter object (see above). The Summary list keeps
 * every row whatever `show` says, and only the search applies there.
 */
export function filterRows(rows, f = {}) {
  const { section = "" } = f;
  const mode = showOf(f);
  const words = searchWords(f.search);
  const plain = section === "overview";
  return rows.filter((r) => {
    if (words.length) { const h = hayOf(r, plain); if (!words.every((w) => h.includes(w))) return false; }
    if (plain) return true;
    return modeHas(mode, r, extraOf(section, r)) && narrowOk(section, mode, r, f.narrow) && powerOk(section, mode, r, f.powerful);
  });
}

/**
 * How many rows each Show choice would list, in one pass: { diff, a, b, same, all, neither }.
 * The search, the narrowing and "powerful only" in `f` are applied (`f.show` is not used).
 */
export function showCounts(rows, section, f = {}) {
  const out = { diff: 0, a: 0, b: 0, same: 0, all: 0, neither: 0 };
  const words = searchWords(f.search);
  const modes = Object.keys(out);
  for (const r of rows) {
    if (words.length) { const h = hayOf(r, section === "overview"); if (!words.every((w) => h.includes(w))) continue; }
    const x = extraOf(section, r);
    for (const m of modes) if (modeHas(m, r, x) && narrowOk(section, m, r, f.narrow) && powerOk(section, m, r, f.powerful)) out[m]++;
  }
  return out;
}

/**
 * The choices for a list's narrow select: [{ value, label, count }] for values that exist, counted under the
 * current Show choice, search and "powerful only" (not the narrowing itself), in one pass. The value in use stays
 * in the list even when it matches nothing now.
 */
export function narrowOptions(rows, section, f = {}) {
  const kind = narrowKind(section);
  if (!kind) return [];
  const mode = showOf(f);
  const words = searchWords(f.search);
  const found = new Map();
  const add = (value, label, n = 1) => {
    const o = found.get(value);
    if (o) o.count += n; else found.set(value, { value, label, count: n });
  };
  // What's inside: a permission-set type and a muted kind are separate options even if the words were equal.
  const addPart = (r) => {
    const part = r.part === "muted" ? "muted" : "sets";
    const key = `${part}|${typeOf(r)}`;
    const o = found.get(key);
    if (o) o.count += 1; else found.set(key, { value: typeOf(r), label: typeOf(r) || "Other", count: 1, part });
  };
  for (const r of rows) {
    if (words.length) { const h = hayOf(r, section === "overview"); if (!words.every((w) => h.includes(w))) continue; }
    if (!modeHas(mode, r, extraOf(section, r)) || !powerOk(section, mode, r, f.powerful)) continue;
    if (kind === "object") add(objectOf(r), r.group || objectOf(r));
    else if (kind === "type") {
      if (section === "components") addPart(r); else add(typeOf(r), typeOf(r) || "Other");
      if (section === "components") {
        const v = r.part === "muted" ? NARROW_MUTED : NARROW_SETS;
        add(v, NARROW_PART_LABELS[v]);
        found.get(v).part = r.part === "muted" ? "muted" : "sets";
      }
    }
    else {
      for (const flag of OBJECT_FLAGS) if (rightIn(mode, r, flag)) add(flag, FLAG_LABELS[flag]);
      // "View All, without Modify All" is not a choice of its own; while it is the narrowing in use, it shows its real count.
      if (f.narrow === VIEW_ONLY && rightIn(mode, r, VIEW_ONLY)) add(VIEW_ONLY, VIEW_ONLY_LABEL);
    }
  }
  if (f.narrow && ![...found.values()].some((o) => o.value === f.narrow)) add(f.narrow, f.narrow === VIEW_ONLY ? VIEW_ONLY_LABEL : NARROW_PART_LABELS[f.narrow] || FLAG_LABELS[f.narrow] || f.narrow, 0);
  const list = [...found.values()];
  if (section === "components") {
    const rank = (o) => (o.value === NARROW_SETS ? 0 : o.part === "sets" ? 1 : o.value === NARROW_MUTED ? 2 : 3);
    return list.sort((x, y) => rank(x) - rank(y) || COLLATOR.compare(x.label, y.label));
  }
  if (kind === "right") return list.sort((x, y) => (OBJECT_FLAGS.indexOf(x.value) + 1 || 99) - (OBJECT_FLAGS.indexOf(y.value) + 1 || 99));
  // The two "whole part" choices come first on What's inside, then the types.
  const whole = (o) => (o.value in NARROW_PART_LABELS ? 0 : 1);
  return list.sort((x, y) => whole(x) - whole(y) || COLLATOR.compare(x.label, y.label));
}

/** One section's rows as its list shows them: filtered, then sorted (What's inside keeps its two parts, Fields keep their objects). */
export function shownRows(rows, section, f = {}, sort = null, nameA = "A", nameB = "B") {
  return sortSection(filterRows(rows, { ...f, section }), section, sort, nameA, nameB);
}

/**
 * The number on a tab. With no search it is the number of differences. With a search it is how many rows
 * match there under the current Show choice, so people can see where the matches are.
 */
export function tabCount(result, key, { show = "diff", search = "" } = {}) {
  const rows = result.sections[key];
  if (!searchWords(search).length) return rows.reduce((n, r) => n + (r.status !== "same" ? 1 : 0), 0);
  return showCounts(rows, key, { search })[show] ?? 0;
}

/** Plain words for a Show choice. On What's inside "has extra" reads "Only in". */
export function showLabel(mode, section, nameA = "A", nameB = "B") {
  const only = section === "components";
  return {
    diff: "All differences",
    a: only ? `Only in ${nameA}` : `${nameA} has extra`,
    b: only ? `Only in ${nameB}` : `${nameB} has extra`,
    same: "Same in both",
    all: "Everything",
    neither: "Set up differently",
  }[mode];
}

/** Plain words for the narrow control's label and its "no narrowing" choice. */
export const NARROW_WORDS = { right: ["Right", "Any right"], object: ["Object", "All objects"], type: ["Type", "All types"] };

/**
 * Flatten a comparison (or one section of it) into rows for CSV export. The options are the page's filter
 * object (`show`, `search`, `narrow`, `powerful`; `diffOnly` still works) plus `sort` ({ col, dir }) for one section,
 * and `summary: false` to leave the Summary section out of a whole-comparison export (the differences file does).
 */
export function toRows(result, onlySection = null, opts = {}) {
  const { sort = null, summary = true, ...filter } = opts;
  const [A, B] = sideNames(result.a, result.b, result.kind);
  const header = ["Section", isGroupKind(result.kind) ? "Group" : "Type or object", "Item", "API name", "Difference", A, B, `Only ${A}`, `Only ${B}`, "Kind of item"];
  const withSub = (v, sub) => (v === null ? "No" : sub ? `${cell(v)} · ${sub}` : cell(v));
  const shown = [];
  for (const [k, all] of Object.entries(result.sections)) {
    if (onlySection && k !== onlySection) continue;
    if (!onlySection && !summary && k === "overview") continue;
    const f = onlySection ? filter : { ...filter, narrow: "", powerful: false };
    for (const r of shownRows(all, k, f, onlySection ? sort : null, A, B)) shown.push([k, r]);
  }
  // Columns added at the end, so the ones people already use keep their place: only when there is something to put in them.
  const withDesc = shown.some(([, r]) => r.description);
  const fromA = sourcesState(result.a) === "ok";
  const fromB = sourcesState(result.b) === "ok";
  const rows = [[...header, ...(withDesc ? ["Description"] : []), ...(fromA ? [`Comes from ${A}`] : []), ...(fromB ? [`Comes from ${B}`] : [])]];
  for (const [k, r] of shown) {
    const muted = r.part === "muted";
    rows.push([
      SECTION_TITLES[k],
      muted ? (r.legacy ? MUTED_LEGACY : MUTED_GROUP) : r.group || "",
      r.label,
      r.key,
      r.status === "differ" && r.more ? `Different (more in ${r.more === "a" ? A : B})` : statusText(r.status, A, B),
      withSub(r.a, r.aSub),
      withSub(r.b, r.bSub),
      cell(r.aExtra || []),
      cell(r.bExtra || []),
      r.kind || "",
      ...(withDesc ? [r.description || ""] : []),
      ...(fromA ? [r.aFrom?.text || ""] : []),
      ...(fromB ? [r.bFrom?.text || ""] : []),
    ]);
  }
  return rows;
}

// ---------- page decisions kept pure so they can be tested ----------

/** Does a change to one side throw away the results on screen? Only a real change does (picking the same thing again does not). */
export function changeClearsResults(hasResult, before, after) {
  if (!hasResult) return false;
  // groupName (the API name) is compared too, so two picks whose Ids collide (a real org or an older saved file can repeat one) still count as a change.
  return (before?.psgId || "") !== (after?.psgId || "") || (before?.fileName || "") !== (after?.fileName || "")
    || String(before?.groupName || "").toLowerCase() !== String(after?.groupName || "").toLowerCase();
}

/** Did a side's pick change (group, file or group API name)? Used to cancel a read that is still going. */
export function pickChanged(before, after) {
  return changeClearsResults(true, before, after);
}

/** The org's identity for matching: its org Id when known, else its name, else "". Never a group Id. */
function orgKey(org) {
  if (!org) return "";
  return String(org.id || org.name || "").toLowerCase();
}

/**
 * Are both sides the same item? The API name must match (never the Id across orgs), and the kind.
 * Each side is `{org, developerName, live, kind, id}`. Two live picks (`live: true`) come from the one connected org (demo counts as one).
 * Otherwise the org must be the same: by org Id when both have one, else by org name; when an org is unknown the answer is false
 * (we do not guess, so the comparison is allowed). Within one org the Id decides when both sides have one: a real org can hold
 * two profiles with one name, and a saved file of one against the other live one is two items, not one.
 */
export function sameGroupOnBothSides(a, b) {
  const na = String(a?.developerName || "").toLowerCase();
  const nb = String(b?.developerName || "").toLowerCase();
  if (!na || na !== nb) return false;
  if (kindOf(a?.kind) !== kindOf(b?.kind)) return false;
  const sameOrg = (a.live && b.live) || (() => {
    const oa = orgKey(a.org);
    return !!oa && oa === orgKey(b.org);
  })();
  if (!sameOrg) return false;
  const ia = String(a.id || "").slice(0, 15);
  const ib = String(b.id || "").slice(0, 15);
  return !(ia && ib && ia !== ib);
}

/** Is this side's pick no longer visible? A chosen item (not a saved file) whose box is empty has been taken away by the person. */
export function isHiddenPick(side, boxText) {
  return !!(side?.psgId && !side.fileName && !String(boxText || "").trim());
}

/** Does the box hold typed text that is not its picked group? (empty is "not chosen", not typed; a saved file has an empty box by design) */
export function isTypedNotPicked(side, boxText, chosenLabel) {
  const text = String(boxText || "").trim();
  if (!text) return false;
  return !(side?.psgId && chosenLabel && text === String(chosenLabel).trim());
}
export const TYPED_NOT_PICKED_REASON = "Choose from the list, not typed text.";

export const SAME_GROUP_NOTE = "You picked the same group on both sides, so there is nothing to compare. Pick a different group on one side.";
export const sameNote = (kind) => pageTexts(kind).sameNote;

/** The message when reading the org worked or failed at one stage. stage: "connect" | "list". */
export function connectFailureText(stage, e, kind = "group") {
  if (stage === "list" && e?.status !== 401) {
    return pageTexts(kind).listFail(e?.message || "unknown reason");
  }
  return "Could not connect to the org. If you have been away a while, reload the Salesforce tab and try again.";
}

// ---------- the report ----------

/** The sentence over the "Removed by muting" list. Said the same on the page and in the report. */
export function mutedIntro(result, nameA = "A", nameB = "B") {
  const old = ["a", "b"].filter((k) => result.mutedLegacy?.[k]).map((k) => (k === "a" ? nameA : nameB));
  return "People in this group do not have these, even though a permission set in the group allows them."
    + (old.length ? ` For ${old.join(" and ")} (an older saved group file) it is not known whether a permission set in the group really allowed them, so those items say "not confirmed".` : "");
}

/**
 * The Difference column of one row in words, as a list of lines. Objects say which rights each group has extra;
 * the other lists say who has more, or who has it alone. Same as what the list on the page shows.
 */
export function diffLines(section, r, nameA = "A", nameB = "B") {
  if (r.status === "same") return ["Same"];
  const words = (list) => list.map((f) => FLAG_LABELS[f] || f).join(", ");
  if (section === "objectPermissions" && (r.aExtra?.length || r.bExtra?.length)) {
    return [r.aExtra?.length ? `Only ${nameA}: ${words(r.aExtra)}` : "", r.bExtra?.length ? `Only ${nameB}: ${words(r.bExtra)}` : ""].filter(Boolean);
  }
  const tabText = tabDiffText(r, nameA, nameB);
  if (tabText) return [tabText];
  if (r.status === "differ" && r.more) return [`Different: ${r.more === "a" ? nameA : nameB} has more`];
  if (r.part === "muted" && r.status === "differ") return ["Removed in both groups, but differently"];
  return [statusText(r.status, nameA, nameB)];
}

export const REPORT_TITLE = "Permission set group comparison";
export const REPORT_HOW_TO = [
  "Access is what a user in the group ends up with: everything its permission sets allow, minus what its muting permission set removes.",
  "Items are matched by their API names, not by their labels or Ids. An item that was renamed shows up as two separate items.",
  "This report lists differences only, not what is the same in both groups.",
  "The filters on the page do not change this report. It always covers all differences.",
  "A tinted cell marks the group that has more. The Difference column says the same in words.",
  "The report was made by reading the org. Nothing was changed.",
];

/** The report's title and "How to read this" lines for a kind (the group ones are REPORT_TITLE and REPORT_HOW_TO). */
export function reportWords(kind = "group") {
  if (isGroupKind(kind)) return { title: REPORT_TITLE, howTo: REPORT_HOW_TO };
  const w = kindWords(kind);
  return {
    title: `${w.One} comparison`,
    howTo: [
      `Access is what a user with the ${w.one} ends up with from it.`,
      "Items are matched by their API names, not by their labels or Ids. An item that was renamed shows up as two separate items.",
      `This report lists differences only, not what is the same in both ${w.ones}.`,
      "The filters on the page do not change this report. It always covers all differences.",
      `A tinted cell marks the ${w.one} that has more. The Difference column says the same in words.`,
      "The report was made by reading the org. Nothing was changed.",
    ],
  };
}

const REPORT_AREAS = ["userPermissions", "customPermissions", "objectPermissions", "fieldPermissions", "setupAccess", "tabs", "components"];

function whenText(iso, timeZone) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "Not recorded";
  const fmt = (tz) => new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone: tz }).format(d);
  try { return fmt(timeZone); } catch { return fmt("UTC"); }
}

/**
 * Everything the report says, as plain data (no DOM, no org host, no Ids of the groups or the org).
 * Built from the same functions the page uses (verdict, `areaSummary`, `powerfulAccess`, `extraOf`, `shownRows`), so the page and the
 * report cannot disagree. It holds every difference: no cut at 2,000 rows, no "Show more". `now` is when the report is made;
 * `timeZone` an IANA zone for the dates (UTC when not given); `fromFile` says which side was loaded from a saved file.
 */
export function reportModel(result, { now = new Date(), timeZone = "UTC", fromFile = {} } = {}) {
  const [A, B] = sideNames(result.a, result.b, result.kind);
  const names = { a: A, b: B };
  const kind = result.kind || "group";
  const words = reportWords(kind);
  const W = kindWords(kind);
  const sides = ["a", "b"].map((side) => {
    const s = result[side];
    const n = s.assignments;
    return {
      facts: isGroupKind(kind) ? [] : kind === "profile"
        ? [["User license", s.psg.userLicense || "Not recorded"], ["User type", s.psg.userType || "Not recorded"]]
        : [["License", s.psg.license || "None"]],
      side, letter: side.toUpperCase(), name: names[side], apiName: s.psg.developerName || "",
      org: s.org ? s.org.name || "Name not recorded" : "Not recorded",
      orgKind: s.org && typeof s.org.isSandbox === "boolean" ? (s.org.isSandbox ? "Sandbox" : "Not a sandbox") : "",
      readAt: whenText(s.takenAt, timeZone),
      fromFile: !!fromFile[side],
      users: n && typeof n.active === "number" ? `${n.active.toLocaleString("en-US")} active ${n.active === 1 ? "user" : "users"} (${typeof n.total === "number" ? n.total.toLocaleString("en-US") : "?"} in total)` : "Not recorded",
      status: !isGroupKind(kind) ? "" : s.psg.status === "Updated" ? "Up to date" : !(typeof s.psg.status === "string" && s.psg.status.trim()) ? NOT_RECORDED_STATUS : `Not up to date (${s.psg.status}). Salesforce may still be recalculating it, so the access shown could be out of date.`,
    };
  });
  const notes = result.highlights.filter((h) => h.kind === "note");
  const verdict = result.highlights.find((h) => h.kind === "verdict");

  const summary = areaSummary(result).map((area) => ({
    title: area.title, removed: area.part === "muted", totals: `${area.totals.a.toLocaleString("en-US")} vs ${area.totals.b.toLocaleString("en-US")}`,
    same: area.same, neither: area.neither, counted: area.counted,
    a: sideCell(area, "a", A), b: sideCell(area, "b", B),
  }));

  const p = powerfulAccess(result);
  const powerful = {
    groups: ["a", "b"].map((side) => ({ side, name: p[side].name, items: p[side].items.map((i) => ({ name: i.name, does: i.does, objects: i.objects || null })) })),
    quiet: p.quiet,
  };

  const areas = REPORT_AREAS.filter((k) => isGroupKind(kind) || k !== "components").map((key) => areaModel(result, key, A, B));
  const differences = areas.reduce((n, a) => n + a.count, 0);
  const d = now instanceof Date ? now : new Date(now);
  return {
    title: words.title,
    thing: kind,
    words: { one: W.one, ones: W.ones, One: W.One },
    texts: pageTexts(kind),
    madeAt: whenText(d.toISOString(), timeZone),
    names: { a: A, b: B },
    sides,
    warnings: notes.filter((h) => h.level === "warn").map((h) => h.text),
    notes: notes.filter((h) => h.level !== "warn").map((h) => h.text),
    verdict: { text: verdict?.text || "", detail: verdict?.detail || "" },
    summary,
    powerful,
    areas,
    differences,
    howTo: words.howTo,
  };
}

function sideCell(area, side, name) {
  const info = cellInfo(area, side, name);
  const c = area[side];
  return { count: c.count, headline: info.headline, empty: info.empty, items: c.items.map((i) => ({ text: i.text, powerful: !!i.powerful })), more: c.more };
}

const yesNo = (v, sub = "") => (v ? "Yes" : sub ? `No (${sub})` : "No");

/** One area of the report: its heading, count, columns and every difference. */
function areaModel(result, key, A, B) {
  const all = result.sections[key];
  const rows = shownRows(all, key, { show: "diff" }, null, A, B);
  const side = (label, s) => ({ kind: "side", side: s, label });
  const diffCol = { kind: "diff", label: "Difference" };
  const row = (r, cells, extra = {}) => {
    const muted = r.part === "muted";
    const x = extraOf(key, r);
    return {
      name: r.label, api: r.key || "",
      ...extra,
      cells: cells.map((text, i) => {
        const tint = !muted && (i === 0 ? x.a : x.b) ? (i === 0 ? "a" : "b") : "";
        const cell = { text, tint };
        // Removed by muting: which permission set in the group gives it (the other areas of the report do not say).
        if (muted) { const from = (i === 0 ? r.aFrom : r.bFrom)?.text; if (from) cell.from = `From ${from}`; }
        // Objects: only the rights this group has extra are bold, as on the page ("Read, Create, Edit, **Delete, View All**").
        if (tint && key === "objectPermissions") {
          const rights = (i === 0 ? r.a : r.b) || [];
          const more = (i === 0 ? r.aExtra : r.bExtra) || [];
          if (rights.length) cell.parts = rights.flatMap((f, n) => [...(n ? [{ text: ", ", bold: false }] : []), { text: FLAG_LABELS[f] || f, bold: more.includes(f) }]);
        }
        return cell;
      }),
      diff: diffLines(key, r, A, B),
    };
  };
  const cellsOf = {
    userPermissions: (r) => [yesNo(r.a), yesNo(r.b)],
    customPermissions: (r) => [yesNo(r.a, r.aSub), yesNo(r.b, r.bSub)],
    setupAccess: (r) => [yesNo(r.a, r.aSub), yesNo(r.b, r.bSub)],
    objectPermissions: (r) => [r.a.length ? r.a.map((f) => FLAG_LABELS[f] || f).join(", ") : "No access", r.b.length ? r.b.map((f) => FLAG_LABELS[f] || f).join(", ") : "No access"],
    fieldPermissions: (r) => [r.a, r.b],
    tabs: (r) => [r.a ?? "No setting", r.b ?? "No setting"],
  };
  const out = { key, title: SECTION_TITLES[key], count: rows.length, parts: [] };
  if (key === "components") {
    const sets = rows.filter((r) => r.part === "sets");
    const muted = rows.filter((r) => r.part === "muted");
    const lg = result.mutedLegacy || {};
    if (sets.length) {
      out.parts.push({
        title: PART_SETS, count: sets.length, intro: PART_SETS_HELP,
        columns: [{ kind: "type", label: "Type" }, { kind: "name", label: "Permission set" }, side(A, "a"), side(B, "b"), diffCol],
        groups: [{ title: "", rows: sets.map((r) => row(r, [r.a ? `In the group${r.aSub ? ` (${r.aSub})` : ""}` : "Not in the group", r.b ? `In the group${r.bSub ? ` (${r.bSub})` : ""}` : "Not in the group"], { type: r.group })) }],
      });
    }
    if (muted.length) {
      out.parts.push({
        title: PART_MUTED, count: muted.length, intro: mutedIntro(result, A, B),
        columns: [{ kind: "type", label: "Type" }, { kind: "name", label: "Name" }, side(A, "a"), side(B, "b"), diffCol],
        groups: [{ title: "", rows: muted.map((r) => row(r, [r.a ? `${r.a}${lg.a ? " (not confirmed, older saved file)" : ""}` : "Not removed", r.b ? `${r.b}${lg.b ? " (not confirmed, older saved file)" : ""}` : "Not removed"], { type: r.kind })) }],
      });
    }
    return out;
  }
  if (!rows.length) return out;
  const first = { userPermissions: "Permission", customPermissions: "Custom permission", objectPermissions: "Object", fieldPermissions: "Field", setupAccess: "Name", tabs: "Tab" }[key];
  const columns = [...(key === "setupAccess" ? [{ kind: "type", label: "Type" }] : []), { kind: "name", label: first }, side(A, "a"), side(B, "b"), diffCol];
  const extra = (r) => ({
    ...(key === "setupAccess" ? { type: r.group } : {}),
    ...(key === "userPermissions" && r.highRisk ? { tag: "Powerful", note: HIGH_RISK_DOES[r.key] || "" } : {}),
    ...(key === "customPermissions" && r.description ? { note: r.description } : {}),
  });
  const mk = (r) => row(r, cellsOf[key](r), extra(r));
  let groups;
  if (key === "fieldPermissions") {
    groups = [];
    for (const r of rows) {
      const g = r.group || "Other";
      if (!groups.length || groups.at(-1).name !== g) groups.push({ name: g, rows: [] });
      groups.at(-1).rows.push(mk(r));
    }
    groups = groups.map((g) => ({ title: `${g.name}: ${g.rows.length.toLocaleString("en-US")} ${g.rows.length === 1 ? "difference" : "differences"}`, rows: g.rows }));
  } else {
    groups = [{ title: "", rows: rows.map(mk) }];
  }
  out.parts.push({ title: "", count: rows.length, intro: "", columns, groups });
  return out;
}

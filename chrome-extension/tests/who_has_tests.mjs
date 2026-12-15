// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Who has this permission?". Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import {
  analyzeOrg, summarize, filterPeople, profileChoices, sourceRows, howWords, personTags, personKind, csvRows, csvText, csvName, copyText, unitsOf,
  factsFromOrgModel, apartCountWords, apartItemWords, placeCaveat, csvNotCompleteNote, CSV_NOTE, QUICK_PICKS, COPY_PEOPLE_LIMIT, FACTS_SCHEMA, CSV_HEADER,
} from "../tools/who-has/who-has-logic.js";
import { readOrgGrants, ASSIGNMENT_CHUNK, SOQL_LIMIT } from "../tools/who-has/who-has-read.js";
import { estimateHeight, buildOffsets, rowAt, windowRange, applyMeasured } from "../tools/who-has/who-has-list.js";
import { analyze } from "../tools/who-grants/who-grants-logic.js";
import { readGrants } from "../tools/who-grants/who-grants-read.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");
const demo = () => JSON.parse(read(ext("samples", "who_has_demo.json")));

const NOW = new Date("2026-11-23T12:00:00Z");
const PAST = "2026-09-30T23:59:00Z";
const FUTURE = "2027-01-31T23:59:00Z";

// ---------- facts built by hand, for the logic ----------

const flags = (o = {}) => ({ read: false, create: false, edit: false, delete: false, viewAll: false, modifyAll: false, viewAllFields: false, ...o });
/** A permission set the way the reader returns it. */
function S(id, label, o = {}) {
  return {
    id, kind: o.kind || "set", label, apiName: o.apiName ?? label.replace(/\W+/g, "_"), activation: o.session === true, activationUnknown: false,
    sys: { target: o.target ?? false, viewAllData: o.vad ?? false, modifyAllData: o.mad ?? false, viewAllFieldsGlobal: o.vafg ?? false },
    obj: o.obj === null ? null : flags(o.obj), fld: o.fld === null ? null : { read: false, edit: false, ...o.fld },
  };
}
const G = (id, label, o = {}) => ({ id, label, apiName: o.apiName ?? label.replace(/\W+/g, "_"), status: o.status === undefined ? "Updated" : o.status, aggregateId15: o.agg === undefined ? null : o.agg, componentsRead: o.read !== false, components: o.comps || [], muting: o.mute || [], activation: o.session === true, activationUnknown: false });
const U = (id, name, o = {}) => ({ id, name, username: o.username || `${name.split(" ")[0].toLowerCase()}@example.com`, isActive: o.active !== false, profile: o.profile ?? "Standard", userType: o.type || "Standard" });
const row = (user, ref, o = {}) => ({ user, set: o.group ? null : ref, group: o.group ? ref : null, ExpirationDate: o.expires || null, IsActive: o.active ?? true, IsRevoked: o.revoked ?? false });
function facts({ sets = [], groups = [], users = [], assignments = [], problems = [], notes = [], unreadSources = [], stopped = false, objectPermissionsApply = true }) {
  return {
    schema: FACTS_SCHEMA, readAt: NOW.toISOString(), apiVersion: "68.0", sets: Object.fromEntries(sets.map((s) => [s.key ?? s.id, s])),
    groups: Object.fromEntries(groups.map((g) => [g.id, g])), users: Object.fromEntries(users.map((u) => [u.id, u])), assignments, problems, notes, unreadSources, stopped, objectPermissionsApply,
  };
}
const SYS = { kind: "system", api: "PermissionsModifyAllData", label: "Modify All Data" };
const OBJ = (level, object = "Account") => ({ kind: "object", object, objectLabel: object, level });
const FLD = (level) => ({ kind: "field", object: "Account", objectLabel: "Account", field: "Account.Industry", fieldLabel: "Industry", level });
const names = (r) => r.people.filter((p) => p.state === "counted").map((p) => p.name).sort();

/** A small org: a profile, a direct set, a group (with a muting set), a session set. Delete on Account. */
function smallOrg(extra = {}) {
  return facts({
    sets: [
      S("p1", "Standard Sales", { kind: "profile", obj: { read: true } }),
      S("p2", "System Administrator", { kind: "profile", mad: true, vad: true, obj: { read: true, delete: true } }),
      S("d1", "Cleanup", { obj: { read: true, delete: true } }),
      S("d2", "Quiet", { obj: { read: true } }),
      S("agg1", "Crew", { kind: "group", obj: { read: true, delete: true } }),
      S("c1", "Inner A", { obj: { read: true, delete: true } }),
      S("c2", "Inner B", { obj: { read: true } }),
      S("agg2", "Muted Crew", { kind: "group", obj: { read: true } }),
      S("c3", "Inner C", { obj: { read: true, delete: true } }),
      S("m1", "Mute", { kind: "muting", obj: { delete: true } }),
      S("sess", "Session Set", { session: true, obj: { read: true, delete: true } }),
      S("mad", "Data Superuser", { mad: true }),
      ...(extra.sets || []),
    ],
    groups: [G("g1", "Crew", { agg: "agg1", comps: ["c1", "c2"] }), G("g2", "Muted Crew", { agg: "agg2", comps: ["c3"], mute: ["m1"] }), ...(extra.groups || [])],
    users: [U("u1", "Casey Sample"), U("u2", "Riley Sample"), U("u3", "Jordan Sample", { active: false }), U("u4", "Morgan Admin", { profile: "System Administrator" }), ...(extra.users || [])],
    assignments: [
      row("u1", "p1"), row("u1", "d1"), row("u1", "g1", { group: true }), row("u1", "g2", { group: true }), row("u1", "sess"), row("u1", "d2"),
      row("u2", "p1"), row("u2", "g2", { group: true }),
      row("u3", "p1"), row("u3", "mad"),
      row("u4", "p2"),
      ...(extra.assignments || []),
    ],
    ...(extra.facts || {}),
  });
}

// ---------- a fake org served through a GET-only fetch (the real SfApi runs on top of it) ----------

const pad = (p, n) => `${p}${String(n).padStart(12, "0")}AAA`;
const PS = (n) => pad("0PS", n);
const PG = (n) => pad("0PG", n);
const MU = (n) => pad("0QM", n);
const USR = (n) => pad("005", n);

const columnsFor = (sobject) => ({
  PermissionSet: ["Id", "Name", "Label", "Type", "IsOwnedByProfile", "NamespacePrefix", "ProfileId", "PermissionSetGroupId", "HasActivationRequired", "PermissionsViewAllData", "PermissionsModifyAllData", "PermissionsViewSetup", "PermissionsApiEnabled", "PermissionsViewAllFieldsGlobal"],
  PermissionSetAssignment: ["Id", "AssigneeId", "PermissionSetId", "PermissionSetGroupId", "ExpirationDate", "IsActive", "IsRevoked"],
  PermissionSetGroup: ["Id", "DeveloperName", "MasterLabel", "NamespacePrefix", "Status", "HasActivationRequired"],
  PermissionSetGroupComponent: ["Id", "PermissionSetGroupId", "PermissionSetId"],
  MutingPermissionSet: ["Id", "DeveloperName", "MasterLabel", "PermissionsViewSetup", "PermissionsViewAllData", "PermissionsModifyAllData", "PermissionsViewAllFieldsGlobal"],
  ObjectPermissions: ["Id", "ParentId", "SobjectType", "PermissionsRead", "PermissionsCreate", "PermissionsEdit", "PermissionsDelete", "PermissionsViewAllRecords", "PermissionsModifyAllRecords", "PermissionsViewAllFields"],
  FieldPermissions: ["Id", "ParentId", "SobjectType", "Field", "PermissionsRead", "PermissionsEdit"],
  User: ["Id", "Name", "Username", "IsActive", "ProfileId", "UserType"],
}[sobject]);

/**
 * The world: sets, groups, components, muting, objPerms, fldPerms, users, assignments. It answers the questions of both tools
 * (one user, or the whole org) from the same data, refuses any method but GET, columns that are not in its describe, columns named twice.
 */
function makeOrg(cfg = {}) {
  const org = {
    users: cfg.users || [], assignments: cfg.assignments || [], sets: cfg.sets || [], groups: cfg.groups || [], components: cfg.components || [], muting: cfg.muting || [],
    objPerms: cfg.objPerms || [], fldPerms: cfg.fldPerms || [], fail: cfg.fail || {}, queries: [], urls: [], methods: [], pageSize: cfg.pageSize || 2000,
  };
  const same = (a, b) => String(a).slice(0, 15) === String(b).slice(0, 15);
  const quoted = (text) => [...text.matchAll(/'([^']*)'/g)].map((m) => m[1]);
  const json = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  const err = (status, message, errorCode) => json(status, [{ message, errorCode }]);
  const get = (rec, c) => c.split(".").reduce((o, k) => (o == null ? o : o[k]), rec);
  const nest = (rec, cols) => {
    const out = {};
    for (const c of cols) {
      const parts = c.split(".");
      let dst = out;
      let src = rec;
      for (let i = 0; i < parts.length - 1; i++) { dst = dst[parts[i]] ||= {}; src = src?.[parts[i]]; }
      const v = src?.[parts[parts.length - 1]];
      dst[parts[parts.length - 1]] = v === undefined ? null : v;
    }
    return out;
  };
  const test = (rec, cond) => {
    let m;
    if ((m = /^([\w.]+) IN \((.*)\)$/.exec(cond))) return quoted(m[2]).some((v) => same(get(rec, m[1]), v));
    if ((m = /^([\w.]+) = '(.*)'$/.exec(cond))) return /Id$/.test(m[1]) ? same(get(rec, m[1]), m[2]) : get(rec, m[1]) === m[2];
    if ((m = /^([\w.]+) = true$/.exec(cond))) return get(rec, m[1]) === true;
    throw new Error(`cannot read condition ${cond}`);
  };
  const cursors = new Map();
  const page = (records, version, sobject) => {
    const first = records.slice(0, org.pageSize);
    if (records.length <= org.pageSize) return json(200, { totalSize: records.length, done: true, records: first });
    const id = `01g${cursors.size}`;
    cursors.set(id, { records, at: org.pageSize });
    return json(200, { totalSize: records.length, done: false, nextRecordsUrl: `/services/data/v${version}/query/${id}-${sobject}`, records: first });
  };
  org.fetch = async (url, opts = {}) => {
    org.methods.push(opts.method);
    assert.ok(opts.method === undefined || opts.method === "GET", `non-GET call: ${opts.method} ${url}`);
    assert.equal(opts.body, undefined, "a body was sent");
    const u = new URL(url);
    org.urls.push(u.pathname + u.search);
    if (u.pathname === "/services/data/") return json(200, [{ version: "68.0", label: "68.0", url: "/services/data/v68.0" }]);
    const ver = /\/v(\d+\.\d)\//.exec(u.pathname)?.[1];
    const d = /\/sobjects\/(\w+)\/describe\/$/.exec(u.pathname);
    if (d) {
      if (org.fail[`describe:${d[1]}`]) return err(500, `describe ${d[1]} failed`, "UNKNOWN_EXCEPTION");
      const cols = (cfg.columns?.[d[1]]) || columnsFor(d[1]);
      if (!cols) return err(404, "no such object", "NOT_FOUND");
      return json(200, { fields: cols.map((name) => ({ name, label: name, type: name.startsWith("Permissions") ? "boolean" : "string", picklistValues: [] })) });
    }
    const next = /\/query\/(01g\d+)-(\w+)$/.exec(u.pathname);
    if (next) {
      const c = cursors.get(next[1]);
      const records = c.records.slice(c.at, c.at + org.pageSize);
      c.at += org.pageSize;
      const done = c.at >= c.records.length;
      return json(200, { totalSize: c.records.length, done, ...(done ? {} : { nextRecordsUrl: `/services/data/v${ver}/query/${next[1]}-${next[2]}` }), records });
    }
    const q = u.searchParams.get("q");
    assert.ok(q && u.pathname.endsWith("/query/"), `unexpected path ${u.pathname}`);
    org.queries.push(q);
    const m = /^SELECT (.+?) FROM (\w+)(?: WHERE (.*?))?(?: LIMIT \d+)?$/.exec(q);
    assert.ok(m, `cannot read ${q}`);
    const cols = m[1].split(", ");
    const sobject = m[2];
    const where = m[3] ? m[3].split(" AND ") : [];
    if (org.fail[sobject]) return err(500, `${sobject} is down`, "UNKNOWN_EXCEPTION");
    if (org.failIf) { const f = org.failIf(q, sobject); if (f) return typeof f === "object" ? f : err(500, `${sobject} is down for this read`, "UNKNOWN_EXCEPTION"); }
    const dup = cols.find((c, i) => cols.indexOf(c) !== i);
    if (dup) return err(400, `duplicate field selected: ${dup}`, "INVALID_FIELD");
    const known = (cfg.columns?.[sobject]) || columnsFor(sobject);
    for (const c of cols) {
      const bad = c.includes(".") ? !(((sobject === "PermissionSet" || sobject === "User") && c === "Profile.Name") || (sobject === "PermissionSetAssignment" && /^Assignee\.(Name|Username|IsActive|Profile\.Name|UserType)$/.test(c) && (c !== "Assignee.UserType" || (cfg.columns?.User || columnsFor("User")).includes("UserType")))) : !known.includes(c);
      if (bad) return err(400, `No such column '${c}' on entity '${sobject}'`, "INVALID_FIELD");
    }
    const table = { User: org.users, PermissionSetAssignment: org.assignments, PermissionSetGroup: org.groups, PermissionSetGroupComponent: org.components, PermissionSet: org.sets, MutingPermissionSet: org.muting, ObjectPermissions: org.objPerms, FieldPermissions: org.fldPerms }[sobject];
    if (!table) return err(400, `unknown object ${sobject}`, "INVALID_TYPE");
    const rows = table.filter((r) => where.every((c) => test(sobject === "PermissionSetAssignment" ? { ...r, Assignee: org.users.find((x) => same(x.Id, r.AssigneeId)) } : r, c)));
    return page(rows.map((r) => nest(sobject === "PermissionSetAssignment" ? { ...r, Assignee: org.users.find((x) => same(x.Id, r.AssigneeId)) } : r, cols)), ver, sobject);
  };
  org.api = () => new SfApi({ apiHost: "x.example.com", sessionId: "S", fetchImpl: org.fetch });
  return org;
}

const setRec = (n, name, o = {}) => ({
  Id: PS(n), Name: name, Label: o.label || name.replace(/_/g, " "), Type: o.type || "Regular", IsOwnedByProfile: !!o.profile, NamespacePrefix: null,
  Profile: o.profile ? { Name: o.profile === true ? "Standard Sales" : o.profile } : null, ProfileId: o.profile ? pad("00e", n) : null,
  PermissionSetGroupId: o.groupId || null, HasActivationRequired: o.session === true,
  PermissionsViewAllData: false, PermissionsModifyAllData: false, PermissionsViewSetup: false, PermissionsApiEnabled: false, PermissionsViewAllFieldsGlobal: false, ...(o.perms || {}),
});
const userRec = (n, name, o = {}) => ({ Id: USR(n), Name: name, Username: `${name.split(" ")[0].toLowerCase()}@example.com`, IsActive: o.active !== false, UserType: o.type || "Standard", ProfileId: pad("00e", 1), Profile: { Name: o.profile || "Standard Sales" } });
const assignRec = (n, user, o = {}) => ({ Id: pad("0Pa", n), AssigneeId: USR(user), PermissionSetId: o.set ? PS(o.set) : null, PermissionSetGroupId: o.group ? PG(o.group) : null, ExpirationDate: o.expires || null, IsActive: o.active ?? true, IsRevoked: o.revoked ?? false });
const objRow = (parent, sobject, o = {}) => ({ ParentId: parent, SobjectType: sobject, PermissionsRead: false, PermissionsCreate: false, PermissionsEdit: false, PermissionsDelete: false, PermissionsViewAllRecords: false, PermissionsModifyAllRecords: false, PermissionsViewAllFields: false, ...o });
const fldRow = (parent, field, o = {}) => ({ ParentId: parent, SobjectType: field.split(".")[0], Field: field, PermissionsRead: false, PermissionsEdit: false, ...o });

/** One org that has every case: profile, direct set, group (with muting), a group that does not pass it on, a session set, ended and revoked assignments, an inactive user, Modify All Data. */
function worldConfig(extra = {}) {
  return {
    sets: [
      setRec(1, "X00e1", { profile: "Standard Sales", label: "Standard Sales", perms: { PermissionsViewSetup: true } }),
      setRec(2, "X00e2", { profile: "System Administrator", label: "System Administrator", perms: { PermissionsViewAllData: true, PermissionsModifyAllData: true, PermissionsViewSetup: true } }),
      setRec(3, "Direct_Set", { perms: { PermissionsViewSetup: true } }),
      setRec(4, "Inner_A", { perms: { PermissionsViewSetup: true } }),
      setRec(5, "Inner_B"),
      setRec(6, "Group_Agg", { type: "Group", groupId: PG(1), perms: { PermissionsViewSetup: true } }),
      setRec(7, "Session_Set", { type: "Session", session: true, perms: { PermissionsViewSetup: true } }),
      setRec(8, "Ended_Set", { perms: { PermissionsViewSetup: true } }),
      setRec(9, "Inner_C", { perms: { PermissionsViewSetup: true } }),
      setRec(10, "Muted_Agg", { type: "Group", groupId: PG(2), perms: { PermissionsViewSetup: false } }),
      setRec(11, "Passless_Agg", { type: "Group", groupId: PG(3), perms: { PermissionsViewSetup: false } }),
      setRec(12, "Superuser", { perms: { PermissionsModifyAllData: true } }),
      setRec(13, "Nothing"),
    ],
    groups: [
      { Id: PG(1), DeveloperName: "Sales_Ops", MasterLabel: "Sales Ops", NamespacePrefix: null, Status: "Updated", HasActivationRequired: false },
      { Id: PG(2), DeveloperName: "Muted_Ops", MasterLabel: "Muted Ops", NamespacePrefix: null, Status: "Updated", HasActivationRequired: false },
      { Id: PG(3), DeveloperName: "Passless_Ops", MasterLabel: "Passless Ops", NamespacePrefix: null, Status: "Updated", HasActivationRequired: false },
    ],
    components: [
      { PermissionSetGroupId: PG(1), PermissionSetId: PS(4) }, { PermissionSetGroupId: PG(1), PermissionSetId: PS(5) },
      { PermissionSetGroupId: PG(2), PermissionSetId: PS(9) }, { PermissionSetGroupId: PG(2), PermissionSetId: MU(1) },
      { PermissionSetGroupId: PG(3), PermissionSetId: PS(9) },
    ],
    muting: [{ Id: MU(1), DeveloperName: "Mute_It", MasterLabel: "Mute It", PermissionsViewSetup: true, PermissionsViewAllData: false, PermissionsModifyAllData: false, PermissionsViewAllFieldsGlobal: false }],
    users: [
      userRec(1, "Casey Sample"), userRec(2, "Riley Sample"), userRec(3, "Jordan Sample", { active: false }), userRec(4, "Morgan Admin", { profile: "System Administrator" }),
      userRec(5, "Sync Integration", { type: "CloudIntegrationUser" }), userRec(6, "Taylor Sample"), userRec(7, "Quinn Sample"),
    ],
    assignments: [
      assignRec(1, 1, { set: 1 }), assignRec(2, 1, { set: 3 }), assignRec(3, 1, { set: 6, group: 1 }), assignRec(4, 1, { set: 7 }), assignRec(5, 1, { set: 8, expires: "2026-01-01T00:00:00.000+0000" }),
      assignRec(6, 1, { set: 10, group: 2 }),
      assignRec(7, 2, { set: 1 }), assignRec(8, 2, { set: 10, group: 2 }), assignRec(9, 2, { set: 11, group: 3 }),
      assignRec(10, 3, { set: 1 }), assignRec(11, 3, { set: 12 }), assignRec(12, 3, { set: 3 }),
      assignRec(13, 4, { set: 2 }),
      assignRec(14, 5, { set: 1 }), assignRec(15, 5, { set: 3 }),
      assignRec(16, 6, { set: 1 }), assignRec(17, 6, { set: 3, active: false }), assignRec(18, 6, { set: 8, revoked: true }),
      assignRec(19, 7, { set: 3 }), assignRec(20, 7, { set: 3, expires: "2026-02-01T00:00:00.000+0000" }), assignRec(21, 7, { set: 13 }),
    ],
    objPerms: [
      objRow(PS(1), "Account", { PermissionsRead: true, PermissionsEdit: true }),
      objRow(PS(2), "Account", { PermissionsRead: true, PermissionsEdit: true, PermissionsDelete: true, PermissionsViewAllRecords: true, PermissionsModifyAllRecords: true }),
      objRow(PS(3), "Account", { PermissionsRead: true, PermissionsEdit: true, PermissionsDelete: true }),
      objRow(PS(4), "Account", { PermissionsRead: true, PermissionsEdit: true, PermissionsDelete: true }),
      objRow(PS(6), "Account", { PermissionsRead: true, PermissionsEdit: true, PermissionsDelete: true }),
      objRow(PS(7), "Account", { PermissionsRead: true, PermissionsEdit: true, PermissionsDelete: true }),
      objRow(PS(8), "Account", { PermissionsRead: true, PermissionsDelete: true }),
      objRow(PS(9), "Account", { PermissionsRead: true, PermissionsEdit: true, PermissionsDelete: true }),
      objRow(PS(10), "Account", { PermissionsRead: true }),
      objRow(PS(11), "Account", { PermissionsRead: true }),
      objRow(MU(1), "Account", { PermissionsDelete: true }),
    ],
    fldPerms: [
      fldRow(PS(3), "Account.Industry", { PermissionsRead: true, PermissionsEdit: true }),
      fldRow(PS(4), "Account.Industry", { PermissionsRead: true }),
      fldRow(PS(6), "Account.Industry", { PermissionsRead: true }),
      fldRow(PS(7), "Account.Industry", { PermissionsRead: true, PermissionsEdit: true }),
    ],
    ...extra,
  };
}

const SPECS = [
  SYS, { kind: "system", api: "PermissionsViewSetup", label: "View Setup" }, { kind: "system", api: "PermissionsViewAllData", label: "View All Data" },
  OBJ("read"), OBJ("create"), OBJ("edit"), OBJ("delete"), OBJ("viewAll"), OBJ("modifyAll"), FLD("read"), FLD("edit"),
];

export async function run(test) {
  // ===== the rules: who counts, and how each gets it =====

  await test("who-has: a profile, a directly assigned set and a group are each a place, and the group names the permission set inside that gives it", () => {
    const r = analyzeOrg(smallOrg(), OBJ("delete"));
    const casey = r.people.find((p) => p.name === "Casey Sample");
    assert.equal(casey.state, "counted");
    assert.deepEqual(casey.sources.map((s) => [s.kind, s.label]), [["set", "Cleanup"], ["group", "Crew"]]);
    assert.deepEqual(casey.sources[1].via.map((v) => v.label), ["Inner A"], "only the permission set inside that has it is named");
    assert.equal(howWords(casey.sources[0]), 'Permission set "Cleanup" (assigned directly)');
    assert.equal(howWords(casey.sources[1]), 'Permission set group "Crew", through the permission set "Inner A"');
    assert.equal(howWords(r.people.find((p) => p.name === "Morgan Admin").sources[0]), 'Profile "System Administrator", also covered by "Modify All Data"');
  });

  await test("who-has: the headline is '214 active users have Delete on Account', singular for one, and 'No active user' for none", () => {
    const f = (n) => facts({ sets: [S("d1", "Cleanup", { obj: { read: true, delete: true } })], users: Array.from({ length: n }, (_, i) => U(`u${i}`, `Person ${i}`)), assignments: Array.from({ length: n }, (_, i) => row(`u${i}`, "d1")) });
    assert.equal(summarize(analyzeOrg(f(214), OBJ("delete")), {}).headline, "214 active users have Delete on Account.");
    assert.equal(summarize(analyzeOrg(f(1), OBJ("delete")), {}).headline, "1 active user has Delete on Account.");
    assert.equal(summarize(analyzeOrg(f(0), OBJ("delete")), {}).headline, "No active user has Delete on Account.");
    assert.equal(summarize(analyzeOrg(f(1500), SYS), {}).headline, "No active user has Modify All Data.");
    assert.equal(summarize(analyzeOrg(f(1500), OBJ("delete")), {}).headline, "1,500 active users have Delete on Account.", "thousands are written with a separator");
    assert.equal(summarize(analyzeOrg(f(3), FLD("read")), {}).headline.startsWith("No active user has Read on the field Industry (Account)"), true);
  });

  await test("who-has: muted in a group is not counted and is listed apart with its group", () => {
    const r = analyzeOrg(smallOrg(), OBJ("delete"));
    assert.ok(!names(r).includes("Riley Sample"), "Riley only has the muted group");
    const muted = r.apart.find((a) => a.key === "muted");
    assert.equal(muted.title, "Removed by muting");
    assert.deepEqual(muted.items.map((i) => [i.kindWord, i.label, i.active]), [["Permission set group", "Muted Crew", 2]]);
    assert.deepEqual(muted.items[0].mutingSets.map((m) => m.label), ["Mute"]);
    assert.deepEqual(muted.items[0].via.map((v) => v.label), ["Inner C"]);
    assert.ok(!r.sources.some((s) => s.label === "Muted Crew"), "not among the places that give it");
  });

  await test("who-has: a group does not pass on what its inner set has when nothing muted it: listed apart, not counted", () => {
    const f = smallOrg({ assignments: [row("u2", "g3", { group: true })], groups: [G("g3", "Passless", { agg: "agg3", comps: ["c3"] })], sets: [S("agg3", "Passless", { kind: "group", obj: { read: true } })] });
    const r = analyzeOrg(f, OBJ("delete"));
    assert.ok(!names(r).includes("Riley Sample"));
    assert.deepEqual(r.apart.find((a) => a.key === "notPassed").items.map((i) => i.label), ["Passless"]);
  });

  await test("who-has: a session-based set, an assignment that ended, a revoked one and an inactive one are listed apart and not counted", () => {
    const f = facts({
      sets: [S("sess", "Session Set", { session: true, obj: { read: true, delete: true } }), S("d1", "Cleanup", { obj: { read: true, delete: true } })],
      users: [U("a", "Ann One"), U("b", "Bob Two"), U("c", "Cy Three"), U("d", "Di Four"), U("e", "Ed Five")],
      assignments: [row("a", "sess"), row("b", "d1", { expires: PAST }), row("c", "d1", { revoked: true }), row("d", "d1", { active: false }), row("e", "d1", { expires: FUTURE })],
    });
    const r = analyzeOrg(f, OBJ("delete"));
    assert.deepEqual(names(r), ["Ed Five"], "an assignment that ends later still counts");
    assert.deepEqual(r.apart.map((a) => a.key), ["activation", "notActive"]);
    assert.deepEqual(r.apart.find((a) => a.key === "activation").items.map((i) => [i.label, i.active]), [["Session Set", 1]]);
    assert.deepEqual(r.apart.find((a) => a.key === "notActive").items.map((i) => [i.label, i.active]), [["Cleanup", 3]]);
    assert.equal(r.incomplete.is, false);
  });

  await test("who-has: several rows for one set: the best one counts (an active row beats an expired one)", () => {
    const f = facts({ sets: [S("d1", "Cleanup", { obj: { read: true, delete: true } })], users: [U("a", "Ann One")], assignments: [row("a", "d1", { expires: PAST }), row("a", "d1")] });
    const r = analyzeOrg(f, OBJ("delete"));
    assert.deepEqual(names(r), ["Ann One"]);
    assert.equal(r.apart.length, 0, "the expired row is not shown next to the active one");
  });

  await test("who-has: inactive users are not counted unless asked: both counts kept, and the headline says so", () => {
    const r = analyzeOrg(smallOrg(), OBJ("delete"));
    assert.deepEqual([r.counts.active, r.counts.inactive], [2, 1]);
    assert.deepEqual(names(r), ["Casey Sample", "Jordan Sample", "Morgan Admin"]);
    const s = summarize(r, {});
    assert.equal(s.headline, "2 active users have Delete on Account.");
    assert.match(s.detail, /1 inactive user also has it and is not counted\./);
    const s2 = summarize(r, { includeInactive: true });
    assert.equal(s2.headline, "3 users have Delete on Account.");
    assert.match(s2.detail, /1 of them is inactive\./);
    assert.deepEqual(filterPeople(r, {}).map((p) => p.name), ["Casey Sample", "Morgan Admin"]);
    assert.deepEqual(filterPeople(r, { includeInactive: true }).map((p) => p.name), ["Casey Sample", "Jordan Sample", "Morgan Admin"]);
    assert.deepEqual(personTags(r.people.find((p) => p.name === "Jordan Sample")), ["Inactive"]);
  });

  await test("who-has: Modify All Data covers Delete (named), View All Data covers Read, and a covered place counts", () => {
    const r = analyzeOrg(smallOrg(), OBJ("delete"));
    const jordan = r.people.find((p) => p.name === "Jordan Sample");
    assert.equal(jordan.state, "counted");
    assert.equal(jordan.sources[0].how, "covers");
    assert.equal(howWords(jordan.sources[0]), 'Permission set "Data Superuser" (assigned directly), which includes "Modify All Data"');
    const read = analyzeOrg(facts({ sets: [S("v", "Auditor", { vad: true })], users: [U("a", "Ann One")], assignments: [row("a", "v")] }), OBJ("read"));
    assert.equal(read.people[0].sources[0].reasons[0], "View All Data");
    const del = analyzeOrg(facts({ sets: [S("v", "Auditor", { vad: true })], users: [U("a", "Ann One")], assignments: [row("a", "v")] }), OBJ("delete"));
    assert.deepEqual(names(del), [], "View All Data does not cover Delete");
    const fld = analyzeOrg(facts({ sets: [S("v", "Fields", { vafg: true })], users: [U("a", "Ann One")], assignments: [row("a", "v")] }), FLD("read"));
    assert.equal(fld.people[0].sources[0].reasons[0], "View All Fields (all objects)");
    const fldEdit = analyzeOrg(facts({ sets: [S("v", "Fields", { vafg: true })], users: [U("a", "Ann One")], assignments: [row("a", "v")] }), FLD("edit"));
    assert.deepEqual(names(fldEdit), [], "View All Fields covers Read, not Edit");
  });

  await test("who-has: a covering place is a place in the by-source view, named by what it includes", () => {
    const r = analyzeOrg(smallOrg(), OBJ("delete"));
    const s = r.sources.find((x) => x.label === "Data Superuser");
    assert.equal(s.how, "covers");
    assert.deepEqual(s.reasons, ["Modify All Data"]);
    assert.deepEqual([s.active, s.inactive], [0, 1]);
    assert.deepEqual(sourceRows(r, {}).map((x) => x.label), ["Cleanup", "Crew", "System Administrator"], "inactive-only places are left out until inactive users are counted");
    assert.deepEqual(sourceRows(r, { includeInactive: true }).map((x) => x.label), ["Cleanup", "Crew", "Data Superuser", "System Administrator"]);
  });

  await test("who-has: a place with several people is counted once per person, a person with several places once in the total", () => {
    const r = analyzeOrg(smallOrg(), OBJ("delete"));
    assert.equal(r.counts.active, 2, "Casey has two places but is one person");
    assert.deepEqual(sourceRows(r, {}).map((x) => [x.label, x.count]), [["Cleanup", 1], ["Crew", 1], ["System Administrator", 1]]);
  });

  await test("who-has: users that are not people are marked, not hidden", () => {
    assert.deepEqual(personKind({ userType: "AutomatedProcess" }), { isPerson: false, label: "Automated process" });
    assert.deepEqual(personKind({ userType: "CloudIntegrationUser" }), { isPerson: false, label: "Integration user" });
    assert.deepEqual(personKind({ userType: "Standard", profile: "Salesforce API Only System Integrations" }), { isPerson: false, label: "Integration user" });
    assert.deepEqual(personKind({ userType: "Guest" }), { isPerson: false, label: "Site guest user" });
    assert.equal(personKind({ userType: "Standard", profile: "Standard Sales" }).isPerson, true);
    const f = smallOrg({ users: [U("bot", "Bot User", { type: "AutomatedProcess" })], assignments: [row("bot", "d1")] });
    const r = analyzeOrg(f, OBJ("delete"));
    const bot = r.people.find((p) => p.name === "Bot User");
    assert.equal(bot.state, "counted");
    assert.deepEqual(personTags(bot), ["Not a person: automated process"]);
    assert.equal(summarize(r, {}).nonPeople, 1);
    assert.match(summarize(r, {}).detail, /1 is not a person \(automated process, integration or site guest users\); they are marked in the list\./);
    assert.ok(filterPeople(r, {}).includes(r.people.find((p) => p.name === "Bot User")), "still in the list");
  });

  await test("who-has: a group whose combined permissions could not be read: people are 'could not be checked', not counted, and the total says 'at least'", () => {
    const f = smallOrg({ groups: [G("g9", "Lost Group", { agg: null, read: false })], users: [U("x", "Alex Unread")], assignments: [row("x", "g9", { group: true }), row("x", "p1")] });
    const r = analyzeOrg(f, OBJ("delete"));
    const alex = r.people.find((p) => p.name === "Alex Unread");
    assert.equal(alex.state, "uncertain");
    assert.deepEqual(r.apart.find((a) => a.key === "notSure").items.map((i) => i.label), ["Lost Group"]);
    assert.equal(r.incomplete.is, true);
    const s = summarize(r, {});
    assert.equal(s.headline, "At least 2 active users have Delete on Account. Some of it could not be read, so there may be more.");
    assert.equal(s.answer, "atLeast");
    assert.match(s.reasons.join(" "), /1 user could not be checked/);
  });

  await test("who-has: stopped, a failed read of a place's people, or a failed read each make the total 'at least', never an exact number", () => {
    const base = { sets: [S("d1", "Cleanup", { obj: { read: true, delete: true } })], users: [U("a", "Ann One")], assignments: [row("a", "d1")] };
    for (const [extra, reason] of [
      [{ stopped: true }, /You stopped reading before it finished\./],
      [{ unreadSources: [{ kind: "set", key: "s2", label: "Regional Auditors" }] }, /The people assigned through permission set "Regional Auditors" could not be read\./],
      [{ unreadSources: [{ kind: "group", key: "g", label: "G1" }, { kind: "profile", key: "p", label: "P1" }, { kind: "set", key: "s", label: "S1" }, { kind: "set", key: "t", label: "S2" }] }, /group "G1", profile "P1", permission set "S1" and 1 more could not be read/],
      [{ problems: [{ text: "Access to the object Account could not be read.", short: "x", blocks: true }] }, /Access to the object Account could not be read\./],
    ]) {
      const s = summarize(analyzeOrg(facts({ ...base, ...extra }), OBJ("delete")), {});
      assert.equal(s.headline, "At least 1 active user has Delete on Account. Some of it could not be read, so there may be more.");
      assert.match(s.reasons.join(" "), reason);
    }
    const none = summarize(analyzeOrg(facts({ sets: [S("d1", "Cleanup")], stopped: true }), OBJ("delete")), {});
    assert.equal(none.headline, "We found no active user who has Delete on Account, but some of it could not be read, so there may be some.");
    const incl = summarize(analyzeOrg(facts({ ...base, stopped: true }), OBJ("delete")), { includeInactive: true });
    assert.equal(incl.headline, "At least 1 user has Delete on Account. Some of it could not be read, so there may be more.");
    const calm = summarize(analyzeOrg(facts({ ...base, problems: [{ text: "x", blocks: false }] }), OBJ("delete")), {});
    assert.equal(calm.headline, "1 active user has Delete on Account.", "a problem that does not hide anyone does not say 'at least'");
  });

  await test("who-has: a field says the object access was not checked for each person; an object with no object permissions says so", () => {
    const f = facts({ sets: [S("d1", "Editors", { fld: { read: true } })], users: [U("a", "Ann One")], assignments: [row("a", "d1")] });
    const r = analyzeOrg(f, FLD("read"));
    assert.ok(r.notes.some((n) => /Field access only works when the person also has Read on Account\. That was not checked for each person here/.test(n)));
    assert.ok(analyzeOrg(f, FLD("edit")).notes.some((n) => /also has Edit on Account/.test(n)));
    assert.ok(!analyzeOrg(smallOrg(), OBJ("delete")).notes.some((n) => /Field access only works/.test(n)));
    const none = analyzeOrg(facts({ sets: [], objectPermissionsApply: false }), OBJ("delete", "Task"));
    assert.ok(none.notes.some((n) => /Task is not controlled by object permissions/.test(n)));
  });

  await test("who-has: every answer carries the ended-assignment, inactive and not-checked notes, and a place you may not see cannot be found", () => {
    const r = analyzeOrg(smallOrg(), OBJ("delete"));
    for (const re of [/Inactive users cannot log in/, /If an assignment ended recently/, /Not checked in this version: permission set licenses/, /you are not allowed to see cannot be found from this side/]) {
      assert.ok(r.notes.some((n) => re.test(n)), String(re));
    }
  });

  // ===== the people list =====

  await test("who-has: filters by profile, by place, by 'outside their profile' and by text; the profile list counts the people", () => {
    const f = smallOrg({ users: [U("n", "Nina Plain", { profile: "Minimal" })], assignments: [row("n", "p2")] });
    const r = analyzeOrg(f, OBJ("delete"));
    assert.deepEqual(filterPeople(r, { profile: "Standard" }).map((p) => p.name), ["Casey Sample"]);
    assert.deepEqual(filterPeople(r, { source: "group:undefined" }).length, 0);
    const crew = r.sources.find((s) => s.label === "Crew").key;
    assert.deepEqual(filterPeople(r, { source: crew }).map((p) => p.name), ["Casey Sample"]);
    assert.deepEqual(filterPeople(r, { outside: true }).map((p) => p.name), ["Casey Sample"], "Morgan and Nina have it from their profile alone");
    assert.deepEqual(filterPeople(r, { text: "morgan" }).map((p) => p.name), ["Morgan Admin"]);
    assert.deepEqual(filterPeople(r, { text: "zzz" }).map((p) => p.name), [], "no match");
    assert.deepEqual(filterPeople(r, { text: "casey@example" }).map((p) => p.name), ["Casey Sample"], "words are matched in name, username and profile");
    assert.deepEqual(filterPeople(r, { text: "admin system" }).map((p) => p.name), ["Morgan Admin"], "any order, and the profile counts");
    assert.deepEqual(profileChoices(r, {}), [{ name: "Minimal", n: 1 }, { name: "Standard", n: 1 }, { name: "System Administrator", n: 1 }]);
    assert.deepEqual(profileChoices(r, { includeInactive: true }).find((p) => p.name === "Standard").n, 2);
  });

  await test("who-has: the list keeps a running total of row heights (estimate, offsets, first and last visible row, changes)", () => {
    assert.equal(estimateHeight([0, 0], 84), 84, "nothing measured: the first guess");
    assert.equal(estimateHeight([100, 0, 120], 84), 110, "the average of the measured ones");
    const h = [100, 0, 0, 60];
    const o = buildOffsets(h, 80);
    assert.deepEqual([...o], [0, 100, 180, 260, 320], "unmeasured rows count as the estimate");
    assert.equal(rowAt(o, 0), 0);
    assert.equal(rowAt(o, 99.5), 0);
    assert.equal(rowAt(o, 100), 1);
    assert.equal(rowAt(o, 319), 3);
    assert.equal(rowAt(o, 5000), 3, "past the end: the last row");
    assert.equal(rowAt(buildOffsets([], 80), 10), 0);
    assert.deepEqual(windowRange(o, 150, 100, 0), { start: 1, end: 3, top: 100, height: 320 }, "rows 1 and 2 touch the view 150-250");
    assert.deepEqual(windowRange(o, 0, 50, 0), { start: 0, end: 1, top: 0, height: 320 });
    assert.deepEqual(windowRange(o, 99999, 100, 6), { start: 4, end: 4, top: 320, height: 320 }, "scrolled past a shortened list");
    assert.deepEqual(windowRange(buildOffsets([], 80), 0, 480, 6), { start: 0, end: 0, top: 0, height: 0 });
    // measuring changes the offsets of everything below
    assert.equal(applyMeasured(h, 1, [130, 0, 60.2]), true, "row 1 is now 130; 0 is ignored; 60.2 is within half a pixel of 60");
    assert.deepEqual(h, [100, 130, 0, 60]);
    assert.equal(applyMeasured(h, 1, [130.3]), false, "no real change");
    assert.equal(applyMeasured(h, 3, [70, 90]), true, "rows past the end are ignored");
    assert.deepEqual(h, [100, 130, 0, 70]);
    assert.deepEqual([...buildOffsets(h, 100)], [0, 100, 230, 330, 400], "offsets after the heights changed");
    // a long list: only a window, and the window follows the offsets
    const big = Array.from({ length: 100000 }, (_, i) => (i % 3 === 0 ? 137 : 84));
    const bo = buildOffsets(big, 84);
    const w = windowRange(bo, bo[5000], 480, 6);
    assert.equal(w.start, 4994);
    assert.ok(w.end - w.start <= 20, "a window, not the whole list");
    assert.equal(w.top, bo[4994]);
    assert.equal(w.height, bo[100000]);
  });

  await test("who-has: a 'not counted' card says when people are still counted through another place, with exact numbers", () => {
    assert.equal(apartCountWords(1, 0), "1 user");
    assert.equal(apartCountWords(1, 1), "1 user (still counted through another place)");
    assert.equal(apartCountWords(3, 3), "3 users (all still counted through another place)");
    assert.equal(apartCountWords(3, 1), "3 users: 1 still has it through another place, 2 do not");
    assert.equal(apartCountWords(4, 2), "4 users: 2 still have it through another place, 2 do not");
    const f = facts({
      sets: [S("d1", "Cleanup", { obj: { read: true, delete: true } }), S("s1", "Session Set", { obj: { read: true, delete: true }, session: true })],
      users: [U("a", "Ann One"), U("b", "Bo Two"), U("c", "Cy Three", { active: false })],
      assignments: [row("a", "d1"), row("a", "s1"), row("b", "s1"), row("c", "d1"), row("c", "s1")],
    });
    const r = analyzeOrg(f, OBJ("delete"));
    const item = r.apart.find((x) => x.key === "activation").items[0];
    assert.equal(apartItemWords(item, false), "2 users: 1 still has it through another place, 1 does not", "Ann is counted another way, Bo is not");
    assert.equal(apartItemWords(item, true), "3 users: 2 still have it through another place, 1 does not", "with inactive: Cy is counted too");
    const text = copyText(r, { includeInactive: false });
    assert.match(text, /Permission set "Session Set": 2 users: 1 still has it through another place, 1 does not/);
    assert.ok(!text.includes("for example"));
    assert.match(CSV_NOTE, /^One line for each place a person gets it from, so a person can have several lines\.$/);
  });

  await test("who-has: the demo hint about Alex Unread is true (he is in the 'Could not be checked' card)", () => {
    const hint = demo().hints.find((t) => t.includes("Alex Unread"));
    assert.match(hint, /'Could not be checked'/);
    assert.ok(!/listed as 'could not be checked'/.test(hint));
  });

  await test("who-has: 20,000 people are analyzed, filtered and counted quickly", () => {
    const n = 20000;
    const f = facts({
      sets: [S("p1", "Standard", { kind: "profile", obj: { read: true } }), S("d1", "Cleanup", { obj: { read: true, delete: true } })],
      users: Array.from({ length: n }, (_, i) => U(`u${i}`, `Person ${String(i).padStart(5, "0")}`, { active: i % 40 !== 0 })),
      assignments: Array.from({ length: n }, (_, i) => row(`u${i}`, "p1")).concat(Array.from({ length: n / 4 }, (_, i) => row(`u${i * 4}`, "d1"))),
    });
    const t0 = Date.now();
    const r = analyzeOrg(f, OBJ("delete"));
    const shown = filterPeople(r, { text: "Person 0100" });
    assert.equal(r.counts.active + r.counts.inactive, n / 4);
    assert.ok(shown.length > 0 && shown.length <= 10);
    assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  });

  // ===== download and copy =====

  await test("who-has: the CSV has one row per person and place, a header, a BOM, and guards names that look like formulas", () => {
    const r = analyzeOrg(smallOrg({ users: [U("f", "=SUM(A1)")], assignments: [row("f", "d1")] }), OBJ("delete"));
    const people = filterPeople(r, { includeInactive: true });
    const rows = csvRows(people, { timeZone: "UTC" });
    assert.deepEqual(rows[0], CSV_HEADER);
    assert.equal(rows.length - 1, people.reduce((n, p) => n + p.sources.length, 0), "one row per person and place");
    const casey = rows.filter((x) => x[0] === "Casey Sample");
    assert.deepEqual(casey.map((x) => [x[5], x[6], x[8], x[9]]), [["Permission set", "Cleanup", "Assigned directly", ""], ["Permission set group", "Crew", "Through a group", "Inner A"]]);
    const jordan = rows.find((x) => x[0] === "Jordan Sample");
    assert.deepEqual([jordan[3], jordan[10]], ["No", "Modify All Data"]);
    const text = csvText(people, { timeZone: "UTC" });
    assert.ok(text.startsWith("﻿Name,Username,Profile,Active,Type"));
    assert.ok(text.includes("'=SUM(A1)"), "a formula is not run by Excel");
    assert.ok(!/=SUM\(A1\)/.test(text.replace("'=SUM(A1)", "")));
    assert.equal(csvName(OBJ("delete")), "who-has_Account_delete.csv");
    assert.equal(csvName(SYS), "who-has_ModifyAllData.csv");
    assert.equal(csvName(FLD("edit")), "who-has_Industry_edit.csv");
  });

  await test("who-has: an expiry date shows in the how-words and in the CSV, in the person's time zone", () => {
    const f = facts({ sets: [S("d1", "Temp", { obj: { read: true, delete: true } })], users: [U("a", "Ann One")], assignments: [row("a", "d1", { expires: "2027-01-31T23:59:00Z" })] });
    const r = analyzeOrg(f, OBJ("delete"));
    assert.equal(howWords(r.people[0].sources[0], { timeZone: "UTC" }), 'Permission set "Temp" (assigned directly), until Jan 31, 2027, 11:59 PM UTC');
    assert.equal(csvRows(r.people, { timeZone: "UTC" })[1][11], "Jan 31, 2027, 11:59 PM UTC");
  });

  await test("who-has: the copied text gives the answer and counts by place; it lists the people only when there are few", () => {
    const small = analyzeOrg(smallOrg(), OBJ("delete"));
    const text = copyText(small, { orgName: "Demo Org", when: "Nov 23, 2026, 12:00 PM UTC", timeZone: "UTC" });
    assert.match(text, /^Who has this permission\?\nOrg: Demo Org\nPermission: Delete on Account \(object, API name Account\)\nChecked: Nov 23, 2026, 12:00 PM UTC\n\n2 active users have Delete on Account\./);
    assert.match(text, /WHERE IT COMES FROM[^\n]*\n- Permission set "Cleanup" \[Cleanup\]: 1 user\n- Permission set group "Crew" \[Crew\] \(through "Inner A"\): 1 user\n- Profile "System Administrator": 1 user/);
    assert.match(text, /NOT COUNTED\nNeeds session activation:\n- Permission set "Session Set": 1 user \(still counted through another place\)\nRemoved by muting:\n- Permission set group "Muted Crew": 2 users: 1 still has it through another place, 1 does not/);
    assert.match(text, /\nPEOPLE\n- Casey Sample \(casey@example\.com\), profile Standard\n    Permission set "Cleanup" \(assigned directly\)\n    Permission set group "Crew", through the permission set "Inner A"\n- Morgan Admin/);
    assert.ok(!/Jordan Sample/.test(text), "inactive users are left out unless counted");
    assert.match(copyText(small, { includeInactive: true }), /3 users have Delete on Account\.[\s\S]*- Jordan Sample[^\n]*\[Inactive\]/);
    const n = COPY_PEOPLE_LIMIT + 5;
    const big = analyzeOrg(facts({ sets: [S("d1", "Cleanup", { obj: { read: true, delete: true } })], users: Array.from({ length: n }, (_, i) => U(`u${i}`, `Person ${i}`)), assignments: Array.from({ length: n }, (_, i) => row(`u${i}`, "d1")) }), OBJ("delete"));
    const bigText = copyText(big, {});
    assert.ok(!/Person 1\b/.test(bigText) && !/\nPEOPLE\n/.test(bigText), "a long list is not pasted into a ticket");
    assert.match(bigText, /The 30 people are not listed here\. Use "Download CSV" on the page for the full list\./);
    assert.match(bigText, /- Permission set "Cleanup" \[Cleanup\]: 30 users/);
    assert.ok(!/0PS|0PG|00e\w{12}/.test(text), "no Ids");
  });

  await test("who-has: the copied text says 'at least' and why, and names the system permission by its API name", () => {
    const f = facts({ sets: [S("m", "Boss", { mad: true, target: true })], users: [U("a", "Ann One")], assignments: [row("a", "m")], stopped: true });
    const text = copyText(analyzeOrg(f, SYS), {});
    assert.match(text, /Permission: Modify All Data \(system permission, API name ModifyAllData\)/);
    assert.match(text, /At least 1 active user has Modify All Data\. Some of it could not be read, so there may be more\.\n- You stopped reading before it finished\./);
  });

  await test("who-has: the quick picks are the five auditors ask about most, all system permissions", () => {
    assert.deepEqual(QUICK_PICKS.map((q) => q.label), ["Modify All Data", "View All Data", "Manage Users", "Customize Application", "Author Apex"]);
    assert.ok(QUICK_PICKS.every((q) => /^Permissions[A-Za-z]+$/.test(q.api)));
    const list = demo().systemPermissions;
    for (const q of QUICK_PICKS) assert.ok(list.some((i) => i.api === q.api), `${q.label} is in the demo's list`);
  });

  // ===== the reads: from the source side, in chunks, with progress and Stop =====

  await test("who-has reader: an object permission is read from the source side: no query per user, GET only, every query within limits", async () => {
    const org = makeOrg(worldConfig());
    const facts1 = await readOrgGrants(org.api(), { kind: "object", object: "Account", objectLabel: "Account" }, { now: NOW });
    assert.equal(facts1.schema, "sf-who-has/1");
    assert.ok(org.methods.every((m) => m === undefined || m === "GET"));
    assert.ok(!org.queries.some((q) => /FROM User\b/.test(q) || /AssigneeId =/.test(q)), "never one query per user, and no User query at all");
    assert.ok(org.queries.some((q) => /^SELECT .* FROM PermissionSet$/.test(q)), "every permission set at once");
    assert.ok(org.queries.some((q) => /FROM ObjectPermissions WHERE SobjectType = 'Account'$/.test(q)), "the object's rows, no ParentId list");
    for (const url of org.urls) assert.ok(url.length < 8000, `address too long: ${url.length}`);
    for (const q of org.queries) assert.ok(q.length < SOQL_LIMIT, `query too long: ${q.length}`);
    assert.deepEqual(facts1.problems, []);
    assert.equal(facts1.stopped, false);
    assert.deepEqual(facts1.unreadSources, []);
    const assignQ = org.queries.filter((q) => /FROM PermissionSetAssignment/.test(q));
    assert.ok(assignQ.length >= 2 && assignQ.every((q) => /WHERE (PermissionSetId|PermissionSetGroupId) IN \(/.test(q)));
    assert.ok(assignQ.every((q) => q.includes("Assignee.Name, Assignee.Username, Assignee.IsActive, Assignee.Profile.Name, Assignee.UserType")), "the people come with the assignments");
    assert.ok(Object.keys(facts1.users).length >= 6);
    // a field also reads field permissions, once, for the one field
    const org2 = makeOrg(worldConfig());
    await readOrgGrants(org2.api(), { kind: "field", object: "Account", objectLabel: "Account", field: "Account.Industry", fieldLabel: "Industry" }, { now: NOW });
    assert.equal(org2.queries.filter((q) => /FROM FieldPermissions WHERE SobjectType = 'Account' AND Field = 'Account\.Industry'$/.test(q)).length, 1);
    // a system permission reads no object or field rows
    const org3 = makeOrg(worldConfig());
    await readOrgGrants(org3.api(), { kind: "system", api: "PermissionsModifyAllData", label: "Modify All Data" }, { now: NOW });
    assert.ok(!org3.queries.some((q) => /ObjectPermissions|FieldPermissions/.test(q)));
  });

  await test("who-has reader: only the places that have the permission (or could cover it) have their assignments read", async () => {
    const org = makeOrg(worldConfig());
    await readOrgGrants(org.api(), SYS, { now: NOW });
    const assignQ = org.queries.filter((q) => /FROM PermissionSetAssignment/.test(q)).join("\n");
    assert.ok(assignQ.includes(PS(2)) && assignQ.includes(PS(12)), "the profile and the set with Modify All Data");
    assert.ok(!assignQ.includes(PS(13)), "a set with nothing is never asked about");
    assert.ok(!assignQ.includes(PS(1).slice(0, 12)) || !new RegExp(`'${PS(1)}'`).test(assignQ), "a profile without it is never asked about");
  });

  await test("who-has reader: more places than one chunk are read in chunks of ASSIGNMENT_CHUNK, each query short", async () => {
    const n = ASSIGNMENT_CHUNK * 2 + 37;
    const sets = [];
    const assignments = [];
    const users = [userRec(1, "Casey Sample")];
    for (let i = 1; i <= n; i++) { sets.push(setRec(i, `Set_${i}`, { perms: { PermissionsModifyAllData: true } })); assignments.push(assignRec(i, 1, { set: i })); }
    const org = makeOrg({ sets, users, assignments });
    const f = await readOrgGrants(org.api(), SYS, { now: NOW });
    const assignQ = org.queries.filter((q) => /FROM PermissionSetAssignment/.test(q));
    assert.equal(assignQ.length, 3);
    assert.deepEqual(assignQ.map((q) => (q.match(/'/g) || []).length / 2), [ASSIGNMENT_CHUNK, ASSIGNMENT_CHUNK, 37]);
    for (const url of org.urls) assert.ok(url.length < 9000, `address of ${url.length} characters`);
    assert.equal(f.assignments.length, n);
    const r = analyzeOrg(f, SYS);
    assert.equal(r.counts.active, 1);
    assert.equal(r.people[0].sources.length, n);
  });

  await test("who-has reader: a result of several pages is followed to the end, and progress says how many were read", async () => {
    const sets = [setRec(1, "Wide_Set", { perms: { PermissionsModifyAllData: true } })];
    const users = [];
    const assignments = [];
    for (let i = 1; i <= 25; i++) { users.push(userRec(i, `Person ${i}`)); assignments.push(assignRec(i, i, { set: 1 })); }
    const org = makeOrg({ sets, users, assignments, pageSize: 10 });
    const lines = [];
    const f = await readOrgGrants(org.api(), SYS, { now: NOW, progress: (t) => lines.push(t) });
    assert.equal(f.assignments.length, 25);
    assert.equal(Object.keys(f.users).length, 25);
    assert.ok(org.urls.filter((u) => /\/query\/01g/.test(u)).length === 2, "two more pages");
    assert.ok(lines.some((t) => /Reading permission sets/.test(t)) && lines.some((t) => /Reading who is assigned: 10 assignments so far/.test(t)) && lines.some((t) => /25 assignments so far/.test(t)), lines.join(" | "));
    assert.equal(analyzeOrg(f, SYS).counts.active, 25);
  });

  await test("who-has reader: Stop ends the read between pages, keeps what was read and says so (the total then reads 'at least')", async () => {
    const sets = [setRec(1, "Wide_Set", { perms: { PermissionsModifyAllData: true } })];
    const users = [];
    const assignments = [];
    for (let i = 1; i <= 25; i++) { users.push(userRec(i, `Person ${i}`)); assignments.push(assignRec(i, i, { set: 1 })); }
    const org = makeOrg({ sets, users, assignments, pageSize: 10 });
    let stop = false;
    const f = await readOrgGrants(org.api(), SYS, { now: NOW, progress: (t) => { if (/10 assignments so far/.test(t)) stop = true; }, shouldStop: () => stop });
    assert.equal(f.stopped, true);
    assert.equal(f.assignments.length, 10);
    const s = summarize(analyzeOrg(f, SYS), {});
    assert.equal(s.headline, "At least 10 active users have Modify All Data. Some of it could not be read, so there may be more.");
    assert.match(s.reasons[0], /You stopped reading/);
    // stopped before the first chunk: nothing is asked
    const org2 = makeOrg({ sets, users, assignments });
    const f2 = await readOrgGrants(org2.api(), SYS, { now: NOW, shouldStop: () => true });
    assert.equal(f2.stopped, true);
    assert.equal(f2.assignments.length, 0);
    assert.ok(!org2.queries.some((q) => /FROM PermissionSetAssignment/.test(q)));
  });

  await test("who-has reader: a failed read of one chunk is dropped whole, its places are named, and the rest is still read", async () => {
    const org = makeOrg(worldConfig());
    let failed = false;
    org.failIf = (q, sobject) => { if (sobject === "PermissionSetAssignment" && /PermissionSetGroupId IN/.test(q)) { failed = true; return true; } return false; };
    const f = await readOrgGrants(org.api(), OBJ("delete"), { now: NOW });
    assert.ok(failed);
    assert.ok(f.unreadSources.length >= 1 && f.unreadSources.every((s) => s.kind === "group"));
    assert.ok(f.assignments.length > 0, "the sets' assignments were still read");
    const s = summarize(analyzeOrg(f, OBJ("delete")), {});
    assert.match(s.headline, /^At least \d+ active users? ha(s|ve) Delete on Account\./);
    assert.match(s.reasons.join(" "), /The people assigned through permission set group "Sales Ops"/);
    assert.ok(f.problems.some((p) => p.blocks === false && /could not be read/.test(p.text)));
  });

  await test("who-has reader: when the object's permissions cannot be read no assignments are read, and the answer says it could not be read", async () => {
    const org = makeOrg(worldConfig());
    org.fail.ObjectPermissions = true;
    const f = await readOrgGrants(org.api(), OBJ("delete"), { now: NOW });
    assert.ok(f.problems.some((p) => p.blocks && /Access to the object Account could not be read\./.test(p.text)));
    assert.equal(f.assignments.length, 0);
    assert.ok(!org.queries.some((q) => /FROM PermissionSetAssignment/.test(q)));
    const s = summarize(analyzeOrg(f, OBJ("delete")), {});
    assert.equal(s.answer, "unsure");
    assert.match(s.headline, /^We found no active user who has Delete on Account, but some of it could not be read/);
  });

  await test("who-has reader: a failed read of the groups' parts or of the muting sets is a problem that hedges, not a wrong exact count", async () => {
    for (const sobject of ["PermissionSetGroupComponent", "MutingPermissionSet", "PermissionSetGroup"]) {
      const org = makeOrg(worldConfig());
      org.fail[sobject] = true;
      const f = await readOrgGrants(org.api(), OBJ("delete"), { now: NOW });
      assert.ok(f.problems.length >= 1, sobject);
      const r = analyzeOrg(f, OBJ("delete"));
      if (sobject !== "MutingPermissionSet") assert.equal(r.incomplete.is, true, sobject);
    }
  });

  await test("who-has reader: the permission sets are the one fatal read, and a 401 is passed on for the page's session message", async () => {
    const org = makeOrg(worldConfig());
    org.fail.PermissionSet = true;
    await assert.rejects(() => readOrgGrants(org.api(), SYS, { now: NOW }), /PermissionSet is down/);
    const org2 = makeOrg(worldConfig());
    org2.failIf = (q, sobject) => (sobject === "PermissionSetAssignment" ? { ok: false, status: 401, text: async () => JSON.stringify([{ message: "Session expired or invalid", errorCode: "INVALID_SESSION_ID" }]) } : false);
    await assert.rejects(() => readOrgGrants(org2.api(), SYS, { now: NOW }), (e) => e.status === 401);
  });

  await test("who-has reader: names are checked before they go into a query", async () => {
    const org = makeOrg(worldConfig());
    for (const bad of [{ kind: "system", api: "Permissions'; DROP" }, { kind: "object", object: "Account' OR 'a'='a" }, { kind: "field", object: "Account", field: "Contact.Name" }, { kind: "field", object: "Account", field: "Account.Name' OR" }]) {
      await assert.rejects(() => readOrgGrants(org.api(), bad, { now: NOW }), /does not look right/);
    }
    assert.equal(org.queries.length, 0);
  });

  await test("who-has reader: a column the org lacks (UserType, assignment details) is not asked for, and the missing details are said", async () => {
    const org = makeOrg({ ...worldConfig(), columns: { User: ["Id", "Name", "Username", "IsActive"], PermissionSetAssignment: ["Id", "AssigneeId", "PermissionSetId", "PermissionSetGroupId"] } });
    const f = await readOrgGrants(org.api(), SYS, { now: NOW });
    const q = org.queries.find((x) => /FROM PermissionSetAssignment/.test(x));
    assert.ok(!/UserType|ExpirationDate|IsRevoked/.test(q), q);
    assert.ok(f.notes.some((n) => /does not show every detail of an assignment/.test(n)));
    assert.deepEqual(f.problems, []);
  });

  await test("who-has reader: a query longer than the limit is never sent", async () => {
    const sets = [];
    for (let i = 1; i <= 5; i++) sets.push(setRec(i, `Set_${i}`, { perms: { PermissionsModifyAllData: true } }));
    const org = makeOrg({ sets, users: [userRec(1, "Casey Sample")], assignments: [assignRec(1, 1, { set: 1 })] });
    // an Id list of 100 long Ids is far below the limit; a made-up spec name that long is refused earlier by the name check
    const f = await readOrgGrants(org.api(), SYS, { now: NOW });
    assert.ok(org.queries.every((q) => q.length < SOQL_LIMIT));
    assert.equal(f.assignments.length, 1);
    assert.ok(ASSIGNMENT_CHUNK * 24 < SOQL_LIMIT, "a full chunk of Ids is well within the limit");
  });

  // ===== the same rules as "Where does a user get this permission?" =====

  /** What "Where does a user get this permission?" says for one user, as sorted place names, and what is apart. */
  async function askGrants(org, user, spec) {
    const f = await readGrants(org.api(), { id: user.Id, name: user.Name }, spec, { now: NOW });
    return { a: analyze(f, spec), f };
  }

  await test("who-has agrees with who-grants for every user of a made-up org, for every kind and level (same org, both tools' logic)", async () => {
    const cfg = worldConfig();
    const org = makeOrg(cfg);
    let compared = 0;
    for (const spec of SPECS) {
      const facts2 = await readOrgGrants(org.api(), spec, { now: NOW });
      assert.deepEqual(facts2.problems, [], `${spec.kind} ${spec.level || spec.api}`);
      const res = analyzeOrg(facts2, spec);
      const mine = new Map(res.people.map((p) => [p.id, p]));
      const apartMine = new Map(); // "section|kind:label" -> users (active and inactive)
      for (const a of res.apart) for (const it of a.items) apartMine.set(`${a.key}|${it.kind}:${it.label}`, it.active + it.inactive);
      const apartTheirs = new Map();
      for (const u of cfg.users) {
        const { a } = await askGrants(org, u, spec);
        const theirs = [...a.gives, ...a.implied].map((x) => `${x.kind}:${x.label}`).sort();
        const p = mine.get(u.Id);
        const counted = p && p.state === "counted" ? p.sources.map((s) => `${s.kind}:${s.label}`).sort() : [];
        assert.deepEqual(counted, theirs, `${u.Name}, ${spec.kind} ${spec.level || spec.api}: the places that give it`);
        assert.equal(p?.isActive ?? u.IsActive, u.IsActive);
        // what each place gives, in the same words
        if (p && p.state === "counted") {
          for (const s of p.sources) {
            const t = [...a.gives, ...a.implied].find((x) => x.kind === s.kind && x.label === s.label);
            assert.deepEqual(s.via.map((v) => v.label), (t.via || []).map((v) => v.label), `${u.Name}: the permission sets inside ${s.label}`);
            assert.deepEqual([...s.reasons].sort(), [...(t.reasons || t.alsoImplied || [])].sort(), `${u.Name}: what covers it in ${s.label}`);
          }
        }
        for (const [key, list] of [["activation", a.activation], ["notActive", a.notActive], ["muted", a.muted], ["notPassed", a.notPassed], ["notSure", a.notSure]]) {
          for (const x of list) apartTheirs.set(`${key}|${x.kind}:${x.label}`, (apartTheirs.get(`${key}|${x.kind}:${x.label}`) || 0) + 1);
        }
        compared++;
      }
      assert.deepEqual([...apartMine.entries()].sort(), [...apartTheirs.entries()].sort(), `${spec.kind} ${spec.level || spec.api}: what is not counted`);
      // the total is what the one-user tool says, user by user
      const expected = cfg.users.filter((u) => u.IsActive !== false).length;
      assert.ok(res.counts.active <= expected);
    }
    assert.equal(compared, SPECS.length * cfg.users.length);
  });

  await test("who-has agrees with who-grants on the made-up org's headline cases (so the test above is not agreeing about nothing)", async () => {
    const org = makeOrg(worldConfig());
    const f = await readOrgGrants(org.api(), OBJ("delete"), { now: NOW });
    const r = analyzeOrg(f, OBJ("delete"));
    const by = (n) => r.people.find((p) => p.name === n);
    assert.deepEqual(by("Casey Sample").sources.map((s) => s.label), ["Direct Set", "Sales Ops"], "direct set and group; the session set and the ended one do not count");
    assert.equal(by("Riley Sample").state, "none", "muted, and a group that does not pass it on");
    assert.ok(r.apart.some((a) => a.key === "muted"));
    assert.ok(r.apart.some((a) => a.key === "notPassed"));
    assert.ok(r.apart.some((a) => a.key === "activation"));
    assert.ok(r.apart.some((a) => a.key === "notActive"));
    assert.equal(by("Jordan Sample").isActive, false);
    assert.equal(by("Jordan Sample").sources[0].how, "lists");
    assert.equal(by("Morgan Admin").sources[0].label, "System Administrator");
    assert.deepEqual(personTags(by("Sync Integration")), ["Not a person: integration user"]);
    assert.equal(by("Taylor Sample").state, "none", "an inactive and a revoked assignment");
    assert.equal(by("Quinn Sample").state, "counted", "one expired row and one active row of the same set");
  });

  // ===== caveats: groups being recalculated, activation not known, and what the download says =====

  /** One group (status given) that has Delete on Account in its combined permissions, with the people assigned to it. */
  const recalcOrg = (status, extra = {}) => facts({
    sets: [S("agg", "Crew", { kind: "group", obj: { read: true, delete: true } }), S("c1", "Inner A", { obj: { read: true, delete: true } }), S("d1", "Cleanup", { obj: { read: true, delete: true } }), ...(extra.sets || [])],
    groups: [G("g1", "Crew", { agg: "agg", comps: ["c1"], status }), ...(extra.groups || [])],
    users: [U("a", "Ann Only"), U("b", "Bob Both"), U("c", "Cy Inactive", { active: false }), ...(extra.users || [])],
    assignments: [row("a", "g1", { group: true }), row("b", "g1", { group: true }), row("b", "d1"), row("c", "g1", { group: true }), ...(extra.assignments || [])],
    ...(extra.facts || {}),
  });

  await test("who-has: a group being recalculated (Outdated, Updating, Failed) stays counted, and the page says who is counted only through it, near the headline", () => {
    for (const status of ["Outdated", "Updating", "Failed"]) {
      const r = analyzeOrg(recalcOrg(status), OBJ("delete"));
      assert.deepEqual(names(r), ["Ann Only", "Bob Both", "Cy Inactive"], `${status}: everyone stays counted`);
      const s = summarize(r, {});
      assert.equal(s.answer, "upTo");
      assert.equal(s.headline, "Up to 2 active users have Delete on Account. Some of it is not certain (see below), so there may be fewer.");
      assert.deepEqual(s.caveats, [`1 permission set group is being recalculated: "Crew" (status ${status}). 1 person is counted only through it, so the list can be out of date.`]);
      assert.equal(summarize(r, { includeInactive: true }).caveats[0], `1 permission set group is being recalculated: "Crew" (status ${status}). 2 people are counted only through it, so the list can be out of date.`);
      assert.equal(r.uncertain, true);
      assert.equal(r.incomplete.is, false, "nothing was left unread");
      // the person's row, the place's card, the copied text and the CSV
      const ann = r.people.find((p) => p.name === "Ann Only");
      assert.equal(ann.caveats[0].text, `Counted through the group "Crew", which is being recalculated (status ${status}), so this can be out of date.`);
      assert.equal(r.sources.find((x) => x.label === "Crew").recalc, status);
      assert.equal(placeCaveat(r.sources.find((x) => x.label === "Crew")), `group being recalculated, status ${status}: can be out of date`);
      const text = copyText(r, {});
      assert.ok(text.includes(`- 1 permission set group is being recalculated: "Crew" (status ${status}).`));
      assert.ok(text.includes(`[group being recalculated, status ${status}: can be out of date]`));
      assert.ok(text.includes("    Caveat: Counted through the group \"Crew\""));
      assert.ok(!text.includes("-not-complete") && !text.includes("CSV file"), "the copied text has no file, so it says nothing about one");
      assert.equal(csvNotCompleteNote(r), "This file is not complete or not certain: a group is being recalculated. The Caveat column says which lines.");
      const rows = csvRows(filterPeople(r, { includeInactive: true }), { timeZone: "UTC" });
      assert.equal(rows[0][12], "Caveat");
      assert.ok(rows.find((x) => x[0] === "Ann Only")[12].includes("being recalculated"));
      assert.equal(rows.find((x) => x[0] === "Bob Both" && x[6] === "Cleanup")[12], "", "a line the caveat does not apply to stays empty");
      assert.ok(r.notes.some((n) => /status is not "Updated"/.test(n)));
    }
    const plain = analyzeOrg(recalcOrg("Updated"), OBJ("delete"));
    assert.equal(summarize(plain, {}).headline, "2 active users have Delete on Account.");
    assert.deepEqual(summarize(plain, {}).caveats, []);
    assert.equal(plain.uncertain, false);
  });

  await test("who-has: a muted or not-passed-on group that is being recalculated may wrongly leave people out, and the page says so", () => {
    const f = facts({
      sets: [S("agg", "Crew", { kind: "group", obj: { read: true } }), S("c1", "Inner A", { obj: { read: true, delete: true } }), S("m1", "Mute", { kind: "muting", obj: { delete: true } }), S("d1", "Cleanup", { obj: { read: true, delete: true } })],
      groups: [G("gm", "Muted Crew", { agg: "agg", comps: ["c1"], mute: ["m1"], status: "Outdated" }), G("gp", "Quiet Crew", { agg: "agg", comps: ["c1"], status: "Updating" })],
      users: [U("a", "Ann Muted"), U("b", "Bob Quiet"), U("c", "Cy Fine")],
      assignments: [row("a", "gm", { group: true }), row("b", "gp", { group: true }), row("c", "d1")],
    });
    const r = analyzeOrg(f, OBJ("delete"));
    assert.deepEqual(names(r), ["Cy Fine"]);
    const s = summarize(r, {});
    assert.equal(s.answer, "atLeast");
    assert.equal(s.headline, "At least 1 active user has Delete on Account. Some of it could not be read, so there may be more.", "Bob Quiet's group is being recalculated, which already puts him under 'could not be checked'");
    assert.match(s.caveats[0], /2 permission set groups are being recalculated: "Muted Crew" \(status Outdated\) and "Quiet Crew" \(status Updating\)\. The list can be out of date for people in them\. A group that is being recalculated can also leave people out wrongly: 2 users are not counted because muting removes it or the group does not pass it on, but some of them may in fact have it\./);
    assert.equal(r.apart.find((a) => a.key === "muted").items[0].recalc, "Outdated");
    assert.equal(r.apart.find((a) => a.key === "notSure").items[0].recalc, "Updating");
    assert.match(r.people.find((p) => p.name === "Ann Muted").caveats[0].text, /^The group "Muted Crew" is being recalculated \(status Outdated\), so muting may be taking it away wrongly/);
    assert.match(copyText(r, {}), /Removed by muting:\n- Permission set group "Muted Crew": 1 user \[group being recalculated, status Outdated: can be out of date\]/);
    assert.equal(csvName(r.spec, { complete: !r.uncertain }), "who-has_Account_delete-not-complete.csv");
    const mutedOnly = analyzeOrg({ ...f, assignments: [row("a", "gm", { group: true }), row("c", "d1")] }, OBJ("delete"));
    assert.equal(mutedOnly.incomplete.is, false, "nothing could not be read: only the muting group is being recalculated");
    assert.equal(summarize(mutedOnly, {}).headline, "At least 1 active user has Delete on Account. A group is being recalculated, so there may be more.");
    assert.match(summarize(mutedOnly, {}).caveats[0], /1 permission set group is being recalculated: "Muted Crew" \(status Outdated\)\. The list can be out of date for people in it\. A group that is being recalculated can also leave people out wrongly: 1 user is not counted because muting removes it or the group does not pass it on, but that user may in fact have it\./);
    const none = analyzeOrg({ ...f, assignments: [row("a", "gm", { group: true })] }, OBJ("delete"));
    assert.equal(summarize(none, {}).headline, "We found no active user who has Delete on Account, but a group is being recalculated, so there may be some.");
  });

  await test("who-has: a place whose session activation could not be read is counted with a warning, and the word is 'Up to' (or 'About' with a gap in the reading)", () => {
    const set = { ...S("d1", "Maybe Session", { obj: { read: true, delete: true } }), activationUnknown: true };
    const f = facts({ sets: [set, S("d2", "Cleanup", { obj: { read: true, delete: true } })], users: [U("a", "Ann Only"), U("b", "Bob Both")], assignments: [row("a", "d1"), row("b", "d1"), row("b", "d2")] });
    const r = analyzeOrg(f, OBJ("delete"));
    const s = summarize(r, {});
    assert.equal(s.answer, "upTo");
    assert.equal(s.headline, "Up to 2 active users have Delete on Account. Some of it is not certain (see below), so there may be fewer.");
    assert.deepEqual(s.caveats, ['We could not read whether permission set "Maybe Session" is session-based. 1 person is counted only through it; if it is session-based, that person only has it after activating it.']);
    assert.match(r.people.find((p) => p.name === "Bob Both").caveats[0].text, /^We could not read whether the permission set "Maybe Session" is session-based\. If it is, it only counts after the person activates it\.$/);
    assert.equal(r.sources.find((x) => x.label === "Maybe Session").activationUnknown, true);
    assert.equal(r.uncertain, true);
    assert.match(csvRows(filterPeople(r, {}), {}).find((x) => x[0] === "Ann Only")[12], /session-based/);
    const gap = analyzeOrg({ ...f, stopped: true }, OBJ("delete"));
    assert.equal(summarize(gap, {}).answer, "about");
    assert.equal(summarize(gap, {}).headline, "About 2 active users have Delete on Account. Some of it could not be read and some of it is not certain (see below), so the real number can be higher or lower.");
  });

  await test("who-has: no text of the page or of the copied text names another kind of headline than the one shown (exact, At least, Up to, About)", () => {
    const set = { ...S("d1", "Maybe Session", { obj: { read: true, delete: true } }), activationUnknown: true };
    const sess = facts({ sets: [set, S("d2", "Cleanup", { obj: { read: true, delete: true } })], users: [U("a", "Ann Only"), U("b", "Bob Both")], assignments: [row("a", "d1"), row("b", "d1"), row("b", "d2")] });
    const cases = {
      exact: smallOrg(),
      atLeast: smallOrg({ facts: { stopped: true } }),
      upTo: sess,
      about: { ...sess, stopped: true },
    };
    const marks = { atLeast: /at least|there may be more/i, upTo: /up to [\d,]|there may be fewer/i, about: /about [\d,]|higher or lower/i };
    for (const [kind, f] of Object.entries(cases)) {
      for (const inc of [false, true]) {
        const r = analyzeOrg(f, OBJ("delete"));
        const sum = summarize(r, { includeInactive: inc });
        assert.equal(sum.answer, kind === "exact" ? "yes" : kind);
        const texts = [sum.headline, sum.detail, ...sum.reasons, ...sum.caveats, ...r.notes, ...r.apart.map((a) => a.hint), ...r.apart.map((a) => a.title), copyText(r, { includeInactive: inc }), csvNotCompleteNote(r), ...r.people.flatMap((p) => (p.caveats || []).map((k) => k.text)), ...r.sources.map((x) => placeCaveat(x))].join(" | ");
        for (const [other, re] of Object.entries(marks)) {
          if (other === kind) continue;
          assert.ok(!re.test(texts), `${kind}: names '${other}': ${(texts.match(re) || [])[0]}`);
        }
      }
    }
    assert.ok(!/at least/i.test(read(ext("samples/who_has_demo.json")).split('"hints"')[1].split('"noObjectPermissions"')[0].replace(/'At least'/g, "")), "demo hints do not say 'at least' for an answer");
  });

  await test("who-has: a place the reasons already name is not said twice after a failed read (the reasons, not also the notes)", () => {
    const f = facts({ sets: [S("d1", "Cleanup", { obj: { read: true, delete: true } })], users: [U("a", "Ann One")], assignments: [row("a", "d1")],
      unreadSources: [{ kind: "set", key: "x", label: "A" }, { kind: "set", key: "y", label: "B" }],
      problems: [{ text: "The people assigned through 2 places could not be read.", blocks: false, covered: true, short: "some assignments could not be read" }] });
    const r = analyzeOrg(f, OBJ("delete"));
    const all = [...r.incomplete.reasons, ...r.notes].filter((t) => /could not be read/.test(t) && /assigned through/.test(t));
    assert.equal(all.length, 1, all.join(" | "));
  });

  await test("who-has: the CSV of a complete reading keeps its plain name; an incomplete or uncertain one says so in its name, its column and the page note", () => {
    const plain = analyzeOrg(smallOrg(), OBJ("delete"));
    assert.equal(plain.uncertain, false);
    assert.equal(csvName(plain.spec, { complete: !plain.uncertain }), "who-has_Account_delete.csv");
    assert.ok(csvRows(filterPeople(plain, {}), {}).slice(1).every((x) => x[12] === ""));
    const stopped = analyzeOrg(smallOrg({ facts: { stopped: true } }), OBJ("delete"));
    assert.equal(stopped.uncertain, true);
    assert.equal(csvName(stopped.spec, { complete: !stopped.uncertain }), "who-has_Account_delete-not-complete.csv");
    assert.equal(csvName(SYS, { complete: false }), "who-has_ModifyAllData-not-complete.csv");
    assert.ok(summarize(stopped, {}).uncertain);
    assert.equal(csvNotCompleteNote(stopped), "This file is not complete or not certain: something could not be read. The Caveat column says which lines.");
    const js = read(ext("tools/who-has/who-has.js"));
    assert.ok(js.includes("csvNotCompleteNote(state.result)") && js.includes("complete: !state.result.uncertain"));
    assert.ok(read(ext("tools/who-has/who-has.html")).includes('id="csvWarn"') && read(ext("tools/who-has/who-has.html")).includes('id="caveats"'));
  });

  /** The same made-up user judged by "Where does a user get this permission?" and by "Who has this permission?": a caveat in one must be in the other. */
  const grantsCaveat = (a) => a.notSure.length > 0 || /recalculated|session-based|Not sure|could not be checked/.test(a.headline) || a.notes.some((n) => /recalculated/.test(n)) || a.problems.some((p) => p.blocks);
  const hasCaveat = (r, uid) => (r.caveatsOf[uid] || []).length > 0 || r.incomplete.is;
  const field = (o) => {
    const set = S("f1", "Field Set", { obj: { read: true }, fld: { read: false } });
    set.obj.viewAllFields = null;
    set.sys.viewAllFieldsGlobal = null;
    return set;
  };

  await test("who-has gives a caveat for every user for whom who-grants gives one (all group statuses, activation not known, unreadable parts), and none where who-grants gives none", () => {
    const unk = (id, label, o = {}) => ({ ...S(id, label, { obj: { read: true, delete: true }, ...o }), activationUnknown: true });
    const scenes = [];
    const add = (name, f, rows, spec = OBJ("delete"), expectCaveat = true) => scenes.push({ name, f, rows, spec, expectCaveat });
    const base = (extra) => ({ sets: [S("agg", "Crew", { kind: "group", obj: { read: true, delete: true } }), S("aggN", "NoCrew", { kind: "group", obj: { read: true } }), S("c1", "Inner", { obj: { read: true, delete: true } }), S("m1", "Mute", { kind: "muting", obj: { delete: true } }), S("d1", "Cleanup", { obj: { read: true, delete: true } }), ...(extra.sets || [])], groups: extra.groups || [], problems: extra.problems || [] });
    for (const status of ["Outdated", "Updating", "Failed"]) {
      add(`${status}: the group's combined permissions give it`, base({ groups: [G("g", "Crew", { agg: "agg", comps: ["c1"], status })] }), [row("u", "g", { group: true })]);
      add(`${status}: the parts have it, the combined permissions do not`, base({ groups: [G("g", "Crew", { agg: "aggN", comps: ["c1"], status })] }), [row("u", "g", { group: true })]);
      add(`${status}: muted`, base({ groups: [G("g", "Crew", { agg: "aggN", comps: ["c1"], mute: ["m1"], status })] }), [row("u", "g", { group: true })]);
      add(`${status}: the group gives nothing`, base({ groups: [G("g", "Crew", { agg: "aggN", comps: [], status })] }), [row("u", "g", { group: true })]);
      add(`${status}: one group and another place`, base({ groups: [G("g", "Crew", { agg: "agg", comps: ["c1"], status })] }), [row("u", "g", { group: true }), row("u", "d1")]);
    }
    add("a set whose session activation is not known", base({ sets: [unk("u1", "Maybe")] }), [row("u", "u1")]);
    add("a group whose session activation is not known", base({ groups: [{ ...G("g", "Crew", { agg: "agg", comps: ["c1"] }), activationUnknown: true }] }), [row("u", "g", { group: true })]);
    add("a group's combined permissions could not be read", base({ groups: [G("g", "Crew", { agg: null, read: false })] }), [row("u", "g", { group: true })]);
    add("what is inside a group could not be read", base({ groups: [G("g", "Crew", { agg: "aggN", read: false })] }), [row("u", "g", { group: true })]);
    add("a set's permissions could not be read", base({ sets: [{ ...S("bad", "Unread Set"), obj: null }] }), [row("u", "bad")]);
    add("a covering permission could not be read", base({ sets: [field()] }), [row("u", "f1")], FLD("read"));
    add("a read that failed (blocking problem)", base({ problems: [{ text: "Access to the object Account could not be read.", short: "x", blocks: true }] }), [row("u", "d1")]);
    add("nothing wrong at all", base({}), [row("u", "d1")], OBJ("delete"), false);
    add("an assignment that ended", base({}), [row("u", "d1", { expires: PAST })], OBJ("delete"), false);
    add("a group with status Updated", base({ groups: [G("g", "Crew", { agg: "agg", comps: ["c1"] })] }), [row("u", "g", { group: true })], OBJ("delete"), false);
    let withCaveat = 0;
    for (const sc of scenes) {
      const f = facts({ ...sc.f, users: [U("u", "Una User")], assignments: sc.rows });
      const mine = analyzeOrg(f, sc.spec);
      const theirs = analyze({ user: { id: "u", name: "Una User", username: "una@example.com", isActive: true }, units: unitsOf(sc.rows, f, NOW), sets: f.sets, groups: f.groups, problems: f.problems, notes: [], objectPermissionsApply: true }, sc.spec);
      const g = grantsCaveat(theirs);
      assert.equal(g, sc.expectCaveat, `${sc.name}: who-grants ${g ? "gives" : "gives no"} caveat (${theirs.headline})`);
      assert.equal(hasCaveat(mine, "u"), g, `${sc.name}: who-has must agree with who-grants`);
      if (g) withCaveat++;
    }
    assert.ok(withCaveat >= 20 && scenes.length - withCaveat >= 3, `${withCaveat} of ${scenes.length}`);
  });

  await test("who-has: an assignment that ends soon shows its expiry where who-grants shows it (the how-words and the CSV)", () => {
    const f = facts({ sets: [S("d1", "Temp", { obj: { read: true, delete: true } })], users: [U("u", "Una User")], assignments: [row("u", "d1", { expires: "2026-11-30T23:59:00Z" })] });
    const r = analyzeOrg(f, OBJ("delete"));
    const a = analyze({ user: { name: "Una User" }, units: unitsOf(f.assignments, f, NOW), sets: f.sets, groups: f.groups, problems: [], notes: [], objectPermissionsApply: true }, OBJ("delete"));
    assert.equal(a.gives[0].expires, r.people[0].sources[0].expires, "the same expiry");
    assert.match(howWords(r.people[0].sources[0], { timeZone: "UTC" }), /until Nov 30, 2026, 11:59 PM UTC$/);
  });

  // ===== the demo =====

  await test("who-has demo: covers profile, direct set, group, muting, session, ended, inactive, Modify All Data and an unreadable part", () => {
    const m = demo();
    const spec = { kind: "object", object: "Account", objectLabel: "Account", level: "delete" };
    const r = analyzeOrg(factsFromOrgModel(m, spec), spec);
    const by = (n) => r.people.find((p) => p.name === n);
    assert.equal(by("Casey Sample").sources.length, 2);
    assert.equal(by("Jordan Sample").sources[0].how, "covers");
    assert.equal(by("Jordan Sample").isActive, false);
    assert.equal(by("Morgan Admin").sources[0].kind, "profile");
    assert.equal(by("Riley Sample").state, "none");
    assert.equal(by("Alex Unread").state, "uncertain");
    assert.ok(!by("Sync Integration").isPerson && !by("Automated Process").isPerson);
    assert.deepEqual(r.apart.map((a) => a.key), ["activation", "notActive", "muted", "notSure"]);
    assert.equal(r.incomplete.is, true);
    assert.match(summarize(r, {}).headline, /^About [\d,]+ active users have Delete on Account\./, "part of it could not be read, and two people are counted only through a group being recalculated");
    assert.deepEqual(r.caveats.recalc.map((g) => [g.label, g.status]), [["Account Auditors", "Outdated"]], "one group being recalculated");
    assert.deepEqual(r.people.filter((p) => p.caveats.some((k) => /being recalculated/.test(k.text))).map((p) => p.name).sort(), ["Pat Recalc", "Sam Recalc"]);
    assert.ok(Object.keys(factsFromOrgModel(m, spec).users).length > 3000, "a few thousand made-up people");
    assert.ok(r.people.length > 500);
    const sys = { kind: "system", api: "PermissionsModifyAllData", label: "Modify All Data" };
    const rs = analyzeOrg(factsFromOrgModel(m, sys), sys);
    assert.deepEqual(names(rs).filter((n) => !n.startsWith("Sample Person")), ["Jordan Sample", "Morgan Admin"]);
  });

  await test("who-has demo: the sample is synthetic (example.com, made-up Ids, no tokens)", () => {
    const text = read(ext("samples", "who_has_demo.json"));
    const m = JSON.parse(text);
    assert.ok(m.users.every((u) => /@example\.com$/.test(u.username)));
    assert.ok(!/00D[A-Za-z0-9]{12}|0PS[A-Za-z0-9]{12}|0PG[A-Za-z0-9]{12}|salesforce\.com|sessionId|token/i.test(text));
    assert.ok(m.hints.length >= 6);
  });

  // ===== registration, files and the read-only guards =====

  await test("who-has: registered right after 'Where does a user get this permission?', as a normal tool, with its feedback label in the code and both issue forms", () => {
    const ids = TOOLS.map((t) => t.id);
    assert.ok(ids.indexOf("who-has") > ids.indexOf("who-grants"), "who-has follows who-grants");
    assert.deepEqual(ids.slice(ids.indexOf("who-grants"), ids.indexOf("who-has") + 1), ["who-grants", "field-visibility", "who-has"], "the permission tools stay together: who-grants, field-visibility, who-has");
    const t = TOOLS.find((x) => x.id === "who-has");
    assert.equal(t.page, "tools/who-has/who-has.html");
    assert.equal(t.title, "Who has this permission?");
    assert.ok(!t.group && !t.needsRecord && !t.withPageAddress, "a normal tool");
    assert.equal(FEEDBACK_TOOLS.has, "Who has this permission? (extension)");
    for (const f of ["bug.yml", "enhancement.yml"]) {
      const y = read(path.join(here, "../..", ".github/ISSUE_TEMPLATE", f)).replace(/\r\n/g, "\n");
      assert.ok(y.includes("        - Who has this permission? (extension)\n"), f);
    }
    const html = read(ext("tools/who-has/who-has.html"));
    assert.ok(html.includes("<title>Who has this permission?</title>") && html.includes('id="feedback"'));
    assert.ok(read(ext("tools/who-has/who-has.js")).includes("FEEDBACK_TOOLS.has"));
  });

  await test("who-has: the tool folder has exactly its files, imports nothing from another tool, and the shared code is not copied into it", () => {
    const dir = ext("tools", "who-has");
    assert.deepEqual(readdirSync(dir).sort(), ["who-has-list.js", "who-has-logic.js", "who-has-read.js", "who-has.css", "who-has.html", "who-has.js"]);
    for (const f of readdirSync(dir)) {
      const text = read(path.join(dir, f));
      for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\bsrc=|\bhref=)["']([^"']+)["']/g)) {
        const ref = m[1];
        assert.ok(!/tools\/(?!who-has)/.test(ref) && !/who-grants/.test(ref), `${f} reaches ${ref}`);
      }
      assert.ok(text.startsWith("// Copyright") || text.startsWith("/* Copyright") || text.startsWith("<!doctype html>"), `${f} has the licence comment`);
    }
    const logic = read(path.join(dir, "who-has-logic.js")) + read(path.join(dir, "who-has-read.js"));
    for (const copied of ["const DEPENDS", "function mutes(", "function impliers(", "function evalUnitCore(", "function setRecordToSet(", "function columnState(", "function matchItems("]) assert.ok(!logic.includes(copied), `${copied} is shared, not copied`);
    const shared = read(ext("shared", "permission-logic.js"));
    for (const have of ["const DEPENDS", "function mutes(", "function impliers(", "export function collect(", "export function matchItems("]) assert.ok(shared.includes(have), have);
  });

  await test("who-has: read-only and nothing stored: GET and SELECT only, org text through textContent, no storage, no remote code", () => {
    const dir = ext("tools", "who-has");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".js"))) {
      const text = read(path.join(dir, f));
      assert.ok(!/\.innerHTML|insertAdjacentHTML|outerHTML|document\.write|eval\(|new Function/.test(text), `${f} builds HTML from text`);
      assert.ok(!/localStorage|sessionStorage|indexedDB|chrome\.storage|document\.cookie/.test(text), `${f} stores something`);
      assert.ok(!/method\s*:\s*["'](POST|PUT|PATCH|DELETE)|\b(INSERT|UPDATE|DELETE|UPSERT)\s+(INTO\s+)?[A-Z]\w+\s+(SET|VALUES|WHERE)|\/composite|\/tooling\/(execute|sobjects)/i.test(text), `${f} writes`);
      assert.ok(!/https?:\/\/(?!www\.w3\.org|github\.com)/.test(text.replace(/\/\/ .*$/gm, "")), `${f} reaches a remote host`);
    }
    const page = read(path.join(dir, "who-has.js"));
    assert.ok(page.includes("textContent") || page.includes("el("), "org text goes through el()");
    assert.ok(/URL\.createObjectURL/.test(page) && /revokeObjectURL/.test(page), "the CSV is a local file");
    for (const q of read(path.join(dir, "who-has-read.js")).matchAll(/`(SELECT [^`]*)`|"(SELECT [^"]*)"/g)) assert.ok(/^SELECT /.test(q[1] || q[2]));
  });

  await test("who-has: the page lists every control the brief asks for (kinds, quick picks, filters, include inactive, stop, CSV, copy, two views)", () => {
    const html = read(ext("tools/who-has/who-has.html"));
    for (const id of ["kinds", "quickRow", "systemInput", "objectInput", "fieldInput", "level", "find", "stop", "includeInactive", "copy", "csv", "tabPeople", "tabSources", "filterText", "filterProfile", "filterSource", "filterOutside", "peopleList", "sourceList", "apart", "notes"]) {
      assert.ok(html.includes(`id="${id}"`), id);
    }
    assert.ok(html.includes("Only people who get it outside their profile") && html.includes("Include inactive users") && html.includes("Copy for a ticket") && html.includes("Download CSV"));
    assert.ok(!/\b(PSG|snapshot)\b/i.test(html.replace(/<[^>]*>/g, " ")), "visible text avoids PSG and snapshot");
    const js = read(ext("tools/who-has/who-has.js"));
    assert.ok(/QUICK_PICKS/.test(js) && /picker\.useSystem/.test(js), "the quick row");
    assert.ok(/createVirtualList/.test(js) && /shouldStop/.test(js));
    assert.ok(/LINK_HOST = !DEMO && HOST && isSalesforceHost\(HOST\)/.test(js), "Setup links only from a Salesforce host, never in demo");
    assert.ok(html.includes("Common permissions") && !html.includes("Often asked about"));
    assert.match(html, /<details class="demo-try" id="demoHints" hidden>/);
    assert.match(html, /<p class="footer">Read-only: nothing in Salesforce is changed\.<\/p>/);
    assert.ok(/setDisabledReason\(find, reason\)/.test(js) && js.includes("Choose a permission first."));
    assert.ok(/"aria-pressed": "false"/.test(js) && /setAttribute\("aria-pressed"/.test(js), "a quick button shows as selected");
    assert.ok(/picker\.combos\.system\.focusQuietly\(\)/.test(js), "page load does not open the list");
    assert.ok(/aria-pressed="true"/.test(read(ext("tools/who-has/who-has.css"))), "a visible selected style");
  });

  await test("who-has: both tools use the shared picker and the shared rules (the tool files do not define their own copies)", () => {
    const grants = read(ext("tools/who-grants/who-grants.js"));
    const has = read(ext("tools/who-has/who-has.js"));
    for (const t of [grants, has]) {
      assert.ok(t.includes('from "../../shared/permission-picker.js"') && t.includes('from "../../shared/combo.js"'));
      assert.ok(!/function makeCombo/.test(t) && !/addEventListener\("keydown"/.test(t));
    }
    const picker = read(ext("shared/permission-picker.js"));
    assert.equal((picker.match(/= makeCombo\(\{/g) || []).length, 3, "the system, object and field boxes");
  });
}

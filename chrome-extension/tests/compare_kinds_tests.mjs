// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for issue 142: "Compare profiles, permission sets or groups". The page looks at permission set groups (the
// default), single permission sets or profiles; both sides are always the same kind. Everything here is made up.
// Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { toCsv } from "../shared/csv.js";
import {
  listPermissionSets, listProfiles, takeKindSnapshot, validateSnapshot, ACCEPTED_SCHEMAS, SNAPSHOT_SCHEMA,
} from "../tools/compare-groups/compare-groups-read.js";
import {
  compareSnapshots, areaSummary, cellInfo, powerfulAccess, reportModel, toRows, sameGroupOnBothSides, isHiddenPick, isTypedNotPicked, TYPED_NOT_PICKED_REASON, sideNames, connectFailureText, sectionHelp, showLabel, filterRows,
} from "../tools/compare-groups/compare-groups-logic.js";
import { oneGroup, oneSentence, oneAreaSummary, onePowerful, oneToRows, oneReportModel, oneAreasOf } from "../tools/compare-groups/compare-groups-one-logic.js";
import { buildReport, buildOneReport, reportFileText, serializeNode } from "../tools/compare-groups/compare-groups-report.js";
import { kindOf, kindWords, pageTexts, decorateList, duplicateLabels, PROFILE_NOT_COMPARED } from "../tools/compare-groups/compare-groups-kinds.js";
import { sourcesState, sourcesGapLine } from "../tools/compare-groups/compare-groups-sources.js";
import { TOOLS } from "../shared/tool-list.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sample = (n) => JSON.parse(readFileSync(path.join(here, "../samples", n), "utf-8"));
const file = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const PA = sample("permset_a.json");
const PB = sample("permset_b.json");
const FA = sample("profile_a.json");
const FB = sample("profile_b.json");
const GA = sample("sample_a.json");

const fakeDoc = (() => {
  class FNode {
    constructor(tag) { this.localName = tag; this.nodeType = 1; this.attributes = []; this.childNodes = []; }
    setAttribute(k, v) { const a = this.attributes.find((x) => x.name === k); if (a) a.value = String(v); else this.attributes.push({ name: k, value: String(v) }); }
    appendChild(c) { this.childNodes.push(c); return c; }
  }
  return { createElement: (t) => new FNode(t), createTextNode: (d) => ({ nodeType: 3, data: String(d) }) };
})();
const plainText = (html) => html.replace(/<style>[^]*?<\/style>/g, "").replace(/<[^>]*>/g, " ");

/** Every string in a plain value (the keys are not words people read). */
function strings(v, out = []) {
  if (typeof v === "string") out.push(v);
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => strings(x, out));
  return out;
}

// ---------- a tiny fake org (GET queries only) ----------

const PS_FIELDS = [
  { name: "PermissionsApiEnabled", label: "API Enabled", type: "boolean" }, { name: "PermissionsRunReports", label: "Run Reports", type: "boolean" },
  { name: "PermissionsViewAllData", label: "View All Data", type: "boolean" }, { name: "Name", label: "Name", type: "string" },
];
const OP_FIELDS = ["Read", "Create", "Edit", "Delete", "ViewAllRecords", "ModifyAllRecords"].map((f) => ({ name: `Permissions${f}`, label: f, type: "boolean" }));

/** The org answers by query text; `log` collects every query, `methods` every HTTP method used. */
function fakeOrg({ kind, ownName = "X00e000000000001_128_09_04_12_1", licenceFails = false, extrasFail = false, profileName = "Sample Standard User" }) {
  const log = [];
  const methods = [];
  const OWN = "0PSOWN000000001AAA";
  const SET = "0PSSET000000001AAA";
  const target = kind === "profile" ? OWN : SET;
  const routes = [
    [/FROM Profile WHERE Id/, () => [{ Id: "00ePROF000000001AAA", Name: profileName, Description: "A made-up profile", UserType: "Standard", UserLicense: { Name: "Salesforce" } }]],
    [/FROM Profile ORDER BY/, (q) => [
      ...(extrasFail && q.includes("CreatedDate") ? (() => { throw Object.assign(new Error("no such column"), { status: 400 }); })() : []),
      { Id: "00ePROF000000001AAA", Name: "Sample Standard User", UserLicense: { Name: "Salesforce" }, UserType: "Standard" },
      { Id: "00ePROF000000002AAA", Name: "Sample Portal User", UserLicense: { Name: "Customer Community" }, UserType: "CspLitePortal" },
    ]],
    [/FROM PermissionSet WHERE ProfileId = .* AND IsOwnedByProfile = true/, () => [{ Id: OWN, Name: ownName }]],
    [/FROM PermissionSet WHERE IsOwnedByProfile = false ORDER BY Label/, (q) => {
      if (licenceFails && q.includes("License.Name")) throw Object.assign(new Error("no relationship"), { status: 400 });
      return [
        { Id: SET, Name: "Quote_Editor", Label: "Quote Editor", NamespacePrefix: null, Type: "Regular", License: { Name: "Salesforce" }, LicenseId: "100LIC" },
        { Id: "0PSSET000000002AAA", Name: "Pkg_Reader", Label: "Package Reader", NamespacePrefix: "pkg", Type: "Standard", License: null },
        { Id: "0PSGRP000000001AAA", Name: "00eGROUPAGG", Label: "A group's combined set", NamespacePrefix: null, Type: "Group", License: null },
        { Id: "0PSMUT000000001AAA", Name: "Some_Muting", Label: "A muting set", NamespacePrefix: null, Type: "Muting", License: null },
      ];
    }],
    [/FROM PermissionSet WHERE Id = .* AND IsOwnedByProfile = false/, () => [{ Id: SET, Name: "Quote_Editor", Label: "Quote Editor", NamespacePrefix: null, Description: "Builds quotes", Type: "Regular", License: { Name: "Salesforce" }, LicenseId: "100LIC" }]],
    [/FROM UserLicense/, () => [{ Id: "100LIC", Name: "Salesforce" }]],
    [/FROM PermissionSetLicense/, () => []],
    [/FROM PermissionSet WHERE Id = /, (q) => {
      assert.ok(q.includes(target), "the permissions are read from the right permission set Id");
      return [{ Id: target, PermissionsApiEnabled: true, PermissionsRunReports: false, PermissionsViewAllData: true }];
    }],
    [/FROM ObjectPermissions/, () => [{ SobjectType: "Account", PermissionsRead: true, PermissionsCreate: false, PermissionsEdit: true, PermissionsDelete: false, PermissionsViewAllRecords: false, PermissionsModifyAllRecords: false }]],
    [/FROM FieldPermissions/, () => [{ Field: "Account.Industry", PermissionsRead: true, PermissionsEdit: false }]],
    [/FROM SetupEntityAccess/, () => [{ SetupEntityId: "01pAAA000000001AAA", SetupEntityType: "ApexClass" }, { SetupEntityId: "0CPAAA000000001AAA", SetupEntityType: "CustomPermission" }]],
    [/FROM ApexClass/, () => [{ Id: "01pAAA000000001", Name: "QuoteController", NamespacePrefix: null }]],
    [/FROM CustomPermission/, () => [{ Id: "0CPAAA000000001AAA", DeveloperName: "Can_Do", NamespacePrefix: null, MasterLabel: "Can Do" }]],
    [/FROM PermissionSetTabSetting/, () => [{ Name: "standard-Account", Visibility: "DefaultOn" }, { Name: "Widget__c", Visibility: "Hidden" }]],
    [/FROM FieldDefinition/, () => [{ QualifiedApiName: "Industry", Label: "Industry", EntityDefinition: { QualifiedApiName: "Account" } }]],
    [/SELECT COUNT\(\) FROM User WHERE ProfileId = .* AND IsActive = true/, () => Object.assign([], { totalSize: 11 })],
    [/SELECT COUNT\(\) FROM User WHERE ProfileId/, () => Object.assign([], { totalSize: 13 })],
    [/SELECT COUNT\(\) FROM PermissionSetAssignment WHERE PermissionSetId = .* AND Assignee.IsActive = true/, () => Object.assign([], { totalSize: 5 })],
    [/SELECT COUNT\(\) FROM PermissionSetAssignment WHERE PermissionSetId/, () => Object.assign([], { totalSize: 8 })],
  ];
  const fetchImpl = async (url, opts = {}) => {
    methods.push(opts.method || "GET");
    const u = new URL(url);
    let body;
    if (u.pathname === "/services/data/") body = [{ version: "67.0", label: "67.0", url: "/services/data/v67.0" }, { version: "68.0", label: "68.0", url: "/services/data/v68.0" }];
    else if (u.pathname.endsWith("/sobjects/")) body = { sobjects: [{ name: "Account", label: "Customer Account" }] };
    else if (u.pathname.endsWith("/describe/")) {
      const o = u.pathname.split("/").at(-3);
      body = { fields: o === "PermissionSet" ? PS_FIELDS : o === "ObjectPermissions" ? OP_FIELDS : [] };
    } else if (u.pathname.includes("/query")) {
      const q = u.searchParams.get("q");
      log.push(q);
      const route = routes.find(([re]) => re.test(q));
      if (!route) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: `no route for ${q}`, errorCode: "TEST" }]) };
      let records;
      try { records = route[1](q); } catch (e) { return { ok: false, status: e.status || 500, text: async () => JSON.stringify([{ message: e.message, errorCode: "TEST" }]) }; }
      body = { done: true, totalSize: records.totalSize ?? records.length, records: Array.isArray(records) ? records : [] };
    } else throw new Error(`unexpected url ${url}`);
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  return { api: new SfApi({ apiHost: "acme.my.salesforce.com", sessionId: "S", fetchImpl }), log, methods };
}

export async function run(test) {
  console.log("compare profiles, permission sets or groups (issue 142)");

  // ---------- reading ----------

  await test("kinds: the permission set picker lists only sets that stand on their own, keyed by API name with namespace", async () => {
    const { api, log, methods } = fakeOrg({ kind: "permissionSet" });
    const list = await listPermissionSets(api);
    assert.ok(log.some((q) => /FROM PermissionSet WHERE IsOwnedByProfile = false ORDER BY Label/.test(q)), "a profile's own sets are left out in the query");
    assert.deepEqual(list.map((x) => x.developerName), ["Quote_Editor", "pkg__Pkg_Reader"], "groups' combined sets and muting sets are not listed");
    assert.deepEqual(list.map((x) => x.sub), ["Salesforce", ""]);
    assert.ok(list.every((x) => x.kind === "permissionSet"));
    assert.deepEqual([...new Set(methods)], ["GET"]);
  });

  await test("kinds: the picker still lists permission sets when the org refuses the license name", async () => {
    const { api } = fakeOrg({ kind: "permissionSet", licenceFails: true });
    const list = await listPermissionSets(api);
    assert.equal(list.length, 2);
  });

  await test("kinds: the profile picker lists Profile.Name, and its key is that name", async () => {
    const { api, log } = fakeOrg({ kind: "profile" });
    const list = await listProfiles(api);
    assert.ok(log.some((q) => /^SELECT Id, Name, UserLicense\.Name, UserType, CreatedDate, Description FROM Profile ORDER BY Name$/.test(q)));
    assert.deepEqual(list.map((x) => x.developerName), ["Sample Standard User", "Sample Portal User"]);
    assert.deepEqual(list.map((x) => x.sub), ["Salesforce", "Customer Community · CspLitePortal"]);
  });

  await test("kinds: a profile is read from the permission set it owns; its key is Profile.Name, never the generated name of that set", async () => {
    const { api, log, methods } = fakeOrg({ kind: "profile" });
    const steps = [];
    const s = await takeKindSnapshot(api, "profile", "00ePROF000000001AAA", { org: { id: "00D1", name: "Acme" }, progress: (t) => steps.push(t) });
    assert.equal(s.schema, SNAPSHOT_SCHEMA);
    assert.equal(s.kind, "profile");
    assert.equal(s.psg.developerName, "Sample Standard User");
    assert.equal(s.psg.userLicense, "Salesforce");
    assert.equal(s.psg.userType, "Standard");
    assert.ok(log.some((q) => /FROM PermissionSet WHERE ProfileId = '00ePROF000000001AAA' AND IsOwnedByProfile = true/.test(q)));
    assert.ok(!JSON.stringify(s).includes("X00e000000000001"), "the generated name of the profile's own permission set is not kept anywhere");
    assert.deepEqual(Object.keys(s.userPermissions).sort(), ["PermissionsApiEnabled", "PermissionsViewAllData"]);
    assert.deepEqual(s.objectPermissions.Account.Edit, true);
    assert.deepEqual(s.fieldPermissions["Account.Industry"], { Read: true, Edit: false });
    assert.deepEqual(s.tabSettings, { "standard-Account": "DefaultOn", Widget__c: "Hidden" });
    assert.ok(s.setupAccess["ApexClass|QuoteController"] && s.setupAccess["CustomPermission|Can_Do"]);
    assert.equal(s.fieldLabels["Account.Industry"], "Industry");
    assert.equal(s.objectLabels.Account, "Customer Account");
    assert.deepEqual(s.assignments, { total: 13, active: 11 }, "people are counted on User, by ProfileId");
    assert.deepEqual(s.components, []);
    assert.equal(s.muting, null);
    assert.ok(log.every((q) => !/PermissionSetAssignment/.test(q)), "a profile's people are not read from assignments");
    assert.deepEqual(steps, ["Reading the profile", "Reading permissions", "Putting it together"]);
    assert.deepEqual([...new Set(methods)], ["GET"], "only GET requests");
    assert.ok(log.every((q) => /^SELECT /.test(q)));
  });

  await test("kinds: the same profile in two orgs gets one key although each org generates another name for its own permission set", async () => {
    const one = await takeKindSnapshot(fakeOrg({ kind: "profile", ownName: "X00e000000000001_128_09_04_12_1" }).api, "profile", "00ePROF000000001AAA");
    const two = await takeKindSnapshot(fakeOrg({ kind: "profile", ownName: "X00eZZZZZZZZZZZ_128_00_00_00_9" }).api, "profile", "00ePROF000000001AAA");
    assert.equal(one.psg.developerName, two.psg.developerName);
    assert.equal(sameGroupOnBothSides({ org: { id: "00D1" }, developerName: one.psg.developerName, live: false, kind: "profile" },
      { org: { id: "00D1" }, developerName: two.psg.developerName, live: false, kind: "profile" }), true);
    const r = compareSnapshots(one, two);
    assert.ok(r.highlights.find((h) => h.kind === "verdict").text.startsWith("Both profiles have exactly the same access"));
  });

  await test("kinds: a permission set is read by its own Id; people are counted on PermissionSetAssignment", async () => {
    const { api, log, methods } = fakeOrg({ kind: "permissionSet" });
    const s = await takeKindSnapshot(api, "permissionSet", "0PSSET000000001AAA", { org: { id: "00D1", name: "Acme" } });
    assert.equal(s.kind, "permissionSet");
    assert.equal(s.psg.developerName, "Quote_Editor");
    assert.equal(s.psg.license, "Salesforce");
    assert.deepEqual(s.assignments, { total: 8, active: 5 });
    assert.ok(log.some((q) => /FROM PermissionSetAssignment WHERE PermissionSetId = '0PSSET000000001AAA'/.test(q)));
    assert.ok(log.every((q) => !/FROM User WHERE ProfileId/.test(q)));
    assert.deepEqual([...new Set(methods)], ["GET"]);
  });

  await test("kinds: a profile or permission set that cannot be found says so in plain words about that kind", async () => {
    const { api } = fakeOrg({ kind: "profile" });
    api.query = async () => ({ records: [] });
    await assert.rejects(takeKindSnapshot(api, "profile", "00eNONE"), (e) => e.plain === true && e.message === "This profile could not be found. It may have been deleted. Reload the page and pick it again.");
    await assert.rejects(takeKindSnapshot(api, "permissionSet", "0PSNONE"), (e) => e.plain === true && e.message === "This permission set could not be found. It may have been deleted. Reload the page and pick it again.");
    await assert.rejects(takeKindSnapshot(api, "group", "0PGX"), /Unknown kind/);
  });

  // ---------- saved files ----------

  await test("files: schema /5 is current, /1 to /4 still load, and a file with no kind is a group", () => {
    assert.equal(SNAPSHOT_SCHEMA, "sf-psg-snapshot/5");
    assert.deepEqual(ACCEPTED_SCHEMAS, ["sf-psg-snapshot/1", "sf-psg-snapshot/2", "sf-psg-snapshot/3", "sf-psg-snapshot/4", "sf-psg-snapshot/5"]);
    for (const schema of ACCEPTED_SCHEMAS.slice(0, 4)) {
      const f = structuredClone(GA);
      f.schema = schema;
      delete f.kind;
      assert.equal(validateSnapshot(f), f);
      assert.equal(kindOf(f), "group");
      const same = compareSnapshots(f, sample("sample_b.json"));
      assert.equal(same.kind, "group");
      assert.ok(same.sections.components.length > 0, "a group file keeps its What's inside");
    }
    for (const s of [PA, PB, FA, FB]) { validateSnapshot(s); assert.equal(s.schema, "sf-psg-snapshot/5"); }
    assert.deepEqual([PA, PB, FA, FB].map(kindOf), ["permissionSet", "permissionSet", "profile", "profile"]);
    assert.throws(() => validateSnapshot({ ...structuredClone(FA), kind: "team" }), /unknown "kind"/);
  });

  await test("files: two different kinds are never compared; the same name in another kind is not the same thing", () => {
    assert.throws(() => compareSnapshots(PA, FA), /This file is a saved profile, but the other side is a permission set\. Compare two of the same kind\./);
    assert.equal(pageTexts("profile").kindClash("profile", "permissionSet"), "This file is a saved profile, but the other side is a permission set. Compare two of the same kind.");
    const side = (kind, name = "Admin", extra = {}) => ({ org: { id: "00D1" }, developerName: name, live: false, kind, ...extra });
    assert.equal(sameGroupOnBothSides(side("profile"), side("permissionSet")), false);
    assert.equal(sameGroupOnBothSides(side("profile"), side("profile")), true);
    assert.equal(sameGroupOnBothSides(side("profile"), side("profile", "admin")), true, "names match without case");
    assert.equal(sameGroupOnBothSides(side("profile"), { ...side("profile"), org: { id: "00D2" } }), false, "two saved files from two orgs: not the same thing");
    assert.equal(sameGroupOnBothSides(side("profile"), { ...side("profile"), org: { id: "00D2" }, live: true }), false, "another org, one saved: not the same");
    assert.equal(sameGroupOnBothSides(side("profile", "Admin", { org: { id: "00D1" } }), { ...side("profile"), org: { id: "00D1" } }), true);
    // Two live picks in one org: the name decides, except two profiles that share a name (real orgs have some).
    const live = (kind, id) => ({ org: null, developerName: "Authenticated Website", live: true, kind, id });
    assert.equal(sameGroupOnBothSides(live("profile", "00eAAA"), live("profile", "00eAAA")), true);
    assert.equal(sameGroupOnBothSides(live("profile", "00eAAA"), live("profile", "00eBBB")), false, "two profiles with one name are two profiles");
    assert.equal(sameGroupOnBothSides(live("permissionSet", "0PSAAA"), live("permissionSet", "0PSAAA")), true);
  });

  await test("files: the old group comparison is unchanged by the new code (kind, sections and wording)", () => {
    const r = compareSnapshots(GA, sample("sample_b.json"));
    assert.equal(r.kind, "group");
    assert.ok(areaSummary(r).some((a) => a.key === "components"));
    assert.ok(Object.keys(r.sections).includes("components"));
    assert.equal(r.sections.overview[0].key, "Org");
    assert.ok(r.sections.overview.some((x) => x.key === "Status") && r.sections.overview.some((x) => x.key === "Muting permission set"));
    assert.equal(toRows(r)[0][1], "Group");
    assert.equal(sourcesState(GA), "ok");
  });

  // ---------- what a permission set or profile gives, and compares ----------

  await test("kinds: no What's inside, muting, status or Comes from for a permission set or profile", () => {
    for (const [a, b, kind] of [[PA, PB, "permissionSet"], [FA, FB, "profile"]]) {
      const r = compareSnapshots(a, b);
      assert.equal(r.kind, kind);
      assert.deepEqual(r.sections.components, []);
      const keys = r.sections.overview.map((x) => x.key);
      for (const gone of ["Status", "Muting permission set", "Permission sets in the group"]) assert.ok(!keys.includes(gone), gone);
      assert.ok(areaSummary(r).every((x) => x.key !== "components"), "no What's inside rows in the panel");
      assert.equal(areaSummary(r).length, 6);
      assert.ok(toRows(r).every((row) => row[0] !== "What's inside"), "no What's inside rows in the CSV");
      assert.ok(!r.highlights.some((h) => /muting|Updated|updating this/.test(h.text)), "no group-only notes");
      assert.ok(reportModel(r).areas.every((x) => x.key !== "components"), "no What's inside area in the report");
      assert.equal(sourcesState(a), "na");
      assert.equal(sourcesGapLine([[a, "A"], [b, "B"]]), null, "no line about a missing Comes from");
      assert.ok(r.highlights.filter((h) => h.kind === "note").every((h) => !/Comes from|which permission set gives/.test(h.text)));
      assert.ok(toRows(r)[0].every((c) => !/^Comes from/.test(c)), "no Comes from column");
    }
  });

  await test("kinds: the Summary has name, API name, description, license, people and the counts, and a profile adds user license and type", () => {
    const p = compareSnapshots(PA, PB).sections.overview.map((x) => x.key);
    assert.deepEqual(p.slice(0, 7), ["Org", "Name", "API name", "Description", "License", "Users assigned", "System permissions turned on"]);
    const f = compareSnapshots(FA, FB).sections.overview;
    assert.deepEqual(f.map((x) => x.key).slice(0, 8), ["Org", "Name", "API name", "Description", "User license", "User type", "Users assigned", "System permissions turned on"]);
    assert.equal(f.find((x) => x.key === "Users assigned").a, "112 active (120 in total)");
    assert.equal(f.find((x) => x.key === "User license").status, "same");
    assert.equal(compareSnapshots(PA, PB).sections.overview.find((x) => x.key === "License").b, "Salesforce");
    assert.equal(compareSnapshots(PA, PB).sections.overview.find((x) => x.key === "License").a, "None");
  });

  await test("kinds: differences are found and counted like groups (extra, set up differently, powerful)", () => {
    const r = compareSnapshots(FA, FB);
    const ex = (k) => areaSummary(r).find((a) => a.key === k);
    assert.ok(ex("userPermissions").b.count >= 2 && ex("userPermissions").a.count === 0);
    assert.ok(ex("objectPermissions").b.count > 0);
    assert.equal(ex("setupAccess").b.items.some((i) => /Forecasting/.test(i.text)), true);
    const p = powerfulAccess(r);
    assert.ok(p.b.items.some((i) => i.name === "Change every record"));
    assert.equal(p.quiet, "Sample Standard User has no powerful access that Sample Sales Lead lacks.");
    const same = compareSnapshots(FA, structuredClone(FA));
    assert.equal(same.highlights.find((h) => h.kind === "verdict").text, "Both profiles have exactly the same access.");
    const p2 = powerfulAccess(same);
    assert.equal(p2.quiet, "Neither profile has powerful access the other lacks.");
    assert.equal(compareSnapshots(PA, structuredClone(PA)).highlights.find((h) => h.kind === "verdict").text, "Both permission sets have exactly the same access.");
  });

  await test("kinds: a profile says once that layouts, record types, default apps, login hours and IP ranges are not compared; sets and groups do not", () => {
    const notes = (r) => r.highlights.filter((h) => h.text === PROFILE_NOT_COMPARED);
    assert.equal(notes(compareSnapshots(FA, FB)).length, 1);
    assert.match(PROFILE_NOT_COMPARED, /page layouts, record type assignments, default apps, login hours and login IP ranges/);
    assert.equal(notes(compareSnapshots(PA, PB)).length, 0);
    assert.equal(notes(compareSnapshots(GA, sample("sample_b.json"))).length, 0);
    assert.ok(reportModel(compareSnapshots(FA, FB)).notes.includes(PROFILE_NOT_COMPARED), "also in the comparison report");
    assert.ok(oneReportModel(oneGroup(FA)).notes.includes(PROFILE_NOT_COMPARED), "and in the one-profile report");
    assert.ok(oneGroup(FA).notes.some((n) => n.text === PROFILE_NOT_COMPARED));
    assert.ok(!oneGroup(PA).notes.some((n) => n.text === PROFILE_NOT_COMPARED));
  });

  await test("kinds: a list that could not be read is a warning in the notes, never silence", () => {
    const f = structuredClone(FA);
    f.warnings = ["Could not read the names of some fields, so their API names are shown instead."];
    const r = compareSnapshots(f, FB);
    assert.ok(r.highlights.some((h) => h.kind === "note" && h.level === "warn" && h.text.startsWith("Sample Standard User: Could not read the names")));
    assert.ok(oneGroup(f).notes.some((n) => n.level === "warn" && /Could not read the names/.test(n.text)));
  });

  await test("kinds: one profile or permission set on its own has its lists, no What's inside, and no comparison words", () => {
    for (const [s, kind] of [[FA, "profile"], [PA, "permission set"]]) {
      const one = oneGroup(s);
      assert.deepEqual(oneAreasOf(one.kind), ["userPermissions", "customPermissions", "objectPermissions", "fieldPermissions", "setupAccess", "tabs"]);
      assert.ok(!("components" in one.sections));
      assert.ok(oneAreaSummary(one).every((a) => a.key !== "components"));
      assert.match(oneSentence(one), new RegExp(`^People with this ${kind} get `));
      assert.equal(one.sourcesState, "na");
      const csv = oneToRows(one);
      assert.ok(csv.length > 1 && csv.every((row) => row[0] !== "What's inside"));
      assert.ok(!csv[0].includes("Comes from"));
    }
    const calm = structuredClone(PA);
    calm.userPermissions = {};
    assert.equal(onePowerful(oneGroup(calm)).quiet, "This permission set gives no powerful access.");
    assert.match(onePowerful(oneGroup(FB)).items.map((i) => i.name).join("|"), /Change every record/);
  });

  // ---------- wording: no "group" where the page is about a profile or permission set ----------

  const GROUP_WORD = /\bgroups?\b/i;

  await test("wording: every sentence the page says for a profile or permission set is free of the word group", () => {
    for (const kind of ["profile", "permissionSet"]) {
      const t = pageTexts(kind);
      const all = [];
      for (const [k, v] of Object.entries(t)) {
        if (k === "kindClash") all.push(v(kind, kind === "profile" ? "permissionSet" : "profile"));
        else if (typeof v === "function") all.push(v("x"));
        else if (Array.isArray(v)) all.push(...v.flat());
        else all.push(v);
      }
      all.push(...Object.values(kindWords(kind)).map(String));
      for (const text of all.filter((x) => typeof x === "string")) assert.ok(!GROUP_WORD.test(text), `${kind}: ${text}`);
    }
    const prof = pageTexts("profile");
    assert.equal(prof.stepOne, "Choose a profile");
    assert.equal(prof.stepTwo, "Compare two profiles");
    assert.equal(prof.saveA, "Save first profile to a file");
    assert.equal(prof.extraTitle, "What each profile has extra");
    assert.match(prof.riskHint, /take it out of the profile\.$/);
    assert.match(pageTexts("permissionSet").riskHint, /take it out of the permission set\.$/);
    assert.equal(prof.noMatch, "No profile matches that name.");
    // each kind gives its own example name; the group one matches the page's static placeholder
    assert.match(prof.placeholderA, /for example Standard User$/);
    assert.match(pageTexts("permissionSet").placeholderA, /for example Quote Editor$/);
    assert.match(pageTexts("permissionSet").placeholderB, /for example Quote Approver$/);
    assert.match(pageTexts("group").placeholderA, /for example Sales Rep$/);
    const pageHtml = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../tools/compare-groups/compare-groups.html"), "utf8");
    assert.ok(pageHtml.includes(`placeholder="${pageTexts("group").placeholderA}"`) && pageHtml.includes(`placeholder="${pageTexts("group").placeholderB}"`));
    // the demo's own opening compare does not scroll; the "Show more" hint depends on the page having that button
    const js = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../tools/compare-groups/compare-groups.js"), "utf8");
    assert.ok(/state\.noScroll = true/.test(js) && /if \(!state\.noScroll\) \$\("#results"\)\.scrollIntoView/.test(js));
    // only a really shown button counts (not one inside a hidden part), the heading is the one of the view on screen,
    // and the hints are redrawn when the results are cleared
    assert.ok(/\$\$\("button\.more-risks"\)\.some\(\(b\) => !b\.closest\("\[hidden\]"\)\)/.test(js));
    assert.ok(/hasResult\(\) && isOne\(\) \? T\(\)\.onePowerTitle : T\(\)\.riskTitle/.test(js));
    assert.ok(/function clearResults\(\)[\s\S]*?if \(DEMO\) drawDemoHints\(\);[\s\S]*?\n\}/.test(js));
    assert.equal(pageTexts("permissionSet").compareMore, "Compare with another permission set");
    assert.equal(prof.sameNote, "You picked the same profile on both sides, so there is nothing to compare. Pick a different profile on one side.");
    assert.equal(connectFailureText("list", new Error("DENIED"), "profile"), "Connected, but could not read the list of profiles: DENIED.");
    assert.equal(connectFailureText("list", new Error("DENIED")), "Connected, but could not read the list of permission set groups: DENIED.");
    assert.equal(sectionHelp("overview", "profile"), "The two profiles side by side.");
  });

  await test("wording: the group wording is exactly what it was", () => {
    const g = pageTexts("group");
    assert.equal(g.stepOne, "Choose a permission set group");
    assert.equal(g.stepTwo, "Compare two permission set groups");
    assert.equal(g.hintTwo, undefined, "the faint take-one-away hint is gone; a Remove B button does it");
    assert.equal(g.hintOne, "Choose one group to see what it gives and which permission set gives each thing. Add a second group to compare the two.");
    assert.equal(g.riskHint, "This access lets people see or change a lot of data, or change how the org works. If the people in the group need it, there is nothing to do. If they don't, take it out of the group's permission sets, or mute it.");
    assert.equal(g.extraTitle, "What each group has extra");
    assert.equal(g.noOrg, "No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab, or compare two saved group files.");
    assert.equal(sectionHelp("overview"), "The two groups side by side.");
    assert.equal(g.steps, null);
  });

  for (const [kind, a, b] of [["profile", FA, FB], ["permissionSet", PA, PB]]) {
    await test(`wording (${kind}): the comparison's text, CSV, report and files never say group`, () => {
      const r = compareSnapshots(a, b);
      const bad = [];
      const scan = (where, list) => { for (const t of list) if (GROUP_WORD.test(t)) bad.push(`${where}: ${t}`); };
      scan("highlights", r.highlights.flatMap((h) => [h.text, h.detail || "", h.short || ""]));
      scan("overview", strings(r.sections.overview.map((x) => [x.key, x.label, x.a, x.b])));
      scan("panel", strings(areaSummary(r).map((x) => [x.title, cellInfo(x, "a", "A1"), cellInfo(x, "b", "B1"), x.a.items, x.b.items])));
      scan("powerful", strings(powerfulAccess(r)));
      scan("help", Object.keys(r.sections).map((k) => sectionHelp(k, kind)));
      scan("show", ["diff", "a", "b", "same", "all", "neither"].map((m) => showLabel(m, "userPermissions", "A1", "B1")));
      const model = reportModel(r, { now: new Date("2026-01-02T03:04:05Z") });
      scan("report model", strings(model));
      scan("report html", [plainText(reportFileText(fakeDoc, model))]);
      scan("report print", [plainText(serializeNode(buildReport(fakeDoc, model)))]);
      scan("csv all", [toCsv(toRows(r))]);
      scan("csv differences", [toCsv(toRows(r, null, { show: "diff", summary: false }))]);
      for (const k of Object.keys(r.sections)) scan(`csv ${k}`, [toCsv(toRows(r, k, { show: "all" }))]);
      assert.deepEqual(bad, []);
      // the one-view
      for (const s of [a, b]) {
        const one = oneGroup(s);
        const om = oneReportModel(one, { now: new Date("2026-01-02T03:04:05Z") });
        scan("one", [...strings([one.name, one.notes, oneSentence(one), oneAreaSummary(one), onePowerful(one), om])]);
        scan("one html", [plainText(reportFileText(fakeDoc, om)), plainText(serializeNode(buildOneReport(fakeDoc, om)))]);
        scan("one csv", [toCsv(oneToRows(one))]);
        for (const k of oneAreasOf(kind)) scan(`one csv ${k}`, [toCsv(oneToRows(one, k))]);
      }
      assert.deepEqual(bad, []);
    });
  }

  await test("wording: the report names the kind in its title, how to read it and its cards", () => {
    const m = reportModel(compareSnapshots(FA, FB));
    assert.equal(m.title, "Profile comparison");
    assert.equal(reportModel(compareSnapshots(PA, PB)).title, "Permission set comparison");
    assert.equal(reportModel(compareSnapshots(GA, sample("sample_b.json"))).title, "Permission set group comparison");
    assert.ok(m.howTo.some((t) => /the profile that has more/.test(t)));
    assert.deepEqual(m.sides[0].facts, [["User license", "Salesforce"], ["User type", "Standard"]]);
    assert.equal(m.sides[0].status, "");
    assert.deepEqual(reportModel(compareSnapshots(PA, PB)).sides[1].facts, [["License", "Salesforce"]]);
    const html = plainText(reportFileText(fakeDoc, m));
    assert.ok(/What each profile has extra/.test(html) && /Powerful access that only one profile has/.test(html));
    const one = plainText(serializeNode(buildOneReport(fakeDoc, oneReportModel(oneGroup(FA)))));
    assert.ok(/Powerful access this profile gives/.test(one) && /What this profile gives/.test(one));
    assert.ok(!/Permission sets|Muting|Status/.test(one), "no group-only rows on a profile's card");
    assert.ok(/User license/.test(one));
  });

  await test("wording: the errors for a bad saved file never say group", () => {
    const msgs = [];
    for (const bad of [{ hello: 1 }, { ...FA, schema: "sf-psg-snapshot/6" }, (() => { const c = { ...FA }; delete c.tabSettings; return c; })()]) {
      try { validateSnapshot(bad); } catch (e) { msgs.push(e.message); }
    }
    assert.equal(msgs.length, 3);
    assert.equal(msgs[0], 'This is not a file saved by this page (expected schema "sf-psg-snapshot/5").');
    assert.equal(msgs[2], 'The saved file is missing "tabSettings".');
    for (const m of msgs) assert.ok(!GROUP_WORD.test(m), m);
  });

  await test("wording: the page file has no hard-coded group wording left that a profile or permission set would see", () => {
    const js = file("tools/compare-groups/compare-groups.js")
      .replace(/\/\*[^]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "").replace(/\s\/\/ .*$/gm, "");
    const lits = [...js.matchAll(/(["`])((?:\\.|(?!\1)[^\\\n])*)\1/g)].map((m) => m[2]).filter((t) => GROUP_WORD.test(t));
    // Each of these is only reached for a group (the group's own steps, What's inside, muting), is a kind name or the page title.
    const allowed = [
      "group", "risk-group", "Reading the group", "reading the group", "comparing the two groups", "Compare profiles, permission sets or groups – ${o.name || host}",
      "Anyone in the group has everything these allow, minus what the muting permission set removes.", "Permission sets in the group",
    ];
    const extra = lits.filter((t) => !allowed.includes(t) && !/^\.\/.*\.js$/.test(t) && !t.startsWith("People in this group do not have these, even though a permission set in the group allows them."));
    assert.deepEqual(extra, [], "a string with the word group that is not on the allowed list");
    // Every static text in the page file that says group is replaced by applyKindTexts (checked by id), except the kind choice, the title and the h1.
    const html = file("tools/compare-groups/compare-groups.html");
    const replaced = ["labelA", "labelB", "bigHint", "filesSummary", "extraTitle", "extraHint", "riskTitle", "riskHint", "onePowerTitle", "onePowerHint", "oneGivesTitle", "stepHead", "pickHint", "compareHint", "compareMore", "saveA", "saveB"];
    const jsAll = file("tools/compare-groups/compare-groups.js");
    for (const line of html.split("\n").filter((l) => GROUP_WORD.test(l))) {
      if (/<title>|<h1>|name="kind"|<!--|^\s+or distribute|stylesheet|<script|class="snap"/.test(line)) continue;
      const id = /id="([^"]+)"/.exec(line)?.[1];
      assert.ok(id && replaced.includes(id), `static group wording without a kind replacement: ${line.trim()}`);
      assert.ok(new RegExp(`#${id}["\\s]`).test(jsAll) || id === "stepHead" || id === "pickHint" || id === "compareHint", `${id} is set by the page`);
    }
    for (const attr of html.match(/(placeholder|aria-label)="[^"]*"/g) || []) assert.ok(!GROUP_WORD.test(attr) || /Saved group file/.test(attr), attr);
    assert.ok(/applyKindTexts/.test(jsAll) && /setAttribute\("aria-label", t\.file[AB]\)/.test(jsAll), "the saved-file input labels follow the kind");
  });

  // ---------- registration and guards ----------

  await test("registration: the tool keeps its id and carries the new title", () => {
    const t = TOOLS.find((x) => x.id === "compare-groups");
    assert.equal(t.title, "Compare profiles, permission sets or groups");
    assert.equal(t.page, "tools/compare-groups/compare-groups.html");
    assert.match(file("tools/compare-groups/compare-groups.html"), /<title>Compare profiles, permission sets or groups<\/title>[^]*<h1>Compare profiles, permission sets or groups<\/h1>/);
  });

  await test("page: three kinds as radio buttons in a labelled fieldset, groups first and chosen; the demo takes ?kind=", () => {
    const html = file("tools/compare-groups/compare-groups.html");
    assert.match(html, /<div class="kind" id="kindChoice" role="radiogroup" aria-label="What do you want to look at\?">/);
    assert.ok(html.indexOf('id="stepHead"') < html.indexOf('id="kindChoice"') && !/<legend/.test(html), "the radios sit under the h2 and repeat nothing");
    const radios = [...html.matchAll(/<label><input type="radio" name="kind" value="(\w+)"( checked)?> ([^<]+)<\/label>/g)].map((m) => [m[1], !!m[2], m[3]]);
    assert.deepEqual(radios, [["group", true, "Permission set groups"], ["permissionSet", false, "Permission sets"], ["profile", false, "Profiles"]]);
    const js = file("tools/compare-groups/compare-groups.js");
    assert.match(js, /permset: "permissionSet"/);
    assert.match(js, /profile_a\.json/);
    assert.match(js, /function setKind\(kind\)[^]*cancelRun\(\);[^]*clearResults\(\);/, "changing the kind cancels a read and clears picks, files and results");
    assert.match(js, /fileKind !== state\.kind[^]*kindClash/, "a file of another kind is refused when the other side holds something");
  });

  await test("guards: the new reads only select, with no write verb or method, and org text only goes in through textContent", () => {
    for (const f of ["compare-groups-read.js", "compare-groups-kinds.js"]) {
      const t = file("tools/compare-groups", f).replace(/\/\*[^]*?\*\//g, "").replace(/\/\/.*$/gm, "");
      assert.ok(!/\bmethod\b|\binnerHTML\b|\bouterHTML\b|insertAdjacentHTML|localStorage|chrome\.storage/.test(t), f);
      assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT)\b/i.test(t.replace(/Permissions\w+/g, "")), `${f} reads only`);
      assert.ok(t.trimStart().length > 0 && file("tools/compare-groups", f).startsWith("// Copyright (c) 2026 Sean R Fulton."), `${f} has the licence line`);
    }
    assert.ok(file("samples/profile_a.json") && !/@(?!example\.com)/.test(file("samples/profile_a.json")), "samples are made up");
  });

  // ---------- issue 142 follow-up: same names, same item, stale picks, wording ----------

  const twin = (snap, over = {}) => {
    const s = structuredClone(snap);
    s.psg.label = "Authenticated Website";
    s.psg.developerName = "Authenticated Website";
    Object.assign(s.psg, over.psg || {});
    if (over.org !== undefined) s.org = over.org;
    return s;
  };

  await test("same names: the picker adds a tiebreaker only to profiles that share a name", () => {
    const list = [
      { id: "00eAAA000000001AAA", label: "Authenticated Website", developerName: "Authenticated Website", sub: "Guest User License", created: "2024-03-05", description: "Guest access for the public website and more text after" },
      { id: "00eAAA000000002AAA", label: "Authenticated Website", developerName: "Authenticated Website", sub: "Guest User License", created: "2025-01-09", description: "" },
      { id: "00eAAA000000003AAA", label: "Sample Standard User", developerName: "Sample Standard User", sub: "Salesforce", created: "2020-01-01", description: "Plain" },
    ];
    assert.deepEqual([...duplicateLabels(list)], ["authenticated website"]);
    const out = decorateList(list, "profile").map((x) => x.extra);
    assert.equal(out[0], "Guest User License · created 2024-03-05 · Guest access for the public website and…");
    assert.equal(out[1], "Guest User License · created 2025-01-09");
    assert.equal(out[2], "Salesforce", "a profile with its own name stays as it was");
    // Same day, no description: the end of the Id is the last resort, so the rows still differ.
    const same = decorateList([{ ...list[0], description: "" }, { ...list[1], created: "2024-03-05", description: "" }], "profile").map((x) => x.extra);
    assert.notEqual(same[0], same[1]);
    assert.match(same[0], /Id ending 001AAA$/);
  });

  await test("same names: two permission sets with one label show their different API names; groups too", () => {
    const sets = [
      { id: "0PS1", label: "Standard Einstein Activity Capture", developerName: "StandardEinsteinActivityCapture", sub: "Salesforce" },
      { id: "0PS2", label: "Standard Einstein Activity Capture", developerName: "sfdc_EAC_Standard", sub: "" },
    ];
    const out = decorateList(sets, "permissionSet").map((x) => x.extra);
    assert.deepEqual(out, ["StandardEinsteinActivityCapture · Salesforce", "sfdc_EAC_Standard"]);
    assert.notEqual(out[0], out[1]);
    assert.equal(decorateList([{ id: "g1", label: "Sales", developerName: "Sales_Group", sub: "" }], "group")[0].extra, "Sales_Group");
  });

  await test("same names: the profile list reads CreatedDate and Description, and still lists when the org refuses them", async () => {
    const fake = fakeOrg({ kind: "profile" });
    const list = await listProfiles(fake.api);
    assert.ok(fake.log.some((q) => /CreatedDate, Description FROM Profile/.test(q)));
    assert.equal(list.length, 2);
    const refused = fakeOrg({ kind: "profile", extrasFail: true });
    assert.equal((await listProfiles(refused.api)).length, 2, "still listed without the date and description");
    assert.ok(refused.log.some((q) => /^SELECT Id, Name, UserLicense\.Name, UserType FROM Profile ORDER BY Name$/.test(q)));
  });

  await test("same names: both sides with one label are named by org when the orgs differ, else first and second", () => {
    const a = twin(FA, { org: { id: "00D000000000001EAA", name: "Prod Org", isSandbox: false } });
    const b = twin(FB, { org: { id: "00D000000000002EAA", name: "Dev Org", isSandbox: true } });
    assert.deepEqual(sideNames(a, b, "profile"), ["Authenticated Website (Prod Org)", "Authenticated Website (Dev Org (sandbox))"]);
    const same = sideNames(twin(FA), twin(FB, { org: FA.org }), "profile");
    assert.deepEqual(same, ["Authenticated Website (first profile)", "Authenticated Website (second profile)"]);
    const unknown = sideNames(twin(FA, { org: null }), twin(FB, { org: null }), "profile");
    assert.deepEqual(unknown, ["Authenticated Website (first profile)", "Authenticated Website (second profile)"]);
    assert.deepEqual(sideNames(PA, PB, "permissionSet"), [PA.psg.label, PB.psg.label], "different labels stay as they are");
    const sets = sideNames({ ...PA, psg: { ...PA.psg, label: "X" } }, { ...PB, psg: { ...PB.psg, label: "X" }, org: PA.org }, "permissionSet");
    assert.deepEqual(sets, ["X (first permission set)", "X (second permission set)"]);
    const groups = sideNames({ ...GA, psg: { ...GA.psg, label: "X" } }, { ...GA, psg: { ...GA.psg, label: "X" } }, "group");
    assert.deepEqual(groups, ["X (first group)", "X (second group)"]);
  });

  await test("same names: the verdict, powerful access, report and CSV headers never repeat one name for both sides", () => {
    const x = twin(FA, { org: { id: "00D1", name: "Same Org" } });
    const y = twin(FB, { org: { id: "00D1", name: "Same Org" } });
    const r = compareSnapshots(x, y);
    const first = "Authenticated Website (first profile)";
    const second = "Authenticated Website (second profile)";
    const verdict = r.highlights.find((h) => h.kind === "verdict").text;
    assert.ok(!/Authenticated Website (has|doesn't|and)/.test(verdict) || verdict.includes(first), verdict);
    assert.ok(verdict.includes(first) && verdict.includes(second), verdict);
    const p = powerfulAccess(r);
    assert.deepEqual([p.a.name, p.b.name], [first, second]);
    const header = toRows(r)[0];
    assert.ok(header.includes(first) && header.includes(second) && header.includes(`Only ${first}`) && header.includes(`Only ${second}`), JSON.stringify(header));
    const rm = reportModel(r);
    assert.deepEqual(rm.sides.map((s) => s.name), [first, second]);
    const text = strings(rm).join("\n");
    assert.ok(text.includes(first) && text.includes(second));
    // Across two orgs the org names are used.
    const r2 = compareSnapshots(twin(FA, { org: { id: "00D1", name: "Prod Org" } }), twin(FB, { org: { id: "00D2", name: "Dev Org" } }));
    assert.ok(toRows(r2)[0].includes("Authenticated Website (Prod Org)") && toRows(r2)[0].includes("Authenticated Website (Dev Org)"));
    // Different labels: unchanged.
    assert.ok(toRows(compareSnapshots(FA, FB))[0].includes(FA.psg.label));
    assert.ok(!toRows(compareSnapshots(FA, FB))[0].some((c) => /\(first profile\)/.test(c)));
  });

  await test("same names: the page names sides through sideNames, also in file names", () => {
    const js = file("tools/compare-groups/compare-groups.js");
    assert.match(js, /sideNames\(r\.a, r\.b, r\.kind\)\[side === "a" \? 0 : 1\]/);
    assert.match(js, /text: nameOf\(side\) \}\)/, "the header cards");
    assert.match(js, /saveNamed\(nameOf\("a"\)\)/);
    assert.match(js, /safe\(same \? na : a\.psg\.developerName\)/, "the download file name");
    assert.match(js, /safe\(tell \? nameOf\(side\) : s\.psg\.developerName\)/, "the saved side file name");
  });

  await test("same item: within one org the Id decides; across orgs or with an unknown org the name does not block", () => {
    const org = { id: "00D000000000001EAA" };
    const mk = (id, o = org, live = false) => ({ org: o, developerName: "Authenticated Website", live, kind: "profile", id });
    assert.equal(sameGroupOnBothSides(mk("00eAAA000000001AAA"), mk("00eAAA000000001AAA")), true, "same org, same Id");
    assert.equal(sameGroupOnBothSides(mk("00eAAA000000001AAA"), mk("00eAAA000000002AAA")), false, "a saved file of one against the other live one in the same org");
    assert.equal(sameGroupOnBothSides(mk("00eAAA000000001AAA"), mk("00eAAA000000002AAA", org, true)), false);
    assert.equal(sameGroupOnBothSides(mk("00eAAA000000001AAA", org), mk("00eAAA000000001AAA", { id: "00D000000000002EAA" })), false, "another org: the same Id means nothing");
    assert.equal(sameGroupOnBothSides(mk("00eAAA000000001AAA", null), mk("00eAAA000000001AAA", null)), false, "unknown org: not blocked");
    assert.equal(sameGroupOnBothSides(mk("", org), mk("00eAAA000000001AAA", org)), true, "no Id on a side: the name decides");
    assert.equal(sameGroupOnBothSides(mk("00eAAA000000001AAA", org, true), mk("00eAAA000000001AAA", org, true)), true, "two live picks, one Id");
    assert.equal(sameGroupOnBothSides(mk("0PSAAA", org, true), mk("0PSBBB", org, true)), false);
    const js = file("tools/compare-groups/compare-groups.js");
    assert.match(js, /kind: kindOf\(s\.snapshot\), id: s\.snapshot\.psg\.id/, "a saved file brings its Id");
  });

  await test("stale pick: a side whose box was emptied holds nothing, so it cannot clash with a file", () => {
    assert.equal(isHiddenPick({ psgId: "00e1", fileName: null, snapshot: null }, ""), true);
    assert.equal(isHiddenPick({ psgId: "00e1", fileName: null, snapshot: null }, "   "), true);
    assert.equal(isHiddenPick({ psgId: "00e1", fileName: null }, "Sales"), false, "a visible pick still counts");
    assert.equal(isHiddenPick({ psgId: "", fileName: "a.json", snapshot: PA }, ""), false, "a loaded file has an empty box by design");
    assert.equal(isHiddenPick({ psgId: "", fileName: null }, ""), false);
    const js = file("tools/compare-groups/compare-groups.js");
    assert.match(js, /dropHiddenPicks\(\);\s*if \(fileKind !== state\.kind\)/, "checked before the kind clash");
    assert.match(js, /if \(state\.running\) return;[^]*dropHiddenPicks\(\);/, "Compare also ignores an emptied box");
    assert.match(js, /Emptying the box and leaving it takes the pick away/, "groups behaviour (emptying the box clears the pick) is the same");
  });

  await test("typed text that is not a picked group disables the button with a reason; Remove B does not open the list", () => {
    assert.equal(isTypedNotPicked({ psgId: "" }, "Sal", ""), true, "typed, nothing picked");
    assert.equal(isTypedNotPicked({ psgId: "00e1" }, "Sal", "Sales Rep"), true, "typed over a picked group");
    assert.equal(isTypedNotPicked({ psgId: "00e1" }, "Sales Rep", "Sales Rep"), false, "the picked name");
    assert.equal(isTypedNotPicked({ psgId: "" }, "  ", ""), false, "an empty box is not chosen, not typed");
    assert.equal(isTypedNotPicked({ psgId: "", fileName: "a.json" }, "", ""), false, "a loaded file has an empty box");
    assert.equal(TYPED_NOT_PICKED_REASON, "Choose from the list, not typed text.");
    // Two sides with the same id (the two samples share one) each compare with their own stored label, never an id lookup.
    assert.equal(isTypedNotPicked({ psgId: "0PGSAME" }, "Sales Rep", "Sales Rep"), false, "side A, shared id");
    assert.equal(isTypedNotPicked({ psgId: "0PGSAME" }, "Sales Manager", "Sales Manager"), false, "side B, same id");
    const pjs = file("tools/compare-groups/compare-groups.js");
    assert.doesNotMatch(pjs.slice(pjs.indexOf("function isTyped(")).split("\n}")[0], /state\.psgs\.find/, "isTyped does not look the group up by id");
    assert.match(pjs, /s\.label = p\.label/, "the label is kept at pick time");
    const js = file("tools/compare-groups/compare-groups.js");
    assert.match(js, /anyTyped\(\) \? TYPED_NOT_PICKED_REASON/, "the button shows the reason");
    assert.match(js, /combos\.b\.skipOpen = true; combos\.b\.input\.focus\(\)/, "Remove B leaves the list closed");
  });

  await test("wording: a group file is 'a saved permission set group' in the refusal, on any page", () => {
    assert.equal(pageTexts("profile").kindClash("group", "profile"), "This file is a saved permission set group, but the other side is a profile. Compare two of the same kind.");
    assert.equal(pageTexts("permissionSet").kindClash("permissionSet", "group"), "This file is a saved permission set, but the other side is a permission set group. Compare two of the same kind.");
    assert.ok(!/saved group\b/.test(pageTexts("profile").kindClash("group", "profile")));
  });
}

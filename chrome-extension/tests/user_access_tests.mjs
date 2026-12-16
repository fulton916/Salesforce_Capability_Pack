// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the User access page. Called from run_tests.mjs with its shared `test` function.
// Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi, soqlLike } from "../shared/sfconn.js";
import { searchUsers } from "../shared/users-read.js";
import { matchUsers, sfId18 } from "../shared/users-logic.js";
import { readUserAccess } from "../tools/user-access/user-access-read.js";
import {
  compareUsers, validateAccess, toRows, toRowsSingle, toCsv, howText, summarize, SECTION_KEYS, plural, countText, detailText, hasDetails, singleRows, statusText, userCardLines,
  resolveHierarchy, settingItems, customSettingsLine, valueText, customSettingsSkippedNote, customSettingsFailedNote,
  isSecretLike, looksLikeKey, customSettingsHiddenNote, HIDDEN_TEXT, HIDDEN_NOTE,
} from "../tools/user-access/user-access-logic.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const sample = (n) => JSON.parse(readFileSync(ext("samples", n), "utf-8"));

/** Fake REST API (same idea as run_tests.mjs). A route handler may return {fail: "message"} to answer 400. */
function fakeFetch(routes, log = []) {
  return async (url, opts = {}) => {
    const u = new URL(url);
    if (/\/sobjects\/$/.test(u.pathname)) {
      log.push({ method: opts.method || "GET", path: u.pathname, q: null });
      const sobjects = (globalThis.__sobjects || ["User", "UserTerritory2Association"]).map((o) => (typeof o === "string" ? { name: o } : o));
      return { ok: true, status: 200, text: async () => JSON.stringify({ sobjects }) };
    }
    const desc = /\/sobjects\/([\w]+)\/describe\/$/.exec(u.pathname);
    if (desc) {
      log.push({ method: opts.method || "GET", path: u.pathname, q: null });
      const d = (routes.describes || {})[desc[1]];
      if (!d) return { ok: false, status: 404, text: async () => JSON.stringify([{ message: `no describe for ${desc[1]}`, errorCode: "NOT_FOUND" }]) };
      if (d.fail) return { ok: false, status: 403, text: async () => JSON.stringify([{ message: d.fail, errorCode: "INSUFFICIENT_ACCESS" }]) };
      return { ok: true, status: 200, text: async () => JSON.stringify(d) };
    }
    log.push({ method: opts.method || "GET", path: u.pathname, q: u.searchParams.get("q") });
    if (!u.pathname.includes("/query")) throw new Error(`unexpected url ${url}`);
    const q = u.searchParams.get("q");
    // A real org has no relationship name for User.CallCenterId, so any path through it fails.
    if (/CallCenter\./.test(q)) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: "Didn't understand relationship 'CallCenter' in field path. If you are attempting to use a custom relationship, be sure to append the '__r' after the custom relationship name.", errorCode: "INVALID_FIELD" }]) };
    const route = routes.find(([re]) => re.test(q));
    if (!route) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: `no route for ${q}`, errorCode: "TEST" }]) };
    const records = route[1](q);
    if (records.fail) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: records.fail, errorCode: records.code || "TEST" }]) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ done: true, totalSize: records.length, records }) };
  };
}

export const apiFor = (routes, log) => new SfApi({ apiHost: "test.example.com", sessionId: "sid", fetchImpl: fakeFetch(routes, log) });

// A synthetic org for readUserAccess.
export function userRoutes(over = {}) {
  const routes = [
    [/SELECT CallCenterId FROM User/, () => [{ CallCenterId: "04vCC0000000001AAA" }]],
    [/FROM CallCenter WHERE Id = '04vCC0000000001AAA'/, () => [{ Id: "04vCC0000000001AAA", Name: "Demo Line", InternalName: "Demo_Line" }]],
    [/FROM EntityDefinition/, () => []],
    [/FROM Organization/, () => [{ Id: "00DORG000000001AAA" }]],
    [/FROM User WHERE Id/, () => [{ Id: "005A", Name: "Alex Example", Username: "alex@example.com", IsActive: true, ProfileId: "00ePROF00000001AAA",
      Profile: { Name: "Sales Standard", UserLicense: { Name: "Salesforce" } }, UserRole: { Name: "Sales Rep", DeveloperName: "Sales_Rep" } }]],
    [/FROM PermissionSetAssignment/, () => [
      { PermissionSetId: "0PS1", PermissionSetGroupId: null, PermissionSet: { Name: "Opportunity_Edit", Label: "Opportunity Edit", NamespacePrefix: null, Type: "Regular", IsOwnedByProfile: false, LicenseId: null } },
      { PermissionSetId: "0PS2", PermissionSetGroupId: null, PermissionSet: { Name: "Sales_Reports", Label: "Sales Reports", NamespacePrefix: null, Type: "Regular", IsOwnedByProfile: false, LicenseId: "1PL1" } },
      { PermissionSetId: "0PS3", PermissionSetGroupId: null, PermissionSet: { Name: "X00e_profile", Label: "Profile Set", NamespacePrefix: null, Type: "Profile", IsOwnedByProfile: true, LicenseId: null } },
      { PermissionSetId: "0PS4", PermissionSetGroupId: "0PG1", PermissionSet: { Name: "Sales_Core", Label: "Sales Core", NamespacePrefix: null, Type: "Group", IsOwnedByProfile: false, LicenseId: null } },
    ]],
    [/FROM PermissionSetGroup WHERE/, () => [{ Id: "0PG1", DeveloperName: "Sales_Core", MasterLabel: "Sales Core", NamespacePrefix: null, Status: "Updated" }]],
    [/FROM PermissionSetGroupComponent/, () => [
      { PermissionSetGroupId: "0PG1", PermissionSetId: "0PS1" },
      { PermissionSetGroupId: "0PG1", PermissionSetId: "0PS5" },
      { PermissionSetGroupId: "0PG1", PermissionSetId: "0PS6" },
      { PermissionSetGroupId: "0PG1", PermissionSetId: "0PS7" },
    ]],
    [/FROM PermissionSet WHERE Id IN/, () => [
      { Id: "0PS1", Name: "Opportunity_Edit", Label: "Opportunity Edit", Type: "Regular", NamespacePrefix: null, LicenseId: null },
      { Id: "0PS5", Name: "Lead_Convert", Label: "Lead Convert", Type: "Regular", NamespacePrefix: "acme", LicenseId: null },
      { Id: "0PS6", Name: "Mute_Delete", Label: "Mute Delete", Type: "Muting", NamespacePrefix: null, LicenseId: null },
    ]],
    [/FROM MutingPermissionSet/, () => [{ Id: "0PS7", DeveloperName: "Mute_Export", MasterLabel: "Mute Export" }]],
    [/FROM UserLicense WHERE/, () => []],
    [/FROM PermissionSetLicense WHERE Id/, () => [{ Id: "1PL1", MasterLabel: "Reporting Licence" }]],
    [/FROM PermissionSetLicenseAssign/, () => [{ PermissionSetLicense: { DeveloperName: "EinsteinPsl", MasterLabel: "Einstein" } }]],
    [/FROM GroupMember/, () => [
      { Group: { DeveloperName: "All_Sales", Name: "All Sales", Type: "Regular" } },
      { Group: { DeveloperName: "Lead_Triage", Name: "Lead Triage", Type: "Queue" } },
    ]],
    [/FROM UserTerritory2Association/, () => [{ Territory2: { DeveloperName: "North", Name: "North" } }]],
    [/FROM ActivityUsrConnectionStatus/, () => []],
    [/FROM UserEmailCalendarSync/, () => []],
  ];
  for (const [re, fn] of over.routes || []) routes.unshift([re, fn]);
  routes.describes = over.describes || {};
  return routes;
}

export async function run(test) {
  console.log("user access");

  await test("soqlLike escapes backslash, %, _ and quotes", () => {
    assert.equal(soqlLike("50%_off"), "50\\%\\_off");
    assert.equal(soqlLike("a\\b"), "a\\\\b");
    assert.equal(soqlLike("O'Neil"), "O\\'Neil");
  });

  await test("searchUsers builds a safe query and needs every word", async () => {
    const log = [];
    const api = apiFor([[/FROM User WHERE/, () => []]], log);
    await searchUsers(api, `o'neil 100%  a_b \\x`);
    const q = log[0].q;
    assert.ok(q.includes("Name LIKE '%o\\'neil%'") && q.includes("Username LIKE '%o\\'neil%'"), q);
    assert.ok(q.includes("'%100\\%%'"), q);
    assert.ok(q.includes("'%a\\_b%'"), q);
    assert.ok(q.includes("'%\\\\x%'"), q);
    assert.equal(q.split(" AND ").length, 4, "one condition per word, joined by AND");
    assert.match(q, /LIMIT 51$/);
    assert.deepEqual(await searchUsers(api, "   "), { users: [], more: false });
    assert.equal(log.length, 1, "empty text must not query");
  });

  await test("searchUsers maps users, keeps inactive ones marked and reports more", async () => {
    const recs = Array.from({ length: 4 }, (_, i) => ({ Id: `005${i}`, Name: `User ${i}`, Username: `u${i}@example.com`, IsActive: i !== 1, Profile: { Name: "Std" } }));
    const api = apiFor([[/FROM User WHERE/, () => recs]]);
    const r = await searchUsers(api, "user", 3);
    assert.equal(r.users.length, 3);
    assert.equal(r.more, true);
    assert.equal(r.users[1].isActive, false);
    assert.equal(r.users[0].profile, "Std");
  });

  await test("searchUsers: callers that do not opt in send exactly the same query as before", async () => {
    const log = [];
    const api = apiFor([[/FROM User WHERE/, () => []]], log);
    const exact = "SELECT Id, Name, Username, IsActive, Profile.Name FROM User WHERE (Name LIKE '%ann%' OR Username LIKE '%ann%') AND (Name LIKE '%lee%' OR Username LIKE '%lee%') ORDER BY IsActive DESC, Name LIMIT 51";
    await searchUsers(api, "ann lee");
    await searchUsers(api, "ann lee", 50, {});
    await searchUsers(api, "ann lee", 50, { emailAndId: false });
    await searchUsers(api, "005Dm000003Kq1v");
    assert.deepEqual(log.slice(0, 3).map((l) => l.q), [exact, exact, exact]);
    assert.ok(!/Email|OR Id =/.test(log[3].q), "a pasted Id is not looked up unless asked");
    const recs = [{ Id: "005A", Name: "A", Username: "a@example.com", Email: "x@example.com", IsActive: true, Profile: { Name: "P" } }];
    const plain = await searchUsers(apiFor([[/FROM User WHERE/, () => recs]]), "a");
    assert.deepEqual(Object.keys(plain.users[0]), ["id", "name", "username", "isActive", "profile"], "no new field for old callers");
  });

  await test("searchUsers with emailAndId also looks at the email and finds a pasted user Id; the 18 character Id needs its checksum", async () => {
    const log = [];
    const recs = [{ Id: "005Dm000003Kq1vIAC", Name: "Riley Quinn", Username: "riley.quinn@example.com.uat", Email: "riley.quinn@example.com", IsActive: true, Profile: { Name: "P" } }];
    const api = apiFor([[/FROM User WHERE/, () => recs]], log);
    const r = await searchUsers(api, "o'neil@example.com", 50, { emailAndId: true });
    assert.equal(log[0].q, "SELECT Id, Name, Username, Email, IsActive, Profile.Name FROM User WHERE (Name LIKE '%o\\'neil@example.com%' OR Username LIKE '%o\\'neil@example.com%' OR Email LIKE '%o\\'neil@example.com%') ORDER BY IsActive DESC, Name LIMIT 51");
    assert.equal(r.users[0].email, "riley.quinn@example.com");
    await searchUsers(api, "005Dm000003Kq1v", 50, { emailAndId: true });
    assert.ok(log[1].q.includes(") OR Id = '005Dm000003Kq1v' ORDER BY"), log[1].q);
    await searchUsers(api, "005Dm000003Kq1vIAC", 50, { emailAndId: true });
    assert.ok(log[2].q.includes(") OR Id = '005Dm000003Kq1vIAC' ORDER BY"), log[2].q);
    await searchUsers(api, "005Dm000003Kq1vXYZ", 50, { emailAndId: true });
    assert.ok(!log[3].q.includes("OR Id ="), "a wrong checksum is not sent as an Id");
    await searchUsers(api, "riley 005Dm000003Kq1v", 50, { emailAndId: true });
    assert.ok(!log[4].q.includes("OR Id ="), "only a single pasted Id");
    await searchUsers(api, "001Dm000003Kq1v", 50, { emailAndId: true });
    assert.ok(!log[5].q.includes("OR Id ="), "only a user Id (005)");
  });

  await test("matchUsers: the opt-in also searches the email and a pasted Id; by default it is as before", () => {
    const users = [
      { id: "005Dm000003Kq1vIAC", name: "Riley Quinn", username: "riley@example.com.uat", email: "shared@example.com" },
      { id: "005Dm000003Lm2aIAC", name: "Jamie Okoro", username: "jamie@example.com", email: "shared@example.com" },
    ];
    assert.equal(matchUsers(users, "shared@example.com").users.length, 0);
    assert.equal(matchUsers(users, "shared@example.com", 50, { emailAndId: true }).users.length, 2, "an email several users share lists them all");
    assert.deepEqual(matchUsers(users, "005Dm000003Lm2a", 50, { emailAndId: true }).users.map((u) => u.name), ["Jamie Okoro"]);
    assert.deepEqual(matchUsers(users, "005Dm000003Lm2aIAC", 50, { emailAndId: true }).users.map((u) => u.name), ["Jamie Okoro"]);
    assert.equal(matchUsers(users, "005dm000003lm2a", 50, { emailAndId: true }).users.length, 0, "Ids are case-sensitive");
    assert.deepEqual(matchUsers(users, "riley").users.length, 1);
  });

  await test("readUserAccess reads profile, role, licences, groups, queues and territories", async () => {
    const a = await readUserAccess(apiFor(userRoutes()), "005A");
    assert.equal(a.schema, "sf-user-access/1");
    assert.deepEqual(a.user, { id: "005A", name: "Alex Example", username: "alex@example.com", isActive: true });
    assert.equal(a.sections.profile[0].label, "Sales Standard");
    assert.equal(a.sections.profile[0].licence, "Salesforce");
    assert.equal(a.sections.role[0].label, "Sales Rep");
    assert.deepEqual(a.sections.permissionSetLicenses.map((x) => x.key), ["EinsteinPsl"]);
    assert.deepEqual(a.sections.publicGroups.map((x) => x.key), ["All_Sales"]);
    assert.deepEqual(a.sections.queues.map((x) => x.key), ["Lead_Triage"]);
    assert.deepEqual(a.sections.territories.map((x) => x.key), ["North"]);
    assert.deepEqual(a.warnings, []);
    validateAccess(a);
  });

  await test("readUserAccess leaves out profile-owned and Group-type sets, and shows how each is reached", async () => {
    const a = await readUserAccess(apiFor(userRoutes()), "005A");
    const keys = a.sections.permissionSets.map((p) => p.key);
    assert.deepEqual(keys, ["acme__Lead_Convert", "Opportunity_Edit", "Sales_Reports"]);
    const by = Object.fromEntries(a.sections.permissionSets.map((p) => [p.key, p]));
    assert.equal(by.Opportunity_Edit.direct, true);
    assert.deepEqual(by.Opportunity_Edit.groups.map((g) => g.label), ["Sales Core"]);
    assert.equal(howText(by.Opportunity_Edit), "Assigned directly and through the group Sales Core");
    assert.equal(howText(by["acme__Lead_Convert"]), "Through the group Sales Core");
    assert.equal(howText(by.Sales_Reports), "Assigned directly");
    assert.equal(by.Sales_Reports.licence, "Reporting Licence");
  });

  await test("readUserAccess shows muting permission sets on the group and does not crash", async () => {
    const a = await readUserAccess(apiFor(userRoutes()), "005A");
    assert.equal(a.sections.permissionSetGroups.length, 1);
    assert.deepEqual(a.sections.permissionSetGroups[0].muting.sort(), ["Mute Delete", "Mute Export"]);
    assert.ok(!a.sections.permissionSets.some((p) => /Mute/.test(p.key)));
    // A muting object the user cannot read only adds a warning.
    const b = await readUserAccess(apiFor(userRoutes({ routes: [[/FROM MutingPermissionSet/, () => ({ fail: "No access to MutingPermissionSet" })]] })), "005A");
    assert.ok(b.warnings.some((w) => /muting/i.test(w)));
    assert.deepEqual(b.sections.permissionSetGroups[0].muting, ["Mute Delete"]);
  });

  await test("a territory query failure becomes a plain message and a warning, not a throw", async () => {
    const off = userRoutes({ routes: [[/FROM UserTerritory2Association/, () => ({ fail: "sObject type 'UserTerritory2Association' is not supported.", code: "INVALID_TYPE" })]] });
    const a = await readUserAccess(apiFor(off), "005A");
    assert.deepEqual(a.sections.territories, []);
    assert.equal(a.unavailable.territories, "Territories are not turned on in this org.");
    assert.ok(a.warnings.some((w) => w.includes("UserTerritory2Association")));
    assert.equal(a.sections.permissionSets.length, 3, "other areas still read");
    const denied = userRoutes({ routes: [[/FROM GroupMember/, () => ({ fail: "insufficient access", code: "INSUFFICIENT_ACCESS" })]] });
    const b = await readUserAccess(apiFor(denied), "005A");
    assert.match(b.unavailable.queues, /could not be read\. Your user may not have permission to see this\. Ask an admin to check\./);
    assert.ok(!/insufficient/.test(b.unavailable.queues), "raw error stays out of the plain message");
    validateAccess(b);
  });

  await test("territories are skipped, with no query, when the org does not list UserTerritory2Association", async () => {
    const log = [];
    globalThis.__sobjects = ["User", "Account"];
    try {
      const a = await readUserAccess(apiFor(userRoutes(), log), "005A");
      assert.deepEqual(a.sections.territories, []);
      assert.equal(a.unavailable.territories, "Territories are not turned on in this org.");
      assert.deepEqual(a.warnings, []);
      assert.ok(!log.some((c) => /UserTerritory2Association/.test(c.q || "")), "no territory query");
      assert.equal(log.filter((c) => /\/sobjects\/$/.test(c.path)).length, 1, "one describeGlobal call");
      assert.equal(a.sections.permissionSets.length, 3, "other areas still read");
    } finally { delete globalThis.__sobjects; }
  });

  await test("plural helper: 1 is singular, 0 and many are plural", () => {
    assert.equal(plural(1, "license", "licenses"), "1 license");
    assert.equal(plural(0, "territory", "territories"), "0 territories");
    assert.equal(countText(1, "permissionSetGroups"), "1 permission set group");
    assert.equal(countText(3, "permissionSetGroups"), "3 permission set groups");
    assert.equal(countText(1, "territories"), "1 territory");
    assert.equal(countText(2, "queues"), "2 queues");
  });

  await test("a group shows its muting permission set as \"Muting permission set: ...\"", () => {
    const g = { key: "G", label: "G", muting: ["Delete Muted"] };
    assert.equal(detailText("permissionSetGroups", g), "Muting permission set: Delete Muted");
    assert.equal(detailText("permissionSetGroups", { ...g, muting: ["A", "B"] }), "Muting permission sets: A, B");
    assert.ok(!/Muted by/.test(detailText("permissionSetGroups", g)));
  });

  await test("readUserAccess sends only GET requests to /services/data/", async () => {
    const log = [];
    await readUserAccess(apiFor(userRoutes(), log), "005A");
    assert.ok(log.length > 8);
    for (const c of log) {
      assert.equal(c.method, "GET");
      assert.ok(c.path.startsWith("/services/data/"), c.path);
    }
  });

  await test("compareUsers matches by API name even when the Ids differ", () => {
    const a = sample("user_a.json");
    const b = sample("user_b.json");
    // Same items, different Ids and labels, as if the user came from another org.
    const b2 = structuredClone(b);
    b2.user.id = "005OTHERORG00000X";
    const r = compareUsers(a, b2);
    const row = (k, key) => r.sections[k].find((x) => x.key === key);
    assert.equal(row("permissionSets", "Sales_Reports").status, "same");
    assert.equal(row("permissionSets", "Quote_Approver").status, "onlyA");
    assert.equal(row("permissionSets", "Campaign_Manager").status, "onlyB");
    assert.equal(row("permissionSets", "Opportunity_Edit").status, "differ", "direct and via group for A, group only for B");
    assert.equal(row("publicGroups", "All_Sales_Staff").status, "same");
    assert.equal(row("territories", "Northeast_Region").status, "onlyA");
  });

  await test("compareUsers counts only-A, only-B and same, and writes a verdict", () => {
    const r = compareUsers(sample("user_a.json"), sample("user_b.json"));
    assert.deepEqual(r.counts.queues, { onlyA: 1, onlyB: 0, same: 1, differ: 0, unread: 0, total: 2, totalA: 2, totalB: 1 });
    assert.deepEqual(r.counts.publicGroups, { onlyA: 1, onlyB: 1, same: 1, differ: 0, unread: 0, total: 3, totalA: 2, totalB: 2 });
    assert.deepEqual(r.counts.permissionSets, { onlyA: 1, onlyB: 1, same: 2, differ: 1, unread: 0, total: 5, totalA: 4, totalB: 4 });
    assert.deepEqual(r.counts.territories, { onlyA: 1, onlyB: 0, same: 0, differ: 0, unread: 0, total: 1, totalA: 1, totalB: 0 });
    assert.match(r.verdict.text, /Alex Example and Blake Sample each have access the other does not \(\d+ differences in total\)\./);
    const twin = structuredClone(sample("user_a.json"));
    twin.user.username = "alex.two@example.com";
    const same = compareUsers(sample("user_a.json"), twin);
    assert.match(same.verdict.text, /same access/);
    assert.equal(same.verdict.level, "good");
    assert.notEqual(same.names.a, same.names.b, "same name twice gets the username added");
    const lessA = structuredClone(sample("user_a.json"));
    for (const k of SECTION_KEYS) lessA.sections[k] = [];
    assert.match(compareUsers(sample("user_a.json"), lessA).verdict.text, /has everything .* has, and more/);
  });

  await test("CSV: header row, quoting, Excel BOM", () => {
    const r = compareUsers(sample("user_a.json"), sample("user_b.json"));
    const rows = toRows(r);
    assert.deepEqual(rows[0].slice(0, 4), ["Area", "Item", "API name", "Difference"]);
    assert.equal(rows[0][4], "Alex Example");
    assert.ok(toRows(r, "queues").every((x, i) => i === 0 || x[0] === "Queues"));
    const single = toRowsSingle(sample("user_a.json"), "territories");
    assert.deepEqual(single[0], ["User", "Username", "Area", "Item", "API name", "Details"]);
    assert.equal(single.length, 2);
    const csv = toCsv([["Item", "Details"], ['He said "hi", ok', "line\nbreak"], ["plain", ""]]);
    assert.ok(csv.startsWith("﻿Item,Details\r\n"));
    assert.ok(csv.includes('"He said ""hi"", ok","line\nbreak"\r\n'));
    assert.ok(csv.endsWith("plain,\r\n"));
  });

  await test("CSV: detail lines are joined with '; ', no line breaks inside cells", () => {
    const set = { key: "P", label: "P", direct: false, groups: [{ key: "G", label: "G" }], licence: "Reporting License" };
    const mk = (items) => ({
      schema: "sf-user-access/1", user: { name: "U", username: "u@example.com" }, unavailable: {}, warnings: [],
      sections: { permissionSets: items },
    });
    const r = compareUsers(mk([set]), mk([]));
    const rows = toRows(r, "permissionSets");
    assert.ok(rows.length > 1);
    const cells = rows.flat();
    assert.ok(cells.every((c) => !String(c).includes("\n")));
    assert.ok(cells.some((c) => String(c).includes("; ")));
    const csv = toCsv(rows);
    assert.ok(!/\n(?!$)/.test(csv.replace(/\r\n/g, "")));
    const single = toRowsSingle(mk([set]), "permissionSets");
    assert.ok(single.flat().every((c) => !String(c).includes("\n")) && single.flat().some((c) => String(c).includes("; ")));
  });

  await test("both sample files load and validate, and overlap", () => {
    const a = validateAccess(sample("user_a.json"));
    const b = validateAccess(sample("user_b.json"));
    assert.ok(a.user.username.endsWith("@example.com") && b.user.username.endsWith("@example.com"));
    assert.ok(summarize(a).permissionSets > 0);
    assert.throws(() => validateAccess({ schema: "nope" }), /schema/i);
    assert.throws(() => validateAccess({ schema: "sf-user-access/1", user: { name: "x" }, sections: {} }), /missing/);
    const r = compareUsers(a, b);
    const some = (k, s) => r.sections[k].some((x) => x.status === s);
    assert.ok(some("permissionSets", "same") && some("permissionSets", "onlyA") && some("permissionSets", "onlyB"));
    assert.ok(r.sections.territories.length === 1);
  });

  await test("demo search matches every word of name or username", () => {
    const users = [sample("user_a.json"), sample("user_b.json")].map((x) => x.user);
    assert.deepEqual(matchUsers(users, "example alex").users.map((u) => u.name), ["Alex Example"]);
    assert.equal(matchUsers(users, "example.com").users.length, 2);
    assert.equal(matchUsers(users, "zzz").users.length, 0);
  });

  await test("wording: details on separate lines, hidden Details column rule, total in verdict, Different", () => {
    const set = { key: "P", label: "P", direct: true, groups: [{ key: "G", label: "G" }], licence: "Reporting License" };
    assert.equal(detailText("permissionSets", set), "Assigned directly and through the group G\nNeeds license: Reporting License");
    assert.equal(detailText("profile", { key: "p", licence: "Salesforce" }), "User license: Salesforce");
    assert.equal(detailText("permissionSetGroups", { key: "g", muting: [], status: "Outdated" }), "Not up to date (Outdated). In Setup, open this group and wait for its status to say Updated.");
    assert.equal(hasDetails(singleRows(sample("user_a.json"), "queues")), false);
    assert.equal(hasDetails([{ detail: "" }, { detail: "x" }]), true);
    assert.equal(statusText("differ"), "Different");
    const r = compareUsers(sample("user_a.json"), sample("user_b.json"));
    const total = Object.values(r.counts).reduce((n, c) => n + c.onlyA + c.onlyB + c.differ, 0);
    assert.ok(r.verdict.text.includes(`(${total} differences in total)`));
  });

  await test("a missing user gets a plain message", async () => {
    await assert.rejects(readUserAccess(apiFor([[/FROM User WHERE/, () => []]]), "005X"), /could not be found.*Search again/);
  });

  // ---- comparison cards ----
  const mk = (name, sections) => validateAccess({
    schema: "sf-user-access/1", user: { id: name, name, username: `${name}@x.test`, isActive: true },
    sections: Object.fromEntries(SECTION_KEYS.map((k) => [k, (sections[k] || []).map((x) => (typeof x === "string" ? { key: x, label: x } : x))])),
  });
  const say = (lines) => lines.map((l) => l.segs.map((g) => g.text).join(""));
  const five = ["g1", "g2", "g3", "g4", "g5"];

  await test("cards: 5 shared groups and 1 only for the second user", () => {
    const r = compareUsers(mk("Ann", { permissionSetGroups: five }), mk("Bob", { permissionSetGroups: [...five, "g6"] }));
    assert.deepEqual(say(userCardLines(r, "permissionSetGroups")), ["5 permission set groups both have", "0 only Ann has", "1 only Bob has"]);
    const lines = userCardLines(r, "permissionSetGroups");
    assert.equal(lines[1].segs[2].side, "a");
    assert.equal(lines[2].segs[2].side, "b");
    assert.equal(lines[0].segs[0].bold, true);
  });

  await test("cards: singular noun, thousands separators, same-in-both line after the numbers", () => {
    const r = compareUsers(mk("Ann", { queues: ["q"] }), mk("Bob", { queues: ["q"] }));
    assert.deepEqual(say(userCardLines(r, "queues")), ["1 queue both have", "0 only Ann has", "0 only Bob has", "✓ Same in both"]);
    const many = Array.from({ length: 1200 }, (_, i) => `t${i}`);
    const big = compareUsers(mk("Ann", { territories: many }), mk("Bob", {}));
    assert.equal(say(userCardLines(big, "territories"))[1], "1,200 only Ann has");
  });

  await test("cards: permission sets show the assigned-differently line", () => {
    const direct = { key: "ps1", label: "ps1", direct: true, groups: [] };
    const viaGroup = { key: "ps1", label: "ps1", direct: false, groups: [{ key: "g", label: "G" }] };
    const r = compareUsers(mk("Ann", { permissionSets: [direct, "ps2"] }), mk("Bob", { permissionSets: [viaGroup] }));
    assert.deepEqual(say(userCardLines(r, "permissionSets")), [
      "1 permission set both have", "1 only Ann has", "0 only Bob has", "1 of those assigned differently (directly or through a group)"]);
    // other areas never show that line
    assert.equal(userCardLines(r, "queues").length, 1);
  });

  await test("cards: neither has any", () => {
    const r = compareUsers(mk("Ann", {}), mk("Bob", {}));
    assert.deepEqual(say(userCardLines(r, "publicGroups")), ["Neither has any"]);
  });

  await test("cards: profile and role show the value", () => {
    const r = compareUsers(mk("Ann", { profile: ["Standard"], role: ["East"] }), mk("Bob", { profile: ["Standard"], role: [] }));
    assert.deepEqual(say(userCardLines(r, "profile")), ["✓ Same in both: Standard"]);
    assert.deepEqual(say(userCardLines(r, "role")), ["Ann: East", "Bob: no role"]);
    const d = compareUsers(mk("Ann", { profile: ["Standard"] }), mk("Bob", { profile: ["Admin"] }));
    assert.deepEqual(say(userCardLines(d, "profile")), ["Ann: Standard", "Bob: Admin"]);
  });

  await test("cards: neither has a role or profile reads as same", () => {
    const r = compareUsers(mk("Ann", {}), mk("Bob", {}));
    assert.deepEqual(say(userCardLines(r, "role")), ["✓ Same in both: no role"]);
    assert.deepEqual(say(userCardLines(r, "profile")), ["✓ Same in both: no profile"]);
    assert.equal(userCardLines(r, "role")[0].cls, "same");
    assert.equal(r.counts.role.onlyA + r.counts.role.onlyB + r.counts.role.differ, 0);
  });

  await test("cards: one has a role, the other none", () => {
    const r = compareUsers(mk("Ann", { role: ["East"] }), mk("Bob", {}));
    assert.deepEqual(say(userCardLines(r, "role")), ["Ann: East", "Bob: no role"]);
    const r2 = compareUsers(mk("Ann", {}), mk("Bob", { role: ["West"] }));
    assert.deepEqual(say(userCardLines(r2, "role")), ["Ann: no role", "Bob: West"]);
  });

  await test("page markup (#248): one-line intro, closed folds, Show access button, mode links, plain labels, shared footer", () => {
    const html = readFileSync(ext("tools/user-access/user-access.html"), "utf-8");
    const js = readFileSync(ext("tools/user-access/user-access.js"), "utf-8");
    assert.match(html, /<h2 class="step">Choose a user<\/h2>/);
    assert.ok(html.includes("Type part of a name or username. Add a second user to compare the two."));
    assert.match(html, /<details class="how">\s*<summary>What is covered<\/summary>/);
    const demoTry = html.match(/<details class="demo-try"[^>]*>[\s\S]*?<\/details>/)[0];
    assert.ok(!/\sopen[\s>]/.test(demoTry.split(">")[0] + ">"), "the demo fold starts closed");
    assert.match(demoTry, /Things to try in this demo \((\d+)\)/);
    assert.equal((demoTry.match(/<li>/g) || []).length, Number(demoTry.match(/demo \((\d+)\)/)[1]), "the count is the number of hints");
    assert.match(html, /<button id="run" class="primary">Show access<\/button>/);
    assert.match(html, /<button id="modeOther" class="link">Compare with the same person in another org<\/button>/);
    assert.match(html, /<button id="modeSame" class="link" hidden>Compare two users in this org<\/button>/);
    assert.ok(!html.includes('class="seg">\n        <button id="modeSame"'), "no segmented mode switch above the boxes");
    assert.ok(html.includes('<span id="labelA">User</span>') && html.includes('<span id="labelB">Second user (optional)</span>'));
    assert.ok(html.includes("matched by their code name (API name); a different label is flagged."));
    assert.ok(html.includes('<p class="footer">Read-only: nothing in Salesforce is changed.</p>'));
    assert.match(js, /makeCombo\(\{/);
    assert.match(js, /render: renderUser/);
    assert.match(js, /empty: USER_NOT_FOUND/);
    assert.match(js, /setDisabledReason\(\$\("#run"\), runReason\(\)\)/);
    assert.match(js, /"Choose a user first\."/);
    assert.match(js, /"Choose the other org first\."/);
    assert.match(js, /"Choose from the list, not typed text\."/, "typed text that is not a picked user disables the button with a reason");
    assert.match(js, /onDirty: \(\) => \{[^}]*if \(emptiedChoice\(side\)\) removeSide\(side\);[^}]*syncView\(\);/, "an emptied box clears its side at once (not 'typed text')");
    assert.match(js, /const emptiedChoice = \(side\) => !!combos\[side\] && !!combos\[side\]\.chosen && combos\[side\]\.input\.value\.trim\(\) === ""/, "empty or spaces-only counts as emptied");
    assert.match(js, /\$\("#results"\)\.hidden = !a \|\| anyDirty\(\)/, "a typed-over box hides the shown result");
    assert.ok(!/showOrg\(\$|function showOrg\(o, host, via\)/.test(js) && js.includes("showDemoOrg"), "uses the shared org line");
    assert.ok(!/combos\.[ab]\.input\.focus\(\)|\$\("#input-a"\)\.focus/.test(js), "page focus never opens a list");
  });

  // ---- call center and custom settings ----
  const IDS = { userId: "005USER00000001AAA", profileId: "00ePROF00000001AAA", orgId: "00DORG000000001AAA" };
  const row = (owner, vals) => ({ SetupOwnerId: owner, ...vals });
  const boolF = { name: "Bypass__c", label: "Bypass validation rules", type: "boolean" };
  const numF = { name: "Size__c", label: "Batch size", type: "double" };
  const textF = { name: "Note__c", label: "Note", type: "string" };
  const by = (r, n) => r.find((x) => x.name === n);

  await test("hierarchy rule: user beats profile beats org, field by field", () => {
    const rows = [
      row(IDS.orgId, { Size__c: 50, Note__c: "org note" }),
      row(IDS.profileId, { Size__c: 100, Note__c: "profile note" }),
      row(IDS.userId, { Size__c: 200, Note__c: "user note" }),
    ];
    const r = resolveHierarchy([numF, textF], rows, IDS);
    assert.deepEqual([by(r, "Size__c").value, by(r, "Size__c").source, by(r, "Size__c").orgDefault], [200, "user", 50]);
    assert.deepEqual([by(r, "Note__c").value, by(r, "Note__c").source], ["user note", "user"]);
  });

  await test("hierarchy rule: a null at a lower level falls through, per field", () => {
    const rows = [
      row(IDS.orgId, { Size__c: 50, Note__c: "org note" }),
      row(IDS.profileId, { Size__c: 100, Note__c: null }),
      row(IDS.userId, { Size__c: null, Note__c: null }),
    ];
    const r = resolveHierarchy([numF, textF], rows, IDS);
    assert.deepEqual([by(r, "Size__c").value, by(r, "Size__c").source], [100, "profile"], "user null falls to profile");
    assert.deepEqual([by(r, "Note__c").value, by(r, "Note__c").source], ["org note", "org"], "both null fall to org");
    // no user or profile row at all
    const r2 = resolveHierarchy([numF], [row(IDS.orgId, { Size__c: 50 })], IDS);
    assert.deepEqual([r2[0].value, r2[0].source], [50, "org"]);
    // nothing set anywhere
    const r3 = resolveHierarchy([numF], [], IDS);
    assert.deepEqual([r3[0].value, r3[0].source, r3[0].orgDefault], [null, null, null]);
  });

  await test("hierarchy rule: a checkbox false at user level beats true at profile level", () => {
    const rows = [row(IDS.orgId, { Bypass__c: false }), row(IDS.profileId, { Bypass__c: true }), row(IDS.userId, { Bypass__c: false })];
    const r = resolveHierarchy([boolF], rows, IDS);
    assert.deepEqual([r[0].value, r[0].source], [false, "user"]);
    // the user's false equals the org default, so nothing is shown for this user
    assert.deepEqual(settingItems({ api: "S__c", label: "S" }, [boolF], rows, IDS), []);
    // ids of 15 and 18 characters match
    const r15 = resolveHierarchy([boolF], [row(IDS.profileId.slice(0, 15), { Bypass__c: true })], IDS);
    assert.equal(r15[0].source, "profile");
  });

  await test("only fields that differ from the org default are listed", () => {
    const rows = [
      row(IDS.orgId, { Bypass__c: false, Size__c: 50, Note__c: "same" }),
      row(IDS.profileId, { Bypass__c: true, Size__c: 50, Note__c: "same" }),
      row(IDS.userId, { Bypass__c: false, Size__c: 75, Note__c: null }),
    ];
    const items = settingItems({ api: "ns__Auto__c", label: "Automation Settings" }, [boolF, numF, textF], rows, IDS);
    assert.deepEqual(items.map((i) => i.key), ["ns__Auto__c.Size__c"]);
    const it = items[0];
    assert.deepEqual([it.label, it.valueText, it.sourceText, it.orgDefaultText], ["Automation Settings: Batch size", "75", "This user", "50"]);
    assert.deepEqual([it.setting.api, it.field.api, it.field.label], ["ns__Auto__c", "Size__c", "Batch size"]);
    // an unchecked checkbox with no org row is the same as the default; checked is not
    const none = settingItems({ api: "S__c", label: "S" }, [boolF], [row(IDS.userId, { Bypass__c: false })], IDS);
    assert.equal(none.length, 0);
    const on = settingItems({ api: "S__c", label: "S" }, [boolF], [row(IDS.profileId, { Bypass__c: true })], IDS);
    assert.deepEqual([on[0].valueText, on[0].sourceText, on[0].orgDefaultText], ["Checked", "Their profile", "Not checked"]);
    assert.equal(valueText("string", null), "Not set");
  });

  const csItem = (api, field, value, source, orgDefault, type = "boolean") => settingItems(
    { api, label: api.replace("__c", "") }, [{ name: field, label: field.replace("__c", ""), type }],
    [row(IDS.orgId, { [field]: orgDefault }), row(source === "user" ? IDS.userId : IDS.profileId, { [field]: value })], IDS)[0];
  const withCs = (name, items, info) => ({ ...mk(name, { customSettings: items }), customSettingsInfo: info });

  await test("secret-like custom setting fields: name rule", () => {
    assert.equal(isSecretLike({ name: "Profile_Key__c", label: "Profile", type: "string" }), true);
    assert.equal(isSecretLike({ name: "Api_Token__c", label: "x", type: "string" }), true);
    assert.equal(isSecretLike({ name: "Client_Secret__c", type: "string" }), true);
    assert.equal(isSecretLike({ name: "Pw__c", label: "Admin PASSWORD", type: "string" }), true, "label match, any case");
    assert.equal(isSecretLike({ name: "X__c", label: "Private info", type: "string" }), true);
    assert.equal(isSecretLike({ name: "Use_Key__c", label: "Use key", type: "boolean" }), false, "checkbox exempt");
    assert.equal(isSecretLike({ name: "Batch_Size__c", label: "Batch size", type: "double" }), false);
  });

  await test("a hidden field that differs is listed with the hidden text everywhere and the raw value never appears", () => {
    const RAW = "RAWSECRET-0123456789-abcdef";
    const RAW2 = "OTHERSECRET-9876543210-fedcba";
    const field = { name: "Profile_Key__c", label: "Profile Key", type: "string" };
    const mkItems = (userVal, orgVal) => settingItems({ api: "S__c", label: "S" }, [field], [row(IDS.orgId, { Profile_Key__c: orgVal }), row(IDS.userId, { Profile_Key__c: userVal })], IDS);
    const itemsA = mkItems(RAW, "ORGDEFAULT-RAW-VALUE");
    assert.equal(itemsA.length, 1, "a hidden field that differs is still listed");
    assert.equal(itemsA[0].valueText, HIDDEN_TEXT);
    assert.equal(itemsA[0].orgDefaultText, HIDDEN_TEXT);
    assert.equal(mkItems("ORGDEFAULT-RAW-VALUE", "ORGDEFAULT-RAW-VALUE").length, 0, "equal to the org default is not listed");
    const a = withCs("Ann", itemsA, { found: 1, examined: 1, hierarchy: 1, failed: 0, capped: false });
    const b = withCs("Bob", mkItems(RAW2, "ORGDEFAULT-RAW-VALUE"), { found: 1, examined: 1, hierarchy: 1, failed: 0, capped: false });
    const c = withCs("Cy", mkItems(RAW, "ORGDEFAULT-RAW-VALUE"), { found: 1, examined: 1, hierarchy: 1, failed: 0, capped: false });
    const none = withCs("Dee", [], { found: 1, examined: 1, hierarchy: 1, failed: 0, capped: false });
    assert.equal(compareUsers(a, b).sections.customSettings[0].status, "differ", "different hidden values still differ");
    assert.equal(compareUsers(a, c).sections.customSettings[0].status, "same", "equal hidden values are the same");
    const r = compareUsers(a, none);
    assert.equal(r.sections.customSettings[0].detailB, `Same as the org default: ${HIDDEN_TEXT}`);
    const all = JSON.stringify([singleRows(a, "customSettings"), compareUsers(a, b).sections, r.sections, toRows(compareUsers(a, b)), toRows(r, "customSettings"), toRowsSingle(a), toRowsSingle(a, "customSettings"), toCsv(toRows(compareUsers(a, b))), toCsv(toRowsSingle(a)), itemsA]);
    for (const raw of [RAW, RAW2, "ORGDEFAULT-RAW-VALUE"]) assert.ok(!all.includes(raw), `${raw} must not appear`);
    assert.ok(singleRows(a, "customSettings")[0].detail.includes(HIDDEN_TEXT));
    assert.ok(toCsv(toRowsSingle(a)).includes(HIDDEN_TEXT));
    assert.ok(toCsv(toRows(compareUsers(a, b))).includes(HIDDEN_TEXT));
  });

  // ---- hiding by content (issue #28): made-up strings only, nothing in a real provider's key format ----
  const KEY1 = "a8F3kL9qZ2mX7vB4nR6tY1wE5sD0hJ";
  const KEY2 = "q7W2eR5tY8uI1oP4aS6dF9gH3jK0lZ";
  const MUST_HIDE = [
    KEY1,
    "3fa85f6457174562b3fc2c963f66afa6d41d8cd9",
    "123e4567-e89b-12d3-a456-426614174000",
    "Xk3Jd9Qw2Lm5Zr8Tn4Vb.Hy7Cp1Fs6Ga0Eu3Wo9Ri2.Mz5Nx8Kq1Ld4Bv7Tj0Ye3Ca6Uf9",
    "https://api.example.com/v1/sync?token=k4R9m2X7c1V8b5N3z6L0",
    "https://example.com/hook?x=1&api_key=Qm7Tz2Lp9Wc4",
    "https://example.com/app#access_token=Hk3Vd8Rn5Yb2Xs",
    "?token=k4R9m2X7c1V8",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0MTIzIn0.c2lnbmF0dXJlMTIzNDU2",
    "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0MTIzIn0",
    "Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3BxcnN0dXZ3eHl6QUJDREVGR0g+/aB3dE5gH7=",
    "https://example.com/cb?token=a8F3kL9qZ2mX7vB4nR6tY1wE5sD0hJ",
    "Zm9vYmFyMTIzNDU2Nzg5MGFiY2RlZmdoaWprbG1ub3BxcnN0dQ==",
    // keys cut into Id-sized pieces must still be hidden
    "ZV57N5e0vE5istK=tswKda912gbcSz1", "cKEmGDUnVT/GiTkL7NOWj8hhHz/0exVY1aCLJ", "/lM8ISWZTlR0y2vJzsy/yrFyYEEs3uj5Ujc59C",
  ];
  // Real-shaped Salesforce Ids: 15 characters plus the correct case checksum.
  const ID1 = sfId18("a0B5g000004XyZ1"), ID2 = sfId18("a0B5g000004XyZ2"), ID3 = sfId18("a0B5g000004XyZ3");
  // Accepted misses (decision for issue #28): a random key inside a URL path is judged by nothing but its shape, and
  // that guess hid ordinary addresses, so only the whole value and secret-named parameters are checked.
  const ACCEPTED_MISSES = ["https://hooks.example.com/services/x9Y8z7W6v5U4t3S2r1Q0p9O8"];
  const MUST_SHOW = [
    "Customer_Support_Queue_2024", "CustomerSupportQueue2024", "john.smith2024@example.com",
    "001000000000001AAA", "001000000000001AAA,001000000000002AAA", "001000000000001AAA; 001000000000002AAA", `${ID1}`,
    "https://example.com/help/getting-started", `https://example.my.example.com/lightning/r/${ID1}/view`,
    "Opp_Stage_Mapping_v2_2024_Final", "12345678901234567890", "ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyz",
    "v2.3.14-release", "en_US", "EUR", "+1 555 0100", "Bypass validation rules",
    "12345678901234567890123456789012", "2026-11-27T10:15:30.000+0000", "", "x",
    `https://x.my.salesforce.com/apex/Page?id=${ID1}`, `retURL=%2F${ID1}`, `retURL=%2f${ID1}`,
    `https://x.my.salesforce.com/apex/Page?ids=${ID1},${ID2},${ID3}`,
    `/apex/Page?id=${ID1}&retURL=%2F${ID2}`, `id%3D${ID1}`,
    // lists of words, paths and URLs (round 3): / = + are separators, not switches
    "Account/Contact/Opportunity/Lead/Case/Task", "Read/Write/Create/Edit/Delete/ViewAll/ModifyAll",
    "True/False/True/False/True/False", "USD/EUR/GBP/JPY/CAD/AUD/CHF", "Mon/Tue/Wed/Thu/Fri/Sat/Sun", "Jan/Feb/Mar/Apr/May/Jun",
    "Sales/EMEA/UK/London/Team1/Group2", "Parent/Child/Grandchild/Great/Great2", "Id=Name=Type=Industry=Owner",
    "C:/Users/Public/Documents/Exports/2024", "/home/sfdc/export/Q4/Final/Report.csv", "/Users/jane/Documents/Reports/Quarterly/Q4/Summary.xlsx",
    "https://example.com/Home/Index/Page/View/Edit/List", "https://example.com/docs/V2/Api/Ref/Guide/Intro/Start",
    "ws=/lightning/r/Account/x/view", `https://x.lightning.force.com/lightning/page/home?ws=%2Flightning%2Fr%2FAccount%2F${ID1}%2Fview`,
    // 15-character Ids (6th character 0) in URLs
    "recordId=001Dm0000012AbC", "retURL=%2F001Dm0000012AbC", "accountId=a0B5g0000XyZ1Qw", "filterName=00B5g00000AbCdE",
    "https://x.lightning.force.com/lightning/r/Account/001Dm0000012AbC/view",
    // ordinary values that earlier rules wrongly hid (issue #28, rounds 1 to 4); Level1Level2Level3Level4 and Release2024Q4Wave3Final17 now show
    "Level1Level2Level3Level4", "Release2024Q4Wave3Final17",
    "https://example.com/api/v1/customers/search", "/services/apexrest/v1/accounts", "https://example.com/services/data/v61.0/sobjects/Account",
    "Step1/Step2/Step3/Step4/Step5", "Q1FY24/Q2FY24/Q3FY24/Q4FY24", "Site1/Site2/Site3/Site4/Site5", "v1/v2/v3/v4/v5/v6/v7/v8",
    "M1/M2/M3/M4/M5/M6/M7/M8/M9/M10/M11/M12", "CamelCaseNameWithManyWordsInIt",
    // REST endpoints
    "https://api.example.com/v2/orders/lookup/byCustomer", "/services/apexrest/v2/opportunities/bulkUpdate", "https://example.com/services/data/v61.0/query",
    "https://example.com/services/data/v58.0/sobjects/Contact/describe", "/api/v3/inventory/warehouses/regionalStock",
    // numbered lists with different separators
    "Step1,Step2,Step3,Step4,Step5,Step6", "Region1;Region2;Region3;Region4;Region5", "Queue_1_Queue_2_Queue_3_Queue_4_Queue_5", "Team-1-Team-2-Team-3-Team-4-Team-5",
    "Item1_Item2_Item3_Item4_Item5_Item6", "Tier1/Tier2/Tier3/Tier4/Tier5/Tier6/Tier7",
    // camel-case and Pascal-case names with digits
    "OpportunityStageMapping2024Q4", "EmeaSalesTeam1Group2Region3", "customerSupportQueueRegion2", "AccountTerritoryAssignmentRule2025",
    // Salesforce URLs with 15- and 18-character Ids
    `https://example.my.salesforce.com/lightning/r/Account/${ID1}/view`, "https://example.my.salesforce.com/lightning/r/Contact/003Dm00000AbCdE/view",
    "https://example.my.salesforce.com/apex/ReportPage?id=00OWx000001AbCd&mode=print",
    // file paths and sentences
    "C:\Users\Public\Documents\Exports", "/var/log/salesforce/sync/2026/11/27/export.log", "/opt/integrations/customer-sync/config/prod.json",
    "Contact the integration team before changing this value, then run the nightly sync again.", "The fallback region is EMEA-West unless a user overrides it.",
  ];
  // Accepted false hides (rare: several short words with digits); this pins what they do today.
  const KNOWN_FALSE_HIDES = ["User1User2User3User4User5User6", "FY2024Q4Budget2025Q1Plan"];

  await test("looksLikeKey: key-like text is hidden, ordinary values are not, non-text is never checked", () => {
    for (const v of MUST_HIDE) assert.equal(looksLikeKey(v), true, `should hide: ${v}`);
    for (const v of MUST_SHOW) assert.equal(looksLikeKey(v), false, `should show: ${v}`);
    for (const v of ACCEPTED_MISSES) assert.equal(looksLikeKey(v), false, `accepted miss changed: ${v}`);
    for (const v of [12345, true, false, null, undefined, 3.14159265358979, { a: KEY1 }]) assert.equal(looksLikeKey(v), false);
  });

  await test("looksLikeKey: seeded statistics (random keys are hidden, ordinary values are not)", () => {
    let seed = 20261127;
    const rnd = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const AN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const gen = (alphabet, n) => { let o = ""; for (let i = 0; i < n; i++) o += alphabet[Math.floor(rnd() * alphabet.length)]; return o; };
    const len = (lo, hi) => lo + Math.floor(rnd() * (hi - lo + 1));
    const kinds = {
      "base64 with / and +, 40 characters": [() => gen(AN + "+/", 40), 0.01],
      "base64 with padding, 24 to 64 characters": [() => { const n = len(24, 64); return gen(AN + "+/", n) + "=".repeat((4 - (n % 4)) % 4); }, 0.01],
      "mixed alphanumerics, 32 to 64": [() => gen(AN, len(32, 64)), 0.01],
      "mixed alphanumerics, 20 to 31": [() => gen(AN, len(20, 31)), 0.05],
      "URL query token, 24 to 40": [() => "https://example.com/cb?token=" + gen(AN, len(24, 40)), 0.01],
    };
    for (const [name, [make, limit]] of Object.entries(kinds)) {
      let missed = 0;
      for (let i = 0; i < 2000; i++) if (!looksLikeKey(make())) missed++;
      if (process.env.SHOW_RATES) console.log("    miss", name, missed);
      assert.ok(missed / 2000 < limit, `${name}: ${missed} of 2000 not hidden`);
    }
    // Real-shaped 15-character Ids (3-character prefix, 2 characters, 0, 9 characters) in URLs are never hidden.
    const id15 = () => gen(AN, 3) + gen(AN, 2) + "0" + gen(AN, 9);
    const idForms = [
      (i) => `recordId=${i}`, (i) => `retURL=%2F${i}`, (i) => `accountId=${i}`, (i) => `filterName=${i}`,
      (i) => `https://x.lightning.force.com/lightning/r/Account/${i}/view`,
    ];
    let idHidden = 0;
    for (let n = 0; n < 2000; n++) if (looksLikeKey(idForms[n % idForms.length](id15()))) idHidden++;
    assert.equal(idHidden, 0, `${idHidden} of 2000 realistic 15-character Id URLs hidden`);
    for (const v of KNOWN_FALSE_HIDES) assert.equal(looksLikeKey(v), true, `accepted false hide changed: ${v}`);
    // Ordinary values from a seeded generator (2000 of each shape): none may be hidden.
    const WORDS = ["Account", "Customer", "Order", "Invoice", "Region", "Sales", "Support", "Queue", "Team", "Group", "Mapping", "Stage", "Opportunity", "Territory", "Emea", "Product", "Case", "Lead", "Quote", "Billing", "Level", "Budget", "Release", "Wave", "Plan", "Site", "Step", "Report", "Contact", "Partner"];
    const word = () => WORDS[Math.floor(rnd() * WORDS.length)];
    const lowerFirst = (w) => w[0].toLowerCase() + w.slice(1);
    const digits2 = () => String(10 + Math.floor(rnd() * 90));
    const ordinaryKinds = {
      "REST paths with v1 to v9": () => {
        const base = ["https://api.example.com", "https://example.com/services", "", "/services/apexrest", "/api"][Math.floor(rnd() * 5)];
        const segs = []; for (let i = len(1, 4); i > 0; i--) segs.push(lowerFirst(word()) + (rnd() < 0.3 ? word() : ""));
        return `${base}/v${1 + Math.floor(rnd() * 9)}${rnd() < 0.3 ? "." + Math.floor(rnd() * 10) : ""}/${segs.join("/")}`;
      },
      "numbered lists": () => {
        const sep = ["/", ",", ";", "_", "-"][Math.floor(rnd() * 5)], w = rnd() < 0.5 ? word() : "Q", n = len(4, 12), out = [];
        for (let i = 1; i <= n; i++) out.push(w + i);
        return out.join(sep);
      },
      "camel and Pascal case names with digits": () => {
        // 3 to 6 words, at most one single digit inside and a year or Q suffix at the end
        const n = len(3, 6), at = Math.floor(rnd() * n);
        let o = ""; for (let i = 0; i < n; i++) o += word() + (i === at && rnd() < 0.5 ? String(1 + Math.floor(rnd() * 9)) : "");
        o += ["", "2024", "2025Q1", "2026", "Q4"][Math.floor(rnd() * 5)];
        return rnd() < 0.5 ? lowerFirst(o) : o;
      },
      "Salesforce URLs": () => `https://example.my.salesforce.com/lightning/r/${word()}/${gen(AN, 3)}${gen(AN, 2)}0${gen(AN, 9)}/view`,
    };
    // Stress case: 3 to 6 short words each followed by a two-digit number (about 20 characters) are noise-like. Measured
    // about 1 of 2000 hidden at a 30% share; kept under 1% here instead of pretending it is zero. (Short names that
    // put a digit after each word, such as queue8Plan3CaseSite1, are 20 characters with 30% switches and can be hidden.)
    let stress = 0;
    for (let i = 0; i < 2000; i++) { let o = ""; for (let k = len(3, 6); k > 0; k--) o += word() + digits2(); if (looksLikeKey(o)) stress++; }
    assert.ok(stress / 2000 < 0.01, `names with two-digit numbers: ${stress} of 2000 hidden`);
    for (const [name, make] of Object.entries(ordinaryKinds)) {
      let hid = 0, example = "";
      for (let i = 0; i < 2000; i++) { const v = make(); if (looksLikeKey(v)) { hid++; example = v; } }
      // Zero for every shape except short camel-case names full of digits (about 20 characters, 30% switches): measured
      // 1 of 2000 (0.05%), allowed up to 0.5%.
      const allowed = name.startsWith("camel") ? 10 : 0;
      if (process.env.SHOW_RATES) console.log("    ordinary", name, hid);
      assert.ok(hid <= allowed, `${name}: ${hid} of 2000 hidden, for example ${example}`);
    }
    const ordinary = [
      ...MUST_SHOW,
      `https://x.my.salesforce.com/lightning/r/Account/${ID1}/view`, `https://x.my.salesforce.com/${ID2}`,
      `${ID1},${ID2},${ID3}`, `${ID1}; ${ID2}`, `${ID1} ${ID2} ${ID3}`, "001000000000001", "001000000000001,001000000000002",
      "Customer Support Queue for the EMEA region", "Please call the help desk before changing this setting.",
      "https://www.example.com/products/widgets/blue-widget-large", "noreply.notifications@example.com",
    ];
    assert.ok(ordinary.length >= 30);
    for (const v of ordinary) assert.equal(looksLikeKey(v), false, `should show: ${v}`);
  });

  await test("a plainly named field with a key-like value is hidden everywhere and the raw value never appears", () => {
    const f = { name: "Value__c", label: "Value", type: "string" };
    const mk1 = (user, org) => settingItems({ api: "Cfg__c", label: "Cfg" }, [f], [row(IDS.orgId, { Value__c: org }), row(IDS.userId, { Value__c: user })], IDS);
    const items = mk1(KEY1, "Off");
    assert.equal(items.length, 1);
    assert.equal(items[0].hidden, true);
    assert.equal(items[0].valueText, HIDDEN_TEXT);
    assert.equal(items[0].orgDefaultText, HIDDEN_TEXT);
    assert.equal(items[0].value, null);
    assert.ok(items[0].valueId);
    const a = withCs("Ann", items, { found: 1, examined: 1, hierarchy: 1, failed: 0, capped: false });
    const b = withCs("Bob", mk1("Bypass validation rules", "Off"), { found: 1, examined: 1, hierarchy: 1, failed: 0, capped: false });
    const all = JSON.stringify([items, singleRows(a, "customSettings"), toRowsSingle(a), toRowsSingle(a, "customSettings"), toCsv(toRowsSingle(a))]);
    assert.ok(!all.includes(KEY1) && !all.includes("a8F3kL9q"));
    assert.ok(toCsv(toRowsSingle(a)).includes(HIDDEN_TEXT));
    assert.equal(customSettingsHiddenNote(a), HIDDEN_NOTE);
    // ordinary values keep showing
    const plain = mk1("Bypass validation rules", "Off");
    assert.equal(plain[0].hidden, undefined);
    assert.equal(plain[0].valueText, "Bypass validation rules");
    assert.equal(customSettingsHiddenNote(withCs("Dee", plain, { found: 1, examined: 1, hierarchy: 1, failed: 0, capped: false })), "");
    // numbers and checkboxes are never hidden by content
    const num = settingItems({ api: "N__c", label: "N" }, [{ name: "Size__c", label: "Size", type: "double" }], [row(IDS.orgId, { Size__c: 1 }), row(IDS.userId, { Size__c: 12345678901234567890 })], IDS);
    assert.equal(num[0].hidden, undefined);
    // a key-like ORG DEFAULT hides the item too
    const od = mk1("Plain value", KEY2);
    assert.equal(od[0].hidden, true);
    assert.equal(od[0].valueText, HIDDEN_TEXT);
    assert.equal(od[0].orgDefaultText, HIDDEN_TEXT);
    assert.ok(!JSON.stringify(od).includes(KEY2) && !JSON.stringify(od).includes("Plain value"));
  });

  await test("compare: a field hidden on one side is hidden on the other side too (same org)", () => {
    const f = { name: "Value__c", label: "Value", type: "string" };
    const info = { found: 1, examined: 1, hierarchy: 1, failed: 0, capped: false };
    const mk1 = (user) => settingItems({ api: "Cfg__c", label: "Cfg" }, [f], [row(IDS.orgId, { Value__c: "Off" }), row(IDS.userId, { Value__c: user })], IDS);
    const OTHER = "Second plain value";
    const a = withCs("Ann", mk1(KEY1), info);
    const b = withCs("Bob", mk1(OTHER), info);
    const c = withCs("Cy", mk1(KEY1), info);
    const r = compareUsers(a, b);
    const row0 = r.sections.customSettings[0];
    assert.equal(row0.status, "differ");
    assert.equal(row0.b.hidden, true);
    assert.equal(row0.b.valueText, HIDDEN_TEXT);
    assert.equal(row0.b.value, null);
    const all = JSON.stringify(r) + toCsv(toRows(r)) + toCsv(toRows(r, "customSettings")) + `${row0.detailA}|${row0.detailB}`;
    for (const raw of [KEY1, OTHER]) assert.ok(!all.includes(raw), `${raw} must not appear`);
    assert.ok(all.includes(HIDDEN_TEXT));
    assert.equal(compareUsers(a, c).sections.customSettings[0].status, "same", "equal values give equal fingerprints");
    // the other order (plain value on A) hides too, and equal plain values stay visible
    assert.equal(compareUsers(b, a).sections.customSettings[0].a.hidden, true);
    const b2 = withCs("Bea", mk1(OTHER), info);
    const rp = compareUsers(b, b2);
    assert.equal(rp.sections.customSettings[0].status, "same");
    assert.equal(rp.sections.customSettings[0].a.valueText, OTHER);
    // the hidden-note shows
    assert.equal(customSettingsHiddenNote(a, b), HIDDEN_NOTE);
  });

  await test("the hidden-values note text covers both reasons", () => {
    assert.match(HIDDEN_NOTE, /look like a key/);
    assert.match(HIDDEN_NOTE, /named like one/);
  });

  await test("the hidden-values note appears only when something is hidden", () => {
    const hid = withCs("Ann", settingItems({ api: "S__c", label: "S" }, [{ name: "Api_Token__c", label: "Api Token", type: "string" }], [row(IDS.userId, { Api_Token__c: "x" })], IDS), { found: 1, examined: 1, hierarchy: 1, failed: 0, capped: false });
    const plain = withCs("Bob", [csItem("Auto__c", "Bypass__c", true, "user", false)], { found: 1, examined: 1, hierarchy: 1, failed: 0, capped: false });
    assert.equal(customSettingsHiddenNote(hid), HIDDEN_NOTE);
    assert.equal(customSettingsHiddenNote(plain), "");
    assert.equal(customSettingsHiddenNote(plain, hid), HIDDEN_NOTE);
    const notes = (rows) => rows.filter((r) => r.includes("Note") && r.includes(HIDDEN_NOTE)).length;
    assert.equal(notes(toRowsSingle(hid)), 1);
    assert.equal(notes(toRowsSingle(plain)), 0);
    assert.equal(notes(toRows(compareUsers(hid, plain))), 1);
    assert.equal(notes(toRows(compareUsers(plain, plain))), 0);
    assert.equal(notes(toRows(compareUsers(hid, plain), "customSettings")), 1);
  });

  await test("demo samples show the hidden text for the token field", () => {
    const a = validateAccess(sample("user_a.json"));
    const b = validateAccess(sample("user_b.json"));
    assert.equal(customSettingsHiddenNote(a, b), HIDDEN_NOTE);
    const r = compareUsers(a, b);
    const t = r.sections.customSettings.find((x) => x.key === "Integration_Settings__c.Api_Token__c");
    assert.equal(t.status, "differ");
    assert.match(t.detailA, /Hidden \(looks like a key\)/);
  });

  await test("compare matches custom setting values by API name and shows who differs", () => {
    const a = withCs("Ann", [csItem("Auto__c", "Bypass__c", true, "user", false), csItem("Integ__c", "Size__c", 200, "user", 50, "double")]);
    const b = withCs("Bob", [csItem("Auto__c", "Bypass__c", true, "profile", false), csItem("Auto__c", "Flows__c", true, "profile", false)]);
    b.user.id = "005OTHERORG000001"; // Ids never matter
    const r = compareUsers(a, b);
    const st = Object.fromEntries(r.sections.customSettings.map((x) => [x.key, x.status]));
    assert.deepEqual(st, { "Auto__c.Bypass__c": "same", "Auto__c.Flows__c": "onlyB", "Integ__c.Size__c": "onlyA" }, "same value from a different level is the same");
    assert.deepEqual(r.counts.customSettings, { onlyA: 1, onlyB: 1, same: 1, differ: 0, unread: 0, total: 3, totalA: 2, totalB: 2 });
    // the user without the row is at the org default, and the row says so
    const flows = r.sections.customSettings.find((x) => x.key === "Auto__c.Flows__c");
    assert.equal(flows.detailA, "Same as the org default: Not checked");
    assert.match(flows.detailB, /Value: Checked\nComes from: their profile\nOrg default: Not checked/);
    // different values for the same field are "Different"
    const c = withCs("Cy", [csItem("Auto__c", "Bypass__c", false, "user", true)]);
    const d = withCs("Di", [csItem("Auto__c", "Bypass__c", true, "profile", false)]);
    assert.equal(compareUsers(c, d).sections.customSettings[0].status, "differ");
    assert.match(compareUsers(a, b).verdict.text, /differences in total/);
    assert.deepEqual(say(userCardLines(r, "customSettings")).slice(0, 3), ["1 custom setting value both have", "1 only Ann has", "1 only Bob has"]);
  });

  await test("a compare of one user with and one without a call center, matched by internal name", async () => {
    const a = await readUserAccess(apiFor(userRoutes()), "005A");
    const b = await readUserAccess(apiFor(userRoutes({ routes: [[/SELECT CallCenterId FROM User/, () => [{ CallCenterId: null }]]] })), "005B");
    b.user.name = "Blake Example";
    b.user.username = "blake@example.com";
    const r = compareUsers(a, b);
    assert.deepEqual(say(userCardLines(r, "callCenter")), [`${a.user.name}: Demo Line`, `${b.user.name}: no call center`]);
    // the same center under a different Id in another org is the same item
    const other = await readUserAccess(apiFor(userRoutes({ routes: [[/SELECT CallCenterId FROM User/, () => [{ CallCenterId: "04vCC0000000999AAA" }]], [/FROM CallCenter WHERE Id = '04vCC0000000999AAA'/, () => [{ Id: "04vCC0000000999AAA", Name: "Demo Line", InternalName: "Demo_Line" }]]] })), "005C");
    assert.deepEqual(say(userCardLines(compareUsers(a, other), "callCenter")), ["✓ Same in both: Demo Line"]);
  });

  await test("count lines use has / have and singular / plural correctly", () => {
    const withCs = (n, hierarchy) => {
      const acc = mk("A", {});
      acc.customSettingsInfo = { found: hierarchy, examined: hierarchy, hierarchy, failed: 0, capped: false };
      acc.sections.customSettings = Array.from({ length: n }, (_, i) => ({ key: `S${i}__c.F__c`, label: `S${i}`, setting: { api: `S${i}__c` } }));
      return acc;
    };
    assert.match(customSettingsLine(withCs(1, 20)), /^1 of 20 custom settings has a value/);
    assert.match(customSettingsLine(withCs(2, 20)), /^2 of 20 custom settings have a value/);
    assert.match(customSettingsLine(withCs(0, 20)), /^0 of 20 custom settings have a value/);
    assert.match(customSettingsLine(withCs(1, 1)), /^1 of 1 custom setting has a value/);
    assert.equal(customSettingsFailedNote({ customSettingsInfo: { failed: 1 } }), "1 setting could not be read.");
    assert.equal(customSettingsFailedNote({ customSettingsInfo: { failed: 2 } }), "2 settings could not be read.");
    assert.equal(customSettingsSkippedNote({ customSettingsInfo: { skippedFields: 1 } }), "1 field of a special type is not shown.");
    assert.equal(customSettingsSkippedNote({ customSettingsInfo: { skippedFields: 3 } }), "3 fields of special types are not shown.");
  });

  await test("the count line says how many custom settings have a value for this user", () => {
    const items = [csItem("Auto__c", "Bypass__c", true, "user", false), csItem("Auto__c", "Flows__c", true, "profile", false), csItem("Integ__c", "Size__c", 200, "user", 50, "double")];
    const acc = withCs("Ann", items, { found: 40, examined: 40, hierarchy: 37, failed: 0, capped: false });
    assert.equal(customSettingsLine(acc), "2 of 37 custom settings have a value for this user or their profile that differs from the org default.");
    assert.match(customSettingsLine(withCs("A", [], { found: 3, examined: 3, hierarchy: 1, failed: 0, capped: false })), /^0 of 1 custom setting has a value/);
    assert.equal(customSettingsLine(withCs("A", [], { found: 5, examined: 5, hierarchy: 0, failed: 0, capped: false })), "This org has no custom settings that can differ by user or profile.");
    assert.match(customSettingsLine(withCs("A", [], { found: 500, examined: 300, hierarchy: 10, failed: 0, capped: true })), /Only the first 300 of 500 custom settings were checked/);
    assert.equal(customSettingsLine(mk("A", {})), "", "old files have no count line");
  });

  await test("CSV has rows for call center and custom settings, single and compare", () => {
    const a = withCs("Ann", [csItem("Auto__c", "Bypass__c", true, "user", false)]);
    a.sections.callCenter = [{ key: "Demo_Line", label: "Demo Line" }];
    const b = withCs("Bob", []);
    const single = toRowsSingle(a);
    const cc = single.find((r) => r[2] === "Call center");
    assert.deepEqual([cc[3], cc[4]], ["Demo Line", "Demo_Line"]);
    const cs = single.find((r) => r[2] === "Custom settings");
    assert.deepEqual([cs[3], cs[4], cs[5]], ["Auto: Bypass", "Auto__c.Bypass__c", "Value: Checked; Comes from: this user; Org default: Not checked"]);
    const rows = toRows(compareUsers(a, b));
    const ccr = rows.find((r) => r[0] === "Call center");
    assert.deepEqual([ccr[3], ccr[4], ccr[5]], ["Only Ann", "Yes", "No"]);
    const csr = rows.find((r) => r[0] === "Custom settings");
    assert.deepEqual([csr[3], csr[4], csr[5]], ["Only Ann", "Value: Checked; Comes from: this user; Org default: Not checked", "Same as the org default: Not checked"]);
    assert.ok(toRows(compareUsers(a, b), "customSettings").every((r, i) => i === 0 || r[0] === "Custom settings"));
    assert.ok(rows.flat().every((c) => !String(c).includes("\n")));
  });

  await test("call center: present, missing, field absent, object unreadable", async () => {
    const log = [];
    const have = await readUserAccess(apiFor(userRoutes(), log), "005A");
    assert.deepEqual(have.sections.callCenter, [{ key: "Demo_Line", label: "Demo Line" }]);
    assert.equal(have.unavailable.callCenter, undefined);
    assert.deepEqual(have.warnings, []);
    assert.ok(log.some((c) => c.q === "SELECT CallCenterId FROM User WHERE Id = '005A'"), "own query, no relationship path");
    assert.ok(log.some((c) => c.q === "SELECT Id, Name, InternalName FROM CallCenter WHERE Id = '04vCC0000000001AAA'"));
    assert.ok(!log.some((c) => /CallCenter\./.test(c.q || "")));
    // no call center: a normal value, no CallCenter read, no message
    const log2 = [];
    const none = await readUserAccess(apiFor(userRoutes({ routes: [[/SELECT CallCenterId FROM User/, () => [{ CallCenterId: null }]]] }), log2), "005A");
    assert.deepEqual(none.sections.callCenter, []);
    assert.equal(none.unavailable.callCenter, undefined);
    assert.deepEqual(none.warnings, []);
    assert.ok(!log2.some((c) => /FROM CallCenter/.test(c.q || "")));
    // the field is not on User in this org
    const gone = await readUserAccess(apiFor(userRoutes({ routes: [[/SELECT CallCenterId FROM User/, () => ({ fail: "No such column 'CallCenterId' on entity 'User'", code: "INVALID_FIELD" })]] })), "005A");
    assert.deepEqual(gone.sections.callCenter, []);
    assert.equal(gone.unavailable.callCenter, "Call centers are not available in this org.");
    assert.ok(gone.warnings.some((w) => w.includes("Call center")));
    assert.equal(gone.sections.permissionSets.length, 3, "other areas still read");
    assert.equal(gone.user.name, "Alex Example");
    // the CallCenter object cannot be read: plain text, raw error only under warnings (even for INVALID_TYPE)
    for (const [msg, code] of [["denied", "INSUFFICIENT_ACCESS"], ["sObject type 'CallCenter' is not supported", "INVALID_TYPE"]]) {
      const denied = await readUserAccess(apiFor(userRoutes({ routes: [[/FROM CallCenter WHERE/, () => ({ fail: msg, code })]] })), "005A");
      assert.deepEqual(denied.sections.callCenter, []);
      assert.match(denied.unavailable.callCenter, /^Call center could not be read\. Your user may not have permission/);
      assert.ok(!denied.unavailable.callCenter.includes(msg));
      assert.ok(denied.warnings.some((w) => w.includes(msg)));
    }
    validateAccess(gone);
    // compare card
    const r = compareUsers(mk("Ann", { callCenter: ["East"] }), mk("Bob", {}));
    assert.deepEqual(say(userCardLines(r, "callCenter")), ["Ann: East", "Bob: no call center"]);
    assert.deepEqual(say(userCardLines(compareUsers(mk("A", {}), mk("B", {})), "callCenter")), ["✓ Same in both: no call center"]);
    // an old file without the area still loads
    const old = sample("user_a.json");
    delete old.sections.callCenter;
    delete old.sections.customSettings;
    assert.deepEqual(validateAccess(old).sections.callCenter, []);
  });

  const autoDescribe = {
    fields: [
      { name: "Id", label: "Record ID", type: "id", custom: false },
      { name: "Name", label: "Name", type: "string", custom: false },
      { name: "SetupOwnerId", label: "Location", type: "reference", custom: false },
      { name: "Bypass_Validation__c", label: "Bypass validation rules", type: "boolean", custom: true },
      { name: "Secret__c", label: "Secret", type: "encryptedstring", custom: true },
    ],
  };
  const listDescribe = { fields: [{ name: "Id", type: "id", custom: false }, { name: "Name", type: "string", custom: false }, { name: "Code__c", label: "Code", type: "string", custom: true }] };

  await test("custom settings: finds hierarchy settings, skips list settings, applies the hierarchy rule", async () => {
    const log = [];
    const routes = userRoutes({
      describes: { Auto__c: autoDescribe, Codes__c: listDescribe },
      routes: [
        [/FROM EntityDefinition/, () => [{ QualifiedApiName: "Auto__c", Label: "Automation Settings" }, { QualifiedApiName: "Codes__c", Label: "Code List" }]],
        [/FROM Auto__c WHERE SetupOwnerId IN/, (q) => {
          assert.ok(q.includes("'005A'") && q.includes("'00ePROF00000001AAA'") && q.includes("'00DORG000000001AAA'"), q);
          assert.ok(!/Secret__c/.test(q), "encrypted fields are not read");
          return [{ SetupOwnerId: "00DORG000000001AAA", Bypass_Validation__c: false }, { SetupOwnerId: "00ePROF00000001AAA", Bypass_Validation__c: true }];
        }],
      ],
    });
    const sameApi = apiFor(routes, log);
    const a = await readUserAccess(sameApi, "005A");
    assert.equal(a.sections.customSettings.length, 1);
    const it = a.sections.customSettings[0];
    assert.deepEqual([it.key, it.valueText, it.source, it.orgDefaultText], ["Auto__c.Bypass_Validation__c", "Checked", "profile", "Not checked"]);
    assert.deepEqual(a.customSettingsInfo, { found: 2, examined: 2, hierarchy: 1, failed: 0, failedSettings: [], skippedFields: 1, capped: false });
    assert.equal(customSettingsLine(a), "1 of 1 custom setting has a value for this user or their profile that differs from the org default.");
    assert.ok(!log.some((c) => /FROM Codes__c/.test(c.q || "")), "list setting is never read");
    assert.equal(a.unavailable.customSettings, undefined);
    assert.deepEqual(a.warnings, []);
    for (const c of log) assert.equal(c.method, "GET");
    assert.equal(log.filter((c) => /describe/.test(c.path)).length, 2, "one describe per custom setting");
    // a second user read through the same api reuses the cached describes
    await readUserAccess(sameApi, "005A");
    assert.equal(log.filter((c) => /describe/.test(c.path)).length, 2, "no new describe calls for the second user");
  });

  await test("custom settings: none in the org, and one that cannot be read", async () => {
    const empty = await readUserAccess(apiFor(userRoutes()), "005A");
    assert.deepEqual(empty.sections.customSettings, []);
    assert.deepEqual(empty.customSettingsInfo, { found: 0, examined: 0, hierarchy: 0, failed: 0, failedSettings: [], skippedFields: 0, capped: false });
    assert.match(customSettingsLine(empty), /no custom settings that can differ/);
    const routes = userRoutes({
      describes: { Auto__c: autoDescribe, Bad__c: { fail: "no access" }, Big__c: { fields: [{ name: "SetupOwnerId", type: "reference" }, { name: "X__c", label: "X", type: "string", custom: true }] } },
      routes: [
        [/FROM EntityDefinition/, () => [{ QualifiedApiName: "Auto__c", Label: "Automation Settings" }, { QualifiedApiName: "Bad__c", Label: "Broken Setting" }, { QualifiedApiName: "Big__c", Label: "Big Setting" }]],
        [/FROM Auto__c WHERE/, () => [{ SetupOwnerId: "005A", Bypass_Validation__c: true }, { SetupOwnerId: "00DORG000000001AAA", Bypass_Validation__c: false }]],
        [/FROM Big__c WHERE/, () => ({ fail: "denied", code: "INSUFFICIENT_ACCESS" })],
      ],
    });
    const a = await readUserAccess(apiFor(routes), "005A");
    assert.deepEqual(a.sections.customSettings.map((x) => x.key), ["Auto__c.Bypass_Validation__c"], "the rest is kept");
    assert.equal(a.unavailable.customSettings, undefined, "a partial failure is not 'not available'");
    assert.deepEqual([...a.customSettingsInfo.failedSettings].sort(), ["Bad__c", "Big__c"]);
    assert.equal(customSettingsFailedNote(a), "2 settings could not be read.");
    assert.equal(a.warnings.filter((w) => /Custom setting/.test(w)).length, 2);
    assert.equal(a.customSettingsInfo.failed, 2);
    // every setting failing is a total failure
    const allBad = await readUserAccess(apiFor(userRoutes({ describes: { Bad__c: { fail: "no access" } }, routes: [[/FROM EntityDefinition/, () => [{ QualifiedApiName: "Bad__c", Label: "Broken Setting" }]]] })), "005A");
    assert.match(allBad.unavailable.customSettings, /^The custom settings could not be read/);
    // the whole area failing is soft too
    const off = await readUserAccess(apiFor(userRoutes({ routes: [[/FROM EntityDefinition/, () => ({ fail: "nope", code: "INVALID_TYPE" })]] })), "005A");
    assert.deepEqual(off.sections.customSettings, []);
    assert.match(off.unavailable.customSettings, /Custom settings could not be read/);
    assert.equal(off.customSettingsInfo, undefined);
    assert.equal(off.sections.callCenter.length, 1, "other areas still read");
  });

  await test("custom settings: many settings are read with few calls and a cap is reported", async () => {
    const names = Array.from({ length: 320 }, (_, i) => `S${i}__c`);
    const describes = Object.fromEntries(names.map((n, i) => [n, i % 4 === 0 ? { fields: [{ name: "SetupOwnerId", type: "reference" }, { name: "F__c", label: "F", type: "double", custom: true }] } : listDescribe]));
    const log = [];
    const routes = userRoutes({
      describes,
      routes: [
        [/FROM EntityDefinition/, () => names.map((n) => ({ QualifiedApiName: n, Label: n }))],
        [/FROM S\d+__c WHERE/, () => []],
      ],
    });
    const progress = [];
    const a = await readUserAccess(apiFor(routes, log), "005A", { progress: (t) => progress.push(t) });
    assert.deepEqual(a.customSettingsInfo, { found: 320, examined: 300, hierarchy: 75, failed: 0, failedSettings: [], skippedFields: 0, capped: true });
    assert.equal(log.filter((c) => /describe/.test(c.path)).length, 300, "one describe per setting, capped");
    assert.equal(log.filter((c) => /FROM S\d+__c/.test(c.q || "")).length, 75, "one read per hierarchy setting only");
    assert.ok(progress.some((t) => /Checking custom settings \(300 of 300\)/.test(t)));
    assert.match(customSettingsLine(a), /Only the first 300 of 320 custom settings were checked/);
  });

  await test("the sample users have call centers and custom settings, and stay synthetic", () => {
    const a = validateAccess(sample("user_a.json"));
    const b = validateAccess(sample("user_b.json"));
    assert.equal(a.sections.callCenter.length, 1);
    assert.equal(b.sections.callCenter.length, 0);
    assert.ok(a.sections.customSettings.some((i) => i.source === "user") && b.sections.customSettings.some((i) => i.source === "profile"));
    const r = compareUsers(a, b);
    const st = Object.fromEntries(r.sections.customSettings.map((x) => [x.key, x.status]));
    assert.equal(st["Automation_Settings__c.Bypass_Validation_Rules__c"], "same");
    assert.equal(st["Integration_Settings__c.Batch_Size__c"], "onlyA");
    assert.equal(st["Automation_Settings__c.Bypass_Flows__c"], "onlyB");
    for (const f of ["user_a.json", "user_b.json"]) {
      const text = readFileSync(ext("samples", f), "utf-8");
      assert.ok(!/[\w.]+@(?!example\.com)[\w.-]+/.test(text), "only example.com addresses");
      for (const id of text.match(/"id": "(\w+)"/g) || []) assert.match(id, /DEMO/, "made-up Ids only");
      assert.ok(!/00D[A-Za-z0-9]{12}/.test(text), "no real-looking org Id");
      for (const it of JSON.parse(text).sections.customSettings) assert.match(it.setting.api, /^(Automation|Integration)_Settings__c$/);
    }
  });

  // ---- review fixes ----

  const failInfo = (failedSettings, extra = {}) => ({ found: 5, examined: 5, hierarchy: 3, failed: failedSettings.length, failedSettings, skippedFields: 0, capped: false, ...extra });

  await test("partial failure: card, summary and notes show a note, not 'Not available'", () => {
    const a = withCs("Ann", [csItem("Auto__c", "Bypass__c", true, "user", false)], failInfo(["Bad__c", "Big__c"]));
    assert.equal(a.unavailable.customSettings, undefined);
    const r = compareUsers(a, withCs("Bob", [], failInfo([])));
    assert.ok(say(userCardLines(r, "customSettings")).includes("Ann: 2 settings could not be read."));
    assert.ok(r.notes.some((n) => /Ann: Custom settings: 2 settings could not be read\./.test(n)));
    const ui = readFileSync(ext("tools/user-access/user-access.js"), "utf-8");
    assert.match(ui, /customSettingsFailedNote\(access\)/, "summary uses the note");
  });

  await test("compare: a setting that could not be read for one user is not a difference", () => {
    const a = withCs("Ann", [csItem("Auto__c", "Bypass__c", true, "user", false), csItem("Integ__c", "Size__c", 200, "user", 50, "double")], failInfo([]));
    const b = withCs("Blake Sample", [], failInfo(["Auto__c"]));
    const r = compareUsers(a, b);
    const st = Object.fromEntries(r.sections.customSettings.map((x) => [x.key, x.status]));
    assert.deepEqual(st, { "Auto__c.Bypass__c": "unreadB", "Integ__c.Size__c": "onlyA" });
    assert.deepEqual([r.counts.customSettings.onlyA, r.counts.customSettings.unread], [1, 1]);
    const row = r.sections.customSettings.find((x) => x.key === "Auto__c.Bypass__c");
    assert.equal(row.detailB, "Could not be read for Blake Sample");
    assert.equal(statusText("unreadB", "Ann", "Blake Sample"), "Could not be read for Blake Sample");
    assert.ok(say(userCardLines(r, "customSettings")).some((l) => /^1 not compared/.test(l)));
    assert.ok(!say(userCardLines(r, "customSettings")).includes("✓ Same in both"));
    // a total failure for one user: nothing of the other user's is "only" theirs
    const c = withCs("Cy", [], failInfo([]));
    c.unavailable = { customSettings: "x" };
    assert.ok(compareUsers(a, c).sections.customSettings.every((x) => x.status === "unreadB"));
    // unread rows do not change the verdict
    const none = compareUsers(withCs("A1", [csItem("Auto__c", "Bypass__c", true, "user", false)], failInfo([])), withCs("B1", [], failInfo(["Auto__c"])));
    assert.match(none.verdict.text, /same access/);
  });

  await test("skipped field types are noted once, and all-skipped settings leave the denominator", async () => {
    const skipDescribe = { fields: [
      { name: "SetupOwnerId", type: "reference", custom: false },
      { name: "Addr__c", label: "Addr", type: "address", custom: true },
      { name: "Enc__c", label: "Enc", type: "encryptedstring", custom: true },
      { name: "Loc__c", label: "Loc", type: "location", custom: true },
    ] };
    const routes = userRoutes({
      describes: { Auto__c: autoDescribe, Skip__c: skipDescribe },
      routes: [
        [/FROM EntityDefinition/, () => [{ QualifiedApiName: "Auto__c", Label: "Automation Settings" }, { QualifiedApiName: "Skip__c", Label: "Skipped" }]],
        [/FROM Auto__c WHERE/, () => [{ SetupOwnerId: "005A", Bypass_Validation__c: true }]],
        [/FROM Skip__c WHERE/, () => ({ fail: "must not be read" })],
      ],
    });
    const a = await readUserAccess(apiFor(routes), "005A");
    assert.equal(a.customSettingsInfo.hierarchy, 1, "all-skipped setting is not counted");
    assert.equal(a.customSettingsInfo.failed, 0, "and is not read");
    assert.equal(a.customSettingsInfo.skippedFields, 4);
    assert.equal(customSettingsSkippedNote(a), "4 fields of special types are not shown.");
    assert.equal(customSettingsLine(a), "1 of 1 custom setting has a value for this user or their profile that differs from the org default.");
    assert.equal(customSettingsSkippedNote(withCs("A", [], failInfo([], { skippedFields: 1 }))), "1 field of a special type is not shown.");
    assert.equal(customSettingsSkippedNote(mk("A", {})), "");
    assert.equal(customSettingsSkippedNote(withCs("A", [], failInfo([], { skippedFields: 2 })), withCs("B", [], failInfo([], { skippedFields: 2 }))), "2 fields of special types are not shown.", "once, not per user");
  });

  await test("territory errors keep their old wording; the new match is for the call center only", async () => {
    const t = await readUserAccess(apiFor(userRoutes({ routes: [[/FROM UserTerritory2Association/, () => ({ fail: "No such column 'Foo' on entity", code: "INVALID_FIELD" })]] })), "005A");
    assert.match(t.unavailable.territories, /^Territories could not be read\. Your user may not have permission/);
    const cc = await readUserAccess(apiFor(userRoutes({ routes: [[/SELECT CallCenterId FROM User/, () => ({ fail: "No such column 'CallCenterId'", code: "INVALID_FIELD" })]] })), "005A");
    assert.equal(cc.unavailable.callCenter, "Call centers are not available in this org.");
  });

  await test("CSV carries the custom settings notes, single and compare", () => {
    const info = failInfo(["Bad__c"], { skippedFields: 3, capped: true, examined: 300, found: 320 });
    const a = withCs("Ann", [csItem("Auto__c", "Bypass__c", true, "user", false)], info);
    const b = withCs("Bob", [], failInfo([]));
    const single = toRowsSingle(a).filter((r) => r[3] === "Note");
    assert.deepEqual(single.map((r) => r[5]), [customSettingsLine(a), "3 fields of special types are not shown.", "1 setting could not be read."]);
    assert.ok(single.every((r) => r[2] === "Custom settings" && r[0] === "Ann"));
    assert.match(single[0][5], /Only the first 300 of 320/, "cap notice");
    const rows = toRows(compareUsers(a, b), "customSettings").filter((r) => r[1] === "Note");
    assert.equal(rows.length, 3);
    assert.equal(rows[0][4], customSettingsLine(a));
    assert.equal(rows[0][5], customSettingsLine(b));
    assert.equal(rows[1][4], "3 fields of special types are not shown.");
    assert.deepEqual([rows[2][4], rows[2][5]], ["1 setting could not be read.", ""]);
    assert.equal(toRowsSingle(a, "profile").filter((r) => r[3] === "Note").length, 0, "other areas get no note");
    assert.equal(toRows(compareUsers(mk("A", {}), mk("B", {}))).filter((r) => r[1] === "Note").length, 0, "old files have none");
  });

  await test("the new files never use innerHTML, localStorage or chrome.storage", () => {
    for (const f of [["tools/user-access/user-access.js"], ["tools/user-access/user-access-read.js"], ["tools/user-access/user-access-logic.js"], ["tools/user-access/user-access-orgs.js"]]) {
      const text = readFileSync(ext(...f), "utf-8");
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "chrome.storage"]) {
        assert.ok(!text.includes(bad), `${f.join("/")} contains ${bad}`);
      }
    }
  });
}

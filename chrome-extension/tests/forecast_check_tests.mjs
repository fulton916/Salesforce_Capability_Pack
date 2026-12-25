// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Forecast setup check". Called from run_tests.mjs with its shared `test` function.
// Made-up orgs answer the page's own queries, so reader and rules are tested together.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import { analyze, countWords, csvName, csvRows, csvText, linkUrl, linkWords, matchFindings, periodWords, scopeWords, searchWords, PAGE_ROWS, CSV_HEADER, NEVER_CHECKED } from "../tools/forecast-check/forecast-check-logic.js";
import { readForecastCheck, quotaSoql, quotaSoqlNoTerritory, usersByIdSoql, ACCESS_SOQL, MEMBERS_SOQL, PERIOD_SOQL, ROLES_SOQL, SETTINGS_SOQL, TERRITORIES_SOQL, TYPES_SOQL, TYPES_SOQL_NO_TERRITORY, USERS_SOQL } from "../tools/forecast-check/forecast-check-read.js";
import { DEMO_CASES, demoFetch } from "../tools/forecast-check/forecast-check-demo.js";
import { wholePage, waitFor, walk } from "./page_stub.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (...p) => readFileSync(ext(...p), "utf-8");
const NOW = new Date("2027-01-05T12:00:00.000Z");

const api = (fetchImpl) => new SfApi({ apiHost: "example.invalid", sessionId: "x", fetchImpl });
const modelOf = async (fetchImpl) => analyze(await readForecastCheck(api(fetchImpl), { now: NOW }));
const demo = (caseId) => modelOf(demoFetch(caseId, NOW));
const check = (model, id) => model.checks.find((c) => c.id === id);
const names = (model, id) => check(model, id).findings.map((f) => f.name);
const found = (model, id, name) => check(model, id).findings.find((f) => f.name === name);

// ---------- a small fake org ----------

const user = (Id, more = {}) => ({ Id, Name: `User ${Id}`, Username: `${Id}@example.com`, IsActive: true, UserRoleId: null, ...more });
const role = (Id, more = {}) => ({ Id, Name: `Role ${Id}`, ParentRoleId: null, ForecastUserId: null, ...more });
const terr = (Id, more = {}) => ({ Id, Name: `Terr ${Id}`, ParentTerritory2Id: null, ForecastUserId: null, Territory2ModelId: "m1", ...more });
const rtype = (Id, more = {}) => ({ Id, DeveloperName: Id, MasterLabel: `Type ${Id}`, IsActive: true, CanDisplayQuotas: true, RoleType: "R", Territory2ModelId: null, ...more });
const ttype = (Id, more = {}) => rtype(Id, { RoleType: "Y", Territory2ModelId: "m1", ...more });
const MONTH = { Id: "p-month", Type: "Month", StartDate: "2027-01-01", EndDate: "2027-01-31" };
const QUARTER = { Id: "p-quarter", Type: "Quarter", StartDate: "2027-01-01", EndDate: "2027-03-31" };
const YEAR = { Id: "p-year", Type: "Year", StartDate: "2027-01-01", EndDate: "2027-12-31" };

/** A tidy org: forecasting by month, one role type, one territory type, everyone has a manager and a quota. `fail` names a
 *  query to refuse (a RegExp); `seen` collects every request. */
function org(o = {}) {
  const {
    types = [rtype("r1"), ttype("t1")], periodType = "Month", showQuotas = true, enabled = true, viewAll = true, periods = [MONTH, QUARTER, YEAR],
    users = [user("u1", { UserRoleId: "top" })], others = [], roles = [role("top", { ForecastUserId: "u1" })],
    territories = [terr("a", { ForecastUserId: "u1" })], members = [["u1", "a"]], quotas = [["u1", "r1", null], ["u1", "t1", "a"]],
    fail = null, status = 400, errorCode = "INSUFFICIENT_ACCESS", seen = [],
  } = o;
  const answer = (code, body) => ({ ok: code < 300, status: code, text: async () => JSON.stringify(body) });
  const rows = (records) => answer(200, { totalSize: records.length, done: true, records });
  return async (address, init) => {
    seen.push({ address, init });
    const url = new URL(address);
    if (url.pathname.endsWith("/services/data/")) return answer(200, [{ version: "68.0" }]);
    const soql = url.searchParams.get("q");
    if (fail && fail.test(soql)) return answer(status, [{ errorCode, message: "No." }]);
    if (soql === TYPES_SOQL) return rows(types);
    if (soql === SETTINGS_SOQL) {
      assert.ok(url.pathname.includes("/tooling/query"), "the settings are read with the Tooling API");
      return rows([{ IsForecastsEnabled: enabled, Metadata: { globalForecastRangeSettings: { periodType }, globalQuotasSettings: { showQuotas } } }]);
    }
    if (soql === ACCESS_SOQL) return rows([{ PermissionsViewAllForecasts: viewAll }]);
    if (soql === PERIOD_SOQL) return rows(periods);
    if (soql === USERS_SOQL) return rows(users);
    if (soql === ROLES_SOQL) return rows(roles);
    if (soql === TERRITORIES_SOQL) return rows(territories);
    if (soql === MEMBERS_SOQL) return rows(members.map(([UserId, Territory2Id]) => ({ UserId, Territory2Id })));
    if (soql.startsWith("SELECT Id, Name, Username, IsActive, UserRoleId FROM User WHERE Id IN")) return rows(others.filter((u) => soql.includes(`'${u.Id}'`)));
    const period = periods.find((p) => soql === quotaSoql(p.Id));
    assert.ok(period, `not understood: ${soql}`);
    return rows(quotas.filter((q) => (q[3] || "p-month") === period.Id).map(([QuotaOwnerId, ForecastingTypeId, Territory2Id]) => ({ QuotaOwnerId, ForecastingTypeId, Territory2Id })));
  };
}

const queriesOf = (seen) => seen.map((s) => new URL(s.address).searchParams.get("q")).filter(Boolean);

export async function run(test) {
  console.log("forecast check");

  await test("forecast check: a tidy org says Nothing to fix, with the period and types, and only GET is used", async () => {
    const seen = [];
    const model = await modelOf(org({ seen }));
    assert.deepEqual(model.headline, { tone: "good", text: "Nothing to fix." });
    assert.equal(model.total, 0);
    assert.deepEqual([model.failed, model.skipped, model.raws], [[], [], []]);
    assert.deepEqual(model.checks.map((c) => countWords(c)), ["0", "0", "0", "0", "0"]);
    assert.ok(seen.every((s) => !s.init?.method && !s.init?.body), "no method or body is ever set");
    assert.ok(queriesOf(seen).includes("SELECT QuotaOwnerId, ForecastingTypeId, Territory2Id FROM ForecastingQuota WHERE PeriodId = 'p-month'"));
    assert.ok(!queriesOf(seen).some((q) => /IN \(SELECT|IsForecastPeriod|StartDate =/.test(q)));
    assert.deepEqual(scopeWords(model), [
      "Quota period checked: January 2027 (Jan 1, 2027 to Jan 31, 2027), by month.",
      "Active forecast types: role-based: Type r1; territory: Type t1.",
    ]);
  });

  await test("forecast check: only roles with roles below are listed as having no manager", async () => {
    const roles = [
      role("top", { ForecastUserId: "u1" }),
      role("mid", { ParentRoleId: "top" }),
      role("low", { ParentRoleId: "mid" }),
      role("leaf", { ParentRoleId: "low" }),
      role("loneleaf", { ParentRoleId: "top" }),
      role("lonetop"),
      role("quiet", { ParentRoleId: "top" }),
      role("quietchild", { ParentRoleId: "quiet" }),
    ];
    const users = [user("u1", { UserRoleId: "top" }), user("u2", { UserRoleId: "low" }), user("u3", { UserRoleId: "leaf" }),
      user("u4", { UserRoleId: "loneleaf" }), user("u5", { UserRoleId: "lonetop" }), user("u6", { UserRoleId: "quietchild", IsActive: false })];
    const quotas = users.map((u) => [u.Id, "r1", null]);
    const model = await modelOf(org({ roles, users, types: [rtype("r1")], quotas }));
    // "leaf", "loneleaf" and "lonetop" have forecasters and no manager, but nothing below them
    assert.deepEqual(names(model, "role-manager"), ["Role low", "Role mid"]);
    assert.match(found(model, "role-manager", "Role low").what, /^1 person in this role is allowed to forecast, and it has no forecast manager\.$/);
    assert.match(found(model, "role-manager", "Role mid").what, /^Nobody in this role itself forecasts, but 2 people in roles below it do\./);
    assert.deepEqual(found(model, "role-manager", "Role mid").items, ["Role leaf", "Role low"]);
    // someone to choose: assign. Nobody: enable first
    assert.equal(found(model, "role-manager", "Role low").fix, "Setup > Forecasts Hierarchy: Assign Manager on the role “Role low”.");
    assert.equal(found(model, "role-manager", "Role mid").fix, "Setup > Forecasts Hierarchy: first Enable Users on the role “Role mid” (put an active user in that role first if it has none), then Assign Manager.");
    assert.deepEqual(found(model, "role-manager", "Role mid").link, { page: "Forecasting3Role" });
    assert.match(check(model, "role-manager").why, /nothing below it rolls up to the manager above/);
    assert.match(check(model, "role-manager").why, /top-level role with nothing below it is not judged/);
    assert.match(check(model, "role-manager").why, /on purpose, ignore it/);
    assert.match(ROLES_SOQL, /PortalType = 'None'/);
  });

  await test("forecast check: inactive managers of roles and territories, and a fix that can be done", async () => {
    const others = [user("gone", { IsActive: false }), user("fine")];
    const model = await modelOf(org({
      others,
      users: [user("u1", { UserRoleId: "top" }), user("u2", { UserRoleId: "full" })],
      roles: [
        role("top", { ForecastUserId: "u1" }), role("dead", { ParentRoleId: "top", ForecastUserId: "gone" }), role("odd", { ForecastUserId: "fine" }),
        role("full", { ParentRoleId: "top", ForecastUserId: "gone" }), role("under", { ParentRoleId: "full" }),
        role("bare", { ParentRoleId: "top", ForecastUserId: "gone" }), role("under2", { ParentRoleId: "bare" }),
      ],
      territories: [terr("a", { ForecastUserId: "u1" }), terr("b", { ForecastUserId: "gone" }), terr("c", { ForecastUserId: "gone" })],
      members: [["u1", "a"], ["u1", "c"]],
      quotas: [["u1", "r1", null], ["u2", "r1", null], ["u1", "t1", "a"], ["u1", "t1", "c"]],
    }));
    assert.deepEqual(names(model, "inactive-manager"), ["Role bare", "Role dead", "Role full", "Terr b", "Terr c"]);
    assert.deepEqual(check(model, "inactive-manager").findings.map((f) => f.kind), ["Role", "Role", "Role", "Territory", "Territory"]);
    assert.equal(found(model, "inactive-manager", "Role dead").what, "Its forecast manager, User gone (gone@example.com), is inactive.");
    // nothing below: Setup has no Edit Manager there, so untick that person
    const dead = found(model, "inactive-manager", "Role dead");
    assert.match(dead.fix, /^Setup > Users > User gone: untick Allow Forecasting\. That removes them as the forecast manager of the role “Role dead”/);
    assert.ok(!/Edit Manager on/.test(dead.fix));
    assert.deepEqual(dead.link, { user: "gone" });
    assert.equal(found(model, "inactive-manager", "Role full").fix, "Setup > Forecasts Hierarchy: Edit Manager on the role “Role full” and pick an active person.");
    assert.match(found(model, "inactive-manager", "Role bare").fix, /^Setup > Forecasts Hierarchy: first Enable Users on the role “Role bare”.*then Edit Manager and pick that person\.$/);
    assert.match(found(model, "inactive-manager", "Terr b").fix, /^First add an active person to the territory “Terr b” and turn on Allow Forecasting for them\. Then Setup > Territory Models/);
    assert.match(found(model, "inactive-manager", "Terr c").fix, /^Setup > Territory Models .*“Terr c” > Edit: choose a Forecast Manager\.$/);
    assert.equal(check(model, "inactive-manager").state, "checked");

    // who is in a role or territory could not be read: the fix says what to do if there is nobody
    const unread = await modelOf(org({ fail: /FROM User WHERE ForecastEnabled|FROM UserTerritory2Association/, others, roles: [role("top", { ForecastUserId: "gone" }), role("sub", { ParentRoleId: "top" })], territories: [terr("a", { ForecastUserId: "gone" })] }));
    assert.match(found(unread, "inactive-manager", "Role top").fix, /pick an active person\. If there is none to pick, first Enable Users/);
    assert.match(found(unread, "inactive-manager", "Terr a").fix, /choose a Forecast Manager\. If there is nobody to choose, first add an active person/);
  });

  await test("forecast check: a manager whose user is not returned is not checked, never fine", async () => {
    const model = await modelOf(org({ roles: [role("top", { ForecastUserId: "hidden" })] }));
    assert.equal(check(model, "inactive-manager").state, "partial");
    assert.ok(model.failed[0].includes("Role top"));
    assert.notEqual(model.headline.tone, "good");
    assert.equal(usersByIdSoql(["a'b"]), "SELECT Id, Name, Username, IsActive, UserRoleId FROM User WHERE Id IN ('a\\'b')");
  });

  await test("forecast check: inactive users still allowed to forecast, with what unticking also clears", async () => {
    const users = [user("u1", { UserRoleId: "top" }), user("left", { IsActive: false, UserRoleId: "sub" })];
    const model = await modelOf(org({ users, roles: [role("top", { ForecastUserId: "u1" }), role("sub", { ParentRoleId: "top", ForecastUserId: "left" })] }));
    assert.deepEqual(names(model, "inactive-allowed"), ["User left"]);
    const f = found(model, "inactive-allowed", "User left");
    assert.deepEqual([f.kind, f.place], ["User", "Role sub"]);
    // nothing below the role: no new manager can be assigned there
    assert.equal(f.what, "Inactive, but Allow Forecasting is still on. Also the forecast manager of the role “Role sub”: unticking it removes them as manager there.");
    assert.deepEqual(f.link, { user: "left" });
    assert.match(f.fix, /untick Allow Forecasting/);
    // the same person is a second, separate problem as the role's manager
    assert.deepEqual(names(model, "inactive-manager"), ["Role sub"]);
    assert.equal(model.total, 2);

    const below = [role("top", { ForecastUserId: "u1" }), role("sub", { ParentRoleId: "top", ForecastUserId: "left" }), role("subsub", { ParentRoleId: "sub" })];
    const more = await modelOf(org({ users, roles: below, territories: [terr("a", { ForecastUserId: "u1" }), terr("b", { ForecastUserId: "left" })] }));
    assert.match(found(more, "inactive-allowed", "User left").what,
      /unticking it removes them as manager there, so choose a new one for the role “Role sub” in Setup > Forecasts Hierarchy and for the territory “Terr b” on the territory’s page \(Setup > Territory Models\)\. So that there is someone to choose, first Enable Users on the role “Role sub”.*, and add an active person to the territory “Terr b” and turn on Allow Forecasting for them\.$/);
  });

  await test("forecast check: an inactive user's row says when it could not check whether they are a forecast manager", async () => {
    const left = user("left", { IsActive: false });
    const users = [user("u1", { UserRoleId: "top" }), left];
    const roles = [role("top", { ForecastUserId: "u1" })];
    const words = async (more) => found(await modelOf(org({ users, roles, ...more })), "inactive-allowed", "User left").what;
    const on = "Inactive, but Allow Forecasting is still on.";
    assert.equal(await words({}), on);
    assert.equal(await words({ fail: /FROM UserRole/ }), `${on} Could not check whether they are the forecast manager of a role.`);
    assert.equal(await words({ fail: /FROM Territory2 / }), `${on} Could not check whether they are the forecast manager of a territory.`);
    assert.equal(await words({ fail: /FROM UserRole|FROM Territory2 / }), `${on} Could not check whether they are the forecast manager of a role or a territory.`);
    // the types failed, so roles and territories were not looked at
    assert.equal(await words({ fail: /FROM ForecastingType/ }), `${on} Could not check whether they are the forecast manager of a role or a territory.`);
    // a manager found on one side, the other side unread
    assert.match(await words({ fail: /FROM Territory2 /, roles: [role("top", { ForecastUserId: "left" })] }), /manager there\. Could not check whether they are also the forecast manager of a territory\.$/);
    // no role type at all is not a failed read
    assert.equal(await words({ types: [ttype("t1")] }), on);
  });

  await test("forecast check: a quota is judged per type and per territory; one row per person; no role counts", async () => {
    const users = [user("u1", { UserRoleId: "top" }), user("u2"), user("u3", { UserRoleId: "top" }), user("out", { IsActive: false })];
    const model = await modelOf(org({
      users, types: [rtype("r1"), rtype("r2"), ttype("t1")],
      territories: [terr("a", { ForecastUserId: "u1" }), terr("b", { ForecastUserId: "u1" })],
      members: [["u1", "a"], ["u2", "a"], ["u2", "b"], ["u3", "a"], ["notforecaster", "a"]],
      quotas: [
        ["u1", "r1", null], ["u1", "r2", null], ["u1", "t1", "a"],
        ["u2", "t1", "a"],
        // u3 has a territory quota only: that is no role quota
        ["u3", "t1", "a"],
      ],
    }));
    assert.deepEqual(names(model, "no-quota"), ["User u2", "User u3"]);
    assert.equal(found(model, "no-quota", "User u2").place, "no role");
    assert.deepEqual(found(model, "no-quota", "User u2").link, { page: "Forecasting3Quota" });
    assert.equal(found(model, "no-quota", "User u2").what, "No quota for: Type r1; Type r2; Type t1, territory Terr b.");
    assert.equal(found(model, "no-quota", "User u3").what, "No quota for: Type r1; Type r2.");
    assert.equal(found(model, "no-quota", "User u2").fix, "Setup > Forecasts Quotas: choose the forecast type Type r1, then the forecast type Type r2, then the forecast type Type t1, the period January 2027, and set the quota. Setting quotas needs the Manage Quotas permission.");
    assert.equal(check(model, "no-quota").title, "People with no quota for January 2027");
  });

  await test("forecast check: a quarterly org reads the quarter's quotas, not the month's", async () => {
    const seen = [];
    const quotas = [["u1", "r1", null, "p-month"], ["u1", "r1", null, "p-quarter"], ["u1", "t1", "a", "p-month"]];
    const model = await modelOf(org({ periodType: "Quarter", quotas, seen }));
    assert.ok(queriesOf(seen).includes(quotaSoql("p-quarter")));
    assert.ok(!queriesOf(seen).includes(quotaSoql("p-month")));
    assert.equal(found(model, "no-quota", "User u1").what, "No quota for: Type t1, territory Terr a.");
    assert.equal(model.period.text, "the quarter Jan 1, 2027 to Mar 31, 2027");
    assert.equal(scopeWords(model)[0], "Quota period checked: the quarter Jan 1, 2027 to Mar 31, 2027, by quarter.");
  });

  await test("forecast check: the period's name", () => {
    assert.equal(periodWords({ type: "Month", start: "2026-02-01", end: "2026-02-28" }).name, "February 2026");
    assert.equal(periodWords({ type: "Month", start: "2026-01-26", end: "2026-02-22" }).name, "the month Jan 26, 2026 to Feb 22, 2026");
    assert.equal(periodWords(null), null);
  });

  await test("forecast check: territories with no manager, directly and only below; forecaster-free ones are not listed", async () => {
    const territories = [
      terr("a", { ForecastUserId: "u1" }), terr("direct", { ParentTerritory2Id: "a" }), terr("mid", { ParentTerritory2Id: "a" }),
      terr("leaf", { ParentTerritory2Id: "mid" }), terr("parent", { ParentTerritory2Id: "a" }), terr("child", { ParentTerritory2Id: "parent" }),
      terr("othermodel", { Territory2ModelId: "m2" }),
    ];
    // u2 is inactive, "nf" is a member who may not forecast
    const users = [user("u1", { UserRoleId: "top" }), user("u2", { IsActive: false })];
    const members = [["u1", "direct"], ["u1", "leaf"], ["u2", "child"], ["nf", "parent"], ["u1", "othermodel"]];
    const model = await modelOf(org({ territories, users, members, types: [ttype("t1")], quotas: [["u1", "t1", "direct"], ["u1", "t1", "leaf"]] }));
    assert.deepEqual(names(model, "territory-manager"), ["Terr direct", "Terr leaf", "Terr mid"]);
    assert.match(found(model, "territory-manager", "Terr mid").what, /^Nobody in this territory itself forecasts, but 1 person in a territory below it does\./);
    assert.deepEqual(names(model, "no-quota"), []);
    assert.match(found(model, "territory-manager", "Terr mid").fix, /^First add an active person to the territory “Terr mid” and turn on Allow Forecasting for them\. Then Setup > Territory Models > your active model > View Hierarchy > “Terr mid” > Edit/);
    assert.match(found(model, "territory-manager", "Terr direct").fix, /^Setup > Territory Models > your active model > View Hierarchy > “Terr direct” > Edit/);
  });

  await test("forecast check: no territory type (or no role type) says that part was not checked, and why", async () => {
    const seen = [];
    const model = await modelOf(org({ types: [rtype("r1")], seen }));
    assert.equal(check(model, "territory-manager").state, "not-used");
    assert.equal(countWords(check(model, "territory-manager")), "not used");
    assert.ok(!queriesOf(seen).some((q) => q === TERRITORIES_SOQL || q === MEMBERS_SOQL));
    assert.match(model.skipped[0], /^No territory forecast type is active\. Not checked: Forecast managers who are inactive \(Territories\)/);
    assert.equal(model.incomplete, false);
    assert.deepEqual(model.headline, { tone: "good", text: "Nothing to fix. Territory forecasts are not switched on, so they were not checked." });
    assert.equal(csvName(model, NOW), "forecast-setup-check_2027-01-05.csv");

    const terrOnly = await modelOf(org({ types: [ttype("t1")], roles: [role("top")] }));
    assert.equal(check(terrOnly, "role-manager").state, "not-used");
    assert.ok(terrOnly.skipped.some((s) => s.startsWith("No role-based forecast type is active.")));
    assert.deepEqual(names(terrOnly, "role-manager"), []);

    const none = await modelOf(org({ types: [] }));
    assert.match(none.skipped[0], /^No forecast type is active/);
    assert.notEqual(none.headline.tone, "good");
    assert.equal(check(none, "inactive-allowed").state, "checked");
  });

  await test("forecast check: Nothing to fix with one kind of forecast type not active, and only then", async () => {
    const roleOff = await modelOf(org({ types: [ttype("t1")], quotas: [["u1", "t1", "a"]] }));
    assert.deepEqual(roleOff.headline, { tone: "good", text: "Nothing to fix. Role-based forecasts are not switched on, so they were not checked." });
    assert.ok(csvRows(roleOff).some((r) => r[0] === "Nothing to fix" && r[5] === roleOff.headline.text));
    const only = { types: [rtype("r1")] };
    assert.equal((await modelOf(org(only))).headline.tone, "good");
    for (const more of [
      { showQuotas: false },
      { types: [rtype("r1", { CanDisplayQuotas: false })] },
      { viewAll: false },
      { fail: /FROM UserRole/ },
      { fail: /FROM ForecastingQuota/ },
      { types: [] },
      { types: [rtype("x1", { RoleType: "Z" })] },
      { types: [rtype("r1"), ttype("t1", { Territory2ModelId: "none" })] },
    ]) {
      const model = await modelOf(org({ ...only, ...more }));
      assert.ok(!model.headline.text.startsWith("Nothing to fix"), JSON.stringify(more, (k, v) => (v instanceof RegExp ? String(v) : v)));
      assert.notEqual(model.headline.tone, "good");
    }
  });

  await test("forecast check: forecasting off (INVALID_TYPE): no findings, no all-clear, nothing else is read", async () => {
    const seen = [];
    const model = await modelOf(org({ fail: /FROM ForecastingType/, errorCode: "INVALID_TYPE", seen }));
    assert.equal(model.forecasting, "off");
    assert.match(model.headline.text, /^Forecasting is turned off/);
    assert.notEqual(model.headline.tone, "good");
    assert.deepEqual([model.checks, model.total], [[], 0]);
    assert.deepEqual(queriesOf(seen), [TYPES_SOQL]);
    const bySettings = await modelOf(org({ enabled: false }));
    assert.equal(bySettings.forecasting, "off");
  });

  await test("forecast check: any other failure of the type read is 'could not tell', not 'off'", async () => {
    const model = await modelOf(org({ fail: /FROM ForecastingType|FROM ForecastingSettings/, users: [user("left", { IsActive: false })] }));
    assert.equal(model.forecasting, "unknown");
    assert.match(model.headline.text, /^Could not tell whether forecasting is turned on\. 1 forecasting gap/);
    assert.deepEqual(model.checks.map((c) => c.state), ["not-checked", "not-checked", "checked", "not-checked", "not-checked"]);
    assert.ok(model.failed[0].startsWith("The forecast types could not be read."));
    assert.equal(scopeWords(model)[1], "Active forecast types: could not be read.");
    // the settings can still say it is on
    assert.equal((await modelOf(org({ fail: /FROM ForecastingType/ }))).forecasting, "on");
  });

  await test("forecast check: without View All Forecasts the quota query is not run and nothing is called missing", async () => {
    for (const more of [{ viewAll: false }, { fail: /UserPermissionAccess/ }]) {
      const seen = [];
      const model = await modelOf(org({ quotas: [], seen, ...more }));
      assert.ok(!queriesOf(seen).some((q) => q.includes("FROM ForecastingQuota")));
      assert.equal(check(model, "no-quota").state, "not-checked");
      assert.equal(countWords(check(model, "no-quota")), "not checked");
      assert.deepEqual(names(model, "no-quota"), []);
      assert.equal(model.incomplete, true);
      assert.equal(model.headline.tone, "unsure");
      assert.match(model.failed[0], /View All Forecasts/);
      assert.equal(check(model, "no-quota").title, "People with no quota for the current period");
      assert.ok(!scopeWords(model)[0].includes("(("));
      assert.match(scopeWords(model)[0], /^Quotas were not checked\./);
      assert.equal(csvName(model, NOW), "forecast-setup-check_2027-01-05_not-complete.csv");
    }
  });

  await test("forecast check: quotas switched off (org or type) are said so, and not read", async () => {
    const seen = [];
    const off = await modelOf(org({ showQuotas: false, quotas: [], seen }));
    assert.equal(check(off, "no-quota").state, "not-used");
    assert.ok(off.skipped[0].startsWith("Quotas are switched off in Forecasts Settings."));
    assert.ok(!queriesOf(seen).some((q) => q === ACCESS_SOQL || q.includes("ForecastingQuota")));
    const one = await modelOf(org({ types: [rtype("r1"), rtype("r2", { CanDisplayQuotas: false })], quotas: [] }));
    assert.equal(found(one, "no-quota", "User u1").what, "No quota for: Type r1.");
    assert.deepEqual(check(one, "no-quota").parts.map((p) => p.state), ["checked", "not-used", "not-used"]);
  });

  await test("forecast check: each failed or short read is named and its check says not checked", async () => {
    const cases = [
      [/FROM ForecastingSettings/, ["no-quota"], {}],
      [/FROM User WHERE ForecastEnabled/, ["role-manager", "inactive-allowed", "no-quota", "territory-manager"], { others: [user("u1")] }],
      [/FROM UserRole/, ["role-manager", "inactive-manager"], {}],
      [/FROM Territory2 /, ["inactive-manager", "no-quota", "territory-manager"], {}],
      [/FROM UserTerritory2Association/, ["no-quota", "territory-manager"], {}],
      [/FROM Period/, ["no-quota"], {}],
      [/FROM ForecastingQuota/, ["no-quota"], {}],
    ];
    for (const [fail, ids, more] of cases) {
      const model = await modelOf(org({ fail, ...more }));
      assert.deepEqual(model.checks.filter((c) => c.state === "not-checked" || c.state === "partial").map((c) => c.id), ids, String(fail));
      assert.ok(model.failed.length && model.raws.length, String(fail));
      assert.equal(model.incomplete, true);
      assert.notEqual(model.headline.tone, "good", String(fail));
    }
    const noPeriod = await modelOf(org({ periods: [QUARTER] }));
    assert.match(noPeriod.failed[0], /^No current forecast period was found/);

    // rows kept back: totalSize is higher than what came
    const base = org({});
    const short = async (address, init) => {
      const res = await base(address, init);
      if (new URL(address).searchParams.get("q") !== ROLES_SOQL) return res;
      return { ok: true, status: 200, text: async () => JSON.stringify({ totalSize: 5, done: true, records: [] }) };
    };
    const model = await modelOf(short);
    assert.equal(check(model, "role-manager").state, "not-checked");
    assert.ok(model.raws.some((r) => r.includes("Only 0 of 5 rows")));
  });

  // an org without Sales Territories: any query naming a territory field answers INVALID_FIELD
  const noTerritoryFields = (o, alsoFail) => {
    const base = org(o);
    return async (address, init) => {
      const soql = new URL(address).searchParams.get("q") || "";
      const refuse = /Territory2(Model)?Id\b.* FROM Forecasting/.test(soql) || alsoFail?.test(soql);
      if (refuse) return { ok: false, status: 400, text: async () => JSON.stringify([{ errorCode: "INVALID_FIELD", message: "No such column." }]) };
      if (soql === TYPES_SOQL_NO_TERRITORY) return base(address.replace(encodeURIComponent(TYPES_SOQL_NO_TERRITORY), encodeURIComponent(TYPES_SOQL)), init);
      if (soql === quotaSoqlNoTerritory("p-month")) return { ok: true, status: 200, text: async () => JSON.stringify({ totalSize: 1, done: true, records: [{ QuotaOwnerId: "u1", ForecastingTypeId: "r1" }] }) };
      return base(address, init);
    };
  };

  await test("forecast check: without the territory fields, both queries are run again without them", async () => {
    const seen = [];
    const fake = noTerritoryFields({ types: [rtype("r1")] });
    const model = await modelOf(async (address, init) => {
      seen.push({ address: new URL(address, "https://example.invalid").href });
      return fake(new URL(address, "https://example.invalid").href, init);
    });
    for (const q of [TYPES_SOQL, TYPES_SOQL_NO_TERRITORY, quotaSoql("p-month"), quotaSoqlNoTerritory("p-month")]) assert.ok(queriesOf(seen).includes(q), q);
    assert.ok(!TYPES_SOQL_NO_TERRITORY.includes("Territory2") && !quotaSoqlNoTerritory("p-month").includes("Territory2"));
    assert.deepEqual([model.failed, model.raws, model.total], [[], [], 0]);
    assert.equal(check(model, "no-quota").state, "checked");
    assert.equal(model.headline.text, "Nothing to fix. Territory forecasts are not switched on, so they were not checked.");

    // the second try fails too: unreadable, and named
    const types = await modelOf(noTerritoryFields({ types: [rtype("r1")] }, /FROM ForecastingType/));
    assert.ok(types.failed[0].startsWith("The forecast types could not be read."));
    assert.ok(types.raws.some((r) => r.startsWith("Forecast types: INVALID_FIELD")));
    const quotas = await modelOf(noTerritoryFields({ types: [rtype("r1")] }, /FROM ForecastingQuota/));
    assert.equal(check(quotas, "no-quota").state, "not-checked");
    assert.ok(quotas.raws.some((r) => r.startsWith("Quotas: INVALID_FIELD")));
    assert.notEqual(quotas.headline.tone, "good");

    // any other error is not retried
    const other = [];
    await modelOf(org({ fail: /FROM ForecastingType/, seen: other }));
    assert.ok(!queriesOf(other).includes(TYPES_SOQL_NO_TERRITORY));
    // the quota query on its own: with a territory type it is never retried, so only a role type is active here
    const sent = [];
    const refusedQuotas = await modelOf(org({ types: [rtype("r1")], fail: /FROM ForecastingQuota/, seen: sent }));
    assert.deepEqual(queriesOf(sent).filter((q) => q.includes("FROM ForecastingQuota")), [quotaSoql("p-month")]);
    assert.equal(check(refusedQuotas, "no-quota").state, "not-checked");
  });

  await test("forecast check: with a territory type, a refused quota field leaves quotas not checked and nobody missing", async () => {
    // only the query naming Territory2Id is refused; the one without it would answer, with rows that match no territory
    const seen = [];
    const base = org({});
    const model = await modelOf(async (address, init) => {
      const soql = new URL(address).searchParams.get("q") || "";
      seen.push({ address });
      if (soql === quotaSoql("p-month")) return { ok: false, status: 400, text: async () => JSON.stringify([{ errorCode: "INVALID_FIELD", message: "No such column." }]) };
      if (soql === quotaSoqlNoTerritory("p-month")) return { ok: true, status: 200, text: async () => JSON.stringify({ totalSize: 1, done: true, records: [{ QuotaOwnerId: "u1", ForecastingTypeId: "r1" }] }) };
      return base(address, init);
    });
    assert.ok(!queriesOf(seen).includes(quotaSoqlNoTerritory("p-month")), "not run again without the field");
    assert.equal(check(model, "no-quota").state, "not-checked");
    assert.deepEqual(names(model, "no-quota"), []);
    assert.ok(model.raws.some((r) => r.startsWith("Quotas: INVALID_FIELD")));
    assert.equal(model.headline.tone, "unsure");

    // the types came back only without their territory model: territories are not checked, never "not used"
    const retried = await modelOf(noTerritoryFields({ types: [rtype("r1"), ttype("t1", { Territory2ModelId: null })] }));
    assert.deepEqual(retried.checks.map((c) => c.state), ["checked", "partial", "checked", "not-checked", "not-checked"]);
    assert.deepEqual([names(retried, "no-quota"), names(retried, "territory-manager")], [[], []]);
    assert.ok(retried.raws.some((r) => r.startsWith("Territories: INVALID_FIELD")));
    assert.notEqual(retried.headline.tone, "good");
  });

  await test("forecast check: with nobody active allowed to forecast it is never Nothing to fix", async () => {
    for (const users of [[], [user("left", { IsActive: false })]]) {
      const model = await modelOf(org({ users, roles: [], territories: [], members: [], quotas: [] }));
      assert.equal(model.nobody, true);
      assert.ok(!model.headline.text.includes("Nothing to fix"));
      assert.notEqual(model.headline.tone, "good");
      assert.match(model.headline.text, /no active user is allowed to forecast.*Setup > Users \(Allow Forecasting on the user\) or Setup > Forecasts Hierarchy > Enable Users\./i);
      assert.ok(csvRows(model).some((r) => r[0] === "Nobody is allowed to forecast"));
      assert.ok(!csvRows(model).some((r) => r[0] === "Nothing to fix"));
    }
    // a failed user read says nothing about who is allowed
    const unread = await modelOf(org({ fail: /FROM User WHERE ForecastEnabled/ }));
    assert.equal(unread.nobody, false);
    assert.ok(!unread.headline.text.includes("allowed to forecast, so"));
  });

  await test("forecast check: the quota fix reads right for a month, a quarter and a custom month", async () => {
    const fix = async (periodType, period) => found(await modelOf(org({ types: [rtype("r1")], periodType, periods: [period], quotas: [] })), "no-quota", "User u1").fix;
    const want = (words) => `Setup > Forecasts Quotas: choose the forecast type Type r1, ${words}, and set the quota. Setting quotas needs the Manage Quotas permission.`;
    assert.equal(await fix("Month", MONTH), want("the period January 2027"));
    assert.equal(await fix("Quarter", QUARTER), want("the quarter Jan 1, 2027 to Mar 31, 2027"));
    assert.equal(await fix("Month", { ...MONTH, StartDate: "2026-12-28", EndDate: "2027-01-24" }), want("the month Dec 28, 2026 to Jan 24, 2027"));
  });

  await test("forecast check: a person with no role is not offered Enable Users; a new manager is chosen somewhere named", async () => {
    const users = [user("u1", { UserRoleId: "top" }), user("left", { IsActive: false }), user("in", { IsActive: false, UserRoleId: "top" })];
    const model = await modelOf(org({ users }));
    assert.equal(found(model, "inactive-allowed", "User left").fix, "Setup > Users > User left: untick Allow Forecasting.");
    assert.equal(found(model, "inactive-allowed", "User in").fix, "Setup > Users > User in: untick Allow Forecasting (or Setup > Forecasts Hierarchy > Enable Users).");

    const roles = [role("top", { ForecastUserId: "left" }), role("sub", { ParentRoleId: "top" })];
    const words = async (more) => found(await modelOf(org({ users, roles, ...more })), "inactive-allowed", "User left").what;
    assert.match(await words({}), /so choose a new one in Setup > Forecasts Hierarchy\./);
    assert.match(await words({ roles: [], territories: [terr("a", { ForecastUserId: "left" })] }), /so choose a new one on the territory’s page \(Setup > Territory Models\)\./);
    assert.match(await words({ territories: [terr("a", { ForecastUserId: "left" })] }),
      /so choose a new one for the role “Role top” in Setup > Forecasts Hierarchy and for the territory “Terr a” on the territory’s page \(Setup > Territory Models\)\./);
  });

  await test("forecast check CSV: a check that ran and found nothing says None found, and only then", async () => {
    const noneRows = (model) => csvRows(model).filter((r) => r[5] === "None found.");
    const tidy = await modelOf(org({}));
    assert.deepEqual(noneRows(tidy).map((r) => r[0]), tidy.checks.map((c) => c.title));
    assert.ok(noneRows(tidy).every((r) => r.length === CSV_HEADER.length && r.slice(1, 5).every((c) => c === "")));
    // the roles cannot be read: check 1 did not run, check 2 ran partly
    const model = await modelOf(org({ fail: /FROM UserRole/ }));
    assert.deepEqual(model.checks.map((c) => c.state), ["not-checked", "partial", "checked", "checked", "checked"]);
    assert.deepEqual(noneRows(model).map((r) => r[0]), model.checks.slice(2).map((c) => c.title));
  });

  await test("forecast check: an expired login ends the read", async () => {
    for (const fail of [/FROM ForecastingType/, /FROM UserRole/, /FROM ForecastingQuota/]) {
      await assert.rejects(readForecastCheck(api(org({ fail, status: 401 }))), (e) => e.status === 401);
    }
  });

  await test("forecast check demo: every kind of finding, and each case", async () => {
    assert.deepEqual(DEMO_CASES.map((c) => c.id), ["", "forecasting-off", "no-view-all", "failed-read", "no-territory-type", "large"]);
    const model = await demo("");
    assert.deepEqual(model.checks.map((c) => c.findings.length), [2, 1, 3, 4, 2]);
    assert.deepEqual(names(model, "role-manager"), ["Sales EMEA", "Sales West"]); // not Sales Southwest: nothing below it
    assert.match(found(model, "role-manager", "Sales EMEA").fix, /first Enable Users/);
    assert.match(found(model, "inactive-manager", "Sales East").fix, /untick Allow Forecasting/);
    assert.deepEqual(names(model, "inactive-manager"), ["Sales East"]);
    assert.deepEqual(names(model, "no-quota"), ["Ingrid Larsen", "Jamie Fox", "Priya Nair", "Tom Becker"]);
    assert.deepEqual(names(model, "territory-manager"), ["Central", "Europe"]);
    assert.equal(model.incomplete, false);
    assert.equal((await demo("forecasting-off")).forecasting, "off");
    assert.equal(check(await demo("no-view-all"), "no-quota").state, "not-checked");
    assert.equal(check(await demo("failed-read"), "role-manager").state, "not-checked");
    assert.equal(check(await demo("no-territory-type"), "territory-manager").state, "not-used");
  });

  await test("forecast check CSV: one meaning per column, what was not checked, and the file name", async () => {
    const model = await demo("no-view-all");
    const rows = csvRows(model);
    assert.deepEqual(rows[0], ["Check", "Name", "Username", "Kind", "Role or territory", "What is wrong", "Where to fix it in Setup"]);
    assert.deepEqual(rows[0], CSV_HEADER);
    assert.equal(rows.filter((r) => r[6].includes("Setup > ")).length, model.total);
    const west = rows.find((r) => r[1] === "Sales West");
    assert.deepEqual(west.slice(2, 5), ["", "Role", "Sales West"]);
    assert.match(west[5], /People in it: Priya Nair; Tom Becker\.$/);
    assert.deepEqual(rows.find((r) => r[1] === "Central").slice(2, 5), ["", "Territory", "Central"]);
    assert.deepEqual(rows.find((r) => r[1] === "Dana Reed").slice(2, 5), ["dana.reed@example.com", "User", "Sales East"]);
    const full = csvRows(await demo(""));
    assert.deepEqual(full.find((r) => r[1] === "Jamie Fox").slice(2, 5), ["jamie.fox@example.com", "User", "no role"]);
    const skipped = rows.filter((r) => r[5].startsWith("Not checked"));
    assert.ok(skipped.some((r) => r[0].startsWith("People with no quota") && r[5].includes("View All Forecasts")));
    assert.ok(skipped.every((r) => r.slice(1, 5).every((c) => c === "") && r[6] === ""));
    for (const line of NEVER_CHECKED) assert.ok(rows.some((r) => r[0] === "Never checked by this page" && r[5] === line));
    assert.ok(rows.every((r) => r.length === CSV_HEADER.length));
    assert.ok(csvText(model).startsWith("\uFEFFCheck,Name,Username,"));
    assert.match(csvName(model, NOW), /_not-complete\.csv$/);
    assert.ok(csvRows(await modelOf(org({}))).some((r) => r[0] === "Nothing to fix"));
    const guarded = await modelOf(org({ roles: [role("top", { Name: "=1+1" }), role("sub", { ParentRoleId: "top" })] }));
    assert.ok(csvText(guarded).includes("'=1+1"));
  });

  await test("forecast check: links only to a Salesforce host, a user page or Territory Models", () => {
    const host = "example.my.salesforce.com";
    assert.equal(linkUrl(host, { page: "Territory2Models" }), `https://${host}/lightning/setup/Territory2Models/home`);
    assert.equal(linkUrl(host, { user: "005000000000001AAA" }), `https://${host}/lightning/setup/ManageUsers/page?address=%2F005000000000001AAA%3Fnoredirect%3D1%26isUserEntityOverride%3D1`);
    assert.equal(linkUrl(host, { user: "001000000000001AAA" }), null);
    for (const [page, words] of [["Forecasting3Role", "Open Forecasts Hierarchy"], ["Forecasting3Quota", "Open Forecasts Quotas"], ["Forecasting3Settings", "Open Forecasts Settings"]]) {
      assert.equal(linkUrl(host, { page }), `https://${host}/lightning/setup/${page}/home`);
      assert.equal(linkUrl("evil.example.com", { page }), null);
      assert.equal(linkWords({ page }), words);
    }
    assert.equal(linkUrl(host, { page: "toString" }), null);
    assert.equal(linkUrl(host, { page: "Anything" }), null);
    assert.equal(linkUrl("evil.example.com", { page: "Territory2Models" }), null);
    assert.equal(linkUrl("evil.com/x.salesforce.com", { page: "Territory2Models" }), null);
    assert.equal(linkUrl(host, null), null);
  });

  await test("forecast check page: the demo draws five checks with their rows; forecasting off shows none and no CSV", async () => {
    const script = pathToFileURL(ext("tools", "forecast-check", "forecast-check.js")).href;
    await wholePage(script, "?demo=1", async ({ $, all }) => {
      await waitFor(() => $("#results").hidden === false, "for the results");
      assert.equal($("#headline").textContent, "12 forecasting gaps to fix.");
      assert.equal(all("#checks").filter((n) => n.tagName === "SECTION").length, 5);
      assert.equal(all("#checks").filter((n) => n.tagName === "TR").length, 5 + 12);
      assert.equal($("#overview").kids.length, 5);
      assert.equal($("#failedList").hidden, true);
      assert.equal($("#turnOn").hidden, true);
      assert.ok(!all("#checks").some((n) => n.tagName === "A"), "no Setup links in the demo");
      assert.equal($("#neverList").kids.length, NEVER_CHECKED.length);
      // a username may wrap before "@" or after ".", and reads the same
      const username = all("#checks").find((n) => n.tagName === "SPAN" && n.textContent === "dana.reed@example.com");
      assert.deepEqual(username.kids.filter((k) => !k.tagName).map((k) => k.textContent), ["dana.", "reed", "@example.", "com"]);
      assert.equal(username.kids.filter((k) => k.tagName === "WBR").length, 3);
    });
    await wholePage(script, "?demo=1&case=forecasting-off", async ({ $ }) => {
      await waitFor(() => $("#results").hidden === false, "for the results");
      assert.equal($("#turnOn").hidden, false);
      assert.equal($("#actions").hidden, true);
      assert.equal($("#overview").hidden, true);
      assert.equal(walk($("#checks")).length, 1);
    });
    await wholePage(script, "?demo=1&case=failed-read", async ({ $, all }) => {
      await waitFor(() => $("#results").hidden === false, "for the results");
      assert.equal($("#failedList").hidden, false);
      assert.match($("#failedList").textContent, /The roles could not be read/);
      assert.match($("#checks").textContent, /Roles with no forecast manager \(not checked\)/);
      // each panel says why it did not run, and never that nothing was found
      const panel = (id) => all("#checks").find((n) => n.id === `check-${id}`).textContent;
      assert.match(panel("role-manager"), /Not checked: the roles could not be read\./);
      assert.ok(!panel("role-manager").includes("Nothing found"), panel("role-manager"));
      // ran partly: the roles part says why, and only the parts that ran are called clean
      assert.match(panel("inactive-manager"), /Not checked \(Roles\): the roles could not be read\./);
      assert.ok(!panel("inactive-manager").includes("Nothing found."), panel("inactive-manager"));
    });
  });

  await test("forecast check page: with a Salesforce host, the Setup links are there", async () => {
    const script = pathToFileURL(ext("tools", "forecast-check", "forecast-check.js")).href;
    const host = "example.my.salesforce.com";
    const saved = globalThis.fetch;
    const links = (nodes) => nodes.filter((n) => n.tagName === "A").map((n) => `${n.textContent} ${n.getAttribute("href")}`);
    const at = (words, page) => `${words} https://${host}/lightning/setup/${page}/home`;
    // the demo's org, which also answers the page's question about the org itself
    const fake = (caseId) => {
      const answers = demoFetch(caseId);
      const organization = JSON.stringify({ totalSize: 1, done: true, records: [{ Id: "00D000000000001AAA", Name: "Sample" }] });
      return async (address) => (/FROM\+Organization|FROM%20Organization/.test(address) ? { ok: true, status: 200, text: async () => organization } : answers(address));
    };
    try {
      globalThis.fetch = fake("");
      await wholePage(script, `?dev=1&host=${host}`, async ({ $, all }) => {
        await waitFor(() => $("#results").hidden === false, "for the results");
        for (const want of [at("Open Forecasts Hierarchy", "Forecasting3Role"), at("Open Forecasts Quotas", "Forecasting3Quota"), at("Open Territory Models", "Territory2Models")]) assert.ok(links(all("#checks")).includes(want), want);
        assert.deepEqual(links(all("#turnOnLink")), []);
      });
      globalThis.fetch = fake("forecasting-off");
      await wholePage(script, `?dev=1&host=${host}`, async ({ $, all }) => {
        await waitFor(() => $("#results").hidden === false, "for the results");
        assert.deepEqual(links(all("#turnOnLink")), [at("Open Forecasts Settings", "Forecasting3Settings")]);
      });
    } finally {
      globalThis.fetch = saved;
    }
  });

  // ---------- long lists (issue 353) ----------

  const page = pathToFileURL(ext("tools", "forecast-check", "forecast-check.js")).href;
  const panelOf = (all, id) => all("#checks").find((n) => n.id === `check-${id}`);
  const tags = (node, tag) => walk(node).filter((n) => n.tagName === tag);
  const bodyRows = (panel) => tags(panel, "TBODY").flatMap((b) => tags(b, "TR"));
  const button = (node, text) => tags(node, "BUTTON").find((b) => b.textContent === text);

  await test("forecast check search: every word, any order, any case, all the finding's text", async () => {
    const model = await demo("");
    const hits = (query) => model.checks.flatMap((c) => matchFindings(c.findings, query).map((f) => f.name));
    assert.deepEqual(searchWords("  West   SALES "), ["west", "sales"]);
    assert.equal(hits("").length, model.total);
    assert.equal(hits("   ").length, model.total);
    assert.deepEqual(hits("NAIR priya"), ["Sales West", "Priya Nair", "Central"]); // a name behind a count, and the row itself
    assert.deepEqual(hits("dana.reed@example.com"), ["Sales East", "Dana Reed"]); // a username, also in "what is wrong"
    assert.ok(hits("sales emea").includes("Sales EMEA"));
    assert.ok(hits("untick").includes("Dana Reed")); // the fix
    assert.ok(hits("territory central").includes("Tom Becker")); // the quota that is missing
    assert.deepEqual(hits("priya zzz"), []);
    assert.equal(countWords(check(model, "no-quota"), 1), "1 of 4");
    assert.equal(countWords({ state: "partial", findings: new Array(3000) }, 12), "12 of 3,000, not all checked");
    assert.equal(countWords({ state: "not-checked", findings: [] }, 0), "not checked");
    assert.equal(countWords({ state: "checked", findings: [] }, 0), "0");
  });

  await test("forecast check: the full instruction is said once per check, and rows carry only the short one", async () => {
    const model = await demo("large");
    for (const c of model.checks) {
      const labels = c.how.map((h) => h.label);
      assert.equal(new Set(labels).size, labels.length, c.id);
      for (const f of c.findings) {
        for (const h of f.how) assert.ok(labels.includes(h.label));
        assert.ok(f.how.some((h) => h.label === f.short), `${c.id}: the row and a How to fix line say the same: ${f.short}`);
        for (const t of [f.short, ...(f.extra || [])]) assert.ok(!t.includes("Setup > "), t);
      }
    }
    assert.equal(check(model, "no-quota").how.length, 1);
    assert.match(check(model, "no-quota").how[0].text, /each forecast type listed in the row.*the period January 2027.*Manage Quotas permission/);
    assert.match(check(model, "territory-manager").how.map((h) => h.text).join(" "), /the territory in the row > Edit/);

    // each condition keeps its own instruction
    const users = [user("u1", { UserRoleId: "top" }), user("left", { IsActive: false }), user("in", { IsActive: false, UserRoleId: "top" })];
    const some = await modelOf(org({ users, roles: [role("top", { ForecastUserId: "left" }), role("sub", { ParentRoleId: "top" })] }));
    assert.deepEqual(check(some, "inactive-allowed").findings.map((f) => f.short).sort(), ["Untick Allow Forecasting", "Untick Allow Forecasting (no role)"]);
    assert.equal(found(some, "inactive-allowed", "User left").rowWhat, "Also the forecast manager of the role “Role top”.");
    assert.deepEqual(found(some, "inactive-allowed", "User left").extra, ["Then choose a new manager for the role “Role top”."]);
    assert.equal(found(some, "inactive-manager", "Role top").short, "Edit Manager");
    const unread = await modelOf(org({ fail: /FROM User WHERE ForecastEnabled|FROM UserTerritory2Association/, others: [user("gone", { IsActive: false })], roles: [role("top", { ForecastUserId: "gone" }), role("sub", { ParentRoleId: "top" })], territories: [terr("a", { ForecastUserId: "gone" })] }));
    assert.deepEqual(check(unread, "inactive-manager").how.map((h) => h.label), ["Edit Manager (Enable Users first if there is nobody to pick)", "Choose a Forecast Manager (add a person first if there is nobody)"]);

    // nobody to choose: said in the row
    const nobody = await modelOf(org({ users, roles: [role("top", { ForecastUserId: "u1" }), role("sub", { ParentRoleId: "top", ForecastUserId: "left" }), role("subsub", { ParentRoleId: "sub" })] }));
    assert.deepEqual(found(nobody, "inactive-allowed", "User left").extra, ["Then choose a new manager for the role “Role sub”.", "First, so there is someone to choose: Enable Users on the role “Role sub”."]);
    assert.ok(check(nobody, "inactive-allowed").how.some((h) => /put an active user in that role first/.test(h.text)));

    // the "could not check" warning is the check's, not each row's
    const unseen = await modelOf(org({ users, fail: /FROM UserRole/ }));
    assert.deepEqual(check(unseen, "inactive-allowed").notes, ["Could not check whether the people listed here are the forecast manager of a role."]);
    assert.ok(check(unseen, "inactive-allowed").findings.every((f) => !f.rowWhat.includes("Could not check")));
    assert.ok(csvRows(unseen).some((r) => r[5].includes("Could not check whether they are the forecast manager of a role.")));
  });

  await test("forecast check: 10,000 unread managers give a short reason, the whole list, and a CSV row each", async () => {
    const roles = Array.from({ length: 10000 }, (_, i) => role(`r${String(i).padStart(5, "0")}`, { ForecastUserId: "hidden" }));
    const started = Date.now();
    const model = await modelOf(org({ roles }));
    assert.ok(Date.now() - started < 20000);
    const part = check(model, "inactive-manager").parts[0];
    assert.equal(part.reason, "the forecast manager users could not be read (10,000 roles, for example Role r00000, Role r00001, Role r00002)");
    assert.equal(part.affected.length, 10000);
    assert.ok(model.failed.every((t) => t.length < 400));
    const rows = csvRows(model);
    const each = rows.filter((r) => r[3] === "Role" && r[5] === "Not checked: the forecast manager user could not be read.");
    assert.equal(each.length, 10000);
    assert.deepEqual(each[9999].slice(0, 4), ["Forecast managers who are inactive", "Role r09999", "", "Role"]);
    assert.ok(rows.every((r) => r.every((cell) => String(cell).length < 32767)));
  });

  await test("forecast check: territories that share a name show where they sit", async () => {
    const t = (Id, Name, parent, DeveloperName = Id) => terr(Id, { Name, DeveloperName, ParentTerritory2Id: parent });
    const territories = [
      t("w", "World", null), t("e", "East", "w"), t("we", "West", "w"), t("a", "Same", "e"), t("b", "Same", "we"),
      t("c", "Twin", "e", "Twin_1"), t("d", "Twin", "e", "Twin_2"),
      t("x", "Loop", "y"), t("y", "Loop", "x"), t("o", "Only", "w"),
    ];
    const model = await modelOf(org({ territories, types: [ttype("t1")], members: ["a", "b", "c", "d", "x", "y", "o"].map((id) => ["u1", id]), quotas: [] }));
    const list = names(model, "territory-manager");
    for (const want of ["World > East > Same", "World > West > Same", "World > East > Twin (Twin_1)", "World > East > Twin (Twin_2)", "Only"]) assert.ok(list.includes(want), want);
    assert.ok(list.includes("Loop > Loop (x)") || list.includes("Loop > Loop"), list.join(" | "));
    assert.match(found(model, "territory-manager", "World > West > Same").fix, /“World > West > Same”/);
    assert.match(found(model, "no-quota", "User u1").what, /territory World > East > Same/);
    assert.ok(found(model, "territory-manager", "World").items.includes("World > East > Same"));
    const row = csvRows(model).find((r) => r[1] === "World > West > Same");
    assert.equal(row[4], "World > West > Same");
    assert.match(TERRITORIES_SOQL, /DeveloperName/);
    // the manager texts use the same label
    const gone = await modelOf(org({ territories: [t("e", "East", null), t("we", "West", null), terr("a", { Name: "Same", ParentTerritory2Id: "e", ForecastUserId: "left" }), t("b", "Same", "we")], users: [user("u1", { UserRoleId: "top" }), user("left", { IsActive: false })] }));
    assert.deepEqual(names(gone, "inactive-manager"), ["East > Same"]);
    assert.match(found(gone, "inactive-allowed", "User left").what, /the territory “East > Same”/);
  });

  await test("forecast check: nothing on the page says it still checks who moved away", () => {
    assert.ok(!NEVER_CHECKED.some((t) => /still in that role/.test(t)));
    assert.match(read("tools", "forecast-check", "forecast-check.html"), /moves away from it, so it is then listed as having no manager/);
    assert.ok(!read("README.md").includes("whether each forecast manager is still in that role"));
  });

  await test("forecast check demo: the large company has at least 3,000 findings, quickly", async () => {
    const facts = await readForecastCheck(api(demoFetch("large", NOW)), { now: NOW });
    const started = Date.now();
    const model = analyze(facts);
    assert.ok(Date.now() - started < 5000);
    assert.ok(model.total >= 3000, String(model.total));
    assert.ok(model.checks.every((c) => c.findings.length), "every check has findings");
    assert.ok(facts.roles.rows.length >= 36);
    assert.ok(names(model, "territory-manager").some((n) => / > .+ Region > /.test(n)), "a shared name shows its path");
    assert.equal(new Set(facts.users.rows.map((u) => u.username)).size, facts.users.rows.length);
  });

  await test("forecast check page: 100 rows a check, both buttons, search over every row, and a complete CSV", async () => {
    const model = analyze(await readForecastCheck(api(demoFetch("large"))));
    const all3000 = check(model, "no-quota").findings;
    const last = all3000[all3000.length - 1];
    assert.equal(PAGE_ROWS, 100);
    const total = model.total.toLocaleString("en-US");
    const quota = all3000.length.toLocaleString("en-US");
    await wholePage(page, "?demo=1&case=large", async ({ $, all }) => {
      await waitFor(() => $("#results").hidden === false, "for the results");
      const panel = () => panelOf(all, "no-quota");
      assert.equal($("#searchBar").hidden, false);
      assert.equal($("#searchCount").textContent, `${total} gaps`);
      assert.equal($("#csvNote").hidden, true);
      assert.equal(bodyRows(panel()).length, 100);
      assert.match(panel().textContent, new RegExp(`Showing 100 of ${quota}`));
      // said once above the table, not on the rows
      assert.equal(panel().textContent.split("Setup > Forecasts Quotas").length, 2);
      assert.equal(panel().textContent.split("Manage Quotas permission").length, 2);
      button(panel(), "Show 100 more").click();
      assert.equal(bodyRows(panel()).length, 200);
      assert.match(panel().textContent, new RegExp(`Showing 200 of ${quota}`));
      button(panel(), `Show all ${quota}`).click();
      assert.equal(bodyRows(panel()).length, all3000.length);
      assert.ok(!button(panel(), "Show 100 more"));

      // a row that was not drawn at first
      const type = async (value) => {
        $("#search").value = value;
        $("#search").fire("input");
        const before = $("#searchCount").textContent;
        await waitFor(() => $("#searchCount").textContent !== before, "for the search");
      };
      const headline = $("#headline").textContent;
      await type(last.username.toUpperCase());
      const hits = model.checks.map((c) => matchFindings(c.findings, last.username).length);
      assert.equal(bodyRows(panel()).length, hits[3]);
      assert.ok(panel().textContent.includes(last.name));
      assert.equal($("#searchCount").textContent, `Showing ${hits.reduce((a, b) => a + b)} of ${total} gaps`);
      assert.match(panel().textContent, new RegExp(`\\(${hits[3]} of ${quota}\\)`));
      assert.equal($("#overview").kids[3].kids[1].textContent, `${hits[3]} of ${quota}`);
      assert.equal($("#headline").textContent, headline);
      assert.match($("#csvNote").textContent, new RegExp(`every gap \\(${total}\\)`));
      assert.equal(csvRows(model).filter((r) => r[6].includes("Setup > ")).length, model.total);

      await type("nothing-like-this");
      for (const c of model.checks) {
        const text = panelOf(all, c.id).textContent;
        assert.match(text, /No match for your search\. This check has [\d,]+ gaps?, not shown\./);
        assert.ok(!text.includes("Nothing found"), text);
      }
      // reset: the first 100 rows again
      $("#clearSearch").click();
      assert.equal($("#search").value, "");
      assert.equal($("#csvNote").hidden, true);
      assert.equal(bodyRows(panel()).length, 100);
    });
  });

  await test("forecast check page: no findings, no search box; only a person's own link is in a row", async () => {
    const saved = globalThis.fetch;
    const answers = demoFetch("");
    const organization = JSON.stringify({ totalSize: 1, done: true, records: [{ Id: "00D000000000001AAA", Name: "Sample" }] });
    try {
      globalThis.fetch = async (address) => (/FROM(\+|%20)Organization/.test(address) ? { ok: true, status: 200, text: async () => organization } : answers(address));
      await wholePage(page, "?dev=1&host=example.my.salesforce.com", async ({ $, all }) => {
        await waitFor(() => $("#results").hidden === false, "for the results");
        const inRows = tags($("#checks"), "TBODY").flatMap((b) => tags(b, "A")).map((a) => a.textContent);
        assert.ok(inRows.length && inRows.every((t) => t === "Open this user in Setup"), String(inRows));
        for (const c of ["role-manager", "no-quota", "territory-manager"]) assert.equal(tags(panelOf(all, c), "A").length, 1, c);
      });
    } finally {
      globalThis.fetch = saved;
    }
    await wholePage(page, "?demo=1&case=forecasting-off", async ({ $ }) => {
      await waitFor(() => $("#results").hidden === false, "for the results");
      assert.equal($("#searchBar").hidden, true);
    });
  });

  await test("forecast check: registered next to the stage map, its files have the licence, and the page never inserts HTML", () => {
    const tool = TOOLS.find((t) => t.id === "forecast-check");
    assert.equal(tool.title, "Forecast setup check");
    assert.equal(tool.section, "setup");
    assert.equal(tool.group, undefined);
    assert.ok(tool.description.split(/\s+/).length <= 12);
    const ids = TOOLS.map((t) => t.id);
    assert.equal(ids.indexOf("forecast-check"), ids.indexOf("stage-map") + 1);
    assert.equal(FEEDBACK_TOOLS.forecast, "Forecast setup check (extension)");
    for (const f of readdirSync(ext("tools", "forecast-check"))) {
      const text = read("tools", "forecast-check", f);
      assert.ok(text.split("\n").slice(0, 3).join("\n").includes("Copyright (c) 2026 Sean R Fulton"), f);
      assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|localStorage|chrome\.storage|readMetadata/.test(text), f);
    }
    assert.ok(read("tools", "forecast-check", "forecast-check.html").startsWith("<!doctype html>"));
  });
}

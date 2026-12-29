// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the "Why can a user see this record?" page. Called from run_tests.mjs with its shared `test` function.
// Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

import { wholePage, waitFor, walk } from "./page_stub.mjs";
import { SfApi, SalesforceError } from "../shared/sfconn.js";
import { recordIdFromUrl } from "../shared/recordid.js";
import { looksLikeId, to18, explain, toPlainText, sfLabelFor, causeInfo, owdText, sfLevel, shareLevel, exactFirst, givesText, recordToLoad } from "../tools/record-access/record-access-logic.js";
import { checkCriteria } from "../shared/criteria.js";
import { terrBare, parseSharingRules, openRecalcs, recalcSentence, recalcWhen, recalcsForRoute } from "../tools/record-access/record-access-sharing.js";
import { parseCriteria, checkRule, neededFields } from "../tools/record-access/record-access-rules.js";
import { readRecordContext, readRecordAccess, readMemberRoles, readUserById, withRetry, withLimit, createReadCache, clearRecordFacts, MAX_IN_FLIGHT } from "../tools/record-access/record-access-read.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);


// The sharing-rule read (a SOAP POST to /services/Soap/m/) is kept apart from the REST log in these fakes: the fake org answers
// with `meta.xml` (default: a permission fault, so routes keep the plain wording) and records each call in `meta.calls`.
const SOAP_FAULT = '<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><soapenv:Fault><faultcode>sf:INSUFFICIENT_ACCESS</faultcode><faultstring>INSUFFICIENT_ACCESS: no access</faultstring></soapenv:Fault></soapenv:Body></soapenv:Envelope>';
const soapAnswer = (meta, url, opts) => {
  meta.calls.push({ url, method: opts?.method, body: opts?.body, headers: opts?.headers });
  const xml = typeof meta.xml === "function" ? meta.xml(opts?.body || "") : meta.xml;
  return { ok: !/<Fault>|:Fault>/.test(xml), status: /Fault>/.test(xml) ? 500 : 200, text: async () => xml };
};
const newMeta = (xml = SOAP_FAULT) => ({ calls: [], xml });

// ---------- synthetic facts ----------

const ID = {
  rec: "001000000000001AAA",
  alice: "005000000000001AAA", bob: "005000000000002AAA", maria: "005000000000003AAA", carl: "005000000000004AAA",
  top: "00E000000000001AAA", mid: "00E000000000002AAA", low: "00E000000000003AAA", other: "00E000000000004AAA",
  gEmea: "00G000000000001AAA", gUk: "00G000000000002AAA", gRole: "00G000000000003AAA", gQueue: "00G000000000004AAA",
  gTerr: "00G000000000005AAA", gTerrSub: "00G000000000006AAA", gOrg: "00G000000000007AAA", gBosses: "00G000000000008AAA",
  t1: "0MI000000000001AAA", t2: "0MI000000000002AAA",
};

const SF_NONE = { read: false, edit: false, delete: false, transfer: false, all: false, max: "None" };
const SF_VIEW = { read: true, edit: false, delete: false, transfer: false, all: false, max: "Read" };
const SF_EDIT = { read: true, edit: true, delete: false, transfer: false, all: false, max: "Edit" };
const SF_ALL = { read: true, edit: true, delete: true, transfer: true, all: true, max: "All" };

const PROFILE = (over = {}) => ({ kind: "profile", name: "Standard User", read: true, create: true, edit: true, delete: false, viewAll: false, modifyAll: false, viewAllData: false, modifyAllData: false, ...over });

const user = (id, name, over = {}) => ({
  id, name, username: `${name.split(" ")[0].toLowerCase()}${id.slice(12, 15)}@example.invalid`, isActive: true, userType: "Standard", profile: "Standard User",
  roleId: null, roleName: "", sf: SF_NONE, parentSf: null, object: { sets: [PROFILE()] }, memberOf: [], territoryIds: [], teamRole: null, childCounts: null, ...over,
});

const grp = (id, type, name, relatedId = null, includeBosses = false) => ({ id, type, name, relatedId, includeBosses });

/** top > mid > low, and `other` under top. */
function facts(over = {}) {
  const base = {
    schema: "sf-record-access/1",
    record: { id: ID.rec, object: "Account", name: "Contoso (sample)", ownerId: ID.maria, ownerKind: "user", ownerName: "Maria Keller", ownerRoleId: ID.low, parentId: null, parentObjectLabel: "", parentName: "" },
    owd: { internal: "Private", external: "Private" },
    object: { api: "Account", label: "Account", plural: "Accounts", custom: false, grantByHierarchy: null },
    roles: [
      { id: ID.top, parentId: null, name: "Sales Director" },
      { id: ID.mid, parentId: ID.top, name: "UK Manager" },
      { id: ID.low, parentId: ID.mid, name: "UK Rep" },
      { id: ID.other, parentId: ID.top, name: "France Rep" },
    ],
    territories: { on: false, items: [], record: [] },
    shares: { available: true, truncated: false, rows: [{ who: ID.maria, level: "All", cause: "Owner" }] },
    groups: [], shareUsers: [], users: [], notes: [], warnings: [],
  };
  return { ...base, ...over };
}

const only = (res, i = 0) => res.users[i];
const kinds = (u) => u.routes.map((r) => r.key);

export async function run(test) {
  // ---------- record Id from an address ----------

  await test("record access: Id from Lightning addresses", () => {
    const base = "https://acme.lightning.force.com";
    assert.equal(recordIdFromUrl(`${base}/lightning/r/Account/001000000000001AAA/view`), "001000000000001AAA");
    assert.equal(recordIdFromUrl(`${base}/lightning/r/Account/001000000000001AAA/edit`), "001000000000001AAA");
    assert.equal(recordIdFromUrl(`${base}/lightning/r/Account/001000000000001AAA/related/Contacts/view?ws=%2Flightning`), "001000000000001AAA");
    assert.equal(recordIdFromUrl(`${base}/lightning/r/001000000000001/view`), "001000000000001");
    assert.equal(recordIdFromUrl(`${base}/lightning/r/My_Thing__c/a0B000000000001AAA/view`), "a0B000000000001AAA");
    assert.equal(recordIdFromUrl(`${base}/lightning/r/ProductConsumed/a0B000000000001AAA/view`), "a0B000000000001AAA");
  });

  await test("record access: Id from Classic and console addresses", () => {
    assert.equal(recordIdFromUrl("https://acme.my.salesforce.com/001000000000001AAA"), "001000000000001AAA");
    assert.equal(recordIdFromUrl("https://acme.my.salesforce.com/001000000000001?retURL=%2Fhome"), "001000000000001");
    assert.equal(recordIdFromUrl("https://acme.my.salesforce.com/001000000000001AAA/e"), "001000000000001AAA");
    assert.equal(recordIdFromUrl("https://na1.salesforce.com/console#%2F001000000000001AAA"), "001000000000001AAA");
    assert.equal(recordIdFromUrl("https://acme.lightning.force.com/one/one.app#/sObject/001000000000001AAA/view"), "001000000000001AAA");
    assert.equal(recordIdFromUrl("  001000000000001AAA "), "001000000000001AAA"); // a pasted Id
  });

  await test("record access: Setup, list and other pages give no Id", () => {
    const base = "https://acme.lightning.force.com";
    for (const u of [
      `${base}/lightning/setup/ObjectManager/Account/Details/view`,
      `${base}/lightning/setup/PermSetGroups/page?address=%2F0PG000000000001AAA`,
      `${base}/lightning/o/Account/list?filterName=Recent`,
      `${base}/lightning/page/home`,
      `${base}/lightning/r/Account/view`,
      "https://acme.my.salesforce.com/setup/forcecomHomepage.apexp",
      "https://acme.my.salesforce.com/001/o",
      "https://acme.my.salesforce.com/home/home.jsp",
      "chrome://extensions", "", null, undefined, "not a url",
    ]) assert.equal(recordIdFromUrl(u), null, String(u));
  });

  await test("record access: bad Ids are refused", () => {
    for (const bad of ["001000000000001A", "00100000000000", "001-00000000001AAA", "ProductConsumed", "001000000000001AAAA", "0010000000000 1AAA"]) {
      assert.equal(looksLikeId(bad), false, bad);
      assert.equal(recordIdFromUrl(bad), null, bad);
    }
    assert.equal(recordIdFromUrl("https://acme.lightning.force.com/lightning/r/Account/00100000000000/view"), null);
  });

  await test("record access: 15 to 18 character Ids", () => {
    assert.equal(to18("001000000000001"), "001000000000001AAA");
    assert.equal(to18("001D000000IqhSL"), "001D000000IqhSLIAZ");
    assert.equal(to18("001000000000001AAA"), "001000000000001AAA");
  });

  // ---------- each route ----------

  await test("record access: the owner has a route with full access", () => {
    const f = facts({ users: [user(ID.maria, "Maria Keller", { sf: SF_ALL })] });
    const u = only(explain(f));
    assert.deepEqual(kinds(u), ["owner"]);
    assert.equal(u.routes[0].access, "full");
    assert.match(u.routes[0].steps[0], /Maria Keller owns this record/);
    assert.equal(u.mismatch, null);
    assert.match(explain(f).verdict, /Maria Keller has full access to this record\./);
  });

  await test("record access: a queue owner, directly and through a group inside the queue", () => {
    const rec = { ...facts().record, ownerId: ID.gQueue, ownerKind: "queue", ownerName: "Support Queue", ownerRoleId: null };
    const groups = [grp(ID.gQueue, "Queue", "Support Queue"), grp(ID.gEmea, "Regular", "Support Team")];
    const direct = facts({ record: rec, groups, users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, memberOf: [{ groupId: ID.gQueue, memberId: ID.alice }] })] });
    let u = only(explain(direct));
    assert.deepEqual(kinds(u), ["ownerQueue"]);
    assert.match(u.routes[0].steps.join(" | "), /owned by queue 'Support Queue' \| .*is a direct member of queue 'Support Queue'/);
    const nested = facts({ record: rec, groups, users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, memberOf: [{ groupId: ID.gEmea, memberId: ID.alice }, { groupId: ID.gQueue, memberId: ID.gEmea }] })] });
    u = only(explain(nested));
    assert.deepEqual(kinds(u), ["ownerQueue"]);
    assert.match(u.routes[0].steps.join(" | "), /Queue 'Support Queue' includes public group 'Support Team'/);
    const outside = facts({ record: rec, groups, users: [user(ID.bob, "Bob Jones", { sf: SF_NONE })] });
    assert.deepEqual(kinds(only(explain(outside))), []);
  });

  await test("record access: a role above the owner's role (and not when it is not above, or the hierarchy is off)", () => {
    const mk = (roleId, extra = {}) => facts({ ...extra, users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, roleId, roleName: roleId === ID.mid ? "UK Manager" : "x" })] });
    let u = only(explain(mk(ID.mid)));
    assert.deepEqual(kinds(u), ["ownerRole"]);
    assert.match(u.routes[0].steps.at(-1), /role 'UK Manager' is above 'UK Rep' in the role hierarchy/);
    assert.deepEqual(kinds(only(explain(mk(ID.other)))), []); // another branch
    assert.deepEqual(kinds(only(explain(mk(ID.low)))), []); // same level is not above
    const off = mk(ID.mid, { object: { api: "Thing__c", label: "Thing", plural: "Things", custom: true, grantByHierarchy: false } });
    assert.deepEqual(kinds(only(explain(off))), []);
  });

  await test("record access: a manual share to the user, and to someone below them in the hierarchy", () => {
    const rows = [{ who: ID.alice, level: "Edit", cause: "Manual" }, { who: ID.carl, level: "Read", cause: "Manual" }];
    const f = facts({
      shares: { available: true, rows },
      shareUsers: [{ id: ID.carl, name: "Carl Brown", roleId: ID.low }],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT }),
        user(ID.bob, "Bob Jones", { sf: SF_VIEW, roleId: ID.mid, roleName: "UK Manager" }),
      ],
    });
    const res = explain(f);
    const alice = res.users[0];
    assert.equal(alice.routes[0].steps[0], "Shared manually with Alice Smith");
    assert.equal(alice.routes[0].access, "edit");
    const bob = res.users[1];
    assert.ok(bob.routes.some((r) => r.key.startsWith("shareBoss") && /Carl Brown/.test(r.steps[0]) && /is above 'UK Rep'/.test(r.steps[2])), JSON.stringify(bob.routes.map((r) => r.steps)));
  });

  await test("record access: a sharing rule to a nested public group, even when the groups include each other", () => {
    const f = facts({
      shares: { available: true, rows: [{ who: ID.gEmea, level: "Read", cause: "Rule" }] },
      groups: [grp(ID.gEmea, "Regular", "EMEA Sales"), grp(ID.gUk, "Regular", "UK Sales"), grp(ID.gRole, "RoleAndSubordinates", "", ID.mid)],
      users: [user(ID.alice, "Alice Smith", {
        sf: SF_VIEW, roleId: ID.low, roleName: "UK Rep",
        memberOf: [
          { groupId: ID.gUk, memberId: ID.gRole }, { groupId: ID.gEmea, memberId: ID.gUk },
          { groupId: ID.gUk, memberId: ID.gEmea }, // loop
        ],
      })],
    });
    const u = only(explain(f));
    assert.deepEqual(kinds(u), [`share:${k15(ID.gEmea)}:Rule`]);
    assert.deepEqual(u.routes[0].steps, [
      "Shared by a sharing rule with public group 'EMEA Sales'",
      "Public group 'EMEA Sales' includes public group 'UK Sales'",
      "Public group 'UK Sales' includes role 'UK Manager' and the roles below it",
      "Alice Smith's role 'UK Rep' is below 'UK Manager'",
    ]);
    assert.equal(u.routes[0].access, "view");
    assert.equal(u.mismatch, null);
  });

  await test("record access: a group the user is directly in, and a loop that never reaches the user", () => {
    const f = facts({
      shares: { available: true, rows: [{ who: ID.gEmea, level: "Edit", cause: "Manual" }] },
      groups: [grp(ID.gEmea, "Regular", "A"), grp(ID.gUk, "Regular", "B")],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, memberOf: [{ groupId: ID.gEmea, memberId: ID.alice }] }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE, memberOf: [{ groupId: ID.gUk, memberId: ID.gEmea }, { groupId: ID.gEmea, memberId: ID.gUk }] }),
      ],
    });
    const res = explain(f);
    assert.match(res.users[0].routes[0].steps.at(-1), /Alice Smith is a direct member of public group 'A'/);
    assert.deepEqual(kinds(res.users[1]), []);
  });

  await test("record access: role, role-and-subordinates and role-above groups", () => {
    const groups = [grp(ID.gRole, "Role", "", ID.low), grp(ID.gUk, "RoleAndSubordinates", "", ID.mid), grp(ID.gEmea, "RoleAndSubordinatesInternal", "", ID.low)];
    const rows = [
      { who: ID.gRole, level: "Read", cause: "Rule" }, { who: ID.gUk, level: "Edit", cause: "Rule" }, { who: ID.gEmea, level: "Read", cause: "Manual" },
    ];
    const f = facts({
      shares: { available: true, rows }, groups,
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, roleId: ID.low, roleName: "UK Rep" }), // in all of them
        user(ID.bob, "Bob Jones", { sf: SF_VIEW, roleId: ID.top, roleName: "Sales Director" }), // above all of them
        user(ID.carl, "Carl Brown", { sf: SF_NONE, roleId: ID.other, roleName: "France Rep" }),
      ],
    });
    const res = explain(f, [ID.alice, ID.bob]);
    const a = res.users[0];
    assert.ok(a.routes.some((r) => r.steps.join("|").includes("Shared by a sharing rule with role 'UK Rep'") && /Alice Smith's role is 'UK Rep'/.test(r.steps.at(-1))));
    assert.ok(a.routes.some((r) => r.steps[0] === "Shared by a sharing rule with role 'UK Manager' and the roles below it" && /is below 'UK Manager'/.test(r.steps.at(-1))));
    const b = res.users[1];
    assert.ok(b.routes.length >= 3 && b.routes.every((r) => r.kind === "hierarchy" || r.key.startsWith("shareBoss")), JSON.stringify(b.routes.map((r) => r.key)));
    assert.match(b.routes[0].steps.at(-1), /is above/);
    assert.deepEqual(kinds(explain(f, [ID.carl]).users[0]), []);
  });

  await test("record access: territory and territory-and-subordinates groups, and the record's own territories", () => {
    const territories = {
      on: true,
      items: [{ id: ID.t1, parentId: null, name: "EMEA" }, { id: ID.t2, parentId: ID.t1, name: "UK" }],
      record: [{ id: ID.t2, cause: "Territory2AssignmentRule" }],
    };
    const groups = [grp(ID.gTerr, "Territory", "", ID.t2), grp(ID.gTerrSub, "TerritoryAndSubordinates", "", ID.t1)];
    const f = facts({
      territories, groups,
      shares: { available: true, rows: [{ who: ID.gTerr, level: "Read", cause: "TerritoryRule" }, { who: ID.gTerrSub, level: "Read", cause: "Territory2AssociationManual" }] },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_VIEW, territoryIds: [ID.t2] }),
        user(ID.bob, "Bob Jones", { sf: SF_VIEW, territoryIds: [ID.t1] }), // assigned above the record's territory
        user(ID.carl, "Carl Brown", { sf: SF_NONE }),
      ],
    });
    const res = explain(f, [ID.alice, ID.bob]);
    const a = res.users[0];
    assert.ok(a.routes.some((r) => r.steps[0] === "Shared through territory assignment with territory 'UK'" && r.steps.at(-1) === "Alice Smith is assigned to territory 'UK'"));
    assert.ok(a.routes.some((r) => r.steps[0].endsWith("territory 'EMEA' and the territories below it") && /territory 'UK', which is below 'EMEA'/.test(r.steps.at(-1))));
    // Bob's territory is above the record's, so only the standalone territory route and the subordinates group apply
    const b = res.users[1];
    assert.ok(b.routes.some((r) => r.key.startsWith("share:") && /territories below it/.test(r.steps[0])));
    assert.ok(a.routes.every((r) => !r.key.startsWith("territory:")), "a share row already proves it");
    // no territory share row at all: the record's territory and the user's assignment give a route
    const noRows = facts({ territories, shares: { available: true, rows: [] }, users: [user(ID.bob, "Bob Jones", { sf: SF_VIEW, territoryIds: [ID.t1] })] });
    const r = only(explain(noRows)).routes[0];
    assert.equal(r.key, `territory:${k15(ID.t2)}`);
    assert.deepEqual(r.steps, ["The record is in territory 'UK' (by an assignment rule)", "Bob Jones is assigned to territory 'EMEA', which is above 'UK'"]);
    assert.deepEqual(kinds(explain(f, [ID.carl]).users[0]), []);
  });

  await test("record access: a team share names the team role; implicit child access counts the records", () => {
    const f = facts({
      shares: { available: true, rows: [{ who: ID.alice, level: "Edit", cause: "Team" }, { who: ID.bob, level: "Read", cause: "ImplicitParent" }] },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, teamRole: "Sales Rep" }),
        user(ID.bob, "Bob Jones", { sf: SF_VIEW, childCounts: { Opportunity: 2, Case: 0, Contact: 1 } }),
      ],
    });
    const res = explain(f);
    assert.equal(res.users[0].routes[0].steps[0], "Alice Smith is on the account team as 'Sales Rep'");
    assert.equal(res.users[1].routes[0].steps[0], "Bob Jones owns 2 opportunities, 1 contact on this account, so Salesforce gives Bob Jones implicit access to it");
    // no share row but child records: a route of its own
    const g = facts({ shares: { available: true, rows: [] }, users: [user(ID.bob, "Bob Jones", { sf: SF_VIEW, childCounts: { Opportunity: 1, Case: 0, Contact: 0 } })] });
    assert.deepEqual(kinds(only(explain(g))), ["implicitChild"]);
  });

  await test("record access: causes in plain words, Apex reasons and unknown codes", () => {
    assert.match(causeInfo("Rule", "Account").phrase, /sharing rule/);
    assert.match(causeInfo("Manual", "Account").phrase, /manually/);
    assert.match(causeInfo("Team", "Opportunity").phrase, /opportunity team/);
    assert.match(causeInfo("Team", "Case").phrase, /case team/);
    assert.equal(causeInfo("Territory2AssociationManual", "Account").kind, "territory");
    assert.equal(causeInfo("ImplicitParent", "Contact").kind, "implicit");
    // direction: Parent = access comes up from a child record; Child = access comes down from the parent account
    assert.match(causeInfo("ImplicitParent", "Account").why, /access to a child record of this record/);
    assert.match(causeInfo("ImplicitChild", "Contact").why, /access to its parent account/);
    assert.equal(causeInfo("Partner_Access__c", "Thing__c").phrase, "Shared by the Apex sharing reason 'Partner Access'");
    assert.equal(causeInfo("Weird", "Account").phrase, "Shared (reason code 'Weird')");
  });

  await test("record access: public org-wide default, internal and external", () => {
    const f = facts({
      owd: { internal: "Read", external: "Private" },
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW }), user(ID.bob, "Bob Jones", { sf: SF_NONE, userType: "PowerPartner" })],
    });
    const res = explain(f);
    assert.deepEqual(kinds(res.users[0]), ["owd"]);
    assert.equal(res.users[0].routes[0].access, "view");
    assert.match(res.users[0].routes[0].steps[0], /Accounts are Public Read Only/);
    assert.deepEqual(kinds(res.users[1]), []);
    assert.match(owdText("Private", "Accounts"), /^Accounts are Private: only the owner, people above them/);
    assert.match(owdText("ReadWrite", "Accounts"), /Public Read\/Write/);
    const rw = explain(facts({ owd: { internal: "ReadWrite", external: "Private" }, users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT })] }));
    assert.equal(rw.users[0].routes[0].access, "edit");
  });

  await test("record access: controlled by parent names the parent and uses the user's access on it", () => {
    const f = facts({
      owd: { internal: "ControlledByParent", external: "ControlledByParent" },
      object: { api: "Contact", label: "Contact", plural: "Contacts", custom: false },
      record: { ...facts().record, ownerId: null, ownerKind: null, ownerName: "", parentId: ID.rec, parentObjectLabel: "Account", parentName: "Contoso (sample)" },
      users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, parentSf: SF_EDIT }), user(ID.bob, "Bob Jones", { sf: SF_NONE, parentSf: SF_NONE })],
    });
    const res = explain(f);
    assert.equal(res.record.parentId, ID.rec);
    assert.equal(res.record.parentName, "Contoso (sample)");
    assert.deepEqual(kinds(res.users[0]), ["parent"]);
    assert.equal(res.users[0].routes[0].access, "edit");
    assert.match(res.users[0].routes[0].steps.join(" "), /Contacts depend on the record they belong to: Account 'Contoso \(sample\)'/);
    assert.match(res.users[1].parentLine, /Bob Jones can't see it/);
    assert.deepEqual(kinds(res.users[1]), []);
    assert.match(res.record.owdText, /get their access from the record they belong to/);
    assert.doesNotMatch(res.record.owdText, /whoever can see the parent can see them/);
  });

  await test("record access: the difference never says a user lacks a territory route they have (second user assigned to the record's territory)", () => {
    const territories = {
      on: true,
      items: [{ id: ID.t1, parentId: null, name: "Traffic" }, { id: ID.t2, parentId: ID.t1, name: "69 - Rep" }],
      record: [{ id: ID.t2, cause: "Territory2AssignmentRule" }],
    };
    const f = facts({
      territories, groups: [grp(ID.gTerr, "Territory", "", ID.t2)],
      shares: { available: true, rows: [{ who: ID.gTerr, level: "Edit", cause: "Territory" }] },
      users: [
        user(ID.alice, "Scott Above", { sf: SF_ALL, territoryIds: [ID.t1] }), // above the record's territory: no territory share group reaches him
        user(ID.bob, "April Own", { sf: SF_VIEW, territoryIds: [ID.t2], object: { sets: [PROFILE({ edit: false })] } }),
      ],
    });
    const res = explain(f, [ID.alice, ID.bob]);
    const [a, b] = res.users;
    assert.ok(a.routes.some((r) => r.key.startsWith("shareTerrAbove:")), "the user above gets a route through the territory share row");
    assert.ok(a.routes.every((r) => !r.key.startsWith("territory:")), "the share-row route already covers the territory, so it is not listed twice");
    assert.ok(b.routes.some((r) => r.key.startsWith("share:")), "the assigned user gets the share-row route");
    assert.doesNotMatch(toPlainText(res), /April Own is not assigned to territory/);
    const terrItem = res.difference.items.find((i) => /territory/.test(i.route));
    assert.match(terrItem.missing[0], /April Own has this route too, but April Own's object permissions limit it to view access/);
    // the other user's route is the one capped by object permissions, and the note says so
    assert.match(res.difference.levelNote, /April Own has a route that would give edit access, but April Own's object permissions on Accounts hold April Own to view access/);
  });

  await test("record access: object permissions cap sharing like Salesforce (Read / Edit / Delete, Modify All)", () => {
    const run = (setOver, sf) => only(explain(facts({ users: [user(ID.maria, "Maria Keller", { sf, object: { sets: [PROFILE(setOver)] } })] })));
    // Read + Edit + Delete and full sharing: not limited
    const full = run({ delete: true }, SF_ALL);
    assert.equal(full.cap, "full");
    assert.equal(full.routes[0].limited, false);
    assert.equal(full.limitText, null);
    assert.equal(full.mismatch, null);
    // Delete from a second permission set counts too
    const f2 = facts({ users: [user(ID.maria, "Maria Keller", { sf: SF_ALL, object: { sets: [PROFILE(), PROFILE({ kind: "permissionSet", name: "Deleter", read: false, edit: false, delete: true })] } })] });
    assert.equal(only(explain(f2)).routes[0].limited, false);
    // No Delete: limited to edit
    const noDel = run({ delete: false }, SF_EDIT);
    assert.equal(noDel.cap, "edit");
    assert.equal(noDel.routes[0].limited, true);
    assert.equal(noDel.routes[0].effective, "edit");
    // Read only: limited to view
    const ro = run({ edit: false, delete: false }, SF_VIEW);
    assert.equal(ro.cap, "view");
    assert.equal(ro.routes[0].effective, "view");
    // Modify All needs no Delete flag
    assert.equal(run({ edit: false, modifyAll: true }, SF_ALL).cap, "full");
    // Sharing is full (HasAllAccess) but Read only on the object: the wording names what is held back
    const res = explain(facts({ users: [user(ID.maria, "Maria Keller", { sf: { read: true, edit: false, delete: false, transfer: false, all: true }, object: { sets: [PROFILE({ edit: false })] } })] }));
    assert.match(res.users[0].limitText, /only allow viewing/);
  });

  await test("record access: full access needs delete too (all + edit, no delete is edit)", () => {
    const sfAllEditNoDelete = { read: true, edit: true, delete: false, transfer: false, all: true, max: "All" };
    const run = (setOver, sf) => explain(facts({ users: [user(ID.maria, "Maria Keller", { sf, object: { sets: [PROFILE(setOver)] } })] }));
    // all + edit + no delete: "can edit", sharing still full, and the limit line says why
    const res = run({ delete: false }, sfAllEditNoDelete);
    const u = only(res);
    assert.equal(u.sfLevel, "edit");
    assert.equal(u.sfShare, "full");
    assert.match(u.sfText, /can edit/);
    assert.match(res.verdict, /can edit this record/);
    assert.doesNotMatch(res.verdict, /full access to this record\.\s*$/);
    assert.match(u.limitText, /Sharing gives Maria Keller full access to this record, but Maria Keller's object permissions on .* only allow editing, not deleting, so Maria Keller can only edit it/);
    // the route capped to edit matches Salesforce's answer of edit: no mismatch
    assert.equal(u.routes[0].effective, "edit");
    assert.equal(u.mismatch, null);
    // all + edit + delete: full, no limit line
    const full = only(run({ delete: true }, SF_ALL));
    assert.equal(full.sfLevel, "full");
    assert.equal(full.limitText, null);
    // read only: view
    assert.equal(sfLevel({ read: true, edit: false, delete: false, transfer: false, all: false }), "view");
    assert.equal(sfLevel(sfAllEditNoDelete), "edit");
  });

  await test("record access: a route that goes through the other user is not listed as missing for that user", () => {
    // Bob has a manual share; Alice is above Bob in the role hierarchy and so reaches the record through that share.
    const f = facts({
      shares: { available: true, rows: [{ who: ID.bob, level: "Edit", cause: "Manual" }] },
      shareUsers: [{ id: ID.bob, name: "Bob Jones", roleId: ID.low }],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_ALL, roleId: ID.mid, roleName: "UK Manager", object: { sets: [PROFILE({ delete: true })] } }),
        user(ID.bob, "Bob Jones", { sf: SF_EDIT, roleId: ID.low, roleName: "UK Rep" }),
      ],
    });
    const res = explain(f, [ID.alice, ID.bob]);
    assert.ok(res.users[0].routes.some((r) => r.key.startsWith("shareBoss:")), "Alice has the role-above route");
    assert.ok(res.users[1].routes.some((r) => r.key.startsWith("share:")), "Bob has the direct share");
    const text = toPlainText(res);
    assert.doesNotMatch(text, /does not reach the record through Bob Jones/);
    assert.ok(res.difference.items.every((i) => !/who is below/.test(i.route)));
    assert.match(res.difference.via.join(" "), /Alice Smith also reaches this record because Alice Smith is above Bob Jones/);
    assert.match(text, /Alice Smith is above Bob Jones/);
    // the owner's role route is held by the owner themself
    const g = facts({ users: [
      user(ID.alice, "Alice Smith", { sf: SF_ALL, roleId: ID.mid, roleName: "UK Manager" }),
      user(ID.maria, "Maria Keller", { sf: SF_EDIT, roleId: ID.low, roleName: "UK Rep" }),
    ] });
    assert.doesNotMatch(toPlainText(explain(g, [ID.alice, ID.maria])), /Maria Keller's role .* is not above/);
    assert.doesNotMatch(toPlainText(explain(g, [ID.maria, ID.alice])), /Maria Keller is not the owner/);
    // a group the other user is in, reached by Alice as a manager of its members, is not a gap either
    const h = facts({
      groups: [grp(ID.gBosses, "Regular", "Field Teams", null, true)],
      shares: { available: true, rows: [{ who: ID.gBosses, level: "Edit", cause: "Manual" }] },
      memberRoles: { [ID.gBosses]: { roles: [{ roleId: ID.low, example: "Zed Low", count: 1 }], users: 1, capped: false } },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_ALL, roleId: ID.mid, roleName: "UK Manager" }),
        user(ID.bob, "Bob Jones", { sf: SF_EDIT, roleId: ID.other, roleName: "France Rep", memberOf: [{ groupId: ID.gBosses, memberId: ID.bob }] }),
      ],
    });
    assert.doesNotMatch(toPlainText(explain(h, [ID.alice, ID.bob])), /Bob Jones is not in public group 'Field Teams'/);
  });

  await test("record access: implicit shares are written plainly", () => {
    const f = facts({
      shares: { available: true, rows: [{ who: ID.bob, level: "Read", cause: "ImplicitParent" }, { who: ID.alice, level: "Read", cause: "ImplicitChild" }] },
      users: [user(ID.bob, "Dana Fields", { sf: SF_VIEW }), user(ID.alice, "Alice Smith", { sf: SF_VIEW })],
    });
    const res = explain(f);
    assert.equal(res.users[0].routes[0].steps[0], "Shared implicitly with Dana Fields, because of access to a child record of this record (such as a case, contact or opportunity)");
    assert.equal(res.users[1].routes[0].steps[0], "Shared implicitly with Alice Smith, through access to its parent account");
    assert.doesNotMatch(toPlainText(res), /the user has access/);
    const g = facts({
      shares: { available: true, rows: [{ who: ID.bob, level: "Read", cause: "ImplicitParent" }] },
      users: [user(ID.bob, "Dana Fields", { sf: SF_VIEW, childCounts: { Contact: 1 } })],
    });
    assert.equal(only(explain(g)).routes[0].steps[0], "Dana Fields owns 1 contact on this account, so Salesforce gives Dana Fields implicit access to it");
  });

  await test("record access: territories with the same name are told apart by where they sit", () => {
    const T3 = "0MI000000000003AAA", T4 = "0MI000000000004AAA";
    const territories = {
      on: true,
      items: [{ id: ID.t1, parentId: null, name: "EMEA Region" }, { id: ID.t2, parentId: ID.t1, name: "EM" }, { id: T3, parentId: null, name: "APAC Region" }, { id: T4, parentId: T3, name: "EM" }],
      record: [{ id: ID.t2, cause: "Territory2AssignmentRule" }, { id: T4, cause: "Territory2AssignmentRule" }],
    };
    const f = facts({ territories, users: [user(ID.bob, "Bob Jones", { sf: SF_VIEW, territoryIds: [ID.t2, T4] })] });
    const steps = only(explain(f)).routes.map((r) => r.steps[0]).sort();
    assert.deepEqual(steps, ["The record is in territory 'EM (under APAC Region)' (by an assignment rule)", "The record is in territory 'EM (under EMEA Region)' (by an assignment rule)"]);
    // same name under same-named parents: the whole path
    const g = facts({
      territories: { on: true, items: [
        { id: ID.t1, parentId: null, name: "North" }, { id: T3, parentId: null, name: "North" },
        { id: ID.t2, parentId: ID.t1, name: "EM" }, { id: T4, parentId: T3, name: "EM" },
      ], record: [{ id: ID.t2, cause: "" }, { id: T4, cause: "" }] },
      users: [user(ID.bob, "Bob Jones", { sf: SF_VIEW, territoryIds: [ID.t2, T4] })],
    });
    const names = only(explain(g)).routes.map((r) => r.steps[0]);
    assert.equal(names.length, 2);
    assert.notEqual(names[0], names[1]);
    // a unique name stays plain
    const h = facts({ territories: { on: true, items: [{ id: ID.t1, parentId: null, name: "Traffic" }], record: [{ id: ID.t1, cause: "" }] }, users: [user(ID.bob, "Bob Jones", { sf: SF_VIEW, territoryIds: [ID.t1] })] });
    assert.match(only(explain(h)).routes[0].steps[0], /territory 'Traffic'$/);
  });

  await test("record access: a team route that only restates the owner is shown once", () => {
    const f = facts({
      record: { ...facts().record, ownerId: ID.alice, ownerName: "Alice Smith" },
      shares: { available: true, rows: [{ who: ID.alice, level: "Edit", cause: "Team" }, { who: ID.bob, level: "Edit", cause: "Team" }] },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_ALL, teamRole: "Sales Rep", object: { sets: [PROFILE({ delete: true })] } }),
        user(ID.bob, "Bob Jones", { sf: SF_EDIT, teamRole: "Sales Rep" }),
      ],
    });
    const res = explain(f, [ID.alice, ID.bob]);
    assert.deepEqual(kinds(res.users[0]), ["owner"]);
    assert.equal(res.users[1].routes.length, 1, "a real team route stays");
  });

  await test("record access: every 'X is not ...' line is checked against X's own facts", () => {
    // Both have a manual share row: neither lacks "shared directly"
    const both = facts({
      shares: { available: true, rows: [{ who: ID.alice, level: "Edit", cause: "Manual" }, { who: ID.bob, level: "Read", cause: "Manual" }] },
      users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT }), user(ID.bob, "Bob Jones", { sf: SF_VIEW })],
    });
    const r1 = explain(both, [ID.alice, ID.bob]);
    assert.doesNotMatch(toPlainText(r1), /not shared directly with Bob Jones/);
    assert.match(r1.difference.items[0].missing[0], /Bob Jones has this route too, but it gives only view access/);
    // Alice is a member of the owner queue, Bob is above a member: Bob does not lack the queue route
    const q = facts({
      record: { ...facts().record, ownerKind: "queue", ownerId: ID.gQueue, ownerName: "Support Queue" },
      groups: [grp(ID.gQueue, "Queue", "Support Queue")],
      memberRoles: { [ID.gQueue]: { roles: [{ roleId: ID.low, example: "Maria Keller", count: 1 }], users: 1, capped: false } },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, memberOf: [{ groupId: ID.gQueue, memberId: ID.alice }] }),
        user(ID.bob, "Bob Jones", { sf: SF_VIEW, roleId: ID.top, roleName: "Sales Director" }),
      ],
    });
    assert.doesNotMatch(toPlainText(explain(q, [ID.alice, ID.bob])), /Bob Jones is not a member of queue/);
    // A statement that is true is still printed
    const lacks = explain(facts({
      shares: { available: true, rows: [{ who: ID.alice, level: "Edit", cause: "Manual" }] },
      users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT }), user(ID.bob, "Bob Jones", { sf: SF_NONE })],
    }), [ID.alice, ID.bob]);
    assert.match(lacks.difference.items[0].missing[0], /not shared directly with Bob Jones/);
  });

  await test("record access: a task whose parent is readable but is not visible states no parent route as fact", () => {
    const task = (users, over = {}) => facts({
      owd: { internal: "ControlledByParent", external: "ControlledByParent" },
      object: { api: "Task", label: "Task", plural: "Tasks", custom: false, permissionsApply: false },
      record: { ...facts().record, object: "Task", name: "Call", ownerId: null, ownerKind: null, ownerName: "", parentId: ID.rec, parentObjectLabel: "Account", parentName: "Contoso (sample)", whoId: ID.carl, whoObjectLabel: "Contact", whoName: "Pat Doe", ...over },
      users,
    });
    const none = explain(task([user(ID.alice, "Alice Smith", { sf: SF_NONE, parentSf: SF_ALL, whoSf: SF_NONE })]));
    const u = none.users[0];
    assert.deepEqual(u.routes, [], "no 'gives view access' route when Salesforce says no");
    assert.equal(u.mismatch, null);
    assert.match(u.parentLine, /On the parent Account 'Contoso \(sample\)', Salesforce says Alice Smith has full access to it\./);
    assert.match(u.parentLine, /That is not enough: Alice Smith also can't see the Contact 'Pat Doe' that this task is about\. That is the likely reason/);
    assert.doesNotMatch(none.record.owdText, /whoever can see the parent can see them/);
    // person not checked: say so, do not guess
    const unknown = explain(task([user(ID.alice, "Alice Smith", { sf: SF_NONE, parentSf: SF_VIEW })])).users[0];
    assert.match(unknown.parentLine, /we could not check whether Alice Smith can see that/);
    // no linked person at all: still no route, and no claimed reason
    const plain = explain(task([user(ID.alice, "Alice Smith", { sf: SF_NONE, parentSf: SF_VIEW })], { whoId: null })).users[0];
    assert.deepEqual(plain.routes, []);
    assert.match(plain.parentLine, /We could not tell what/);
    // when Salesforce says the user can see it, the parent route still explains it
    const yes = explain(task([user(ID.alice, "Alice Smith", { sf: SF_VIEW, parentSf: SF_VIEW, whoSf: SF_VIEW })])).users[0];
    assert.deepEqual(kinds(yes), ["parent"]);
  });

  await test("record access: two users with the same access read plainly", () => {
    const f = (lvl) => explain(facts({ owd: { internal: "Read", external: "Read" }, users: [user(ID.alice, "Alice Smith", { sf: lvl }), user(ID.bob, "Bob Jones", { sf: lvl })] })).difference.text;
    assert.equal(f(SF_ALL), "Both users have full access to this record.");
    assert.equal(f(SF_EDIT), "Both users can edit this record.");
    assert.equal(f(SF_VIEW), "Both users can view this record.");
    assert.equal(f(SF_NONE), "Neither user can see this record.");
  });

  await test("record access: View All, Modify All, View All Data name the profile, permission set or group", () => {
    const f = facts({
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_VIEW, object: { sets: [PROFILE({ name: "Support", viewAll: true }), { ...PROFILE({ kind: "group", name: "Support Lead Group", viewAll: true }) }] } }),
        user(ID.bob, "Bob Jones", { sf: SF_ALL, object: { sets: [PROFILE({ name: "System Administrator", viewAllData: true, modifyAllData: true }), PROFILE({ kind: "permissionSet", name: "Extra", read: false, edit: false })] } }),
      ],
    });
    const res = explain(f);
    const a = res.users[0].routes.find((r) => r.key === "objectAll");
    assert.equal(a.access, "view");
    assert.match(a.steps[0], /'View All' on Accounts is turned on in profile 'Support' and permission set group 'Support Lead Group'/);
    const b = res.users[1].routes.find((r) => r.key === "systemAll");
    assert.equal(b.access, "full");
    assert.match(b.steps[0], /'Modify All Data' is turned on in profile 'System Administrator'/);
  });

  await test("record access: no Read on the object means nothing else counts", () => {
    const f = facts({
      owd: { internal: "Read", external: "Read" },
      shares: { available: true, rows: [{ who: ID.alice, level: "Edit", cause: "Manual" }] },
      users: [user(ID.alice, "Alice Smith", { sf: SF_NONE, object: { sets: [PROFILE({ read: false, create: false, edit: false })] } })],
    });
    const u = only(explain(f));
    assert.equal(u.gate, true);
    assert.deepEqual(u.routes, []);
    assert.match(u.gateText, /Alice Smith has no Read access to Accounts at all \(checked the profile, permission sets and permission set groups\)/);
    assert.equal(u.mismatch, null);
    const text = toPlainText(explain(f));
    assert.match(text, /no Read access to Accounts at all/);
  });

  await test("record access: object permissions cap what a share gives", () => {
    const f = facts({
      shares: { available: true, rows: [{ who: ID.alice, level: "Edit", cause: "Manual" }] },
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, object: { sets: [PROFILE({ edit: false })] } })],
    });
    const u = only(explain(f));
    assert.equal(u.routes[0].access, "edit");
    assert.equal(u.routes[0].effective, "view");
    assert.equal(u.routes[0].limited, true);
    assert.equal(u.mismatch, null);
    assert.match(toPlainText(explain(f)), /gives edit access, limited to view access by object permissions/);
  });

  // ---------- Salesforce's answer wins ----------

  await test("record access: the verdict comes only from Salesforce's answer", () => {
    // Routes say the owner has access, Salesforce says none: the verdict says none.
    const f = facts({ users: [user(ID.maria, "Maria Keller", { sf: SF_NONE })] });
    const res = explain(f);
    assert.equal(res.verdict, "Maria Keller can't see this record.");
    assert.equal(res.users[0].mismatch.kind, "routeButNone");
    assert.match(res.users[0].mismatch.text, /Salesforce's answer is the one that counts/);
    assert.ok(res.users[0].mismatch.causes.some((c) => /restriction rule/.test(c)));
    assert.ok(!res.users[0].mismatch.causes.some((c) => /inactive/.test(c)));
    const inactive = explain(facts({ users: [user(ID.maria, "Maria Keller", { sf: SF_NONE, isActive: false })] }));
    assert.ok(inactive.users[0].mismatch.causes.some((c) => /inactive or frozen/.test(c)));
    assert.match(toPlainText(res), /Does not match Salesforce/);
  });

  await test("record access: Salesforce says access but no route is found", () => {
    const f = facts({ users: [user(ID.bob, "Bob Jones", { sf: SF_EDIT })] });
    const res = explain(f);
    assert.equal(res.verdict, "Bob Jones can edit this record.");
    assert.equal(res.users[0].mismatch.kind, "noRouteFound");
    assert.match(res.users[0].mismatch.text, /Salesforce says Bob Jones can edit this record, but we found no route that explains it/);
    assert.ok(res.users[0].mismatch.causes.some((c) => /related record/.test(c)));
    assert.match(res.notes.join(" "), /did not match/);
  });

  await test("record access: routes that explain less or more than Salesforce says", () => {
    const rows = [{ who: ID.alice, level: "Read", cause: "Manual" }];
    const lower = explain(facts({ shares: { available: true, rows }, users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT })] }));
    assert.equal(lower.users[0].mismatch.kind, "routesLower");
    assert.match(lower.users[0].mismatch.text, /explain only view access/);
    const higher = explain(facts({ shares: { available: true, rows: [{ who: ID.alice, level: "Edit", cause: "Manual" }] }, users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW })] }));
    assert.equal(higher.users[0].mismatch.kind, "routesHigher");
    // Salesforce's answer missing: no verdict is invented
    const unknown = explain(facts({ users: [user(ID.maria, "Maria Keller", { sf: null })] }));
    assert.equal(unknown.verdict, "Salesforce did not say whether Maria Keller can see this record.");
    assert.equal(unknown.users[0].mismatch, null);
  });

  // ---------- two users ----------

  await test("record access: the difference says what the other user is missing on each route", () => {
    const f = facts({
      shares: { available: true, rows: [{ who: ID.maria, level: "All", cause: "Owner" }, { who: ID.gEmea, level: "Read", cause: "Rule" }] },
      groups: [grp(ID.gEmea, "Regular", "EMEA Sales"), grp(ID.gUk, "Regular", "UK Sales"), grp(ID.gRole, "RoleAndSubordinates", "", ID.mid)],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, roleId: ID.mid, roleName: "UK Manager", memberOf: [{ groupId: ID.gUk, memberId: ID.gRole }, { groupId: ID.gEmea, memberId: ID.gUk }] }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE, roleId: ID.other, roleName: "France Rep" }),
      ],
    });
    const res = explain(f);
    assert.equal(res.verdict, "Alice Smith can edit this record. Bob Jones can't see this record.");
    const d = res.difference;
    assert.equal(d.more, "Alice Smith");
    assert.equal(d.less, "Bob Jones");
    const missing = d.items.flatMap((i) => i.missing);
    assert.ok(missing.includes("Bob Jones is not in public group 'EMEA Sales', directly or through another group."), missing.join("\n"));
    assert.ok(missing.includes("Bob Jones's role 'France Rep' is not above the owner's role 'UK Rep' in the role hierarchy."), missing.join("\n"));
    assert.ok(d.items.every((i) => i.change.length === 1));
    // swapping the pickers does not change who is described as having more
    const swapped = explain(f, [ID.bob, ID.alice]);
    assert.equal(swapped.difference.more, "Alice Smith");
    assert.equal(swapped.users[0].name, "Bob Jones");
  });

  await test("record access: the difference names missing object access first, and a limit on a shared route", () => {
    const f = facts({
      shares: { available: true, rows: [{ who: ID.maria, level: "All", cause: "Owner" }, { who: ID.alice, level: "Edit", cause: "Manual" }, { who: ID.bob, level: "Edit", cause: "Manual" }] },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE, object: { sets: [PROFILE({ read: false, create: false, edit: false })] } }),
      ],
    });
    const d = explain(f).difference;
    assert.match(d.gate, /Bob Jones has no Read access to Accounts at all/);
    // a user who has the same share but whose profile only reads
    const g = facts({
      shares: { available: true, rows: [{ who: ID.alice, level: "Edit", cause: "Manual" }] },
      users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT }), user(ID.carl, "Carl Brown", { sf: SF_VIEW, object: { sets: [PROFILE({ edit: false })] } })],
    });
    const items = explain(g).difference.items;
    assert.equal(items.length, 1);
    assert.match(items[0].missing[0], /The record is not shared directly with Carl Brown/);
  });

  await test("record access: same access gives no difference list; no route for the better-off user is said plainly", () => {
    const same = explain(facts({ owd: { internal: "Read", external: "Read" }, users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW }), user(ID.bob, "Bob Jones", { sf: SF_VIEW })] }));
    assert.equal(same.difference.same, true);
    assert.match(same.verdict, /They have the same access\./);
    const none = explain(facts({ users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT }), user(ID.bob, "Bob Jones", { sf: SF_NONE })] }));
    assert.deepEqual(none.difference.items, []);
    assert.match(none.difference.unexplained, /We found no route that gives Alice Smith more access/);
    const one = explain(facts({ users: [user(ID.alice, "Alice Smith", { sf: SF_NONE })] }));
    assert.equal(one.difference, null);
    const twins = explain(facts({ users: [user(ID.alice, "Sam Lee", { sf: SF_NONE }), user(ID.bob, "Sam Lee", { sf: SF_NONE })] }));
    assert.notEqual(twins.users[0].name, twins.users[1].name);
  });

  await test("record access: shares to groups that include managers are noted, not guessed", () => {
    const f = facts({
      shares: { available: true, rows: [{ who: ID.gBosses, level: "Read", cause: "Manual" }] },
      groups: [grp(ID.gBosses, "Regular", "Field Teams", null, true)],
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW })],
    });
    const res = explain(f);
    assert.deepEqual(res.users[0].routes, []);
    assert.ok(res.notes.some((n) => /Field Teams.*managers of its members.*not checked/.test(n)));
    assert.equal(res.users[0].mismatch.kind, "noRouteFound");
  });

  await test("record access: plain text for a ticket", () => {
    const f = facts({
      shares: { available: true, rows: [{ who: ID.maria, level: "All", cause: "Owner" }, { who: ID.gEmea, level: "Read", cause: "Rule" }] },
      groups: [grp(ID.gEmea, "Regular", "EMEA Sales")],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_VIEW, memberOf: [{ groupId: ID.gEmea, memberId: ID.alice }] }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE }),
      ],
    });
    const text = toPlainText(explain(f));
    assert.match(text, /^Why can a user see this record\?\nRecord: Account "Contoso \(sample\)", owner: Maria Keller\nDefault access: Accounts are Private/);
    assert.match(text, /Alice Smith can view this record\. Bob Jones can't see this record\./);
    assert.match(text, /Route 1 \(gives view access\):\n {4}Shared by a sharing rule with public group 'EMEA Sales' -> Alice Smith is a direct member of public group 'EMEA Sales'/);
    assert.match(text, /Bob Jones can't see this record\n {2}No route found/);
    assert.match(text, /Why the difference\n.*\n(?: {2}.*\n)* {2}- Shared by a sharing rule/);
    assert.match(text, /Missing: Bob Jones is not in public group 'EMEA Sales'/);
    assert.match(text, /What would change it: Adding Bob Jones to public group 'EMEA Sales' would change it\./);
    assert.match(text, /\nNotes\n {2}- /);
    assert.ok(!/undefined|\[object/.test(text));
  });

  await test("record access: small helpers", () => {
    assert.equal(sfLevel(null), null);
    assert.equal(sfLevel(SF_NONE), "none");
    assert.equal(sfLevel(SF_VIEW), "view");
    assert.equal(sfLevel(SF_EDIT), "edit");
    assert.equal(sfLevel(SF_ALL), "full");
    assert.deepEqual(["Read", "Edit", "All", "None", "x"].map(shareLevel), ["view", "edit", "full", null, null]);
  });

  // ---------- fixes from independent testing ----------

  const NO_PERMS = { sets: [PROFILE({ read: false, create: false, edit: false })] };

  await test("record access: Task and Event have no object permissions, so a missing row is not 'no Read'", () => {
    const f = facts({
      object: { api: "Task", label: "Task", plural: "Tasks", custom: false, grantByHierarchy: null, permissionsApply: false },
      record: { ...facts().record, object: "Task" },
      shares: { available: false, rows: [] },
      users: [user(ID.maria, "Maria Keller", { sf: SF_VIEW, object: NO_PERMS }), user(ID.bob, "Bob Jones", { sf: SF_NONE, object: NO_PERMS })],
    });
    const res = explain(f);
    assert.equal(res.users[0].gate, false);
    assert.equal(res.users[0].gateText, null);
    assert.deepEqual(kinds(res.users[0]), ["owner"]);
    assert.equal(res.users[1].gateText, null);
    assert.ok(!/no Read access/.test(JSON.stringify(res)), "never says 'no Read' for Tasks");
    assert.ok(res.notes.some((n) => /no object permissions for tasks/.test(n)));
    // safety net: even where permissions apply, a user Salesforce says can see it never gets 'no Read'
    const g = facts({ users: [user(ID.maria, "Maria Keller", { sf: SF_VIEW, object: NO_PERMS })] });
    const r2 = explain(g);
    assert.equal(r2.users[0].gate, false);
    assert.equal(r2.users[0].gateText, null);
    assert.deepEqual(kinds(r2.users[0]), ["owner"]);
    assert.ok(r2.notes.some((n) => /yet Salesforce says Maria Keller can see this record/.test(n)));
    assert.ok(!/no Read access to Accounts at all/.test(toPlainText(r2)));
  });

  await test("record access: all access through sharing but only view allowed gives a headline that agrees with the card", () => {
    const f = facts({
      owd: { internal: "Read", external: "Read" },
      users: [
        user(ID.alice, "Alice Smith", { sf: { read: true, edit: false, delete: false, transfer: false, all: true, max: "All" }, roleId: ID.top, roleName: "Sales Director", object: { sets: [PROFILE({ edit: false })] } }),
        user(ID.bob, "Bob Jones", { sf: SF_VIEW }),
      ],
    });
    const res = explain(f);
    const a = res.users[0];
    assert.equal(a.sfLevel, "view");
    assert.ok(!/Alice Smith has full access/.test(res.verdict), res.verdict);
    assert.match(res.verdict, /Alice Smith can view this record\./);
    assert.match(res.verdict, /Sharing gives Alice Smith full access to this record, but Alice Smith's object permissions on Accounts only allow viewing, so Alice Smith can only view it\./);
    assert.equal(a.mismatch, null);
    // the second user has less from sharing: the difference lists what Bob lacks even though both can only view
    const d = res.difference;
    assert.equal(d.same, false);
    assert.equal(d.more, "Alice Smith");
    assert.match(d.text, /can both view this record, but sharing gives Alice Smith more/);
    assert.ok(d.items.some((i) => /Role above the owner's role/.test(i.route)), JSON.stringify(d.items.map((i) => i.route)));
    assert.match(d.levelNote, /Alice Smith's routes give up to view access/);
  });

  await test("record access: the difference lists every route the other user lacks, even when both have routes", () => {
    const f = facts({
      owd: { internal: "Read", external: "Read" },
      shares: { available: true, rows: [{ who: ID.maria, level: "All", cause: "Owner" }, { who: ID.gEmea, level: "Read", cause: "Rule" }] },
      groups: [grp(ID.gEmea, "Regular", "EMEA Sales")],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_ALL, roleId: ID.top, roleName: "Sales Director", memberOf: [{ groupId: ID.gEmea, memberId: ID.alice }] }),
        user(ID.bob, "Bob Jones", { sf: SF_VIEW, roleId: ID.other, roleName: "France Rep", memberOf: [{ groupId: ID.gEmea, memberId: ID.bob }] }),
      ],
    });
    const res = explain(f);
    assert.ok(res.users[1].routes.length >= 2, "both have routes");
    const d = res.difference;
    assert.equal(d.unexplained, null);
    const routes = d.items.map((i) => i.route);
    assert.ok(routes.includes("Role above the owner's role"), routes.join(" | "));
    assert.ok(d.items.find((i) => i.route === "Role above the owner's role").missing[0].includes("France Rep"));
    assert.match(d.levelNote, /Alice Smith's routes give up to edit access; Bob Jones's give only view access\./);
    assert.ok(!routes.some((r) => /EMEA Sales/.test(r)), "a route both have is not listed");
    assert.match(toPlainText(res), /Alice Smith's routes give up to edit access/);
  });

  await test("record access: a territory route takes its level from the territory share rows; unknown levels are said plainly", () => {
    const territories = { on: true, items: [{ id: ID.t1, parentId: null, name: "EMEA" }, { id: ID.t2, parentId: ID.t1, name: "UK" }], record: [{ id: ID.t2, cause: "Territory2AssignmentRule" }] };
    const groups = [grp(ID.gTerr, "Territory", "", ID.t2), grp(ID.gTerrSub, "TerritoryAndSubordinates", "", ID.t2)];
    const rows = [{ who: ID.gTerr, level: "Edit", cause: "TerritoryRule" }, { who: ID.gTerrSub, level: "Edit", cause: "TerritoryRule" }];
    const f = facts({ territories, groups, shares: { available: true, rows }, users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, territoryIds: [ID.t1] })] });
    const r = only(explain(f)).routes.find((x) => x.key.startsWith("shareTerrAbove:"));
    assert.ok(r, "the user above the record's territory gets a territory route");
    assert.equal(r.access, "edit");
    assert.equal(only(explain(f)).mismatch, null);
    const none = facts({ territories, groups, shares: { available: true, rows: [] }, users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, territoryIds: [ID.t1] })] });
    const text = toPlainText(explain(none));
    assert.ok(!/Access level not read|access level not read/.test(text));
    assert.match(text, /how much access it gives is not known/);
    assert.ok(!/Access level not read/.test(readFileSync(ext("tools/record-access/record-access.js"), "utf-8")));
    assert.ok(!/openOnFocus: true/.test(readFileSync(ext("tools/record-access/record-access.js"), "utf-8")));
  });

  await test("record access: an inactive user is said to be inactive, with no answer from Salesforce", () => {
    const f = facts({ users: [user(ID.maria, "Maria Keller", { sf: null, isActive: false }), user(ID.bob, "Bob Jones", { sf: SF_VIEW })] });
    const res = explain(f);
    const m = res.users[0];
    assert.equal(m.inactive, true);
    assert.match(m.inactiveText, /^Maria Keller is inactive\. Salesforce gives no answer for an inactive user, and an inactive user can't log in\./);
    assert.match(res.verdict, /Maria Keller is inactive\. Salesforce gives no answer for inactive users, and they can't log in\./);
    assert.equal(m.mismatch, null);
    assert.match(res.difference.text, /Maria Keller is inactive/);
    const text = toPlainText(res);
    assert.match(text, /Maria Keller \(inactive, no answer from Salesforce\)\n {2}Maria Keller is inactive/);
    assert.match(text, /would give full access/);
    assert.equal(explain(facts({ users: [user(ID.maria, "Maria Keller", { sf: null })] })).users[0].inactive, false);
  });

  /** An in-memory org for the member walk: GroupMember, Group, User and UserTerritory2Association. */
  function memberOrg(tables) {
    const inList = (q) => [...(q.match(/IN \(([^)]*)\)/)?.[1] || "").matchAll(/'([^']*)'/g)].map((m) => m[1]);
    const queries = [];
    return {
      queries,
      query: async (q) => {
        queries.push(q);
        const ids = inList(q);
        if (/FROM GroupMember/.test(q)) return { records: tables.members.filter((m) => ids.includes(m.GroupId)) };
        if (/FROM Group /.test(q)) return { records: tables.groups.filter((g) => ids.includes(g.Id)) };
        if (/FROM UserTerritory2Association/.test(q)) return { records: tables.terr.filter((t) => ids.includes(t.Territory2Id)) };
        if (/FROM User WHERE UserRoleId IN/.test(q)) return { records: tables.users.filter((u) => ids.includes(u.UserRoleId)) };
        if (/FROM User WHERE Id IN/.test(q)) return { records: tables.users.filter((u) => ids.includes(u.Id)) };
        throw new Error(`unexpected ${q}`);
      },
    };
  }
  const U5 = (n) => `005000000000${String(n).padStart(3, "0")}AAA`;

  await test("record access: managers through a group that includes bosses (nested, role groups, a loop)", async () => {
    const tables = {
      members: [
        { GroupId: ID.gBosses, UserOrGroupId: ID.gUk }, // nested public group
        { GroupId: ID.gUk, UserOrGroupId: ID.gBosses }, // loop
        { GroupId: ID.gUk, UserOrGroupId: ID.gRole }, // role-and-subordinates group inside it
        { GroupId: ID.gUk, UserOrGroupId: U5(10) }, // a direct member (UK Rep)
      ],
      groups: [{ Id: ID.gUk, Type: "Regular", RelatedId: null }, { Id: ID.gRole, Type: "RoleAndSubordinates", RelatedId: ID.mid }, { Id: ID.gBosses, Type: "Regular", RelatedId: null }],
      users: [
        { Id: U5(10), Name: "Una Member", UserRoleId: ID.low },
        { Id: U5(11), Name: "Max Mid", UserRoleId: ID.mid },
        { Id: U5(12), Name: "Lou Low", UserRoleId: ID.low },
      ],
      terr: [],
    };
    const api = memberOrg(tables);
    const roleParent = new Map([[ID.top, null], [ID.mid, ID.top], [ID.low, ID.mid], [ID.other, ID.top]]);
    const found = await readMemberRoles(api, [ID.gBosses], roleParent, new Map());
    const m = found[ID.gBosses];
    assert.equal(m.capped, false);
    const byRole = Object.fromEntries(m.roles.map((r) => [r.roleId, r]));
    assert.deepEqual(Object.keys(byRole).sort(), [ID.low, ID.mid].sort());
    assert.equal(byRole[ID.mid].count, 1);
    assert.equal(byRole[ID.low].count, 2); // Una (direct) and Lou (below the role group's role)
    assert.ok(api.queries.every((q) => /^SELECT /.test(q)));
    // and the explanation
    const rows = [{ who: ID.gBosses, level: "Edit", cause: "Rule" }];
    const f = facts({
      shares: { available: true, rows },
      groups: [grp(ID.gBosses, "Regular", "Field Teams", null, true)],
      memberRoles: found,
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, roleId: ID.top, roleName: "Sales Director" }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE, roleId: ID.other, roleName: "France Rep" }),
      ],
    });
    const res = explain(f);
    const r = res.users[0].routes.find((x) => x.key.startsWith("shareBossGroup:"));
    assert.ok(r, JSON.stringify(res.users[0].routes.map((x) => x.key)));
    assert.equal(r.access, "edit");
    assert.equal(r.steps[0], "Shared by a sharing rule with public group 'Field Teams', which also gives access to managers");
    assert.match(r.steps[1], /^Member '.+' \(role 'UK Manager'\) is in that group, directly or through other groups; 2 other members have a role below this user's too$/);
    assert.equal(r.steps[2], "Alice Smith's role 'Sales Director' is above 'UK Manager' in the role hierarchy");
    assert.equal(res.users[0].mismatch, null);
    assert.deepEqual(kinds(res.users[1]), []); // France Rep is not above any member
    assert.match(res.difference.items.find((i) => /Field Teams/.test(i.route)).missing[0], /Bob Jones is not in public group 'Field Teams' and has no role above the role of one of its members\./);
    assert.ok(!res.notes.some((n) => /not checked for Alice/.test(n)));
  });

  await test("record access: member walk stops at its cap and says so; territory groups give members too", async () => {
    const tables = {
      members: [{ GroupId: ID.gBosses, UserOrGroupId: ID.gTerr }],
      groups: [{ Id: ID.gTerr, Type: "TerritoryAndSubordinates", RelatedId: ID.t1 }],
      users: [{ Id: U5(20), Name: "Tia Terr", UserRoleId: ID.low }],
      terr: [{ Territory2Id: ID.t2, UserId: U5(20) }],
    };
    const found = await readMemberRoles(memberOrg(tables), [ID.gBosses], new Map(), new Map([[ID.t1, null], [ID.t2, ID.t1]]));
    assert.deepEqual(found[ID.gBosses].roles.map((r) => r.roleId), [ID.low]);
    // a chain of 40 groups inside groups is cut at the depth limit
    const chainG = Array.from({ length: 40 }, (_, i) => `00G0000000${String(i).padStart(5, "0")}AAA`);
    const deep = { members: chainG.slice(0, -1).map((g, i) => ({ GroupId: g, UserOrGroupId: chainG[i + 1] })), groups: chainG.map((g) => ({ Id: g, Type: "Regular", RelatedId: null })), users: [], terr: [] };
    const cut = await readMemberRoles(memberOrg(deep), [chainG[0]], new Map(), new Map());
    assert.equal(cut[chainG[0]].capped, true);
    // the explanation says a cut walk may have missed a manager route
    const f = facts({
      shares: { available: true, rows: [{ who: ID.gBosses, level: "Read", cause: "Rule" }] },
      groups: [grp(ID.gBosses, "Regular", "Field Teams", null, true)],
      memberRoles: { [ID.gBosses]: { roles: [], users: 0, capped: true } },
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, roleId: ID.top, roleName: "Sales Director" })],
    });
    assert.ok(explain(f).notes.some((n) => /many members, so only some were checked for Alice Smith/.test(n)));
  });

  await test("record access: role hierarchy over a queue owner uses the roles of the queue's members", async () => {
    const rec = { ...facts().record, ownerId: ID.gQueue, ownerKind: "queue", ownerName: "Support Queue", ownerRoleId: null };
    const tables = { members: [{ GroupId: ID.gQueue, UserOrGroupId: U5(30) }, { GroupId: ID.gQueue, UserOrGroupId: ID.gEmea }, { GroupId: ID.gEmea, UserOrGroupId: ID.gQueue }], groups: [{ Id: ID.gEmea, Type: "Regular", RelatedId: null }], users: [{ Id: U5(30), Name: "Quinn Queue", UserRoleId: ID.low }], terr: [] };
    const roleParent = new Map([[ID.top, null], [ID.mid, ID.top], [ID.low, ID.mid]]);
    const found = await readMemberRoles(memberOrg(tables), [ID.gQueue], roleParent, new Map());
    const f = facts({
      record: rec, groups: [grp(ID.gQueue, "Queue", "Support Queue")], memberRoles: found,
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_ALL, roleId: ID.top, roleName: "Sales Director" }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE, roleId: ID.other, roleName: "France Rep" }),
      ],
    });
    const res = explain(f);
    const r = res.users[0].routes.find((x) => x.key === "ownerQueueBoss");
    assert.ok(r, JSON.stringify(res.users[0].routes.map((x) => x.key)));
    assert.deepEqual(r.steps, [
      "The record is owned by queue 'Support Queue'",
      "Member 'Quinn Queue' (role 'UK Rep') is in queue 'Support Queue', directly or through other groups",
      "Alice Smith's role 'Sales Director' is above 'UK Rep' in the role hierarchy",
    ]);
    assert.equal(res.users[0].mismatch, null);
    assert.deepEqual(kinds(res.users[1]), []);
    assert.match(res.difference.items[0].missing[0], /Bob Jones is not a member of queue 'Support Queue' and has no role above/);
    // a user in the same role as the member is not above it
    const same = facts({ record: rec, groups: [grp(ID.gQueue, "Queue", "Support Queue")], memberRoles: found, users: [user(ID.carl, "Carl Brown", { sf: SF_NONE, roleId: ID.low, roleName: "UK Rep" })] });
    assert.deepEqual(kinds(explain(same).users[0]), []);
  });


  // ---------- restriction and scoping rules ----------

  const RR = { id: "0eY000000000001AAA", devName: "East_Only", label: "East only", type: "Restrict", userCriteria: "$User.Department = 'Restricted'", recordFilter: "Region__c = 'East'", description: "" };
  const SR = { id: "0eY000000000002AAA", devName: "Own_First", label: "Own first", type: "Scoping", userCriteria: "$User.Department = 'Scoped'", recordFilter: "OwnerId = $User.Id", description: "" };
  const rrUser = (id, name, dept, sf = SF_VIEW) => user(id, name, { sf, ruleValues: { Department: dept } });
  const withRules = (items, recordValues, users, extra = {}) => facts({ rules: { read: true, error: "", items, recordValues, ...extra }, users, shares: { available: true, truncated: false, rows: [{ who: ID.alice, level: "Read", cause: "Manual" }, { who: ID.bob, level: "Read", cause: "Manual" }] } });

  await test("rules: criteria are parsed in the simple forms and refused when complex", () => {
    const p = parseCriteria("$User.Department = 'A' AND $User.Title != 'B'", true);
    assert.equal(p.ok, true); assert.equal(p.join, "and"); assert.deepEqual(p.terms.map((t) => [t.field, t.op]), [["Department", "="], ["Title", "!="]]);
    assert.equal(parseCriteria("Region__c = 'East' OR Region__c = 'West'", false).join, "or");
    assert.equal(parseCriteria("OwnerId = $User.Id", false).terms[0].value.kind, "userRef");
    assert.equal(parseCriteria("Name = 'it\\'s AND that'", false).terms[0].value.v, "it's AND that");
    for (const bad of ["(Region__c = 'East')", "Region__c IN ('A','B')", "A = 'x' AND B = 'y' OR C = 'z'", "Owner.Name = 'x'", "Region__c LIKE 'E%'", "", "Region__c = 'East"]) assert.equal(parseCriteria(bad, false).ok, false, bad);
    assert.equal(parseCriteria("Department = 'A'", true).ok, false, "user criteria need $User.");
    const need = neededFields([SR, RR]);
    assert.deepEqual([need.user.slice().sort(), need.record.slice().sort()], [["Department", "Id"], ["OwnerId", "Region__c"]]);
  });

  await test("rules: when Salesforce already says no access, a rule that would exclude the record 'would also hide' it and is not the likely reason", () => {
    const f = withRules([RR], { Region__c: "West" }, [rrUser(ID.alice, "Alice Smith", "Restricted", SF_NONE)]);
    const u = explain(f).users[0];
    assert.equal(u.rules.state, "found");
    assert.equal(u.rules.lines[0].outcome, "hides");
    assert.match(u.rules.lines[0].text, /^By its criteria, restriction rule 'East only' would also hide this record from Alice Smith\. It applies to users where \$User\.Department = 'Restricted'/);
    assert.match(u.rules.lines[0].text, /only records where Region__c = 'East'; this record does not match \(Region__c is 'West'\)/);
    assert.match(u.rules.closing, /would also hide this record from Alice Smith, but Alice Smith has no access to it anyway/);
    assert.equal(u.mismatch.kind, "routeButNone");
    assert.ok(!u.mismatch.causes.some((c) => /likely reason/.test(c) || /East only/.test(c)), "not offered as the reason");
    assert.equal(u.ruleSfNote, null);
    assert.match(toPlainText(explain(f)), /would also hide this record from Alice Smith/);
    assert.ok(!/should hide/.test(explain(f).verdict));
    // no route and no access at all: the same
    const g = facts({ rules: { read: true, error: "", items: [RR], recordValues: { Region__c: "West" } }, users: [rrUser(ID.bob, "Bob Jones", "Restricted", SF_NONE)], shares: { available: true, truncated: false, rows: [] } });
    assert.equal(explain(g).users[0].routes.length, 0);
    assert.match(explain(g).users[0].rules.lines[0].text, /would also hide/);
  });

  await test("rules: Salesforce says can view while a rule should hide it: the headline says both, in the same sentence, and every text is equally careful", () => {
    const f = withRules([RR], { Region__c: "West" }, [rrUser(ID.alice, "Alice Smith", "Restricted", SF_VIEW)]);
    const res = explain(f);
    const u = res.users[0];
    assert.equal(res.verdict, "Salesforce says Alice Smith can view this record, but restriction rule 'East only' should hide it from them.");
    assert.match(u.rules.lines[0].text, /^By its criteria, restriction rule 'East only' should hide this record from Alice Smith\./);
    assert.match(u.rules.closing, /^By its criteria, a restriction rule should hide this record from Alice Smith\./);
    assert.match(u.ruleSfNote, /^Salesforce's answer above may not include restriction rules \(in a test it still said 'can view' for a user a rule should hide\)\./);
    assert.ok(!/does not count/.test(u.ruleSfNote));
    const text = toPlainText(res);
    assert.match(text, /^Salesforce says Alice Smith can view this record, but restriction rule/m);
    assert.match(text, /may not include restriction rules/);
    assert.ok(!/does not count restriction rules|\bhides this record from\b/.test(text), "no flat claim in the copied text");
    assert.ok(res.notes.every((n) => !/did not count/.test(n)));
    const g = withRules([RR], { Region__c: "East" }, [rrUser(ID.alice, "Alice Smith", "Restricted", SF_VIEW)]);
    assert.equal(explain(g).users[0].ruleSfNote, null);
    assert.equal(explain(g).verdict, "Alice Smith can view this record.");
  });

  await test("rules: a rule that applies but the record passes its filter does not hide it; a rule that does not apply is said so", () => {
    const f = withRules([RR], { Region__c: "east" }, [rrUser(ID.alice, "Alice Smith", "Restricted"), rrUser(ID.bob, "Bob Jones", "Sales")]);
    const [a, b] = explain(f).users;
    assert.equal(a.rules.lines[0].outcome, "passes");
    assert.match(a.rules.lines[0].text, /applies to Alice Smith but does not hide this record/);
    assert.equal(b.rules.lines[0].outcome, "notApplies");
    assert.match(b.rules.lines[0].text, /does not apply to Bob Jones/);
    assert.equal(a.mismatch, null);
  });

  await test("rules: a scoping rule is never shown as taking access away", () => {
    const f = withRules([SR], { OwnerId: ID.maria }, [rrUser(ID.alice, "Alice Smith", "Scoped", SF_NONE)]);
    const u = explain(f).users[0];
    assert.equal(u.rules.lines[0].outcome, "scopes");
    assert.match(u.rules.lines[0].text, /by default Alice Smith sees only records where OwnerId = \$User\.Id in list views and searches\. It does not take access away/);
    assert.ok(!/hides/.test(u.rules.lines[0].text));
    assert.ok(!u.mismatch.causes.some((c) => /Scoping rule/.test(c)), "scoping rule is not offered as a reason");
    assert.equal(u.ruleSfNote, null);
  });

  await test("rules: criteria that are too complex are shown as may hide it", () => {
    const hard = { ...RR, id: "0eY000000000009AAA", label: "Complex", userCriteria: "$User.Department IN ('A','B')" };
    const f = withRules([hard], { Region__c: "West" }, [rrUser(ID.alice, "Alice Smith", "A", SF_NONE)]);
    const u = explain(f).users[0];
    assert.equal(u.rules.lines[0].outcome, "maybe");
    assert.match(u.rules.lines[0].text, /^Restriction rule 'Complex' may hide this record from Alice Smith: the user criteria could not be checked/);
    assert.ok(u.mismatch.causes.some((c) => /may hide this record/.test(c)));
    const g = withRules([RR], { Region__c: "West" }, [user(ID.alice, "Alice Smith", { sf: SF_NONE })]);
    assert.equal(explain(g).users[0].rules.lines[0].outcome, "maybe");
  });

  await test("rules: none on the object says so, a failed read says it could not be read (not none)", () => {
    const none = explain(withRules([], null, [rrUser(ID.alice, "Alice Smith", "X")]));
    assert.equal(none.users[0].rules.state, "none");
    assert.equal(none.users[0].rules.header, "No restriction or scoping rules on Accounts.");
    const failed = explain(withRules([], null, [rrUser(ID.alice, "Alice Smith", "X", SF_NONE)], { read: false, error: "INSUFFICIENT_ACCESS: no permission" }));
    const u = failed.users[0];
    assert.equal(u.rules.state, "failed");
    assert.match(u.rules.header, /could not be read \(INSUFFICIENT_ACCESS: no permission\)/);
    assert.ok(!/No restriction or scoping rules/.test(u.rules.header));
    assert.ok(u.mismatch.causes.some((c) => /could not be read/.test(c)));
    assert.ok(failed.notes.some((n) => /could not be read/.test(n) && /Restriction rules/.test(n)));
    const ok = explain(withRules([], null, [rrUser(ID.alice, "Alice Smith", "X", SF_NONE)]));
    assert.ok(!ok.users[0].mismatch.causes.some((c) => /restriction rule/i.test(c)));
    assert.ok(!ok.notes.some((n) => /^Not checked: restriction/.test(n)));
    assert.ok(ok.notes.some((n) => /^Not checked: Experience Cloud sharing sets/.test(n)));
  });

  await test("rules: one user hidden by a rule and the other not: Salesforce's same answer is not called 'the same access', and the rule is not repeated in full", () => {
    const f = withRules([RR], { Region__c: "West" }, [rrUser(ID.alice, "Alice Smith", "Restricted"), rrUser(ID.bob, "Bob Jones", "Sales")]);
    const res = explain(f);
    assert.equal(res.verdict, "Salesforce gives Alice Smith and Bob Jones the same access (can view this record), but restriction rule 'East only' should hide it from Alice Smith only.");
    assert.ok(!/They have the same access/.test(res.verdict));
    assert.equal(res.difference.same, false);
    assert.equal(res.difference.rules.length, 1);
    assert.equal(res.difference.rules[0], "Restriction rule 'East only' hides it from Alice Smith by its criteria; does not apply to Bob Jones.");
    assert.ok(!/It applies to users where/.test(res.difference.rules[0]), "short form");
    assert.match(toPlainText(res), /does not apply to Bob Jones/);
    const g = withRules([RR], { Region__c: "West" }, [rrUser(ID.alice, "Alice Smith", "Restricted"), rrUser(ID.bob, "Bob Jones", "Restricted")]);
    assert.deepEqual(explain(g).difference.rules, []);
    assert.match(explain(g).verdict, /should hide it from Alice Smith\. Salesforce says Bob Jones can view this record, but restriction rule 'East only' should hide it from Bob Jones\. They have the same access\./);
    const h = withRules([RR], { Region__c: "East" }, [rrUser(ID.alice, "Alice Smith", "Restricted"), rrUser(ID.bob, "Bob Jones", "Sales")]);
    assert.match(explain(h).verdict, /They have the same access\./, "still said when no rule treats them differently");
  });

  await test("rules: a text compared with a number could not be checked (may hide), not false", () => {
    const run = (rf, rv) => checkRule({ type: "Restrict", userCriteria: "$User.Department = 'A'", recordFilter: rf }, { Department: "A" }, rv);
    assert.equal(run("Qty__c < 5", { Qty__c: "abc" }).outcome, "maybe");
    assert.equal(run("Qty__c >= 5", { Qty__c: "abc" }).outcome, "maybe");
    assert.equal(run("Qty__c < 5", { Qty__c: 3 }).outcome, "passes");
    assert.equal(run("Qty__c < 5", { Qty__c: 9 }).outcome, "hides");
  });

  await test("rules: AND and OR criteria, other operators, and checks by value", () => {
    const run = (uc, rf, uv, rv) => checkRule({ type: "Restrict", userCriteria: uc, recordFilter: rf }, uv, rv).outcome;
    assert.equal(run("$User.Department = 'A' AND $User.Title = 'B'", "Region__c = 'E'", { Department: "A", Title: "C" }, { Region__c: "W" }), "notApplies");
    assert.equal(run("$User.Department = 'A' OR $User.Title = 'B'", "Region__c = 'E'", { Department: "x", Title: "B" }, { Region__c: "W" }), "hides");
    assert.equal(run("$User.Department = 'A'", "Region__c = 'E' OR Region__c = 'W'", { Department: "A" }, { Region__c: "W" }), "passes");
    assert.equal(run("$User.Department != 'A'", "Amount__c > 10", { Department: "B" }, { Amount__c: 5 }), "hides");
    assert.equal(run("$User.IsActive = true", "OwnerId = $User.Id", { IsActive: true, Id: "005000000000001AAA" }, { OwnerId: "005000000000001" }), "passes", "15 and 18 character Ids are the same Id");
    assert.equal(run("$User.Department = 'A'", "Region__c = null", { Department: "A" }, { Region__c: null }), "passes");
    assert.equal(run("$User.Department = 'A'", "Region__c = 'E'", { department: "a" }, { region__c: "w" }), "hides", "field names and text compare without case");
  });

  await test("rules: the reader asks the Tooling API for active rules of the object by API name, reads only fields the rule uses, and reports a failed read", async () => {
    const { api, log } = fakeOrg();
    const orig = api.fetch;
    const rules = [{ Id: RR.id, DeveloperName: "East_Only", MasterLabel: "East only", IsActive: true, TargetEntity: "Account", EnforcementType: "Restrict", UserCriteria: "$User.Department = 'Restricted'", RecordFilter: "Name = 'East Co'", Description: "" }];
    let fail = false;
    const okJson = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
    api.fetch = async (url, o) => {
      if (/\/services\/Soap\/m\//.test(url)) return orig(url, o);
      const u = new URL(url);
      const q = u.searchParams.get("q") || "";
      log.push({ method: o?.method || "GET", path: u.pathname, q });
      if (/tooling\/query/.test(u.pathname)) {
        if (fail) return { ok: false, status: 403, text: async () => JSON.stringify([{ message: "no permission", errorCode: "INSUFFICIENT_ACCESS" }]) };
        return okJson({ done: true, totalSize: 1, records: rules });
      }
      if (/sobjects\/User\/describe/.test(u.pathname)) return okJson({ fields: [{ name: "Department", type: "string" }, { name: "Id", type: "id" }] });
      if (/^SELECT Department FROM User WHERE Id = '005000000000001AAA'/.test(q)) return okJson({ done: true, totalSize: 1, records: [{ Department: "Restricted" }] });
      if (/^SELECT Name FROM Account WHERE Id = '001000000000001AAA'/.test(q)) return okJson({ done: true, totalSize: 1, records: [{ Name: "West Co" }] });
      return orig(url, o);
    };
    const ctx = await readRecordContext(api, ID.rec);
    const f = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(f.rules.read, true);
    assert.equal(f.rules.items[0].type, "Restrict");
    assert.deepEqual(f.rules.recordValues, { Name: "West Co" });
    assert.deepEqual(f.users[0].ruleValues, { Department: "Restricted" });
    assert.ok(log.some((l) => /tooling\/query/.test(l.path) && /FROM RestrictionRule WHERE TargetEntity = 'Account' AND IsActive = true/.test(l.q)), "tooling query by API name");
    assert.ok(log.every((l) => l.method === "GET"));
    assert.equal(explain(f).users[0].rules.lines[0].outcome, "hides");
    fail = true;
    const f2 = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(f2.rules.read, false);
    assert.match(f2.rules.error, /no permission/);
    assert.equal(explain(f2).users[0].rules.state, "failed");
    assert.ok(f2.warnings.some((w) => /Restriction and scoping rules: no permission/.test(w)));
  });

  await test("rules: the demo facts show a rule that hides the record for one user and not the other", () => {
    const demo = JSON.parse(readFileSync(ext("samples", "record_access_demo.json"), "utf-8"));
    const res = explain(demo);
    assert.equal(res.users[1].rules.lines[0].outcome, "hides");
    assert.equal(res.users[0].rules.lines[0].outcome, "notApplies");
    assert.equal(res.difference.rules.length, 1);
    assert.ok(/sample|made-up/i.test(JSON.stringify(demo.rules)));
  });

  await test("record access: an exact name match is listed first", () => {
    const users = [{ name: "Ann Smithson", username: "a@example.invalid" }, { name: "Ann Smith", username: "b@example.invalid" }, { name: "Joann Smith", username: "c@example.invalid" }];
    assert.deepEqual(exactFirst(users, "ann smith").map((u) => u.name), ["Ann Smith", "Ann Smithson", "Joann Smith"]);
    assert.deepEqual(exactFirst(users, "c@example.invalid").map((u) => u.name)[0], "Joann Smith");
    assert.equal(exactFirst(users, ""), users);
  });

  await test("record access: reading a fake org marks Task-like objects (no object permission rows) as not subject to them", async () => {
    const { api } = fakeOrg();
    const orig = api.query.bind(api);
    api.query = async (q) => (/COUNT\(\) FROM ObjectPermissions/.test(q) ? { records: [], totalSize: 0 } : orig(q));
    api.count = async (q) => (/FROM ObjectPermissions/.test(q) ? 0 : 0);
    const ctx = await readRecordContext(api, ID.rec);
    const facts2 = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(facts2.object.permissionsApply, false);
  });

  // ---------- the demo ----------

  await test("record access: the demo file explains one user through a nested group and the hierarchy, the other not at all", () => {
    const demo = JSON.parse(readFileSync(ext("samples", "record_access_demo.json"), "utf-8"));
    const res = explain(demo);
    assert.match(res.verdict, /^Alice Smith can edit this record\. Bob Jones can't see this record\.$/);
    assert.ok(res.users[0].routes.length >= 2);
    assert.deepEqual(res.users[1].routes, []);
    assert.equal(res.users[0].mismatch, null);
    assert.equal(res.users[1].mismatch, null);
    assert.ok(res.difference.items.length >= 2);
    assert.ok(!/@(?!example\.invalid)/.test(JSON.stringify(demo)), "demo usernames must be example.invalid");
  });

  // ---------- reading from the org ----------

  /** A fake org: describe, describeGlobal and a few tables that SELECTs are answered from. */
  function fakeOrg({ failOn = [], meta = newMeta(), audit = [] } = {}) {
    const log = [];
    const inList = (q) => [...(q.match(/IN \(([^)]*)\)/)?.[1] || "").matchAll(/'([^']*)'/g)].map((m) => m[1]);
    const groupsTable = [
      { Id: ID.gEmea, Name: "EMEA Sales", DeveloperName: "EMEA_Sales", Type: "Regular", RelatedId: null, DoesIncludeBosses: false },
      { Id: ID.gUk, Name: "UK Sales", DeveloperName: "UK_Sales", Type: "Regular", RelatedId: null, DoesIncludeBosses: false },
      { Id: ID.gRole, Name: "", DeveloperName: "UKMgr", Type: "RoleAndSubordinates", RelatedId: ID.mid, DoesIncludeBosses: false },
    ];
    const members = [
      { GroupId: ID.gUk, UserOrGroupId: ID.gRole }, { GroupId: ID.gEmea, UserOrGroupId: ID.gUk }, { GroupId: ID.gUk, UserOrGroupId: ID.gEmea },
    ];
    const describes = {
      Account: {
        label: "Account", labelPlural: "Accounts", custom: false,
        fields: [{ name: "Id", type: "id" }, { name: "Name", type: "string", nameField: true }, { name: "OwnerId", type: "reference", referenceTo: ["User"] }],
      },
      AccountShare: { fields: [{ name: "AccountId" }, { name: "AccountAccessLevel" }, { name: "RowCause" }, { name: "UserOrGroupId" }] },
    };
    const route = (q) => {
      if (failOn.some((re) => re.test(q))) return { fail: "INSUFFICIENT_ACCESS", code: "INSUFFICIENT_ACCESS" };
      if (/FROM SetupAuditTrail/.test(q)) return audit;
      if (/FROM RestrictionRule/.test(q)) return [];
      if (/FROM EntityDefinition/.test(q)) return [{ InternalSharingModel: "Private", ExternalSharingModel: "Private" }];
      if (/FROM Account WHERE Id/.test(q)) return [{ Id: ID.rec, Name: "Contoso (sample)", OwnerId: ID.maria }];
      if (/FROM User WHERE Id = '005000000000003AAA'/.test(q)) return [{ Name: "Maria Keller", UserRoleId: ID.low }];
      if (/FROM User WHERE Id = '005000000000001AAA'/.test(q)) return [{ Id: ID.alice, Name: "Alice Smith", Username: "alice@example.invalid", IsActive: true, UserType: "Standard", Profile: { Name: "Standard User" }, UserRoleId: ID.mid, UserRole: { Name: "UK Manager" } }];
      if (/FROM User WHERE Id IN/.test(q)) return [];
      if (/FROM UserRole/.test(q)) return /COUNT/.test(q) ? { total: 0 } : [
        { Id: ID.top, Name: "Sales Director", DeveloperName: "SD", ParentRoleId: null }, { Id: ID.mid, Name: "UK Manager", DeveloperName: "UKM", ParentRoleId: ID.top },
        { Id: ID.low, Name: "UK Rep", DeveloperName: "UKR", ParentRoleId: ID.mid },
      ];
      if (/FROM Territory2 /.test(q)) return { fail: "sObject type 'Territory2' is not supported.", code: "INVALID_TYPE" };
      if (/FROM AccountShare/.test(q)) return [{ UserOrGroupId: ID.maria, AccountAccessLevel: "All", RowCause: "Owner" }, { UserOrGroupId: ID.gEmea, AccountAccessLevel: "Read", RowCause: "Rule" }];
      if (/FROM Group WHERE RelatedId IN/.test(q)) return groupsTable.filter((g) => inList(q).includes(g.RelatedId) && /RoleAndSubordinates/.test(g.Type));
      if (/FROM Group WHERE Id IN/.test(q)) return groupsTable.filter((g) => inList(q).includes(g.Id));
      if (/FROM GroupMember/.test(q)) return members.filter((m) => inList(q).includes(m.UserOrGroupId));
      if (/FROM UserRecordAccess/.test(q)) return [{ RecordId: ID.rec, HasReadAccess: true, HasEditAccess: true, HasDeleteAccess: false, HasTransferAccess: false, HasAllAccess: false, MaxAccessLevel: "Edit" }];
      if (/FROM PermissionSetAssignment/.test(q)) return [{ PermissionSetId: "0PS000000000001AAA", PermissionSetGroupId: null, PermissionSet: { Label: "X", Type: "Profile", IsOwnedByProfile: true, Profile: { Name: "Standard User" }, PermissionsViewAllData: false, PermissionsModifyAllData: false } }];
      if (/FROM ObjectPermissions/.test(q)) return [{ ParentId: "0PS000000000001AAA", PermissionsRead: true, PermissionsCreate: true, PermissionsEdit: true, PermissionsDelete: false, PermissionsViewAllRecords: false, PermissionsModifyAllRecords: false }];
      if (/FROM AccountTeamMember/.test(q)) return [];
      if (/COUNT\(\)/.test(q)) return { total: 0 };
      return { fail: `no route for ${q}`, code: "TEST" };
    };
    const fetchImpl = async (url, opts = {}) => {
      const u = new URL(url);
      if (/\/services\/Soap\/m\//.test(u.pathname)) return soapAnswer(meta, url, opts);
      log.push({ method: opts.method || "GET", path: u.pathname, q: u.searchParams.get("q") });
      const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
      if (/\/sobjects\/$/.test(u.pathname)) return ok({ sobjects: [{ name: "Account", keyPrefix: "001", label: "Account", labelPlural: "Accounts" }, { name: "Contact", keyPrefix: "003" }] });
      const m = u.pathname.match(/\/sobjects\/(\w+)\/describe\/$/);
      if (m) return describes[m[1]] ? ok(describes[m[1]]) : { ok: false, status: 404, text: async () => JSON.stringify([{ message: "not found", errorCode: "NOT_FOUND" }]) };
      const r = route(u.searchParams.get("q"));
      if (r.fail) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: r.fail, errorCode: r.code || "TEST" }]) };
      if (r.total !== undefined) return ok({ done: true, totalSize: r.total, records: [] });
      return ok({ done: true, totalSize: r.length, records: r });
    };
    return { api: new SfApi({ apiHost: "test.example.com", sessionId: "sid", fetchImpl }), log, meta };
  }

  await test("record access: reading the record and a user from a fake org, then explaining it", async () => {
    const { api, log } = fakeOrg();
    const ctx = await readRecordContext(api, "001000000000001");
    assert.equal(ctx.record.id, ID.rec); // 15 characters in, 18 used
    assert.equal(ctx.record.name, "Contoso (sample)");
    assert.equal(ctx.record.ownerName, "Maria Keller");
    assert.equal(ctx.owd.internal, "Private");
    assert.equal(ctx.object.plural, "Accounts");
    const facts = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(facts.shares.rows.length, 2);
    assert.equal(facts.users[0].sf.edit, true);
    assert.ok(facts.users[0].memberOf.length >= 3, "groups were read upward, loop included");
    assert.equal(facts.territories.on, false); // territories off: not a problem
    assert.ok(!facts.notes.some((n) => /Territor/.test(n)), facts.notes.join("\n"));
    const res = explain(facts);
    assert.equal(res.verdict, "Alice Smith can edit this record.");
    assert.ok(res.users[0].routes.some((r) => r.steps.join(" ").includes("EMEA Sales") && r.steps.join(" ").includes("UK Manager")));
    assert.equal(res.users[0].mismatch, null);
    // read-only: only GETs, only SELECTs
    assert.ok(log.every((l) => l.method === "GET"));
    for (const l of log.filter((x) => x.q)) assert.match(l.q, /^SELECT /);
    assert.ok(log.some((l) => /FROM UserRecordAccess WHERE UserId = '005000000000001AAA' AND RecordId = '001000000000001AAA'/.test(l.q || "")));
  });

  await test("record access: an area that fails is left out with a plain note, the raw error is kept apart", async () => {
    const { api } = fakeOrg({ failOn: [/FROM AccountShare/, /FROM UserRecordAccess/] });
    const ctx = await readRecordContext(api, ID.rec);
    const facts = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(facts.users[0].sf, null);
    assert.ok(facts.notes.some((n) => /sharing rows could not be read, so it was not checked/.test(n)));
    assert.ok(facts.warnings.some((w) => /INSUFFICIENT_ACCESS/.test(w)));
    const res = explain(facts);
    assert.equal(res.verdict, "Salesforce did not say whether Alice Smith can see this record.");
    assert.ok(!res.notes.some((n) => /INSUFFICIENT_ACCESS/.test(n)), "raw errors stay out of the notes");
  });

  await test("record access: a record that cannot be read gives a plain message", async () => {
    await assert.rejects(readRecordContext(fakeOrg().api, "not an id"), /does not look like a record Id/);
    await assert.rejects(readRecordContext(fakeOrg().api, "a1B000000000001AAA"), /does not know what kind of record/);
    const { api } = fakeOrg();
    api.query = async (q) => (/FROM Account WHERE Id/.test(q) ? { records: [] } : { records: [{ InternalSharingModel: "Private" }] });
    await assert.rejects(readRecordContext(api, ID.rec), /no such record, or your own user cannot see it/);
  });

  await test("record access: a user is read back by Id (parent page keeps the two users); bad Ids are refused", async () => {
    const queries = [];
    const api = { query: async (q) => { queries.push(q); return { records: [{ Id: ID.bob, Name: "Bob Jones", Username: "bob@example.invalid", IsActive: true, Profile: { Name: "Standard User" } }] }; } };
    const u = await readUserById(api, ID.bob);
    assert.deepEqual(u, { id: ID.bob, name: "Bob Jones", username: "bob@example.invalid", isActive: true, profile: "Standard User" });
    assert.match(queries[0], /^SELECT .* FROM User WHERE Id = '005000000000002AAA' LIMIT 1$/);
    assert.equal(await readUserById(api, "x' OR Name != '"), null);
    assert.equal(queries.length, 1);
    const page = readFileSync(ext("tools/record-access/record-access.js"), "utf-8");
    assert.match(page, /p\.set\(side, u\.id\)/);
    assert.match(page, /params\.get\(side\)/);
  });

  // ---------- guards ----------

  // ---------- access through the account (Cases, Opportunities and Contacts) ----------

  /** A Case or Opportunity whose account is "Contoso (sample)": the account's own sharing is in `account`. */
  function acctFacts(object, { rows = [], owner = null, users = [], territories, groups = [], shareUsers = [], memberRoles } = {}) {
    const plural = { Case: "Cases", Opportunity: "Opportunities", Contact: "Contacts" }[object];
    return facts({
      record: { id: "500000000000001AAA", object, name: "Sample record", ownerId: ID.carl, ownerKind: "user", ownerName: "Carl Brown", ownerRoleId: ID.other, accountId: ID.rec, accountName: "Contoso (sample)", parentId: null, parentObjectLabel: "", parentName: "" },
      object: { api: object, label: object, plural, custom: false, grantByHierarchy: null },
      shares: { available: true, truncated: false, rows: [{ who: ID.carl, level: "All", cause: "Owner" }] },
      account: { id: ID.rec, name: "Contoso (sample)", rows, owner, truncated: false },
      ...(territories ? { territories } : {}), groups, shareUsers, ...(memberRoles ? { memberRoles } : {}), users,
    });
  }
  const chainText = (r) => r.steps.join(" -> ");

  await test("record access: a case is reached through an account sharing rule with a group that contains the user's group", () => {
    const f = acctFacts("Case", {
      rows: [{ who: ID.gEmea, level: "Read", cause: "Rule" }, { who: ID.gUk, level: "None", cause: "Manual" }],
      groups: [grp(ID.gEmea, "Regular", "EMEA Sales"), grp(ID.gUk, "Regular", "UK Sales")],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_VIEW, memberOf: [{ groupId: ID.gUk, memberId: ID.alice }, { groupId: ID.gEmea, memberId: ID.gUk }] }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE }),
      ],
    });
    const res = explain(f);
    const a = res.users[0];
    assert.equal(a.routes.length, 1);
    assert.equal(a.routes[0].access, "view");
    assert.equal(a.routes[0].steps[0], "The case belongs to account 'Contoso (sample)'");
    assert.equal(a.routes[0].steps[1], "The account is shared by a sharing rule with public group 'EMEA Sales', which gives view access to the account's cases");
    assert.match(chainText(a.routes[0]), /Public group 'EMEA Sales' includes public group 'UK Sales' -> Alice Smith is a direct member of public group 'UK Sales'/);
    assert.equal(a.mismatch, null, "a user who sees a case only through its account is explained, not flagged");
    assert.deepEqual(res.users[1].routes, []);
    assert.equal(res.users[1].mismatch, null);
    // the difference names the account route and what would change it
    assert.equal(res.difference.items.length, 1);
    assert.match(res.difference.items[0].route, /^The account is shared by a sharing rule with public group 'EMEA Sales'/);
    assert.equal(res.difference.items[0].missing[0], "Bob Jones is not in public group 'EMEA Sales', directly or through another group.");
    assert.match(res.difference.items[0].change[0], /Adding Bob Jones to public group 'EMEA Sales'/);
    assert.ok(!/AccountShare|CaseAccessLevel/.test(JSON.stringify(res)), "plain words only");
    assert.ok(res.notes.some((n) => /Access through the account is checked for cases/.test(n)));
  });

  await test("record access: an opportunity is reached through the account's territory, and says which territory", () => {
    const f = acctFacts("Opportunity", {
      rows: [{ who: ID.gTerr, level: "Edit", cause: "Territory" }, { who: ID.gTerrSub, level: "Read", cause: "Territory2AssociationManual" }],
      groups: [grp(ID.gTerr, "Territory", "", ID.t1), grp(ID.gTerrSub, "TerritoryAndSubordinates", "", ID.t2)],
      territories: { on: true, items: [{ id: ID.t1, parentId: null, name: "EMEA" }, { id: ID.t2, parentId: ID.t1, name: "UK" }], record: [] },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, territoryIds: [ID.t1] }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE }),
      ],
    });
    const res = explain(f);
    const a = res.users[0];
    const edit = a.routes.find((r) => r.access === "edit");
    assert.ok(edit);
    assert.equal(edit.steps[0], "The opportunity belongs to account 'Contoso (sample)'");
    assert.equal(edit.steps[1], "The account is shared through territory assignment with territory 'EMEA', which gives edit access to the account's opportunities");
    assert.equal(edit.steps[2], "Alice Smith is assigned to territory 'EMEA'");
    assert.equal(a.mismatch, null);
    // Alice is in EMEA, which is above UK: the "and below" row does not reach her
    // ... but the "territory only" row for EMEA is reached by Alice directly, and the "and below" row for UK is reached from above too
    assert.equal(a.routes.length, 2);
    assert.equal(res.difference.items[0].missing[0], "Bob Jones is not assigned to territory 'EMEA' or one above it.");
    // a second user assigned to the territory is never told they lack it
    const g = acctFacts("Opportunity", {
      rows: f.account.rows, groups: f.groups, territories: f.territories,
      users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, territoryIds: [ID.t1] }), user(ID.bob, "Bob Jones", { sf: SF_VIEW, territoryIds: [ID.t1] })],
    });
    const d = explain(g).difference;
    for (const it of d.items) assert.ok(!/not assigned to territory 'EMEA'/.test(it.missing.join(" ")), JSON.stringify(it));
  });

  await test("record access: an account team member with case access None gets no route, with Read gets one", () => {
    const f = acctFacts("Case", {
      rows: [{ who: ID.alice, level: "None", cause: "Team" }, { who: ID.bob, level: "Read", cause: "Team" }],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_NONE, accountTeamRole: "Support" }),
        user(ID.bob, "Bob Jones", { sf: SF_VIEW, accountTeamRole: "Sales Rep" }),
      ],
    });
    const res = explain(f);
    assert.deepEqual(res.users[0].routes, []);
    assert.equal(res.users[0].mismatch, null, "no route and no access: nothing to flag");
    assert.equal(res.users[1].routes.length, 1);
    assert.equal(res.users[1].routes[0].steps[1], "Bob Jones is on the account team as 'Sales Rep', which gives view access to the account's cases");
    assert.equal(res.users[1].mismatch, null);
    // Alice sits on the account team (case level None): the difference must not say anything false about her
    assert.equal(res.difference.items.length, 1);
    assert.equal(res.difference.items[0].missing[0], "Alice Smith is not on the account team with access to its cases.");
    assert.ok(!/is not on the account team\.$/.test(res.difference.items[0].missing[0]));
  });

  await test("record access: the account owner's role setting gives the owner and the roles above them access to the account's cases", () => {
    const owner = { id: ID.maria, name: "Maria Keller", roleId: ID.low, level: "Read" };
    const f = acctFacts("Case", {
      owner,
      users: [
        user(ID.maria, "Maria Keller", { sf: SF_VIEW, roleId: ID.low, roleName: "UK Rep" }),
        user(ID.alice, "Alice Smith", { sf: SF_VIEW, roleId: ID.mid, roleName: "UK Manager" }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE, roleId: ID.other, roleName: "France Rep" }),
      ],
    });
    const res = explain(f, [ID.maria, ID.alice]);
    const m = res.users[0].routes[0];
    assert.equal(m.kind, "owner");
    assert.deepEqual(m.steps, ["The case belongs to account 'Contoso (sample)'", "Maria Keller owns the account", "Maria Keller's role 'UK Rep' gives account owners view access to the account's cases"]);
    const al = res.users[1].routes[0];
    assert.equal(al.kind, "hierarchy");
    assert.match(chainText(al), /The account is owned by Maria Keller -> .*gives account owners view access to the account's cases -> Alice Smith's role 'UK Manager' is above 'UK Rep' in the role hierarchy/);
    assert.equal(res.users[1].mismatch, null);
    // Bob has no role above the owner's
    assert.deepEqual(explain(f, [ID.bob]).users[0].routes, []);
    // the level None (the usual setting) gives nothing
    const none = acctFacts("Case", { owner: { ...owner, level: "None" }, users: [user(ID.maria, "Maria Keller", { sf: SF_NONE, roleId: ID.low })] });
    assert.deepEqual(explain(none).users[0].routes, []);
    // the difference: Alice is above the owner; Bob is not, and Alice is not asked to own the account
    const d = explain(f, [ID.alice, ID.bob]).difference;
    assert.match(d.items[0].missing[0], /Bob Jones's role 'France Rep' is not above the account owner's role 'UK Rep'/);
    const own = explain(f, [ID.maria, ID.bob]).difference;
    assert.match(own.items[0].missing[0], /Bob Jones does not own the account \(it is owned by Maria Keller\)/);
    // the owner's boss route is not listed as missing for the owner, whose own route covers it
    const back = explain(f, [ID.alice, ID.maria]).difference;
    for (const it of back.items || []) assert.ok(!/not above the account owner/.test(it.missing.join(" ")));
  });

  await test("record access: account access with case level None gives no route and no false missing line", () => {
    const f = acctFacts("Case", {
      rows: [{ who: ID.bob, level: "None", cause: "Manual" }, { who: ID.alice, level: "Read", cause: "Manual" }],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_VIEW }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE }),
      ],
    });
    const res = explain(f);
    assert.deepEqual(res.users[1].routes, []);
    assert.equal(res.users[1].mismatch, null);
    assert.equal(res.users[0].routes.length, 1);
    const line = res.difference.items[0].missing[0];
    assert.equal(line, "The account is not shared with Bob Jones in a way that gives access to its cases.");
    assert.ok(!/not shared at all|has no access to the account/.test(line));
    // The level None row never becomes an "unknown level" route.
    assert.ok(res.users[1].routes.every((r) => r.access !== null));
  });

  await test("record access: account routes join topic matching, so a route both users have is not listed, and a lower level is", () => {
    const f = acctFacts("Opportunity", {
      rows: [{ who: ID.gEmea, level: "Edit", cause: "Rule" }],
      groups: [grp(ID.gEmea, "Regular", "EMEA Sales")],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, memberOf: [{ groupId: ID.gEmea, memberId: ID.alice }] }),
        user(ID.bob, "Bob Jones", { sf: SF_VIEW, memberOf: [{ groupId: ID.gEmea, memberId: ID.bob }], object: { sets: [PROFILE({ edit: false })] } }),
      ],
    });
    const res = explain(f);
    assert.equal(res.users[1].routes[0].limited, true);
    assert.match(res.difference.items[0].missing[0], /Bob Jones has this route too, but Bob Jones's object permissions limit it to view access/);
    // the object-permission cap applies: Bob has Read only
    assert.equal(res.users[1].routes[0].effective, "view");
    // a user who is in the group through the role is never called "not in" it
    const g = acctFacts("Opportunity", {
      rows: [{ who: ID.gRole, level: "Read", cause: "Rule" }, { who: ID.gEmea, level: "Edit", cause: "Rule" }],
      groups: [grp(ID.gEmea, "Regular", "EMEA Sales"), grp(ID.gRole, "RoleAndSubordinates", "", ID.mid)],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, memberOf: [{ groupId: ID.gEmea, memberId: ID.alice }] }),
        user(ID.bob, "Bob Jones", { sf: SF_VIEW, roleId: ID.low, roleName: "UK Rep", memberOf: [{ groupId: ID.gEmea, memberId: ID.gRole }] }),
      ],
    });
    const d = explain(g).difference;
    for (const it of d.items) assert.ok(!/EMEA Sales/.test(it.missing.join(" ")), `false missing line: ${JSON.stringify(it)}`);
  });

  await test("record access: a group on the account that also reaches managers gives the boss a route, in one sentence", () => {
    const f = acctFacts("Case", {
      rows: [{ who: ID.gBosses, level: "Edit", cause: "Rule" }],
      groups: [grp(ID.gBosses, "Regular", "Field Reps", null, true)],
      memberRoles: { [ID.gBosses]: { roles: [{ roleId: ID.low, example: "Maria Keller", count: 1 }], users: 1, capped: false } },
      users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, roleId: ID.mid, roleName: "UK Manager" }), user(ID.bob, "Bob Jones", { sf: SF_NONE, roleId: ID.other, roleName: "France Rep" })],
    });
    const res = explain(f);
    assert.equal(res.users[0].routes[0].steps[1], "The account is shared by a sharing rule with public group 'Field Reps', which gives edit access to the account's cases, and it also gives access to managers");
    assert.match(res.users[0].routes[0].steps[3], /Alice Smith's role 'UK Manager' is above 'UK Rep'/);
    assert.equal(res.users[0].mismatch, null);
    assert.match(res.difference.items[0].missing[0], /Bob Jones is not in public group 'Field Reps' and has no role above the role of one of its members/);
  });

  await test("record access: a case with no account has no account route and no account note", () => {
    const f = acctFacts("Case", { users: [user(ID.alice, "Alice Smith", { sf: SF_NONE })] });
    delete f.account;
    const res = explain(f);
    assert.deepEqual(res.users[0].routes, []);
    assert.ok(!res.notes.some((n) => /through the account/.test(n)));
  });

  await test("record access: reading a case reads its account's sharing with one extra share query, and nothing is written", async () => {
    const log = [];
    const inList = (q) => [...(q.match(/IN \(([^)]*)\)/)?.[1] || "").matchAll(/'([^']*)'/g)].map((m) => m[1]);
    const route = (q) => {
      if (/FROM RestrictionRule/.test(q)) return [];
      if (/FROM EntityDefinition/.test(q)) return [{ InternalSharingModel: "Private", ExternalSharingModel: "Private" }];
      if (/FROM Case WHERE Id/.test(q)) return [{ Id: "500000000000001AAA", CaseNumber: "0001", OwnerId: ID.carl, AccountId: ID.rec }];
      if (/SELECT Name FROM Account/.test(q)) return [{ Name: "Contoso (sample)" }];
      if (/SELECT OwnerId, Owner.Name, Owner.UserRoleId, Owner.IsActive FROM Account/.test(q)) return [{ OwnerId: ID.maria, Owner: { Name: "Maria Keller", UserRoleId: ID.low, IsActive: false } }];
      if (/SELECT CaseAccessForAccountOwner FROM UserRole/.test(q)) return [{ CaseAccessForAccountOwner: "None" }];
      if (/FROM User WHERE Id = '005000000000004AAA'/.test(q)) return [{ Name: "Carl Brown", UserRoleId: ID.other }];
      if (/FROM User WHERE Id = '005000000000001AAA'/.test(q)) return [{ Id: ID.alice, Name: "Alice Smith", Username: "alice@example.invalid", IsActive: true, UserType: "Standard", Profile: { Name: "Standard User" }, UserRoleId: ID.mid, UserRole: { Name: "UK Manager" } }];
      if (/FROM User WHERE Id IN/.test(q)) return [];
      if (/FROM UserRole/.test(q)) return [{ Id: ID.top, Name: "Sales Director", DeveloperName: "SD", ParentRoleId: null }, { Id: ID.mid, Name: "UK Manager", DeveloperName: "UKM", ParentRoleId: ID.top }, { Id: ID.low, Name: "UK Rep", DeveloperName: "UKR", ParentRoleId: ID.mid }, { Id: ID.other, Name: "France Rep", DeveloperName: "FR", ParentRoleId: ID.top }];
      if (/FROM Territory2 /.test(q)) return { fail: "sObject type 'Territory2' is not supported.", code: "INVALID_TYPE" };
      if (/FROM CaseShare/.test(q)) return [{ UserOrGroupId: ID.carl, CaseAccessLevel: "All", RowCause: "Owner" }];
      if (/FROM AccountShare/.test(q)) return [
        { UserOrGroupId: ID.maria, RowCause: "Owner", CaseAccessLevel: "None" },
        { UserOrGroupId: ID.gEmea, RowCause: "Rule", CaseAccessLevel: "Read" },
        { UserOrGroupId: ID.gUk, RowCause: "ImplicitParent", CaseAccessLevel: "None" },
      ];
      if (/FROM Group WHERE RelatedId IN/.test(q)) return [];
      if (/FROM Group WHERE Id IN/.test(q)) return [{ Id: ID.gEmea, Name: "EMEA Sales", DeveloperName: "EMEA", Type: "Regular", RelatedId: null, DoesIncludeBosses: false }].filter((g) => inList(q).includes(g.Id));
      if (/FROM GroupMember/.test(q)) return inList(q).includes(ID.alice) ? [{ GroupId: ID.gEmea, UserOrGroupId: ID.alice }] : [];
      if (/FROM UserRecordAccess/.test(q)) return [{ RecordId: "500000000000001AAA", HasReadAccess: true, HasEditAccess: false, HasDeleteAccess: false, HasTransferAccess: false, HasAllAccess: false, MaxAccessLevel: "Read" }];
      if (/FROM PermissionSetAssignment/.test(q)) return [{ PermissionSetId: "0PS000000000001AAA", PermissionSetGroupId: null, PermissionSet: { Label: "X", Type: "Profile", IsOwnedByProfile: true, Profile: { Name: "Standard User" }, PermissionsViewAllData: false, PermissionsModifyAllData: false } }];
      if (/FROM ObjectPermissions/.test(q)) return [{ ParentId: "0PS000000000001AAA", PermissionsRead: true, PermissionsCreate: true, PermissionsEdit: true, PermissionsDelete: false, PermissionsViewAllRecords: false, PermissionsModifyAllRecords: false }];
      if (/FROM AccountTeamMember/.test(q)) return [];
      if (/COUNT\(\)/.test(q)) return { total: 0 };
      return { fail: `no route for ${q}`, code: "TEST" };
    };
    const describes = {
      Case: { label: "Case", labelPlural: "Cases", custom: false, fields: [{ name: "Id", type: "id" }, { name: "CaseNumber", type: "string", nameField: true }, { name: "OwnerId", type: "reference", referenceTo: ["User"] }, { name: "AccountId", type: "reference", referenceTo: ["Account"] }] },
      Account: { label: "Account", labelPlural: "Accounts", custom: false, fields: [{ name: "Id", type: "id" }, { name: "Name", type: "string", nameField: true }] },
      CaseShare: { fields: [{ name: "CaseId" }, { name: "CaseAccessLevel" }, { name: "RowCause" }, { name: "UserOrGroupId" }] },
    };
    const meta = newMeta();
    const fetchImpl = async (url, opts = {}) => {
      const u = new URL(url);
      if (/\/services\/Soap\/m\//.test(u.pathname)) return soapAnswer(meta, url, opts);
      log.push({ method: opts.method || "GET", q: u.searchParams.get("q") });
      const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
      if (/\/sobjects\/$/.test(u.pathname)) return ok({ sobjects: [{ name: "Case", keyPrefix: "500", label: "Case", labelPlural: "Cases" }, { name: "Account", keyPrefix: "001", label: "Account", labelPlural: "Accounts" }] });
      const m = u.pathname.match(/\/sobjects\/(\w+)\/describe\/$/);
      if (m) return describes[m[1]] ? ok(describes[m[1]]) : { ok: false, status: 404, text: async () => JSON.stringify([{ message: "not found", errorCode: "NOT_FOUND" }]) };
      const r = route(u.searchParams.get("q"));
      if (r.fail) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: r.fail, errorCode: r.code || "TEST" }]) };
      if (r.total !== undefined) return ok({ done: true, totalSize: r.total, records: [] });
      return ok({ done: true, totalSize: r.length, records: r });
    };
    const api = new SfApi({ apiHost: "test.example.com", sessionId: "sid", fetchImpl });
    const ctx = await readRecordContext(api, "500000000000001AAA");
    assert.equal(ctx.record.accountId, ID.rec);
    assert.equal(ctx.record.accountName, "Contoso (sample)");
    const f = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(f.account.id, ID.rec);
    assert.deepEqual(f.account.rows, [{ who: ID.gEmea, level: "Read", cause: "Rule" }], "Owner and None rows are left out");
    assert.deepEqual(f.account.owner, { id: ID.maria, name: "Maria Keller", roleId: ID.low, level: "None", isActive: false });
    assert.equal(log.filter((l) => /FROM AccountShare/.test(l.q || "")).length, 1, "one share query for the account");
    assert.match(log.find((l) => /FROM AccountShare/.test(l.q || "")).q, /SELECT UserOrGroupId, RowCause, CaseAccessLevel FROM AccountShare WHERE AccountId = '001000000000001AAA'/);
    assert.ok(log.some((l) => /FROM AccountTeamMember WHERE AccountId = '001000000000001AAA' AND UserId = '005000000000001AAA'/.test(l.q || "")));
    const res = explain(f);
    assert.equal(res.users[0].mismatch, null);
    assert.equal(res.users[0].routes[0].steps[1], "The account is shared by a sharing rule with public group 'EMEA Sales', which gives view access to the account's cases");
    // the account's owner comes with IsActive from the one owner query, and "Shared with" marks them
    f.account.owner.level = "Edit";
    assert.equal(log.filter((l) => /Owner\.IsActive FROM Account/.test(l.q || "")).length, 1);
    const [first] = explain(f).sharedWith.groups[1].rows;
    assert.deepEqual([first.who, first.why, first.inactive], ["Maria Keller", "Owner of the account", true]);
    assert.ok(log.every((l) => l.method === "GET"));
    for (const l of log.filter((x) => x.q)) assert.match(l.q, /^SELECT /);
  });

  await test("record access: a contact is reached through an account shared with a public group, worded for the account's contacts", () => {
    const f = acctFacts("Contact", {
      rows: [{ who: ID.gEmea, level: "Read", cause: "Rule" }],
      groups: [grp(ID.gEmea, "Regular", "EMEA Sales")],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_VIEW, memberOf: [{ groupId: ID.gEmea, memberId: ID.alice }] }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE }),
      ],
    });
    const res = explain(f);
    const r = res.users[0].routes[0];
    assert.equal(res.users[0].routes.length, 1);
    assert.equal(r.access, "view");
    assert.equal(r.steps[0], "The contact belongs to account 'Contoso (sample)'");
    assert.equal(r.steps[1], "The account is shared by a sharing rule with public group 'EMEA Sales', which gives view access to the account's contacts");
    assert.equal(res.users[0].mismatch, null);
    assert.deepEqual(res.users[1].routes, []);
    // two users: the difference names what Bob lacks through the account
    assert.equal(res.difference.items.length, 1);
    assert.match(res.difference.items[0].route, /^The account is shared by a sharing rule with public group 'EMEA Sales'/);
    assert.equal(res.difference.items[0].missing[0], "Bob Jones is not in public group 'EMEA Sales', directly or through another group.");
    assert.match(res.difference.items[0].change[0], /Adding Bob Jones to public group 'EMEA Sales'/);
    assert.ok(res.notes.some((n) => /Access through the account is checked for contacts/.test(n) && !/Not checked: contacts/.test(n)));
  });

  await test("record access: a contact is reached through the role above the account owner (contact access for account owners)", () => {
    const owner = { id: ID.maria, name: "Maria Keller", roleId: ID.low, level: "Edit" };
    const f = acctFacts("Contact", { owner, users: [
      user(ID.alice, "Alice Smith", { sf: SF_EDIT, roleId: ID.mid, roleName: "UK Manager" }),
      user(ID.bob, "Bob Jones", { sf: SF_NONE, roleId: ID.other, roleName: "France Rep" }),
    ] });
    const res = explain(f, [ID.alice, ID.bob]);
    const r = res.users[0].routes.find((x) => x.key === "acct:ownerRole");
    assert.equal(r.access, "edit");
    assert.equal(r.sfLabel, "Manager of User");
    assert.match(chainText(r), /^The contact belongs to account 'Contoso \(sample\)' -> .*gives account owners edit access to the account's contacts -> Alice Smith's role 'UK Manager' is above 'UK Rep'/);
    assert.match(res.difference.items[0].missing[0], /Bob Jones's role 'France Rep' is not above the account owner's role 'UK Rep'/);
  });

  await test("record access: a contact gets no route from an account row whose contact access is None (manual or implicit)", () => {
    const f = acctFacts("Contact", {
      rows: [{ who: ID.alice, level: "None", cause: "Manual" }, { who: ID.alice, level: "None", cause: "ImplicitChild" }, { who: ID.alice, level: null, cause: "ImplicitChild" }],
      users: [user(ID.alice, "Alice Smith", { sf: SF_NONE })],
    });
    assert.deepEqual(explain(f).users[0].routes, []);
    // an implicit row counts only when it gives Read or Edit
    const g = acctFacts("Contact", { rows: [{ who: ID.alice, level: "Read", cause: "ImplicitChild" }], users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW })] });
    assert.equal(explain(g).users[0].routes.length, 1);
    assert.equal(explain(g).users[0].routes[0].access, "view");
  });

  await test("record access: a contact controlled by parent gets no account routes, and the parent flow is unchanged", () => {
    const f = acctFacts("Contact", {
      rows: [{ who: ID.gEmea, level: "Read", cause: "Rule" }],
      owner: { id: ID.maria, name: "Maria Keller", roleId: ID.low, level: "Edit" },
      groups: [grp(ID.gEmea, "Regular", "EMEA Sales")],
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, parentSf: SF_EDIT, roleId: ID.mid, memberOf: [{ groupId: ID.gEmea, memberId: ID.alice }] }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE, parentSf: SF_NONE }),
      ],
    });
    f.owd = { internal: "ControlledByParent", external: "ControlledByParent" };
    f.record = { ...f.record, ownerId: null, ownerKind: null, ownerName: "", parentId: ID.rec, parentObjectLabel: "Account", parentName: "Contoso (sample)" };
    const res = explain(f);
    assert.deepEqual(kinds(res.users[0]), ["parent"]);
    assert.ok(!res.users[0].routes.some((r) => r.key.startsWith("acct:")));
    assert.match(res.users[0].routes[0].steps.join(" "), /Contacts depend on the record they belong to: Account 'Contoso \(sample\)'/);
    assert.match(res.users[1].parentLine, /Bob Jones can't see it/);
    assert.ok(!res.notes.some((n) => /through the account/.test(n)));
    // the same contact with a Private default does get the account route
    f.owd = { internal: "Private", external: "Private" };
    assert.ok(explain(f).users[0].routes.some((r) => r.key.startsWith("acct:")));
  });

  await test("record access: a contact with no account has no account scope", () => {
    const f = acctFacts("Contact", { users: [user(ID.alice, "Alice Smith", { sf: SF_NONE })] });
    delete f.account;
    const res = explain(f);
    assert.deepEqual(res.users[0].routes, []);
    assert.ok(!res.notes.some((n) => /through the account/.test(n)));
  });

  await test("record access: reading a contact reads ContactAccessLevel from AccountShare and ContactAccessForAccountOwner from the owner's role", async () => {
    const log = [];
    const queries = [];
    const route = (q) => {
      queries.push(q);
      if (/FROM RestrictionRule/.test(q)) return [];
      if (/FROM EntityDefinition/.test(q)) return [{ InternalSharingModel: "Private", ExternalSharingModel: "Private" }];
      if (/FROM Contact WHERE Id/.test(q)) return [{ Id: "003000000000001AAA", Name: "Pat Sample", OwnerId: ID.carl, AccountId: ID.rec }];
      if (/SELECT Name FROM Account/.test(q)) return [{ Name: "Contoso (sample)" }];
      if (/SELECT OwnerId, Owner.Name, Owner.UserRoleId, Owner.IsActive FROM Account/.test(q)) return [{ OwnerId: ID.maria, Owner: { Name: "Maria Keller", UserRoleId: ID.low } }];
      if (/SELECT ContactAccessForAccountOwner FROM UserRole/.test(q)) return [{ ContactAccessForAccountOwner: "Edit" }];
      if (/FROM User WHERE Id = '005000000000004AAA'/.test(q)) return [{ Name: "Carl Brown", UserRoleId: ID.other }];
      if (/FROM User WHERE Id = '005000000000001AAA'/.test(q)) return [{ Id: ID.alice, Name: "Alice Smith", Username: "alice@example.invalid", IsActive: true, UserType: "Standard", Profile: { Name: "Standard User" }, UserRoleId: ID.mid, UserRole: { Name: "UK Manager" } }];
      if (/FROM User WHERE Id IN/.test(q)) return [];
      if (/FROM UserRole/.test(q)) return [{ Id: ID.top, Name: "Sales Director", DeveloperName: "SD", ParentRoleId: null }, { Id: ID.mid, Name: "UK Manager", DeveloperName: "UKM", ParentRoleId: ID.top }, { Id: ID.low, Name: "UK Rep", DeveloperName: "UKR", ParentRoleId: ID.mid }, { Id: ID.other, Name: "France Rep", DeveloperName: "FR", ParentRoleId: ID.top }];
      if (/FROM Territory2 /.test(q)) return { fail: "sObject type 'Territory2' is not supported.", code: "INVALID_TYPE" };
      if (/FROM ContactShare/.test(q)) return [{ UserOrGroupId: ID.carl, ContactAccessLevel: "All", RowCause: "Owner" }];
      if (/FROM AccountShare/.test(q)) return [
        { UserOrGroupId: ID.maria, RowCause: "Owner", ContactAccessLevel: "Edit" },
        { UserOrGroupId: ID.gEmea, RowCause: "Rule", ContactAccessLevel: "Read" },
        { UserOrGroupId: ID.gUk, RowCause: "ImplicitChild", ContactAccessLevel: "None" },
      ];
      if (/FROM Group WHERE RelatedId IN/.test(q)) return [];
      if (/FROM Group WHERE Id IN/.test(q)) return [];
      if (/FROM GroupMember/.test(q)) return [];
      if (/FROM UserRecordAccess/.test(q)) return [{ RecordId: "003000000000001AAA", HasReadAccess: true, HasEditAccess: true, HasDeleteAccess: false, HasTransferAccess: false, HasAllAccess: false, MaxAccessLevel: "Edit" }];
      if (/FROM PermissionSetAssignment/.test(q)) return [{ PermissionSetId: "0PS000000000001AAA", PermissionSetGroupId: null, PermissionSet: { Label: "X", Type: "Profile", IsOwnedByProfile: true, Profile: { Name: "Standard User" }, PermissionsViewAllData: false, PermissionsModifyAllData: false } }];
      if (/FROM ObjectPermissions/.test(q)) return [{ ParentId: "0PS000000000001AAA", PermissionsRead: true, PermissionsCreate: true, PermissionsEdit: true, PermissionsDelete: false, PermissionsViewAllRecords: false, PermissionsModifyAllRecords: false }];
      if (/FROM AccountTeamMember/.test(q)) return [];
      if (/COUNT\(\)/.test(q)) return { total: 0 };
      return { fail: `no route for ${q}`, code: "TEST" };
    };
    const describes = {
      Contact: { label: "Contact", labelPlural: "Contacts", custom: false, fields: [{ name: "Id", type: "id" }, { name: "Name", type: "string", nameField: true }, { name: "OwnerId", type: "reference", referenceTo: ["User"] }, { name: "AccountId", type: "reference", referenceTo: ["Account"] }] },
      Account: { label: "Account", labelPlural: "Accounts", custom: false, fields: [{ name: "Id", type: "id" }, { name: "Name", type: "string", nameField: true }] },
      ContactShare: { fields: [{ name: "ContactId" }, { name: "ContactAccessLevel" }, { name: "RowCause" }, { name: "UserOrGroupId" }] },
    };
    const meta = newMeta();
    const fetchImpl = async (url, opts = {}) => {
      const u = new URL(url);
      if (/\/services\/Soap\/m\//.test(u.pathname)) return soapAnswer(meta, url, opts);
      log.push({ method: opts.method || "GET", q: u.searchParams.get("q") });
      const ok = (body) => ({ ok: true, status: 200, text: async () => JSON.stringify(body) });
      if (/\/sobjects\/$/.test(u.pathname)) return ok({ sobjects: [{ name: "Contact", keyPrefix: "003", label: "Contact", labelPlural: "Contacts" }, { name: "Account", keyPrefix: "001", label: "Account", labelPlural: "Accounts" }] });
      const m = u.pathname.match(/\/sobjects\/(\w+)\/describe\/$/);
      if (m) return describes[m[1]] ? ok(describes[m[1]]) : { ok: false, status: 404, text: async () => JSON.stringify([{ message: "not found", errorCode: "NOT_FOUND" }]) };
      const r = route(u.searchParams.get("q"));
      if (r.fail) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: r.fail, errorCode: r.code || "TEST" }]) };
      if (r.total !== undefined) return ok({ done: true, totalSize: r.total, records: [] });
      return ok({ done: true, totalSize: r.length, records: r });
    };
    const api = new SfApi({ apiHost: "test.example.com", sessionId: "sid", fetchImpl });
    const ctx = await readRecordContext(api, "003000000000001AAA");
    assert.equal(ctx.record.accountId, ID.rec);
    assert.equal(ctx.record.accountName, "Contoso (sample)");
    const f = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }]);
    assert.deepEqual(f.account.rows, [{ who: ID.gEmea, level: "Read", cause: "Rule" }], "Owner and None rows are left out");
    assert.deepEqual(f.account.owner, { id: ID.maria, name: "Maria Keller", roleId: ID.low, level: "Edit" });
    assert.match(log.find((l) => /FROM AccountShare/.test(l.q || "")).q, /SELECT UserOrGroupId, RowCause, ContactAccessLevel FROM AccountShare WHERE AccountId = '001000000000001AAA'/);
    assert.ok(queries.some((q) => /SELECT ContactAccessForAccountOwner FROM UserRole WHERE Id = /.test(q)));
    const res = explain(f);
    assert.ok(res.users[0].routes.some((r) => r.key === "acct:ownerRole" && r.access === "edit"));
    assert.ok(log.every((l) => l.method === "GET"));
    for (const l of log.filter((x) => x.q)) assert.match(l.q, /^SELECT /);
  });

  await test("record access: the new files never use innerHTML, storage or remote code, and only read", () => {
    const files = [["tools/record-access/record-access.js"], ["tools/record-access/record-access.html"], ["tools/record-access/record-access.css"], ["tools/record-access/record-access-logic.js"], ["tools/record-access/record-access-read.js"], ["tools/record-access/record-access-rules.js"], ["menu.js"]];
    for (const f of files) {
      const text = readFileSync(ext(...f), "utf-8");
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.storage", "document.write", "eval("]) {
        assert.ok(!text.includes(bad), `${f.join("/")} contains ${bad}`);
      }
      assert.ok(!/https?:\/\/(?!127\.0\.0\.1)/.test(text.replace(/https:\/\/\$\{/g, "")), `${f.join("/")} mentions a remote URL`);
    }
    // the one import allowed is the shared (also pure) record Id helper
    const pure = readFileSync(ext("tools/record-access/record-access-logic.js"), "utf-8").replace('import { looksLikeId } from "../../shared/recordid.js";', "").replace('import { ruleSentences } from "./record-access-rules.js";', "").replace('import { matchRuleRow, ruleWords, terrBare, dayText } from "./record-access-sharing.js";', "");
    for (const bad of ["document.", "window.", "fetch(", "chrome.", "location.", "import "]) assert.ok(!pure.includes(bad), `record-access-logic.js contains ${bad}`);
    const read = readFileSync(ext("tools/record-access/record-access-read.js"), "utf-8");
    assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT|POST|PATCH|PUT)\b/.test(read.replace(/Delete|Update/g, "")), "record-access-read.js has a write verb");
    assert.ok(!/api\.(post|patch|put|delete)\b|method:/i.test(read));
    const page = readFileSync(ext("tools/record-access/record-access.js"), "utf-8");
    assert.ok(!/method:\s*["'](POST|PUT|PATCH|DELETE)/i.test(page));
    assert.ok(!/replaceChildren\([^;]*\?[^;]*:\s*null/.test(page));
    assert.match(page, /navigator\.clipboard\.writeText/);
  });

  await test("record access: popup entry, record Id in the address, and the manifest version", () => {
    const popup = readFileSync(ext("menu.js"), "utf-8") + readFileSync(ext("shared/tool-list.js"), "utf-8");
    assert.match(popup, /page: "tools\/record-access\/record-access\.html"[\s\S]*?title: "Why can a user see this record\?"[\s\S]*?description: "Explain who can see the record open in this tab, and why"/);
    assert.match(popup, /&record=\$\{encodeURIComponent\(recordId\)\}/);
    assert.match(popup, /Open a record first/);
    assert.ok(!/btn\.disabled = !inOrg \|\| /.test(popup), "the button stays enabled when no record is open");
    assert.match(popup, /btn\.disabled = !inOrg;/);
    const manifest = JSON.parse(readFileSync(ext("manifest.json"), "utf-8"));
    assert.match(manifest.version, /^0\.([5-9]|\d\d)\.\d+$/);
    assert.ok(manifest.description.length <= 132, "Chrome limits the description to 132 characters");
    assert.match(manifest.description, /record/);
    assert.match(manifest.description, /territory/);
  });

  // ---------- territories: a user above a territory, a role above a territory member ----------

  const T3 = "0MI000000000003AAA"; // another top-level territory
  const T4 = "0MI000000000004AAA"; // under UK
  const terrTree = (record = []) => ({
    on: true,
    items: [{ id: ID.t1, parentId: null, name: "EMEA" }, { id: ID.t2, parentId: ID.t1, name: "UK" }, { id: T3, parentId: null, name: "APAC" }, { id: T4, parentId: ID.t2, name: "Scotland" }],
    record,
  });

  await test("record access: a record shared with a territory reaches a user assigned to a territory above it", () => {
    const f = facts({
      territories: terrTree(), groups: [grp(ID.gTerr, "Territory", "", ID.t2)],
      shares: { available: true, rows: [{ who: ID.gTerr, level: "Edit", cause: "Territory" }] },
      users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, territoryIds: [ID.t1] })],
    });
    const a = only(explain(f));
    assert.equal(a.routes.length, 1);
    assert.deepEqual(a.routes[0].steps, ["Shared through territory assignment with territory 'UK'", "Alice Smith is assigned to territory 'EMEA', which is above 'UK'"]);
    assert.equal(a.routes[0].access, "edit");
    assert.equal(a.mismatch, null);
    // the nearest territory above is named when the user has several
    const g = facts({ ...f, users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, territoryIds: [ID.t1, T3] })] });
    assert.match(only(explain(g)).routes[0].steps[1], /'EMEA', which is above 'UK'/);
    // a territory next to it (not above) gives nothing
    const h = facts({ ...f, users: [user(ID.alice, "Alice Smith", { sf: SF_NONE, territoryIds: [T3] })] });
    assert.deepEqual(only(explain(h)).routes, []);
    // the object permissions cap it like every other route
    const c = facts({ ...f, users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, territoryIds: [ID.t1], object: { sets: [PROFILE({ edit: false })] } })] });
    const cr = only(explain(c)).routes[0];
    assert.equal(cr.access, "edit");
    assert.equal(cr.effective, "view");
    assert.equal(cr.limited, true);
  });

  for (const object of ["Case", "Opportunity"]) {
    await test(`record access: ${object === "Case" ? "a" : "an"} ${object.toLowerCase()} is reached through an account shared with a territory below the user's territory`, () => {
      const many = object === "Case" ? "cases" : "opportunities";
      const f = acctFacts(object, {
        rows: [{ who: ID.gTerr, level: "Edit", cause: "Territory" }],
        groups: [grp(ID.gTerr, "Territory", "", ID.t2)],
        territories: terrTree(),
        users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, territoryIds: [ID.t1] }), user(ID.bob, "Bob Jones", { sf: SF_NONE, territoryIds: [T3] })],
      });
      const res = explain(f);
      const a = res.users[0];
      assert.equal(a.routes.length, 1);
      assert.deepEqual(a.routes[0].steps, [
        `The ${object.toLowerCase()} belongs to account 'Contoso (sample)'`,
        `The account is shared through territory assignment with territory 'UK', which gives edit access to the account's ${many}`,
        "Alice Smith is assigned to territory 'EMEA', which is above 'UK'",
      ]);
      assert.equal(a.mismatch, null);
      assert.deepEqual(res.users[1].routes, []);
      assert.equal(res.difference.items[0].missing[0], "Bob Jones is not assigned to territory 'UK' or one above it.");
      assert.match(res.difference.items[0].change[0], /Assigning Bob Jones to territory 'UK' \(or one above it\)/);
    });
  }

  await test("record access: an account in two territories gives a route for each one the user is in or above", () => {
    const rec = [{ id: ID.t2, cause: "Territory2AssignmentRule" }, { id: T4, cause: "Territory2AssignmentRule" }];
    // Alice is in UK (the record's territory) and above Scotland (also the record's territory): both routes, no share row needed
    const f = facts({ territories: terrTree(rec), shares: { available: true, rows: [] }, users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, territoryIds: [ID.t2] })] });
    const a = only(explain(f));
    assert.deepEqual(a.routes.map((r) => r.key).sort(), [`territory:${k15(ID.t2)}`, `territory:${k15(T4)}`].sort());
    assert.ok(a.routes.some((r) => r.steps.at(-1) === "Alice Smith is assigned to territory 'UK'"));
    assert.ok(a.routes.some((r) => r.steps.at(-1) === "Alice Smith is assigned to territory 'UK', which is above 'Scotland'"));
    // a share row to one territory does not hide the route for the other, and the same territory is not listed twice
    const g = facts({
      territories: terrTree(rec), groups: [grp(ID.gTerr, "Territory", "", T4)],
      shares: { available: true, rows: [{ who: ID.gTerr, level: "Read", cause: "Territory" }] },
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, territoryIds: [ID.t2] })],
    });
    const b = only(explain(g));
    assert.deepEqual(b.routes.map((r) => r.key).sort(), [`shareTerrAbove:${k15(ID.gTerr)}:Territory`, `territory:${k15(ID.t2)}`].sort());
    assert.equal(b.mismatch, null);
  });

  await test("record access: one user in the territory and one above it are compared by level, not called missing", () => {
    const f = facts({
      territories: terrTree(), groups: [grp(ID.gTerr, "Territory", "", ID.t2)],
      shares: { available: true, rows: [{ who: ID.gTerr, level: "Edit", cause: "Territory" }] },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, territoryIds: [ID.t2] }),
        user(ID.bob, "Bob Jones", { sf: SF_VIEW, territoryIds: [ID.t1], object: { sets: [PROFILE({ edit: false })] } }), // above, but cannot edit
      ],
    });
    const res = explain(f);
    const text = toPlainText(res);
    assert.doesNotMatch(text, /Bob Jones is not assigned to territory/);
    assert.equal(res.difference.items.length, 1);
    assert.match(res.difference.items[0].missing[0], /^Bob Jones has this route too, but Bob Jones's object permissions limit it to view access\.$/);
    // the other way round: the user above has the full level and the one inside is the one with less
    const g = facts({ ...f, users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, territoryIds: [ID.t1] }), user(ID.bob, "Bob Jones", { sf: SF_VIEW, territoryIds: [ID.t2], object: { sets: [PROFILE({ edit: false })] } })] });
    const d = explain(g).difference;
    assert.ok(d.items.every((i) => !/not assigned to territory/.test(i.missing.join(" "))), JSON.stringify(d.items));
    assert.equal(d.items.length, 1);
  });

  await test("record access: a user in an unrelated territory has no route, and the difference says 'or one above it'", () => {
    const f = facts({
      territories: terrTree(), groups: [grp(ID.gTerr, "Territory", "", ID.t2)],
      shares: { available: true, rows: [{ who: ID.gTerr, level: "Edit", cause: "Territory" }] },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, territoryIds: [ID.t2] }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE, territoryIds: [T3, T4] }), // APAC, and Scotland (below UK, not above it)
      ],
    });
    const res = explain(f);
    assert.deepEqual(res.users[1].routes, []);
    assert.equal(res.difference.items[0].missing[0], "Bob Jones is not assigned to territory 'UK' or one above it.");
    assert.equal(res.difference.items[0].change[0], "Assigning Bob Jones to territory 'UK' (or one above it) would change it.");
    // "and below" groups: the wording covers below and above
    const g = facts({ ...f, groups: [grp(ID.gTerr, "TerritoryAndSubordinates", "", ID.t2)], users: [f.users[0], user(ID.bob, "Bob Jones", { sf: SF_NONE, territoryIds: [T3] })] });
    assert.equal(explain(g).difference.items[0].missing[0], "Bob Jones is not assigned to territory 'UK', one below it or one above it.");
  });

  await test("record access: a role above a member of a territory the record is shared with is a route ('Manager of Territory Member')", () => {
    const f = facts({
      territories: terrTree(), groups: [grp(ID.gTerr, "Territory", "", ID.t2, true)],
      shares: { available: true, rows: [{ who: ID.gTerr, level: "Edit", cause: "Territory" }] },
      memberRoles: { [ID.gTerr]: { roles: [{ roleId: ID.low, example: "Mia Member", count: 3 }], users: 3, capped: false } },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, roleId: ID.top, roleName: "Sales Director" }), // no territory at all
        user(ID.bob, "Bob Jones", { sf: SF_NONE, roleId: ID.other, roleName: "France Rep" }),
        user(ID.carl, "Carl Brown", { sf: SF_EDIT, roleId: ID.low, roleName: "UK Rep", territoryIds: [ID.t2] }),
      ],
    });
    const res = explain(f, [ID.alice, ID.bob]);
    const a = res.users[0];
    const bossRoutes = a.routes.filter((r) => r.key.startsWith("shareBossTerr:")); // (Alice's role is also above the owner's: a different route)
    assert.equal(bossRoutes.length, 1);
    assert.deepEqual(bossRoutes[0].steps, [
      "Shared through territory assignment with territory 'UK'",
      "Member 'Mia Member' (role 'UK Rep') is assigned to territory 'UK'; 2 other members have a role below this user's too",
      "Alice Smith's role 'Sales Director' is above 'UK Rep' in the role hierarchy",
    ]);
    assert.equal(bossRoutes[0].access, "edit");
    assert.equal(a.mismatch, null);
    assert.deepEqual(res.users[1].routes, []);
    assert.match(res.difference.items.find((i) => /territory 'UK'/.test(i.route)).missing[0], /^Bob Jones is not assigned to territory 'UK', or to a territory above it, and has no role above the role of one of its members\.$/);
    // someone in the territory and someone whose role is above a member share one topic: compared by level
    const both = explain(f, [ID.alice, ID.carl]);
    assert.doesNotMatch(toPlainText(both), /is not assigned to territory/);
    // a role equal to the member's is not above it
    const same = explain(facts({ ...f, users: [user(ID.carl, "Carl Brown", { sf: SF_NONE, roleId: ID.low, roleName: "UK Rep" })] }));
    assert.deepEqual(same.users[0].routes, []);
    // a user who is also assigned above gets the territory route, not a second one
    const two = explain(facts({ ...f, users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, roleId: ID.top, roleName: "Sales Director", territoryIds: [ID.t1] })] }));
    assert.deepEqual(two.users[0].routes.map((r) => r.key).filter((x) => /^share/.test(x)), [`shareTerrAbove:${k15(ID.gTerr)}:Territory`]);
    // "and below" groups name the territories below it
    const sub = explain(facts({ ...f, groups: [grp(ID.gTerr, "TerritoryAndSubordinates", "", ID.t2, true)] }));
    assert.match(sub.users[0].routes.find((r) => r.key.startsWith("shareBossTerr:")).steps[1], /is assigned to territory 'UK' or one below it/);
    // a walk that was cut says so once
    const cut = explain(facts({ ...f, memberRoles: { [ID.gTerr]: { roles: [], users: 0, capped: true } } }), [ID.alice]);
    assert.equal(cut.notes.filter((n) => /also reaches the managers of their members, but it has many members/.test(n)).length, 1);
  });

  await test("record access: the reader walks the people assigned to a territory group the record is shared with", async () => {
    const tables = {
      members: [], groups: [],
      users: [{ Id: U5(40), Name: "Tia Terr", UserRoleId: ID.low }, { Id: U5(41), Name: "Sam Sub", UserRoleId: ID.mid }],
      terr: [{ Territory2Id: ID.t2, UserId: U5(40) }, { Territory2Id: T4, UserId: U5(41) }],
    };
    const tp = new Map([[ID.t1, null], [ID.t2, ID.t1], [T4, ID.t2]]);
    const only2 = await readMemberRoles(memberOrg(tables), [ID.gTerr], new Map(), tp, new Map([[ID.gTerr, { type: "Territory", relatedId: ID.t2 }]]));
    assert.deepEqual(only2[ID.gTerr].roles.map((r) => r.roleId), [ID.low]);
    const sub = await readMemberRoles(memberOrg(tables), [ID.gTerr], new Map(), tp, new Map([[ID.gTerr, { type: "TerritoryAndSubordinates", relatedId: ID.t2 }]]));
    assert.deepEqual(sub[ID.gTerr].roles.map((r) => r.roleId).sort(), [ID.low, ID.mid].sort());
  });

  await test("record access: an empty territory under a populated one: managers of the people above it get a route, and the example says where", async () => {
    // EMEA > UK > Scotland (empty, shared with); APAC is unrelated. Mia is assigned to UK only.
    const f = facts({
      territories: terrTree(), groups: [grp(ID.gTerr, "Territory", "", T4, true)],
      shares: { available: true, rows: [{ who: ID.gTerr, level: "Read", cause: "Territory" }] },
      memberRoles: { [ID.gTerr]: { roles: [{ roleId: ID.low, example: "Mia Member", terrId: ID.t2, count: 1 }], users: 1, capped: false } },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_VIEW, roleId: ID.top, roleName: "Sales Director" }), // no territory, role above Mia
        user(ID.bob, "Bob Jones", { sf: SF_NONE, roleId: ID.other, roleName: "France Rep" }), // role not above Mia
      ],
    });
    const res = explain(f, [ID.alice, ID.bob]);
    const r = res.users[0].routes.find((x) => x.key.startsWith("shareBossTerr:"));
    assert.ok(r, JSON.stringify(res.users[0].routes.map((x) => x.key)));
    assert.equal(r.access, "view");
    assert.equal(r.steps[1], "Member 'Mia Member' (role 'UK Rep') is assigned to territory 'UK', which is above 'Scotland'");
    assert.deepEqual(res.users[1].routes, []);
    assert.equal(res.difference.items.find((i) => /territory 'Scotland'/.test(i.route)).missing[0],
      "Bob Jones is not assigned to territory 'Scotland', or to a territory above it, and has no role above the role of one of its members.");
    // the other user: someone with that role shows the route is in their own facts, so no "lacks" line
    const alsoBoss = explain(facts({ ...f, users: [f.users[0], user(ID.carl, "Carl Brown", { sf: SF_VIEW, roleId: ID.top, roleName: "Sales Director" })] }), [ID.alice, ID.carl]);
    assert.doesNotMatch(toPlainText(alsoBoss), /is not assigned to territory/);
    // an example in the shared territory itself keeps the short wording
    const same = explain(facts({ ...f, memberRoles: { [ID.gTerr]: { roles: [{ roleId: ID.low, example: "Mia Member", terrId: T4, count: 1 }], users: 1, capped: false } } }), [ID.alice]);
    assert.equal(same.users[0].routes.find((x) => x.key.startsWith("shareBossTerr:")).steps[1], "Member 'Mia Member' (role 'UK Rep') is assigned to territory 'Scotland'");
    // an example from below ("and below" groups) says so
    const sub = explain(facts({ ...f, groups: [grp(ID.gTerr, "TerritoryAndSubordinates", "", ID.t2, true)], memberRoles: { [ID.gTerr]: { roles: [{ roleId: ID.low, example: "Mia Member", terrId: T4, count: 1 }], users: 1, capped: false } } }), [ID.alice]);
    assert.equal(sub.users[0].routes.find((x) => x.key.startsWith("shareBossTerr:")).steps[1], "Member 'Mia Member' (role 'UK Rep') is assigned to territory 'Scotland', which is below 'UK'");

    // the reader: people in the shared territory, in every territory above it and (and below) under it; not in an unrelated one
    const tables = {
      members: [], groups: [],
      users: [{ Id: U5(40), Name: "Mia Member", UserRoleId: ID.low }, { Id: U5(41), Name: "Pat Pacific", UserRoleId: ID.mid }],
      terr: [{ Territory2Id: ID.t2, UserId: U5(40) }, { Territory2Id: T3, UserId: U5(41) }],
    };
    const tp = new Map([[ID.t1, null], [ID.t2, ID.t1], [T4, ID.t2], [T3, null]]);
    const found = await readMemberRoles(memberOrg(tables), [ID.gTerr], new Map(), tp, new Map([[ID.gTerr, { type: "Territory", relatedId: T4 }]]));
    assert.deepEqual(found[ID.gTerr].roles.map((x) => [x.roleId, x.example, x.terrId]), [[ID.low, "Mia Member", ID.t2]]);
    assert.equal(found[ID.gTerr].capped, false);
  });

  await test("record access: two share rows to one territory group with two territory causes give two differently worded routes", () => {
    const f = facts({
      territories: terrTree(), groups: [grp(ID.gTerr, "Territory", "", T4, true)],
      shares: { available: true, rows: [{ who: ID.gTerr, level: "Edit", cause: "Territory" }, { who: ID.gTerr, level: "Edit", cause: "Territory2AssociationManual" }, { who: ID.gTerr, level: "Edit", cause: "Territory" }] },
      users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, territoryIds: [ID.t2] })],
    });
    const rs = explain(f, [ID.alice]).users[0].routes.filter((x) => x.key.startsWith("shareTerrAbove:"));
    assert.equal(rs.length, 2);
    assert.notEqual(rs[0].steps[0], rs[1].steps[0]);
    assert.ok(rs.some((x) => /^Shared through territory assignment with/.test(x.steps[0])));
    assert.ok(rs.some((x) => /^Shared through manual territory assignment .*with/.test(x.steps[0])));
  });

  await test("record access: reading a record shared with a territory group looks up who is assigned to it, and a role above them gets a route", async () => {
    const { api, log } = fakeOrg();
    const orig = api.query.bind(api);
    api.query = async (q, o) => {
      if (/FROM Territory2 WHERE/.test(q)) return { records: [{ Id: ID.t1, Name: "EMEA", ParentTerritory2Id: null }, { Id: ID.t2, Name: "UK", ParentTerritory2Id: ID.t1 }] };
      if (/FROM ObjectTerritory2Association/.test(q)) return { records: [] };
      if (/FROM AccountShare/.test(q)) return { records: [{ UserOrGroupId: ID.gTerr, AccountAccessLevel: "Edit", RowCause: "Territory" }] };
      if (/FROM Group WHERE Id IN \('00G000000000005AAA'\)/.test(q)) return { records: [{ Id: ID.gTerr, Name: "", DeveloperName: "", Type: "Territory", RelatedId: ID.t2, DoesIncludeBosses: true }] };
      if (/FROM UserTerritory2Association WHERE UserId/.test(q)) return { records: [] };
      if (/FROM UserTerritory2Association WHERE Territory2Id IN/.test(q)) return { records: [{ UserId: U5(40), Territory2Id: ID.t2 }] };
      if (/FROM User WHERE Id IN \('005000000000040AAA'\)/.test(q)) return { records: [{ Id: U5(40), Name: "Tia Terr", UserRoleId: ID.low }] };
      return orig(q, o);
    };
    const ctx = await readRecordContext(api, ID.rec);
    const f = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(f.memberRoles[ID.gTerr].roles[0].roleId, ID.low);
    const res = explain(f);
    const r = res.users[0].routes.find((x) => x.key.startsWith("shareBossTerr:"));
    assert.ok(r, JSON.stringify(res.users[0].routes.map((x) => x.key)));
    assert.match(r.steps[1], /Member 'Tia Terr' \(role 'UK Rep'\) is assigned to territory 'UK'/);
    assert.ok(log.every((l) => l.method === "GET"));
  });

  // ---------- a read that failed for a passing reason is tried again ----------

  /** An api whose get fails with the given errors, one after the other, then answers. */
  function flaky(errors) {
    const api = new SfApi({ apiHost: "test.example.com", sessionId: "sid", fetchImpl: async () => { throw new Error("unused"); } });
    let n = 0;
    api.get = async () => {
      api.calls++;
      if (n < errors.length) throw errors[n++];
      return { done: true, totalSize: 1, records: [{ Id: "x" }] };
    };
    return api;
  }
  const httpErr = (status, errorCode) => new SalesforceError(`HTTP ${status}`, { status, errorCode });
  const noWait = { delays: [0, 0], sleep: async () => {} };

  await test("record access: one 502 or a dropped connection is tried again and the answer is kept", async () => {
    for (const first of [httpErr(502), httpErr(503, "SERVER_UNAVAILABLE"), new TypeError("Failed to fetch")]) {
      const api = flaky([first]);
      const r = await withRetry(api, noWait).query("SELECT Id FROM Account");
      assert.deepEqual(r.records, [{ Id: "x" }]);
      assert.equal(api.calls, 2);
    }
    // through a whole read: a 502 on Salesforce's own answer is not shown to the person
    const { api } = fakeOrg();
    const real = api.get.bind(api);
    let failed = false;
    api.get = async (p) => { if (!failed && /UserRecordAccess/.test(decodeURIComponent(p))) { failed = true; throw httpErr(502); } return real(p); };
    const wrapped = withRetry(api, noWait);
    const ctx = await readRecordContext(wrapped, ID.rec);
    const facts2 = await readRecordAccess(wrapped, ctx, [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(failed, true);
    assert.equal(facts2.users[0].sf.edit, true);
    assert.ok(!facts2.notes.some((n) => /access answer/.test(n)), facts2.notes.join("\n"));
    assert.ok(!facts2.warnings.some((w) => /access answer/.test(w)), facts2.warnings.join(" | "));
  });

  await test("record access: a read that keeps failing is tried twice more, then left out with the usual note", async () => {
    const api = flaky([httpErr(502), httpErr(502), httpErr(502), httpErr(502)]);
    await assert.rejects(withRetry(api, noWait).query("SELECT Id FROM Account"), /HTTP 502/);
    assert.equal(api.calls, 3, "one try and two more");
    const { api: org } = fakeOrg();
    const real = org.get.bind(org);
    org.get = async (p) => { if (/UserRecordAccess/.test(decodeURIComponent(p))) throw httpErr(502); return real(p); };
    const wrapped = withRetry(org, noWait);
    const ctx = await readRecordContext(wrapped, ID.rec);
    const facts2 = await readRecordAccess(wrapped, ctx, [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(facts2.users[0].sf, null);
    assert.ok(facts2.notes.some((n) => /Salesforce's own access answer could not be read/.test(n)));
    assert.equal(explain(facts2).users[0].sfText, "Salesforce's answer could not be read");
  });

  await test("record access: an expired session, a bad request and query errors are never tried again", async () => {
    for (const err of [httpErr(401), httpErr(400, "INVALID_FIELD"), httpErr(400, "MALFORMED_QUERY"), httpErr(400, "INVALID_TYPE"), httpErr(403, "INSUFFICIENT_ACCESS"), httpErr(404, "NOT_FOUND"), httpErr(400, "SERVER_UNAVAILABLE"), httpErr(429, "SERVER_UNAVAILABLE")]) {
      const api = flaky([err, err]);
      await assert.rejects(withRetry(api, noWait).query("SELECT Id FROM Account"), (e) => e === err);
      assert.equal(api.calls, 1, `${err.status} ${err.errorCode || ""}`);
    }
    // the caller's api is left as it was, and the page wraps its own connection
    const api = flaky([]);
    const w = withRetry(api);
    assert.notEqual(w, api);
    assert.equal(Object.getPrototypeOf(w), api);
    const page = readFileSync(ext("tools/record-access/record-access.js"), "utf-8");
    assert.match(page, /withRetry\(new SfApi\(session\)\)/);
    assert.equal(readFileSync(ext("shared/sfconn.js"), "utf-8").includes("withRetry"), false, "the shared connection code is unchanged");
  });

  // ---------- "Why the difference" says the same as the person's card ----------

  await test("record access: a difference item held back by object permissions says so the same way as the card, on the page and in the copied text", () => {
    const f = facts({
      groups: [grp(ID.gUk, "Regular", "UK Sales"), grp(ID.gEmea, "Regular", "EMEA Sales")],
      shares: { available: true, rows: [{ who: ID.gUk, level: "Edit", cause: "Rule" }, { who: ID.gEmea, level: "Read", cause: "Rule" }] },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_VIEW, object: { sets: [PROFILE({ edit: false })] }, memberOf: [{ groupId: ID.gUk, memberId: ID.alice }, { groupId: ID.gEmea, memberId: ID.alice }] }),
        user(ID.bob, "Bob Jones", { sf: SF_NONE }),
      ],
    });
    const res = explain(f);
    const [lim, plain] = [res.difference.items.find((i) => /UK Sales/.test(i.route)), res.difference.items.find((i) => /EMEA Sales/.test(i.route))];
    assert.equal(lim.limited, true);
    assert.equal(lim.effective, "view");
    assert.equal(givesText(lim), "Would give edit access, limited to view by object permissions");
    assert.equal(plain.limited, false);
    assert.equal(givesText(plain), "Gives view access");
    // the card words it the same way
    const card = res.users[0].routes.find((r) => /UK Sales/.test(r.summary));
    assert.equal(`Would give ${card.access} access, limited to ${card.effective} by object permissions`, givesText(lim));
    const text = toPlainText(res);
    assert.match(text, /UK Sales.*\(would give edit access, limited to view by object permissions\)/);
    assert.match(text, /EMEA Sales.*\(gives view access\)/);
    // an unknown level says nothing new
    assert.equal(givesText({ gives: null, limited: false }), "");
    // the page uses the same words
    const page = readFileSync(ext("tools/record-access/record-access.js"), "utf-8");
    assert.match(page, /givesText\(it\)/);
    assert.ok(!/`Gives \$\{it\.gives\}`/.test(page));
  });

  // ---------- Salesforce's reason label next to our wording ----------

  await test("record access: routes Salesforce words as 'Manager of ...' carry its label on the page model and in the copied text", () => {
    // 1. a user assigned to a territory above one the record is shared with (shareTerrAbove)
    const fAbove = facts({
      territories: terrTree(), groups: [grp(ID.gTerr, "Territory", "", ID.t2)],
      shares: { available: true, rows: [{ who: ID.gTerr, level: "Read", cause: "Territory" }] },
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, territoryIds: [ID.t1] }), user(ID.bob, "Bob Jones", { sf: SF_NONE })],
    });
    const above = explain(fAbove, [ID.alice, ID.bob]);
    const rAbove = above.users[0].routes.find((r) => r.key.startsWith("shareTerrAbove:"));
    assert.equal(rAbove.sfLabel, "Manager of Territory Member");
    assert.match(toPlainText(above), /Route 1 \(gives view access; Salesforce: Manager of Territory Member\):/);
    assert.equal(above.difference.items.find((i) => /territory/i.test(i.route)).sfLabel, "Manager of Territory Member");
    assert.match(toPlainText(above), /\(Salesforce: Manager of Territory Member\)/);
    // 2. a role above someone who gets a territory's access (shareBossTerr)
    const fBoss = facts({
      territories: terrTree(), groups: [grp(ID.gTerr, "Territory", "", T4, true)],
      shares: { available: true, rows: [{ who: ID.gTerr, level: "Read", cause: "Territory" }] },
      memberRoles: { [ID.gTerr]: { roles: [{ roleId: ID.low, example: "Mia Member", terrId: ID.t2, count: 1 }], users: 1, capped: false } },
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, roleId: ID.top, roleName: "Sales Director" })],
    });
    const boss = explain(fBoss, [ID.alice]);
    assert.equal(boss.users[0].routes.find((r) => r.key.startsWith("shareBossTerr:")).sfLabel, "Manager of Territory Member");
    // 3. a public group that also reaches managers (shareBossGroup)
    const fGroup = facts({
      shares: { available: true, rows: [{ who: ID.gBosses, level: "Edit", cause: "Rule" }] },
      groups: [grp(ID.gBosses, "Regular", "Field Teams", null, true)],
      memberRoles: { [ID.gBosses]: { roles: [{ roleId: ID.mid, example: "Max Mid", count: 1 }], users: 1, capped: false } },
      users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, roleId: ID.top, roleName: "Sales Director" })],
    });
    const grpRes = explain(fGroup, [ID.alice]);
    const rGroup = grpRes.users[0].routes.find((r) => r.key.startsWith("shareBossGroup:"));
    assert.equal(rGroup.sfLabel, "Manager of Group Member");
    assert.match(toPlainText(grpRes), /Route \d \(gives edit access; Salesforce: Manager of Group Member\):/);
    // 4. the role above the account owner's role, for a case (acct:ownerRole)
    const fAcct = acctFacts("Case", {
      owner: { id: ID.maria, name: "Maria Keller", roleId: ID.low, level: "Read" },
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, roleId: ID.top, roleName: "Sales Director" })],
    });
    const acctRes = explain(fAcct, [ID.alice]);
    assert.equal(acctRes.users[0].routes.find((r) => r.key === "acct:ownerRole").sfLabel, "Manager of User");
    assert.match(toPlainText(acctRes), /Salesforce: Manager of User/);
    // the same kinds of route through the account's rows carry the label too
    assert.equal(sfLabelFor("acct:shareBossTerr:0MI000000000004:Territory"), "Manager of Territory Member");
    assert.equal(sfLabelFor("acct:shareBossGroup:00G1:Rule"), "Manager of Group Member");
    assert.equal(sfLabelFor("acct:shareTerrAbove:00G1:Territory"), "Manager of Territory Member");
  });

  await test("record access: 'Manager of User' on the account shared with a user above whom our user's role is; 'Manager of Queue Member' on the owner queue route", async () => {
    // the account is shared with a specific user whose role is below Alice's
    const aliceTop = user(ID.alice, "Alice Smith", { sf: SF_VIEW, roleId: ID.top, roleName: "Sales Director" });
    const fAcct = acctFacts("Case", {
      rows: [{ who: ID.bob, level: "Read", cause: "Manual" }],
      shareUsers: [{ id: ID.bob, name: "Bob Jones", roleId: ID.low }],
      users: [aliceTop],
    });
    const res = explain(fAcct, [ID.alice]);
    const r = res.users[0].routes.find((x) => x.key.startsWith("acct:shareBoss:"));
    assert.ok(r && r.detail.whoId && r.detail.acct, JSON.stringify(res.users[0].routes.map((x) => x.key)));
    assert.equal(r.sfLabel, "Manager of User");
    assert.match(toPlainText(res), /Route \d \(gives view access; Salesforce: Manager of User\):/);
    // the record-level share to a user, with the same role order, is not confirmed: no tag
    const fRec = facts({
      shares: { available: true, rows: [{ who: ID.carl, level: "Read", cause: "Manual" }] },
      shareUsers: [{ id: ID.carl, name: "Carl Brown", roleId: ID.low }],
      users: [aliceTop],
    });
    const recRes = explain(fRec, [ID.alice]);
    const rr = recRes.users[0].routes.find((x) => x.key.startsWith("shareBoss:"));
    assert.ok(rr && rr.detail.whoId && !rr.detail.acct);
    assert.equal(rr.sfLabel, null);
    // a share to a role group, with our user's role above it: not confirmed either
    const fRole = facts({
      groups: [grp(ID.gUk, "Role", "UK Rep", ID.low)],
      shares: { available: true, rows: [{ who: ID.gUk, level: "Read", cause: "Rule" }] },
      users: [aliceTop],
    });
    const roleRes = explain(fRole, [ID.alice]);
    const rg = roleRes.users[0].routes.find((x) => x.key.startsWith("shareBoss:"));
    assert.ok(rg && rg.detail.group && !rg.detail.whoId, JSON.stringify(roleRes.users[0].routes.map((x) => x.key)));
    assert.equal(rg.sfLabel, null);
    for (const t of [toPlainText(roleRes), toPlainText(recRes)]) assert.ok(!/[;(]\s*Salesforce: /.test(t), "no label tag");
    // the same role group through the account's rows: no tag
    const fAcctRole = acctFacts("Case", { rows: [{ who: ID.gUk, level: "Read", cause: "Rule" }], groups: [grp(ID.gUk, "Role", "UK Rep", ID.low)], users: [aliceTop] });
    const ar = explain(fAcctRole, [ID.alice]).users[0].routes.find((x) => x.key.startsWith("acct:shareBoss:"));
    assert.ok(ar && ar.detail.group);
    assert.equal(ar.sfLabel, null);
    // the label lookup in one place: by key and detail
    assert.equal(sfLabelFor("acct:shareBoss:005:Manual", { type: "shareBoss", whoId: "005", acct: true }), "Manager of User");
    assert.equal(sfLabelFor("acct:shareBoss:005:Manual"), null);
    assert.equal(sfLabelFor("shareBoss:005:Manual", { type: "shareBoss", whoId: "005" }), null);
    // the owner queue: role above a member of the queue
    const rec = { ...facts().record, ownerId: ID.gQueue, ownerKind: "queue", ownerName: "Support Queue", ownerRoleId: null };
    const tables = { members: [{ GroupId: ID.gQueue, UserOrGroupId: U5(30) }], groups: [], users: [{ Id: U5(30), Name: "Quinn Queue", UserRoleId: ID.low }], terr: [] };
    const roleParent = new Map([[ID.top, null], [ID.mid, ID.top], [ID.low, ID.mid]]);
    const found = await readMemberRoles(memberOrg(tables), [ID.gQueue], roleParent, new Map());
    const fq = facts({
      record: rec, groups: [grp(ID.gQueue, "Queue", "Support Queue")], memberRoles: found,
      users: [user(ID.alice, "Alice Smith", { sf: SF_ALL, roleId: ID.top, roleName: "Sales Director" })],
    });
    const qRes = explain(fq, [ID.alice]);
    assert.equal(qRes.users[0].routes.find((x) => x.key === "ownerQueueBoss").sfLabel, "Manager of Queue Member");
    assert.match(toPlainText(qRes), /Salesforce: Manager of Queue Member/);
  });

  await test("record access: a route kind Salesforce's label is not known for shows no label", () => {
    const f = facts({
      groups: [grp(ID.gUk, "Regular", "UK Sales")],
      shares: { available: true, rows: [{ who: ID.gUk, level: "Edit", cause: "Rule" }] },
      users: [
        user(ID.alice, "Alice Smith", { sf: SF_EDIT, roleId: ID.mid, roleName: "UK Manager", memberOf: [{ groupId: ID.gUk, memberId: ID.alice }] }),
        user(ID.maria, "Maria Keller", { sf: SF_ALL, roleId: ID.low, roleName: "UK Rep" }),
      ],
    });
    const res = explain(f, [ID.alice, ID.maria]);
    const keys = res.users.flatMap((u) => u.routes.map((r) => r.key));
    assert.ok(keys.includes("owner") && keys.some((x) => x.startsWith("share:")) && keys.includes("ownerRole"), keys.join(", "));
    for (const u of res.users) for (const r of u.routes) assert.equal(r.sfLabel, null, r.key);
    assert.ok(!/Salesforce: /.test(toPlainText(res)));
    for (const key of ["owner", "ownerRole", "share:00G1:Rule", "shareBoss:00G1:Rule", "acct:owner", "acct:share:00G1:Rule", "territory:0MI1", "owd", "parent", "objectAll"]) assert.equal(sfLabelFor(key), null, key);
  });

  await test("record access: the page shows the label with textContent, small and quiet", () => {
    const page = readFileSync(ext("tools/record-access/record-access.js"), "utf-8");
    assert.match(page, /const sfLabelNode = .*el\("span", \{ class: "sf-label".*text: `Salesforce: \$\{label\}`/);
    assert.equal((page.match(/const sfLabelNode = /g) || []).length, 1);
    assert.equal((page.match(/sfLabelNode\(/g) || []).length, 2, "used on a route card and on a difference item");
    assert.match(readFileSync(ext("tools/record-access/record-access.css"), "utf-8"), /\.sf-label \{[^}]*color: var\(--muted\)/);
  });

  // ---------- reads run together, and what is kept for the page session ----------

  /** The fake org, with every request taking a few milliseconds, counting how many are on their way at once. */
  function slowOrg(opts) {
    const org = fakeOrg(opts);
    const orig = org.api.fetch;
    const flight = { now: 0, max: 0 };
    org.api.fetch = async (url, o) => {
      flight.now++;
      flight.max = Math.max(flight.max, flight.now);
      await new Promise((r) => setTimeout(r, 4));
      try { return await orig(url, o); } finally { flight.now--; }
    };
    return { ...org, flight };
  }
  const BOTH = [{ id: ID.alice, name: "Alice Smith" }, { id: ID.alice, name: "Alice Smith" }];

  await test("record access: reads run together, never more than the cap at once", async () => {
    const { api, flight } = slowOrg();
    const ctx = await readRecordContext(api, ID.rec);
    flight.max = 0;
    await readRecordAccess(api, ctx, BOTH);
    assert.ok(flight.max > 1, `reads overlapped (most at once: ${flight.max})`);
    assert.ok(flight.max <= MAX_IN_FLIGHT, `no more than ${MAX_IN_FLIGHT} at once (most at once: ${flight.max})`);
    // the limiter on its own
    let now = 0, max = 0;
    const base = { get: async () => { now++; max = Math.max(max, now); await new Promise((r) => setTimeout(r, 2)); now--; return 1; } };
    const lim = withLimit(base, 3);
    const results = await Promise.all(Array.from({ length: 20 }, () => lim.get("/x")));
    assert.equal(results.length, 20);
    assert.equal(max, 3);
    assert.equal(withLimit(lim, 1), lim, "an api that is already limited is not limited again");
    // a failing read gives its place back
    const bad = withLimit({ get: async () => { throw new Error("no"); } }, 1);
    await assert.rejects(bad.get("/x"), /no/);
    await assert.rejects(bad.get("/x"), /no/);
  });

  await test("record access: the answer is the same as one read after another, notes and warnings in the same order", async () => {
    for (const failOn of [[], [/FROM AccountShare/, /FROM UserRecordAccess/], [/FROM UserRole/]]) {
      const a = fakeOrg({ failOn: [...failOn] });
      const b = fakeOrg({ failOn: [...failOn] });
      const ctxA = await readRecordContext(a.api, ID.rec);
      const ctxB = await readRecordContext(b.api, ID.rec);
      const together = await readRecordAccess(a.api, ctxA, [{ id: ID.alice, name: "Alice Smith" }]);
      const oneByOne = await readRecordAccess(withLimit(b.api, 1), ctxB, [{ id: ID.alice, name: "Alice Smith" }]);
      const byJson = (x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y));
      const norm = (f) => ({ ...f, groups: [...f.groups].sort(byJson), users: f.users.map((u) => ({ ...u, memberOf: [...u.memberOf].sort(byJson) })) });
      assert.deepEqual(norm(together), norm(oneByOne));
      assert.deepEqual(together.notes, oneByOne.notes);
      assert.deepEqual(together.warnings, oneByOne.warnings);
      assert.deepEqual(explain(together), explain(oneByOne));
      // the same set of reads, whatever the order
      const qs = (l) => l.filter((x) => x.q).map((x) => x.q).sort();
      assert.deepEqual(qs(a.log), qs(b.log));
    }
  });

  await test("record access: a failed run tells no progress after it ended; a good run still does", async () => {
    // The user read fails at once while the other reads are still under way.
    const { api } = slowOrg({ failOn: [/FROM User WHERE Id = /] });
    const ctx = await readRecordContext(api, ID.rec);
    const seen = [];
    let ended = false;
    const late = [];
    await assert.rejects(readRecordAccess(api, ctx, BOTH, { progress: (t) => { seen.push(t); if (ended) late.push(t); } }));
    ended = true;
    await new Promise((r) => setTimeout(r, 120)); // let the reads that were still going finish
    assert.deepEqual(late, [], `no progress after the failure: ${late.join(" | ")}`);
    // a later good run shows progress up to the end
    const ok = slowOrg();
    const ctx2 = await readRecordContext(ok.api, ID.rec);
    const good = [];
    await readRecordAccess(ok.api, ctx2, BOTH, { progress: (t) => good.push(t) });
    assert.equal(good[0], "Reading… (0 of 10)");
    assert.equal(good[good.length - 1], "Reading… (10 of 10)");
  });

  await test("record access: two users are read together and each gets their own facts", async () => {
    const { api, flight } = slowOrg();
    const ctx = await readRecordContext(api, ID.rec);
    flight.max = 0;
    const f = await readRecordAccess(api, ctx, BOTH);
    assert.equal(f.users.length, 2);
    assert.ok(f.users.every((u) => u.sf?.edit === true));
    assert.ok(flight.max >= 4, `both users' reads were under way together (${flight.max})`);
  });

  await test("record access: a second Explain on the same record reads only the user-specific parts; another record reads its facts again", async () => {
    const { api, log } = fakeOrg();
    const ctx = await readRecordContext(api, ID.rec);
    const cache = createReadCache();
    const count = (re) => log.filter((l) => re.test(l.q || "")).length;
    const first = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.equal(count(/FROM UserRole WHERE PortalType = 'None'/), 1);
    assert.equal(count(/FROM Territory2 /), 1);
    assert.equal(count(/FROM AccountShare/), 1);
    const permCounts = count(/COUNT\(\) FROM ObjectPermissions WHERE SobjectType = 'Account'/);
    assert.equal(permCounts, 1);
    const userReads = count(/FROM UserRecordAccess/);
    const second = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.equal(count(/FROM UserRole WHERE PortalType = 'None'/), 1, "roles are kept");
    assert.equal(count(/FROM Territory2 /), 2, "this fake org has no territories, so that read failed and is asked again (a failure is never kept)");
    assert.equal(count(/FROM AccountShare/), 1, "the account's sharing is kept");
    assert.equal(count(/COUNT\(\) FROM ObjectPermissions WHERE SobjectType = 'Account'/), 1, "the permission count is kept");
    assert.equal(count(/FROM UserRecordAccess/), userReads + 1, "the user's own answer is read again");
    assert.deepEqual(explain(second), explain(first));
    // what is kept cannot be changed from outside
    first.roles.push({ id: "x", parentId: null, name: "Added" });
    first.shares.rows.length = 0;
    const third = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.ok(!third.roles.some((r) => r.id === "x"));
    // another record: its facts are read again, the org-wide lists are not
    const other = { ...ctx, record: { ...ctx.record, id: "001000000000009AAA" } };
    await readRecordAccess(api, other, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.equal(count(/FROM AccountShare/), 2);
    assert.equal(count(/FROM UserRole WHERE PortalType = 'None'/), 1);
    // the page empties the record's facts when the record changes
    clearRecordFacts(cache);
    await readRecordAccess(api, other, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.equal(count(/FROM AccountShare/), 3);
    assert.equal(count(/FROM UserRole WHERE PortalType = 'None'/), 1);
    // nothing is kept when no cache is given
    await readRecordAccess(api, other, [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(count(/FROM UserRole WHERE PortalType = 'None'/), 2);
  });

  await test("record access: facts kept from an earlier Explain are marked with when they were first read; reading again removes the mark", async () => {
    const { api } = fakeOrg();
    const ctx = await readRecordContext(api, ID.rec);
    const cache = createReadCache();
    const pickA = [{ id: ID.alice, name: "Alice Smith" }];
    const before = Date.now();
    const first = await readRecordAccess(api, ctx, pickA, { cache });
    const after = Date.now();
    assert.ok(!first.kept, "the first Explain read everything just now");
    const second = await readRecordAccess(api, ctx, pickA, { cache });
    assert.ok(second.kept && typeof second.kept.at === "number");
    assert.ok(second.kept.at >= before && second.kept.at <= after, "the time of the first read");
    const third = await readRecordAccess(api, ctx, pickA, { cache });
    assert.equal(third.kept.at, second.kept.at, "still the first read's time");
    // reading again (the page clears the record's facts)
    clearRecordFacts(cache);
    const fourth = await readRecordAccess(api, ctx, pickA, { cache });
    assert.ok(!fourth.kept);
    assert.ok((await readRecordAccess(api, ctx, pickA, { cache })).kept, "and the facts read just now are kept again");
    // a new record starts afresh too
    const other = { ...ctx, record: { ...ctx.record, id: "001000000000009AAA" } };
    assert.ok(!(await readRecordAccess(api, other, pickA, { cache })).kept);
    // nothing in the facts but the marker differs
    const { kept, ...rest } = second;
    assert.deepEqual(rest, first);
    // no cache: never a marker
    assert.ok(!(await readRecordAccess(api, ctx, pickA)).kept);
  });

  await test("record access: the page shows one quiet line for kept facts, with a link-style button to read again", () => {
    const page = readFileSync(ext("tools/record-access/record-access.js"), "utf-8");
    assert.match(page, /facts\.kept\?\.at/);
    assert.match(page, /el\("button", \{ class: "link", text: "Read it again", onclick: readAgain \}\)/);
    assert.match(page, /function readAgain\(\) \{\s*state\.cache = createReadCache\(\);\s*run\(\{ again: true \}\);/);
    assert.match(page, /Not everything here was read just now\. Who this record is shared with, and the sharing and restriction rules, may date from \$\{time\}, and the role and territory lists may be older\./);
    assert.match(page, /toLocaleTimeString\(\[\], \{ hour: "2-digit", minute: "2-digit" \}\)/);
    assert.match(readFileSync(ext("tools/record-access/record-access.html"), "utf-8"), /<p class="hint kept" id="kept" hidden><\/p>/);
  });

  await test("record access: a read that failed is not kept; the next Explain tries it again and the note goes away", async () => {
    const failOn = [/FROM AccountShare/, /FROM UserRole WHERE PortalType = 'None'/];
    const { api, log } = fakeOrg({ failOn });
    const ctx = await readRecordContext(api, ID.rec);
    const cache = createReadCache();
    const count = (re) => log.filter((l) => re.test(l.q || "")).length;
    const bad = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.ok(bad.notes.some((n) => /^Roles could not be read/.test(n)));
    assert.ok(bad.notes.some((n) => /^The account's sharing rows could not be read/.test(n)) || bad.notes.some((n) => /^The record's sharing rows could not be read/.test(n)), bad.notes.join("\n"));
    assert.equal(bad.roles.length, 0);
    failOn.length = 0; // the org answers now
    const good = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.equal(count(/FROM UserRole WHERE PortalType = 'None'/), 2, "the failed read was tried again");
    assert.equal(good.roles.length, 3);
    assert.equal(good.notes.filter((n) => /could not be read/.test(n)).length, 0, good.notes.join("\n"));
    assert.equal(good.shares.rows.length, 2);
    // and now that it worked it is kept
    await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.equal(count(/FROM UserRole WHERE PortalType = 'None'/), 2);
  });

  await test("record access: progress counts up to the end and never goes back", async () => {
    const { api } = slowOrg();
    const ctx = await readRecordContext(api, ID.rec);
    const seen = [];
    await readRecordAccess(api, ctx, BOTH, { progress: (t) => seen.push(t) });
    const nums = seen.map((t) => t.match(/^Reading… \((\d+) of (\d+)\)$/)).map((m) => (assert.ok(m, "plain wording"), [Number(m[1]), Number(m[2])]));
    assert.deepEqual(nums[0], [0, 10]);
    assert.deepEqual(nums.at(-1), [10, 10]);
    for (let i = 1; i < nums.length; i++) assert.ok(nums[i][0] === nums[i - 1][0] + 1 && nums[i][1] === 10);
  });

  await test("record access: the page keeps what it read in memory only and empties the record's facts for a new record", () => {
    const page = readFileSync(ext("tools/record-access/record-access.js"), "utf-8");
    assert.match(page, /cache: createReadCache\(\)/);
    assert.match(page, /clearRecordFacts\(state\.cache\)/);
    assert.match(page, /cache: state\.cache/);
    const read = readFileSync(ext("tools/record-access/record-access-read.js"), "utf-8");
    const storage = /chrome\.storage|localStorage|sessionStorage|indexedDB/;
    assert.ok(!storage.test(read), "nothing is written to browser storage");
    assert.ok(!storage.test(page));
  });

  await test("record access: a failed run (such as Read it again) takes the earlier result away and says so next to the error; a good run clears it", async () => {
    // Run the real page against a tiny fake page and the fake org (dev-server mode), then break the network.
    const nodes = {};
    const mk = () => {
      const n = { hidden: false, disabled: false, textContent: "", value: "", children: [], handlers: {}, attrs: {} };
      n.addEventListener = (t, f) => { (n.handlers[t] ||= []).push(f); };
      n.append = (...c) => { n.children.push(...c); };
      n.replaceChildren = (...c) => { n.children = c; n.textContent = ""; };
      n.setAttribute = (k, v) => { n.attrs[k] = v; };
      n.removeAttribute = () => {};
      n.getAttribute = (k) => n.attrs[k] ?? null;
      n.after = () => {};
      n.focus = n.select = n.scrollIntoView = () => {};
      n.querySelector = () => mk();
      n.querySelectorAll = () => [];
      return n;
    };
    const textOf = (n) => (typeof n === "string" ? n : n instanceof Object && n.children ? (n.textContent || "") + n.children.map(textOf).join("") : String(n?.data ?? ""));
    const saved = {};
    const set = (k, v) => { saved[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); };
    const { api } = fakeOrg();
    let down = false;
    let offline = false;
    const clipboard = [];
    class FakeNode {}
    set("Node", FakeNode);
    set("location", { search: `?dev=1&record=${ID.rec}&a=${ID.alice}`, host: "127.0.0.1:8766", origin: "http://127.0.0.1:8766", protocol: "http:", port: "8766" });
    set("navigator", { userAgent: "test", clipboard: { writeText: async (t) => { clipboard.push(t); } } });
    set("document", {
      title: "", activeElement: null,
      querySelector: (s) => (nodes[s] ||= mk()),
      querySelectorAll: () => [],
      getElementById: () => null,
      createTextNode: (data) => ({ data }),
      createElement: () => {
        const n = mk();
        Object.setPrototypeOf(n, FakeNode.prototype);
        return n;
      },
    });
    set("fetch", async (url, opts) => {
      if (/^http:\/\/127\.0\.0\.1:8766\/sf/.test(url)) {
        if (offline === "bug") throw new TypeError("Cannot read properties of undefined (reading 'x')");
        if (offline) throw new TypeError("Failed to fetch");
        if (down) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: "RAW_TEST_FAILURE connection lost", errorCode: "TEST" }]) };
        if (/FROM%20Organization/.test(url)) return { ok: true, status: 200, text: async () => JSON.stringify({ done: true, totalSize: 1, records: [{ Id: "00D000000000001AAA", Name: "Test Org", IsSandbox: true }] }) };
        return api.fetch(url.replace("http://127.0.0.1:8766/sf", "https://test.example.com"), opts);
      }
      throw new Error("no network in tests");
    });
    try {
      await import(`../tools/record-access/record-access.js?failed-run`);
      const ready = async (f) => { const end = Date.now() + 15000; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 10)); assert.ok(f(), "page did not get ready"); };
      await ready(() => nodes["#explain"]?.disabled === false && nodes["#recordCard"]?.children.length);
      const click = async (sel) => { for (const h of nodes[sel].handlers.click || []) await h({}); };
      const idle = async () => { await ready(() => !nodes["#explain"]?.disabled); };
      const keptButton = () => nodes["#kept"].children.find((c) => c && c.handlers?.click);
      const errorText = () => textOf(nodes["#error"]);

      await click("#explain"); await idle();
      assert.equal(nodes["#results"].hidden, false, "first Explain shows a result");
      assert.equal(nodes["#error"].hidden, true);
      const firstVerdict = nodes["#verdict"].textContent;
      assert.ok(firstVerdict);
      await click("#explain"); await idle();
      assert.equal(nodes["#kept"].hidden, false, "the second Explain says the sharing facts were kept");
      assert.ok(keptButton(), "with a Read it again button");

      down = true;
      for (const h of keptButton().handlers.click) h({}); // Read it again, and the read fails
      await idle();
      assert.equal(nodes["#results"].hidden, true, "the earlier result is gone");
      assert.equal(nodes["#error"].hidden, false);
      assert.match(errorText(), /earlier result was taken away/);
      assert.match(errorText(), /Technical details/);
      assert.match(errorText(), /RAW_TEST_FAILURE/, "raw text is under Technical details");
      clipboard.length = 0;
      await click("#copy");
      assert.equal(clipboard.length, 0, "nothing stale is copied");

      down = false;
      await click("#explain"); await idle();
      assert.equal(nodes["#results"].hidden, false, "a good run shows a result again");
      assert.equal(nodes["#error"].hidden, true, "and the error is gone");
      assert.equal(nodes["#verdict"].textContent, firstVerdict);

      // a failed Explain with a result on screen does the same
      down = true;
      await click("#explain"); await idle();
      assert.equal(nodes["#results"].hidden, true);
      assert.match(errorText(), /earlier result was taken away/);
      // and one that fails with no result on screen has no earlier result to mention
      await click("#explain"); await idle();
      assert.equal(nodes["#results"].hidden, true);
      assert.equal(nodes["#error"].hidden, false);
      assert.doesNotMatch(errorText(), /earlier result/);

      // the network drops (fetch itself rejects): plain words, a Technical details fold, and sentences that do not run together
      down = false;
      await click("#explain"); await idle();
      assert.equal(nodes["#results"].hidden, false);
      offline = true;
      await click("#explain"); await idle();
      assert.equal(nodes["#results"].hidden, true);
      const net = errorText();
      assert.match(net, /Could not reach the org\. Check your connection/);
      assert.match(net, /cannot be mistaken for a new one\. Click Find out why to try again\./);
      assert.match(net, /Technical details/);
      assert.match(net, /Failed to fetch/, "raw text is under Technical details");
      assert.doesNotMatch(net, /Failed to fetch(?:The|Could)/);
      assert.doesNotMatch(net, /try again\.The/);
      assert.equal(nodes["#error"].children[0], "Could not reach the org. Check your connection, or reload the Salesforce tab and try again. The earlier result was taken away, so it cannot be mistaken for a new one. Click Find out why to try again.");
      // the same failure with nothing on screen has no earlier-result sentence
      await click("#explain"); await idle();
      const net2 = errorText();
      assert.match(net2, /Could not reach the org\./);
      assert.match(net2, /Technical details/);
      assert.doesNotMatch(net2, /earlier result/);
      // a TypeError that is not a network failure (a bug in our own code) is not reported as "could not reach the org"
      offline = "bug";
      await click("#explain"); await idle();
      assert.equal(nodes["#error"].hidden, false);
      assert.doesNotMatch(errorText(), /Could not reach the org/);
      assert.match(errorText(), /Cannot read properties of undefined/);
    } finally {
      for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
    }
  });

  // ---------- an answer belongs to the record and the users on screen (issue 363) ----------

  const REC_B = "001000000000009AAA";
  const PEOPLE = [{ id: ID.alice, name: "Alice Smith" }, { id: ID.bob, name: "Bob Jones" }];
  const userRow = (p) => ({ Id: p.id, Name: p.name, Username: `${p.name.split(" ")[0].toLowerCase()}@example.invalid`, IsActive: true, UserType: "Standard", Profile: { Name: "Standard User" }, UserRoleId: ID.mid, UserRole: { Name: "UK Manager" } });
  const RULES_XML = '<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata"><soapenv:Body><readMetadataResponse><result><records><fullName>Account</fullName></records></result></readMetadataResponse></soapenv:Body></soapenv:Envelope>';

  /** The real page (dev-server mode) against the fake org, with two records and two users. `hold(re)` keeps every read whose
   *  query or address matches waiting until `release()` (or `release("fail")`); `sent(re)` counts the reads made. */
  async function realPage(body, { search = `?dev=1&record=${ID.rec}`, before } = {}) {
    const org = fakeOrg();
    const sent = [];
    const holds = [];
    const org2 = { owner: "Maria Keller" }; // what a test changes in the "org" between two reads
    let flying = 0;
    const hold = (re) => {
      let open;
      const h = { re, waiting: new Promise((r) => { open = r; }), reached: 0 };
      h.release = (how) => { h.fail = how === "fail"; holds.splice(holds.indexOf(h), 1); open(); };
      holds.push(h);
      return h;
    };
    const answer = (records) => ({ ok: true, status: 200, text: async () => JSON.stringify({ done: true, totalSize: records.length, records }) });
    const own = (q) => {
      if (org2.noAccess?.test(q)) return [{ RecordId: ID.rec, HasReadAccess: false, HasEditAccess: false, HasDeleteAccess: false, HasTransferAccess: false, HasAllAccess: false, MaxAccessLevel: "None" }];
      if (/FROM Organization/.test(q)) return [{ Id: "00D000000000001AAA", Name: "Test Org", IsSandbox: true }];
      if (q.includes(`FROM Account WHERE Id = '${REC_B}'`)) return [{ Id: REC_B, Name: "Fabrikam (sample)", OwnerId: ID.maria }];
      if (/FROM User WHERE Id = '005000000000003AAA'/.test(q)) return [{ Name: org2.owner, UserRoleId: ID.low }];
      if (/FROM User WHERE Id = '005000000000002AAA'/.test(q)) return [userRow(PEOPLE[1])];
      if (/FROM User WHERE \(Name LIKE/.test(q)) return PEOPLE.filter((p) => p.name.includes(q.match(/LIKE '%(\w+)%'/)[1])).map(userRow);
      if (/FROM User WHERE Name = /.test(q)) return [];
      return null;
    };
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => {
      const u = new URL(url);
      const q = u.searchParams.get("q") || u.pathname + u.search;
      sent.push(q);
      let failed = false;
      for (const h of holds.filter((x) => x.re.test(q))) { h.reached++; await h.waiting; failed ||= h.fail; }
      flying++;
      try {
        if (failed) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: "RAW_HELD_FAILURE", errorCode: "TEST" }]) };
        if (u.pathname.startsWith("/sfmeta/")) return { ok: true, status: 200, text: async () => RULES_XML };
        const mine = own(q);
        if (mine) return answer(mine);
        return await org.api.fetch(url.replace("http://127.0.0.1:1/sf", "https://test.example.com"), opts);
      } finally { flying--; }
    };
    try {
      before?.(hold);
      await wholePage(pathToFileURL(ext("tools", "record-access", "record-access.js")).href, search, async ({ $ }) => {
        const tick = () => new Promise((r) => setTimeout(r, 5));
        /** Every read that is not held has been answered, and what followed from it has run. */
        const settle = async () => { for (let calm = 0; calm < 6; await tick()) calm = flying ? 0 : calm + 1; };
        const textOf = (sel) => $(sel).textContent;
        const reached = (h) => waitFor(() => h.reached > 0, `for the held read ${h.re}`);
        const options = (side) => walk($(`#list-${side}`)).filter((n) => n.tagName === "LI" && n.getAttribute?.("role") === "option");
        const type = (side, text) => { $(`#input-${side}`).value = text; $(`#input-${side}`).fire("input"); };
        const leave = (side) => $(`#input-${side}`).fire("blur");
        const choose = async (side, name) => {
          type(side, name.split(" ")[0]);
          await waitFor(() => options(side).some((li) => li.textContent.startsWith(name)), `for ${name} in the list`);
          options(side).find((li) => li.textContent.startsWith(name)).fire("mousedown");
        };
        const chosenButton = (side) => $(`.picker[data-side="${side}"] .chosen`).kids[0];
        const load = (id) => { $("#recordInput").value = id; $("#recordUse").click(); };
        const loaded = (name) => waitFor(() => textOf("#recordCard").includes(name), `for the record ${name}`);
        const shown = () => !$("#results").hidden;
        const disabled = () => $("#explain").disabled;
        const reason = () => $("#explain").nextElementSibling?.textContent || "";
        const explainNow = async () => { $("#explain").click(); await waitFor(() => !disabled() && shown(), "for the result"); };
        const count = (re) => sent.filter((q) => re.test(q)).length;
        await body({ $, hold, reached, settle, textOf, type, leave, choose, chosenButton, load, loaded, shown, disabled, reason, explainNow, count, org: org2 });
        await settle();
      });
    } finally { globalThis.fetch = realFetch; }
  }
  const ANSWER_FOR_A = /FROM UserRecordAccess .*RecordId = '001000000000001AAA'/;
  const ANSWER_FOR_B = /FROM UserRecordAccess .*RecordId = '001000000000009AAA'/;
  const RECORD_A = /FROM Account WHERE Id = '001000000000001AAA'/;
  const RECORD_B = /FROM Account WHERE Id = '001000000000009AAA'/;

  await test("record access (363): a run for one record draws nothing, says nothing and writes no progress under another", async () => {
    for (const how of ["answers", "fail"]) {
      await realPage(async (p) => {
        await p.loaded("Contoso");
        await p.choose("a", "Alice Smith");
        // a failed access answer is only a note; a failed read of the user fails the whole run
        const a = p.hold(how === "fail" ? /UserRole\.Name FROM User WHERE Id = '005000000000001AAA'/ : ANSWER_FOR_A);
        p.$("#explain").click();
        await p.reached(a);
        p.load(REC_B);
        await p.loaded("Fabrikam");
        assert.equal(p.disabled(), false, "the dropped run does not keep the page busy");
        assert.equal(p.textOf("#progress"), "");
        a.release(how);
        await p.settle();
        assert.equal(p.shown(), false, "record A's answer is not drawn under record B");
        assert.equal(p.$("#error").hidden, true, `record A's error is not shown under record B: ${p.textOf("#error")}`);
        assert.equal(p.textOf("#progress"), "");
        assert.equal(p.disabled(), false);
      });
    }
  });

  await test("record access (363): a dropped run does not end the busy state or the progress of the newer run", async () => {
    await realPage(async (p) => {
      await p.loaded("Contoso");
      await p.choose("a", "Alice Smith");
      const a = p.hold(ANSWER_FOR_A);
      const b = p.hold(ANSWER_FOR_B);
      p.$("#explain").click();
      await p.reached(a);
      p.load(REC_B);
      await p.loaded("Fabrikam");
      p.$("#explain").click();
      await p.reached(b);
      await p.settle();
      const progress = p.textOf("#progress");
      assert.match(progress, /^Reading… \(\d+ of 9\)$/);
      a.release();
      await p.settle();
      assert.equal(p.disabled(), true, "the run for record B is still under way");
      assert.equal(p.textOf("#progress"), progress);
      assert.equal(p.shown(), false);
      b.release();
      await waitFor(() => p.shown() && !p.disabled(), "for record B's result");
      assert.equal(p.textOf("#progress"), "");
    });
  });

  await test("record access (363): a record loaded while Read it again is reading the old one stays on screen", async () => {
    await realPage(async (p) => {
      await p.loaded("Contoso");
      await p.choose("a", "Alice Smith");
      await p.explainNow();
      await p.explainNow();
      const a = p.hold(RECORD_A);
      p.$("#kept").kids.find((n) => n.tagName === "BUTTON").click();
      await p.reached(a);
      p.load(REC_B);
      await p.loaded("Fabrikam");
      a.release();
      await p.settle();
      assert.match(p.textOf("#recordCard"), /Fabrikam/);
      assert.doesNotMatch(p.textOf("#recordCard"), /Contoso/);
      assert.equal(p.shown(), false);
      assert.equal(p.disabled(), false);
    });
  });

  await test("record access (363): no run starts when a user box is typed over while the typed record is being loaded", async () => {
    await realPage(async (p) => {
      await p.loaded("Contoso");
      await p.choose("a", "Alice Smith");
      const b = p.hold(RECORD_B);
      p.$("#recordInput").value = REC_B;
      p.$("#explain").click();
      await p.reached(b);
      p.type("a", "Ali");
      b.release();
      await p.loaded("Fabrikam");
      await p.settle();
      assert.equal(p.count(/FROM UserRecordAccess/), 0);
      assert.equal(p.reason(), "Choose a user first.");
    });
  });

  await test("record access (363): of two quick record loads only the latest applies, whether the earlier one is slower to answer or to fail", async () => {
    for (const how of ["answers", "fail"]) {
      await realPage(async (p) => {
        const a = p.hold(RECORD_A);
        p.load(ID.rec);
        await p.reached(a);
        p.load(REC_B);
        await p.loaded("Fabrikam");
        a.release(how);
        await p.settle();
        assert.match(p.textOf("#recordCard"), /Fabrikam/);
        assert.doesNotMatch(p.textOf("#recordCard"), /Contoso|could not be read/);
        assert.equal(p.$("#error").hidden, true, p.textOf("#error"));
      }, { search: "?dev=1" });
    }
    // and the other way round: the latest one fails, the earlier one answers after it
    await realPage(async (p) => {
      const a = p.hold(RECORD_A);
      const b = p.hold(RECORD_B);
      p.load(ID.rec);
      await p.reached(a);
      p.load(REC_B);
      await p.reached(b);
      b.release("fail");
      await p.loaded("could not be read");
      a.release();
      await p.settle();
      assert.equal(p.textOf("#recordCard"), "The record could not be read.");
      assert.equal(p.$("#error").hidden, false);
    }, { search: "?dev=1" });
  });

  await test("record access (363): text that is not a link or Id, typed while a record loads, shows its error and the load still finishes", async () => {
    await realPage(async (p) => {
      const a = p.hold(RECORD_A);
      p.load(ID.rec);
      await p.reached(a);
      p.load("not a link");
      assert.match(p.textOf("#error"), /does not look like a record link or Id/);
      a.release();
      await p.loaded("Contoso");
      await p.settle();
      assert.doesNotMatch(p.textOf("#recordCard"), /Reading the record/);
    }, { search: "?dev=1" });
  });

  await test("record access (363): a user read back from the page address never replaces what the person has chosen or removed meanwhile", async () => {
    const restoreRead = /Profile\.Name FROM User WHERE Id = '005000000000001AAA' LIMIT 1/;
    for (const meanwhile of ["picked", "cleared"]) {
      let slow;
      await realPage(async (p) => {
        await p.loaded("Contoso");
        await p.reached(slow);
        await p.choose("a", "Bob Jones");
        if (meanwhile === "cleared") p.chosenButton("a").click();
        slow.release();
        await p.settle();
        assert.equal(p.$("#input-a").value, meanwhile === "cleared" ? "" : "Bob Jones");
      }, { search: `?dev=1&record=${ID.rec}&a=${ID.alice}`, before: (hold) => { slow = hold(restoreRead); } });
    }
    // untouched, the user from the address is put back as before
    await realPage(async (p) => {
      await waitFor(() => p.$("#input-a").value === "Alice Smith", "for the user from the address");
    }, { search: `?dev=1&record=${ID.rec}&a=${ID.alice}` });
  });

  const RESTORE_A = /Profile\.Name FROM User WHERE Id = '005000000000001AAA' LIMIT 1/;
  const RESTORE_B = /Profile\.Name FROM User WHERE Id = '005000000000002AAA' LIMIT 1/;
  const WITH_A = `?dev=1&record=${ID.rec}&a=${ID.alice}`;
  const WITH_BOTH = `${WITH_A}&b=${ID.bob}`;
  /** Enter in a user box whose list is closed (the pages' HTML starts it closed). */
  const pressEnter = (p, side) => { p.$(`#list-${side}`).hidden = true; p.$(`#input-${side}`).fire("keydown", { key: "Enter" }); };

  await test("record access (363): no run starts, by click or Enter, until the users from the page address are back", async () => {
    for (const how of ["answers", "fail"]) {
      let slow;
      await realPage(async (p) => {
        await p.loaded("Contoso");
        await p.reached(slow);
        await waitFor(() => p.$("#input-a").value === "Alice Smith", "for the first user from the address");
        assert.equal(p.disabled(), true, "the second user is still being read");
        assert.equal(p.reason(), "");
        p.$("#explain").click();
        pressEnter(p, "a");
        await p.settle();
        assert.equal(p.count(/FROM UserRecordAccess/), 0);
        slow.release(how);
        await waitFor(() => !p.disabled(), `for the button after the read ${how}`);
        assert.equal(p.$("#input-b").value, how === "fail" ? "" : "Bob Jones");
        pressEnter(p, "a");
        await waitFor(() => p.shown() && !p.disabled(), "for the result");
      }, { search: WITH_BOTH, before: (hold) => { slow = hold(RESTORE_B); } });
    }
  });

  await test("record access (363): the wait for the users from the page address ends, whatever the person did or could not be read", async () => {
    // the person picks, or removes, a user while one is still being read
    for (const meanwhile of ["picked", "removed"]) {
      let slow;
      await realPage(async (p) => {
        await p.reached(slow);
        await waitFor(() => p.$("#input-a").value === "Alice Smith", "for the first user from the address");
        if (meanwhile === "picked") await p.choose("b", "Bob Jones"); else p.chosenButton("a").click();
        assert.equal(p.disabled(), true, meanwhile);
        assert.equal(p.reason(), "", `${meanwhile}: no reason text while waiting`);
        slow.release();
        await p.settle();
        assert.equal(p.disabled(), meanwhile === "removed", meanwhile);
        assert.equal(p.reason(), meanwhile === "removed" ? "Choose a user first." : "");
      }, { search: WITH_BOTH, before: (hold) => { slow = hold(RESTORE_B); } });
    }
    // no read is needed: the person chose the user while the record was being read
    let record;
    await realPage(async (p) => {
      await p.reached(record);
      await p.choose("a", "Bob Jones");
      record.release();
      await waitFor(() => !p.disabled(), "for the button");
      assert.equal(p.count(RESTORE_A), 0);
    }, { search: WITH_A, before: (hold) => { record = hold(RECORD_A); } });
    // the record cannot be read, so no user is read either
    await realPage(async (p) => {
      await p.reached(record);
      record.release("fail");
      await p.loaded("could not be read");
      await p.settle();
      assert.equal(p.reason(), "Choose a record first.");
    }, { search: WITH_A, before: (hold) => { record = hold(RECORD_A); } });
  });

  await test("record access (363): another record loaded first also waits for the users from the page address", async () => {
    let record;
    await realPage(async (p) => {
      await p.reached(record);
      p.load(REC_B);
      await p.loaded("Fabrikam");
      await p.choose("a", "Bob Jones");
      assert.equal(p.disabled(), true, "the second user from the address is not back yet");
      record.release();
      await waitFor(() => p.$("#input-b").value === "Bob Jones" && !p.disabled(), "for the second user and the button");
    }, { search: WITH_BOTH, before: (hold) => { record = hold(RECORD_A); } });
  });

  await test("record access (363): a user read back from the page address is not put over text being typed", async () => {
    let slow;
    await realPage(async (p) => {
      await p.loaded("Contoso");
      await p.reached(slow);
      p.type("a", "Bo");
      slow.release();
      await p.settle();
      assert.equal(p.$("#input-a").value, "Bo");
      assert.equal(p.chosenButton("a"), undefined, "no user was chosen");
      assert.equal(p.reason(), "Choose a user first.");
      p.leave("a");
    }, { search: WITH_A, before: (hold) => { slow = hold(RESTORE_A); } });
  });

  await test("record access (363): the users from the page address are put back while a second record is still loading", async () => {
    let first, second;
    await realPage(async (p) => {
      await p.reached(first);
      p.load(REC_B);
      await p.reached(second);
      first.release();
      await waitFor(() => p.$("#input-a").value === "Alice Smith", "for the user from the address");
      assert.equal(p.disabled(), true, "the second record is still being read");
      second.release();
      await p.loaded("Fabrikam");
      await waitFor(() => !p.disabled(), "for the button");
    }, { search: WITH_A, before: (hold) => { first = hold(RECORD_A); second = hold(RECORD_B); } });
  });

  await test("record access (363): a run still reading for one record cannot put its facts where the next record's run finds them", async () => {
    // Both runs wait on the share table's field list; record A's is let go first, after record B's run has started.
    const gated = () => {
      const org = fakeOrg();
      let open;
      const gate = new Promise((r) => { open = r; });
      const orig = org.api.fetch;
      org.api.fetch = async (u, o) => { if (/AccountShare\/describe/.test(u)) await gate; return orig(u, o); };
      return { ...org, open };
    };
    const a = gated();
    const b = gated();
    const origB = b.api.fetch;
    b.api.fetch = async (u, o) => (/FROM AccountShare/.test(decodeURIComponent(u))
      ? { ok: true, status: 200, text: async () => JSON.stringify({ done: true, totalSize: 1, records: [{ UserOrGroupId: ID.bob, AccountAccessLevel: "Edit", RowCause: "Manual" }] }) }
      : origB(u, o));
    const ctxA = await readRecordContext(a.api, ID.rec);
    const ctxB = { ...(await readRecordContext(b.api, ID.rec)) };
    ctxB.record = { ...ctxB.record, id: REC_B };
    const cache = createReadCache();
    const pick = [{ id: ID.alice, name: "Alice Smith" }];
    const runA = readRecordAccess(a.api, ctxA, pick, { cache });
    clearRecordFacts(cache); // the page loads record B
    const runB = readRecordAccess(b.api, ctxB, pick, { cache });
    a.open();
    const factsA = await runA;
    b.open();
    const factsB = await runB;
    assert.equal(factsA.shares.rows.length, 2);
    assert.deepEqual(factsB.shares.rows, [{ who: ID.bob, level: "Edit", cause: "Manual" }], "record B shows record B's sharing");
    assert.equal(factsB.kept, undefined, "nothing of record B's was read earlier");
  });

  await test("record access (363): typed-over text in a user box hides the result and Find out why says why; the name coming back brings it back", async () => {
    await realPage(async (p) => {
      await p.loaded("Contoso");
      await p.choose("a", "Alice Smith");
      await p.explainNow();
      p.type("a", "Ali");
      assert.equal(p.shown(), false);
      assert.equal(p.disabled(), true);
      assert.equal(p.reason(), "Choose a user first.");
      p.leave("a");
      assert.equal(p.$("#input-a").value, "Alice Smith");
      assert.equal(p.shown(), true, "the same answer is back");
      assert.equal(p.disabled(), false);
      assert.equal(p.reason(), "");
      // typing into a second box nobody was chosen in is not "typed over"
      p.type("b", "Bo");
      assert.equal(p.shown(), true);
      assert.equal(p.disabled(), false);
      p.leave("b");
      // the second user
      await p.choose("b", "Bob Jones");
      assert.equal(p.shown(), false);
      await p.explainNow();
      p.type("b", "Bo");
      assert.equal(p.shown(), false);
      assert.equal(p.disabled(), true);
      assert.equal(p.reason(), "Choose the second user from the list, or click Stop comparing.");
      p.leave("b");
      assert.equal(p.shown(), true);
      assert.equal(p.disabled(), false);
    });
  });

  await test("record access (363): an emptied box removes its user at once, and another user or a removal drops the result; the same user keeps it", async () => {
    await realPage(async (p) => {
      await p.loaded("Contoso");
      await p.choose("a", "Alice Smith");
      await p.explainNow();
      await p.choose("a", "Alice Smith");
      assert.equal(p.shown(), true, "picking the same user again keeps the result");
      p.type("a", "");
      assert.equal(p.chosenButton("a"), undefined, "removed at once, before the box is left");
      assert.equal(p.shown(), false);
      assert.equal(p.reason(), "Choose a user first.");
      p.leave("a");
      assert.equal(p.$("#input-a").value, "");
      assert.equal(p.shown(), false);

      await p.choose("a", "Alice Smith");
      await p.explainNow();
      await p.choose("a", "Bob Jones");
      assert.equal(p.shown(), false, "another user");
      p.leave("a");
      assert.equal(p.shown(), false, "it stays away");

      await p.explainNow();
      p.chosenButton("a").click();
      assert.equal(p.shown(), false, "Clear");

      await p.choose("a", "Alice Smith");
      await p.choose("b", "Bob Jones");
      await p.explainNow();
      p.chosenButton("b").click();
      assert.equal(p.shown(), false, "Stop comparing");
      p.leave("b");
      assert.equal(p.shown(), false);
      assert.equal(p.disabled(), false);
    });
  });

  await test("record access (363): changing the users drops a run still under way; a run that ends while a box is typed over stays hidden", async () => {
    for (const change of ["another user", "Stop comparing", "emptied"]) {
      await realPage(async (p) => {
        await p.loaded("Contoso");
        await p.choose("a", "Alice Smith");
        if (change === "Stop comparing") await p.choose("b", "Bob Jones");
        const a = p.hold(ANSWER_FOR_A);
        p.$("#explain").click();
        await p.reached(a);
        if (change === "another user") await p.choose("a", "Bob Jones");
        else if (change === "emptied") p.type("a", "");
        else p.chosenButton("b").click();
        assert.equal(p.textOf("#progress"), "", change);
        assert.equal(p.disabled(), change === "emptied", `${change}: not held busy by the dropped run`);
        a.release();
        await p.settle();
        assert.equal(p.shown(), false, `${change}: the old picks' answer is not drawn`);
        assert.equal(p.textOf("#progress"), "");
      });
    }
    await realPage(async (p) => {
      await p.loaded("Contoso");
      await p.choose("a", "Alice Smith");
      const a = p.hold(ANSWER_FOR_A);
      p.$("#explain").click();
      await p.reached(a);
      p.type("a", "Ali");
      a.release();
      await p.settle();
      assert.equal(p.shown(), false, "not revealed while the box says something else");
      p.leave("a");
      assert.equal(p.shown(), true, "shown once the box matches again");
      assert.match(p.textOf("#verdict"), /Alice Smith/);
    });
  });

  await test("record access (363): Read it again reads everything the page had kept, and the line about kept facts says what it covers", async () => {
    await realPage(async (p) => {
      await p.loaded("Contoso");
      await p.choose("a", "Alice Smith");
      await p.explainNow();
      assert.equal(p.$("#kept").hidden, true);
      const reads = {
        rules: /FROM RestrictionRule/, sharingRules: /^\/sfmeta\/read\?type=SharingRules/, roles: /FROM UserRole WHERE PortalType/,
        territories: /FROM Territory2 /, shares: /FROM AccountShare/, record: RECORD_A, shareFields: /AccountShare\/describe/,
      };
      const counts = () => Object.fromEntries(Object.entries(reads).map(([k, re]) => [k, p.count(re)]));
      const first = counts();
      for (const [k, n] of Object.entries(first)) assert.ok(n >= 1, `${k} was read`);
      await p.explainNow();
      await p.settle();
      assert.equal(p.count(reads.rules), first.rules, "kept for the same record");
      assert.equal(p.count(reads.sharingRules), first.sharingRules);
      assert.equal(p.$("#kept").hidden, false);
      assert.match(p.textOf("#kept"), /^Not everything here was read just now\. Who this record is shared with, and the sharing and restriction rules, may date from .+, and the role and territory lists may be older\. Read it again$/);

      p.org.owner = "Nina New"; // the record's facts change in the org
      const before = counts();
      p.$("#kept").kids.find((n) => n.tagName === "BUTTON").click();
      await waitFor(() => p.$("#kept").hidden && !p.disabled(), "for the fresh answer");
      const after = counts();
      for (const k of Object.keys(reads)) assert.ok(after[k] > before[k], `${k} is read again (${before[k]} then ${after[k]})`);
      assert.match(p.textOf("#recordCard"), /Owner: Nina New/);
      assert.equal(p.shown(), true);

      // another record and back: the rules are read again for a newly loaded record
      p.load(REC_B);
      await p.loaded("Fabrikam");
      await p.explainNow();
      assert.equal(p.count(reads.rules), after.rules + 1);
      assert.equal(p.count(reads.sharingRules), after.sharingRules + 1);
      assert.equal(p.count(reads.roles), after.roles, "the org-wide lists are still kept between records");
    });
  });

  await test("record access (363): restriction, scoping and sharing rules are kept with the record, not for the whole page session", async () => {
    const { api, log, meta } = fakeOrg({ meta: newMeta(RULES_XML) });
    const cache = createReadCache();
    const ctx = await readRecordContext(api, ID.rec);
    const pick = [{ id: ID.alice, name: "Alice Smith" }];
    const rules = () => log.filter((l) => /FROM RestrictionRule/.test(l.q || "")).length;
    await readRecordAccess(api, ctx, pick, { cache });
    await readRecordAccess(api, ctx, pick, { cache });
    assert.deepEqual([rules(), meta.calls.length], [1, 1], "once for the record");
    clearRecordFacts(cache); // the page loads a record
    await readRecordAccess(api, ctx, pick, { cache });
    assert.deepEqual([rules(), meta.calls.length], [2, 2], "read again for a newly loaded record");
    await readRecordAccess(api, { ...ctx, record: { ...ctx.record, id: REC_B } }, pick, { cache });
    assert.deepEqual([rules(), meta.calls.length], [3, 3], "and for another record");
  });

  // ---------- Tasks and events with View All Data or Modify All Data (issue 363) ----------

  await test("record access (363): on a task or event, View All Data and Modify All Data are a route; object permissions still limit nothing", () => {
    for (const [object, plural] of [["Task", "Tasks"], ["Event", "Events"]]) {
      // the object rows say View All and nothing else: they do not exist for these objects, so they count for nothing
      const sets = (over) => ({ sets: [PROFILE({ read: false, create: false, edit: false, viewAll: true, modifyAll: true, ...over })] });
      const f = facts({
        record: { ...facts().record, object, name: "Call" },
        object: { api: object, label: object, plural, custom: false, grantByHierarchy: null, permissionsApply: false },
        shares: { available: false, rows: [] },
        users: [
          user(ID.alice, "Alice Smith", { sf: SF_VIEW, object: sets({ viewAllData: true }) }),
          user(ID.bob, "Bob Jones", { sf: SF_NONE, object: sets({}) }),
        ],
      });
      const res = explain(f);
      const [alice, bob] = res.users;
      assert.deepEqual(kinds(alice), ["systemAll"], object);
      assert.equal(alice.routes[0].access, "view");
      assert.equal(alice.routes[0].effective, "view");
      assert.equal(alice.routes[0].limited, false);
      assert.match(alice.routes[0].steps[0], /'View All Data' is turned on in profile 'Standard User'/);
      assert.equal(alice.mismatch, null, "explained, so no 'we found no route'");
      assert.equal(alice.gate, false);
      assert.deepEqual(kinds(bob), [], "no View All / Modify All route from object rows");
      assert.equal(bob.gate, false, "no 'no Read on the object' gate either");
      assert.ok(res.difference.items.some((i) => i.missing.includes("Bob Jones does not have 'View All Data'.")), JSON.stringify(res.difference.items));
      assert.doesNotMatch(toPlainText(res), /object permissions (hold|allow|limit)|limited to/);
      assert.ok(res.notes.some((n) => n === `Salesforce keeps no object permissions for ${plural.toLowerCase()}, so Read and Edit on the object were not used. Access follows the owner and the related record, or 'View All Data' or 'Modify All Data'.`), res.notes.join("\n"));

      const modify = explain({ ...f, users: [user(ID.alice, "Alice Smith", { sf: SF_ALL, object: sets({ modifyAllData: true, viewAllData: true }) })] });
      assert.deepEqual(kinds(modify.users[0]), ["systemAll"]);
      assert.equal(modify.users[0].routes[0].effective, "full");
      assert.equal(modify.users[0].routes[0].summary, "'Modify All Data'");
      assert.equal(modify.users[0].mismatch, null);
    }
  });

  // ---------- a share table whose field list cannot be read (issue 363) ----------

  await test("record access (363): only 'no such object' means there is no sharing table; any other failure says it was not checked", async () => {
    const run = async (fail) => {
      const org = fakeOrg();
      const orig = org.api.fetch;
      let on = true;
      org.api.fetch = async (u, o) => {
        if (on && /AccountShare\/describe/.test(u)) return fail();
        return orig(u, o);
      };
      const cache = createReadCache();
      const ctx = await readRecordContext(org.api, ID.rec);
      const facts2 = await readRecordAccess(org.api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
      on = false;
      const next = await readRecordAccess(org.api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
      return { facts2, next, log: org.log };
    };
    const http = (status, errorCode) => () => ({ ok: false, status, text: async () => JSON.stringify([{ message: `RAW_${status}`, errorCode }]) });
    const note = "The record's sharing table (manual shares, sharing rules and team shares) could not be read, so it was not checked. Your user may not have permission to see it.";
    for (const [fail, raw] of [
      [http(403, "INSUFFICIENT_ACCESS"), /RAW_403/], [http(500, "UNKNOWN_EXCEPTION"), /RAW_500/], [http(401, "INVALID_SESSION_ID"), /session has expired/],
      [() => { throw new TypeError("Failed to fetch"); }, /Failed to fetch/],
    ]) {
      const { facts2, next } = await run(fail);
      assert.equal(facts2.shares.available, false);
      assert.ok(facts2.notes.includes(note), facts2.notes.join("\n"));
      assert.ok(facts2.warnings.some((w) => /sharing table/.test(w) && raw.test(w)), facts2.warnings.join("\n"));
      const res = explain(facts2);
      assert.equal(res.verdict, "Alice Smith can edit this record.", "the rest of the run still finishes");
      assert.ok(res.notes.includes(note));
      assert.doesNotMatch(toPlainText(res), /no sharing table/);
      assert.equal(next.shares.rows.length, 2, "a failure is not kept: the next run reads the table");
    }
    const none = await run(http(404, "NOT_FOUND"));
    assert.equal(none.facts2.shares.available, false);
    assert.ok(none.facts2.notes.some((n) => n.startsWith("Accounts have no sharing table (this is normal")), none.facts2.notes.join("\n"));
    assert.ok(!none.facts2.notes.includes(note));
    assert.ok(!none.facts2.warnings.some((w) => /sharing table/.test(w)));
  });

  // ---------- the record box, the run button and the page wording (issue 250) ----------

  await test("record access: the run button loads a record typed in the box first, unless it is the one already shown", () => {
    assert.equal(recordToLoad("", "001000000000001AAA"), null, "an empty box loads nothing");
    assert.equal(recordToLoad(null, null), null);
    assert.equal(recordToLoad("001000000000002AAA", "001000000000001AAA"), "001000000000002AAA", "another record is loaded");
    assert.equal(recordToLoad("001000000000001", "001000000000001AAA"), null, "the 15 and 18 character forms of one Id are the same record");
    assert.equal(recordToLoad("001000000000001AAA", null), "001000000000001AAA", "no record chosen yet: load it");
  });

  await test("record access: the page wording (headings, labels, one primary button, footer) and the box behind 'Use a different record'", () => {
    const html = readFileSync(ext("tools/record-access/record-access.html"), "utf-8");
    assert.match(html, /<h2 class="step">1\. Choose the record<\/h2>/);
    assert.match(html, /<h2 class="step">2\. Choose who to look at<\/h2>/);
    assert.match(html, /No record yet\. Open one in Salesforce and use the menu again, or paste a link or Id below\./);
    assert.match(html, />Record link or Id<\/label>/);
    assert.match(html, /placeholder="Paste a record link or Id"/);
    assert.match(html, /<button id="recordChange" class="link" type="button" aria-expanded="false" aria-controls="recordRow" hidden>Use a different record<\/button>/);
    assert.match(html, /<button id="recordUse" type="button">Use this record<\/button>/, "the box button is not primary");
    assert.equal((html.match(/class="primary"/g) || []).length, 1, "one primary button");
    assert.match(html, /<button id="explain" class="primary" disabled>Find out why<\/button>/);
    assert.match(html, /Add a second user to see why one can see the record and the other can't\./);
    assert.match(html, /Read-only: nothing in Salesforce is changed\./);
    assert.doesNotMatch(html, /to look at a different record|>Explain<|org-only/);
    // the run button sits below both pickers
    assert.ok(html.indexOf('id="input-b"') < html.indexOf('id="explain"'));
    const js = readFileSync(ext("tools/record-access/record-access.js"), "utf-8");
    // the box is open with no record and behind the link with one; pasting or Enter loads; the link opens it and focuses it
    assert.match(js, /const showRow = !state\.noOrg && \(!chosen \|\| state\.rowOpen\);/);
    assert.match(js, /addEventListener\("paste"/);
    assert.match(js, /\$\("#recordChange"\)\.addEventListener\("click", \(\) => \{\s*state\.rowOpen = true;\s*updateRecordRow\(\);\s*\$\("#recordInput"\)\.focus\(\);/);
    // run loads a typed record first
    assert.match(js, /recordToLoad\(typedId, state\.ctx\?\.record\?\.id\)[\s\S]*?await useRecord\(typed\)/);
    // the disabled button says why
    assert.match(js, /"Choose a record first\."/);
    assert.match(js, /"Choose a user first\."/);
    assert.match(js, /setDisabledReason\(\$\("#explain"\), reason\)/);
    // the shared org line, user lists and no own copies
    assert.match(js, /showOrg as drawOrg, showDemoOrg } from "\.\.\/\.\.\/shared\/org-line\.js"/);
    assert.match(js, /drawOrg\(\$\("#org"\), \{ org: o, host, dev \}\)/);
    assert.doesNotMatch(js, /function orgKind|"DEMO"/);
    assert.match(js, /makeCombo\(\{/);
    assert.match(js, /render: renderUser/);
    assert.match(js, /empty: USER_NOT_FOUND/);
    assert.doesNotMatch(js, /No user found\. Try a different/, "the shared list words are used");
    assert.doesNotMatch(js, /Click Explain|"Explain"/);
  });

  await test("record access: with no org the first panel says so and the box, pickers and button are hidden", () => {
    const js = readFileSync(ext("tools/record-access/record-access.js"), "utf-8");
    assert.match(js, /const NO_ORG = "No org connected\. Open this page from the Salesforce Capability Pack button on a Salesforce tab\."/);
    assert.match(js, /\$\("#noOrg"\)\.textContent = NO_ORG;\s*\$\("#noOrg"\)\.hidden = false;\s*\$\("#panelUsers"\)\.hidden = true;/);
    assert.match(js, /\$\("#recordChange"\)\.hidden = state\.noOrg \|\| !chosen;/);
    const html = readFileSync(ext("tools/record-access/record-access.html"), "utf-8");
    assert.ok(html.indexOf('id="noOrg"') < html.indexOf('id="panelUsers"'), "the message is in the first panel");
    assert.match(html, /<section class="panel" id="panelUsers">[\s\S]*?id="explain"/, "the pickers and the button are in the panel that is hidden");
  });

  // ---------- which sharing rule? (issue 26) ----------

  const API = { [ID.top]: "Sales_Director", [ID.mid]: "UK_Manager", [ID.low]: "UK_Rep", [ID.other]: "France_Rep" };
  const side = (tag, name) => ({ tag, name, type: { group: "Regular", role: "Role", roleAndSubordinates: "RoleAndSubordinates", roleAndSubordinatesInternal: "RoleAndSubordinatesInternal", territory: "Territory", territoryAndSubordinates: "TerritoryAndSubordinates", guestUser: "GuestUserGroup" }[tag] ?? "other" });
  const ownerRule = (devName, label, from, to, level = "Read", account = null) => ({ kind: "owner", devName, label, description: "", level, account, from: [from], to: [to], criteria: [], booleanFilter: "" });
  const critRule = (devName, label, to, criteria, level = "Read", booleanFilter = "", account = null) => ({ kind: "criteria", devName, label, description: "", level, account, from: [], to: [to], criteria, booleanFilter });
  const rulesFor = (obj, items, over = {}) => ({ rules: { [obj]: { read: true, error: "", items, ...over } }, values: {}, fromGroups: {} });
  const grpDev = (id, type, name, dev, relatedId = null) => ({ ...grp(id, type, name, relatedId), developerName: dev });
  /** A record shared with the EMEA Sales public group (Read, cause Rule), Alice a direct member. */
  function ruleFacts(sharing, over = {}) {
    return facts({
      roles: [
        { id: ID.top, parentId: null, name: "Sales Director", apiName: API[ID.top] }, { id: ID.mid, parentId: ID.top, name: "UK Manager", apiName: API[ID.mid] },
        { id: ID.low, parentId: ID.mid, name: "UK Rep", apiName: API[ID.low] }, { id: ID.other, parentId: ID.top, name: "France Rep", apiName: API[ID.other] },
      ],
      shares: { available: true, rows: [{ who: ID.gEmea, level: "Read", cause: "Rule" }] },
      groups: [grpDev(ID.gEmea, "Regular", "EMEA Sales", "EMEA_Sales")],
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, memberOf: [{ groupId: ID.gEmea, memberId: ID.alice }] })],
      sharing, ...over,
    });
  }
  const stepsOf = (f, i = 0) => explain(f).users[0].routes[i].steps;
  const HINT = "The rule or the record may have changed since this share was made, or Salesforce may still be updating its shares.";
  const hints = (steps) => steps.filter((x) => x === HINT).length;
  const TO_EMEA = side("group", "EMEA_Sales");

  await test("sharing rules: one rule fits, so it is named with its label, what it shares from and to, the access level and whether the owner matches", () => {
    const f = ruleFacts(rulesFor("Account", [ownerRule("UK_to_EMEA", "UK to EMEA Sales", side("roleAndSubordinates", "UK_Manager"), TO_EMEA)]));
    const st = stepsOf(f);
    assert.equal(st[0], "Shared by sharing rule 'UK to EMEA Sales': accounts owned by role 'UK Manager' and the roles below it are shared with public group 'EMEA Sales' (Read only)");
    assert.equal(st[1], "The record's owner, Maria Keller, is in role 'UK Manager' and the roles below it: this matches the rule");
    assert.equal(st[2], "Alice Smith is a direct member of public group 'EMEA Sales'", "the steps of how the user reaches the group still follow");
    assert.equal(explain(f).users[0].routes[0].access, "view");
    assert.match(toPlainText(explain(f)), /Shared by sharing rule 'UK to EMEA Sales': accounts owned by role 'UK Manager'/);
  });

  await test("sharing rules: role names show on both sides (a rule from one role and below to another role and below)", () => {
    const f = ruleFacts(rulesFor("Account", [ownerRule("A", "UK Service to EMEA Sales", side("roleAndSubordinates", "UK_Rep"), side("roleAndSubordinates", "UK_Manager"), "Edit")]), {
      shares: { available: true, rows: [{ who: ID.gRole, level: "Edit", cause: "Rule" }] },
      groups: [grp(ID.gRole, "RoleAndSubordinates", "", ID.mid)],
      users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, roleId: ID.low, roleName: "UK Rep" })],
    });
    assert.equal(stepsOf(f)[0], "Shared by sharing rule 'UK Service to EMEA Sales': accounts owned by role 'UK Rep' and the roles below it are shared with role 'UK Manager' and the roles below it (Read/Write)");
  });

  await test("sharing rules: the owner side says matches, does not match or could not tell; a rule that does not match is not named", () => {
    const rule = (from) => ownerRule("R", "Rule R", from, TO_EMEA);
    const lead = (from) => stepsOf(ruleFacts(rulesFor("Account", [rule(from)])));
    // Maria's role is UK Rep (under UK Manager under Sales Director)
    assert.match(lead(side("role", "UK_Rep"))[1], /Maria Keller, is in role 'UK Rep': this matches the rule$/);
    assert.match(lead(side("roleAndSubordinates", "Sales_Director"))[0], /^Shared by sharing rule 'Rule R': accounts owned by role 'Sales Director' and the roles below it/);
    assert.match(lead(side("roleAndSubordinatesInternal", "UK_Manager"))[0], /^Shared by sharing rule 'Rule R'/);
    const no = lead(side("role", "UK_Manager")); // exact role only: Maria is below it, not in it
    assert.equal(no[0], "Shared by a sharing rule with public group 'EMEA Sales' (no matching rule found)");
    assert.equal(no[1], "One rule shares with this group at this level, but the record does not match it. Look in Setup > Sharing Settings, under the Account sharing rules");
    assert.match(no[3], /'Rule R': The record's owner, Maria Keller, is not in role 'UK Manager': this does not match the rule$/);
    const noOther = lead(side("roleAndSubordinates", "France_Rep"));
    assert.match(noOther[0], /no matching rule found/);
    const tell = lead(side("territory", "North")); // territories of the owner are not checked
    assert.match(tell[0], /^Shared by sharing rule 'Rule R'/);
    assert.match(tell[1], /could not be checked, so it may match$/);
  });

  await test("sharing rules: a public group the rule shares from is checked against its direct members; a group inside it is could not tell", () => {
    const mk = (g) => ruleFacts({ ...rulesFor("Account", [ownerRule("G", "From group", side("group", "Reps"), TO_EMEA)]), fromGroups: g ? { Reps: g } : {} });
    assert.match(stepsOf(mk({ name: "Field Reps", members: [{ id: ID.maria, isGroup: false }], capped: false }))[1], /Maria Keller, is in public group 'Field Reps': this matches the rule$/);
    assert.match(stepsOf(mk({ name: "Field Reps", members: [{ id: ID.bob, isGroup: false }], capped: false }))[0], /no matching rule found/);
    const nested = stepsOf(mk({ name: "Field Reps", members: [{ id: ID.bob, isGroup: false }, { id: ID.gUk, isGroup: true }], capped: false }));
    assert.match(nested[0], /^Shared by sharing rule 'From group'/);
    assert.match(nested[1], /could not be checked, so it may match$/);
    assert.match(stepsOf(mk(null))[1], /could not be checked/);
  });

  await test("sharing rules: a criteria rule is evaluated against the record's values (true, false, may match)", () => {
    const rule = (criteria, bf = "") => critRule("C", "Criteria C", TO_EMEA, criteria, "Read", bf);
    const desc = { fields: { region__c: { name: "Region__c", label: "Region", type: "string", picklist: [] }, f: { name: "F", label: "F", type: "string", picklist: [] }, a: { name: "A", label: "A", type: "string", picklist: [] }, b: { name: "B", label: "B", type: "string", picklist: [] }, c: { name: "C", label: "C", type: "string", picklist: [] } }, recordTypes: [] };
    const run = (criteria, values, bf, d = desc) => stepsOf(ruleFacts({ ...rulesFor("Account", [rule(criteria, bf)]), values: { Account: values }, describes: { Account: d } }));
    const typed = (type) => ({ fields: { f: { name: "F", label: "F", type, picklist: [] } }, recordTypes: [] });
    const eq = [{ field: "Region__c", op: "equals", value: "East" }];
    const yes = run(eq, { Region__c: "East" });
    assert.equal(yes[0], "Shared by sharing rule 'Criteria C': accounts where Region equals East are shared with public group 'EMEA Sales' (Read only)");
    assert.equal(yes[1], "The record matches the rule's criteria (Region equals East)");
    const no = run(eq, { Region__c: "West" });
    assert.match(no[0], /no matching rule found/);
    assert.match(no[3], /does not match the rule's criteria \(Region equals East; Region is "West"\)$/);
    const maybe = run(eq, undefined);
    assert.match(maybe[0], /^Shared by sharing rule 'Criteria C'/);
    assert.match(maybe[1], /could not all be checked against the record, so it may match$/);
    const unknownType = stepsOf(ruleFacts({ ...rulesFor("Account", [rule(eq)]), values: { Account: { Region__c: "West" } } }));
    assert.match(unknownType[0], /^Shared by sharing rule 'Criteria C'/, "no describe: a different text is not a certain mismatch");
    assert.match(unknownType[1], /may match$/);
    // operators
    const ok = (op, value, rec, want, type = "string") => assert.equal(/^Shared by sharing rule/.test(run([{ field: "F", op, value }], { F: rec }, "", typed(type))[0]), want, `${op} ${value} vs ${rec}`);
    ok("equals", "A,B", "B", true); ok("equals", "A,B", "C", false); ok("equals", "5", 5, true, "double"); ok("equals", "5", 6, false, "double");
    ok("notEqual", "A", "B", true); ok("notEqual", "A", "A", false);
    ok("contains", "ell", "Hello", true); ok("contains", "xyz", "Hello", false); ok("notContain", "xyz", "Hello", true); ok("notContain", "ell", "Hello", false);
    ok("startsWith", "He", "Hello", true); ok("startsWith", "lo", "Hello", false);
    ok("lessThan", "10", 5, true, "double"); ok("lessThan", "10", 10, false, "double"); ok("lessOrEqual", "10", 10, true, "double");
    ok("greaterThan", "10", 11, true, "double"); ok("greaterThan", "10", 10, false, "double"); ok("greaterOrEqual", "10", 10, true, "double");
    ok("includes", "B", "A;B;C", true); ok("includes", "D", "A;B;C", false); ok("excludes", "D", "A;B;C", true); ok("excludes", "B", "A;B;C", false);
    ok("equals", "", null, true);
    // a date or text compared by size, and an unknown operator, are "may match" (never a fact either way)
    for (const [op, value, rec] of [["lessThan", "2024-01-01", "2023-05-05"], ["greaterThan", "10", "abc"], ["within", "5", "x"], ["weird", "1", "1"]]) {
      assert.match(run([{ field: "F", op, value }], { F: rec })[1], /may match$/, op);
    }
    // the filter: 1 AND (2 OR 3), 1 OR 2, NOT, a filter that cannot be read
    const t = [{ field: "A", op: "equals", value: "1" }, { field: "B", op: "equals", value: "2" }, { field: "C", op: "equals", value: "3" }];
    const hit = (bf, values) => /^Shared by sharing rule/.test(run(t, values, bf)[0]);
    assert.equal(hit("1 AND (2 OR 3)", { A: "1", B: "x", C: "3" }), true);
    assert.equal(hit("1 AND (2 OR 3)", { A: "9", B: "2", C: "3" }), false);
    assert.equal(hit("1 OR 2", { A: "9", B: "2", C: "x" }), true);
    assert.equal(hit("NOT 1 AND 2", { A: "9", B: "2", C: "x" }), true);
    assert.equal(hit("", { A: "1", B: "2", C: "3" }), true);
    assert.equal(hit("", { A: "1", B: "2", C: "x" }), false);
    assert.match(run(t, { A: "1", B: "2", C: "3" }, "1 AND (2")[1], /may match$/, "an unreadable filter is not a fact");
    assert.match(run(t, { A: "1", B: "2", C: "3" }, "1 AND 7")[1], /may match$/);
    assert.equal(hit("1 OR 3", { A: "1" }), true, "one true term decides an OR even when another field was not read");
    assert.match(run(t, { A: "9" }, "1 OR 2")[1], /may match$/);
    assert.match(run(t, { A: "1", B: "2", C: "3" }, "1 AND 2 AND 3")[0], /where A equals 1; B equals 2; C equals 3 \(logic: 1 AND 2 AND 3\) are shared/);
  });

  await test("sharing rules: only a rule with the same group and the same access level fits; two rules that fit are both listed", () => {
    const f = ruleFacts(rulesFor("Account", [
      ownerRule("A", "Rule A", side("role", "UK_Rep"), TO_EMEA),
      ownerRule("B", "Rule B", side("roleAndSubordinates", "Sales_Director"), TO_EMEA),
      ownerRule("E", "Edit rule", side("role", "UK_Rep"), TO_EMEA, "Edit"), // other level: does not fit a Read row
      ownerRule("O", "Other group", side("role", "UK_Rep"), side("group", "UK_Sales")), // other group
      ownerRule("T", "Wrong kind", side("role", "UK_Rep"), side("role", "EMEA_Sales")), // a role of that name is not the group
      ownerRule("N", "No match", side("role", "France_Rep"), TO_EMEA), // owner not in it
    ]));
    const st = stepsOf(f);
    assert.equal(st[0], "Shared by a sharing rule with public group 'EMEA Sales' (Read only). It is one of these 2 rules, and Salesforce's share row does not say which");
    assert.equal(st[1], HINT, "several rules fit: the hint comes once, right after the headline");
    assert.equal(st.filter((x) => x === HINT).length, 1);
    assert.equal(st[2], "Rule 'Rule A': accounts owned by role 'UK Rep' are shared with public group 'EMEA Sales'. The record's owner, Maria Keller, is in role 'UK Rep': this matches the rule");
    assert.match(st[3], /^Rule 'Rule B': accounts owned by role 'Sales Director' and the roles below it are shared with public group 'EMEA Sales'\. /);
    assert.equal(st[4], "Ruled out: 'No match' (the record does not match their conditions)");
    assert.ok(!st.join("|").includes("Other group") && !st.join("|").includes("Wrong kind"));
    // the rule at another level is not hidden: it is listed with why
    assert.ok(st.some((x) => /^Rule 'Edit rule' shares with this group at Read\/Write, not Read only; Salesforce keeps the highest level on the share row\./.test(x)), st.join(" | "));
    // same label twice: told apart by API name
    const g = ruleFacts(rulesFor("Account", [ownerRule("A1", "Same", side("role", "UK_Rep"), TO_EMEA), ownerRule("A2", "Same", side("role", "UK_Rep"), TO_EMEA)]));
    assert.match(stepsOf(g)[2], /^Rule 'Same' \(API name A1\)/);
    assert.match(stepsOf(g)[3], /^Rule 'Same' \(API name A2\)/);
  });

  await test("sharing rules: no rule fits keeps today's wording and says no rule was found; rules that cannot be matched are named as not checked", () => {
    const none = stepsOf(ruleFacts(rulesFor("Account", [ownerRule("O", "Other", side("role", "UK_Rep"), side("group", "UK_Sales"))])));
    assert.equal(none[0], "Shared by a sharing rule with public group 'EMEA Sales' (no matching rule found)");
    assert.equal(none[1], "1 sharing rule read for Account, none shares with this group at this level. Look in Setup > Sharing Settings, under the Account sharing rules");
    assert.match(stepsOf(ruleFacts(rulesFor("Account", [])))[1], /^No sharing rules were found for Account/);
    // a guest rule can never make a "Rule" row, so it is not listed as "not checked" there; a rule for another kind of group still is
    const guest = { kind: "guest", devName: "GR", label: "Guest rule", description: "", level: "Read", account: null, from: [], to: [side("guestUser", "Site_Guest")], criteria: [], booleanFilter: "" };
    const g = stepsOf(ruleFacts(rulesFor("Account", [guest])));
    assert.match(g[0], /no matching rule found/);
    assert.ok(!g.some((x) => /Not checked|guest/i.test(x)), g.join(" | "));
    const mgr = { ...guest, kind: "owner", devName: "MR", label: "Manager rule", to: [side("managers", "")], from: [side("role", "UK_Rep")] };
    assert.ok(stepsOf(ruleFacts(rulesFor("Account", [mgr]))).some((x) => /^Not checked: rule 'Manager rule' shares with managers, a kind of group this page does not match/.test(x)));
    // an Apex or manual row is never a rule
    const f = ruleFacts(rulesFor("Account", []), { shares: { available: true, rows: [{ who: ID.gEmea, level: "Read", cause: "Manual" }] } });
    assert.equal(stepsOf(f)[0], "Shared manually with public group 'EMEA Sales'");
  });

  // ---------- guest user sharing rules, an unreadable rule field, a blank number (issue 228) ----------

  const GUEST_CRIT = [{ field: "ZZ_Code__c", op: "startsWith", value: "ZZGUEST" }];
  const guestRule = (over = {}) => ({ kind: "guest", devName: "ZZ_Guest_Rule", label: "ZZ Guest Rule", description: "", level: "Read", account: null, from: [], to: [side("guestUser", "ZZ_Share_Site")], criteria: GUEST_CRIT, booleanFilter: "", ...over });
  const ZZ_DESC = { fields: { zz_code__c: { name: "ZZ_Code__c", label: "ZZ Code", type: "string", picklist: [] }, zz_score__c: { name: "ZZ_Score__c", label: "ZZ Score", type: "double", picklist: [] } }, recordTypes: [] };
  const ID_GUEST = "005000000000009AAA", ID_GGUEST = "00G000000000009AAA";
  /** A record shared with a site's guest user by a guest rule (cause GuestRule, Read); the viewer is that guest user. */
  const guestFacts = (sharing, over = {}) => facts({
    shares: { available: true, rows: [{ who: ID.maria, level: "All", cause: "Owner" }, { who: ID_GGUEST, level: "Read", cause: "GuestRule" }] },
    groups: [grpDev(ID_GGUEST, "GuestUserGroup", "ZZ_Share_Site", "ZZ_Share_Site", ID_GUEST)],
    users: [user(ID_GUEST, "ZZ Share Site Site Guest User", { sf: SF_VIEW, userType: "Guest" })],
    sharing, ...over,
  });

  await test("guest rules: the guest user's route names the guest rule, says its criteria match, and agrees with Salesforce (Read)", () => {
    const f = guestFacts({ ...rulesFor("Account", [guestRule(), ownerRule("O", "Other", side("role", "UK_Rep"), TO_EMEA)]), values: { Account: { ZZ_Code__c: "ZZGUEST-1" } }, describes: { Account: ZZ_DESC } });
    const res = explain(f);
    const u = res.users[0];
    const route = u.routes.find((r) => /guest/i.test(r.steps[0]));
    assert.ok(route, JSON.stringify(u.routes.map((r) => r.steps)));
    assert.equal(route.steps[0], "Shared by sharing rule 'ZZ Guest Rule': accounts where ZZ Code starts with ZZGUEST are shared with the guest user of site 'ZZ_Share_Site' (Read only)");
    assert.equal(route.steps[1], "The record matches the rule's criteria (ZZ Code starts with ZZGUEST)");
    assert.equal(route.steps[2], "ZZ Share Site Site Guest User is the guest user of site 'ZZ_Share_Site'");
    assert.equal(route.access, "view");
    assert.ok(!JSON.stringify(res).includes("does not match what Salesforce says"));
    assert.ok(!route.steps.some((x) => /Not checked/.test(x)));
    // the record does not match the criteria: the rule is ruled out, the headline says no rule found
    const no = guestFacts({ ...rulesFor("Account", [guestRule()]), values: { Account: { ZZ_Code__c: "OTHER" } }, describes: { Account: ZZ_DESC } });
    assert.match(explain(no).users[0].routes.find((r) => /guest/i.test(r.steps[0])).steps[0], /^Shared by a sharing rule with the guest user of site 'ZZ_Share_Site' \(no matching rule found\)/);
    // a guest rule of another site does not fit this guest user
    const other = guestFacts({ ...rulesFor("Account", [guestRule({ to: [side("guestUser", "ZZ_Other_Site")] })]), values: { Account: { ZZ_Code__c: "ZZGUEST-1" } }, describes: { Account: ZZ_DESC } });
    assert.match(explain(other).users[0].routes.find((r) => /guest/i.test(r.steps[0])).steps[0], /no matching rule found/);
    // causeInfo knows the cause
    assert.deepEqual(causeInfo("GuestRule", "Account"), { kind: "rule", phrase: "Shared by a guest user sharing rule" });
  });

  await test("guest rules: a guest rule is read from the metadata (guestUser = the site's name) and never fits a Rule row", () => {
    const node = (name, text = "", children = []) => ({ name, text, children });
    const xmlRule = node("sharingGuestRules", "", [
      node("fullName", "ZZ_Guest_Rule"), node("accessLevel", "Read"), node("label", "ZZ Guest Rule"),
      node("sharedTo", "", [node("guestUser", "ZZ_Share_Site")]),
      node("criteriaItems", "", [node("field", "ZZ_Code__c"), node("operation", "startsWith"), node("value", "ZZGUEST")]),
    ]);
    const [r] = parseSharingRules([node("records", "", [xmlRule])]);
    assert.equal(r.kind, "guest");
    assert.deepEqual(r.to, [{ tag: "guestUser", type: "GuestUserGroup", name: "ZZ_Share_Site" }]);
    assert.deepEqual(r.criteria, GUEST_CRIT);
    // Alice (not a guest) on an account with a Rule row: the guest rule is neither matched nor "not checked"
    const st = stepsOf(ruleFacts(rulesFor("Account", [r, ownerRule("A", "Rule A", side("role", "UK_Rep"), TO_EMEA)])));
    assert.match(st[0], /^Shared by sharing rule 'Rule A'/);
    assert.ok(!st.some((x) => /Not checked|guest|ZZ Guest Rule/.test(x)), st.join(" | "));
  });

  await test("sharing rules: a rule field the viewer cannot read is named in words, with its label when known", () => {
    const crit = [{ field: "ZZ_Score__c", op: "equals", value: "5" }];
    const f = (describes) => ruleFacts({ ...rulesFor("Account", [critRule("C", "Criteria C", TO_EMEA, crit)]), values: { Account: {} }, unreadable: { Account: ["ZZ_Score__c"] }, describes: { Account: describes } });
    const withLabel = stepsOf(f(ZZ_DESC));
    assert.match(withLabel[1], /so it may match\. You cannot read the field 'ZZ Score' \(no field access, or a type of field that rules cannot be checked on\), so the page cannot say whether the record matches it$/);
    const bare = stepsOf(f({ fields: {}, recordTypes: [] }));
    assert.match(bare[1], /You cannot read the field 'ZZ_Score__c' \(/);
    // a field the viewer can read is not blamed; an unreadable field no rule here uses is not named
    const other = stepsOf(ruleFacts({ ...rulesFor("Account", [critRule("C", "Criteria C", TO_EMEA, crit)]), values: { Account: {} }, unreadable: { Account: ["ZZ_Other__c"] } }));
    assert.ok(!other.some((x) => /You cannot read/.test(x)));
  });

  await test("sharing rules: the reader notes the criteria fields the viewer cannot read, and a GuestRule row makes it read the rules", async () => {
    const xml = (inner) => `<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata"><soapenv:Body><readMetadataResponse><result><records><fullName>Account</fullName>${inner}</records></result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;
    const rule = "<sharingGuestRules><fullName>ZZ_Guest_Rule</fullName><accessLevel>Read</accessLevel><label>ZZ Guest Rule</label><sharedTo><guestUser>ZZ_Share_Site</guestUser></sharedTo><criteriaItems><field>Name</field><operation>startsWith</operation><value>Con</value></criteriaItems><criteriaItems><field>ZZ_Score__c</field><operation>lessThan</operation><value>10</value></criteriaItems></sharingGuestRules>";
    const o = fakeOrg({ meta: newMeta(xml(rule)) });
    const orig = o.api.fetch;
    // only a GuestRule row (no Rule row) on the account
    o.api.fetch = async (u, op) => (/FROM AccountShare/.test(decodeURIComponent(u)) ? { ok: true, status: 200, text: async () => JSON.stringify({ done: true, totalSize: 2, records: [{ UserOrGroupId: ID.maria, AccountAccessLevel: "All", RowCause: "Owner" }, { UserOrGroupId: ID.gEmea, AccountAccessLevel: "Read", RowCause: "GuestRule" }] }) } : orig(u, op));
    const f = await readRecordAccess(o.api, await readRecordContext(o.api, ID.rec), [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(o.meta.calls.length, 1, "a GuestRule row alone makes the page read the rules");
    assert.equal(f.sharing.rules.Account.items[0].kind, "guest");
    assert.deepEqual(f.sharing.values.Account, { Name: "Contoso (sample)" }, "the guest rule's readable field is read");
    assert.deepEqual(f.sharing.unreadable.Account, ["ZZ_Score__c"], "ZZ_Score__c is not in the describe: named as unreadable");
  });

  await test("criteria: a blank number gives 'no' for less than / greater than only when asked; case routing keeps 'maybe'", () => {
    const rule = (op, value = "10") => ({ criteria: [{ field: "ZZ_Score__c", op, value }], booleanFilter: "" });
    const state = (op, v, opts, desc = ZZ_DESC) => checkCriteria(rule(op), { ZZ_Score__c: v }, desc, opts).state;
    const on = { blankNumberIsNo: true };
    for (const op of ["lessThan", "greaterThan"]) {
      assert.equal(state(op, null, on), "no", `${op} on a blank number, opted in`);
      assert.equal(state(op, null), "maybe", `${op} on a blank number, default (case routing)`);
      assert.equal(state(op, null, {}), "maybe");
    }
    for (const op of ["lessOrEqual", "greaterOrEqual"]) assert.equal(state(op, null, on), "maybe", `${op} stays maybe`);
    assert.equal(state("lessThan", "5", on), "yes", "a real number still compares");
    assert.equal(state("greaterThan", "5", on), "no");
    assert.equal(state("lessThan", undefined, on), "maybe", "a field that was not read is still maybe");
    assert.equal(state("lessThan", null, on, { fields: {}, recordTypes: [] }), "maybe", "no describe: the type is unknown");
    const text = { fields: { zz_score__c: { name: "ZZ_Score__c", label: "S", type: "string", picklist: [] } }, recordTypes: [] };
    assert.equal(state("lessThan", null, on, text), "maybe", "a blank text is not a number");
    const date = { fields: { zz_score__c: { name: "ZZ_Score__c", label: "S", type: "date", picklist: [] } }, recordTypes: [] };
    assert.equal(state("lessThan", null, on, date), "maybe", "dates stay as they were");
    // the record access page turns it on for a rule: a blank score rules the rule out
    const lt = critRule("LT", "Less than 10", TO_EMEA, [{ field: "ZZ_Score__c", op: "lessThan", value: "10" }]);
    const st = stepsOf(ruleFacts({ ...rulesFor("Account", [lt]), values: { Account: { ZZ_Score__c: null } }, describes: { Account: ZZ_DESC } }));
    assert.equal(st[0], "Shared by a sharing rule with public group 'EMEA Sales' (no matching rule found)");
    assert.ok(st.some((x) => /^Ruled out: |does not match the rule's criteria/.test(x)), st.join(" | "));
  });

  await test("sharing rules: the 'may have changed' sentence shows once on the uncertain outcomes only, not on a clean match or a may-match", () => {
    // none fit (no rules, other group, other level, guest) and the one fitting rule says the owner does not match
    assert.equal(hints(stepsOf(ruleFacts(rulesFor("Account", [])))), 1);
    assert.equal(hints(stepsOf(ruleFacts(rulesFor("Account", [ownerRule("O", "Other", side("role", "UK_Rep"), side("group", "UK_Sales"))])))), 1);
    assert.equal(hints(stepsOf(ruleFacts(rulesFor("Account", [ownerRule("E", "Edit rule", side("role", "UK_Rep"), TO_EMEA, "Edit")])))), 1);
    const ownerNo = stepsOf(ruleFacts(rulesFor("Account", [ownerRule("R", "Rule R", side("role", "UK_Manager"), TO_EMEA), ownerRule("R2", "Rule R2", side("role", "France_Rep"), TO_EMEA)])));
    assert.equal(hints(ownerNo), 1, "two ruled-out rules: still once");
    assert.equal(ownerNo[2], HINT, "right after the reason line");
    // the one fitting rule says the record does not match (criteria side)
    const eq = [{ field: "Region__c", op: "equals", value: "East" }];
    const desc = { fields: { region__c: { name: "Region__c", label: "Region", type: "string", picklist: [] } }, recordTypes: [] };
    const crit = (values) => stepsOf(ruleFacts({ ...rulesFor("Account", [critRule("C", "Criteria C", TO_EMEA, eq)]), values: { Account: values }, describes: { Account: desc } }));
    assert.equal(hints(crit({ Region__c: "West" })), 1);
    // several fit
    const two = stepsOf(ruleFacts(rulesFor("Account", [ownerRule("A", "Rule A", side("role", "UK_Rep"), TO_EMEA), ownerRule("B", "Rule B", side("roleAndSubordinates", "Sales_Director"), TO_EMEA)])));
    assert.equal(hints(two), 1);
    // clean single match and a single may-match: no sentence
    assert.equal(hints(crit({ Region__c: "East" })), 0);
    assert.equal(hints(stepsOf(ruleFacts(rulesFor("Account", [ownerRule("T", "Terr", side("territory", "North"), TO_EMEA)])))), 0, "may match");
    assert.equal(hints(crit(undefined)), 0, "criteria not readable: may match");
    // never in the headline
    assert.ok(!two[0].includes("may have changed") && !ownerNo[0].includes("may have changed"));
    // the copied text carries it too
    assert.match(toPlainText(explain(ruleFacts(rulesFor("Account", [])))), /may have changed since this share was made/);
  });

  await test("sharing rules: the same sentence on account routes (once per route), not on a clean match", () => {
    const mk = (items) => {
      const f = acctFacts("Case", {
        rows: [{ who: ID.gEmea, level: "Read", cause: "Rule" }],
        owner: { id: ID.maria, name: "Maria Keller", roleId: ID.low, level: "None" },
        groups: [grpDev(ID.gEmea, "Regular", "EMEA Sales", "EMEA_Sales")],
        users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, memberOf: [{ groupId: ID.gEmea, memberId: ID.alice }] })],
      });
      f.roles = [{ id: ID.top, parentId: null, name: "Sales Director", apiName: "Sales_Director" }, { id: ID.mid, parentId: ID.top, name: "UK Manager", apiName: "UK_Manager" }, { id: ID.low, parentId: ID.mid, name: "UK Rep", apiName: "UK_Rep" }];
      f.sharing = rulesFor("Account", items);
      return explain(f).users[0].routes[0].steps;
    };
    const acc = { case: "Read", contact: "Read", opportunity: "Read" };
    assert.equal(hints(mk([])), 1, "none fit");
    assert.equal(hints(mk([ownerRule("AR", "A", side("role", "France_Rep"), TO_EMEA, "Edit", acc)])), 1, "one fits, owner does not match");
    assert.equal(hints(mk([ownerRule("A1", "A1", side("roleAndSubordinates", "UK_Manager"), TO_EMEA, "Edit", acc), ownerRule("A2", "A2", side("roleAndSubordinates", "Sales_Director"), TO_EMEA, "Edit", acc)])), 1, "several fit");
    assert.equal(hints(mk([ownerRule("AR", "A", side("roleAndSubordinates", "UK_Manager"), TO_EMEA, "Edit", acc)])), 0, "clean match");
  });

  await test("sharing rules: rules that were not read leave today's wording and say so in the notes; no rules facts keep the old note", () => {
    const f = ruleFacts({ rules: { Account: { read: false, error: "your user does not have the permission to read this through the Metadata API", items: [] }, }, values: {}, fromGroups: {} });
    const res = explain(f);
    assert.equal(res.users[0].routes[0].steps[0], "Shared by a sharing rule with public group 'EMEA Sales'");
    assert.ok(res.notes.some((n) => /^Sharing rules for Account could not be read \(your user does not have the permission to read this through the Metadata API\)\. A route through a sharing rule says only that a rule gave access, not which one\.$/.test(n)));
    assert.ok(!res.notes.some((n) => /is worked out, not read from the share row/.test(n)));
    const old = explain(ruleFacts(undefined));
    assert.ok(old.notes.some((n) => /which specific sharing rule gave access/.test(n)));
    assert.equal(old.users[0].routes[0].steps[0], "Shared by a sharing rule with public group 'EMEA Sales'");
    const ok = explain(ruleFacts(rulesFor("Account", [])));
    assert.ok(ok.notes.some((n) => /Which sharing rule gave access is worked out, not read from the share row/.test(n) && /Metadata API/.test(n)));
    assert.ok(!ok.notes.some((n) => /which specific sharing rule/.test(n)));
  });

  await test("sharing rules: account routes name the account's rule, use the account's owner and the Case access level of an Account rule", () => {
    const f = acctFacts("Case", {
      rows: [{ who: ID.gEmea, level: "Read", cause: "Rule" }],
      owner: { id: ID.maria, name: "Maria Keller", roleId: ID.low, level: "None" },
      groups: [grpDev(ID.gEmea, "Regular", "EMEA Sales", "EMEA_Sales")],
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, memberOf: [{ groupId: ID.gEmea, memberId: ID.alice }] })],
    });
    f.roles = [{ id: ID.top, parentId: null, name: "Sales Director", apiName: "Sales_Director" }, { id: ID.mid, parentId: ID.top, name: "UK Manager", apiName: "UK_Manager" }, { id: ID.low, parentId: ID.mid, name: "UK Rep", apiName: "UK_Rep" }, { id: ID.other, parentId: ID.top, name: "France Rep", apiName: "France_Rep" }];
    const acc = (case_) => ({ case: case_, contact: "Read", opportunity: "Read" });
    f.sharing = rulesFor("Account", [
      ownerRule("AR", "Accounts UK", side("roleAndSubordinates", "UK_Manager"), TO_EMEA, "Edit", acc("Read")),
      ownerRule("AX", "Cases edit", side("roleAndSubordinates", "UK_Manager"), TO_EMEA, "Edit", acc("Edit")), // gives Edit to cases: not this Read row
      ownerRule("AY", "No cases", side("roleAndSubordinates", "UK_Manager"), TO_EMEA, "Edit", acc("None")),
    ]);
    const st = explain(f).users[0].routes[0].steps;
    assert.equal(st[0], "The case belongs to account 'Contoso (sample)'");
    assert.equal(st[1], "The account is shared by sharing rule 'Accounts UK': accounts owned by role 'UK Manager' and the roles below it are shared with public group 'EMEA Sales' (Read/Write on the account), which gives view access to the account's cases");
    assert.equal(st[2], "The account owner, Maria Keller, is in role 'UK Manager' and the roles below it: this matches the rule");
    // the record's own rules (Case) are not used for the account's rows
    f.sharing = rulesFor("Case", [ownerRule("CR", "Case rule", side("role", "UK_Rep"), TO_EMEA)]);
    f.sharing.rules.Account = { read: true, error: "", items: [] };
    assert.deepEqual(explain(f).users[0].routes[0].steps.slice(1, 3), ["The account is shared by a sharing rule with public group 'EMEA Sales' (no matching rule found), which gives view access to the account's cases", "No sharing rules were found for Account. Look in Setup > Sharing Settings, under the Account sharing rules"]);
  });

  await test("sharing rules: a territory name and a territory rule's from side are shown by name; a role-above route keeps the rule words", () => {
    const f = ruleFacts(rulesFor("Account", [{ ...ownerRule("TR", "Terr rule", side("territory", "North"), side("territoryAndSubordinates", "EMEA_All")), kind: "territory" }]), {
      territories: { on: true, items: [{ id: ID.t1, parentId: null, name: "EMEA", apiName: "EMEA_All" }, { id: ID.t2, parentId: ID.t1, name: "UK", apiName: "North" }], record: [] },
      groups: [grp(ID.gTerrSub, "TerritoryAndSubordinates", "EMEA", ID.t1, true)],
      shares: { available: true, rows: [{ who: ID.gTerrSub, level: "Read", cause: "Rule" }] },
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, territoryIds: [ID.t1] })],
    });
    const st = stepsOf(f)[0];
    assert.match(st, /^Shared by sharing rule 'Terr rule': accounts in territory 'UK' are shared with territory 'EMEA' and the territories below it \(Read only\)$/);
    const boss = ruleFacts(rulesFor("Account", [ownerRule("A", "Rule A", side("role", "UK_Rep"), TO_EMEA)]), {
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, roleId: ID.top, roleName: "Sales Director" })],
      groups: [{ ...grpDev(ID.gEmea, "Regular", "EMEA Sales", "EMEA_Sales"), includeBosses: true }],
      memberRoles: { [ID.gEmea]: { roles: [{ roleId: ID.low, example: "Maria Keller", count: 1 }], users: 1, capped: false } },
    });
    assert.match(explain(boss).users[0].routes.find((r) => /^Shared/.test(r.steps[0])).steps[0], /^Shared by sharing rule 'Rule A': accounts owned by role 'UK Rep' are shared with public group 'EMEA Sales' \(Read only\), which also gives access to managers$/);
  });


  // ---------- issue 26 follow-up: territories, labels and names (a tester found two confident wrong answers) ----------

  const picklistDesc = {
    fields: {
      unit__c: { name: "Unit__c", label: "Business Unit", type: "picklist", picklist: [{ value: "Alpha", label: "Alpha Works" }, { value: "BETA", label: "Beta Services (BS)" }, { value: "Same", label: "Same" }] },
      flags__c: { name: "Flags__c", label: "Flags", type: "multipicklist", picklist: [{ value: "F_ONE", label: "Flag One" }, { value: "F_TWO", label: "Flag Two" }, { value: "F_THREE", label: "Flag Three" }] },
      recordtypeid: { name: "RecordTypeId", label: "Record Type ID", type: "reference", picklist: [] },
      active__c: { name: "Active__c", label: "Active", type: "boolean", picklist: [] },
      size__c: { name: "Size__c", label: "Size", type: "double", picklist: [] },
      day__c: { name: "Day__c", label: "Day", type: "date", picklist: [] },
    },
    recordTypes: [{ id: "012000000000001AAA", name: "Main Kind", developerName: "Main_Kind" }, { id: "012000000000002AAA", name: "Other Kind", developerName: "Other_Kind" }],
  };
  const critLead = (criteria, values, describes = { Account: picklistDesc }, bf = "") =>
    stepsOf(ruleFacts({ ...rulesFor("Account", [critRule("C", "Crit", TO_EMEA, criteria, "Read", bf)]), values: { Account: values }, describes }));
  const verdictOf = (steps) => (/^Shared by sharing rule/.test(steps[0]) ? (/may match$/.test(steps[1]) ? "maybe" : "yes") : /does not match/.test(steps.join("|")) ? "no" : "maybe");
  const one = (field, op, value, rec, describes) => verdictOf(critLead([{ field, op, value }], { [field]: rec }, describes));

  await test("sharing rules: a territory rule written Model.Territory is found for the bare territory of the share row, and the model is checked when known", () => {
    assert.equal(terrBare("Model_One.North"), "North");
    assert.equal(terrBare("North"), "North");
    const mk = (target, modelApi) => ruleFacts(rulesFor("Account", [ownerRule("TR", "Terr share", side("role", "UK_Rep"), target)]), {
      territories: { on: true, items: [{ id: ID.t1, parentId: null, name: "EMEA", apiName: "EMEA_All", modelApi }], record: [] },
      groups: [grp(ID.gTerrSub, "TerritoryAndSubordinates", "EMEA", ID.t1, true)],
      shares: { available: true, rows: [{ who: ID.gTerrSub, level: "Read", cause: "Rule" }] },
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, territoryIds: [ID.t1] })],
    });
    const hit = stepsOf(mk(side("territoryAndSubordinates", "Model_One.EMEA_All"), "Model_One"));
    assert.match(hit[0], /^Shared by sharing rule 'Terr share': accounts owned by role 'UK Rep' are shared with territory 'EMEA' and the territories below it \(Read only\)$/);
    assert.match(stepsOf(mk(side("territoryAndSubordinates", "Model_One.EMEA_All"), ""))[0], /^Shared by sharing rule 'Terr share'/, "model not known: the bare match is accepted");
    assert.match(stepsOf(mk(side("territoryAndSubordinates", "EMEA_All"), "Model_One"))[0], /^Shared by sharing rule 'Terr share'/, "a rule side with no model prefix still matches");
    assert.match(stepsOf(mk(side("territoryAndSubordinates", "Model_Two.EMEA_All"), "Model_One"))[0], /no matching rule found/, "another model's territory is not this one");
    assert.match(stepsOf(mk(side("territory", "Model_One.EMEA_All"), "Model_One"))[0], /no matching rule found/, "the kind (and below or not) still has to agree");
    // the from side of a territory rule shows the bare territory's name
    const from = ruleFacts(rulesFor("Account", [{ ...ownerRule("TR", "Terr rule", side("territory", "Model_One.North"), side("territoryAndSubordinates", "Model_One.EMEA_All")), kind: "territory" }]), {
      territories: { on: true, items: [{ id: ID.t1, parentId: null, name: "EMEA", apiName: "EMEA_All", modelApi: "Model_One" }, { id: ID.t2, parentId: ID.t1, name: "UK", apiName: "North", modelApi: "Model_One" }], record: [] },
      groups: [grp(ID.gTerrSub, "TerritoryAndSubordinates", "EMEA", ID.t1, true)],
      shares: { available: true, rows: [{ who: ID.gTerrSub, level: "Read", cause: "Rule" }] },
      users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, territoryIds: [ID.t1] })],
    });
    assert.match(stepsOf(from)[0], /accounts in territory 'UK' are shared with territory 'EMEA'/);
  });

  await test("sharing rules: a picklist rule stored by label matches the record's API value, by value too, and a certain mismatch says no", () => {
    assert.equal(one("Unit__c", "equals", "Alpha Works", "Alpha"), "yes", "label of the value");
    assert.equal(one("Unit__c", "equals", "Alpha", "Alpha"), "yes", "the value itself (label = value or written as the value)");
    assert.equal(one("Unit__c", "equals", "Beta Services (BS)", "BETA"), "yes", "label with brackets");
    assert.equal(one("Unit__c", "equals", "Same", "Same"), "yes", "label equals value");
    assert.equal(one("Unit__c", "equals", "Beta Services (BS)", "Alpha"), "no", "another entry's label: certain");
    assert.equal(one("Unit__c", "equals", "Gone Label", "Alpha"), "maybe", "a text no entry has: could be an old label, so not a fact");
    assert.equal(one("Unit__c", "equals", "Alpha Works", "Unlisted"), "maybe", "a value the describe does not list");
    assert.equal(one("Unit__c", "notEqual", "Beta Services (BS)", "Alpha"), "yes");
    assert.equal(one("Unit__c", "equals", "Alpha Works,Beta Services (BS)", "BETA"), "yes", "several written values");
    assert.equal(one("Unit__c", "equals", "Alpha Works", null), "no", "an empty field is certain");
    // no describe: only an identical text is a fact
    assert.equal(one("Unit__c", "equals", "Alpha Works", "Alpha", {}), "maybe");
    assert.equal(one("Unit__c", "equals", "Alpha", "Alpha", {}), "yes");
    // the match line says the field label, and the no line shows the label of the value
    const no = critLead([{ field: "Unit__c", op: "equals", value: "Beta Services (BS)" }], { Unit__c: "Alpha" });
    assert.match(no.join("|"), /does not match the rule's criteria \(Business Unit equals Beta Services \(BS\); Business Unit is "Alpha Works"\)/);
    assert.equal(no[0], "Shared by a sharing rule with public group 'EMEA Sales' (no matching rule found)");
  });

  await test("sharing rules: a multi-select rule is compared per value, by label or value", () => {
    assert.equal(one("Flags__c", "includes", "Flag One", "F_ONE;F_TWO"), "yes");
    assert.equal(one("Flags__c", "includes", "Flag Three", "F_ONE;F_TWO"), "no");
    assert.equal(one("Flags__c", "excludes", "Flag Three", "F_ONE;F_TWO"), "yes");
    assert.equal(one("Flags__c", "includes", "Nothing like it", "F_ONE"), "maybe");
    assert.equal(one("Flags__c", "equals", "Flag One;Flag Two", "F_TWO;F_ONE"), "maybe", "rule values are split at commas only; a semicolon text is not guessed");
    assert.equal(one("Flags__c", "equals", "Flag One,Flag Two", "F_TWO;F_ONE"), "yes");
    assert.equal(one("Flags__c", "equals", "Flag One,Flag Two", "F_ONE"), "no");
  });

  await test("sharing rules: a record type rule written by name matches the record's Id (15 or 18 characters) through describe; unknown is may match", () => {
    assert.equal(one("RecordTypeId", "equals", "Main Kind", "012000000000001AAA"), "yes");
    assert.equal(one("RecordTypeId", "equals", "Main_Kind", "012000000000001"), "yes", "developer name, 15 characters");
    assert.equal(one("RecordTypeId", "equals", "Other Kind", "012000000000001AAA"), "no", "another record type of this object");
    assert.equal(one("RecordTypeId", "notEqual", "Other Kind", "012000000000001AAA"), "yes");
    assert.equal(one("RecordTypeId", "equals", "Renamed Kind", "012000000000001AAA"), "maybe");
    assert.equal(one("RecordTypeId", "equals", "Main Kind", "012000000000001AAA", {}), "maybe", "no describe: a name cannot be mapped");
    assert.equal(one("RecordTypeId", "equals", "012000000000001AAA", "012000000000001AAA", {}), "yes", "an Id written in the rule");
    const yes = critLead([{ field: "RecordTypeId", op: "equals", value: "Main Kind" }], { RecordTypeId: "012000000000001AAA" });
    assert.equal(yes[1], "The record matches the rule's criteria (Record Type ID equals Main Kind)");
  });

  await test("sharing rules: booleans, numbers and dates compare by type; what cannot be mapped is may match", () => {
    assert.equal(one("Active__c", "equals", "True", true), "yes");
    assert.equal(one("Active__c", "equals", "False", true), "no");
    assert.equal(one("Active__c", "equals", "yes please", true), "maybe");
    assert.equal(one("Size__c", "equals", "5", 5.0), "yes");
    assert.equal(one("Size__c", "equals", "5", 6), "no");
    assert.equal(one("Size__c", "equals", "USD 5", 5), "maybe");
    assert.equal(one("Size__c", "greaterThan", "4", 5), "yes");
    assert.equal(one("Day__c", "equals", "2024-03-05", "2024-03-05"), "yes");
    assert.equal(one("Day__c", "equals", "2024-03-06", "2024-03-05"), "no");
    assert.equal(one("Day__c", "equals", "3/5/2024", "2024-03-05"), "maybe", "an ambiguous date format is not guessed");
    assert.equal(one("Day__c", "lessThan", "2024-04-01", "2024-03-05"), "yes");
  });

  await test("sharing rules: a rule to the same group at another level is listed, never 'none shares with this group'", () => {
    const f = ruleFacts(rulesFor("Account", [ownerRule("E", "Edit rule", side("role", "UK_Rep"), TO_EMEA, "Edit")]));
    const st = stepsOf(f);
    assert.equal(st[0], "Shared by a sharing rule with public group 'EMEA Sales' (no matching rule found)");
    assert.equal(st[1], "One rule shares with this group, but not at the level of this row. Look in Setup > Sharing Settings, under the Account sharing rules");
    assert.match(st[3], /^Rule 'Edit rule' shares with this group at Read\/Write, not Read only; Salesforce keeps the highest level on the share row\. The record's owner, Maria Keller, is in role 'UK Rep': this matches the rule$/);
    assert.ok(!st.join("|").includes("none shares"));
  });

  await test("sharing rules: the reader reads rules only when a Rule share row exists, with the one fixed request, and keeps them for the page session", async () => {
    const xml = (inner) => `<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata"><soapenv:Body><readMetadataResponse><result><records><fullName>Account</fullName>${inner}</records></result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;
    const rule = "<sharingCriteriaRules><fullName>Named</fullName><accessLevel>Read</accessLevel><label>Named rule</label><sharedTo><group>EMEA_Sales</group></sharedTo><criteriaItems><field>Name</field><operation>equals</operation><value>Contoso (sample)</value></criteriaItems></sharingCriteriaRules>";
    const { api, log, meta } = fakeOrg({ meta: newMeta(xml(rule)) });
    const cache = createReadCache();
    const ctx = await readRecordContext(api, ID.rec);
    const f = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.equal(meta.calls.length, 1);
    assert.equal(meta.calls[0].method, "POST");
    assert.match(meta.calls[0].url, /\/services\/Soap\/m\/67\.0$/);
    assert.match(meta.calls[0].body, /<type>SharingRules<\/type><fullNames>Account<\/fullNames>/);
    assert.ok(!meta.calls[0].body.includes("Contoso"), "no org text goes into the request");
    assert.equal(f.sharing.rules.Account.read, true);
    assert.equal(f.sharing.rules.Account.items[0].label, "Named rule");
    assert.deepEqual(f.sharing.values.Account, { Name: "Contoso (sample)" });
    assert.ok(f.sharing.describes.Account.fields.name, "the describe facts (label, type, picklist) for the criteria fields are kept");
    assert.ok(Array.isArray(f.sharing.describes.Account.recordTypes));
    assert.ok(log.every((l) => l.method === "GET"), "the REST reads are still GET only");
    assert.ok(log.some((l) => /^SELECT Name FROM Account WHERE Id = '001000000000001AAA'$/.test(l.q || "")), "the record's values for the criteria: one SELECT");
    // the group on the share row has an API name (DeveloperName), so the rule is named
    const rt = explain(f).users[0].routes.find((r) => /^Shared/.test(r.steps[0]));
    assert.match(rt.steps[0], /^Shared by sharing rule 'Named rule': accounts where Name equals Contoso \(sample\) are shared with public group 'EMEA Sales' \(Read only\)$/);
    assert.equal(rt.steps[1], "The record matches the rule's criteria (Name equals Contoso (sample))");
    // a second Explain with the same cache does not ask again
    await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.equal(meta.calls.length, 1, "kept for the page session");
    // a different object with no Rule row: no request at all
    const none = fakeOrg({ meta: newMeta(xml(rule)) });
    const orig = none.api.fetch;
    none.api.fetch = async (u, o) => (/FROM AccountShare/.test(decodeURIComponent(u)) ? { ok: true, status: 200, text: async () => JSON.stringify({ done: true, totalSize: 1, records: [{ UserOrGroupId: ID.maria, AccountAccessLevel: "All", RowCause: "Owner" }] }) } : orig(u, o));
    const c2 = await readRecordContext(none.api, ID.rec);
    const f2 = await readRecordAccess(none.api, c2, [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(none.meta.calls.length, 0);
    assert.equal(f2.sharing, undefined);
  });

  await test("sharing rules: a failed rules read (no permission) leaves the page working, with today's wording and a plain note; a failure is not kept", async () => {
    const { api, meta } = fakeOrg(); // the default answer is a permission fault
    const cache = createReadCache();
    const ctx = await readRecordContext(api, ID.rec);
    const f = await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.equal(f.sharing.rules.Account.read, false);
    assert.match(f.sharing.rules.Account.error, /^your user does not have the permission to read this through the Metadata API/);
    assert.ok(f.warnings.some((w) => /^Sharing rules for Account: /.test(w)));
    const res = explain(f);
    assert.equal(res.verdict, "Alice Smith can edit this record.");
    assert.ok(res.users[0].routes.some((r) => r.steps[0] === "Shared by a sharing rule with public group 'EMEA Sales'"));
    assert.ok(res.notes.some((n) => /^Sharing rules for Account could not be read \(your user does not have the permission/.test(n)));
    await readRecordAccess(api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.equal(meta.calls.length, 2, "asked again next time");
  });

  // ---------- an unfinished sharing recalculation (issue 98) ----------

  const NOW = new Date(2026, 11, 13, 16, 0, 0);
  const at = (h, m, sec = 0, day = 13) => new Date(2026, 11, day, h, m, sec).toISOString();
  const aud = (action, display, created) => ({ action, display, created });
  const OPEN1 = { read: true, error: "", open: [{ kind: "object", what: "Account", started: at(14, 5) }] };
  // explain() has no clock argument, so its tests need a recalculation that started at 14:05 on the real current local day
  const _d = new Date();
  const OPEN_TODAY = { read: true, error: "", open: [{ kind: "object", what: "Account", started: new Date(_d.getFullYear(), _d.getMonth(), _d.getDate(), 14, 5, 0).toISOString() }] };
  const ruleFor = (recalc, items) => ruleFacts({ ...rulesFor("Account", items), recalc });
  const stepsAt = (f) => { const res = explain(f); return { steps: res.users[0].routes[0].steps, notes: res.notes }; };
  const NOTE_UNREAD = "The Setup Audit Trail could not be read, so the page did not check whether a sharing recalculation is still running.";
  const SENT1 = "Salesforce started recalculating sharing rules for Account at 14:05 today and the Setup Audit Trail shows no finish yet, so its shares may still be catching up.";

  await test("recalculation: starts and completions are paired by kind and by the text after the colon", () => {
    const S = "recalcSharingRuleStart", C = "recalcSharingRuleComplete", SS = "recalcSingleSharingRuleStart", SC = "recalcSingleSharingRuleComplete";
    // same second = done; the completion listed before its start (newest first) = done
    assert.deepEqual(openRecalcs([aud(S, "Initiated sharing rule recalculation: Account", at(14, 5, 3)), aud(C, "Completed sharing rule recalculation: Account", at(14, 5, 3))]), []);
    assert.deepEqual(openRecalcs([aud(C, "Completed sharing rule recalculation: Account", at(14, 5, 3)), aud(S, "Initiated sharing rule recalculation: Account", at(14, 5, 3))]), []);
    // a start with no completion is open
    assert.deepEqual(openRecalcs([aud(S, "Initiated sharing rule recalculation: Account", at(14, 5))]), [{ kind: "object", what: "Account", plain: true, started: at(14, 5) }]);
    // two objects, one open
    const two = openRecalcs([
      aud(C, "Completed sharing rule recalculation: Account", at(14, 9)), aud(S, "Initiated sharing rule recalculation: Account", at(14, 5)),
      aud(S, "Initiated sharing rule recalculation: Account Plan", at(14, 6)),
    ]);
    assert.deepEqual(two.map((o) => o.what), ["Account Plan"]);
    // a completion for another object does not close it; a single-rule completion does not close an all-rules start
    assert.equal(openRecalcs([aud(S, "Initiated sharing rule recalculation: Account", at(14, 5)), aud(C, "Completed sharing rule recalculation: Case", at(14, 6))]).length, 1);
    assert.equal(openRecalcs([aud(S, "Initiated sharing rule recalculation: Account", at(14, 5)), aud(SC, "Completed Case Criteria Rule recalculation: Account", at(14, 6))]).length, 1);
    // single rule: key is the rule's name
    const single = openRecalcs([aud(SS, "Initiated Case Criteria Rule recalculation: Smart Order Case Sharing", at(14, 5)), aud(SS, "Initiated Case Owner Rule recalculation: Other Rule", at(14, 6)), aud(SC, "Completed Case Owner Rule recalculation: Other Rule", at(14, 7))]);
    assert.deepEqual(single, [{ kind: "rule", what: "Smart Order Case Sharing", plain: true, ruleObject: "Case", started: at(14, 5) }]);
    // no colon: the family alone is the key; a completion with no start is ignored; an earlier completion does not close a later start
    assert.deepEqual(openRecalcs([aud(S, "Initiated sharing rule recalculation", at(14, 5))]).map((o) => o.what), [""]);
    assert.deepEqual(openRecalcs([aud(S, "Initiated sharing rule recalculation", at(14, 5)), aud(C, "Completed sharing rule recalculation", at(14, 6))]), []);
    assert.deepEqual(openRecalcs([aud(C, "Completed sharing rule recalculation: Account", at(14, 6))]), []);
    assert.equal(openRecalcs([aud(C, "Completed sharing rule recalculation: Account", at(14, 4)), aud(S, "Initiated sharing rule recalculation: Account", at(14, 5))]).length, 1);
    // other actions and the Salesforce date style (+0000) are handled
    assert.deepEqual(openRecalcs([aud("changedUserEmail", "x: y", at(1, 1)), aud(S, "Initiated sharing rule recalculation: Account", "2026-12-13T14:05:00.000+0000")]).length, 1);
    assert.deepEqual(openRecalcs(null), []);
  });

  await test("recalculation: the time is in the person's local time, plain", () => {
    assert.equal(recalcWhen(at(14, 5), NOW), "14:05 today");
    assert.equal(recalcWhen(at(23, 50, 0, 12), NOW), "23:50 yesterday");
    assert.equal(recalcWhen(at(9, 3, 0, 10), NOW), "09:03 on 10 Dec");
    assert.equal(recalcSentence(OPEN1, NOW), SENT1);
    assert.equal(recalcSentence({ read: false, open: [{ kind: "object", what: "Account", started: at(14, 5) }] }, NOW), "");
    assert.equal(recalcSentence({ read: true, open: [] }, NOW), "");
    assert.equal(recalcSentence(undefined, NOW), "");
    assert.equal(recalcSentence({ read: true, open: [{ kind: "rule", what: "Smart Order Case Sharing", started: at(14, 5) }] }, NOW),
      "Salesforce started recalculating the sharing rule 'Smart Order Case Sharing' at 14:05 today and the Setup Audit Trail shows no finish yet, so its shares may still be catching up.");
    const five = { read: true, open: ["A", "B", "C", "D", "E"].map((w, i) => ({ kind: i === 1 ? "rule" : "object", what: w, started: at(14, i) })) };
    assert.equal(recalcSentence(five, NOW),
      "Salesforce started recalculating sharing rules for A (at 14:00 today), the sharing rule 'B' (at 14:01 today), sharing rules for C (at 14:02 today) and 2 more, and the Setup Audit Trail shows no finish for them yet, so shares may still be catching up.");
  });

  await test("recalculation: an open one replaces the generic sentence on each uncertain outcome, in the same place", () => {
    const eq = [{ field: "Region__c", op: "equals", value: "East" }];
    const desc = { fields: { region__c: { name: "Region__c", label: "Region", type: "string", picklist: [] } }, recordTypes: [] };
    const none = stepsAt(ruleFor(OPEN_TODAY, [])).steps;
    assert.equal(none[2], SENT1); assert.equal(hints(none), 0);
    assert.match(none[1], /^No sharing rules were found for Account/);
    const owner = stepsAt(ruleFor(OPEN_TODAY, [ownerRule("O", "Other", side("role", "UK_Rep"), side("group", "UK_Sales"))])).steps;
    assert.equal(owner[2], SENT1);
    const lvl = stepsAt(ruleFor(OPEN_TODAY, [ownerRule("E", "Edit rule", side("role", "UK_Rep"), TO_EMEA, "Edit")])).steps;
    assert.ok(lvl.includes(SENT1) && hints(lvl) === 0);
    const crit = stepsAt({ ...ruleFor(OPEN_TODAY, [critRule("C", "Criteria C", TO_EMEA, eq)]), sharing: { ...rulesFor("Account", [critRule("C", "Criteria C", TO_EMEA, eq)]), recalc: OPEN_TODAY, values: { Account: { Region__c: "West" } }, describes: { Account: desc } } }).steps;
    assert.ok(crit.includes(SENT1) && hints(crit) === 0, "the one rule says the record does not match");
    const two = stepsAt(ruleFor(OPEN_TODAY, [ownerRule("A", "Rule A", side("role", "UK_Rep"), TO_EMEA), ownerRule("B", "Rule B", side("roleAndSubordinates", "Sales_Director"), TO_EMEA)])).steps;
    assert.equal(two[1], SENT1, "several fit: same position as the generic sentence");
    assert.ok(!two[0].includes("catching up"), "never in the headline");
    // the copied text carries it
    assert.match(toPlainText(explain(ruleFor(OPEN_TODAY, []))), /Salesforce started recalculating sharing rules for Account at 14:05 today/);
  });

  await test("recalculation (issue 215): only the route's object or rules count; what the page cannot place is kept and says so", () => {
    const S = "recalcSharingRuleStart", SS = "recalcSingleSharingRuleStart";
    const todayAt = (h, m) => new Date(_d.getFullYear(), _d.getMonth(), _d.getDate(), h, m, 0).toISOString();
    const rc = (action, display) => ({ read: true, error: "", open: openRecalcs([aud(action, display, todayAt(14, 5))]) });
    const outcome = (recalc, items = []) => stepsAt(ruleFor(recalc, items));
    const GENERIC = "The rule or the record may have changed since this share was made, or Salesforce may still be updating its shares.";
    // flag on the entries
    assert.equal(openRecalcs([aud(S, "Initiated sharing rule recalculation: Account", at(14, 5))])[0].plain, true);
    assert.equal(openRecalcs([aud(S, "Neuberechnung der Freigaberegel gestartet: Konto", at(14, 5))])[0].plain, false);
    assert.equal(openRecalcs([aud(S, "Initiated sharing rule recalculation", at(14, 5))])[0].plain, false);
    assert.equal(openRecalcs([aud(SS, "Initiated Case Criteria Rule recalculation: X", at(14, 5))])[0].plain, true);
    // whole object: match shows the sentence (case and spaces ignored); another object is dropped and the generic sentence stays
    assert.equal(outcome(rc(S, "Initiated sharing rule recalculation:  account ")).steps[2], "Salesforce started recalculating sharing rules for account at 14:05 today and the Setup Audit Trail shows no finish yet, so its shares may still be catching up.");
    assert.equal(outcome(rc(S, "Initiated sharing rule recalculation: Account")).steps[2], SENT1);
    const other = outcome(rc(S, "Initiated sharing rule recalculation: Account Plan"));
    assert.equal(other.steps[2], GENERIC); assert.ok(!other.steps.join("|").includes("Audit Trail")); assert.ok(!other.notes.includes(NOTE_UNREAD));
    // single rule: by label, by API name; a rule the route did not consider is dropped
    const o1 = { read: true, open: openRecalcs([aud(SS, "Initiated Account Criteria Rule recalculation: Rule A", at(14, 5))]) };
    const o2 = { read: true, open: openRecalcs([aud(SS, "Initiated Account Criteria Rule recalculation: A", at(14, 5))]) };
    const o3 = { read: true, open: openRecalcs([aud(SS, "Initiated Account Criteria Rule recalculation: Not Considered", at(14, 5))]) };
    const names = { objectNames: ["Account"], ruleNames: ["Rule A", "A"] };
    assert.equal(recalcsForRoute(o1.open, names).length, 1);
    assert.equal(recalcsForRoute(o2.open, names).length, 1, "by API name");
    assert.equal(recalcsForRoute(o3.open, names).length, 1, "its own text names the route's object (issue 217)");
    assert.equal(recalcsForRoute(o3.open, { objectNames: ["Case"], ruleNames: ["Rule A"] }).length, 0, "another object and not a rule read");
    assert.equal(recalcsForRoute(o1.open, { objectNames: ["Account"], ruleNames: [] }).length, 1);
    // the route's own rules: a ruled-out candidate counts too
    assert.equal(recalcsForRoute(o3.open, { objectNames: [], ruleNames: ["Not Considered"] }).length, 1);
    // end to end: two rules fit, the open single-rule recalculation names one of them (label, then API name) or something else
    const two = [ownerRule("A", "Rule A", side("role", "UK_Rep"), TO_EMEA), ownerRule("B", "Rule B", side("roleAndSubordinates", "Sales_Director"), TO_EMEA)];
    assert.match(outcome(rc(SS, "Initiated Account Criteria Rule recalculation: Rule A"), two).steps[1], /^Salesforce started recalculating the sharing rule 'Rule A' at 14:05 today/);
    assert.match(outcome(rc(SS, "Initiated Account Criteria Rule recalculation: B"), two).steps[1], /^Salesforce started recalculating the sharing rule 'B' at 14:05 today/);
    assert.equal(outcome(rc(SS, "Initiated Case Criteria Rule recalculation: Elsewhere"), two).steps[1], GENERIC, "another object, name not read");
    // can't tell: no colon, or another language
    const noColon = outcome(rc(S, "Initiated sharing rule recalculation"));
    const de = outcome(rc(S, "Neuberechnung der Freigaberegel gestartet: Konto"));
    for (const r of [noColon, de]) {
      assert.match(r.steps[2], /^Salesforce started recalculating sharing rules at 14:05 today and the Setup Audit Trail shows no finish yet; the page could not tell whether it concerns Account sharing rules, so shares may still be catching up\.$/);
    }
    // mixed: one line, matched wording plus the unsure one
    const mixed = recalcSentence({ read: true, objectLabel: "Account", open: [{ kind: "object", what: "Account", started: at(14, 5), unsure: false }, { kind: "object", what: "Konto", started: at(14, 6), unsure: true }] }, NOW);
    assert.equal(mixed, "Salesforce started recalculating sharing rules for Account (at 14:05 today), sharing rules the page could not match to Account (at 14:06 today), and the Setup Audit Trail shows no finish for them yet, so shares may still be catching up.");
    // account route: only "Account" (not the child object) counts
    const acct = { objectNames: ["Account"], ruleNames: [] };
    assert.equal(recalcsForRoute(openRecalcs([aud(S, "Initiated sharing rule recalculation: Account", at(14, 5))]), acct).length, 1);
    assert.equal(recalcsForRoute(openRecalcs([aud(S, "Initiated sharing rule recalculation: Case", at(14, 5))]), acct).length, 0);
    assert.deepEqual(recalcsForRoute(undefined), []);
  });

  await test("recalculation (issue 217): a deleted or renamed rule's recalculation counts by the object in its own text", () => {
    const SS = "recalcSingleSharingRuleStart";
    const todayAt = (h, m) => new Date(_d.getFullYear(), _d.getMonth(), _d.getDate(), h, m, 0).toISOString();
    const rc = (display) => ({ read: true, error: "", open: openRecalcs([aud(SS, display, todayAt(14, 5))]) });
    const GENERIC = "The rule or the record may have changed since this share was made, or Salesforce may still be updating its shares.";
    const objOf = (d) => openRecalcs([aud(SS, d, at(14, 5))])[0].ruleObject;
    // the parse
    assert.equal(objOf("Initiated Account Criteria Rule recalculation: X"), "Account");
    assert.equal(objOf("Initiated Case Owner Rule recalculation: X"), "Case");
    assert.equal(objOf("Initiated Account Territory Rule recalculation: X"), "Account");
    assert.equal(objOf("Initiated Account Plan Criteria Rule recalculation: X"), "Account Plan");
    assert.equal(objOf("Initiated Guest User Sharing Rule recalculation: X"), "");
    const acct = { objectNames: ["Account"], ruleNames: ["Rule A"] };
    const n = (d, r = acct) => recalcsForRoute(openRecalcs([aud(SS, d, at(14, 5))]), r);
    // same object, name not read (deleted rule): counted, sure
    assert.deepEqual(n("Initiated Account Criteria Rule recalculation: Gone").map((o) => o.unsure), [false]);
    assert.equal(n("Initiated Account Owner Rule recalculation: Gone").length, 1);
    assert.equal(n("Initiated account criteria rule recalculation: Gone").length, 1, "case ignored");
    // other object, name not read: dropped; "Account Plan" is not Account
    assert.equal(n("Initiated Case Criteria Rule recalculation: Gone").length, 0);
    assert.equal(n("Initiated Account Plan Criteria Rule recalculation: Gone").length, 0);
    // other object but the name is a rule the route read: still counts
    assert.equal(n("Initiated Case Criteria Rule recalculation: Rule A").length, 1);
    // guest form, unknown name: kept as unsure; known name: sure
    assert.deepEqual(n("Initiated Guest User Sharing Rule recalculation: Gone").map((o) => o.unsure), [true]);
    assert.deepEqual(n("Initiated Guest User Sharing Rule recalculation: Rule A").map((o) => o.unsure), [false]);
    // end to end through the "no rule fits" path
    assert.match(stepsAt(ruleFor(rc("Initiated Account Criteria Rule recalculation: Gone"), [])).steps[2], /^Salesforce started recalculating the sharing rule 'Gone' at 14:05 today/);
    assert.equal(stepsAt(ruleFor(rc("Initiated Account Plan Criteria Rule recalculation: Gone"), [])).steps[2], GENERIC);
    assert.match(stepsAt(ruleFor(rc("Initiated Guest User Sharing Rule recalculation: Gone"), [])).steps[2], /the page could not tell whether it concerns Account sharing rules/);
  });

  await test("recalculation: a clean single match or a may-match never gets the sentence", () => {
    const clean = stepsAt(ruleFor(OPEN_TODAY, [ownerRule("UK", "UK to EMEA", side("role", "UK_Rep"), TO_EMEA)]));
    assert.ok(!clean.steps.join("|").includes("catching up") && !clean.steps.join("|").includes("Audit Trail"));
    assert.ok(!clean.notes.includes(NOTE_UNREAD));
    const may = stepsAt(ruleFor(OPEN_TODAY, [ownerRule("T", "Terr", side("territory", "North"), TO_EMEA)]));
    assert.ok(!may.steps.join("|").includes("catching up"));
  });

  await test("recalculation: not read gives the generic sentence and one note; read with nothing open gives the generic sentence and no note", () => {
    for (const recalc of [undefined, { read: false, error: "boom", open: [] }]) {
      const r = stepsAt(ruleFor(recalc, []));
      assert.equal(hints(r.steps), 1);
      assert.equal(r.notes.filter((n) => n === NOTE_UNREAD).length, 1);
    }
    const ok = stepsAt(ruleFor({ read: true, error: "", open: [] }, []));
    assert.equal(hints(ok.steps), 1);
    assert.ok(!ok.notes.includes(NOTE_UNREAD));
    // a clean match with no read: no note (nothing uncertain was shown)
    assert.ok(!stepsAt(ruleFor(undefined, [ownerRule("UK", "UK to EMEA", side("role", "UK_Rep"), TO_EMEA)])).notes.includes(NOTE_UNREAD));
  });

  await test("recalculation: the reader asks with one SELECT, only when a Rule row exists and rules were read; a failure is soft", async () => {
    const xml = (inner) => `<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata"><soapenv:Body><readMetadataResponse><result><records><fullName>Account</fullName>${inner}</records></result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;
    const audit = [
      { Action: "recalcSharingRuleComplete", Display: "Completed sharing rule recalculation: Case", CreatedDate: "2026-12-13T09:01:00.000+0000" },
      { Action: "recalcSharingRuleStart", Display: "Initiated sharing rule recalculation: Case", CreatedDate: "2026-12-13T09:00:00.000+0000" },
      { Action: "recalcSharingRuleStart", Display: "Initiated sharing rule recalculation: Account", CreatedDate: "2026-12-13T09:05:00.000+0000" },
    ];
    const o = fakeOrg({ meta: newMeta(xml("")), audit });
    const ctx = await readRecordContext(o.api, ID.rec);
    const f = await readRecordAccess(o.api, ctx, [{ id: ID.alice, name: "Alice Smith" }]);
    const qs = o.log.filter((l) => /SetupAuditTrail/.test(l.q || ""));
    assert.equal(qs.length, 1);
    assert.match(qs[0].q, /^SELECT Action, Display, CreatedDate FROM SetupAuditTrail WHERE CreatedDate >= \d{4}-\d\d-\d\dT[\d:.]+Z AND Action IN \('recalcSharingRuleStart', 'recalcSharingRuleComplete', 'recalcSingleSharingRuleStart', 'recalcSingleSharingRuleComplete'\) ORDER BY CreatedDate DESC LIMIT 200$/);
    assert.ok(o.log.every((l) => l.method === "GET"));
    assert.equal(f.sharing.recalc.read, true);
    assert.deepEqual(f.sharing.recalc.open.map((x) => [x.kind, x.what]), [["object", "Account"]]);
    // a second read asks again (nothing is kept)
    const cache = createReadCache();
    await readRecordAccess(o.api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    await readRecordAccess(o.api, ctx, [{ id: ID.alice, name: "Alice Smith" }], { cache });
    assert.equal(o.log.filter((l) => /SetupAuditTrail/.test(l.q || "")).length, 3);
    // the read fails: soft
    const bad = fakeOrg({ meta: newMeta(xml("")), failOn: [/FROM SetupAuditTrail/] });
    const f2 = await readRecordAccess(bad.api, await readRecordContext(bad.api, ID.rec), [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(f2.sharing.recalc.read, false);
    assert.ok(f2.warnings.some((w) => /^Setup Audit Trail \(sharing recalculation\): /.test(w)));
    assert.equal(explain(f2).verdict, "Alice Smith can edit this record.");
    // no Rule row: no audit read. Rules not readable (permission fault): no audit read either
    const none = fakeOrg({ meta: newMeta(xml("")) });
    const orig = none.api.fetch;
    none.api.fetch = async (u, op) => (/FROM AccountShare/.test(decodeURIComponent(u)) ? { ok: true, status: 200, text: async () => JSON.stringify({ done: true, totalSize: 1, records: [{ UserOrGroupId: ID.maria, AccountAccessLevel: "All", RowCause: "Owner" }] }) } : orig(u, op));
    await readRecordAccess(none.api, await readRecordContext(none.api, ID.rec), [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(none.log.filter((l) => /SetupAuditTrail/.test(l.q || "")).length, 0);
    const fault = fakeOrg();
    await readRecordAccess(fault.api, await readRecordContext(fault.api, ID.rec), [{ id: ID.alice, name: "Alice Smith" }]);
    assert.equal(fault.log.filter((l) => /SetupAuditTrail/.test(l.q || "")).length, 0);
  });

  await test("sharing rules: the page and the demo (a named rule shows; made-up names only)", () => {
    const demo = JSON.parse(readFileSync(ext("samples", "record_access_demo.json"), "utf-8"));
    const res = explain(demo);
    const route = res.users[0].routes.find((r) => /sharing rule 'UK Sales to EMEA Sales'/.test(r.steps[0]));
    assert.ok(route, "the demo names the rule");
    assert.match(route.steps[0], /^Shared by sharing rule 'UK Sales to EMEA Sales': accounts owned by role 'UK Sales Rep' and the roles below it are shared with public group 'EMEA Sales' \(Read only\)$/);
    assert.match(route.steps[1], /this matches the rule$/);
    assert.ok(!/@(?!example\.invalid)/.test(JSON.stringify(demo.sharing)));
    const page = readFileSync(ext("tools/record-access/record-access.js"), "utf-8");
    assert.match(page, /metaBase: `\$\{location\.origin\}\/sfmeta`/);
  });

  // ---------- unread memberships, assignments that do not count, "Shared with", names, capitals and quotes (issue 364) ----------

  /** The fake org with some queries answered otherwise: `answers` = [[regexp, records or {fail, code}]]. */
  function orgWith(answers, opts) {
    const org = fakeOrg(opts);
    const orig = org.api.fetch;
    const mine = [];
    org.api.fetch = async (url, o) => {
      const q = new URL(url).searchParams.get("q") || "";
      const hit = answers.find(([re]) => re.test(q));
      if (!hit) return orig(url, o);
      mine.push(q);
      const a = typeof hit[1] === "function" ? hit[1](q) : hit[1];
      const body = a.fail ? [{ message: a.fail, errorCode: a.code || "TEST" }] : { done: true, totalSize: a.length, records: a };
      return { ok: !a.fail, status: a.fail ? 400 : 200, text: async () => JSON.stringify(body) };
    };
    return { ...org, queries: () => [...org.log.map((l) => l.q).filter(Boolean), ...mine] };
  }
  const READ_ALICE = [{ id: ID.alice, name: "Alice Smith" }];
  const readAlice = async (org, opts) => readRecordAccess(org.api, await readRecordContext(org.api, ID.rec), READ_ALICE, opts);
  const NO_ACCESS = { fail: "RAW no access", code: "INSUFFICIENT_ACCESS" };
  const TERRITORIES_ON = [/FROM Territory2 /, [{ Id: ID.t1, Name: "EMEA", DeveloperName: "EMEA", ParentTerritory2Id: null, Territory2Model: { DeveloperName: "M" } }]];
  const NO_RECORD_TERRITORIES = [/FROM ObjectTerritory2Association/, []];

  /** Alice reaches the record through one share row to `group`; Bob has no access. */
  const twoUsers = (group, bob = {}, over = {}, alice = {}) => facts({
    shares: { available: true, rows: [{ who: group.id, level: "Read", cause: "Manual" }] }, groups: [group],
    users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, memberOf: [{ groupId: group.id, memberId: ID.alice }], ...alice }), user(ID.bob, "Bob Jones", bob)], ...over,
  });

  await test("record access (364): group memberships that could not be read are never stated as 'is not in'", () => {
    const f = twoUsers(grp(ID.gEmea, "Regular", "EMEA"), { unread: ["groups"] });
    f.shares.rows.push({ who: ID.alice, level: "Read", cause: "Manual" });
    const res = explain(f);
    const [plain, unread] = res.difference.items;
    assert.equal(plain.missing[0], "The record is not shared directly with Bob Jones.");
    assert.ok(!plain.unread, "what is known to be missing stays a missing item, and comes first");
    assert.deepEqual(unread.missing, ["Bob Jones's group memberships could not be read, so the page cannot say whether Bob Jones is in public group 'EMEA'."]);
    assert.deepEqual(unread.change, []);
    assert.equal(unread.unread, true);
    const line = "Bob Jones's group memberships could not be read, so a route may be missing.";
    assert.equal(res.users[1].unreadText, line);
    assert.equal(res.users[0].unreadText, null);
    assert.match(res.difference.levelNote, /nothing we could find\. Not everything could be read for Bob Jones, so routes may be missing\.$/);
    const text = toPlainText(res);
    assert.doesNotMatch(text, /Bob Jones is not in/);
    assert.match(text, /\n {6}Missing: The record is not shared directly with Bob Jones\./);
    assert.match(text, /\n {6}Could not be checked: Bob Jones's group memberships could not be read/);
    assert.match(text, /No route found that gives access in what could be read\.\n {2}Bob Jones's group memberships could not be read, so a route may be missing\./);
    // read in full (also facts without `unread`): the plain sentence, as before
    for (const bob of [{}, { unread: [] }]) {
      const r = explain(twoUsers(grp(ID.gEmea, "Regular", "EMEA"), bob));
      assert.equal(r.difference.items[0].missing[0], "Bob Jones is not in public group 'EMEA', directly or through another group.");
      assert.equal(r.users[1].unreadText, null);
      assert.match(toPlainText(r), /No route found that gives access\.\n/);
    }
    // positively known to be in the group: no line about it at all
    const known = twoUsers(grp(ID.gEmea, "Regular", "EMEA"), { unread: ["groups"], memberOf: [{ groupId: ID.gEmea, memberId: ID.bob }] });
    assert.deepEqual(explain(known).difference.items, []);
  });

  await test("record access (364): each 'is not' sentence waits for every read it depends on", () => {
    const sentence = (f) => { const [it] = explain(f).difference.items; return [it.unread === true, it.missing[0], it.change.length]; };
    const group = grp(ID.gEmea, "Regular", "EMEA");
    const bobRole = { roleId: ID.other, roleName: "France Rep" };
    // a group can hold a role or a territory
    assert.deepEqual(sentence(twoUsers(group, { unread: ["territories"] })), [true, "Bob Jones's territory assignments could not be read, so the page cannot say whether Bob Jones is in public group 'EMEA' (a group can include a role or a territory).", 0]);
    assert.match(sentence(twoUsers(group, bobRole, { unread: ["roles"] }))[1], /^The list of roles could not be read, so the page cannot say whether Bob Jones is in public group 'EMEA'/);
    assert.match(sentence(twoUsers(group, {}, { unread: ["territories"] }))[1], /^The list of territories could not be read/);
    assert.equal(sentence(twoUsers(group, {}, { unread: ["roles"] }))[0], false, "a user without a role does not need the role list");
    assert.equal(explain(twoUsers(group, {}, { unread: ["roles"] })).users[1].unreadText, null);
    // role and subordinates: the list of roles; the exact role is known from the user
    const sub = grp(ID.gRole, "RoleAndSubordinates", "UKM", ID.mid);
    const aliceMid = { roleId: ID.mid, roleName: "UK Manager" };
    const noRoles = { unread: ["roles"], roles: [] };
    assert.deepEqual(sentence(twoUsers(sub, bobRole, noRoles, aliceMid)), [true, "The list of roles could not be read, so the page cannot say whether Bob Jones has the role 'UKM' or a role below it.", 0]);
    assert.deepEqual(sentence(twoUsers(sub, {}, noRoles, aliceMid)).slice(0, 2), [false, "Bob Jones has no role."]);
    assert.deepEqual(sentence(twoUsers(grp(ID.gRole, "Role", "UKM", ID.mid), bobRole, noRoles, aliceMid)).slice(0, 2), [false, "Bob Jones's role 'France Rep' is not 'UKM'."]);
    // territories
    const terr = { territories: { on: true, items: [{ id: ID.t1, parentId: null, name: "EMEA" }], record: [] } };
    for (const type of ["Territory", "TerritoryAndSubordinates"]) {
      const f = twoUsers(grp(ID.gTerr, type, "EMEA", ID.t1), { unread: ["territories"] }, terr, { territoryIds: [ID.t1] });
      assert.match(sentence(f)[1], /^Bob Jones's territory assignments could not be read, so the page cannot say whether Bob Jones is assigned to territory 'EMEA'/, type);
    }
    // object permissions, and child records
    const all = facts({ users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, object: { sets: [PROFILE({ viewAll: true })] } }), user(ID.bob, "Bob Jones", { object: null, unread: ["object"] })] });
    assert.deepEqual(sentence(all), [true, "Bob Jones's profile and permission sets could not be read, so the page cannot say whether Bob Jones has 'View All' on Accounts.", 0]);
    const kids = facts({ users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, childCounts: { Case: 1 } }), user(ID.bob, "Bob Jones", { childCounts: { Case: 0 }, unread: ["childCounts"] })] });
    assert.match(sentence(kids)[1], /^The child records Bob Jones owns could not be read, so the page cannot say whether Bob Jones owns an opportunity/);
    // queues
    const queue = facts({
      groups: [grp(ID.gQueue, "Queue", "Support")], users: [user(ID.alice, "Alice Smith", { sf: SF_ALL, memberOf: [{ groupId: ID.gQueue, memberId: ID.alice }] }), user(ID.bob, "Bob Jones", { unread: ["groups"] })],
    });
    Object.assign(queue.record, { ownerId: ID.gQueue, ownerKind: "queue", ownerName: "Support", ownerRoleId: null });
    assert.match(sentence(queue)[1], /cannot say whether Bob Jones is in queue 'Support'\.$/);
  });

  await test("record access (364): what could not be read is the first cause when the routes explain too little", () => {
    const f = facts({ users: [user(ID.alice, "Alice Smith", { sf: SF_EDIT, unread: ["groups", "territories"] })] });
    const none = explain(f).users[0].mismatch;
    assert.equal(none.kind, "noRouteFound");
    assert.equal(none.causes[0], "Alice Smith's group memberships and Alice Smith's territory assignments could not be read, so a route may be missing");
    f.owd = { internal: "Read", external: "Read" };
    const lower = explain(f).users[0].mismatch;
    assert.equal(lower.kind, "routesLower");
    assert.match(lower.causes[0], /could not be read, so a route may be missing$/);
    f.users[0].unread = [];
    assert.match(explain(f).users[0].mismatch.causes[0], /^Access through a related record/);
  });

  await test("record access (364): the page puts what could not be checked under its own heading, and says it on the person's card", async () => {
    await realPage(async (p) => {
      await p.loaded("Contoso");
      await p.choose("a", "Alice Smith");
      await p.choose("b", "Bob Jones");
      const h = p.hold(/FROM GroupMember WHERE UserOrGroupId IN \('005000000000002AAA'/);
      p.org.noAccess = /FROM UserRecordAccess WHERE UserId = '005000000000002AAA'/;
      p.$("#explain").click();
      await p.reached(h);
      h.release("fail");
      await waitFor(() => p.shown(), "for the result");
      const people = p.textOf("#people");
      assert.match(people, /Bob Jones's group memberships could not be read, so a route may be missing\./);
      assert.doesNotMatch(people, /Alice Smith's group memberships/);
      assert.doesNotMatch(p.textOf("#diff"), /Bob Jones is not in/);
      assert.match(p.textOf("#diff"), /Routes Alice Smith has that could not be checked for Bob Jones:/);
      assert.doesNotMatch(p.textOf("#diff"), /that Bob Jones is missing:/);
    });
  });

  await test("record access (364): the reader says what it could not read, and a feature that is off is not 'unread'", async () => {
    const full = await readAlice(fakeOrg());
    assert.deepEqual(full.unread, [], "territories are off in this org: not unread");
    assert.deepEqual(full.users[0].unread, []);
    const cases = [
      [[/FROM GroupMember/, NO_ACCESS], ["groups"], []],
      [[/FROM PermissionSetAssignment/, NO_ACCESS], ["object"], []],
      [[/FROM ObjectPermissions WHERE .*ParentId/, NO_ACCESS], ["object"], []],
      [[/FROM Case WHERE AccountId/, NO_ACCESS], ["childCounts"], []],
      [[/FROM Case WHERE AccountId/, { fail: "sObject type 'Case' is not supported.", code: "INVALID_TYPE" }], [], []],
      [[/FROM UserRole WHERE PortalType = /, NO_ACCESS], [], ["roles"]],
      [[/FROM Territory2 /, NO_ACCESS], [], ["territories"]],
    ];
    for (const [answer, mine, org] of cases) {
      const f = await readAlice(orgWith([answer]));
      assert.deepEqual([f.users[0].unread, f.unread], [mine, org], String(answer[0]));
      assert.equal(f.notes.filter((n) => /could not be read/.test(n)).length, mine.length + org.length, `${answer[0]}: one note each: ${f.notes.join("\n")}`);
    }
    // territory assignments: looked at only when the territory list was read, so also "no such object" means not read, with a note
    for (const how of [NO_ACCESS, { fail: "sObject type 'UserTerritory2Association' is not supported.", code: "INVALID_TYPE" }]) {
      const f = await readAlice(orgWith([TERRITORIES_ON, NO_RECORD_TERRITORIES, [/FROM UserTerritory2Association WHERE UserId/, how]]));
      assert.deepEqual([f.users[0].unread, f.unread], [["territories"], []]);
      assert.ok(f.notes.includes("Alice Smith: Territory assignments could not be read, so it was not checked. Your user may not have permission to see it."), f.notes.join("\n"));
    }
  });

  const psaRow = (id, label, over = {}, ps = {}) => ({
    PermissionSetId: id, PermissionSetGroupId: null, IsActive: true, IsRevoked: false, ExpirationDate: null, ...over,
    PermissionSet: { Label: label, Type: "Regular", IsOwnedByProfile: false, Profile: null, PermissionsViewAllData: false, PermissionsModifyAllData: false, ...ps },
  });
  const opRow = (id, over = {}) => ({ ParentId: id, PermissionsRead: true, PermissionsCreate: false, PermissionsEdit: false, PermissionsDelete: false, PermissionsViewAllRecords: false, PermissionsModifyAllRecords: false, ...over });
  const TODAY = new Date("2026-12-20T12:00:00Z");

  await test("record access (364): expired, revoked, inactive and session-only assignments do not count, and are kept apart", async () => {
    const psa = [
      psaRow("P0", "X", { IsActive: false, ExpirationDate: "2020-01-01T00:00:00.000+0000" }, { IsOwnedByProfile: true, Type: "Profile", Profile: { Name: "Standard User" } }),
      psaRow("P1", "Counts", { ExpirationDate: "2026-12-20T12:00:01.000+0000" }),
      psaRow("P2", "Expired", { ExpirationDate: "2026-12-12T12:00:00.000+0000", IsActive: false }),
      psaRow("P2b", "Expires this second", { ExpirationDate: "2026-12-20T12:00:00.000+0000" }),
      psaRow("P3", "Revoked", { IsRevoked: true }),
      psaRow("P4", "Inactive", { IsActive: false }),
      psaRow("P5", "Session", {}, { Type: "Session" }),
      psaRow("P6", "Expired, nothing here", { ExpirationDate: "2026-12-12T12:00:00.000+0000" }),
      // a session-based group's own set has Type "Session", not "Group" (the live row shape)
      psaRow("P7", "Session group (set)", { PermissionSetGroupId: "G1" }, { Type: "Session", PermissionSetGroupId: "G1", PermissionsViewAllData: true }),
      psaRow("P8", "Plain group (set)", { PermissionSetGroupId: "G2" }, { Type: "Group", PermissionSetGroupId: "G2" }),
      psaRow("P9", "Direct expired, in the group too", { ExpirationDate: "2026-12-12T12:00:00.000+0000" }),
      psaRow("P9", "Direct expired, in the group too", { PermissionSetGroupId: "G2" }),
      psaRow("P10", "Twice", { ExpirationDate: "2026-12-12T12:00:00.000+0000" }), psaRow("P10", "Twice"),
    ];
    const groupsQ = [];
    const org = orgWith([
      [/FROM PermissionSetAssignment/, psa],
      [/FROM PermissionSetGroup/, (q) => { groupsQ.push(q); return [{ Id: "G1", MasterLabel: "Session group" }, { Id: "G2", MasterLabel: "Plain group" }]; }],
      [/FROM ObjectPermissions WHERE .*ParentId/, ["P0", "P1", "P3", "P4", "P5", "P8", "P9", "P10"].map((id) => opRow(id)).concat(opRow("P2", { PermissionsViewAllRecords: true }), opRow("P2b", { PermissionsEdit: true }))],
    ]);
    const f = await readAlice(org, { now: TODAY });
    const o = f.users[0].object;
    assert.deepEqual(o.sets.map((s) => s.name), ["Standard User", "Counts", "Plain group", "Twice"]);
    assert.ok(o.sets.every((s) => !("why" in s)));
    assert.deepEqual(o.notCounted.map((s) => [s.name, s.why, s.expired]), [
      ["Expired", "expired", "2026-12-12T12:00:00.000+0000"], ["Expires this second", "expired", "2026-12-20T12:00:00.000+0000"], ["Revoked", "revoked", null], ["Inactive", "inactive", null],
      ["Session", "session", null], ["Session group", "session", null],
    ]);
    assert.equal(o.notCounted[0].viewAll, true);
    assert.equal(groupsQ.length, 1);
    assert.match(org.queries().find((q) => /FROM PermissionSetAssignment/.test(q)), /PermissionSet\.PermissionSetGroupId/);
    assert.ok(!o.sets.concat(o.notCounted).some((s) => s.name === "Direct expired, in the group too"), "a component row of a group is skipped");
    const u = explain(f).users[0];
    assert.ok(!u.routes.some((r) => r.kind === "viewall"), "no View All or View All Data route from them");
    assert.deepEqual(u.notCounted, [
      "Permission set 'Expired' would give View All on Accounts, but its assignment expired on 12 Dec 2026, so it was not counted.",
      "Permission set 'Expires this second' would give Read and Edit on Accounts, but its assignment expired on 20 Dec 2026, so it was not counted.",
      "Permission set 'Revoked' would give Read on Accounts, but its assignment was revoked, so it was not counted.",
      "Permission set 'Inactive' would give Read on Accounts, but its assignment is not active, so it was not counted.",
      "Permission set 'Session' would give Read on Accounts only while it is activated in a session, so it was not counted.",
      "Permission set group 'Session group' would give View All Data only while it is activated in a session, so it was not counted.",
    ]);
    const text = toPlainText(explain(f));
    for (const line of u.notCounted) assert.ok(text.includes(`  ${line}`), line);
  });

  await test("record access (364): an org without the assignment date fields still answers, and a failed group name read is quiet", async () => {
    let asked = 0;
    const org = orgWith([
      [/FROM PermissionSetAssignment/, (q) => { asked++; return /IsRevoked/.test(q) ? { fail: "No such column 'IsRevoked' on entity 'PermissionSetAssignment'", code: "INVALID_FIELD" } : [{ ...psaRow("P1", "Old org set"), IsActive: undefined }, psaRow("P2", "Group set", { PermissionSetGroupId: "G1" }, { Type: "Group", PermissionSetGroupId: "G1" })]; }],
      [/FROM PermissionSetGroup/, NO_ACCESS],
      [/FROM ObjectPermissions WHERE .*ParentId/, [opRow("P1"), opRow("P2")]],
    ]);
    const f = await readAlice(org, { now: TODAY });
    assert.equal(asked, 2);
    assert.deepEqual(f.users[0].object.sets.map((s) => s.name), ["Old org set", "Group set"]);
    assert.deepEqual(f.users[0].object.notCounted, []);
    assert.deepEqual(f.users[0].unread, []);
  });

  await test("record access (364): an expired set that gave the only Read shows on the card of a user with no Read at all", () => {
    const f = facts({ users: [user(ID.bob, "Bob Jones", { object: { sets: [PROFILE({ read: false, create: false, edit: false })], notCounted: [{ ...PROFILE({ kind: "permissionSet", name: "EMEA Deal Desk", delete: true }), why: "expired", expired: null }] } })] });
    const u = explain(f).users[0];
    assert.match(u.gateText, /has no Read access/);
    assert.deepEqual(u.notCounted, ["Permission set 'EMEA Deal Desk' would give Read, Edit and Delete on Accounts, but its assignment expired, so it was not counted."]);
  });

  await test("record access (364): a run makes no more queries than before", async () => {
    const org = orgWith([]);
    await readAlice(org);
    assert.equal(org.queries().length, 26, org.queries().join("\n"));
    const users = org.queries().filter((q) => /FROM User WHERE Id IN/.test(q));
    assert.deepEqual(users, ["SELECT Id, Name, UserRoleId, IsActive FROM User WHERE Id IN ('005000000000003AAA')"]);
  });

  // the "Shared with" list
  const lines = (sw) => sw.groups.map((g) => g.rows.map((r) => `${r.who}${r.inactive ? " (inactive)" : ""} | ${r.type} | ${r.accessText} | ${r.why}`));
  const sharedOf = (f) => explain(f).sharedWith;

  await test("shared with: an account lists its owner first, then the default, then the share rows by access and name, each with why", () => {
    const f = ruleFacts(rulesFor("Account", [ownerRule("UK_to_EMEA", "UK to EMEA", side("role", "UK_Rep"), TO_EMEA)]), {
      owd: { internal: "Read", external: "Private" },
      shares: { available: true, rows: [
        { who: ID.gEmea, level: "Read", cause: "Rule" }, { who: ID.carl, level: "Read", cause: "Manual" }, { who: ID.carl, level: "Read", cause: "Manual" }, { who: ID.carl, level: "Edit", cause: "Team" },
        { who: ID.gRole, level: "Edit", cause: "Manual" }, { who: ID.gTerr, level: "Weird", cause: "Territory" }, { who: ID.gOrg, level: "Read", cause: "Manual" }, { who: ID.maria, level: "All", cause: "Owner" },
      ] },
      territories: { on: true, items: [{ id: ID.t1, parentId: null, name: "EMEA North" }], record: [] },
      groups: [grpDev(ID.gEmea, "Regular", "EMEA Sales", "EMEA_Sales"), grp(ID.gRole, "RoleAndSubordinates", "UKM", ID.mid), grp(ID.gTerr, "Territory", "", ID.t1), grp(ID.gOrg, "Organization", "")],
      shareUsers: [{ id: ID.maria, name: "Maria Keller", roleId: ID.low, isActive: true }, { id: ID.carl, name: "Carl Brown", roleId: null, isActive: false }],
    });
    const sw = sharedOf(f);
    assert.deepEqual(lines(sw), [[
      "Maria Keller | User | Full access | Owner",
      "Everyone in the org | All internal users | View | Org-wide default",
      "Carl Brown (inactive) | User | Edit | Account team",
      "UK Manager | Role and the roles below it | Edit | Shared manually",
      "All internal users | All internal users | View | Shared manually",
      "Carl Brown (inactive) | User | View | Shared manually",
      "EMEA Sales | Public group | View | Sharing rule 'UK to EMEA'",
      "EMEA North | Territory | Not known | Shared through territory assignment",
    ]]);
    assert.equal(sw.total, 8);
    assert.deepEqual(sw.states, []);
    assert.equal(sw.intro.length, 3);
    assert.equal(sw.intro[2], "To see people by name, open the record in Salesforce and use Sharing, then View Sharing Hierarchy.");
    const text = toPlainText(explain(f));
    assert.match(text, /\nShared with\n {2}This is who the record is shared with, not everyone who can see it: .*\n {2}People above them .*\n {2}To see people by name, .*\n {2}- Maria Keller \(User\): Full access\. Owner\n/);
    assert.match(text, /\n {2}- Carl Brown \(inactive\) \(User\): Edit\. Account team\n/);
  });

  await test("shared with: one certain rule is named, a 'may match' one is 'probably', several are all named, none is said so; no note is added", () => {
    const why = (items, more = {}) => lines(sharedOf(ruleFacts({ ...rulesFor("Account", items), ...more })))[0][1].split(" | ")[3];
    const yes = ownerRule("A", "Rule A", side("role", "UK_Rep"), TO_EMEA);
    const no = ownerRule("B", "Rule B", side("role", "France_Rep"), TO_EMEA);
    const maybe = critRule("C", "Rule C", TO_EMEA, [{ field: "Region__c", op: "equals", value: "East" }]);
    assert.equal(why([yes, no]), "Sharing rule 'Rule A'");
    assert.equal(why([no, maybe]), "Probably sharing rule 'Rule C'");
    assert.equal(why([yes, maybe]), "One of 2 sharing rules: 'Rule A', 'Rule C'");
    assert.equal(why([yes, { ...yes, devName: "A2" }]), "One of 2 sharing rules: 'Rule A' (API name A), 'Rule A' (API name A2)");
    assert.equal(why([no]), "A sharing rule (which one is not known)");
    assert.equal(why([yes], { rules: { Account: { read: false, error: "x", items: [] } } }), "A sharing rule (which one is not known)");
    // the list alone (no user, so no routes) does not bring the Setup Audit Trail note
    assert.ok(!explain(ruleFacts(rulesFor("Account", [no]), { users: [] })).notes.some((n) => /Setup Audit Trail/.test(n)));
  });

  await test("shared with: a case also lists what comes through its account, apart, with the access to cases", () => {
    const f = acctFacts("Case", {
      rows: [{ who: ID.gEmea, level: "Read", cause: "Rule" }, { who: ID.bob, level: "Edit", cause: "Team" }, { who: ID.gUk, level: "None", cause: "Manual" }],
      owner: { id: ID.maria, name: "Maria Keller", roleId: ID.low, level: "Edit" },
      groups: [grp(ID.gEmea, "Regular", "EMEA Sales"), grp(ID.gUk, "Regular", "UK Sales")], shareUsers: [{ id: ID.bob, name: "Bob Jones", roleId: null }],
      users: [user(ID.alice, "Alice Smith", { sf: SF_NONE })],
    });
    const sw = sharedOf(f);
    assert.deepEqual(sw.groups.map((g) => g.title), [null, "Through account 'Contoso (sample)' (access to its cases)"]);
    assert.deepEqual(lines(sw), [["Carl Brown | User | Full access | Owner"], [
      "Maria Keller | User | Edit | Owner of the account", "Bob Jones | User | Edit | Account team", "EMEA Sales | Public group | View | A sharing rule (which one is not known)",
    ]]);
    assert.match(toPlainText(explain(f)), /\n {2}- Carl Brown \(User\): Full access\. Owner\n {2}Through account 'Contoso \(sample\)' \(access to its cases\):\n {2}- Maria Keller/);
    f.account.owner.level = "None";
    f.account.rows = [];
    assert.equal(sharedOf(f).groups.length, 1, "an account that gives nothing has no part in the list");
    f.account.unread = ["rows", "owner"];
    f.account.truncated = true;
    assert.deepEqual(sharedOf(f).states.map((s) => s.slice(0, 46)), ["The sharing rows of account 'Contoso (sample)' ", "The owner of account 'Contoso (sample)' could n", "The account has more than 2000 sharing rows. On"].map((s) => s.slice(0, 46)));
  });

  await test("shared with: a contact that is Controlled by Parent names its parent, a queue owner is a queue, and each thing not read is said", () => {
    const f = acctFacts("Contact", { rows: [{ who: ID.gEmea, level: "Read", cause: "Rule" }], owner: { id: ID.maria, name: "Maria Keller", roleId: null, level: "Edit" }, users: [user(ID.alice, "Alice Smith")] });
    f.owd = { internal: "ControlledByParent", external: "ControlledByParent" };
    Object.assign(f.record, { parentId: ID.rec, parentObjectLabel: "Account", parentName: "Contoso (sample)" });
    f.shares = { available: false, state: "noTable", rows: [] };
    const sw = sharedOf(f);
    assert.deepEqual(sw.states, ["Contacts are Controlled by Parent: who can see this record follows Account 'Contoso (sample)'. Explain the parent record to see who that is shared with."]);
    assert.deepEqual(lines(sw), [["Carl Brown | User | Not known | Owner"]], "nothing through the account: the parent decides");
    // no sharing table, and rows that could not be read, are told apart; the owner is there both times
    const g = facts({ shares: { available: false, state: "noTable", rows: [] }, owd: { internal: "ReadWrite", external: "Private" } });
    assert.deepEqual(sharedOf(g).states, ["Salesforce has no sharing table for Accounts, so there are no sharing rows to list."]);
    assert.deepEqual(lines(sharedOf(g)), [["Maria Keller | User | Full access | Owner", "Everyone in the org | All internal users | Edit | Org-wide default"]]);
    g.shares = { available: false, state: "unread", rows: [] };
    assert.deepEqual(sharedOf(g).states, ["The record's sharing rows could not be read, so this list is not complete. It shows only what is known."]);
    assert.equal(sharedOf(g).total, 2);
    // names that could not be read, a long list, a queue owner
    Object.assign(g.record, { ownerId: ID.gQueue, ownerKind: "queue", ownerName: "Support" });
    g.owd.internal = "Private";
    g.shares = { available: true, state: "read", truncated: true, rows: [{ who: ID.gUk, level: "Read", cause: "Manual" }, { who: ID.bob, level: "Read", cause: "Manual" }] };
    assert.deepEqual(lines(sharedOf(g)), [["Support | Queue | Full access | Owner", `A group whose name could not be read (${ID.gUk}) | Group | View | Shared manually`, `A user whose name could not be read (${ID.bob}) | User | View | Shared manually`]]);
    assert.deepEqual(sharedOf(g).states, ["The record has more than 2000 sharing rows. Only the first 2000 were read, so this list is not complete.", "Some names could not be read, so those rows show the Id."]);
    // two people of the same name are two rows, told apart by role
    const twins = facts({ shares: { available: true, rows: [{ who: ID.bob, level: "Read", cause: "Manual" }, { who: ID.carl, level: "Read", cause: "Manual" }] }, shareUsers: [{ id: ID.bob, name: "Sam Lee", roleId: ID.mid }, { id: ID.carl, name: "Sam Lee", roleId: ID.other }] });
    assert.deepEqual(sharedOf(twins).groups[0].rows.slice(1).map((r) => r.who), ["Sam Lee (role UK Manager)", "Sam Lee (role France Rep)"]);
  });

  await test("shared with: the reader tells 'no sharing table' from 'could not be read', and brings who is inactive", async () => {
    assert.equal((await readAlice(orgWith([[/FROM AccountShare/, NO_ACCESS]]))).shares.state, "unread");
    const org = fakeOrg();
    const orig = org.api.fetch;
    org.api.fetch = async (u, o) => (/AccountShare\/describe/.test(u) ? { ok: false, status: 404, text: async () => JSON.stringify([{ message: "no", errorCode: "NOT_FOUND" }]) } : orig(u, o));
    assert.equal((await readAlice(org)).shares.state, "noTable");
    const f = await readAlice(orgWith([[/FROM User WHERE Id IN/, [{ Id: ID.maria, Name: "Maria Keller", UserRoleId: ID.low, IsActive: false }]]]));
    assert.equal(f.shares.state, "read");
    assert.equal(lines(explain(f).sharedWith)[0][0], "Maria Keller (inactive) | User | Full access | Owner");
  });

  const manyRows = (n) => Array.from({ length: n }, (_, i) => ({ id: `0050000001${String(i).padStart(5, "0")}AAA`, name: `Person ${String(i).padStart(3, "0")}` }));

  await test("shared with: the page shows 50 rows and a button for all; the copied text lists 50 and counts the rest; the demo list is useful", async () => {
    const people = manyRows(60);
    const f = facts({ shares: { available: true, rows: people.map((p) => ({ who: p.id, level: "Read", cause: "Manual" })) }, shareUsers: people.map((p) => ({ ...p, roleId: null })), users: [user(ID.alice, "Alice Smith")] });
    const text = toPlainText(explain(f));
    assert.equal(text.match(/\n {2}- (Person|Maria)/g).length, 50);
    assert.match(text, /\n {2}And 11 more, not listed here\. The page can show all 61\.\n\nNotes/);

    const demo = JSON.parse(readFileSync(ext("samples", "record_access_demo.json"), "utf-8"));
    assert.deepEqual(lines(explain(demo).sharedWith), [[
      "Maria Keller | User | Full access | Owner", "EMEA Sales Director | Role | Edit | Sharing rule 'UK Sales to the EMEA director'", "Priya Nair (inactive) | User | Edit | Account team",
      "EMEA Sales | Public group | View | Sharing rule 'UK Sales to EMEA Sales'", "Tom Becker | User | View | Shared manually",
    ]]);
    const showDemo = (d, body) => {
      const real = globalThis.fetch;
      globalThis.fetch = async () => ({ json: async () => d });
      return wholePage(pathToFileURL(ext("tools", "record-access", "record-access.js")).href, `?demo=1&a=${ID.alice}`, async (p) => {
        await waitFor(() => !p.$("#explain").disabled, "for the demo");
        p.$("#explain").click();
        await waitFor(() => !p.$("#results").hidden, "for the result");
        await body(p, () => p.all("#shared").filter((n) => n.tagName === "TR").length - 1);
      }).finally(() => { globalThis.fetch = real; });
    };
    await showDemo(demo, async (p, count) => { // with one user the list is there too
      assert.equal(count(), 5);
      assert.deepEqual(p.all("#shared").filter((n) => n.tagName === "TH").map((n) => [n.textContent, n.getAttribute("scope")]), [["Who", "col"], ["Type", "col"], ["Access", "col"], ["Why", "col"]]);
      assert.match(p.textOf?.("#shared") ?? p.$("#shared").textContent, /Priya Nair \(inactive\)UserEditAccount team/);
      assert.ok(!p.all("#shared").some((n) => n.tagName === "BUTTON"));
    });
    demo.shares.rows.push(...f.shares.rows);
    demo.shareUsers.push(...f.shareUsers);
    await showDemo(demo, async (p, count) => {
      assert.equal(count(), 50);
      const btn = p.all("#shared").find((n) => n.tagName === "BUTTON");
      assert.equal(btn.textContent, "Show all 65");
      btn.click();
      assert.equal(count(), 65);
      assert.equal(btn.textContent, "Show the first 50");
      btn.click();
      assert.equal(count(), 50);
    });
  });

  // ---------- a set that does not count now, and other words that must stay true ----------

  const set = (name, why, over = {}) => ({ ...PROFILE({ kind: "permissionSet", name, create: false, edit: false }), why, expired: why === "expired" ? "2026-12-12T12:00:00.000+0000" : null, ...over });
  /** Alice has the permissions in `has` from her profile; Bob has no more than `off`, which do not count now. */
  const offFacts = (has, off, bobProfile = {}) => facts({ users: [
    user(ID.alice, "Alice Smith", { sf: SF_ALL, object: { sets: [PROFILE(has)] } }),
    user(ID.bob, "Bob Jones", { object: { sets: [PROFILE(bobProfile)], notCounted: off } }),
  ] });
  const lackOf = (f, key) => { const it = explain(f).difference.items.find((i) => i.missing[0].includes(key)); return [it.missing[0], it.change[0]]; };

  await test("record access (364): a View All or Modify All held only through a set that does not count now is named, never 'has no'", () => {
    const view = (off) => lackOf(offFacts({ viewAll: true }, off), "'View All' on Accounts");
    assert.deepEqual(view([set("X", "session", { viewAll: true })]), [
      "Bob Jones has 'View All' on Accounts only through permission set 'X', which does not count now (it counts only while it is activated in a session).",
      "Activating that permission set in a session would change it for that session."]);
    assert.deepEqual(view([set("X", "expired", { viewAll: true })]), [
      "Bob Jones has 'View All' on Accounts only through permission set 'X', which does not count now (its assignment expired on 12 Dec 2026).", "Assigning that permission set again would change it."]);
    for (const [why, words] of [["revoked", "was revoked"], ["inactive", "is not active"]]) {
      assert.deepEqual(view([set("X", why, { modifyAll: true, kind: "group" })]), [
        `Bob Jones has 'View All' on Accounts only through permission set group 'X', which does not count now (its assignment ${words}).`, "Assigning that permission set group again would change it."]);
    }
    assert.deepEqual(view([set("X", "session", { viewAll: true }), set("Y", "session", { viewAll: true })]), [
      "Bob Jones has 'View All' on Accounts only through permission set 'X' and permission set 'Y', which do not count now (they count only while activated in a session).",
      "Activating one of them in a session would change it for that session."]);
    assert.deepEqual(view([set("X", "session", { viewAll: true }), set("Y", "expired", { viewAll: true }), set("Z", "expired")]), [
      "Bob Jones has 'View All' on Accounts only through permission set 'X' (it counts only while it is activated in a session) and permission set 'Y' (its assignment expired on 12 Dec 2026), which do not count now.",
      "Activating permission set 'X' in a session would change it for that session. Assigning permission set 'Y' again would change it."]);
    // the route gives Modify All: a set that only gives View All is not named
    assert.equal(lackOf(offFacts({ modifyAll: true }, [set("X", "session", { viewAll: true })]), "'Modify All' on")[0], "Bob Jones has no 'Modify All' on Accounts in a profile or permission set.");
    // the two system permissions
    assert.equal(lackOf(offFacts({ viewAllData: true }, [set("X", "revoked", { modifyAllData: true })]), "'View All Data'")[0],
      "Bob Jones has 'View All Data' only through permission set 'X', which does not count now (its assignment was revoked).");
    assert.equal(lackOf(offFacts({ modifyAllData: true }, [set("X", "session", { viewAllData: true })]), "'Modify All Data'")[0], "Bob Jones does not have 'Modify All Data'.");
  });

  await test("record access (364): no Read 'at all' is not said when a set that does not count now would give Read", () => {
    const gate = (off) => explain(offFacts({}, off, { read: false, create: false, edit: false })).users[1].gateText;
    const tail = "(checked the profile, permission sets and permission set groups), so nothing else can give access.";
    for (const flag of ["read", "viewAll", "modifyAll", "viewAllData", "modifyAllData"]) {
      assert.equal(gate([set("X", "session", { read: false, [flag]: true })]), `Bob Jones has no Read access to Accounts that counts now ${tail}`, flag);
    }
    for (const off of [[], [set("X", "session", { read: false, edit: true })]]) assert.equal(gate(off), `Bob Jones has no Read access to Accounts at all ${tail}`);
  });

  await test("record access (364): \"Why the difference\" names the set that would give Read but does not count now", () => {
    const tail = "(checked the profile, permission sets and permission set groups), so nothing else can give access.";
    const run = (off) => explain(offFacts({}, off, { read: false, create: false, edit: false }));
    const res = run([set("X", "session", { viewAll: true }), set("E", "session", { read: false, edit: true })]);
    const line = `Bob Jones has no Read access to Accounts that counts now ${tail} Permission set 'X' would give View All on Accounts only while it is activated in a session, so it was not counted.`;
    assert.equal(res.difference.gate, line);
    assert.ok(toPlainText(res).split("\n").includes(`  ${line}`), "the copied text names it too");
    assert.equal(res.users[1].gateText, `Bob Jones has no Read access to Accounts that counts now ${tail}`, "the card's own line is not doubled");
    for (const off of [[], [set("E", "session", { read: false, edit: true })]]) assert.equal(run(off).difference.gate, `Bob Jones has no Read access to Accounts at all ${tail}`);
  });

  await test("record access (364): the child records line names only the kinds that were counted", () => {
    const line = (bob) => explain(facts({ users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, childCounts: { Contact: 1 } }), user(ID.bob, "Bob Jones", { childCounts: bob })] })).difference.items[0].missing[0];
    assert.equal(line({ Opportunity: 0, Contact: 0 }), "Bob Jones owns no opportunities or contacts on this record.");
    assert.equal(line({ Contact: 0 }), "Bob Jones owns no contacts on this record.");
    const all = "Bob Jones owns no child records (opportunities, cases or contacts) on this record.";
    assert.equal(line({ Opportunity: 0, Case: 0, Contact: 0 }), all);
    assert.equal(line(null), all);
  });

  await test("record access (364): the person's card shows the sets that were not counted", async () => {
    const demo = JSON.parse(readFileSync(ext("samples", "record_access_demo.json"), "utf-8"));
    demo.users.find((u) => u.id === ID.alice).object.notCounted = [set("Deal Desk Sample", "session", { viewAll: true })];
    const real = globalThis.fetch;
    globalThis.fetch = async () => ({ json: async () => demo });
    await wholePage(pathToFileURL(ext("tools", "record-access", "record-access.js")).href, `?demo=1&a=${ID.alice}`, async (p) => {
      await waitFor(() => !p.$("#explain").disabled, "for the demo");
      p.$("#explain").click();
      await waitFor(() => !p.$("#results").hidden, "for the result");
      assert.match(p.$("#people").textContent, /Permission set 'Deal Desk Sample' would give View All on Accounts only while it is activated in a session, so it was not counted\./);
    }).finally(() => { globalThis.fetch = real; });
  });

  await test("shared with: an org-wide default that could not be read is said; an account's implicit share says 'the account'", () => {
    assert.deepEqual(sharedOf(facts({ owd: {} })).states, ["The org-wide default could not be read, so everyone in the org may have access too."]);
    const f = acctFacts("Case", { rows: [{ who: ID.alice, level: "Read", cause: "ImplicitParent" }], users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW })] });
    const step = explain(f).users[0].routes[0].steps.join(" -> ");
    assert.match(step, /because of access to a child record of the account/);
    assert.doesNotMatch(step, /child record of this record/);
  });

  await test("rules (364): an Id in a rule's values is shown by name when the facts have it; the rule's own text stays as written", () => {
    const rule = (filter) => ({ id: "0eY1", devName: "R", label: "Own only", type: "Restrict", userCriteria: "$User.Department = 'Sales'", recordFilter: filter, description: "" });
    const text = (value, over = {}) => {
      const f = facts({ rules: { read: true, error: "", items: [rule("OwnerId = '005000000000009AAA'")], recordValues: { OwnerId: value } }, users: [user(ID.alice, "Alice Smith", { sf: SF_VIEW, ruleValues: { Department: "Sales" } })], ...over });
      return explain(f).users[0].rules.lines[0].text;
    };
    assert.match(text(ID.maria), /sees? only records where OwnerId = '005000000000009AAA'; this record does not match \(OwnerId is 'Maria Keller'\)\.$/);
    assert.match(text(ID.maria.slice(0, 15)), /OwnerId is 'Maria Keller'/, "a 15-character Id too");
    assert.match(text(ID.carl, { shareUsers: [{ id: ID.carl, name: "Carl Brown", roleId: null }] }), /OwnerId is 'Carl Brown'/);
    assert.match(text(ID.gQueue, { groups: [grp(ID.gQueue, "Queue", "Support")] }), /OwnerId is 'Support'/);
    assert.match(text("005000000000008AAA"), /OwnerId is '005000000000008AAA'/, "an unknown Id stays");
    assert.equal(checkRule(rule("OwnerId = '005000000000009AAA'"), { Department: "Sales" }, { OwnerId: ID.maria }).recText, `OwnerId is '${ID.maria}'`, "no names given");
  });

  const oneField = (type, picklist = []) => ({ fields: { f: { name: "F", label: "F", type, picklist } }, recordTypes: [] });
  const crit = (op, value, rec, type, opts, picklist) => checkCriteria({ criteria: [{ field: "F", op, value }], booleanFilter: "" }, { F: rec }, type === null ? undefined : oneField(type, picklist), opts).state;

  await test("criteria (364): with textCase, capitals count on text and text area fields only; without it nothing changes", () => {
    const on = { textCase: true };
    for (const type of ["string", "textarea"]) {
      assert.deepEqual(["equals", "notEqual", "contains", "notContain", "startsWith"].map((op) => crit(op, "EAST", "East", type, on)), ["no", "yes", "no", "yes", "no"], type);
      assert.deepEqual(["equals", "notEqual", "contains", "notContain", "startsWith"].map((op) => crit(op, "East", "East", type, on)), ["yes", "no", "yes", "no", "yes"], type);
      assert.equal(crit("equals", "EAST,East", "East", type, on), "yes", "one of the values has the same capitals");
      assert.equal(crit("contains", "west", "East", type, on), "no");
      // as Salesforce shared them (seen live 2026-12-29): operator, rule value, record value, shared
      for (const [op, value, rec, state] of [
        ["equals", "ZZCaseEq", "ZZCaseEq", "yes"], ["equals", "ZZCaseEq", "zzcaseeq", "no"], ["notEqual", "ZZNEQ-Aa", "ZZNEQ-aA", "yes"],
        ["contains", "mid", "pre-MID-post", "no"], ["notContain", "-mid", "ZZNCT-MID", "yes"], ["startsWith", "ZZSW", "zzsw-lower", "no"],
      ]) assert.equal(crit(op, value, rec, type, on), state, `${type} ${op} ${value} against ${rec}`);
    }
    for (const type of ["email", "phone", "url", "combobox", null]) assert.equal(crit("startsWith", "EAS", "East", type, on), "maybe", String(type));
    for (const type of ["email", "phone", "url", "combobox", null]) assert.equal(crit("equals", "EAST", "East", type, on), "maybe", String(type));
    assert.equal(crit("equals", "EAST", "East", "picklist", on, [{ value: "East", label: "East" }]), "yes");
    assert.equal(crit("contains", "EAS", "East", "picklist", on, [{ value: "East", label: "East" }]), "yes");
    assert.equal(crit("equals", "TRUE", true, "boolean", on), "yes");
    // the case routing and territory pages do not ask for it
    for (const opts of [undefined, {}, { textOrder: true, numberList: true }]) {
      assert.deepEqual(["equals", "notEqual", "contains", "notContain", "startsWith"].map((op) => crit(op, "EAST", "East", "string", opts)), ["yes", "no", "yes", "no", "yes"]);
    }
  });

  await test("criteria (364): with quotedValues, a value in double quotes is one value; a lone quote is may match; without it nothing changes", () => {
    const on = { quotedValues: true };
    const eq = (value, rec, opts = on, type = "string") => crit("equals", value, rec, type, opts);
    assert.equal(eq('"Smith, John",Jones', "Smith, John"), "yes");
    assert.equal(eq('"Smith, John",Jones', "Jones"), "yes");
    assert.equal(eq('"Smith, John",Jones', "Smith"), "no");
    assert.equal(eq('"Smith, John", Jones', "John"), "no");
    assert.equal(eq('"Smith"', "Smith"), "yes");
    assert.equal(crit("lessThan", '"10"', 5, "double", on), "yes");
    assert.equal(crit("startsWith", '"Smith, J"', "Smith, John", "string", on), "yes");
    // as Salesforce shared them (seen live 2026-12-29)
    const live = { quotedValues: true, textCase: true };
    for (const [value, rec, state] of [
      ['"ZZ Smith, John",ZZJones', "ZZ Smith, John", "yes"], ['"ZZ Smith, John",ZZJones', "ZZJones", "yes"], ['"ZZ Smith, John",ZZJones', "ZZ Smith", "no"],
      ['"ZZ Smith, John",ZZJones', "John", "no"], ['"ZZ Smith, John",ZZJones', "zz smith, john", "no"], ['"ZZ Smith, John",ZZJones', '"ZZ Smith, John"', "no"],
      ['"ZZQuoted"', "ZZQuoted", "yes"], ['"ZZQuoted"', '"ZZQuoted"', "no"],
    ]) assert.equal(eq(value, rec, live), state, `${value} against ${rec}`);
    for (const bad of ['5" pipe', '"Smith, John', 'a"b"c', 'Jones,"']) for (const rec of [bad, "Jones", "x"]) assert.equal(eq(bad, rec), "maybe", `${bad} against ${rec}`);
    assert.equal(eq("A, B", "B"), "yes", "no quotes: split as before");
    for (const opts of [{}, { textCase: true }]) {
      assert.equal(eq('"Smith, John",Jones', "Smith, John", opts), "no");
      assert.equal(eq('"Smith"', "Smith", opts), "no");
      assert.equal(eq('5" pipe', '5" pipe', opts), "yes");
    }
  });

  await test("sharing rules (364): capitals and quotes count in the criteria of a sharing rule", () => {
    const text = { Account: { fields: { region__c: { name: "Region__c", label: "Region", type: "string", picklist: [] } }, recordTypes: [] } };
    const state = (value, rec) => one("Region__c", "equals", value, rec, text);
    assert.equal(state("East", "east"), "no");
    assert.equal(state("East", "East"), "yes");
    assert.equal(state('"North, East",West', "North, East"), "yes");
    assert.equal(state('"North, East",West', "North"), "no");
  });
}

function k15(id) { return id.slice(0, 15); }

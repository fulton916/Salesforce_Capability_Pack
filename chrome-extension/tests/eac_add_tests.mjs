// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Add these people from here" on the Einstein Activity Capture page: the named action "addToEacConfiguration" in
// shared/org-write.js (hostile cases first), how Salesforce's answers are judged, the made-up org, the words and rules of the page part, the demo
// and the source scans. Synthetic data only. Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { ALLOW_KEY, useDevStorage } from "../shared/menu-settings.js";
import { planUpdate, planCreate, savePlan, checkConfirmation, canChangeObject, canUseAction, actionSpec, verifyRequest, NAMED_ACTIONS, MAX_PER_REQUEST } from "../shared/org-write.js";
import { fakeId } from "../dev/fake-org.js";
import { createEacOrg, createDemoEacOrg, demoRawFrom, eacDescribe, PLACEHOLDER_ID, DEMO_EXTRA_USERS } from "../tools/eac/eac-demo-org.js";
import {
  ADD_ACTION, MAX_PART, addView, splitParts, partLine, addRecords, inConfiguration, kindOfRow, judgeAdd, tallyAdd, summaryAdd, addResultsCsv, needsLook, RESULT_WORDS,
  NOT_TRIED_TEXT, MEANING_TEXT, SETTINGS_LINE, FOOTER_CHANGES, FOOTER_READ_ONLY, BUTTON_TEXT,
} from "../tools/eac/eac-add-logic.js";
import { planChange, READ_ONLY_NOTE } from "../tools/eac/eac-changes.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (...p) => readFileSync(ext(...p), "utf-8");
const code = async (p) => { try { await p; } catch (e) { return e.code; } return null; };

function withSwitch(on = true) {
  const data = { [ALLOW_KEY]: on };
  useDevStorage({ async get(k) { const keys = Array.isArray(k) ? k : [k]; return Object.fromEntries(keys.filter((x) => x in data).map((x) => [x, data[x]])); }, async set(o) { Object.assign(data, o); } });
  return data;
}

const U = (n) => fakeId("005", n), CONF = fakeId("063", 1), CONF2 = fakeId("063", 2), PROFILE = fakeId("00e", 1);
const person = (n, over = {}) => ({ Id: U(n), Name: `Person ${n}`, Username: `person${n}@example.test`, IsActive: true, ProfileId: fakeId("00e", 900 + n), ...over });
const manyUsers = (n) => Array.from({ length: n }, (_, i) => person(i + 1));
const rec = (n, config = CONF) => ({ AssignedId: U(n), ConfigurationId: config });
const add = (list, extra = {}) => ({ object: "UserEmailCalendarSync", action: ADD_ACTION, records: list, ...extra });
const orgWith = (over = {}) => createEacOrg({ sandbox: true, users: manyUsers(5), assignments: [], ...over });
const typed = (n) => ({ count: String(n), orgName: "" });
const body = (l) => JSON.parse(l.body);

export async function run(test) {
  console.log("Einstein Activity Capture: add people from here");

  // ---------- the action table ----------
  await test("action: the third action is plain frozen data, create only, the two fields, 005 and 063, at most 200", () => {
    assert.deepEqual(Object.keys(NAMED_ACTIONS), ["unfreezeUser", "unlockUser", "addToEacConfiguration"]);
    const a = NAMED_ACTIONS.addToEacConfiguration;
    assert.deepEqual(a, { object: "UserEmailCalendarSync", kind: "create", prefix: "0fm", maxRows: 200, verifiedAfter: true, fields: ["AssignedId", "ConfigurationId"], valuePrefix: { AssignedId: "005", ConfigurationId: "063" }, same: "ConfigurationId", distinct: "AssignedId" });
    assert.ok(Object.isFrozen(a) && Object.isFrozen(a.fields) && Object.isFrozen(a.valuePrefix));
    assert.throws(() => { a.fields.push("ExternalId"); }, TypeError);
    assert.throws(() => { a.valuePrefix.AssignedId = "00e"; }, TypeError);
    assert.equal(a.maxRows, MAX_PER_REQUEST);
    assert.equal(MAX_PART, 200);
  });

  await test("action: the two older actions did not change", () => {
    assert.deepEqual(NAMED_ACTIONS.unfreezeUser, { object: "UserLogin", kind: "update", prefix: "0Yw", field: "IsFrozen", from: true, to: false });
    assert.deepEqual(NAMED_ACTIONS.unlockUser, { object: "UserLogin", kind: "update", prefix: "0Yw", field: "IsPasswordLocked", from: true, to: false });
  });

  await test("action: the name is an own name only (tricks with case, spaces, prototypes and other types are nothing)", () => {
    assert.ok(actionSpec("addToEacConfiguration"));
    for (const bad of ["AddToEacConfiguration", "addtoeacconfiguration", " addToEacConfiguration", "addToEacConfiguration ", "addToEacConfiguration\0", "addToEACConfiguration", "addToEac", "__proto__", "constructor", ["addToEacConfiguration"], { toString: () => "addToEacConfiguration" }, null, undefined, 3]) assert.equal(actionSpec(bad), null);
  });

  // ---------- everything else on this object stays refused ----------
  await test("refused: this object without the action's name (create, update, import tool, canChangeObject)", async () => {
    withSwitch(true);
    const org = orgWith();
    assert.equal(canChangeObject("UserEmailCalendarSync", eacDescribe()).ok, false);
    assert.equal(await code(planCreate(org.api, { object: "UserEmailCalendarSync", records: [rec(1)] })), "BLOCKED_OBJECT");
    assert.equal(await code(planCreate(org.api, { object: "UserEmailCalendarSync", action: null, records: [rec(1)] })), "BLOCKED_OBJECT");
    assert.equal(await code(planUpdate(org.api, { object: "UserEmailCalendarSync", changes: [{ id: PLACEHOLDER_ID, values: { ConfigurationId: CONF2 } }] })), "BLOCKED_OBJECT");
    assert.equal(org.sends().length, 0);
  });

  await test("refused: update through the add action, the add action through the other actions, the add action on another object, action name tricks", async () => {
    withSwitch(true);
    const org = orgWith();
    assert.equal(await code(planUpdate(org.api, { object: "UserEmailCalendarSync", action: ADD_ACTION, changes: [{ id: PLACEHOLDER_ID, values: { ConfigurationId: CONF2 } }] })), "UNKNOWN_ACTION");
    assert.equal(await code(planCreate(org.api, add([rec(1)], { action: "unfreezeUser" }))), "UNKNOWN_ACTION");
    assert.equal(await code(planCreate(org.api, add([rec(1)], { action: "unlockUser" }))), "UNKNOWN_ACTION");
    assert.equal(await code(planCreate(org.api, add([rec(1)], { object: "Account" }))), "UNKNOWN_ACTION");
    assert.equal(await code(planCreate(org.api, add([rec(1)], { object: "UserLogin" }))), "UNKNOWN_ACTION");
    for (const action of ["AddToEacConfiguration", " addToEacConfiguration", "addToEacConfiguration ", "__proto__", "constructor", "", "addToEacConfigurations"]) assert.equal(await code(planCreate(org.api, add([rec(1)], { action }))), "UNKNOWN_ACTION", JSON.stringify(action));
    for (const action of [5, {}, ["addToEacConfiguration"], true]) assert.equal(await code(planCreate(org.api, add([rec(1)], { action }))), "BAD_DATA", JSON.stringify(action));
    assert.equal(org.log.length, 0, "nothing was asked of the org");
  });

  await test("refused: the unfreeze and unlock actions on this object", async () => {
    withSwitch(true);
    const org = orgWith();
    assert.equal(await code(planUpdate(org.api, { object: "UserEmailCalendarSync", action: "unfreezeUser", changes: [{ id: fakeId("0Yw", 1), values: { IsFrozen: false } }] })), "UNKNOWN_ACTION");
    assert.equal(await code(planUpdate(org.api, { object: "UserEmailCalendarSync", action: "unlockUser", changes: [{ id: fakeId("0Yw", 1), values: { IsPasswordLocked: false } }] })), "UNKNOWN_ACTION");
    assert.equal(org.sends().length, 0);
  });

  // ---------- hostile input: refused before the org is asked anything ----------
  await test("hostile: profile Id, a non-user Id, a configuration that is not 063, two configurations, a user twice, extra or missing fields, odd values", async () => {
    withSwitch(true);
    const org = orgWith();
    const cases = {
      "a profile Id (00e)": [{ AssignedId: PROFILE, ConfigurationId: CONF }],
      "a contact Id (003)": [{ AssignedId: fakeId("003", 1), ConfigurationId: CONF }],
      "a configuration that is not 063": [{ AssignedId: U(1), ConfigurationId: fakeId("001", 1) }],
      "a configuration that is a user": [{ AssignedId: U(1), ConfigurationId: U(2) }],
      "063 of two configurations": [rec(1, CONF), rec(2, CONF2)],
      "a user twice (same Id)": [rec(1), rec(1)],
      "a user twice (15 and 18 characters)": [rec(1), { AssignedId: U(1).slice(0, 15), ConfigurationId: CONF }],
      "an extra field ExternalId": [{ ...rec(1), ExternalId: "x" }],
      "an extra field Name": [{ ...rec(1), Name: "Mallory" }],
      "an Id field": [{ ...rec(1), Id: PLACEHOLDER_ID }],
      "an attributes field": [{ ...rec(1), attributes: "x" }],
      "a missing AssignedId": [{ ConfigurationId: CONF }],
      "a missing ConfigurationId": [{ AssignedId: U(1) }],
      "an empty configuration": [{ AssignedId: U(1), ConfigurationId: "" }],
      "a null user": [{ AssignedId: null, ConfigurationId: CONF }],
      "a number for the user": [{ AssignedId: 5, ConfigurationId: CONF }],
      "a user with spaces around it": [{ AssignedId: ` ${U(1)} `, ConfigurationId: CONF }],
      "an Id of 14 characters": [{ AssignedId: U(1).slice(0, 14), ConfigurationId: CONF }],
      "an Id with a symbol": [{ AssignedId: `${U(1).slice(0, 17)}!`, ConfigurationId: CONF }],
      "the placeholder Id as the user": [{ AssignedId: PLACEHOLDER_ID, ConfigurationId: CONF }],
      "a list in a field": [{ AssignedId: [U(1)], ConfigurationId: CONF }],
    };
    for (const [what, records] of Object.entries(cases)) {
      const c = await code(planCreate(org.api, add(records)));
      assert.ok(["BAD_ACTION", "BAD_DATA"].includes(c), `${what}: ${c}`);
    }
    assert.equal(org.log.length, 0, "no request of any kind");
  });

  await test("hostile: 200 rows are fine, 201 are refused (also split across what is read), 2001 are refused", async () => {
    withSwitch(true);
    const org = createEacOrg({ sandbox: true, users: manyUsers(205), assignments: [] });
    const list = (n) => Array.from({ length: n }, (_, i) => rec(i + 1));
    const ok = await planCreate(org.api, add(list(200)));
    assert.equal(ok.counts.toSave, 200);
    org.log.length = 0;
    assert.equal(await code(planCreate(org.api, add(list(201)))), "BAD_ACTION");
    assert.equal(await code(planCreate(org.api, add(list(2001)))), "TOO_MANY");
    assert.equal(org.log.length, 0);
  });

  await test("hostile: a request that gets its values from getters, a symbol key or an inherited key is refused as data", async () => {
    withSwitch(true);
    const org = orgWith();
    let n = 0;
    const getter = { get AssignedId() { n++; return U(1); }, ConfigurationId: CONF };
    assert.equal(await code(planCreate(org.api, add([getter]))), "BAD_DATA");
    assert.equal(await code(planCreate(org.api, add([{ ...rec(1), [Symbol("x")]: 1 }]))), "BAD_DATA");
    const inherited = Object.create({ ConfigurationId: CONF }); inherited.AssignedId = U(1);
    assert.equal(await code(planCreate(org.api, add([inherited]))), "BAD_ACTION", "an inherited key is not read, so the field is missing");
    assert.equal(n, 0, "the getter was never called");
  });

  await test("the switch: off means nothing happens, and it is read again for the save", async () => {
    const data = withSwitch(false);
    const org = orgWith();
    assert.equal(await code(planCreate(org.api, add([rec(1)]))), "SWITCH_OFF");
    data[ALLOW_KEY] = true;
    const plan = await planCreate(org.api, add([rec(1)]));
    data[ALLOW_KEY] = false;
    const r = await savePlan(plan, typed(1)); // the switch is read again inside the run: nothing is sent, the rows are "not sent"
    assert.match(r.stopped, /turned off/);
    assert.equal(r.rows[0].status, "notsent");
    assert.equal(org.sends().length, 0);
  });

  // ---------- the describe: who may do it ----------
  await test("describe: a person without create permission, a missing field, a wrong type or prefix: the action is refused", async () => {
    withSwitch(true);
    const good = eacDescribe();
    assert.deepEqual(canUseAction(ADD_ACTION, good), { ok: true, why: null });
    assert.equal(canUseAction(ADD_ACTION, eacDescribe(false)).ok, false);
    assert.match(canUseAction(ADD_ACTION, eacDescribe(false)).why, /permissions do not allow/);
    const without = (name) => ({ ...good, fields: good.fields.filter((f) => f.name !== name) });
    assert.match(canUseAction(ADD_ACTION, without("AssignedId")).why, /could not be read/);
    assert.match(canUseAction(ADD_ACTION, without("ConfigurationId")).why, /could not be read/);
    assert.match(canUseAction(ADD_ACTION, { ...good, keyPrefix: "0fn" }).why, /could not be read/);
    assert.match(canUseAction(ADD_ACTION, { ...good, queryable: false }).why, /could not be read/);
    assert.match(canUseAction(ADD_ACTION, { ...good, name: "Other" }).why, /could not be read/);
    assert.match(canUseAction(ADD_ACTION, { ...good, fields: good.fields.map((f) => (f.name === "AssignedId" ? { ...f, type: "reference" } : f)) }).why, /could not be read/);
    assert.equal(canUseAction(ADD_ACTION, { ...good, fields: good.fields.map((f) => (f.name === "ConfigurationId" ? { ...f, createable: false } : f)) }).ok, false);
    assert.equal(canUseAction(ADD_ACTION, null).ok, false);
    assert.equal(canUseAction(ADD_ACTION, undefined).ok, false);
    // the two older actions are judged as before
    assert.equal(canUseAction("unfreezeUser", eacDescribe()).ok, false);
    const org = orgWith({ mayCreate: false });
    assert.equal(await code(planCreate(org.api, add([rec(1)]))), "BLOCKED_OBJECT");
  });

  // ---------- the preview ----------
  await test("preview: the names come from the org, never from the caller; count, org and the typed confirmation", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planCreate(org.api, add([rec(1), rec(2), rec(3)]));
    assert.equal(plan.kind, "create");
    assert.equal(plan.action, ADD_ACTION);
    assert.deepEqual(plan.counts, { total: 3, toSave: 3, unchanged: 0, blocked: 0 });
    assert.deepEqual(plan.rows.map((r) => r.name), ["Person 1 (person1@example.test), active user", "Person 2 (person2@example.test), active user", "Person 3 (person3@example.test), active user"]);
    assert.deepEqual(plan.rows[0].fields.map((f) => [f.field, f.newText]), [["AssignedId", U(1)], ["ConfigurationId", CONF]]);
    assert.equal(plan.target.configId, CONF);
    assert.deepEqual(plan.confirm, { count: 3, needsOrgName: false, orgName: "Demo org (made up)" });
    assert.equal(checkConfirmation(plan, { count: "2", orgName: "" }).ok, false);
    assert.equal(checkConfirmation(plan, typed(3)).ok, true);
    assert.ok(Object.isFrozen(plan) && Object.isFrozen(plan.rows) && Object.isFrozen(plan.rows[0]));
    assert.throws(() => { plan.rows[0].name = "Mallory"; }, TypeError);
  });

  await test("preview: a user who cannot be read, an inactive one, one already in it, one in another configuration (also through a profile) are not sent", async () => {
    withSwitch(true);
    const users = [person(1), person(2, { IsActive: false }), person(3), person(4), person(5, { ProfileId: PROFILE }), person(6, { ProfileId: PROFILE })];
    const org = createEacOrg({ sandbox: true, users, assignments: [{ AssignedId: U(3), ConfigurationId: CONF }, { AssignedId: U(4), ConfigurationId: CONF2 }, { AssignedId: PROFILE, ConfigurationId: CONF2 }] });
    const plan = await planCreate(org.api, add([rec(1), rec(2), rec(3), rec(4), rec(5), rec(6), rec(90)]));
    const by = Object.fromEntries(plan.rows.map((r) => [r.userId, [r.status, r.code]]));
    assert.deepEqual(by[U(1)], ["change", null]);
    assert.deepEqual(by[U(2)], ["blocked", "inactive"]);
    assert.deepEqual(by[U(3)], ["unchanged", "already"]);
    assert.deepEqual(by[U(4)], ["blocked", "otherConfig"]);
    assert.deepEqual(by[U(5)], ["blocked", "otherConfig"], "their profile is in another configuration");
    assert.deepEqual(by[U(6)], ["blocked", "otherConfig"]);
    assert.deepEqual(by[U(90)], ["blocked", "unreadable"]);
    assert.equal(plan.counts.toSave, 1);
    assert.match(plan.rows.find((r) => r.userId === U(4)).reason, /use Move/);
    assert.equal(plan.rows.find((r) => r.userId === U(90)).name, U(90), "an unreadable user is shown by Id only");
    const res = await savePlan(plan, typed(1));
    assert.equal(body(org.sends()[0]).records.length, 1);
    assert.equal(res.summary.saved, 1);
  });

  await test("preview: a user who is already in this configuration through their profile is nothing to do", async () => {
    withSwitch(true);
    const org = createEacOrg({ sandbox: true, users: [person(1, { ProfileId: PROFILE })], assignments: [{ AssignedId: PROFILE, ConfigurationId: CONF }] });
    const plan = await planCreate(org.api, add([rec(1)]));
    assert.deepEqual([plan.rows[0].status, plan.rows[0].code], ["unchanged", "already"]);
    assert.equal(plan.counts.toSave, 0);
  });

  await test("preview: all assignments are read in pages, never with a WHERE or a COUNT() on the object", async () => {
    withSwitch(true);
    const assignments = Array.from({ length: 9 }, (_, i) => ({ AssignedId: U(100 + i), ConfigurationId: CONF2 }));
    const org = createEacOrg({ sandbox: true, users: [...manyUsers(3)], assignments: [...assignments, { AssignedId: U(2), ConfigurationId: CONF2 }], pageSize: 2 });
    const plan = await planCreate(org.api, add([rec(1), rec(2)]));
    assert.deepEqual(plan.rows.map((r) => r.code), [null, "otherConfig"], "the user on the last page was found");
    const asked = org.log.filter((l) => l.q && /UserEmailCalendarSync/.test(l.q)).map((l) => l.q);
    assert.deepEqual(asked, ["SELECT Id, AssignedId, ConfigurationId FROM UserEmailCalendarSync"]);
    assert.ok(org.log.filter((l) => /\/query\/01g/.test(l.path)).length >= 4, "the pages were followed");
    for (const l of org.log) assert.ok(!/COUNT\(/i.test(l.q || ""), l.q);
  });

  await test("preview: when the users or the assignments cannot be read, nothing is shown and nothing can be saved", async () => {
    withSwitch(true);
    const org = orgWith({ beforeRead: (n, what) => { if (what === "assignments") throw new TypeError("down"); } });
    assert.equal(await code(planCreate(org.api, add([rec(1)]))), "NO_READ");
    assert.equal(org.sends().length, 0);
  });

  // ---------- the save ----------
  await test("save: exactly one POST of at most 200 records with only the two fields, the header and allOrNone false", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planCreate(org.api, add([rec(1), rec(2)]));
    await savePlan(plan, typed(2));
    const sends = org.sends();
    assert.equal(sends.length, 1);
    assert.match(sends[0].path, /\/composite\/sobjects$/);
    assert.equal(sends[0].headers["Sforce-Auto-Assign"], "FALSE");
    assert.deepEqual(body(sends[0]), { allOrNone: false, records: [{ attributes: { type: "UserEmailCalendarSync" }, AssignedId: U(1), ConfigurationId: CONF }, { attributes: { type: "UserEmailCalendarSync" }, AssignedId: U(2), ConfigurationId: CONF }] });
  });

  await test("save: a success with the placeholder Id is neither failed nor unknown, and says only that Salesforce accepted it", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planCreate(org.api, add([rec(1), rec(2)]));
    const res = await savePlan(plan, typed(2));
    assert.deepEqual(res.rows.map((r) => r.status), ["saved", "saved"]);
    assert.deepEqual(res.rows.map((r) => r.newId), [null, null], "a placeholder Id is no Id");
    assert.match(res.rows[0].reason, /^Accepted by Salesforce\./);
    assert.match(res.rows[0].reason, /only known after reading it again/);
    assert.equal(res.stopped, null);
    assert.equal(res.summary.failed + res.summary.unknown, 0);
  });

  await test("save: a success with no Id, a real 0fm Id or another Id is accepted too; an answer that is not an Id is not trusted", async () => {
    withSwitch(true);
    for (const [id, status] of [[undefined, "saved"], [null, "saved"], [fakeId("0fm", 5), "saved"], [fakeId("001", 5), "saved"], ["not an id", "unknown"], [12, "unknown"], ["", "unknown"]]) {
      const org = orgWith({ script: [{ results: [{ id, success: true, errors: [] }] }] });
      const plan = await planCreate(org.api, add([rec(1)]));
      const res = await savePlan(plan, typed(1));
      assert.equal(res.rows[0].status, status, JSON.stringify(id));
      if (id === fakeId("0fm", 5)) assert.equal(res.rows[0].newId, id);
    }
  });

  await test("save: fewer results than rows, more results, a non-array and a result that has no success are unknown, never saved", async () => {
    withSwitch(true);
    const ok = { id: PLACEHOLDER_ID, success: true, errors: [] };
    for (const results of [[ok], [ok, ok, ok], { success: true }, [ok, { id: null }], [ok, null]]) {
      const org = orgWith({ script: [{ results }] });
      const plan = await planCreate(org.api, add([rec(1), rec(2)]));
      const res = await savePlan(plan, typed(2));
      assert.deepEqual(res.rows.map((r) => r.status), ["unknown", "unknown"], JSON.stringify(results));
      assert.match(res.rows[0].reason, /do not know whether this was created/);
      assert.equal(org.sends().length, 1, "never sent again");
    }
  });

  await test("save: a refusal carries Salesforce's message for that person; the others are accepted", async () => {
    withSwitch(true);
    const org = orgWith({ onCreate: (u) => (u.Name === "Person 2" ? "refuse" : "ok") });
    const plan = await planCreate(org.api, add([rec(1), rec(2), rec(3)]));
    const res = await savePlan(plan, typed(3));
    assert.deepEqual(res.rows.map((r) => r.status), ["saved", "failed", "saved"]);
    assert.match(res.rows[1].message, /Made-up refusal/);
    assert.deepEqual(res.rows[1].salesforceFields, ["AssignedId"]);
  });

  await test("save: a lost answer makes everyone unknown, nothing is sent again, and the Ids and codes of the rows stay", async () => {
    withSwitch(true);
    for (const step of ["lose", "lose-unsaved"]) {
      const org = orgWith({ script: [step] });
      const plan = await planCreate(org.api, add([rec(1), rec(2)]));
      const res = await savePlan(plan, typed(2));
      assert.deepEqual(res.rows.map((r) => r.status), ["unknown", "unknown"]);
      assert.deepEqual(res.rows.map((r) => r.userId), [U(1), U(2)]);
      assert.equal(org.sends().length, 1);
      assert.equal(org.assignments.length, step === "lose" ? 2 : 0, "what really happened is told by reading again, not by the answer");
    }
  });

  await test("save: the whole request refused (400 with errors) and an expired login are told as they are", async () => {
    withSwitch(true);
    const org = orgWith({ script: [{ http: 400, body: [{ errorCode: "INVALID_FIELD", message: "No such field" }] }] });
    const res = await savePlan(await planCreate(org.api, add([rec(1)])), typed(1));
    assert.equal(res.rows[0].status, "failed");
    assert.match(res.rows[0].reason, /refused the whole request/);
    const org2 = orgWith({ script: [{ http: 401, body: [{ errorCode: "INVALID_SESSION_ID", message: "x" }] }] });
    const res2 = await savePlan(await planCreate(org2.api, add([rec(1)])), typed(1));
    assert.equal(res2.rows[0].status, "failed");
    assert.match(res2.stopped, /login expired/);
  });

  await test("save: a user who changed between the preview and the save is read again and not sent (other configuration, now inactive, now already in)", async () => {
    withSwitch(true);
    let org;
    const moved = { n: 0 };
    org = orgWith({ beforeRead: (n, what) => { if (what === "users" && n === 2) { org.assignments.push({ Id: PLACEHOLDER_ID, AssignedId: U(2), ConfigurationId: CONF2 }, { Id: PLACEHOLDER_ID, AssignedId: U(3), ConfigurationId: CONF }); org.users[3].IsActive = false; moved.n++; } } });
    const plan = await planCreate(org.api, add([rec(1), rec(2), rec(3), rec(4)]));
    assert.equal(plan.counts.toSave, 4);
    const res = await savePlan(plan, typed(4));
    assert.equal(moved.n, 1);
    assert.deepEqual(res.rows.map((r) => r.status), ["saved", "changed", "changed", "changed"]);
    assert.deepEqual(res.rows.map((r) => r.code), [null, "otherConfig", "already", "inactive"]);
    assert.match(res.rows[1].reason, /^Changed since the preview/);
    assert.equal(body(org.sends()[0]).records.length, 1, "only the one who did not change is sent");
    assert.equal(body(org.sends()[0]).records[0].AssignedId, U(1));
  });

  await test("save: when nobody is left to send after the second read, nothing is sent at all", async () => {
    withSwitch(true);
    let org;
    org = orgWith({ beforeRead: (n, what) => { if (what === "assignments" && n === 2) org.assignments.push({ Id: PLACEHOLDER_ID, AssignedId: U(1), ConfigurationId: CONF2 }); } });
    const res = await savePlan(await planCreate(org.api, add([rec(1)])), typed(1));
    assert.equal(res.rows[0].status, "changed");
    assert.equal(org.sends().length, 0);
  });

  await test("save: when the second read fails, nothing is sent", async () => {
    withSwitch(true);
    const org = orgWith({ beforeRead: (n, what) => { if (what === "assignments" && n === 2) throw new TypeError("down"); } });
    const res = await savePlan(await planCreate(org.api, add([rec(1)])), typed(1));
    assert.equal(org.sends().length, 0);
    assert.equal(res.rows[0].status, "notsent");
    assert.match(res.stopped, /could not be read again/);
  });

  await test("save: a second press never adds twice (the plan is used once; two presses at the same moment send once)", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planCreate(org.api, add([rec(1), rec(2)]));
    const first = savePlan(plan, typed(2)), second = savePlan(plan, typed(2));
    const c = await code(second);
    assert.ok(c === "PLAN_USED" || c === "RUN_ACTIVE", c);
    await first;
    assert.equal(await code(savePlan(plan, typed(2))), "PLAN_USED");
    assert.equal(org.sends().length, 1);
  });

  await test("save: a hand-made, copied or altered plan is not accepted; the wrong count is not accepted", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planCreate(org.api, add([rec(1), rec(2)]));
    assert.equal(await code(savePlan({ ...plan }, typed(2))), "NOT_A_PLAN");
    assert.equal(await code(savePlan(structuredClone(plan), typed(2))), "NOT_A_PLAN");
    assert.equal(await code(savePlan({ kind: "create", object: "UserEmailCalendarSync", action: ADD_ACTION, rows: plan.rows, confirm: plan.confirm, counts: plan.counts }, typed(2))), "NOT_A_PLAN");
    assert.throws(() => { plan.rows.push({}); }, TypeError);
    assert.throws(() => { plan.rows[0].fields[1].new = CONF2; }, TypeError);
    assert.throws(() => { plan.action = "unfreezeUser"; }, TypeError);
    assert.throws(() => { plan.target.configId = CONF2; }, TypeError);
    assert.equal(await code(savePlan(plan, typed(1))), "NOT_CONFIRMED");
    assert.equal(await code(savePlan(plan, { count: "3", orgName: "" })), "NOT_CONFIRMED");
    assert.equal(org.sends().length, 0);
    await savePlan(plan, typed(2));
    assert.equal(org.sends().length, 1);
  });

  await test("save: a production org needs the org's name too", async () => {
    withSwitch(true);
    const org = createEacOrg({ sandbox: false, users: manyUsers(2), assignments: [], orgName: "Acme Made Up" });
    const plan = await planCreate(org.api, add([rec(1)]));
    assert.equal(plan.confirm.needsOrgName, true);
    assert.equal(await code(savePlan(plan, typed(1))), "NOT_CONFIRMED");
    assert.equal((await savePlan(plan, { count: "1", orgName: "acme made up" })).summary.saved, 1);
  });

  // ---------- the last check on the request itself ----------
  const goodPlan = () => ({ object: "UserEmailCalendarSync", action: ADD_ACTION, ids: new Set([U(1).slice(0, 15), U(2).slice(0, 15)]), fields: new Set(["AssignedId", "ConfigurationId"]), target: { configId: CONF } });
  const R = (n, config = CONF, extra = {}) => ({ attributes: { type: "UserEmailCalendarSync" }, AssignedId: U(n), ConfigurationId: config, ...extra });

  await test("verifyRequest: the add request passes; every altered form is refused", () => {
    const v = (records, plan = goodPlan(), kind = "create", object = "UserEmailCalendarSync", before = 0) => verifyRequest(kind, object, records, plan, before);
    assert.equal(v([R(1), R(2)]), null);
    assert.ok(v([R(1)], goodPlan(), "update"), "an update");
    assert.ok(v([R(1)], goodPlan(), "create", "Account"));
    assert.ok(v([]), "no records");
    assert.ok(v([R(1), R(1)]), "a user twice");
    assert.ok(v([R(1), { ...R(2), AssignedId: U(1).slice(0, 15) }]), "a user twice in 15 and 18 characters");
    assert.ok(v([R(1), R(2, CONF2)]), "another configuration for one row");
    assert.ok(v([R(1), R(2)], { ...goodPlan(), target: { configId: CONF2 } }), "another configuration than the preview's");
    assert.ok(v([R(1), R(2)], { ...goodPlan(), target: null }), "no configuration in the plan");
    assert.ok(v([R(3)]), "a user the preview did not show");
    assert.ok(v([{ ...R(1), AssignedId: PROFILE }], { ...goodPlan(), ids: new Set([PROFILE.slice(0, 15)]) }), "a profile");
    assert.ok(v([R(1, fakeId("001", 1))]), "a configuration that is not 063");
    assert.ok(v([R(1, CONF, { ExternalId: "x" })]), "an extra field");
    assert.ok(v([R(1, CONF, { Id: PLACEHOLDER_ID })]), "an Id");
    assert.ok(v([{ attributes: { type: "UserEmailCalendarSync" }, AssignedId: U(1) }]), "a missing field");
    assert.ok(v([{ ...R(1), attributes: { type: "UserEmailCalendarSync", url: "x" } }]), "an attribute that is not the type");
    assert.ok(v([{ ...R(1), attributes: { type: "Account" } }]), "another type");
    assert.ok(v([R(1), R(2)], goodPlan(), "create", "UserEmailCalendarSync", 1), "a second group of the run");
    assert.ok(v([R(1), R(2)], { ...goodPlan(), fields: new Set(["AssignedId", "ConfigurationId", "ExternalId"]) }), "a plan with more fields");
    assert.ok(v([R(1), R(2)], { ...goodPlan(), fields: new Set(["AssignedId"]) }), "a plan with fewer fields");
    assert.ok(v([R(1), R(2)], { ...goodPlan(), fields: ["AssignedId", "ConfigurationId"] }), "fields that are not a Set");
    assert.ok(v([R(1), R(2)], { ...goodPlan(), action: "addToEacConfigurationX" }), "an action that does not exist");
    assert.ok(v([R(1), R(2)], { ...goodPlan(), action: "unfreezeUser" }), "another action's name");
    assert.ok(v([R(1), R(2)], { ...goodPlan(), action: null }), "no action: the object is for a named action only");
    assert.ok(v([R(1), R(2)], { ...goodPlan(), action: undefined }));
    assert.ok(v([R(1), R(2)], { ...goodPlan(), object: "Account" }), "the plan's object");
    const big = Array.from({ length: 201 }, (_, i) => R(i + 1));
    assert.ok(v(big, { ...goodPlan(), ids: new Set(big.map((r) => r.AssignedId.slice(0, 15))) }), "201 records");
    const two = Array.from({ length: 200 }, (_, i) => R(i + 1));
    assert.equal(v(two, { ...goodPlan(), ids: new Set(two.map((r) => r.AssignedId.slice(0, 15))) }), null, "200 records");
    assert.ok(v([R(1), R(2)], { ...goodPlan(), ids: null }), "no list of users in the plan");
  });

  await test("verifyRequest: the older actions are as strict as before, and a create is refused for them", () => {
    const plan = { object: "UserLogin", action: "unfreezeUser", ids: new Set([fakeId("0Yw", 1)]), fields: new Set(["IsFrozen"]) };
    const one = { attributes: { type: "UserLogin" }, id: fakeId("0Yw", 1), IsFrozen: false };
    assert.equal(verifyRequest("update", "UserLogin", [one], plan, 0), null);
    assert.ok(verifyRequest("create", "UserLogin", [one], plan, 0));
    assert.ok(verifyRequest("update", "UserLogin", [one, one], plan, 0));
    assert.ok(verifyRequest("update", "UserLogin", [{ ...one, IsFrozen: true }], plan, 0));
    assert.ok(verifyRequest("update", "UserLogin", [{ ...one, IsPasswordLocked: false }], plan, 0));
    assert.ok(verifyRequest("update", "UserLogin", [one], { ...plan, action: "addToEacConfiguration" }, 0));
    assert.ok(verifyRequest("update", "UserLogin", [one], { ...plan, action: null }, 0));
  });

  // ---------- the pure words ----------
  const rowOf = (status, over = {}) => ({ index: 0, id: null, userId: U(1), code: null, name: "Person 1 (person1@example.test), active user", newId: null, fields: [], status, reason: "", message: "", salesforceFields: [], errors: [], ...over });

  await test("judge: only who is really in the configuration afterwards counts as added", () => {
    const inIt = [{ AssignedId: U(1), ConfigurationId: CONF }], notIn = [{ AssignedId: U(1), ConfigurationId: CONF2 }, { AssignedId: U(2), ConfigurationId: CONF }];
    assert.equal(kindOfRow(rowOf("saved"), inIt, CONF), "added");
    assert.equal(kindOfRow(rowOf("saved"), [{ AssignedId: U(1).slice(0, 15), ConfigurationId: CONF.slice(0, 15) }], CONF), "added", "15 and 18 characters are the same Id");
    assert.equal(kindOfRow(rowOf("saved"), notIn, CONF), "acceptedNotShown");
    assert.equal(kindOfRow(rowOf("saved"), [], CONF), "acceptedNotShown");
    assert.equal(kindOfRow(rowOf("saved"), null, CONF), "acceptedUnchecked", "the read failed: neither added nor failed");
    assert.equal(kindOfRow(rowOf("unknown"), inIt, CONF), "unknownIn");
    assert.equal(kindOfRow(rowOf("unknown"), notIn, CONF), "unknownOut");
    assert.equal(kindOfRow(rowOf("unknown"), null, CONF), "unknownUnchecked");
    assert.equal(kindOfRow(rowOf("failed"), inIt, CONF), "refusedIn", "a refusal is never counted as added; if the person is in the configuration now, that is said (not 'refused')");
    assert.equal(kindOfRow(rowOf("failed"), notIn, CONF), "refused");
    assert.equal(kindOfRow(rowOf("failed"), null, CONF), "refusedUnchecked");
    assert.equal(kindOfRow(rowOf("changed"), inIt, CONF), "changedIn");
    assert.equal(kindOfRow(rowOf("changed"), notIn, CONF), "changed");
    assert.equal(kindOfRow(rowOf("notsent"), inIt, CONF), "notSentIn");
    assert.equal(kindOfRow(rowOf("notsent"), notIn, CONF), "notSent");
    assert.equal(kindOfRow(rowOf("skipped", { code: "already" }), inIt, CONF), "already");
    assert.equal(kindOfRow(rowOf("skipped", { code: "otherConfig" }), inIt, CONF), "otherConfig");
    assert.equal(kindOfRow(rowOf("skipped", { code: "inactive" }), inIt, CONF), "inactive");
    assert.equal(kindOfRow(rowOf("skipped", { code: "unreadable" }), inIt, CONF), "notSent");
    assert.equal(kindOfRow(rowOf("whatever"), inIt, CONF), "notSent");
    assert.equal(inConfiguration([{ AssignedId: PROFILE, ConfigurationId: CONF }], U(1), CONF), false, "a profile row is not the person");
    assert.equal(inConfiguration(null, U(1), CONF), false);
    assert.match(RESULT_WORDS.acceptedNotShown[1], /^Salesforce accepted it, but the person does not show up in the configuration yet\./);
  });

  await test("judge: every result in plain words, the page's own skipped people at the end, a CSV with all of them", () => {
    const result = { rows: [
      rowOf("saved", { index: 0, userId: U(1), name: "Ada (ada@example.test), active user" }),
      rowOf("saved", { index: 1, userId: U(2), name: "Ben (ben@example.test), active user" }),
      rowOf("failed", { index: 2, userId: U(3), name: "Cy (cy@example.test), active user", errors: [{ message: "Nope, not you", fields: ["AssignedId"] }] }),
      rowOf("unknown", { index: 3, userId: U(4), name: "Di (di@example.test), active user" }),
      rowOf("changed", { index: 4, userId: U(5), name: "Ed (ed@example.test), active user", code: "otherConfig", reason: "Changed since the preview, not added. Already in another configuration. This does not move people: use Move." }),
      rowOf("notsent", { index: 5, userId: U(6), name: "Flo (flo@example.test), active user", reason: "Not sent: you pressed Stop" }),
    ] };
    const after = [{ AssignedId: U(1), ConfigurationId: CONF }];
    const rows = judgeAdd({ result, configId: CONF, after, skipped: [{ name: "Gus", code: "alreadyThere" }, { name: "Hal", code: "useMove", detail: "Sales" }, { name: "Ivy", code: "inactive" }, { name: "Jo", code: "badId" }] });
    assert.deepEqual(rows.map((r) => r.kind), ["added", "acceptedNotShown", "refused", "unknownOut", "changed", "notSent", "already", "otherConfig", "inactive", "notSent"]);
    assert.equal(rows[2].says, "Nope, not you");
    assert.match(rows[4].words, /Already in another configuration/);
    assert.match(rows[7].words, /\(Sales\)$/);
    const t = tallyAdd(rows);
    assert.equal(t.added, 1);
    assert.match(summaryAdd(rows, { configName: "Sales Team" }), /^1 person added and confirmed in Sales Team\. 1 accepted by Salesforce but not in the configuration\. 1 with a lost answer, not in the configuration\. 1 refused by Salesforce\./);
    assert.match(summaryAdd(rows, { stopped: "you pressed Stop" }), /The save stopped because you pressed Stop\.$/);
    assert.deepEqual(needsLook(rows).map((r) => r.kind), ["acceptedNotShown", "refused", "unknownOut", "changed", "notSent", "notSent"]);
    const csv = addResultsCsv(rows);
    assert.match(csv, /Person,User Id,Result,What it means,Salesforce says/);
    assert.equal(csv.trim().split("\n").length, 11);
    assert.match(csv, /Nope, not you/);
  });

  await test("judge: a person both sent and listed as skipped by the page is listed once", () => {
    const rows = judgeAdd({ result: { rows: [rowOf("saved")] }, configId: CONF, after: [], skipped: [{ name: "Person 1", userId: U(1), code: "alreadyThere" }] });
    assert.equal(rows.length, 1);
  });

  await test("words: the parts of 200, the button's states and the plain sentences", () => {
    assert.deepEqual(splitParts(Array.from({ length: 450 }, (_, i) => i)).map((p) => p.length), [200, 200, 50]);
    assert.deepEqual(splitParts([]), []);
    assert.equal(partLine({ done: 0, left: 20 }).text, "");
    assert.match(partLine({ done: 0, left: 450 }).text, /^More than 200 people go in parts of 200, one part per save\. This is part 1 of 3: 200 people\.$/);
    assert.match(partLine({ done: 2, left: 50 }).text, /This is part 3 of 3: 50 people\.$/);
    assert.match(partLine({ done: 1, left: 1 }).text, /part 2 of 2: 1 person\.$/);
    assert.deepEqual(addRecords([{ userId: U(1), name: "Mallory" }], CONF), [{ AssignedId: U(1), ConfigurationId: CONF }], "no name goes into the request");
    assert.equal(addView({ allowed: false }).state, "quiet");
    assert.equal(addView({ allowed: undefined }).state, "quiet");
    assert.equal(addView({ allowed: "true" }).state, "quiet");
    assert.equal(addView({ allowed: true, access: null, count: 3 }).state, "checking");
    assert.equal(addView({ allowed: true, access: { state: "read", can: { ok: false, why: "Your Salesforce permissions do not allow you to do this." } }, count: 3 }).state, "cannot");
    assert.match(addView({ allowed: true, access: { state: "read", can: { ok: false, why: "Your Salesforce permissions do not allow you to do this." } }, count: 3 }).why, /^You cannot add people from here\. Your Salesforce permissions do not allow you to do this\. You can still load the text above\.$/);
    assert.equal(addView({ allowed: true, access: { state: "unreadable" }, count: 3 }).state, "cannot");
    assert.equal(addView({ allowed: true, access: { state: "read", can: { ok: true } }, count: 0 }).state, "nothing");
    assert.equal(addView({ allowed: true, access: { state: "read", can: { ok: true } }, count: 3 }).state, "button");
    assert.equal(NOT_TRIED_TEXT, "Not tried in a real org yet. Add one person first and check in Setup.");
    assert.match(MEANING_TEXT, /may start to be captured and shared/);
    assert.match(MEANING_TEXT, /may have to connect their account/);
    assert.match(MEANING_TEXT, /cannot be undone from here/);
    assert.match(SETTINGS_LINE, /Allow changes to Salesforce.*the extension's Settings/);
    assert.equal(BUTTON_TEXT, "Add these people from here");
  });

  // ---------- the made-up org and the demo ----------
  await test("made-up org: it behaves like the real object (placeholder Ids, no WHERE, no COUNT(), pages), so code that relies on more is caught", async () => {
    const org = createEacOrg({ users: manyUsers(3), assignments: [{ AssignedId: U(1), ConfigurationId: CONF }], pageSize: 1 });
    assert.equal(org.assignmentRows()[0].Id, PLACEHOLDER_ID);
    const a = await org.api.get(`/services/data/v${org.api.apiVersion}/query/?q=${encodeURIComponent("SELECT Id FROM UserEmailCalendarSync WHERE AssignedId = 'x'")}`).catch((e) => e.status);
    assert.equal(a, 500);
    const c = await org.api.get(`/services/data/v${org.api.apiVersion}/query/?q=${encodeURIComponent("SELECT COUNT() FROM UserEmailCalendarSync")}`);
    assert.equal(c.records.length, 0, "the real quirk: always empty");
  });

  const rawSample = JSON.parse(read("samples", "eac_all_demo.json"));
  const nameId = (name) => DEMO_EXTRA_USERS.find((u) => u.Name === name).Id;
  const sampleConfig = "063DEMO00000001AAA";

  await test("demo: a success with the placeholder, a success that does not show up, a refusal, a lost answer and a user who moved, all through the real code", async () => {
    withSwitch(true);
    const org = createDemoEacOrg(rawSample);
    const ids = ["Pia Placeholder", "Sam Silent", "Rex Refused", "Cal Changed", "Una Unmoved"].map(nameId);
    const plan = await planCreate(org.api, add(ids.map((id) => ({ AssignedId: id, ConfigurationId: sampleConfig }))));
    assert.equal(plan.counts.toSave, 5);
    const res = await savePlan(plan, { count: "5", orgName: "Demo org (made up)" });
    const by = Object.fromEntries(res.rows.map((r) => [r.userId, r.status]));
    assert.deepEqual([by[nameId("Pia Placeholder")], by[nameId("Sam Silent")], by[nameId("Rex Refused")], by[nameId("Cal Changed")], by[nameId("Una Unmoved")]], ["saved", "saved", "failed", "changed", "saved"]);
    const after = demoRawFrom(rawSample, org).assignments;
    const kinds = Object.fromEntries(judgeAdd({ result: res, configId: sampleConfig, after }).map((r) => [r.userId, r.kind]));
    assert.equal(kinds[nameId("Pia Placeholder")], "added");
    assert.equal(kinds[nameId("Sam Silent")], "acceptedNotShown");
    assert.equal(kinds[nameId("Rex Refused")], "refused");
    assert.equal(kinds[nameId("Cal Changed")], "changed");
    assert.equal(kinds[nameId("Una Unmoved")], "added");
  });

  await test("demo: Lou Lost makes the whole answer lost; the others are found in the configuration afterwards, Lou is not", async () => {
    withSwitch(true);
    const org = createDemoEacOrg(rawSample);
    const ids = ["Lou Lost", "Pia Placeholder"].map(nameId);
    const res = await savePlan(await planCreate(org.api, add(ids.map((id) => ({ AssignedId: id, ConfigurationId: sampleConfig })))), { count: "2", orgName: "Demo org (made up)" });
    assert.deepEqual(res.rows.map((r) => r.status), ["unknown", "unknown"]);
    const kinds = judgeAdd({ result: res, configId: sampleConfig, after: demoRawFrom(rawSample, org).assignments }).map((r) => r.kind);
    assert.deepEqual(kinds, ["unknownOut", "unknownIn"]);
  });

  await test("demo: already in it, in another configuration and inactive people are not sent by the org-write checks either", async () => {
    withSwitch(true);
    const org = createDemoEacOrg(rawSample);
    const ids = ["Alma Already", "Oscar Other", "Ivy Inactive"].map(nameId);
    const plan = await planCreate(org.api, add(ids.map((id) => ({ AssignedId: id, ConfigurationId: sampleConfig }))));
    assert.deepEqual(plan.rows.map((r) => r.code), ["already", "otherConfig", "inactive"]);
    assert.equal(plan.counts.toSave, 0);
  });

  await test("demo: the page's lists after a save show the new state, and every extra person can be found by username", () => {
    const org = createDemoEacOrg(rawSample);
    const raw = demoRawFrom(rawSample, org);
    for (const u of DEMO_EXTRA_USERS) assert.ok(raw.users.some((x) => x.Username === u.Username) && raw.accessUserIds.includes(u.Id));
    assert.equal(raw.assignments.length, rawSample.assignments.length + 2);
    assert.ok(raw.assignments.every((a) => typeof a.Id === "string"));
  });

  // ---------- the page's own plan feeds the action ----------
  await test("the page's Add plan and the action fit together: planChange items become the records, the page's skipped people are not sent", async () => {
    withSwitch(true);
    const org = createDemoEacOrg(rawSample);
    const entry = (u) => ({ userId: u.Id, name: u.Name, isActive: u.IsActive, configId: null });
    const entries = ["Pia Placeholder", "Alma Already", "Oscar Other", "Ivy Inactive"].map((n) => entry(DEMO_EXTRA_USERS.find((u) => u.Name === n)));
    const rows = []; // the page's rows are built elsewhere; here only the picks matter for the skip reasons
    const plan = planChange({ action: "add", targetId: sampleConfig, entries, rows, configs: [{ id: sampleConfig, name: "Sales Team Standard", count: 0 }] });
    assert.deepEqual(plan.skipped.map((s) => s.code), ["inactive"], "the page itself leaves the inactive one out");
    assert.equal(plan.items.length, 3, "with no rows the page cannot know who is already in: the action does");
    const preview = await planCreate(org.api, add(addRecords(plan.items, plan.targetId)));
    assert.deepEqual(preview.rows.map((r) => r.status), ["change", "unchanged", "blocked"]);
  });

  // ---------- the source ----------
  await test("scan: the new files are plain (no innerHTML, no storage, copyright line first), the one place that asks for the change is eac-add.js", () => {
    for (const rel of ["tools/eac/eac-add.js", "tools/eac/eac-add-logic.js", "tools/eac/eac-demo-org.js"]) {
      const text = read(rel);
      assert.match(text.slice(0, 120), /Copyright \(c\) 2026 Sean R Fulton/);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "new Function", "localStorage", "chrome.storage", "sessionStorage", "document.cookie"]) assert.ok(!text.includes(bad), `${rel} uses ${bad}`);
    }
    const page = read("tools/eac/eac.js");
    assert.ok(!/planCreate|planUpdate|savePlan|org-write|readAllowChanges/.test(page), "the page file itself asks for nothing");
    const adder = read("tools/eac/eac-add.js");
    assert.match(adder, /planCreate\(getApi\(\), \{ object: ADD_OBJECT, action: ADD_ACTION, records: addRecords\(items, c\.plan\.targetId\) \}\)/);
    assert.ok(!/planUpdate|\.fetch\(|fetch\(/.test(adder));
    assert.ok(adder.includes("textContent") || adder.includes('text: '));
  });

  await test("scan: the action's table is the only place that names the object and its fields in org-write.js, and nothing there sends a delete", () => {
    const src = read("shared/org-write.js");
    assert.equal((src.match(/object: "UserEmailCalendarSync"/g) || []).length, 1);
    assert.ok(!/\bDELETE\b/.test(src));
  });

  await test("texts: the footer and the note say what this page can do now, and the tool list and Settings name it", () => {
    assert.match(FOOTER_READ_ONLY, /^Read-only: this page only reads from your org and never changes anything\./);
    assert.match(FOOTER_CHANGES, /add the people on the Add list to one configuration, but only after a preview and your confirmation/);
    assert.match(FOOTER_CHANGES, /Move and Remove are only prepared as text/);
    assert.match(READ_ONLY_NOTE, /Only an Add can also be done from here/);
    assert.match(READ_ONLY_NOTE, /Move and Remove are never done from here/);
    assert.ok(read("tools/eac/eac.html").includes(FOOTER_READ_ONLY), "the page starts with the read-only footer (the switch is read after it loads)");
    assert.match(read("settings.html"), /Einstein Activity Capture \(email and calendar\) \(its Add list can put people into one email and calendar configuration, at most 200 at a time; it never moves or removes anyone, and this has not been tried in a real org yet\)/);
    assert.match(read("shared/tool-list.js"), /add users to a configuration from the page when changes are allowed/);
  });
}

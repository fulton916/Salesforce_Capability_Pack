// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Unfreeze this user" / "Unlock this user" on "Why can't this user log in?": the two named actions in
// shared/org-write.js (hostile cases first), the words and rules of the page part, the made-up demo org, and the source scans.
// Synthetic data only. Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { ALLOW_KEY, useDevStorage } from "../shared/menu-settings.js";
import { planUpdate, planCreate, savePlan, checkConfirmation, canChangeObject, canUseAction, actionSpec, verifyRequest, NAMED_ACTIONS, CHANGED_TEXT } from "../shared/org-write.js";
import { createFakeOrg, fakeDescribe, fakeId } from "../dev/fake-org.js";
import { FIXES, statesToFix, fixView, pageView, isOutOfDate, alreadyWords, STALE_LINE, READ_AGAIN_HINT, afterWords, frozenNote, lastChangedLine, FROZEN_ON_PURPOSE, sameUser, refocusAfterSwitch, SETTINGS_LINE, FOOTER_READ_ONLY, FOOTER_CHANGES } from "../tools/login-check/login-check-change-logic.js";
import { demoModel } from "../tools/login-check/login-check-logic.js";
import { createDemoOrg, demoDescribe } from "../tools/login-check/login-check-demo-org.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (...p) => readFileSync(ext(...p), "utf-8");
const code = async (p) => { try { await p; } catch (e) { return e.code; } return null; };
const body = (l) => JSON.parse(l.body);

function withSwitch(on = true) {
  const data = { [ALLOW_KEY]: on };
  useDevStorage({ async get(k) { const keys = Array.isArray(k) ? k : [k]; return Object.fromEntries(keys.filter((x) => x in data).map((x) => [x, data[x]])); }, async set(o) { Object.assign(data, o); } });
  return data;
}

const F = (name, label, type, extra = {}) => ({ name, label, type, updateable: false, createable: false, nillable: true, nameField: false, queryable: true, length: 0, ...extra });
const LOGIN_DESCRIBE = (over = {}) => ({
  name: "UserLogin", label: "User Login", keyPrefix: "0Yw", custom: false, customSetting: false, layoutable: false, queryable: true, updateable: true, createable: false,
  fields: [F("Id", "User Login ID", "id", { nillable: false }), F("UserId", "User ID", "reference"), F("IsFrozen", "Frozen", "boolean", { updateable: true }), F("IsPasswordLocked", "Password locked", "boolean", { updateable: true }),
    F("LastModifiedDate", "Last Modified Date", "datetime"), F("SystemModstamp", "System Modstamp", "datetime")],
  ...over,
});
const USER_DESCRIBE = () => ({ ...fakeDescribe("User", "User", "005"), fields: [F("Id", "User ID", "id"), F("Name", "Full Name", "string", { nameField: true }), F("Username", "Username", "string"), F("IsActive", "Active", "boolean")] });

const UID = fakeId("005", 7), LID = fakeId("0Yw", 7), OTHER_UID = fakeId("005", 8), OTHER_LID = fakeId("0Yw", 8);
/** A fake org with two users and their UserLogin records. */
function orgWith({ frozen = true, locked = false, active = true, extra = {}, loginOver = {}, users = true } = {}) {
  const org = createFakeOrg({ describes: { UserLogin: LOGIN_DESCRIBE(loginOver), User: USER_DESCRIBE() }, ...extra });
  if (users) {
    org.addRecord({ Name: "Ada Frozen", Username: "ada.frozen@example.test", IsActive: active }, UID);
    org.addRecord({ Name: "Ben Other", Username: "ben.other@example.test", IsActive: true }, OTHER_UID);
  }
  org.addRecord({ UserId: UID, IsFrozen: frozen, IsPasswordLocked: locked }, LID);
  org.addRecord({ UserId: OTHER_UID, IsFrozen: true, IsPasswordLocked: true }, OTHER_LID);
  return org;
}
const unfreeze = (id = LID, extra = {}) => ({ object: "UserLogin", action: "unfreezeUser", changes: [{ id, values: { IsFrozen: false } }], ...extra });
const unlock = (id = LID) => ({ object: "UserLogin", action: "unlockUser", changes: [{ id, values: { IsPasswordLocked: false } }] });

export async function run(test) {
  console.log("unfreeze and unlock a user");

  // ---------- the two actions: what they are ----------
  await test("actions: exactly unfreezeUser and unlockUser, plain frozen data, one field each, only true to false, only an update on UserLogin 0Yw", () => {
    assert.deepEqual(Object.keys(NAMED_ACTIONS), ["unfreezeUser", "unlockUser", "addToEacConfiguration"]); // the third is tested in eac_add_tests.mjs
    assert.deepEqual(NAMED_ACTIONS.unfreezeUser, { object: "UserLogin", kind: "update", prefix: "0Yw", field: "IsFrozen", from: true, to: false });
    assert.deepEqual(NAMED_ACTIONS.unlockUser, { object: "UserLogin", kind: "update", prefix: "0Yw", field: "IsPasswordLocked", from: true, to: false });
    assert.ok(Object.isFrozen(NAMED_ACTIONS) && Object.isFrozen(NAMED_ACTIONS.unfreezeUser) && Object.isFrozen(NAMED_ACTIONS.unlockUser));
    assert.throws(() => { NAMED_ACTIONS.freezeUser = {}; }, TypeError);
    assert.throws(() => { NAMED_ACTIONS.unfreezeUser.to = true; }, TypeError);
  });

  await test("actions: the name is looked up as an own name only (prototype tricks, case, spaces, other types are nothing)", () => {
    assert.ok(actionSpec("unfreezeUser") && actionSpec("unlockUser"));
    for (const bad of ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "prototype", "UnfreezeUser", "unfreezeuser", " unfreezeUser", "unfreezeUser ", "unfreeze-user", "unfreezeUser\0", "unfreezeUser\n", "freezeUser", "lockUser", "unlockUsers", "", null, undefined, 5, {}, ["unfreezeUser"], { toString: () => "unfreezeUser" }, Symbol("x")]) assert.equal(actionSpec(bad), null, String(typeof bad === "symbol" ? "symbol" : JSON.stringify(bad)));
  });

  await test("UserLogin stays refused everywhere without the action's name (canChangeObject, planUpdate, planCreate)", async () => {
    withSwitch(true);
    const org = orgWith();
    const c = canChangeObject("UserLogin", LOGIN_DESCRIBE());
    assert.equal(c.ok, false);
    assert.match(c.why, /ordinary business records/);
    assert.equal(await code(planUpdate(org.api, { object: "UserLogin", changes: [{ id: LID, values: { IsFrozen: false } }] })), "BLOCKED_OBJECT");
    assert.equal(await code(planUpdate(org.api, { object: "UserLogin", action: null, changes: [{ id: LID, values: { IsFrozen: false } }] })), "BLOCKED_OBJECT");
    assert.equal(await code(planCreate(org.api, { object: "UserLogin", records: [{ UserId: UID, IsFrozen: false }] })), "BLOCKED_OBJECT");
    assert.equal(await code(planUpdate(org.api, { object: "User", changes: [{ id: UID, values: { IsActive: false } }] })), "BLOCKED_OBJECT");
    assert.equal(org.sends().length, 0);
  });

  // ---------- the happy paths ----------
  await test("unfreeze: the preview names who it is (from the record's own UserId), one row, one field, true to false; saving sends the one fixed request", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planUpdate(org.api, unfreeze());
    assert.equal(plan.kind, "update");
    assert.equal(plan.action, "unfreezeUser");
    assert.deepEqual({ ...plan.target }, { userId: UID, name: "Ada Frozen", username: "ada.frozen@example.test", isActive: true });
    assert.equal(plan.rows.length, 1);
    assert.equal(plan.rows[0].name, "Ada Frozen (ada.frozen@example.test), active user");
    assert.deepEqual(plan.rows[0].fields.map((f) => [f.field, f.old, f.new, f.oldText, f.newText]), [["IsFrozen", true, false, "true", "false"]]);
    assert.deepEqual(plan.confirm, { count: 1, needsOrgName: false, orgName: "Acme Test Org" });
    assert.equal(org.sends().length, 0, "a preview sends nothing");
    const r = await savePlan(plan, { count: "1" });
    assert.equal(r.summary.saved, 1);
    assert.equal(r.rows[0].status, "saved");
    const sent = org.sends();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].method, "PATCH");
    assert.equal(sent[0].path, "/services/data/v67.0/composite/sobjects");
    assert.equal(sent[0].headers["Sforce-Auto-Assign"], "FALSE");
    assert.equal(sent[0].headers.redirect, undefined);
    assert.deepEqual(body(sent[0]), { allOrNone: false, records: [{ attributes: { type: "UserLogin" }, id: LID, IsFrozen: false }] });
    assert.equal(org.records.get(LID).IsFrozen, false);
    assert.equal(org.records.get(LID).IsPasswordLocked, false);
    assert.equal(org.records.get(OTHER_LID).IsFrozen, true, "nobody else was touched");
  });

  await test("unlock: IsPasswordLocked true to false, the same way; the frozen state is left alone", async () => {
    withSwitch(true);
    const org = orgWith({ frozen: true, locked: true });
    const plan = await planUpdate(org.api, unlock());
    assert.equal(plan.action, "unlockUser");
    assert.deepEqual(plan.rows[0].fields.map((f) => [f.field, f.old, f.new]), [["IsPasswordLocked", true, false]]);
    await savePlan(plan, { count: "1" });
    assert.deepEqual(body(org.sends()[0]).records, [{ attributes: { type: "UserLogin" }, id: LID, IsPasswordLocked: false }]);
    assert.equal(org.records.get(LID).IsFrozen, true, "unlocking does not unfreeze");
    assert.equal(org.records.get(LID).IsPasswordLocked, false);
  });

  await test("the preview says when the user is not active, and the typed org name is needed outside a sandbox", async () => {
    withSwitch(true);
    const org = orgWith({ active: false, extra: { sandbox: false, orgName: "Acme Corp" } });
    const plan = await planUpdate(org.api, unfreeze());
    assert.equal(plan.rows[0].name, "Ada Frozen (ada.frozen@example.test), inactive user");
    assert.equal(plan.target.isActive, false);
    assert.equal(plan.confirm.needsOrgName, true);
    assert.equal(await code(savePlan(plan, { count: "1" })), "NOT_CONFIRMED");
    assert.equal(await code(savePlan(plan, { count: "1", orgName: "wrong" })), "NOT_CONFIRMED");
    assert.equal(checkConfirmation(plan, { count: "1", orgName: " acme corp " }).ok, true);
    assert.equal(org.sends().length, 0);
    assert.equal((await savePlan(plan, { count: "1", orgName: "Acme Corp" })).summary.saved, 1);
  });

  await test("who the user is comes only from the org: extra properties the caller adds are ignored, and an unreadable user blocks the row", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planUpdate(org.api, { ...unfreeze(), target: { name: "Evil" }, changes: [{ id: LID, values: { IsFrozen: false }, name: "Evil Person", userId: OTHER_UID, target: { userId: OTHER_UID } }] });
    assert.equal(plan.target.name, "Ada Frozen");
    assert.equal(plan.target.userId, UID);
    assert.ok(!plan.rows[0].name.includes("Evil"));
    const noUser = orgWith({ users: false });
    const p2 = await planUpdate(noUser.api, unfreeze());
    assert.equal(p2.rows[0].status, "blocked");
    assert.equal(p2.target, null);
    assert.equal(p2.counts.toSave, 0);
    assert.equal(await code(savePlan(p2, { count: "0" })), "NOT_CONFIRMED");
    assert.equal(noUser.sends().length, 0);
  });

  await test("a user that is not frozen (or not locked) is 'unchanged': nothing to save, nothing sent", async () => {
    withSwitch(true);
    const org = orgWith({ frozen: false, locked: false });
    for (const input of [unfreeze(), unlock()]) {
      const plan = await planUpdate(org.api, input);
      assert.equal(plan.rows[0].status, "unchanged");
      assert.equal(plan.counts.toSave, 0);
      assert.equal(await code(savePlan(plan, { count: "0" })), "NOT_CONFIRMED");
    }
    assert.equal(org.sends().length, 0);
  });

  // ---------- hostile input ----------
  await test("hostile: any value but the boolean false is refused before the org is asked anything (true, text, number, empty, a list)", async () => {
    withSwitch(true);
    const org = orgWith();
    for (const v of [true, "false", "False", 0, 1, null, undefined, "", [false], "true", "unfrozen"]) {
      assert.equal(await code(planUpdate(org.api, { ...unfreeze(), changes: [{ id: LID, values: { IsFrozen: v } }] })), Array.isArray(v) ? "BAD_DATA" : "BAD_ACTION", JSON.stringify(v));
    }
    assert.equal(await code(planUpdate(org.api, { ...unlock(), changes: [{ id: LID, values: { IsPasswordLocked: true } }] })), "BAD_ACTION", "locking");
    assert.equal(await code(planUpdate(org.api, { ...unfreeze(), changes: [{ id: LID, values: { IsFrozen: true } }] })), "BAD_ACTION", "freezing");
    assert.equal(org.log.length, 0, "nothing was asked of the org");
  });

  await test("hostile: a second field, another field, or the other action's field is refused", async () => {
    withSwitch(true);
    const org = orgWith();
    const tries = [
      { IsFrozen: false, IsPasswordLocked: false }, { IsFrozen: false, UserId: OTHER_UID }, { IsFrozen: false, Id: LID }, { IsPasswordLocked: false },
      { UserId: OTHER_UID }, { IsFrozen: false, ISFROZEN: false }, { isfrozen: false }, {}, { "IsFrozen ": false },
    ];
    for (const values of tries) assert.equal(await code(planUpdate(org.api, { ...unfreeze(), changes: [{ id: LID, values }] })), "BAD_ACTION", JSON.stringify(values));
    assert.equal(await code(planUpdate(org.api, { ...unlock(), changes: [{ id: LID, values: { IsFrozen: false } }] })), "BAD_ACTION", "unlock with the freeze field");
    assert.equal(await code(planUpdate(org.api, { ...unlock(), changes: [{ id: LID, values: { IsPasswordLocked: false, IsFrozen: false } }] })), "BAD_ACTION");
    assert.equal(org.sends().length, 0);
  });

  await test("hostile: exactly one record in a run (two, the same twice, none, or the other user's)", async () => {
    withSwitch(true);
    const org = orgWith();
    const one = (id) => ({ id, values: { IsFrozen: false } });
    assert.equal(await code(planUpdate(org.api, { ...unfreeze(), changes: [one(LID), one(OTHER_LID)] })), "BAD_ACTION");
    assert.equal(await code(planUpdate(org.api, { ...unfreeze(), changes: [one(LID), one(LID)] })), "BAD_ACTION");
    assert.equal(await code(planUpdate(org.api, { ...unfreeze(), changes: [] })), "NOTHING");
    assert.equal(await code(planUpdate(org.api, { ...unfreeze(), changes: Array.from({ length: 50 }, () => one(LID)) })), "BAD_ACTION");
    assert.equal(org.sends().length, 0);
  });

  await test("hostile: a create, another object, another kind of action, an unknown name", async () => {
    withSwitch(true);
    const org = orgWith();
    for (const action of ["unfreezeUser", "unlockUser"]) assert.equal(await code(planCreate(org.api, { object: "UserLogin", action, records: [{ UserId: UID, IsFrozen: false }] })), "UNKNOWN_ACTION", `create with ${action}`);
    assert.equal(await code(planCreate(org.api, { object: "Account", action: "unfreezeUser", records: [{ Name: "x" }] })), "UNKNOWN_ACTION");
    for (const object of ["User", "Account", "UserLogin__c", "PermissionSetAssignment", "userlogin", "UserLogin ", "UserLogin; x"]) {
      assert.equal(await code(planUpdate(org.api, { object, action: "unfreezeUser", changes: [{ id: LID, values: { IsFrozen: false } }] })), "UNKNOWN_ACTION", object);
    }
    for (const action of ["__proto__", "constructor", "toString", "hasOwnProperty", "UnfreezeUser", "unfreezeUser ", "unfreeze-user", "", "unfreezeUser\0", "freezeUser", "lockUser"]) {
      assert.equal(await code(planUpdate(org.api, { ...unfreeze(), action })), "UNKNOWN_ACTION", JSON.stringify(action));
    }
    for (const action of [5, {}, [], () => 1, Symbol("a"), true]) assert.equal(await code(planUpdate(org.api, { ...unfreeze(), action })), "BAD_DATA");
    assert.equal(org.sends().length, 0);
    assert.equal(org.log.filter((l) => /UserLogin|User\b/.test(l.search)).length, 0, "no user record was read for a refused name");
  });

  await test("hostile: Ids that do not look like a UserLogin (prefix tricks, other objects, text, injection)", async () => {
    withSwitch(true);
    const org = orgWith();
    const bad = [UID, fakeId("001", 7), fakeId("0yw", 7), fakeId("0YW", 7), fakeId("0Yx", 7), "0Yw", "", "0Yw000000000007AAA'", "0Yw000000000007AAA OR Id != null", "../x", LID + "A", LID.slice(0, 5)];
    for (const id of bad) {
      const c = await code(planUpdate(org.api, unfreeze(id)));
      assert.ok(c === "BAD_ID" || c === "BAD_DATA", `${JSON.stringify(id)} -> ${c}`);
    }
    assert.equal(await code(planUpdate(org.api, { ...unfreeze(), changes: [{ id: null, values: { IsFrozen: false } }] })), "BAD_ID");
    assert.equal(await code(planUpdate(org.api, { ...unfreeze(), changes: [{ values: { IsFrozen: false } }] })), "BAD_ID");
    assert.equal(org.sends().length, 0);
  });

  await test("the 15 character form of the Id is the same record and works; a record that does not exist is blocked", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planUpdate(org.api, unfreeze(LID.slice(0, 15)));
    assert.equal(plan.counts.toSave, 1);
    const gone = await planUpdate(org.api, unfreeze(fakeId("0Yw", 99)));
    assert.equal(gone.rows[0].status, "blocked");
    assert.equal(gone.counts.toSave, 0);
    assert.equal(org.sends().length, 0);
  });

  await test("hostile: a describe that does not fit (not updateable, wrong prefix, field not editable or not a checkbox, unreadable) blocks the whole thing", async () => {
    withSwitch(true);
    const fields = LOGIN_DESCRIBE().fields;
    const variants = {
      "object not updateable": { updateable: false },
      "wrong prefix": { keyPrefix: "0Yx" },
      "not queryable": { queryable: false },
      "another name": { name: "UserLogins" },
      "no fields": { fields: [] },
      "IsFrozen not editable": { fields: fields.map((f) => (f.name === "IsFrozen" ? { ...f, updateable: false } : f)) },
      "IsFrozen is text": { fields: fields.map((f) => (f.name === "IsFrozen" ? { ...f, type: "string" } : f)) },
    };
    for (const [what, over] of Object.entries(variants)) {
      const org = orgWith({ loginOver: over });
      assert.equal(await code(planUpdate(org.api, unfreeze())), "BLOCKED_OBJECT", what);
      assert.equal(org.sends().length, 0);
    }
    const noDescribe = createFakeOrg({ describes: { User: USER_DESCRIBE() } });
    assert.equal(await code(planUpdate(noDescribe.api, unfreeze())), "BLOCKED_OBJECT", "no describe at all");
    // the unlock action needs its own field to be editable
    const org = orgWith({ loginOver: { fields: fields.map((f) => (f.name === "IsPasswordLocked" ? { ...f, updateable: false } : f)) } });
    assert.equal(await code(planUpdate(org.api, unlock())), "BLOCKED_OBJECT");
    assert.ok((await planUpdate(org.api, unfreeze())).counts.toSave === 1, "the other field is still fine");
  });

  await test("canUseAction: yes only with a matching, editable describe; never throws", () => {
    assert.deepEqual(canUseAction("unfreezeUser", LOGIN_DESCRIBE()), { ok: true, why: null });
    assert.deepEqual(canUseAction("unlockUser", LOGIN_DESCRIBE()), { ok: true, why: null });
    assert.match(canUseAction("unfreezeUser", LOGIN_DESCRIBE({ updateable: false })).why, /permissions do not allow/);
    assert.match(canUseAction("unlockUser", demoDescribe(false)).why, /permissions do not allow/);
    for (const bad of [undefined, null, {}, "x", 5, { name: "UserLogin" }, { ...LOGIN_DESCRIBE(), keyPrefix: "001" }, { ...LOGIN_DESCRIBE(), fields: "x" }, { ...LOGIN_DESCRIBE(), fields: [null, 5] }]) {
      const r = canUseAction("unfreezeUser", bad);
      assert.equal(r.ok, false);
      assert.ok(r.why.length > 10);
    }
    for (const action of ["__proto__", "x", null, 5]) assert.equal(canUseAction(action, LOGIN_DESCRIBE()).ok, false);
    const evil = { get name() { throw new Error("no"); } };
    assert.equal(canUseAction("unfreezeUser", evil).ok, false);
    assert.equal(canChangeObject("UserLogin", LOGIN_DESCRIBE()).ok, false, "still not an ordinary object");
  });

  await test("the switch: off means no preview and nothing sent; the switch is read again right before the send", async () => {
    const data = withSwitch(false);
    const org = orgWith();
    assert.equal(await code(planUpdate(org.api, unfreeze())), "SWITCH_OFF");
    data[ALLOW_KEY] = true;
    const plan = await planUpdate(org.api, unfreeze());
    data[ALLOW_KEY] = false;
    const r = await savePlan(plan, { count: "1" });
    assert.equal(r.rows[0].status, "notsent");
    assert.match(r.stopped, /turned off/);
    assert.equal(org.sends().length, 0);
    assert.equal(org.records.get(LID).IsFrozen, true);
  });

  // ---------- the last check before sending ----------
  const goodPlan = () => ({ object: "UserLogin", action: "unfreezeUser", ids: new Set([LID]), fields: new Set(["IsFrozen"]) });
  const goodRec = () => ({ attributes: { type: "UserLogin" }, id: LID, IsFrozen: false });
  await test("verifyRequest: the action's one request passes; every other shape is refused", () => {
    assert.equal(verifyRequest("update", "UserLogin", [goodRec()], goodPlan(), 0), null);
    assert.equal(verifyRequest("update", "UserLogin", [{ attributes: { type: "UserLogin" }, id: LID, IsPasswordLocked: false }], { ...goodPlan(), action: "unlockUser", fields: new Set(["IsPasswordLocked"]) }, 0), null);
    const refused = (records, plan = goodPlan(), kind = "update", object = "UserLogin", before = 0) => assert.ok(typeof verifyRequest(kind, object, records, plan, before) === "string", JSON.stringify([records, plan.action, kind, object, before]));
    refused([{ ...goodRec(), IsFrozen: true }]);
    refused([{ ...goodRec(), IsFrozen: "false" }]);
    refused([{ ...goodRec(), IsFrozen: 0 }]);
    refused([{ ...goodRec(), IsFrozen: null }]);
    refused([{ ...goodRec(), IsPasswordLocked: false }], goodPlan());
    refused([{ ...goodRec(), UserId: UID }]);
    refused([{ attributes: { type: "UserLogin" }, id: LID, IsPasswordLocked: false }], goodPlan());
    refused([{ attributes: { type: "UserLogin" }, id: LID }]);
    refused([goodRec(), goodRec()]);
    refused([goodRec(), { ...goodRec(), id: OTHER_LID }]);
    refused([]);
    refused("x");
    refused(null);
    refused([goodRec()], goodPlan(), "update", "UserLogin", 1);
    refused([goodRec()], goodPlan(), "update", "UserLogin", -1);
    refused([goodRec()], goodPlan(), "update", "UserLogin", NaN);
    refused([goodRec()], goodPlan(), "create");
    refused([{ attributes: { type: "UserLogin" }, IsFrozen: false }], goodPlan(), "create");
    refused([{ ...goodRec(), id: fakeId("001", 1) }]);
    refused([{ ...goodRec(), id: UID }]);
    refused([{ ...goodRec(), id: 5 }]);
    refused([{ ...goodRec(), attributes: { type: "Account" } }]);
    refused([{ ...goodRec(), attributes: { type: "UserLogin", url: "/x" } }]);
    refused([{ ...goodRec(), attributes: undefined }]);
    refused([goodRec()], { ...goodPlan(), fields: new Set(["IsFrozen", "IsPasswordLocked"]) });
    refused([goodRec()], { ...goodPlan(), fields: new Set(["IsPasswordLocked"]) });
    refused([goodRec()], { ...goodPlan(), fields: ["IsFrozen"] });
    refused([goodRec()], { ...goodPlan(), fields: undefined });
    refused([goodRec()], { ...goodPlan(), ids: new Set() });
    refused([goodRec()], { ...goodPlan(), object: "Account" });
    refused([goodRec()], { ...goodPlan(), action: "unlockUser" }); // the other action's field
    for (const action of ["__proto__", "constructor", "toString", "UnfreezeUser", "", "freezeUser", 5, {}, [], false, 0]) refused([goodRec()], { ...goodPlan(), action });
    refused([goodRec()], { ...goodPlan(), action: null });
    refused([goodRec()], { ...goodPlan(), action: undefined });
    const noAction = goodPlan(); delete noAction.action;
    refused([goodRec()], noAction);
    refused([{ attributes: { type: "UserLogin" }, id: LID, IsFrozen: true }], { ...goodPlan(), action: null }); // freezing without a name: refused
    refused([{ attributes: { type: "Account" }, id: fakeId("001", 1), IsFrozen: false }], { object: "Account", action: "unfreezeUser", ids: new Set([fakeId("001", 1)]), fields: new Set(["IsFrozen"]) }, "update", "Account");
    // ordinary plans without an action are unchanged
    assert.equal(verifyRequest("update", "Account", [{ attributes: { type: "Account" }, id: fakeId("001", 1), Phone: "1" }], { object: "Account", ids: new Set([fakeId("001", 1)]), fields: new Set(["Phone"]) }, 0), null);
    assert.equal(verifyRequest("update", "Account", [{ attributes: { type: "Account" }, id: fakeId("001", 1), Phone: "1" }], { object: "Account", action: null, ids: new Set([fakeId("001", 1)]), fields: new Set(["Phone"]) }, 0), null);
  });

  await test("a copy of a plan, a hand-made plan, a changed plan and a used plan are not saved", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planUpdate(org.api, unfreeze());
    assert.equal(await code(savePlan({ ...plan }, { count: "1" })), "NOT_A_PLAN");
    assert.equal(await code(savePlan(structuredClone(plan), { count: "1" })), "NOT_A_PLAN");
    assert.equal(await code(savePlan({ kind: "update", object: "UserLogin", action: "unfreezeUser", rows: plan.rows, confirm: plan.confirm, counts: plan.counts }, { count: "1" })), "NOT_A_PLAN");
    assert.equal(await code(savePlan(Object.create(plan), { count: "1" })), "NOT_A_PLAN");
    assert.throws(() => { plan.rows[0].fields[0].new = true; }, TypeError);
    assert.throws(() => { plan.rows[0].fields[0].field = "IsPasswordLocked"; }, TypeError);
    assert.throws(() => { plan.rows[0].id = OTHER_LID; }, TypeError);
    assert.throws(() => { plan.action = "unlockUser"; }, TypeError);
    assert.throws(() => { plan.object = "User"; }, TypeError);
    assert.throws(() => { plan.target.userId = OTHER_UID; }, TypeError);
    assert.equal(org.sends().length, 0);
    await savePlan(plan, { count: "1" });
    assert.equal(await code(savePlan(plan, { count: "1" })), "PLAN_USED");
    assert.equal(org.sends().length, 1);
  });

  await test("a plan for one user is not turned into a save for the other: the other user's record is never in the request", async () => {
    withSwitch(true);
    const org = orgWith();
    const a = await planUpdate(org.api, unfreeze(LID));
    const b = await planUpdate(org.api, unfreeze(OTHER_LID));
    assert.equal(a.target.userId, UID);
    assert.equal(b.target.userId, OTHER_UID);
    assert.equal(b.rows[0].name, "Ben Other (ben.other@example.test), active user");
    await savePlan(b, { count: "1" });
    assert.deepEqual(body(org.sends()[0]).records.map((r) => r.id), [OTHER_LID]);
    assert.equal(org.records.get(LID).IsFrozen, true);
  });

  // ---------- reading again right before saving ----------
  await test("the state changed since the preview (someone else unfroze): not saved, nothing sent, said so", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planUpdate(org.api, unfreeze());
    org.records.get(LID).IsFrozen = false;
    const r = await savePlan(plan, { count: "1" });
    assert.equal(r.rows[0].status, "changed");
    assert.equal(r.rows[0].reason, CHANGED_TEXT);
    assert.equal(org.sends().length, 0);
  });

  await test("the record changed in another way (its time stamp moved) since the preview: not saved", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planUpdate(org.api, unfreeze());
    org.records.get(LID).SystemModstamp = "2030-01-01T00:00:00.000+0000";
    assert.equal((await savePlan(plan, { count: "1" })).rows[0].status, "changed");
    assert.equal(org.sends().length, 0);
  });

  await test("the UserLogin record now belongs to another user than the preview showed: not saved", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planUpdate(org.api, unfreeze());
    org.records.get(LID).UserId = OTHER_UID;
    const r = await savePlan(plan, { count: "1" });
    assert.equal(r.rows[0].status, "changed");
    assert.equal(org.sends().length, 0);
  });

  await test("another person is signed in, or the org is another, than at the preview: nothing is sent", async () => {
    withSwitch(true);
    const org = orgWith();
    const plan = await planUpdate(org.api, unfreeze());
    org.state.user = fakeId("005", 99);
    const r = await savePlan(plan, { count: "1" });
    assert.equal(r.rows[0].status, "notsent");
    assert.match(r.stopped, /signed-in user or the org/);
    assert.equal(org.sends().length, 0);
    const org2 = orgWith();
    const plan2 = await planUpdate(org2.api, unfreeze());
    org2.state.org = fakeId("00D", 99);
    assert.equal((await savePlan(plan2, { count: "1" })).rows[0].status, "notsent");
    assert.equal(org2.sends().length, 0);
  });

  await test("Salesforce refuses the change: the record stays as it is and the reason is shown in plain words", async () => {
    withSwitch(true);
    const org = orgWith({ extra: { refuse: () => ({ statusCode: "INSUFFICIENT_ACCESS_OR_READONLY", message: "insufficient access rights on object id", fields: [] }) } });
    const r = await savePlan(await planUpdate(org.api, unfreeze()), { count: "1" });
    assert.equal(r.rows[0].status, "failed");
    assert.match(r.rows[0].reason, /do not have permission/);
    assert.equal(org.records.get(LID).IsFrozen, true);
    assert.equal(org.sends().length, 1, "sent once, never again");
  });

  await test("the answer is lost after the send: the record is read again and the true result is said (saved, or unknown), never sent twice", async () => {
    withSwitch(true);
    const org = orgWith({ extra: { script: ["lose"] } });
    const r = await savePlan(await planUpdate(org.api, unfreeze()), { count: "1" });
    assert.equal(r.rows[0].status, "saved");
    assert.match(r.rows[0].reason, /found by reading the record again/);
    assert.equal(org.sends().length, 1);
    const org2 = orgWith({ extra: { script: ["lose-unsaved"] } });
    const r2 = await savePlan(await planUpdate(org2.api, unfreeze()), { count: "1" });
    assert.equal(r2.rows[0].status, "unknown");
    assert.equal(org2.records.get(LID).IsFrozen, true);
    assert.equal(org2.sends().length, 1);
  });

  // ---------- the page part: rules and words ----------
  const demo = demoModel(new Date("2026-12-09T20:00:00Z"));
  const byName = (n) => Object.values(demo.facts).find((f) => f.user.name === n);
  const allow = { allowed: true, access: { state: "read", byAction: { unfreezeUser: { ok: true, why: null }, unlockUser: { ok: true, why: null } } } };

  await test("page: a button only for a state that was read as true, only with the switch on, only when the person may", () => {
    assert.deepEqual(FIXES.map((f) => [f.key, f.action, f.field, f.button]), [["frozen", "unfreezeUser", "IsFrozen", "Unfreeze this user"], ["locked", "unlockUser", "IsPasswordLocked", "Unlock this user"]]);
    for (const f of FIXES) assert.ok(NAMED_ACTIONS[f.action] && NAMED_ACTIONS[f.action].field === f.field, f.action);
    const rows = (name, o = allow) => fixView(byName(name), o).rows.map((r) => `${r.key}:${r.state}`);
    assert.deepEqual(rows("Frank Frozen"), ["frozen:button"]);
    assert.deepEqual(rows("Lena Locked"), ["locked:button"]);
    assert.deepEqual(rows("Bo Both"), ["frozen:button", "locked:button"]);
    assert.deepEqual(rows("Ivy Inactivefrozen"), ["frozen:button"]);
    for (const n of ["Nora Nothing", "Ines Inactive", "Walt Wrong", "Automated Process", "Una Unreadable"]) assert.deepEqual(rows(n), [], n);
    // the switch off: no button, one quiet line (only where something could be done)
    assert.deepEqual(fixView(byName("Frank Frozen"), { allowed: false, access: allow.access }), { quiet: SETTINGS_LINE, rows: [] });
    for (const off of [undefined, null, "true", 1, {}]) assert.deepEqual(fixView(byName("Frank Frozen"), { allowed: off, access: allow.access }).rows, []);
    assert.deepEqual(fixView(byName("Nora Nothing"), { allowed: false, access: null }), { quiet: "", rows: [] }, "nothing frozen: no line about Settings");
    // the person may not
    const may = { allowed: true, access: { state: "read", byAction: { unfreezeUser: { ok: false, why: "Your Salesforce permissions do not allow you to do this." }, unlockUser: { ok: true, why: null } } } };
    const v = fixView(byName("Bo Both"), may);
    assert.deepEqual(v.rows.map((r) => r.state), ["cannot", "button"]);
    assert.match(v.rows[0].why, /You cannot unfreeze this user from here\. Your Salesforce permissions do not allow you to do this\. You can still do it in Setup/);
    assert.equal(fixView(byName("Frank Frozen"), { allowed: true, access: { state: "unreadable" } }).rows[0].state, "cannot");
    assert.equal(fixView(byName("Frank Frozen"), { allowed: true, access: null }).rows[0].state, "checking");
    assert.equal(fixView(byName("Frank Frozen"), { allowed: true, access: { state: "checking" } }).rows[0].state, "checking");
    // a lock state that is not exactly true is not offered
    for (const bad of [{ state: "unreadable" }, { state: "none" }, { state: "read", id: byName("Frank Frozen").userLogin.id, isFrozen: "true", isPasswordLocked: 1 }]) assert.deepEqual(statesToFix({ userLogin: bad }), [], JSON.stringify(bad));
    assert.deepEqual(statesToFix(null), []);
    // a record Id that is not a UserLogin Id: no button
    const wrongId = structuredClone(byName("Frank Frozen"));
    for (const id of [undefined, "", UID, "0Yw", "0yw000000000002AAA"]) { wrongId.userLogin.id = id; assert.equal(fixView(wrongId, allow).rows[0].state, "cannot", String(id)); }
  });

  await test("page: the words after a save say what the change did not do, and never 'saved' when the user still shows the old state", () => {
    const frozen = FIXES[0], locked = FIXES[1];
    const after = (o = {}) => ({ user: { isActive: true }, userLogin: { state: "read", isFrozen: false, isPasswordLocked: false, ...o } });
    const w = afterWords({ fix: frozen, status: "saved", after: after(), name: "Ada" });
    assert.equal(w[0], "Saved. Ada is no longer frozen.");
    assert.ok(w.some((t) => /does not make an inactive user active and does not reset a password/.test(t)));
    assert.ok(w.some((t) => /Other reasons this page found still apply/.test(t)));
    assert.ok(!w.some((t) => /still inactive/.test(t)));
    assert.ok(afterWords({ fix: frozen, status: "saved", after: { ...after(), user: { isActive: false } }, name: "Ivy" }).some((t) => /Ivy is still inactive, so they still cannot sign in/.test(t)));
    const l = afterWords({ fix: locked, status: "saved", after: after(), name: "Lena" });
    assert.equal(l[0], "Saved. Lena is no longer locked out.");
    assert.ok(l.some((t) => /does not change the password. If a wrong password is typed again, the user is locked out again/.test(t)));
    // saved, but reading again failed: still says it was saved
    const lost = afterWords({ fix: frozen, status: "saved", after: null, name: "Ada" });
    assert.match(lost[0], /^The change was saved, but Ada could not be read again, so the answer above is out of date\./);
    // saved but still shown as frozen
    assert.match(afterWords({ fix: frozen, status: "saved", after: after({ isFrozen: true }), name: "Ada" })[0], /still show as frozen\. Check in Setup/);
    // not saved
    const no = afterWords({ fix: frozen, status: "failed", reason: "You do not have permission to change this record.", message: "insufficient access", after: after({ isFrozen: true }), name: "Rex" });
    assert.match(no[0], /^Not saved\. You do not have permission to change this record\. Salesforce says: insufficient access/);
    assert.ok(!no.some((t) => /Unfreezing does not/.test(t)), "no 'what it does not do' after a failure");
    assert.match(afterWords({ fix: frozen, status: "changed", after: after({ isFrozen: true }), name: "Cal" })[0], /^Not saved: the state changed since the preview\./);
    assert.match(afterWords({ fix: frozen, status: "changed", after: after(), name: "Cal" })[0], /^Cal is no longer frozen, but this page did not make the change/);
    assert.match(afterWords({ fix: frozen, status: "unknown", after: after({ isFrozen: true }), name: "Ada" })[0], /We do not know whether this was saved.*still shows as frozen, so it may not have been saved/);
    assert.match(afterWords({ fix: frozen, status: "notsent", stopped: "changes to Salesforce were turned off in Settings", after: after({ isFrozen: true }), name: "Ada" })[0], /^Not saved\..*turned off in Settings/);
    assert.match(afterWords({ fix: frozen, status: "failed", reason: "x", after: null, name: "Ada" })[0], /could not be read again/);
  });

  await test("page: afterWords never claims more than is known, for every status and every state read again", () => {
    const frozen = FIXES[0], locked = FIXES[1];
    for (const fix of [frozen, locked]) {
      const set = fix.key === "frozen" ? "isFrozen" : "isPasswordLocked";
      const states = { "still set": { user: { isActive: true }, userLogin: { state: "read", isFrozen: false, isPasswordLocked: false, [set]: true } },
        "not set": { user: { isActive: true }, userLogin: { state: "read", isFrozen: false, isPasswordLocked: false } }, "not read": null };
      for (const status of ["saved", "failed", "changed", "unknown", "notsent", "skipped"]) {
        for (const [sn, after] of Object.entries(states)) {
          const text = afterWords({ fix, status, reason: status === "failed" ? "Refused." : "", after, name: "Ada" }).join(" ");
          const at = `${fix.key} ${status} ${sn}`;
          // "this page did not make the change" and "Not saved" are only for answers that say so
          assert.equal(/did not make the change/.test(text), status !== "saved" && status !== "unknown" && sn === "not set", at);
          assert.equal(/Not saved/.test(text), !["saved", "unknown"].includes(status) && sn !== "not set", at);
          // "Saved." / "was saved" only when the answer said saved; "probably" is never said
          assert.equal(/^Saved\.|The change was saved|Salesforce said this was saved/.test(text), status === "saved", at);
          assert.ok(!/probably/.test(text), at);
          // an unknown answer never says the page did or did not make the change
          if (status === "unknown") {
            assert.match(text, /answer from Salesforce did not arrive/, at);
            assert.ok(!/was not saved|did not make|Not saved|Saved\./.test(text), at);
            if (sn === "not set") assert.match(text, /cannot say whether it made the change/, at);
          }
          // the new state is only called new when it was read as new
          assert.equal(new RegExp(`Ada ${fix.done}`).test(text), sn === "not set", at);
          assert.equal(/still show/.test(text), sn === "still set" && (status === "saved" || status === "unknown"), at);
        }
      }
    }
    const notSet = { user: { isActive: true }, userLogin: { state: "read", isFrozen: false, isPasswordLocked: false } };
    assert.match(afterWords({ fix: FIXES[0], status: "unknown", after: notSet, name: "Ada" })[0], /^Ada is no longer frozen\. The answer from Salesforce did not arrive, so this page cannot say whether it made the change\./);
  });

  await test("page: facts that are out of date offer nothing, in every combination of facts, switch and access, and say so next to the answer", () => {
    const m = demoModel(new Date("2026-12-09T20:00:00Z"));
    const accesses = [null, { state: "checking" }, { state: "unreadable" }, { state: "read", byAction: { unfreezeUser: { ok: true }, unlockUser: { ok: true } } }, { state: "read", byAction: { unfreezeUser: { ok: false, why: "x" }, unlockUser: { ok: false, why: "x" } } }];
    let n = 0;
    for (const f of Object.values(m.facts)) for (const allowed of [true, false, undefined, "true"]) for (const access of accesses) {
      const old = pageView(f, { allowed, access, outOfDate: true }), fresh = pageView(f, { allowed, access, outOfDate: false });
      assert.deepEqual(old, { quiet: "", rows: [], stale: STALE_LINE }, `${f.user.name} ${allowed} ${access?.state}`);
      assert.equal(fresh.stale, "");
      assert.deepEqual({ quiet: fresh.quiet, rows: fresh.rows }, fixView(f, { allowed, access }), "not out of date: exactly the view of before");
      assert.deepEqual(fixView(f, { allowed, access, outOfDate: true }), { quiet: "", rows: [] });
      n++;
    }
    assert.ok(n > 100);
    // the sentence says what is known and how to read it again, and claims nothing as current
    assert.match(STALE_LINE, /^Out of date: .*may no longer be true\. Press "Find out why" to read it again\.$/);
    assert.ok(!/is (still )?(frozen|locked)/.test(STALE_LINE) && !STALE_LINE.includes("You can"));
    assert.equal(isOutOfDate(null), true);
    assert.equal(isOutOfDate(undefined), true);
    assert.equal(isOutOfDate({ user: {}, userLogin: { state: "read" } }), false);
    assert.equal(isOutOfDate({ user: {}, userLogin: { state: "unreadable" } }), false, "read again, only the login record is unreadable: the facts are new");
  });

  await test("page: whatever the save said, a failed read afterwards ends in 'out of date' and how to read again; no sentence then says the user is frozen or locked", () => {
    for (const fix of FIXES) for (const status of ["saved", "failed", "changed", "unknown", "notsent", "skipped"]) {
      const lines = afterWords({ fix, status, reason: "Refused.", message: "no", after: null, name: "Ada" });
      const text = lines[0]; // the later lines of a saved change only say what unfreezing or unlocking does not do
      assert.match(lines[0], /out of date/, `${fix.key} ${status}`);
      assert.ok(lines[0].includes(READ_AGAIN_HINT) || /press "Find out why" to read it again/.test(lines[0]), `${fix.key} ${status}: ${lines[0]}`);
      assert.ok(!/\b(is|are) (still )?(frozen|locked out)\b|still show/.test(text), `${fix.key} ${status}: ${text}`);
    }
  });

  await test("page: Salesforce's own message ends with a full stop before the next sentence", () => {
    const w = afterWords({ fix: FIXES[0], status: "failed", reason: "You do not have permission to change this record.", message: "insufficient access rights on object id", after: null, name: "Rex" })[0];
    assert.match(w, /Salesforce says: insufficient access rights on object id\. The user could not be read again/);
  });

  await test("page: no sentence says 'no longer ... already'; the preview that finds nothing to do says the user is already in the new state", () => {
    assert.equal(alreadyWords(FIXES[0], "Frank Frozen"), `Frank Frozen is already unfrozen. This page did not change anything. ${READ_AGAIN_HINT}`);
    assert.equal(alreadyWords(FIXES[1], "Lena Locked"), `Lena Locked is already unlocked. This page did not change anything. ${READ_AGAIN_HINT}`);
    const src = read("tools", "login-check", "login-check-change.js") + read("tools", "login-check", "login-check-change-logic.js");
    assert.ok(!/\$\{fix\.done\} already|done\} already/.test(src));
    for (const fix of FIXES) for (const status of ["saved", "failed", "changed", "unknown", "notsent"]) for (const after of [{ user: { isActive: true }, userLogin: { state: "read", isFrozen: false, isPasswordLocked: false } }, null])
      assert.ok(!/no longer [a-z ]+ already|already\./.test(afterWords({ fix, status, after, name: "Ada" }).join(" ").replace(/is already unfrozen|is already unlocked/g, "")), `${fix.key} ${status}`);
  });

  await test("scan: one live region per message (the results are not live as a whole, the notes are not live themselves), and a finished save takes the panel away", () => {
    const html = read("tools", "login-check", "login-check.html");
    assert.ok(!/id="results"[^>]*aria-live/.test(html), "#results is not live");
    for (const id of ["fixStatus", "fixDone", "fixQuiet", "staleNote"]) assert.ok(!new RegExp(`id="${id}"[^>]*(role="status"|aria-live)`).test(html), id);
    for (const id of ["announceAnswer", "announceFix"]) assert.match(html, new RegExp(`<p id="${id}" class="sr-only" role="status"></p>`), id);
    assert.ok(!/id="announce\w+"[^>]*hidden/.test(html), "a live region is never hidden");
    const resultsAt = html.indexOf('id="results"');
    assert.ok(html.indexOf("announceAnswer") < resultsAt && html.indexOf("announceFix") < resultsAt, "the live regions are outside the results");
    const page = read("tools", "login-check", "login-check-change.js");
    const fin = page.slice(page.indexOf("async function finished"), page.indexOf("async function init"));
    assert.match(fin, /destroyPanel\(\)/);
    assert.match(fin, /outOfDate = isOutOfDate\(after\)/);
    assert.match(page, /const view = pageView\(facts, \{ allowed, access, outOfDate \}\)/, "every drawing of the buttons goes through the out-of-date state");
    assert.ok(!/b\.hidden = true/.test(page), "the buttons are not just hidden");
  });

  await test("page: the switch turned off or on during a preview puts the focus on what replaces it (also from the line 'Preparing the preview')", () => {
    const none = { host: false, rows: false, quiet: false, status: false };
    // the focus is on the line "Preparing the preview" (the case that left the page body with the focus)
    assert.equal(refocusAfterSwitch({ midPreview: true, lost: false, holders: { ...none, status: true } }), true);
    for (const where of ["host", "rows", "quiet", "status"]) assert.equal(refocusAfterSwitch({ midPreview: true, lost: false, holders: { ...none, [where]: true } }), true, where);
    assert.equal(refocusAfterSwitch({ midPreview: true, lost: true, holders: none }), true, "the focus is on nothing: it goes to the replacement");
    // the person put the focus elsewhere (the search box, another control): it stays there
    assert.equal(refocusAfterSwitch({ midPreview: true, lost: false, holders: none }), false);
    // no preview is being made: the redraw looks after the focus by itself
    assert.equal(refocusAfterSwitch({ midPreview: false, lost: true, holders: { ...none, status: true } }), false);
    assert.equal(refocusAfterSwitch({}), false);
    const page = read("tools", "login-check", "login-check-change.js");
    const watch = page.slice(page.indexOf("watcher = watchAllowChanges"), page.indexOf("return watcher;"));
    assert.match(watch, /refocusAfterSwitch\(\{ midPreview, lost: lost\(\), holders: \{[^}]*status: status\.contains\(a\)/, "the watcher asks the rule, with the status line among the places");
    assert.ok(watch.indexOf("const was = allowed") > watch.indexOf("await readAllowChanges()"), "the old value is taken after the read, so two quick events do not both act");
    // a preview that ends late clears the line only when it is the newest one
    assert.match(page, /if \(mineNo === previewNo && statusText === PREVIEW_TEXT\) say\(""\)/);
    // the line that says why there is no button is a place the focus can go to
    assert.match(page, /el\("p", \{ class: "hint fixwhy", tabindex: "-1", text: r\.why \}\)/);
  });

  await test("page: the sentence over the Unfreeze button, with or without when the login record was last changed", () => {
    assert.match(FROZEN_ON_PURPOSE, /frozen on purpose.*someone is leaving.*misused.*ask first/);
    assert.equal(frozenNote(null, "UTC"), FROZEN_ON_PURPOSE);
    for (const bad of [undefined, {}, { at: "" }, { at: "not a date" }, { at: 5 }]) assert.equal(lastChangedLine(bad, "UTC"), "", String(bad && bad.at));
    const l = lastChangedLine({ at: "2026-12-01T10:00:00.000+0000", by: "Pat Example" }, "UTC");
    assert.match(l, /last changed on Dec 1, 2026, 10:00 AM UTC by Pat Example\./);
    assert.ok(!/frozen by/.test(l), "it does not say who froze the user");
    assert.ok(!/ by \./.test(lastChangedLine({ at: "2026-12-01T10:00:00.000Z", by: "" }, "UTC")) && /last changed on/.test(lastChangedLine({ at: "2026-12-01T10:00:00.000Z" }, "UTC")));
    assert.ok(frozenNote({ at: "2026-12-01T10:00:00.000Z", by: "Pat" }, "UTC").startsWith(FROZEN_ON_PURPOSE));
    const page = read("tools", "login-check", "login-check-change.js");
    assert.match(page, /r\.key === "frozen" \? el\("p", \{ class: "hint fixwhy", "data-note": "frozen", text: frozenNote/, "only over the Unfreeze button");
    assert.match(page, /readLastChanged\(facts\.userLogin\.id\)\.catch\(\(\) => null\)/, "an unreadable field leaves that part out");
  });

  await test("demo org: Lou Lost - the answer is lost, the user is unfrozen afterwards, the page says it cannot tell", async () => {
    withSwitch(true);
    const m = demoModel(new Date("2026-12-09T20:00:00Z")), d = createDemoOrg(m.facts), f = Object.values(m.facts).find((x) => x.user.name === "Lou Lost");
    d.viewing(f.user.id);
    const plan = await planUpdate(d.api, { object: "UserLogin", action: "unfreezeUser", changes: [{ id: f.userLogin.id, values: { IsFrozen: false } }] });
    const result = await savePlan(plan, { count: "1", orgName: "Demo org (made up)" });
    assert.equal(result.rows[0].status, "unknown");
    const again = d.reread(f.user.id);
    assert.equal(again.userLogin.isFrozen, false);
    const text = afterWords({ fix: FIXES[0], status: "unknown", reason: result.rows[0].reason, after: again, name: "Lou Lost" }).join(" ");
    assert.match(text, /no longer frozen\. The answer from Salesforce did not arrive, so this page cannot say whether it made the change/);
    assert.ok(!/did not make the change/.test(text));
    // the sentence over the button reads a login record's last change without counting as a read of its state
    const q = await d.api.query(`SELECT LastModifiedDate, LastModifiedBy.Name FROM UserLogin WHERE Id = '${f.userLogin.id}'`);
    assert.equal(typeof q.records[0].LastModifiedDate, "string");
    assert.equal(q.records[0].LastModifiedBy.Name, "Pat Example (made up)");
  });

  await test("page: sameUser compares the first 15 characters of the Ids and nothing else", () => {
    assert.equal(sameUser({ userId: UID }, UID), true);
    assert.equal(sameUser({ userId: UID.slice(0, 15) }, UID), true);
    assert.equal(sameUser({ userId: UID }, OTHER_UID), false);
    for (const t of [null, undefined, {}, { userId: 5 }, "x"]) assert.equal(sameUser(t, UID), false);
    assert.equal(sameUser({ userId: UID }, undefined), false);
  });

  await test("page: the footer says the truth in both states", () => {
    assert.equal(FOOTER_READ_ONLY, "Read-only unless you turn on changes in Settings.");
    assert.match(FOOTER_CHANGES, /only after a preview and your confirmation/);
    assert.match(FOOTER_CHANGES, /never changes anything else about the user/);
    assert.match(read("tools", "login-check", "login-check.html"), /id="footer">Read-only unless you turn on changes in Settings\.</);
  });

  // ---------- the made-up org of the demo, running the real code ----------
  await test("demo org: every case of the demo goes through the real preview and save", async () => {
    withSwitch(true);
    const run = async (name, action = "unfreezeUser", field = "IsFrozen") => {
      const m = demoModel(new Date("2026-12-09T20:00:00Z")), d = createDemoOrg(m.facts), f = Object.values(m.facts).find((x) => x.user.name === name);
      d.viewing(f.user.id);
      const can = canUseAction(action, await d.api.get(`/services/data/v${d.api.apiVersion}/sobjects/UserLogin/describe/`));
      if (!can.ok) return { d, f, can };
      const plan = await planUpdate(d.api, { object: "UserLogin", action, changes: [{ id: f.userLogin.id, values: { [field]: false } }] });
      return { d, f, can, plan, result: await savePlan(plan, { count: "1", orgName: "Demo org (made up)" }) };
    };
    let x = await run("Frank Frozen");
    assert.equal(x.plan.rows[0].name, "Frank Frozen (frank.frozen@example.com), active user");
    assert.equal(x.plan.confirm.needsOrgName, true, "the demo org is not a sandbox: it asks for the typed name");
    assert.equal(x.result.rows[0].status, "saved");
    assert.equal(x.d.reread(x.f.user.id).userLogin.isFrozen, false);
    x = await run("Lena Locked", "unlockUser", "IsPasswordLocked");
    assert.equal(x.result.rows[0].status, "saved");
    assert.equal(x.d.reread(x.f.user.id).userLogin.isPasswordLocked, false);
    x = await run("Bo Both");
    assert.equal(x.result.rows[0].status, "saved");
    const bo = x.d.reread(x.f.user.id).userLogin;
    assert.deepEqual([bo.isFrozen, bo.isPasswordLocked], [false, true], "unfreezing leaves the lock");
    x = await run("Ivy Inactivefrozen");
    assert.match(x.plan.rows[0].name, /inactive user$/);
    assert.equal(x.result.rows[0].status, "saved");
    assert.equal(x.d.reread(x.f.user.id).user.isActive, false, "still inactive");
    x = await run("Rex Refused");
    assert.equal(x.result.rows[0].status, "failed");
    assert.equal(x.d.reread(x.f.user.id).userLogin.isFrozen, true);
    x = await run("Cal Changed");
    assert.equal(x.result.rows[0].status, "changed");
    assert.equal(x.d.reread(x.f.user.id).userLogin.isFrozen, false, "someone else did it");
    x = await run("Nina Notallowed");
    assert.equal(x.can.ok, false);
    assert.equal(x.plan, undefined, "no preview is made for an admin who may not");
    assert.equal(x.d.reread(x.f.user.id).userLogin.isFrozen, true);
  });

  await test("demo org: it answers writes only at the composite address and reads without a body", async () => {
    const d = createDemoOrg(demoModel(new Date()).facts);
    assert.equal((await d.api.fetch("https://demo.my.salesforce.com/services/data/v67.0/sobjects/Account/describe/")).status, 404);
    assert.equal((await d.api.fetch("https://demo.my.salesforce.com/services/data/v67.0/sobjects/UserLogin", { body: "{}" })).status, 405);
  });

  // ---------- the page's files ----------
  await test("scan: the page part is plain (no innerHTML, no storage, no address, copyright first), and the only org-write functions it uses are planUpdate, canUseAction and WriteError", () => {
    for (const rel of ["tools/login-check/login-check-change.js", "tools/login-check/login-check-change-logic.js", "tools/login-check/login-check-demo-org.js"]) {
      const text = read(...rel.split("/"));
      assert.match(text.slice(0, 120), /Copyright \(c\) 2026 Sean R Fulton/);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "new Function", "localStorage", "sessionStorage", "document.cookie", "chrome.storage", "XMLHttpRequest", "sendBeacon", "savePlan", "planCreate"]) assert.ok(!text.includes(bad), `${rel} uses ${bad}`);
    }
    const page = read("tools", "login-check", "login-check-change.js");
    assert.match(page, /import \{ planUpdate, canUseAction, WriteError \} from "\.\.\/\.\.\/shared\/org-write\.js";/);
    assert.match(page, /import \{ mountChangePanel \} from "\.\.\/\.\.\/shared\/change-panel\.js";/);
    assert.ok(!/\bfetch\(|\bmethod\b/.test(page.replace(/\/\/.*$/gm, "")), "the page part sends nothing itself");
    // the two action names it uses are the ones in the list
    for (const f of FIXES) assert.ok(page.includes("fix.action") && NAMED_ACTIONS[f.action]);
    assert.match(read("tools", "login-check", "login-check.html"), /shared\/change-panel\.css/);
    assert.ok(!/\binnerHTML\b/.test(read("tools", "login-check", "login-check.js")));
  });
}

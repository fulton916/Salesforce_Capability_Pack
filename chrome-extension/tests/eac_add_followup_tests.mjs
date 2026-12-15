// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for what an independent test found on "Add these people from here" (issue 138): people who were sent but are not shown in the
// configuration are not offered again by accident, a typed configuration Id is not taken on trust, the results of each part list only that part's
// people (and the download has all parts, each person once), and an expired login is said as what it was. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { ALLOW_KEY, useDevStorage } from "../shared/menu-settings.js";
import { planCreate, savePlan } from "../shared/org-write.js";
import { fakeId } from "../dev/fake-org.js";
import { createEacOrg } from "../tools/eac/eac-demo-org.js";
import { planChange, validConfigId, configIdFault, id18, CONFIG_ID_BAD, CONFIG_ID_SUFFIX } from "../tools/eac/eac-changes.js";
import {
  ADD_ACTION, groupedId, targetNote, holdBack, judgeAdd, summaryAdd, addResultsCsv, collectParts, needsLook, RESULT_WORDS, RESULT_ORDER, HELD_TEXT, AGAIN_TEXT, COMPARED_TEXT, partLine,
} from "../tools/eac/eac-add-logic.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
function withSwitch(on = true) {
  const data = { [ALLOW_KEY]: on };
  useDevStorage({ async get(k) { const keys = Array.isArray(k) ? k : [k]; return Object.fromEntries(keys.filter((x) => x in data).map((x) => [x, data[x]])); }, async set(o) { Object.assign(data, o); } });
}
const U = (n) => fakeId("005", n), CONF = fakeId("063", 1);
const person = (n) => ({ Id: U(n), Name: `Person ${n}`, Username: `person${n}@example.test`, IsActive: true, ProfileId: fakeId("00e", 900 + n) });
const add = (list) => ({ object: "UserEmailCalendarSync", action: ADD_ACTION, records: list });
const entry = (n) => ({ userId: U(n), name: `Person ${n}`, isActive: true, configId: null });

export async function run(test) {
  console.log("Einstein Activity Capture: add people, follow-up");

  // ---------- 2. nobody twice by accident ----------
  await test("held: people who were sent are taken out of the new Add list, and said so; others are not held", () => {
    const plan = planChange({ action: "add", targetId: CONF, entries: [1, 2, 3].map(entry), rows: [], configs: [] });
    assert.equal(plan.items.length, 3);
    const held = new Set([`${CONF.slice(0, 15)}|${U(2).slice(0, 15)}`]);
    holdBack(plan, (conf, user) => held.has(`${conf.slice(0, 15)}|${user.slice(0, 15)}`), { again: false });
    assert.deepEqual(plan.items.map((i) => i.userId), [U(1), U(3)]);
    assert.deepEqual(plan.held.map((h) => h.userId), [U(2)]);
    assert.equal(plan.heldBack, true);
  });

  await test("held: with the tick (after Read again) they are offered again; without it, never", () => {
    const make = () => planChange({ action: "add", targetId: CONF, entries: [1, 2].map(entry), rows: [], configs: [] });
    const isHeld = (conf, user) => user === U(2);
    const a = make(); holdBack(a, isHeld, { again: true });
    assert.equal(a.items.length, 2);
    assert.equal(a.held.length, 1, "still said, so the tick can be undone");
    assert.equal(a.heldBack, false);
    const b = make(); holdBack(b, isHeld, { again: false });
    assert.equal(b.items.length, 1);
    const c = make(); holdBack(c, () => false, { again: false });
    assert.deepEqual([c.items.length, c.held.length], [2, 0]);
  });

  await test("held: a plan with an error is left alone", () => {
    const bad = planChange({ action: "add", targetId: "x", entries: [entry(1)], rows: [] });
    assert.doesNotThrow(() => holdBack(bad, () => true, { again: false }));
    assert.deepEqual(bad.items, []);
  });

  await test("held: the words say why, what to do and that they may be added twice", () => {
    assert.match(HELD_TEXT(2, false), /2 people/);
    assert.match(HELD_TEXT(1, false), /1 person was/);
    assert.match(HELD_TEXT(2, false), /Read again/);
    assert.match(HELD_TEXT(2, true), /tick/i);
    assert.match(HELD_TEXT(2, true), /read again since/);
    assert.doesNotMatch(HELD_TEXT(2, true), /pulled/);
    assert.equal(AGAIN_TEXT, "Yes, add these people again: they may be added twice");
  });

  // ---------- 3. a typed Id ----------
  await test("typed id: the 18 character form must fit its first 15 characters; the 15 character form needs nothing", () => {
    const base = "063A1b2C3d4E5f6";
    const good = id18(base);
    assert.equal(good.length, 18);
    assert.equal(configIdFault(base), "");
    assert.equal(configIdFault(good), "");
    assert.equal(configIdFault(` ${good} `), "");
    const wrong = good.slice(0, 17) + (good[17] === "A" ? "B" : "A");
    assert.equal(configIdFault(wrong), CONFIG_ID_SUFFIX);
    assert.match(CONFIG_ID_SUFFIX, /last three characters of that Id do not fit the first fifteen/);
    assert.equal(configIdFault("063short"), CONFIG_ID_BAD);
    assert.equal(configIdFault("001A1b2C3d4E5f6"), CONFIG_ID_BAD);
    assert.equal(validConfigId(wrong), wrong, "validConfigId is the shape only (the ends of Ids the org gave are not checked); configIdFault is for what was typed");
    assert.equal(validConfigId(good), good);
    assert.equal(configIdFault(base.toLowerCase() + good.slice(15)), CONFIG_ID_SUFFIX, "a spreadsheet that changed the case is found");
  });

  await test("typed id: a typed 18 character Id with a wrong end is refused with the reason; one the org gave is not checked again", () => {
    const wrong = id18("063A1b2C3d4E5f6").slice(0, 17) + "9";
    const p = planChange({ action: "add", targetId: wrong, typedTarget: true, entries: [entry(1)], rows: [] });
    assert.equal(p.error, CONFIG_ID_SUFFIX);
    const chosen = planChange({ action: "add", targetId: wrong, entries: [entry(1)], rows: [], configs: [{ id: wrong, name: "Known", count: 2 }] });
    assert.equal(chosen.error, "", "an Id the org gave is taken as it is (also the demo's made-up Ids)");
  });

  await test("typed id: the plan says whether anybody is in a configuration with this Id now", () => {
    const rows = [{ userId: U(5), name: "P5", assigned: true, configId: CONF, configuration: "Sales", direct: true, profiles: [] }];
    const known = planChange({ action: "add", targetId: CONF, typedTarget: true, entries: [entry(1)], rows });
    assert.deepEqual([known.targetKnown, known.targetUsers, known.targetName], [true, 1, "Sales"]);
    const other = fakeId("063", 77);
    const unknown = planChange({ action: "add", targetId: other, typedTarget: true, entries: [entry(1)], rows });
    assert.deepEqual([unknown.targetKnown, unknown.targetUsers, unknown.typedTarget], [false, 0, true]);
  });

  await test("typed id: groups of five to compare by eye, and the tick is asked for only when nobody is in it", () => {
    assert.equal(groupedId("063A1b2C3d4E5f6AAA"), "063A1 b2C3d 4E5f6 AAA");
    assert.equal(groupedId("063A1b2C3d4E5f6"), "063A1 b2C3d 4E5f6");
    const mk = (over) => ({ action: "add", typedTarget: true, targetId: "063A1b2C3d4E5f6AAA", targetName: "Unnamed configuration", targetKnown: false, targetUsers: 0, ...over });
    const none = targetNote(mk({}));
    assert.equal(none.needsTick, true);
    assert.match(none.text, /Nobody is in a configuration with this Id now/);
    assert.match(none.text, /cannot check that the configuration exists/);
    assert.match(none.text, /Setup/);
    assert.ok(none.text.includes("063A1 b2C3d 4E5f6 AAA"));
    assert.equal(none.tick, COMPARED_TEXT);
    const some = targetNote(mk({ targetKnown: true, targetUsers: 3, targetName: "Sales" }));
    assert.equal(some.needsTick, false);
    assert.match(some.text, /3 users are in a configuration with this Id now: Sales/);
    assert.match(targetNote(mk({ targetKnown: true, targetUsers: 1, targetName: "Sales" })).text, /1 user is in/);
    const profileOnly = targetNote(mk({ targetKnown: true, targetUsers: 0, targetName: "Sales" }));
    assert.equal(profileOnly.needsTick, false);
    assert.match(profileOnly.text, /Sales/);
    assert.deepEqual(targetNote(mk({ typedTarget: false })), { text: "", needsTick: false, tick: "" }, "a configuration chosen from the list needs nothing here");
  });

  // ---------- 5. parts ----------
  const result = (n, status = "saved") => ({ index: n, userId: U(n), name: `Person ${n}`, status, reason: "", message: "", errors: [], salesforceFields: [] });
  await test("parts: the number of the part is on each row", () => {
    const rows = judgeAdd({ result: { rows: [result(1), result(2)] }, configId: CONF, after: [{ AssignedId: U(1), ConfigurationId: CONF }], skipped: [], part: 2 });
    assert.deepEqual(rows.map((r) => [r.userId, r.part]), [[U(1), 2], [U(2), 2]]);
  });

  await test("parts: the download of all parts holds each person once, with the part number; a Part column only when there were parts", () => {
    const part1 = judgeAdd({ result: { rows: [result(1), result(2)] }, configId: CONF, after: [{ AssignedId: U(1), ConfigurationId: CONF }], skipped: [{ name: "Skipped Sam", code: "inactive", userId: U(9) }], part: 1 });
    const part2 = judgeAdd({ result: { rows: [result(3)] }, configId: CONF, after: [{ AssignedId: U(3), ConfigurationId: CONF }], skipped: [], part: 2 });
    const all = collectParts(collectParts([], part1), part2);
    assert.deepEqual(all.map((r) => [r.userId || r.name, r.part]), [[U(1), 1], [U(2), 1], [U(9), 1], [U(3), 2]]);
    assert.equal(collectParts(all, part2).length, all.length, "the same person twice is one line");
    const lines = addResultsCsv(all).trim().split(/\r?\n/);
    assert.match(lines[0], /^﻿?Part,Person,User Id,Result/);
    assert.equal(lines.length, 5);
    const one = addResultsCsv(judgeAdd({ result: { rows: [result(1)] }, configId: CONF, after: [], skipped: [] })).split(/\r?\n/)[0];
    assert.match(one, /^﻿?Person,User Id,Result/, "no parts, no Part column (the file is as before)");
  });

  await test("parts: the page's skipped people are listed once (with the first part), never again in the next", () => {
    assert.match(read("tools/eac/eac-add.js"), /skipped: first \? c\.plan\.skipped : \[\]/);
  });

  // ---------- 6. an expired login ----------
  await test("expired: a 401 during the save is its own result (not 'Refused by Salesforce'), and nothing was added", async () => {
    withSwitch(true);
    const org = createEacOrg({ sandbox: true, users: [person(1), person(2)], assignments: [], script: [{ http: 401, body: [{ message: "Session expired or invalid", errorCode: "INVALID_SESSION_ID" }] }] });
    const plan = await planCreate(org.api, add([{ AssignedId: U(1), ConfigurationId: CONF }, { AssignedId: U(2), ConfigurationId: CONF }]));
    const res = await savePlan(plan, { count: "2", orgName: "" });
    assert.deepEqual(res.rows.map((r) => r.status), ["failed", "failed"]);
    assert.ok(res.rows.every((r) => r.expired === true));
    const rows = judgeAdd({ result: res, configId: CONF, after: [] });
    assert.deepEqual(rows.map((r) => r.kind), ["expired", "expired"]);
    assert.match(rows[0].result, /login had ended/);
    assert.match(rows[0].words, /Nothing was added/);
    assert.equal(rows[0].says, "", "no 'Salesforce says' for something Salesforce did not say");
    assert.ok(RESULT_ORDER.includes("expired") && RESULT_WORDS.expired);
    assert.equal(needsLook(rows).length, 2);
    assert.match(summaryAdd(rows, { stopped: res.stopped }), /2 not added because your login had ended/);
    assert.equal(org.assignments.length, 0);
  });

  await test("expired: a refusal that is not a 401 is still a refusal", async () => {
    withSwitch(true);
    const org = createEacOrg({ sandbox: true, users: [person(1)], assignments: [], script: [{ http: 400, body: [{ message: "Bad", errorCode: "ERROR" }] }] });
    const plan = await planCreate(org.api, add([{ AssignedId: U(1), ConfigurationId: CONF }]));
    const res = await savePlan(plan, { count: "1", orgName: "" });
    assert.ok(res.rows.every((r) => r.expired !== true));
    assert.equal(judgeAdd({ result: res, configId: CONF, after: [] })[0].kind, "refused");
  });

  // ---------- 4. the live region ----------
  await test("scan: a preview that is dropped clears what the live region still says (every route of the late answer)", () => {
    const src = read("tools/eac/eac-add.js");
    assert.ok((src.match(/clearPreparing\(\)/g) || []).length >= 3, "defined once, used in drop and in the late answer");
  });

  await test("partLine still says the part of a series", () => {
    assert.equal(partLine({ done: 1, left: 200 }).part, 2);
  });
}

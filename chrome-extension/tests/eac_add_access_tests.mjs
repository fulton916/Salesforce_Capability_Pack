// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests (issue 138, test findings): people without Einstein Activity Capture access are left out of the Add list unless the person ticks the box,
// and are marked where they were brought in; the result box does not outlive the moment it was true; progress is cleared; focus never falls to the body;
// small wording points. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { fakeId } from "../dev/fake-org.js";
import { readEacRaw } from "../shared/eac-read.js";
import { eacSummaryLine } from "../shared/eac-logic.js";
import { planChange, skipGroups, skipHelp, skipTitle, outputFor } from "../tools/eac/eac-changes.js";
import {
  applyAccess, holdBack, judgeAdd, summaryAdd, addResultsCsv, collectParts, needsLook, accessLine, anywayLabel, shownConfigName, addRecords,
  NO_ACCESS_REASON, NO_ACCESS_KNOWN_TEXT, NO_ACCESS_MARK, withNoAccessMark, ACCESS_UNKNOWN_TEXT, RESULT_WORDS, RESULT_ORDER,
} from "../tools/eac/eac-add-logic.js";
import { createDemoEacOrg, demoRawFrom, DEMO_NO_ACCESS_USERS, DEMO_HINTS } from "../tools/eac/eac-demo-org.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const U = (n) => fakeId("005", n), CONF = fakeId("063", 1);
const entry = (n) => ({ userId: U(n), name: `Person ${n}`, isActive: true, configId: null });
const make = (ns) => planChange({ action: "add", targetId: CONF, entries: ns.map(entry), rows: [], configs: [] });
const ids = (...ns) => new Set(ns.map((n) => U(n).slice(0, 15)));
const ok = (n) => ({ userId: U(n), name: `Person ${n}`, status: "saved" });

export async function run(test) {
  await test("preview: the no-access note follows the name as a new sentence, with no lost escape", () => {
    const line = withNoAccessMark("Nora Noaccess");
    assert.equal(line, `Nora Noaccess. ${NO_ACCESS_MARK}`);
    assert.doesNotMatch(line, /2013/);
    assert.equal(withNoAccessMark("Nora Noaccess (now in X). "), `Nora Noaccess (now in X). ${NO_ACCESS_MARK}`);
    assert.doesNotMatch(read("tools/eac/eac.js"), / 2013 /);
  });

  console.log("Einstein Activity Capture: add people, access and the results");

  // ---------- 1. people without access ----------
  await test("access: people without access are left out by default, with the reason and the number; the others stay in order", () => {
    const p = applyAccess(make([1, 2, 3, 4]), ids(1, 3));
    assert.deepEqual(p.items.map((i) => i.userId), [U(1), U(3)]);
    assert.deepEqual(p.noAccess.map((i) => i.userId), [U(2), U(4)]);
    assert.equal(p.noAccessIn, false);
    assert.equal(p.accessUnknown, false);
    const g = skipGroups(p).find((x) => x.code === "noAccess");
    assert.equal(g.entries.length, 2);
    assert.match(skipHelp("add", "noAccess"), /No Einstein Activity Capture access: give them the permission first, then add them\./);
    assert.match(skipTitle("noAccess"), /no Einstein Activity Capture access/i);
    assert.equal(NO_ACCESS_REASON, "No Einstein Activity Capture access: give them the permission first, then add them.");
  });

  await test("access: left out means out of everything built from the plan (count, copied text, download)", () => {
    const p = applyAccess(make([1, 2]), ids(1));
    p.previewed = true;
    const out = outputFor(p);
    const rows = out.steps.flatMap((s) => s.loads).flatMap((l) => l.rows);
    assert.deepEqual(rows.map((r) => r[0]), [U(1)]);
    assert.equal(out.steps.flatMap((s) => s.loads).every((l) => !l.text.includes(U(2)) && !l.csv.includes(U(2))), true);
    assert.deepEqual(addRecords(p.items, CONF).map((r) => r.AssignedId), [U(1)]);
  });

  await test("access: the Ids are compared by their first 15 characters", () => {
    const eighteen = U(1) + "ZZZ";
    const p = make([1, 2]);
    p.items[0].userId = U(1); // 18 characters here, 15 in the access list
    const fifteen = new Set([U(1).slice(0, 15), U(2).slice(0, 15)]);
    assert.equal(applyAccess(p, fifteen).noAccess.length, 0);
    const q = make([1]); q.items[0].userId = eighteen;
    assert.equal(applyAccess(q, new Set([U(1).slice(0, 15)])).noAccess.length, 0, "an 18 character Id with a different end still matches by its first 15");
  });

  await test("access: the old reasons come first; people already skipped for them are not told about access", () => {
    const rows = [{ userId: U(1), name: "Person 1", assigned: true, configId: fakeId("063", 9), configuration: "Other", direct: true, profiles: [] }];
    const entries = [1, 2, 3].map(entry); entries[2].isActive = false;
    const p = planChange({ action: "add", targetId: CONF, entries, rows, configs: [] });
    applyAccess(p, new Set());
    assert.deepEqual(p.skipped.map((s) => s.code), ["useMove", "inactive", "noAccess"]);
    assert.deepEqual(p.noAccess.map((i) => i.userId), [U(2)]);
  });

  await test("access: with the tick they stay in the list, each marked; without access they are counted apart", () => {
    const p = applyAccess(make([1, 2, 3]), ids(1), { anyway: true });
    assert.equal(p.items.length, 3);
    assert.deepEqual(p.items.map((i) => !!i.noAccess), [false, true, true]);
    assert.equal(p.noAccessIn, true);
    assert.equal(p.skipped.length, 0, "nobody is listed as left out");
    assert.match(accessLine(p), /2 people without access found are on this list because you ticked the box/);
    assert.match(accessLine(p), /capture may not start until they have it/);
    assert.match(NO_ACCESS_MARK, /capture may not start until they have it/);
    assert.equal(anywayLabel(2), "Add these 2 people anyway");
    assert.equal(anywayLabel(1), "Add this person anyway");
    assert.match(NO_ACCESS_KNOWN_TEXT, /What we know:.*What we do not know:.*Nobody has seen that/);
  });

  await test("access: when the list of people with access could not be read, nobody is left out and the page says so", () => {
    for (const unknown of [null, undefined]) {
      const p = applyAccess(make([1, 2]), unknown);
      assert.equal(p.items.length, 2);
      assert.equal(p.accessUnknown, true);
      assert.equal(p.noAccess.length, 0);
      assert.equal(accessLine(p), ACCESS_UNKNOWN_TEXT);
    }
    assert.match(ACCESS_UNKNOWN_TEXT, /could not be checked/);
    assert.match(ACCESS_UNKNOWN_TEXT, /Setup/);
    assert.equal(accessLine(applyAccess(make([1]), ids(1))), "", "everyone has access: nothing to say");
  });

  await test("access: a plan with an error, or another action, is left alone", () => {
    const bad = planChange({ action: "add", targetId: "x", entries: [entry(1)], rows: [] });
    assert.doesNotThrow(() => applyAccess(bad, ids(2)));
    assert.deepEqual(bad.items, []);
    const move = { action: "move", items: [{ userId: U(1) }], skipped: [] };
    applyAccess(move, ids(2));
    assert.equal(move.items.length, 1);
  });

  await test("access: held-back people are handled first, then access; a held person is not also told about access", () => {
    const p = make([1, 2, 3]);
    holdBack(p, (c, u) => u === U(2), { again: false });
    applyAccess(p, ids(1));
    assert.deepEqual(p.held.map((h) => h.userId), [U(2)]);
    assert.deepEqual(p.noAccess.map((i) => i.userId), [U(3)]);
    assert.deepEqual(p.items.map((i) => i.userId), [U(1)]);
  });

  await test("results: a person brought in without access who is in the configuration is counted apart from people added with access", () => {
    const result = { rows: [ok(1), ok(2)] };
    const after = [{ AssignedId: U(1), ConfigurationId: CONF }, { AssignedId: U(2), ConfigurationId: CONF }];
    const rows = judgeAdd({ result, configId: CONF, after, noAccessIds: new Set([U(2).slice(0, 15)]) });
    assert.deepEqual(rows.map((r) => r.kind), ["added", "addedNoAccess"]);
    assert.equal(rows[1].noAccess, true);
    assert.match(rows[1].words, /did not find Einstein Activity Capture access/);
    const s = summaryAdd(rows);
    assert.match(s, /^1 person added and confirmed in the configuration\. 1 added to the configuration, but this page found no access for them, so capture may not start until they have it\.$/);
    assert.equal(needsLook(rows).map((r) => r.kind).join(), "addedNoAccess");
    assert.ok(RESULT_ORDER.includes("addedNoAccess") && RESULT_ORDER.includes("noAccess"));
  });

  await test("results: the mark does not depend on the read after the save, and sits on every kind of result", () => {
    const marked = new Set([U(2).slice(0, 15)]);
    const result = { rows: [ok(2)] };
    const unread = judgeAdd({ result, configId: CONF, after: null, noAccessIds: marked })[0];
    assert.equal(unread.kind, "acceptedUnchecked");
    assert.equal(unread.noAccess, true);
    assert.match(unread.words, /did not find Einstein Activity Capture access for this person/);
    const notShown = judgeAdd({ result, configId: CONF, after: [], noAccessIds: marked })[0];
    assert.equal(notShown.kind, "acceptedNotShown");
    assert.match(notShown.words, /did not find Einstein Activity Capture access/);
    const plain = judgeAdd({ result, configId: CONF, after: [] })[0];
    assert.equal(plain.noAccess, undefined);
    assert.doesNotMatch(plain.words, /access for this person/);
  });

  await test("results: the download carries the mark and the left-out people, each person once, in parts", () => {
    const part1 = judgeAdd({ result: { rows: [ok(1), ok(2)] }, configId: CONF, after: [{ AssignedId: U(1), ConfigurationId: CONF }, { AssignedId: U(2), ConfigurationId: CONF }], part: 1,
      skipped: [{ name: "Person 9", userId: U(9), code: "noAccess", detail: "" }], noAccessIds: new Set([U(2).slice(0, 15)]) });
    const all = collectParts([], part1);
    const csv = addResultsCsv(all);
    assert.match(csv, /Added, but no access found/);
    assert.match(csv, /Left out: no access/);
    assert.equal(all.filter((r) => r.userId === U(9)).length, 1);
    assert.equal(summaryAdd(part1).includes("left out because they have no Einstein Activity Capture access"), true);
    assert.equal(RESULT_WORDS.noAccess[1], NO_ACCESS_REASON);
  });

  // ---------- the demo ----------
  await test("demo: at least two made-up people without access, named in the hints, who are not in the list of people with access", () => {
    assert.ok(DEMO_NO_ACCESS_USERS.length >= 2);
    const raw = demoRawFrom({ users: [], assignments: [], accessUserIds: [U(1)] }, createDemoEacOrg({ users: [], assignments: [] }));
    const hints = DEMO_HINTS.join("\n");
    for (const u of DEMO_NO_ACCESS_USERS) {
      assert.ok(hints.includes(u.Username), `${u.Username} is named in the hints`);
      assert.ok(!raw.accessUserIds.some((i) => i.slice(0, 15) === u.Id.slice(0, 15)), `${u.Name} has no access`);
      assert.ok(createDemoEacOrg({ users: [], assignments: [] }).users.some((x) => x.Id === u.Id), `${u.Name} is a user of the made-up org`);
      assert.equal(u.IsActive, true);
    }
    assert.match(hints, /ivy\.inactive@example\.com/, "the other cases stay");
  });

  // ---------- 5. small ----------
  await test("small: a configuration with no name shows its Id once in the preview table", () => {
    assert.equal(shownConfigName("Unnamed configuration (Id 063ABC000000001)"), "Unnamed configuration");
    assert.equal(shownConfigName("Sales Team"), "Sales Team");
    assert.equal(shownConfigName("Unnamed configuration (Id 063X)  and more"), "Unnamed configuration (Id 063X)  and more");
  });

  await test("small: when the connection statuses could not be read, the headline gives no connected count", async () => {
    const c = { users: 7, connectedUsers: 0, notConnectedUsers: 7, scope: "" };
    assert.equal(eacSummaryLine(c), "7 users: 0 connected, 7 not connected.");
    assert.doesNotMatch(eacSummaryLine(c, { statusesRead: false }), /connected,|0 connected|not connected\./);
    assert.match(eacSummaryLine({ ...c, scope: "Sales" }, { statusesRead: false }), /^In the configuration “Sales”: 7 users\. /);
    const done = { totalSize: 0, done: true, records: [] };
    const api = { apiVersion: "62.0", describeGlobal: async () => ({ sobjects: [] }), query: async () => ({ records: [] }), get: async (p) => {
      const soql = decodeURIComponent(new URL(p, "https://x.example").searchParams.get("q") || "");
      if (/FROM ActivityUsrConnectionStatus/.test(soql)) throw new Error("not readable (made up)");
      if (/FROM UserEmailCalendarSync/.test(soql)) return { totalSize: 1, done: true, records: [{ Id: "a1", AssignedId: U(1), ConfigurationId: CONF }] };
      return done;
    } };
    const raw = await readEacRaw(api, { strict: true });
    assert.equal(raw.statusesRead, false);
    const okApi = { ...api, get: async (p) => (/FROM ActivityUsrConnectionStatus/.test(decodeURIComponent(p)) ? done : api.get(p)) };
    assert.equal((await readEacRaw(okApi, { strict: true })).statusesRead, true);
  });

  await test("small: the README tells both page limits (50 pages for the preview and the save, 500 for the page's own lists)", () => {
    const line = read("README.md").split("\n").find((l) => l.startsWith("- *Reads must be whole.*"));
    assert.match(line, /50 pages/);
    assert.match(line, /500 pages/);
  });

  // ---------- the wiring of the page (no browser here: the browser checks are in the report) ----------
  await test("page: the tick is off again when picks, configuration or data change; access comes from the read; the preview says who is left out", () => {
    const js = read("tools/eac/eac.js");
    assert.match(js, /function selectionChanged\(\) \{[^}]*adder\.setAnyway\(false\)/s);
    assert.match(js, /applyAccess\(plan, eac\.accessIds, \{ anyway: adder\.offeredAnyway\(\) \}\)/);
    assert.equal((js.match(/\.\.\.accessFrom\(raw\)/g) || []).length, 2, "the read after the save keeps the access list current too");
    assert.match(js, /accessIds: Array\.isArray\(raw\.accessUserIds\) \? new Set/);
    assert.match(js, /NO_ACCESS_MARK/);
    assert.match(js, /ACCESS_UNKNOWN_TEXT/);
    assert.match(js, /anywayLabel\(n\)/);
  });

  await test("page: the result of a save is taken away (or cut to one line with the download) when it stops being true, never by the next part or the read after the save", () => {
    const js = read("tools/eac/eac.js"), add = read("tools/eac/eac-add.js");
    assert.match(js, /async function showEveryone\(\) \{\s*adder\.retireResult\(\)/);
    assert.match(js, /function selectionChanged\(\) \{[^}]*adder\.retireResult\(\)/s);
    const refresh = js.slice(js.indexOf("async function refreshAfterAdd"), js.indexOf("const adder = createAdder"));
    assert.doesNotMatch(refresh, /retireResult|selectionChanged/);
    const drop = add.slice(add.indexOf("function drop()"), add.indexOf("/** Was a save sent"));
    assert.doesNotMatch(drop, /doneBox|retireResult/, "dropping the Add list (also for the next part) leaves the result");
    assert.match(add, /Results of the save at \$\{hhmm\}/);
    const watcher = add.slice(add.indexOf("async function init"), add.indexOf("mount, drop, init, retireResult"));
    assert.doesNotMatch(watcher, /doneBox|retireResult/, "switching Allow changes off does not remove a result that is true");
  });

  await test("page: the progress of the read after the save is cleared when it ends, also when it fails; every other reader of progress clears it too", () => {
    const js = read("tools/eac/eac.js");
    const refresh = js.slice(js.indexOf("async function refreshAfterAdd"), js.indexOf("const adder = createAdder"));
    assert.match(refresh, /finally \{ \$\("#eacProgress"\)\.textContent = ""; \}/);
    assert.equal((js.match(/#eacProgress/g) || []).length, 4, "loadEacRaw (sets it), showEveryone (starts it, clears it) and refreshAfterAdd (clears it): no other place writes it");
  });

  await test("page: no button that switches itself off or redraws the lists leaves the focus on the body", () => {
    const js = read("tools/eac/eac.js");
    assert.match(js, /hadFocus = document\.activeElement === \$\("#eacPasteGo"\)/);
    assert.match(js, /hadFocus = document\.activeElement === \$\("#eacPreview"\)/);
    assert.match(js, /data-focus-key": `more:\$\{key\}`/);
    assert.match(js, /data-focus-key": `select:\$\{group\.name\}`/);
    assert.match(js, /inMenu\?\.querySelector\("summary"\)\?\.focus\(\)/);
  });

  await test("page: org-write.js was not changed for this (it does not know about access), and no new permission was asked", () => {
    assert.doesNotMatch(read("shared/org-write.js"), /noAccess|NO_ACCESS|accessUserIds/);
    const m = JSON.parse(read("manifest.json"));
    assert.deepEqual([...m.permissions].sort(), ["cookies", "storage", "tabs"].sort());
  });
}

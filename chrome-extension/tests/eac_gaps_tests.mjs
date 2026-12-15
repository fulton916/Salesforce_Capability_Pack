// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests (issue 138, second round of findings): (1) no count or list that the unread users of an assigned profile make unsure looks complete,
// (2) a person who is in a configuration only through a profile has their own result kinds, the words of the results agree with the preview,
// (3) skipped people keep their User Id in the results file, (4) one sentence says how many of the people to add have no access found. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { fakeId } from "../dev/fake-org.js";
import { readEacRaw } from "../shared/eac-read.js";
import {
  buildEacRows, eacCounts, eacSummaryLine, scopeLine, scopeCounts, configChoices, missingProfiles, missingSentence, holdNoConfig, downloadNote, groupGapNote, atLeast,
} from "../shared/eac-logic.js";
import { planChange, skipGroups, skipHelp, entryFromUser } from "../tools/eac/eac-changes.js";
import {
  judgeAdd, summaryAdd, addResultsCsv, needsLook, RESULT_WORDS, RESULT_ORDER, noAccessCountLine, applyAccess,
} from "../tools/eac/eac-add-logic.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const U = (n) => fakeId("005", n), P = (n) => fakeId("00e", n), CONF = fakeId("063", 1), CONF2 = fakeId("063", 2);
const user = (n) => ({ Id: U(n), Name: `Person ${n}`, Username: `p${n}@example.test`, Email: `p${n}@example.test`, IsActive: true });
const whole = (records) => ({ totalSize: records.length, done: true, records });

/** A made-up org whose profile P(1) is assigned to the configuration "Sales" and whose users cannot be read (when `members` is false). */
function org({ members = true } = {}) {
  const answers = {
    statuses: [{ Id: "s1", UserId: U(1), UserName: "Person 1", ConfigurationName: "Sales", ConnectivityStatus: "ACTIVE" }],
    assignments: [{ Id: "a1", AssignedId: U(1), ConfigurationId: CONF }, { Id: "a2", AssignedId: P(1), ConfigurationId: CONF }],
  };
  return {
    apiVersion: "62.0", describeGlobal: async () => ({ sobjects: [] }), query: async () => ({ records: [] }),
    get: async (p) => {
      const soql = decodeURIComponent(new URL(p, "https://x.example").searchParams.get("q") || "");
      if (/FROM ActivityUsrConnectionStatus/.test(soql)) return whole(answers.statuses);
      if (/FROM UserEmailCalendarSync/.test(soql)) return whole(answers.assignments);
      if (/FROM Profile /.test(soql)) return whole([{ Id: P(1), Name: "Profile One" }]);
      if (/FROM User WHERE ProfileId/.test(soql)) { if (!members) throw new Error("made-up failure"); return whole([user(3), user(4)]); }
      if (/FROM PermissionSetAssignment WHERE Assignee.IsActive/.test(soql)) return whole([{ AssigneeId: U(1) }, { AssigneeId: U(3) }, { AssigneeId: U(5) }]);
      if (/FROM User WHERE Id IN/.test(soql)) return whole([user(1), user(3), user(5)].filter((u) => soql.includes(u.Id)));
      return whole([]);
    },
  };
}

export async function run(test) {
  console.log("Einstein Activity Capture: gaps, results and the count of people without access");

  // ---------- 1. users of an assigned profile that could not be read ----------
  const built = async (members) => { const raw = await readEacRaw(org({ members }), { strict: true }); return { raw, b: buildEacRows(raw) }; };

  await test("gap: the profile whose users could not be read is named with the configuration's shown name", async () => {
    const { raw, b } = await built(false);
    assert.equal(raw.unread, true);
    assert.equal(b.profileAssignments.length, 1);
    assert.equal(b.profileAssignments[0].configuration, "Sales", "the same name the rows of that configuration have, not \"Unnamed configuration\"");
    assert.deepEqual(missingProfiles(b.profileAssignments), ["Profile One"]);
    assert.deepEqual(missingProfiles(b.profileAssignments, "Sales"), ["Profile One"]);
    assert.deepEqual(missingProfiles(b.profileAssignments, "Other"), []);
    assert.deepEqual(missingProfiles([]), []);
    assert.deepEqual(missingProfiles(null), []);
  });

  await test("gap: the list \"in no configuration\" is not kept (people of the profile would be in it by mistake); other callers of buildEacRows still get it", async () => {
    const { b } = await built(false);
    assert.ok(Array.isArray(b.noConfig) && b.noConfig.some((u) => u.userId === U(3)), "buildEacRows itself is unchanged: person 3 is in its list");
    const k = holdNoConfig(b);
    assert.equal(k.noConfig, null);
    assert.match(k.why, /^This list is not shown\. People of the profile Profile One are missing: the users of this profile could not be read\./);
    assert.match(k.why, /would be listed here by mistake, as if they were in none/);
    const ok = await built(true);
    assert.equal(ok.b.profileAssignments.length, 0);
    const kept = holdNoConfig(ok.b);
    assert.equal(kept.why, "");
    assert.deepEqual(kept.noConfig.map((u) => u.userId), [U(5)], "with the users read, people of the profile are in a configuration and only person 5 is in none");
    assert.deepEqual(holdNoConfig({ profileAssignments: [{ profileName: "X", configuration: "Y" }], noConfig: null }), { noConfig: null, why: "" }, "an unread access list keeps its own reason");
  });

  await test("gap: the headline and the scope line say \"at least\" and name the profile; without a gap they are as before", async () => {
    const { b } = await built(false);
    const c = eacCounts(b.rows, {});
    const names = missingProfiles(b.profileAssignments);
    assert.equal(eacSummaryLine(c), "1 user: 1 connected, 0 not connected.");
    assert.equal(eacSummaryLine(c, { missing: names }), "At least 1 user: at least 1 connected, at least 0 not connected. People of the profile Profile One are missing: the users of this profile could not be read.");
    assert.match(eacSummaryLine({ ...c, scope: "Sales" }, { missing: names }), /^In the configuration “Sales”: at least 1 user: /);
    assert.match(eacSummaryLine(c, { statusesRead: false, missing: names }), /^At least 1 user\. The connection statuses could not be read.*People of the profile Profile One are missing/);
    assert.equal(scopeLine({ shown: 9, total: 9 }), "Everyone in all configurations: 9 of 9 users.");
    assert.equal(scopeLine({ shown: 9, total: 9, missing: names }), "Everyone in all configurations: at least 9 of at least 9 users (people of the profile Profile One are missing).");
    assert.equal(scopeLine({ show: "noConfig", unavailable: true }), "Has access but is in no configuration: the list is not shown (see below).");
    assert.match(missingSentence(["A", "B"]), /^People of the profiles A, B are missing: the users of these profiles could not be read\.$/);
    assert.equal(missingSentence([]), "");
    assert.equal(atLeast(4, true), "at least 4");
    assert.equal(atLeast(4, false), "4");
    assert.equal(scopeCounts(b.rows, null, { show: "noConfig" }).total, 0);
  });

  await test("gap: the configuration's own count, and the note beside its file and beside the download menu", async () => {
    const { b } = await built(false);
    assert.equal(configChoices(b.rows).find((c) => c.value === "Sales").label, "Sales (1)");
    assert.equal(configChoices(b.rows, new Set(["Sales"])).find((c) => c.value === "Sales").label, "Sales (at least 1)");
    assert.match(groupGapNote(["Profile One"]), /^People of the profile Profile One are missing: .* They are missing from the list and from this configuration's file\.$/);
    assert.equal(groupGapNote([]), "");
    assert.equal(downloadNote({}), "");
    assert.equal(downloadNote({ all: ["P"], shown: [] }), "Not the whole list: “Everyone in every configuration” is missing people of the profile P (the users of this profile could not be read).");
    assert.match(downloadNote({ all: ["P"], shown: ["P"] }), /“What is shown now” is missing people of the profile P/);
    assert.equal(downloadNote({ shownUnavailable: true }), "“What is shown now” has nothing to download while this list is not shown.");
    // the file's own columns say nothing about it (the note is on the page)
    assert.doesNotMatch(read("shared/eac-logic.js").split("export function eacCsvRows")[1].split("export function noConfigCsvRows")[0], /missing|at least/i);
  });

  await test("gap: the page keeps the list only through holdNoConfig, in both reads, shows the reason in its place, and draws the notes beside the files", () => {
    const src = read("tools/eac/eac.js");
    assert.equal((src.match(/\.\.\.keptNoConfig\(built\)/g) || []).length, 2, "after Read the users and after a save");
    assert.match(src, /eac\.noConfigWhy \|\| eac\.accessNote/);
    assert.match(src, /eacSummaryLine\(c, \{ statusesRead: eac\.statusesRead, missing \}\)/);
    assert.match(src, /groupGapNote\(missing\)/);
    assert.match(src, /\$\("#eacCsvShown"\)\.disabled = unavailable/);
    assert.match(read("tools/eac/eac.html"), /id="eacDownloadNote"/);
    assert.doesNotMatch(src, /noConfig: built\.noConfig/, "no read puts the unchecked list back");
    assert.match(src, /map\(\(t\) => t\[0\]\.toUpperCase\(\) \+ t\.slice\(1\)\)/, "the small counts line starts each sentence with a capital, also after \"at least\"");
    assert.match(src, /atLeast\(c\.inactive, lower\)/);
  });

  // ---------- 2 and 3. skipped people: their own kinds, their User Id ----------
  const row = (cfg, name, extra = {}) => ({ userId: U(7), name, assigned: true, configId: cfg, configuration: cfg === CONF ? "Sales" : "Exec", direct: false, profiles: ["Profile One"], isActive: true, ...extra });
  const addFor = (rows, entries) => planChange({ action: "add", targetId: CONF, entries, rows, configs: [{ id: CONF, name: "Sales", count: 2 }, { id: CONF2, name: "Exec", count: 2 }] });
  const e = (n, extra = {}) => ({ userId: U(n), name: `Person ${n}`, isActive: true, configId: null, ...extra });

  await test("skipped: every skipped person keeps their Id, and the plan says whether they are in it only through a profile", () => {
    const rows = [row(CONF2, "x", { userId: U(1) }), row(CONF, "x", { userId: U(2) }), row(CONF, "x", { userId: U(3), direct: true, profiles: [] })];
    const plan = addFor(rows, [e(1), e(2), e(3), e(4, { isActive: false }), e(5, { userId: "bad" })]);
    const by = Object.fromEntries(plan.skipped.map((s) => [s.name, s]));
    assert.equal(by["Person 1"].code, "profileOnly");
    assert.equal(by["Person 1"].userId, U(1));
    assert.equal(by["Person 2"].code, "alreadyThere");
    assert.equal(by["Person 2"].viaProfile, true);
    assert.equal(by["Person 3"].viaProfile, false, "directly in it");
    assert.equal(by["Person 4"].userId, U(4));
    assert.equal(by["Person 5"].userId, "bad", "a bad Id is kept as it is, never made up");
    for (const s of plan.skipped) assert.equal(typeof s.userId, "string");
  });

  await test("results: in a configuration only through a profile is not \"use Move\", for the other configuration and for this one, in the summary and the file", () => {
    const rows = [row(CONF2, "x", { userId: U(1) }), row(CONF, "x", { userId: U(2) })];
    const plan = addFor(rows, [e(1), e(2)]);
    const judged = judgeAdd({ result: { rows: [] }, configId: CONF, after: [], skipped: plan.skipped });
    assert.deepEqual(judged.map((r) => r.kind), ["profileOther", "alreadyProfile"]);
    assert.equal(judged[0].result, "In another configuration, through a profile");
    assert.match(judged[0].words, /^In another configuration only through a profile, so not added here: adding them would put them in two\. Change the profile's assignment in Setup/);
    assert.match(judged[0].words, /\(Exec through the profile Profile One\)$/, "the detail of the preview follows");
    assert.doesNotMatch(judged[0].words, /Use Move to change that/);
    assert.equal(judged[1].result, "Already in it, through a profile");
    assert.match(judged[1].words, /nothing to do\. To change that, change the profile's assignment in Setup/);
    assert.doesNotMatch(judged[1].words, /Use Move/);
    assert.deepEqual(needsLook(judged), [], "nothing was sent, nothing to look at");
    const s = summaryAdd(judged, { configName: "Sales" });
    assert.match(s, /1 already in it through a profile/);
    assert.match(s, /1 in another configuration only through a profile, so not added/);
    assert.doesNotMatch(s, /1 in another configuration(\.|$)/);
    const csv = addResultsCsv(judged);
    assert.ok(csv.includes(`Person 1,${U(1)},In another configuration, through a profile`) || csv.includes(`Person 1,${U(1)},"In another configuration, through a profile"`), "the User Id is in the file");
    assert.ok(csv.includes(U(2)), "also for the person already in it through a profile");
    for (const k of ["profileOther", "alreadyProfile", "badId"]) assert.ok(RESULT_ORDER.includes(k) && RESULT_WORDS[k], k);
    assert.ok(RESULT_ORDER.every((k) => RESULT_WORDS[k]) && Object.keys(RESULT_WORDS).every((k) => RESULT_ORDER.includes(k)), "every kind is in the order and has words");
  });

  await test("results: a person who is directly in another configuration keeps \"Use Move\"; the Id that does not look right says so (as the preview does)", () => {
    const rows = [row(CONF2, "x", { userId: U(1), direct: true, profiles: [] })];
    const plan = addFor(rows, [e(1), e(2, { userId: "bad" })]);
    const judged = judgeAdd({ result: { rows: [] }, configId: CONF, after: [], skipped: plan.skipped });
    assert.deepEqual(judged.map((r) => r.kind), ["otherConfig", "badId"]);
    assert.match(judged[0].words, /Use Move to change that/);
    assert.equal(judged[1].words, "The Id is missing or does not look right, so this person was not sent.");
    assert.equal(skipHelp("add", "badId"), "The Id is missing or does not look right.");
    assert.equal(needsLook(judged).length, 1, "an Id that does not look right needs a look");
    assert.match(summaryAdd(judged), /1 not sent because the Id does not look right/);
  });

  await test("results: every skip reason of the results agrees with the preview's words about it", () => {
    const sameAs = { alreadyThere: [/already in the target configuration/, /Already in this configuration/], useMove: [/Use Move/, /Use Move/], inactive: [/inactive user cannot be added/i, /Inactive user: not added/],
      noAccess: [/No Einstein Activity Capture access/, /No Einstein Activity Capture access/], badId: [/Id is missing or does not look right/, /Id is missing or does not look right/], profileOnly: [/only through a profile/, /only through a profile/] };
    const kindOf = { alreadyThere: "already", useMove: "otherConfig", inactive: "inactive", noAccess: "noAccess", badId: "badId", profileOnly: "profileOther" };
    for (const [code, [pre, res]] of Object.entries(sameAs)) {
      assert.match(skipHelp("add", code), pre, `preview: ${code}`);
      assert.match(`${RESULT_WORDS[kindOf[code]][0]} ${RESULT_WORDS[kindOf[code]][1]}`, res, `result: ${code}`);
    }
    assert.match(skipHelp("add", "profileOnly"), /Change the profile's assignment in Setup/);
    assert.match(RESULT_WORDS.profileOther[1], /Change the profile's assignment in Setup/);
  });

  // ---------- 4. the number of people without access, above the confirmation panel ----------
  await test("no access: one sentence with the number, none when nobody is", () => {
    assert.equal(noAccessCountLine(2), "2 of them have no Einstein Activity Capture access as far as this page can tell.");
    assert.equal(noAccessCountLine(1), "1 of them has no Einstein Activity Capture access as far as this page can tell.");
    assert.equal(noAccessCountLine(0), "");
    assert.equal(noAccessCountLine(1234), "1,234 of them have no Einstein Activity Capture access as far as this page can tell.");
  });
  await test("no access: the sentence is drawn in the Add part above the panel, from the people the preview would save, and the shared panel is not touched", () => {
    const src = read("tools/eac/eac-add.js");
    assert.match(src, /noAccessCountLine\(plan\.rows\.filter\(\(r\) => r\.status === "change" && marked\.has\(id15\(r\.userId\)\)\)\.length\)/);
    assert.match(src, /c\.targetHost\.append\(el\("p", \{ class: "eac-warn eac-add-noaccess-count", text: countLine \}\)\)/);
    assert.ok(src.indexOf("noAccessCountLine(plan.rows") < src.indexOf("mountChangePanel(c.panelHost"), "drawn before the panel is mounted below it");
    // a person who is brought in anyway is counted from the plan the page made
    const plan = make(["a", "b", "c"]);
    assert.equal(applyAccess(plan, new Set([U(1).slice(0, 15)]), { anyway: true }).noAccess.length, 2);
  });
}

function make(letters) {
  const entries = letters.map((_, i) => ({ userId: U(i + 1), name: `Person ${i + 1}`, isActive: true, configId: null }));
  return planChange({ action: "add", targetId: CONF, entries, rows: [], configs: [] });
}

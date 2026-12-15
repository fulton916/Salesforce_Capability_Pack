// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the last look at "What broke since yesterday?" (GitHub issue 124): stopped loads shown like stopped Apex jobs
// and said once, limits that could not be judged, one flat list in the first sentence, a period with no sign-ins, plain words for
// a query that timed out, singular and plural, and who / when / state for every listed item on the page, in the copy and in the
// CSV. Called from run_tests.mjs with its shared `test` function. All data is made up.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SalesforceError } from "../shared/sfconn.js";
import {
  topSentence, answerLines, formatPlain, sectionHeadline, sectionTone, toneLabel, groupWhen, summaryText, sectionCsv, sectionNotes, plainProblem, isPartial, csvFileName,
} from "../tools/what-broke/what-broke-logic.js";
import { runSections } from "../tools/what-broke/what-broke-read.js";
import { SECTIONS } from "../tools/what-broke/what-broke-sections.js";
import { STOPPED_STATE, stoppedSentence } from "../tools/what-broke/what-broke-stopped.js";
import { loadsSection, buildLoadResult } from "../tools/what-broke/what-broke-loads.js";
import { jobsSection, buildJobResult } from "../tools/what-broke/what-broke-jobs.js";
import { limitsSection, buildLimitsResult } from "../tools/what-broke/what-broke-limits.js";
import { loginsSection, buildLoginResult } from "../tools/what-broke/what-broke-logins.js";
import { quietSection, buildQuietResult } from "../tools/what-broke/what-broke-quiet.js";
import { buildFlowResult } from "../tools/what-broke/what-broke-flows.js";
import { buildDeployResult } from "../tools/what-broke/what-broke-deploys.js";
import { demoApi, DEMO_KINDS } from "../tools/what-broke/what-broke-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const readExt = (p) => readFileSync(path.join(here, "..", p), "utf-8");
const MIN = 60000;
const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 9, 15, 30, 0);
const FROM = Date.UTC(2026, 11, 8, 0, 0);
const BOUNDS = { from: FROM, tz: "UTC", phrase: "since yesterday, 12:00 AM" };
const iso = (ms) => new Date(ms).toISOString().replace("Z", "+0000");
const U = (n) => `005${String(n).padStart(12, "0")}`;
const NAMES = new Map([[U(2).slice(0, 15), "Sam Okafor"]]);
const lim = (max, remaining) => ({ Max: max, Remaining: remaining });
const okState = (things, extra = {}) => ({ status: "ok", result: { things, headline: "h", groups: [], info: [], caps: [], notChecked: [], csvRows: [], ...extra } });
const states = (over = {}) => new Map(SECTIONS.map((s) => [s.id, over[s.id] || okState(0)]));
const loadDetail = (over) => ({ id: "750000000000001", numberRecordsProcessed: 10, numberRecordsFailed: 0, state: "Aborted", operation: "insert", object: "Account", createdById: U(2), _when: NOW - 90 * MIN, ...over });

export async function run(test) {
  // ---------- 1. a stopped load is listed like a stopped Apex job ----------

  await test("stopped load: its own entry with when, who, object, what it did, rows and the state; the same state words as a stopped Apex job", () => {
    const r = buildLoadResult([loadDetail()], NAMES, { tz: "UTC" });
    assert.equal(r.things, 0, "never counted as failed");
    assert.equal(r.groups.length, 1);
    const g = r.groups[0];
    assert.equal(g.title, "Insert Account (stopped)");
    assert.equal(groupWhen(g, "UTC"), "at 2026-12-09 2:00 PM");
    assert.deepEqual(g.lines, [
      ["Object", "Account"], ["What it did", "Insert"], ["Started by", "Sam Okafor"], ["Rows processed", "10"], ["Rows that failed", "0"], ["Bulk API", "2.0"],
      ["State", "Stopped before it finished, often on purpose (not counted as failed)"],
    ]);
    // the copy
    const st = { status: "ok", result: r };
    const copy = summaryText([loadsSection], new Map([["loads", st]]), BOUNDS, { tz: "UTC" });
    assert.match(copy, /- Insert Account \(stopped\) \(at 2026-12-09 2:00 PM\)\n\s+Object: Account\n\s+What it did: Insert\n\s+Started by: Sam Okafor\n\s+Rows processed: 10\n\s+Rows that failed: 0\n\s+Bulk API: 2\.0\n\s+State: Stopped before it finished, often on purpose \(not counted as failed\)/);
    // the CSV
    const csv = sectionCsv(loadsSection, st);
    assert.deepEqual(csv[1], ["Account", "Insert", "2026-12-09 14:00:00 UTC", "Sam Okafor", 10, 0, "Stopped before it finished, often on purpose (not counted as failed)", "2.0", ""]);
    // one place for the words both sections share
    assert.equal(STOPPED_STATE, "Stopped before it finished, often on purpose (not counted as failed)");
    const job = buildJobResult([], [], { tz: "UTC", abortedRows: [{ ApexClass: { Name: "X" }, JobType: "BatchApex", Status: "Aborted", NumberOfErrors: 0, CreatedDate: iso(NOW), CreatedBy: { Name: "Sam Okafor" } }] });
    assert.equal(job.groups[0].lines.find((l) => l[0] === "State")[1], STOPPED_STATE);
    assert.equal(g.lines.find((l) => l[0] === "State")[1], job.groups[0].lines.find((l) => l[0] === "State")[1]);
    // the name of a user who could not be found is said, not left empty
    const lost = buildLoadResult([loadDetail({ createdById: U(9) })], new Map(), { tz: "UTC" });
    assert.match(lost.groups[0].lines.find((l) => l[0] === "Started by")[1], /a user whose name could not be read/);
    const none = buildLoadResult([loadDetail({ createdById: "" })], new Map(), { tz: "UTC" });
    assert.equal(none.groups[0].lines.find((l) => l[0] === "Started by")[1], "not recorded");
  });

  await test("stopped items are said once in the headline (short), with the entry in the list and no second note; the first sentence does not change", () => {
    assert.equal(stoppedSentence(1, ["load was", "loads were"]), "1 load was stopped before it finished, not counted as failed.");
    assert.equal(stoppedSentence(2, ["load was", "loads were"]), "2 loads were stopped before they finished, not counted as failed.");
    assert.equal(stoppedSentence(1, ["Apex job was", "Apex jobs were"]), "1 Apex job was stopped before it finished, not counted as failed.");
    const r = buildLoadResult([loadDetail()], NAMES, { tz: "UTC" });
    assert.equal(r.headline, "No data load failed. 1 load was checked. 1 load was stopped before it finished, not counted as failed.");
    assert.deepEqual(r.caveats, []);
    assert.equal(sectionNotes({ status: "ok", result: r }).length, 0, "no note on the page");
    const copy = summaryText([loadsSection], new Map([["loads", { status: "ok", result: r }]]), BOUNDS, { tz: "UTC" });
    assert.equal(copy.match(/stopped before it finished/gi).length, 2, "the headline once, and the entry's own state: no more");
    // with a failed load as well: the failed count and the sentence at the top are the same as without the stopped one
    const both = buildLoadResult([loadDetail({ numberRecordsFailed: 2, state: "JobComplete", id: "750000000000009" }), loadDetail()], NAMES, { tz: "UTC" });
    const only = buildLoadResult([loadDetail({ numberRecordsFailed: 2, state: "JobComplete", id: "750000000000009" })], NAMES, { tz: "UTC" });
    assert.equal(both.things, 1);
    const top = (res) => topSentence([loadsSection], new Map([["loads", { status: "ok", result: res }]]), BOUNDS);
    assert.equal(top(both), top(only));
    assert.equal(both.groups.filter((g) => !g.stopped).length, 1);
    // jobs: the same
    const j = buildJobResult([], [], { tz: "UTC", abortedRows: [{ ApexClass: { Name: "X" }, JobType: "BatchApex", Status: "Aborted", NumberOfErrors: 0, CreatedDate: iso(NOW), CreatedBy: { Name: "Sam Okafor" } }] });
    assert.deepEqual(j.caveats, []);
    assert.equal(j.headline, "No background job failed. 1 Apex job was stopped before it finished, not counted as failed.");
  });

  await test("a section with only stopped items: clean, and the badge says how many were stopped; the cut-short headline keeps the stopped sentence", () => {
    const r = buildLoadResult([loadDetail()], NAMES, { tz: "UTC" });
    const st = { status: "ok", result: r };
    assert.equal(sectionTone(st), "clean", "nothing failed is true");
    assert.equal(toneLabel(loadsSection, "clean", st), "Nothing failed, 1 stopped");
    assert.equal(toneLabel(loadsSection, "clean", { status: "ok", result: { stopped: 0 } }), "Nothing failed");
    assert.equal(toneLabel(loadsSection, "clean"), "Nothing failed", "without a state: as before");
    assert.equal(toneLabel(loadsSection, "failed", st), "Failed");
    const cut = buildLoadResult([loadDetail()], NAMES, { tz: "UTC", inPeriod: 300, checked: 1 });
    assert.ok(isPartial({ status: "ok", result: cut }));
    assert.match(sectionHeadline(loadsSection, { status: "ok", result: cut }), /^No failure found in the newest 1 of 300 data loads\. 1 load was stopped before it finished, not counted as failed\.$/);
  });

  // ---------- 3. limits that could not be judged ----------

  await test("limits: when no limit could be judged it is never clean and says why; a negative maximum is not a maximum of 0", () => {
    for (const body of [{ A: lim(0, 0), B: lim(0, 0) }, { A: lim(-5, 1) }, { A: lim(null, null), B: lim("n/a", 1) }, { ConcurrentSyncReportRuns: lim(20, 1) }, { A: lim(0, 0), B: lim(-1, 0), ConcurrentSyncReportRuns: lim(20, 1) }]) {
      const r = buildLimitsResult(body);
      const st = { status: "ok", result: r };
      assert.equal(r.things, 0);
      assert.ok(isPartial(st), JSON.stringify(body));
      assert.equal(sectionTone(st), "partial");
      assert.ok(!/No limit is 80% used|0 limits were checked/.test(sectionHeadline(limitsSection, st)), sectionHeadline(limitsSection, st));
      assert.ok(sectionNotes(st).some((n) => /^We could not judge any limit: /.test(n)), sectionNotes(st).join("|"));
      assert.ok(sectionCsv(limitsSection, st).some((x) => /^Note: We could not judge any limit: /.test(x[0])));
      assert.match(csvFileName(limitsSection, st, "x"), /-not-complete\.csv$/);
      assert.match(topSentence([limitsSection], new Map([["limits", st]]), BOUNDS), /We could not check the limits\./);
      assert.ok(!/^Nothing/.test(topSentence([limitsSection], new Map([["limits", st]]), BOUNDS)));
    }
    assert.equal(buildLimitsResult({ A: lim(0, 0) }).gaps[0], "We could not judge any limit: Salesforce listed 1 entry with a maximum of 0.");
    assert.equal(buildLimitsResult({ A: lim(0, 0), B: lim(-1, 0), C: lim(-2, 0) }).gaps[0], "We could not judge any limit: Salesforce listed 1 entry with a maximum of 0 and 2 entries with a missing, negative or non-numeric maximum or remaining.");
    assert.equal(buildLimitsResult({ ConcurrentSyncReportRuns: lim(20, 1) }).gaps[0], "We could not judge any limit: Salesforce listed 1 limit that counts what is running at one moment (not judged).");
    // a negative maximum is not understood (counted as such), not "a maximum of 0"
    const neg = buildLimitsResult({ DailyApiRequests: lim(100, 100), X: lim(-5, 1) });
    assert.deepEqual(neg.notChecked, ["1 limit"]);
    assert.ok(!neg.info.some((t) => /maximum of 0 \(1/.test(t)), "the one negative entry is not counted as a maximum of 0");
    // a body that holds nothing like a limit is still a failed read
    assert.throws(() => buildLimitsResult({ done: true, records: [] }));
    // one judged limit among odd ones: judged, said as before
    assert.equal(buildLimitsResult({ DailyApiRequests: lim(100, 100), X: lim(0, 0) }).headline, "No limit is 80% used. 1 limit was checked.");
  });

  await test("limits: 'Left' of a limit that is over is the same on the page and in the CSV; a Remaining above the maximum is 0% used", () => {
    const r = buildLimitsResult({ FileStorageMB: lim(100, -35), SingleEmail: lim(15, 40) });
    const over = r.groups[0];
    assert.equal(over.lines.find((l) => l[0] === "Left")[1], "0 MB, 35 MB over the limit");
    const row = r.csvRows.find((x) => x[1] === "FileStorageMB");
    assert.equal(row[3], 0, "the Left column stays a number");
    assert.equal(row[7], "Over the limit by 35 MB", "and the State says by how much");
    const plain = buildLimitsResult({ DailyApiRequests: lim(10, -4) });
    assert.equal(plain.groups[0].lines.find((l) => l[0] === "Left")[1], "0, 4 over the limit");
    assert.equal(plain.csvRows[0][7], "Over the limit by 4");
    // a limit used up exactly is not "over"
    const exact = buildLimitsResult({ DailyApiRequests: lim(10, 0) });
    assert.equal(exact.groups[0].lines.find((l) => l[0] === "Left")[1], "0");
    assert.equal(exact.csvRows[0][7], "Used up");
    const above = buildLimitsResult({ SingleEmail: lim(15, 40) });
    assert.equal(above.things, 0);
    assert.equal(above.csvRows[0][4], "0%");
    assert.equal(above.csvRows[0][3], 40);
    assert.equal(above.csvRows[0][7], "Fine");
  });

  await test("limits: singular and plural of the notes and the headline (0, 1, 2)", () => {
    const conc = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`Concurrent${i}Runs`, lim(20, 1)]));
    assert.equal(buildLimitsResult({ DailyApiRequests: lim(100, 100), ...conc(1) }).caveats[0], "1 limit counts what is running at one moment (such as report runs at the same time) and is not judged: one reading says too little about it.");
    assert.equal(buildLimitsResult({ DailyApiRequests: lim(100, 100), ...conc(2) }).caveats[0], "2 limits count what is running at one moment (such as report runs at the same time) and are not judged: one reading says too little about them.");
    assert.deepEqual(buildLimitsResult({ DailyApiRequests: lim(100, 100) }).caveats, []);
    assert.equal(buildLimitsResult({ DailyApiRequests: lim(100, 100) }).headline, "No limit is 80% used. 1 limit was checked.");
    assert.equal(buildLimitsResult({ DailyApiRequests: lim(100, 100), DataStorageMB: lim(100, 100) }).headline, "No limit is 80% used. 2 limits were checked.");
    assert.equal(buildLimitsResult({ DailyApiRequests: lim(100, 0) }).headline, "1 limit is 80% used or more. 1 limit was checked.");
    assert.equal(buildLimitsResult({ DailyApiRequests: lim(100, 0), DataStorageMB: lim(100, 0) }).headline, "2 limits are 80% used or more. 2 limits were checked.");
    assert.ok(buildLimitsResult({ DailyApiRequests: lim(100, 100), A: lim(-1, 1) }).info.some((t) => / 1 entry in a shape this page does not understand .* was skipped\.$/.test(t)));
    assert.ok(buildLimitsResult({ DailyApiRequests: lim(100, 100), A: lim(-1, 1), B: lim(-1, 1) }).info.some((t) => / 2 entries in a shape this page does not understand .* were skipped\.$/.test(t)));
  });

  // ---------- 4. the first sentence is one flat list ----------

  await test("first sentence: attention items are one flat list, with commas and one final 'and', for 1, 2 and 3 or more items", () => {
    const limitsN = (n) => {
      const body = { DailyApiRequests: lim(100, 0), DataStorageMB: lim(100, 10), FileStorageMB: lim(100, 5) };
      return { status: "ok", result: buildLimitsResult(Object.fromEntries(Object.entries(body).slice(0, n))) };
    };
    const approvals = okState(1, { phrase: "1 approval waiting on an inactive person" });
    const quiet = okState(2);
    const top = (over) => answerLines(SECTIONS, states(over), BOUNDS).filter((l) => !/^Nothing failed/.test(l)).join(" ");
    // one item
    assert.equal(top({ approvals }), "1 thing needs attention now: 1 approval waiting on an inactive person.");
    assert.equal(top({ limits: limitsN(1) }), "1 thing needs attention now: the daily API requests limit is used up.");
    // two items
    assert.equal(top({ approvals, limits: limitsN(1) }), "2 things need attention now: 1 approval waiting on an inactive person and the daily API requests limit is used up.");
    assert.equal(top({ limits: limitsN(2) }), "2 things need attention now: the daily API requests limit is used up and the data storage limit is 90% used.");
    // three items
    assert.equal(top({ approvals, limits: limitsN(2) }), "3 things need attention now: 1 approval waiting on an inactive person, the daily API requests limit is used up and the data storage limit is 90% used.");
    assert.equal(top({ approvals, limits: limitsN(1), quiet }), "4 things need attention now: 1 approval waiting on an inactive person, the daily API requests limit is used up and 2 integrations that went quiet.");
    // four and more
    assert.equal(top({ approvals, limits: limitsN(2), quiet }), "5 things need attention now: 1 approval waiting on an inactive person, the daily API requests limit is used up, the data storage limit is 90% used and 2 integrations that went quiet.");
    assert.equal(top({ approvals, limits: limitsN(3), quiet }), "6 things need attention now: 1 approval waiting on an inactive person, 3 limits at 80% or more (the fullest: the daily API requests limit is used up) and 2 integrations that went quiet.");
    // no "and" inside a piece of the list that would make it ambiguous: the sentence has exactly (items - 1) separators
    const s = top({ approvals, limits: limitsN(2), quiet });
    assert.equal((s.match(/ and /g) || []).length, 1, "one final 'and'");
    // the same with failed things in front, and while still checking
    assert.match(topSentence(SECTIONS, states({ flows: okState(2), approvals, limits: limitsN(2) }), BOUNDS), /^2 things failed since yesterday, 12:00 AM: 2 flows\. 3 things need attention now: 1 approval waiting on an inactive person, the daily API requests limit is used up and the data storage limit is 90% used\./);
    const pending = { status: "pending" };
    assert.match(topSentence(SECTIONS, states({ flows: pending, approvals, limits: limitsN(2) }), BOUNDS), /So far 3 things need attention now: 1 approval waiting on an inactive person, the daily API requests limit is used up and the data storage limit is 90% used\./);
    // a limits result without the list still works (older results, other sections)
    assert.match(topSentence(SECTIONS, states({ limits: okState(1, { phrase: "the data storage limit is 86% used" }) }), BOUNDS), /^Nothing failed since yesterday, 12:00 AM\. 1 thing needs attention now: the data storage limit is 86% used\./);
  });

  // ---------- 5. nothing read: said, not "0 of 0" ----------

  await test("sign-ins, loads and integrations: nothing to look at is said in plain words and stays clean; never '0 of 0'", () => {
    const none = buildLoginResult([], new Map(), { tz: "UTC" });
    assert.equal(none.headline, "No sign-ins were recorded in this period.");
    assert.equal(sectionTone({ status: "ok", result: none }), "clean");
    assert.ok(!/0 of 0/.test(summaryText([loginsSection], new Map([["logins", { status: "ok", result: none }]]), BOUNDS, { tz: "UTC" })));
    // a viewer who may not see everyone's sign-ins is still not clean
    const blind = buildLoginResult([], new Map(), { tz: "UTC", viewer: { logins: "no", approvals: "yes", loginNeed: 'the permission "Manage Users"' } });
    assert.equal(sectionTone({ status: "ok", result: blind }), "partial");
    const row = { UserId: U(2), LoginTime: iso(NOW - MIN), LoginType: "Application", Status: "Success", Application: "Browser" };
    assert.equal(buildLoginResult([row], NAMES, { tz: "UTC" }).headline, "No sign-in problem found: 0 of 1 sign-in failed.");
    assert.equal(buildLoginResult([row, row], NAMES, { tz: "UTC" }).headline, "No sign-in problem found: 0 of 2 sign-ins failed.");
    assert.match(buildLoginResult([{ ...row, Status: "Invalid Password" }], NAMES, { tz: "UTC" }).headline, /1 of 1 sign-in failed\.$/);

    const noLoads = buildLoadResult([], new Map(), { tz: "UTC" });
    assert.equal(noLoads.headline, "No data load was started in this period.");
    assert.ok(!/0 loads were checked/.test(noLoads.headline));
    assert.equal(sectionTone({ status: "ok", result: noLoads }), "clean");
    assert.equal(buildLoadResult([loadDetail({ state: "JobComplete" })], NAMES, { tz: "UTC" }).headline, "No data load failed. 1 load was checked.");

    const noQuiet = buildQuietResult({ quiet: [], judged: 0 }, new Map(), { from: FROM, tz: "UTC" });
    assert.match(noQuiet.headline, /^No integration has gone quiet: none signed in on at least 5 different days of the 14 days before this period, so none was regular enough to judge\.$/);
    assert.ok(!/0 regular/.test(noQuiet.headline));
    assert.equal(sectionTone({ status: "ok", result: noQuiet }), "clean");
    // limits and the other sections never print "0 ... were checked" or "0 of 0" for a reading that worked
    for (const s of SECTIONS) assert.ok(!/\b0 of 0\b|\b0 [a-z ]+ (was|were) checked/.test(JSON.stringify(s.checked)), s.id);
  });

  // ---------- 6. a query that took too long ----------

  await test("a query that timed out says Salesforce took too long and what helps; a refused query says it will probably not help", () => {
    const e = (status, code, msg = "x") => new SalesforceError(msg, { status, errorCode: code });
    const timeout = plainProblem(e(500, "QUERY_TIMEOUT"), { what: "flow runs" });
    assert.match(timeout.message, /^Salesforce took too long to answer the question about flow runs\. A shorter period, or trying again with Refresh, can help/);
    assert.equal(plainProblem(e(400, "X", "Your query request was running for too long. QUERY_TIMEOUT"), { what: "flow runs" }).message, timeout.message, "also found in the text");
    const bad = plainProblem(e(400, "MALFORMED_QUERY"), { what: "flow runs" });
    assert.match(bad.message, /^Salesforce did not give an answer this page could use: it did not accept the question this page asked about flow runs\. Trying again will probably not help/);
    assert.notEqual(bad.message, timeout.message);
    for (const p of [timeout, bad]) assert.equal(p.login, false);
    // the others keep their words
    assert.match(plainProblem(e(500, "UNKNOWN_EXCEPTION")).message, /^Salesforce did not give an answer this page could use\. Press Refresh/);
    assert.match(plainProblem(e(403, "INSUFFICIENT_ACCESS"), { what: "x" }).message, /^Salesforce did not let you read x/);
  });

  // ---------- 7. singular and plural ----------

  await test("singular and plural: counts of 0, 1 and 2 in the sentences of the sections", () => {
    const texts = [];
    const take = (r) => {
      texts.push(r.headline, ...(r.caps || []), ...(r.gaps || []), ...(r.caveats || []), ...(r.info || []), ...(r.notChecked || []).map((c) => `We could not check ${c}.`));
      for (const g of r.groups || []) texts.push(g.title, ...g.lines.map((l) => `${l[0]}: ${l[1]}`));
    };
    // flows
    for (const n of [1, 2]) {
      const rows = Array.from({ length: n }, (_, i) => ({ InterviewLabel: `F${i}`, CurrentElement: "x", Error: "e", CreatedDate: iso(NOW - i * MIN), CreatedBy: { Name: "A" }, FlowVersionViewId: `301${i}` }));
      take(buildFlowResult(rows, new Map([["3010", "Named"]]), { namesFailed: true, capped: true }));
    }
    assert.match(buildFlowResult([{ InterviewLabel: "A", CurrentElement: "x", Error: "e", CreatedDate: iso(NOW), CreatedBy: { Name: "A" }, FlowVersionViewId: "3010" }, { InterviewLabel: "B", CurrentElement: "x", Error: "e", CreatedDate: iso(NOW), CreatedBy: { Name: "A" }, FlowVersionViewId: "" }], new Map([["3010", "Named"]])).info[0], /^Flow names come from the flows themselves for 1 run and from the label saved with the run for 1 run;/);
    // loads
    for (const [inPeriod, checked, couldNotRead] of [[2, 1, 0], [3, 1, 0], [2, 1, 1], [3, 1, 2], [101, 100, 0]]) {
      take(buildLoadResult([loadDetail({ state: "JobComplete" })], NAMES, { tz: "UTC", inPeriod, checked, couldNotRead, listCapped: false }));
    }
    assert.equal(buildLoadResult([loadDetail({ state: "JobComplete" })], NAMES, { tz: "UTC", inPeriod: 2, checked: 1 }).caps[0], "2 loads ran in this period. Only the newest one was checked; the older one was not.");
    assert.equal(buildLoadResult([loadDetail({ state: "JobComplete" })], NAMES, { tz: "UTC", inPeriod: 3, checked: 1 }).caps[0], "3 loads ran in this period. Only the newest one was checked; the older 2 were not.");
    // deployments
    const dr = (i) => ({ Id: `0Af00000000000${i}`, Status: "Failed", CheckOnly: true, NumberComponentErrors: 1, NumberComponentsTotal: 2, CreatedDate: iso(NOW - i * MIN), CreatedBy: { Name: "A" } });
    for (const n of [1, 2]) take(buildDeployResult(Array.from({ length: n }, (_, i) => dr(i)), { reasons: new Map(Array.from({ length: n }, (_, i) => [dr(i).Id, { error: "the read failed" }])), tz: "UTC" }));
    const many = Array.from({ length: 21 }, (_, i) => dr(i % 10));
    assert.match(buildDeployResult(many, { reasons: new Map(), tz: "UTC" }).gaps.join("|"), /the other 1 has counts but no reason/);
    const one = { components: [], tests: [], coverage: [], totalComponents: 0, totalTests: 0, totalCoverage: 0, says: "", cut: 0, dropped: 1, firstComponent: "" };
    assert.match(buildDeployResult([dr(1)], { reasons: new Map([[dr(1).Id, one]]), tz: "UTC" }).gaps.join("|"), /1 more problem was found than the/);
    assert.match(buildDeployResult([dr(1)], { reasons: new Map([[dr(1).Id, { ...one, dropped: 2 }]]), tz: "UTC" }).gaps.join("|"), /2 more problems were found than the/);
    // limits
    for (const body of [{ A: lim(0, 0) }, { A: lim(-1, 0), B: lim(-1, 0) }, { ConcurrentA: lim(1, 1) }, { ConcurrentA: lim(1, 1), ConcurrentB: lim(1, 1) }]) take(buildLimitsResult(body));
    for (const t of texts.filter(Boolean)) assert.ok(!/\b1 (?:limits|entries|loads|runs|problems|deployments|flows|exports|rows)\b/.test(t) && !/\b[02-9] (?:limit that|entry|load was|export \()/.test(t) && !/\b1 limit that count\b/.test(t), `plural slip: ${t}`);
  });

  // ---------- every listed item: who, when and state, on the page, in the copy and in the CSV ----------

  // What each section calls the person (or program) behind an entry, and what says how it stands.
  const WHO = { flows: "Run recorded under", jobs: ["Run under", "Started by"], loads: "Started by", deploys: "Started by", logins: "Who", approvals: "Waiting on", quiet: ["Signs in as", "Used by"] };
  const STATE = { jobs: "State", loads: "State", deploys: "Result", logins: "What happened", approvals: "Waiting since", quiet: "Not signed in since" };
  const cap = (s) => String(s).toLowerCase();

  await test("exports left out: said once on the page (info + caveats) and once in the copy, for 0, 1 and 3", () => {
    const cases = [[0, null], [1, "1 export (a query) in this period was left out, because it is not a data load."], [3, "3 exports (queries) in this period were left out, because they are not data loads."]];
    for (const [n, sentence] of cases) {
      const r = buildLoadResult([], new Map(), { exports: n });
      const page = [...r.info, ...r.caveats, ...r.caps, ...r.gaps];
      const copy = summaryText([loadsSection], new Map([["loads", { status: "ok", result: r }]]), BOUNDS, { tz: "UTC" });
      const count = (t, x) => t.split(x).length - 1;
      if (!sentence) { assert.ok(!page.join(" ").includes("left out"), "0 exports: nothing said"); assert.ok(!copy.includes("exports")); continue; }
      assert.equal(page.filter((t) => t === sentence).length, 1, `${n}: once on the page`);
      assert.equal(count(copy, sentence), 1, `${n}: once in the copy`);
    }
  });

  await test("no sentence is in both info and caveats/caps/gaps of one result, all sections, every demo org", async () => {
    for (const kind of ["failures", "unreadable", "quiet", "partial"]) {
      const st = new Map();
      await runSections(demoApi(kind, new Date(NOW)), SECTIONS, BOUNDS, { onUpdate: (id, x) => st.set(id, x), ctx: { now: NOW } });
      for (const s of SECTIONS) {
        const r = st.get(s.id)?.result;
        if (!r) continue;
        const all = [...(r.info || []), ...(r.caveats || []), ...(r.caps || []), ...(r.gaps || [])];
        assert.equal(new Set(all).size, all.length, `${kind}/${s.id}: a sentence is shown twice`);
      }
    }
  });

  await test("every list entry of every section, every demo org: who (or 'not recorded'), when and state are on the page, in the copy and in the CSV", async () => {
    let entries = 0;
    for (const kind of ["failures", "unreadable", "quiet", "partial"]) {
      const st = new Map();
      await runSections(demoApi(kind, new Date(NOW)), SECTIONS, BOUNDS, { onUpdate: (id, x) => st.set(id, x), ctx: { now: NOW } });
      const copy = summaryText(SECTIONS, st, BOUNDS, { tz: "UTC" });
      for (const s of SECTIONS) {
        const x = st.get(s.id);
        if (x?.status !== "ok" || s.id === "limits") continue;
        const csv = sectionCsv(s, x).slice(1).map((r) => r.map((c) => String(c ?? "")).join(" \u0001 ").toLowerCase());
        for (const g of x.result.groups) {
          if (g.recovered) continue; // "N people failed and then got in": one line, a row per person (tested in the all-sections test)
          entries++;
          const where = `${kind}/${s.id}/${g.title}`;
          // who
          const labels = [].concat(WHO[s.id]);
          const who = g.lines.find((l) => labels.includes(l[0]));
          assert.ok(who && String(who[1]).trim(), `${where}: no who on the page`);
          // when
          assert.ok(groupWhen(g, "UTC"), `${where}: no when on the page`);
          assert.ok(copy.includes(`- ${g.title} (${groupWhen(g, "UTC")})`), `${where}: no title and when in the copy`);
          // state
          if (STATE[s.id]) {
            const state = g.lines.find((l) => l[0] === STATE[s.id]);
            assert.ok(state && String(state[1]).trim(), `${where}: no state on the page`);
          }
          // in the copy: every line of the entry (a deployment's copy holds the shorter lines)
          for (const [k, v] of g.summaryLines || g.lines) assert.ok(copy.includes(`${k}: ${v}`), `${where}: "${k}: ${v}" is not in the copy`);
          // in the CSV: the person (the first name when several) and the title or the state
          const person = cap(String(who[1]).split(/, | \(/)[0]);
          if (!/^a (user|person|record) /.test(person) && person !== "not recorded" && who[0] !== "Used by" && s.id !== "logins") {
            assert.ok(csv.some((row) => row.includes(person)), `${where}: who "${person}" is not in the CSV`);
          }
          if (g.stopped) assert.ok(csv.some((row) => row.includes(cap(STOPPED_STATE))), `${where}: the stopped state is not in the CSV`);
        }
      }
    }
    assert.ok(entries >= 25, `only ${entries} entries looked at`);
  });

  await test("every list entry has who, when and state even when Salesforce did not say who: 'not recorded'", () => {
    const r = buildJobResult([{ ApexClass: { Name: "X" }, JobType: "Queueable", Status: "Failed", NumberOfErrors: 0, CreatedDate: iso(NOW) }], [], { tz: "UTC", abortedRows: [{ ApexClass: { Name: "Y" }, JobType: "BatchApex", Status: "Aborted", NumberOfErrors: 0, CreatedDate: iso(NOW) }] });
    for (const g of r.groups) {
      assert.ok(g.lines.some((l) => /^(Run under|Started by)$/.test(l[0]) && l[1] === "not recorded"), g.title);
      assert.ok(g.lines.some((l) => l[0] === "State"));
      assert.ok(groupWhen(g, "UTC"));
    }
    const csv = sectionCsv(jobsSection, { status: "ok", result: r });
    assert.ok(csv.slice(1).every((row) => row[5] === "not recorded" && row[2]), "who and state in the CSV");
    const load = buildLoadResult([loadDetail({ createdById: "" })], new Map(), { tz: "UTC" });
    assert.equal(sectionCsv(loadsSection, { status: "ok", result: load })[1][3], "not recorded");
  });

  // ---------- UX review (issue 251): the answer in short lines, plain dates, the page ----------
  await test("answer lines: failed, needs attention and could not check are separate short lines; the copy text joins them", () => {
    const flows = okState(2, { phrase: "2 flows" });
    const approvals = okState(1, { phrase: "1 approval waiting on an inactive person" });
    const bad = { status: "unreadable", problem: { message: "x" } };
    const lines = answerLines(SECTIONS, states({ flows, approvals, jobs: bad }), BOUNDS);
    assert.equal(lines.length, 3);
    assert.match(lines[0], /^2 things failed since yesterday, 12:00 AM: 2 flows\.$/);
    assert.match(lines[1], /^1 thing needs attention now: /);
    assert.match(lines[2], /^We could not check background jobs\.$/);
    assert.equal(topSentence(SECTIONS, states({ flows, approvals, jobs: bad }), BOUNDS), lines.join(" "));
    // only the lines that apply
    assert.deepEqual(answerLines(SECTIONS, states({ flows }), BOUNDS).length, 2);
    assert.ok(summaryText(SECTIONS, states({ flows, approvals }), BOUNDS, { tz: "UTC" }).includes(answerLines(SECTIONS, states({ flows, approvals }), BOUNDS).join(" ")));
  });

  await test("answer lines: the all-clear and the expired session are one line; pending starts with the progress", () => {
    assert.equal(answerLines(SECTIONS, states(), BOUNDS).length, 1);
    const lost = new Map(SECTIONS.map((s) => [s.id, { status: "login", problem: { message: "x" } }]));
    assert.equal(answerLines(SECTIONS, lost, BOUNDS).length, 1);
    const pend = new Map(SECTIONS.map((s) => [s.id, { status: "pending" }]));
    assert.deepEqual(answerLines(SECTIONS, pend, BOUNDS), ["Still checking: 0 of 8 done."]);
    // while reading: progress, failed, attention and what could not be checked are each their own line, only the ones that apply
    const approvalsOne = okState(1, { phrase: "1 approval waiting on an inactive person" });
    assert.deepEqual(answerLines(SECTIONS, states({ flows: okState(1), approvals: approvalsOne, limits: { status: "pending" } }), BOUNDS), [
      "Still checking: 7 of 8 done.", "So far 1 thing failed since yesterday, 12:00 AM: 1 flow.", "Also 1 thing needs attention now: 1 approval waiting on an inactive person."]);
    assert.deepEqual(answerLines(SECTIONS, states({ approvals: approvalsOne, flows: { status: "pending" } }), BOUNDS), [
      "Still checking: 7 of 8 done.", "So far 1 thing needs attention now: 1 approval waiting on an inactive person."]);
  });

  await test("plain dates: a short local form, in the given time zone, with no ISO date", () => {
    assert.equal(formatPlain(Date.UTC(2026, 11, 15, 9, 23), "UTC"), "Dec 15, 2026, 9:23 AM");
    assert.equal(formatPlain(Date.UTC(2026, 11, 14, 0, 0), "UTC"), "Dec 14, 2026, 12:00 AM");
    assert.equal(formatPlain(Date.UTC(2026, 11, 15, 23, 5), "Asia/Tokyo"), "Dec 16, 2026, 8:05 AM");
    assert.equal(formatPlain(NaN), "not recorded");
  });

  await test("page: reading says so, copy sits in the answer panel, demo hints fold, shared org line, plain footer", () => {
    const html = readExt("tools/what-broke/what-broke.html");
    const js = readExt("tools/what-broke/what-broke.js");
    assert.ok(html.includes("Choose the period") && !html.includes("What to look at"));
    assert.ok(html.includes("Copy for a ticket") && !html.includes("Copy a summary"));
    const answerPanel = html.slice(html.indexOf('id="answerPanel"'), html.indexOf('id="sections"'));
    for (const id of ['id="copy"', 'id="copied"', 'id="copyFallback"', 'id="copyText"']) assert.ok(answerPanel.includes(id), id);
    assert.ok(/<details class="demo-try">\s*<summary id="demoTrySummary">/.test(html));
    assert.ok(html.includes('<p class="footer">Read-only: nothing in Salesforce is changed.</p>'));
    assert.ok(js.includes("showDemoOrg($(\"#org\"))") && js.includes("showOrg($(\"#org\"), { org, host, dev: DEV })"));
    assert.ok(!js.includes('"DEMO"'));
    assert.ok(js.includes("Reading your org...") && js.includes("DEMO_HINTS.length"));
    assert.ok(!/\.innerHTML|insertAdjacentHTML/.test(js));
  });

  await test("demo: the made-up org list has short labels", () => {
    assert.deepEqual(DEMO_KINDS.map((k) => k.label), ["Things failed", "Several parts could not be read", "Nothing failed", "Nothing failed, one list only partly checked"]);
  });
}

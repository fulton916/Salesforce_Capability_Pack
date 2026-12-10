// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "What broke since yesterday?". Called from run_tests.mjs with its shared `test` function.
// All data is made up; the shapes are the ones a real developer org answered (issue 124).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SalesforceError } from "../shared/sfconn.js";
import { toCsv } from "../shared/csv.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import {
  PERIODS, DEFAULT_PERIOD, periodBounds, formatClock, zonedToMs, soqlDate, htmlToText, plainProblem, tally, topSentence, sectionHeadline, sectionTone,
  summaryText, sectionCsv, whenText, joinWords, countOf,
} from "../tools/what-broke/what-broke-logic.js";
import { queryRows, runSections, inBatches } from "../tools/what-broke/what-broke-read.js";
import { SECTIONS } from "../tools/what-broke/what-broke-sections.js";
import { flowsSection, buildFlowResult, flowQuery, stripRunStamp, MAX_RUNS } from "../tools/what-broke/what-broke-flows.js";
import { jobsSection, buildJobResult, jobQuery, scheduledQuery, jobFailed } from "../tools/what-broke/what-broke-jobs.js";
import { loadsSection, buildLoadResult, loadFailed, MAX_DETAILS, MAX_LIST_PAGES, DETAIL_AT_A_TIME } from "../tools/what-broke/what-broke-loads.js";
import { deploysSection, buildDeployResult, deployQuery } from "../tools/what-broke/what-broke-deploys.js";
import { demoApi, DEMO_KINDS } from "../tools/what-broke/what-broke-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (p) => readFileSync(ext(p), "utf-8");

const iso = (ms) => new Date(ms).toISOString().replace("Z", "+0000");
const NOW = Date.UTC(2026, 11, 9, 15, 30, 0); // 2026-12-09 15:30 UTC
const BOUNDS = { from: Date.UTC(2026, 11, 8, 0, 0), tz: "UTC", phrase: "since yesterday, 12:00 AM" };

/** A fake org: `routes` is a list of [test(url, q), answer | function]. Records every GET. Never allows anything but GET. */
function fakeApi(routes) {
  const api = {
    apiVersion: "67.0", urls: [], inFlight: 0, maxInFlight: 0,
    async get(p) {
      api.urls.push(p);
      const url = new URL(p, "https://x.invalid");
      const q = url.searchParams.get("q") || "";
      for (const [match, answer] of routes) {
        if (match(url.pathname + url.search, q)) {
          api.inFlight++;
          api.maxInFlight = Math.max(api.maxInFlight, api.inFlight);
          await new Promise((r) => setTimeout(r, 1));
          api.inFlight--;
          const out = typeof answer === "function" ? answer(url, q) : answer;
          if (out instanceof Error) throw out;
          return out;
        }
      }
      throw new SalesforceError(`no route ${p}`, { status: 404 });
    },
  };
  return api;
}
const rec = (records) => ({ totalSize: records.length, done: true, records });
const err = (status, errorCode, message = "x") => new SalesforceError(message, { status, errorCode });

const FLOW_LINK = "This error occurred when the flow tried to create records: REQUIRED_FIELD_MISSING: Required fields are missing: [Name]. You can look up ExceptionCode values in the <a href='https://developer.salesforce.com/docs'>SOAP API Developer Guide</a>.";
const flowRow = (i, over = {}) => ({
  Id: `0Fo${String(i).padStart(12, "0")}`, InterviewLabel: "ZZ_Flow 12/9/2026, 7:45 PM", InterviewStatus: "Error", CurrentElement: "Create_Account",
  Error: FLOW_LINK, CreatedDate: iso(NOW - i * 60000), CreatedBy: { Name: "Pat Example" }, FlowVersionViewId: "301000000000001", ...over,
});

export async function run(test) {
  // ---------- the period ----------

  await test("what broke: the periods are the five asked for and the default is since yesterday 12:00 AM", () => {
    assert.deepEqual(PERIODS.map((p) => p.value), ["yesterday", "24h", "3d", "7d", "custom"]);
    assert.equal(DEFAULT_PERIOD, "yesterday");
    assert.equal(PERIODS[0].label, "Since yesterday 12:00 AM");
  });

  await test("what broke: since yesterday is the start of the previous day in the person's own time zone", () => {
    const now = new Date(Date.UTC(2026, 11, 9, 15, 30)); // 15:30 UTC
    const utc = periodBounds("yesterday", now, "", "UTC");
    assert.equal(utc.from, Date.UTC(2026, 11, 8, 0, 0));
    assert.equal(utc.phrase, "since yesterday, 12:00 AM");
    const ny = periodBounds("yesterday", now, "", "America/New_York"); // 10:30 AM on Dec 9 in New York
    assert.equal(ny.from, Date.UTC(2026, 11, 8, 5, 0), "midnight of Dec 8 in New York is 05:00 UTC");
    const tokyo = periodBounds("yesterday", now, "", "Asia/Tokyo"); // 00:30 AM on Dec 10 in Tokyo: yesterday is Dec 9
    assert.equal(tokyo.from, Date.UTC(2026, 11, 8, 15, 0), "midnight of Dec 9 in Tokyo is 15:00 UTC the day before");
    const la = periodBounds("yesterday", new Date(Date.UTC(2026, 11, 9, 5, 0)), "", "America/Los_Angeles"); // 9:00 PM Dec 8 in LA
    assert.equal(la.from, Date.UTC(2026, 11, 7, 8, 0), "still Dec 8 in Los Angeles: yesterday is Dec 7");
    assert.match(utc.detail, /from 2026-12-08 12:00 AM until now\. Time zone: UTC\./);
    assert.match(ny.detail, /Time zone: America\/New_York\./);
  });

  await test("what broke: the period is right around a clock change (a day of 23 or 25 hours)", () => {
    // Berlin ends summer time on 2026-10-25 (03:00 -> 02:00): that Sunday has 25 hours.
    const mon = new Date(Date.UTC(2026, 9, 26, 8, 0)); // Monday 09:00 in Berlin
    const b = periodBounds("yesterday", mon, "", "Europe/Berlin");
    assert.equal(b.from, Date.UTC(2026, 9, 24, 22, 0), "Sunday 00:00 in Berlin was still summer time (UTC+2)");
    assert.match(b.detail, /from 2026-10-25 12:00 AM/);
    // New York starts summer time on 2026-03-08: Sunday has 23 hours; asked on Monday, yesterday is Sunday 00:00 EST (UTC-5).
    const ny = periodBounds("yesterday", new Date(Date.UTC(2026, 2, 9, 14, 0)), "", "America/New_York");
    assert.equal(ny.from, Date.UTC(2026, 2, 8, 5, 0));
    // asked on Sunday after the change: yesterday is Saturday 00:00 EST (UTC-5)
    const ny2 = periodBounds("yesterday", new Date(Date.UTC(2026, 2, 8, 16, 0)), "", "America/New_York");
    assert.equal(ny2.from, Date.UTC(2026, 2, 7, 5, 0));
    // "last 3 days" keeps the wall clock: Wednesday 09:00 Berlin minus 3 days is Sunday 09:00 Berlin (UTC+1 after the change)
    const three = periodBounds("3d", new Date(Date.UTC(2026, 9, 28, 8, 0)), "", "Europe/Berlin");
    assert.equal(three.from, Date.UTC(2026, 9, 25, 8, 0));
    assert.equal(formatClock(three.from, "Europe/Berlin"), "2026-10-25 9:00 AM");
    // "last 24 hours" is exactly 24 hours, whatever the clock did
    assert.equal(periodBounds("24h", mon, "", "Europe/Berlin").from, mon.getTime() - 24 * 3600 * 1000);
    assert.match(periodBounds("24h", mon, "", "UTC").phrase, /last 24 hours/);
  });

  await test("what broke: the 7 day period, a chosen date and time, and bad input", () => {
    const now = new Date(Date.UTC(2026, 11, 9, 15, 30));
    assert.equal(periodBounds("7d", now, "", "UTC").from, Date.UTC(2026, 11, 2, 15, 30));
    const custom = periodBounds("custom", now, "2026-12-01T09:30", "America/New_York");
    assert.equal(custom.from, Date.UTC(2026, 11, 1, 14, 30));
    assert.equal(custom.phrase, "since 2026-12-01 9:30 AM");
    assert.equal(periodBounds("custom", now, "", "UTC").ok, false);
    assert.equal(periodBounds("custom", now, "2027-01-01T00:00", "UTC").ok, false, "the future");
    assert.equal(periodBounds("nope", now, "", "UTC").ok, false);
    assert.equal(soqlDate(Date.UTC(2026, 11, 8, 23, 5, 7, 123)), "2026-12-08T23:05:07Z");
    assert.equal(zonedToMs(2026, 11, 8, 0, 0, "UTC"), Date.UTC(2026, 11, 8));
    assert.equal(formatClock(Date.UTC(2026, 11, 9, 0, 5), "UTC"), "2026-12-09 12:05 AM");
    assert.equal(formatClock(Date.UTC(2026, 11, 9, 12, 0), "UTC"), "2026-12-09 12:00 PM");
    assert.equal(formatClock(NaN), "not recorded");
  });

  // ---------- text from the org ----------

  await test("what broke: tags in Salesforce's text become plain text, never HTML", () => {
    assert.equal(htmlToText(FLOW_LINK), "This error occurred when the flow tried to create records: REQUIRED_FIELD_MISSING: Required fields are missing: [Name]. You can look up ExceptionCode values in the SOAP API Developer Guide.");
    assert.equal(htmlToText("a<br>b<br/>c"), "a b c");
    assert.equal(htmlToText("<script>alert(1)</script>x"), "alert(1)x", "tags are gone; what is left is only ever shown as text");
    assert.equal(htmlToText("Tom &amp; Jerry &lt;b&gt; &quot;q&quot; &#39;s&#39; &#x41;"), "Tom & Jerry <b> \"q\" 's' A");
    assert.equal(htmlToText(null), "");
    assert.equal(htmlToText("  two\n\n lines "), "two lines");
    assert.equal(htmlToText("1 < 2"), "1 < 2", "a < that never closes is just a letter");
  });

  // ---------- flows ----------

  await test("flows: the query asks for runs in an error, in the period, newest first, and is only a SELECT", () => {
    const q = flowQuery(BOUNDS.from);
    assert.match(q, /^SELECT .* FROM FlowInterview WHERE InterviewStatus = 'Error' AND CreatedDate >= 2026-12-08T00:00:00Z ORDER BY CreatedDate DESC$/);
    assert.match(q, /CurrentElement/); assert.match(q, /\bError\b/); assert.match(q, /FlowVersionViewId/); assert.match(q, /CreatedBy\.Name/);
  });

  await test("flows: repeats of the same flow, step and message are one line with a count and the first and last time", () => {
    const rows = [flowRow(1), flowRow(2), flowRow(3), flowRow(4, { CurrentElement: "Other_Step" }), flowRow(5, { FlowVersionViewId: "301000000000002", InterviewLabel: "Other 1/2/2026, 1:00 AM" })];
    const labels = new Map([["301000000000001", "Update Account"], ["301000000000002", "Other Flow"]]);
    const r = buildFlowResult(rows, labels);
    assert.equal(r.things, 2, "two flows");
    assert.equal(r.groups.length, 3, "three different failures");
    const g = r.groups.find((x) => x.title === "Update Account" && x.lines[0][1] === "Create_Account");
    assert.equal(g.times, 3);
    assert.equal(g.first, NOW - 3 * 60000);
    assert.equal(g.last, NOW - 1 * 60000);
    assert.equal(g.lines[1][1].includes("<a"), false, "no tags in the message");
    assert.match(g.lines[1][1], /Developer Guide\.$/);
    assert.match(r.headline, /^2 flows failed, 5 times in all \(3 different failures\)\.$/);
    assert.match(whenText(g, "UTC"), /^3 times: first .*, last /);
    assert.equal(r.csvRows.length, 3);
    assert.deepEqual(r.csvRows[0].slice(0, 2).length, 2);
  });

  await test("flows: the flow's name comes from the flow itself when it can be read, else from the run label (and the page says which)", () => {
    const own = buildFlowResult([flowRow(1)], new Map([["301000000000001", "Update Account"]]));
    assert.equal(own.groups[0].title, "Update Account");
    assert.match(own.info[0], /come from the flows themselves/);
    const label = buildFlowResult([flowRow(1), flowRow(2, { InterviewLabel: "ZZ_Flow 12/9/2026, 9:00 PM" })], new Map(), { namesFailed: true });
    assert.equal(label.groups.length, 1, "the date Salesforce adds to the label does not split repeats");
    assert.equal(label.groups[0].title, "ZZ_Flow");
    assert.match(label.info[0], /label saved with each run, which a flow builder can change/);
    assert.ok(label.info.some((t) => /could not be read/.test(t)));
    const mixed = buildFlowResult([flowRow(1), flowRow(2, { FlowVersionViewId: "301000000000009" })], new Map([["301000000000001", "A"]]));
    assert.match(mixed.info[0], /for 1 runs and from the label saved with the run for 1/);
    assert.equal(stripRunStamp("My Flow 12/9/2026, 7:45 PM"), "My Flow");
    assert.equal(stripRunStamp("My Flow"), "My Flow");
    assert.equal(buildFlowResult([flowRow(1, { InterviewLabel: "", FlowVersionViewId: null })], new Map()).groups[0].title, "(a flow with no name)");
  });

  await test("flows: CreatedBy is labelled as where the run was recorded, not as who caused it", () => {
    const r = buildFlowResult([flowRow(1)], new Map());
    assert.equal(r.groups[0].lines[2][0], "Run recorded under");
    assert.ok(r.info.some((t) => /scheduled flow, that is not necessarily the person who caused it/.test(t)));
    assert.ok(flowsSection.cannotSee.some((t) => /fault path/.test(t)));
    assert.ok(flowsSection.cannotSee.some((t) => /no longer keeps/.test(t)));
    assert.ok(flowsSection.cannotSee.some((t) => /screen flows/.test(t) && /not tested/.test(t)));
  });

  await test("flows: HTML in a message or a name is kept as text and the groups hold no markup", () => {
    const evil = flowRow(1, { Error: "<img src=x onerror=alert(1)>Boom <b>now</b>", CurrentElement: "<i>Step</i>" });
    const r = buildFlowResult([evil], new Map([["301000000000001", "<b>Name</b>"]]));
    assert.equal(r.groups[0].lines[1][1], "Boom now");
    assert.equal(r.groups[0].title, "<b>Name</b>", "a name is kept as it is; the page sets it with textContent");
  });

  await test("flows: read looks up names in one query, caps the rows and says when the cap was hit", async () => {
    const rows = Array.from({ length: 3 }, (_, i) => flowRow(i + 1));
    const api = fakeApi([
      [(u, q) => /FROM FlowInterview/.test(q), rec(rows)],
      [(u, q) => /FROM FlowVersionView/.test(q), rec([{ DurableId: "301000000000001AAA", Label: "Update Account" }])],
    ]);
    const r = await flowsSection.read(api, BOUNDS);
    assert.equal(r.things, 1);
    assert.equal(r.groups[0].title, "Update Account");
    assert.equal(api.urls.filter((u) => /FROM FlowVersionView/.test(decodeURIComponent(u))).length, 1);
    assert.deepEqual(r.caps, []);
    // a cap: more pages than the cap allows
    const big = Array.from({ length: MAX_RUNS }, (_, i) => flowRow(i + 1));
    const capApi = fakeApi([
      [(u, q) => /FROM FlowInterview/.test(q), { totalSize: MAX_RUNS + 5, done: false, nextRecordsUrl: "/services/data/v67.0/query/01gNEXT-2000", records: big }],
      [(u) => /01gNEXT/.test(u), { done: true, records: [flowRow(9999)] }],
      [(u, q) => /FROM FlowVersionView/.test(q), rec([])],
    ]);
    const capped = await flowsSection.read(capApi, BOUNDS);
    assert.equal(capped.caps.length, 1);
    assert.match(capped.caps[0], /newest 2,000 failed runs/);
    assert.equal(capped.groups.reduce((a, g) => a + g.times, 0), MAX_RUNS);
  });

  await test("flows: names that cannot be read still give the flows (labels), and a lost login is not swallowed", async () => {
    const api = fakeApi([
      [(u, q) => /FROM FlowInterview/.test(q), rec([flowRow(1)])],
      [(u, q) => /FROM FlowVersionView/.test(q), err(400, "INVALID_FIELD")],
    ]);
    const r = await flowsSection.read(api, BOUNDS);
    assert.equal(r.things, 1);
    assert.ok(r.info.some((t) => /could not be read/.test(t)));
    const gone = fakeApi([
      [(u, q) => /FROM FlowInterview/.test(q), rec([flowRow(1)])],
      [(u, q) => /FROM FlowVersionView/.test(q), new SalesforceError("expired", { status: 401 })],
    ]);
    await assert.rejects(() => flowsSection.read(gone, BOUNDS), (e) => e.status === 401);
  });

  // ---------- background jobs ----------

  await test("jobs: the rule is Status Failed OR errors, never NumberOfErrors alone, and the query says so", () => {
    assert.match(jobQuery(BOUNDS.from), /WHERE \(Status = 'Failed' OR NumberOfErrors > 0\) AND CreatedDate >= 2026-12-08T00:00:00Z/);
    assert.match(scheduledQuery(BOUNDS.from), /FROM CronTrigger WHERE State = 'ERROR'/);
    // the real shape of a job that threw: Failed, message in ExtendedStatus, NumberOfErrors 0, no CompletedDate
    const threw = { Status: "Failed", NumberOfErrors: 0, ExtendedStatus: "ZZ made-up failure", CompletedDate: null };
    assert.equal(jobFailed(threw), true);
    assert.equal(jobFailed({ Status: "Completed", NumberOfErrors: 2 }), true);
    assert.equal(jobFailed({ Status: "Completed", NumberOfErrors: 0 }), false);
    assert.equal(jobFailed({ Status: "Aborted", NumberOfErrors: 0 }), false);
  });

  const jobRow = (i, over = {}) => ({
    Id: `707${String(i).padStart(12, "0")}`, ApexClass: { Name: "ZZ_FailingJob" }, JobType: "Queueable", Status: "Failed", ExtendedStatus: "ZZ made-up failure",
    NumberOfErrors: 0, JobItemsProcessed: 0, TotalJobItems: 0, CreatedDate: iso(NOW - i * 60000), CompletedDate: null, CreatedBy: { Name: "Pat Example" }, MethodName: null, ...over,
  });

  await test("jobs: grouped by class with a count, the message, first and last time; batch errors are counted", () => {
    const rows = [jobRow(1), jobRow(2), jobRow(3, { ExtendedStatus: "Other message" }), jobRow(4, { ApexClass: { Name: "ZZ_Batch" }, JobType: "BatchApex", Status: "Completed", NumberOfErrors: 2, TotalJobItems: 10, ExtendedStatus: "Job completed with errors" }), jobRow(5, { ApexClass: null, JobType: "Future" })];
    const r = buildJobResult(rows, []);
    assert.equal(r.things, 3, "three classes");
    const q = r.groups.find((g) => g.title === "ZZ_FailingJob");
    assert.equal(q.times, 3);
    assert.equal(q.first, NOW - 3 * 60000);
    assert.equal(q.last, NOW - 60000);
    assert.equal(q.lines[0][1], "Queueable");
    assert.equal(q.lines[1][1], "ZZ made-up failure, Other message");
    const b = r.groups.find((g) => g.title === "ZZ_Batch");
    assert.deepEqual(b.lines.find((l) => l[0] === "Items with errors"), ["Items with errors", "2 of 10"]);
    assert.ok(r.groups.some((g) => g.title === "A future method"));
    assert.match(r.headline, /^3 job classes failed, 5 runs in all\.$/);
    assert.equal(r.notChecked.length, 0);
  });

  await test("jobs: scheduled jobs in an error state count too; if they cannot be read the section says so and is not clean", async () => {
    const cron = [{ Id: "08e000000000001", CronJobDetail: { Name: "ZZ Nightly" }, State: "ERROR", NextFireTime: null, PreviousFireTime: iso(NOW - 3600000), CreatedDate: iso(NOW - 99999999) }];
    const r = buildJobResult([], cron, { tz: "UTC" });
    assert.equal(r.things, 1);
    assert.equal(r.groups[0].title, "ZZ Nightly (scheduled job)");
    assert.match(r.headline, /1 scheduled job in an error state/);
    assert.equal(r.groups[0].lines.find((l) => l[0] === "Next run")[1], "none planned");
    const partial = fakeApi([
      [(u, q) => /FROM AsyncApexJob/.test(q), rec([])],
      [(u, q) => /FROM CronTrigger/.test(q), err(403, "INSUFFICIENT_ACCESS")],
    ]);
    const p = await jobsSection.read(partial, { ...BOUNDS });
    assert.equal(p.things, 0);
    assert.deepEqual(p.notChecked, ["scheduled jobs"]);
    assert.equal(sectionTone({ status: "ok", result: p }), "unreadable", "never shown as clean");
    const states = new Map([["jobs", { status: "ok", result: p }]]);
    assert.match(topSentence([jobsSection], states, BOUNDS), /We found nothing that failed since yesterday, 12:00 AM in background jobs\. We could not check scheduled jobs\./);
    const lost = fakeApi([[(u, q) => /FROM AsyncApexJob/.test(q), rec([])], [(u, q) => /FROM CronTrigger/.test(q), new SalesforceError("e", { status: 401 })]]);
    await assert.rejects(() => jobsSection.read(lost, BOUNDS), (e) => e.status === 401);
  });

  await test("jobs: nothing failed says what was checked", () => {
    const r = buildJobResult([], []);
    assert.equal(r.things, 0);
    assert.equal(r.headline, "No background job failed.");
    assert.match(jobsSection.checked, /Apex jobs .* scheduled jobs in an error state/);
  });

  // ---------- data loads ----------

  const loadListRow = (id, minsAgo, over = {}) => ({ id, operation: "insert", object: "Account", createdById: "005000000000001AAA", createdDate: iso(NOW - minsAgo * 60000), systemModstamp: iso(NOW), state: "JobComplete", jobType: "V2Ingest", ...over });
  const loadId = (n) => `750${String(n).padStart(12, "0")}`;
  const loadsApi = ({ list, detail, pages, extra = [] }) => fakeApi([
    [(u) => /\/jobs\/ingest$/.test(u.split("?")[0]) && !/page=/.test(u), pages ? { done: false, nextRecordsUrl: "/services/data/v67.0/jobs/ingest?page=2", records: list.slice(0, pages) } : { done: true, nextRecordsUrl: null, records: list }],
    [(u) => /page=/.test(u), pages ? { done: true, nextRecordsUrl: null, records: list.slice(pages) } : null],
    [(u) => /\/jobs\/ingest\/[A-Za-z0-9]+$/.test(u), (url) => detail(url.pathname.split("/").pop())],
    ...extra,
    [(u, q) => /FROM User/.test(q), rec([{ Id: "005000000000001AAA", Name: "Pat Example" }])],
  ]);

  await test("loads: a load that says JobComplete with 2 of 3 rows refused counts, read from the job's detail", async () => {
    const api = loadsApi({
      list: [loadListRow(loadId(1), 60), loadListRow(loadId(2), 90, { object: "Contact", operation: "update" })],
      detail: (id) => (id === loadId(1) ? { id, numberRecordsProcessed: 3, numberRecordsFailed: 2, state: "JobComplete", operation: "insert", object: "Account", createdById: "005000000000001AAA" } : { id, numberRecordsProcessed: 50, numberRecordsFailed: 0, state: "JobComplete", operation: "update", object: "Contact", createdById: "005000000000001AAA" }),
    });
    const r = await loadsSection.read(api, BOUNDS);
    assert.equal(r.things, 1);
    const g = r.groups[0];
    assert.equal(g.title, "Insert Account");
    assert.deepEqual(g.lines.find((l) => l[0] === "Rows that failed"), ["Rows that failed", "2 of 3"]);
    assert.equal(g.lines.find((l) => l[0] === "Started by")[1], "Pat Example");
    assert.match(g.lines.find((l) => l[0] === "State")[1], /Job complete.*some rows were refused/);
    assert.match(r.headline, /^1 data load had a problem, 2 rows refused in all\. 2 loads were checked\.$/);
    assert.deepEqual(r.csvRows[0].slice(0, 1), ["Account"]);
  });

  await test("loads: only GET of the list and of each job's detail; never row data or result files", async () => {
    const api = loadsApi({ list: [loadListRow(loadId(1), 60)], detail: (id) => ({ id, numberRecordsProcessed: 1, numberRecordsFailed: 1, state: "JobComplete", operation: "insert", object: "Account" }) });
    await loadsSection.read(api, BOUNDS);
    const loadUrls = api.urls.filter((u) => /jobs\/ingest/.test(u));
    assert.ok(loadUrls.length >= 2);
    for (const u of loadUrls) assert.ok(!/failedResults|successfulResults|unprocessedrecords|batches/i.test(u), u);
    for (const u of loadUrls) assert.ok(/\/jobs\/ingest(\/750\w+)?$/.test(u), `only the list and a job's detail: ${u}`);
    const src = read("tools/what-broke/what-broke-loads.js");
    assert.ok(!/failedResults|successfulResults|unprocessedrecords/i.test(src.replace(/\/\/.*$/gm, "")), "the code never names a result file");
  });

  await test("loads: the list has pages; only loads in the period are kept; a failed state counts even with no failed rows", async () => {
    const list = [loadListRow(loadId(1), 10), loadListRow(loadId(2), 20), loadListRow(loadId(3), 30), loadListRow(loadId(4), 60 * 24 * 30)];
    const api = loadsApi({
      list, pages: 2,
      detail: (id) => ({ id, numberRecordsProcessed: 0, numberRecordsFailed: 0, state: id === loadId(3) ? "Failed" : "JobComplete", operation: "insert", object: "Account", createdById: "005000000000001AAA", errorMessage: "ZZ <b>made-up</b> load failure" }),
    });
    const r = await loadsSection.read(api, BOUNDS);
    assert.equal(api.urls.filter((u) => /jobs\/ingest\/750/.test(u)).length, 3, "the old one is not read");
    assert.equal(api.urls.filter((u) => /jobs\/ingest(\?page=2)?$/.test(u)).length, 2, "both pages of the list");
    assert.equal(r.things, 1);
    assert.match(r.groups[0].lines.find((l) => l[0] === "Salesforce says")[1], /^ZZ made-up load failure$/);
    assert.equal(loadFailed({ state: "Failed" }), true);
    assert.equal(loadFailed({ state: "JobComplete", numberRecordsFailed: 0 }), false);
    assert.equal(loadFailed({ state: "Aborted", numberRecordsFailed: 0 }), false);
  });

  await test("loads: at most 100 details, a few at a time, and the page says when more existed", async () => {
    const list = Array.from({ length: 130 }, (_, i) => loadListRow(loadId(i + 1), i + 1));
    const api = loadsApi({ list, detail: (id) => ({ id, numberRecordsProcessed: 5, numberRecordsFailed: 0, state: "JobComplete", operation: "insert", object: "Account" }) });
    const r = await loadsSection.read(api, BOUNDS);
    assert.equal(api.urls.filter((u) => /jobs\/ingest\/750/.test(u)).length, MAX_DETAILS);
    assert.equal(MAX_DETAILS, 100);
    assert.ok(api.maxInFlight <= DETAIL_AT_A_TIME, `at most ${DETAIL_AT_A_TIME} at a time (saw ${api.maxInFlight})`);
    assert.equal(r.things, 0);
    assert.match(r.caps[0], /130 loads ran in this period\. Only the newest 100 were checked; the older 30 were not\./);
    assert.match(r.headline, /^No data load failed\. 100 loads were checked\.$/);
    // the newest are the ones checked, whatever order the list came in
    const first = api.urls.filter((u) => /jobs\/ingest\/750/.test(u)).map((u) => u.split("/").pop());
    assert.ok(first.includes(loadId(1)) && !first.includes(loadId(130)));
  });

  await test("loads: a list read too long is cut at its page cap and says so", async () => {
    let pageNo = 1;
    const api = fakeApi([
      [(u) => /\/jobs\/ingest(\?page=\d+)?$/.test(u), () => ({ done: false, nextRecordsUrl: `/services/data/v67.0/jobs/ingest?page=${++pageNo}`, records: [loadListRow(loadId(pageNo), pageNo)] })],
    ]);
    const { listLoads } = await import("../tools/what-broke/what-broke-loads.js");
    const out = await listLoads(api, BOUNDS.from);
    assert.equal(out.capped, true);
    assert.equal(api.urls.length, MAX_LIST_PAGES);
    const r = buildLoadResult([], new Map(), { listCapped: true });
    assert.match(r.caps[0], /read only up to 20 pages/);
  });

  await test("loads: some details unreadable is partly checked; none readable is a section that could not be read", async () => {
    const list = [loadListRow(loadId(1), 10), loadListRow(loadId(2), 20)];
    const some = loadsApi({ list, detail: (id) => (id === loadId(1) ? err(500, "UNKNOWN") : { id, numberRecordsProcessed: 4, numberRecordsFailed: 1, state: "JobComplete", operation: "insert", object: "Lead" }) });
    const r = await loadsSection.read(some, BOUNDS);
    assert.equal(r.things, 1);
    assert.deepEqual(r.notChecked, ["some data loads"]);
    assert.ok(r.caps.some((c) => /1 load could not be read/.test(c)));
    const none = loadsApi({ list, detail: () => err(403, "INSUFFICIENT_ACCESS") });
    await assert.rejects(() => loadsSection.read(none, BOUNDS), (e) => e.status === 403);
    const listDenied = fakeApi([[(u) => /jobs\/ingest/.test(u), err(403, "FORBIDDEN")]]);
    await assert.rejects(() => loadsSection.read(listDenied, BOUNDS));
    const lost = loadsApi({ list, detail: () => new SalesforceError("expired", { status: 401 }) });
    await assert.rejects(() => loadsSection.read(lost, BOUNDS), (e) => e.status === 401);
  });

  await test("loads: a user whose name cannot be read is shown by Id, not hidden", () => {
    const r = buildLoadResult([{ id: loadId(1), numberRecordsProcessed: 3, numberRecordsFailed: 2, state: "JobComplete", operation: "insert", object: "Account", createdById: "005000000000009AAA", _when: NOW }], new Map());
    assert.match(r.groups[0].lines.find((l) => l[0] === "Started by")[1], /name could not be read \(005000000000009AAA\)/);
  });

  // ---------- deployments ----------

  const deployRow = (i, over = {}) => ({
    Id: `0Af${String(i).padStart(12, "0")}`, Status: "Failed", CheckOnly: false, NumberComponentErrors: 1, NumberComponentsDeployed: 0, NumberComponentsTotal: 1,
    NumberTestErrors: 0, NumberTestsCompleted: 0, NumberTestsTotal: 0, CreatedDate: iso(NOW - i * 60000), CompletedDate: iso(NOW), CreatedBy: { Name: "Pat Example" }, ErrorMessage: null, ...over,
  });

  await test("deployments: failed, partly succeeded and canceled are listed, with the errors, tests and whether it was only a check", () => {
    const q = deployQuery(BOUNDS.from);
    assert.match(q, /FROM DeployRequest WHERE Status IN \('Failed', 'SucceededPartial', 'Canceled'\) AND CreatedDate >= 2026-12-08T00:00:00Z/);
    const r = buildDeployResult([deployRow(1), deployRow(2, { CheckOnly: true, NumberTestErrors: 3, NumberTestsTotal: 40, NumberComponentErrors: 0, NumberComponentsTotal: 12 }), deployRow(3, { Status: "SucceededPartial" }), deployRow(4, { Status: "Canceled" })]);
    assert.equal(r.things, 4);
    assert.match(r.headline, /^4 deployments did not go through: 2 failed, 1 partly succeeded and 1 canceled\. 1 of them was only a check \(validation\)\.$/);
    const check = r.groups[1];
    assert.match(check.title, /^Validation \(check only\) by Pat Example$/);
    assert.deepEqual(check.lines.find((l) => l[0] === "Tests that failed"), ["Tests that failed", "3 of 40"]);
    assert.match(check.lines.find((l) => l[0] === "Only a check?")[1], /^Yes, a validation/);
    assert.match(r.groups[0].lines.find((l) => l[0] === "Only a check?")[1], /^No, this was a real deployment/);
    assert.deepEqual(r.groups[0].lines.find((l) => l[0] === "Components with errors"), ["Components with errors", "1 of 1"]);
    assert.equal(r.groups[0].lines.some((l) => l[0] === "Salesforce says"), false, "ErrorMessage was empty: no empty line");
    assert.equal(buildDeployResult([deployRow(1, { ErrorMessage: "Bad <b>thing</b>" })]).groups[0].lines.at(-1)[1], "Bad thing");
  });

  await test("deployments: read uses the Tooling query and caps", async () => {
    const api = fakeApi([[(u, q) => /\/tooling\/query/.test(u) && /FROM DeployRequest/.test(q), rec([deployRow(1)])]]);
    const r = await deploysSection.read(api, BOUNDS);
    assert.equal(r.things, 1);
    assert.ok(api.urls[0].includes("/tooling/query/"));
    assert.equal(buildDeployResult([]).headline, "No deployment failed.");
    assert.match(deploysSection.checked, /failed, partly succeeded or were canceled/);
  });

  // ---------- the read helpers and the runner ----------

  await test("read: queryRows follows pages up to the cap and reports a cap that was hit", async () => {
    const api = fakeApi([
      [(u, q) => /FROM X/.test(q), { done: false, nextRecordsUrl: "/n/2", totalSize: 5, records: [{ a: 1 }, { a: 2 }] }],
      [(u) => /\/n\/2/.test(u), { done: true, records: [{ a: 3 }, { a: 4 }, { a: 5 }] }],
    ]);
    const all = await queryRows(api, "SELECT a FROM X", { cap: 10 });
    assert.equal(all.rows.length, 5);
    assert.equal(all.capped, false);
    const capped = await queryRows(api, "SELECT a FROM X", { cap: 3 });
    assert.equal(capped.rows.length, 3);
    assert.equal(capped.capped, true);
    const exact = await queryRows(api, "SELECT a FROM X", { cap: 5 });
    assert.equal(exact.capped, false, "exactly the cap is not a cut");
    const out = await inBatches([1, 2, 3, 4, 5], 2, async (n) => n * 2);
    assert.deepEqual(out, [2, 4, 6, 8, 10]);
  });

  const stubSection = (id, short, what) => ({ id, title: id, short, noun: [short, `${short}s`], checked: "x", cannotSee: [], csvHeader: ["a"], read: what });
  const okResult = (things) => ({ things, headline: `${things} failed.`, groups: [], info: [], caps: [], notChecked: [], csvRows: [] });

  await test("runner: the sections run side by side, each on its own; one failing does not stop the others", async () => {
    const started = [];
    const a = stubSection("a", "alpha", async () => { started.push("a"); await new Promise((r) => setTimeout(r, 10)); return okResult(1); });
    const b = stubSection("b", "beta", async () => { started.push("b"); throw err(403, "INSUFFICIENT_ACCESS"); });
    const c = stubSection("c", "gamma", async () => { started.push("c"); return okResult(0); });
    const states = new Map();
    const order = [];
    const out = await runSections({}, [a, b, c], BOUNDS, { onUpdate: (id, st) => { states.set(id, st); order.push(`${id}:${st.status}`); } });
    assert.deepEqual(started, ["a", "b", "c"], "all started before any finished");
    assert.equal(states.get("a").status, "ok");
    assert.equal(states.get("b").status, "unreadable");
    assert.match(states.get("b").problem.message, /Salesforce did not let you read/);
    assert.equal(states.get("c").status, "ok");
    assert.ok(order.indexOf("c:ok") < order.indexOf("a:ok"), "results show as they arrive, not in list order");
    assert.equal(out.loginLost, null);
  });

  await test("runner: a lost login (401) is the one thing that marks a section as not checked for that reason", async () => {
    const a = stubSection("a", "alpha", async () => { throw new SalesforceError("Your Salesforce session has expired. Reload the Salesforce tab, then try again.", { status: 401, detail: "INVALID_SESSION_ID" }); });
    const b = stubSection("b", "beta", async () => okResult(0));
    const states = new Map();
    const out = await runSections({}, [a, b], BOUNDS, { onUpdate: (id, st) => states.set(id, st) });
    assert.equal(states.get("a").status, "login");
    assert.ok(out.loginLost.message.includes("session has expired"));
    assert.match(topSentence([a, b], states, BOUNDS), /^Your Salesforce session has expired\. Reload the Salesforce tab, then press Refresh\.$/);
  });

  await test("runner: after a newer reading starts, nothing from the old one is delivered", async () => {
    let current = true;
    const a = stubSection("a", "alpha", async () => { await new Promise((r) => setTimeout(r, 5)); return okResult(1); });
    const seen = [];
    const p = runSections({}, [a], BOUNDS, { onUpdate: (id, st) => seen.push(st.status), isCurrent: () => current });
    current = false;
    await p;
    assert.ok(!seen.includes("ok"), "the stale result is dropped");
  });

  await test("problems: plain words for no access, a lost connection, the request limit and an unknown object", () => {
    assert.match(plainProblem(err(403, "INSUFFICIENT_ACCESS"), { what: "deployments", needs: "the permission \"X\"" }).message, /^Salesforce did not let you read deployments\. You need the permission "X"\. Ask your Salesforce administrator\.$/);
    assert.match(plainProblem(new TypeError("Failed to fetch")).message, /connection to Salesforce was lost/);
    assert.match(plainProblem(err(403, "REQUEST_LIMIT_EXCEEDED")).message, /daily API request limit/);
    assert.match(plainProblem(err(400, "INVALID_TYPE", "sObject type 'X' is not supported")).message, /does not offer/);
    assert.equal(plainProblem(Object.assign(new SalesforceError("expired", { status: 401 }), { detail: "raw" })).login, true);
    assert.equal(plainProblem(err(500, "UNKNOWN", "boom")).raw, "boom");
  });

  // ---------- the answer at the top ----------

  const S = (id, short, one, many) => ({ id, title: short, short, noun: [one, many] });
  const SECS = [S("flows", "flows", "flow", "flows"), S("jobs", "background jobs", "background job", "background jobs"), S("loads", "data loads", "data load", "data loads"), S("deploys", "deployments", "deployment", "deployments")];
  const ok = (things, extra = {}) => ({ status: "ok", result: { things, headline: "", groups: [], info: [], caps: [], notChecked: [], csvRows: [], ...extra } });
  const bad = { status: "unreadable", problem: { message: "no", raw: "" } };
  const sentence = (...sts) => topSentence(SECS, new Map(SECS.map((s, i) => [s.id, sts[i]])), BOUNDS);

  await test("answer: the total and which sections failed", () => {
    assert.equal(sentence(ok(2), ok(0), ok(1), ok(0)), "3 things failed since yesterday, 12:00 AM: 2 flows and 1 data load.");
    assert.equal(sentence(ok(1), ok(0), ok(0), ok(0)), "1 thing failed since yesterday, 12:00 AM: 1 flow.");
    assert.equal(sentence(ok(1), ok(2), ok(3), ok(4)), "10 things failed since yesterday, 12:00 AM: 1 flow, 2 background jobs, 3 data loads and 4 deployments.");
    assert.equal(sentence(ok(0), ok(0), ok(0), ok(1)), "1 thing failed since yesterday, 12:00 AM: 1 deployment.");
  });

  await test("answer: nothing failed says what was checked; a part that could not be read is named and never counted clean", () => {
    assert.equal(sentence(ok(0), ok(0), ok(0), ok(0)), "Nothing failed since yesterday, 12:00 AM. We checked flows, background jobs, data loads and deployments.");
    assert.equal(sentence(ok(2), ok(0), ok(1), bad), "3 things failed since yesterday, 12:00 AM: 2 flows and 1 data load. We could not check deployments.");
    assert.equal(sentence(ok(0), ok(0), ok(0), bad), "We found nothing that failed since yesterday, 12:00 AM in flows, background jobs and data loads. We could not check deployments.");
    assert.equal(sentence(bad, ok(0), bad, ok(0)), "We found nothing that failed since yesterday, 12:00 AM in background jobs and deployments. We could not check flows and data loads.");
    assert.equal(sentence(bad, bad, bad, bad), "We could not check flows, background jobs, data loads and deployments.");
    assert.equal(sentence(bad, bad, bad, ok(1)), "1 thing failed since yesterday, 12:00 AM: 1 deployment. We could not check flows, background jobs and data loads.");
    assert.ok(!/Nothing failed/.test(sentence(ok(0), ok(0), ok(0), bad)));
  });

  await test("answer: a partly read section, a cut-short list and a section still being read are all said", () => {
    assert.match(sentence(ok(1), ok(0, { notChecked: ["scheduled jobs"] }), ok(0), ok(0)), /^1 thing failed since yesterday, 12:00 AM: 1 flow\. We could not check scheduled jobs\.$/);
    assert.match(sentence(ok(1, { caps: ["cut"] }), ok(0), ok(0), ok(0)), /Some lists were cut short, so the real numbers may be higher\.$/);
    const pending = { status: "pending" };
    assert.equal(sentence(ok(2), pending, pending, ok(0)), "Still checking: 2 of 4 done. So far 2 things failed since yesterday, 12:00 AM: 2 flows.");
    assert.equal(sentence(pending, pending, pending, pending), "Still checking: 0 of 4 done.");
    const t = tally(SECS, new Map(SECS.map((s) => [s.id, ok(0)])));
    assert.equal(t.total, 0);
    assert.equal(joinWords(["a", "b", "c"]), "a, b and c");
    assert.equal(countOf(1, ["flow", "flows"]), "1 flow");
  });

  await test("answer: other periods read naturally and the per-section headline and tone follow the data", () => {
    const b = periodBounds("24h", new Date(NOW), "", "UTC");
    assert.equal(topSentence(SECS, new Map(SECS.map((s) => [s.id, ok(0)])), b), "Nothing failed in the last 24 hours. We checked flows, background jobs, data loads and deployments.");
    assert.equal(sectionTone(ok(1)), "failed");
    assert.equal(sectionTone(ok(0)), "clean");
    assert.equal(sectionTone(bad), "unreadable");
    assert.equal(sectionTone({ status: "pending" }), "pending");
    assert.match(sectionHeadline(SECS[3], bad), /^We could not check deployments\. no$/);
    assert.equal(sectionHeadline(SECS[0], { status: "pending" }), "Checking...");
  });

  // ---------- copied text and CSV ----------

  const realStates = async () => {
    const api = demoApi("failures", new Date(NOW));
    const states = new Map();
    await runSections(api, SECTIONS, { from: NOW - 3 * 86400000, tz: "UTC", phrase: "since yesterday, 12:00 AM" }, { onUpdate: (id, st) => states.set(id, st) });
    return states;
  };

  await test("copy: the summary has the same facts as the page, the exact start and zone, and what it cannot see", async () => {
    const states = await realStates();
    const bounds = periodBounds("yesterday", new Date(NOW), "", "UTC");
    const text = summaryText(SECTIONS, states, bounds, { org: "Made-up org", readAt: NOW, tz: "UTC" });
    assert.match(text, /^What broke since yesterday, 12:00 AM\? \(Made-up org\)\nFrom 2026-12-08 12:00 AM until now\. Time zone: UTC\. Read at 2026-12-09 3:30 PM\./);
    assert.ok(text.includes(topSentence(SECTIONS, states, bounds)));
    for (const s of SECTIONS) assert.ok(text.includes(`${s.title}: `), s.title);
    assert.match(text, /Update Opportunity Stage \(4 times: first/);
    assert.match(text, /Insert Account/);
    assert.match(text, /Rows that failed: 2 of 3/);
    assert.match(text, /What this page cannot see:/);
    assert.match(text, /fault path/);
    assert.ok(!/<a |<b>|<script/.test(text), "no markup in the copied text");
    const none = summaryText(SECTIONS, new Map(SECTIONS.map((s) => [s.id, { status: "ok", result: { things: 0, headline: "None.", groups: [], info: [], caps: [], notChecked: [], csvRows: [] } }])), bounds, { tz: "UTC" });
    assert.ok(none.includes(SECTIONS[0].checked), "an empty section says what was checked");
  });

  await test("csv: one file per section, the header first, org text escaped for Excel", async () => {
    const states = await realStates();
    const flows = sectionCsv(flowsSection, states.get("flows"));
    assert.deepEqual(flows[0], flowsSection.csvHeader);
    assert.ok(flows.length > 1);
    for (const row of flows.slice(1)) assert.equal(row.length, flowsSection.csvHeader.length);
    for (const s of SECTIONS) {
      const st = states.get(s.id);
      if (st.status !== "ok") continue;
      for (const row of sectionCsv(s, st).slice(1)) assert.equal(row.length, s.csvHeader.length, s.id);
    }
    const csv = toCsv([["a"], ["=HYPERLINK(\"x\")"]]);
    assert.ok(csv.includes("'=HYPERLINK"), "a formula in org text is neutralised");
    assert.deepEqual(sectionCsv(deploysSection, bad), [deploysSection.csvHeader], "an unreadable section has a header and no rows");
  });

  // ---------- the demo goes through the real reads ----------

  await test("demo: failures of every kind, repeats, and a part that could not be read", async () => {
    const states = await realStates();
    for (const id of ["flows", "jobs", "loads", "deploys"]) assert.equal(states.get(id).status, "ok", id);
    assert.ok(states.get("flows").result.groups.some((g) => g.times >= 4), "a repeat");
    assert.ok(states.get("jobs").result.notChecked.includes("scheduled jobs"), "the scheduled jobs could not be read");
    assert.ok(states.get("loads").result.groups.length >= 2);
    assert.ok(states.get("deploys").result.groups.some((g) => g.only));
    const bounds = periodBounds("yesterday", new Date(NOW), "", "UTC");
    assert.match(topSentence(SECTIONS, states, bounds), /things failed since yesterday, 12:00 AM: .*flows.*background jobs.*data loads.*deployments\. We could not check scheduled jobs\.$/);
  });

  await test("demo: a second made-up org has unreadable sections and a third where nothing failed", async () => {
    assert.deepEqual(DEMO_KINDS.map((k) => k.value), ["failures", "unreadable", "quiet"]);
    const run2 = async (kind) => {
      const states = new Map();
      await runSections(demoApi(kind, new Date(NOW)), SECTIONS, { from: NOW - 3 * 86400000, tz: "UTC", phrase: "since yesterday, 12:00 AM" }, { onUpdate: (id, st) => states.set(id, st) });
      return states;
    };
    const un = await run2("unreadable");
    assert.equal(un.get("jobs").status, "unreadable");
    assert.equal(un.get("deploys").status, "unreadable");
    assert.equal(un.get("flows").status, "ok");
    assert.match(topSentence(SECTIONS, un, { phrase: "since yesterday, 12:00 AM" }), /We could not check background jobs and deployments\.$/);
    const quiet = await run2("quiet");
    for (const s of SECTIONS) assert.equal(sectionTone(quiet.get(s.id)), "clean", s.id);
    assert.equal(topSentence(SECTIONS, quiet, { phrase: "since yesterday, 12:00 AM" }), "Nothing failed since yesterday, 12:00 AM. We checked flows, background jobs, data loads and deployments.");
  });

  // ---------- read-only and registration ----------

  await test("read-only: the tool's files only GET, only SELECT, never write, never use HTML insertion or storage", () => {
    const dir = ext("tools", "what-broke");
    const files = readdirSync(dir).filter((f) => /\.(js|html|css)$/.test(f));
    assert.ok(files.length >= 11, `${files.length} files`);
    for (const f of files) {
      const text = readFileSync(path.join(dir, f), "utf-8");
      assert.ok(text.startsWith("// Copyright (c) 2026 Sean R Fulton") || text.includes("Copyright (c) 2026 Sean R Fulton"), `${f} has the licence comment`);
      const code = text.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.storage", "eval(", "XMLHttpRequest"]) assert.ok(!code.includes(bad), `${f} uses ${bad}`);
      assert.ok(!/method\s*:\s*["'`](POST|PUT|PATCH|DELETE)/i.test(code), `${f} sends a write`);
      assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT)\s+(INTO\s+)?[A-Z][A-Za-z]+\b/.test(code.replace(/"[^"]*"/g, "")), `${f} has DML`);
      assert.ok(!/api\.(post|patch|put|delete)\b/i.test(code), `${f} calls a write on the api`);
    }
    for (const q of [flowQuery(1), jobQuery(1), scheduledQuery(1), deployQuery(1)]) assert.match(q, /^SELECT /);
    const fetches = files.filter((f) => /\bfetch\(/.test(readFileSync(path.join(dir, f), "utf-8")));
    assert.deepEqual(fetches, ["what-broke.js"].filter((f) => false), "no file fetches directly; every read goes through SfApi");
  });

  await test("read-only: the page puts org text on the page only with textContent", () => {
    const page = read("tools/what-broke/what-broke.js");
    assert.ok(page.includes("textContent"), "el() sets text with textContent");
    assert.ok(/k === "text"\) n\.textContent = v/.test(page));
    assert.ok(!/\.html\s*=|\.innerText|document\.write/.test(page));
    assert.ok(!/(chrome\.|localStorage)/.test(page.replace(/\/\/.*$/gm, "").replace(/typeof chrome[^;]*/g, "").replace(/chrome\.(runtime\.getManifest|cookies)/g, "")), "nothing stored");
  });

  await test("registration: the tool is in the list right after user-access, with its page, feedback label and issue forms", () => {
    const ids = TOOLS.map((t) => t.id);
    assert.equal(ids[ids.indexOf("user-access") + 1], "what-broke");
    const t = TOOLS.find((x) => x.id === "what-broke");
    assert.equal(t.title, "What broke since yesterday?");
    assert.equal(t.page, "tools/what-broke/what-broke.html");
    assert.equal(t.group, undefined, "a normal tool, not a developer one");
    assert.equal(FEEDBACK_TOOLS.broke, "What broke since yesterday? (extension)");
    for (const f of ["bug.yml", "enhancement.yml"]) assert.ok(readFileSync(path.join(here, "..", "..", ".github", "ISSUE_TEMPLATE", f), "utf-8").includes("- What broke since yesterday? (extension)"), f);
    for (const f of ["what-broke.html", "what-broke.js", "what-broke-read.js"]) assert.ok(readdirSync(ext("tools", "what-broke")).includes(f), f);
    const html = read("tools/what-broke/what-broke.html");
    assert.ok(html.includes('id="feedback"'));
    assert.ok(read("tools/what-broke/what-broke.js").includes("FEEDBACK_TOOLS.broke"));
    const manifest = JSON.parse(read("manifest.json"));
    assert.ok(!JSON.stringify(manifest).includes("what-broke"), "no manifest change is needed");
  });

  await test("registration: the sections are a list of small modules and the page and sentence work from the list alone", () => {
    assert.deepEqual(SECTIONS.map((s) => s.id), ["flows", "jobs", "loads", "deploys"]);
    for (const s of SECTIONS) {
      for (const k of ["id", "title", "short", "noun", "checked", "cannotSee", "needs", "setupPath", "setupLabel", "csvHeader", "read"]) assert.ok(s[k] !== undefined, `${s.id}.${k}`);
      assert.match(s.setupPath, /^\/lightning\/setup\/[A-Za-z]+\/home$/);
      assert.equal(s.noun.length, 2);
    }
    const registry = read("tools/what-broke/what-broke-sections.js");
    assert.equal((registry.match(/^import /gm) || []).length, 4, "one import per section");
    for (const f of ["what-broke.js", "what-broke-logic.js", "what-broke-read.js"]) {
      const code = read(`tools/what-broke/${f}`).replace(/\/\/.*$/gm, "");
      assert.ok(!/what-broke-(flows|jobs|loads|deploys)/.test(code), `${f} does not name a section`);
    }
  });
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "What broke since yesterday?". Called from run_tests.mjs with its shared `test` function.
// All data is made up; the shapes are the ones a real developer org answered (issue 124).
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SalesforceError, SfApi, findSession } from "../shared/sfconn.js";
import { createConnector, CONNECT_FAILED_TEXT } from "../tools/what-broke/what-broke-connect.js";
import { toCsv } from "../shared/csv.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import {
  PERIODS, DEFAULT_PERIOD, periodBounds, formatClock, zonedToMs, soqlDate, htmlToText, plainProblem, tally, topSentence, sectionHeadline, sectionTone, TONE_LABEL,
  summaryText, sectionCsv, whenText, joinWords, countOf, readAtText, formatUtc, toneLabel, groupWhen, kindOf, TONE_LABEL_ATTENTION,
  versionInfo, decodeName, sectionNotes, csvFileName, csvComplete, csvButtonNote, apiVersionNote, SESSION_EXPIRED_TEXT,
} from "../tools/what-broke/what-broke-logic.js";
import { queryRows, runSections, inBatches } from "../tools/what-broke/what-broke-read.js";
import { SECTIONS } from "../tools/what-broke/what-broke-sections.js";
import { flowsSection, buildFlowResult, flowQuery, stripRunStamp, MAX_RUNS } from "../tools/what-broke/what-broke-flows.js";
import { jobsSection, buildJobResult, jobQuery, scheduledQuery, jobFailed } from "../tools/what-broke/what-broke-jobs.js";
import { loadsSection, buildLoadResult, loadFailed, listLoads, MAX_DETAILS, MAX_LIST_PAGES, DETAIL_AT_A_TIME } from "../tools/what-broke/what-broke-loads.js";
import { deploysSection, buildDeployResult, deployQuery, parseReason, reasonPath, DEPLOY_ID, MAX_REASONS, REASONS_AT_A_TIME } from "../tools/what-broke/what-broke-deploys.js";
import { useNewestVersion } from "../shared/sfconn.js";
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
    assert.match(utc.detail, /from Dec 8, 2026, 12:00 AM until now\. Time zone: UTC\./);
    assert.match(ny.detail, /Time zone: America\/New_York\./);
  });

  await test("what broke: the period is right around a clock change (a day of 23 or 25 hours)", () => {
    // Berlin ends summer time on 2026-10-25 (03:00 -> 02:00): that Sunday has 25 hours.
    const mon = new Date(Date.UTC(2026, 9, 26, 8, 0)); // Monday 09:00 in Berlin
    const b = periodBounds("yesterday", mon, "", "Europe/Berlin");
    assert.equal(b.from, Date.UTC(2026, 9, 24, 22, 0), "Sunday 00:00 in Berlin was still summer time (UTC+2)");
    assert.match(b.detail, /from Oct 25, 2026, 12:00 AM/);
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

  await test("what broke: a start before the year 2000, in the future or empty is refused with a plain sentence", () => {
    const now = new Date(Date.UTC(2026, 11, 9, 15, 30));
    for (const v of ["0001-01-01T00:00", "0099-06-01T10:00", "1999-12-31T23:59"]) {
      const b = periodBounds("custom", now, v, "UTC");
      assert.equal(b.ok, false, v);
      assert.equal(b.error, "Choose a start in the year 2000 or later.");
    }
    assert.equal(periodBounds("custom", now, "2000-01-01T00:00", "UTC").ok, true);
    assert.equal(periodBounds("custom", now, "2027-01-01T00:00", "UTC").error, "The start must be before now.");
    assert.match(periodBounds("custom", now, "", "UTC").error, /Choose a date and a time/);
  });

  await test("what broke: the Read at line asks for a new reading once the day has changed", () => {
    const at = Date.UTC(2026, 11, 9, 15, 30);
    assert.equal(readAtText(at, at + 3600000, "UTC"), "Read at Dec 9, 2026, 3:30 PM.");
    assert.match(readAtText(at, Date.UTC(2026, 11, 10, 0, 5), "UTC"), /^Read at Dec 9, 2026, 3:30 PM\. The day has changed since then: press Refresh for a new reading\.$/);
    // the day is the person's own: 23:30 UTC is already the next day in a zone ahead of UTC
    assert.match(readAtText(Date.UTC(2026, 11, 9, 23, 0), Date.UTC(2026, 11, 9, 23, 40), "Asia/Tokyo"), /^Read at Dec 10, 2026, 8:00 AM\.$/);
    assert.match(readAtText(Date.UTC(2026, 11, 9, 14, 0), Date.UTC(2026, 11, 9, 16, 0), "Asia/Tokyo"), /press Refresh/);
    assert.equal(readAtText(null, at, "UTC"), "");
    const page = read("tools/what-broke/what-broke.js");
    assert.ok(page.includes("readAtText(state.readAt"), "the page draws it");
    assert.ok(/setInterval\(drawReadAt/.test(page), "and keeps it up to date while the page stays open");
  });

  await test("what broke: tags in Salesforce's text become plain text, never HTML", () => {
    assert.equal(htmlToText(FLOW_LINK), "This error occurred when the flow tried to create records: REQUIRED_FIELD_MISSING: Required fields are missing: [Name]. You can look up ExceptionCode values in the SOAP API Developer Guide.");
    assert.equal(htmlToText("a<br>b<br/>c"), "a b c");
    assert.equal(htmlToText("<script>alert(1)</script>x"), "alert(1)x", "tags are gone; what is left is only ever shown as text");
    assert.equal(htmlToText("Tom &amp; Jerry &lt;b&gt; &quot;q&quot; &#39;s&#39; &#x41;"), "Tom & Jerry <b> \"q\" 's' A");
    assert.equal(htmlToText(null), "");
    assert.equal(htmlToText("  two\n\n lines "), "two lines");
    assert.equal(htmlToText("1 < 2"), "1 < 2", "a < that never closes is just a letter");
  });

  await test("what broke: only real tags are removed; a bare < or > and odd input are kept as text", () => {
    assert.equal(htmlToText("x < y and a > b <3"), "x < y and a > b <3");
    assert.equal(htmlToText("1<2>3"), "1<2>3");
    assert.equal(htmlToText("a <b> c"), "a <b> c", "a one-letter name with no closing half could be a placeholder: kept");
    assert.equal(htmlToText("a <b>c</b>"), "a c");
    assert.equal(htmlToText("<b>bold</b> and <i"), "bold and <i", "an unclosed tag is kept");
    assert.equal(htmlToText("<a title=\"x>y\">link</a>"), "link", "a > inside quotes does not end the tag");
    assert.equal(htmlToText("<a href='it's>t</a> z"), "<a href='it's>t z", "a tag that is not well formed stays; only its lone closing tag goes");
    assert.equal(htmlToText("<!-- note -->k"), "<!-- note -->k", "a comment is not on the list: kept as typed");
    assert.equal(htmlToText("<"), "<");
    assert.equal(htmlToText("<<b>>x"), "<<b>>x");
    assert.equal(htmlToText("<<span>>x"), "<>x", "a real tag inside odd text is still removed");
    assert.equal(htmlToText("&lt;b&gt; &amp;amp; &#60;"), "<b> &amp; <", "entities turn into letters once, after the tags");
    assert.equal(htmlToText("a<br>b</p>c<brx>d"), "a b c<brx>d", "a name that is not on the list stays");
    assert.equal(htmlToText("&bogus; &#99999999999;"), "&bogus; &#99999999999;");
    for (const unit of ["<a", "<a x='", "<a x=\"y>", "a < b ", "<a<b>"]) {
      const t0 = Date.now();
      const out = htmlToText(unit.repeat(100000) + ">");
      assert.ok(typeof out === "string");
      assert.ok(Date.now() - t0 < 2000, `a long odd text stays fast (${JSON.stringify(unit)}: ${Date.now() - t0} ms)`);
    }
  });

  const HTML_TABLE = [
    // [input, output]: org text that looks like a tag but is not, and real tags
    ["x<y>z", "x<y>z"],
    ["if (a<b) {return x>y;}", "if (a<b) {return x>y;}"],
    ["<Account.Name> missing", "<Account.Name> missing"],
    ["<a href='https://example.com/guide'>SOAP API Developer Guide</a>", "SOAP API Developer Guide"],
    ["see <a href=\"https://example.com/?a=1&b=2\" target=\"_blank\">the guide</a>.", "see the guide."],
    ["line one<br>line two<br/>three<br />four", "line one line two three four"],
    ["first</p><p>second", "first second"],
    ["<BR>x<Br>y", "x<Br>y"],
    ["<div class=\"a b\">text</div>", "text"],
    ["<Name> <Object> <Title> <Label> missing", "<Name> <Object> <Title> <Label> missing"],
    ["<title>x</title>", "<title>x</title>"],
    ["List<Account> and Map<Id, Account> and Map<Id, List<Account>>", "List<Account> and Map<Id, Account> and Map<Id, List<Account>>"],
    ["<b>", "<b>"],
    ["<i>", "<i>"],
    ["</b>", "</b>"],
    ["<b>bold</b>", "bold"],
    ["<i>x</i> <u>y</u>", "x y"],
    ["a <b && c> d", "a <b && c> d"],
    ["a<b c>d", "a<b c>d"],
    ["<a title=\"x>y\" href='z'>hi</a>", "hi"],
    ["<script>alert(1)</script>ok", "alert(1)ok"],
    ["<style>p{color:red}</style>", "p{color:red}"],
    ["&lt;b&gt;x&lt;/b&gt;", "<b>x</b>"],
    ["<spanx>t</spanx>", "<spanx>t</spanx>"],
    ["<span\nclass=x>t</span>", "t"],
    ["<span class=>t</span>", "<span class=>t"],
    ["x <= y and y >= z, 5 < 6 > 4", "x <= y and y >= z, 5 < 6 > 4"],
  ];
  await test("what broke: htmlToText removes known HTML tags only; text that only looks like a tag stays as typed (table)", () => {
    for (const [input, output] of HTML_TABLE) assert.equal(htmlToText(input), output, JSON.stringify(input));
  });

  await test("what broke: htmlToText stays fast on very long input of every odd kind", () => {
    for (const unit of ["<a x='", "<b ", "<", "<div ", "<a href=\"", "<span class=x ", "</a>", "<br>", "<p><b>"]) {
      const t0 = Date.now();
      const out = htmlToText(unit.repeat(150000) + "end");
      assert.ok(typeof out === "string");
      assert.ok(Date.now() - t0 < 3000, `${JSON.stringify(unit)}: ${Date.now() - t0} ms`);
    }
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
    assert.match(mixed.info[0], /for 1 run and from the label saved with the run for 1 run;/);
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
    assert.equal(q.lines[1][0], "State");
    assert.equal(q.lines[1][1], "Failed");
    assert.equal(q.lines[2][1], "ZZ made-up failure, Other message");
    const b = r.groups.find((g) => g.title === "ZZ_Batch");
    assert.deepEqual(b.lines.find((l) => l[0] === "Items with errors"), ["Items with errors", "2 of 10"]);
    assert.ok(r.groups.some((g) => g.title === "A future method"));
    assert.match(r.headline, /^3 background jobs failed: 3 Apex classes \(5 runs in all\)\.$/, "the same words as the answer at the top");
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
    assert.equal(sectionTone({ status: "ok", result: p }), "partial", "never shown as clean");
    const states = new Map([["jobs", { status: "ok", result: p }]]);
    assert.equal(topSentence([jobsSection], states, BOUNDS), "We found nothing that failed since yesterday, 12:00 AM, but we did not check everything. We could not check scheduled jobs.");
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
    assert.ok(r.gaps.some((c) => /1 load could not be read/.test(c)), "said as what it is, not as a cut");
    assert.deepEqual(r.caps, [], "unreadable loads are not a cut of the list");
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

  await test("loads: the list has no fixed order, and a full page cap only says some loads may be missing", async () => {
    const oldFirst = [loadListRow(loadId(3), 300), loadListRow(loadId(1), 10), loadListRow(loadId(2), 20)];
    const api = loadsApi({ list: oldFirst, pages: 1, detail: (id) => ({ id, numberRecordsProcessed: 1, numberRecordsFailed: 0, state: "JobComplete", operation: "insert", object: "Account" }) });
    const out = await listLoads(api, BOUNDS.from);
    assert.deepEqual(out.jobs.map((j) => j.id), [loadId(1), loadId(2), loadId(3)], "newest first whatever order it came in");
    const r = buildLoadResult([], new Map(), { listCapped: true });
    assert.match(r.caps[0], /so some loads in this period may be missing\.$/);
    assert.ok(!/older/i.test(r.caps[0]), "never says the missing ones are older");
  });

  await test("loads: an older-style (Classic, Bulk API 1.0) load that is Closed is read, said in plain words, and counted when rows failed", async () => {
    const api = loadsApi({
      list: [loadListRow(loadId(1), 30, { jobType: "Classic", state: "Closed", operation: "update", object: "Opportunity" })],
      detail: (id) => ({ id, jobType: "Classic", state: "Closed", numberRecordsProcessed: 40, numberRecordsFailed: 3, operation: "update", object: "Opportunity", createdById: "005000000000001AAA" }),
    });
    const r = await loadsSection.read(api, BOUNDS);
    assert.equal(r.things, 1);
    const g = r.groups[0];
    assert.match(g.lines.find((l) => l[0] === "State")[1], /^Finished \(Salesforce says "Closed" even when some rows were refused\)$/);
    assert.equal(g.lines.find((l) => l[0] === "Bulk API")[1], "1.0 (older style)");
    assert.ok(!loadsSection.cannotSee.some((c) => /1\.0 loads .*may not be listed/.test(c)), "the untrue sentence is gone");
    assert.match(loadsSection.checked, /1\.0/);
    const quiet = buildLoadResult([{ id: loadId(1), jobType: "Classic", state: "Closed", numberRecordsProcessed: 4, numberRecordsFailed: 0, operation: "insert", object: "Lead", _when: NOW }], new Map());
    assert.equal(quiet.things, 0, "closed with no failed rows is not a failure");
  });

  await test("loads: exports (query, queryAll) are not data loads: never read, never counted in the loads checked", async () => {
    const list = [loadListRow(loadId(1), 10), loadListRow(loadId(2), 20, { operation: "query" }), loadListRow(loadId(3), 30, { operation: "queryAll" })];
    const api = loadsApi({ list, detail: (id) => ({ id, numberRecordsProcessed: 5, numberRecordsFailed: 0, state: "JobComplete", operation: "insert", object: "Account" }) });
    const r = await loadsSection.read(api, BOUNDS);
    assert.equal(api.urls.filter((u) => /jobs\/ingest\/750/.test(u)).length, 1, "only the load's detail is read");
    assert.match(r.headline, /^No data load failed\. 1 load was checked\.$/);
    assert.ok(loadsSection.cannotSee.some((c) => /Exports .* not data loads/.test(c)));
    const out = await listLoads(loadsApi({ list, detail: () => ({}) }), BOUNDS.from);
    assert.equal(out.exports, 2);
    assert.match(buildLoadResult([{ id: loadId(1), numberRecordsProcessed: 3, numberRecordsFailed: 1, state: "JobComplete", operation: "insert", object: "Account", _when: NOW }], new Map(), { exports: 2 }).caveats.join(" "), /2 exports \(queries\) in this period were left out, because they are not data loads\./);
  });

  await test("loads: the CSV holds the state in words, the Bulk API and what Salesforce says", () => {
    const r = buildLoadResult([{ id: loadId(1), numberRecordsProcessed: 3, numberRecordsFailed: 2, state: "Failed", operation: "insert", object: "Account", errorMessage: "ZZ <b>bad</b> file", _when: NOW }], new Map());
    assert.equal(r.csvRows[0].length, loadsSection.csvHeader.length);
    assert.deepEqual(r.csvRows[0].slice(6), ["Failed", "2.0", "ZZ bad file"]);
    const hdr = loadsSection.csvHeader;
    for (const [label] of r.groups[0].lines) assert.ok(["Object", "What it did", "Started by", "Rows processed", "Rows that failed", "Bulk API", "State", "Salesforce says"].includes(label), label);
    assert.ok(hdr.includes("Salesforce says") && hdr.includes("State") && hdr.includes("Bulk API"));
  });

  await test("jobs: the CSV holds every fact the page shows (run under, items with errors, a scheduled job's state)", () => {
    const rows = [jobRow(1, { ApexClass: { Name: "ZZ_Batch" }, JobType: "BatchApex", Status: "Completed", NumberOfErrors: 2, TotalJobItems: 10, ExtendedStatus: "ZZ boom", CreatedBy: { Name: "Pat Example" } })];
    const cron = [{ Id: "08e000000000001", CronJobDetail: { Name: "ZZ Nightly" }, State: "ERROR", NextFireTime: null, PreviousFireTime: iso(NOW - 3600000), CreatedDate: iso(NOW - 99999999) }];
    const r = buildJobResult(rows, cron, { tz: "UTC" });
    const h = jobsSection.csvHeader;
    for (const row of r.csvRows) assert.equal(row.length, h.length);
    const job = r.csvRows.find((x) => x[0] === "ZZ_Batch");
    const col = (row, name) => row[h.indexOf(name)];
    assert.equal(col(job, "Items with errors"), "2 of 10");
    assert.equal(col(job, "Run under"), "Pat Example");
    assert.equal(col(job, "Salesforce says"), "ZZ boom");
    assert.equal(col(job, "Kind"), "Batch");
    const sch = r.csvRows.find((x) => /ZZ Nightly/.test(x[0]));
    assert.equal(col(sch, "Kind"), "Scheduled job");
    assert.equal(col(sch, "State"), "Error: Salesforce stopped running it");
    assert.equal(col(sch, "Last ran (UTC)"), formatUtc(NOW - 3600000));
    assert.equal(col(sch, "Next run (UTC)"), "");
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
    assert.match(check.title, /^Validation \(check only\) by Pat Example: 3 failed tests, \d{4}-\d\d-\d\d \d+:\d\d [AP]M$/);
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

  const compFail = (n, over = {}) => ({ componentType: "ApexClass", fullName: `ZZ_Class${n}`, lineNumber: n, problem: `Problem ${n}`, problemType: "Error", ...over });
  const testFail = (n) => ({ name: `ZZ_Test${n}`, methodName: "run", message: `Assertion ${n} failed`, stackTrace: "Class.ZZ_Test.run: line 1" });
  const resultBody = (comps, tests = [], cov = [], extra = {}) => ({ deployResult: { id: "0Af000000000001", numberTestErrors: tests.length, numberTestsTotal: 9, details: { componentFailures: comps, runTestResult: { failures: tests, codeCoverageWarnings: cov } }, ...extra } });
  const reasonApi = (answer, extra = []) => fakeApi([
    [(u) => /\/metadata\/deployRequest\//.test(u), (url) => answer(url.pathname.split("/").pop(), url)],
    [(u, q) => /\/tooling\/query/.test(u) && /FROM DeployRequest/.test(q), (url, q) => rec(extra)],
  ]);

  await test("deployments: what went wrong is read from the deployment's own result and shown as text, five at a time", async () => {
    const body = resultBody([1, 2, 3, 4, 5, 6, 7].map((n) => compFail(n)), [testFail(1), testFail(2)], [{ name: "ZZ_Low", message: "Coverage is 40%" }]);
    const rows = [deployRow(1, { ChangeSetName: "ZZ Spring set" })];
    const api = reasonApi(() => body, rows);
    const r = await deploysSection.read(api, BOUNDS);
    const get = api.urls.find((u) => /deployRequest/.test(u));
    assert.equal(get, `/services/data/v67.0/metadata/deployRequest/${rows[0].Id}?includeDetails=true`);
    const g = r.groups[0];
    const comps = g.lines.filter((l) => l[0] === "Component problem");
    assert.equal(comps.length, 5, "the first five");
    assert.equal(comps[0][1], "ApexClass ZZ_Class1 line 1: Problem 1");
    assert.deepEqual(g.lines.find((l) => l[0] === "Component problems"), ["Component problems", "and 2 more"]);
    assert.equal(g.lines.filter((l) => l[0] === "Failed test").length, 2);
    assert.equal(g.lines.some((l) => l[0] === "Failed tests"), false, "no 'and N more' when all are shown");
    assert.deepEqual(g.lines.find((l) => l[0] === "Coverage warning"), ["Coverage warning", "ZZ_Low: Coverage is 40%"]);
    assert.deepEqual(g.lines.find((l) => l[0] === "Change set"), ["Change set", "ZZ Spring set"]);
    assert.deepEqual(g.lines.find((l) => l[0] === "Deployment Id"), ["Deployment Id", rows[0].Id]);
    assert.match(g.title, /^Deployment by Pat Example \(change set ZZ Spring set\): ZZ_Class1 and 6 more, /);
    assert.match(deployQuery(1), /SELECT Id, Status, CheckOnly, ChangeSetName,/);
  });

  await test("deployments: the copied summary has the first problem and the number of others; the CSV has every one", async () => {
    const body = resultBody([1, 2, 3, 4, 5, 6, 7].map((n) => compFail(n)), [testFail(1), testFail(2), testFail(3)]);
    const r = await deploysSection.read(reasonApi(() => body, [deployRow(1)]), BOUNDS);
    const brief = r.groups[0].summaryLines;
    assert.deepEqual(brief.filter((l) => l[0] === "Component problem"), [["Component problem", "ApexClass ZZ_Class1 line 1: Problem 1 (and 6 more)"]]);
    assert.deepEqual(brief.filter((l) => l[0] === "Failed test"), [["Failed test", "ZZ_Test1.run: Assertion 1 failed (and 2 more)"]]);
    const states = new Map([["deploys", { status: "ok", result: r }]]);
    const text = summaryText([deploysSection], states, BOUNDS, { tz: "UTC" });
    assert.match(text, /Component problem: ApexClass ZZ_Class1 line 1: Problem 1 \(and 6 more\)/);
    assert.ok(!text.includes("Problem 2"), "the summary is short");
    const row = r.csvRows[0];
    const h = deploysSection.csvHeader;
    assert.equal(row.length, h.length);
    assert.equal(row[h.indexOf("Component problems")].split("\n").length, 7, "the CSV lists them all");
    assert.equal(row[h.indexOf("Failed tests")].split("\n").length, 3);
    assert.equal(row[h.indexOf("Deployment Id")], deployRow(1).Id);
    assert.equal(row[h.indexOf("Components in all")], 1);
    assert.equal(row[h.indexOf("Reason")], "");
  });

  await test("deployments: real examples read from a developer org come out as plain sentences", () => {
    const p = parseReason({ deployResult: { details: { componentFailures: [
      { componentType: "ApexClass", fullName: "ZZ_DoesNotCompile", lineNumber: 1, problem: "Illegal assignment from String to Integer" },
      { componentType: "CustomObjectTranslation", fullName: "Lead-fr", lineNumber: 3, problem: "Invalid picklist value: AU01 in field: Country__c" },
      { componentType: "CustomObjectTranslation", fullName: "Lead-fr", lineNumber: 3, problem: "Invalid picklist value: AU02 in field: Country__c" },
    ], runTestResult: {} } } });
    assert.deepEqual(p.components, [
      "ApexClass ZZ_DoesNotCompile line 1: Illegal assignment from String to Integer",
      "CustomObjectTranslation Lead-fr line 3: Invalid picklist value: AU01 in field: Country__c",
      "CustomObjectTranslation Lead-fr line 3: Invalid picklist value: AU02 in field: Country__c",
    ]);
    // one failure as an object, no line, no details at all, markup in the text
    assert.deepEqual(parseReason(resultBody(compFail(1, { lineNumber: 0, problem: "<b>Bad</b> <script>x</script>" }))).components, ["ApexClass ZZ_Class1: Bad x"]);
    assert.equal(parseReason({ deployResult: {} }).totalComponents, 0);
    assert.equal(parseReason(null).totalTests, 0);
    assert.ok(parseReason(resultBody([compFail(1, { problem: "x".repeat(5000) })])).components[0].length < 500, "a very long text is cut");
    assert.equal(parseReason({ deployResult: { errorMessage: "ZZ <i>whole</i> failure" } }).says, "ZZ whole failure");
  });

  await test("deployments: a reason that cannot be read is said so, on its own; the others still show; a lost login stops the section", async () => {
    const rows = [deployRow(1), deployRow(2), deployRow(3)];
    const api = reasonApi((id) => (id === rows[1].Id ? err(404, "NOT_FOUND") : resultBody([compFail(1)])), rows);
    const r = await deploysSection.read(api, BOUNDS);
    assert.equal(r.things, 3);
    assert.ok(r.groups[0].lines.some((l) => l[0] === "Component problem"));
    const bad = r.groups[1].lines.find((l) => l[0] === "What went wrong");
    assert.equal(bad[1], "The reason could not be read (Salesforce no longer has it). Open the deployment in Setup for the details.");
    assert.ok(!/could not be read/.test(r.headline), "said once, in the notes, not also in the headline");
    assert.ok(r.gaps.some((g) => /The reason could not be read for 1 deployment;/.test(g)));
    assert.match(r.csvRows[1][deploysSection.csvHeader.indexOf("Reason")], /^could not be read/);
    const denied = await deploysSection.read(reasonApi(() => err(403, "INSUFFICIENT_ACCESS"), rows), BOUNDS);
    assert.match(denied.groups[0].lines.find((l) => l[0] === "What went wrong")[1], /Salesforce did not let you read it/);
    const lost = reasonApi(() => new SalesforceError("expired", { status: 401 }), rows);
    await assert.rejects(() => deploysSection.read(lost, BOUNDS), (e) => e.status === 401);
    const empty = await deploysSection.read(reasonApi(() => resultBody([]), [deployRow(1)]), BOUNDS);
    assert.match(empty.groups[0].lines.find((l) => l[0] === "What went wrong")[1], /listed no component, test or coverage problem/);
  });

  await test("deployments: only the newest 20, three at a time, and only from a strict Id; the address is built from nothing else", async () => {
    const rows = Array.from({ length: 25 }, (_, i) => deployRow(i + 1));
    const api = reasonApi(() => resultBody([compFail(1)]), rows);
    const r = await deploysSection.read(api, BOUNDS);
    assert.equal(api.urls.filter((u) => /deployRequest/.test(u)).length, MAX_REASONS);
    assert.equal(MAX_REASONS, 20);
    assert.ok(api.maxInFlight <= REASONS_AT_A_TIME, `saw ${api.maxInFlight} at a time`);
    assert.ok(!/Reasons were read/.test(r.headline), "said once, in the notes, not also in the headline");
    assert.ok(r.gaps.some((g) => /Reasons were read for the newest 20 deployments only/.test(g)));
    assert.ok(!r.groups[24].lines.some((l) => l[0] === "Component problem"), "the 21st shows counts only");
    assert.equal(DEPLOY_ID.test("0Af000000000001"), true);
    assert.equal(DEPLOY_ID.test("0Af000000000001AAA"), true);
    for (const bad of ["", "0Af", "0Af000000000001/../x", "0Af0000000000?x=1", "../0Af000000000001", "0Af000000000001\n", "01p000000000001", "0Af0000000000011"]) assert.equal(DEPLOY_ID.test(bad), false, bad);
    assert.equal(reasonPath("67.0", "0Af000000000001"), "/services/data/v67.0/metadata/deployRequest/0Af000000000001?includeDetails=true");
    const odd = reasonApi(() => resultBody([compFail(1)]), [deployRow(1, { Id: "0Af../../../query?q=x" })]);
    const o = await deploysSection.read(odd, BOUNDS);
    assert.equal(odd.urls.filter((u) => /deployRequest/.test(u)).length, 0, "an Id that does not match is never put in an address");
    assert.match(o.groups[0].lines.find((l) => l[0] === "What went wrong")[1], /could not be read/);
  });

  await test("deployments: a deployment that passed is never fetched, and the cannot-see lines are true to what is read", () => {
    assert.match(deployQuery(1), /Status IN \('Failed', 'SucceededPartial', 'Canceled'\)/, "Succeeded is never selected");
    assert.ok(!/Salesforce gave no error text/.test(deploysSection.cannotSee.join(" ")), "the old untrue line is gone");
    assert.ok(deploysSection.cannotSee.some((c) => /newest 20/.test(c)));
    const src = read("tools/what-broke/what-broke-deploys.js").replace(/\/\/.*$/gm, "");
    assert.ok(!/api\.(post|patch|put|delete)\b|method\s*:/i.test(src), "reads only");
  });

  // ---------- the read helpers and the runner ----------

  await test("read: the org's newest API version is asked for once, before any section reads", async () => {
    const seen = [];
    const api = fakeApi([
      [(u) => /^\/services\/data\/?$/.test(u.split("?")[0]), [{ version: "66.0" }, { version: "68.0" }]],
      [(u) => /\/query\//.test(u), (url) => { seen.push(url.pathname); return rec([]); }],
    ]);
    const mk = (id) => ({ id, title: id, short: id, noun: [id, id], checked: "x", cannotSee: [], csvHeader: ["a"], read: async (a) => { await a.get(`/services/data/v${a.apiVersion}/query/?q=x`); return { things: 0, headline: "", groups: [], info: [], caps: [], notChecked: [], csvRows: [] }; } });
    await runSections(api, [mk("a"), mk("b")], BOUNDS);
    assert.equal(api.urls.filter((u) => /^\/services\/data\/?$/.test(u)).length, 1, "asked once");
    assert.equal(api.urls[0], "/services/data/", "before any section");
    assert.deepEqual(seen, ["/services/data/v68.0/query/", "/services/data/v68.0/query/"]);
    await runSections(api, [mk("a")], BOUNDS);
    assert.equal(api.urls.filter((u) => /^\/services\/data\/?$/.test(u)).length, 1, "and not again on a refresh");
    assert.equal(typeof useNewestVersion, "function");
  });

  await test("page: a refresh with a start that cannot be used clears the old reading instead of leaving it on screen", () => {
    const page = read("tools/what-broke/what-broke.js");
    const fn = /function clearReading\([\s\S]*?\r?\n}\r?\n/.exec(page)?.[0] || "";
    for (const bit of ["state.run++", "state.states = new Map()", "state.bounds = null", '$("#periodLine").textContent = ""', '$("#sections").replaceChildren()', "showError(message, raw)"]) assert.ok(fn.includes(bit), bit);
    assert.match(page, /if \(!bounds\.ok\) \{ clearReading\(bounds\.error\); return; \}/);
  });

  // ---------- (the helpers below) ----------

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
    assert.match(topSentence([a, b], states, BOUNDS), /^We found nothing that failed since yesterday, 12:00 AM in beta. Your Salesforce session expired, so we could not check alpha. Reload the Salesforce tab, then press Refresh.$/);
    const all = new Map([["a", states.get("a")], ["b", { status: "login", problem: states.get("a").problem }]]);
    assert.equal(topSentence([a, b], all, BOUNDS), SESSION_EXPIRED_TEXT, "every section lost the login: the one message");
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
    assert.match(plainProblem(err(400, "INVALID_TYPE", "sObject type 'X' is not supported")).message, /not available to this login or in this version of the Salesforce API/);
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

  // ---------- a list that was only partly checked is never called clean (issue 124) ----------

  const loads400 = (extra = {}) => buildLoadResult([], new Map(), { inPeriod: 400, checked: 100, ...extra });
  const partialOk = (things = 0, extra = {}) => ({ status: "ok", result: { things, headline: "No flow ended in an error.", groups: [], info: [], caps: ["Cut."], notChecked: [], csvRows: [], ...extra } });
  const lostLogin = { status: "login", problem: { message: SESSION_EXPIRED_TEXT, raw: "INVALID_SESSION_ID" } };
  const FAILS = /\bnothing failed|\bno [a-z ]+ (failed|ended in an error)\b/i;

  await test("partial: 100 of 400 data loads checked, none failed: the sentence, badge and headline say it was not everything", () => {
    const r = loads400();
    assert.equal(r.things, 0);
    assert.equal(r.coverage, "the newest 100 of 400 data loads");
    const st = { status: "ok", result: r };
    assert.equal(sectionTone(st), "partial");
    assert.equal(TONE_LABEL.partial, "Not fully checked");
    assert.equal(sectionHeadline(loadsSection, st), "No failure found in the newest 100 of 400 data loads.");
    const sec = (id, short) => ({ id, short, title: short, noun: [short, short] });
    const four = [sec("flows", "flows"), sec("jobs", "background jobs"), loadsSection, sec("deploys", "deployments")];
    const states = new Map([["flows", ok(0)], ["jobs", ok(0)], ["loads", st], ["deploys", ok(0)]]);
    const b = periodBounds("7d", new Date(NOW), "", "UTC");
    assert.equal(topSentence(four, states, b), "We found nothing that failed in the last 7 days, but we did not check everything: only the newest 100 of 400 data loads were checked. We checked flows, background jobs and deployments in full.");
  });

  await test("partial: combined with a failure, an unreadable section, another partly checked kind and a lost login", () => {
    const sec = (id, short) => ({ id, short, title: short, noun: [short.slice(0, -1), short] });
    const secs = [sec("flows", "flows"), sec("jobs", "background jobs"), { ...loadsSection, noun: ["data load", "data loads"] }, sec("deploys", "deployments")];
    const run = (...sts) => topSentence(secs, new Map(secs.map((s, i) => [s.id, sts[i]])), BOUNDS);
    const L = { status: "ok", result: loads400() };
    assert.equal(run(ok(2), ok(0), L, ok(0)), "2 things failed since yesterday, 12:00 AM: 2 flows. We did not check everything: only the newest 100 of 400 data loads were checked.");
    assert.equal(run(ok(0), ok(0), L, bad), "We found nothing that failed since yesterday, 12:00 AM, but we did not check everything: only the newest 100 of 400 data loads were checked. We checked flows and background jobs in full. We could not check deployments.");
    const J = partialOk(0, { caps: ["Only the newest 200 scheduled jobs were read."] });
    assert.equal(run(ok(0), J, L, ok(0)), "We found nothing that failed since yesterday, 12:00 AM, but we did not check everything: background jobs were only partly checked and only the newest 100 of 400 data loads were checked. We checked flows and deployments in full.");
    assert.equal(run(ok(0), ok(0), L, lostLogin), "We found nothing that failed since yesterday, 12:00 AM, but we did not check everything: only the newest 100 of 400 data loads were checked. We checked flows and background jobs in full. Your Salesforce session expired, so we could not check deployments. Reload the Salesforce tab, then press Refresh.");
    // the only sections that are partial through a part that could not be read: named once, never clean
    assert.equal(run(ok(0), ok(0, { notChecked: ["scheduled jobs"] }), ok(0), ok(0)), "We found nothing that failed since yesterday, 12:00 AM, but we did not check everything. We checked flows, data loads and deployments in full. We could not check scheduled jobs.");
    // a cap on a section that DID find failures keeps the old sentence about higher numbers
    assert.match(run(ok(1, { caps: ["cut"] }), ok(0), ok(0), ok(0)), /Some lists were cut short, so the real numbers may be higher\.$/);
  });

  await test("partial: every way a data load list can be partly checked is called partly checked", () => {
    const cases = [
      [{ inPeriod: 400, checked: 100 }, "the newest 100 of 400 data loads"],
      [{ inPeriod: 400, checked: 100, listCapped: true }, "the newest 100 of at least 400 data loads"],
      [{ inPeriod: 100, checked: 97, couldNotRead: 3 }, "97 of 100 data loads"],
      [{ inPeriod: 100, checked: 100, listCapped: true }, "the 100 data loads that were listed"],
      [{ inPeriod: 120, checked: 90, couldNotRead: 10 }, "90 of the newest 100 data loads (120 in all)"],
    ];
    for (const [opts, cover] of cases) {
      const st = { status: "ok", result: buildLoadResult([], new Map(), opts) };
      assert.equal(sectionTone(st), "partial", JSON.stringify(opts));
      assert.equal(sectionHeadline(loadsSection, st), `No failure found in ${cover}.`, JSON.stringify(opts));
      assert.ok(!FAILS.test(sectionHeadline(loadsSection, st)));
    }
    // fully read: clean, with the section's own sentence
    const full = { status: "ok", result: buildLoadResult([], new Map(), { inPeriod: 5, checked: 5 }) };
    assert.equal(sectionTone(full), "clean");
    assert.equal(sectionHeadline(loadsSection, full), "No data load failed. 5 loads were checked.");
    // only the scheduled jobs could not be read
    const j = { status: "ok", result: buildJobResult([], [], { scheduledFailed: true }) };
    assert.equal(sectionTone(j), "partial");
    assert.equal(sectionHeadline(jobsSection, j), "No failure found, but scheduled jobs could not be checked.");
    // the scheduled list was cut with nothing in the rows that failed
    const c = { status: "ok", result: buildJobResult([], [], { scheduledCapped: true }) };
    assert.equal(sectionTone(c), "partial");
    assert.equal(sectionHeadline(jobsSection, c), "No failure found in what was read, but the list was cut short.");
    // a partly read section that DID find failures is a failure, with its own headline
    assert.equal(sectionTone({ status: "ok", result: loads400({ inPeriod: 400 }) }), "partial");
  });

  await test("partial: still checking does not call anything partial clean either", () => {
    const pending = { status: "pending" };
    const L = { status: "ok", result: loads400() };
    const s = topSentence(SECS, new Map(SECS.map((x, i) => [x.id, [ok(0), pending, L, pending][i]])), BOUNDS);
    assert.equal(s, "Still checking: 2 of 4 done. We have not checked everything so far: only the newest 100 of 400 data loads were checked.");
    assert.ok(!FAILS.test(s));
    assert.equal(topSentence(SECS, new Map(SECS.map((x, i) => [x.id, [ok(1), pending, L, pending][i]])), BOUNDS), "Still checking: 2 of 4 done. So far 1 thing failed since yesterday, 12:00 AM: 1 flow. We have not checked everything so far: only the newest 100 of 400 data loads were checked.");
    assert.equal(sectionHeadline(loadsSection, pending), "Checking...");
  });

  await test("login: one section lost the login and the others were read: what was found comes first, then the expiry and what was not checked", () => {
    const run = (...sts) => topSentence(SECS, new Map(SECS.map((s, i) => [s.id, sts[i]])), BOUNDS);
    assert.equal(run(ok(2), lostLogin, ok(0), ok(1)), "3 things failed since yesterday, 12:00 AM: 2 flows and 1 deployment. Your Salesforce session expired, so we could not check background jobs. Reload the Salesforce tab, then press Refresh.");
    assert.equal(run(ok(0), lostLogin, ok(0), ok(0)), "We found nothing that failed since yesterday, 12:00 AM in flows, data loads and deployments. Your Salesforce session expired, so we could not check background jobs. Reload the Salesforce tab, then press Refresh.");
    assert.equal(run(lostLogin, lostLogin, ok(1), bad), "1 thing failed since yesterday, 12:00 AM: 1 data load. We could not check deployments. Your Salesforce session expired, so we could not check flows and background jobs. Reload the Salesforce tab, then press Refresh.");
    assert.equal(run(ok(1), lostLogin, { status: "pending" }, ok(0)), "Still checking: 3 of 4 done. So far 1 thing failed since yesterday, 12:00 AM: 1 flow. Your Salesforce session expired, so we could not check background jobs. Reload the Salesforce tab, then press Refresh.");
    // every section lost it: the one message, said once
    assert.equal(run(lostLogin, lostLogin, lostLogin, lostLogin), SESSION_EXPIRED_TEXT);
    // each section keeps its own clear state
    assert.equal(sectionTone(lostLogin), "unreadable");
    assert.equal(sectionHeadline(SECS[1], lostLogin), "Not checked: the Salesforce session has expired.");
    const page = read("tools/what-broke/what-broke.js");
    assert.doesNotMatch(page, /showError\(loginLost/, "the expiry is not said again in the error box");
  });

  await test("partial: copied summary and CSV say the same as the page", () => {
    const L = { status: "ok", result: loads400() };
    const secs = [{ ...loadsSection, noun: ["data load", "data loads"] }];
    const states = new Map([["loads", L]]);
    const text = summaryText(secs, states, { ...BOUNDS }, { tz: "UTC" });
    assert.ok(text.includes(topSentence(secs, states, BOUNDS)));
    assert.ok(text.includes("Data loads: No failure found in the newest 100 of 400 data loads."));
    assert.ok(!FAILS.test(text), text);
    assert.ok(!text.includes(loadsSection.checked), "no \"we checked ...\" line for a list that was only partly read");
    assert.match(text, /Cut short: 400 loads ran in this period\. Only the newest 100 were checked/);
    const csv = toCsv(sectionCsv(loadsSection, L));
    assert.match(csv, /Note: Cut short: 400 loads ran in this period/);
    assert.ok(!FAILS.test(csv), csv);
    assert.match(csvFileName(loadsSection, L, "x"), /-not-complete\.csv$/);
  });

  await test("partial: for EVERY registered section, caps (or notChecked) with 0 things never gives a 'nothing failed' sentence, badge, headline, copy or CSV", () => {
    assert.ok(SECTIONS.length >= 4);
    for (const s of SECTIONS) {
      for (const [label, extra] of [["caps", { caps: ["Only the newest 5 were read."] }], ["notChecked", { notChecked: ["a part"] }], ["both", { caps: ["Only the newest 5 were read."], notChecked: ["a part"] }]]) {
        // the section's own module may well say "No X failed": the frame must not let that through
        const result = { things: 0, headline: `No ${s.noun[0]} failed. Nothing failed here.`, groups: [], info: [], csvRows: [], ...{ caps: [], notChecked: [] }, ...extra };
        const st = { status: "ok", result };
        const states = new Map(SECTIONS.map((x) => [x.id, x.id === s.id ? st : ok(0)]));
        const where = `${s.id}/${label}`;
        const first = topSentence(SECTIONS, states, BOUNDS);
        assert.ok(!FAILS.test(first), `${where}: ${first}`);
        assert.ok(first.startsWith("We found nothing that failed"), `${where}: ${first}`);
        assert.ok(/did not check everything/.test(first), `${where}: ${first}`);
        assert.notEqual(sectionTone(st), "clean", where);
        assert.equal(TONE_LABEL[sectionTone(st)], "Not fully checked", where);
        assert.equal(toneLabel(s, sectionTone(st)), "Not fully checked", where);
        const head = sectionHeadline(s, st);
        assert.ok(!FAILS.test(head) && (s.kind === "attention" ? /^Nothing found that needs attention/ : /^No failure found/).test(head), `${where}: ${head}`);
        const text = summaryText(SECTIONS, states, BOUNDS, { tz: "UTC" });
        const mine = text.split("\n").filter((l) => l.startsWith(`${s.title}:`)).join("\n");
        assert.ok(!FAILS.test(mine), `${where}: ${mine}`);
        assert.ok(!FAILS.test(first) && !text.includes("Here."), where);
        assert.ok(!FAILS.test(toCsv(sectionCsv(s, st))), where);
        // while the others are still being read
        const pend = new Map(SECTIONS.map((x) => [x.id, x.id === s.id ? st : { status: "pending" }]));
        assert.ok(!FAILS.test(topSentence(SECTIONS, pend, BOUNDS)), where);
        // with a lost login elsewhere, or a failure elsewhere
        const other = SECTIONS.find((x) => x.id !== s.id);
        const withLogin = new Map(states); withLogin.set(other.id, lostLogin);
        assert.ok(!FAILS.test(topSentence(SECTIONS, withLogin, BOUNDS)), where);
        const withFail = new Map(states); withFail.set(other.id, ok(1));
        assert.ok(!FAILS.test(topSentence(SECTIONS, withFail, BOUNDS)), where);
      }
      // and fully read with nothing failed IS clean
      assert.equal(sectionTone(ok(0)), "clean");
    }
  });

  await test("demo: a made-up org where nothing failed in the 100 loads checked of 400 says 'Not fully checked', through the real reads", async () => {
    const states = new Map();
    await runSections(demoApi("partial", new Date(NOW)), SECTIONS, { from: NOW - 3 * 86400000, tz: "UTC", phrase: "since yesterday, 12:00 AM" }, { onUpdate: (id, st) => states.set(id, st) });
    const loads = states.get("loads");
    assert.equal(loads.status, "ok");
    assert.equal(sectionTone(loads), "partial");
    assert.equal(sectionHeadline(loadsSection, loads), "No failure found in the newest 100 of 400 data loads.");
    for (const id of ["flows", "jobs", "deploys", "logins", "approvals", "limits", "quiet"]) assert.equal(sectionTone(states.get(id)), "clean", id);
    const first = topSentence(SECTIONS, states, { phrase: "since yesterday, 12:00 AM" });
    assert.equal(first, "We found nothing that failed since yesterday, 12:00 AM and nothing that needs attention now, but we did not check everything: only the newest 100 of 400 data loads were checked. We checked flows, background jobs, deployments, failed sign-ins, approvals, limits and integrations that went quiet in full.");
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
      for (const row of sectionCsv(s, st).slice(1)) if (!/^Note: /.test(row[0]) || row.length > 1) assert.equal(row.length, s.csvHeader.length, s.id);
    }
    const csv = toCsv([["a"], ["=HYPERLINK(\"x\")"]]);
    assert.ok(csv.includes("'=HYPERLINK"), "a formula in org text is neutralised");
    assert.deepEqual(sectionCsv(deploysSection, bad), [deploysSection.csvHeader], "an unreadable section has a header and no rows");
  });

  // ---------- what leaves the page says what the page says ----------

  const complete = (extra = {}) => ({ status: "ok", result: { things: 1, headline: "1 thing.", groups: [], info: [], caps: [], notChecked: [], csvRows: [["a", "b"]], ...extra } });
  const CSV_SECTION = { id: "flows", csvHeader: ["A", "B"] };

  await test("csv: a complete section has no note lines and a plain file name", () => {
    const st = complete();
    assert.deepEqual(sectionCsv(CSV_SECTION, st), [["A", "B"], ["a", "b"]]);
    assert.equal(csvFileName(CSV_SECTION, st, "20261209_0830"), "what_broke_flows_20261209_0830.csv");
    assert.equal(csvComplete(st), true);
    assert.equal(csvButtonNote(st), "");
  });

  await test("csv: something cut or not checked gives -not-complete and note lines that repeat the page's sentences", () => {
    const st = complete({ caps: ["Only the newest 500 deployments were read."], notChecked: ["scheduled jobs"], gaps: ["The reason could not be read for 1 deployment."] });
    const rows = sectionCsv(CSV_SECTION, st);
    assert.deepEqual(rows.slice(0, 2), [["A", "B"], ["a", "b"]]);
    assert.deepEqual(rows.slice(2), [["Note: Cut short: Only the newest 500 deployments were read."], ["Note: We could not check scheduled jobs."], ["Note: The reason could not be read for 1 deployment."]]);
    assert.equal(csvFileName(CSV_SECTION, st, "x"), "what_broke_flows_x-not-complete.csv");
    assert.match(csvButtonNote(st), /Not complete.*-not-complete/);
    assert.deepEqual(sectionNotes(st), rows.slice(2).map((r) => r[0].slice(6)), "the page, the copy and the file use the same sentences");
    // A caveat that does not make the answer incomplete does not rename the file.
    assert.equal(csvComplete(complete({ caveats: ["Flow names come from run labels."] })), true);
  });

  await test("csv: the API version note reaches every file and makes it not complete", () => {
    const note = apiVersionNote({ versionListFailed: true }, "67.0");
    assert.match(note, /used version 67\.0\. Failures in newer features may be missing\.$/);
    assert.equal(apiVersionNote({ versionListFailed: false }, "67.0"), "");
    assert.equal(apiVersionNote({}, "67.0"), "");
    const rows = sectionCsv(CSV_SECTION, complete(), [note]);
    assert.equal(rows.at(-1)[0], `Note: ${note}`);
    assert.match(csvFileName(CSV_SECTION, complete(), "x", [note]), /-not-complete\.csv$/);
  });

  await test("csv and copy: a section with no failures but a gap still says so (the demo's jobs file says scheduled jobs were not checked)", async () => {
    const jobs = buildJobResult([], null, { scheduledFailed: true });
    const st = { status: "ok", result: jobs };
    assert.equal(jobs.csvRows.length, 0);
    const rows = sectionCsv(jobsSection, st);
    assert.deepEqual(rows[rows.length - 1], ["Note: We could not check scheduled jobs."]);
    assert.match(csvFileName(jobsSection, st, "x"), /-not-complete\.csv$/);
    const text = summaryText([jobsSection], new Map([["jobs", st]]), BOUNDS, { tz: "UTC" });
    assert.match(text, /Background jobs: No failure found, but scheduled jobs could not be checked\./);
    assert.ok(!/Could not check: scheduled jobs/.test(text), "the headline says it: the copy does not say it again");
    // and the real demo
    const states = new Map();
    await runSections(demoApi("failures", new Date(NOW), { delayMs: 0 }), SECTIONS, BOUNDS, { onUpdate: (id, s) => states.set(id, s) });
    const file = sectionCsv(jobsSection, states.get("jobs"));
    assert.ok(file.some((r) => /^Note: We could not check scheduled jobs\.$/.test(r[0])), "the demo's jobs file carries the note");
  });

  await test("csv and copy: loads that were left out or not read, caps and exports are repeated", () => {
    const r = buildLoadResult([], new Map(), { inPeriod: 130, checked: 100, couldNotRead: 0, listCapped: true, exports: 2 });
    const notes = sectionNotes({ status: "ok", result: r });
    assert.equal(notes.length, 2);
    assert.match(notes[0], /^Cut short: The list of loads is long/);
    assert.match(notes[1], /^Cut short: 130 loads ran in this period\. Only the newest 100/);
    const text = summaryText([loadsSection], new Map([["loads", { status: "ok", result: r }]]), BOUNDS, { tz: "UTC" });
    assert.match(text, /2 exports \(queries\) in this period were left out/, "an omission the page shows is in the copy too");
  });

  await test("copy: the API version note is in the copied summary", () => {
    const states = new Map([["flows", complete()]]);
    const text = summaryText([{ id: "flows", title: "Flows", short: "flows", noun: ["flow", "flows"], cannotSee: [], checked: "x" }], states, BOUNDS, { tz: "UTC", version: { failed: true, login: false, version: "67.0" } });
    assert.ok(text.includes(apiVersionNote({ versionListFailed: true }, "67.0")));
  });

  await test("version: a list of versions that could not be read is remembered, and a 401 on it is told apart", async () => {
    const seen = [];
    const mk = (answer) => fakeApi([[(u) => /^\/services\/data\/?$/.test(u), answer], [() => true, {}]]);
    const sec = { id: "a", title: "A", short: "a", noun: ["a", "as"], read: async () => ({ things: 0, headline: "", groups: [], info: [], caps: [], notChecked: [], csvRows: [] }) };
    const down = mk(new SalesforceError("down", { status: 500 }));
    const out = await runSections(down, [sec], BOUNDS, { onVersion: (v) => seen.push(v) });
    assert.deepEqual(seen[0], { failed: true, login: false, version: "67.0" });
    assert.equal(out.versionLogin, false);
    const gone = mk(new SalesforceError("Your Salesforce session has expired.", { status: 401 }));
    const out2 = await runSections(gone, [sec], BOUNDS, { onVersion: (v) => seen.push(v) });
    assert.equal(seen[1].login, true);
    assert.equal(out2.versionLogin, true);
    assert.equal(typeof gone.get, "function", "the api's own get is put back");
    const fine = mk([{ version: "66.0" }, { version: "68.0" }]);
    await runSections(fine, [sec], BOUNDS, { onVersion: (v) => seen.push(v) });
    assert.deepEqual(seen[2], { failed: false, login: false, version: "68.0" });
  });

  // ---------- the page never claims more than it checked: loads that were not all read, and the API version list ----------

  /** The page's reading of all registered sections against an empty org; `versionStatus` is what the version list answers (0: fine). */
  async function readEmptyOrg(versionStatus) {
    const api = {
      apiVersion: "67.0",
      async get(p) {
        if (p === "/services/data/") { if (versionStatus) throw new SalesforceError("x", { status: versionStatus }); return [{ version: "68.0" }]; }
        if (/jobs\/ingest$/.test(p)) return { done: true, records: [] };
        if (/\/limits$/.test(p)) return { DailyApiRequests: { Max: 15000, Remaining: 15000 } };
        if (/chatter\/users\/me$/.test(p)) return { id: "005000000000077" }; // the viewer has every permission
        if (/FROM(%20|\+| )PermissionSetAssignment/.test(p)) return { done: true, totalSize: 1, records: [{ PermissionSet: { PermissionsManageUsers: true, PermissionsViewAllData: true, PermissionsModifyAllData: true } }] };
        return { done: true, totalSize: 0, records: [] };
      },
    };
    const states = new Map();
    let version = { pending: true };
    await runSections(api, SECTIONS, BOUNDS, { onUpdate: (id, st) => states.set(id, st), onVersion: (v) => { version = v; } });
    return { states, version };
  }
  /** Everything the page, the copy and the CSV say, from the one version result. */
  function everything(states, version) {
    const vi = versionInfo(SECTIONS, states, version);
    const extra = vi.note ? [vi.note] : [];
    return {
      vi, top: topSentence(SECTIONS, states, BOUNDS, vi),
      tones: SECTIONS.map((s) => sectionTone(states.get(s.id), vi)),
      heads: SECTIONS.map((s) => sectionHeadline(s, states.get(s.id), vi)),
      text: summaryText(SECTIONS, states, BOUNDS, { tz: "UTC", version }),
      csv: SECTIONS.map((s) => ({ name: csvFileName(s, states.get(s.id), "x", extra), rows: sectionCsv(s, states.get(s.id), extra) })),
    };
  }
  const NEWER = "Failures in newer features may be missing.";
  const cleanState = { status: "ok", result: { things: 0, headline: "h", groups: [], info: [], caps: [], notChecked: [], csvRows: [] } };

  await test("loads: when some of the newest were not readable, the phrase and the cap line give the number that was checked", () => {
    const r = buildLoadResult([], new Map(), { inPeriod: 400, checked: 97, couldNotRead: 3 });
    assert.equal(r.coverage, "97 of the newest 100 data loads (400 in all)");
    assert.equal(r.caps[0], "400 loads ran in this period. Only the newest 100 were looked at; the older 300 were not checked.");
    assert.match(r.gaps[0], /^3 loads could not be read/);
    assert.ok(!r.caps.some((c) => /could not be read/.test(c)), "not worded as a cut");
    const st = { status: "ok", result: r };
    const states = new Map([["loads", st]]);
    const one = [loadsSection];
    const top = topSentence(one, states, BOUNDS);
    assert.match(top, /only 97 of the newest 100 data loads \(400 in all\) were checked/);
    assert.equal(sectionHeadline(loadsSection, st), "No failure found in 97 of the newest 100 data loads (400 in all).");
    assert.ok(!/could not check/i.test(top), `said once, not twice: ${top}`);
    assert.equal(buildLoadResult([], new Map(), { inPeriod: 400, checked: 97, couldNotRead: 3, listCapped: true }).coverage, "97 of the newest 100 data loads (at least 400 in all)");
    const four = new Map([["loads", { status: "ok", result: buildLoadResult([], new Map(), { inPeriod: 5, checked: 4, couldNotRead: 1 }) }]]);
    assert.match(topSentence(one, four, BOUNDS), /only 4 of 5 data loads were checked\.$/);
    assert.ok(!/could not check/i.test(topSentence(one, four, BOUNDS)));
    // the copy and the CSV still carry the "could not be read" line
    assert.match(summaryText(one, states, BOUNDS, { tz: "UTC" }), /3 loads could not be read/);
    assert.ok(sectionNotes(st).some((n) => /3 loads could not be read/.test(n)));
  });

  await test("loads: a section that has failures still says that some loads could not be checked", () => {
    const failing = { status: "ok", result: { things: 1, headline: "1 data load had a problem.", groups: [], info: [], caps: ["3 loads could not be read, so they are not counted."], notChecked: ["some data loads"], csvRows: [] } };
    assert.match(topSentence([loadsSection], new Map([["loads", failing]]), BOUNDS), /We could not check some data loads\./);
  });

  await test("version: a list that could not be read never gives 'Nothing failed' (page, badges, headlines, copy and CSV agree)", async () => {
    const { states, version } = await readEmptyOrg(503);
    assert.deepEqual(version, { failed: true, login: false, version: "67.0" });
    const e = everything(states, version);
    assert.equal(e.top, `We found nothing that failed ${BOUNDS.phrase} and nothing that needs attention now in flows, background jobs, data loads, deployments, failed sign-ins, approvals, limits and integrations that went quiet, but failures in newer features may be missing.`);
    assert.deepEqual(e.tones, SECTIONS.map(() => "partial"));
    SECTIONS.forEach((sec, i) => assert.equal(e.heads[i], sec.kind === "attention" ? "Nothing found that needs attention, but things in newer features may be missing." : "No failure found, but failures in newer features may be missing."));
    assert.ok(!/Nothing failed|No data load failed/.test(e.text), "the copy never says clean");
    assert.ok(e.text.includes(apiVersionNote({ versionListFailed: true }, "67.0")));
    for (const c of e.csv) {
      assert.match(c.name, /-not-complete\.csv$/);
      assert.ok(c.rows.some((r) => r[0] === `Note: ${apiVersionNote({ versionListFailed: true }, "67.0")}`));
    }
  });

  await test("version: with failures or other gaps the point is made once at the end; while unknown nothing is clean", () => {
    const vi = { gap: true, note: "" };
    const failing = { status: "ok", result: { ...cleanState.result, things: 2 } };
    const secs = SECTIONS.slice(0, 2);
    const top = topSentence(secs, new Map([[secs[0].id, failing], [secs[1].id, cleanState]]), BOUNDS, vi);
    assert.equal(top.split(NEWER).length - 1, 1, top);
    assert.ok(top.endsWith(NEWER));
    const part = { status: "ok", result: { ...cleanState.result, caps: ["cut"] } };
    const top2 = topSentence(secs, new Map([[secs[0].id, part], [secs[1].id, cleanState]]), BOUNDS, vi);
    assert.equal(top2.split(NEWER).length - 1, 1, top2);
    const pending = versionInfo(secs, new Map(), { pending: true });
    assert.match(topSentence(secs, new Map(), BOUNDS, pending), /^Still checking/);
    const states = new Map(secs.map((s) => [s.id, cleanState]));
    assert.equal(sectionTone(cleanState, versionInfo(secs, states, { pending: true })), "partial");
    assert.ok(!/^Nothing failed/.test(topSentence(secs, states, BOUNDS, versionInfo(secs, states, { pending: true }))));
  });

  await test("version: only the version list got a 401: it counts as a gap and the note says the session looks expired and what to do", async () => {
    const { states, version } = await readEmptyOrg(401);
    assert.deepEqual(version, { failed: true, login: true, version: "67.0" });
    const e = everything(states, version);
    assert.ok(e.vi.gap);
    assert.match(e.vi.note, /^Your Salesforce session looks expired/);
    assert.match(e.vi.note, /version 67\.0/);
    assert.match(e.vi.note, /Reload the Salesforce tab, then press Refresh\.$/);
    assert.match(e.top, /but failures in newer features may be missing\.$/);
    assert.deepEqual(e.tones, SECTIONS.map(() => "partial"));
    assert.ok(e.text.includes(e.vi.note));
    for (const c of e.csv) assert.ok(c.rows.some((r) => r[0] === `Note: ${e.vi.note}`) && /-not-complete\.csv$/.test(c.name));
  });

  await test("version: a 401 on the version list and on the sections is not said a third time", () => {
    const lost = { status: "login", problem: { message: SESSION_EXPIRED_TEXT } };
    const all = new Map(SECTIONS.map((s) => [s.id, lost]));
    const vi = versionInfo(SECTIONS, all, { failed: true, login: true, version: "67.0" });
    assert.deepEqual(vi, { gap: false, note: "" });
    assert.equal(topSentence(SECTIONS, all, BOUNDS, vi), SESSION_EXPIRED_TEXT);
    const some = new Map(SECTIONS.map((s, i) => [s.id, i === 0 ? lost : cleanState]));
    assert.deepEqual(versionInfo(SECTIONS, some, { failed: true, login: true, version: "67.0" }), { gap: false, note: "" });
    assert.equal(versionInfo(SECTIONS, some, { failed: true, login: false, version: "67.0" }).gap, true);
  });

  await test("version: a good read says nothing about the version, and a Refresh after a bad one leaves nothing behind", async () => {
    const bad = await readEmptyOrg(503);
    assert.equal(versionInfo(SECTIONS, bad.states, bad.version).gap, true);
    const good = await readEmptyOrg(0);
    assert.deepEqual(good.version, { failed: false, login: false, version: "68.0" });
    const e = everything(good.states, good.version);
    assert.deepEqual(e.vi, { gap: false, note: "" });
    assert.equal(e.top, `Nothing failed ${BOUNDS.phrase} and nothing needs attention now. We checked flows, background jobs, data loads, deployments, failed sign-ins, approvals, limits and integrations that went quiet.`);
    assert.deepEqual(e.tones, SECTIONS.map(() => "clean"));
    assert.ok(!e.text.includes("newer features"));
    for (const c of e.csv) { assert.ok(!/-not-complete/.test(c.name)); assert.ok(!c.rows.some((r) => /^Note:/.test(r[0]))); }
    assert.equal(versionInfo(SECTIONS, good.states, null).gap, false, "no reading, nothing said");
    const page = read("tools/what-broke/what-broke.js");
    assert.match(page, /state\.version = \{ pending: true \};/, "every Refresh starts with the version unknown");
    assert.match(page, /state\.version = null;/, "a cleared reading forgets it");
  });

  await test("runSections: the version result is known before any section is delivered", async () => {
    const order = [];
    const api = { apiVersion: "67.0", async get(p) { if (p === "/services/data/") throw new SalesforceError("x", { status: 503 }); return { done: true, totalSize: 0, records: [] }; } };
    const sec = { id: "a", title: "A", short: "a", noun: ["a", "as"], read: async () => ({ things: 0, headline: "", groups: [], info: [], caps: [], notChecked: [], csvRows: [] }) };
    await runSections(api, [sec], BOUNDS, { onUpdate: (id, st) => order.push(st.status), onVersion: () => order.push("version") });
    assert.equal(order[0], "version");
  });

  // ---------- a page left open: the connection is made again for every reading ----------

  /** The page's reading, as refresh() does it: a new connection, then the sections. Returns what the page would show. */
  async function pageReading(connector, sections, { isCurrent } = {}) {
    const got = await connector.next();
    if (got.problem) return { problem: got.problem.message };
    const states = new Map();
    const seen = {};
    const out = await runSections(got.api, sections, BOUNDS, { isCurrent, onUpdate: (id, st) => states.set(id, st), onVersion: (v) => { seen.version = v; } });
    const note = seen.version?.login ? SESSION_EXPIRED_TEXT : seen.version?.failed ? "version-failed" : "";
    return { api: got.api, states, note, top: topSentence(sections, states, BOUNDS), loginLost: out.loginLost?.message || "" };
  }

  /** A fake browser: `login` is the session the cookies give (null: none); `alive` is the session id the org still accepts. */
  function fakeBrowser() {
    const b = {
      login: { sid: "00DAAA000000001!old" }, alive: "old", versionDown: 0, calls: [], apis: [],
      cookies: {
        async get() { return b.login ? { value: b.login.sid } : null; },
        async getAll() { return b.login ? [{ value: b.login.sid, domain: ".my.salesforce.com" }] : []; },
      },
    };
    b.fetchFor = (session) => async (url) => {
      b.calls.push(String(url));
      const ok = session.sessionId.endsWith("!" + b.alive);
      const respond = (status, body) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
      if (!ok) return respond(401, [{ errorCode: "INVALID_SESSION_ID", message: "Session expired or invalid" }]);
      if (/\/services\/data\/?$/.test(url) && b.versionDown > 0) { b.versionDown--; return respond(503, { message: "down" }); }
      if (/\/services\/data\/?$/.test(url)) return respond(200, [{ version: "68.0" }]);
      return respond(200, { totalSize: 0, done: true, records: [] });
    };
    return b;
  }

  function browserConnector(b, host = "acme.my.salesforce.com") {
    return createConnector({
      host, cookies: b.cookies, findSession,
      makeApi: (session) => { const a = new SfApi({ ...session, fetchImpl: b.fetchFor(session) }); b.apis.push(a); return a; },
    });
  }

  const emptyResult = { things: 0, headline: "", groups: [], info: [], caps: [], notChecked: [], csvRows: [] };
  const okSection = { id: "a", title: "A", short: "a", noun: ["a", "as"], checked: "x", cannotSee: [], read: async (api) => { await api.query("SELECT Id FROM Account"); return emptyResult; } };

  await test("page left open: the login is lost, the person logs in again, Refresh gives a normal result with nothing left over", async () => {
    const b = fakeBrowser();
    const c = browserConnector(b);
    const first = await pageReading(c, [okSection]);
    assert.equal(first.note, "");
    assert.equal(first.states.get("a").status, "ok");
    b.alive = "other"; // the org no longer accepts the old session id
    const lost = await pageReading(c, [okSection]);
    assert.equal(lost.note, SESSION_EXPIRED_TEXT, "the top says the login is gone");
    assert.equal(lost.top, SESSION_EXPIRED_TEXT);
    assert.equal(lost.states.get("a").status, "login");
    b.login = { sid: "00DAAA000000001!other" }; // logged in again in the browser
    const again = await pageReading(c, [okSection]);
    assert.equal(again.note, "", "no leftover message from the lost login");
    assert.equal(again.loginLost, "");
    assert.equal(again.states.get("a").status, "ok");
    assert.notEqual(again.top, SESSION_EXPIRED_TEXT);
    assert.notEqual(again.api, first.api, "a new SfApi for each reading");
    assert.equal(again.api.sessionId, "00DAAA000000001!other", "the new session id was found");
  });

  await test("page left open: the same browser now logged in to another org is said, and nothing is read", async () => {
    const b = fakeBrowser();
    const c = browserConnector(b);
    await pageReading(c, [okSection]);
    const before = b.calls.length;
    b.login = { sid: "00DBBB000000002!new" };
    const r = await pageReading(c, [okSection]);
    assert.match(r.problem, /different org/);
    assert.match(r.problem, /press Refresh/);
    assert.equal(b.calls.length, before, "no request was made with the other org's session");
    assert.ok(!r.problem.includes("00DBBB"), "no id in the message");
    b.login = { sid: "00DAAA000000001!old" }; // back in the first org
    assert.equal((await pageReading(c, [okSection])).states.get("a").status, "ok");
  });

  await test("page left open: a version list that fails once is tried again by the next Refresh", async () => {
    const b = fakeBrowser();
    b.versionDown = 1;
    const c = browserConnector(b);
    const one = await pageReading(c, [okSection]);
    assert.equal(one.note, "version-failed");
    assert.equal(one.api.apiVersion, "67.0");
    const two = await pageReading(c, [okSection]);
    assert.equal(two.note, "", "the failure of one read does not stick");
    assert.equal(two.api.apiVersion, "68.0");
  });

  await test("page left open: the first connection fails (no login), then Refresh works", async () => {
    const b = fakeBrowser();
    b.login = null;
    const c = browserConnector(b);
    const none = await pageReading(c, [okSection]);
    assert.equal(none.problem, "No Salesforce session found for acme.my.salesforce.com. Log in to the org in this browser, then press Refresh.");
    b.login = { sid: "00DAAA000000001!old" };
    const r = await pageReading(c, [okSection]);
    assert.equal(r.states.get("a").status, "ok");
    const odd = createConnector({ host: "acme.my.salesforce.com", cookies: {}, findSession: async () => { throw new Error("boom"); }, makeApi: () => null });
    const o = await odd.next();
    assert.equal(o.problem.message, CONNECT_FAILED_TEXT);
    assert.equal(o.problem.raw, "boom");
    const nohost = createConnector({ host: "", cookies: null, findSession, makeApi: () => null });
    assert.match((await nohost.next()).problem.message, /No org connected/);
  });

  await test("page left open: two readings close together each use their own api, and an older one shows nothing", async () => {
    const b = fakeBrowser();
    const c = browserConnector(b);
    const shown = [];
    const slow = { ...okSection, read: async (api) => { await new Promise((r) => setTimeout(r, 5)); await okSection.read(api); return emptyResult; } };
    const run = async (who) => {
      const got = await c.next();
      return runSections(got.api, [slow], BOUNDS, { isCurrent: () => who === "2", onUpdate: (id, st) => shown.push([who, st.status]) });
    };
    await Promise.all([run("1"), run("2")]);
    assert.ok(shown.length > 0 && shown.every(([who]) => who === "2"), "only the newest reading is shown");
    assert.equal(b.apis.length, 2);
    assert.notEqual(b.apis[0], b.apis[1]);
    for (const a of b.apis) assert.equal(Object.prototype.hasOwnProperty.call(a, "get"), false, "nobody replaced get on the api");
  });

  await test("runSections: the api object is left as it was, and overlapping runs on one api agree", async () => {
    const gone = fakeApi([[(u) => /^\/services\/data\/?$/.test(u), new SalesforceError("expired", { status: 401 })], [() => true, {}]]);
    const getBefore = gone.get;
    const sec = { id: "a", title: "A", short: "a", noun: ["a", "as"], read: async () => emptyResult };
    const [x, y] = await Promise.all([runSections(gone, [sec], BOUNDS), runSections(gone, [sec], BOUNDS)]);
    assert.equal(gone.get, getBefore, "get is the same function as before");
    assert.equal(Object.prototype.hasOwnProperty.call(gone, "versionLogin"), false, "no login flag kept on the api");
    assert.equal(x.versionLogin, true);
    assert.ok(typeof y.versionLogin === "boolean");
  });

  await test("page: every refresh connects again, and Refresh stays usable after a failed connection", () => {
    const page = read("tools/what-broke/what-broke.js").replace(/\/\/.*$/gm, "");
    assert.ok(!/state\.api\b/.test(page), "no api kept for the life of the page");
    assert.match(page, /await connector\.next\(\)/);
    assert.match(page, /if \(got\.problem\) \{ clearReading\(/);
    assert.ok(!/api\.versionLogin|versionLogin = true/.test(read("tools/what-broke/what-broke-read.js")));
  });

  await test("page: the version note sits near 'Read at', is cleared with the reading, and the files and the copy carry it", () => {
    const page = read("tools/what-broke/what-broke.js");
    const html = read("tools/what-broke/what-broke.html");
    assert.ok(html.indexOf('id="readAt"') < html.indexOf('id="versionNote"') && html.indexOf('id="versionNote"') < html.indexOf('id="error"'));
    assert.match(page, /onVersion:/);
    assert.doesNotMatch(page, /SESSION_EXPIRED_TEXT/, "a lost login is said in the answer and the sections, not again here");
    assert.match(page, /sectionCsv\(section, st, extraNotes\(\)\)/);
    assert.match(page, /csvFileName\(section, st, stamp\(\), extraNotes\(\)\)/);
    assert.match(page, /version: state\.version/);
    assert.match(page, /state\.version = null;/);
    assert.match(page, /state\.version = \{ pending: true \};/);
    assert.match(SESSION_EXPIRED_TEXT, /session has expired/);
  });

  await test("names: URL-encoded names are decoded for display, a bad sequence stays as it is", () => {
    assert.equal(decodeName("SFTL Widget %28Test%29 Layout"), "SFTL Widget (Test) Layout");
    assert.equal(decodeName("Caf%C3%A9"), "Café");
    assert.equal(decodeName("100%"), "100%");
    assert.equal(decodeName("bad %E0%A4%A and %ZZ and %28ok%29"), "bad %E0%A4%A and %ZZ and (ok)");
    assert.equal(decodeName("%E0%A4%A"), "%E0%A4%A");
    assert.equal(decodeName(null), "");
    const r = parseReason(resultBody([compFail(1, { componentType: "Layout", fullName: "Account-SFTL Widget %28Test%29 Layout" })], [{ name: "My%20Test", methodName: "run%28%29", message: "m" }]));
    assert.equal(r.components[0], "Layout Account-SFTL Widget (Test) Layout line 1: Problem 1");
    assert.equal(r.tests[0], "My Test.run(): m");
  });

  await test("deployments: two by the same person have different headings", async () => {
    const rows = [deployRow(1), deployRow(2), deployRow(3, { NumberComponentErrors: 4, NumberComponentsTotal: 9 })];
    const bodies = new Map([
      [rows[0].Id, resultBody([compFail(1, { fullName: "ZZ_Alpha" })])],
      [rows[1].Id, resultBody([compFail(1, { fullName: "ZZ_Beta" }), compFail(2), compFail(3)])],
    ]);
    const api = fakeApi([
      [(u) => /tooling\/query/.test(u), { done: true, records: rows }],
      [(u) => /metadata\/deployRequest\//.test(u), (u) => { const id = /deployRequest\/(0Af\w+)/.exec(u.pathname)[1]; if (!bodies.has(id)) throw new SalesforceError("gone", { status: 404 }); return bodies.get(id); }],
    ]);
    const r = await deploysSection.read(api, BOUNDS);
    const titles = r.groups.map((g) => g.title);
    assert.equal(new Set(titles).size, 3, titles.join(" | "));
    assert.match(titles[0], /^Deployment by Pat Example: ZZ_Alpha, 2026-12-09 3:29 PM$/);
    assert.match(titles[1], /: ZZ_Beta and 2 more, /);
    assert.match(titles[2], /: 4 components with errors, /, "no reason: the number of components and the time");
  });

  await test("deployments: what could not be read or was cut is in the notes, so the copy and the file say it too", async () => {
    const rows = [deployRow(1), deployRow(2)];
    const long = "x".repeat(900);
    const api = fakeApi([
      [(u) => /tooling\/query/.test(u), { done: true, records: rows }],
      [(u) => /metadata\/deployRequest\//.test(u), (u) => { if (u.pathname.includes(rows[1].Id)) throw new SalesforceError("no", { status: 403 }); return resultBody([compFail(1, { problem: long }), ...Array.from({ length: 205 }, (_, i) => compFail(i + 2))]); }],
    ]);
    const r = await deploysSection.read(api, BOUNDS);
    const st = { status: "ok", result: r };
    const notes = sectionNotes(st);
    assert.ok(notes.some((n) => /The reason could not be read for 1 deployment;/.test(n)), notes.join("\n"));
    assert.ok(notes.some((n) => /1 problem text was longer than 400 letters and shortened/.test(n)));
    assert.ok(notes.some((n) => /6 more problems were found than the 200/.test(n)));
    assert.match(csvFileName(deploysSection, st, "x"), /-not-complete\.csv$/);
    const text = summaryText([deploysSection], new Map([["deploys", st]]), BOUNDS, { tz: "UTC" });
    assert.match(text, /The reason could not be read \(Salesforce did not let you read it\)/, "item: the copied summary says a reason could not be read");
    assert.match(text, /Not complete: The reason could not be read for 1 deployment/);
    const many = buildDeployResult(Array.from({ length: MAX_REASONS + 3 }, (_, i) => deployRow(i + 1)), { reasons: new Map() });
    assert.ok(sectionNotes({ status: "ok", result: many }).some((n) => /newest 20 deployments only; the other 3/.test(n)));
    const none = buildDeployResult([deployRow(1)], { reasons: new Map([[deployRow(1).Id, parseReason(resultBody([compFail(1)]))]]) });
    assert.deepEqual(sectionNotes({ status: "ok", result: none }), [], "a complete reading has no notes");
  });

  await test("flows: names that could not be read are said in the copy as well as on the page", () => {
    const r = buildFlowResult([{ InterviewLabel: "Run 1 12/9/2026", Error: "boom", CreatedDate: iso(NOW), CreatedBy: { Name: "A" } }], new Map(), { namesFailed: true });
    const text = summaryText([flowsSection], new Map([["flows", { status: "ok", result: r }]]), BOUNDS, { tz: "UTC" });
    assert.match(text, /Note: The flows' own names could not be read/);
    assert.equal(csvComplete({ status: "ok", result: r }), true, "the file is whole; only the names are labels");
  });

  // ---------- the demo goes through the real reads ----------

  await test("demo: failures of every kind, repeats, and a part that could not be read", async () => {
    const states = await realStates();
    for (const id of ["flows", "jobs", "loads", "deploys"]) assert.equal(states.get(id).status, "ok", id);
    assert.ok(states.get("flows").result.groups.some((g) => g.times >= 4), "a repeat");
    assert.ok(states.get("jobs").result.notChecked.includes("scheduled jobs"), "the scheduled jobs could not be read");
    assert.ok(states.get("loads").result.groups.length >= 2);
    assert.ok(states.get("deploys").result.groups.some((g) => g.only));
    const dg = states.get("deploys").result.groups;
    assert.ok(dg.some((g) => g.lines.some((l) => l[0] === "Component problem")), "components with their problems");
    assert.ok(dg.some((g) => g.lines.some((l) => l[0] === "Failed test")), "failed tests");
    assert.ok(dg.some((g) => g.lines.some((l) => l[0] === "Coverage warning")), "coverage warnings");
    assert.ok(dg.some((g) => g.lines.some((l) => l[0] === "Component problems" && /^and \d+ more$/.test(l[1]))), "and N more");
    assert.ok(dg.some((g) => g.lines.some((l) => l[0] === "What went wrong" && /could not be read/.test(l[1]))), "one whose reason could not be read");
    assert.ok(dg.some((g) => g.changeSet === "Spring fixes"), "a change set");
    const lg = states.get("loads").result.groups;
    assert.ok(lg.some((g) => g.api === "1.0 (older style)"), "an older-style load");
    assert.ok(!lg.some((g) => g.object === "Account" && g.op === "Insert" && g.processed === 900), "the export is left out");
    assert.match(states.get("loads").result.headline, /5 loads were checked/);
    assert.match(states.get("loads").result.headline, /1 load was stopped before it finished/);
    const bounds = periodBounds("yesterday", new Date(NOW), "", "UTC");
    assert.match(topSentence(SECTIONS, states, bounds), /things failed since yesterday, 12:00 AM: .*flows.*background jobs.*data loads.*deployments.*that could not sign in\. \d+ things need attention now: .*approvals waiting.*limits.*integrations that went quiet\. We could not check scheduled jobs\.$/);
  });

  await test("demo: a second made-up org has unreadable sections and a third where nothing failed", async () => {
    assert.deepEqual(DEMO_KINDS.map((k) => k.value), ["failures", "unreadable", "quiet", "partial"]);
    const run2 = async (kind) => {
      const states = new Map();
      await runSections(demoApi(kind, new Date(NOW)), SECTIONS, { from: NOW - 3 * 86400000, tz: "UTC", phrase: "since yesterday, 12:00 AM" }, { onUpdate: (id, st) => states.set(id, st) });
      return states;
    };
    const un = await run2("unreadable");
    assert.equal(un.get("jobs").status, "unreadable");
    assert.equal(un.get("deploys").status, "unreadable");
    assert.equal(un.get("flows").status, "ok");
    assert.match(topSentence(SECTIONS, un, { phrase: "since yesterday, 12:00 AM" }), /We could not check background jobs, deployments, other people's sign-ins and approvals waiting on frozen people\.$/);
    const quiet = await run2("quiet");
    for (const s of SECTIONS) assert.equal(sectionTone(quiet.get(s.id)), "clean", s.id);
    assert.equal(topSentence(SECTIONS, quiet, { phrase: "since yesterday, 12:00 AM" }), "Nothing failed since yesterday, 12:00 AM and nothing needs attention now. We checked flows, background jobs, data loads, deployments, failed sign-ins, approvals, limits and integrations that went quiet.");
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

  await test("registration: the tool is in the list first in Problems and tickets, with its page, feedback label and issue forms", () => {
    const ids = TOOLS.map((t) => t.id);
    assert.equal(ids[ids.indexOf("login-check") + 1], "what-broke");
    assert.equal(TOOLS.find((x) => x.id === "what-broke").section, "problems");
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
    assert.deepEqual(SECTIONS.map((s) => s.id), ["flows", "jobs", "loads", "deploys", "logins", "approvals", "limits", "quiet"]);
    assert.deepEqual(SECTIONS.map((s) => kindOf(s)), ["failed", "failed", "failed", "failed", "failed", "attention", "attention", "attention"], "what failed first, then what needs attention");
    for (const s of SECTIONS) {
      for (const k of ["id", "title", "short", "noun", "checked", "cannotSee", "needs", "setupPath", "setupLabel", "csvHeader", "read"]) assert.ok(s[k] !== undefined, `${s.id}.${k}`);
      assert.match(s.setupPath, /^\/lightning\/setup\/[A-Za-z]+\/home$/);
      assert.equal(s.noun.length, 2);
    }
    const registry = read("tools/what-broke/what-broke-sections.js");
    assert.equal((registry.match(/^import /gm) || []).length, 8, "one import per section");
    for (const f of ["what-broke.js", "what-broke-logic.js", "what-broke-read.js"]) {
      const code = read(`tools/what-broke/${f}`).replace(/\/\/.*$/gm, "");
      assert.ok(!/what-broke-(flows|jobs|loads|deploys|logins|approvals|limits|quiet)/.test(code), `${f} does not name a section`);
    }
  });
}


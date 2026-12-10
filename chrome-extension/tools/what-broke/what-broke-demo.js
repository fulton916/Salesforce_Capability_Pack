// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke since yesterday?: a made-up org for ?demo=1. It stands in for the org's REST API (same URLs, same answer
// shapes as a real org gave), so the demo goes through the real read code. Everything here is invented: no real org,
// user or company. Times are counted back from the moment the demo is opened, so they are always inside the period.
import { SalesforceError } from "../../shared/sfconn.js";

export const DEMO_KINDS = [
  { value: "failures", label: "An org where things failed (every kind, repeats, one part that could not be read)" },
  { value: "unreadable", label: "An org where several parts could not be read" },
  { value: "quiet", label: "An org where nothing failed" },
  { value: "partial", label: "An org where nothing failed, but a long list was only partly checked (400 data loads, 100 checked)" },
];
export const DEMO_HINTS = [
  "Change the period to see the start and the time zone change. The sentence at the top counts things, and each section says how many times.",
  "The Flows section groups repeats: one flow that failed four times at the same step shows as one line. Open a section to see its details.",
  "Scheduled jobs could not be read in the first made-up org, so the top sentence says so instead of calling background jobs clean.",
  "Deployments say what went wrong: the components and tests that failed (the first five, then \"and N more\"). One deployment's reason could not be read, and the page says so. Data loads include an older-style (Bulk API 1.0) load; an export is left out.",
  "A program is one user and one app: in the first made-up org a vendor's app is refused while another app signs in fine as the same user, and the page still names the refused app. A shared phone app that one person stopped using is not flagged, because other people still use it; an app that nobody uses any more is.",
  "Failed sign-ins tell people from programs, and leave out people who failed once and then got in (they are counted on their own line). Approvals, limits and integrations that went quiet are \"needs attention now\": they do not change with the period, and the top sentence does not call them failures.",
  "Stopped data loads and stopped Apex jobs are listed on their own line, never counted as failed.",
  "Use the made-up org list to see three other cases: parts that could not be read (and the person looking has no \"Manage Users\", so failed sign-ins and quiet integrations say they may be missing others' sign-ins), an org where nothing failed, and an org where nothing failed in the 100 data loads that were checked but 300 more were not (the page says \"Not fully checked\", never \"Nothing failed\").",
];

const iso = (ms) => new Date(ms).toISOString().replace("Z", "+0000");
const MIN = 60 * 1000;
const U = { riley: "005DEMO00000001", sam: "005DEMO00000002", jordan: "005DEMO00000003", casey: "005DEMO00000004", taylor: "005DEMO00000005", morgan: "005DEMO00000006", avery: "005DEMO00000007", lost: "005DEMO00000099" };
const USER = { [U.riley]: "Riley Quinn", [U.sam]: "Sam Okafor", [U.jordan]: "Jordan Lee", [U.casey]: "Casey Brandt", [U.taylor]: "Taylor Reyes", [U.morgan]: "Morgan Ellis", [U.avery]: "Avery Singh" };

function flowRows(now) {
  const link = "This error occurred when the flow tried to update records: FIELD_CUSTOM_VALIDATION_EXCEPTION: Close date cannot be in the past. You can look up ExceptionCode values in the <a href='https://example.com/docs'>SOAP API Developer Guide</a>.";
  const mk = (i, label, ver, step, error, minsAgo, who) => ({
    Id: `0FoDEMO0000${String(i).padStart(4, "0")}`, InterviewLabel: label, InterviewStatus: "Error", CurrentElement: step, Error: error,
    CreatedDate: iso(now - minsAgo * MIN), CreatedBy: { Name: USER[who] }, FlowVersionViewId: ver,
  });
  return [
    mk(1, "Update Opportunity Stage 12/9/2026, 9:01 AM", "301DEMO00000001", "Update_Opps", link, 20, U.riley),
    mk(2, "Update Opportunity Stage 12/9/2026, 8:40 AM", "301DEMO00000001", "Update_Opps", link, 80, U.riley),
    mk(3, "Update Opportunity Stage 12/9/2026, 7:12 AM", "301DEMO00000001", "Update_Opps", link, 150, U.sam),
    mk(4, "Update Opportunity Stage 12/8/2026, 4:30 PM", "301DEMO00000001", "Update_Opps", link, 900, U.sam),
    mk(5, "Update Opportunity Stage 12/9/2026, 6:00 AM", "301DEMO00000001", "Get_Owner", "The flow could not find a record: no Owner was found for this opportunity.", 200, U.riley),
    mk(6, "Send Welcome Email 12/9/2026, 7:30 AM", "301DEMO00000002", "Send_Email", "Email failed: <b>INVALID_EMAIL_ADDRESS</b> for &quot;a@b&quot; <script>alert(1)</script> <a href=\"https://example.com\">more</a>", 160, U.sam),
    mk(7, "Old Case Flow 12/9/2026, 5:15 AM", "", "Assign_Case", "Required fields are missing: [Subject]", 260, U.riley),
  ];
}

function jobRows(now) {
  const mk = (i, cls, type, status, msg, errors, total, minsAgo, who) => ({
    Id: `707DEMO0000${String(i).padStart(4, "0")}`, ApexClass: cls ? { Name: cls } : null, JobType: type, Status: status, ExtendedStatus: msg,
    NumberOfErrors: errors, JobItemsProcessed: 0, TotalJobItems: total, CreatedDate: iso(now - minsAgo * MIN), CompletedDate: status === "Failed" ? null : iso(now - (minsAgo - 5) * MIN),
    CreatedBy: { Name: USER[who] }, MethodName: null,
  });
  return [
    mk(1, "ContactSyncQueueable", "Queueable", "Failed", "System.LimitException: Too many SOQL queries: 101", 0, 0, 30, U.riley),
    mk(2, "ContactSyncQueueable", "Queueable", "Failed", "System.LimitException: Too many SOQL queries: 101", 0, 0, 120, U.riley),
    mk(3, "ContactSyncQueueable", "Queueable", "Failed", "System.NullPointerException: Attempt to de-reference a null object", 0, 0, 300, U.sam),
    mk(4, "NightlyCleanupBatch", "BatchApex", "Completed", "Job completed with errors", 2, 10, 600, U.sam),
    mk(5, "", "Future", "Failed", "System.CalloutException: Read timed out", 0, 0, 400, U.sam),
  ];
}

const abortedRows = (now) => [1, 2].map((i) => ({
  Id: `707DEMO1000${String(i).padStart(4, "0")}`, ApexClass: { Name: "NightlyCleanupBatch" }, JobType: "BatchApex", Status: "Aborted", ExtendedStatus: null, NumberOfErrors: 0,
  CreatedDate: iso(now - (200 + i * 60) * MIN), CreatedBy: { Name: USER[U.sam] },
}));

const cronRows = (now) => [{
  Id: "08eDEMO0000001", CronJobDetail: { Name: "Nightly Cleanup Schedule" }, State: "ERROR",
  NextFireTime: null, PreviousFireTime: iso(now - 700 * MIN), CreatedDate: iso(now - 40 * 24 * 60 * MIN),
}];

function loadList(now, quiet, kind) {
  if (kind === "partial") {
    // 400 made-up loads in the period, none of them with a refused row: only the newest 100 are ever looked into.
    const jobs = Array.from({ length: 400 }, (_, i) => ({ id: `750DEMO${String(i + 1).padStart(8, "0")}`, operation: "insert", object: "Account", createdById: i % 2 ? U.sam : U.riley, createdDate: iso(now - (10 + i) * MIN), state: "JobComplete", jobType: "V2Ingest", contentType: "CSV", apiVersion: 67.0 }));
    return { jobs, details: Object.fromEntries(jobs.map((j) => [j.id, { numberRecordsProcessed: 50, numberRecordsFailed: 0 }])) };
  }
  const mk = (id, op, obj, minsAgo, who) => ({ id, operation: op, object: obj, createdById: who, createdDate: iso(now - minsAgo * MIN), systemModstamp: iso(now - (minsAgo - 2) * MIN), state: "JobComplete", jobType: "V2Ingest", contentType: "CSV", apiVersion: 67.0 });
  const jobs = [
    mk("750DEMO00000001", "insert", "Account", 90, U.riley),
    mk("750DEMO00000002", "update", "Contact", 200, U.sam),
    mk("750DEMO00000003", "upsert", "Lead", 500, U.sam),
    mk("750DEMO00000004", "insert", "Account", 24 * 60 * 10, U.riley), // 10 days ago: outside every period
    { ...mk("750DEMO00000005", "update", "Opportunity", 300, U.riley), jobType: "Classic", state: "Closed", apiVersion: 58.0 }, // an older-style (Bulk API 1.0) load
    { ...mk("750DEMO00000006", "query", "Account", 120, U.sam), state: "JobComplete" }, // an export, not a data load
    { ...mk("750DEMO00000007", "update", "Account", 400, U.sam), state: "Aborted" }, // stopped before it finished, nothing refused
  ];
  const details = {
    "750DEMO00000001": { numberRecordsProcessed: 3, numberRecordsFailed: 2 },
    "750DEMO00000002": { numberRecordsProcessed: 500, numberRecordsFailed: 0 },
    "750DEMO00000003": { numberRecordsProcessed: 10, numberRecordsFailed: 4 },
    "750DEMO00000004": { numberRecordsProcessed: 100, numberRecordsFailed: 0 },
    "750DEMO00000005": { numberRecordsProcessed: 40, numberRecordsFailed: 3 },
    "750DEMO00000006": { numberRecordsProcessed: 900, numberRecordsFailed: 0 },
    "750DEMO00000007": { numberRecordsProcessed: 12, numberRecordsFailed: 0 },
  };
  if (quiet) { details["750DEMO00000001"].numberRecordsFailed = 0; details["750DEMO00000003"].numberRecordsFailed = 0; details["750DEMO00000005"].numberRecordsFailed = 0; }
  return { jobs, details };
}

function deployRows(now) {
  const mk = (i, status, check, ce, cd, ct, te, tc, tt, minsAgo, who, changeSet = null) => ({
    Id: `0AfDEMO0000${String(i).padStart(4, "0")}`, Status: status, CheckOnly: check, NumberComponentErrors: ce, NumberComponentsDeployed: cd, NumberComponentsTotal: ct,
    NumberTestErrors: te, NumberTestsCompleted: tc, NumberTestsTotal: tt, CreatedDate: iso(now - minsAgo * MIN), CompletedDate: iso(now - (minsAgo - 3) * MIN),
    CreatedBy: { Name: USER[who] }, ErrorMessage: null, ChangeSetName: changeSet,
  });
  return [
    mk(1, "Failed", false, 7, 4, 11, 0, 0, 0, 110, U.riley),
    mk(2, "Failed", true, 0, 12, 12, 7, 33, 40, 360, U.sam),
    mk(3, "Canceled", false, 0, 1, 8, 0, 0, 0, 800, U.sam),
    mk(4, "Failed", false, 1, 0, 3, 0, 0, 0, 1000, U.riley, "Spring fixes"),
  ];
}

const comp = (componentType, fullName, lineNumber, problem) => ({ componentType, fullName, lineNumber, problem, problemType: "Error" });
/** What the deployment's own result says, by Id (the shape the real read gave). Made up. */
function deployReason(id) {
  const failures = {
    "0AfDEMO00000001": [
      comp("ApexClass", "ZZ_DoesNotCompile", 1, "Illegal assignment from String to Integer"),
      comp("CustomObjectTranslation", "Lead-fr", 3, "Invalid picklist value: AU01 in field: Country__c"),
      comp("CustomObjectTranslation", "Lead-fr", 3, "Invalid picklist value: AU02 in field: Country__c"),
      comp("ApexTrigger", "ZZ_AccountTrigger", 14, "Variable does not exist: Region__c"),
      comp("LightningComponentBundle", "zzCard", 0, "Unknown <b>property</b> on the template"),
      comp("Flow", "ZZ_Intake", 0, "The flow version has no start element"),
      comp("CustomField", "Account.ZZ_Region__c", 0, "Field is referenced by a validation rule"),
    ],
    "0AfDEMO00000004": [comp("Layout", "Account-ZZ Layout", 0, "In field: related list - no CustomObject named ZZ_Gone__c found")],
  }[id] || [];
  const tests = id === "0AfDEMO00000002" ? Array.from({ length: 7 }, (_, i) => ({ name: `ZZ_OrderTest${i + 1}`, methodName: "testTotals", message: i % 2 ? "System.AssertException: Assertion Failed: Expected: 10, Actual: 9" : "System.NullPointerException: Attempt to de-reference a null object", stackTrace: "Class.ZZ_OrderTest.testTotals: line 12, column 1" })) : [];
  const warnings = id === "0AfDEMO00000002" ? [{ name: "ZZ_OrderService", message: "Test coverage of selected Apex Class is 61%, at least 75% required" }, { name: "ZZ_PriceHelper", message: "Test coverage of selected Apex Class is 40%, at least 75% required" }] : [];
  return { deployResult: { id, status: "Failed", numberComponentErrors: failures.length, numberTestErrors: tests.length, numberTestsTotal: 40, details: { componentFailures: failures, runTestResult: { failures: tests, codeCoverageWarnings: warnings } } } };
}

// ---------- sign-ins, approvals, limits (made up) ----------

const login = (now, minsAgo, user, type, sub, status, app = "N/A") => ({ UserId: user, LoginTime: iso(now - minsAgo * MIN), LoginType: type, LoginSubType: sub, Status: status, Application: app });

/** The raw sign-in rows of the failures org: people and programs, a mistyped password followed by a sign-in, a lockout, a
 * program that keeps failing, an unreadable user. Made up. */
function loginRowsFailures(now) {
  const app = (m, user, status) => login(now, m, user, "Application", null, status, "Browser");
  return [
    // a program that keeps failing, newest first, no success after
    ...[20, 45, 70, 95, 120, 150].map((m) => login(now, m, U.casey, "Other Apex API", "SOAP API", "Failed: API security token required")),
    login(now, 30, U.casey, "Remote Access 2.0", "OAuth Client Credentials", "Failed: Missing Consumer Key Parameter", "N/A"),
    // a person who failed three times and has not got in since
    ...[200, 205, 210].map((m) => app(m, U.sam, "Invalid Password")),
    login(now, 250, U.sam, "Remote Access 2.0", "OAuth Web Server", "Failed: Not approved", "Demo Reports App"),
    // people who mistyped and then got in (not counted)
    app(500, U.riley, "Invalid Password"), app(498, U.riley, "Success"),
    app(310, U.morgan, "Invalid Password"), app(309, U.morgan, "Success"),
    // a lockout: counted even though the person got in later
    app(600, U.jordan, "Password Lockout"), app(590, U.jordan, "Success"),
    // a program that failed once and signed in again
    login(now, 700, U.taylor, "Other Apex API", "SOAP API", "Failed: SOAP Login Disabled"), login(now, 400, U.taylor, "Other Apex API", "SOAP API", "Success"),
    // an integration user whose vendor app is refused while another app signs in fine as the same user
    ...[15, 60, 110, 180].map((m) => login(now, m, U.avery, "Remote Access 2.0", "OAuth JWT Bearer", "Failed: Not approved", "Vendor Billing Sync")),
    ...[10, 50, 90].map((m) => login(now, m, U.avery, "Remote Access 2.0", "OAuth JWT Bearer", "Success", "Order Sync")),
    // a user that cannot be read, a single sign-on mismatch
    login(now, 800, U.lost, "SAML Idp Initiated SSO", null, "Failed: InResponseTo Invalid", "N/A"),
    // plenty of ordinary sign-ins
    ...Array.from({ length: 12 }, (_, i) => app(30 + i * 40, U.riley, "Success")),
  ].sort((a, b) => Date.parse(b.LoginTime) - Date.parse(a.LoginTime));
}
const loginRowsQuiet = (now) => Array.from({ length: 8 }, (_, i) => login(now, 30 + i * 90, i % 2 ? U.riley : U.sam, "Application", null, "Success", "Browser"));

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
/** The summary rows of the earlier program sign-ins: `fromMs` is the start the page asked about (it is in the query). */
function baselineRows(fromMs, kind) {
  const days = Array.from({ length: 14 }, (_, i) => fromMs - (14 - i) * 24 * 3600 * 1000);
  const row = (user, app, type, sub, ms, n = 24) => ({ UserId: user, Application: app, LoginType: type, LoginSubType: sub, Status: "Success", d: dayOf(ms), n });
  const out = [];
  for (const ms of days) {
    const weekday = new Date(ms).getUTCDay();
    out.push(row(U.casey, "Order Sync", "Remote Access 2.0", "OAuth JWT Bearer", ms)); // every day, and it signs in since: fine
    if (kind !== "quiet" && kind !== "partial") out.push(row(U.taylor, "Nightly Export", "Remote Access 2.0", "OAuth JWT Bearer", ms)); // every day, then nothing: quiet
    if (weekday >= 1 && weekday <= 5) out.push(row(U.morgan, "Weekday Reports", "Other Apex API", "SOAP API", ms, 6)); // Monday to Friday: not flagged on a Monday
    if (weekday === 3) out.push(row(U.riley, "Weekly Digest", "Remote Access 2.0", "OAuth JWT Bearer", ms, 1)); // once a week: never judged
  }
  if (kind === "failures") {
    for (const ms of days) {
      for (const u of [U.riley, U.sam, U.jordan]) out.push(row(u, "Field Mobile App", "Remote Access 2.0", "OAuth Refresh Token", ms, 3)); // used by three people every day, and still is
      for (const u of [U.riley, U.jordan]) out.push(row(u, "Legacy Kiosk App", "Remote Access 2.0", "OAuth Refresh Token", ms, 2)); // used by two people every day, then nobody
    }
    for (const ms of days.slice(0, 5)) out.push(row(U.taylor, "Field Mobile App", "Remote Access 2.0", "OAuth Refresh Token", ms, 2)); // one more person who stopped using the shared app
  }
  out.push({ UserId: U.casey, Application: "N/A", LoginType: "Other Apex API", LoginSubType: "SOAP API", Status: "Invalid Password", d: dayOf(days[3]), n: 4 }); // refused: not a sign-in
  return out;
}
/** Who signed in since the period began (a summary). Made up. */
function sinceRows(now, ids, kind, byAppQuestion = false) {
  const appRow = (app) => ({ Application: app, LoginType: "Remote Access 2.0", LoginSubType: "OAuth Refresh Token", Status: "Success", m: iso(now - 40 * MIN) });
  const byApp = byAppQuestion && kind === "failures" ? [appRow("Field Mobile App")] : []; // somebody still uses the shared phone app
  const rows = [
    { UserId: U.casey, Application: "Order Sync", LoginType: "Remote Access 2.0", LoginSubType: "OAuth JWT Bearer", Status: "Success", m: iso(now - 90 * MIN) },
    { UserId: U.morgan, Application: "Weekday Reports", LoginType: "Other Apex API", LoginSubType: "SOAP API", Status: "Success", m: iso(now - 300 * MIN) },
  ];
  return [...rows.filter((r) => ids.includes(r.UserId)), ...byApp];
}

/** What the person looking may do in the made-up org: the "unreadable" org has a person without "Manage Users". */
function viewerRows(kind) {
  const set = (manageUsers) => ({ PermissionSet: { PermissionsManageUsers: manageUsers, PermissionsViewAllData: true, PermissionsModifyAllData: false } });
  return kind === "unreadable" ? [set(false), set(false)] : [set(false), set(true)];
}

/** The workitems waiting on an inactive or frozen person. Made up: record names are invented. */
function approvalRows(now, frozen) {
  const mk = (i, actor, name, record, type, process, submitter, daysAgo) => ({
    Id: `04iDEMO0000${String(i).padStart(4, "0")}`, ProcessInstanceId: `04gDEMO0000${String(i).padStart(4, "0")}`, ActorId: actor, Actor: { Name: name }, CreatedDate: iso(now - daysAgo * 24 * 60 * MIN),
    ProcessInstance: { TargetObjectId: `006DEMO0000${String(i).padStart(4, "0")}`, TargetObject: { Name: record, Type: type }, ProcessDefinition: { Name: process }, SubmittedBy: { Name: submitter } },
  });
  return frozen
    ? [mk(3, U.morgan, "Morgan Ellis", "Contoso renewal", "Opportunity", "Discount over 20%", "Riley Quinn", 2)]
    : [mk(1, U.taylor, "Taylor Reyes", "Fabrikam expansion", "Opportunity", "Discount over 20%", "Sam Okafor", 9), { ...mk(1, U.casey, "Casey Brandt", "Fabrikam expansion", "Opportunity", "Discount over 20%", "Sam Okafor", 9), Id: "04iDEMO00009999" }, mk(2, U.taylor, "Taylor Reyes", "Quote 00042", "Quote", "Large quote approval", "Riley Quinn", 4)];
}

/** The answer of GET /limits. Made up: a few real-looking names, one nearly full, one used up, one over, a zero, a concurrent one. */
function limitsBody(kind) {
  const ok = (max, left) => ({ Max: max, Remaining: left });
  const body = {
    ConcurrentSyncReportRuns: ok(20, 19), DailyApiRequests: ok(15000, 12100), DailyAsyncApexExecutions: ok(250000, 247000), DailyBulkApiBatches: ok(15000, 15000),
    DataStorageMB: ok(5120, 4900), FileStorageMB: ok(20480, 20300), HourlySyncReportRuns: ok(500, 492), MassEmail: ok(10, 10), SingleEmail: ok(15, 12),
    ScheduledFlowRunLimit: ok(250000, 249000), PrivateConnectOutboundCalloutHourlyLimitMB: ok(0, 0), DailyApexCursorLimit: ok(10000, 10000), DailyWorkflowEmails: ok(8040, 8040),
  };
  if (kind === "failures") {
    body.DataStorageMB = ok(5120, 716); // 86% used
    body.DailyApiRequests = ok(15000, 0); // used up
    body.FileStorageMB = ok(20480, -35); // over the limit
    body.SingleEmail = ok(15, 20); // a Remaining above Max: counts as nothing used
  }
  return body;
}

/** An object that answers GET like SfApi does, from the made-up org `kind` ("failures", "unreadable" or "quiet"). */
export function demoApi(kind = "failures", now = new Date(), { delayMs = 0 } = {}) {
  const t = now.getTime();
  const quiet = kind === "quiet" || kind === "partial";
  const wait = (ms) => (ms ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve());
  const noAccess = () => new SalesforceError("insufficient access rights on object id", { status: 403, errorCode: "INSUFFICIENT_ACCESS" });
  const { jobs, details } = loadList(t, quiet, kind);
  return {
    apiVersion: "67.0",
    calls: 0,
    query(soql) { return this.get(`/services/data/v67.0/query/?q=${encodeURIComponent(soql)}`); }, // like SfApi.query
    async get(path) {
      this.calls++;
      const url = new URL(path, "https://demo.invalid");
      const p = url.pathname;
      const q = url.searchParams.get("q") || "";
      if (p.endsWith("/jobs/ingest")) {
        await wait(delayMs * 2);
        if (kind === "partial") return { done: true, nextRecordsUrl: null, records: jobs };
        // no fixed order, like the real list: the pages are not newest first
        if (url.searchParams.get("page") === "2") return { done: true, nextRecordsUrl: null, records: [jobs[1], jobs[5], jobs[3], ...jobs.slice(6)] };
        return { done: false, nextRecordsUrl: `${p}?page=2`, records: [jobs[4], jobs[2], jobs[0]] };
      }
      const detail = /\/jobs\/ingest\/([A-Za-z0-9]+)$/.exec(p);
      if (detail) {
        await wait(kind === "partial" ? 0 : delayMs);
        const j = jobs.find((x) => x.id === detail[1]);
        if (!j) throw new SalesforceError("The requested resource does not exist", { status: 404, errorCode: "NOT_FOUND" });
        return { ...j, ...details[j.id], numberRecordsFailed: details[j.id].numberRecordsFailed, retries: 0 };
      }
      if (p.endsWith("/chatter/users/me")) return { id: kind === "unreadable" ? U.riley : U.sam };
      if (p.endsWith("/services/data") || p.endsWith("/services/data/")) return [{ version: "66.0" }, { version: "67.0" }];
      if (p.endsWith("/limits")) {
        await wait(delayMs);
        return limitsBody(kind);
      }
      const dep = /\/metadata\/deployRequest\/([A-Za-z0-9]+)$/.exec(p);
      if (dep) {
        await wait(delayMs * 2);
        if (url.searchParams.get("includeDetails") !== "true") throw new SalesforceError("The demo only answers with includeDetails=true", { status: 400 });
        if (dep[1] === "0AfDEMO00000003") throw new SalesforceError("An unexpected error occurred", { status: 500, errorCode: "UNKNOWN_EXCEPTION" });
        return deployReason(dep[1]);
      }
      if (/\/tooling\/query/.test(p)) {
        await wait(delayMs * 3);
        if (kind === "unreadable") throw new TypeError("Failed to fetch");
        const rows = quiet ? [] : deployRows(t);
        return { size: rows.length, totalSize: rows.length, done: true, records: rows };
      }
      if (/\/query\/?$/.test(p)) {
        await wait(delayMs);
        const rec = (rows) => ({ totalSize: rows.length, done: true, records: rows });
        if (/FROM LoginHistory/i.test(q)) {
          await wait(delayMs * 2);
          if (/GROUP BY/i.test(q)) {
            if (/DAY_ONLY/i.test(q)) {
              const upper = /LoginTime < (\d{4}-\d{2}-\d{2}T[\d:]+Z)/.exec(q);
              return rec(baselineRows(upper ? Date.parse(upper[1]) : t, kind));
            }
            const ids = [...q.matchAll(/'(005[A-Za-z0-9]{12,15})'/g)].map((m) => m[1]);
            return rec(sinceRows(t, ids, kind, !/UserId IN/.test(q))); // the question about apps has no user in it
          }
          return rec(kind === "failures" ? loginRowsFailures(t) : loginRowsQuiet(t)); // the "unreadable" org: only the viewer's own sign-ins, no error
        }
        if (/FROM ProcessInstanceWorkitem/i.test(q)) {
          await wait(delayMs);
          if (kind === "unreadable" && /IsFrozen/i.test(q)) throw noAccess(); // the inactive people could be read, whether anyone is frozen could not
          if (quiet || kind === "unreadable") return rec([]);
          return rec(approvalRows(t, /IsFrozen/i.test(q)));
        }
        if (/FROM FlowInterview/i.test(q)) return rec(quiet ? [] : flowRows(t));
        if (/FROM FlowVersionView/i.test(q)) return rec([{ DurableId: "301DEMO00000001AAA", Label: "Update Opportunity Stage" }, { DurableId: "301DEMO00000002AAA", Label: "Send Welcome Email" }]);
        if (/FROM AsyncApexJob/i.test(q)) {
          if (kind === "unreadable") throw noAccess();
          if (/Status = 'Aborted'/i.test(q)) return rec(kind === "failures" ? abortedRows(t) : []);
          return rec(quiet ? [] : jobRows(t));
        }
        if (/FROM CronTrigger/i.test(q)) {
          if (kind === "failures") throw noAccess(); // the made-up org lets the person read jobs but not scheduled jobs
          return rec(quiet || kind === "unreadable" ? [] : cronRows(t));
        }
        if (/FROM PermissionSetAssignment/i.test(q)) return rec(viewerRows(kind));
        if (/FROM PermissionSet\b/i.test(q)) throw new SalesforceError("No such column 'PermissionsMonitorLoginHistory' on entity 'PermissionSet'", { status: 400, errorCode: "INVALID_FIELD" });
        if (/FROM User/i.test(q)) return rec(Object.entries(USER).map(([Id, Name]) => ({ Id, Name })));
      }
      throw new SalesforceError(`The demo has no answer for ${p}`, { status: 404 });
    },
  };
}

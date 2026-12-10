// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke since yesterday?: a made-up org for ?demo=1. It stands in for the org's REST API (same URLs, same answer
// shapes as a real org gave), so the demo goes through the real read code. Everything here is invented: no real org,
// user or company. Times are counted back from the moment the demo is opened, so they are always inside the period.
import { SalesforceError } from "../../shared/sfconn.js";

export const DEMO_KINDS = [
  { value: "failures", label: "An org where things failed (every kind, repeats, one part that could not be read)" },
  { value: "unreadable", label: "An org where two parts could not be read" },
  { value: "quiet", label: "An org where nothing failed" },
  { value: "partial", label: "An org where nothing failed, but a long list was only partly checked (400 data loads, 100 checked)" },
];
export const DEMO_HINTS = [
  "Change the period to see the start and the time zone change. The sentence at the top counts things, and each section says how many times.",
  "The Flows section groups repeats: one flow that failed four times at the same step shows as one line. Open a section to see its details.",
  "Scheduled jobs could not be read in the first made-up org, so the top sentence says so instead of calling background jobs clean.",
  "Deployments say what went wrong: the components and tests that failed (the first five, then \"and N more\"). One deployment's reason could not be read, and the page says so. Data loads include an older-style (Bulk API 1.0) load; an export is left out.",
  "Use the made-up org list to see three other cases: parts that could not be read, an org where nothing failed, and an org where nothing failed in the 100 data loads that were checked but 300 more were not (the page says \"Not fully checked\", never \"Nothing failed\").",
];

const iso = (ms) => new Date(ms).toISOString().replace("Z", "+0000");
const MIN = 60 * 1000;
const U = { riley: "005DEMO00000001", sam: "005DEMO00000002" };
const USER = { [U.riley]: "Riley Quinn", [U.sam]: "Sam Okafor" };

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
  ];
  const details = {
    "750DEMO00000001": { numberRecordsProcessed: 3, numberRecordsFailed: 2 },
    "750DEMO00000002": { numberRecordsProcessed: 500, numberRecordsFailed: 0 },
    "750DEMO00000003": { numberRecordsProcessed: 10, numberRecordsFailed: 4 },
    "750DEMO00000004": { numberRecordsProcessed: 100, numberRecordsFailed: 0 },
    "750DEMO00000005": { numberRecordsProcessed: 40, numberRecordsFailed: 3 },
    "750DEMO00000006": { numberRecordsProcessed: 900, numberRecordsFailed: 0 },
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
    async get(path) {
      this.calls++;
      const url = new URL(path, "https://demo.invalid");
      const p = url.pathname;
      const q = url.searchParams.get("q") || "";
      if (p.endsWith("/jobs/ingest")) {
        await wait(delayMs * 2);
        if (kind === "partial") return { done: true, nextRecordsUrl: null, records: jobs };
        // no fixed order, like the real list: the pages are not newest first
        if (url.searchParams.get("page") === "2") return { done: true, nextRecordsUrl: null, records: [jobs[1], jobs[5], jobs[3]] };
        return { done: false, nextRecordsUrl: `${p}?page=2`, records: [jobs[4], jobs[2], jobs[0]] };
      }
      const detail = /\/jobs\/ingest\/([A-Za-z0-9]+)$/.exec(p);
      if (detail) {
        await wait(kind === "partial" ? 0 : delayMs);
        const j = jobs.find((x) => x.id === detail[1]);
        if (!j) throw new SalesforceError("The requested resource does not exist", { status: 404, errorCode: "NOT_FOUND" });
        return { ...j, ...details[j.id], numberRecordsFailed: details[j.id].numberRecordsFailed, retries: 0 };
      }
      if (p.endsWith("/services/data") || p.endsWith("/services/data/")) return [{ version: "66.0" }, { version: "67.0" }];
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
        if (/FROM FlowInterview/i.test(q)) return rec(quiet ? [] : flowRows(t));
        if (/FROM FlowVersionView/i.test(q)) return rec([{ DurableId: "301DEMO00000001AAA", Label: "Update Opportunity Stage" }, { DurableId: "301DEMO00000002AAA", Label: "Send Welcome Email" }]);
        if (/FROM AsyncApexJob/i.test(q)) {
          if (kind === "unreadable") throw noAccess();
          return rec(quiet ? [] : jobRows(t));
        }
        if (/FROM CronTrigger/i.test(q)) {
          if (kind === "failures") throw noAccess(); // the made-up org lets the person read jobs but not scheduled jobs
          return rec(quiet || kind === "unreadable" ? [] : cronRows(t));
        }
        if (/FROM User/i.test(q)) return rec(Object.entries(USER).map(([Id, Name]) => ({ Id, Name })));
      }
      throw new SalesforceError(`The demo has no answer for ${p}`, { status: 404 });
    },
  };
}

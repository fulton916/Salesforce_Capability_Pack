// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke: the Background jobs section. Apex jobs (AsyncApexJob) that failed in the period, grouped by class, and
// scheduled jobs (CronTrigger) that are in an error state. Read-only SELECTs.
// A job that threw has Status Failed, its message in ExtendedStatus, NumberOfErrors 0 and no CompletedDate (checked in
// a real org), so NumberOfErrors alone is never used: a job counts when Status is Failed OR NumberOfErrors is above 0.
import { queryRows } from "./what-broke-read.js";
import { cleanText, htmlToText, parseSfDate, groupBy, span, soqlDate, formatUtc, formatClock, countOf, distinctList, joinWords, nf } from "./what-broke-logic.js";

export const MAX_JOBS = 2000;
export const MAX_SCHEDULED = 200;

export const jobQuery = (from) =>
  `SELECT Id, ApexClass.Name, JobType, Status, ExtendedStatus, NumberOfErrors, JobItemsProcessed, TotalJobItems, CreatedDate, CompletedDate, CreatedBy.Name, MethodName FROM AsyncApexJob WHERE (Status = 'Failed' OR NumberOfErrors > 0) AND CreatedDate >= ${soqlDate(from)} ORDER BY CreatedDate DESC`;
// Jobs that were stopped (aborted) with no error are not failures (often on purpose): their own query, own line.
export const abortedQuery = (from) =>
  `SELECT Id, ApexClass.Name, JobType, Status, ExtendedStatus, NumberOfErrors, CreatedDate, CompletedDate, CreatedBy.Name FROM AsyncApexJob WHERE Status = 'Aborted' AND NumberOfErrors = 0 AND CreatedDate >= ${soqlDate(from)} ORDER BY CreatedDate DESC`;
export const scheduledQuery = (from) =>
  `SELECT Id, CronJobDetail.Name, State, NextFireTime, PreviousFireTime, CreatedDate FROM CronTrigger WHERE State = 'ERROR' AND PreviousFireTime >= ${soqlDate(from)} ORDER BY PreviousFireTime DESC`;

/** True when an AsyncApexJob row counts as failed: Status Failed, or any errors. Never NumberOfErrors alone. */
export const jobFailed = (r) => r?.Status === "Failed" || Number(r?.NumberOfErrors) > 0;

const KIND = { BatchApex: "Batch", Queueable: "Queueable", Future: "Future method", ScheduledApex: "Scheduled", BatchApexWorker: "Batch" };

/** Pure: the section's result from the job rows and the scheduled-job rows (or null when those could not be read). */
export function buildJobResult(rows, scheduledRows, { capped = false, scheduledFailed = false, scheduledCapped = false, tz, abortedRows = [], abortedFailed = false, abortedCapped = false } = {}) {
  const jobs = rows.filter(jobFailed).map((r) => ({
    cls: cleanText(r.ApexClass?.Name) || (r.JobType === "Future" ? "A future method" : "An Apex job with no class name"),
    type: KIND[r.JobType] || cleanText(r.JobType) || "Apex job",
    status: cleanText(r.Status),
    message: htmlToText(r.ExtendedStatus),
    errors: Number(r.NumberOfErrors) || 0,
    total: Number(r.TotalJobItems) || 0,
    when: parseSfDate(r.CreatedDate),
    who: cleanText(r.CreatedBy?.Name),
  }));
  const groups = groupBy(jobs, (j) => `${j.cls}\u0000${j.type}`).map((g) => {
    const t = span(g.rows.map((j) => j.when));
    const errors = g.rows.reduce((a, j) => a + j.errors, 0);
    const total = g.rows.reduce((a, j) => a + (j.errors ? j.total : 0), 0);
    const lines = [
      ["Kind", g.rows[0].type],
      ["Salesforce says", distinctList(g.rows.map((j) => j.message), 2) || "no message recorded"],
    ];
    if (errors) lines.push(["Items with errors", total ? `${nf(errors)} of ${nf(total)}` : nf(errors)]);
    lines.push(["Run under", distinctList(g.rows.map((j) => j.who)) || "not recorded"]);
    return {
      title: g.rows[0].cls, times: g.rows.length, first: t.first, last: t.last, lines, scheduled: false,
      csv: { kind: g.rows[0].type, state: "", says: distinctList(g.rows.map((j) => j.message), 2) || "no message recorded", items: errors ? (total ? `${nf(errors)} of ${nf(total)}` : nf(errors)) : "", who: distinctList(g.rows.map((j) => j.who)) || "not recorded", lastRan: null, nextRun: null },
    };
  });
  groups.sort((a, b) => (b.last ?? 0) - (a.last ?? 0));

  const sched = (scheduledRows || []).map((r) => {
    const when = parseSfDate(r.PreviousFireTime) ?? parseSfDate(r.CreatedDate);
    const nextRun = parseSfDate(r.NextFireTime);
    return {
      title: `${cleanText(r.CronJobDetail?.Name) || "A scheduled job"} (scheduled job)`,
      times: 1,
      first: when,
      last: when,
      lines: [
        ["State", "Error: Salesforce stopped running it"],
        ["Last ran", r.PreviousFireTime ? formatClock(parseSfDate(r.PreviousFireTime), tz) : "not recorded"],
        ["Next run", r.NextFireTime ? formatClock(parseSfDate(r.NextFireTime), tz) : "none planned"],
      ],
      scheduled: true,
      csv: { kind: "Scheduled job", state: "Error: Salesforce stopped running it", says: "", items: "", who: "", lastRan: parseSfDate(r.PreviousFireTime), nextRun },
    };
  });
  const things = groups.length + sched.length;
  const all = [...groups, ...sched];
  const runs = jobs.length;
  const caps = [];
  if (capped) caps.push(`Only the newest ${nf(MAX_JOBS)} failed jobs were read. There are more in this period, so the counts are at least these.`);
  if (scheduledCapped) caps.push(`Only the newest ${nf(MAX_SCHEDULED)} scheduled jobs in an error state were read.`);
  // Stopped jobs: not failed, not hidden. A job that was stopped but also had errors is a failed one (jobFailed) and is not here.
  const stopped = (abortedRows || []).filter((r) => r?.Status === "Aborted" && !jobFailed(r));
  const className = (r) => cleanText(r.ApexClass?.Name) || (r.JobType === "Future" ? "A future method" : "An Apex job with no class name");
  const stoppedByClass = groupBy(stopped, className);
  // One line per class and kind, after the failed ones; never counted in `things`.
  const STOPPED_STATE = "Stopped before it finished, often on purpose (not counted as failed)";
  const stoppedGroups = groupBy(stopped, (r) => `${className(r)}\u0000${KIND[r.JobType] || cleanText(r.JobType) || "Apex job"}`).map((g) => {
    const t = span(g.rows.map((r) => parseSfDate(r.CreatedDate)));
    const kind = KIND[g.rows[0].JobType] || cleanText(g.rows[0].JobType) || "Apex job";
    const who = distinctList(g.rows.map((r) => r.CreatedBy?.Name)) || "not recorded";
    return {
      title: `${className(g.rows[0])} (stopped)`, times: g.rows.length, first: t.first, last: t.last, scheduled: false, stopped: true,
      lines: [["Kind", kind], ["State", STOPPED_STATE], ["Started by", who]],
      csv: { kind, state: STOPPED_STATE, says: "", items: "", who, lastRan: null, nextRun: null },
    };
  }).sort((a, b) => (b.last ?? 0) - (a.last ?? 0));
  const shown = [...all, ...stoppedGroups];
  if (abortedCapped) caps.push(`Only the newest ${nf(MAX_JOBS)} stopped Apex jobs were read. There are more in this period, so the counts are at least these.`);
  const stoppedWords = stopped.length
    ? `${countOf(stopped.length, ["Apex job was", "Apex jobs were"])} stopped before ${stopped.length === 1 ? "it" : "they"} finished (${stoppedByClass.length === 1 ? "class" : "classes"}: ${stoppedByClass.slice(0, 5).map((g) => `${g.key}${g.rows.length > 1 ? ` x${nf(g.rows.length)}` : ""}`).join(", ")}${stoppedByClass.length > 5 ? ` and ${nf(stoppedByClass.length - 5)} more` : ""}). This is often on purpose, so ${stopped.length === 1 ? "it is" : "they are"} not counted as failed.`
    : "";
  const parts = [];
  if (groups.length) parts.push(`${countOf(groups.length, ["Apex class", "Apex classes"])} (${nf(runs)} ${runs === 1 ? "run" : "runs"} in all)`);
  if (sched.length) parts.push(`${countOf(sched.length, ["scheduled job", "scheduled jobs"])} in an error state`);
  // The same words as the answer at the top: each Apex class and each scheduled job is one background job.
  return {
    things,
    headline: (parts.length ? `${countOf(things, ["background job", "background jobs"])} failed: ${joinWords(parts)}.` : "No background job failed.")
      + (stopped.length ? ` ${countOf(stopped.length, ["Apex job was", "Apex jobs were"])} stopped before ${stopped.length === 1 ? "it" : "they"} finished (often on purpose, so not counted as failed; listed below).` : ""),
    groups: shown,
    info: ["A job counts as failed when its status is Failed or it reported errors. Jobs are grouped by Apex class."],
    caps,
    notChecked: [...(scheduledFailed ? ["scheduled jobs"] : []), ...(abortedFailed ? ["stopped Apex jobs"] : [])],
    caveats: stoppedWords ? [stoppedWords] : [],
    stopped: stopped.length,
    csvRows: shown.map((g) => [g.title, g.csv.kind, g.csv.state, g.csv.says, g.csv.items, g.csv.who, g.times, formatUtc(g.first), formatUtc(g.last), formatUtc(g.csv.lastRan), formatUtc(g.csv.nextRun)]),
  };
}

export const jobsSection = {
  id: "jobs",
  title: "Background jobs",
  short: "background jobs",
  what: "background jobs",
  noun: ["background job", "background jobs"],
  checked: "We checked Apex jobs (queueable, batch and future methods) with a failed status or errors, and scheduled jobs in an error state, in this period. Jobs that were stopped are listed on their own and not counted as failed.",
  cannotSee: [
    "Apex jobs that Salesforce no longer keeps are not listed.",
    "A scheduled job is listed only if it ran in this period and is in an error state now.",
  ],
  needs: "access to Apex jobs (the permission \"View Setup and Configuration\")",
  setupPath: "/lightning/setup/AsyncApexJobs/home",
  setupLabel: "Open Apex Jobs in Setup",
  csvHeader: ["Job", "Kind", "State", "Salesforce says", "Items with errors", "Run under", "Times", "First (UTC)", "Last (UTC)", "Last ran (UTC)", "Next run (UTC)"],
  async read(api, bounds) {
    const { rows, capped } = await queryRows(api, jobQuery(bounds.from), { cap: MAX_JOBS });
    let scheduled = [];
    let aborted = [];
    let abortedFailed = false;
    let abortedCapped = false;
    try {
      const a = await queryRows(api, abortedQuery(bounds.from), { cap: MAX_JOBS });
      aborted = a.rows;
      abortedCapped = a.capped;
    } catch (e) {
      if (e?.status === 401) throw e;
      abortedFailed = true; // the failed jobs were read; only the stopped ones were not
    }
    let scheduledFailed = false;
    let scheduledCapped = false;
    try {
      const s = await queryRows(api, scheduledQuery(bounds.from), { cap: MAX_SCHEDULED });
      scheduled = s.rows;
      scheduledCapped = s.capped;
    } catch (e) {
      if (e?.status === 401) throw e;
      scheduledFailed = true; // the Apex jobs were read; only the scheduled ones were not
    }
    return buildJobResult(rows, scheduled, { capped, scheduledFailed, scheduledCapped, tz: bounds.tz, abortedRows: aborted, abortedFailed, abortedCapped });
  },
};

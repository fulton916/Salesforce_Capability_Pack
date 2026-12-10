// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke: the Data loads section (Bulk API ingest jobs, 2.0 and the older-style 1.0 ones the same list holds).
// Read-only: only GET of the job list
// (/jobs/ingest, with its pages) and of the detail of single jobs (/jobs/ingest/<id>). The list has no failure count and
// a load with 2 of 3 rows refused still says JobComplete (checked in a real org), so the count is read from each job's
// detail. Row data and result files are never fetched. The list comes in no fixed order (checked in two larger orgs),
// and it also holds exports (operation query / queryAll): those are not data loads and are left out.
import { userNames, inBatches } from "./what-broke-read.js";
import { cleanText, htmlToText, parseSfDate, formatUtc, formatClock, countOf, nf } from "./what-broke-logic.js";

export const MAX_LIST_PAGES = 20; // pages of the job list read
export const MAX_DETAILS = 100; // jobs whose detail is read (the newest in the period)
export const DETAIL_AT_A_TIME = 3;

const JOB_ID = /^[A-Za-z0-9]{15,18}$/;

const STATE_WORDS = {
  JobComplete: "Finished (Salesforce says \"Job complete\" even when some rows were refused)",
  Failed: "Failed",
  Aborted: "Stopped before it finished",
  InProgress: "Still running",
  UploadComplete: "Waiting to run",
  Open: "Still open, waiting for data",
  Closed: "Finished (Salesforce says \"Closed\" even when some rows were refused)", // older-style (Bulk API 1.0) loads
};
const EXPORTS = new Set(["query", "queryAll"]);
export const isExport = (j) => EXPORTS.has(String(j?.operation || ""));
const apiOf = (d) => (d?.jobType === "Classic" ? "1.0 (older style)" : "2.0");
const OPERATION = { insert: "Insert", update: "Update", upsert: "Upsert", delete: "Delete", hardDelete: "Permanent delete" };

/** The job list in the period: GET only, following nextRecordsUrl up to MAX_LIST_PAGES. {jobs (loads only, newest first),
 * exports (how many exports were left out), capped}. Salesforce sends the list in no fixed order, so every page counts. */
export async function listLoads(api, fromMs) {
  let page = await api.get(`/services/data/v${api.apiVersion}/jobs/ingest`);
  const all = [];
  let pages = 1;
  let capped = false;
  for (;;) {
    all.push(...(page?.records || []));
    if (page?.done !== false || !page?.nextRecordsUrl) break;
    if (pages >= MAX_LIST_PAGES) { capped = true; break; }
    page = await api.get(page.nextRecordsUrl);
    pages++;
  }
  const inPeriod = all
    .map((j) => ({ ...j, _when: parseSfDate(j.createdDate) }))
    .filter((j) => Number.isFinite(j._when) && j._when >= fromMs && JOB_ID.test(String(j.id || "")));
  const jobs = inPeriod.filter((j) => !isExport(j)).sort((a, b) => b._when - a._when);
  return { jobs, exports: inPeriod.length - jobs.length, capped };
}

/** True when a load's detail says something went wrong: refused rows, or the whole job failed. */
export const loadFailed = (d) => Number(d?.numberRecordsFailed) > 0 || d?.state === "Failed";

/** True when a load was stopped before it finished and nothing was refused: often on purpose, so it is not a failure. It is
 * shown on its own line (never counted, never hidden). A stopped load that also had refused rows is a failed one. */
export const loadStopped = (d) => d?.state === "Aborted" && !loadFailed(d);

/** Pure: the section's result. `details` are the job details that were read, `names` a Map of user Id (15) -> name. */
export function buildLoadResult(details, names, { inPeriod = details.length, checked = details.length, listCapped = false, couldNotRead = 0, exports = 0, tz } = {}) {
  const bad = details.filter(loadFailed).sort((a, b) => b._when - a._when);
  const stopped = details.filter(loadStopped).sort((a, b) => b._when - a._when);
  const groups = bad.map((d) => {
    const processed = Number(d.numberRecordsProcessed) || 0;
    const failed = Number(d.numberRecordsFailed) || 0;
    const op = OPERATION[d.operation] || cleanText(d.operation) || "Load";
    const who = names.get(String(d.createdById || "").slice(0, 15)) || (d.createdById ? `a user whose name could not be read (${d.createdById})` : "not recorded");
    const lines = [
      ["Object", cleanText(d.object) || "not recorded"],
      ["What it did", op],
      ["Started by", who],
      ["Rows processed", nf(processed)],
      ["Rows that failed", failed ? `${nf(failed)} of ${nf(processed)}` : "0"],
      ["Bulk API", apiOf(d)],
      ["State", STATE_WORDS[d.state] || cleanText(d.state) || "not recorded"],
    ];
    const msg = htmlToText(d.errorMessage);
    if (msg) lines.push(["Salesforce says", msg]);
    return { title: `${op} ${cleanText(d.object) || "records"}`, times: 1, first: d._when, last: d._when, lines, failedRows: failed, who, processed, state: d.state, stateWords: STATE_WORDS[d.state] || cleanText(d.state) || "", api: apiOf(d), says: msg, op, object: cleanText(d.object) };
  });
  const rowsFailed = groups.reduce((a, g) => a + g.failedRows, 0);
  const caps = [];
  if (listCapped) caps.push(`The list of loads is long and was read only up to ${MAX_LIST_PAGES} pages, so some loads in this period may be missing.`);
  const looked = checked + couldNotRead; // the newest loads asked about
  if (inPeriod > looked) caps.push(`${nf(inPeriod)} loads ran in this period. Only the newest ${nf(looked)} were ${couldNotRead ? "looked at" : "checked"}; the older ${nf(inPeriod - looked)} were not${couldNotRead ? " checked" : ""}.`);
  // Loads that could not be read are not a cut of the list: they are said as what they are (a gap), not as "cut short".
  const gaps = couldNotRead ? [`${nf(couldNotRead)} ${couldNotRead === 1 ? "load" : "loads"} could not be read, so ${couldNotRead === 1 ? "it is" : "they are"} not counted.`] : [];
  const stoppedLine = (d) => `${OPERATION[d.operation] || cleanText(d.operation) || "Load"} ${cleanText(d.object) || "records"} (${formatClock(d._when, tz)})`;
  const stoppedWords = stopped.length
    ? `${countOf(stopped.length, ["data load was", "data loads were"])} stopped before ${stopped.length === 1 ? "it" : "they"} finished. This is often on purpose, so ${stopped.length === 1 ? "it is" : "they are"} not counted as failed: ${stopped.slice(0, 5).map(stoppedLine).join("; ")}${stopped.length > 5 ? `; and ${nf(stopped.length - 5)} more` : ""}.`
    : "";
  const total = `${listCapped ? "at least " : ""}${nf(inPeriod)}`;
  const coverage = inPeriod > looked
    ? (couldNotRead ? `${nf(checked)} of the newest ${nf(looked)} data loads (${total} in all)` : `the newest ${nf(looked)} of ${total} data loads`)
    : couldNotRead ? `${nf(checked)} of ${total} data loads`
      : listCapped ? `the ${nf(inPeriod)} data loads that were listed` : "";
  return {
    things: groups.length,
    coverage,
    headline: (groups.length
      ? `${countOf(groups.length, ["data load", "data loads"])} had a problem${rowsFailed ? `, ${nf(rowsFailed)} ${rowsFailed === 1 ? "row" : "rows"} refused in all` : ""}. ${nf(checked)} ${checked === 1 ? "load was" : "loads were"} checked.`
      : `No data load failed. ${nf(checked)} ${checked === 1 ? "load was" : "loads were"} checked.`)
      + (stopped.length ? ` ${countOf(stopped.length, ["load was", "loads were"])} stopped before ${stopped.length === 1 ? "it" : "they"} finished (often on purpose, so not counted as failed; listed below).` : ""),
    groups,
    info: ["The number of failed rows comes from each load's own detail. The rows themselves and the result files are not read.", ...(exports ? [`${nf(exports)} ${exports === 1 ? "export (a query)" : "exports (queries)"} in this period ${exports === 1 ? "was" : "were"} left out: ${exports === 1 ? "it is" : "they are"} not data loads.`] : [])],
    caps,
    gaps,
    caveats: [...(stoppedWords ? [stoppedWords] : []), ...(exports ? [`${nf(exports)} ${exports === 1 ? "export (a query)" : "exports (queries)"} in this period ${exports === 1 ? "was" : "were"} left out: ${exports === 1 ? "it is" : "they are"} not data loads.`] : [])],
    stopped: stopped.length,
    notChecked: couldNotRead ? ["some data loads"] : [],
    csvRows: [
      ...groups.map((g) => [g.object, g.op, formatUtc(g.first), g.who, g.processed, g.failedRows, g.stateWords, g.api, g.says]),
      ...stopped.map((d) => [cleanText(d.object), OPERATION[d.operation] || cleanText(d.operation) || "Load", formatUtc(d._when), names.get(String(d.createdById || "").slice(0, 15)) || "not recorded", Number(d.numberRecordsProcessed) || 0, 0, "Stopped before it finished (not counted as failed)", apiOf(d), ""]),
    ],
  };
}

export const loadsSection = {
  id: "loads",
  title: "Data loads",
  short: "data loads",
  what: "data loads",
  noun: ["data load", "data loads"],
  checked: "We checked data loads started in this period (Data Loader, Data Import and other Bulk API loads, 2.0 and the older 1.0) for refused rows or a failed load.",
  cannotSee: [
    "Exports (queries run through the Bulk API) are not data loads and are not checked.",
    "Loads from the Data Import Wizard may not be listed.",
    "Rows refused inside one load are counted, not listed: Salesforce keeps them in the load's result file, which this page does not read.",
  ],
  needs: "the permission \"API Enabled\"",
  setupPath: "/lightning/setup/AsyncApiJobStatus/home",
  setupLabel: "Open Bulk Data Load Jobs in Setup",
  csvHeader: ["Object", "What it did", "Started (UTC)", "Started by", "Rows processed", "Rows failed", "State", "Bulk API", "Salesforce says"],
  async read(api, bounds) {
    const { jobs, capped, exports } = await listLoads(api, bounds.from);
    const wanted = jobs.slice(0, MAX_DETAILS);
    let firstError = null;
    const got = await inBatches(wanted, DETAIL_AT_A_TIME, async (j) => {
      try {
        const d = await api.get(`/services/data/v${api.apiVersion}/jobs/ingest/${j.id}`);
        return { ...j, ...d, _when: j._when };
      } catch (e) {
        if (e?.status === 401) throw e;
        firstError ||= e;
        return null;
      }
    });
    const details = got.filter(Boolean);
    if (wanted.length && !details.length) throw firstError; // none could be read: the section could not be checked
    const names = await userNames(api, details.filter((d) => loadFailed(d) || loadStopped(d)).map((d) => d.createdById));
    return buildLoadResult(details, names, { inPeriod: jobs.length, checked: details.length, listCapped: capped, couldNotRead: wanted.length - details.length, exports, tz: bounds.tz });
  },
};

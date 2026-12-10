// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke: the Flows section. Flow runs (FlowInterview) that ended in an error in the period, repeats grouped into one
// line. Read-only SELECTs. The Error field holds HTML links: it is turned into plain text and only ever shown as text.
import { soqlString } from "../../shared/sfconn.js";
import { queryRows } from "./what-broke-read.js";
import { htmlToText, cleanText, parseSfDate, groupBy, span, soqlDate, formatUtc, countOf, distinctList, nf } from "./what-broke-logic.js";

export const MAX_RUNS = 2000; // the most flow runs one reading keeps (the newest)
const MAX_VERSION_IDS = 200; // the most flow versions asked about for their names

/** A run label with the time Salesforce adds at the end ("My Flow 12/9/2026, 7:45 PM") taken off, so repeats group. */
export function stripRunStamp(label) {
  return cleanText(label).replace(/\s+\d{1,2}\/\d{1,2}\/\d{4},?\s+\d{1,2}:\d{2}(:\d{2})?\s*([AP]M)?$/i, "").trim();
}

export const flowQuery = (from) =>
  `SELECT Id, InterviewLabel, InterviewStatus, CurrentElement, Error, CreatedDate, CreatedBy.Name, FlowVersionViewId FROM FlowInterview WHERE InterviewStatus = 'Error' AND CreatedDate >= ${soqlDate(from)} ORDER BY CreatedDate DESC`;

/** The flow's own name from its version, for the Ids given: Map(first 15 letters of the Id -> label). Never throws except for a lost login. */
async function versionLabels(api, ids) {
  const labels = new Map();
  const list = [...new Set(ids.filter(Boolean).map((i) => String(i).slice(0, 15)))].slice(0, MAX_VERSION_IDS);
  for (let i = 0; i < list.length; i += 100) {
    const part = list.slice(i, i + 100);
    try {
      const { rows } = await queryRows(api, `SELECT DurableId, Label FROM FlowVersionView WHERE DurableId IN (${part.map(soqlString).join(", ")})`, { cap: 300 });
      for (const r of rows) if (r.Label) labels.set(String(r.DurableId).slice(0, 15), cleanText(r.Label));
    } catch (e) {
      if (e?.status === 401) throw e;
      return { labels, failed: true };
    }
  }
  return { labels, failed: false };
}

/** Pure: the section's result from the rows read and the flow names found. */
export function buildFlowResult(rows, labels, { capped = false, namesFailed = false } = {}) {
  let fromFlow = 0;
  let fromRun = 0;
  const runs = rows.map((r) => {
    const own = labels.get(String(r.FlowVersionViewId || "").slice(0, 15));
    if (own) fromFlow++; else fromRun++;
    return {
      name: own || stripRunStamp(r.InterviewLabel) || "(a flow with no name)",
      step: cleanText(r.CurrentElement),
      message: htmlToText(r.Error),
      when: parseSfDate(r.CreatedDate),
      who: cleanText(r.CreatedBy?.Name),
    };
  });
  const groups = groupBy(runs, (r) => `${r.name}\u0000${r.step}\u0000${r.message}`).map((g) => {
    const first = g.rows[0];
    const t = span(g.rows.map((r) => r.when));
    return {
      title: first.name,
      times: g.rows.length,
      first: t.first,
      last: t.last,
      lines: [
        ["Step", first.step || "not recorded"],
        ["Salesforce says", first.message || "no message recorded"],
        ["Run recorded under", distinctList(g.rows.map((r) => r.who)) || "not recorded"],
      ],
      flow: first.name,
    };
  });
  groups.sort((a, b) => (b.last ?? 0) - (a.last ?? 0));
  const flows = new Set(runs.map((r) => r.name));
  const info = [
    fromRun === 0 ? "Flow names come from the flows themselves."
      : fromFlow === 0 ? "Flow names come from the label saved with each run, which a flow builder can change."
        : `Flow names come from the flows themselves for ${countOf(fromFlow, ["run", "runs"])} and from the label saved with the run for ${countOf(fromRun, ["run", "runs"])}; a flow builder can change that label.`,
    "\"Run recorded under\" is the user Salesforce saved with the run. For a flow that starts by itself, such as a scheduled flow, that is not necessarily the person who caused it.",
  ];
  const caveats = [];
  if (namesFailed) { const w = "The flows' own names could not be read, so the labels saved with the runs are shown."; info.push(w); caveats.push(w); }
  const caps = capped ? [`Only the newest ${nf(MAX_RUNS)} failed runs were read. There are more in this period, so the counts are at least these.`] : [];
  const lines = groups.length;
  return {
    things: flows.size,
    headline: flows.size
      ? `${countOf(flows.size, ["flow", "flows"])} failed, ${nf(runs.length)} ${runs.length === 1 ? "time" : "times"} in all${lines !== flows.size ? ` (${countOf(lines, ["different failure", "different failures"])})` : ""}.`
      : "No flow ended in an error.",
    groups,
    info,
    caps,
    caveats,
    notChecked: [],
    csvRows: groups.map((g) => [g.flow, g.lines[0][1], g.lines[1][1], g.times, formatUtc(g.first), formatUtc(g.last), g.lines[2][1]]),
  };
}

export const flowsSection = {
  id: "flows",
  title: "Flows",
  short: "flows",
  what: "flow runs",
  noun: ["flow", "flows"],
  checked: "We checked flow runs that ended in an error in this period.",
  cannotSee: [
    "A flow that handles its own error with a fault path did not stop with an error, so it is not listed.",
    "Runs that Salesforce no longer keeps are not listed. We do not know how long it keeps them.",
    "We have not tested screen flows, so a screen flow that failed may be missing or may look different here.",
  ],
  needs: "access to flow runs (for example the permission \"Manage Flow\" or \"View Setup and Configuration\")",
  setupPath: "/lightning/setup/Pausedflows/home",
  setupLabel: "Open Paused and Failed Flow Interviews in Setup",
  csvHeader: ["Flow", "Step", "Salesforce says", "Times", "First (UTC)", "Last (UTC)", "Run recorded under"],
  async read(api, bounds) {
    const { rows, capped } = await queryRows(api, flowQuery(bounds.from), { cap: MAX_RUNS });
    const ids = rows.map((r) => r.FlowVersionViewId);
    const { labels, failed } = rows.length ? await versionLabels(api, ids) : { labels: new Map(), failed: false };
    return buildFlowResult(rows, labels, { capped, namesFailed: failed });
  },
};

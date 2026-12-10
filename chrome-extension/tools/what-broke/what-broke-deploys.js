// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke: the Deployments section. Tooling API DeployRequest rows that failed, partly succeeded or were canceled in
// the period. Read-only: one SELECT through the Tooling query. In a real org ErrorMessage was empty, so the counts of
// components and tests that failed are the facts shown. A validation (CheckOnly) changes nothing in the org.
import { queryRows } from "./what-broke-read.js";
import { cleanText, htmlToText, parseSfDate, soqlDate, formatUtc, countOf, joinWords, nf } from "./what-broke-logic.js";

export const MAX_DEPLOYS = 500;

export const deployQuery = (from) =>
  `SELECT Id, Status, CheckOnly, NumberComponentErrors, NumberComponentsDeployed, NumberComponentsTotal, NumberTestErrors, NumberTestsCompleted, NumberTestsTotal, CreatedDate, CompletedDate, CreatedBy.Name, ErrorMessage FROM DeployRequest WHERE Status IN ('Failed', 'SucceededPartial', 'Canceled') AND CreatedDate >= ${soqlDate(from)} ORDER BY CreatedDate DESC`;

const STATUS = { Failed: "Failed", SucceededPartial: "Partly succeeded", Canceled: "Canceled" };

/** Pure: the section's result from the DeployRequest rows. */
export function buildDeployResult(rows, { capped = false } = {}) {
  const groups = rows.map((r) => {
    const when = parseSfDate(r.CreatedDate);
    const who = cleanText(r.CreatedBy?.Name) || "not recorded";
    const only = r.CheckOnly === true;
    const compErr = Number(r.NumberComponentErrors) || 0;
    const compTotal = Number(r.NumberComponentsTotal) || 0;
    const testErr = Number(r.NumberTestErrors) || 0;
    const testTotal = Number(r.NumberTestsTotal) || 0;
    const lines = [
      ["Result", STATUS[r.Status] || cleanText(r.Status) || "not recorded"],
      ["Started by", who],
      ["Components with errors", compTotal ? `${nf(compErr)} of ${nf(compTotal)}` : nf(compErr)],
    ];
    if (testTotal || testErr) lines.push(["Tests that failed", `${nf(testErr)} of ${nf(testTotal)}`]);
    lines.push(["Only a check?", only ? "Yes, a validation: it only checked, and changed nothing in the org" : "No, this was a real deployment"]);
    const msg = htmlToText(r.ErrorMessage);
    if (msg) lines.push(["Salesforce says", msg]);
    return { title: `${only ? "Validation (check only)" : "Deployment"} by ${who}`, times: 1, first: when, last: when, lines, status: r.Status, only, who, compErr, testErr };
  });
  const by = (st) => groups.filter((g) => g.status === st).length;
  const bits = [];
  if (by("Failed")) bits.push(`${nf(by("Failed"))} failed`);
  if (by("SucceededPartial")) bits.push(`${nf(by("SucceededPartial"))} partly succeeded`);
  if (by("Canceled")) bits.push(`${nf(by("Canceled"))} canceled`);
  const checks = groups.filter((g) => g.only).length;
  return {
    things: groups.length,
    headline: groups.length
      ? `${countOf(groups.length, ["deployment", "deployments"])} did not go through: ${joinWords(bits)}.${checks ? ` ${nf(checks)} of them ${checks === 1 ? "was" : "were"} only a check (validation).` : ""}`
      : "No deployment failed.",
    groups,
    info: [],
    caps: capped ? [`Only the newest ${nf(MAX_DEPLOYS)} deployments were read. There are more in this period, so the counts are at least these.`] : [],
    notChecked: [],
    csvRows: groups.map((g) => [g.title, STATUS[g.status] || g.status || "", formatUtc(g.first), g.who, g.compErr, g.testErr, g.only ? "yes" : "no"]),
  };
}

export const deploysSection = {
  id: "deploys",
  title: "Deployments",
  short: "deployments",
  what: "deployments",
  noun: ["deployment", "deployments"],
  checked: "We checked deployments and validations started in this period that failed, partly succeeded or were canceled.",
  cannotSee: [
    "Deployments that Salesforce no longer keeps are not listed.",
    "Salesforce gave no error text for the deployments we tested, so the page shows how many components and tests failed. Open the deployment in Setup for the details.",
  ],
  needs: "the permission \"View Setup and Configuration\" or \"Deploy Change Sets\"",
  setupPath: "/lightning/setup/DeployStatus/home",
  setupLabel: "Open Deployment Status in Setup",
  csvHeader: ["What", "Result", "Started (UTC)", "Started by", "Components with errors", "Tests that failed", "Only a check"],
  async read(api, bounds) {
    const { rows, capped } = await queryRows(api, deployQuery(bounds.from), { tooling: true, cap: MAX_DEPLOYS });
    return buildDeployResult(rows, { capped });
  },
};

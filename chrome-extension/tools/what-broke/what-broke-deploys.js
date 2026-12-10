// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke: the Deployments section. Tooling API DeployRequest rows that failed, partly succeeded or were canceled in
// the period (one SELECT through the Tooling query). In a real org ErrorMessage was empty, so the reason is read from the
// deployment's own result: GET /metadata/deployRequest/<id>?includeDetails=true (a read, checked in a developer org),
// for the newest MAX_REASONS of them, a few at a time, each on its own. It answers the components that failed (type,
// name, line, problem), the tests that failed and the coverage warnings. A deployment or validation that passed is never
// fetched (the SELECT does not return it). A validation (CheckOnly) changes nothing in the org.
import { queryRows, inBatches } from "./what-broke-read.js";
import { cleanText, htmlToText, decodeName, parseSfDate, soqlDate, formatUtc, formatClock, countOf, joinWords, nf } from "./what-broke-logic.js";

export const MAX_DEPLOYS = 500;
export const MAX_REASONS = 20; // deployments whose reason is read (the newest)
export const REASONS_AT_A_TIME = 3;
export const SHOWN = 5; // problems shown per kind on the page and in the copied summary
export const KEPT = 200; // problems kept per kind for the CSV
const TEXT_MAX = 400;

// The address is built only from an Id of this shape (a DeployRequest Id starts with 0Af).
export const DEPLOY_ID = /^0Af[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
export const reasonPath = (version, id) => `/services/data/v${version}/metadata/deployRequest/${id}?includeDetails=true`;

export const deployQuery = (from) =>
  `SELECT Id, Status, CheckOnly, ChangeSetName, NumberComponentErrors, NumberComponentsDeployed, NumberComponentsTotal, NumberTestErrors, NumberTestsCompleted, NumberTestsTotal, CreatedDate, CompletedDate, CreatedBy.Name, ErrorMessage FROM DeployRequest WHERE Status IN ('Failed', 'SucceededPartial', 'Canceled') AND CreatedDate >= ${soqlDate(from)} ORDER BY CreatedDate DESC`;

const STATUS = { Failed: "Failed", SucceededPartial: "Partly succeeded", Canceled: "Canceled" };

/** Org text as plain text, at most TEXT_MAX letters. `cuts.n` counts the texts that were shortened (said in the notes). */
const shorten = (s, cuts) => {
  const t = htmlToText(s);
  if (t.length <= TEXT_MAX) return t;
  if (cuts) cuts.n++;
  return `${t.slice(0, TEXT_MAX)}...`;
};
/** A component or test name: URL-encoded names ("SFTL Widget %28Test%29 Layout") are shown as they read. */
const nameOf = (s) => cleanText(decodeName(s));
const list = (v) => (Array.isArray(v) ? v : v && typeof v === "object" ? [v] : []);

/** Pure: what a deploy request's result says went wrong, as plain text lines. `body` is the answer of the read. Every
 * piece of org text goes through htmlToText; nothing here is HTML. {components, tests, coverage, says, total*}. */
export function parseReason(body) {
  const cuts = { n: 0 };
  const short = (s) => shorten(s, cuts);
  const dr = body?.deployResult || body || {};
  const det = dr.details || {};
  const comps = list(det.componentFailures).map((c) => {
    const where = [cleanText(c?.componentType), nameOf(c?.fullName)].filter(Boolean).join(" ") || "A component";
    const line = Number(c?.lineNumber) > 0 ? ` line ${Number(c.lineNumber)}` : "";
    return `${where}${line}: ${short(c?.problem) || "no problem text given"}`;
  });
  const rt = det.runTestResult || {};
  const tests = list(rt.failures).map((f) => {
    const who = [nameOf(f?.name), nameOf(f?.methodName)].filter(Boolean).join(".") || "A test";
    return `${who}: ${short(f?.message) || "no message given"}`;
  });
  const coverage = list(rt.codeCoverageWarnings).map((w) => {
    const name = nameOf(w?.name);
    return `${name ? `${name}: ` : ""}${short(w?.message) || "no message given"}`;
  });
  return {
    components: comps.slice(0, KEPT), tests: tests.slice(0, KEPT), coverage: coverage.slice(0, KEPT),
    totalComponents: comps.length, totalTests: tests.length, totalCoverage: coverage.length,
    firstComponent: list(det.componentFailures).map((c) => nameOf(c?.fullName)).find(Boolean) || "",
    says: short(dr.errorMessage),
    cut: cuts.n,
    // The list itself may be longer than what is kept for the file.
    dropped: Math.max(0, list(det.componentFailures).length - KEPT) + Math.max(0, list(rt.failures).length - KEPT) + Math.max(0, list(rt.codeCoverageWarnings).length - KEPT),
  };
}

/** Why a reason could not be read, in a few plain words. */
function whyNot(e) {
  if (e?.status === 403 || /INSUFFICIENT_ACCESS|NO_ACCESS/i.test(String(e?.errorCode || ""))) return "Salesforce did not let you read it";
  if (e?.status === 404) return "Salesforce no longer has it";
  return "the read failed";
}

const more = (n) => `and ${nf(n)} more`;

/** Pure: the section's result from the DeployRequest rows. `reasons` is a Map of Id -> parseReason() result, or
 * {error: "why"} for a reason that could not be read; null when no reasons were read at all (then no reason lines). */
export function buildDeployResult(rows, { capped = false, reasons = null, tz } = {}) {
  let unread = 0;
  let cutTexts = 0;
  let droppedProblems = 0;
  const groups = rows.map((r) => {
    const when = parseSfDate(r.CreatedDate);
    const who = cleanText(r.CreatedBy?.Name) || "not recorded";
    const only = r.CheckOnly === true;
    const compErr = Number(r.NumberComponentErrors) || 0;
    const compTotal = Number(r.NumberComponentsTotal) || 0;
    const testErr = Number(r.NumberTestErrors) || 0;
    const testTotal = Number(r.NumberTestsTotal) || 0;
    const changeSet = cleanText(r.ChangeSetName);
    const id = cleanText(r.Id);
    const lines = [["Result", STATUS[r.Status] || cleanText(r.Status) || "not recorded"], ["Started by", who]];
    if (changeSet) lines.push(["Change set", changeSet]);
    if (id) lines.push(["Deployment Id", id]);
    lines.push(["Components with errors", compTotal ? `${nf(compErr)} of ${nf(compTotal)}` : nf(compErr)]);
    if (testTotal || testErr) lines.push(["Tests that failed", `${nf(testErr)} of ${nf(testTotal)}`]);
    lines.push(["Only a check?", only ? "Yes, a validation: it only checked, and changed nothing in the org" : "No, this was a real deployment"]);
    const msg = htmlToText(r.ErrorMessage);
    if (msg) lines.push(["Salesforce says", msg]);

    // What went wrong, from the deployment's own result.
    const full = [...lines];
    const brief = [...lines];
    const detail = { components: [], tests: [], coverage: [], says: "", unread: "" };
    const got = reasons ? reasons.get(r.Id) : undefined;
    if (reasons && got && !got.error) {
      Object.assign(detail, { components: got.components, tests: got.tests, coverage: got.coverage, says: got.says });
      cutTexts += got.cut || 0;
      droppedProblems += got.dropped || 0;
      const kinds = [
        ["Component problem", got.components, got.totalComponents, "Component problems"],
        ["Failed test", got.tests, got.totalTests, "Failed tests"],
        ["Coverage warning", got.coverage, got.totalCoverage, "Coverage warnings"],
      ];
      for (const [one, items, total, many] of kinds) {
        for (const t of items.slice(0, SHOWN)) full.push([one, t]);
        if (total > SHOWN) full.push([many, more(total - SHOWN)]);
        if (items.length) brief.push([one, items.length > 1 ? `${items[0]} (${more(total - 1)})` : items[0]]);
      }
      if (got.says && got.says !== msg) { full.push(["Salesforce says", got.says]); brief.push(["Salesforce says", got.says]); }
      if (!got.totalComponents && !got.totalTests && !got.totalCoverage && !got.says && !msg) {
        const none = ["What went wrong", "Salesforce listed no component, test or coverage problem for this deployment. Open it in Setup for the details."];
        full.push(none);
        brief.push(none);
      }
    } else if (reasons && got?.error) {
      unread++;
      detail.unread = got.error;
      const line = ["What went wrong", `The reason could not be read (${got.error}). Open the deployment in Setup for the details.`];
      full.push(line);
      brief.push(line);
    }
    // Two deployments by one person must not read the same: add the first component that failed (or how many failed) and the time.
    const firstFailed = got && !got.error && got.firstComponent ? `${got.firstComponent}${got.totalComponents > 1 ? ` and ${nf(got.totalComponents - 1)} more` : ""}` : "";
    const hint = [firstFailed || (compErr ? countOf(compErr, ["component with errors", "components with errors"]) : testErr ? countOf(testErr, ["failed test", "failed tests"]) : ""), Number.isFinite(when) ? formatClock(when, tz) : ""].filter(Boolean).join(", ");
    return {
      title: `${only ? "Validation (check only)" : "Deployment"} by ${who}${changeSet ? ` (change set ${changeSet})` : ""}${hint ? `: ${hint}` : ""}`,
      times: 1, first: when, last: when, lines: full, summaryLines: brief, status: r.Status, only, who, compErr, testErr, compTotal, testTotal, changeSet, id, says: msg || detail.says, detail,
    };
  });
  const by = (st) => groups.filter((g) => g.status === st).length;
  const bits = [];
  if (by("Failed")) bits.push(`${nf(by("Failed"))} failed`);
  if (by("SucceededPartial")) bits.push(`${nf(by("SucceededPartial"))} partly succeeded`);
  if (by("Canceled")) bits.push(`${nf(by("Canceled"))} canceled`);
  const checks = groups.filter((g) => g.only).length;
  const tail = [];
  if (checks) tail.push(`${nf(checks)} of them ${checks === 1 ? "was" : "were"} only a check (validation).`);
  if (unread) tail.push(`The reason could not be read for ${nf(unread)} of them.`);
  if (reasons && rows.length > MAX_REASONS) tail.push(`Reasons were read for the newest ${MAX_REASONS} only; the others show counts.`);
  // What the page, the copy and the CSV must say is missing (not the same as the headline's tail: this is what makes the file not complete).
  const gaps = [];
  if (unread) gaps.push(`The reason could not be read for ${countOf(unread, ["deployment", "deployments"])}; the Reason column of the file says which.`);
  if (reasons && rows.length > MAX_REASONS) gaps.push(`Reasons were read for the newest ${MAX_REASONS} deployments only; the other ${nf(rows.length - MAX_REASONS)} have counts but no reason.`);
  if (droppedProblems) gaps.push(`${nf(droppedProblems)} more problems were found than the ${nf(KEPT)} per kind and deployment that are kept, so the file does not list them all.`);
  if (cutTexts) gaps.push(`${countOf(cutTexts, ["problem text was", "problem texts were"])} longer than ${nf(TEXT_MAX)} letters and shortened (the end is replaced by "...").`);
  return {
    things: groups.length,
    headline: groups.length
      ? `${countOf(groups.length, ["deployment", "deployments"])} did not go through: ${joinWords(bits)}.${tail.length ? ` ${tail.join(" ")}` : ""}`
      : "No deployment failed.",
    groups,
    info: [],
    gaps,
    caps: capped ? [`Only the newest ${nf(MAX_DEPLOYS)} deployments were read. There are more in this period, so the counts are at least these.`] : [],
    notChecked: [],
    csvRows: groups.map((g) => [
      g.title, STATUS[g.status] || g.status || "", formatUtc(g.first), g.who, g.changeSet, g.id,
      g.compErr, g.compTotal, g.testErr, g.testTotal, g.only ? "yes" : "no", g.says,
      g.detail.components.join("\n"), g.detail.tests.join("\n"), g.detail.coverage.join("\n"), g.detail.unread ? `could not be read (${g.detail.unread})` : "",
    ]),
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
    `The reason (the components and tests that failed) is read for the newest ${MAX_REASONS} deployments in this period only; the first ${SHOWN} problems of each kind are shown, the rest are counted. The CSV file lists more. A reason Salesforce no longer has is said to be unreadable.`,
  ],
  needs: "the permission \"View Setup and Configuration\" or \"Deploy Change Sets\"",
  setupPath: "/lightning/setup/DeployStatus/home",
  setupLabel: "Open Deployment Status in Setup",
  csvHeader: [
    "What", "Result", "Started (UTC)", "Started by", "Change set", "Deployment Id", "Components with errors", "Components in all", "Tests that failed", "Tests in all", "Only a check", "Salesforce says",
    "Component problems", "Failed tests", "Coverage warnings", "Reason",
  ],
  async read(api, bounds) {
    const { rows, capped } = await queryRows(api, deployQuery(bounds.from), { tooling: true, cap: MAX_DEPLOYS });
    const reasons = new Map();
    const wanted = rows.slice(0, MAX_REASONS);
    await inBatches(wanted, REASONS_AT_A_TIME, async (r) => {
      if (!DEPLOY_ID.test(String(r.Id || ""))) { reasons.set(r.Id, { error: "the deployment Id is not one we can ask about" }); return; }
      try {
        reasons.set(r.Id, parseReason(await api.get(reasonPath(api.apiVersion, r.Id))));
      } catch (e) {
        if (e?.status === 401) throw e; // a lost login stops the section; anything else is only this one reason
        reasons.set(r.Id, { error: whyNot(e) });
      }
    });
    return buildDeployResult(rows, { capped, reasons: wanted.length ? reasons : null, tz: bounds.tz });
  },
};

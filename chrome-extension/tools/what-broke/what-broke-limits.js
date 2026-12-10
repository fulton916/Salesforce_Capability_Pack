// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke: the Limits section ("needs attention now"). GET /services/data/vXX.0/limits answers about 75 entries of
// {Max, Remaining} (checked in a developer org). A limit is flagged when 80% or more of it is used; at 100% it is "used up".
// This is a reading of NOW: the chosen period does not change it. Rules chosen here:
//  - Max of 0 (or not a number) is skipped: nothing to judge.
//  - used = Max - Remaining. A Remaining below 0 means over the limit (shown as used up, over the limit); a Remaining above
//    Max would be a negative use and counts as 0 used.
//  - Limits named "Concurrent..." or "...ConcurrentClients" count what is running at one moment: one reading says little, so
//    they are left out and the page says so.
//  - "Daily..." limits count the last 24 hours, "Hourly..." the last hour, "Monthly..." a month; the page says which.
import { countOf, joinWords, nf } from "./what-broke-logic.js";

export const FLAG_AT = 0.8;
export const limitsPath = (version) => `/services/data/v${version}/limits`;

// Plain names for the limits an admin knows. Anything else gets its own name split into words (see plainLimitName).
const NAMES = {
  DailyApiRequests: "Daily API requests",
  DataStorageMB: "Data storage",
  FileStorageMB: "File storage",
  SingleEmail: "Daily emails to single recipients",
  MassEmail: "Daily mass emails",
  DailyWorkflowEmails: "Daily emails sent by workflow",
  DailyAsyncApexExecutions: "Daily background Apex runs (batch, queueable, future)",
  DailyAsyncApexTests: "Daily Apex test runs",
  DailyBulkApiBatches: "Daily Bulk API batches",
  DailyBulkV2QueryJobs: "Daily Bulk API 2.0 query jobs",
  DailyBulkV2QueryFileStorageMB: "Daily Bulk API 2.0 query file storage",
  ScheduledFlowRunLimit: "Scheduled flow runs",
  ScheduledPathRunLimit: "Scheduled paths in flows",
  DailyStandardVolumePlatformEvents: "Daily platform events (standard volume)",
  DailyDeliveredPlatformEvents: "Daily platform events delivered",
  HourlyPublishedPlatformEvents: "Platform events published per hour",
  HourlyPublishedStandardVolumePlatformEvents: "Platform events (standard volume) published per hour",
  MonthlyPlatformEventsUsageEntitlement: "Monthly platform events",
  HourlySyncReportRuns: "Report runs per hour (run on screen)",
  HourlyAsyncReportRuns: "Report runs per hour (run in the background)",
  HourlyDashboardRefreshes: "Dashboard refreshes per hour",
  HourlyDashboardResults: "Dashboard results per hour",
  HourlyTimeBasedWorkflow: "Time-based workflow actions per hour",
  DailyStreamingApiEvents: "Daily streaming API events",
  DailyGenericStreamingApiEvents: "Daily generic streaming events",
  DailyDurableStreamingApiEvents: "Daily durable streaming events",
  DailyDurableGenericStreamingApiEvents: "Daily durable generic streaming events",
  HourlyODataCallout: "OData callouts per hour",
  DailyScratchOrgs: "Daily scratch orgs",
  ActiveScratchOrgs: "Active scratch orgs",
  PermissionSets: "Custom permission sets",
};

/** A limit's name in plain words: a known name, else its own name split into words ("DailyApexCursorLimit" -> "Daily apex cursor limit").
 * `raw` is always kept for the detail line. */
export function plainLimitName(raw) {
  const key = String(raw || "");
  if (NAMES[key]) return NAMES[key];
  const words = key
    .replace(/MB$/, " (MB)")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/\s+/g, " ")
    .trim();
  return words ? `${words.charAt(0).toUpperCase()}${words.slice(1).toLowerCase().replace(/\bapi\b/g, "API").replace(/\bmb\b/g, "MB")}` : "A limit";
}

/** True for a limit that counts what is running at one moment. */
export const isConcurrent = (raw) => /^Concurrent|ConcurrentClients$/.test(String(raw || ""));

/** What a limit counts over, in a few words ("" when unknown). Daily limits count the last 24 hours, not the calendar day. */
export function windowWords(raw) {
  const k = String(raw || "");
  if (/^Daily/.test(k)) return "The last 24 hours (not the calendar day)";
  if (/^Hourly|PerHour|HourlyLimit/.test(k)) return "The last hour";
  if (/^Monthly|MonthlyLimit/.test(k)) return "A month";
  return "";
}

const isMb = (raw) => /MB$/.test(String(raw || ""));
const unitOf = (raw) => (isMb(raw) ? " MB" : "");

/** First letter lower case: "Daily API requests" -> "daily API requests" (acronyms stay). */
const lowerFirst = (s) => `${s.charAt(0).toLowerCase()}${s.slice(1)}`;

/** A number as Salesforce sends it (a number, or a numeric string); null, "" , true or [] are NaN, not 0. */
const strictNumber = (x) => ((typeof x === "number" || (typeof x === "string" && x.trim() !== "")) ? Number(x) : NaN);

/** Pure: the section's result from the body of GET /limits. Throws when the body is not a list of limits (the section then
 * says it could not be read, never "nothing"). */
export function buildLimitsResult(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("The limits answer was not a list of limits.");
  const all = [];
  let skippedZero = 0;
  let notUnderstood = 0;
  const left = [];
  for (const [raw, v] of Object.entries(body)) {
    const max = strictNumber(v?.Max);
    const remaining = strictNumber(v?.Remaining);
    if (!v || typeof v !== "object" || !Number.isFinite(max) || !Number.isFinite(remaining)) { notUnderstood++; continue; }
    if (max <= 0) { skippedZero++; continue; }
    if (isConcurrent(raw)) { left.push({ raw, max, remaining }); continue; }
    const used = Math.max(0, max - remaining); // a Remaining above Max is not a negative use
    const fraction = used / max;
    all.push({ raw, name: plainLimitName(raw), max, remaining, used, fraction, over: remaining < 0, usedUp: fraction >= 1, flagged: fraction >= FLAG_AT, windowText: windowWords(raw), unit: unitOf(raw) });
  }
  // Nothing usable at all (not one limit with a maximum): that is a reading that failed, not "no limit is nearly used up".
  if (!all.length && !left.length && !skippedZero) throw new Error("The limits answer held no limits.");
  all.sort((a, b) => b.fraction - a.fraction || a.name.localeCompare(b.name));
  const flagged = all.filter((x) => x.flagged);
  // never a percentage above what is true: 99.7% shows as 99%
  const pct = (x) => (x.usedUp ? 100 : Math.min(99, Math.floor(x.fraction * 100)));
  const groups = flagged.map((x) => ({
    title: x.name,
    times: 1, first: null, last: null, whenText: "",
    lines: [
      ["Used", x.usedUp ? `${x.over ? "Over the limit" : "Used up"}: ${nf(x.used)} of ${nf(x.max)}${x.unit}` : `${pct(x)}%: ${nf(x.used)} of ${nf(x.max)}${x.unit}`],
      ["Left", `${nf(Math.max(0, x.remaining))}${x.unit}`],
      ...(x.windowText ? [["Counts over", x.windowText]] : []),
      ["Salesforce's name for it", x.raw],
    ],
    limit: x,
  }));
  const the = (x) => `the ${lowerFirst(x.name)}${/limit$/i.test(x.name) ? "" : " limit"}`; // "the data storage limit", not "the apex cursor limit limit"
  const said = (x) => (x.usedUp ? `${the(x)} is used up` : `${the(x)} is ${pct(x)}% used`);
  const phrase = flagged.length <= 2 ? joinWords(flagged.map(said)) : `${nf(flagged.length)} limits at ${Math.round(FLAG_AT * 100)}% or more (the fullest: ${said(flagged[0])})`;
  const caveats = [];
  if (left.length) caveats.push(`${countOf(left.length, ["limit", "limits"])} that count what is running at one moment (such as report runs at the same time) ${left.length === 1 ? "is" : "are"} not judged: one reading says too little about them.`);
  return {
    things: flagged.length,
    phrase,
    headline: flagged.length
      ? `${countOf(flagged.length, ["limit is", "limits are"])} ${Math.round(FLAG_AT * 100)}% used or more. ${nf(all.length)} limits were checked.`
      : `No limit is ${Math.round(FLAG_AT * 100)}% used. ${nf(all.length)} limits were checked.`,
    groups,
    info: [
      `A limit is shown when ${Math.round(FLAG_AT * 100)}% or more of it is used, and called used up at 100%. Storage is in MB.`,
      "Daily limits count the last 24 hours, not the calendar day. Hourly limits count the last hour.",
      `Limits that Salesforce reports with a maximum of 0 (${nf(skippedZero)} now) are skipped.${notUnderstood ? ` ${nf(notUnderstood)} entries in a shape this page does not understand were skipped.` : ""}`,
    ],
    caps: [],
    // An entry with a Max or Remaining that is missing or not a number is not read as 0 ("Used up"): it is not understood, so the
    // section does not claim that every limit was checked.
    notChecked: notUnderstood ? [countOf(notUnderstood, ["limit", "limits"])] : [],
    caveats,
    // The limits that are not judged are in the file too, with their numbers and a state that says so (the page names them in a note).
    csvRows: [...all.map((x) => [x.name, x.raw, x.max, x.remaining, `${x.usedUp ? 100 : Math.floor(x.fraction * 1000) / 10}%`, x.unit.trim() || "count", x.windowText, x.usedUp ? (x.over ? "Over the limit" : "Used up") : x.flagged ? "Needs attention" : "Fine"]),
      ...left.map((x) => [plainLimitName(x.raw), x.raw, x.max, x.remaining, "", unitOf(x.raw).trim() || "count", windowWords(x.raw), "Not judged (counts what is running at one moment)"])],
  };
}

export const limitsSection = {
  id: "limits",
  kind: "attention",
  title: "Limits nearly used up",
  short: "limits",
  what: "the org's limits",
  noun: ["limit nearly used up", "limits nearly used up"],
  checked: "We checked the org's usage limits (daily API requests, data and file storage, emails, background Apex, flow runs, platform events, report runs and more). This is a reading of right now and does not depend on the period.",
  cannotSee: [
    "Limits that count what is running at one moment (concurrent limits) are not judged: one reading says too little.",
    "Limits with a maximum of 0 are skipped. Limits that Salesforce does not list here are not checked.",
    "The numbers are what Salesforce reports right now. Daily limits count the last 24 hours, not the calendar day.",
  ],
  needs: "the permission \"View Setup and Configuration\"",
  setupPath: "/lightning/setup/CompanyProfileInfo/home",
  setupLabel: "Open Company Information in Setup",
  csvHeader: ["Limit", "Salesforce's name", "Maximum", "Left", "Used", "Unit", "Counts over", "State"],
  async read(api) {
    return buildLimitsResult(await api.get(limitsPath(api.apiVersion)));
  },
};

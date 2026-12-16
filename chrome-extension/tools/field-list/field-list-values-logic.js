// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Field list for Excel", counting each value of a picklist (issue 273): pure words, sorting and the CSV (no browser, no network).
// Honesty rules: a value Salesforce did not count is "Could not be counted", "Not counted" or "Not counted (stopped)", never 0; a percent is of all the
// records the person can see; a multi-select record counts once under each of its values.

import { percentWords, percentNumber } from "./field-list-logic.js";
import { toCsv } from "../../shared/csv.js";

const MULTI_TAIL = " A record that has a known value and also an unknown one appears only under the known value, and a value held only in such records (for example \"Alpha;Omega\") is not named until you press \"Find values outside the list\".";
export const MULTI_NOTE = `This is a multi-select picklist: a record that holds "Email;Phone" is counted once under Email and once under Phone, so the percents can add up to more than 100%.${MULTI_TAIL}`;
export const VALUE_RULE_NOTE = "Each count is the number of records you are allowed to see that hold the value; the percent is of all those records. A value that Salesforce could not count says so and is never shown as 0.";
export const VALUE_COLUMNS = ["Object", "Field", "Value label", "Stored value", "Status", "Records", "Of", "Percent", "Note"];

const nf = (n) => Number(n).toLocaleString("en-US");

/** The picklist and multi-select fields of one object, by label: `[{api, label, kind, can, why, text}]` (`text` is the choice's words). */
export function valueFields(rows, objectApi) {
  return rows
    .filter((r) => r.object === objectApi && r.valueCount && r.valueCount.kind !== "none")
    .map((r) => ({
      api: r.api, label: r.label, kind: r.valueCount.kind, can: r.valueCount.can, why: r.valueCount.why,
      text: `${r.label} (${r.api}), ${r.valueCount.kind === "multi" ? "multi-select picklist" : "picklist"}${r.valueCount.can ? "" : ", cannot be counted"}`,
    }))
    .sort((a, b) => a.label.localeCompare(b.label) || a.api.localeCompare(b.api));
}

const MARK = { active: "", inactive: "inactive", novalue: "", outside: "" }; // "No value" and the outside row are their own label: no pill that repeats it
const MULTI_ROW_NOTE = "A record can hold several values, so percents can add up to more than 100%.";
const STATUS = { active: "active", inactive: "inactive", novalue: "no value", outside: "outside list" };
export const INACTIVE_NOTE = "Not an active value of this field: it was made inactive, or it was never in the list (this field accepts any value).";
export const OUTSIDE_NOTE = "Records whose values are all outside the known values: values that were made inactive, or never in the list. These values are not named here yet: the page's \"Find values outside the list\" names them. A record that holds a known value and also an unknown one is counted only under the known value.";
/** After a complete read: `o` is `res.outside`; the number is the records read. */
export const outsideDoneNote = (o) => `Records whose values are all outside the active values. The values outside the list were read from all ${nfw(o.read)} record${o.read === 1 ? "" : "s"} that have a value and are listed by name in the rows above.`;
const nfw = (n) => Number(n).toLocaleString("en-US");

/** The multi-select note for the page: after a complete read of the stored values the last sentence no longer holds. */
export function multiNote(res, offered = true) {
  const o = res.outside;
  if (o && o.state === "complete") return MULTI_NOTE.replace(MULTI_TAIL, " Values outside the list were read by name, so a record that holds one is counted under it too.");
  const head = " A record that has a known value and also an unknown one appears only under the known value, and a value held only in such records (for example \"Alpha;Omega\")";
  if (o && o.state === "partial") {
    const of = o.expected !== null && o.expected !== undefined ? ` of ${nfw(o.expected)}` : "";
    return MULTI_NOTE.replace(MULTI_TAIL, `${head} is not named unless it is in the first ${nfw(o.read)}${of} records: values outside the list were read from only those records, so a value held only by the other records is not named.`);
  }
  if (!offered) return MULTI_NOTE.replace(MULTI_TAIL, `${head} is not named, because no value could be counted, so values outside the list are not read.`);
  return MULTI_NOTE;
}

/** The entries of a result as shown: the counted ones plus, after "Find values outside the list", one row for each stored value that has no row yet
 *  (state `counted` after a complete read, `partial` after a read that stopped or gave up: those are never complete counts). */
export function shownEntries(res) {
  const o = res.outside;
  if (!o || o.state === "failed" || !o.extra || !o.extra.length) return res.entries;
  const state = o.state === "complete" ? "counted" : "partial";
  return [...res.entries, ...o.extra.map((x) => ({ status: "inactive", label: x.value, value: x.value, state, n: x.n, problem: "", raw: "", fromRead: true }))];
}

/** Whether to offer "Find values outside the list": a multi-select of which at least one value was counted, with records that have a value (or it is not known). `cost` is `readCost(res)`. */
export function canFindOutside(res, cost) {
  return res.kind === "multi" && res.state === "ok" && res.entries.some((e) => e.state === "counted") && !(cost && cost.n === 0);
}

/** What the read would cost, said before it runs. `cost` is `{n, pages}` from `readCost(res)`. */
export function costWords(field, cost) {
  const base = `This reads the value of ${field.label} on every record that has one, and nothing else. Nothing is changed.`;
  if (cost.n === null) return `${base} How many records that is is not known, so the number of requests is not known either; each request reads up to 2,000 records.`;
  return `${base} That is ${nfw(cost.n)} record${cost.n === 1 ? "" : "s"}, about ${nfw(cost.pages)} request${cost.pages === 1 ? "" : "s"} of up to 2,000 records.`;
}

/** What the person must be told about the read of the stored values: `[{text, short, raw}]` (`short` goes in every CSV row). */
export function outsideNotes(res) {
  const o = res.outside;
  if (!o) return [];
  const of = o.expected !== null && o.expected !== undefined ? ` of ${nfw(o.expected)}` : "";
  if (o.state === "failed" && o.stopped) return []; // a stop before the first page is not a failure: the page says so in one line
  if (o.state === "failed") return [{ text: `The values stored on the records could not be read. ${o.problem}`, short: "The values stored on the records could not be read.", raw: o.raw || "" }];
  if (o.state === "partial") {
    const why = o.stopped ? "The read was stopped" : "The read gave up";
    return [{
      text: `${why} after the first ${nfw(o.read)}${of} records. The values found below come from those records only and their counts are not complete (at least that many records); a value held only by the other records is not shown.${o.problem ? ` ${o.problem}` : ""}`,
      short: `Values outside the list were read from the first ${nfw(o.read)}${of} records only, so counts of values read this way are not complete.`, raw: o.raw || "",
    }];
  }
  if (o.mismatch && o.mismatch.length) {
    const list = o.mismatch.slice(0, 5).map((m) => `${m.label} (counted ${nfw(m.before)}, read ${nfw(m.now)})`).join(", ") + (o.mismatch.length > 5 ? `, and ${nfw(o.mismatch.length - 5)} more` : "");
    return [{
      text: `Reading the records gave different numbers from the first count for ${list}. Records may have changed while counting. The first count is kept in the table.`,
      short: "A re-read of the records gave different numbers for some values (records may have changed while counting); the first count is kept.", raw: "",
    }];
  }
  return [];
}

/** Entries in the order shown: named values (active and inactive) counted ones by count, high first (then label), then the ones not counted, then the outside row, "No value" last. */
export function sortEntries(entries) {
  const rank = (e) => (e.status === "novalue" ? 3 : e.status === "outside" ? 2 : e.state === "counted" ? 0 : 1);
  const byN = (a, b) => (rank(a) === 0 || (a.state === "partial" && b.state === "partial") ? (b.n - a.n) : 0);
  return [...entries].sort((a, b) => rank(a) - rank(b) || byN(a, b) || String(a.label).localeCompare(String(b.label)));
}

/** Why an entry has no number, in words. */
function partialNote(o) {
  return `Found in the first ${nf(o.read)}${o.expected !== null && o.expected !== undefined ? ` of ${nf(o.expected)}` : ""} records only: not a complete count.`;
}
export const outsidePartialNote = (o) => `Records whose values are all outside the known values. The read of the records ${o.stopped ? "stopped" : "gave up"} after the first ${nf(o.read)}${o.expected !== null && o.expected !== undefined ? ` of ${nf(o.expected)}` : ""} records, so only the values found in those records are named in the rows above; a value held only by the other records is not named.`;
function whyNot(e) {
  if (e.state === "stopped") return "Not counted (stopped)";
  if (e.state === "notasked") return e.problem || "Not counted";
  return e.problem || "Could not be counted";
}

/** The table for the page and file: `{total, rows: [{entry, label, stored, records, percent, marker, note, kind}]}` for a result of `readValueCounts`. */
export function valueTable(res) {
  const total = res.total && res.total.state === "ok" ? res.total.n : null;
  const done = !!res.outside && res.outside.state === "complete";
  const part = res.outside && res.outside.state === "partial" ? res.outside : null;
  const rows = sortEntries(shownEntries(res)).map((e) => {
    const counted = e.state === "counted";
    const partial = e.state === "partial";
    const note = partial ? partialNote(part) : counted ? (e.status === "inactive" ? INACTIVE_NOTE : e.status === "outside" ? (done ? outsideDoneNote(res.outside) : part ? outsidePartialNote(part) : OUTSIDE_NOTE) : "") : whyNot(e);
    return {
      entry: e, label: e.label, stored: e.status === "novalue" || e.status === "outside" ? "" : e.value,
      records: counted ? nf(e.n) : partial ? `at least ${nf(e.n)}` : e.state === "stopped" ? "Not counted (stopped)" : e.state === "notasked" ? "Not counted" : "Could not be counted",
      percent: counted && total !== null ? percentWords(e.n, total) : "",
      marker: MARK[e.status] || "", note, kind: counted ? "value" : "warn",
    };
  });
  return { total, rows };
}

/** One line for the page: what was counted. */
export function valueSummary(res, obj, field) {
  if (res.state === "norecords") return `${obj.label} has no records, so there is nothing to count.`;
  if (res.state === "failed") return "";
  const counted = res.entries.filter((e) => e.state === "counted").length;
  const t = res.total && res.total.state === "ok" ? `${nf(res.total.n)} record${res.total.n === 1 ? "" : "s"} you can see` : "an unknown number of records";
  return `${field.label}: ${nf(counted)} of ${nf(res.entries.length)} value${res.entries.length === 1 ? "" : "s"} counted, out of ${t} in ${obj.label}.`;
}

const nameOf = (label, api) => (label && label !== api ? `${label} (${api})` : api);

/** The CSV for Excel (BOM, quotes, formula guard of shared/csv.js): one row per value. */
export function valuesCsv(res, obj, field) {
  const t = valueTable(res);
  const caveats = [...res.notes, ...outsideNotes(res)].map((n) => n.short || n.text).join(" ");
  const body = t.rows.map((r) => {
    const e = r.entry;
    const counted = e.state === "counted";
    return [
      nameOf(obj.label, obj.api), nameOf(field.label, field.api), e.label, r.stored, STATUS[e.status],
      counted ? String(e.n) : "", t.total !== null ? String(t.total) : "",
      counted && t.total !== null ? percentNumber(e.n, t.total) : "",
      [r.note, res.kind === "multi" ? MULTI_ROW_NOTE : "", caveats].filter(Boolean).map((s) => (/[.!?]$/.test(s.trim()) ? s : s + ".")).join(" "),
    ];
  });
  return toCsv([VALUE_COLUMNS, ...body]);
}

const safe = (s) => String(s).replace(/[^A-Za-z0-9_-]+/g, "_");
const pad2 = (n) => String(n).padStart(2, "0");
/** "field-values_Account-Industry_2026-12-15.csv" */
export function valuesFileName(objectApi, fieldApi, now = new Date()) {
  return `field-values_${safe(objectApi)}-${safe(fieldApi)}_${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}.csv`;
}

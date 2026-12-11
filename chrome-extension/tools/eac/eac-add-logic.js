// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Einstein Activity Capture": the words and rules for the button "Add these people from here". Pure: no page, no network, no storage.
// The page part is eac-add.js; the one code that can send a change is shared/org-write.js (the named action "addToEacConfiguration"),
// which this file only names. What Salesforce answers to such a create has never been seen in a real org: nothing here assumes it.
import { toCsv } from "../../shared/csv.js";

export const ADD_ACTION = "addToEacConfiguration";
export const ADD_OBJECT = "UserEmailCalendarSync";
export const MAX_PART = 200;
const id15 = (v) => (v ? String(v).slice(0, 15) : "");
const num = (n) => Number(n).toLocaleString("en-US");
const people = (n) => `${num(n)} ${n === 1 ? "person" : "people"}`;

export const SETTINGS_LINE = "To add these people from here, turn on \"Allow changes to Salesforce\" in the extension's Settings. The text above stays available.";
export const NOT_TRIED_TEXT = "Not tried in a real org yet. Add one person first and check in Setup.";
export const MEANING_TEXT = "Adding puts these people in the configuration: their email and calendar may start to be captured and shared as the configuration says, they may have to connect their account, and this cannot be undone from here (Remove is the other way, with its limits).";
export const UNSEEN_TEXT = "What Salesforce answers to this has never been seen here: which Id it gives, what it does for someone who is already in a configuration, for someone without permission, or in a configuration of more than 500 users. So after the save the configuration is read again, and only who is then in it counts as added.";
export const CHECKING_TEXT = "Checking whether you may do this…";
export const PREVIEW_TEXT = "Preparing the preview…";
export const READING_AGAIN_TEXT = "Reading the configuration again…";
export const BUTTON_TEXT = "Add these people from here";
export const FOOTER_READ_ONLY = "Read-only: this page only reads from your org and never changes anything. Changes are prepared as text for you to load yourself. Nothing about the users is saved.";
export const FOOTER_CHANGES = "This page reads from your org. Because \"Allow changes to Salesforce\" is on in Settings, it can also add the people on the Add list to one configuration, but only after a preview and your confirmation. Move and Remove are only prepared as text for you to load yourself. Nothing about the users is saved here.";
export const AFTER_ADD_DONE = "The lists on this page were read again, so they show who is in the configuration now.";
export const NEXT_PART_TEXT = (done, total) => `Part ${done} of ${total} is done. The next part is below, with a new preview.`;

/** Why the button is not offered, or null. `access`: null (not asked yet), { state: "checking" } or { state: "read", can: {ok, why} } or { state: "unreadable" }. */
export function addView({ allowed, access, count }) {
  if (allowed !== true) return { state: "quiet", why: SETTINGS_LINE };
  if (!access || access.state === "checking") return { state: "checking", why: CHECKING_TEXT };
  if (access.state !== "read" || access.can?.ok !== true) return { state: "cannot", why: `You cannot add people from here. ${access.state === "read" ? access.can?.why || "" : "Whether you may could not be read."} You can still load the text above.`.replace(/ {2,}/g, " ") };
  if (!count) return { state: "nothing", why: "Nobody on this list can be added." };
  return { state: "button", why: "" };
}

/** The parts of 200: [[item...], ...]. */
export function splitParts(items) {
  const out = [];
  for (let i = 0; i < items.length; i += MAX_PART) out.push(items.slice(i, i + MAX_PART));
  return out;
}
/** "This goes in parts of 200 people. This is part 2 of 3." for more than 200 people; "" otherwise. `done` parts are behind, `left` people are still to add. */
export function partLine({ done = 0, left }) {
  const total = done + Math.ceil(left / MAX_PART);
  if (total <= 1) return { text: "", part: 1, total: 1, size: Math.min(left, MAX_PART) };
  const size = Math.min(left, MAX_PART);
  return { text: `${left > MAX_PART || done > 0 ? `More than ${MAX_PART} people go in parts of ${MAX_PART}, one part per save.` : ""} This is part ${done + 1} of ${total}: ${people(size)}.`.trim(), part: done + 1, total, size };
}

/** The records the action takes for these items (`items`: { userId } from planChange) and one configuration. */
export const addRecords = (items, configId) => items.map((i) => ({ AssignedId: i.userId, ConfigurationId: configId }));

/** True when the user is directly in this configuration in these assignment rows. */
export const inConfiguration = (assignments, userId, configId) => (assignments || []).some((a) => id15(a?.AssignedId) === id15(userId) && id15(a?.ConfigurationId) === id15(configId));

export const RESULT_ORDER = ["added", "acceptedNotShown", "acceptedUnchecked", "unknownIn", "unknownOut", "unknownUnchecked", "refused", "changed", "notSent", "already", "otherConfig", "inactive"];
export const RESULT_WORDS = {
  added: ["Added", "Reading the configuration again shows this person in it."],
  acceptedNotShown: ["Accepted, but not in the configuration", "Salesforce accepted it, but the person does not show up in the configuration yet. Check in Setup, and read again in a minute."],
  acceptedUnchecked: ["Accepted, not checked", "Salesforce accepted it, but the configuration could not be read again, so we cannot say whether the person is in it. Check in Setup."],
  unknownIn: ["Answer lost, in the configuration now", "The answer from Salesforce was lost. The person is in the configuration now, but we cannot say whether this save did it. Nothing was sent again."],
  unknownOut: ["Answer lost, not in the configuration", "The answer from Salesforce was lost, and the person is not in the configuration (yet). Nothing was sent again. Check in Setup, and read again in a minute, before you try again."],
  unknownUnchecked: ["Answer lost, not checked", "The answer from Salesforce was lost and the configuration could not be read again. Nothing was sent again. Check in Setup before you try again."],
  refused: ["Refused by Salesforce", "Salesforce did not add this person."],
  changed: ["Not sent: changed since the preview", "This person changed after the preview (someone else, or your org's automation), so they were not sent."],
  notSent: ["Not sent", "This person was not sent."],
  already: ["Already in it", "Already in this configuration: nothing to do."],
  otherConfig: ["In another configuration", "In another configuration, so not added here. Use Move to change that."],
  inactive: ["Inactive", "Inactive user: not added."],
};
const SKIP_KIND = { alreadyThere: "already", useMove: "otherConfig", profileOnly: "otherConfig", inactive: "inactive", badId: "notSent" };
const ROW_KIND = { already: "already", otherConfig: "otherConfig", inactive: "inactive", unreadable: "notSent" };

const refusal = (r) => (r.errors?.length ? r.errors.map((e) => e.message).filter(Boolean).join(" | ") : r.message || "");

/** One person's result in plain words.
 *  `row`: a row of the result of savePlan. `after`: the assignments read after the save (an array), or null when they could not be read.
 *  Only a person who is in the configuration in `after` counts as added: Salesforce's "success" is only "accepted". */
export function kindOfRow(row, after, configId) {
  switch (row.status) {
    case "skipped": return ROW_KIND[row.code] || "notSent";
    case "changed": return "changed";
    case "failed": return "refused";
    case "notsent": return "notSent";
    case "saved": return after === null ? "acceptedUnchecked" : inConfiguration(after, row.userId, configId) ? "added" : "acceptedNotShown";
    case "unknown": return after === null ? "unknownUnchecked" : inConfiguration(after, row.userId, configId) ? "unknownIn" : "unknownOut";
    default: return "notSent";
  }
}

/** Every person of a run, one line each: [{ name, userId, kind, result, words, says }]. `skipped`: the page's own plan.skipped ({name, code, detail}), listed after the people that were sent. */
export function judgeAdd({ result, configId, after, skipped = [] }) {
  const rows = result.rows.map((r) => {
    const kind = kindOfRow(r, after, configId), [result_, words] = RESULT_WORDS[kind];
    const extra = kind === "changed" || kind === "notSent" ? (r.reason || "").replace(/^Changed since the preview, not added\.\s*/, "") : "";
    return { name: r.name, userId: r.userId, kind, result: result_, words: extra && kind === "changed" ? `${words} ${extra}` : extra && kind === "notSent" ? `${words} ${extra}` : words, says: kind === "refused" ? refusal(r) : "" };
  });
  const seen = new Set(rows.map((r) => id15(r.userId)));
  for (const s of skipped) {
    const kind = SKIP_KIND[s.code] || "notSent", [result_, words] = RESULT_WORDS[kind];
    if (s.userId && seen.has(id15(s.userId))) continue;
    rows.push({ name: s.name, userId: s.userId || "", kind, result: result_, words: s.detail ? `${words} (${s.detail})` : words, says: "" });
  }
  return rows;
}

/** { kind: n } for the rows. */
export function tallyAdd(rows) {
  const t = {};
  for (const r of rows) t[r.kind] = (t[r.kind] || 0) + 1;
  return t;
}

/** One sentence: how many are really in the configuration, and what else happened. `stopped`: why the save stopped, or null. */
export function summaryAdd(rows, { stopped = null, configName = "" } = {}) {
  const t = tallyAdd(rows), where = configName ? ` in ${configName}` : " in the configuration";
  const parts = [`${people(t.added || 0)} added and confirmed${where}`];
  const more = (k, text) => { if (t[k]) parts.push(`${num(t[k])} ${text}`); };
  more("acceptedNotShown", "accepted by Salesforce but not in the configuration");
  more("acceptedUnchecked", "accepted by Salesforce, not checked");
  more("unknownIn", "with a lost answer, in the configuration now");
  more("unknownOut", "with a lost answer, not in the configuration");
  more("unknownUnchecked", "with a lost answer, not checked");
  more("refused", "refused by Salesforce");
  more("changed", "not sent because they changed since the preview");
  more("notSent", "not sent");
  more("already", "already in it");
  more("otherConfig", "in another configuration");
  more("inactive", "inactive");
  return `${parts.join(". ")}.${stopped ? ` The save stopped because ${stopped}.` : ""}`;
}

/** The results as a CSV (text): one line per person. */
export function addResultsCsv(rows) {
  return toCsv([["Person", "User Id", "Result", "What it means", "Salesforce says"], ...rows.map((r) => [r.name, r.userId, r.result, r.words, r.says])]);
}

/** Which people still need a look (anything but added and the three "nothing to do" kinds). */
export const needsLook = (rows) => rows.filter((r) => !["added", "already", "otherConfig", "inactive"].includes(r.kind));

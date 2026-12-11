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
export const AGAIN_TEXT = "Yes, add these people again: they may be added twice";
export const COMPARED_TEXT = "I compared this Id with the one in Setup";
export const COMPARE_FIRST_TEXT = "Tick the box that says you compared the configuration Id with Setup first. Nothing was prepared.";
/** The line about people sent earlier in this visit who are not in the configuration (yet): not offered again, so nobody is added twice. */
export const HELD_TEXT = (n, pulled) => `${num(n)} ${n === 1 ? "person was" : "people were"} sent earlier in this visit and ${n === 1 ? "is" : "are"} still not shown in the configuration (or the answer was lost), so ${n === 1 ? "this person is" : "they are"} not offered again here: ${n === 1 ? "they" : "they"} may be in the configuration already, and sending again could add ${n === 1 ? "them" : "them"} twice. ${pulled ? "The lists were pulled again since. If you checked in Setup that they are not in it, tick the box to offer them again." : "Click Pull data again to read the org first; after that you can choose to offer them again."}`;
export const OFFERED_TEXT = (n) => `${num(n)} ${n === 1 ? "person was" : "people were"} sent earlier in this visit and ${n === 1 ? "is" : "are"} offered again because you ticked the box below: ${n === 1 ? "they" : "they"} may be added twice.`;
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

/** Takes out of an Add plan the people a save was already sent for in this visit (`isHeld(configId, userId)`), unless `again` (only offered after the page
 *  was pulled again, and ticked). `plan.held` lists them either way (so the tick can be undone); `plan.heldBack` says they were left out. Changes the plan. */
export function holdBack(plan, isHeld, { again = false } = {}) {
  plan.held = []; plan.heldBack = false;
  if (!plan || plan.action !== "add" || !plan.targetId || !Array.isArray(plan.items)) return plan;
  const kept = [];
  for (const i of plan.items) (isHeld(plan.targetId, i.userId) ? plan.held : kept).push(i);
  if (plan.held.length && again !== true) { plan.items = kept; plan.heldBack = true; }
  return plan;
}

// ---------- people without Einstein Activity Capture access ----------
/** The reason a person is left out of the Add list. */
export const NO_ACCESS_REASON = "No Einstein Activity Capture access: give them the permission first, then add them.";
/** What is known and what is not, said next to the tick that brings them in. */
export const NO_ACCESS_KNOWN_TEXT = "What we know: this page read who has Einstein Activity Capture access (a permission set with \"Use Einstein Activity Capture\" or \"... Standard\", also through a profile or a group), and these people are not on that list. Salesforce's own Setup offers only people who have access. What we do not know: whether this page read the access correctly in your org, and what Salesforce does with someone who is added without access. Nobody has seen that.";
/** In the preview, after a name, for a person brought in without access. */
export const NO_ACCESS_MARK = "No access found on this page: will be added anyway, so capture may not start until they have it.";
/** A preview line (name and notes) with the no-access note after it, as a new sentence. */
export const withNoAccessMark = (text) => `${String(text).replace(/[.\s]+$/, "")}. ${NO_ACCESS_MARK}`;
/** When the list of people with access could not be read, so nobody is left out because of it. */
export const ACCESS_UNKNOWN_TEXT = "Whether these people have Einstein Activity Capture access could not be checked (the list of people with access could not be read, or not completely), so nobody was left out because of it. Check in Setup (Users, open the person, Permission Set Assignments) that they have access before you add them.";
/** Added to a result line of someone brought in without access whose result is not "added". */
const NO_ACCESS_AFTER = "This page did not find Einstein Activity Capture access for this person.";
/** One sentence above the confirmation panel: how many of the people about to be added have no access found (the panel marks them row by row only). "" when none. */
export const noAccessCountLine = (n) => (n > 0 ? `${num(n)} of them ${n === 1 ? "has" : "have"} no Einstein Activity Capture access as far as this page can tell.` : "");
export const anywayLabel = (n) => `Add ${n === 1 ? "this person" : `these ${num(n)} people`} anyway`;
/** One line for the Add part under the preview, or "". */
export function accessLine(plan) {
  if (!plan || plan.action !== "add") return "";
  if (plan.accessUnknown) return ACCESS_UNKNOWN_TEXT;
  const n = plan.noAccess?.length || 0;
  if (!n) return "";
  if (plan.noAccessIn) return `${people(n)} without access found ${n === 1 ? "is" : "are"} on this list because you ticked the box. They will be added to the configuration, but this page found no Einstein Activity Capture access for them, so capture may not start until they have it.`;
  return `${people(n)} ${n === 1 ? "is" : "are"} left out of this list: no Einstein Activity Capture access found. Give them the permission first, then add them (named in the preview above).`;
}
/** Takes the people without Einstein Activity Capture access out of an Add plan (after holdBack), or marks them when `anyway`. Changes the plan.
 *  `ids`: a Set of 15 character Ids of people with access, or null when that list could not be read (then nobody is left out because of it).
 *  Left out: `plan.noAccess` (and a skipped entry with the code "noAccess", after the other reasons). Brought in: they stay in `plan.items`, each with `noAccess: true`. */
export function applyAccess(plan, ids, { anyway = false } = {}) {
  plan.noAccess = []; plan.noAccessIn = false; plan.accessUnknown = false;
  if (!plan || plan.action !== "add" || plan.error || !Array.isArray(plan.items)) return plan;
  if (!(ids instanceof Set)) { plan.accessUnknown = true; return plan; }
  const keep = [];
  for (const i of plan.items) (ids.has(id15(i.userId)) ? keep : plan.noAccess).push(i);
  if (!plan.noAccess.length) return plan;
  if (anyway === true) { for (const i of plan.noAccess) i.noAccess = true; plan.noAccessIn = true; return plan; }
  plan.items = keep;
  for (const i of plan.noAccess) plan.skipped.push({ name: i.name, userId: i.userId, code: "noAccess", detail: "" });
  return plan;
}

/** The configuration's name for the preview table: a configuration with no name is "Unnamed configuration (Id 063...)", and the table adds the Id by itself. */
export const shownConfigName = (name) => (/^Unnamed configuration \(Id [^)]*\)$/.test(String(name || "")) ? "Unnamed configuration" : name);

/** An Id in groups of five characters, to compare by eye ("063A1 b2C3d 4E5f6 AAA"). Spaces are for reading only. */
export const groupedId = (id) => String(id ?? "").replace(/(.{5})(?=.)/g, "$1 ");

/** What the Add part and the preview say about the configuration. `needsTick`: a typed Id nobody is in cannot be checked by this page, so a tick that it was compared is needed. */
export function targetNote(plan) {
  if (!plan || plan.action !== "add" || plan.typedTarget !== true) return { text: "", needsTick: false, tick: "" };
  const n = Number(plan.targetUsers) || 0;
  if (plan.targetKnown) return { text: n > 0 ? `${num(n)} ${n === 1 ? "user is" : "users are"} in a configuration with this Id now: ${plan.targetName}.` : `A configuration with this Id is on this page now (a profile is assigned to it): ${plan.targetName}.`, needsTick: false, tick: "" };
  return {
    text: `Nobody is in a configuration with this Id now, and this page cannot check that the configuration exists. Compare the Id with Setup (Einstein Activity Capture, Configurations; open the configuration and read its Id). The Id in groups of five, for comparing by eye: ${groupedId(plan.targetId)}`,
    needsTick: true, tick: COMPARED_TEXT,
  };
}

/** The records the action takes for these items (`items`: { userId } from planChange) and one configuration. */
export const addRecords = (items, configId) => items.map((i) => ({ AssignedId: i.userId, ConfigurationId: configId }));

/** True when the user is directly in this configuration in these assignment rows. */
export const inConfiguration = (assignments, userId, configId) => (assignments || []).some((a) => id15(a?.AssignedId) === id15(userId) && id15(a?.ConfigurationId) === id15(configId));

export const RESULT_ORDER = ["added", "addedNoAccess", "acceptedNotShown", "acceptedUnchecked", "unknownIn", "unknownOut", "unknownUnchecked", "expired", "expiredIn", "refused", "refusedIn", "refusedUnchecked", "changed", "changedIn", "notSent", "notSentIn", "badId", "already", "alreadyProfile", "otherConfig", "profileOther", "inactive", "noAccess"];
export const RESULT_WORDS = {
  added: ["Added", "Reading the configuration again shows this person in it."],
  acceptedNotShown: ["Accepted, but not in the configuration", "Salesforce accepted it, but the person does not show up in the configuration yet. Check in Setup, and read again in a minute."],
  acceptedUnchecked: ["Accepted, not checked", "Salesforce accepted it, but the configuration could not be read again, so we cannot say whether the person is in it. Check in Setup."],
  unknownIn: ["Answer lost, in the configuration now", "The answer from Salesforce was lost. The person is in the configuration now, but we cannot say whether this save did it. Nothing was sent again."],
  unknownOut: ["Answer lost, not in the configuration", "The answer from Salesforce was lost, and the person is not in the configuration (yet). Nothing was sent again. Check in Setup, and read again in a minute, before you try again."],
  unknownUnchecked: ["Answer lost, not checked", "The answer from Salesforce was lost and the configuration could not be read again. Nothing was sent again. Check in Setup before you try again."],
  expired: ["Not added: your login had ended", "Your Salesforce login had ended, so Salesforce did not take this request. Nothing was added. Reload the Salesforce tab, pull the data again and make a new preview."],
  // These "...In" kinds: the answer to the request says it was not done, but the configuration read afterwards has the person. Only what is known is said.
  expiredIn: ["Login had ended, but in the configuration now", "Your Salesforce login had ended, so Salesforce did not take this request. The person is in the configuration now, but not because of this request; we cannot say how they got there. Not counted as added."],
  refused: ["Refused by Salesforce", "Salesforce did not add this person."],
  refusedIn: ["Refused, but in the configuration now", "Salesforce answered that it refused this, but the person is in the configuration now; we cannot say whether this save did it. Not counted as added."],
  refusedUnchecked: ["Refused, not checked", "Salesforce answered that it refused this, but the configuration could not be read again, so we cannot say whether the person is in it. Check in Setup."],
  changed: ["Not sent: changed since the preview", "This person changed after the preview (someone else, or your org's automation), so they were not sent."],
  changedIn: ["Not sent, but in the configuration now", "This person changed after the preview, so they were not sent. They are in the configuration now, but not because of this save; we cannot say how they got there. Not counted as added."],
  notSent: ["Not sent", "This person was not sent."],
  notSentIn: ["Not sent, but in the configuration now", "This person was not sent. They are in the configuration now, but not because of this save; we cannot say how they got there. Not counted as added."],
  addedNoAccess: ["Added, but no access found", "Reading the configuration again shows this person in it. This page did not find Einstein Activity Capture access for them, so capture may not start until they have it."],
  noAccess: ["Left out: no access", NO_ACCESS_REASON],
  already: ["Already in it", "Already in this configuration: nothing to do."],
  // a person who is in a configuration only through a profile: the profile's assignment decides, and that is changed in Setup (the words agree with the preview's)
  alreadyProfile: ["Already in it, through a profile", "Already in this configuration through a profile: nothing to do. To change that, change the profile's assignment in Setup > Einstein Activity Capture > Configurations."],
  otherConfig: ["In another configuration", "In another configuration, so not added here. Use Move to change that."],
  profileOther: ["In another configuration, through a profile", "In another configuration only through a profile, so not added here: adding them would put them in two. Change the profile's assignment in Setup > Einstein Activity Capture > Configurations. Move cannot do that."],
  badId: ["Not sent: the Id does not look right", "The Id is missing or does not look right, so this person was not sent."],
  inactive: ["Inactive", "Inactive user: not added."],
};
const SKIP_KIND = { alreadyThere: "already", useMove: "otherConfig", profileOnly: "profileOther", inactive: "inactive", noAccess: "noAccess", badId: "badId" };
const ROW_KIND = { already: "already", otherConfig: "otherConfig", inactive: "inactive", unreadable: "notSent" };

const refusal = (r) => (r.errors?.length ? r.errors.map((e) => e.message).filter(Boolean).join(" | ") : r.message || "");

/** One person's result in plain words.
 *  `row`: a row of the result of savePlan. `after`: the assignments read after the save (an array), or null when they could not be read.
 *  Only a person who is in the configuration in `after` counts as added: Salesforce's "success" is only "accepted". */
export function kindOfRow(row, after, configId) {
  switch (row.status) {
    case "skipped": return ROW_KIND[row.code] || "notSent";
    case "changed": return after !== null && inConfiguration(after, row.userId, configId) ? "changedIn" : "changed";
    case "failed": {
      const here = after !== null && inConfiguration(after, row.userId, configId);
      if (row.expired === true) return here ? "expiredIn" : "expired";
      return after === null ? "refusedUnchecked" : here ? "refusedIn" : "refused";
    }
    case "notsent": return after !== null && inConfiguration(after, row.userId, configId) ? "notSentIn" : "notSent";
    case "saved": return after === null ? "acceptedUnchecked" : inConfiguration(after, row.userId, configId) ? "added" : "acceptedNotShown";
    case "unknown": return after === null ? "unknownUnchecked" : inConfiguration(after, row.userId, configId) ? "unknownIn" : "unknownOut";
    default: return "notSent";
  }
}

/** Every person of a run, one line each: [{ name, userId, kind, result, words, says }]. `skipped`: the page's own plan.skipped ({name, code, detail}), listed after the people that were sent. */
export function judgeAdd({ result, configId, after, skipped = [], part = null, noAccessIds = null }) {
  const marked = noAccessIds instanceof Set ? noAccessIds : new Set(); // 15 character Ids of people brought in without access
  const rows = result.rows.map((r) => {
    const flagged = marked.has(id15(r.userId));
    let kind = kindOfRow(r, after, configId);
    if (flagged && kind === "added") kind = "addedNoAccess";
    const [result_, words0] = RESULT_WORDS[kind];
    const words = flagged && kind !== "addedNoAccess" ? `${words0} ${NO_ACCESS_AFTER}` : words0;
    const extra = kind === "changed" || kind === "notSent" || kind === "notSentIn" ? (r.reason || "").replace(/^Changed since the preview, not added\.\s*/, "") : "";
    return { name: r.name, userId: r.userId, kind, result: result_, words: extra && kind === "changed" ? `${words} ${extra}` : extra && (kind === "notSent" || kind === "notSentIn") ? `${words} ${extra}` : words, says: kind === "refused" || kind === "refusedIn" || kind === "refusedUnchecked" ? refusal(r) : "", ...(flagged ? { noAccess: true } : {}), ...(part ? { part } : {}) };
  });
  const seen = new Set(rows.map((r) => id15(r.userId)));
  for (const s of skipped) {
    const kind = s.code === "alreadyThere" && s.viaProfile === true ? "alreadyProfile" : SKIP_KIND[s.code] || "notSent", [result_, words] = RESULT_WORDS[kind];
    if (s.userId && seen.has(id15(s.userId))) continue;
    rows.push({ name: s.name, userId: s.userId || "", kind, result: result_, words: s.detail ? `${words} (${s.detail})` : words, says: "", ...(part ? { part } : {}) });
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
  more("addedNoAccess", "added to the configuration, but this page found no access for them, so capture may not start until they have it");
  more("acceptedNotShown", "accepted by Salesforce but not in the configuration");
  more("acceptedUnchecked", "accepted by Salesforce, not checked");
  more("unknownIn", "with a lost answer, in the configuration now");
  more("unknownOut", "with a lost answer, not in the configuration");
  more("unknownUnchecked", "with a lost answer, not checked");
  more("expired", "not added because your login had ended");
  more("expiredIn", "not taken by Salesforce because your login had ended, but in the configuration now");
  more("refusedIn", "refused by Salesforce but in the configuration now");
  more("refusedUnchecked", "refused by Salesforce, not checked");
  more("refused", "refused by Salesforce");
  more("changed", "not sent because they changed since the preview");
  more("changedIn", "not sent because they changed since the preview, but in the configuration now");
  more("notSent", "not sent");
  more("notSentIn", "not sent, but in the configuration now");
  more("badId", "not sent because the Id does not look right");
  more("already", "already in it");
  more("alreadyProfile", "already in it through a profile");
  more("otherConfig", "in another configuration");
  more("profileOther", "in another configuration only through a profile, so not added");
  more("inactive", "inactive");
  more("noAccess", "left out because they have no Einstein Activity Capture access");
  return `${parts.join(". ")}.${stopped ? ` The save stopped because ${stopped}.` : ""}`;
}

/** The rows of the parts so far plus a new part's: each person once (a newer line replaces an older one for the same person, in the older place). */
export function collectParts(before, rows) {
  const out = [...before], at = new Map(out.map((r, i) => [r.userId ? id15(r.userId) : `name:${r.name}`, i]));
  for (const r of rows) {
    const k = r.userId ? id15(r.userId) : `name:${r.name}`;
    if (at.has(k)) out[at.get(k)] = r; else { at.set(k, out.length); out.push(r); }
  }
  return out;
}

/** The results as a CSV (text): one line per person, with a Part column when the people were added in parts. */
export function addResultsCsv(rows) {
  const parts = rows.some((r) => r.part);
  return toCsv([[...(parts ? ["Part"] : []), "Person", "User Id", "Result", "What it means", "Salesforce says"], ...rows.map((r) => [...(parts ? [r.part ?? ""] : []), r.name, r.userId, r.result, r.words, r.says])]);
}

/** Which people still need a look (anything but added and the three "nothing to do" kinds). */
export const needsLook = (rows) => rows.filter((r) => !["added", "already", "alreadyProfile", "otherConfig", "profileOther", "inactive"].includes(r.kind));

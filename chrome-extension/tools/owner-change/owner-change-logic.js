// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "What happens if I change this account's owner?" Pure logic: no browser, no network. The reader (owner-change-read.js) hands
// in facts (schema "sf-owner-change/1"); `analyze(facts, choice)` turns them, for one way of changing the owner and its ticked
// boxes, into the three lists the page shows. `copyText` and `csvText` turn that same answer into text and a file.
//
// Every rule here was measured in a developer org on 2026-12-21 (the table is in docs/tools/owner-change.md). Rules this file keeps:
//   - a part that could not be read is named in the lists it belongs to and is never a 0; the answer then is "not a full answer";
//   - what depends on an unread part is not guessed (which orders move depends on their contracts, for example);
//   - a feature the org does not have, or the user cannot see, is named ("off"), which is not a failure and not a 0 either;
//   - org text only ever leaves here as plain strings (the page sets them with textContent).
//
// Facts: {schema, readAt, apiVersion, stopped, account: {id, name, ownerId, ownerName, ownerActive}, newOwner: {id, name, isActive (null: not checked)} | null,
// parts: {<part id>: {state: "read" | "unreadable" | "stopped" | "off", raw?, object?, rows? | n?}}}. PARTS lists the parts.

import { toCsv } from "../../shared/csv.js";
import { recordIdFromUrl } from "../../shared/recordid.js";
import { isSalesforceId } from "../../shared/users-logic.js";

export const FACTS_SCHEMA = "sf-owner-change/1";
export const MEASURED_ON = "2026-12-21";

// ---------- the ways of changing the owner, and their boxes (worded as Salesforce words them, in Salesforce's order) ----------

export const ROUTES = [
  {
    id: "window", label: "Change Owner on the account (or in a list view's row menu)",
    hint: "These are the boxes in Salesforce's own window, all unticked at first, as they are there. Its \"Send notification email\" box is not listed here: it changes no records.",
    boxes: [
      { key: "othersOpen", label: "Transfer open opportunities owned by others" },
      { key: "closed", label: "Transfer account owner's closed opportunities" },
      { key: "openCases", label: "Transfer account owner's open cases" },
      { key: "allCases", label: "Transfer all of this account owner's cases" },
      { key: "keepAccountTeam", label: "Keep account team" },
      { key: "keepOppTeam", label: "Keep opportunity teams with transferred opportunities" },
    ],
  },
  {
    id: "mass", label: "Setup, Mass Transfer Records",
    hint: "These are the boxes on Salesforce's Mass Transfer Records page for accounts, all unticked at first, as they are there.",
    boxes: [
      { key: "othersOpen", label: "Transfer open opportunities not owned by the existing account owner" },
      { key: "closed", label: "Transfer closed opportunities" },
      { key: "openCases", label: "Transfer open cases owned by the existing account owner" },
      { key: "closedCases", label: "Transfer closed cases" },
      { key: "keepAccountTeam", label: "Keep Account Team" },
      { key: "keepOppTeam", label: "Keep Opportunity Team on opportunities transferred to new owner." },
    ],
  },
  {
    id: "update", label: "Import, API, Apex or a flow",
    hint: "A plain update has no options. The account moves on its own. An integration that uses the SOAP API can send its own transfer options; ask whoever runs it.",
    boxes: [],
  },
];
export const routeOf = (id) => ROUTES.find((r) => r.id === id) || ROUTES[0];

/** The boxes that decide which records move (the two "keep" boxes only decide about teams and splits). */
const MOVE_KEYS = ["othersOpen", "closed", "openCases", "allCases", "closedCases"];

/** The ticks that count on this route: a tick on a box another route has is remembered by the page but does nothing here. */
export const ticksFor = (routeId, ticks = {}) => Object.fromEntries(routeOf(routeId).boxes.map((b) => [b.key, ticks?.[b.key] === true]));

// ---------- the parts the reader reads ----------

const ACTIVITY_PLACES = [
  ["account", "on the account, its opportunities and its contacts"], ["cases", "on its cases"], ["contracts", "on its contracts"],
  ["orders", "on its orders"], ["contacts", "that name its contacts"],
];
const NOTE_PLACES = [["account", "on the account"], ["opportunities", "on its opportunities"], ["contacts", "on its contacts"], ["contracts", "on its contracts"], ["orders", "on its orders"]];
const ATTACHMENT_PLACES = [...NOTE_PLACES, ["cases", "on its cases"]];
export const TASK_PARTS = ACTIVITY_PLACES.map(([p]) => `tasks:${p}`);
export const EVENT_PARTS = ACTIVITY_PLACES.map(([p]) => `events:${p}`);
export const NOTE_PARTS = NOTE_PLACES.map(([p]) => `notes:${p}`);
export const ATTACHMENT_PARTS = ATTACHMENT_PLACES.map(([p]) => `attachments:${p}`);

/** Every part: its id and the words after "Could not be checked: ". */
export const PARTS = [
  { id: "newOwner", label: "whether the new owner is active" },
  { id: "opportunities", label: "the opportunities" },
  { id: "contacts", label: "the current owner's contacts" },
  { id: "othersContacts", label: "other people's contacts" },
  { id: "cases", label: "the current owner's cases" },
  { id: "othersOpenCases", label: "other people's open cases" },
  { id: "othersClosedCases", label: "other people's closed cases" },
  { id: "contracts", label: "the contracts" },
  { id: "orders", label: "the orders" },
  ...ACTIVITY_PLACES.map(([p, w]) => ({ id: `tasks:${p}`, label: `the current owner's open tasks ${w}` })),
  ...ACTIVITY_PLACES.map(([p, w]) => ({ id: `events:${p}`, label: `the current owner's upcoming events ${w}` })),
  { id: "completedTasks", label: "completed tasks" },
  { id: "startedEvents", label: "events that have started or are over" },
  { id: "othersTasks", label: "other people's open tasks" },
  { id: "othersEvents", label: "other people's upcoming events" },
  ...NOTE_PLACES.map(([p, w]) => ({ id: `notes:${p}`, label: `the current owner's notes ${w}` })),
  ...ATTACHMENT_PLACES.map(([p, w]) => ({ id: `attachments:${p}`, label: `the current owner's attachments ${w}` })),
  { id: "othersNotes", label: "other people's notes on the account" },
  { id: "othersAttachments", label: "other people's attachments on the account" },
  { id: "files", label: "files on the account" },
  { id: "assets", label: "assets" },
  { id: "childAccounts", label: "child accounts" },
  { id: "accountTeam", label: "the account team" },
  { id: "oppTeam", label: "the opportunity teams" },
  { id: "splits", label: "the opportunity splits" },
  { id: "accountShares", label: "manual shares on the account" },
  { id: "contactShares", label: "manual shares on its contacts" },
  { id: "opportunityShares", label: "manual shares on its opportunities" },
  { id: "caseShares", label: "manual shares on its cases" },
];

const OR_NOT_SEEN = "(or you cannot see them)";
const notShared = (what) => `No manual shares on ${what} could be counted: in this org their sharing is public or follows the account (or you cannot see it).`;
/** What is said when the org does not have an object, or the user cannot see it. Named, never a 0 and never a failure.
 *  Only for features that can be off. Contact, Opportunity, Case, Contract, Task and Event are never "off" (the reader makes them unreadable). */
const OFF_WORDS = {
  AccountTeamMember: `Account teams are not turned on in this org ${OR_NOT_SEEN}.`,
  OpportunityTeamMember: `Opportunity teams are not turned on in this org ${OR_NOT_SEEN}.`,
  OpportunitySplit: `Opportunity splits are not turned on in this org ${OR_NOT_SEEN}.`,
  Order: `Orders are not turned on in this org ${OR_NOT_SEEN}.`,
  AccountShare: notShared("the account"),
  ContactShare: notShared("contacts"),
  OpportunityShare: notShared("opportunities"),
  CaseShare: notShared("cases"),
  Asset: `Assets are not turned on in this org ${OR_NOT_SEEN}.`,
  Note: `Classic notes are not available in this org ${OR_NOT_SEEN}.`,
  Attachment: `Classic attachments are not available in this org ${OR_NOT_SEEN}.`,
  ContentDocumentLink: `Files are not available in this org ${OR_NOT_SEEN}.`,
};
const offWords = (object) => (Object.hasOwn(OFF_WORDS, object) ? OFF_WORDS[object] : `One kind of record is not available in this org ${OR_NOT_SEEN}.`);

/** What this page does not look at, always shown and copied. */
export const NOT_CHECKED = [
  "Flows, triggers, validation rules and duplicate rules that run when the owner changes. They can move or change more records, or stop the change.",
  "Who can see the account afterwards through sharing rules, roles or territories of the new owner.",
  "Custom objects and other related records, and the activities on them. Assets are only counted as \"stay\".",
  "Person accounts: they were not tested.",
  "Whether the new owner has the license or the permissions to own opportunities, cases or contracts.",
  "Records you cannot see yourself, for example some opportunities and contacts: they are not counted here, but Salesforce may still move them or remove what is on them.",
  "Completed tasks, past events and other people's activities are counted only on the account, its opportunities and its contacts, not on its cases. Older ones that Salesforce has archived may be missing from the count.",
  "What happens if the new owner is already on the account team or an opportunity team, or has a split: this was not tested. The page counts those members like the others.",
  `Changes Salesforce has made since these rules were tested in a developer org on ${MEASURED_ON}.`,
];

export const LIST_TITLES = { moves: "Moves to the new owner", stays: "Stays as it is", removed: "Is removed" };
export const LIST_IDS = ["moves", "stays", "removed"];

// ---------- small helpers ----------

const str = (x) => (x === undefined || x === null ? "" : String(x));
export const plural = (n, one, many) => (n === 1 ? one : many);
export const nf = (n) => Number(n).toLocaleString("en-US");
const joined = (list) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`);
const sentences = (...list) => list.filter(Boolean).join(" ");

/** The account Id in what was typed or passed in the address: {id} or {problem: "..."} in plain words. */
export function accountIdFrom(input) {
  const s = str(input).trim();
  if (!s) return { problem: "Enter an account Id or the address of an account page." };
  const id = recordIdFromUrl(s);
  if (!id) return { problem: "No record Id was found in that. Open the account in Salesforce and copy its address, or paste its Id (15 or 18 letters and digits, starting with 001)." };
  if (!id.startsWith("001")) return { problem: "That is not an account. Open the account itself in Salesforce and copy its address, or paste its Id (an account's Id starts with 001)." };
  if (!isSalesforceId(id)) return { problem: "That account Id has a typing mistake in it. Copy the address of the account page, or the whole Id, again." };
  return { id };
}

/** A plain reason for a part that could not be read. The raw answer is kept apart, for "Technical details". */
export function reasonWords(part) {
  if (part?.state === "stopped") return "you pressed Stop before it was read";
  const t = str(part?.raw);
  if (/INSUFFICIENT_ACCESS|insufficient access|not have (the )?permission/i.test(t)) return "your user does not have the access to read it";
  if (/INVALID_FIELD|INVALID_TYPE|No such column/i.test(t)) return "this org does not offer it, or your user cannot see it";
  return "Salesforce did not answer this read";
}

const stateOf = (facts, id) => facts.parts?.[id]?.state || "unreadable"; // a part that is missing altogether was not read
const isRead = (facts, id) => stateOf(facts, id) === "read";
const isUnread = (facts, id) => ["unreadable", "stopped"].includes(stateOf(facts, id));
const rowsOf = (facts, id) => (isRead(facts, id) ? facts.parts[id].rows || [] : []);
/** The sum of some counted parts (those that were read). */
const sumOf = (facts, ...ids) => ids.reduce((n, id) => n + (isRead(facts, id) ? facts.parts[id].n || 0 : 0), 0);

// ---------- which records move ----------

const KINDS = { "003": "contacts", "006": "opportunities", 500: "cases", 800: "contracts", 801: "orders" };
const CONTRACT_MOVES = ["Draft", "InApproval"];

/** The Ids of the records that get the new owner for one route and set of ticks, and what cannot be known because a read is missing.
 *  `place(ids)` says where a thing on (or belonging to) those records goes: "moves" when any of them moves, "unsure", or "stays". */
export function movement(facts, routeId, ticks) {
  const old = facts.account.ownerId;
  const moved = new Set([facts.account.id]);
  const unsure = new Set();
  const blind = new Set(); // kinds (Id prefixes) that were not read and could move
  const out = { moved, unsure, blind, oddContracts: 0 };
  if (routeId === "update") {
    moved.clear(); // the account moves, but nothing on it or under it follows
  } else {
    if (!isRead(facts, "contacts")) blind.add("003");
    for (const r of rowsOf(facts, "contacts")) moved.add(r.id);

    if (!isRead(facts, "opportunities")) blind.add("006");
    for (const r of rowsOf(facts, "opportunities")) {
      if (r.isClosed ? r.ownerId === old && ticks.closed : r.ownerId === old || ticks.othersOpen) moved.add(r.id);
    }

    const open = ticks.openCases || ticks.allCases;
    const closed = ticks.allCases || ticks.closedCases;
    if ((open || closed) && !isRead(facts, "cases")) blind.add("500");
    for (const r of rowsOf(facts, "cases")) if (r.isClosed ? closed : open) moved.add(r.id);

    if (!isRead(facts, "contracts")) blind.add("800");
    const contracts = new Map(rowsOf(facts, "contracts").map((r) => [r.id, r]));
    for (const r of contracts.values()) {
      if (r.ownerId !== old || r.status === "Activated") continue;
      if (CONTRACT_MOVES.includes(r.status)) moved.add(r.id);
      else { unsure.add(r.id); out.oddContracts++; } // a status that was not tested: not guessed
    }

    if (!isRead(facts, "orders")) blind.add("801");
    for (const r of rowsOf(facts, "orders")) {
      if (r.ownerId !== old || r.status === "Activated") continue;
      if (r.status !== "Draft") unsure.add(r.id);
      else if (!r.contractId || moved.has(r.contractId)) moved.add(r.id);
      else if (unsure.has(r.contractId) || !contracts.has(r.contractId)) unsure.add(r.id);
    }
  }
  out.place = (ids) => {
    const list = ids.filter(Boolean);
    if (list.some((id) => moved.has(id))) return "moves";
    if (list.some((id) => unsure.has(id) || blind.has(id.slice(0, 3)))) return "unsure";
    return "stays";
  };
  return out;
}

/** Rows of several parts, each Id once (a task can be found through its account and again through its contact). */
export function once(facts, partIds) {
  const byId = new Map();
  for (const p of partIds) for (const r of rowsOf(facts, p)) if (!byId.has(r.id)) byId.set(r.id, r);
  return [...byId.values()];
}

// ---------- the answer ----------

/** `choice` is {route, ticks: {<box key>: true}}. Pure and cheap: the page calls it again on every tick. */
export function analyze(facts, choice = {}) {
  const route = routeOf(choice.route);
  const ticks = ticksFor(route.id, choice.ticks);
  const plain = route.id === "update";
  const X = facts.account.ownerName || "the current owner";
  const old = facts.account.ownerId;
  const mv = movement(facts, route.id, ticks);

  const lists = Object.fromEntries(LIST_IDS.map((id) => [id, { id, title: LIST_TITLES[id], total: 0, atLeast: false, lines: [], zeros: [], gaps: [], off: [] }]));
  const gapTexts = [];
  const gap = (where, text) => {
    if (!gapTexts.includes(text)) gapTexts.push(text);
    for (const id of where) {
      lists[id].atLeast = true;
      if (!lists[id].gaps.includes(text)) lists[id].gaps.push(text);
    }
  };

  // ----- words for "Decided by" and for the boxes -----
  const labelOf = (key) => route.boxes.find((b) => b.key === key)?.label;
  const box = (key) => `"${labelOf(key)}"`;
  const always = plain ? "This way of changing the owner. It has no options" : "Always, no option changes this";
  const by = (...keys) => {
    const mine = keys.filter((k) => labelOf(k));
    if (!mine.length) return always;
    const ticked = mine.filter((k) => ticks[k]);
    if (ticked.length) return ticked.map((k) => `${box(k)} (ticked)`).join(" and ");
    return `${mine.map(box).join(" and ")} (${mine.length === 1 ? "not ticked" : "neither is ticked"})`;
  };
  const tickTo = (key, what) => (labelOf(key) && !ticks[key] ? `Tick ${box(key)} to ${what}.` : "");
  const staysWith = `They stay with ${X}.`;
  const getNew = "They get the new owner.";
  const ownOwner = "They keep their own owner.";

  // A line. `parts` are the reads it is counted from: with one of them missing the count is "at least", and a 0 is not shown as "none".
  // `may: true` is the one line that is not in its list's total, because it is not certain.
  const add = (list, { what, zero = "", n, why, decided = always, tip = "", items = [], parts, unsure = 0, may = false }) => {
    const l = lists[list];
    if (parts.length && !parts.some((p) => isRead(facts, p))) return; // the gap or the "off" sentence speaks for it
    const incomplete = unsure > 0 || parts.some((p) => isUnread(facts, p));
    if (!n) {
      if (!incomplete && zero) l.zeros.push(zero);
      return;
    }
    if (!may) l.total += n;
    l.lines.push({ list, what, n, atLeast: incomplete, why: sentences(why, tip), decided, items, may });
  };

  // ----- the account -----
  add("moves", { what: "The account itself", n: 1, parts: [], why: `From ${X} to the new owner.` });

  // ----- contacts -----
  add(plain ? "stays" : "moves", { what: `Contacts owned by ${X}`, zero: `contacts owned by ${X}`, n: rowsOf(facts, "contacts").length, parts: ["contacts"], why: plain ? staysWith : getNew });
  add("stays", { what: "Contacts owned by other people", zero: "contacts owned by other people", n: sumOf(facts, "othersContacts"), parts: ["othersContacts"], why: ownOwner });

  // ----- opportunities -----
  const opps = rowsOf(facts, "opportunities");
  const oppCount = (closed, mine) => opps.filter((r) => r.isClosed === closed && (r.ownerId === old) === mine).length;
  add(plain ? "stays" : "moves", { what: `Open opportunities owned by ${X}`, zero: `open opportunities owned by ${X}`, n: oppCount(false, true), parts: ["opportunities"], why: plain ? staysWith : getNew });
  add(ticks.othersOpen ? "moves" : "stays", { what: "Open opportunities owned by other people", zero: "open opportunities owned by other people", n: oppCount(false, false), parts: ["opportunities"],
    decided: by("othersOpen"), why: ticks.othersOpen ? "They are taken from their own owners and get the new owner." : ownOwner, tip: tickTo("othersOpen", "move them too") });
  add(ticks.closed ? "moves" : "stays", { what: `Closed opportunities owned by ${X}`, zero: `closed opportunities owned by ${X}`, n: oppCount(true, true), parts: ["opportunities"],
    decided: by("closed"), why: ticks.closed ? getNew : staysWith, tip: tickTo("closed", "move them") });
  add("stays", { what: "Closed opportunities owned by other people", zero: "closed opportunities owned by other people", n: oppCount(true, false), parts: ["opportunities"], why: ownOwner });

  // ----- cases -----
  const cases = rowsOf(facts, "cases");
  const openMove = !!(ticks.openCases || ticks.allCases);
  const closedMove = !!(ticks.allCases || ticks.closedCases);
  add(openMove ? "moves" : "stays", { what: `Open cases owned by ${X}`, zero: `open cases owned by ${X}`, n: cases.filter((r) => !r.isClosed).length, parts: ["cases"],
    decided: by("openCases", "allCases"), why: openMove ? getNew : staysWith, tip: openMove ? "" : tickTo("openCases", "move them") });
  add(closedMove ? "moves" : "stays", { what: `Closed cases owned by ${X}`, zero: `closed cases owned by ${X}`, n: cases.filter((r) => r.isClosed).length, parts: ["cases"],
    decided: by("allCases", "closedCases"), why: closedMove ? getNew : staysWith, tip: closedMove ? "" : tickTo("allCases", "move them, together with the open ones") || tickTo("closedCases", "move them") });
  const caseSplit = isRead(facts, "othersOpenCases") && isRead(facts, "othersClosedCases") ? ` (${nf(sumOf(facts, "othersOpenCases"))} open, ${nf(sumOf(facts, "othersClosedCases"))} closed)` : "";
  add("stays", { what: "Cases owned by other people or queues", zero: "cases owned by other people or queues", n: sumOf(facts, "othersOpenCases", "othersClosedCases"), parts: ["othersOpenCases", "othersClosedCases"], why: `They keep their own owner${caseSplit}.` });

  // ----- contracts -----
  const contracts = rowsOf(facts, "contracts");
  const myContracts = contracts.filter((r) => r.ownerId === old);
  const early = `ontracts of ${X} in draft or waiting for approval`;
  add(plain ? "stays" : "moves", { what: `C${early}`, zero: `c${early}`, n: myContracts.filter((r) => CONTRACT_MOVES.includes(r.status)).length, parts: ["contracts"], unsure: mv.oddContracts, why: plain ? staysWith : getNew });
  add("stays", { what: `Activated contracts of ${X}`, zero: `activated contracts of ${X}`, n: myContracts.filter((r) => r.status === "Activated").length, parts: ["contracts"],
    why: sentences(staysWith, plain ? "" : "No box moves them, so change their owner by hand if you need to.") });
  if (plain) add("stays", { what: `Contracts of ${X} with another status`, n: myContracts.filter((r) => r.status !== "Activated" && !CONTRACT_MOVES.includes(r.status)).length, parts: ["contracts"], why: staysWith });
  add("stays", { what: "Contracts owned by other people", zero: "contracts owned by other people", n: contracts.length - myContracts.length, parts: ["contracts"], why: ownOwner });
  if (mv.oddContracts) gap(["moves", "stays"], `Could not be checked: whether ${nf(mv.oddContracts)} ${plural(mv.oddContracts, "contract moves (it has", "contracts move (they have")} a status that was not tested).`);

  // ----- orders -----
  const orders = rowsOf(facts, "orders");
  const myOrders = orders.filter((r) => r.ownerId === old);
  const drafts = myOrders.filter((r) => r.status !== "Activated");
  const draftsMove = drafts.filter((r) => mv.moved.has(r.id)).length;
  const draftsUnsure = drafts.filter((r) => mv.unsure.has(r.id)).length;
  if (plain) {
    add("stays", { what: `Orders of ${X} that are not activated`, zero: `orders of ${X} that are not activated`, n: drafts.length, parts: ["orders"], why: staysWith });
  } else {
    add("moves", { what: `Draft orders of ${X} with no contract, or on a contract that moves`, zero: `draft orders of ${X} with no contract, or on a contract that moves`, n: draftsMove, parts: ["orders"], unsure: draftsUnsure, why: getNew });
    add("stays", { what: `Draft orders of ${X} on a contract that stays`, zero: `draft orders of ${X} on a contract that stays`, n: drafts.length - draftsMove - draftsUnsure, parts: ["orders"], unsure: draftsUnsure, why: `They stay with ${X}, because the contract is activated or belongs to someone else.` });
  }
  add("stays", { what: `Activated orders of ${X}`, zero: `activated orders of ${X}`, n: myOrders.length - drafts.length, parts: ["orders"], why: staysWith });
  add("stays", { what: "Orders owned by other people", zero: "orders owned by other people", n: orders.length - myOrders.length, parts: ["orders"], why: ownOwner });
  if (draftsUnsure) gap(["moves", "stays"], `Could not be checked: whether ${nf(draftsUnsure)} draft ${plural(draftsUnsure, "order moves", "orders move")} (that depends on the contract, which could not be checked, or on a status that was not tested).`);

  // ----- things on those records: activities, notes and attachments of the current owner -----
  /** Which ticked boxes make some of these move, and which unticked boxes would. */
  const byBoxes = (items, idsOf) => {
    const count = (t) => {
      const m = movement(facts, route.id, t);
      return items.filter((r) => m.place(idsOf(r)) === "moves").length;
    };
    const keys = MOVE_KEYS.filter((k) => labelOf(k));
    if (!keys.length || !items.length) return { because: [], rescue: [] };
    const none = count({});
    const now = count(ticks);
    return {
      because: keys.filter((k) => ticks[k]).map((k) => [k, count({ [k]: true }) - none]).filter(([, n]) => n > 0),
      rescue: keys.filter((k) => !ticks[k]).map((k) => [k, count({ ...ticks, [k]: true }) - now]).filter(([, n]) => n > 0),
    };
  };
  const follow = ({ items, idsOf, parts, what, zero, detail, unsureWord }) => {
    const at = { moves: [], stays: [], unsure: [] };
    for (const r of items) at[mv.place(idsOf(r))].push(r);
    const { because, rescue } = byBoxes(items, idsOf);
    const unsure = at.unsure.length;
    if (plain) {
      add("stays", { what, zero, n: items.length, parts, why: `They stay with ${X}${detail(items)}.` });
      return;
    }
    add("moves", { what: `${what}, on a record that moves`, zero: `${zero} on a record that moves`, n: at.moves.length, parts, unsure, why: `They follow the record they are on${detail(at.moves)}.`,
      decided: because.length ? `The record they are on. ${joined(because.map(([k, n]) => `${box(k)} (ticked) moves ${nf(n)} of them`))}` : always });
    add("stays", { what: `${what}, on a record that stays`, zero: `${zero} on a record that stays`, n: at.stays.length, parts, unsure, why: `They stay with ${X}${detail(at.stays)}.`,
      tip: rescue.map(([k, n]) => `Tick ${box(k)} to move ${nf(n)} of them.`).join(" "),
      decided: rescue.length ? `The record they are on, and the ${plural(rescue.length, "box", "boxes")} named here (not ticked)` : always });
    if (unsure) {
      const kinds = [...new Set(at.unsure.flatMap((r) => idsOf(r).filter((id) => id && (mv.blind.has(id.slice(0, 3)) || mv.unsure.has(id))).map((id) => KINDS[id.slice(0, 3)])))];
      gap(["moves", "stays"], `Could not be checked: whether ${nf(unsure)} of ${unsureWord} ${plural(unsure, "moves", "move")} (that depends on the ${joined(kinds)}, which could not all be checked).`);
    }
  };
  const kindsOf = (one, many, one2, many2) => (list) => {
    const n = list.filter((r) => r.first).length;
    return ` (${nf(n)} ${plural(n, one, many)}, ${nf(list.length - n)} ${plural(list.length - n, one2, many2)})`;
  };
  follow({
    items: [...once(facts, TASK_PARTS).map((r) => ({ ...r, first: true })), ...once(facts, EVENT_PARTS)], idsOf: (r) => [r.whatId, r.whoId], parts: [...TASK_PARTS, ...EVENT_PARTS],
    what: `Open tasks and upcoming events of ${X}`, zero: `open tasks or upcoming events of ${X}`, detail: kindsOf("task", "tasks", "event", "events"), unsureWord: "the current owner's open tasks and upcoming events",
  });
  add("stays", { what: "Completed tasks", zero: "completed tasks", n: sumOf(facts, "completedTasks"), parts: ["completedTasks"], why: "They keep their owner, whoever that is." });
  add("stays", { what: "Events that have started or are over", zero: "events that have started or are over", n: sumOf(facts, "startedEvents"), parts: ["startedEvents"], why: "They keep their owner, whoever that is." });
  add("stays", { what: "Open tasks and upcoming events of other people", zero: "open tasks or upcoming events of other people", n: sumOf(facts, "othersTasks", "othersEvents"), parts: ["othersTasks", "othersEvents"], why: ownOwner });
  follow({
    items: [...once(facts, NOTE_PARTS).map((r) => ({ ...r, first: true })), ...once(facts, ATTACHMENT_PARTS)], idsOf: (r) => [r.parentId], parts: [...NOTE_PARTS, ...ATTACHMENT_PARTS],
    what: `Classic notes and attachments of ${X}`, zero: `classic notes or attachments of ${X}`, detail: kindsOf("note", "notes", "attachment", "attachments"), unsureWord: "the current owner's notes and attachments",
  });
  add("stays", { what: "Classic notes and attachments of other people, on the account", zero: "classic notes or attachments of other people on the account", n: sumOf(facts, "othersNotes", "othersAttachments"), parts: ["othersNotes", "othersAttachments"], why: ownOwner });

  // ----- other things that stay -----
  add("stays", { what: "Files on the account", zero: "files on the account", n: sumOf(facts, "files"), parts: ["files"], why: ownOwner });
  add("stays", { what: "Assets", zero: "assets", n: sumOf(facts, "assets"), parts: ["assets"], why: ownOwner });
  add("stays", { what: "Child accounts", zero: "child accounts", n: sumOf(facts, "childAccounts"), parts: ["childAccounts"], why: "They keep their own owner. Only this account changes." });

  // ----- account team -----
  const team = rowsOf(facts, "accountTeam");
  const keepTeam = ticks.keepAccountTeam === true;
  add(keepTeam ? "stays" : "removed", { what: "Account team members", zero: "account team members", n: team.length, parts: ["accountTeam"], decided: by("keepAccountTeam"),
    items: team.map((r) => ({ name: r.name || "A user whose name you cannot see", role: r.role || "" })),
    why: keepTeam ? "The whole account team stays."
      : plain ? "The whole account team is deleted, and no option can keep it. One exception: an integration on API version 44 or older keeps the team. Copy the names first, so you can add them again by hand."
        : "The whole account team is deleted. Copy the names first if you may need them again.",
    tip: tickTo("keepAccountTeam", "keep them") });

  // ----- opportunity teams and splits -----
  // Where the rows on one opportunity go: "open" (an open one that moves), "closed" (a closed one that moves), "stays", or "unsure".
  const oppById = new Map(opps.map((r) => [r.id, r]));
  const oppKind = (id) => {
    if (plain) return "stays";
    const o = oppById.get(id);
    if (!o) return "unsure";
    if (!mv.moved.has(id)) return "stays";
    return o.isClosed ? "closed" : "open";
  };
  const sorted = (rows) => {
    const g = { open: [], closed: [], stays: [], unsure: [] };
    for (const r of rows) g[oppKind(r.oppId)].push(r);
    return g;
  };
  const isOppOwner = (r, userId) => userId === oppById.get(r.oppId)?.ownerId;
  const othersNote = (rows) => {
    const n = ticks.othersOpen ? rows.filter((r) => oppById.get(r.oppId)?.ownerId !== old).length : 0;
    return n ? `${nf(n)} of them ${plural(n, "is", "are")} on other people's opportunities, which move because ${box("othersOpen")} is ticked.` : "";
  };
  // Mass Transfer with closed opportunities, the keep box not ticked: never tested, so no result is stated. Only the team sentence cites Salesforce's help page; it says nothing about splits.
  const closedUntested = route.id === "mass" && ticks.closed && !ticks.keepOppTeam;
  const untested = (n, what, help, kept) => `Could not be checked: what happens to ${nf(n)} ${what} on closed opportunities that move. This was not tested without ${box("keepOppTeam")} ticked.${help ? " Salesforce's help page says these teams are kept." : ""} With that box ticked ${kept}.`;
  {
    // With splits on, the opportunity's owner has a line on the team too. That is not a member who is removed, so it is counted apart.
    const all = sorted(rowsOf(facts, "oppTeam"));
    const g = Object.fromEntries(Object.entries(all).map(([k, rows]) => [k, rows.filter((r) => !isOppOwner(r, r.userId))]));
    const ownerNote = (k) => {
      const n = all[k].length - g[k].length;
      return n ? `The opportunity owner is also listed on the team; ${plural(n, "that 1 line is", `those ${nf(n)} lines are`)} not counted here.` : "";
    };
    const parts = ["oppTeam"];
    const unsure = g.unsure.length;
    if (!plain) {
      add(ticks.keepOppTeam ? "stays" : "removed", { what: "Opportunity team members on open opportunities that move", zero: "opportunity team members on open opportunities that move", n: g.open.length, parts, unsure, decided: by("keepOppTeam"),
        why: sentences(ticks.keepOppTeam ? "The teams stay. The old owner stays on them too, with read access." : "They are deleted from the opportunity team.", othersNote(g.open), ownerNote("open")), tip: tickTo("keepOppTeam", "keep them") });
      if (closedUntested && g.closed.length) gap(["stays", "removed"], untested(g.closed.length, `opportunity team ${plural(g.closed.length, "member", "members")}`, true, "they are kept"));
      else if (ticks.closed) add("stays", { what: "Opportunity team members on closed opportunities that move", zero: "opportunity team members on closed opportunities that move", n: g.closed.length, parts, unsure, decided: route.id === "mass" ? by("keepOppTeam") : always,
        why: sentences("These teams stay. The old owner stays on them too, with read access.", ownerNote("closed")) });
    }
    const which = plain ? "" : " on opportunities that stay";
    add("stays", { what: `Opportunity team members${which}`, zero: `opportunity team members${which}`, n: g.stays.length, parts, unsure, why: sentences("Nothing changes on these teams.", ownerNote("stays")) });
    if (unsure) gap(ticks.keepOppTeam ? ["stays"] : ["stays", "removed"], `Could not be checked: what happens to ${nf(unsure)} opportunity team ${plural(unsure, "member", "members")} (that depends on the opportunities, which could not all be read).`);
  }
  const splitsWiped = route.id === "mass" && !ticks.keepOppTeam;
  {
    const g = sorted(rowsOf(facts, "splits"));
    const parts = ["splits"];
    const unsure = g.unsure.length;
    const mine = g.open.filter((r) => isOppOwner(r, r.ownerId));
    const decided = route.id === "mass" ? by("keepOppTeam") : always;
    const on = "n open opportunities that move";
    if (splitsWiped) {
      add("removed", { what: `Opportunity splits o${on}`, zero: `opportunity splits o${on}`, n: g.open.length, parts, unsure, decided, why: sentences("Everybody's split is deleted, and the new owner gets 100%.", othersNote(g.open)), tip: tickTo("keepOppTeam", "keep other people's splits") });
    } else if (!plain) {
      add("moves", { what: `The opportunity owner's own split, o${on}`, zero: `the opportunity owner's own split o${on}`, n: mine.length, parts, unsure, decided, why: sentences("The old owner's share passes to the new owner.", othersNote(mine)) });
      add("stays", { what: `Other people's splits, o${on}`, zero: `other people's splits o${on}`, n: g.open.length - mine.length, parts, unsure, decided, why: ticks.keepOppTeam ? "They keep their share." : "They keep their share, even though they are removed from the opportunity team." });
    }
    if (closedUntested && g.closed.length) gap(["stays", "removed"], untested(g.closed.length, `opportunity ${plural(g.closed.length, "split", "splits")}`, false, "they do not change"));
    else if (ticks.closed) add("stays", { what: "Opportunity splits on closed opportunities that move", zero: "opportunity splits on closed opportunities that move", n: g.closed.length, parts, unsure, decided,
      why: route.id === "mass" ? "The existing splits do not change. The new owner is added with a 0% split." : "They do not change." });
    const which = plain ? "" : " on opportunities that stay";
    add("stays", { what: `Opportunity splits${which}`, zero: `opportunity splits${which}`, n: g.stays.length, parts, unsure, why: "They do not change." });
    if (unsure) gap(splitsWiped ? ["stays", "removed"] : ["moves", "stays"], `Could not be checked: what happens to ${nf(unsure)} opportunity ${plural(unsure, "split", "splits")} (that depends on the opportunities, which could not all be read).`);
  }

  // ----- manual shares -----
  add("removed", { what: "Manual shares on the account", zero: "manual shares on the account", n: rowsOf(facts, "accountShares").length, parts: ["accountShares"],
    why: "People who were given this account with the Sharing button lose that access. Share it again by hand if they still need it." });
  {
    const kinds = [["contactShares", "contacts"], ["opportunityShares", "opportunities"], ["caseShares", "cases"]];
    const parts = kinds.map(([p]) => p);
    const at = { moves: [], stays: [], unsure: [] };
    for (const [p, word] of kinds) for (const r of rowsOf(facts, p)) at[mv.place([r.parentId])].push(word);
    const detail = (list) => joined(kinds.map(([, w]) => [w, list.filter((x) => x === w).length]).filter(([, n]) => n).map(([w, n]) => `${nf(n)} on ${w}`));
    const unsure = at.unsure.length;
    if (plain) {
      add("stays", { what: "Manual shares on contacts, opportunities and cases", zero: "manual shares on contacts, opportunities or cases", n: at.stays.length, parts, why: `Nothing changes on those records (${detail(at.stays)}).` });
    } else {
      add("removed", { what: "Manual shares on contacts, opportunities and cases that move", zero: "manual shares on contacts, opportunities or cases that move", n: at.moves.length, parts, unsure, why: `People lose the access they were given with the Sharing button (${detail(at.moves)}).` });
      add("removed", { what: "Manual shares on contacts, opportunities and cases that stay", zero: "manual shares on contacts, opportunities or cases that stay", n: at.stays.length, parts, unsure, may: true, decided: "Not certain: it varied with the boxes in our tests",
        why: `These may also be removed (${detail(at.stays)}). In our tests the shares on contacts and on closed opportunities usually went. Those on other people's open opportunities, and on cases while no case box was ticked, did not. Check them afterwards.` });
      if (unsure) gap(["removed"], `Could not be checked: whether ${nf(unsure)} manual ${plural(unsure, "share is", "shares are")} on a record that moves (that depends on records that could not all be read).`);
    }
  }

  // ----- parts that could not be read, and features that are off: which lists they belong to -----
  const both = plain ? ["stays"] : ["moves", "stays"];
  const mover = plain ? ["stays"] : ["moves"];
  const onCases = openMove || closedMove ? both : ["stays"];
  const childShares = plain ? ["stays"] : ["removed"];
  const place = {
    newOwner: [], opportunities: both, contacts: mover, cases: openMove && closedMove ? ["moves"] : onCases, contracts: both, orders: both,
    "tasks:cases": onCases, "events:cases": onCases, "attachments:cases": onCases, "notes:account": mover, "attachments:account": mover,
    accountTeam: [keepTeam ? "stays" : "removed"], oppTeam: plain || ticks.keepOppTeam ? ["stays"] : ["stays", "removed"], splits: splitsWiped ? ["stays", "removed"] : both,
    accountShares: ["removed"], contactShares: childShares, opportunityShares: childShares, caseShares: childShares,
  };
  const whereOf = (id) => place[id] || (/^(tasks|events|notes|attachments):/.test(id) ? both : ["stays"]);
  // A feature that is off is named once, in the list people look for it in, whatever is ticked.
  const offPlace = { accountTeam: ["removed"], oppTeam: plain ? ["stays"] : ["removed"], splits: ["stays"] };
  const raws = [];
  for (const p of PARTS) {
    if (p.id === "newOwner" && !facts.parts?.newOwner) continue; // nobody was chosen
    const part = facts.parts?.[p.id] || { state: "unreadable" };
    if (isUnread(facts, p.id)) {
      gap(whereOf(p.id), `Could not be checked: ${p.label} (${reasonWords(part)}).`);
      if (part.raw) raws.push(`${p.label}: ${part.raw}`);
    } else if (part.state === "off") {
      const text = offWords(part.object);
      for (const id of offPlace[p.id] || whereOf(p.id)) if (!lists[id].off.includes(text)) lists[id].off.push(text);
    }
  }
  if (facts.objectListRaw) raws.push(`The list of record types in this org could not be read, so each one was tried: ${facts.objectListRaw}`);
  if (facts.versionListFailed) raws.push(`The org's version list could not be read, so version ${facts.apiVersion} was used.`);

  // ----- the headline and the warnings -----
  const partial = gapTexts.length > 0;
  const { moves, stays, removed } = lists;
  const counts = `${countText(moves)} ${plural(moves.total, "item moves", "items move")}, ${countText(stays)} ${plural(stays.total, "stays", "stay")}, ${countText(removed)} ${plural(removed.total, "is", "are")} removed.`;
  const may = removed.lines.filter((l) => l.may).reduce((n, l) => n + l.n, 0);
  const headline = {
    text: sentences(partial ? "This is not a full answer. So far:" : "", counts, may ? `${nf(may)} manual ${plural(may, "share", "shares")} may also be removed.` : ""),
    tone: partial ? "unsure" : removed.total || may ? "warn" : "",
  };

  const warnings = [];
  const nw = facts.newOwner || null;
  if (nw && nw.isActive === false) warnings.push(`${nw.name} is inactive. Salesforce refuses the change (inactive users cannot own an account), and the Change Owner window does not find inactive users. The lists below are for an active new owner.`);
  if (nw && nw.id === old) warnings.push(`${nw.name} already owns this account, nothing would change. The lists below are for a different new owner.`);
  if (facts.parts?.newOwner && isUnread(facts, "newOwner")) warnings.push(`Could not be checked: whether the new owner is active (${reasonWords(facts.parts.newOwner)}). Salesforce refuses an inactive new owner.`);
  const notes = facts.account.ownerActive === false ? [`${X}, the current owner, is inactive. The rules on this page were tested with an active current owner.`] : [];

  const notChecked = [...NOT_CHECKED];
  const newNotes = (isRead(facts, "files") && facts.parts.files.newNotes) || 0;
  if (newNotes) notChecked.unshift(`${nf(newNotes)} ${plural(newNotes, "note", "notes")} on the account made with the newer Notes (not classic notes): what happens to ${plural(newNotes, "it", "them")} was not tested.`);

  return {
    account: facts.account, newOwner: nw, route: { id: route.id, label: route.label, hint: route.hint }, boxes: route.boxes.map((b) => ({ ...b, ticked: ticks[b.key] })),
    warnings, notes, headline, lists: LIST_IDS.map((id) => lists[id]), gaps: gapTexts, partial, notChecked, raws, readAt: facts.readAt, apiVersion: facts.apiVersion,
  };
}

// ---------- the words the page and the copies share ----------

/** "12" or "at least 12" (or "0 so far"), for a line (`n`) or a list (`total`). */
export function countText(x) {
  const n = x.n ?? x.total;
  return x.atLeast ? (n ? `at least ${nf(n)}` : "0 so far") : nf(n);
}
export const listTitle = (l) => `${l.title} (${countText(l)})`;
export const itemText = (i) => `${i.name}, ${i.role || "no role"}`;
export const zeroText = (l) => (l.zeros.length ? `None on this account: ${l.zeros.join("; ")}.` : "");
export function boxesText(m) {
  if (!m.boxes.length) return "No boxes: this way of changing the owner has no options.";
  const t = m.boxes.filter((b) => b.ticked).map((b) => `"${b.label}"`);
  return t.length ? `Boxes ticked: ${t.join(", ")}` : "Boxes ticked: none";
}
const personText = (name, isActive) => `${name || "name not available"}${isActive === false ? " (inactive)" : ""}`;
export const newOwnerText = (m) => (m.newOwner ? `${personText(m.newOwner.name, m.newOwner.isActive)}${m.newOwner.isActive === null ? " (could not check whether this user is active)" : ""}` : "not chosen");

export function dateTimeText(iso, timeZone) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return str(iso);
  try {
    return d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", ...(timeZone ? { timeZone } : {}) });
  } catch {
    return d.toISOString();
  }
}

// ---------- copy ----------

export function copyText(m, { orgName = "", timeZone } = {}) {
  const out = [`What happens if I change this account's owner?${orgName ? ` (${orgName})` : ""}`];
  out.push(`Account: ${m.account.name} (${m.account.id})`, `Current owner: ${personText(m.account.ownerName, m.account.ownerActive)}`, `New owner: ${newOwnerText(m)}`);
  out.push(`How: ${m.route.label}`, boxesText(m), `Read ${dateTimeText(m.readAt, timeZone)}. Nothing was changed.`);
  for (const w of m.warnings) out.push("", `Warning: ${w}`);
  for (const t of m.notes) out.push("", `Note: ${t}`);
  out.push("", m.headline.text);
  for (const l of m.lists) {
    out.push("", `${listTitle(l)}:`);
    for (const x of l.lines) {
      out.push(`- ${x.what}: ${countText(x)}${x.may ? " (may also be removed, not in the total)" : ""}`, `    ${x.why}`, `    Decided by: ${x.decided}`);
      for (const i of x.items) out.push(`    * ${itemText(i)}`);
    }
    for (const t of [...l.gaps, ...l.off]) out.push(`- ${t}`);
    if (l.zeros.length) out.push(`- ${zeroText(l)}`);
  }
  out.push("", "What this did not check:", ...m.notChecked.map((t) => `- ${t}`));
  if (m.partial) out.push("", "This is not a full answer: some things could not be checked.");
  return out.join("\n");
}

// ---------- the file ----------

export const CSV_HEADER = ["List", "What", "Count", "Why / what happens", "Decided by"];

export function csvRows(m) {
  const note = (what, why = "") => ["Note", what, "", why, ""];
  const rows = [
    CSV_HEADER, note("Account", `${m.account.name} (${m.account.id})`), note("Current owner", personText(m.account.ownerName, m.account.ownerActive)), note("New owner", newOwnerText(m)),
    note("How the owner is changed", m.route.label), note("Boxes", boxesText(m)), note("Answer", m.headline.text), note("Read at", str(m.readAt)), ...m.warnings.map((w) => note("Warning", w)), ...m.notes.map((t) => note("Note", t)),
  ];
  for (const l of m.lists) {
    for (const x of l.lines) {
      rows.push([x.may ? "May also be removed" : l.title, x.what, x.atLeast ? countText(x) : x.n, x.why, x.decided]);
      for (const i of x.items) rows.push([l.title, `Account team member: ${i.name}`, "", i.role || "no role", ""]); // no count: the line above has it
    }
    if (l.zeros.length) rows.push([l.title, "None on this account", 0, l.zeros.join("; "), ""]);
  }
  for (const t of m.gaps) rows.push(note("Could not be checked", t.replace(/^Could not be checked: /, "")));
  for (const t of new Set(m.lists.flatMap((l) => l.off))) rows.push(note("Not in this org, or not visible to you", t));
  for (const t of m.notChecked) rows.push(note("Not checked", t));
  return rows;
}
export const csvText = (m) => toCsv(csvRows(m));

export function csvName(m, now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `owner-change-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}${m.partial ? "-not-complete" : ""}.csv`;
}

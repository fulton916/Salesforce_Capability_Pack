// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "What happens if I merge these accounts?" Pure logic: no browser, no network. The reader (merge-check-read.js) hands in facts
// (schema "sf-merge-check/1"); `analyze(facts, keepId)` turns them, for one choice of the account to keep, into what the page
// shows, and `copyText` and `csvText` turn that into text and a file. Switching the kept account only calls `analyze` again.
//
// Validation rules are worked out by merge-check-formula.js. A rule in the facts is {id, name, message, formulaState:
// "read" | "unreadable" | "stopped", formula, raw}.
//
// The rules were measured with real merges in a developer org on 2026-12-21 (the table is in docs/tools/merge-check.md).
// The related contacts rule was measured the same way in a scratch org on 2026-12-25.
//   - a part that could not be read is named and is never a 0 or an all-clear; the answer is then "not a full answer";
//   - a feature the org does not have, or the user cannot see, is named ("off");
//   - records of the kept account itself are never counted as moving;
//   - org text only ever leaves here as plain strings.
//
// Facts: {schema, readAt, apiVersion, stopped, accounts: [{id, values}] (in the order given), fields: [{name, label, type,
// calculated, compoundFieldName}], notReturned: [field names], names: {id: name}, nameProblems: [{what, raw}],
// parts: {<part>: {state: "read" | "unreadable" | "stopped" | "off", raw?, ...}}, kinds: [{id, object, field, objectLabel,
// fieldLabel, multiple, state, counts: {accountId: n}, raw}], skipped: [{object, field, why}]}.

import { toCsv } from "../../shared/csv.js";
import { recordIdFromUrl } from "../../shared/recordid.js";
import { isSalesforceId } from "../../shared/users-logic.js";
import { compoundParents } from "../../shared/field-edit-logic.js";
import { CREATED_FIELDS, SYSTEM_FIELDS, evaluateRule } from "./merge-check-formula.js";

export const FACTS_SCHEMA = "sf-merge-check/1";
export const MEASURED_ON = "2026-12-21";
export const MASTER_RECORD_TYPE = "012000000000000AAA";

const str = (x) => (x === undefined || x === null ? "" : String(x));
export const plural = (n, one, many) => (n === 1 ? one : many);
export const nf = (n) => Number(n).toLocaleString("en-US");
const joined = (list) => (list.length < 2 ? list.join("") : `${list.slice(0, -1).join(", ")} and ${list[list.length - 1]}`);
const sentences = (...list) => list.filter(Boolean).join(" ");
const oneLine = (x) => str(x).replace(/\s+/g, " "); // org text inside a one-line bullet
export const sameId = (a, b) => !!a && !!b && str(a).slice(0, 15) === str(b).slice(0, 15);

// ---------- what was typed ----------

/** One field of the form: {id} or {problem}; an empty value is {id: ""}. */
export function accountIdFrom(input) {
  const s = str(input).trim();
  if (!s) return { id: "" };
  const id = recordIdFromUrl(s);
  if (!id) return { problem: "No record Id was found in that. Paste the address of the account page, or its Id (15 or 18 letters and digits, starting with 001)." };
  if (!id.startsWith("001")) return { problem: "That is not an account. An account's Id starts with 001." };
  if (!isSalesforceId(id)) return { problem: "That account Id has a typing mistake in it. Copy the address of the account page, or the whole Id, again." };
  return { id };
}

/** The record the page was opened on (`?record=`): the problem to show by Account 1 ("" when it is an account) and the field to
 *  focus: Account 2 (1) to add the other one, or Account 1 (0) when something is wrong with the first. */
export function recordStart(value) {
  const r = accountIdFrom(value);
  return { problem: r.problem || "", focus: r.id ? 1 : 0 };
}

/** The three fields: {ids} when two or three different accounts are given, else {problems: {<field index>: text}}. */
export function accountsFrom(values) {
  const problems = {};
  const ids = [];
  values.forEach((v, i) => {
    const r = accountIdFrom(v);
    if (r.problem) problems[i] = r.problem;
    else if (r.id) {
      const first = ids.findIndex((x) => sameId(x.id, r.id));
      if (first >= 0) problems[i] = `This is the same account as Account ${ids[first].at + 1}.`;
      else ids.push({ id: r.id, at: i });
    }
  });
  if (!Object.keys(problems).length && ids.length < 2) {
    const empty = values.findIndex((v) => !str(v).trim());
    problems[empty < 0 ? 0 : empty] = "Enter at least two different accounts.";
  }
  return Object.keys(problems).length ? { problems } : { ids: ids.map((x) => x.id) };
}

// ---------- which kinds are never queried ----------

const VIEW = "Only another view of records that are counted elsewhere.";
const NOT_COUNTABLE = "Salesforce does not let this be counted by account.";
const SKIP_OBJECTS = new Map([
  ...["ActivityHistory", "OpenActivity", "AttachedContentDocument", "CombinedAttachment", "NoteAndAttachment", "ProcessInstanceHistory", "AccountUserTerritory2View", "ObjectUserTerritory2View", "PaymentMethod", "AccountPartner", "FeedItem", "FeedComment"].map((o) => [o, VIEW]),
  ...["FlowExecutionErrorEvent", "RecordActionHistory", "OutgoingEmail", "PendingOrderSummary"].map((o) => [o, NOT_COUNTABLE]),
]);
const SKIP_FIELDS = new Map([["Task.WhatId", VIEW], ["Event.WhatId", VIEW], ["Partner.AccountToId", VIEW], ["ContentVersion.FirstPublishLocationId", VIEW]]);
export const skipReason = (object, field) => SKIP_OBJECTS.get(object) || SKIP_FIELDS.get(`${object}.${field}`) || "";

/** The child lookups the reader reads as rows, not as counts: part id to {object, field}. */
export const ROW_PARTS = {
  team: { object: "AccountTeamMember", field: "AccountId", label: "Account team members" },
  territories: { object: "ObjectTerritory2Association", field: "ObjectId", label: "Territories" },
  roles: { object: "AccountContactRole", field: "AccountId", label: "Contact roles on the account" },
  shares: { object: "AccountShare", field: "AccountId", label: "Manual shares on the account" },
  files: { object: "ContentDocumentLink", field: "LinkedEntityId", label: "Files" },
  groups: { object: "CollaborationGroupRecord", field: "RecordId", label: "Chatter group records" },
  partners: { object: "Partner", field: "AccountFromId", label: "Partners" },
  approvals: { object: "ProcessInstance", field: "TargetObjectId", label: "Approvals" },
  relations: { object: "AccountContactRelation", field: "AccountId", label: "Related contacts (Contacts to Multiple Accounts)" },
};

/** A feature this org does not have, or the user cannot see: one sentence each. Not a failure, and never a 0. */
const offSentence = (feature, verb, it, looked) => `${feature} ${verb} not turned on in this org (or you cannot see ${it}), so ${looked} not looked at.`;
export const OFF_WORDS = {
  team: offSentence("Account teams", "are", "them", "account team members were"),
  territories: offSentence("Territory management", "is", "it", "territories were"),
  roles: offSentence("Contact roles on accounts", "are", "them", "contact roles were"),
  shares: offSentence("Manual sharing of accounts", "is", "it", "manual shares were"),
  files: offSentence("Files", "are", "them", "files were"),
  groups: offSentence("Chatter groups", "are", "them", "Chatter group records were"),
  partners: offSentence("Partners", "are", "them", "partner rows were"),
  approvals: offSentence("Approval processes", "are", "them", "approvals were"),
  relations: offSentence("Contacts to Multiple Accounts", "is", "it", "related contacts were"),
};

/** Words for admins in place of Salesforce's object labels. */
const PLAIN_LABELS = {
  "Account.ParentId": "Child accounts",
  "AccountFeed.ParentId": "Chatter posts and tracked changes",
  "EntitySubscription.ParentId": "Followers",
  "AccountHistory.AccountId": "Field history",
  "TopicAssignment.EntityId": "Topics",
  "UserDefinedLabelAssignment.ItemId": "Personal labels",
  "DuplicateRecordItem.RecordId": "Entries in duplicate record sets",
};
export const rowPartFor = (object, field) => Object.keys(ROW_PARTS).find((p) => ROW_PARTS[p].object === object && ROW_PARTS[p].field === field) || "";

// ---------- what happens to each kind of record ----------

const TESTED_MOVES = new Set([
  "Contact.AccountId", "Opportunity.AccountId", "Case.AccountId", "Contract.AccountId", "Order.AccountId", "Asset.AccountId", "Asset.AssetProvidedById", "Asset.AssetServicedById",
  "Task.AccountId", "Event.AccountId", "Note.ParentId", "Attachment.ParentId", "EmailMessage.RelatedToId", "Entitlement.AccountId", "ServiceContract.AccountId",
  "WorkOrder.AccountId", "Quote.AccountId", "ReturnOrder.AccountId", "FulfillmentOrder.AccountId", "Account.ParentId", "AssociatedLocation.ParentRecordId",
  "RecordAction.RecordId", "Payment.AccountId", "PaymentAuthorization.AccountId", "Refund.AccountId", "CardPaymentMethod.AccountId", "DigitalWallet.AccountId",
  "AlternativePaymentMethod.AccountId", "ServiceAppointment.AccountId", "Lead.ConvertedAccountId",
]);
const REMOVED = {
  "AccountFeed.ParentId": "Chatter posts and tracked changes on the duplicates are removed.",
  "EntitySubscription.ParentId": "People who follow a duplicate stop following: deleted, not moved.",
  "DuplicateRecordItem.RecordId": "Removed with the duplicates.",
  "AccountHistory.AccountId": "Field history stays with the deleted account. The kept account only gets one \"accountMerged\" row.",
};
const LEFT = new Set(["ContactPointEmail.ParentId", "ContactPointPhone.ParentId", "ContactPointAddress.ParentId", "ContactRequest.WhatId", "TopicAssignment.EntityId", "UserDefinedLabelAssignment.ItemId", "ServiceAppointment.ParentRecordId"]);

const MOVES_WHAT = "Moves to the kept account.";
const EXPECTED_WHAT = "Expected to move (Salesforce says related records do).";
export const GROUPS = [
  { id: "moves", title: "Move to the kept account" },
  { id: "combined", title: "Combined with what is already there" },
  { id: "removed", title: "Removed with the duplicates" },
  { id: "stays", title: "Left pointing at the deleted account" },
  { id: "unsure", title: "Not known" },
];

const BRANDS_WHAT = "Salesforce says the brands of duplicates go to the Recycle Bin.";

/** {group, what, tested} for a counted kind (one lookup field on one object). */
export function ruleFor(object, field) {
  const key = `${object}.${field}`;
  if (object === "AccountBrand") return { group: "removed", what: BRANDS_WHAT, tested: false };
  if (REMOVED[key]) return { group: "removed", what: REMOVED[key], tested: true };
  if (LEFT.has(key)) return { group: "stays", what: "Not moved and not deleted: it keeps pointing at the deleted account.", tested: true };
  if (object.endsWith("__c")) return { group: "moves", what: `${MOVES_WHAT} Its validation rules and triggers do not run.`, tested: true };
  if (TESTED_MOVES.has(key) || object === "ExtlRecShrStagedRecord") return { group: "moves", what: MOVES_WHAT, tested: true };
  return { group: "moves", what: EXPECTED_WHAT, tested: false };
}

// ---------- the contact relationship rule (measured in a scratch org, 2026-12-25) ----------

/** Contacts related (directly or not) to more than one of the merged accounts. `rows`: {accountId, contactId, contactName, direct}.
 *  Returns [{contactId, name, accounts: [ids], remove: [ids whose relationship should be removed], direct: id | ""}]. */
export function contactRefusals(rows, accountIds) {
  const byContact = new Map();
  for (const r of rows) {
    const account = accountIds.find((a) => sameId(a, r.accountId));
    if (!account) continue;
    const c = byContact.get(r.contactId) || byContact.set(r.contactId, { contactId: r.contactId, name: r.contactName || r.contactId, seen: new Map() }).get(r.contactId);
    c.seen.set(account, c.seen.get(account) === true || r.direct === true);
  }
  return [...byContact.values()].filter((c) => c.seen.size > 1).map((c) => {
    const accounts = [...c.seen.keys()];
    const direct = accounts.find((a) => c.seen.get(a)) || "";
    return { contactId: c.contactId, name: c.name, accounts, remove: accounts.filter((a) => a !== direct), direct };
  });
}

// ---------- manual shares ----------

export const SHARE_LEVELS = ["AccountAccessLevel", "OpportunityAccessLevel", "CaseAccessLevel", "ContactAccessLevel"];
const ACCESS_ORDER = ["None", "Read", "Edit", "All"];
const rank = (level) => ACCESS_ORDER.indexOf(level);

/** Who really loses something shared by hand: `none` had no share on the kept account at all; `more` had more on a duplicate
 *  (in one of the access levels) than the kept account gives; `both` had a share on each side. Names as plain strings. */
export function shareLosses(rows, keepId) {
  const people = new Map();
  for (const r of rows) {
    const key = str(r.userOrGroupId).slice(0, 15);
    const p = people.get(key) || people.set(key, { name: "", kept: [], dups: [] }).get(key);
    p.name ||= r.name || "";
    p.id = r.userOrGroupId;
    (sameId(r.accountId, keepId) ? p.kept : p.dups).push(r);
  }
  const none = [], more = [], both = [];
  for (const p of people.values()) {
    if (!p.dups.length) continue;
    const name = p.name || p.id;
    if (!p.kept.length) { none.push(name); continue; }
    both.push(name);
    const best = (list, f) => Math.max(...list.map((r) => rank(r.levels?.[f])));
    if (SHARE_LEVELS.some((f) => best(p.dups, f) > best(p.kept, f))) more.push(name);
  }
  return { none, more, both };
}

// ---------- fields ----------

export const isEmpty = (v) => v === null || v === undefined || v === "";
const same = (a, b) => (isEmpty(a) && isEmpty(b)) || a === b || (typeof a === "object" && typeof b === "object" && JSON.stringify(a) === JSON.stringify(b));

export function dateTimeText(iso, timeZone) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return str(iso);
  try {
    return d.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short", ...(timeZone ? { timeZone } : {}) });
  } catch {
    return d.toISOString();
  }
}
const dayText = (day) => {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? str(day) : d.toLocaleDateString("en-US", { dateStyle: "medium", timeZone: "UTC" });
};

/** Salesforce labels a lookup "Owner ID": the page, the copy and the CSV say "Owner" (the API name stays beside it). */
export const lookupLabel = (label) => str(label).replace(/ ID$/, "");
const labelFor = (f) => (f.type === "reference" ? lookupLabel(f.label || f.name) : f.label || f.name);
const IN_MERGE = "(an account in this merge)";

export function valueText(field, v, facts, timeZone) {
  if (isEmpty(v)) return "(empty)";
  if (typeof v === "boolean") return v ? "Checked" : "Unchecked";
  if (field.type === "reference") return facts.names?.[v] || v;
  if (field.type === "datetime") return dateTimeText(v, timeZone);
  if (field.type === "date") return dayText(v);
  return typeof v === "object" ? JSON.stringify(v) : String(v);
}

export const LAYOUT_WORDS = { off: "Not on the page layout", readonly: "Read-only on the page layout" };
export const LAYOUT_EXPLAIN = "Salesforce says its merge screen does not show these fields and always keeps the kept account's value, so copy the value to the kept account first.";

/** The layout map of the kept account's record type ({field: editable}), or null when it could not be read. */
function layoutOf(facts, account) {
  const p = facts.parts?.layout;
  if (p?.state !== "read") return null;
  const rt = account.values.RecordTypeId || MASTER_RECORD_TYPE;
  const key = Object.keys(p.byRecordType || {}).find((k) => sameId(k, rt));
  return key ? p.byRecordType[key] : null;
}

function fieldTables(facts, ordered, timeZone) {
  const [keep] = ordered;
  const parents = compoundParents(facts.fields);
  const unread = new Set(facts.notReturned || []);
  const layout = layoutOf(facts, keep);
  const rows = [], formulas = [], encrypted = [];
  for (const f of facts.fields) {
    if (parents.has(f.name) || SYSTEM_FIELDS.has(f.name) || CREATED_FIELDS.has(f.name) || unread.has(f.name)) continue;
    const values = ordered.map((a) => a.values[f.name]);
    if (f.type === "encryptedstring") {
      if (values.some((v) => !isEmpty(v))) encrypted.push({ name: f.name, label: labelFor(f) });
      continue;
    }
    if (values.every((v) => same(v, values[0]))) continue;
    // A parent that is one of the merged accounts is not a value to lose: that account is the kept one, or is being deleted.
    const merged = values.map((v) => (f.name === "ParentId" ? ordered.find((a) => sameId(a.id, v)) : undefined));
    const cells = ordered.map((a, i) => ({
      accountId: a.id,
      text: merged[i] ? `${merged[i].values.Name || merged[i].id} ${IN_MERGE}` : valueText(f, values[i], facts, timeZone),
      empty: isEmpty(values[i]),
      lost: i > 0 && !f.calculated && !merged[i] && !isEmpty(values[i]) && !same(values[i], values[0]),
    }));
    const row = { name: f.name, label: labelFor(f), cells, lost: cells.some((c) => c.lost), keptEmpty: false, layout: "" };
    if (f.calculated) { formulas.push(row); continue; }
    row.keptEmpty = isEmpty(values[0]) && row.lost;
    // The owner gets no mark: it is not known that the merge screen hides it, even when the layout says it is read-only.
    const noMark = f.name === "OwnerId" || (!row.lost && merged.some(Boolean));
    if (layout && !noMark) row.layout = !Object.hasOwn(layout, f.name) ? "off" : layout[f.name] ? "" : "readonly";
    rows.push(row);
  }
  const byLabel = (a, b) => a.label.localeCompare(b.label) || a.name.localeCompare(b.name);
  rows.sort((a, b) => Number(b.keptEmpty) - Number(a.keptEmpty) || Number(b.lost) - Number(a.lost) || byLabel(a, b));
  formulas.sort(byLabel);
  encrypted.sort(byLabel);
  return { rows, formulas, encrypted, layoutChecked: !!layout };
}

// ---------- related records ----------

const lineOf = (dups, rows, keyOf) => dups.map((a) => ({ accountId: a.id, n: rows.filter((r) => sameId(keyOf(r), a.id)).length }));

/** Split the duplicates' rows into new for the kept account ("moves") and already there or twice among the duplicates ("combined"). */
function splitRows(rows, keep, dups, keyOf) {
  const have = new Set(rows.filter((r) => sameId(r.accountId, keep.id)).map(keyOf));
  const moves = [], combined = [];
  for (const d of dups) {
    for (const r of rows.filter((x) => sameId(x.accountId, d.id))) {
      const k = keyOf(r);
      (have.has(k) ? combined : moves).push(r);
      have.add(k);
    }
  }
  return { moves, combined };
}

function rowLines(facts, keep, dups, add) {
  const rowsOf = (p) => (facts.parts?.[p]?.state === "read" ? facts.parts[p].rows || [] : null);
  const put = (part, rows, keyOf, label, group, what, tested) => {
    const per = lineOf(dups, rows, keyOf);
    add({ id: `${part}:${group}:${label}`, label, object: ROW_PARTS[part].object, field: ROW_PARTS[part].field, per, total: per.reduce((n, p) => n + p.n, 0), group, what, tested });
  };
  const byAccount = (r) => r.accountId;
  const pair = (part, keyOf, label, movesWhat, combinedWhat, tested = true) => {
    const rows = rowsOf(part);
    if (!rows) return;
    const s = splitRows(rows, keep, dups, keyOf);
    put(part, s.moves, byAccount, label, "moves", movesWhat, tested);
    put(part, s.combined, byAccount, label, "combined", combinedWhat, tested);
  };

  const team = rowsOf("team");
  if (team) {
    const onKept = new Set(team.filter((r) => sameId(r.accountId, keep.id)).map((r) => r.userId));
    const s = splitRows(team, keep, dups, (r) => r.userId);
    const label = "Account team members";
    put("team", s.moves, byAccount, label, "moves", "Added to the kept account's team, with role, access and custom team fields.", true);
    put("team", s.combined.filter((r) => onKept.has(r.userId)), byAccount, label, "removed", "The user is already on the kept account's team: the kept account's row stays and the duplicate's row is dropped.", true);
    put("team", s.combined.filter((r) => !onKept.has(r.userId)), byAccount, label, "combined", "The same user is on both duplicates: one of the two rows stays.", true);
  }

  const territories = rowsOf("territories");
  if (territories) {
    const manual = territories.filter((r) => r.cause === "Territory2Manual");
    const s = splitRows(manual, keep, dups, (r) => r.territoryId);
    const label = "Territories assigned by hand";
    put("territories", s.moves, byAccount, label, "moves", "Added to the kept account.", true);
    put("territories", s.combined, byAccount, label, "combined", "The same territory stays once.", true);
    put("territories", territories.filter((r) => r.cause !== "Territory2Manual"), byAccount, "Territories assigned by a rule", "unsure", "Not tested. Salesforce says assignment rules run on the kept account only if the page layout ticks that box by default.", false);
  }

  pair("roles", (r) => `${r.contactId}|${r.role}`, "Contact roles", "Move to the kept account.", "The same contact with the same role stays once.");
  pair("files", (r) => r.documentId, "Files", "Move to the kept account.", "A file linked to both stays once.");
  pair("groups", (r) => r.groupId, "Chatter group records", "Move to the kept account.", "The same group stays once.");

  const partners = rowsOf("partners");
  if (partners) {
    const isKept = (id) => sameId(id, keep.id);
    const isDup = (id) => dups.some((d) => sameId(d.id, id));
    const between = partners.filter((r) => (isKept(r.accountId) && isDup(r.toId)) || (isDup(r.accountId) && isKept(r.toId)));
    const among = partners.filter((r) => isDup(r.accountId) && isDup(r.toId));
    const rest = partners.filter((r) => isDup(r.accountId) && !isKept(r.toId) && !isDup(r.toId));
    const per = dups.map((d) => ({ accountId: d.id, n: between.filter((r) => sameId(r.accountId, d.id) || sameId(r.toId, d.id)).length }));
    add({ id: "partners:removed", label: "Partner rows with the kept account", object: "Partner", field: "AccountFromId", per, total: between.length, group: "removed", what: "Partner rows between the kept account and a duplicate are deleted.", tested: true });
    put("partners", rest, byAccount, "Partner rows", "moves", "Move to the kept account. The same partner on two accounts is then there twice.", true);
    put("partners", among, byAccount, "Partner rows between duplicates", "removed", "Partner rows between two duplicates are deleted.", true);
  }

  const approvals = rowsOf("approvals");
  if (approvals) put("approvals", approvals.filter((r) => !sameId(r.accountId, keep.id)), byAccount, "Approval processes", "removed", "Pending approvals and the history of finished ones are gone.", true);
  const shares = rowsOf("shares");
  if (shares) put("shares", shares.filter((r) => !sameId(r.accountId, keep.id)), byAccount, "Manual shares", "removed", "Deleted, not moved, even when the kept account has no share for that user.", true);

  const relations = rowsOf("relations");
  if (relations) {
    const shared = new Set(contactRefusals(relations, [keep, ...dups].map((a) => a.id)).map((c) => c.contactId));
    put("relations", relations.filter((r) => !r.direct && !shared.has(r.contactId) && !sameId(r.accountId, keep.id)), byAccount, "Related contacts (not direct)", "moves", "Move to the kept account, with their roles.", true);
  }
}

function related(facts, keep, dups) {
  const lines = [], zeros = [], notCounted = [];
  const add = (l) => { if (l.total) lines.push(l); };
  rowLines(facts, keep, dups, add);
  for (const [p, meta] of Object.entries(ROW_PARTS)) {
    const part = facts.parts?.[p] || { state: "unreadable" };
    if (part.state === "unreadable" || part.state === "stopped") notCounted.push({ what: meta.label, why: reasonWords(part), raw: part.raw || "", stopped: part.state === "stopped" });
    else if (part.state === "read" && !lines.some((l) => l.id.startsWith(`${p}:`))) {
      // rowLines leaves out direct and refusing relationships, so no line does not mean the duplicates have none.
      if (p !== "relations" || !(part.rows || []).some((r) => dups.some((d) => sameId(d.id, r.accountId)))) zeros.push(meta.label);
    }
  }
  const merged = [keep, ...dups];
  for (const k of facts.kinds || []) {
    const key = `${k.object}.${k.field}`;
    const object = k.objectLabel || k.object;
    // With several lookups: the field's readable label, or the API name in brackets when no label was read (after Stop).
    const several = k.fieldLabel && k.fieldLabel !== k.field ? `${object}: ${lookupLabel(k.fieldLabel)}` : `${object} (${k.field})`;
    const label = PLAIN_LABELS[key] || (k.multiple ? several : object);
    if (k.state !== "read") {
      notCounted.push({ what: label, why: reasonWords(k), raw: k.raw || "", stopped: k.state === "stopped" });
      continue;
    }
    const countOf = (a) => Object.entries(k.counts).find(([id]) => sameId(id, a.id))?.[1] || 0;
    // A merged account below a duplicate is in that count, but it does not move as a child: it is deleted, or it is the kept one.
    const amongMerged = (a) => (key === "Account.ParentId" ? merged.filter((m) => sameId(m.values.ParentId, a.id)).length : 0);
    const per = dups.map((a) => ({ accountId: a.id, n: Math.max(0, countOf(a) - amongMerged(a)) }));
    const total = per.reduce((n, p) => n + p.n, 0);
    if (!total) zeros.push(label);
    else {
      const line = { id: k.id, label, object: k.object, field: k.field, per, total, ...ruleFor(k.object, k.field) };
      // The same staged record points at the account twice: its AccountId line is the one that is added to the total.
      if (key === "ExtlRecShrStagedRecord.ParentRecordId" && (facts.kinds || []).some((x) => x.object === k.object && x.field === "AccountId" && x.state === "read")) {
        line.noTotal = true;
        line.what = `${line.what} Not added to the total: the Account lookup line counts these records.`;
      }
      lines.push(line);
    }
  }
  const order = GROUPS.map((g) => g.id);
  lines.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group) || a.label.localeCompare(b.label));
  zeros.sort((a, b) => a.localeCompare(b));
  return { lines, zeros, notCounted };
}

// ---------- the answer ----------

export function reasonWords(part) {
  if (part?.state === "stopped") return "you pressed Stop before it was read";
  const t = str(part?.raw);
  if (/INSUFFICIENT_ACCESS|insufficient access|not have (the )?permission/i.test(t)) return "your user does not have the access to read it";
  if (/INVALID_FIELD|INVALID_TYPE|MALFORMED_QUERY|No such column/i.test(t)) return "this org does not let it be read this way, or your user cannot see it";
  return "Salesforce did not answer this read";
}

// ---------- validation rules ----------

export const MARK_WORDS = { refuse: "Would refuse the merge", unknown: "Could not be worked out", pass: "Passes" };
export const RULES_NOTE = "These marks use the kept account's values as they are now. Picking a duplicate's value on the merge screen, or a flow or trigger that changes a value before the rules run, can change the result.";

/** One rule against the kept account. A formula that was not read is never worked out. */
function judge(rule, facts, keep) {
  let result;
  if (rule.formulaState === "read") result = evaluateRule(rule.formula, { fields: facts.fields, values: keep.values, notReturned: facts.notReturned });
  else if (rule.formulaState === "stopped") result = { mark: "unknown", why: "you pressed Stop before the formula was read" };
  else result = { mark: "unknown", why: `the formula could not be read: ${reasonWords(rule)}` };
  return { id: rule.id, name: rule.name, message: rule.message, formula: rule.formula || "", ...result };
}

/** The headline's sentence about the rules. It never reads as an all-clear while one could not be worked out. */
function rulesSentence(rules) {
  const n = rules.length;
  if (!n) return "";
  const open = rules.filter((r) => r.mark === "unknown").length;
  if (!open) return ` The kept account passes the ${n === 1 ? "only active validation rule" : `${nf(n)} active validation rules`} with the values it has now.`;
  const may = "so Salesforce may still refuse the merge.";
  if (n === 1) return ` The only active validation rule on the kept account could not be worked out, ${may}`;
  return ` Of the ${nf(n)} active validation rules on the kept account, ${nf(n - open)} ${plural(n - open, "passes", "pass")} and ${nf(open)} could not be worked out, ${may}`;
}

export const NOT_CHECKED = [
  "Validation rules: a rule marked \"Could not be worked out\" may still refuse the merge. The other marks use the kept account's values as they are now, not values picked on the merge screen or changed by a flow or trigger.",
  "Flows and Apex triggers on Account, and what they do.",
  "Campaign members, partner or portal users, person accounts and territories assigned by a rule: not tested.",
  "A record that points at a duplicate through two fields is counted once for each field.",
  "Fields you cannot see are not compared, and a duplicate's value in one of them would be lost too.",
  "Records you cannot see yourself. They are not counted here, but Salesforce may still move or remove them. Archived activities may be missing from the counts.",
  `The tests behind these rules merged accounts with Apex, not with Salesforce's merge screen (developer org, ${MEASURED_ON}). The related contacts rule was tested in a scratch org on 2026-12-25, also with Apex.`,
];

/** The accounts with the kept one first. */
function order(facts, keepId) {
  const keep = facts.accounts.find((a) => sameId(a.id, keepId)) || facts.accounts[0];
  return [keep, ...facts.accounts.filter((a) => a !== keep)];
}

const accountName = (a) => a.values.Name || a.id;

/** Zero lost values speaks only of the fields this user can see: field-level security hides the others from the describe. */
const noneLost = (partial) => `No value you can see ${partial ? "and that was read " : ""}would be lost`;

export function analyze(facts, keepId, { timeZone } = {}) {
  const ordered = order(facts, keepId);
  const [keep, ...dups] = ordered;
  const parts = facts.parts || {};
  const nameOf = (id) => {
    const a = facts.accounts.find((x) => sameId(x.id, id));
    return a ? accountName(a) : facts.names?.[id] || id;
  };
  const accounts = ordered.map((a, i) => ({ id: a.id, name: accountName(a), owner: facts.names?.[a.values.OwnerId] || str(a.values.OwnerId), created: str(a.values.CreatedDate), kept: i === 0 }));

  const tables = fieldTables(facts, ordered, timeZone);
  const rel = related(facts, keep, dups);
  const gaps = [];
  const raws = [];
  const gap = (what, part) => {
    gaps.push(`Could not be checked: ${what} (${reasonWords(part)}).`);
    if (part?.raw) raws.push(`${what}: ${part.raw}`);
  };
  const unread = (p) => ["unreadable", "stopped"].includes(parts[p]?.state || "unreadable");
  // For a part that is also listed under "Could not be counted", which carries the raw text.
  const cannotCheck = (what, part) => gaps.push(`Could not be checked: ${what} (${reasonWords(part)}).`);
  const TEAM_REFUSAL = "whether a unique custom field on an account team member makes Salesforce refuse the merge";

  // ----- refusals -----
  const blockers = [];
  const hierarchy = parts.hierarchy;
  if (unread("hierarchy")) gap("whether the kept account is below a duplicate in the account hierarchy", hierarchy);
  else {
    const chain = Object.entries(hierarchy.chains || {}).find(([id]) => sameId(id, keep.id))?.[1] || { above: [], end: "hidden" };
    const over = dups.filter((d) => chain.above.some((x) => sameId(x, d.id)));
    for (const d of over) blockers.push(`${accountName(keep)} is below ${accountName(d)} in the account hierarchy. Salesforce refuses this merge, and clearing Parent Account as part of the merge does not help: clear or change it before, or keep the other account.`);
    if (!over.length && chain.end !== "top" && chain.end !== "loop") {
      gaps.push(chain.end === "limit" ? "Could not be checked: whether the kept account is below a duplicate higher up. The account hierarchy was followed 50 levels and goes on." : "Could not be checked: whether the kept account is below a duplicate higher up. Part of the account hierarchy above it cannot be seen.");
    }
  }

  const team = parts.team;
  if (team?.state === "read") {
    const onKept = new Set(team.rows.filter((r) => sameId(r.accountId, keep.id)).map((r) => r.userId));
    for (const r of team.rows) {
      if (sameId(r.accountId, keep.id) || onKept.has(r.userId)) continue;
      for (const f of team.uniqueFields || []) {
        if (!isEmpty(r.unique?.[f.name])) blockers.push(`${r.userName || r.userId} on the account team of ${nameOf(r.accountId)} has a value in the unique team field ${f.label}. Salesforce refuses the merge (DUPLICATE_VALUE): clear that value, or remove the team member, first.`);
      }
    }
    if (team.uniqueRaw) gap(TEAM_REFUSAL, { state: "unreadable", raw: team.uniqueRaw });
  } else if (unread("team")) cannotCheck(TEAM_REFUSAL, team);

  // The object has two lookups to Account: the refusal is read from AccountId alone, so it is said once.
  const staged = (facts.kinds || []).filter((k) => k.object === "ExtlRecShrStagedRecord");
  const share = staged.find((k) => k.field === "AccountId") || staged[0];
  if (share && share.state !== "read") cannotCheck("whether two of these accounts each have an external record share staged record, which makes Salesforce refuse the merge", share);
  else if (share) {
    const has = (a) => Object.entries(share.counts).some(([id, n]) => sameId(id, a.id) && n > 0);
    const holders = ordered.filter(has);
    if (holders.length > 1) blockers.push(`${joined(holders.map(accountName))} each have an external record share staged record. Salesforce allows one per account and refuses the merge (DUPLICATE_VALUE).`);
  }

  if (parts.relations?.state === "read") {
    for (const c of contactRefusals(parts.relations.rows, ordered.map((a) => a.id))) {
      const fix = c.direct
        ? `Remove the contact's relationship with ${joined(c.remove.map(nameOf))} first (${nameOf(c.direct)} is the contact's own account).`
        : `Remove the contact's relationship with all but one of them first (${joined(c.accounts.map(nameOf))}).`;
      blockers.push(`Salesforce refuses to merge accounts related to the same contact (MERGE_FAILED), even when a relationship is inactive. ${c.name} is related to ${joined(c.accounts.map(nameOf))}. ${fix}`);
    }
  } else if (unread("relations")) cannotCheck("whether a contact related to more than one of these accounts makes Salesforce refuse the merge", parts.relations);

  const truthy = (a, f) => a.values[f] === true;
  if (ordered.some((a) => truthy(a, "IsPersonAccount")) && !ordered.every((a) => truthy(a, "IsPersonAccount"))) blockers.push("Salesforce says business accounts and person accounts cannot be merged with each other.");
  if (ordered.some((a) => truthy(a, "IsPersonAccount") && truthy(a, "IsCustomerPortal"))) blockers.push("Salesforce says person accounts with portal users cannot be merged.");
  if (!truthy(keep, "IsPartner") && dups.some((d) => truthy(d, "IsPartner"))) blockers.push("Salesforce says that when a partner account is merged with a non-partner account, the partner account must be the one you keep.");

  // ----- validation rules on the kept account -----
  const ruleRows = parts.rules?.state === "read" ? parts.rules.rows : [];
  const marks = Object.keys(MARK_WORDS);
  const rules = ruleRows.map((r) => judge(r, facts, keep)).sort((a, b) => marks.indexOf(a.mark) - marks.indexOf(b.mark) || str(a.name).localeCompare(str(b.name)));
  for (const r of rules.filter((x) => x.mark === "refuse")) {
    blockers.push(`${accountName(keep)} breaks the validation rule ${r.name} ("${oneLine(r.message)}"): ${r.why}. This is about the values it has now: change the value first, or keep another account.`);
  }
  const notRead = new Map(); // why -> rule names
  for (const r of ruleRows.filter((x) => x.formulaState !== "read")) {
    const why = reasonWords({ state: r.formulaState, raw: r.raw });
    if (!notRead.has(why)) notRead.set(why, []);
    notRead.get(why).push(r.name);
    if (r.raw) raws.push(`Formula of the validation rule ${r.name}: ${r.raw}`);
  }
  for (const [why, names] of notRead) gaps.push(`Could not be checked: whether the kept account passes the validation ${plural(names.length, "rule", "rules")} ${joined(names)} (${why}).`);

  // ----- check before you merge -----
  const checks = [];
  checks.push("A merge cannot be undone. Restoring a duplicate from the Recycle Bin brings back the account and its Chatter posts, but not its contacts, opportunities, team, followers or custom records.");
  if (unread("access")) gap("whether you may delete the duplicates and edit the kept account", parts.access);
  else {
    const rights = (a) => Object.entries(parts.access.rows || {}).find(([id]) => sameId(id, a.id))?.[1];
    for (const d of dups) if (rights(d) && rights(d).delete === false) checks.push(`You do not have Delete access on ${accountName(d)}. A merge deletes the duplicates.`);
    if (rights(keep) && rights(keep).edit === false) checks.push(`You do not have Edit access on ${accountName(keep)}, the kept account.`);
    for (const a of ordered) if (!rights(a)) checks.push(`Your access to ${accountName(a)} was not returned by Salesforce.`);
  }
  if (unread("rules")) gap("the active validation rules on Account", parts.rules);
  else if (rules.length) {
    checks.push(`Salesforce checks ${nf(rules.length)} active validation ${plural(rules.length, "rule", "rules")} on the kept account when you merge (a duplicate that breaks one is fine): see "Validation rules on the kept account".`);
  } else checks.push("No active validation rule on Account was found.");
  if (parts.shares?.state === "read") {
    const lose = shareLosses(parts.shares.rows, keep.id);
    const byHand = "This is about sharing by hand only: they may still have access another way.";
    if (lose.none.length) checks.push(`These people or groups lose the access shared by hand on a duplicate: ${lose.none.join(", ")}. Share the kept account with them if they still need it. ${byHand}`);
    if (lose.more.length) checks.push(`These people or groups had more access through the duplicate than the kept account gives: ${lose.more.join(", ")}. Raise their access on the kept account if they still need it. ${byHand}`);
    if (parts.shares.levelRaw && lose.both.length) gap(`whether ${joined(lose.both)} had more access through a duplicate than the kept account gives`, { state: "unreadable", raw: parts.shares.levelRaw });
  }
  if (parts.approvals?.state === "read") {
    const pending = parts.approvals.rows.filter((r) => !sameId(r.accountId, keep.id) && r.status === "Pending").length;
    if (pending) checks.push(`${nf(pending)} pending ${plural(pending, "approval", "approvals")} on a duplicate will be gone.`);
  }
  if (parts.roles?.state === "read" && parts.roles.rows.some((r) => r.primary && !sameId(r.accountId, keep.id))) checks.push("A contact role marked Primary on a duplicate moves, but the Primary tick was gone afterwards in the tests. Set it again.");
  checks.push(`The kept account's owner stays (${accounts[0].owner || "name not available"}). The owners of the duplicates are not added to the account team.`);
  if (team?.state === "read" && team.rows.length) checks.push("Salesforce says: if a team member has more access than you to one of these accounts, you need Modify All Data on accounts to merge them.");
  if (ordered.some((a) => truthy(a, "IsPartner")) && !ordered.every((a) => truthy(a, "IsPartner"))) checks.push("Salesforce says the owner cannot be changed when a partner account is merged with a non-partner one.");
  if (truthy(keep, "IsExcludedFromRealign") && parts.territories?.state !== "off") checks.push("Salesforce says rule-based territories are removed from the kept account, because \"Exclude from territory assignment rules\" is ticked on it.");
  const siteUsers = (facts.kinds || []).some((k) => k.object === "User" && k.field === "AccountId" && k.state === "read" && Object.values(k.counts).some((n) => n > 0));
  if (siteUsers) checks.push("Salesforce says: contacts on these accounts are site users, so merging needs the Manage External Users permission and the same type of site, and the account with the site users should be the one you keep.");
  checks.push("The delete triggers of the duplicates run, then the update triggers and validation rules of the kept account. Nothing runs for the records that move.");
  checks.push("Salesforce says: at most 3 accounts per merge; you need Delete on accounts and must be an administrator, the owner, or above the owner; Lightning cannot merge accounts in relationship groups.");

  // ----- other things that could not be read -----
  if (unread("layout")) gap("the page layout, so no field is marked as missing from it", parts.layout);
  else if (!tables.layoutChecked) gaps.push("Could not be checked: the page layout of the kept account's record type, so no field is marked as missing from it.");
  const notReturned = (facts.notReturned || []).map((n) => facts.fields.find((f) => f.name === n)?.label || n);
  if (notReturned.length) gaps.push(`Could not be checked: ${nf(notReturned.length)} ${plural(notReturned.length, "field that Salesforce did not return", "fields that Salesforce did not return")}: ${notReturned.join(", ")}.`);
  if (facts.nameProblems?.length) {
    gaps.push("Could not be checked: some names of linked records. Their Id is shown instead.");
    raws.push(...facts.nameProblems.map((p) => `${p.what}: ${p.raw}`));
  }
  // Each kind is named once, under Related records; here only how many there are.
  if (rel.notCounted.length) {
    const n = rel.notCounted.length;
    gaps.push(`${nf(n)} ${plural(n, "kind", "kinds")} of record could not be counted; ${plural(n, "it is", "they are")} listed under Related records.`);
    for (const x of rel.notCounted) if (x.raw) raws.push(`${x.what}: ${x.raw}`);
  }
  if (facts.objectListRaw) raws.push(`The list of record types in this org could not be read: ${facts.objectListRaw}`);
  if (facts.versionListFailed) raws.push(`The org's version list could not be read, so version ${facts.apiVersion} was used.`);

  const off = Object.keys(OFF_WORDS).filter((p) => parts[p]?.state === "off").map((p) => OFF_WORDS[p]);

  // ----- created date, headline -----
  const oldest = ordered.map((a) => a.values.CreatedDate).filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  const createdLine = oldest ? `After the merge the kept account shows Created Date ${dateTimeText(oldest, timeZone)}, the oldest of the merged accounts. Salesforce says Created By changes the same way (not tested).` : "";

  const lost = tables.rows.filter((r) => r.lost).length;
  const moving = rel.lines.filter((l) => l.group === "moves" && !l.noTotal).reduce((n, l) => n + l.total, 0);
  const atLeast = rel.notCounted.length > 0;
  const partial = gaps.length > 0;
  const movingText = atLeast && !moving ? "No related record was found to move so far." : `${atLeast ? "At least " : ""}${nf(moving)} related ${plural(moving, "record", "records")} would move.`;
  let text;
  if (blockers.length) text = `Salesforce will refuse this merge (${nf(blockers.length)} ${plural(blockers.length, "reason", "reasons")} below).`;
  else if (lost) text = `${nf(lost)} ${plural(lost, "value", "values")} would be lost if you keep ${accountName(keep)}. ${movingText}`;
  else text = `${noneLost(partial)} if you keep ${accountName(keep)}. ${movingText}`;
  const rulesText = blockers.length ? "" : rulesSentence(rules);
  const open = rules.some((r) => r.mark === "unknown");
  const headline = { text: `${partial ? "This is not a full answer. So far: " : ""}${text}${rulesText}`, tone: blockers.length ? "refused" : partial || open ? "unsure" : lost ? "warn" : "" };

  return {
    keepId: keep.id, accounts, blockers, checks, rules, headline, ...tables, createdLine, lines: rel.lines, zeros: rel.zeros, notCounted: rel.notCounted, off,
    skipped: facts.skipped || [], lost, moving, atLeast, partial, gaps, raws, notChecked: NOT_CHECKED, readAt: facts.readAt, apiVersion: facts.apiVersion,
  };
}

/** One line per account, for the "which will you keep" choice: what that choice would do. Reads nothing. */
export function summaries(facts) {
  return facts.accounts.map((a) => {
    const m = analyze(facts, a.id);
    const [kept] = m.accounts;
    const moves = m.atLeast && !m.moving ? "no related record found to move so far" : `${m.atLeast ? "at least " : ""}${nf(m.moving)} related ${plural(m.moving, "record", "records")} would move`;
    const line = `${m.blockers.length ? "Salesforce would refuse this. " : ""}${m.lost ? `${nf(m.lost)} ${plural(m.lost, "value", "values")} would be lost` : noneLost(m.partial)}, ${moves}${m.partial ? " (not a full answer)" : ""}.`;
    // Without a refusal, a rule that was not worked out must not look like one that passes.
    const open = m.blockers.length ? 0 : m.rules.filter((r) => r.mark === "unknown").length;
    const rulesLine = open ? ` ${nf(open)} validation ${plural(open, "rule", "rules")} could not be worked out.` : "";
    return { ...kept, lost: m.lost, moving: m.moving, refused: m.blockers.length > 0, line: line + rulesLine };
  });
}

// ---------- words the page and the copies share ----------

export const testedText = (l) => (l.tested ? "tested" : "not tested");
export const groupTitle = (id) => GROUPS.find((g) => g.id === id)?.title || id;
export const fieldWords = (row, m) => m.accounts.map((a, i) => `${a.name}${a.kept ? " (kept)" : ""}: ${row.cells[i].text}${row.cells[i].lost ? " [Lost]" : ""}`).join(" | ");
export const perText = (l, m) => l.per.map((p) => `${m.accounts.find((a) => sameId(a.id, p.accountId))?.name || p.accountId}: ${nf(p.n)}`).join(", ");
export const notCountedText = (n) => `${n.what}: ${n.why}.`;

export const STOP_FOLD = 10;
/** The kinds that could not be counted: more than STOP_FOLD that Stop left out are folded together on the page. */
export function groupNotCounted(notCounted) {
  const stopped = notCounted.filter((n) => n.stopped);
  const fold = stopped.length > STOP_FOLD;
  return { listed: fold ? notCounted.filter((n) => !n.stopped) : notCounted, folded: fold ? stopped : [] };
}

export function copyText(m, { orgName = "", timeZone } = {}) {
  const out = [`What happens if I merge these accounts?${orgName ? ` (${orgName})` : ""}`];
  for (const a of m.accounts) out.push(`${a.kept ? "Kept account" : "Duplicate"}: ${a.name} (${a.id}), owner ${a.owner || "name not available"}`);
  out.push(`Read ${dateTimeText(m.readAt, timeZone)}. Nothing was changed.`, "", m.headline.text);
  if (m.blockers.length) out.push("", "Salesforce will refuse this merge:", ...m.blockers.map((t) => `- ${t}`));
  out.push("", "Check before you merge:", ...m.checks.map((t) => `- ${t}`));
  if (m.createdLine) out.push(`- ${m.createdLine}`);
  if (m.rules.length) {
    out.push("", `Validation rules on the kept account (${m.rules.length}):`, RULES_NOTE);
    for (const r of m.rules) out.push(`- ${r.name}: ${MARK_WORDS[r.mark]}. Message: "${oneLine(r.message)}". Why: ${r.why}.`);
  }
  const lost = m.rows.filter((r) => r.lost);
  out.push("", `Values that would be lost (${lost.length}):`);
  for (const r of lost) out.push(`- ${r.label} (${r.name}): ${fieldWords(r, m)}${r.layout ? ` [${LAYOUT_WORDS[r.layout]}]` : ""}`);
  if (lost.some((r) => r.layout)) out.push(LAYOUT_EXPLAIN);
  if (m.encrypted.length) out.push(`Cannot be compared (encrypted): ${m.encrypted.map((f) => f.label).join(", ")}`);
  out.push("", "Related records of the duplicates:");
  for (const l of m.lines) out.push(`- ${l.label}: ${nf(l.total)} (${perText(l, m)}). ${l.what} [${testedText(l)}]`);
  if (!m.lines.length) out.push("- None found in what was read.");
  if (m.notCounted.length) out.push("", `Could not be counted (${m.notCounted.length}):`, ...m.notCounted.map((n) => `- ${notCountedText(n)}`));
  if (m.off.length) out.push("", ...m.off);
  if (m.gaps.length) out.push("", ...m.gaps);
  out.push("", "What this did not check:", ...m.notChecked.map((t) => `- ${t}`));
  if (m.partial) out.push("", "This is not a full answer: some things could not be checked.");
  return out.join("\n");
}

export function csvRows(m) {
  const names = m.accounts.map((a) => `${a.name} (${a.kept ? "kept" : "duplicate"}, ${a.id})`);
  const dups = m.accounts.slice(1);
  const rows = [["Summary", "Answer", m.headline.text]];
  for (const a of m.accounts) rows.push(["Summary", a.kept ? "Kept account" : "Duplicate", `${a.name} (${a.id}), owner ${a.owner}`]);
  rows.push(["Summary", "Read at", str(m.readAt)]);
  if (m.createdLine) rows.push(["Summary", "Created Date", m.createdLine]);
  for (const t of m.blockers) rows.push(["Refusals", t]);
  for (const t of m.checks) rows.push(["Checks", t]);
  if (m.rules.length) {
    rows.push(["Validation rules", "Rule", "Mark", "Message", "Why", "Formula"]);
    for (const r of m.rules) rows.push(["Validation rules", r.name, MARK_WORDS[r.mark], r.message, r.why, r.formula]);
    rows.push(["Validation rules", "Note", RULES_NOTE]);
  }
  rows.push(["Fields", "Field", "API name", ...names, "Value lost", "Page layout"]);
  for (const r of m.rows) rows.push(["Fields", r.label, r.name, ...r.cells.map((c) => (c.empty ? "" : c.text)), r.lost ? "yes" : "no", r.layout ? LAYOUT_WORDS[r.layout] : ""]);
  for (const r of m.formulas) rows.push(["Fields", r.label, r.name, ...r.cells.map((c) => (c.empty ? "" : c.text)), "formula, worked out again", ""]);
  for (const f of m.encrypted) rows.push(["Fields", f.label, f.name, ...m.accounts.map(() => ""), "cannot be compared (encrypted)", ""]);
  rows.push(["Related records", "Kind", "Object", "Field", ...dups.map((a) => `${a.name} (${a.id})`), "Total", "What happens", "Tested"]);
  for (const l of m.lines) rows.push(["Related records", l.label, l.object, l.field, ...dups.map((a) => l.per.find((p) => sameId(p.accountId, a.id))?.n || 0), l.total, `${groupTitle(l.group)}: ${l.what}`, testedText(l)]);
  if (m.zeros.length) rows.push(["Related records", "None on the duplicates", m.zeros.join("; ")]);
  for (const n of m.notCounted) rows.push(["Not counted", n.what, n.why]);
  for (const s of m.skipped) rows.push(["Not counted", `${s.object}.${s.field}`, s.why]);
  for (const t of [...m.gaps, ...m.off]) rows.push(["Not checked", t.replace("listed under Related records", "listed in the \"Not counted\" rows")]);
  for (const t of m.notChecked) rows.push(["Not checked", t]);
  return rows;
}
export const csvText = (m) => toCsv(csvRows(m));

export function csvName(m, now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `merge-check-${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}${m.partial ? "-not-complete" : ""}.csv`;
}

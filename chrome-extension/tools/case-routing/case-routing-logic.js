// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Why does this case have this owner?" Pure logic: no browser, no network. The reader (case-routing-read.js) hands in facts
// (schema "sf-case-routing/1", see samples/case_routing_demo.json); `explain` turns them into what the page shows and
// `toPlainText` into the text for a ticket.
//
// Four things are shown, in this order: the owner history (what happened), the active case assignment rule (what it would do
// with this case today), the active flows that set the owner (what may have done it) and Omni-Channel (what the routing
// queue did). Only the history is a record of events. The rest is "may": nothing here says a rule or a flow was the cause unless
// the data supports it.

import { checkCriteria, criteriaWords } from "../../shared/criteria.js";

export const SCHEMA = "sf-case-routing/1";

// ---------- small helpers ----------

const txt = (n) => (n ? n.text.trim() : "");
const kid = (n, name) => (n ? n.children.find((c) => c.name === name) : null);
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const lc = (x) => String(x ?? "").toLowerCase();
const id15 = (x) => String(x || "").slice(0, 15);
const ID_LIKE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
const OWNER_ID = /^(005|00G)[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** A case number or Id typed by a person: {kind: "id", id} for a Case Id (500...), {kind: "number", number} for digits, else null. */
export function parseCaseInput(input) {
  const s = String(input ?? "").trim();
  if (!s) return null;
  let m = /\/(500[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?)(?=[/?#]|$)/.exec(s);
  if (!m && /^500[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/.test(s)) m = [s, s];
  if (m) return { kind: "id", id: m[1] };
  if (ID_LIKE.test(s) && /\d/.test(s) && !/^\d+$/.test(s)) return { kind: "otherId", id: s }; // an Id of something that is not a case
  const n = s.replace(/^#/, "");
  if (/^\d{1,12}$/.test(n)) return { kind: "number", number: n };
  const last = /\/([A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?)(?=[/?#]|$)/.exec(s); // a link to another kind of record
  if (last && /\d/.test(last[1])) return { kind: "otherId", id: last[1] };
  return null;
}

/** The case numbers to try for a typed number: as typed, and padded to the usual 8 digits. */
export function caseNumberForms(n) {
  const s = String(n).replace(/\D/g, "");
  return [...new Set([s, s.padStart(8, "0")])].filter(Boolean);
}

const pad = (n) => String(n).padStart(2, "0");
/** "2026-12-04 14:14 UTC" (the default; the page passes a local-time formatter). */
export function formatUtc(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return String(iso || "");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
}
/** The local time of the person ("2026-12-04 15:14"). */
export function formatLocal(iso) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return String(iso || "");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const ownerKindOf = (id) => (String(id || "").startsWith("00G") ? "queue" : "user");
const kindWord = (kind) => (kind === "queue" ? "queue" : "user");

// ---------- 1. owner history ----------

/** Salesforce writes TWO history rows for one owner change: one with the two Ids (DataType EntityId) and one with the two names
 *  (Text), both with the same time. `raw` rows are {field, oldValue, newValue, at, by, byId, dataType}. Returns one change per
 *  owner change, oldest first: {kind: "owner" | "assignment" | "created", at, by, byId, from: {id, name, kind}, to: {id, name, kind}}.
 *  `names` ({Id: name}, read from the org) is the current name by Id and is preferred; the text row is used only when it has no name. */
export function pairHistory(raw, names = {}) {
  const wanted = { owner: "owner", ownerassignment: "assignment", created: "created" };
  const groups = new Map();
  let seq = 0;
  for (const r of raw || []) {
    const kind = wanted[lc(r.field)];
    if (!kind) continue;
    const at = String(r.at || "");
    const key = `${kind}|${at.slice(0, 19)}`;
    if (!groups.has(key)) groups.set(key, { kind, at, seq: seq++, by: r.by || "", byId: r.byId || "", ids: [], texts: [], created: 0 });
    const g = groups.get(key);
    if (kind === "created") { g.created++; continue; }
    const isId = r.dataType === "EntityId" || OWNER_ID.test(String(r.oldValue || "")) || OWNER_ID.test(String(r.newValue || ""));
    (isId ? g.ids : g.texts).push({ old: r.oldValue ?? null, new: r.newValue ?? null });
  }
  const out = [];
  // The current name looked up by Id wins (the stored text row can be "Last First" or an old name); the text is the fallback.
  const sameWords = (a, b) => String(a).toLowerCase().split(/\s+/).filter(Boolean).sort().join(" ") === String(b).toLowerCase().split(/\s+/).filter(Boolean).sort().join(" ");
  const person = (id, text) => {
    const looked = id ? names[id] || names[id15(id)] || "" : "";
    const p = { id: id || "", name: looked || text || "", kind: ownerKindOf(id) };
    if (looked && text && !sameWords(looked, text)) p.thenCalled = text; // renamed since the change
    return p;
  };
  for (const g of groups.values()) {
    if (g.kind === "created") { out.push({ kind: "created", at: g.at, by: g.by, byId: g.byId, seq: g.seq }); continue; }
    const ids = orderChain(g.ids);
    const single = ids.length === 1 && g.texts.length === 1; // the name pair is certain only when it is the only one
    if (!ids.length) {
      // Only text rows (no Ids came with them): show the names as they are.
      for (const t of orderChain(g.texts)) out.push({ kind: g.kind, at: g.at, by: g.by, byId: g.byId, seq: g.seq, from: { id: "", name: t.old || "", kind: "" }, to: { id: "", name: t.new || "", kind: "" } });
      continue;
    }
    ids.forEach((row) => {
      const t = single ? g.texts[0] : null;
      const from = person(row.old, t?.old);
      const to = person(row.new, t?.new);
      out.push({ kind: g.kind, at: g.at, by: g.by, byId: g.byId, seq: g.seq, from, to });
    });
  }
  // oldest first; the same second keeps the order of the chain (what was read first stays first)
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : a.seq - b.seq));
}

/** Put the changes of one second in the order they happened: each change starts where the one before ended. Falls back to the order given. */
function orderChain(rows) {
  if (rows.length < 2) return rows;
  const left = [...rows];
  const starts = left.filter((r) => !left.some((o) => o !== r && o.new === r.old));
  if (starts.length !== 1) return rows;
  const out = [starts[0]];
  left.splice(left.indexOf(starts[0]), 1);
  while (left.length) {
    const next = left.find((r) => r.old === out[out.length - 1].new);
    if (!next) return rows;
    out.push(next);
    left.splice(left.indexOf(next), 1);
  }
  return out;
}

const AUTOMATION = /^automated process$|^process automation/i;
export const isAutomationUser = (name) => AUTOMATION.test(String(name || "").trim());

function personWords(p) {
  if (!p) return "someone";
  const label = p.name || (p.id ? `a ${kindWord(p.kind)} that could not be named (${p.id})` : "no owner");
  const then = p.name && p.thenCalled ? ` (then called ${p.thenCalled})` : "";
  return p.name && p.kind ? `${label}${then} (${kindWord(p.kind)})` : label;
}

/** The owner history as lines, newest first. */
export function historyView(facts, fmt = formatUtc) {
  const h = facts.history;
  const c = facts.case || {};
  const title = "Owner history";
  if (!h || h.read === false) {
    return { state: "failed", title, lead: `The owner history could not be read${h?.error ? ` (${h.error})` : ""}. Check the Case History related list on the case.`, items: [], note: "" };
  }
  const changes = pairHistory(h.rows, h.names || {});
  const owner = changes.filter((x) => x.kind !== "created");
  const created = changes.find((x) => x.kind === "created");
  if (!owner.length) {
    if (h.anyOwnerHistory === false) {
      return {
        state: "untracked", title,
        lead: "No owner changes are shown, and no case in this org has any owner history, so Salesforce is probably not tracking the Owner field of cases. To turn it on: Setup > Object Manager > Case > Fields & Relationships > Set History Tracking.",
        items: [], note: "",
      };
    }
    return {
      state: "none", title,
      lead: `No owner change is recorded for this case${c.ownerName ? `. Its owner now is ${c.ownerName}${c.ownerKind === "queue" ? " (a queue)" : ""}` : ""}. Changes made before owner tracking was turned on would not show here.`,
      items: created ? [{ when: fmt(created.at), at: created.at, text: `${created.by || "Someone"} created the case.`, auto: false, kind: "created" }] : [],
      note: "",
    };
  }
  const items = [];
  for (const x of [...owner].reverse()) {
    const auto = isAutomationUser(x.by);
    const verb = x.kind === "assignment" ? "assigned the owner" : "changed the owner";
    const logged = x.kind === "assignment" ? " Salesforce logs this as an “Owner assignment”, not as an edit of the Owner field." : "";
    const autoNote = auto ? " Automated Process is the background user Salesforce uses for automation, so a flow or process may have done this." : "";
    items.push({
      when: fmt(x.at), at: x.at, kind: x.kind, auto,
      text: `${x.by || "Someone"} ${verb} from ${personWords(x.from)} to ${personWords(x.to)}.${logged}${autoNote}`,
    });
  }
  if (created) items.push({ when: fmt(created.at), at: created.at, kind: "created", auto: false, text: `${created.by || "Someone"} created the case.` });
  const last = items[0];
  const note = h.truncated ? "Only the most recent history rows were read, so older changes may be missing." : "";
  return {
    state: "found", title,
    lead: `${plural(owner.length, "owner change", "owner changes")} recorded. The latest was on ${last.when}.`,
    items, note,
  };
}

// ---------- 2. the case assignment rule ----------

const RULE_KINDS = ["User", "Queue"];

/** The `records` nodes of an AssignmentRules answer (from readMetadata) as plain rules: [{name, active, entries: [{n, criteria, booleanFilter, formula, assignedTo, assignedToType}]}].
 *  Entries keep the order Salesforce evaluates them in (the order in the file). */
export function parseAssignmentRules(recordNodes) {
  const out = [];
  for (const rec of recordNodes || []) {
    for (const r of kids(rec, "assignmentRule")) {
      const entries = kids(r, "ruleEntry").map((e, i) => ({
        n: i + 1,
        criteria: kids(e, "criteriaItems").map((c) => ({ field: txt(kid(c, "field")), op: txt(kid(c, "operation")), value: txt(kid(c, "value")) })),
        booleanFilter: txt(kid(e, "booleanFilter")),
        formula: txt(kid(e, "formula")),
        assignedTo: txt(kid(e, "assignedTo")),
        assignedToType: txt(kid(e, "assignedToType")),
      }));
      out.push({ name: txt(kid(r, "fullName")), active: txt(kid(r, "active")) === "true", entries });
    }
  }
  return out;
}

/** The Case fields the entries' criteria need (plain API names; `Case.` removed). Other objects' fields cannot be checked here. */
export function entryFields(entries) {
  const set = new Set();
  for (const e of entries || []) for (const c of e.criteria || []) {
    const f = caseField(c.field);
    if (f && /^[A-Za-z][A-Za-z0-9_]*$/.test(f)) set.add(f);
  }
  return [...set];
}

/** "Case.Origin" -> "Origin". A field of another object ("Account.Type") comes back unchanged. */
export function caseField(f) {
  const s = String(f || "").trim();
  const m = /^Case\.(.+)$/i.exec(s);
  const name = m ? m[1] : s;
  return lc(name) === "recordtype" ? "RecordTypeId" : name;
}

const stateText = { yes: "Matches", no: "Does not match", maybe: "May match" };

/** The words for one assignee: user 'Name' / queue 'Name'. `assignees` = {users: {lowercase username: {id, name, active}}, queues: {lowercase DeveloperName: {id, name}}}. */
export function assigneeOf(entry, assignees, ownerId) {
  const type = lc(entry.assignedToType);
  if (!entry.assignedTo) return { text: "no one is named in this entry (the owner is left as it is)", known: false, isOwner: false };
  const table = type === "queue" ? assignees?.queues : assignees?.users;
  const hit = table?.[lc(entry.assignedTo)];
  const noun = type === "queue" ? "queue" : type === "user" || !type ? "user" : entry.assignedToType;
  if (!hit) return { text: `${noun} ${entry.assignedTo} (not found in this org)`, known: false, isOwner: false };
  const inactive = hit.active === false ? " (inactive user)" : "";
  return { text: `${noun} '${hit.name || entry.assignedTo}'${inactive}`, known: true, isOwner: !!ownerId && !!hit.id && id15(hit.id) === id15(ownerId), inactive: hit.active === false };
}

/** One entry's criteria against the case's values (shared by assignment and escalation entries): {kind, state, words, detail}.
 *  A formula, or an entry with no criteria, is "maybe": the formula is shown, not worked out. */
function matchEntry(e, values, describe) {
  if (e.formula) return { kind: "formula", state: "maybe", words: "a formula decides (shown below, not worked out here)", detail: "" };
  if (!e.criteria.length) return { kind: "none", state: "maybe", words: "no criteria are listed in this entry", detail: "" };
  const norm = { criteria: e.criteria.map((c) => ({ ...c, field: caseField(c.field) })), booleanFilter: e.booleanFilter };
  const c = checkCriteria(norm, values, describe);
  return { kind: "criteria", state: c.state, words: criteriaWords(norm, describe, { numbered: true }), detail: c.detail };
}

/** First match wins, as Salesforce does. Marks each evaluated entry (stateText, winner, skipped) and returns the decision:
 *  {status: "first" | "depends" | "none", firstN, maybeBefore: [n...], maybeAll: [n...]}. */
function decideFirst(entries) {
  const firstYes = entries.find((e) => e.state === "yes");
  const maybes = entries.filter((e) => e.state === "maybe");
  const decision = { status: "none", firstN: null, maybeBefore: [], maybeAll: maybes.map((e) => e.n) };
  if (firstYes) {
    decision.firstN = firstYes.n;
    decision.maybeBefore = maybes.filter((e) => e.n < firstYes.n).map((e) => e.n);
    decision.status = decision.maybeBefore.length ? "depends" : "first";
  } else if (maybes.length) decision.status = "depends";
  for (const e of entries) {
    e.stateText = stateText[e.state];
    e.winner = decision.firstN === e.n && decision.status === "first";
    e.skipped = decision.firstN !== null && e.n > decision.firstN; // Salesforce stops at the first match
  }
  return decision;
}

/** Evaluate every entry, in order, against the case's values. Returns {entries: [{n, state, stateText, words, detail, formula, assignee, ...}], decision}.
 *  decision: see decideFirst. */
export function evaluateRule(rule, { values, describe, assignees, ownerId } = {}) {
  const entries = (rule?.entries || []).map((e) => {
    const asg = assigneeOf(e, assignees, ownerId);
    return { n: e.n, assignedTo: e.assignedTo, assignedToType: e.assignedToType, assignee: asg.text, assigneeKnown: asg.known, isOwner: asg.isOwner, inactive: !!asg.inactive, formula: e.formula || "", ...matchEntry(e, values, describe) };
  });
  return { entries, decision: decideFirst(entries) };
}

export const RULE_RUNS_NOTE =
  "A case assignment rule runs when a case is created, or when someone ticks “Assign using active assignment rules” while saving it. The entries are checked against the case as it is today, so this can differ from what matched then. The owner history above shows what actually happened.";
export const NO_MATCH_NOTE = "If no entry matches, Salesforce gives the case to the default case owner (Setup > Support Settings).";

export function ruleView(facts, owned = {}) {
  const r = facts.rule;
  const title = "Case assignment rule";
  if (!r) return { state: "unread", title, header: "The case assignment rules were not read.", caveat: "", entries: [], outcome: "", notes: [] };
  const active = (r.rules || []).filter((x) => x.active);
  const reasonText = r.entriesError ? ` (${r.entriesError})` : "";
  if (r.listRead === false && r.entriesRead === false) {
    return { state: "failed", title, header: `The case assignment rules could not be read${r.listError ? ` (${r.listError})` : ""}. Look in Setup > Case Assignment Rules.`, caveat: "", entries: [], outcome: "", notes: [] };
  }
  if (r.listRead !== false && !active.length && r.entriesRead !== true) {
    return { state: "noActive", title, header: "No case assignment rule is active in this org, so no rule assigned this case.", caveat: "", entries: [], outcome: "", notes: [] };
  }
  if (r.entriesRead !== true) {
    const names = active.map((x) => `'${x.name}'`).join(", ");
    return {
      state: "nameOnly", title,
      header: `The active case assignment rule is ${names || "not known"}. Assignment rule entries could not be read${reasonText}, so we cannot say which entry would match this case. Open it in Setup > Case Assignment Rules.`,
      caveat: RULE_RUNS_NOTE, entries: [], outcome: "", notes: [],
    };
  }
  const rule = (r.parsed || []).find((x) => x.active) || (r.parsed || []).find((x) => active.some((a) => lc(a.name) === lc(x.name)));
  if (!rule) {
    return { state: "noActive", title, header: "No case assignment rule is active in this org, so no rule assigned this case.", caveat: "", entries: [], outcome: "", notes: [] };
  }
  const ev = evaluateRule(rule, { values: r.values, describe: r.describe, assignees: r.assignees, ownerId: facts.case?.ownerId });
  const d = ev.decision;
  const by = (n) => ev.entries.find((e) => e.n === n);
  let outcome;
  if (!rule.entries.length) outcome = "The rule has no entries, so it assigns nothing.";
  else if (d.status === "first") {
    const e = by(d.firstN);
    outcome = `Today entry ${e.n} is the first that matches, so the rule would assign this case to ${e.assignee}${e.isOwner ? ", which is its current owner" : e.assigneeKnown ? ", which is not its current owner" : ""}.`;
  } else if (d.status === "depends") {
    const mb = d.maybeBefore.length ? d.maybeBefore : d.maybeAll;
    const list = mb.map((n) => `${n}`).join(", ");
    outcome = d.firstN !== null
      ? `Entry ${d.firstN} matches, but ${mb.length === 1 ? "entry" : "entries"} ${list} before it could not be checked, so ${mb.length === 1 ? "it" : "they"} may match first. If ${mb.length === 1 ? "it does" : "they do"} not, the rule would assign this case to ${by(d.firstN).assignee}.`
      : `No entry clearly matches. ${mb.length === 1 ? "Entry" : "Entries"} ${list} could not be checked and may match. ${NO_MATCH_NOTE}`;
  } else outcome = `No entry matches this case today. ${NO_MATCH_NOTE}`;
  return {
    state: "entries", title,
    header: `The active case assignment rule is '${rule.name}'. Its entries are checked in order, and the first one that matches decides.`,
    caveat: RULE_RUNS_NOTE, entries: ev.entries, outcome, notes: [], ruleName: rule.name, decision: d,
  };
}

// ---------- 2b. the escalation rule ----------

/** The `records` nodes of an EscalationRules answer (from readMetadata) as plain rules:
 *  [{name, active, entries: [{n, criteria, booleanFilter, formula, businessHoursSource, businessHours, startTime, stopWhenModified, actions: [...]}]}].
 *  An action is {minutes, assignedTo, assignedToType, assignedToTemplate, notifyTo, notifyToTemplate, notifyEmails, notifyCc}. Entries keep the file order. */
export function parseEscalationRules(recordNodes) {
  const out = [];
  for (const rec of recordNodes || []) {
    for (const r of kids(rec, "escalationRule")) {
      const entries = kids(r, "ruleEntry").map((e, i) => ({
        n: i + 1,
        criteria: kids(e, "criteriaItems").map((c) => ({ field: txt(kid(c, "field")), op: txt(kid(c, "operation")), value: txt(kid(c, "value")) })),
        booleanFilter: txt(kid(e, "booleanFilter")),
        formula: txt(kid(e, "formula")),
        businessHoursSource: txt(kid(e, "businessHoursSource")),
        businessHours: txt(kid(e, "businessHours")),
        startTime: txt(kid(e, "escalationStartTime")),
        stopWhenModified: txt(kid(e, "disableEscalationWhenModified")) === "true",
        actions: kids(e, "escalationAction").map((a) => ({
          minutes: Number.parseInt(txt(kid(a, "minutesToEscalation")), 10),
          assignedTo: txt(kid(a, "assignedTo")),
          assignedToType: txt(kid(a, "assignedToType")),
          assignedToTemplate: txt(kid(a, "assignedToTemplate")),
          notifyTo: txt(kid(a, "notifyTo")),
          notifyToTemplate: txt(kid(a, "notifyToTemplate")),
          notifyEmails: kids(a, "notifyEmail").map(txt).filter(Boolean),
          notifyCc: txt(kid(a, "notifyCcRecipients")) === "true",
          notifyOwner: txt(kid(a, "notifyCaseOwner")) === "true",
        })),
      }));
      out.push({ name: txt(kid(r, "fullName")), active: txt(kid(r, "active")) === "true", entries });
    }
  }
  return out;
}

/** The Case fields the escalation entries' criteria need. */
export const escalationFields = entryFields;

/** 90 -> "90 minutes", 240 -> "4 hours", 1440 -> "1 day", 90+60 -> "2 hours 30 minutes". */
export function minutesWords(m) {
  if (!Number.isFinite(m) || m < 0) return "an unknown time";
  if (m === 0) return "no time (at once)";
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), r = m % 60;
  const parts = [];
  if (d) parts.push(plural(d, "day", "days"));
  if (h) parts.push(plural(h, "hour", "hours"));
  if (r) parts.push(plural(r, "minute", "minutes"));
  return parts.join(" ");
}

/** The clock of one entry in words: which business hours the minutes are counted in, and from when. */
export function clockWords(e) {
  const src = lc(e.businessHoursSource);
  let hours;
  if (src === "case") hours = "counted in the business hours set on the case";
  else if (src === "static" || (!src && e.businessHours)) hours = e.businessHours ? `counted in business hours '${e.businessHours}'` : "counted in business hours (not named)";
  else hours = "counted in plain clock time (no business hours)";
  const from = lc(e.startTime) === "caselastmodified" ? "from the last change to the case" : lc(e.startTime) === "casecreation" || !e.startTime ? "from when the case was created" : `from ${e.startTime}`;
  return `${hours}, ${from}`;
}

/** One action in words: "after 4 hours reassigns to queue 'X'; notifies user 'Y'". `assignees` as in assigneeOf. */
export function actionWords(a, assignees, ownerId) {
  const parts = [];
  const asg = a.assignedTo ? assigneeOf({ assignedTo: a.assignedTo, assignedToType: a.assignedToType }, assignees, ownerId) : null;
  if (asg) parts.push(`reassigns the case to ${asg.text}${asg.isOwner ? " (the current owner)" : ""}`);
  const who = [];
  if (a.notifyTo) who.push(assigneeOf({ assignedTo: a.notifyTo, assignedToType: "User" }, assignees).text);
  if (a.notifyOwner) who.push("the case owner");
  if (a.notifyEmails.length) who.push(`email address${a.notifyEmails.length === 1 ? "" : "es"} ${a.notifyEmails.join(", ")}`);
  if (who.length) parts.push(`notifies ${who.join(" and ")}${a.notifyCc ? " (and the case contact is copied)" : ""}`);
  else if (a.notifyCc) parts.push("copies the case contact");
  if (!parts.length) parts.push("does nothing that is listed here (no new owner and no one to notify)");
  const tpl = [a.assignedToTemplate && `email template for the new owner: ${a.assignedToTemplate}`, a.notifyToTemplate && `email template for the notice: ${a.notifyToTemplate}`].filter(Boolean);
  const hit = asg && asg.known ? (lc(a.assignedToType) === "queue" ? assignees?.queues : assignees?.users)?.[lc(a.assignedTo)] : null;
  const target = hit ? { id: hit.id || "", name: hit.name || "", text: asg.text } : null;
  const short = `After ${minutesWords(a.minutes)}: ${parts.join("; ")}.`;
  return { minutes: a.minutes, short, text: `${short}${tpl.length ? ` (${tpl.join("; ")})` : ""}`, target, assignedTo: a.assignedTo, assignedToType: a.assignedToType };
}

const escalationNote =
  "An escalation rule acts on a case that is still open, once the time in an action has passed since the start time of the entry. Salesforce runs escalation actions some time after they are due, not to the minute. The entries are checked against the case as it is today, so this can differ from what matched earlier.";

/** Owner changes in the history that an action of this rule could explain: same new owner as the target of a reassign action.
 *  Never a cause: only "could explain". Returns [{at, when, text, n}] newest first. */
export function escalationTies(entries, facts, fmt = formatUtc) {
  const changes = historyOwnerChanges(facts).filter((c) => c.to && (c.to.id || c.to.name));
  const created = facts.case?.created;
  const out = [];
  for (const ch of [...changes].reverse()) {
    const hits = [];
    for (const e of entries) for (const a of e.actions) {
      if (!a.assignedTo || !a.target) continue; // a target that is not resolved cannot be compared
      const sameId = ch.to.id && a.target.id && id15(ch.to.id) === id15(a.target.id);
      const sameName = !ch.to.id && ch.to.name && lc(ch.to.name) === lc(a.target.name || "");
      if (!sameId && !sameName) continue;
      if (kindWord(ch.to.kind || ownerKindOf(ch.to.id)) !== kindWord(lc(a.assignedToType) === "queue" ? "queue" : "user")) continue;
      // The clock starts at or after the creation, and business hours only make it slower: a change earlier than that cannot be this action.
      if (created && Number.isFinite(a.minutes) && (new Date(ch.at) - new Date(created)) / 60000 < a.minutes - 1) continue;
      hits.push({ e, a });
    }
    if (!hits.length) continue;
    const bits = hits.map(({ e, a }) => {
      let fit = "";
      if (e.clock === "plain" && e.startFrom === "created" && created && Number.isFinite(a.minutes)) {
        const lag = (new Date(ch.at) - new Date(created)) / 60000 - a.minutes;
        if (lag >= -1 && lag <= 90) fit = ` The timing is close to when the action was due: it was ${minutesWords(Math.round((new Date(ch.at) - new Date(created)) / 60000))} after the case was created.`;
      }
      return `entry ${e.n} has an action after ${minutesWords(a.minutes)} that reassigns the case to ${a.target.text}${e.state === "no" ? " (but that entry does not match the case today)" : ""}.${fit}`;
    });
    out.push({
      at: ch.at, when: fmt(ch.at), n: hits[0].e.n,
      text: `${ch.by || "Someone"} changed the owner to ${personWords(ch.to)}. An escalation could explain this: ${bits.join(" Also ")} The history does not say whether it was an escalation.`,
    });
  }
  return out;
}

export function escalationView(facts, fmt = formatUtc) {
  const x = facts.escalation;
  const title = "Escalation rule";
  const empty = { entries: [], outcome: "", ties: [], statusLine: "", caveat: "", notes: [] };
  if (!x) return { state: "unread", title, header: "The escalation rules were not read.", ...empty };
  if (x.read === false || (x.entriesRead === false)) {
    return { state: "failed", title, header: `The escalation rules could not be read${x.error ? ` (${x.error})` : ""}. Look in Setup > Escalation Rules.`, ...empty };
  }
  const rule = (x.parsed || []).find((r) => r.active);
  if (!rule) return { state: "noActive", title, header: "No escalation rule is active in this org now, so none will move this case. A rule that was active earlier is not shown here.", ...empty };
  const cs = x.caseState || {};
  const statusLine = cs.read === false || cs.isEscalated === undefined
    ? "Whether the case is marked as escalated could not be read."
    : cs.isEscalated
      ? "The case is marked as escalated. An escalation rule, a flow or a person can set that mark, so it does not say which."
      : "The case is not marked as escalated.";
  const ownerId = facts.case?.ownerId;
  const entries = rule.entries.map((e) => {
    const m = matchEntry(e, x.values, x.describe);
    const actions = e.actions.map((a) => actionWords(a, x.assignees, ownerId));
    return {
      n: e.n, formula: e.formula || "", ...m, actions, clock: lc(e.businessHoursSource) === "case" || lc(e.businessHoursSource) === "static" || (!e.businessHoursSource && e.businessHours) ? "hours" : "plain",
      startFrom: lc(e.startTime) === "caselastmodified" ? "modified" : "created", clockText: clockWords(e), stopWhenModified: e.stopWhenModified,
    };
  });
  const d = decideFirst(entries);
  const by = (n) => entries.find((e) => e.n === n);
  const first = d.firstN !== null ? by(d.firstN) : null;
  const closed = cs.isClosed === true;
  const sum = (e) => e.actions.map((a, i) => (i ? `then ${a.short.charAt(0).toLowerCase()}${a.short.slice(1)}` : a.short).replace(/\.$/, "")).join("; ");
  const timing = first && !closed ? timingWords(first, cs, fmt) : { text: "", kind: "" };
  let outcome;
  if (!entries.length) outcome = "The rule has no entries, so it escalates nothing.";
  else if (closed) outcome = `The case is closed, so no further escalation is expected.${first ? ` (Entry ${first.n} would match: ${sum(first)}.)` : ""}`;
  else if (d.status === "first") outcome = `Today entry ${first.n} is the first that matches. ${sum(first)}. ${timing.text}`;
  else if (d.status === "depends") {
    const mb = d.maybeBefore.length ? d.maybeBefore : d.maybeAll;
    const list = mb.join(", ");
    outcome = first
      ? `Entry ${first.n} matches, but ${mb.length === 1 ? "entry" : "entries"} ${list} before it could not be checked, so ${mb.length === 1 ? "it" : "they"} may match first. If ${mb.length === 1 ? "it does" : "they do"} not, ${sum(first)}. ${timing.text}`
      : `No entry clearly matches. ${mb.length === 1 ? "Entry" : "Entries"} ${list} could not be checked and may match.`;
  } else outcome = "No entry matches this case today, so the rule would not escalate it.";
  if (cs.isEscalated && first && !closed && d.status !== "none" && timing.kind === "stopped") outcome += " The case is marked as escalated; that may have happened before the change, or come from a flow or a person. The data does not show which.";
  else if (cs.isEscalated && first && !closed && d.status !== "none" && timing.kind !== "ahead") outcome += " Because the case is already marked as escalated, this may be what happened, but the data does not show that it was.";
  const ties = escalationTies(entries, facts, fmt);
  return {
    state: "entries", title,
    header: `The active escalation rule is '${rule.name}'. Its entries are checked in order, and the first one that matches decides.`,
    statusLine, entries, outcome: outcome.replace(/\s+/g, " ").trim(), ties, caveat: escalationNote, ruleName: rule.name, decision: d, notes: [],
  };
}

/** When the first action of an entry is due, when that can be told. Hedged: it assumes the case is open and unchanged. */
function timingWords(e, cs, fmt) {
  const a = e.actions[0];
  if (!a || !Number.isFinite(a.minutes)) return { text: "", kind: "" };
  const createdMs = new Date(cs.created).getTime(), modMs = new Date(cs.lastModified).getTime();
  if (e.stopWhenModified && e.startFrom === "created" && Number.isFinite(createdMs) && Number.isFinite(modMs) && modMs - createdMs > 60000) {
    return { kind: "stopped", text: `The case was changed after it was created (created ${fmt(cs.created)}, last changed ${fmt(cs.lastModified)}), and this entry's escalation stops when the case is changed, so it may already be switched off for this case. No due time is given, because it may not happen. The data does not show which changes count.` };
  }
  if (e.clock === "hours") return { kind: "hours", text: "The time counts only business hours, so the exact moment is not worked out here." };
  const startIso = e.startFrom === "modified" ? cs.lastModified : cs.created;
  if (!startIso || Number.isNaN(new Date(startIso).getTime())) return { text: "", kind: "" };
  const due = new Date(new Date(startIso).getTime() + a.minutes * 60000);
  const dueText = fmt(due.toISOString());
  const startWord = e.startFrom === "modified" ? "the last change to the case" : "the creation of the case";
  const ahead = due.getTime() > Date.now();
  if (cs.isEscalated && ahead) return { kind: "ahead", text: `The first action is due about ${dueText} (${minutesWords(a.minutes)} after ${startWord}), which is still ahead, so the escalated mark may have come from somewhere else.` };
  if (cs.isEscalated) return { kind: "passed", text: `The first action fell due about ${dueText} (${minutesWords(a.minutes)} after ${startWord}), if nothing changed the case in between.` };
  if (ahead) return { kind: "ahead", text: `If the case stays open and unchanged, the first action would run at about ${dueText} (${minutesWords(a.minutes)} after ${startWord}), or a little later.` };
  return { kind: "passed", text: `The first action fell due about ${dueText} (${minutesWords(a.minutes)} after ${startWord}) but the case is not marked as escalated, so it may not have run (for example the case was changed meanwhile, or the entry did not match then).` };
}

// ---------- 3. flows that set the owner ----------

/** When a flow runs, in words, for a case: "before a case is saved, when it is created". */
export function flowTriggerWords(item) {
  if (item.isProcess) return `Process Builder process${item.processTrigger ? ` (${item.processTrigger})` : ""}`;
  const when = { RecordBeforeSave: "before a case is saved", RecordAfterSave: "after a case is saved", RecordBeforeDelete: "before a case is deleted" }[item.triggerType];
  const what = { Create: "when it is created", Update: "when it is updated", CreateAndUpdate: "when it is created or updated", Delete: "when it is deleted" }[item.recordTriggerType];
  if (when) return `Runs ${when}${what ? `, ${what}` : ""}`;
  return item.processType ? `${item.processType} flow` : "Flow";
}

export function flowsView(facts, fmt = formatUtc) {
  const f = facts.flows;
  const title = "Flows that set the owner";
  if (!f) return { state: "unread", title, header: "The flows were not read.", items: [], notes: [] };
  if (f.read === false) return { state: "failed", title, header: `The flows could not be read${f.error ? ` (${f.error})` : ""}. Use “Where is it used in flows?” on Case, Owner ID.`, items: [], notes: [] };
  const hist = historyOwnerChanges(facts);
  const created = facts.case?.created;
  const items = (f.items || []).map((it) => {
    const steps = [...(it.sets || []).map((s) => ({ text: s.text, may: false })), ...(it.possible || []).map((s) => ({ text: s.text, may: true }))];
    const createTime = /Create/.test(it.recordTriggerType || "") || it.isProcess;
    const autoAtCreate = createTime && created && hist.some((h) => isAutomationUser(h.by) && Math.abs(new Date(h.at) - new Date(created)) <= 3000);
    return {
      name: it.label || it.apiName, api: it.apiName, trigger: flowTriggerWords(it), steps, active: true,
      verdict: autoAtCreate
        ? "May have set the owner. The history shows an owner change by Automated Process when the case was created, which fits this flow, but it does not say which automation did it."
        : "May have set the owner. It has a step that sets Owner ID; nothing here shows it ran for this case.",
    };
  });
  const notes = [];
  if ((f.unreadable || []).length) notes.push(`${plural(f.unreadable.length, "flow", "flows")} could not be looked inside: ${f.unreadable.slice(0, 5).map((u) => u.label).join(", ")}${f.unreadable.length > 5 ? ", ..." : ""}.`);
  if (f.otherActive) notes.push(`${plural(f.otherActive, "other active flow", "other active flows")} (triggered by other objects, or screen, scheduled and autolaunched flows) ${f.otherActive === 1 ? "was" : "were"} not looked inside. A flow like that can set the owner when something calls it. Use “Where is it used in flows?” on Case, Owner ID to search them.`);
  if (f.capped) notes.push("Only the first flows were looked inside (the list was long).");
  const header = items.length
    ? `${plural(items.length, "active flow sets", "active flows set")} the owner of a case. Each may have set the owner of this case; they are listed because of what they contain, not because we know they ran for it.`
    : `No active flow that runs when a case is saved was found to set the owner (${plural(f.scanned || 0, "flow", "flows")} looked inside).`;
  return { state: items.length ? "found" : "none", title, header, items, notes };
}

function historyOwnerChanges(facts) {
  try { return pairHistory(facts.history?.rows || [], facts.history?.names || {}).filter((x) => x.kind !== "created"); } catch { return []; }
}

// ---------- 4. Omni-Channel ----------

export function omniView(facts, fmt = formatUtc) {
  const o = facts.omni;
  const title = "Omni-Channel";
  if (!o) return { state: "unread", title, header: "Omni-Channel was not checked.", pending: [], work: [], notes: [] };
  if (o.available === false) return { state: "off", title, header: "Omni-Channel does not seem to be turned on in this org (its objects are not there), so it did not route this case.", pending: [], work: [], notes: [] };
  if (o.read === false) return { state: "failed", title, header: `Omni-Channel could not be read${o.error ? ` (${o.error})` : ""}.`, pending: [], work: [], notes: [] };
  const queueText = (q) => (q ? `queue '${q.name || q.id}'` : "an unknown queue");
  const pending = (o.pending || []).map((p) => {
    const parts = [`Waiting to be routed${p.queue ? ` from ${queueText(p.queue)}` : ""}`];
    if (p.queue?.config) parts.push(`routing configuration '${p.queue.config.name}'${p.queue.config.model ? ` (${p.queue.config.model})` : ""}`);
    else if (p.queue && p.queue.configRead) parts.push("the queue has no routing configuration");
    if (p.routingType) parts.push(`${p.routingType === "SkillsBased" ? "skills-based" : p.routingType === "QueueBased" ? "queue-based" : p.routingType} routing`);
    if (p.channel) parts.push(`channel ${p.channel}`);
    parts.push(p.isReady === false ? "not ready for routing yet" : "ready for routing");
    if (p.isPushed) parts.push("already pushed to an agent");
    if (p.priority !== null && p.priority !== undefined) parts.push(`priority ${p.priority}`);
    const skills = (p.skills || []).length ? `Skills required: ${p.skills.map((s) => `${s.name}${s.additional ? " (additional)" : ""}`).join(", ")}.` : "";
    return { text: `${parts.join("; ")}.`, skills };
  });
  const work = (o.work || []).map((w) => {
    const bits = [`${w.status || "Unknown status"}`];
    if (w.userName) bits.push(`agent ${w.userName}`);
    if (w.queue) bits.push(`from ${queueText(w.queue)}`);
    const times = [];
    if (w.requested) times.push(`requested ${fmt(w.requested)}`);
    if (w.assigned) times.push(`assigned ${fmt(w.assigned)}`);
    if (w.accepted) times.push(`accepted ${fmt(w.accepted)}${w.userName ? ` by ${w.userName}` : ""}`);
    if (w.declined) times.push(`declined ${fmt(w.declined)}`);
    if (w.closed) times.push(`closed ${fmt(w.closed)}`);
    if (w.canceled) times.push(`canceled ${fmt(w.canceled)}`);
    const skills = (w.skills || []).length ? ` Skills required: ${w.skills.map((s) => `${s.name}${s.additional ? " (additional)" : ""}`).join(", ")}.` : "";
    return { text: `${bits.join(", ")}${times.length ? `: ${times.join(", ")}` : ""}${w.declineReason ? ` (reason: ${w.declineReason})` : ""}.${skills}`, at: w.requested || w.assigned || "" };
  });
  const notes = [...(o.notes || [])];
  if (!pending.length && !work.length) return { state: "none", title, header: "Omni-Channel is on in this org, but it has no routing records for this case (it was not routed through Omni-Channel, or the records were cleaned up).", pending, work, notes };
  return {
    state: "found", title,
    header: `Omni-Channel has ${plural(pending.length, "pending routing request", "pending routing requests")} and ${plural(work.length, "piece of agent work", "pieces of agent work")} for this case.`,
    pending, work, notes,
  };
}

// ---------- everything together ----------

/** What the page shows. `opts.formatTime` formats an ISO date-time (default UTC). */
export function explain(facts, opts = {}) {
  const fmt = opts.formatTime || formatUtc;
  const c = facts.case || {};
  const caseLine = `Case ${c.number || c.id || ""}${c.subject ? `: ${c.subject}` : ""}`;
  const ownerLine = c.ownerName ? `Current owner: ${c.ownerName}${c.ownerKind === "queue" ? " (a queue)" : " (a user)"}` : "Current owner: not shown";
  const history = historyView(facts, fmt);
  const rule = ruleView(facts);
  const escalation = escalationView(facts, fmt);
  const flows = flowsView(facts, fmt);
  const omni = omniView(facts, fmt);
  const lines = [];
  if (history.state === "found") lines.push(`The owner was last changed on ${history.items[0].when}: ${history.items[0].text.replace(/ Salesforce logs.*$| Automated Process is.*$/, "")}`);
  else lines.push(history.lead.split(/(?<=\.)\s/)[0]); // no change, not tracked, or not read: the first sentence
  if (rule.state === "entries") lines.push(rule.outcome);
  if (escalation.ties.length) lines.push(`An escalation rule could explain the owner change on ${escalation.ties[0].when}.`);
  const headline = lines.join(" ");
  return {
    schema: SCHEMA, caseLine, ownerLine, headline, history, rule, escalation, flows, omni,
    notes: [...(facts.notes || [])], warnings: [...(facts.warnings || [])],
  };
}

/** The text for a ticket. */
export function toPlainText(view) {
  const out = [];
  out.push(`Why does this case have this owner?`);
  out.push(view.caseLine);
  out.push(view.ownerLine);
  out.push("");
  out.push("1. Owner history");
  out.push(view.history.lead);
  for (const i of view.history.items) out.push(`- ${i.when}: ${i.text}`);
  if (view.history.note) out.push(view.history.note);
  out.push("");
  out.push("2. Case assignment rule");
  out.push(view.rule.header);
  for (const e of view.rule.entries) {
    out.push(`- Entry ${e.n}: ${e.stateText}${e.skipped ? " (after the first match, so Salesforce does not get to it)" : ""}. When: ${e.words}${e.detail && e.state === "no" ? ` (${e.detail})` : ""}. Assigns to: ${e.assignee}.${e.formula ? ` Formula: ${e.formula.replace(/\s+/g, " ")}` : ""}`);
  }
  if (view.rule.outcome) out.push(view.rule.outcome);
  if (view.rule.caveat) out.push(view.rule.caveat);
  out.push("");
  out.push("3. Escalation rule");
  out.push(view.escalation.header);
  if (view.escalation.statusLine) out.push(view.escalation.statusLine);
  for (const e of view.escalation.entries) {
    out.push(`- Entry ${e.n}: ${e.stateText}${e.skipped ? " (after the first match, so Salesforce does not get to it)" : ""}. When: ${e.words}${e.detail && e.state === "no" ? ` (${e.detail})` : ""}.${e.formula ? ` Formula: ${e.formula.replace(/\s+/g, " ")}.` : ""} Timing: ${e.clockText}.${e.stopWhenModified ? " Escalation stops when the case is changed." : ""}`);
    for (const a of e.actions) out.push(`    ${a.text}`);
  }
  if (view.escalation.outcome) out.push(view.escalation.outcome);
  if (view.escalation.ties.length) out.push("Owner changes an escalation could explain:");
  for (const t of view.escalation.ties) out.push(`- ${t.when}: ${t.text}`);
  if (view.escalation.caveat) out.push(view.escalation.caveat);
  out.push("");
  out.push("4. Flows that set the owner");
  out.push(view.flows.header);
  for (const f of view.flows.items) out.push(`- ${f.name}${f.api && f.api !== f.name ? ` (${f.api})` : ""}: ${f.trigger}. ${f.steps.map((s) => `${s.text}${s.may ? " (possible)" : ""}`).join("; ")}. ${f.verdict}`);
  for (const n of view.flows.notes) out.push(n);
  out.push("");
  out.push("5. Omni-Channel");
  out.push(view.omni.header);
  for (const p of view.omni.pending) out.push(`- ${p.text}${p.skills ? ` ${p.skills}` : ""}`);
  for (const w of view.omni.work) out.push(`- ${w.text}`);
  for (const n of view.omni.notes) out.push(n);
  if (view.notes.length) { out.push(""); out.push("Notes"); for (const n of view.notes) out.push(`- ${n}`); }
  return out.join("\n");
}

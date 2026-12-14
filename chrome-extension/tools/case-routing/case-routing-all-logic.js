// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "See all case routing rules": pure logic (no browser, no network) for the page that lists every case assignment rule entry,
// every flow that sets the case owner and every Omni-Channel routing configuration in one place. The reader
// (case-routing-all-read.js) hands in facts (schema "sf-case-routing-all/1", see samples/case_routing_all_demo.json);
// `allView` turns them into what the page shows, `filterAll` applies the search box and `csvRows` makes the Excel file.
// There is no case here, so nothing says what matched: the page only lists what is set up.

import { criteriaWords } from "../../shared/criteria.js";
import { caseField, flowTriggerWords, NO_MATCH_NOTE } from "./case-routing-logic.js";

export const ALL_SCHEMA = "sf-case-routing-all/1";

const lc = (x) => String(x ?? "").toLowerCase();
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** The connection words of this page's address (host, demo, dev) as a query string, so a link to the other page keeps the same org. */
export function carryQuery(params) {
  const out = [];
  const host = params.get("host");
  if (host) out.push(`host=${encodeURIComponent(host)}`);
  if (params.has("demo")) out.push("demo=1");
  if (params.has("dev")) out.push("dev=1");
  return out.join("&");
}

export const RULE_ORDER_NOTE = `Entries are checked in order and the first one that matches decides. ${NO_MATCH_NOTE}`;

const MODEL_WORDS = { MostAvailable: "Most available", LeastActive: "Least active", ExternalRouting: "External routing" };
/** A routing model in plain words; a value this page does not know is shown as given. */
export const modelWords = (m) => (!m ? "not set" : MODEL_WORDS[m] || String(m));

const num = (n) => (n === null || n === undefined || n === "" ? null : Number(n));
export function capacityWords(weight, percentage) {
  const w = num(weight);
  const p = num(percentage);
  const bits = [];
  if (w !== null && !Number.isNaN(w)) bits.push(`${w} capacity units per item`);
  if (p !== null && !Number.isNaN(p)) bits.push(`${p}% of an agent's capacity per item`);
  return bits.length ? bits.join("; ") : "not set";
}
export const timeoutWords = (t) => (num(t) === null ? "not set" : `${num(t)} ${num(t) === 1 ? "second" : "seconds"}`);

const searchable = (...parts) => lc(parts.filter((x) => x !== null && x !== undefined && x !== "").join(" \n "));

// ---------- 1. case assignment rules ----------

function assigneeWords(e, assignees) {
  const type = lc(e.assignedToType);
  if (!e.assignedTo) return { text: "no one is named (the owner is left as it is)", kind: e.assignedToType || "", found: null };
  const table = type === "queue" ? assignees?.queues : assignees?.users;
  const hit = table?.[lc(e.assignedTo)];
  const kind = type === "queue" ? "Queue" : type === "user" || !type ? "User" : e.assignedToType;
  if (!hit) return { text: `${e.assignedTo} (not found)`, kind, found: false };
  return { text: `${hit.name || e.assignedTo}${hit.active === false ? " (inactive user)" : ""}`, kind, found: true };
}

function entryWords(e, describe) {
  if (e.formula) return { words: "A formula decides (shown below).", formula: e.formula };
  if (!(e.criteria || []).length) return { words: "No criteria are listed, so every case fits this entry.", formula: "" };
  const norm = { criteria: e.criteria.map((c) => ({ ...c, field: caseField(c.field) })), booleanFilter: e.booleanFilter };
  return { words: criteriaWords(norm, describe, { numbered: true }), formula: "" };
}

export function rulesView(facts) {
  const r = facts.rules;
  const title = "Case assignment rules";
  const base = { title, rules: [], total: 0, note: "" };
  if (!r) return { ...base, state: "unread", header: "The case assignment rules were not read." };
  if (r.listRead === false && r.entriesRead !== true) {
    return { ...base, state: "failed", header: `The case assignment rules could not be read${r.entriesError || r.listError ? ` (${r.entriesError || r.listError})` : ""}. Look in Setup > Case Assignment Rules.` };
  }
  const activeNames = new Set((r.rules || []).filter((x) => x.active).map((x) => lc(x.name)));
  const source = r.entriesRead === true
    ? (r.parsed || []).map((x) => ({ name: x.name, active: !!x.active || activeNames.has(lc(x.name)), entries: x.entries || [], entriesKnown: true }))
    : (r.rules || []).map((x) => ({ name: x.name, active: !!x.active, entries: [], entriesKnown: false }));
  const rules = source.map((x) => {
    const entries = x.entries.map((e) => {
      const w = entryWords(e, r.describe);
      const a = assigneeWords(e, r.assignees);
      return {
        n: e.n, words: w.words, formula: w.formula, assignee: a.text, kind: a.kind, found: a.found, template: e.template || "",
        status: x.active ? "active" : "inactive",
        hay: searchable(x.name, x.active ? "Active" : "Inactive", `entry ${e.n}`, w.words, w.formula, a.text, a.kind, e.template),
      };
    });
    const emptyText = !x.entriesKnown
      ? `The entries could not be read${r.entriesError ? ` (${r.entriesError})` : ""}. Open the rule in Setup > Case Assignment Rules.`
      : entries.length ? "" : "This rule has no entries, so it assigns nothing.";
    return { name: x.name, active: x.active, statusText: x.active ? "Active" : "Inactive", entries, emptyText, status: x.active ? "active" : "inactive", hay: searchable(x.name, x.active ? "Active" : "Inactive") };
  });
  // The active rule first, then the others by name; entries keep the order Salesforce checks them in.
  rules.sort((a, b) => (a.active === b.active ? a.name.localeCompare(b.name) : a.active ? -1 : 1));
  const total = rules.reduce((n, x) => n + x.entries.length, 0);
  const active = rules.filter((x) => x.active).length;
  if (!rules.length) return { ...base, state: "none", header: "This org has no case assignment rules." };
  const header = `${plural(rules.length, "case assignment rule", "case assignment rules")} (${active} active, ${rules.length - active} inactive), ${plural(total, "entry", "entries")} in all.`;
  return { title, state: "found", header, note: RULE_ORDER_NOTE, rules, total };
}

// ---------- 2. flows that set the case owner ----------

function stepParts(text) {
  const i = String(text).indexOf(": ");
  return i < 0 ? { step: String(text), what: "" } : { step: text.slice(0, i), what: text.slice(i + 2) };
}

/** What a step sets the owner to, in plain words, from the reader's entries [{text, ids}] and the names of the Ids. */
export function ownerWords(entries, names) {
  const idWords = (id) => {
    const n = names?.[String(id).slice(0, 15)];
    if (n?.failed) return `${id} (the name could not be read)`;
    return n?.name ? `${n.kind || "Queue"}: ${n.name}` : `${id} (not found)`;
  };
  const parts = (entries || []).map((e) => {
    const ids = (e.ids || []).map(idWords);
    if (!e.text) return ids.join("; ");
    return ids.length ? `${e.text} (${ids.join("; ")})` : e.text;
  }).filter(Boolean);
  return [...new Set(parts)].join("; ");
}

export function flowsAllView(facts) {
  const f = facts.flows;
  const title = "Flows that set the case owner";
  const base = { title, items: [], leftOut: [], coverage: "", notes: [], total: 0 };
  if (!f) return { ...base, state: "unread", header: "The flows were not read." };
  if (f.read === false) return { ...base, state: "failed", header: `The flows could not be read${f.error ? ` (${f.error})` : ""}. Use “Where is it used?” on Case, Owner ID.` };
  const items = (f.items || []).map((it) => {
    const steps = [...(it.sets || []).map((s) => ({ ...stepParts(s.text), may: false, owner: s.owner ? ownerWords(s.owner, f.ownerNames) : "" })), ...(it.possible || []).map((s) => ({ ...stepParts(s.text), may: true }))];
    const trigger = flowTriggerWords(it);
    const name = it.label || it.apiName;
    return { name, api: it.apiName, trigger, steps, status: "active", hay: searchable(name, it.apiName, "Active", trigger, ...steps.flatMap((s) => [s.step, s.what, s.owner])) };
  });
  const unreadable = (f.unreadable || []).map((u) => ({ label: u.label || u.apiName, api: u.apiName, isProcess: !!u.isProcess, why: "it could not be opened (for example a flow from an installed package)" }));
  const notOpened = (f.notOpened || []).map((u) => ({ label: u.label || u.apiName, api: u.apiName, isProcess: !!u.isProcess, why: `the page opens at most ${f.limit ?? "a fixed number of"} flows and this one was over that limit` }));
  const leftOut = [...unreadable, ...notOpened];
  const eligible = Math.max(0, (f.eligible ?? ((f.scanned || 0) + unreadable.length + notOpened.length + (f.otherObject || 0))) - (f.otherObject || 0));
  const looked = f.scanned || 0;
  const bits = [`Looked inside ${looked} of ${plural(eligible, "active Case flow", "active Case flows")}`];
  if (unreadable.length) bits.push(`${unreadable.length} could not be looked inside`);
  if (notOpened.length) bits.push(`${notOpened.length} not opened because of the limit of ${f.limit ?? "a fixed number"} flows`);
  const unopenedProcess = leftOut.some((l) => l.isProcess);
  const coverage = `${bits.join("; ")}.${leftOut.length ? " The flows left out are listed below; any of them may also set the owner." : ""}${unopenedProcess ? " The total may include Process Builder processes on other objects that were not opened (a process's object is only known once it is opened)." : ""}`;
  const notes = [];
  if (f.otherActive) notes.push(`${plural(f.otherActive, "other active flow", "other active flows")} (triggered by other objects, or screen, scheduled and autolaunched flows) ${f.otherActive === 1 ? "was" : "were"} not looked inside. A flow like that can set the owner when something calls it. Use “Where is it used?” on Case, Owner ID to search them.`);
  const header = items.length
    ? `${plural(items.length, "active flow has", "active flows have")} a step that sets the case owner.`
    : "No active flow that runs when a case is saved was found to have a step that sets the case owner.";
  return { title, state: items.length ? "found" : "none", header, items, leftOut, coverage, notes, total: items.length };
}

// ---------- 3. Omni-Channel routing ----------

export function omniAllView(facts) {
  const o = facts.omni;
  const title = "Omni-Channel routing";
  const base = { title, configs: [], noConfig: [], totalConfigs: 0, totalNoConfig: 0, notes: [] };
  if (!o) return { ...base, state: "unread", header: "Omni-Channel was not checked." };
  if (o.available === false) return { ...base, state: "off", header: "Omni-Channel is not on in this org (its routing configurations are not there)." };
  if (o.read === false) return { ...base, state: "failed", header: `Omni-Channel could not be read${o.error ? ` (${o.error})` : ""}.` };
  const notes = [];
  const queues = o.queuesRead === false ? [] : o.queues || [];
  if (o.queuesRead === false) notes.push(`The queues could not be read${o.queuesError ? ` (${o.queuesError})` : ""}, so the queues of each configuration are not shown.`);
  if (o.caseQueuesRead === false) notes.push(`Which queues take Cases could not be read${o.caseQueuesError ? ` (${o.caseQueuesError})` : ""}, so the lists do not say it.`);
  // A label used by more than one queue is shown with the API name, so the queues can be told apart.
  const labelCount = new Map();
  for (const q of queues) { const k = lc(q.name || q.apiName); labelCount.set(k, (labelCount.get(k) || 0) + 1); }
  const shownName = (q) => { const n = q.name || q.apiName; return q.apiName && labelCount.get(lc(n)) > 1 ? `${n} (${q.apiName})` : n; };
  const takes = (q) => (q.takesCases === true ? "takes Cases" : q.takesCases === false ? "does not take Cases" : "Cases: not known");
  const configs = (o.configs || []).map((c) => {
    const qs = queues.filter((q) => q.configId && String(q.configId).slice(0, 15) === String(c.id).slice(0, 15)).map((q) => ({ name: q.name || q.apiName, shownName: shownName(q), api: q.apiName || "", takesCases: q.takesCases, takesText: takes(q), hay: searchable(q.name || q.apiName, q.apiName, takes(q)) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const overflow = c.overflow ? `${c.overflow.name || c.overflowId}${c.overflow.kind ? ` (${c.overflow.kind})` : ""}` : c.overflowId ? `${c.overflowId} (not found)` : "none";
    const x = { label: c.label || c.apiName, api: c.apiName, modelText: modelWords(c.model), priority: c.priority ?? "not set", capacityText: capacityWords(c.weight, c.percentage), timeoutText: timeoutWords(c.pushTimeout), overflow, queues: qs };
    x.ownHay = searchable(x.label, x.api, x.modelText, c.model, `priority ${x.priority}`, x.capacityText, x.timeoutText, overflow);
    x.hay = searchable(x.label, x.api, x.modelText, c.model, `priority ${x.priority}`, x.capacityText, x.timeoutText, overflow, ...qs.map((q) => `${q.name} ${q.api} ${q.takesText}`));
    return x;
  }).sort((a, b) => a.label.localeCompare(b.label));
  const noConfig = o.caseQueuesRead === false || o.queuesRead === false ? [] : queues.filter((q) => !q.configId && q.takesCases === true)
    .map((q) => ({ name: q.name || q.apiName, shownName: shownName(q), api: q.apiName, hay: searchable(q.name, q.apiName, "takes Cases", "no routing configuration") })).sort((a, b) => a.name.localeCompare(b.name));
  const header = configs.length
    ? `${plural(configs.length, "routing configuration", "routing configurations")}. ${noConfig.length ? `${plural(noConfig.length, "queue that takes Cases has", "queues that take Cases have")} no routing configuration.` : "Every queue that takes Cases has a routing configuration."}`
    : `Omni-Channel is on, but this org has no routing configurations.${noConfig.length ? ` ${plural(noConfig.length, "queue that takes Cases has", "queues that take Cases have")} none.` : ""}`;
  return { title, state: configs.length || noConfig.length ? "found" : "none", header, configs, noConfig, totalConfigs: configs.length, totalNoConfig: noConfig.length, notes };
}

// ---------- everything together ----------

/** What the page shows, from the facts. */
export function allView(facts) {
  return { rules: rulesView(facts), flows: flowsAllView(facts), omni: omniAllView(facts), warnings: facts.warnings || [] };
}

// ---------- search ----------

const terms = (q) => lc(q).split(/\s+/).filter(Boolean);
const STATUS_WORDS = new Set(["active", "inactive"]);
const hasWord = (hay, w) => new RegExp(`(?<![\\p{L}\\p{N}_])${w}(?![\\p{L}\\p{N}_])`, "u").test(hay);
/** Every word must fit. For an item with a status (a rule, one of its entries, a flow) the words "active" and "inactive" fit when the status
 *  equals the word OR the item's text contains the word as a WHOLE word (not next to a letter, digit or underscore). So "active" does not
 *  find an inactive rule just because its text says "Inactive", but "inactive" finds an entry that assigns to "Name (inactive user)", or a
 *  rule or flow named "Inactive ...". The other side of that: an inactive rule whose criteria text has the whole word "Active" (a value
 *  "Active") is shown by "active"; that is accepted. An item with no status (a routing configuration, its queue line, or a queue) uses the
 *  normal substring match, so a queue is never hidden by its own name ("active support" finds "Active Support Queue"). Any other word is
 *  a substring of the item's text. */
const fits = (item, ts) => ts.every((t) => (STATUS_WORDS.has(t) && item.status ? item.status === t || hasWord(item.hay, t) : item.hay.includes(t)));

/** The view with only what fits the search words (every word must appear somewhere in the item, any case). Counts say "showing X of Y".
 *  An empty search returns everything. */
export function filterAll(view, query) {
  const ts = terms(query);
  const r = view.rules;
  const rules = ts.length
    ? r.rules.filter((x) => x.entries.length ? x.entries.some((e) => fits(e, ts)) : fits(x, ts)).map((x) => ({ ...x, entries: x.entries.filter((e) => fits(e, ts)) }))
    : r.rules;
  const f = view.flows;
  const items = ts.length ? f.items.filter((i) => fits(i, ts)) : f.items;
  const o = view.omni;
  // A configuration that fits on its own text keeps all its queues. Otherwise only the queue lines that fit (with the configuration's text) stay.
  const configs = !ts.length ? o.configs : o.configs.flatMap((c) => {
    const total = c.queues.length;
    if (fits({ hay: c.ownHay ?? c.hay }, ts)) return [{ ...c, queuesShown: total, queuesTotal: total }];
    const own = c.ownHay ?? "";
    const queues = c.queues.filter((q) => fits({ hay: `${own} ${q.hay ?? ""}` }, ts));
    return queues.length ? [{ ...c, queues, queuesShown: queues.length, queuesTotal: total }] : [];
  });
  const noConfig = ts.length ? o.noConfig.filter((q) => fits(q, ts)) : o.noConfig;
  const noConfigText = ts.length ? `${noConfig.length} of ${o.totalNoConfig}` : String(o.totalNoConfig);
  const shownEntries = rules.reduce((n, x) => n + x.entries.length, 0);
  return {
    query: String(query || ""),
    rules: { ...r, rules, shown: shownEntries, countText: r.state === "found" ? `Showing ${shownEntries} of ${plural(r.total, "entry", "entries")}` : "" },
    flows: { ...f, items, shown: items.length, countText: f.state === "found" || f.state === "none" ? `Showing ${items.length} of ${plural(f.total, "flow", "flows")}` : "" },
    omni: { ...o, query: String(query || ""), configs, noConfig, noConfigText, shown: configs.length + noConfig.length, countText: o.state === "found" ? `Showing ${configs.length} of ${plural(o.totalConfigs, "routing configuration", "routing configurations")} and ${noConfig.length} of ${plural(o.totalNoConfig, "queue without one", "queues without one")}` : "" },
  };
}

// ---------- Excel (CSV) ----------

export const CSV_HEADER = [
  "Section", "Rule, flow or configuration", "Status", "Entry", "When it applies or runs", "Assigns to", "Assignee type", "Email template",
  "Flow step", "What the step does", "Sets owner to", "Routing model", "Priority", "Capacity", "Push timeout", "Overflow assignee", "Queue", "Queue API name", "Queue takes Cases", "Note",
];
export const SECTION_RULES = "Case assignment rule entry";
export const SECTION_FLOWS = "Flow that sets the case owner";
export const SECTION_OMNI = "Omni-Channel routing";

/** Rows for the Excel file from a (filtered) view: a header row, then one row per rule entry, flow step, and routing configuration and queue.
 *  A section that could not be read, a rule with no entries and the flows left out each get a row with a Note, so nothing is missing silently. */
export function csvRows(shown) {
  const rows = [CSV_HEADER];
  const row = (o) => CSV_HEADER.map((h) => o[h] ?? "");
  const r = shown.rules;
  if (r.state !== "found" && r.state !== "none") rows.push(row({ Section: SECTION_RULES, Note: r.header }));
  for (const x of r.rules || []) {
    if (!x.entries.length) rows.push(row({ Section: SECTION_RULES, "Rule, flow or configuration": x.name, Status: x.statusText, Note: x.emptyText }));
    for (const e of x.entries) {
      rows.push(row({
        Section: SECTION_RULES, "Rule, flow or configuration": x.name, Status: x.statusText, Entry: e.n,
        "When it applies or runs": e.formula ? `Formula: ${e.formula}` : e.words, "Assigns to": e.assignee, "Assignee type": e.kind, "Email template": e.template,
        Note: e.found === false ? "Assignee not found in this org" : "",
      }));
    }
  }
  const f = shown.flows;
  if (f.state !== "found" && f.state !== "none") rows.push(row({ Section: SECTION_FLOWS, Note: f.header }));
  for (const i of f.items || []) {
    for (const s of i.steps) {
      rows.push(row({ Section: SECTION_FLOWS, "Rule, flow or configuration": i.name, Status: "Active", "When it applies or runs": i.trigger, "Flow step": s.step, "What the step does": s.what, "Sets owner to": s.owner, Note: s.may ? "Possible: the step saves the whole case, so it may set the owner" : "" }));
    }
  }
  if (f.coverage) rows.push(row({ Section: SECTION_FLOWS, Note: f.coverage }));
  for (const l of f.leftOut || []) rows.push(row({ Section: SECTION_FLOWS, "Rule, flow or configuration": l.label, Status: "Active", Note: `Not looked inside: ${l.why}.` }));
  const o = shown.omni;
  if (o.state !== "found" && o.state !== "none") rows.push(row({ Section: SECTION_OMNI, Note: o.header }));
  for (const c of o.configs || []) {
    const base = { Section: SECTION_OMNI, "Rule, flow or configuration": c.label, "Routing model": c.modelText, Priority: c.priority, Capacity: c.capacityText, "Push timeout": c.timeoutText, "Overflow assignee": c.overflow };
    if (!c.queues.length) rows.push(row({ ...base, Note: "No queue uses this configuration" }));
    const narrowed = c.queuesTotal !== undefined && c.queuesShown < c.queuesTotal ? `Search kept ${c.queuesShown} of ${c.queuesTotal} queues of this configuration` : "";
    for (const q of c.queues) rows.push(row({ ...base, Note: narrowed, Queue: q.name, "Queue API name": q.api, "Queue takes Cases": q.takesCases === true ? "Yes" : q.takesCases === false ? "No" : "Not known" }));
  }
  for (const q of o.noConfig || []) rows.push(row({ Section: SECTION_OMNI, "Rule, flow or configuration": "(no routing configuration)", Queue: q.name, "Queue API name": q.api, "Queue takes Cases": "Yes", Note: "Queue takes Cases but has no routing configuration" }));
  return rows;
}

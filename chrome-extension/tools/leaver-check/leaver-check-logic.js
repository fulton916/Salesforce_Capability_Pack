// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "What breaks if this person leaves?" Pure logic: no browser, no network. The reader (leaver-check-read.js) hands in facts
// (schema "sf-leaver-check/1"); `analyze` turns them into what the page shows, `copyText` into the text for a ticket and
// `csvText` into the file.
//
// Two groups: "Will stop working" (things that run as this person or wait on them) and "Needs a new owner" (things this person
// is the owner, manager, member or default of). Rules this file keeps:
//   - a part that could not be read is never shown as "none": it says "Could not be checked: <reason>";
//   - the answer is never an all-clear: with no finding it says "Nothing found in what was checked." and lists what was and was
//     not checked; with any part unread or stopped it says "Not a full answer";
//   - org text only ever leaves here as plain strings (the page sets them with textContent).
//
// Facts: {schema, readAt, apiVersion, user: {id, name, username, isActive}, stopped, parts: {<part id>: {state: "read" |
// "unreadable" | "stopped", raw?, ...data}}}. The data of each part is described next to its finding below.

import { isSalesforceHost } from "../../shared/sfconn.js";
import { toCsv } from "../../shared/csv.js";

export const FACTS_SCHEMA = "sf-leaver-check/1";
export const PROGRAM_DAYS = 30;
export const AGGREGATE_ROW_LIMIT = 2000; // Salesforce answers at most 2,000 groups to a summary and cannot page it: reaching it is a gap, not a cap of ours

/** The objects whose open records are counted (a fixed, stated list): id, plural words, SOQL filter after `OwnerId = <user>`. */
export const RECORD_OBJECTS = [
  { object: "Case", words: "open cases", filter: "IsClosed = false" },
  { object: "Lead", words: "unconverted leads", filter: "IsConverted = false" },
  { object: "Opportunity", words: "open opportunities", filter: "IsClosed = false" },
  { object: "Account", words: "accounts", filter: "" },
  { object: "Contact", words: "contacts", filter: "" },
  { object: "Task", words: "open tasks", filter: "IsClosed = false" },
  { object: "Event", words: "events that end today or later", filter: "EndDateTime >= TODAY" },
];
export const countPartId = (object) => `count:${object}`;

/** Every part the reader reads, in the order the "what was checked" list shows them. `group` is where its findings go
 *  (the escalation part gives findings to both). */
export const PARTS = [
  { id: "cron", group: "stop", label: "Scheduled jobs they own" },
  { id: "dashboards", group: "stop", label: "Dashboards that run as them" },
  { id: "oauth", group: "stop", label: "Connected apps with a saved sign-in of theirs" },
  { id: "programs", group: "stop", label: `Program sign-ins as them in the last ${PROGRAM_DAYS} days` },
  { id: "approvals", group: "stop", label: "Approval requests waiting on them" },
  { id: "emailServices", group: "stop", label: "Email services that run as them" },
  { id: "authProviders", group: "stop", label: "Single sign-on providers that register new users as them" },
  { id: "escalation", group: "both", label: "Case escalation rules (who a case is reassigned to or told)" },
  { id: "managees", group: "owner", label: "People who report to them" },
  { id: "delegates", group: "owner", label: "People who named them as delegated approver" },
  { id: "queues", group: "owner", label: "Queues where they are the only direct member" },
  { id: "sites", group: "owner", label: "Sites that give them guest records" },
  { id: "caseSettings", group: "owner", label: "Case settings: default case owner, automated case user, email-to-case owners" },
  ...RECORD_OBJECTS.map((o) => ({ id: countPartId(o.object), group: "owner", label: `Their ${o.words}` })),
  { id: "flows", group: "owner", label: "Active flows and processes that name them" },
  { id: "assignRules", group: "owner", label: "Active case and lead assignment rules" },
];

/** What this page does not look at, always shown. */
export const NOT_CHECKED = [
  "Report subscriptions and the emails of scheduled reports (Salesforce does not let a page read them with a query). A scheduled report appears under \"Scheduled jobs they own\" only when Salesforce lists it as a scheduled job of this person, so check Setup > Reports as well, and the person's own subscriptions.",
  "Dashboard subscriptions and dashboards that run as whoever opens them (those do not depend on the owner).",
  "The default workflow user and the default lead owner for web-to-lead (Salesforce does not let this page read those settings): check Setup > Process Automation Settings and Setup > Lead Settings.",
  "Other settings that can name a person (for example Knowledge, Chatter, Omni-Channel or sales team defaults), and email-to-case or other routing that is not listed above.",
  "Records of other objects: only the objects named above were counted, with the filters named there. Custom objects, campaigns, contracts and others were not counted.",
  "Apex classes and triggers, custom metadata, custom settings and formulas that name this person.",
  "Approval processes that name this person as a fixed approver for future requests (only requests already waiting are listed).",
  "Reports, list views, email templates and documents in this person's private folders: they stay, but nobody else can open them.",
  "Flows that name this person only by their email address or by name (flows are searched for the user Id and the username).",
  "Inactive case and lead assignment rules.",
  "Queues the person belongs to only through a public group or a role. A queue counts as having them alone by its direct members only: a public group or role inside the queue was not checked for other active people.",
];

// ---------- small helpers ----------

const lc = (x) => String(x ?? "").toLowerCase();
export const plural = (n, one, many) => (n === 1 ? one : many);
const nf = (n) => Number(n).toLocaleString("en-US");
const str = (x) => (x === undefined || x === null ? "" : String(x));

/** "Dec 9, 2026" for an ISO date; "" for nothing; the text itself when it is not a date. */
export function dateText(iso, timeZone) {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  try {
    return d.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", ...(timeZone ? { timeZone } : {}) });
  } catch {
    return d.toISOString().slice(0, 10);
  }
}

/** A plain reason for a part that could not be read. The raw text of Salesforce's answer is kept apart, for "Technical details". */
export function reasonWords(raw) {
  const t = str(raw);
  if (/pressed stop/i.test(t)) return "you pressed Stop before it was read";
  if (/INSUFFICIENT_ACCESS|insufficient access|not have (the )?permission|permission to read/i.test(t)) return "your user does not have the access to read it";
  if (/INVALID_TYPE|not supported|INVALID_FIELD|No such column|not an? .* in this (org|organization)|EXTERNAL_OBJECT|Cannot access/i.test(t)) return "this org does not offer it, or your user cannot see it";
  if (/session/i.test(t) && /expired|ended/i.test(t)) return "your Salesforce session ended";
  return "Salesforce did not answer this read";
}

// ---------- links (only where the address is certain) ----------

const SETUP_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
const SETUP_PAGES = new Set(["ScheduledJobs", "Queues", "ConnectedAppsUsage", "Flows"]);

/** The Lightning address for a link ({page} a Setup page, {user} a user's Setup page, {record: {object, id}} a record). null unless
 *  the host is a Salesforce host and the parts look right. */
export function linkUrl(host, link) {
  if (!link || typeof host !== "string" || !host || host.includes("..") || !isSalesforceHost(host)) return null;
  if (link.page && SETUP_PAGES.has(link.page)) return `https://${host}/lightning/setup/${link.page}/home`;
  if (link.user && SETUP_ID.test(link.user) && link.user.startsWith("005")) return `https://${host}/lightning/setup/ManageUsers/page?address=%2F${link.user}%3Fnoredirect%3D1%26isUserEntityOverride%3D1`;
  if (link.record && SETUP_ID.test(str(link.record.id)) && /^[A-Za-z][A-Za-z0-9_]*$/.test(str(link.record.object))) return `https://${host}/lightning/r/${link.record.object}/${link.record.id}/view`;
  return null;
}

// ---------- findings ----------

const GROUP_TITLES = { stop: "Will stop working", owner: "Needs a new owner" };
export { GROUP_TITLES };

const CRON_STATES = {
  WAITING: "waiting for its next run", ACQUIRED: "about to run", EXECUTING: "running now", PAUSED: "paused", BLOCKED: "blocked by another run",
  PAUSED_BLOCKED: "paused", ERROR: "stopped with an error",
};
const CRON_ENDED = new Set(["COMPLETE", "DELETED"]);
// Only the codes in Salesforce's CronJobDetail.JobType documentation are named (3, 4, 7, 8, 9, A; the documentation label of 8 is
// "Report Run"). Other codes (0, 1, 2, 5, 6, and letters seen live such as P, S, K) are undocumented or documented in conflict,
// so they are shown as a code and never guessed.
const CRON_TYPES = { 3: "Dashboard refresh", 4: "Reporting snapshot", 7: "Scheduled Apex", 8: "Scheduled report", 9: "Batch job", A: "Analytics notification" };
export const cronTypeWords = (t) => {
  const c = str(t).trim();
  if (!c) return "scheduled job";
  return Object.hasOwn(CRON_TYPES, c) ? CRON_TYPES[c] : `a kind of scheduled job Salesforce does not name; code ${c}`;
};
/** True when a scheduled job has ended for good (it is not counted). */
export const cronEnded = (state) => CRON_ENDED.has(str(state).toUpperCase());

/** Entry hits grouped by rule (and object), in the order each rule first appears; entry numbers sorted and without repeats. */
function groupEntries(hits, keyOf) {
  const byKey = new Map();
  for (const h of hits) {
    const k = keyOf(h);
    if (!byKey.has(k)) byKey.set(k, { ...h, ns: [] });
    const g = byKey.get(k);
    if (!g.ns.includes(h.n)) g.ns.push(h.n);
  }
  for (const g of byKey.values()) g.ns.sort((a, b) => Number(a) - Number(b));
  return [...byKey.values()];
}
/** "entry 3", "entries 1 and 2", "entries 1, 2 and 4". */
export function entryWords(ns) {
  if (ns.length === 1) return `entry ${ns[0]}`;
  return `entries ${ns.slice(0, -1).join(", ")} and ${ns[ns.length - 1]}`;
}

function F(group, part, kind, what, why, where, extra = {}) {
  return { group, part, kind, what, detail: "", why, where, link: null, items: [], ...extra };
}

const eachRow = (facts, id) => (facts.parts?.[id]?.state === "read" ? facts.parts[id].rows || [] : []);
const isRead = (facts, id) => facts.parts?.[id]?.state === "read";

/** Every finding in the facts, in a fixed order. */
export function findingsOf(facts, { timeZone } = {}) {
  const out = [];
  const when = (iso) => dateText(iso, timeZone);

  // scheduled jobs: rows {id, name, type, state, next, previous}; ended jobs are counted apart (`ended`), not listed
  for (const r of eachRow(facts, "cron").filter((x) => !cronEnded(x.state))) {
    const st = CRON_STATES[str(r.state).toUpperCase()] || str(r.state) || "state unknown";
    out.push(F("stop", "cron", "Scheduled job", `${r.name || "A scheduled job"} (${cronTypeWords(r.type)})`,
      "It is scheduled under this person's name. When they are deactivated Salesforce stops running it, and nobody is told.",
      "Setup > Environments > Jobs > Scheduled Jobs: delete the job and schedule it again as someone else.",
      { detail: `${st}${r.next ? `, next run ${when(r.next)}` : ""}${r.previous ? `, last run ${when(r.previous)}` : ""}`, link: { page: "ScheduledJobs" } }));
  }
  // dashboards that run as them: rows {id, title, folder}
  for (const r of eachRow(facts, "dashboards")) {
    out.push(F("stop", "dashboards", "Dashboard", `${r.title || "A dashboard"}`,
      "Everyone who opens it sees the data this person can see. Once they are deactivated it may stop refreshing or show an error until someone else is chosen to view it as.",
      "Open the dashboard, choose Edit, and under \"View dashboard as\" pick another person.",
      { detail: r.folder ? `In the folder ${r.folder}` : "", link: r.id ? { record: { object: "Dashboard", id: r.id } } : null }));
  }
  // connected apps with a saved sign-in: rows {app, tokens, lastUsed, uses}
  // program sign-ins: rows {how, application, count, last}. A program row whose application is the same app (not case sensitive,
  // trimmed) as a connected app row is joined to it: one app is one finding.
  const appKey = (x) => lc(x).trim();
  const programRows = eachRow(facts, "programs");
  const joined = new Set();
  const programDetail = (r) => `${r.how}; ${nf(r.count)} ${plural(r.count, "sign-in", "sign-ins")} in the last ${PROGRAM_DAYS} days${r.last ? `, the last on ${when(r.last)}` : ""}`;
  const seenApps = new Set();
  for (const r of eachRow(facts, "oauth")) {
    const key = appKey(r.app);
    const mine = key && key !== "n/a" && !seenApps.has(key) ? programRows.filter((p) => appKey(p.application) === key) : [];
    if (key) seenApps.add(key);
    const detail = `${r.tokens} saved ${plural(r.tokens, "sign-in", "sign-ins")}, used ${r.uses} ${plural(r.uses, "time", "times")}${r.lastUsed ? `, last used ${when(r.lastUsed)}` : ""}`;
    if (mine.length) {
      for (const p of mine) joined.add(p);
      out.push(F("stop", "oauth", "Connected app used by a program", `${r.app || "An app"}`,
        `This app holds a saved sign-in of this person, and a program has signed in with this person's login through it in the last ${PROGRAM_DAYS} days. When they are deactivated its sign-in is refused and whatever the program does stops.`,
        "Setup > Apps > Connected Apps > Connected Apps OAuth Usage: see who uses it, then sign the app in again with the person or integration user who takes over. Give the program its own integration user (Setup > Identity > Login History lists every sign-in).",
        { detail: `${detail}. As a program: ${mine.map(programDetail).join(" | ")}`, link: { page: "ConnectedAppsUsage" }, joinedPrograms: mine.length }));
    } else {
      out.push(F("stop", "oauth", "Connected app", `${r.app || "An app"}`,
        "This app holds a saved sign-in of this person. If a program uses it, that program stops working when they are deactivated. If only the person uses it themselves, it simply ends with them.",
        "Setup > Apps > Connected Apps > Connected Apps OAuth Usage: see who uses it, then sign the app in again with the person or integration user who takes over.",
        { detail, link: { page: "ConnectedAppsUsage" } }));
    }
  }
  for (const r of programRows.filter((x) => !joined.has(x))) {
    out.push(F("stop", "programs", "Program sign-in", `${r.application && r.application !== "N/A" ? r.application : r.how}`,
      "A program or integration signed in with this person's login. When they are deactivated its sign-in is refused and whatever it does stops.",
      "Find out which program it is (the application name tells you) and give it its own integration user. Setup > Identity > Login History lists every sign-in.",
      { detail: programDetail(r) }));
  }
  // approvals waiting: rows {id, name, type, process, since}
  const appr = eachRow(facts, "approvals");
  if (appr.length) {
    out.push(F("stop", "approvals", "Approval requests", `${nf(appr.length)} approval ${plural(appr.length, "request is", "requests are")} waiting on this person`,
      "Nobody else is asked to approve these. After they are deactivated the requests sit there and the records stay locked or unapproved.",
      "Open each record's approval history and choose Reassign, or ask an administrator to reassign them from Setup > Process Automation > Approval Processes.",
      { items: appr.map((r) => `${r.name || r.targetId || "A record"}${r.type ? ` (${r.type})` : ""}${r.process ? `, ${r.process}` : ""}${r.since ? `, waiting since ${when(r.since)}` : ""}`) }));
  }
  // email services: rows {id, address, name, active}
  for (const r of eachRow(facts, "emailServices")) {
    out.push(F("stop", "emailServices", "Email service", `${r.name || "An email service"}: ${r.address || "an email address"}`,
      "Emails sent to this address are handled as this person. When they are deactivated the email is refused and nothing runs.",
      "Setup > Process Automation > Email Services: open the service, open the address and choose another user in \"Run as User\".",
      { detail: r.active === false ? "The address is switched off now" : "" }));
  }
  // single sign-on providers: rows {id, name}
  for (const r of eachRow(facts, "authProviders")) {
    out.push(F("stop", "authProviders", "Single sign-on provider", `${r.name || "A single sign-on provider"}`,
      "New people who sign in through this provider are created as this person. When they are deactivated, new sign-ins through it fail.",
      "Setup > Identity > Auth. Providers: open the provider and choose another user in \"Execute Registration As\"."));
  }
  // escalation rules: part data {hits: [{rule, n, minutes}], notify: [{rule, n, minutes}]}
  if (isRead(facts, "escalation")) {
    const p = facts.parts.escalation;
    for (const g of groupEntries(p.notify || [], (h) => h.rule)) {
      out.push(F("stop", "escalation", "Escalation notice", `Case escalation rule "${g.rule}", ${entryWords(g.ns)}`,
        `This person is told when a case escalates through ${g.ns.length === 1 ? "this entry" : "these entries"}. After they are deactivated nobody is told.`,
        "Setup > Service > Escalation Rules: open the rule, edit the entry and change who is notified."));
    }
  }

  // ----- needs a new owner -----
  const people = (id, kind, sing, why, where) => {
    const rows = eachRow(facts, id);
    if (rows.length) out.push(F("owner", id, kind, `${nf(rows.length)} active ${plural(rows.length, "person", "people")} ${sing}`, why, where, { items: rows.map((r) => r.name || r.id), link: facts.user?.id ? { user: facts.user.id } : null }));
  };
  people("managees", "Direct reports", "report to this person",
    "Their manager field names this person. Approvals and reports that follow the manager stop at someone who is inactive.",
    "Open each person's user record and choose a new manager (Setup > Users > Users).");
  people("delegates", "Delegated approver", "named this person as their delegated approver",
    "Approval requests for them can be passed to this person. Once they are inactive nobody picks those up.",
    "Open each person's user record and change \"Delegated Approver\".");
  // queues where they are the only direct member: rows {id, name}
  for (const r of eachRow(facts, "queues")) {
    out.push(F("owner", "queues", "Queue", `${r.name || "A queue"}`,
      "This person is the only direct member of the queue. If nobody else works it (a public group or role in the queue was not checked), its records have nobody to work on them once they are deactivated.",
      "Setup > Users > Queues: open the queue and add other members.", { link: { page: "Queues" } }));
  }
  // sites: rows {id, name}
  for (const r of eachRow(facts, "sites")) {
    out.push(F("owner", "sites", "Guest record owner", `${r.name || "A site"}`,
      "This person is the default owner of the records that visitors of this site create. Salesforce's guest user rules require the default owner to be an active user, and deactivating this person is stopped with an error until another owner is chosen.",
      "Setup > Sites (or Digital Experiences > Settings): open the site and choose another \"Default Record Owner\"."));
  }
  // case settings: part data {defaultOwner: bool, autoUser: bool, routing: [name]}
  if (isRead(facts, "caseSettings")) {
    const p = facts.parts.caseSettings;
    if (p.defaultOwner === true) {
      out.push(F("owner", "caseSettings", "Default case owner", "Default Case Owner",
        "New cases that no assignment rule places (web-to-case, email-to-case and others) go to this person.",
        "Setup > Feature Settings > Service > Case Settings: choose another \"Default Case Owner\"."));
    }
    if (p.autoUser === true) {
      out.push(F("owner", "caseSettings", "Automated case user", "Automated Case User",
        "Cases that Salesforce creates or changes on its own are recorded under this person.",
        "Setup > Feature Settings > Service > Case Settings: choose another \"Automated Case User\"."));
    }
    for (const name of p.routing || []) {
      out.push(F("owner", "caseSettings", "Email-to-case owner", `Email-to-case routing address ${name}`,
        "Cases that arrive by email at this address are given to this person.",
        "Setup > Feature Settings > Service > Email-to-Case: open the routing address and choose another case owner."));
    }
  }
  // open records: part data {n}
  for (const o of RECORD_OBJECTS) {
    const p = facts.parts?.[countPartId(o.object)];
    if (p?.state === "read" && p.n > 0) {
      out.push(F("owner", countPartId(o.object), `${o.object} records`, `${nf(p.n)} ${o.words}`,
        "They are owned by this person. After they are deactivated nobody is looking after them, and rules that follow the owner stop at someone inactive.",
        "Move them to another owner before deactivating: a list view, Setup > Data > Mass Transfer Records, or a data load."));
    }
  }
  // flows: part data {total, readCount, hits: [{label, apiName, steps, by}], unread: [...], stopped}
  if (isRead(facts, "flows")) {
    for (const h of facts.parts.flows.hits || []) {
      out.push(F("owner", "flows", "Flow", `${h.label || h.apiName}${h.apiName && h.label && h.label !== h.apiName ? ` (${h.apiName})` : ""}`,
        "An active flow or process names this person (for example to assign a record, send an email or run a step). It may fail or reach nobody once they are deactivated.",
        "Setup > Process Automation > Flows: open the flow, change who it names, then save and activate the new version.",
        { detail: `Names them by ${(h.by || []).join(" and ") || "text"}${(h.steps || []).length ? ` in: ${h.steps.join("; ")}` : ""}`, link: { page: "Flows" } }));
    }
  }
  // assignment rules: part data {hits: [{object, rule, n}]}
  if (isRead(facts, "assignRules")) {
    for (const h of groupEntries(facts.parts.assignRules.hits || [], (x) => `${x.object}\u0000${x.rule}`)) {
      out.push(F("owner", "assignRules", `${h.object} assignment rule`, `${h.object} assignment rule "${h.rule}", ${entryWords(h.ns)}`,
        `${h.object === "Lead" ? "Leads" : "Cases"} that match ${h.ns.length === 1 ? "this entry go" : "these entries go"} to this person. After they are deactivated they have nobody to go to, and Salesforce may refuse to deactivate someone a rule assigns to.`,
        h.object === "Lead" ? "Setup > Feature Settings > Marketing > Lead Assignment Rules: edit the entry and choose another user or queue." : "Setup > Feature Settings > Service > Case Assignment Rules: edit the entry and choose another user or queue."));
    }
  }
  // escalation reassignments
  if (isRead(facts, "escalation")) {
    for (const h of groupEntries(facts.parts.escalation.hits || [], (x) => x.rule)) {
      out.push(F("owner", "escalation", "Escalation owner", `Case escalation rule "${h.rule}", ${entryWords(h.ns)}`,
        `When ${h.ns.length === 1 ? "this entry escalates a case it is" : "these entries escalate a case it is"} reassigned to this person. After they are deactivated escalated cases have nobody to go to.`,
        "Setup > Service > Escalation Rules: open the rule, edit the entry and choose another user or queue."));
    }
  }
  return out;
}

// ---------- the answer ----------

/** What each part says in the "what was checked" list, and whether it was read. */
function checkedLines(facts, findings) {
  const found = {};
  for (const f of findings) found[f.part] = (found[f.part] || 0) + 1;
  const lines = [];
  for (const def of PARTS) {
    const p = facts.parts?.[def.id];
    if (!p) { lines.push({ id: def.id, label: def.label, state: "unread", text: `${def.label}: Could not be checked: it was not read.`, reason: "it was not read" }); continue; }
    if (p.state === "stopped") { lines.push({ id: def.id, label: def.label, state: "stopped", text: `${def.label}: Not checked: you pressed Stop.`, reason: "you pressed Stop" }); continue; }
    if (p.state !== "read") {
      const reason = reasonWords(p.raw);
      lines.push({ id: def.id, label: def.label, state: "unread", text: `${def.label}: Could not be checked: ${reason}.`, reason, raw: p.raw || "" });
      continue;
    }
    let n = found[def.id] || 0;
    // count the things, not the findings (one finding can stand for many open cases, people or requests)
    if (def.id.startsWith("count:")) n = p.n > 0 ? p.n : 0;
    else if (["approvals", "managees", "delegates"].includes(def.id)) n = (p.rows || []).length;
    let extra = "";
    if (def.id === "cron" && p.rows) { const ended = p.rows.filter((r) => cronEnded(r.state)).length; if (ended) extra = ` (${ended} ended ${plural(ended, "job is", "jobs are")} not counted)`; }
    if (def.id === "programs") {
      n = (p.rows || []).length;
      const same = n - (found.programs || 0);
      if (same > 0) extra = ` (${nf(same)} ${plural(same, "is", "are")} the same ${plural(same, "app", "apps")} as in the connected apps line above, counted there once)`;
    }
    if (def.id === "programs") extra += `${p.capped ? ` (the summary reached Salesforce's limit of ${nf(AGGREGATE_ROW_LIMIT)} groups, so a program may be missing)` : ""}${p.appsUnread ? " (the app names could not be read, so programs are told apart by how they signed in only)" : ""}`;
    if (def.id === "flows") {
      const unread = (p.unread || []).length;
      extra = ` (${nf(p.readCount ?? 0)} of ${nf(p.total ?? 0)} active ${plural(p.total ?? 0, "flow", "flows")} looked into${unread ? `; ${nf(unread)} could not be: see below` : ""})`;
      if (p.stopped) extra += "; you pressed Stop";
    }
    if (def.id === "queues" && n === 0 && p.memberships !== undefined) extra = ` (they are in ${nf(p.memberships)} ${plural(p.memberships, "queue", "queues")}, none where they are the only direct member)`;
    const partial = (def.id === "flows" && ((p.unread || []).length > 0 || p.stopped)) || (def.id === "programs" && p.capped);
    lines.push({ id: def.id, label: def.label, state: partial ? "partial" : n ? "found" : "none", found: n, text: `${def.label}: ${n ? `${nf(n)} found` : "none found"}${extra}`, group: def.group });
  }
  return lines;
}

/** Turn facts into the model the page, the copy and the file use. */
export function analyze(facts, { now = new Date(), timeZone } = {}) {
  const findings = findingsOf(facts, { timeZone });
  const stop = findings.filter((f) => f.group === "stop");
  const owner = findings.filter((f) => f.group === "owner");
  const checked = checkedLines(facts, findings);
  const unreadParts = checked.filter((c) => c.state === "unread" || c.state === "stopped");
  const flows = facts.parts?.flows;
  const unreadFlows = flows?.state === "read" ? (flows.unread || []) : [];
  const gaps = [
    ...unreadParts.map((c) => `${c.label}: ${c.state === "stopped" ? "not checked, you pressed Stop" : `could not be checked (${c.reason})`}`),
    ...(flows?.state === "read" && flows.stopped ? ["Flows: you pressed Stop, so not every flow was looked into"] : []),
    ...(unreadFlows.length ? [`Flows: ${nf(unreadFlows.length)} active ${plural(unreadFlows.length, "flow", "flows")} could not be looked into (named below)`] : []),
    ...(facts.parts?.programs?.state === "read" && facts.parts.programs.capped ? [`Program sign-ins: the summary reached Salesforce's limit of ${nf(AGGREGATE_ROW_LIMIT)} groups, so a program may be missing`] : []),
  ];
  // Stop pressed after every part was read leaves nothing unread: not a partial answer, but it is said in a note.
  const partial = gaps.length > 0;
  const gapsFor = (g) => checked.filter((c) => (c.state === "unread" || c.state === "stopped" || c.state === "partial") && (PARTS.find((d) => d.id === c.id).group === g || PARTS.find((d) => d.id === c.id).group === "both")).length;
  const emptyText = {};
  for (const g of ["stop", "owner"]) {
    const k = gapsFor(g);
    emptyText[g] = k ? `Nothing found, but ${nf(k)} ${plural(k, "check", "checks")} for this group could not be finished (see below).` : "Nothing found in what was checked.";
  }
  const groupGap = {};
  for (const [g, list] of [["stop", stop], ["owner", owner]]) {
    const k = gapsFor(g);
    groupGap[g] = list.length && k ? `${nf(k)} ${plural(k, "check", "checks")} for this group could not be finished (see below), so there may be more.` : "";
  }
  const nS = stop.length;
  const nO = owner.length;
  const thing = (n) => (n === 1 ? "thing" : "things");
  let text;
  let tone;
  if (nS + nO > 0) {
    if (nS && nO) text = `${nS} ${thing(nS)} will stop working, and ${nO} ${thing(nO)} ${nO === 1 ? "needs" : "need"} a new owner.`;
    else if (nS) text = `${nS} ${thing(nS)} will stop working. Nothing found that needs a new owner.`;
    else text = `Nothing found that will stop working. ${nO} ${thing(nO)} ${nO === 1 ? "needs" : "need"} a new owner.`;
    tone = "warn";
  } else if (partial) {
    text = "Nothing found so far, but this is not a full answer.";
    tone = "unsure";
  } else {
    text = "Nothing found in what was checked.";
    tone = "unsure";
  }
  if (partial && nS + nO > 0) text += ` Not a full answer: ${nf(gaps.length || 1)} ${plural(gaps.length || 1, "check", "checks")} could not be finished (listed below).`;
  if (partial && nS + nO === 0) text += ` ${nf(gaps.length || 1)} ${plural(gaps.length || 1, "check", "checks")} could not be finished (listed below).`;
  const notes = [];
  if (facts.stopped === true && !partial) notes.push("You pressed Stop, but every part had already been read, so nothing was left out.");
  if (facts.user && facts.user.isActive === false) notes.push("This person is already inactive, so some of what is listed may already have stopped working.");
  if (nS + nO === 0 && !partial) notes.push("This is not an all-clear. It covers only the checks listed below; the list of what was not checked is just as important.");
  notes.push("Salesforce's own deactivation check stops on some of these (for example the default owner of guest records), one at a time, and says nothing about the rest.");
  return {
    schema: FACTS_SCHEMA, readAt: facts.readAt || now.toISOString(), apiVersion: facts.apiVersion || "", user: facts.user || {},
    headline: { text, tone }, summary: partial ? "Not a full answer" : nS + nO ? "Found something" : "Nothing found in what was checked",
    partial, stopped: facts.stopped === true, gaps, notes, emptyText, groupGap,
    stop, owner, counts: { stop: nS, owner: nO, total: nS + nO },
    checked, unreadParts, unreadFlows, notChecked: NOT_CHECKED,
    raws: [...unreadParts.filter((c) => c.raw).map((c) => `${c.label}: ${c.raw}`), ...unreadFlows.filter((u) => u.raw && !/^Version id:/.test(u.raw)).map((u) => `Flow ${u.label || u.apiName}: ${u.raw}`)],
  };
}

// ---------- copy for a ticket ----------

export function copyText(model, { orgName = "", timeZone } = {}) {
  const out = [];
  const u = model.user || {};
  out.push(`What breaks if this person leaves?${orgName ? ` (${orgName})` : ""}`);
  out.push(`Checked ${dateText(model.readAt, timeZone)}`);
  out.push(`Person: ${u.name || "unknown"}${u.username ? ` (${u.username})` : ""}${u.isActive === false ? ", already inactive" : ""}`);
  out.push("", model.headline.text);
  for (const g of ["stop", "owner"]) {
    const list = model[g];
    out.push("", `${GROUP_TITLES[g]} (${list.length}):`);
    if (!list.length) out.push(`- ${model.emptyText?.[g] || "Nothing found in what was checked."}`);
    for (const f of list) {
      out.push(`- ${f.what}${f.detail ? `: ${f.detail}` : ""}`);
      for (const it of f.items) out.push(`    * ${it}`);
      out.push(`    Why: ${f.why}`);
      out.push(`    Where to change it: ${f.where}`);
    }
    if (model.groupGap?.[g]) out.push(`- ${model.groupGap[g]}`);
  }
  out.push("", "What was checked:");
  for (const c of model.checked) out.push(`- ${c.text}`);
  if (model.unreadFlows.length) {
    out.push("", "Flows that could not be looked into:");
    for (const f of model.unreadFlows) out.push(`- ${f.label || f.apiName}: ${f.plain || "could not be read"}`);
  }
  out.push("", "What this did not check:");
  for (const t of model.notChecked) out.push(`- ${t}`);
  if (model.partial) out.push("", "This is not a full answer: some checks could not be finished.");
  return out.join("\n");
}

// ---------- the file ----------

export const CSV_HEADER = ["Group", "Kind", "What", "Details", "Why it matters", "Where to change it"];

export function csvRows(model) {
  const rows = [CSV_HEADER];
  const u = model.user || {};
  rows.push(["Summary", "Person", `${u.name || "unknown"}${u.username ? ` (${u.username})` : ""}${u.isActive === false ? ", already inactive" : ""}`, "", "", ""]);
  rows.push(["Summary", "Answer", model.headline.text, model.partial ? "Not a full answer" : "", "", ""]);
  for (const g of ["stop", "owner"]) {
    for (const f of model[g]) rows.push([GROUP_TITLES[g], f.kind, f.what, [f.detail, ...f.items].filter(Boolean).join("; "), f.why, f.where]);
  }
  for (const g of ["stop", "owner"]) if (model.groupGap?.[g]) rows.push(["Note", "Could not be checked", GROUP_TITLES[g], model.groupGap[g], "", ""]);
  for (const c of model.unreadParts) rows.push(["Note", c.state === "stopped" ? "Not checked" : "Could not be checked", c.label, c.reason, "", ""]);
  for (const f of model.unreadFlows) rows.push(["Note", "Could not be checked", `Flow: ${f.label || f.apiName}`, f.plain || "", "", ""]);
  for (const g of model.gaps.filter((x) => /^(Flows: you pressed|Program sign-ins)/.test(x))) rows.push(["Note", "Could not be checked", g, "", "", ""]);
  for (const c of model.checked.filter((x) => x.state === "none" || x.state === "found" || x.state === "partial")) rows.push(["Note", "Checked", c.text, "", "", ""]);
  for (const t of model.notChecked) rows.push(["Note", "Not checked", t, "", "", ""]);
  return rows;
}

export const csvText = (model) => toCsv(csvRows(model));

export function csvName(model, now = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
  return `leaver-check-${stamp}${model.partial ? "-not-complete" : ""}.csv`;
}

// ---------- the flows' hit words (used by the reader) ----------

/** The step names of a flow's hits, each once: "Assignment 'Set owner'", "Flow settings". */
export function stepWords(hits) {
  const names = [];
  for (const h of hits) {
    const n = h.kind === "Start" ? "Start" : h.kind === "Flow settings" ? "Flow settings" : `${h.kind} '${h.label}'`;
    if (!names.includes(n)) names.push(n);
  }
  return names;
}

/** True when a username in a rule or setting is this user's (not case sensitive). */
export const sameUsername = (a, b) => !!str(a).trim() && lc(a).trim() === lc(b).trim();

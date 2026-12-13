// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "What breaks if this person leaves?". GET only: SOQL (data and Tooling) through shared/sfconn.js, plus the
// fixed read-only `readMetadata` for the types already on its allow-list (AssignmentRules, EscalationRules). Nothing is
// written, nothing is stored, and the flow contents are dropped as soon as they have been searched.
//
// `readLeaverFacts(api, user, {progress, shouldStop, now})` returns the facts leaver-check-logic.js `analyze` turns into the
// answer. Only the user itself is fatal. Every other part is read on its own: one that cannot be read becomes
// {state: "unreadable", raw}, one that was not reached after Stop becomes {state: "stopped"}; neither is ever shown as "none".

import { soqlString, chunk, useNewestVersion } from "../../shared/sfconn.js";
import { readFlowList, versionsToRead, readFlowVersion, readVersions, whyUnreadable } from "../../shared/flows-read.js";
import { scanFlow } from "../../shared/flow-scan.js";
import { readMetadata } from "../../shared/metadata-read.js";
import { parseAssignmentRules, parseEscalationRules } from "../../shared/rule-xml.js";
import { PROGRAM_LOGIN_TYPES, howInfo, statusInfo, loginRole } from "../../shared/login-words.js";
import { FACTS_SCHEMA, RECORD_OBJECTS, countPartId, PROGRAM_DAYS, AGGREGATE_ROW_LIMIT, sameUsername, stepWords } from "./leaver-check-logic.js";

const MAX_IN_FLIGHT = 6;
const USER_ID = /^005[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
const rawOf = (e) => (e?.status === 401 ? "" : e?.reason || e?.message || String(e || ""));

// ---------- the queries (exported so tests can see exactly what is asked) ----------

export const userQuery = (id) => `SELECT Id, Name, Username, IsActive, UserType FROM User WHERE Id = ${soqlString(id)}`;
export const cronQuery = (id) => `SELECT Id, CronJobDetail.Name, CronJobDetail.JobType, State, NextFireTime, PreviousFireTime FROM CronTrigger WHERE OwnerId = ${soqlString(id)}`;
export const dashboardQuery = (id) => `SELECT Id, Title, FolderName FROM Dashboard WHERE RunningUserId = ${soqlString(id)} AND Type = 'SpecifiedUser' ORDER BY Title`;
export const oauthQuery = (id) => `SELECT Id, AppName, LastUsedDate, UseCount FROM OauthToken WHERE UserId = ${soqlString(id)}`;
/** One summary, never raw rows, so every sign-in of the 30 days is counted. `m` (not `last`: a reserved word) is the newest time.
 * Salesforce can GROUP BY Application and Status but cannot FILTER on them (checked live). `withApp: false` is the fallback when
 * the org refuses to group by Application. */
export const programQuery = (id, { withApp = true } = {}) => `SELECT LoginType, LoginSubType, ${withApp ? "Application, " : ""}Status, COUNT(Id) n, MAX(LoginTime) m FROM LoginHistory WHERE UserId = ${soqlString(id)} AND LoginTime >= LAST_N_DAYS:${PROGRAM_DAYS} AND LoginType IN (${PROGRAM_LOGIN_TYPES.map(soqlString).join(", ")}) GROUP BY LoginType, LoginSubType, ${withApp ? "Application, " : ""}Status`;
export const approvalQuery = (id, level = 0) => `SELECT ${level === 0
  ? "Id, CreatedDate, ProcessInstance.TargetObjectId, ProcessInstance.TargetObject.Name, ProcessInstance.TargetObject.Type, ProcessInstance.ProcessDefinition.Name"
  : "Id, CreatedDate, ProcessInstance.TargetObjectId"} FROM ProcessInstanceWorkitem WHERE ActorId = ${soqlString(id)}`;
export const emailServiceQuery = (id) => `SELECT Id, LocalPart, EmailDomainName, IsActive, Function.FunctionName FROM EmailServicesAddress WHERE RunAsUserId = ${soqlString(id)}`;
export const authProviderQuery = (id) => `SELECT Id, FriendlyName FROM AuthProvider WHERE ExecutionUserId = ${soqlString(id)}`;
export const manageeQuery = (id) => `SELECT Id, Name FROM User WHERE ManagerId = ${soqlString(id)} AND IsActive = true ORDER BY Name`;
export const delegateQuery = (id) => `SELECT Id, Name FROM User WHERE DelegatedApproverId = ${soqlString(id)} AND IsActive = true ORDER BY Name`;
export const queueQuery = (id) => `SELECT GroupId, Group.Name FROM GroupMember WHERE Group.Type = 'Queue' AND UserOrGroupId = ${soqlString(id)}`;
export const queueMembersQuery = (ids) => `SELECT GroupId, UserOrGroupId FROM GroupMember WHERE GroupId IN (${ids.map(soqlString).join(", ")})`;
export const siteQuery = (id) => `SELECT Id, Name FROM Site WHERE GuestRecordDefaultOwnerId = ${soqlString(id)}`;
export const caseSettingsQuery = "SELECT Id, Metadata FROM CaseSettings";
export const countQuery = (o, id) => `SELECT COUNT() FROM ${o.object} WHERE OwnerId = ${soqlString(id)}${o.filter ? ` AND ${o.filter}` : ""}`;

/** Run one part; a failure is returned as {state: "unreadable", raw}, never thrown (a 401 is: the session is gone). */
async function part(shouldStop, fn) {
  if (shouldStop()) return { state: "stopped" };
  try {
    return { state: "read", ...(await fn()) };
  } catch (e) {
    if (e?.status === 401) throw e;
    return { state: "unreadable", raw: rawOf(e) };
  }
}

const badColumn = (e) => /INVALID_FIELD|No such column/i.test(`${e?.errorCode || ""} ${e?.message || ""}`);

// ---------- the parts ----------

async function readCron(api, u) {
  const { records } = await api.query(cronQuery(u.id));
  return { rows: records.map((r) => ({ id: r.Id, name: r.CronJobDetail?.Name || "", type: r.CronJobDetail?.JobType || "", state: r.State || "", next: r.NextFireTime || "", previous: r.PreviousFireTime || "" })) };
}

async function readDashboards(api, u) {
  const { records } = await api.query(dashboardQuery(u.id));
  return { rows: records.map((r) => ({ id: r.Id, title: r.Title || "", folder: r.FolderName || "" })) };
}

/** One row per connected app (the tokens of one app are counted together). */
async function readOauth(api, u) {
  const { records } = await api.query(oauthQuery(u.id));
  const byApp = new Map();
  for (const r of records) {
    const key = r.AppName || "(unnamed app)";
    const x = byApp.get(key) || { app: key, tokens: 0, uses: 0, lastUsed: "" };
    x.tokens++;
    x.uses += Number(r.UseCount) || 0;
    if (r.LastUsedDate && r.LastUsedDate > x.lastUsed) x.lastUsed = r.LastUsedDate;
    byApp.set(key, x);
  }
  return { rows: [...byApp.values()].sort((a, b) => a.app.localeCompare(b.app)) };
}

/** Sign-ins that came from a program, grouped by how and which application, from ONE summary of all of the last 30 days.
 * `capped` is true when the summary has 2,000 groups (Salesforce's limit; it cannot be paged), so some may be missing.
 * `appsUnread` is true when Salesforce refused to group by Application: the app names are then not known. */
async function readPrograms(api, u) {
  let records;
  let appsUnread = false;
  try {
    ({ records } = await api.query(programQuery(u.id)));
  } catch (e) {
    if (e?.status === 401) throw e;
    appsUnread = true; // refused: ask again without the application name; a second refusal makes the part unreadable
    ({ records } = await api.query(programQuery(u.id, { withApp: false })));
  }
  const capped = records.length >= AGGREGATE_ROW_LIMIT;
  const groups = new Map();
  for (const r of records) {
    const application = appsUnread ? "" : r.Application || "";
    const how = howInfo({ type: r.LoginType, subType: r.LoginSubType, application });
    if (loginRole(statusInfo(r.Status), how) !== "program") continue;
    const key = `${how.how}|${application}`;
    const x = groups.get(key) || { how: how.how, application, count: 0, last: "" };
    x.count += Number(r.n) || 0;
    if (r.m && r.m > x.last) x.last = r.m;
    groups.set(key, x);
  }
  return { rows: [...groups.values()].sort((a, b) => b.count - a.count), capped, appsUnread };
}

async function readApprovals(api, u) {
  let records;
  try {
    ({ records } = await api.query(approvalQuery(u.id, 0)));
  } catch (e) {
    if (!badColumn(e)) throw e;
    ({ records } = await api.query(approvalQuery(u.id, 1))); // the org does not answer for the record's name: use its Id
  }
  return { rows: records.map((r) => ({ id: r.Id, targetId: r.ProcessInstance?.TargetObjectId || "", name: r.ProcessInstance?.TargetObject?.Name || "", type: r.ProcessInstance?.TargetObject?.Type || "", process: r.ProcessInstance?.ProcessDefinition?.Name || "", since: r.CreatedDate || "" })) };
}

async function readEmailServices(api, u) {
  const { records } = await api.query(emailServiceQuery(u.id));
  return { rows: records.map((r) => ({ id: r.Id, address: r.LocalPart ? `${r.LocalPart}@${r.EmailDomainName || ""}` : "", name: r.Function?.FunctionName || "", active: r.IsActive === true })) };
}

async function readAuthProviders(api, u) {
  const { records } = await api.query(authProviderQuery(u.id));
  return { rows: records.map((r) => ({ id: r.Id, name: r.FriendlyName || "" })) };
}

async function readPeople(api, q) {
  const { records } = await api.query(q);
  return { rows: records.map((r) => ({ id: r.Id, name: r.Name || "" })) };
}

/** Queues where this person is a member, and of those the ones where nobody else is (members added directly). */
async function readQueues(api, u) {
  const { records } = await api.query(queueQuery(u.id));
  const mine = new Map(records.map((r) => [r.GroupId, r.Group?.Name || ""]));
  const alone = [];
  for (const ids of chunk([...mine.keys()], 50)) {
    const { records: members } = await api.query(queueMembersQuery(ids));
    const count = new Map();
    for (const m of members) count.set(m.GroupId, (count.get(m.GroupId) || 0) + 1);
    for (const id of ids) if ((count.get(id) || 0) === 1) alone.push({ id, name: mine.get(id) });
  }
  alone.sort((a, b) => a.name.localeCompare(b.name));
  return { rows: alone, memberships: mine.size };
}

async function readSites(api, u) {
  const { records } = await api.query(siteQuery(u.id));
  return { rows: records.map((r) => ({ id: r.Id, name: r.Name || "" })) };
}

/** Default case owner, automated case user and email-to-case routing owners (Tooling CaseSettings). Keys are looked at by name; nothing is guessed. */
async function readCaseSettings(api, u) {
  const { records } = await api.query(caseSettingsQuery, { tooling: true });
  const m = records[0]?.Metadata;
  if (!m || typeof m !== "object") throw new Error("The case settings were not returned.");
  const ownerIsUser = !m.defaultCaseOwnerType || /^user$/i.test(m.defaultCaseOwnerType);
  const addrs = Array.isArray(m.emailToCase?.routingAddresses) ? m.emailToCase.routingAddresses : [];
  return {
    defaultOwner: ownerIsUser && sameUsername(m.defaultCaseOwner, u.username),
    autoUser: sameUsername(m.defaultCaseUser, u.username),
    routing: addrs.filter((a) => (!a?.caseOwnerType || /^user$/i.test(a.caseOwnerType)) && sameUsername(a?.caseOwner, u.username)).map((a) => a.routingName || a.emailAddress || "(unnamed address)"),
  };
}

async function readCount(api, u, o) {
  return { n: await api.count(countQuery(o, u.id)) };
}

/** Active flows, searched for the user's Id (both forms) and username. A few at a time; Stop leaves the rest named as not looked into. */
async function readFlows(api, u, { progress, shouldStop }) {
  const defs = await readFlowList(api);
  const jobs = versionsToRead(defs.filter((d) => d.isActive));
  const cache = new Map();
  let stopped = false;
  const read = async (id) => {
    if (shouldStop()) { stopped = true; const e = new Error("Not looked into because you pressed Stop."); e.stopped = true; throw e; }
    return readFlowVersion(api, id);
  };
  await readVersions(read, jobs, cache, { onProgress: (done, total) => progress(`Looking inside the flows (${done} of ${total})…`) });
  const hits = [];
  const unread = [];
  let readCount = 0;
  const noDescribe = async () => null; // a plain text search needs no object descriptions
  for (const job of jobs) {
    const def = job.def;
    const flow = { label: def.label, apiName: def.apiName, namespace: def.namespace };
    const entry = job.versionId ? cache.get(job.versionId) : null;
    const why = whyUnreadable(job, entry);
    if (why) {
      const stop = entry?.error?.stopped === true;
      unread.push({ ...flow, plain: stop ? "Not looked into because you pressed Stop." : why.plain, raw: stop ? "" : why.raw, stopped: stop });
      continue;
    }
    readCount++;
    const byId = await scanFlow(entry.metadata, { kind: "text", text: u.id }, { describe: noDescribe });
    const byName = await scanFlow(entry.metadata, { kind: "text", text: u.username }, { describe: noDescribe });
    entry.metadata = null; // not kept
    const all = [...byId.hits, ...byName.hits];
    if (all.length) hits.push({ ...flow, by: [...(byId.hits.length ? ["Id"] : []), ...(byName.hits.length ? ["username"] : [])], steps: stepWords(all) });
  }
  hits.sort((a, b) => (a.label || a.apiName).localeCompare(b.label || b.apiName));
  return { total: jobs.length, readCount, hits, unread, stopped };
}

/** Active case and lead assignment rules whose entries assign to this user. */
async function readAssignRules(api, u) {
  const nodes = await readMetadata(api, "AssignmentRules", ["Case", "Lead"]);
  const hits = [];
  let activeRules = 0;
  for (const node of nodes) {
    const object = node.children.find((c) => c.name === "fullName")?.text.trim() || "";
    for (const rule of parseAssignmentRules([node]).filter((r) => r.active)) {
      activeRules++;
      for (const e of rule.entries) {
        if (sameUsername(e.assignedTo, u.username) && (!e.assignedToType || /^user$/i.test(e.assignedToType))) hits.push({ object, rule: rule.name, n: e.n });
      }
    }
  }
  return { hits, activeRules };
}

/** Active case escalation rules: entries that reassign to this user, and entries that notify them. */
async function readEscalation(api, u) {
  const nodes = await readMetadata(api, "EscalationRules", ["Case"]);
  const hits = [];
  const notify = [];
  for (const rule of parseEscalationRules(nodes).filter((r) => r.active)) {
    for (const e of rule.entries) {
      if (e.actions.some((a) => sameUsername(a.assignedTo, u.username) && (!a.assignedToType || /^user$/i.test(a.assignedToType)))) hits.push({ rule: rule.name, n: e.n });
      if (e.actions.some((a) => sameUsername(a.notifyTo, u.username))) notify.push({ rule: rule.name, n: e.n });
    }
  }
  return { hits, notify };
}

// ---------- everything ----------

/** Read everything the page needs for one user. `user` is {id}; the user is read again first. Returns facts (schema "sf-leaver-check/1"). */
export async function readLeaverFacts(api, user, opts = {}) {
  const progress = opts.progress || (() => {});
  const shouldStop = opts.shouldStop || (() => false);
  const now = opts.now || new Date();
  if (!USER_ID.test(String(user?.id || ""))) throw new Error("That does not look like a user Id.");
  await useNewestVersion(api);
  const { records } = await api.query(userQuery(user.id));
  const r = records[0];
  if (!r) throw new Error("That user was not found in this org.");
  const u = { id: r.Id, name: r.Name || "", username: r.Username || "", isActive: r.IsActive === true, userType: r.UserType || "" };

  progress("Reading what depends on this person…");
  const parts = {};
  const quick = {
    cron: () => readCron(api, u), dashboards: () => readDashboards(api, u), oauth: () => readOauth(api, u), programs: () => readPrograms(api, u),
    approvals: () => readApprovals(api, u), emailServices: () => readEmailServices(api, u), authProviders: () => readAuthProviders(api, u),
    managees: () => readPeople(api, manageeQuery(u.id)), delegates: () => readPeople(api, delegateQuery(u.id)), queues: () => readQueues(api, u),
    sites: () => readSites(api, u), caseSettings: () => readCaseSettings(api, u),
    assignRules: () => readAssignRules(api, u), escalation: () => readEscalation(api, u),
    ...Object.fromEntries(RECORD_OBJECTS.map((o) => [countPartId(o.object), () => readCount(api, u, o)])),
  };
  // A few reads at a time, like the browser itself would allow (6 per host).
  const todo = Object.entries(quick);
  let next = 0;
  const worker = async () => {
    while (next < todo.length) {
      const [id, fn] = todo[next++];
      parts[id] = await part(shouldStop, fn);
    }
  };
  await Promise.all(Array.from({ length: MAX_IN_FLIGHT }, worker));

  progress("Looking inside the flows…");
  parts.flows = await part(shouldStop, () => readFlows(api, u, { progress, shouldStop }));

  return {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: api.apiVersion, versionListFailed: api.versionListFailed === true,
    user: u, stopped: shouldStop() === true, parts,
  };
}

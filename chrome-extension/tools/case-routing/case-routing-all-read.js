// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "See all case routing rules". Read-only: SELECT and describe through SfApi (every call is a GET), plus the one fixed,
// allow-listed Metadata API read in shared/metadata-read.js (AssignmentRules for Case). Nothing is written, nothing is stored.
// Each of the three parts fails softly: what cannot be read is named and the other parts still work.

import { chunk, soqlString } from "../../shared/sfconn.js";
import { readMetadata } from "../../shared/metadata-read.js";
import { describeFacts } from "../../shared/criteria.js";
import { ALL_SCHEMA } from "./case-routing-all-logic.js";
import { parseAssignmentRules, entryFields } from "./case-routing-logic.js";
import { readFlowsSettingOwner } from "./case-routing-read.js";

const IDENT = /^[A-Za-z][A-Za-z0-9_]*$/;
const ID_OK = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
const reasonOf = (e) => String(e?.reason || e?.message || e || "").replace(/\s+/g, " ").slice(0, 160);
const list = (xs) => xs.map(soqlString).join(", ");
const uniq = (xs) => [...new Set(xs.filter(Boolean))];
const lc = (x) => String(x ?? "").toLowerCase();

/** The email template of each entry of each rule, from the same answer the rules are parsed from: {lowercase rule name: [template per entry]}. */
export function templatesByRule(recordNodes) {
  const out = {};
  const text = (n) => (n ? n.text.trim() : "");
  for (const rec of recordNodes || []) {
    for (const r of (rec.children || []).filter((c) => c.name === "assignmentRule")) {
      const name = text(r.children.find((c) => c.name === "fullName"));
      out[lc(name)] = r.children.filter((c) => c.name === "ruleEntry").map((e) => text(e.children.find((c) => c.name === "template")));
    }
  }
  return out;
}

// ---------- 1. every case assignment rule ----------

export async function readAllAssignmentRules(api, warnings = []) {
  const out = { listRead: false, listError: "", rules: [], entriesRead: false, entriesError: "", parsed: [], describe: null, assignees: { users: {}, queues: {} } };
  try {
    const { records } = await api.query("SELECT Id, Name, Active FROM AssignmentRule WHERE SobjectType = 'Case'");
    out.rules = records.map((r) => ({ name: r.Name || "", active: !!r.Active }));
    out.listRead = true;
  } catch (e) {
    out.listError = reasonOf(e);
    warnings.push(`Assignment rule list: ${e?.message || e}`);
  }
  try {
    const nodes = await readMetadata(api, "AssignmentRules", ["Case"]);
    const templates = templatesByRule(nodes);
    const active = new Set(out.rules.filter((r) => r.active).map((r) => lc(r.name)));
    out.parsed = parseAssignmentRules(nodes).map((r) => ({
      ...r, active: r.active || active.has(lc(r.name)),
      entries: r.entries.map((e, i) => ({ ...e, template: templates[lc(r.name)]?.[i] || "" })),
    }));
    out.entriesRead = true;
  } catch (e) {
    out.entriesError = e?.reason || reasonOf(e);
    warnings.push(`Assignment rule entries: ${e?.message || e}`);
  }
  const entries = out.parsed.flatMap((r) => r.entries);
  if (!entries.length) return out;
  const wanted = entryFields(entries);
  if (wanted.length) {
    try { out.describe = describeFacts(await api.describe("Case"), wanted); } catch (e) { warnings.push(`Case field labels: ${reasonOf(e)}`); }
  }
  const users = uniq(entries.filter((e) => /^user$/i.test(e.assignedToType) || !e.assignedToType).map((e) => e.assignedTo)).filter((u) => u.length <= 120);
  const queues = uniq(entries.filter((e) => /^queue$/i.test(e.assignedToType)).map((e) => e.assignedTo)).filter((q) => IDENT.test(q));
  for (const part of chunk(users, 50)) {
    try {
      const { records } = await api.query(`SELECT Id, Username, Name, IsActive FROM User WHERE Username IN (${list(part)})`);
      for (const r of records) out.assignees.users[lc(r.Username)] = { id: r.Id, name: r.Name, active: !!r.IsActive };
    } catch (e) { warnings.push(`Users named in the rules: ${reasonOf(e)}`); }
  }
  for (const part of chunk(queues, 50)) {
    try {
      const { records } = await api.query(`SELECT Id, DeveloperName, Name FROM Group WHERE Type = 'Queue' AND DeveloperName IN (${list(part)})`);
      for (const r of records) out.assignees.queues[lc(r.DeveloperName)] = { id: r.Id, name: r.Name };
    } catch (e) { warnings.push(`Queues named in the rules: ${reasonOf(e)}`); }
  }
  return out;
}

// ---------- 3. Omni-Channel routing configurations ----------

export async function readOmniConfigs(api, warnings = []) {
  const out = { available: true, read: false, error: "", configs: [], queuesRead: false, queuesError: "", queues: [], caseQueuesRead: false, caseQueuesError: "" };
  try {
    const global = await api.describeGlobal();
    if (!(global.sobjects || []).some((s) => s.name === "QueueRoutingConfig")) return { ...out, available: false, read: true };
  } catch (e) {
    out.available = null;
    out.error = reasonOf(e);
    warnings.push(`Omni-Channel check: ${e?.message || e}`);
    return out;
  }
  try {
    const { records } = await api.query("SELECT Id, DeveloperName, MasterLabel, RoutingModel, RoutingPriority, CapacityWeight, CapacityPercentage, PushTimeout, OverflowAssigneeId FROM QueueRoutingConfig");
    out.configs = records.map((r) => ({
      id: r.Id, apiName: r.DeveloperName || "", label: r.MasterLabel || r.DeveloperName || "", model: r.RoutingModel || "", priority: r.RoutingPriority ?? null,
      weight: r.CapacityWeight ?? null, percentage: r.CapacityPercentage ?? null, pushTimeout: r.PushTimeout ?? null, overflowId: r.OverflowAssigneeId || "", overflow: null,
    }));
    out.read = true;
  } catch (e) {
    out.error = reasonOf(e);
    warnings.push(`Routing configurations: ${e?.message || e}`);
    return out;
  }
  try {
    const { records } = await api.query("SELECT Id, DeveloperName, Name, QueueRoutingConfigId FROM Group WHERE Type = 'Queue'");
    out.queues = records.map((r) => ({ id: r.Id, apiName: r.DeveloperName || "", name: r.Name || r.DeveloperName || "", configId: r.QueueRoutingConfigId || "", takesCases: null }));
    out.queuesRead = true;
  } catch (e) {
    out.queuesError = reasonOf(e);
    warnings.push(`Queues: ${e?.message || e}`);
  }
  if (out.queuesRead) {
    try {
      const { records } = await api.query("SELECT QueueId FROM QueueSobject WHERE SobjectType = 'Case'");
      const ids = new Set(records.map((r) => String(r.QueueId).slice(0, 15)));
      for (const q of out.queues) q.takesCases = ids.has(String(q.id).slice(0, 15));
      out.caseQueuesRead = true;
    } catch (e) {
      out.caseQueuesError = reasonOf(e);
      warnings.push(`Queues that take Cases: ${e?.message || e}`);
    }
  }
  // Who an overflow assignee is: a user or a queue, by Id.
  const ids = uniq(out.configs.map((c) => c.overflowId)).filter((i) => ID_OK.test(i));
  const names = {};
  for (const [obj, prefix] of [["User", "005"], ["Group", "00G"]]) {
    for (const part of chunk(ids.filter((i) => i.startsWith(prefix)), 100)) {
      try {
        const { records } = await api.query(`SELECT Id, Name FROM ${obj} WHERE Id IN (${list(part)})`);
        for (const r of records) names[String(r.Id).slice(0, 15)] = { name: r.Name, kind: obj === "User" ? "user" : "queue" };
      } catch (e) { warnings.push(`Overflow assignee names: ${reasonOf(e)}`); }
    }
  }
  for (const c of out.configs) c.overflow = c.overflowId ? names[c.overflowId.slice(0, 15)] || null : null;
  return out;
}

// ---------- all together ----------

/** Everything the page lists. The three parts run together; each fails softly. */
export async function readAllRouting(api, { cache, progress } = {}) {
  const warnings = [];
  const [rules, flows, omni] = await Promise.all([
    readAllAssignmentRules(api, warnings),
    readFlowsSettingOwner(api, { cache, progress }, warnings),
    readOmniConfigs(api, warnings),
  ]);
  return { schema: ALL_SCHEMA, rules, flows, omni, warnings };
}

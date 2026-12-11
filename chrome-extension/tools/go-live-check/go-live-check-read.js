// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "Did everything reach production?". Read-only: every call is a GET through SfApi (SOQL queries, one describe per
// object). Nothing is written to the org and nothing is stored. Each list is read on its own, so one that cannot be read
// (or is read only in part) never stops the rest: it comes back with a status and the reason, and the comparison
// then calls what it needs "not compared" instead of guessing.

import { useNewestVersion, soqlString, chunk } from "../../shared/sfconn.js";
import { readFlowList } from "../../shared/flows-read.js";
import {
  SCHEMA, ruleRow, fieldRow, flowRow, jobRows, norm, whyUnreadable, permissionObject, LISTS,
} from "./go-live-check-logic.js";

const fmt = (n) => Number(n).toLocaleString("en-US");

/**
 * Run a query and follow every page by hand (so the page can show progress and stop). The answer is complete only when the
 * number of rows read equals the total Salesforce announced. Returns {records, total, complete, stopped}.
 * `onPage(read, total)` is called after every page; `shouldStop()` is asked before every further page.
 */
export async function readPaged(api, soql, { tooling = false, onPage, shouldStop, each } = {}) {
  const svc = tooling ? "tooling/query" : "query";
  let page = await api.get(`/services/data/v${api.apiVersion}/${svc}/?q=${encodeURIComponent(soql)}`);
  const total = typeof page.totalSize === "number" ? page.totalSize : null;
  const records = [];
  let read = 0;
  let stopped = false;
  for (;;) {
    const got = page.records || [];
    read += got.length;
    if (each) each(got); else records.push(...got);
    onPage?.(read, total);
    if (page.done || !page.nextRecordsUrl) break;
    if (shouldStop?.()) { stopped = true; break; }
    page = await api.get(page.nextRecordsUrl);
  }
  return { records, total, read, complete: !stopped && (total === null || read === total), stopped };
}

const okList = (rows, extra = {}) => ({ status: "ok", rows, ...extra });
const partialList = (rows, reason, extra = {}) => ({ status: "partial", rows, reason, ...extra });
const failedList = (e) => { const w = whyUnreadable(e); return { status: "failed", rows: [], reason: w.reason, raw: w.raw }; };
const stoppedText = "It was stopped before it finished.";
const shortText = (read, total) => `Salesforce announced ${fmt(total)} rows but only ${fmt(read)} came back, so the list is incomplete.`;

/**
 * Read everything the comparison needs from one org. `progress(listId, text)` reports what is being read.
 * `onList(listId, list)` is called as soon as one list is finished, so a page can show the kinds that are ready while the
 * slow ones (the field access rows) are still being read; `onVersion(failed)` once the API version is known.
 * Returns {schema, lists: {flows, rules, jobs, fields, access, objects}, versionListFailed}.
 * Each list: {status: "ok" | "partial" | "failed", rows, reason?, raw?} (jobs also `excluded`, objects also `prefixes`,
 * fields: rows with `unknownObject` are those of objects Salesforce gives no name for).
 */
export async function readOrgFacts(api, { progress = () => {}, shouldStop = () => false, onList = () => {}, onVersion = () => {} } = {}) {
  await useNewestVersion(api); // before the first read: Salesforce leaves out rows about things newer than the version asked for
  onVersion(!!api.versionListFailed);
  const say = (id, text) => progress(id, text);

  const readFlows = async () => {
    say("flows", "Reading flows…");
    const defs = await readFlowList(api);
    let count = null;
    try { count = await api.count("SELECT COUNT() FROM FlowDefinitionView"); } catch { /* the count is only a cross-check */ }
    const rows = defs.map(flowRow);
    say("flows", `${fmt(rows.length)} flows read`);
    return count !== null && count !== defs.length ? partialList(rows, shortText(defs.length, count)) : okList(rows);
  };

  const readRules = async () => {
    say("rules", "Reading validation rules…");
    const r = await readPaged(api, "SELECT ValidationName, Active, NamespacePrefix, ManageableState, EntityDefinition.QualifiedApiName, EntityDefinition.Label FROM ValidationRule",
      { tooling: true, shouldStop, onPage: (n, t) => say("rules", `${fmt(n)}${t ? ` of ${fmt(t)}` : ""} validation rules read`) });
    const rows = r.records.map(ruleRow);
    return r.complete ? okList(rows) : partialList(rows, r.stopped ? stoppedText : shortText(r.read, r.total));
  };

  const readJobs = async () => {
    say("jobs", "Reading scheduled jobs…");
    const r = await readPaged(api, "SELECT CronJobDetail.Name, CronJobDetail.JobType, State, CronExpression FROM CronTrigger",
      { shouldStop, onPage: (n, t) => say("jobs", `${fmt(n)}${t ? ` of ${fmt(t)}` : ""} scheduled jobs read`) });
    const { rows, excluded } = jobRows(r.records);
    return r.complete ? okList(rows, { excluded }) : partialList(rows, r.stopped ? stoppedText : shortText(r.read, r.total), { excluded });
  };

  const readFields = async () => {
    say("fields", "Reading custom fields…");
    // Custom fields of objects Salesforce does not name here (EntityDefinition empty) are kept as rows with `unknownObject`: they are counted
    // and never matched. No attempt is made to find their object names: the names Salesforce gives for them are not usable.
    const rows = [];
    const r = await readPaged(api, "SELECT DeveloperName, NamespacePrefix, ManageableState, EntityDefinition.QualifiedApiName, EntityDefinition.Label FROM CustomField", {
      tooling: true, shouldStop,
      each: (got) => { for (const g of got) rows.push(fieldRow(g)); },
      onPage: (n, t) => say("fields", `${fmt(n)}${t ? ` of ${fmt(t)}` : ""} custom fields read`),
    });
    return r.complete ? okList(rows) : partialList(rows, r.stopped ? stoppedText : shortText(r.read, r.total));
  };

  const readAccess = async () => {
    say("access", "Reading field access settings (this is the slow one)…");
    const granted = new Set();
    const r = await readPaged(api, "SELECT Field FROM FieldPermissions WHERE PermissionsRead = true", {
      shouldStop,
      each: (got) => { for (const g of got) if (g.Field) granted.add(norm(g.Field)); },
      onPage: (n, t) => say("access", `${fmt(n)}${t ? ` of ${fmt(t)}` : ""} field access rows read`),
    });
    const rows = [...granted];
    return r.complete ? okList(rows, { rowsRead: r.read }) : partialList(rows, r.stopped ? stoppedText : shortText(r.read, r.total));
  };

  const readObjects = async () => {
    say("objects", "Reading the list of objects…");
    const g = await api.describeGlobal();
    const prefixes = {}; // key prefix -> label: tells what kind of record an Id belongs to (used to say what a scheduled job's name is)
    for (const s of g.sobjects || []) if (s.keyPrefix && s.label && !prefixes[s.keyPrefix]) prefixes[s.keyPrefix] = s.label;
    return okList((g.sobjects || []).map((s) => norm(s.name)), { prefixes });
  };

  const steps = { flows: readFlows, rules: readRules, jobs: readJobs, fields: readFields, access: readAccess, objects: readObjects };
  const lists = {};
  await Promise.all(Object.entries(steps).map(async ([id, fn]) => {
    try {
      lists[id] = await fn();
    } catch (e) {
      lists[id] = failedList(e);
      say(id, `${LISTS[id]} could not be read`);
    }
    onList(id, lists[id]);
  }));
  return { schema: SCHEMA, lists, versionListFailed: !!api.versionListFailed };
}

/**
 * For the fields that exist in both orgs and are readable in "from" but not in "to": can the field have access settings at all?
 * Salesforce says so itself, per field, in the object's describe: `permissionable` is false for required fields,
 * master-detail fields and the like. Returns Map(key -> true | false | null); null = could not be told (the object could not be
 * described, or the field is not in the describe). Custom fields of activities are described through Task.
 * `why` (optional Map) is filled with key -> "object" (the object could not be described) "field" (the describe does not list the field) or "stopped" (it was stopped before this field).
 */
export async function readPermissionable(api, candidates, { shouldStop = () => false, progress = () => {}, why = null } = {}) {
  const out = new Map();
  const byObject = new Map();
  for (const c of candidates) {
    const o = permissionObject(c.object);
    if (!byObject.has(o)) byObject.set(o, []);
    byObject.get(o).push(c);
  }
  const objs = [...byObject.keys()];
  let done = 0;
  let next = 0;
  const worker = async () => {
    while (next < objs.length && !shouldStop()) {
      const o = objs[next++];
      let fields = null;
      try {
        fields = new Map(((await api.describe(o)).fields || []).map((f) => [norm(f.name), f.permissionable]));
      } catch { /* every field of this object stays "not known" */ }
      for (const c of byObject.get(o)) {
        const p = fields ? fields.get(norm(c.apiName)) : undefined;
        out.set(c.key, typeof p === "boolean" ? p : null);
        if (typeof p !== "boolean") why?.set(c.key, fields ? "field" : "object");
      }
      progress(++done, objs.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, objs.length) }, worker));
  for (const c of candidates) if (!out.has(c.key)) { out.set(c.key, null); why?.set(c.key, "stopped"); }
  return out;
}

/**
 * The labels of custom fields (what people see in Setup), for the fields that are listed as differences. One FieldDefinition
 * query per object and 80 names. Soft: a query that fails just leaves those fields with their API names.
 * `fields` is [{key, object, apiName}]. Returns Map(key -> label).
 */
export async function readFieldLabels(api, fields, { shouldStop = () => false } = {}) {
  const out = new Map();
  const byObject = new Map();
  for (const f of fields) {
    if (!f.object) continue;
    if (!byObject.has(f.object)) byObject.set(f.object, []);
    byObject.get(f.object).push(f);
  }
  const jobs = [];
  for (const [object, list] of byObject) for (const part of chunk(list, 80)) jobs.push({ object, part });
  let next = 0;
  const worker = async () => {
    while (next < jobs.length && !shouldStop()) {
      const { object, part } = jobs[next++];
      try {
        const names = part.map((f) => soqlString(f.apiName)).join(", ");
        const { records } = await api.query(`SELECT QualifiedApiName, Label FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = ${soqlString(object)} AND QualifiedApiName IN (${names})`);
        const want = new Map(part.map((f) => [norm(f.apiName), f.key]));
        for (const r of records) if (r.Label && want.has(norm(r.QualifiedApiName))) out.set(want.get(norm(r.QualifiedApiName)), r.Label);
      } catch { /* the API name stays */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker));
  return out;
}

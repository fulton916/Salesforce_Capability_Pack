// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Did everything reach production?": the comparison of two orgs after a go-live. Pure: no browser or network APIs.
//
// Everything is matched by API name (with the namespace), never by Id, and case does not matter (Salesforce API names do
// not either). A list that could not be read in an org, or was read only in part, is never turned into a difference:
// the kinds that need it are "not compared" and say why.

import { orgSideNames, sameOrg, SAME_ORG_TEXT } from "../../shared/orgs-logic.js";
import { toCsv } from "../../shared/csv.js";

export const SCHEMA = "sf-go-live/1";
export { SAME_ORG_TEXT, sameOrg };

/** The five kinds of difference, in the order they are listed. `needs` names the lists (read per org) a kind depends on. */
export const KINDS = [
  { id: "flows", title: "Flows", needs: ["flows"], what: "Flow" },
  { id: "rules", title: "Validation rules", needs: ["rules"], what: "Validation rule" },
  { id: "jobs", title: "Scheduled jobs", needs: ["jobs"], waits: ["objects"], what: "Scheduled job" },
  { id: "fieldsMissing", title: "Custom fields that are missing", needs: ["fields"], waits: ["objects"], what: "Custom field" },
  { id: "fieldsAccess", title: "Custom fields nobody can read", needs: ["fields", "access"], what: "Custom field" },
];
export const KIND_IDS = KINDS.map((k) => k.id);
export const kindOf = (id) => KINDS.find((k) => k.id === id);

/** The lists read for each org, with their plain names (used in "not compared" reasons). */
export const LISTS = {
  flows: "the list of flows",
  rules: "the list of validation rules",
  jobs: "the list of scheduled jobs",
  fields: "the list of custom fields",
  access: "the field access settings (which profiles and permission sets can read which field)",
  objects: "the list of objects",
};

// ---------- matching ----------

/** The lowercase matching key of a name. API names are not case sensitive. */
export const norm = (s) => String(s ?? "").trim().toLowerCase();
/** The full API name: the namespace prefix, two underscores, then the name. A name that already has the prefix is kept. */
export function fullName(namespace, name) {
  const n = String(name ?? "");
  const ns = String(namespace || "");
  if (!ns || norm(n).startsWith(`${norm(ns)}__`)) return n;
  return `${ns}__${n}`;
}

// ---------- scheduled jobs: which can be matched ----------
//
// Seen in two sandboxes (CronTrigger with CronJobDetail.JobType), counts only. What is known is what the NAME looks like:
//   type 7: scheduled Apex, a name a person gave it (for example "Nightly Cleanup")           -> compared
//   a name that is a generated code (a UUID), a record Id (01Z... is the key prefix of a Dashboard, read from the org's own
//        object list), or flow_<Id>_<number> (scheduled flows)                                  -> left out, and said so by that look
//   everything else (types 5 6 E G K o q s | and names that are words): left out as "other scheduled jobs whose names cannot be
//        matched between orgs". Type 5 and 6 are NOT assumed to be reporting snapshots or anything else: not proven.
// A job can only be matched when its name is the same in both orgs for a reason: a person chose it. Only the types
// that carry a name a person chose are compared; a type this page has not seen is left out too (and counted).
export const COMPARED_JOB_TYPES = new Set(["7"]);
const GENERATED_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i; // a UUID
const ID_NAME = /^[0-9][0-9A-Za-z]{2}[0-9A-Za-z]{12}(?:[0-9A-Za-z]{3})?$/; // a 15 or 18 character Salesforce Id
const FLOW_JOB_NAME = /^flow_[0-9A-Za-z]{15}(?:[0-9A-Za-z]{3})?_\d+$/; // seen: a scheduled flow, named flow_<Id of a flow version>_<number>
/** What the name of a job looks like: "uuid", "flowid", "id:<3 character key prefix>", "blank" or "plain". Only the look of the name, no meaning. */
export function jobNameShape(name) {
  const n = String(name ?? "").trim();
  if (!n) return "blank";
  if (GENERATED_NAME.test(n)) return "uuid";
  if (FLOW_JOB_NAME.test(n)) return "flowid";
  if (ID_NAME.test(n)) return `id:${n.slice(0, 3)}`;
  return "plain";
}
/** null when the job can be compared; "type" or "name" when it is left out (and why). */
export function jobExclusion(name, jobType) {
  if (!COMPARED_JOB_TYPES.has(String(jobType))) return "type";
  const shape = jobNameShape(name);
  return shape === "plain" ? null : "name";
}
/** The group a left-out job is counted in: its name shape when that tells something ("uuid", "flowid", "id:01Z"), otherwise "other". */
export const jobGroupKey = (name) => { const s = jobNameShape(name); return s === "plain" || s === "blank" ? "other" : s; };
/** Plain words for a group of left-out jobs. `prefixes` maps a 3 character key prefix to an object label (from the org's own object list).
 *  Only what is known is named; everything else is "other scheduled jobs whose names cannot be matched between orgs". */
export function jobGroupWords(key, count, prefixes = {}) {
  const n = Number(count).toLocaleString("en-US");
  const one = Number(count) === 1;
  if (key === "uuid") return `${n} with a generated name (a long code)`;
  if (key === "flowid") return `${n} with a name like flow_<Id>_<number> (the Id differs in every org)`;
  if (key.startsWith("id:")) {
    const label = prefixes?.[key.slice(3)];
    return label ? `${n} named by the Id of a ${label}` : `${n} named by a record Id (starting ${key.slice(3)})`;
  }
  return `${n} other scheduled ${one ? "job whose name cannot" : "jobs whose names cannot"} be matched between orgs`;
}
export const LIVE_STATES = new Set(["WAITING", "ACQUIRED", "EXECUTING", "BLOCKED"]);
const stateRank = (s) => (LIVE_STATES.has(s) ? 0 : /^PAUSED/.test(s) ? 1 : 2);
/** How a job state reads in a sentence. */
export function stateWords(s) {
  switch (s) {
    case "PAUSED": case "PAUSED_BLOCKED": return "paused";
    case "COMPLETE": return "finished and will not run again";
    case "ERROR": return "stopped with an error";
    case "DELETED": return "deleted";
    default: return `in the state ${s || "unknown"}`;
  }
}

// ---------- reading helpers (pure parts) ----------

/** The namespace of an API name like `ns__Thing__c` (three parts split by two underscores); "" when it has none. */
export const objectNamespace = (name) => { const p = String(name ?? "").split("__"); return p.length >= 3 && p[0] ? p[0] : ""; };

/** One ValidationRule record (Tooling API) as a row. */
export function ruleRow(r) {
  const object = r.EntityDefinition?.QualifiedApiName || "";
  const name = fullName(r.NamespacePrefix, r.ValidationName);
  return {
    key: `${norm(object)}.${norm(name)}`, object, objectLabel: r.EntityDefinition?.Label || object, name,
    active: r.Active === true, managed: r.ManageableState === "installed", ns: r.NamespacePrefix || "",
  };
}
/** One CustomField record (Tooling API) as a row. DeveloperName has no `__c`; the full API name does. */
export function fieldRow(r) {
  const object = r.EntityDefinition?.QualifiedApiName || "";
  const apiName = `${fullName(r.NamespacePrefix, r.DeveloperName)}__c`;
  return {
    key: `${norm(object)}.${norm(apiName)}`, object, objectLabel: r.EntityDefinition?.Label || object, apiName,
    managed: r.ManageableState === "installed", ns: r.NamespacePrefix || "", unknownObject: !object,
  };
}
/** One FlowDefinitionView row from `readFlowList` as a row. The API name has no namespace; the key adds it. */
export function flowRow(f) {
  const apiName = fullName(f.namespace, f.apiName);
  return { key: norm(apiName), apiName, label: f.label || f.apiName, isActive: f.isActive === true, managed: !!f.managed, ns: f.namespace || "", processType: f.processType || "" };
}
/** The name of a job without a generated number at its end. Some jobs are scheduled again with a new name that ends in a
 *  timestamp (for example `Nightly_1796955422381`): the number differs in every org. Only a separator (underscore, hyphen or space)
 *  followed by 10 or more digits at the very end is taken off, and only when something is left. Anything else is the name as it is. */
export function jobBaseName(name) {
  const n = String(name ?? "").trim();
  const base = n.replace(/[_\- ]\d{10,}$/, "").trim();
  return base ? base : n;
}
/** CronTrigger records to rows plus counts of what is left out (`groups`: how many of each look, see `jobGroupWords`).
 *  One row per job name WITHOUT its generated number (see `jobBaseName`), lowercase. Several jobs of one org can share a name:
 *  the row keeps every state (`states`), so the comparison can compare how many are alive and never pairs one job with another by guess.
 *  `state` is the most alive of them. `stripped` is true when a generated number was taken off a name. */
export function jobRows(records) {
  const by = new Map();
  const excluded = { type: 0, name: 0, total: 0, groups: {} };
  for (const r of records || []) {
    const name = r.CronJobDetail?.Name ?? "";
    const jobType = r.CronJobDetail?.JobType ?? "";
    const why = jobExclusion(name, jobType);
    if (why) {
      excluded[why]++;
      excluded.total++;
      const g = jobGroupKey(name);
      excluded.groups[g] = (excluded.groups[g] || 0) + 1;
      continue;
    }
    const full = String(name).trim();
    const base = jobBaseName(full);
    const key = norm(base);
    const state = String(r.State || "");
    const old = by.get(key);
    if (!old) {
      by.set(key, { key, name: base, jobType: String(jobType), state, cron: r.CronExpression || "", states: [state], stripped: base !== full });
      continue;
    }
    old.states.push(state);
    if (base !== full) old.stripped = true;
    if (stateRank(state) < stateRank(old.state)) { old.state = state; old.cron = r.CronExpression || ""; }
  }
  return { rows: [...by.values()], excluded };
}
/** How many jobs of a row are alive (a row from an older sample has no `states`: it counts as the one job its `state` says). */
export const aliveCount = (row) => (Array.isArray(row?.states) ? row.states : [row?.state || ""]).filter((s) => stateRank(s) === 0).length;
/** The sentence that says how jobs with a generated number at the end of their name are matched. Shown on the page and in the docs. */
export const JOBS_MATCHED = "Scheduled jobs whose name ends in a generated number (for example Name_1796955422381) are matched by the name without that number, and only when the rest of the name is the same. If one org has several jobs with the same name, only how many of them are scheduled is compared, never which one is which.";
/** The granted-field lookup key of an object and a field. FieldPermissions names Task and Event; custom fields live on "Activity". */
export const grantKey = (object, apiName) => `${norm(object)}.${norm(apiName)}`;
export function isGranted(set, object, apiName) {
  if (norm(object) === "activity") return set.has(grantKey("task", apiName)) || set.has(grantKey("event", apiName));
  return set.has(grantKey(object, apiName));
}
/** The object a field's access settings are read from (for the "can this field have access settings at all?" check). */
export const permissionObject = (object) => (norm(object) === "activity" ? "Task" : object);

// ---------- the comparison ----------

const okList = (l) => !!l && l.status === "ok" && Array.isArray(l.rows);
const listOf = (facts, id) => facts?.lists?.[id];
const mapBy = (rows) => new Map((rows || []).map((r) => [r.key, r]));
const byLabel = (a, b) => String(a.label).localeCompare(String(b.label)) || String(a.api).localeCompare(String(b.api));
const fmt = (n) => Number(n).toLocaleString("en-US");
export const plural = (n, one, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;

// Groups that the long field lists are sorted into. `rank` orders them: whole objects first, then one group per object,
// then one per installed package, then the fields that could not be checked.
const OBJECTS_GROUP = { id: "objects", title: "Objects that are missing as a whole", rank: 0 };
const UNCHECKED_GROUP = { id: "unchecked", title: "Could not be checked", rank: 3 };
const objectGroup = (object, label) => ({ id: `obj:${norm(object)}`, title: label && label !== object ? `${label} (${object})` : object, rank: 1 });
const packageGroup = (ns) => ({ id: `pkg:${norm(ns) || "?"}`, title: ns ? `Installed package ${ns}` : "Installed packages (the namespace is not shown)", rank: 2 });
const packageText = (ns) => (ns ? `the installed package "${ns}"` : "the installed package it comes from");
const installFix = (ns, who, after) => `Install or upgrade ${packageText(ns)} in ${who} (Setup > Installed Packages shows what is installed there). It is not something to deploy by hand.${after ? ` ${after}` : ""}`;

/** The fields that exist in both orgs and that some profile or permission set can read in `from` but none can in `to`.
 *  The page asks `to` whether each of these can have access settings at all, then passes the answers to `compareOrgs`. */
export function accessCandidates(from, to) {
  const fF = listOf(from, "fields");
  const tF = listOf(to, "fields");
  const fA = listOf(from, "access");
  const tA = listOf(to, "access");
  if (!okList(fF) || !okList(tF) || !okList(fA) || !okList(tA)) return [];
  const fromGranted = new Set(fA.rows);
  const toGranted = new Set(tA.rows);
  const inTo = mapBy(tF.rows);
  const out = [];
  for (const f of fF.rows) {
    const t = inTo.get(f.key);
    if (!t || f.unknownObject) continue;
    if (isGranted(fromGranted, f.object, f.apiName) && !isGranted(toGranted, t.object, t.apiName)) out.push({ key: f.key, object: t.object, apiName: t.apiName });
  }
  return out;
}

/** Why a kind was not (fully) compared, from the lists it needs: {text, pending, pendingLists}. `text` is "" when all are fine.
 *  While `reading` is true, a list that has not arrived yet is "pending", not "not read". */
function whyNot(kind, from, to, names, reading) {
  const parts = [];
  const pendingLists = [];
  for (const [side, facts] of [["from", from], ["to", to]]) {
    for (const id of kind.needs) {
      const l = listOf(facts, id);
      if (l === undefined && reading) { pendingLists.push(`${LISTS[id] || id} in ${names[side]}`); continue; }
      if (okList(l)) continue;
      const why = l?.reason || "It was not read.";
      parts.push(`${names[side]}: ${LISTS[id] || id} could not be used. ${why}`);
    }
    for (const id of kind.waits || []) if (reading && listOf(facts, id) === undefined) pendingLists.push(`${LISTS[id] || id} in ${names[side]}`);
  }
  return { text: parts.join(" "), pending: !parts.length && pendingLists.length > 0, pendingLists };
}

/** The sentence about left-out scheduled jobs, with what each group is where that is known. */
function jobsNote(N, from, to) {
  const sides = [[N.from, from], [N.to, to]].map(([who, f]) => ({ who, e: listOf(f, "jobs")?.excluded, prefixes: listOf(f, "objects")?.prefixes || {} })).filter((x) => x.e?.total);
  if (!sides.length) return "";
  const head = `Scheduled jobs not compared: ${sides.map((x) => `${fmt(x.e.total)} in ${x.who}`).join(" and ")}.`;
  const detail = sides.map((x) => {
    const g = x.e.groups && Object.keys(x.e.groups).length ? x.e.groups : { other: x.e.total };
    const keys = Object.keys(g).sort((a, b) => (a === "other") - (b === "other") || a.localeCompare(b));
    return `In ${x.who}: ${keys.map((k) => jobGroupWords(k, g[k], x.prefixes)).join("; ")}.`;
  }).join(" ");
  return `${head} ${detail}`;
}

/**
 * Compare two orgs. `from` and `to` are the facts of each org (`{org, lists: {flows, rules, jobs, fields, access, objects}}`;
 * each list `{status: "ok"|"failed"|"partial", rows, reason, raw}`), `fromOrg`/`toOrg` are `{name, host}` for naming.
 * `permissionable` is a Map (key -> true | false | null) for `accessCandidates`: true/false = the answer from `to`, null or missing = not known;
 * `permissionWhy` is a Map (key -> "object" | "field" | "stopped") saying why a field could not be checked.
 * `reading` is true while some lists have not arrived: a kind that needs them is `reading` (no rows, never an all-clear);
 * `permissionPending` is true while the "can it have access settings" answers are still coming.
 * Returns {names, kinds: [{id, title, state: "compared"|"partial"|"notCompared"|"reading", reason, rows, total}], notes, caveats, reading,
 * unnamed ({from, to, ...}: custom fields of objects Salesforce does not name to this page, counted per org, not compared), fieldsNotCompared ({n, total, who}: the "from" count), objectsUnread (names of orgs whose object list could not be read)}.
 * A difference row is {id, kind, key, label, api, object, tags, problem, fix, code, group?, unchecked?, fieldCount?, fieldNames?}.
 */
export function compareOrgs(from, to, { fromOrg = from?.org, toOrg = to?.org, permissionable = new Map(), permissionWhy = new Map(), reading = false, permissionPending = false } = {}) {
  if (sameOrg(fromOrg?.id, toOrg?.id)) throw new Error(SAME_ORG_TEXT);
  const names = orgSideNames(fromOrg || { name: "the first org" }, toOrg || { name: "the second org" });
  const N = { from: names.a, to: names.b };
  const notes = [];
  const caveats = [];
  const kinds = [];
  let unnamed = null;
  const row = (kind, key, label, api, object, tags, code, problem, fix, extra = {}) => ({ id: `${kind}|${key}`, kind, key, label, api, object, tags, code, problem, fix, ...extra });
  const packageTag = (r) => (r.managed ? ["From an installed package"] : []);

  for (const kind of KINDS) {
    const k = { id: kind.id, title: kind.title, state: "compared", reason: "", rows: [], total: 0 };
    kinds.push(k);
    const why = whyNot(kind, from, to, N, reading);
    if (why.text) { k.state = "notCompared"; k.reason = why.text; continue; }
    if (why.pending) { k.state = "reading"; k.reason = `Still being read: ${why.pendingLists.join("; ")}.`; continue; }
    const fl = (id, side) => (side === "from" ? from : to).lists[id];

    if (kind.id === "flows") {
      const inTo = mapBy(fl("flows", "to").rows);
      let off = 0;
      for (const f of fl("flows", "from").rows) {
        if (!f.isActive) { off++; continue; }
        const t = inTo.get(f.key);
        if (!t) {
          k.rows.push(row("flows", f.key, f.label, f.apiName, "", packageTag(f), "missing",
            `Active in ${N.from}, but there is no such flow in ${N.to}.`,
            f.managed ? installFix(f.ns, N.to, "Then open Setup > Flows there and check that the flow is active.")
              : `Deploy the flow to ${N.to}, then open Setup > Flows there and activate it.`));
        } else if (!t.isActive) {
          k.rows.push(row("flows", f.key, f.label, f.apiName, "", packageTag(f), "inactive",
            `Active in ${N.from}. In ${N.to} it is there but not active (a draft, or switched off).`,
            `In ${N.to}, open Setup > Flows, open this flow and click Activate.`));
        }
      }
      if (off) notes.push(`Flows not compared because they are not active in ${N.from} (drafts and flows switched off there): ${fmt(off)} of ${fmt(fl("flows", "from").rows.length)}.`);
    } else if (kind.id === "rules") {
      const inTo = mapBy(fl("rules", "to").rows);
      let off = 0;
      for (const r of fl("rules", "from").rows) {
        if (!r.active) { off++; continue; } // the same rule as for flows: what is not active in "from" is left out, and counted
        const t = inTo.get(r.key);
        const where = `${r.objectLabel || r.object}`;
        if (!t) {
          k.rows.push(row("rules", r.key, r.name, r.name, r.object, packageTag(r), "missing",
            `The rule on ${where} is in ${N.from}, but not in ${N.to}.`,
            r.managed ? installFix(r.ns, N.to, `Then check the rule in Setup > Object Manager > ${where} > Validation Rules.`)
              : `Deploy the rule to ${N.to}. Check it afterwards in Setup > Object Manager > ${where} > Validation Rules.`));
        } else if (!t.active) {
          k.rows.push(row("rules", r.key, r.name, r.name, r.object, packageTag(r), "off",
            `Active in ${N.from}. In ${N.to} the rule is there but switched off.`,
            `In ${N.to}, go to Setup > Object Manager > ${where} > Validation Rules, open the rule, tick Active and save.`));
        }
      }
      if (off) notes.push(`Validation rules not compared because they are switched off in ${N.from}: ${fmt(off)} of ${fmt(fl("rules", "from").rows.length)}.`);
    } else if (kind.id === "jobs") {
      const inTo = mapBy(fl("jobs", "to").rows);
      const matchedByBase = fl("jobs", "from").rows.filter((j) => j.stripped).length + fl("jobs", "to").rows.filter((j) => j.stripped).length;
      const tag = (j, t) => (j.stripped || t?.stripped ? ["Matched without the generated number at the end of its name"] : []);
      for (const j of fl("jobs", "from").rows) {
        const nFrom = aliveCount(j); // only what is scheduled and alive in "from"
        if (!nFrom) continue;
        const t = inTo.get(j.key);
        const nTo = t ? aliveCount(t) : 0;
        const same = j.stripped || t?.stripped ? " The name ends in a generated number, so it is matched without it." : "";
        if (!t) {
          k.rows.push(row("jobs", j.key, j.name, j.name, "", tag(j, t), "missing",
            `Scheduled in ${N.from}, but not scheduled in ${N.to}.${same}`,
            `Schedule it again in ${N.to} with the same job name (Setup > Apex Classes > Schedule Apex, or the code your team uses). Check it in Setup > Scheduled Jobs.`));
        } else if (!nTo) {
          k.rows.push(row("jobs", j.key, j.name, j.name, "", tag(j, t), stateRank(t.state) === 1 ? "paused" : "ended",
            `Scheduled in ${N.from}. In ${N.to} the job is there, but it is ${stateWords(t.state)}.${same}`,
            `Open Setup > Scheduled Jobs in ${N.to}. If it should run, schedule it again with the same job name.`));
        } else if (nTo < nFrom) {
          k.rows.push(row("jobs", j.key, j.name, j.name, "", tag(j, t), "fewer",
            `${plural(nFrom, "job")} with this name ${nFrom === 1 ? "is" : "are"} scheduled in ${N.from}, but only ${fmt(nTo)} in ${N.to}. The page compares how many, not which one is which.${same}`,
            `Open Setup > Scheduled Jobs in ${N.to} and schedule the missing ${nFrom - nTo === 1 ? "job" : "jobs"} again with the same job name.`));
        }
      }
      if (matchedByBase) notes.push(`${plural(matchedByBase, "scheduled job name")} end${matchedByBase === 1 ? "s" : ""} in a generated number and ${matchedByBase === 1 ? "was" : "were"} matched without it in this run.`);
      const note = jobsNote(N, from, to);
      if (note) notes.push(note);
    } else if (kind.id === "fieldsMissing") {
      const fromRows = fl("fields", "from").rows;
      const toRows = fl("fields", "to").rows;
      const inTo = mapBy(toRows);
      const toObjectNames = new Set(toRows.filter((r) => !r.unknownObject).map((r) => norm(r.object)));
      const objList = okList(fl("objects", "to")) ? new Set(fl("objects", "to").rows) : null;
      // "The whole object is missing" is said only when it is known: the object list of "to" does not have it and no field of "to" is on it.
      // Without the object list of "to" it is never said.
      const wholeMissing = (r) => !!objList && !objList.has(norm(r.object)) && !toObjectNames.has(norm(r.object));
      const byObject = new Map();
      let unlisted = 0;
      for (const f of fromRows) {
        if (f.unknownObject || inTo.has(f.key)) continue;
        if (wholeMissing(f)) {
          const o = byObject.get(norm(f.object)) || { object: f.object, label: f.objectLabel || f.object, fields: [], managed: false, ns: "" };
          o.fields.push(f.apiName);
          if (f.managed) o.managed = true;
          if (f.ns && !o.ns) o.ns = f.ns;
          byObject.set(norm(f.object), o);
          continue;
        }
        if (!objList) unlisted++;
        const ns = f.managed ? (f.ns || objectNamespace(f.object)) : "";
        const where = f.objectLabel || f.object;
        k.rows.push(row("fieldsMissing", f.key, f.apiName, f.apiName, f.object, packageTag(f), "missing",
          `The field on ${where} is in ${N.from}, but not in ${N.to}.`,
          f.managed ? installFix(ns, N.to, "Then give profiles or permission sets access to the field.")
            : `Deploy the field to ${N.to}, then give profiles or permission sets access to it.`,
          { group: f.managed ? packageGroup(ns) : objectGroup(f.object, f.objectLabel), ns }));
      }
      for (const o of byObject.values()) {
        const pkg = o.managed || !!objectNamespace(o.object);
        const ns = pkg ? (o.ns || objectNamespace(o.object)) : "";
        o.fields.sort((a, b) => a.localeCompare(b));
        k.rows.push(row("fieldsMissing", `object:${norm(o.object)}`, o.label, o.object, o.object, pkg ? ["From an installed package"] : [], "objectMissing",
          `The object ${o.label === o.object ? o.object : `${o.label} (${o.object})`} is in ${N.from}, but not in ${N.to}. It has ${plural(o.fields.length, "custom field")} in ${N.from}; they are listed under the object.`,
          pkg ? installFix(ns, N.to, "Then give profiles or permission sets access to its fields.")
            : `Deploy the object with its ${plural(o.fields.length, "custom field")} to ${N.to}, then give profiles or permission sets access to the fields.`,
          { group: pkg ? packageGroup(ns) : OBJECTS_GROUP, ns, fieldCount: o.fields.length, fieldNames: o.fields }));
      }
      if (unlisted) notes.push(`The list of objects could not be used in ${N.to}, so the page cannot say which of the ${fmt(unlisted)} missing custom fields below belong to an object that is missing as a whole. They are listed one by one.`);
      // Fields of objects Salesforce does not name to this page are not compared. Counted per org; said once (in the verdict).
      const fromUnnamed = fromRows.filter((r) => r.unknownObject).length;
      const toUnnamed = toRows.filter((r) => r.unknownObject).length;
      if (fromUnnamed || toUnnamed) unnamed = { from: fromUnnamed, to: toUnnamed, fromTotal: fromRows.length, toTotal: toRows.length, fromWho: N.from, toWho: N.to };
    } else if (kind.id === "fieldsAccess") {
      const cands = accessCandidates(from, to);
      if (cands.length && permissionPending) { k.state = "reading"; k.reason = "Still being read: which of these custom fields can have access settings at all."; continue; }
      const inTo = mapBy(fl("fields", "to").rows);
      const fromBy = mapBy(fl("fields", "from").rows);
      let cannot = 0;
      let unknown = 0;
      for (const c of cands) {
        const p = permissionable.get(c.key);
        if (p === false) { cannot++; continue; } // master-detail, required and similar fields have no access settings: not a difference
        const t = inTo.get(c.key);
        const f = fromBy.get(c.key);
        const where = t.objectLabel || t.object;
        const ns = f.managed ? (f.ns || objectNamespace(t.object)) : "";
        const grp = f.managed ? packageGroup(ns) : objectGroup(t.object, t.objectLabel);
        if (p !== true) {
          unknown++;
          const w = permissionWhy.get(c.key);
          const whyNo = w === "object" ? `${N.to} would not describe the object ${where}, so the page cannot tell whether this field can have access settings.`
            : w === "stopped" ? "The check was stopped before it reached this field, so the page cannot tell whether it can have access settings."
              : `${N.to}'s description of ${where} does not list this field, so the page cannot tell whether it can have access settings.`;
          k.rows.push(row("fieldsAccess", c.key, t.apiName, t.apiName, t.object, packageTag(f), "unchecked",
            `Could not be checked. The field on ${where} is in both orgs. In ${N.from} some profile or permission set can read it, in ${N.to} none can. ${whyNo} It may be hidden from the person who ran this page, so this is not a finding that nobody can read it, and not a finding that somebody can.`,
            `In ${N.to}, open Setup > Object Manager > ${where} > Fields & Relationships and look at the field, or run this page as someone who can see it.`,
            { group: UNCHECKED_GROUP, ns, unchecked: true }));
          continue;
        }
        k.rows.push(row("fieldsAccess", c.key, t.apiName, t.apiName, t.object, packageTag(f), "noAccess",
          `The field on ${where} is in both orgs. In ${N.from} some profile or permission set can read it. In ${N.to} none can.`,
          `In ${N.to}, go to Setup > Object Manager > ${where} > Fields & Relationships, open the field and click Set Field-Level Security. Or add it to a permission set with Read access.`,
          { group: grp, ns }));
      }
      if (cannot) notes.push(`${cannot} custom field(s) were left out of "Custom fields nobody can read" because Salesforce does not let them have access settings (for example required fields and master-detail fields).`);
      if (unknown) {
        k.state = "partial";
        k.reason = `${unknown} custom field(s) could not be checked for whether they can have access settings in ${N.to}. They are listed by name under "Could not be checked", and none of them is counted as a difference.`;
      }
    }
    k.rows.sort(byLabel);
    k.total = k.rows.length;
  }

  for (const [side, facts] of [["from", from], ["to", to]]) {
    if (facts?.versionListFailed) {
      caveats.push(`${N[side]} did not say which Salesforce version it offers, so it was read at an older one. Rows about the newest features may be missing. Reload the page to try again.`);
    }
  }
  // The list of objects is read in each org. One that could not be read is an unread part: it is named in the verdict, never an all-clear.
  const objFailed = [["from", from], ["to", to]].filter(([, f]) => listOf(f, "objects") && !okList(listOf(f, "objects")));
  const objectsUnread = objFailed.map(([s]) => N[s]);
  if (objFailed.length) {
    notes.push(`The list of objects could not be read in ${objFailed.map(([s]) => N[s]).join(" and ")}. What is lost: the page cannot say that a whole object is missing, so missing custom fields are listed one by one (except objects whose names were found through the field list).`);
  }
  return { names: N, kinds, notes, caveats, reading: kinds.some((k) => k.state === "reading"), unnamed, fieldsNotCompared: unnamed?.from ? { n: unnamed.from, total: unnamed.fromTotal, who: unnamed.fromWho } : null, objectsUnread, fromHost: fromOrg?.host || "", toHost: toOrg?.host || "" };
}

/** Put the labels people know from Setup on the field rows (`labels` is a Map of row key -> label). The API name stays in `api`.
 *  Returns the same result. A field with no label keeps its API name. Rows of a whole missing object keep the object's label. */
export function withFieldLabels(result, labels) {
  for (const k of result.kinds) {
    if (k.id !== "fieldsMissing" && k.id !== "fieldsAccess") continue;
    for (const r of k.rows) if (r.code !== "objectMissing" && labels?.get(r.key)) r.label = labels.get(r.key);
    k.rows.sort(byLabel);
  }
  return result;
}

/** The one sentence about custom fields of objects Salesforce does not name to this page. Said once at the top of the page (and once in the file). "often": not proven. */
export const unnamedFieldsText = (n) => `${fmt(n)} custom ${n === 1 ? "field belongs" : "fields belong"} to objects Salesforce does not name to this page (often Data Cloud objects), so ${n === 1 ? "it was" : "they were"} not compared.`;
export const JOBS_LEFT_OUT = "Scheduled reports and dashboard refreshes that the admin set up are not compared. The other scheduled jobs are left out because their names cannot be matched between orgs.";
/** What the read table says for a list that is done. Scheduled jobs: how many were read and how many were kept for comparison.
 *  Field access settings: the rows read (the unit of the running count) and the fields they name. */
export function readDoneText(l) {
  if (l?.status === "partial") return "only partly read";
  if (l?.status !== "ok") return "could not be read";
  const n = (l.rows || []).length;
  if (l.excluded) {
    const kept = (l.rows || []).reduce((a, r) => a + (Array.isArray(r.states) ? r.states.length : 1), 0);
    return `${fmt(kept + l.excluded.total)} read, ${fmt(kept)} kept for comparison`;
  }
  if (l.rowsRead != null) return `${fmt(l.rowsRead)} field access rows read (${fmt(n)} ${n === 1 ? "field" : "fields"})`;
  return `${fmt(n)} read`;
}

/** What this page does not compare. Always shown. */
export const NOT_COMPARED = [
  "Whether the inside of a flow or a validation rule is the same in both orgs. A flow can have the same name and still differ. A separate tool will cover that later.",
  "Things that exist only in the \"to\" org. Only what is missing or switched off in \"to\" is listed.",
  "Flows and validation rules that are not active in the \"from\" org (drafts and rules switched off there). They are counted in the notes.",
  "When a scheduled job runs, and its other settings. Only whether it is scheduled and running is compared.",
  JOBS_MATCHED,
  `Scheduled jobs other than scheduled Apex with a name a person chose. ${JOBS_LEFT_OUT}`,
  "Standard fields, field types, picklist values, and whether people can edit a field (only whether they can read it).",
  "Everything else in the org: Apex classes and triggers, page layouts, permission sets and profiles themselves, custom metadata and settings, email templates, reports, and so on.",
];

// ---------- rows: shown, hidden, counts, groups, search ----------

export const allRows = (result) => result.kinds.flatMap((k) => k.rows);
/** The rows to show: every row that is not hidden. `hidden` is a Set of row ids kept in page memory only. */
export const shownRows = (result, hidden = new Set()) => allRows(result).filter((r) => !hidden.has(r.id));
export const hiddenRows = (result, hidden = new Set()) => allRows(result).filter((r) => hidden.has(r.id));
/** A row that is a difference. A field that could not be checked is listed, but it is not a difference. */
export const isFinding = (r) => !r.unchecked;
/** Counts per kind: {total, shown, hidden, unchecked}. `shown` and `total` are differences; fields that could not be checked are counted apart. */
export function kindCounts(result, hidden = new Set()) {
  return Object.fromEntries(result.kinds.map((k) => {
    const real = k.rows.filter(isFinding);
    const h = real.filter((r) => hidden.has(r.id)).length;
    const u = k.rows.filter((r) => !isFinding(r));
    return [k.id, { total: real.length, shown: real.length - h, hidden: h, unchecked: u.filter((r) => !hidden.has(r.id)).length, uncheckedHidden: u.filter((r) => hidden.has(r.id)).length }];
  }));
}
/** Kinds that were not fully compared (not at all, only in part, or still being read). */
export const incompleteKinds = (result) => result.kinds.filter((k) => k.state !== "compared");

/** Whole objects, their fields, and single fields among some rows of the "missing" kind: {objects, objectFields, fields}. */
export function missingSummary(rows) {
  const objs = rows.filter((r) => r.code === "objectMissing");
  return { objects: objs.length, objectFields: objs.reduce((n, r) => n + (r.fieldCount || 0), 0), fields: rows.filter((r) => r.code === "missing").length };
}

/** The sentence under a kind's card and in its heading. */
export function kindLine(k, c, hidden = new Set()) {
  if (k.state === "notCompared") return "Not compared";
  if (k.state === "reading") return "Still reading…";
  const h = c.hidden ? `, ${fmt(c.hidden)} hidden` : "";
  let line;
  if (k.id === "fieldsMissing") {
    const s = missingSummary(k.rows.filter((r) => !hidden.has(r.id)));
    if (!s.objects && !s.fields) line = "0 differences";
    else line = [s.objects ? `${plural(s.objects, "whole object")} missing (with ${plural(s.objectFields, "custom field")})` : "", s.fields ? `${plural(s.fields, "single custom field")} missing` : ""].filter(Boolean).join(" and ");
  } else line = plural(c.shown, "difference");
  if (c.unchecked) line += `, ${plural(c.unchecked, "field")} could not be checked`;
  return `${line}${h}${k.state === "partial" ? " (only partly compared)" : ""}`;
}

/** The rows of one kind in groups: [{id, title, rank, rows}], whole objects first, then objects, then packages, then "could not be checked".
 *  A kind with no groups on its rows comes back as one group with no title. `rows` are the rows to arrange (already filtered). */
export function groupRows(rows) {
  const by = new Map();
  for (const r of rows) {
    const g = r.group || { id: "all", title: "", rank: 0 };
    if (!by.has(g.id)) by.set(g.id, { id: g.id, title: g.title, rank: g.rank, rows: [] });
    by.get(g.id).rows.push(r);
  }
  return [...by.values()].sort((a, b) => a.rank - b.rank || a.title.localeCompare(b.title));
}
/** The shown rows in the order the page draws them: kind by kind, and inside a kind group by group (`groupRows`). */
export const pageOrderRows = (result, hidden = new Set()) =>
  result.kinds.flatMap((k) => groupRows(k.rows.filter((r) => !hidden.has(r.id))).flatMap((g) => g.rows));
/** The ids of the rows of one group of a kind (all of them, whatever is hidden or searched for), for hiding the group. */
export const groupRowIds = (k, groupId) => k.rows.filter((r) => (r.group?.id || "all") === groupId).map((r) => r.id);
/** Groups that have hidden rows, for the "Hidden by you" panel: [{kind, kindTitle, groupId, title, hidden, total}]. */
export function hiddenGroups(result, hidden = new Set()) {
  const out = [];
  for (const k of result.kinds) {
    for (const g of groupRows(k.rows)) {
      if (!g.title) continue;
      const h = g.rows.filter((r) => hidden.has(r.id)).length;
      if (h) out.push({ kind: k.id, kindTitle: k.title, groupId: g.id, title: g.title, hidden: h, total: g.rows.length });
    }
  }
  return out;
}

/** What a row's Hide button hides, for its accessible name ("Hide validation rule Require_Industry on Account"). Every button says its own row. */
export function hideLabel(r) {
  if (r.code === "objectMissing") return `Hide object ${r.label}${r.api && r.api !== r.label ? ` (${r.api})` : ""} with its ${plural(r.fieldCount || 0, "custom field")}`;
  const what = (kindOf(r.kind)?.what || "row").toLowerCase();
  const on = r.object && r.object !== r.label ? ` on ${r.object}` : "";
  const api = r.api && r.api !== r.label ? ` (${r.api})` : "";
  return `Hide ${what} ${r.label}${api}${on}${r.unchecked ? ", could not be checked" : ""}`;
}
/** The name of the button that brings a row back. */
export const unhideLabel = (r) => hideLabel(r).replace(/^Hide /, "Bring back ");

/** Does a row match what the person typed in the search box? Looks at the name, API name, object, group, the field names under an object and the tags.
 *  Not case sensitive; every word typed must be found. */
export function rowMatches(r, query) {
  const words = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [r.label, r.api, r.object, r.group?.title, ...(r.fieldNames || []), ...(r.tags || []), r.ns].join("\n").toLowerCase();
  return words.every((w) => hay.includes(w));
}

/** "64 flows, 4 validation rules and 1 scheduled job": counts per kind, in the order of the page. */
function listOf3(parts) {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/**
 * What the top of the page says: {level, text, lines, reading}.
 * `text` is ONE short sentence: the counts per kind that are missing or switched off in "to", then (in a few words) what was not
 * fully compared or is still being read. `lines` are the details, one short sentence each, shown below it. Never an all-clear
 * (level "good") while any kind was not fully compared, is still being read, a list of objects could not be read, a caveat applies,
 * a field could not be checked, or custom fields of objects Salesforce does not name were left out.
 */
export function verdict(result, hidden = new Set()) {
  const all = shownRows(result, hidden);
  const findings = all.filter(isFinding);
  const unchecked = all.length - findings.length;
  const nh = hiddenRows(result, hidden).length;
  const reading = result.kinds.filter((k) => k.state === "reading");
  const inc = result.kinds.filter((k) => k.state === "partial" || k.state === "notCompared");
  const unread = result.objectsUnread || [];
  const { to } = result.names;
  const ofKind = (id) => findings.filter((r) => r.kind === id);
  const objs = findings.filter((r) => r.code === "objectMissing");
  const singles = findings.filter((r) => (r.kind === "fieldsMissing" && r.code !== "objectMissing") || r.kind === "fieldsAccess");
  const parts = [
    ofKind("flows").length ? plural(ofKind("flows").length, "flow") : "",
    ofKind("rules").length ? plural(ofKind("rules").length, "validation rule") : "",
    ofKind("jobs").length ? plural(ofKind("jobs").length, "scheduled job") : "",
    objs.length ? plural(objs.length, "whole object") : "",
    singles.length ? plural(singles.length, "custom field") : "",
  ].filter(Boolean);
  // what was not fully compared, in a few words
  const unreadIn = unread.join(" and ");
  const notFull = [...inc.map((k) => k.title.toLowerCase()), ...(unread.length ? [`the list of objects in ${unreadIn}`] : [])];
  const sofar = reading.length ? " so far" : "";
  const tail = [];
  if (notFull.length) tail.push(`Not fully compared: ${notFull.join(", ")}.`);
  if (reading.length) tail.push(`Still being read: ${reading.map((k) => k.title.toLowerCase()).join(", ")}. This list is not final yet, and it is not an all-clear.`);

  const lines = [];
  if (objs.length) lines.push(`${plural(objs.length, "whole object")} ${objs.length === 1 ? "is" : "are"} missing in ${to}. ${objs.length === 1 ? "It has" : "They have"} ${plural(objs.reduce((n, r) => n + (r.fieldCount || 0), 0), "custom field")} in all (listed under each object).`);
  if (nh) lines.push(`${plural(nh, "difference")} hidden by you ${nh === 1 ? "is" : "are"} not counted.`);
  if (unchecked) lines.push(`${plural(unchecked, "custom field")} could not be checked and ${unchecked === 1 ? "is" : "are"} listed by name, not counted as ${unchecked === 1 ? "a difference" : "differences"}.`);
  if (result.fieldsNotCompared) lines.push(unnamedFieldsText(result.fieldsNotCompared.n));
  if (unread.length) lines.push(`The list of objects could not be read in ${unreadIn}, so this page cannot say that a whole object is missing there. That part is not compared.`);
  for (const k of inc.filter((x) => !(x.id === "fieldsAccess" && x.state === "partial"))) lines.push(`${k.title}: ${k.state === "notCompared" ? "not compared" : "only partly compared"}. ${k.reason}`);
  if (result.caveats.length) lines.push("A list may be incomplete: see the notes below.");

  const incomplete = !!(reading.length || inc.length || unread.length || result.caveats.length || unchecked || result.fieldsNotCompared);
  if (findings.length) {
    const verb = findings.length === 1 && parts.length === 1 && /^1 /.test(parts[0]) ? "is" : "are";
    return { level: "bad", text: [`${listOf3(parts)} ${verb} missing or switched off in ${to}${sofar}.`, ...tail].join(" "), lines, reading: !!reading.length };
  }
  if (incomplete) {
    return { level: "warn", text: [`No difference was found${sofar} in what could be compared in ${to}. This is not an all-clear.`, ...tail].join(" "), lines, reading: !!reading.length };
  }
  if (nh) return { level: "good", text: `Nothing is left after the ${plural(nh, "difference")} you hid. Everything this page compares in ${result.names.from} is also in ${to} (see what it does not compare below).`, lines, reading: false };
  return { level: "good", text: `Everything this page compares in ${result.names.from} is also in ${to} and switched on (see what it does not compare below).`, lines, reading: false };
}

// ---------- direction ----------

export const ORG_KIND_LABEL = {
  production: "Production", sandbox: "Sandbox", developer: "Developer Edition org (not production)", trial: "Trial or scratch org (not production)", unknown: "Type not known",
};
/**
 * What kind of org this is, from `isSandbox` and the edition (`Organization.IsSandbox` with `OrganizationType`, and `trial` when
 * `TrialExpirationDate` is set). Only a real production org is "production": not a sandbox, not a Developer Edition, not a trial or scratch org.
 * "unknown" when the org could not be read (no edition), or when the trial date could not be read (`trial` is null or missing): that is never production by default. "" when there is no org object at all.
 */
export function orgKind(o) {
  if (!o) return "";
  if (o.isSandbox === true) return "sandbox";
  const edition = String(o.edition || "").trim();
  if (!edition) return "unknown";
  if (/developer/i.test(edition)) return "developer";
  if (o.trial === true) return "trial";
  // `trial` null (the trial date could not be read) or missing: an org that may be a trial or scratch org is never "production" by default
  if (o.trial !== false) return "unknown";
  return o.isSandbox === false ? "production" : "unknown";
}
export const orgKindLabel = (o) => ORG_KIND_LABEL[orgKind(o)] || "";

/** Which org is "from" and which is "to". The production org is "to" only when the other org is known not to be production.
 *  Otherwise the org of this tab is "from" and `choose` is true: the person must look at the direction. */
export function defaultDirection(thisOrg, otherOrg) {
  const a = orgKind(thisOrg);
  const b = orgKind(otherOrg);
  const known = (k) => k && k !== "unknown";
  if (a === "production" && known(b) && b !== "production") return { from: otherOrg, to: thisOrg, choose: false, note: "" };
  if (b === "production" && known(a) && a !== "production") return { from: thisOrg, to: otherOrg, choose: false, note: "" };
  if (a === "production" && b === "production") return { from: thisOrg, to: otherOrg, choose: true, note: "Both orgs are production orgs, so the page cannot tell which one the work was built in. Check the direction below and swap it if needed." };
  if (known(a) && known(b)) return { from: thisOrg, to: otherOrg, choose: true, note: `Neither org is production (${thisOrg.name || "this org"}: ${ORG_KIND_LABEL[a].toLowerCase()}; ${otherOrg.name || "the other org"}: ${ORG_KIND_LABEL[b].toLowerCase()}). Check the direction below and swap it if needed.` };
  return { from: thisOrg, to: otherOrg, choose: true, note: "The page could not tell which org is production, because the type of at least one org could not be read. Check the direction below and swap it if needed." };
}

// ---------- CSV: the same rows as the page ----------

export const CSV_HEADER = ["Kind", "What", "Object", "API name", "What is wrong", "What to do", "From", "To", "Group", "Custom fields under this object"];

/** The rows of the file: a header, one line per shown row (what the page shows; the search box only changes the view), then notes for
 *  anything that makes the list partial or shorter than the full set. Pure. Pass the result to `toCsv`. */
export function csvRows(result, hidden = new Set()) {
  const { from, to } = result.names;
  const out = [CSV_HEADER];
  for (const r of pageOrderRows(result, hidden)) {
    const kind = kindOf(r.kind);
    const what = r.code === "objectMissing" ? `Object ${r.label} (missing as a whole, ${plural(r.fieldCount || 0, "custom field")})`
      : r.unchecked ? `${kind.what} ${r.label} (could not be checked)` : `${kind.what} ${r.label}`;
    out.push([kind.title, `${what}${r.tags.length ? ` (${r.tags.join(", ")})` : ""}`, r.object, r.api, r.problem, r.fix, from, to, r.group?.title || "", (r.fieldNames || []).join("; ")]);
  }
  const note = (text) => out.push(["Note", text, "", "", "", "", from, to, "", ""]);
  const shown = shownRows(result, hidden);
  const ms = missingSummary(shown.filter((r) => r.kind === "fieldsMissing"));
  if (ms.objects || ms.fields) note(`Missing custom fields: ${plural(ms.objects, "whole object")} missing (with ${plural(ms.objectFields, "custom field")}, listed under the object) and ${plural(ms.fields, "single custom field")} missing from objects that exist in ${to}.`);
  const unchecked = shown.filter((r) => r.unchecked).length;
  if (unchecked) note(`${plural(unchecked, "custom field")} could not be checked for access settings in ${to}. They are listed by name under "Could not be checked" and are not counted as differences.`);
  const inc = incompleteKinds(result);
  if (inc.length) {
    note(`THIS LIST IS PARTIAL. ${inc.map((k) => `${k.title}: ${k.state === "notCompared" ? "not compared" : k.state === "reading" ? "still being read" : "only partly compared"}. ${k.reason}`).join(" ")}`);
  }
  if (result.fieldsNotCompared) note(unnamedFieldsText(result.fieldsNotCompared.n));
  if (result.objectsUnread?.length) note(`THE LIST OF OBJECTS COULD NOT BE READ in ${result.objectsUnread.join(" and ")}, so a whole missing object cannot be told from single missing fields.`);
  for (const c of result.caveats) note(`THIS LIST MAY BE INCOMPLETE. ${c}`);
  const nh = hiddenRows(result, hidden).length;
  if (nh) note(`${plural(nh, "difference")} hidden by the person who made this file ${nh === 1 ? "is" : "are"} not in it.`);
  for (const n of result.notes) note(n);
  return out;
}
export const csvText = (result, hidden) => toCsv(csvRows(result, hidden));

/** Plain failure wording for a list that could not be read: {reason, raw}. */
export function whyUnreadable(e) {
  if (e?.status === 401) return { reason: e.message, raw: e.detail || "" };
  const raw = e?.message || String(e || "");
  if (e?.status === 403 || /INSUFFICIENT_ACCESS|not supported|insufficient|invalid_type|sObject type .* is not supported/i.test(`${e?.errorCode || ""} ${raw}`)) {
    return { reason: "Salesforce would not let this page read it. The person running this page may not have access to it.", raw };
  }
  return { reason: "Salesforce did not give this list. Try again; if it keeps happening, copy the technical details into a ticket.", raw };
}

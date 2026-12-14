// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for the case routing page. Read-only: SELECT and describe through SfApi (every call is a GET), plus the one fixed,
// allow-listed Metadata API read in shared/metadata-read.js (the case assignment rule's and the escalation rule's entries). Nothing is written, nothing is stored.
// Each part fails softly: one thing that cannot be read leaves the others, and the page says what is missing.

import { chunk, soqlString } from "../../shared/sfconn.js";
import { readMetadata } from "../../shared/metadata-read.js";
import { describeFacts } from "../../shared/criteria.js";
import { SHARING_FIELD_TYPES, usableFields, readFieldValues } from "../../shared/criteria-read.js";
import { readFlowList, versionsToRead, readFlowVersion, readVersions } from "../../shared/flows-read.js";
import { scanFlow, startInfo, stepLineText, elementsOf } from "../../shared/flow-scan.js";
import { SCHEMA, parseCaseInput, caseNumberForms, parseAssignmentRules, parseEscalationRules, entryFields } from "./case-routing-logic.js";

const ID_OK = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
const IDENT = /^[A-Za-z][A-Za-z0-9_]*$/;
export const MAX_FLOWS = 80; // flows looked inside at most
const NOW_TARGET = Object.freeze({ kind: "field", object: "Case", field: "OwnerId" });
const reasonOf = (e) => String(e?.reason || e?.message || e || "").replace(/\s+/g, " ").slice(0, 160);
const list = (xs) => xs.map(soqlString).join(", ");
const uniq = (xs) => [...new Set(xs.filter(Boolean))];

/** True when this error means the object or field is not there (a feature that is off), not a real failure. */
const isOff = (e) => /INVALID_TYPE|sObject type|not supported|No such column|INVALID_FIELD/i.test(`${e?.errorCode || ""} ${e?.message || ""}`);

// ---------- the case ----------

/** Find the case from a typed Id, a link, or a case number. Throws a plain Error (readable words) when it cannot. */
export async function readCase(api, input) {
  const p = parseCaseInput(input);
  if (!p) throw new Error("That does not look like a case. Paste the address of a case, its Id (it starts with 500) or its case number.");
  if (p.kind === "otherId") throw new Error("That Id is not a case (a case Id starts with 500). Open a case, or type its case number.");
  const where = p.kind === "id" ? `Id = ${soqlString(p.id)}` : `CaseNumber IN (${list(caseNumberForms(p.number))})`;
  const { records } = await api.query(`SELECT Id, CaseNumber, Subject, Status, CreatedDate, OwnerId, Owner.Name, Owner.Type FROM Case WHERE ${where} LIMIT 2`);
  const r = records[0];
  if (!r) throw new Error(p.kind === "id" ? "No case was found with that Id. Check it, or that you can see the case." : `No case was found with the number ${p.number}.`);
  const ownerKind = r.Owner?.Type === "Queue" || String(r.OwnerId || "").startsWith("00G") ? "queue" : "user";
  return {
    id: r.Id, number: r.CaseNumber || "", subject: r.Subject || "", status: r.Status || "", created: r.CreatedDate || "",
    ownerId: r.OwnerId || "", ownerName: r.Owner?.Name || "", ownerKind,
  };
}

// ---------- 1. owner history ----------

async function namesOf(api, ids, warnings) {
  const out = {};
  const users = uniq(ids).filter((i) => i.startsWith("005") && ID_OK.test(i));
  const groups = uniq(ids).filter((i) => i.startsWith("00G") && ID_OK.test(i));
  for (const [obj, set] of [["User", users], ["Group", groups]]) {
    for (const part of chunk(set, 100)) {
      try {
        const { records } = await api.query(`SELECT Id, Name FROM ${obj} WHERE Id IN (${list(part)})`);
        for (const r of records) { out[r.Id] = r.Name; out[String(r.Id).slice(0, 15)] = r.Name; }
      } catch (e) { warnings.push(`Names of ${obj === "User" ? "users" : "queues"} in the owner history: ${reasonOf(e)}`); }
    }
  }
  return out;
}

export async function readOwnerHistory(api, caseId, warnings = []) {
  const out = { read: false, error: "", rows: [], names: {}, anyOwnerHistory: null, truncated: false };
  try {
    const { records } = await api.query(
      `SELECT Field, OldValue, NewValue, CreatedDate, CreatedById, CreatedBy.Name, DataType FROM CaseHistory WHERE CaseId = ${soqlString(caseId)} AND Field IN ('created', 'Owner', 'ownerAssignment') ORDER BY CreatedDate ASC LIMIT 1000`);
    out.read = true;
    out.truncated = records.length >= 1000;
    out.rows = records.map((r) => ({
      field: r.Field, oldValue: r.OldValue == null ? null : String(r.OldValue), newValue: r.NewValue == null ? null : String(r.NewValue),
      at: r.CreatedDate, by: r.CreatedBy?.Name || "", byId: r.CreatedById || "", dataType: r.DataType || "",
    }));
  } catch (e) {
    out.error = isOff(e) ? "case history is not available in this org" : reasonOf(e);
    warnings.push(`Case history: ${e?.message || e}`);
    return out;
  }
  const changed = out.rows.filter((r) => /^owner/i.test(r.field));
  if (changed.length) {
    out.names = await namesOf(api, changed.flatMap((r) => [r.oldValue, r.newValue]).filter((v) => /^(005|00G)/.test(v || "")), warnings);
  } else {
    // No owner change on this case: is the Owner field tracked at all? If no case in the org has any owner history, it is probably not.
    try {
      const { records } = await api.query("SELECT Id FROM CaseHistory WHERE Field IN ('Owner', 'ownerAssignment') LIMIT 1");
      out.anyOwnerHistory = records.length > 0;
    } catch (e) { warnings.push(`Is the Owner field tracked: ${reasonOf(e)}`); }
  }
  return out;
}

// ---------- 2. the case assignment rule ----------

export async function readAssignmentRule(api, ctx, warnings = []) {
  const out = { listRead: false, listError: "", rules: [], entriesRead: false, entriesError: "", parsed: [], values: {}, describe: null, assignees: { users: {}, queues: {} } };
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
    const activeNames = new Set(out.rules.filter((r) => r.active).map((r) => r.name.toLowerCase()));
    out.parsed = parseAssignmentRules(nodes)
      .map((r) => ({ ...r, active: r.active || activeNames.has(r.name.toLowerCase()) }))
      .filter((r) => r.active);
    out.entriesRead = true;
  } catch (e) {
    out.entriesError = e?.reason || reasonOf(e);
    warnings.push(`Assignment rule entries: ${e?.message || e}`);
  }
  const rule = out.parsed[0];
  if (!rule || !rule.entries.length) return out;
  // The case's own values for the fields the criteria use, and what the describe says about them (picklist labels, record type names).
  const wanted = entryFields(rule.entries).slice(0, 60);
  if (wanted.length) {
    try { out.describe = describeFacts(await api.describe("Case"), wanted); } catch (e) { warnings.push(`Case field labels: ${reasonOf(e)}`); }
    try {
      const fields = await usableFields(api, "Case", wanted, SHARING_FIELD_TYPES);
      out.values = await readFieldValues(api, "Case", ctx.id, fields);
    } catch (e) { warnings.push(`The case's values for rule criteria: ${reasonOf(e)}`); }
  }
  // Who each entry assigns to: a user by username, a queue by its API name.
  const users = uniq(rule.entries.filter((e) => /^user$/i.test(e.assignedToType) || !e.assignedToType).map((e) => e.assignedTo)).filter((u) => u.length <= 120).slice(0, 200);
  const queues = uniq(rule.entries.filter((e) => /^queue$/i.test(e.assignedToType)).map((e) => e.assignedTo)).filter((q) => IDENT.test(q)).slice(0, 200);
  for (const part of chunk(users, 50)) {
    try {
      const { records } = await api.query(`SELECT Id, Username, Name, IsActive FROM User WHERE Username IN (${list(part)})`);
      for (const r of records) out.assignees.users[String(r.Username).toLowerCase()] = { id: r.Id, name: r.Name, active: !!r.IsActive };
    } catch (e) { warnings.push(`Users named in the rule: ${reasonOf(e)}`); }
  }
  for (const part of chunk(queues, 50)) {
    try {
      const { records } = await api.query(`SELECT Id, DeveloperName, Name FROM Group WHERE Type = 'Queue' AND DeveloperName IN (${list(part)})`);
      for (const r of records) out.assignees.queues[String(r.DeveloperName).toLowerCase()] = { id: r.Id, name: r.Name };
    } catch (e) { warnings.push(`Queues named in the rule: ${reasonOf(e)}`); }
  }
  return out;
}

// ---------- 2b. the escalation rule ----------

/** The active escalation rule (one fixed metadata read), whether the case is marked escalated, the case's values for the criteria,
 *  and who each action reassigns to or notifies. Fails softly: `read` false with a short plain `error`. */
export async function readEscalationRules(api, ctx, warnings = []) {
  const out = { read: false, error: "", entriesRead: false, parsed: [], caseState: { read: false }, values: {}, describe: null, assignees: { users: {}, queues: {} } };
  try {
    const nodes = await readMetadata(api, "EscalationRules", ["Case"]);
    out.parsed = parseEscalationRules(nodes).filter((r) => r.active);
    out.read = true;
    out.entriesRead = true;
  } catch (e) {
    out.error = String(e?.reason || reasonOf(e)).replace(/(through the Metadata API): .*$/, "$1"); // the raw text of Salesforce's answer goes to the technical details only
    warnings.push(`Escalation rules: ${e?.message || e}`);
    return out;
  }
  const rule = out.parsed[0];
  if (!rule) return out;
  try {
    const { records } = await api.query(`SELECT IsEscalated, IsClosed, CreatedDate, LastModifiedDate FROM Case WHERE Id = ${soqlString(ctx.id)}`);
    const r = records[0] || {};
    out.caseState = { read: true, isEscalated: !!r.IsEscalated, isClosed: !!r.IsClosed, created: r.CreatedDate || ctx.created || "", lastModified: r.LastModifiedDate || "" };
  } catch (e) { warnings.push(`Is the case escalated: ${reasonOf(e)}`); }
  const wanted = entryFields(rule.entries).slice(0, 60);
  if (wanted.length) {
    try { out.describe = describeFacts(await api.describe("Case"), wanted); } catch (e) { warnings.push(`Case field labels (escalation): ${reasonOf(e)}`); }
    try {
      const fields = await usableFields(api, "Case", wanted, SHARING_FIELD_TYPES);
      out.values = await readFieldValues(api, "Case", ctx.id, fields);
    } catch (e) { warnings.push(`The case's values for escalation criteria: ${reasonOf(e)}`); }
  }
  const actions = rule.entries.flatMap((e) => e.actions);
  const users = uniq([
    ...actions.filter((a) => a.assignedTo && (/^user$/i.test(a.assignedToType) || !a.assignedToType)).map((a) => a.assignedTo),
    ...actions.map((a) => a.notifyTo),
  ]).filter((u) => u.length <= 120).slice(0, 200);
  const queues = uniq(actions.filter((a) => a.assignedTo && /^queue$/i.test(a.assignedToType)).map((a) => a.assignedTo)).filter((q) => IDENT.test(q)).slice(0, 200);
  for (const part of chunk(users, 50)) {
    try {
      const { records } = await api.query(`SELECT Id, Username, Name, IsActive FROM User WHERE Username IN (${list(part)})`);
      for (const r of records) out.assignees.users[String(r.Username).toLowerCase()] = { id: r.Id, name: r.Name, active: !!r.IsActive };
    } catch (e) { warnings.push(`Users named in the escalation rule: ${reasonOf(e)}`); }
  }
  for (const part of chunk(queues, 50)) {
    try {
      const { records } = await api.query(`SELECT Id, DeveloperName, Name FROM Group WHERE Type = 'Queue' AND DeveloperName IN (${list(part)})`);
      for (const r of records) out.assignees.queues[String(r.DeveloperName).toLowerCase()] = { id: r.Id, name: r.Name };
    } catch (e) { warnings.push(`Queues named in the escalation rule: ${reasonOf(e)}`); }
  }
  return out;
}

// ---------- 3. flows that set the owner ----------

// ---------- what a flow step sets the owner to ----------

const OWNER_ID = /^(005|00G)[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?$/;
const ID_IN_TEXT = /(?<![A-Za-z0-9])(?:005|00G)[A-Za-z0-9]{12}(?:[A-Za-z0-9]{3})?(?![A-Za-z0-9])/g;
const NOT_SHOWN = "the value is worked out while the flow runs, so this page cannot show it";
const lowName = (s) => String(s ?? "").toLowerCase();
const isOwnerName = (r) => /(^|\.)ownerid$/i.test(String(r || "").trim());

/** The value nodes ({stringValue}, {elementReference}, ...) a step writes into OwnerId. Empty when the step's shape is not one this page reads. */
function ownerValueNodes(meta, elementName) {
  const el = elementsOf(meta).find((e) => e.name === elementName && e.key !== "start");
  if (!el) return [];
  const n = el.node;
  if (el.key === "assignments") return (n.assignmentItems || []).filter((i) => isOwnerName(i.assignToReference)).map((i) => i.value || null);
  if (el.key === "recordUpdates" || el.key === "recordCreates") return (n.inputAssignments || []).filter((i) => isOwnerName(i.field)).map((i) => i.value || null);
  return [];
}

const OPERATOR_WORDS = { EqualTo: "equals", NotEqualTo: "does not equal", GreaterThan: "is greater than", GreaterThanOrEqualTo: "is at least", LessThan: "is less than", LessThanOrEqualTo: "is at most",
  Contains: "contains", StartsWith: "starts with", EndsWith: "ends with", IsNull: "is empty", In: "is one of" };

/** A Get Records step found by its name, or by the variable it stores into (outputReference). */
function findLookup(meta, head) {
  const all = (meta.recordLookups || []).filter((x) => x && typeof x === "object");
  return all.find((x) => lowName(x.name) === lowName(head)) || all.find((x) => x.outputReference && lowName(x.outputReference) === lowName(head)) || null;
}
const objectWords = (o) => (o === "Group" ? "a queue or group (Group)" : o ? `a record of ${o}` : "a record");

/** One filter in words, and the typed-in Ids it names. A value that is another Get Records step's field is named plainly (one step deep). */
function filterWords(meta, f, ids) {
  const field = String(f.field || "a field");
  const op = OPERATOR_WORDS[f.operator] || String(f.operator || "matches");
  if (f.operator === "IsNull") return `${field} ${f.value?.booleanValue === false ? "is not empty" : "is empty"}`;
  const v = f.value || {};
  let val;
  if (typeof v.stringValue === "string" && v.stringValue.trim()) {
    const t = v.stringValue.trim();
    if (OWNER_ID.test(t) && /^id$/i.test(field)) ids.push(t);
    val = `“${t}”`;
  } else if (typeof v.elementReference === "string" && v.elementReference.trim()) {
    const r = v.elementReference.trim();
    const dot = r.indexOf(".");
    const other = dot > 0 ? findLookup(meta, r.slice(0, dot)) : null;
    val = other ? `the value of ${other.label || other.name} (${other.object || "a record"}) field ${r.slice(dot + 1)}` : `the value of ${r}`;
  } else if (v.booleanValue !== undefined && v.booleanValue !== null) val = String(v.booleanValue);
  else if (v.numberValue !== undefined && v.numberValue !== null) val = String(v.numberValue);
  else val = "a value the flow works out";
  return `${field} ${op} ${val}`;
}

/** "<Step>.<Field>" (or "<variable the step stores into>.<Field>") from a Get Records step, in plain words, or null when it is not one. */
function lookupEntryOf(meta, ref) {
  const dot = ref.indexOf(".");
  if (dot <= 0) return null;
  const step = findLookup(meta, ref.slice(0, dot));
  if (!step) return null;
  const field = ref.slice(dot + 1).trim();
  const ids = [];
  const filters = (step.filters || []).filter((f) => f && typeof f === "object");
  const logic = String(step.filterLogic || "and").trim();
  let cond = "";
  if (filters.length && !/^no[_ ]?conditions$/i.test(logic)) {
    const parts = filters.map((f) => filterWords(meta, f, ids));
    if (/^(and|or)$/i.test(logic)) cond = parts.join(` ${logic.toLowerCase()} `);
    else cond = `${parts.map((p, i) => `(${i + 1}) ${p}`).join("; ")}; filter logic as set in the flow: ${logic}`;
    const only = filters.length === 1 ? filters[0] : null;
    const typed = only && typeof only.value?.stringValue === "string" ? only.value.stringValue.trim() : "";
    if (step.object === "Group" && only && only.field === "DeveloperName" && only.operator === "EqualTo" && typed) cond = `API name is “${typed}”`;
  }
  const what = /^id$/i.test(field) ? "the Id" : `the field ${field}`;
  const label = step.label || step.name;
  const where = cond ? `${objectWords(step.object)} whose ${cond}` : `${objectWords(step.object)} (no filter is shown in the flow)`;
  return { text: `${what} of the record found by the Get Records step “${label}”: ${where}`, ids: uniq(ids) };
}

/** What one value says, as a list of {text, ids}: `text` is plain words (empty for a typed-in Id), `ids` the user or queue Ids that
 *  can be named. A reference is followed one step (variable, constant, formula, label, a record's field); nothing is evaluated. */
function ownerEntryOf(meta, value) {
  if (!value || typeof value !== "object") return { text: NOT_SHOWN, ids: [] };
  const sv = typeof value.stringValue === "string" ? value.stringValue.trim() : "";
  if (sv) return OWNER_ID.test(sv) ? { text: "", ids: [sv] } : { text: `the text “${sv}”`, ids: [] };
  const ref = typeof value.elementReference === "string" ? value.elementReference.trim() : "";
  if (!ref) return { text: NOT_SHOWN, ids: [] };
  const named = (list) => (meta[list] || []).find((x) => lowName(x.name) === lowName(ref));
  const constant = named("constants");
  if (constant) {
    const v = String(constant.value?.stringValue ?? "").trim();
    return OWNER_ID.test(v) ? { text: `constant ${ref}`, ids: [v] } : { text: `constant ${ref}${v ? `: ${v}` : ""}`, ids: [] };
  }
  const formula = named("formulas");
  if (formula) {
    const expr = String(formula.expression ?? "").replace(/\s+/g, " ").trim();
    return { text: `formula ${ref}${expr ? `: ${expr}` : ""}`, ids: uniq(expr.match(ID_IN_TEXT) || []) };
  }
  if (/^\$label\./i.test(ref)) return { text: `custom label ${ref.slice(7)} (its text is not read here)`, ids: [] };
  const looked = lookupEntryOf(meta, ref);
  if (looked) return looked;
  const variable = named("variables");
  if (variable) {
    // An Id the flow puts into the variable with a typed-in value, when there is one.
    const ids = [];
    for (const e of elementsOf(meta)) {
      if (e.key !== "assignments") continue;
      for (const i of e.node.assignmentItems || []) {
        const v = String(i.value?.stringValue ?? "").trim();
        if (lowName(i.assignToReference) === lowName(ref) && /^assign$/i.test(i.operator || "Assign") && OWNER_ID.test(v)) ids.push(v);
      }
    }
    return { text: `the value of variable ${ref}`, ids: uniq(ids) };
  }
  return { text: `the value of ${ref}`, ids: [] };
}

/** What a "sets" hit puts into the owner: a list of {text, ids}; one entry per place the step writes OwnerId. Never throws. */
export function ownerEntriesFor(meta, hit) {
  try {
    const nodes = ownerValueNodes(meta, hit.element);
    return nodes.length ? nodes.map((v) => ownerEntryOf(meta, v)) : [{ text: NOT_SHOWN, ids: [] }];
  } catch { return [{ text: NOT_SHOWN, ids: [] }]; }
}

/** Names of users and queues by Id: {first 15 characters: {name, kind: "User"|"Queue"|<group type>, failed}}. Read-only SELECT by Id, in chunks. */
export async function readOwnerNames(api, ids, warnings = []) {
  const out = {};
  const all = uniq(ids).filter((i) => OWNER_ID.test(i));
  for (const [obj, prefix] of [["User", "005"], ["Group", "00G"]]) {
    for (const part of chunk(all.filter((i) => i.startsWith(prefix)), 100)) {
      try {
        const { records } = await api.query(`SELECT Id, Name${obj === "Group" ? ", Type" : ""} FROM ${obj} WHERE Id IN (${list(part)})`);
        for (const r of records) out[String(r.Id).slice(0, 15)] = { name: r.Name || "", kind: obj === "User" ? "User" : (!r.Type || r.Type === "Queue" ? "Queue" : `Group (${r.Type})`) };
      } catch (e) {
        warnings.push(`Names of the ${obj === "User" ? "users" : "queues"} the flows assign to: ${reasonOf(e)}`);
        for (const i of part) out[i.slice(0, 15)] = { failed: true };
      }
    }
  }
  return out;
}

/** Active flows that run when a case is saved (and Process Builder processes on Case) that have a step setting OwnerId.
 *  `cache` (a Map) keeps flow contents for the page session. `progress(text)` is optional. */
export async function readFlowsSettingOwner(api, { cache = new Map(), progress } = {}, warnings = []) {
  const out = { read: false, error: "", scanned: 0, items: [], unreadable: [], otherActive: 0, capped: false, limit: MAX_FLOWS, eligible: 0, notOpened: [], otherObject: 0, ownerNames: {} };
  let defs;
  try { defs = await readFlowList(api); } catch (e) {
    out.error = reasonOf(e);
    warnings.push(`Flow list: ${e?.message || e}`);
    return out;
  }
  out.read = true;
  const active = defs.filter((d) => d.isActive && d.activeVersionId);
  const isCase = (d) => String(d.triggerObjectName || "").toLowerCase() === "case";
  const isProcess = (d) => String(d.processType || "").toLowerCase() === "workflow";
  let toRead = active.filter((d) => isCase(d) || isProcess(d));
  out.otherActive = active.length - toRead.length;
  out.eligible = toRead.length; // active flows that run on Case, plus every active Process Builder process (its object is known only after opening it)
  if (toRead.length > MAX_FLOWS) {
    out.notOpened = toRead.slice(MAX_FLOWS).map((d) => ({ label: d.label || d.apiName, apiName: d.apiName, isProcess: isProcess(d) }));
    toRead = toRead.slice(0, MAX_FLOWS);
    out.capped = true;
  }
  const jobs = versionsToRead(toRead);
  await readVersions((id) => readFlowVersion(api, id), jobs, cache, { onProgress: (done, total) => progress?.(total ? `Looking inside flows (${done} of ${total})…` : "") });
  const describe = async (o) => { try { return await api.describe(o); } catch { return null; } };
  for (const job of jobs) {
    const entry = job.versionId ? cache.get(job.versionId) : null;
    const label = job.def.label || job.def.apiName;
    if (!entry || entry.error || !entry.metadata) { out.unreadable.push({ label, apiName: job.def.apiName, isProcess: isProcess(job.def) }); continue; }
    const meta = entry.metadata;
    const start = startInfo(meta);
    if (!isCase(job.def) && String(start.object || "").toLowerCase() !== "case") { out.otherObject++; continue; } // a process on another object
    let scan;
    try { scan = await scanFlow(meta, NOW_TARGET, { describe }); } catch (e) { warnings.push(`Flow ${job.def.apiName}: ${reasonOf(e)}`); out.unreadable.push({ label, apiName: job.def.apiName, isProcess: isProcess(job.def) }); continue; }
    out.scanned++; // counted once: a flow that could not be scanned is only in `unreadable`
    const sets = scan.hits.filter((h) => h.action === "sets");
    const possible = scan.possible.filter((h) => h.action === "sets");
    if (!sets.length && !possible.length) continue;
    out.items.push({
      label, apiName: job.def.apiName, processType: job.def.processType, triggerType: start.triggerType || job.def.triggerType || "",
      recordTriggerType: start.recordTriggerType || job.def.recordTriggerType || "", isProcess: !!start.isProcess || isProcess(job.def), processTrigger: start.processTrigger || "",
      sets: dedupe(sets.map((h) => ({ text: stepLineText(h, NOW_TARGET), owner: ownerEntriesFor(meta, h) }))), possible: dedupe(possible.map((h) => ({ text: stepLineText(h, NOW_TARGET) }))),
    });
  }
  out.items.sort((a, b) => a.label.localeCompare(b.label));
  out.ownerNames = await readOwnerNames(api, out.items.flatMap((i) => i.sets.flatMap((s) => s.owner.flatMap((o) => o.ids))), warnings);
  return out;
}

const dedupe = (xs) => { const seen = new Set(); return xs.filter((x) => (seen.has(x.text) ? false : seen.add(x.text))); };

// ---------- 4. Omni-Channel ----------

export async function readOmni(api, ctx, warnings = []) {
  const out = { available: true, read: false, error: "", pending: [], work: [], notes: [] };
  try {
    const global = await api.describeGlobal();
    const names = new Set((global.sobjects || []).map((s) => s.name));
    if (!names.has("PendingServiceRouting") && !names.has("AgentWork")) return { ...out, available: false, read: true };
    out.hasConfig = names.has("QueueRoutingConfig");
    out.hasSkills = names.has("SkillRequirement");
  } catch (e) {
    out.available = null;
    out.error = reasonOf(e);
    warnings.push(`Omni-Channel check: ${e?.message || e}`);
    return out;
  }
  let pending = [];
  let work = [];
  const id = soqlString(ctx.id);
  let okCount = 0;
  try {
    ({ records: pending } = await api.query(`SELECT Id, QueueId, ServiceChannelId, RoutingType, RoutingModel, IsReadyForRouting, IsPushed, RoutingPriority FROM PendingServiceRouting WHERE WorkItemId = ${id}`));
    okCount++;
  } catch (e) { out.notes.push(`Pending routing requests could not be read (${reasonOf(e)}).`); warnings.push(`PendingServiceRouting: ${e?.message || e}`); }
  try {
    ({ records: work } = await api.query(`SELECT Id, UserId, User.Name, Status, OriginalQueueId, ServiceChannelId, RoutingType, RoutingModel, RequestDateTime, AssignedDateTime, AcceptDateTime, DeclineDateTime, CloseDateTime, CancelDateTime, DeclineReason, PendingServiceRoutingId FROM AgentWork WHERE WorkItemId = ${id} ORDER BY CreatedDate ASC LIMIT 200`));
    okCount++;
  } catch (e) { out.notes.push(`Agent work could not be read (${reasonOf(e)}).`); warnings.push(`AgentWork: ${e?.message || e}`); }
  if (!okCount) { out.error = "neither the pending routing requests nor the agent work could be read"; return out; }
  out.read = true;
  const soft = async (what, fn, fallback) => { try { return await fn(); } catch (e) { out.notes.push(`${what} could not be read (${reasonOf(e)}).`); warnings.push(`${what}: ${e?.message || e}`); return fallback; } };
  const queueIds = uniq([...pending.map((p) => p.QueueId), ...work.map((w) => w.OriginalQueueId)]).filter((q) => /^00G/.test(q) && ID_OK.test(q));
  const queues = {};
  if (queueIds.length) {
    await soft("Queue names", async () => {
      const { records } = await api.query(`SELECT Id, Name, QueueRoutingConfigId FROM Group WHERE Id IN (${list(queueIds)})`);
      for (const r of records) queues[String(r.Id).slice(0, 15)] = { id: r.Id, name: r.Name, configId: r.QueueRoutingConfigId || "", configRead: false };
    });
    const cfgIds = uniq(Object.values(queues).map((q) => q.configId)).filter((c) => ID_OK.test(c));
    if (cfgIds.length && out.hasConfig) {
      const cfgs = await soft("Routing configurations", async () => {
        const { records } = await api.query(`SELECT Id, MasterLabel, RoutingModel FROM QueueRoutingConfig WHERE Id IN (${list(cfgIds)})`);
        return Object.fromEntries(records.map((r) => [String(r.Id).slice(0, 15), { name: r.MasterLabel, model: r.RoutingModel || "" }]));
      }, null);
      for (const q of Object.values(queues)) if (cfgs && q.configId) { q.config = cfgs[q.configId.slice(0, 15)] || null; q.configRead = !!q.config; }
    }
    for (const q of Object.values(queues)) if (!q.configId) q.configRead = true; // the queue has none
  }
  const chanIds = uniq([...pending.map((p) => p.ServiceChannelId), ...work.map((w) => w.ServiceChannelId)]).filter((c) => ID_OK.test(c));
  const channels = {};
  if (chanIds.length) {
    await soft("Service channel names", async () => {
      const { records } = await api.query(`SELECT Id, MasterLabel FROM ServiceChannel WHERE Id IN (${list(chanIds)})`);
      for (const r of records) channels[String(r.Id).slice(0, 15)] = r.MasterLabel;
    });
  }
  const skillsFor = {};
  const skillOwners = uniq([...pending.map((p) => p.Id), ...work.map((w) => w.PendingServiceRoutingId)]).filter((s) => ID_OK.test(s));
  if (out.hasSkills && skillOwners.length && [...pending, ...work].some((r) => r.RoutingType === "SkillsBased")) {
    await soft("Required skills", async () => {
      const { records } = await api.query(`SELECT RelatedRecordId, Skill.MasterLabel, IsAdditionalSkill FROM SkillRequirement WHERE RelatedRecordId IN (${list(skillOwners)})`);
      for (const r of records) (skillsFor[String(r.RelatedRecordId).slice(0, 15)] ||= []).push({ name: r.Skill?.MasterLabel || "a skill", additional: !!r.IsAdditionalSkill });
    });
  }
  const q = (id) => (id ? queues[String(id).slice(0, 15)] || { id, name: "" } : null);
  out.pending = pending.map((p) => ({
    queue: q(p.QueueId), channel: channels[String(p.ServiceChannelId || "").slice(0, 15)] || "", routingType: p.RoutingType || "", model: p.RoutingModel || "",
    isReady: p.IsReadyForRouting, isPushed: !!p.IsPushed, priority: p.RoutingPriority ?? null, skills: skillsFor[String(p.Id).slice(0, 15)] || [],
  }));
  out.work = work.map((w) => ({
    status: w.Status || "", userName: w.User?.Name || "", queue: q(w.OriginalQueueId), channel: channels[String(w.ServiceChannelId || "").slice(0, 15)] || "",
    requested: w.RequestDateTime || "", assigned: w.AssignedDateTime || "", accepted: w.AcceptDateTime || "", declined: w.DeclineDateTime || "", closed: w.CloseDateTime || "", canceled: w.CancelDateTime || "",
    declineReason: w.DeclineReason || "", skills: skillsFor[String(w.PendingServiceRoutingId || "").slice(0, 15)] || [],
  }));
  delete out.hasConfig;
  delete out.hasSkills;
  return out;
}

// ---------- all together ----------

/** Read everything for one case. `ctx` = readCase's answer. The five parts run together; each fails softly. */
export async function readCaseRouting(api, ctx, { cache, progress } = {}) {
  const warnings = [];
  const notes = [];
  const [history, rule, escalation, flows, omni] = await Promise.all([
    readOwnerHistory(api, ctx.id, warnings),
    readAssignmentRule(api, ctx, warnings),
    readEscalationRules(api, ctx, warnings),
    readFlowsSettingOwner(api, { cache, progress }, warnings),
    readOmni(api, ctx, warnings),
  ]);
  return { schema: SCHEMA, case: ctx, history, rule, escalation, flows, omni, notes, warnings };
}

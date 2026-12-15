// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Check a flow for common problems": the checks, the findings, the summary and the CSV. Pure: no browser,
// no network. The caller hands in the Metadata of one flow version (the Tooling API shape) and the flow's
// FlowDefinitionView row; nothing here reads or writes the org.
//
// Five checks, written for this page (own rules, own words):
//   loop   a Get / Create / Update / Delete Records step that runs once for each item of a Loop
//   fault  a step that can have a path for errors but has none
//   id     a value typed into the flow that looks like a record Id
//   api    an old API version
//   desc   no description
//
// Honesty rules the code keeps: a flow that could not be read is never counted or shown as having no problems;
// a check that could not be made for a flow says so (`checks[id].state === "could-not"`); "no problems" is only
// said "by these five checks" and only for flows that were read.

import { toCsv } from "../../shared/csv.js";
import { elementsOf, idForms, plainFlowType, versionWords, flowKey, localStamp } from "../../shared/flow-scan.js";

export { flowKey, localStamp };

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);

// ---------- the checks, in the order the page and the file show them ----------

export const CHECKS = [
  { id: "loop", name: "Records read or changed inside a loop" },
  { id: "fault", name: "Step with no path for errors" },
  { id: "id", name: "Record Id typed into the flow" },
  { id: "api", name: "Old API version" },
  { id: "desc", name: "No description" },
];
export const checkName = (id) => CHECKS.find((c) => c.id === id)?.name || id;

/** The API version rule, in words (the page and the findings say the same thing). */
export const OLD_BY = 9; // 9 or more versions behind the newest the org offers: about three years (three releases a year)
export const FLOW_RULES_CHANGED_AT = 50; // flow behaviour changed in API version 50.0
export const API_RULE_TEXT = `A flow is flagged when its API version is ${OLD_BY} or more versions behind the newest version your org offers (about three years, because Salesforce makes three releases a year), and always when it is below ${FLOW_RULES_CHANGED_AT}.0, because flow behaviour changed in version ${FLOW_RULES_CHANGED_AT}.0.`;

/** What each check looks for, in words for the page. */
export const RULES = [
  "Records read or changed inside a loop: a Get, Create, Update or Delete Records step that runs once for each item of a loop (it lies on a path that starts at the loop's \"for each\" connector and comes back to the loop; a step that can never get back, such as an error path that ends the flow, runs once and is not counted). The finding names the loop.",
  "Step with no path for errors: a Get, Create, Update or Delete Records step, an Action or an Apex plug-in call with no path for errors. This is not checked for flows that run before a record is saved, or for Process Builder processes, because they cannot have one; the page says so for each such flow.",
  "Record Id typed into the flow: a value that looks like a record Id, typed in a value, a formula, a text or a screen text. It counts only if it has 18 characters with the right ending, or 15 characters of the usual shape. Names, labels, references and merge fields are not read. A doubtful value is left out rather than reported, so an unusual 15-character Id can be missed.",
  `Old API version: ${API_RULE_TEXT} If this page cannot ask Salesforce for the newest version, it says so and only flags flows below ${FLOW_RULES_CHANGED_AT}.0.`,
  "No description: the flow's version has no description.",
];

/** Which button is the filled primary and why "Check this flow" waits. Pure. */
export function actionState({ running, ready, chosen, active }) {
  const oneReason = running ? "Reading flows." : !ready ? "The list of flows is not ready yet." : !chosen ? "Pick a flow in the list first." : "";
  return { oneReason, allDisabled: !!running || !ready || !active, primary: chosen ? "one" : "all" };
}

/** What this page does not look at (said on the page). */
export const NOT_CHECKED = [
  "Flows from installed packages: Salesforce does not let us look inside them. They are listed as \"Could not be checked\", never as fine.",
  "Any version but the one read: the active version of an active flow, or the latest version of a flow that is not active.",
  "Whether the flow does what you want, whether its entry conditions are right, or how it behaves with real data.",
  "Record changes made by Apex actions or subflows that a loop calls: only the four Records steps are looked at. A subflow is checked when you check that flow itself.",
  "Typed values that are not record Ids (names, email addresses, amounts).",
];

// ---------- the connector graph ----------

/** Every connector leaving one element: [{to, via}] where `via` is the key it came in ("connector", "faultConnector",
 *  "nextValueConnector", ...). Walks the whole element, so connectors inside rules, scheduled paths and wait events
 *  are found without a fixed list: any key that ends in "connector" (or "connectors") holding a `targetReference` counts. */
export function connectorsOf(node) {
  const out = [];
  const walk = (v, key) => {
    if (Array.isArray(v)) { for (const x of v) walk(x, key); return; }
    if (!isObj(v)) return;
    if (/connectors?$/i.test(key || "") && typeof v.targetReference === "string" && v.targetReference) {
      out.push({ to: v.targetReference, via: key });
      return; // a connector holds no further connectors
    }
    for (const [k, x] of Object.entries(v)) {
      if (k === "processMetadataValues") continue;
      walk(x, k);
    }
  };
  walk(node, "");
  return out;
}

const START = "$start";
const nodeKey = (e) => (e.key === "start" ? START : e.name);

/** The graph of a flow: `nodes` (element name -> element), `edges` (element name -> [{to, via}]). The start element is "$start". */
export function buildGraph(meta) {
  const nodes = new Map();
  const edges = new Map();
  for (const e of elementsOf(meta)) {
    const k = nodeKey(e);
    if (!k || nodes.has(k)) continue;
    nodes.set(k, e);
    edges.set(k, connectorsOf(e.node));
  }
  return { nodes, edges };
}

/** For each loop, the steps that run once for each item: a step is inside loop L only if it lies on a path that starts
 *  at L's "next value" connector and comes back to L. So two things must hold: it can be reached from the for-each path
 *  without passing through L, and L can be reached from it. Steps the body can reach but that never get back to the loop
 *  (an error path that ends the flow, a go-to out of the loop to steps after it) run at most once and are NOT in the set.
 *  The walks follow every connector of every step (decision outcomes, default paths, go-to connectors, error paths), so
 *  a fault handler that connects back to the loop is in the set. An inner loop's body is part of the outer body when it
 *  can get back to the outer loop (through the inner loop's own "after the last item" connector). Safe for cycles.
 *  Returns Map(loop name -> Set(step names)). */
export function loopBodies(graph) {
  const out = new Map();
  for (const [name, d] of loopDetails(graph)) out.set(name, d.body);
  return out;
}

/** Like loopBodies, plus `errorOnly`: the body steps that cannot be reached from the for-each path without going over an
 *  error (fault) connector, so they run for each item that fails. Returns Map(loop name -> {body, errorOnly}). */
export function loopDetails(graph) {
  const preds = new Map();
  for (const [from, list] of graph.edges) {
    for (const edge of list) {
      if (!graph.nodes.has(edge.to)) continue;
      if (!preds.has(edge.to)) preds.set(edge.to, []);
      preds.get(edge.to).push(from);
    }
  }
  const out = new Map();
  for (const [name, e] of graph.nodes) {
    if (e.key !== "loops") continue;
    const first = isObj(e.node.nextValueConnector) ? e.node.nextValueConnector.targetReference : null;
    // forward: everything reachable from the for-each path without passing through the loop; `skipFault` leaves error paths out
    const forward = (skipFault) => {
      const seen = new Set();
      const queue = first ? [first] : [];
      while (queue.length) {
        const n = queue.pop();
        if (n === name || seen.has(n) || !graph.nodes.has(n)) continue;
        seen.add(n);
        for (const edge of graph.edges.get(n) || []) {
          if (skipFault && /^faultConnector$/i.test(edge.via)) continue;
          queue.push(edge.to);
        }
      }
      return seen;
    };
    const reach = forward(false);
    // backward from the loop: the steps that can get back to it (any step on a path from the body to the loop is itself in `reach`)
    const back = new Set();
    const queue = [...(preds.get(name) || [])];
    while (queue.length) {
      const n = queue.pop();
      if (n === name || back.has(n) || !reach.has(n)) continue;
      back.add(n);
      for (const p of preds.get(n) || []) queue.push(p);
    }
    const body = new Set([...reach].filter((n) => back.has(n)));
    const normal = forward(true);
    out.set(name, { body, errorOnly: new Set([...body].filter((n) => !normal.has(n))) });
  }
  return out;
}

// ---------- check 1: records inside a loop ----------

const RECORD_STEPS = {
  recordLookups: { word: "looks up records", query: true },
  recordCreates: { word: "creates records", query: false },
  recordUpdates: { word: "updates records", query: false },
  recordDeletes: { word: "deletes records", query: false },
};

export function checkLoops(meta) {
  const graph = buildGraph(meta);
  const details0 = loopDetails(graph);
  const bodies = loopBodies(graph);
  const findings = [];
  for (const [name, e] of graph.nodes) {
    const op = RECORD_STEPS[e.key];
    if (!op) continue;
    // every loop this step runs inside; the one with the smallest body is the innermost
    const loops = [...bodies].filter(([, body]) => body.has(name)).sort((a, b) => a[1].size - b[1].size).map(([loopName]) => graph.nodes.get(loopName));
    if (!loops.length) continue;
    const inner = loops[0];
    const outer = loops.slice(1);
    const onError = details0.get(inner.name).errorOnly.has(name);
    const details = `${onError ? "On the error path inside the loop" : "Inside the loop"} '${inner.label}'${onError ? " (it runs for each item that fails)" : ""}${outer.length ? `, which is itself inside ${outer.map((l) => `'${l.label}'`).join(" and ")}` : ""}.`;
    findings.push({
      check: "loop", stepType: e.kind, stepLabel: e.label, stepName: e.name, details,
      why: op.query
        ? "The loop runs this step again for every item, so the flow looks up records once per item. Salesforce allows only about 100 queries in one transaction, so a long list makes the flow fail with a limit error."
        : "The loop runs this step again for every item, so the flow saves records once per item. Salesforce allows only about 150 record saves in one transaction, so a long list makes the flow fail with a limit error.",
      todo: op.query
        ? "Get all the records you need once, before the loop, and pick the right one inside the loop (for example with an Assignment or a Collection Filter), instead of looking them up again each time."
        : "Inside the loop, only add the record to a collection variable (with an Assignment). After the loop ends, use one Create, Update or Delete Records step on the whole collection.",
    });
  }
  return findings;
}

// ---------- check 2: steps with no path for errors ----------

// The steps Flow Builder lets have an error path (a "fault" connector): Get, Create, Update and Delete Records,
// Actions (Apex, email, any other action) and Apex plug-in calls. Decided on purpose, not copied from a list of another
// tool: Decision, Assignment, Loop, Screen, Subflow, Roll Back, Collection and Transform steps have no error path
// (the Metadata has no faultConnector for them), so they are never reported. Wait steps can have one in the Metadata
// but only for odd cases, so they are left out rather than risk noise.
// Where the check is NOT made (said on the page, never silently skipped):
//  - flows that run before a record is saved or deleted: an error in them stops the save and the person sees the error,
//    and Flow Builder does not offer an error path there, so asking for one would be asking for the impossible;
//  - Process Builder processes and orchestrations: they cannot be given error paths in Flow Builder at all.
const FAULT_STEPS = ["recordLookups", "recordCreates", "recordUpdates", "recordDeletes", "actionCalls", "apexPluginCalls"];
const BEFORE_SAVE = new Set(["RecordBeforeSave", "RecordBeforeDelete"]);
const NO_ERROR_PATHS_PROCESS = new Set(["Workflow", "InvocableProcess", "CustomEvent", "Orchestrator"]);

export function checkFaultPaths(meta, def = {}) {
  const trigger = meta?.start?.triggerType || def.triggerType || "";
  const processType = meta?.processType || def.processType || "";
  if (BEFORE_SAVE.has(trigger)) {
    return { state: "na", note: "Not checked for this flow: it runs before a record is saved, and steps there cannot have a path for errors (if one fails, the save stops and the person sees the error).", findings: [] };
  }
  if (NO_ERROR_PATHS_PROCESS.has(processType)) {
    return { state: "na", note: "Not checked for this flow: Process Builder processes and orchestrations cannot be given a path for errors.", findings: [] };
  }
  const findings = [];
  for (const e of elementsOf(meta)) {
    if (!FAULT_STEPS.includes(e.key)) continue;
    const fault = e.node.faultConnector;
    if (isObj(fault) && fault.targetReference) continue;
    findings.push({
      check: "fault", stepType: e.kind, stepLabel: e.label, stepName: e.name,
      details: "This step has no path for errors.",
      why: "If this step fails (for example a validation rule refuses the save, a record is locked, or an action throws an error), the whole flow stops, the person sees a general error message and nobody on your team is told what happened.",
      todo: "In Flow Builder, add an error path to this step (the Fault connector). Make it tell someone, for example send an email to an admin or show the person a clear message, and then end the flow.",
    });
  }
  return { state: "ran", note: "", findings };
}

// ---------- check 3: record Ids typed into the flow ----------

// A value counts as a record Id only when it looks like one by Salesforce's own rules:
//  - 18 characters (letters and digits only): the three-character ending must be the right one for the first 15
//    (the case-suffix rule, `idForms`), and a digit must be among the first 3 characters (the object's key prefix);
//  - 15 characters: a digit among the first 3, the 6th character "0" (the character Salesforce keeps in every Id, after the
//    key prefix and the two-character server code), and at least one letter. Fifteen characters carry no checksum, so
//    this is stricter on purpose: a doubtful value is missed rather than reported (a long number, or a 15-letter word, is not an Id).
// Only places that hold typed values are read (typed values, formulas, text templates, screen text), never names, labels,
// API names, element references, connectors or the flow's own bookkeeping (processMetadataValues). Merge fields
// ({!Name.Field}) are removed from formulas and texts first, so an element called like an Id does not count.
const VALUE_KEYS = new Set(["stringValue", "expression", "text", "filterFormula", "formulaExpression", "fieldText"]);

/** True when `token` (letters and digits, nothing else) looks like a record Id by the rules above. */
export function looksLikeRecordId(token) {
  const t = String(token || "");
  if (!/^[A-Za-z0-9]+$/.test(t) || !/\d/.test(t.slice(0, 3))) return false;
  if (t.length === 18) return idForms(t.slice(0, 15))[1] === t;
  if (t.length === 15) return t[5] === "0" && /[A-Za-z]/.test(t);
  return false;
}

/** Every record-Id-like token in a text (merge fields left out). */
export function idsInText(text) {
  const clean = String(text ?? "").replace(/\{![^}]*\}/g, " ");
  const found = [];
  for (const m of clean.matchAll(/[A-Za-z0-9_]+/g)) {
    if (!found.includes(m[0]) && looksLikeRecordId(m[0])) found.push(m[0]);
  }
  return found;
}

const PREFIXES = {
  "001": "an Account", "003": "a Contact", "005": "a User", "006": "an Opportunity", "00Q": "a Lead", "500": "a Case",
  "012": "a Record Type", "00G": "a Group or Queue", "00e": "a Profile", "00E": "a Role", "00D": "an Org", "0PS": "a Permission Set",
  "01s": "a Price Book", "01t": "a Product", "00X": "an Email Template",
};

/** Where in an element a typed value sits, in words ("outcome 'Big deal': condition on Get_Account.Industry: typed value"). */
function whereWords(chain, leafKey) {
  const parts = [];
  const outcome = chain.find((c) => c.key === "rules");
  if (outcome) parts.push(`outcome '${outcome.obj.label || outcome.obj.name || ""}'`);
  const last = [...chain].reverse().find((c) => ["conditions", "filters", "inputAssignments", "assignmentItems", "inputParameters", "outputParameters", "fields", "scheduledPaths", "waitEvents"].includes(c.key));
  if (last) {
    const o = last.obj;
    if (last.key === "conditions") parts.push(`condition on ${o.leftValueReference || "a value"}`);
    else if (last.key === "filters") parts.push(`filter on field ${o.field || "a field"}`);
    else if (last.key === "inputAssignments") parts.push(`value for field ${o.field || "a field"}`);
    else if (last.key === "assignmentItems") parts.push(`value assigned to ${o.assignToReference || "a variable"}`);
    else if (last.key === "inputParameters") parts.push(`input '${o.name || ""}'`);
    else if (last.key === "fields") parts.push(`screen field '${o.name || ""}'`);
    else if (last.key === "scheduledPaths") parts.push(`scheduled path '${o.label || o.name || ""}'`);
    else parts.push(last.key);
  }
  parts.push({ stringValue: "typed value", expression: "formula", text: "text", filterFormula: "filter formula", formulaExpression: "validation formula", fieldText: "screen text" }[leafKey] || "value");
  return parts.join(": ");
}

export function checkTypedIds(meta) {
  const findings = [];
  const seen = new Set();
  for (const e of elementsOf(meta)) {
    const visit = (v, key, chain) => {
      if (Array.isArray(v)) { for (const x of v) visit(x, key, chain); return; }
      if (isObj(v)) {
        for (const [k, x] of Object.entries(v)) {
          if (k === "processMetadataValues") continue;
          visit(x, k, key ? [...chain, { key, obj: v }] : chain);
        }
        return;
      }
      if (typeof v !== "string" || !VALUE_KEYS.has(key)) return;
      for (const id of idsInText(v)) {
        const where = whereWords(chain.filter((c) => c.key !== ""), key);
        const sig = `${e.name}|${id}|${where}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
        const kind = PREFIXES[id.slice(0, 3)];
        findings.push({
          check: "id", stepType: e.kind, stepLabel: e.label, stepName: e.name,
          value: id,
          details: `The value ${id} looks like ${kind ? `the Id of ${kind}` : "a record Id"} (${id.length} characters). It sits in: ${where}.`,
          why: "Record Ids are different in every org: a sandbox, a Developer Edition org and production each have their own. A flow with an Id typed in works where it was built, then breaks or changes the wrong record after it is deployed.",
          todo: "Look the record up by something that is the same in every org (its API name, DeveloperName or name) with a Get Records step, or keep the value in a custom setting, a custom metadata record or a custom label, and refer to that.",
        });
      }
    };
    // the element itself: start at its keys so its own name and label are never read
    for (const [k, x] of Object.entries(e.node)) {
      if (k === "processMetadataValues") continue;
      visit(x, k, []);
    }
  }
  return findings;
}

// ---------- check 4: old API version ----------

const versionNumber = (v) => {
  const n = typeof v === "string" ? Number(v.trim()) : v;
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
};

/** `newest`: the newest API version the org offers (a number), or null when the list could not be read. */
export function checkApiVersion(meta, newest) {
  const v = versionNumber(meta?.apiVersion);
  const newestN = versionNumber(newest);
  if (v === null) {
    return { state: "could-not", note: "The flow's contents do not say which API version it uses, so its age could not be checked.", findings: [], apiVersion: null };
  }
  const shown = v.toFixed(1);
  const behind = newestN === null ? null : Math.floor(newestN) - Math.floor(v);
  const veryOld = v < FLOW_RULES_CHANGED_AT;
  const old = behind !== null && behind >= OLD_BY;
  if (!veryOld && !old) {
    if (newestN === null) {
      return { state: "could-not", note: `This flow uses API version ${shown}, but this page could not ask Salesforce which version is the newest, so it could not say whether that is old. Reload the page and check again.`, findings: [], apiVersion: v };
    }
    return { state: "ran", note: "", findings: [], apiVersion: v };
  }
  const parts = [];
  parts.push(`This flow uses API version ${shown}.`);
  if (newestN !== null) parts.push(`Your org offers up to ${newestN.toFixed(1)}, so it is ${behind} ${behind === 1 ? "version" : "versions"} behind.`);
  else parts.push("This page could not ask Salesforce which version is the newest.");
  if (veryOld) parts.push(`It is below ${FLOW_RULES_CHANGED_AT}.0, and flow behaviour changed in version ${FLOW_RULES_CHANGED_AT}.0.`);
  return {
    state: "ran", note: "", apiVersion: v,
    findings: [{
      check: "api", stepType: "Whole flow", stepLabel: "", stepName: "",
      details: parts.join(" "),
      why: veryOld
        ? `A flow keeps the behaviour of the API version it was saved with, and flow behaviour changed in version ${FLOW_RULES_CHANGED_AT}.0. This flow can act differently from newer flows and misses years of improvements.`
        : "A flow keeps the behaviour of the API version it was saved with. An old version can act differently from newer flows and misses improvements made since.",
      todo: "Open the flow in Flow Builder, test it in a sandbox, and save it as a new version (Flow Builder saves it with the current API version). Activate the new version only after the test.",
    }],
  };
}

// ---------- check 5: no description ----------

export function checkDescription(meta) {
  const d = typeof meta?.description === "string" ? meta.description.trim() : "";
  if (d) return [];
  return [{
    check: "desc", stepType: "Whole flow", stepLabel: "", stepName: "",
    details: "The flow has no description.",
    why: "Without a description, the next person has to open the flow and read every step to find out what it is for, who asked for it and what it must not do.",
    todo: "In Flow Builder, open the flow's settings and write a description: what it does, which team asked for it and anything it must not touch.",
  }];
}

// ---------- one flow ----------

/** Run all five checks on one flow version's Metadata.
 *  Returns {findings, checks: {loop, fault, id, api, desc}, apiVersion}; each check has {state: "ran" | "na" | "could-not", note}.
 *  `def` is the flow's FlowDefinitionView row (for its type), `newest` the newest API version the org offers (number or null). */
export function checkFlow(meta, def = {}, { newest = null } = {}) {
  const loop = checkLoops(meta);
  const fault = checkFaultPaths(meta, def);
  const ids = checkTypedIds(meta);
  const api = checkApiVersion(meta, newest);
  const desc = checkDescription(meta);
  const checks = {
    loop: { state: "ran", note: "" },
    fault: { state: fault.state, note: fault.note },
    id: { state: "ran", note: "" },
    api: { state: api.state, note: api.note },
    desc: { state: "ran", note: "" },
  };
  return { findings: [...loop, ...fault.findings, ...ids, ...api.findings, ...desc], checks, apiVersion: api.apiVersion };
}

// ---------- the results of a run ----------

/** What happened to one flow in a run. `entry`: {def, versionId, versionKind, status: "read" | "unreadable" | "stopped", meta?, plain?, raw?}.
 *  Returns the entry with `findings`, `checks`, `apiVersion` (status read), and `bucket`:
 *   "problems"  read, at least one finding
 *   "clean"     read, every check made, no finding (the checks that do not apply are named in `notes`)
 *   "partial"   read, no finding, but at least one check could not be made
 *   "unreadable", "stopped" */
export function judge(entry, { newest = null } = {}) {
  if (entry.status !== "read") return { ...entry, findings: [], checks: {}, notes: [], bucket: entry.status };
  const r = checkFlow(entry.meta, entry.def, { newest });
  const couldNot = CHECKS.filter((c) => r.checks[c.id].state === "could-not");
  const notes = CHECKS.filter((c) => r.checks[c.id].note).map((c) => ({ check: c.id, state: r.checks[c.id].state, text: r.checks[c.id].note }));
  const bucket = r.findings.length ? "problems" : couldNot.length ? "partial" : "clean";
  return { ...entry, meta: undefined, findings: r.findings, checks: r.checks, apiVersion: r.apiVersion, notes, bucket };
}

const byLabel = (a, b) => (a.def.label || a.def.apiName).localeCompare(b.def.label || b.def.apiName);

/** Order of the results, said on the page: flows with the most problems first (then by name), then the rest by name. */
export function orderResults(results) {
  const out = { problems: [], clean: [], partial: [], unreadable: [], stopped: [] };
  for (const r of results) out[r.bucket].push(r);
  out.problems.sort((a, b) => b.findings.length - a.findings.length || byLabel(a, b));
  for (const k of ["clean", "partial", "unreadable", "stopped"]) out[k].sort(byLabel);
  return out;
}

const plural = (n, one, many) => `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;

/** Counts for the summary line and the notes. `asked`: how many flows the run was for (the flows the person chose). */
export function summarize(results, asked = results.length) {
  const o = orderResults(results);
  const read = o.problems.length + o.clean.length + o.partial.length;
  const findings = o.problems.reduce((n, r) => n + r.findings.length, 0);
  const reasons = new Map();
  for (const r of o.unreadable) {
    const plain = r.plain || "Salesforce did not return the contents of this flow.";
    reasons.set(plain, (reasons.get(plain) || 0) + 1);
  }
  const byCheck = Object.fromEntries(CHECKS.map((c) => [c.id, 0]));
  for (const r of o.problems) for (const f of r.findings) byCheck[f.check]++;
  const couldNot = Object.fromEntries(CHECKS.map((c) => [c.id, results.filter((r) => r.checks?.[c.id]?.state === "could-not").length]));
  return {
    asked, read, withProblems: o.problems.length, findings, clean: o.clean.length, partial: o.partial.length,
    unreadable: o.unreadable.length, stopped: o.stopped.length, reasons: [...reasons].map(([plain, n]) => ({ plain, n })), byCheck, couldNot,
  };
}

/** The summary line: "6 of 100 flows checked. ..." (the counts of `summarize`). */
export function summaryLine(s) {
  const m = s.asked;
  const head = `${s.read.toLocaleString("en-US")} of ${plural(m, "flow", "flows")} checked`;
  const parts = [];
  if (s.read) {
    const bits = [];
    if (s.withProblems) bits.push(`${plural(s.withProblems, "flow has", "flows have")} problems (${plural(s.findings, "problem", "problems")} in all)`);
    if (s.clean) bits.push(`${plural(s.clean, "flow", "flows")} had no problems found by these five checks`);
    if (s.partial) bits.push(`${plural(s.partial, "flow", "flows")} had no problems found by the checks that could be made (see below)`);
    parts.push(`${bits.join("; ")}.`);
  }
  if (s.unreadable) parts.push(`${plural(s.unreadable, "flow", "flows")} could not be checked, so nothing can be said about ${s.unreadable === 1 ? "it" : "them"}.`);
  if (s.stopped) parts.push(`You stopped the run: ${plural(s.stopped, "flow was", "flows were")} not checked.`);
  if (!s.read && !s.unreadable && !s.stopped) parts.push("No flow was asked for.");
  return `${head}. ${parts.join(" ")}`.trim();
}

// ---------- the file ----------

export const CSV_HEADER = [
  "Flow", "Flow API name", "Flow type", "Active", "Version read", "API version", "Result", "Check", "Step type", "Step", "Step API name",
  "Details", "Why it matters", "What to do",
];

const RESULT = {
  problem: "Problem",
  clean: "No problems found by these five checks",
  partial: "No problems found by the checks that could be made",
  couldNot: "Check could not be made",
  unreadable: "Flow could not be checked",
  stopped: "Not checked (you stopped the run)",
};

/** One row per finding; one row for each check that could not be made; one row per flow read with no findings; one row per flow that could not be checked or was not checked because of Stop. */
export function csvRows(results) {
  const rows = [CSV_HEADER];
  const o = orderResults(results);
  const head = (r) => [r.def.label || r.def.apiName, r.def.apiName, plainFlowType(r.def), r.def.isActive ? "Yes" : "No", versionWords(r.versionKind, r.def.isActive)];
  const api = (r) => (r.apiVersion ? r.apiVersion.toFixed(1) : "");
  for (const r of [...o.problems, ...o.partial, ...o.clean]) {
    for (const f of r.findings) rows.push([...head(r), api(r), RESULT.problem, checkName(f.check), f.stepType, f.stepLabel, f.stepName, f.details, f.why, f.todo]);
    for (const n of r.notes.filter((x) => x.state === "could-not")) rows.push([...head(r), api(r), RESULT.couldNot, checkName(n.check), "", "", "", n.text, "", ""]);
    if (!r.findings.length) {
      const na = r.notes.filter((x) => x.state === "na").map((x) => `${checkName(x.check)}: ${x.text}`).join(" ");
      rows.push([...head(r), api(r), r.bucket === "clean" ? RESULT.clean : RESULT.partial, "", "", "", "", na, "", ""]);
    }
  }
  for (const r of o.unreadable) rows.push([...head(r), "", RESULT.unreadable, "", "", "", "", r.plain || "", "", ""]);
  for (const r of o.stopped) rows.push([...head(r), "", RESULT.stopped, "", "", "", "", "You pressed Stop before this flow was read.", "", ""]);
  return rows;
}

export const csvText = (results) => toCsv(csvRows(results));

/** "flow_check_all_active_202612131530.csv" or "flow_check_Create_Case_202612131530.csv" (local time). */
export function csvFileName(scope, stamp) {
  const what = scope?.kind === "one" ? String(scope.apiName || "flow").replace(/[^\w.-]+/g, "_").slice(0, 60) : "all_active";
  return `flow_check_${what}_${stamp}.csv`;
}

// ---------- filters ----------

/** The findings of the problem flows that pass `check` ("" = all checks). Flows left with none are dropped. */
export function filterProblems(problems, { check = "", words = [] } = {}) {
  const out = [];
  for (const r of problems) {
    const hay = `${r.def.label} ${r.def.apiName}`.toLowerCase();
    if (words.length && !words.every((w) => hay.includes(w))) continue;
    const list = check ? r.findings.filter((f) => f.check === check) : r.findings;
    if (list.length) out.push({ ...r, shown: list });
  }
  return out;
}

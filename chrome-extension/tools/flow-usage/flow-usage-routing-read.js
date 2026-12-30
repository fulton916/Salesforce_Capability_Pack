// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The place reader "routingRules" (issue #286): assignment rules, escalation rules and criteria-based sharing rules whose
// criteria use a field, standard or custom (#367). Salesforce's dependency list does not cover these rules, and they can only be
// read through the Metadata API, so this uses the pack's one fixed read (`readMetadata` in shared/metadata-read.js; types
// AssignmentRules, EscalationRules and SharingRules, already allowed; no new type, no other request).
//
// Three lists are read, each on its own, so one failure never hides the others ("X of 3 rule lists"):
//   1. AssignmentRules for Case and Lead (one call),
//   2. EscalationRules for Case,
//   3. SharingRules for the target's own object (a criteria-based sharing rule can only use fields of its own object).
// Assignment and escalation criteria can name fields of related objects (Account.Industry on a Case rule), so those two lists
// are read for every field. A custom metadata type (__mdt) and a platform event (__e) have no sharing rules, so for those the
// third list is empty and Salesforce is not asked.
//
// A field in a rule's criteria items is structured data: "uses". A field named in a rule entry's formula is text: "mentions".
// One find per rule (not per entry); an inactive rule says so. Owner-based and territory sharing rules have no field criteria
// and are never finds. In ?demo=1 `api` is null and the synthetic data under "readers.routingRules" in samples/flow_usage.json
// goes through the SAME matching.
//
// Read-only. The XML is parsed by shared/rule-xml.js (assignment and escalation) and below (sharing rules).

import { readMetadata } from "../../shared/metadata-read.js";
import { parseAssignmentRules, parseEscalationRules } from "../../shared/rule-xml.js";
import { matchFormula, matchFieldRef } from "./flow-usage-formula-match.js";
import { describeBook, resolveWithBook, describeSource, appliesToField, whyWith, unreadName } from "./flow-usage-formula-read.js";

const lc = (s) => String(s ?? "").toLowerCase();
const same = (a, b) => lc(a).trim() === lc(b).trim() && lc(a).trim() !== "";
const RANK = { uses: 0, mentions: 1, may: 2 };
const kid = (n, name) => (n ? n.children.find((c) => c.name === name) : null);
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const txt = (n) => (n ? n.text.trim() : "");

export const ASSIGNMENT_OBJECTS = ["Case", "Lead"];
export const ESCALATION_OBJECTS = ["Case"];
const LISTS = 3;

/** The criteria-based sharing rules in the `records` nodes of a SharingRules answer, as plain rules:
 *  [{object, name, label, criteria: [{field, op, value}]}]. Criteria rules and guest user rules have criteria items;
 *  owner-based and territory rules have none and are left out. */
export function parseSharingCriteriaRules(recordNodes) {
  const out = [];
  for (const rec of recordNodes || []) {
    const object = txt(kid(rec, "fullName"));
    for (const n of rec.children) {
      if (n.name !== "sharingCriteriaRules" && n.name !== "sharingGuestRules") continue;
      out.push({
        object,
        name: txt(kid(n, "fullName")),
        label: txt(kid(n, "label")),
        criteria: kids(n, "criteriaItems").map((c) => ({ field: txt(kid(c, "field")), op: txt(kid(c, "operation")), value: txt(kid(c, "value")) })),
      });
    }
  }
  return out;
}

/** Why a metadata read failed, as a reader reason. */
function metaReason(e) {
  const code = String(e?.code || "");
  if (e?.status === 403 || /INSUFFICIENT_ACCESS|API_DISABLED|API_CURRENT_USER/i.test(code) || /does not have the permission/i.test(String(e?.reason || e?.message || ""))) return "noPermission";
  return "failed";
}
const metaRaw = (e) => String(e?.message || e || "");

/** Objects that never have sharing rules: custom metadata types and platform events. */
const noSharing = (object) => /__(mdt|e)$/i.test(String(object ?? ""));

/** The source of the three lists: the org (readMetadata) or the demo data. Each returns plain rules grouped by object. */
function source(api, target, demo) {
  if (!api) {
    const d = demo?.routingRules;
    if (!d) return null;
    return {
      assignment: async () => (d.assignment || []).map((r) => ({ ...r })),
      escalation: async () => (d.escalation || []).map((r) => ({ ...r })),
      sharing: async () => (d.sharing || []).filter((r) => same(r.object, target.object)).map((r) => ({ ...r })),
    };
  }
  const perObject = (parse) => (nodes) => nodes.flatMap((rec) => parse([rec]).map((r) => ({ ...r, object: txt(kid(rec, "fullName")) })));
  return {
    assignment: async () => perObject(parseAssignmentRules)(await readMetadata(api, "AssignmentRules", ASSIGNMENT_OBJECTS)),
    escalation: async () => perObject(parseEscalationRules)(await readMetadata(api, "EscalationRules", ESCALATION_OBJECTS)),
    sharing: async () => (noSharing(target.object) ? [] : parseSharingCriteriaRules(await readMetadata(api, "SharingRules", [target.object]))),
  };
}

/** The entry numbers as words: "entry 2", "entries 1 and 3", "entries 1, 2 and 4". */
function entriesWords(ns) {
  if (ns.length === 1) return `entry ${ns[0]}`;
  return `entries ${ns.slice(0, -1).join(", ")} and ${ns[ns.length - 1]}`;
}

/** Look at the criteria and formula of each entry of one assignment or escalation rule. Returns the find or null. */
async function matchEntries(rule, book, target) {
  const finds = []; // {how, part: "criteria" | "formula", n, why}
  for (const e of rule.entries || []) {
    for (const c of e.criteria || []) {
      let ref = String(c.field ?? "").trim();
      if (ref && !ref.includes(".")) ref = `${rule.object}.${ref}`;
      const first = ref.split(".")[0];
      if (!first || !ref.includes(".")) continue;
      const roots = { [first]: { object: first, shown: "" } };
      const f = await resolveWithBook(book, (lookup) => matchFieldRef(ref, { roots, target, lookup }));
      if (f) finds.push({ how: f.how, part: "criteria", n: e.n, why: f.why });
    }
    if (typeof e.formula === "string" && e.formula.trim()) {
      const f = await resolveWithBook(book, (lookup) => matchFormula(e.formula, { home: rule.object, target, lookup }));
      if (f) finds.push({ how: f.how, part: "formula", n: e.n, why: f.why });
    }
  }
  if (!finds.length) return null;
  const how = finds.map((f) => f.how).sort((a, b) => RANK[a] - RANK[b])[0];
  const parts = [];
  for (const part of ["criteria", "formula"]) {
    const ns = [...new Set(finds.filter((f) => f.part === part).map((f) => f.n))];
    if (ns.length) parts.push(`${entriesWords(ns)} ${part}`);
  }
  const best = finds.filter((f) => f.how === how)[0];
  return { how, where: parts.join(" and "), detail: best.why };
}

/** The sharing rule's own criteria: plain field names of the rule's object ("Industry"); "Account.Industry" also counts. */
function matchSharing(rule, target) {
  for (const c of rule.criteria || []) {
    const parts = String(c.field ?? "").split(".").map((x) => x.trim());
    const field = parts[parts.length - 1];
    if (parts.length > 2 || (parts.length === 2 && !same(parts[0], rule.object))) continue;
    if (same(rule.object, target.object) && same(field, target.field)) return { how: "uses", where: "the criteria", detail: `${target.field} on this object` };
  }
  return null;
}

export async function readRoutingRules(api, target, { describe, progress = () => {}, demo = null, stopped = () => false } = {}) {
  const src = source(api, target, demo);
  if (!src) return { state: "notChecked", reason: "failed", detail: "No assignment, escalation or sharing rule data to read.", raw: "no api and no demo data" };
  const getDescribe = describeSource(api, describe, demo);
  const book = describeBook((o) => getDescribe(o));

  const lists = [
    { key: "assignment", what: "Assignment rules", names: ASSIGNMENT_OBJECTS.join(" and "), thing: "assignment rule", kind: "Assignment rule", entries: true },
    { key: "escalation", what: "Escalation rules", names: ESCALATION_OBJECTS.join(" and "), thing: "escalation rule", kind: "Escalation rule", entries: true },
    { key: "sharing", what: "Sharing rules", names: target.object, thing: "sharing rule", kind: "Sharing rule", entries: false },
  ];
  const found = [];
  const unread = [];
  const failures = [];
  let read = 0;
  for (let i = 0; i < lists.length; i++) {
    const L = lists[i];
    const listName = L.key === "sharing" ? `Sharing rules on ${target.object}` : `${L.what} (${L.names})`;
    if (stopped()) { unread.push({ name: listName, reason: "stopped" }); continue; }
    progress(`Reading assignment, escalation and sharing rules: ${i + 1} of ${LISTS}`);
    let rules;
    try {
      rules = await src[L.key]();
    } catch (e) {
      const reason = metaReason(e);
      unread.push({ name: listName, reason });
      failures.push({ reason, raw: metaRaw(e) });
      continue;
    }
    read++;
    try {
      if (L.entries) await book.fill([...new Set(rules.map((r) => r.object).filter(Boolean))]);
      for (const rule of rules) {
        const m = L.entries ? await matchEntries(rule, book, target) : matchSharing(rule, target);
        if (!m) continue;
        const inactive = L.entries && rule.active === false;
        const objectLabel = book.lookup(rule.object)?.label || rule.object || "";
        const detail = m.detail && !/ on this object$/.test(m.detail) ? `${m.where}: ${m.detail}` : m.where;
        found.push({ name: (L.key === "sharing" ? rule.label || rule.name : rule.name) || "(no name)", objectLabel, kind: L.kind, how: m.how, why: whyWith(L.thing, detail, inactive) });
      }
    } catch (e) {
      // The rules were read but could not be checked: count the list as unread, never as "none found".
      read--;
      unread.push({ name: unreadName(listName, "could not be checked"), reason: "failed" });
      failures.push({ reason: "failed", raw: metaRaw(e) });
    }
  }
  progress("");
  // Every list failed (or none was asked because of Stop): nothing was checked, so never "none found".
  if (read === 0) {
    const stoppedOnly = unread.every((u) => u.reason === "stopped");
    if (stoppedOnly) return { state: "notChecked", reason: "stopped" };
    const allNoPerm = failures.length > 0 && failures.every((f) => f.reason === "noPermission");
    return {
      state: "notChecked",
      reason: allNoPerm ? "noPermission" : "failed",
      detail: allNoPerm ? "Your user is not allowed to read assignment, escalation or sharing rules." : "Assignment, escalation and sharing rules could not be read.",
      raw: failures.map((f) => f.raw).join(" | ").slice(0, 400),
    };
  }
  const notes = [
    `Assignment rules were read for ${ASSIGNMENT_OBJECTS.join(" and ")}, escalation rules for ${ESCALATION_OBJECTS.join(" and ")}, ${noSharing(target.object) ? `and ${target.object} has no sharing rules.` : `and criteria-based sharing rules for ${target.object} only (they can only use fields of their own object). Owner-based and territory sharing rules have no field criteria.`}`,
  ];
  if (found.some((f) => f.how === "mentions")) notes.push("Mentions are text matches in a rule entry's formula.");
  // All lists read: no read/of (the line then reads like other fully checked places; "all 3" could be taken as 3 rules).
  if (read === LISTS && unread.length === 0) return { state: "checked", found, unread, notes };
  return { state: "checked", found, read, of: LISTS, unread, notes };
}

export const routingRulesReader = {
  place: "routingRules",
  applies: appliesToField,
  read: (api, target, ctx) => readRoutingRules(api, target, ctx),
};

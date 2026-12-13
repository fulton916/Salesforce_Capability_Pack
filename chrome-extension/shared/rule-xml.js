// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Plain rules out of the Metadata API answers for AssignmentRules and EscalationRules (the `records` nodes that
// `readMetadata` in metadata-read.js returns). Pure: no browser, no network. Used by "Why does this case have this owner?"
// (tools/case-routing, which re-exports these) and "What breaks if this person leaves?" (tools/leaver-check).

const txt = (n) => (n ? n.text.trim() : "");
const kid = (n, name) => (n ? n.children.find((c) => c.name === name) : null);
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);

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

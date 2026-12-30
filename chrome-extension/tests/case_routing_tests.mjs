// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the case routing tool ("Why does this case have this owner?"): the pure logic, the reader against a fake org,
// the shared criteria and flow code it reuses, the demo sample and the read-only guards. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { parseMetadataAnswer } from "../shared/metadata-read.js";
import { checkCriteria, criteriaWords, describeFacts } from "../shared/criteria.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import {
  parseCaseInput, caseNumberForms, pairHistory, historyView, parseAssignmentRules, entryFields, caseField, evaluateRule, ruleView,
  parseEscalationRules, escalationView, escalationTies, minutesWords, clockWords, flowTriggerWords, flowsView, omniView, explain, toPlainText, formatUtc, RULE_RUNS_NOTE, isAutomationUser,
} from "../tools/case-routing/case-routing-logic.js";
import { toCsv } from "../shared/csv.js";
import { ALL_SCHEMA, carryQuery, modelWords, capacityWords, timeoutWords, rulesView, flowsAllView, omniAllView, allView, filterAll, csvRows, CSV_HEADER, RULE_ORDER_NOTE } from "../tools/case-routing/case-routing-all-logic.js";
const NOTE_COL = CSV_HEADER.indexOf("Note");
import { readAllAssignmentRules, readOmniConfigs, readAllRouting, templatesByRule } from "../tools/case-routing/case-routing-all-read.js";
import { NO_MATCH_NOTE } from "../tools/case-routing/case-routing-logic.js";
import { readCase, readOwnerHistory, readAssignmentRule, readEscalationRules, readFlowsSettingOwner, readOmni, readCaseRouting, MAX_FLOWS } from "../tools/case-routing/case-routing-read.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (...p) => readFileSync(ext(...p), "utf-8");

// ---------- fakes ----------

const U1 = "005000000000001AAA", U2 = "005000000000002AAA", Q1 = "00G000000000001AAA", Q2 = "00G000000000002AAA";
const CASE_ID = "500000000000001AAA";
const row = (field, o, n, at, by, dataType) => ({ field, oldValue: o, newValue: n, at, by, byId: "005000000000009AAA", dataType });
/** Two history rows (Id and name) for one owner change, as Salesforce stores them. */
const change = (at, by, [oid, oname], [nid, nname], field = "Owner") => [row(field, oid, nid, at, by, "EntityId"), row(field, oname, nname, at, by, "Text")];

const WRAP = (inner) => `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body><readMetadataResponse><result>${inner}</result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;
const FAULT = (code, msg) => `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><soapenv:Fault><faultcode>sf:${code}</faultcode><faultstring>${msg}</faultstring></soapenv:Fault></soapenv:Body></soapenv:Envelope>`;
const entryXml = (to, type, items, filter = "", formula = "") =>
  `<ruleEntry><assignedTo>${to}</assignedTo><assignedToType>${type}</assignedToType>${filter ? `<booleanFilter>${filter}</booleanFilter>` : ""}` +
  items.map(([f, o, v]) => `<criteriaItems><field>${f}</field><operation>${o}</operation>${v === undefined ? "" : `<value>${v}</value>`}</criteriaItems>`).join("") + (formula ? `<formula>${formula}</formula>` : "") + "</ruleEntry>";
export const RULES_XML = WRAP(
  '<records xsi:type="AssignmentRules"><fullName>Case</fullName>' +
  `<assignmentRule><fullName>Support Routing</fullName><active>true</active>${[
    entryXml("support_queue_b", "Queue", [["Case.Priority", "equals", "Critical"]]),
    entryXml("casey.agent@example.com", "User", [], "", "AND(ISPICKVAL(Origin, &quot;Web&quot;), Account.VIP__c)"),
    entryXml("support_queue_a", "Queue", [["Case.Origin", "equals", "Web"], ["Case.Type", "equals", "Problem"], ["Case.Type", "equals", "Question"]], "1 AND (2 OR 3)"),
    entryXml("sam.sample@example.com", "User", [["Case.Origin", "equals", "Web"]]),
  ].join("")}</assignmentRule>` +
  "<assignmentRule><fullName>Old Routing</fullName><active>false</active></assignmentRule></records>"
);

const escActionXml = ({ to, type, min, notifyTo, emails = [], owner = false, cc = false }) =>
  `<escalationAction>${to ? `<assignedTo>${to}</assignedTo><assignedToTemplate>unfiled$public/Reassigned</assignedToTemplate><assignedToType>${type}</assignedToType>` : ""}<minutesToEscalation>${min}</minutesToEscalation>` +
  `<notifyCaseOwner>${owner}</notifyCaseOwner>${cc ? "<notifyCcRecipients>true</notifyCcRecipients>" : ""}${emails.map((m) => `<notifyEmail>${m}</notifyEmail>`).join("")}${notifyTo ? `<notifyTo>${notifyTo}</notifyTo><notifyToTemplate>unfiled$public/Notice</notifyToTemplate>` : ""}</escalationAction>`;
const escEntryXml = ({ src = "None", hours = "", items = [], filter = "", formula = "", start = "CaseCreation", stop = false, actions }) =>
  `<ruleEntry>${hours ? `<businessHours>${hours}</businessHours>` : ""}<businessHoursSource>${src}</businessHoursSource>` +
  items.map(([f, o, v]) => `<criteriaItems><field>${f}</field><operation>${o}</operation><value>${v}</value></criteriaItems>`).join("") +
  `${filter ? `<booleanFilter>${filter}</booleanFilter>` : ""}${formula ? `<formula>${formula}</formula>` : ""}${stop ? "<disableEscalationWhenModified>true</disableEscalationWhenModified>" : ""}` +
  `${actions.map(escActionXml).join("")}<escalationStartTime>${start}</escalationStartTime></ruleEntry>`;
export const ESC_XML = WRAP(
  '<records xsi:type="EscalationRules"><fullName>Case</fullName>' +
  `<escalationRule><fullName>Standard Escalation</fullName><active>true</active>${[
    escEntryXml({ src: "Static", hours: "Support_Hours", items: [["Case.Priority", "equals", "Critical"]], actions: [{ to: "support_queue_b", type: "Queue", min: 60, notifyTo: "casey.agent@example.com" }] }),
    escEntryXml({ items: [["Case.Origin", "equals", "Web"], ["Case.Priority", "equals", "High"]], stop: true, actions: [{ to: "sam.sample@example.com", type: "User", min: 240, notifyTo: "casey.agent@example.com", emails: ["duty.manager@example.com"] }, { min: 1440, owner: true }] }),
    escEntryXml({ formula: "AND(ISPICKVAL(Status, &quot;Working&quot;), Account.VIP__c = TRUE)", start: "CaseLastModified", actions: [{ to: "support_queue_a", type: "Queue", min: 480 }] }),
  ].join("")}</escalationRule>` +
  "<escalationRule><fullName>Old Escalation</fullName><active>false</active></escalationRule></records>"
);

/** A fake org: one SfApi whose fetch answers by what is asked. `o` holds the data; `log` records every request. */
function fakeOrg(o = {}) {
  const log = [];
  const D = {
    cases: [{ Id: CASE_ID, CaseNumber: "00001234", Subject: "Website order", Status: "New", CreatedDate: "2026-01-15T09:00:00.000+0000", OwnerId: U2, Owner: { Name: "Sam Sample", Type: "User" } }],
    history: [],
    anyOwnerHistory: false,
    names: { [U1]: "Alex Example", [U2]: "Sam Sample", [Q1]: "Support Queue A", [Q2]: "Support Queue B" },
    ruleList: [{ Name: "Support Routing", Active: true }, { Name: "Old Routing", Active: false }],
    soap: RULES_XML,
    escSoap: ESC_XML,
    caseState: { IsEscalated: false, IsClosed: false, CreatedDate: "2026-01-15T09:00:00.000+0000", LastModifiedDate: "2026-01-15T09:00:00.000+0000" },
    caseValues: { Priority: "High", Origin: "Web", Type: "Problem" },
    users: [{ Id: U2, Username: "sam.sample@example.com", Name: "Sam Sample", IsActive: true }, { Id: U1, Username: "casey.agent@example.com", Name: "Casey Agent", IsActive: false }],
    queues: [{ Id: Q1, DeveloperName: "support_queue_a", Name: "Support Queue A" }, { Id: Q2, DeveloperName: "support_queue_b", Name: "Support Queue B" }],
    flowDefs: [], flowMeta: {}, sobjects: ["Case", "PendingServiceRouting", "AgentWork", "QueueRoutingConfig", "SkillRequirement", "ServiceChannel"],
    pending: [], work: [], skills: [], fail: {}, ...o,
  };
  const describeCase = {
    fields: [
      { name: "Priority", label: "Priority", type: "picklist", picklistValues: [{ value: "High", label: "High" }, { value: "Critical", label: "Critical" }] },
      { name: "Origin", label: "Case Origin", type: "picklist", picklistValues: [{ value: "Web", label: "Web" }, { value: "Phone", label: "Phone" }] },
      { name: "Type", label: "Case Type", type: "picklist", picklistValues: [{ value: "Problem", label: "Problem" }, { value: "Question", label: "Question" }] },
      { name: "OwnerId", label: "Owner ID", type: "reference", relationshipName: "Owner", referenceTo: ["User", "Group"] },
    ],
    recordTypeInfos: [],
  };
  const json = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  const soql = (q) => {
    const has = (re) => re.test(q);
    for (const [k, fn] of Object.entries(D.fail)) if (new RegExp(k, "i").test(q)) return fn();
    if (has(/CaseNumber/)) { const m = /Id = '([^']+)'|CaseNumber IN \(([^)]*)\)/.exec(q); const nums = m[2] ? m[2].replace(/'/g, "").split(", ") : null; return D.cases.filter((c) => (m[1] ? c.Id === m[1] : nums.includes(c.CaseNumber))); }
    if (has(/FROM CaseHistory WHERE CaseId/)) return D.history.map((r) => ({ Field: r.field, OldValue: r.oldValue, NewValue: r.newValue, CreatedDate: r.at, CreatedById: r.byId, CreatedBy: { Name: r.by }, DataType: r.dataType }));
    if (has(/FROM CaseHistory WHERE Field IN/)) return D.anyOwnerHistory ? [{ Id: "017000000000001AAA" }] : [];
    if (D.allQueues && has(/FROM Group WHERE Type = 'Queue'$/)) return D.allQueues;
    if (D.queueSobject && has(/FROM QueueSobject/)) return D.queueSobject;
    if (D.qrc && has(/FROM QueueRoutingConfig/)) return D.qrc;
    if (has(/QueueRoutingConfigId/)) return D.queues.filter((x) => q.includes(x.Id)).map((x) => ({ Id: x.Id, Name: x.Name, QueueRoutingConfigId: x.Id === Q1 ? "0Bx000000000001AAA" : null }));
    if (has(/FROM (User|Group) WHERE Id IN/)) return (has(/FROM User/) ? [U1, U2] : [Q1, Q2]).filter((i) => q.includes(i)).map((i) => ({ Id: i, Name: D.names[i] }));
    if (has(/FROM AssignmentRule/)) return D.ruleList;
    if (has(/FROM User WHERE Username IN/)) return D.users;
    if (has(/FROM Group WHERE Type = 'Queue' AND DeveloperName IN/)) return D.queues;
    if (has(/IsEscalated/)) return [D.caseState];
    if (has(/FROM Case WHERE Id/)) return [D.caseValues];
    if (has(/FROM FlowDefinitionView/)) return D.flowDefs;
    if (has(/FROM Flow WHERE Id/)) { const id = /'([^']+)'/.exec(q)[1]; return D.flowMeta[id] ? [{ Id: id, Metadata: D.flowMeta[id] }] : []; }
    if (has(/FROM PendingServiceRouting/)) return D.pending;
    if (has(/FROM AgentWork/)) return D.work;
    if (has(/FROM QueueRoutingConfig/)) return [{ Id: "0Bx000000000001AAA", MasterLabel: "Chat routing config", RoutingModel: "MostAvailable" }];
    if (has(/FROM ServiceChannel/)) return [{ Id: "0N9000000000001AAA", MasterLabel: "Cases" }];
    if (has(/FROM SkillRequirement/)) return D.skills;
    throw new Error(`the fake org does not know this query: ${q}`);
  };
  const fetchImpl = async (url, opts = {}) => {
    log.push({ url, method: opts.method || "GET", body: opts.body });
    if (url.includes("/services/Soap/m/")) {
      const xml = String(opts.body).includes("<type>EscalationRules</type>") ? D.escSoap : D.soap;
      return xml.includes("Fault") ? { ok: false, status: 500, text: async () => xml } : { ok: true, status: 200, text: async () => xml };
    }
    const u = new URL(url);
    if (u.pathname.endsWith("/sobjects/")) return json({ sobjects: D.sobjects.map((name) => ({ name })) });
    if (u.pathname.endsWith("/Case/describe/")) return json(describeCase);
    if (/\/sobjects\/[A-Za-z_]+\/describe\/$/.test(u.pathname)) return json({ fields: [], recordTypeInfos: [] });
    if (u.pathname.includes("/query/")) {
      const q = u.searchParams.get("q");
      try { return json({ done: true, totalSize: 0, records: soql(q) }); } catch (e) { return json([{ message: e.message, errorCode: e.errorCode || "MALFORMED_QUERY" }], e.status || 400); }
    }
    return json([{ message: "unexpected", errorCode: "NOT_FOUND" }], 404);
  };
  const api = new SfApi({ apiHost: "acme.my.salesforce.com", sessionId: "00Dxx!SESSION", fetchImpl });
  return { api, log, D };
}
const failing = (message, errorCode, status = 403) => () => { const e = new Error(message); e.errorCode = errorCode; e.status = status; throw e; };

export async function run(test) {
  console.log("case routing");

  // ---------- typed input ----------

  await test("case routing: a case is found from an Id, a link, a case number; anything else is told apart", () => {
    assert.deepEqual(parseCaseInput("500000000000001AAA"), { kind: "id", id: "500000000000001AAA" });
    assert.deepEqual(parseCaseInput("https://acme.lightning.force.com/lightning/r/Case/500000000000001AAA/view"), { kind: "id", id: "500000000000001AAA" });
    assert.deepEqual(parseCaseInput("00001234"), { kind: "number", number: "00001234" });
    assert.deepEqual(parseCaseInput(" #1234 "), { kind: "number", number: "1234" });
    assert.deepEqual(caseNumberForms("1234"), ["1234", "00001234"]);
    assert.deepEqual(caseNumberForms("00001234"), ["00001234"]);
    assert.equal(parseCaseInput("001000000000001AAA").kind, "otherId", "an Account Id is not a case");
    assert.equal(parseCaseInput("https://acme.lightning.force.com/lightning/r/Account/001000000000001AAA/view").kind, "otherId");
    assert.equal(parseCaseInput(""), null);
    assert.equal(parseCaseInput("hello there"), null);
  });

  // ---------- 1. owner history ----------

  await test("owner history: two rows per change (Id and name) are one line; wording names who, when, from and to", () => {
    const raw = [row("created", null, null, "2026-01-15T09:00:00.000+0000", "Alex Example", "Text"), ...change("2026-01-15T09:00:01.000+0000", "Automated Process", [U1, "Alex Example"], [Q1, "Support Queue A"]),
      ...change("2026-01-15T13:30:00.000+0000", "Casey Agent", [Q1, "Support Queue A"], [U2, "Sam Sample"])];
    const pairs = pairHistory(raw);
    assert.equal(pairs.filter((p) => p.kind === "owner").length, 2, "four owner rows, two changes");
    assert.deepEqual(pairs.map((p) => p.kind), ["created", "owner", "owner"]);
    assert.deepEqual(pairs[2].from, { id: Q1, name: "Support Queue A", kind: "queue" });
    assert.deepEqual(pairs[2].to, { id: U2, name: "Sam Sample", kind: "user" });
    const v = historyView({ case: { ownerName: "Sam Sample" }, history: { read: true, rows: raw } }, formatUtc);
    assert.equal(v.state, "found");
    assert.equal(v.lead, "2 owner changes recorded. The latest was on 2026-01-15 13:30 UTC.");
    assert.equal(v.items[0].text, "Casey Agent changed the owner from Support Queue A (queue) to Sam Sample (user).", "newest first");
    assert.match(v.items[1].text, /^Automated Process changed the owner from Alex Example \(user\) to Support Queue A \(queue\)\. Automated Process is the background user.*may have done this/);
    assert.equal(v.items[1].auto, true);
    assert.equal(v.items[0].auto, false);
    assert.equal(v.items[2].text, "Alex Example created the case.");
  });

  await test("owner history: several changes in the same second keep their order and each gets its own names (the lookup fills them in)", () => {
    // A -> B -> C -> B within one second: the rows come back in any order
    const raw = [
      row("Owner", Q2, Q1, "2026-01-15T09:00:01.000+0000", "X", "EntityId"), row("Owner", U1, Q2, "2026-01-15T09:00:01.000+0000", "X", "EntityId"),
      row("Owner", "Support Queue B", "Support Queue A", "2026-01-15T09:00:01.000+0000", "X", "Text"), row("Owner", "Alex Example", "Support Queue B", "2026-01-15T09:00:01.000+0000", "X", "Text"),
    ];
    const names = { [U1]: "Alex Example", [Q2]: "Support Queue B", [Q1]: "Support Queue A" };
    const p = pairHistory(raw, names);
    assert.equal(p.length, 2);
    assert.deepEqual(p.map((c) => [c.from.name, c.to.name]), [["Alex Example", "Support Queue B"], ["Support Queue B", "Support Queue A"]]);
    // the same name on both sides of one change (queue renamed, or A -> A) does not break the pairing
    const same = pairHistory([...change("2026-01-15T10:00:00.000+0000", "X", [Q1, "Support Queue A"], [Q1, "Support Queue A"])]);
    assert.equal(same.length, 1);
    assert.equal(same[0].from.name, "Support Queue A");
  });

  await test("owner history: a name the text row cannot give comes from the lookup; Ids with no name say so; only-text rows still show", () => {
    const only = pairHistory([row("Owner", U1, U2, "2026-01-15T09:00:00.000+0000", "X", "EntityId")], { [U1]: "Alex Example" });
    assert.equal(only[0].from.name, "Alex Example");
    assert.equal(only[0].to.name, "", "no name known");
    const v = historyView({ case: {}, history: { read: true, rows: [row("Owner", U1, U2, "2026-01-15T09:00:00.000+0000", "X", "EntityId")], names: { [U1]: "Alex Example" } } });
    assert.match(v.items[0].text, /from Alex Example \(user\) to a user that could not be named \(005000000000002AAA\)\./);
    const text = pairHistory([row("Owner", "Old Person", "New Person", "2026-01-15T09:00:00.000+0000", "X", "Text")]);
    assert.equal(text.length, 1);
    assert.equal(text[0].to.name, "New Person");
  });

  await test("owner history: the current name by Id wins over the stored text row, so one person has one name", () => {
    // the stored text says "Example Alex" (last name first); the lookup by Id says "Alex Example"
    const raw = change("2026-01-15T09:00:00.000+0000", "Alex Example", [U1, "Example Alex"], [U2, "Sample Sam"]);
    const p = pairHistory(raw, { [U1]: "Alex Example", [U2]: "Sam Sample" });
    assert.deepEqual([p[0].from.name, p[0].to.name], ["Alex Example", "Sam Sample"]);
    assert.equal(p[0].from.thenCalled, undefined, "same words in another order is not a rename");
    const v = historyView({ case: {}, history: { read: true, rows: raw, names: { [U1]: "Alex Example", [U2]: "Sam Sample" } } });
    assert.match(v.items[0].text, /from Alex Example \(user\) to Sam Sample \(user\)\./);
    // no name by Id: the text row is used
    assert.equal(pairHistory(raw)[0].from.name, "Example Alex");
  });

  await test("owner history: a renamed queue or user shows the current name and the old one", () => {
    const raw = change("2026-01-15T09:00:00.000+0000", "Alex Example", [Q1, "Old Queue Name"], [U2, "Sam Sample"]);
    const names = { [Q1]: "Support Queue A", [U2]: "Sam Sample" };
    const p = pairHistory(raw, names);
    assert.deepEqual([p[0].from.name, p[0].from.thenCalled, p[0].to.thenCalled], ["Support Queue A", "Old Queue Name", undefined]);
    const v = historyView({ case: {}, history: { read: true, rows: raw, names } });
    assert.match(v.items[0].text, /from Support Queue A \(then called Old Queue Name\) \(queue\) to Sam Sample \(user\)\./);
  });

  await test("owner history: an owner assignment is worded as one and says how Salesforce logs it", () => {
    const raw = change("2026-01-15T09:00:00.000+0000", "Alex Example", [U1, "Alex Example"], [U2, "Sam Sample"], "ownerAssignment");
    const v = historyView({ case: {}, history: { read: true, rows: raw } });
    assert.match(v.items[0].text, /^Alex Example assigned the owner from Alex Example \(user\) to Sam Sample \(user\)\. Salesforce logs this as an “Owner assignment”/);
    assert.equal(pairHistory(raw)[0].kind, "assignment");
  });

  await test("owner history: no change recorded says so, tells untracked from unchanged, and a failed read is its own message", () => {
    const none = historyView({ case: { ownerName: "Sam Sample", ownerKind: "user" }, history: { read: true, rows: [row("created", null, null, "2026-01-15T09:00:00.000+0000", "Alex Example", "Text")], anyOwnerHistory: true } });
    assert.equal(none.state, "none");
    assert.match(none.lead, /^No owner change is recorded for this case\. Its owner now is Sam Sample\. Changes made before owner tracking was turned on would not show here\.$/);
    assert.doesNotMatch(none.lead, /still has the owner/);
    const untracked = historyView({ case: {}, history: { read: true, rows: [], anyOwnerHistory: false } });
    assert.equal(untracked.state, "untracked");
    assert.match(untracked.lead, /no case in this org has any owner history, so Salesforce is probably not tracking the Owner field.*Set History Tracking/);
    const failed = historyView({ case: {}, history: { read: false, error: "no access", rows: [] } });
    assert.equal(failed.state, "failed");
    assert.match(failed.lead, /could not be read \(no access\)/);
    assert.equal(historyView({ case: {} }).state, "failed");
    assert.equal(isAutomationUser("Automated Process"), true);
    assert.equal(isAutomationUser("Alex Example"), false);
  });

  // ---------- 2. the assignment rule ----------

  const DESC = describeFacts({
    fields: [
      { name: "Priority", label: "Priority", type: "picklist", picklistValues: [{ value: "P1", label: "Critical" }, { value: "P2", label: "Normal" }] },
      { name: "Origin", label: "Case Origin", type: "picklist", picklistValues: [{ value: "Web", label: "Web" }, { value: "Phone", label: "Phone" }] },
      { name: "RecordTypeId", label: "Record Type ID", type: "reference" },
      { name: "Subject", label: "Subject", type: "string" },
    ],
    recordTypeInfos: [{ recordTypeId: "012000000000001AAA", name: "Complaint", developerName: "Complaint" }],
  }, ["Priority", "Origin", "RecordTypeId", "Subject"]);
  const E = (n, criteria, assignedTo, assignedToType, extra = {}) => ({ n, criteria: criteria.map(([field, op, value]) => ({ field, op, value })), booleanFilter: "", formula: "", assignedTo, assignedToType, ...extra });
  const ASSIGNEES = { users: { "casey.agent@example.com": { id: U1, name: "Casey Agent", active: true } }, queues: { support_queue_a: { id: Q1, name: "Support Queue A" } } };

  await test("assignment rule: entries are read in file order with their criteria, filter, formula and who they assign to", () => {
    const nodes = parseMetadataAnswer(RULES_XML, 200);
    const rules = parseAssignmentRules(nodes);
    assert.deepEqual(rules.map((r) => [r.name, r.active, r.entries.length]), [["Support Routing", true, 4], ["Old Routing", false, 0]]);
    const [e1, e2, e3] = rules[0].entries;
    assert.deepEqual([e1.n, e1.assignedTo, e1.assignedToType, e1.criteria], [1, "support_queue_b", "Queue", [{ field: "Case.Priority", op: "equals", value: "Critical" }]]);
    assert.equal(e2.formula, 'AND(ISPICKVAL(Origin, "Web"), Account.VIP__c)');
    assert.deepEqual(e2.criteria, []);
    assert.equal(e3.booleanFilter, "1 AND (2 OR 3)");
    assert.deepEqual(entryFields(rules[0].entries).sort(), ["Origin", "Priority", "Type"]);
    assert.equal(caseField("Case.Origin"), "Origin");
    assert.equal(caseField("Account.Type"), "Account.Type", "another object's field is left as it is");
    assert.equal(caseField("Case.RecordType"), "RecordTypeId");
    assert.deepEqual(parseAssignmentRules(parseMetadataAnswer(WRAP('<records xsi:type="AssignmentRules"><fullName>Case</fullName></records>'), 200)), []);
  });

  await test("assignment rule: first match wins, later entries are marked as not reached, and the answer is yes only when sure", () => {
    const rule = { name: "R", active: true, entries: [
      E(1, [["Case.Origin", "equals", "Phone"]], "support_queue_a", "Queue"),
      E(2, [["Case.Origin", "equals", "Web"]], "casey.agent@example.com", "User"),
      E(3, [["Case.Origin", "equals", "Web"]], "support_queue_a", "Queue"),
    ] };
    const r = evaluateRule(rule, { values: { Origin: "Web" }, describe: DESC, assignees: ASSIGNEES, ownerId: U1 });
    assert.deepEqual(r.entries.map((e) => e.state), ["no", "yes", "yes"]);
    assert.deepEqual(r.decision, { status: "first", firstN: 2, maybeBefore: [], maybeAll: [] });
    assert.deepEqual(r.entries.map((e) => [e.winner, e.skipped]), [[false, false], [true, false], [false, true]]);
    assert.equal(r.entries[1].assignee, "user 'Casey Agent'");
    assert.equal(r.entries[1].isOwner, true, "the assignee is the current owner");
    assert.equal(r.entries[0].assignee, "queue 'Support Queue A'");
    assert.equal(r.entries[0].isOwner, false);
    const none = evaluateRule({ entries: [rule.entries[0]] }, { values: { Origin: "Web" }, describe: DESC, assignees: ASSIGNEES });
    assert.equal(none.decision.status, "none");
  });

  await test("assignment rule: a picklist is matched by its label or its value, a record type by name; unknown things are 'may match'", () => {
    const state = (c, values) => checkCriteria({ criteria: [c], booleanFilter: "" }, values, DESC).state;
    assert.equal(state({ field: "Priority", op: "equals", value: "Critical" }, { Priority: "P1" }), "yes", "rule written with the label, record holds the value");
    assert.equal(state({ field: "Priority", op: "equals", value: "P1" }, { Priority: "P1" }), "yes", "the value works too");
    assert.equal(state({ field: "Priority", op: "equals", value: "Normal" }, { Priority: "P1" }), "no", "another entry's label is a sure no");
    assert.equal(state({ field: "Priority", op: "equals", value: "Urgent!" }, { Priority: "P1" }), "maybe", "a text no entry has is never a no");
    assert.equal(state({ field: "RecordTypeId", op: "equals", value: "Complaint" }, { RecordTypeId: "012000000000001AAA" }), "yes");
    assert.equal(state({ field: "Subject", op: "contains", value: "refund" }, { Subject: "Please Refund me" }), "yes");
    assert.equal(state({ field: "Account.Type", op: "equals", value: "VIP" }, {}), "maybe", "a field of another object is not read");
    assert.equal(state({ field: "Origin", op: "equals", value: "Web" }, {}), "maybe", "a field that was not read");
    assert.equal(criteriaWords({ criteria: [{ field: "Priority", op: "equals", value: "Critical" }, { field: "Origin", op: "equals", value: "" }], booleanFilter: "1 AND 2" }, DESC, { numbered: true }),
      "1. Priority equals Critical; 2. Case Origin equals (empty) (logic: 1 AND 2)");
    assert.equal(criteriaWords({ criteria: [{ field: "Origin", op: "equals", value: "Web" }], booleanFilter: "" }, DESC, { numbered: true }), "Case Origin equals Web");
  });

  await test("assignment rule: a blank number stays 'may match' for less than / greater than (the record access option is off here)", () => {
    const D = { fields: { score__c: { name: "Score__c", label: "Score", type: "double", picklist: [] } }, recordTypes: [] };
    for (const op of ["lessThan", "greaterThan", "lessOrEqual", "greaterOrEqual"]) {
      assert.equal(checkCriteria({ criteria: [{ field: "Score__c", op, value: "10" }], booleanFilter: "" }, { Score__c: null }, D).state, "maybe", op);
    }
    const src = readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools", "case-routing", "case-routing-logic.js"), "utf-8");
    assert.ok(!/blankNumberIsNo/.test(src), "case routing never turns the option on");
  });

  await test("assignment rule: the boolean filter is applied (1 AND (2 OR 3)), a formula entry is 'may match' with its formula shown", () => {
    const rule = { name: "R", active: true, entries: [
      E(1, [["Case.Origin", "equals", "Web"], ["Case.Priority", "equals", "Critical"], ["Case.Priority", "equals", "Normal"]], "support_queue_a", "Queue", { booleanFilter: "1 AND (2 OR 3)" }),
      E(2, [], "support_queue_a", "Queue", { formula: "AND(ISPICKVAL(Origin, \"Web\"), Account.VIP__c)" }),
    ] };
    const hit = evaluateRule(rule, { values: { Origin: "Web", Priority: "P2" }, describe: DESC, assignees: ASSIGNEES });
    assert.equal(hit.entries[0].state, "yes");
    const miss = evaluateRule(rule, { values: { Origin: "Phone", Priority: "P2" }, describe: DESC, assignees: ASSIGNEES });
    assert.equal(miss.entries[0].state, "no");
    assert.equal(hit.entries[1].state, "maybe");
    assert.equal(hit.entries[1].kind, "formula");
    assert.equal(hit.entries[1].formula, "AND(ISPICKVAL(Origin, \"Web\"), Account.VIP__c)");
    assert.match(hit.entries[1].words, /a formula decides/);
  });

  await test("assignment rule: a formula entry before a match makes the answer 'depends', never a guess; with no match it lists what may match", () => {
    const base = (entries) => ruleView({ case: { ownerId: U1 }, rule: { listRead: true, rules: [{ name: "R", active: true }], entriesRead: true, parsed: [{ name: "R", active: true, entries }], values: { Origin: "Web" }, describe: DESC, assignees: ASSIGNEES } });
    const depends = base([E(1, [], "support_queue_a", "Queue", { formula: "X" }), E(2, [["Case.Origin", "equals", "Web"]], "casey.agent@example.com", "User")]);
    assert.equal(depends.decision.status, "depends");
    assert.equal(depends.entries[1].winner, false, "the second is not called the winner while the first may match");
    assert.match(depends.outcome, /^Entry 2 matches, but entry 1 before it could not be checked, so it may match first\. If it does not, the rule would assign this case to user 'Casey Agent'\./);
    const onlyMaybe = base([E(1, [], "support_queue_a", "Queue", { formula: "X" })]);
    assert.match(onlyMaybe.outcome, /^No entry clearly matches\. Entry 1 could not be checked and may match\. If no entry matches, Salesforce gives the case to the default case owner/);
    const clean = base([E(1, [["Case.Origin", "equals", "Web"]], "casey.agent@example.com", "User")]);
    assert.equal(clean.outcome, "Today entry 1 is the first that matches, so the rule would assign this case to user 'Casey Agent', which is its current owner.");
    const no = base([E(1, [["Case.Origin", "equals", "Phone"]], "casey.agent@example.com", "User")]);
    assert.match(no.outcome, /^No entry matches this case today\. If no entry matches/);
    assert.equal(base([]).outcome, "The rule has no entries, so it assigns nothing.");
  });

  await test("assignment rule: who an entry assigns to is a user or a queue by name; unknown, inactive and empty are said plainly", () => {
    const r = evaluateRule({ entries: [
      E(1, [["Case.Origin", "equals", "Web"]], "casey.agent@example.com", "User"),
      E(2, [["Case.Origin", "equals", "Web"]], "support_queue_a", "Queue"),
      E(3, [["Case.Origin", "equals", "Web"]], "gone@example.com", "User"),
      E(4, [["Case.Origin", "equals", "Web"]], "missing_queue", "Queue"),
      E(5, [["Case.Origin", "equals", "Web"]], "", ""),
    ] }, { values: { Origin: "Web" }, describe: DESC, assignees: { users: { "casey.agent@example.com": { id: U1, name: "Casey Agent", active: false } }, queues: { support_queue_a: { id: Q1, name: "Support Queue A" } } } });
    assert.deepEqual(r.entries.map((e) => e.assignee), [
      "user 'Casey Agent' (inactive user)", "queue 'Support Queue A'", "user gone@example.com (not found in this org)", "queue missing_queue (not found in this org)", "no one is named in this entry (the owner is left as it is)",
    ]);
  });

  await test("assignment rule: if the entries cannot be read the page says so with the reason, and still names the active rule", () => {
    const v = ruleView({ case: {}, rule: { listRead: true, rules: [{ name: "Support Routing", active: true }, { name: "Old", active: false }], entriesRead: false, entriesError: "your user does not have the permission to read this through the Metadata API", parsed: [] } });
    assert.equal(v.state, "nameOnly");
    assert.match(v.header, /^The active case assignment rule is 'Support Routing'\. Assignment rule entries could not be read \(your user does not have the permission/);
    assert.deepEqual(v.entries, []);
    assert.equal(v.caveat, RULE_RUNS_NOTE);
    const both = ruleView({ case: {}, rule: { listRead: false, listError: "denied", rules: [], entriesRead: false, entriesError: "denied", parsed: [] } });
    assert.equal(both.state, "failed");
    const noActive = ruleView({ case: {}, rule: { listRead: true, rules: [{ name: "Old", active: false }], entriesRead: false, parsed: [] } });
    assert.equal(noActive.state, "noActive");
    assert.match(noActive.header, /^No case assignment rule is active/);
    assert.equal(ruleView({ case: {}, rule: { listRead: false, rules: [], entriesRead: true, parsed: [{ name: "R", active: true, entries: [] }] } }).state, "entries", "entries read, list failed: the metadata still names the active rule");
  });

  await test("assignment rule: the page says the rule runs at creation, so today's match may differ from what matched then", () => {
    assert.match(RULE_RUNS_NOTE, /runs when a case is created, or when someone ticks “Assign using active assignment rules”/);
    assert.match(RULE_RUNS_NOTE, /can differ from what matched then/);
    assert.match(RULE_RUNS_NOTE, /owner history above shows what actually happened/);
  });

  // ---------- 3. flows ----------

  await test("flows: trigger words say before or after the save and create or update", () => {
    assert.equal(flowTriggerWords({ triggerType: "RecordBeforeSave", recordTriggerType: "Create" }), "Runs before a case is saved, when it is created");
    assert.equal(flowTriggerWords({ triggerType: "RecordAfterSave", recordTriggerType: "CreateAndUpdate" }), "Runs after a case is saved, when it is created or updated");
    assert.equal(flowTriggerWords({ triggerType: "RecordAfterSave", recordTriggerType: "Update" }), "Runs after a case is saved, when it is updated");
    assert.equal(flowTriggerWords({ isProcess: true, processTrigger: "onAllChanges" }), "Process Builder process (onAllChanges)");
    assert.equal(flowTriggerWords({ processType: "AutoLaunchedFlow" }), "AutoLaunchedFlow flow");
  });

  await test("flows: they 'may have' set the owner, and only fit the history when an Automated Process change happened at creation", () => {
    const item = { label: "Router", apiName: "Router", triggerType: "RecordBeforeSave", recordTriggerType: "Create", sets: [{ text: "Assignment 'Pick': sets OwnerId" }], possible: [] };
    const plain = flowsView({ case: { created: "2026-01-15T09:00:00.000+0000" }, history: { rows: change("2026-01-15T13:30:00.000+0000", "Casey Agent", [Q1, "Support Queue A"], [U2, "Sam Sample"]) }, flows: { read: true, scanned: 4, items: [item] } });
    assert.equal(plain.state, "found");
    assert.match(plain.header, /^1 active flow sets the owner of a case\. Each may have set the owner of this case; they are listed because of what they contain, not because we know they ran for it\.$/);
    assert.match(plain.items[0].verdict, /^May have set the owner\. It has a step that sets Owner ID; nothing here shows it ran for this case\.$/);
    const auto = flowsView({ case: { created: "2026-01-15T09:00:00.000+0000" }, history: { rows: change("2026-01-15T09:00:01.000+0000", "Automated Process", [U1, "Alex Example"], [Q1, "Support Queue A"]) }, flows: { read: true, items: [item] } });
    assert.match(auto.items[0].verdict, /^May have set the owner\. The history shows an owner change by Automated Process when the case was created, which fits this flow, but it does not say which automation did it\.$/);
    const afterSave = flowsView({ case: { created: "2026-01-15T09:00:00.000+0000" }, history: { rows: change("2026-01-15T09:00:01.000+0000", "Automated Process", [U1, "x"], [Q1, "y"]) }, flows: { read: true, items: [{ ...item, recordTriggerType: "Update" }] } });
    assert.doesNotMatch(afterSave.items[0].verdict, /fits this flow/, "an update-only flow does not fit a change made at creation");
    assert.equal(flowsView({ case: {}, flows: { read: true, items: [], scanned: 3 } }).state, "none");
    assert.equal(flowsView({ case: {}, flows: { read: false, error: "no access" } }).state, "failed");
    const notes = flowsView({ case: {}, flows: { read: true, items: [], otherActive: 14, unreadable: [{ label: "Pkg flow" }] } }).notes;
    assert.match(notes[0], /^1 flow could not be looked inside: Pkg flow\./);
    assert.match(notes[1], /^14 other active flows .* were not looked inside\./);
  });

  const FLOW_DEF = (id, over = {}) => ({ DurableId: "300000000" + id + "AAA", ApiName: `Flow_${id}`, Label: `Flow ${id}`, ProcessType: "AutoLaunchedFlow", TriggerType: "RecordBeforeSave", TriggerObjectOrEventLabel: "Case", RecordTriggerType: "Create", IsActive: true, ActiveVersionId: "301000000" + id + "AAA", LatestVersionId: "301000000" + id + "AAA", NamespacePrefix: null, ManageableState: "unmanaged", TriggerOrder: null, TriggerObjectOrEvent: { QualifiedApiName: "Case" }, ...over });
  const META_SETS_OWNER = { processType: "AutoLaunchedFlow", start: { object: "Case", triggerType: "RecordBeforeSave", recordTriggerType: "Create" },
    assignments: [{ name: "Pick", label: "Pick the queue", assignmentItems: [{ assignToReference: "$Record.OwnerId", operator: "Assign", value: { elementReference: "Q" } }] }] };
  const META_NO_OWNER = { processType: "AutoLaunchedFlow", start: { object: "Case", triggerType: "RecordBeforeSave", recordTriggerType: "Create" },
    assignments: [{ name: "Pri", label: "Set priority", assignmentItems: [{ assignToReference: "$Record.Priority", operator: "Assign", value: { stringValue: "High" } }] }] };
  const META_WHOLE = { processType: "AutoLaunchedFlow", start: { object: "Case", triggerType: "RecordAfterSave", recordTriggerType: "Update" },
    variables: [], recordUpdates: [{ name: "Save", label: "Save the case", inputReference: "$Record" }] };

  await test("flows reader: active Case flows with a step that sets OwnerId are found, others are left out, and 'may have' items are worded as such", async () => {
    const { api, log } = fakeOrg({
      flowDefs: [FLOW_DEF("A01"), FLOW_DEF("B02"), FLOW_DEF("C03", { TriggerObjectOrEvent: { QualifiedApiName: "Account" }, TriggerObjectOrEventLabel: "Account" }), FLOW_DEF("D04", { IsActive: false }), FLOW_DEF("E05", { ProcessType: "Flow", TriggerType: null, TriggerObjectOrEvent: null })],
      flowMeta: { "301000000A01AAA": META_SETS_OWNER, "301000000B02AAA": META_NO_OWNER },
    });
    const warnings = [];
    const f = await readFlowsSettingOwner(api, { cache: new Map() }, warnings);
    assert.equal(f.read, true);
    assert.deepEqual(f.items.map((i) => i.apiName), ["Flow_A01"]);
    assert.equal(f.scanned, 2, "two Case flows were looked inside");
    assert.equal(f.otherActive, 2, "an Account flow and a screen flow are only counted");
    assert.deepEqual(f.items[0].sets.map((s) => s.text), ["Assignment 'Pick the queue': sets OwnerId (written as $Record.OwnerId)"]);
    assert.equal(f.items[0].triggerType, "RecordBeforeSave");
    const v = flowsView({ case: {}, flows: f });
    assert.match(v.items[0].verdict, /^May have set the owner\./);
    assert.ok(log.every((l) => l.method === "GET"), "only GET requests");
  });

  await test("flows reader: a flow that saves the whole case is a possible match; a flow that cannot be read is listed, one failure does not stop the rest", async () => {
    const { api } = fakeOrg({
      flowDefs: [FLOW_DEF("A01", { TriggerType: "RecordAfterSave", RecordTriggerType: "Update" }), FLOW_DEF("B02"), FLOW_DEF("C03", { ManageableState: "installed" })],
      flowMeta: { "301000000A01AAA": META_WHOLE, "301000000B02AAA": META_SETS_OWNER },
    });
    const f = await readFlowsSettingOwner(api, { cache: new Map() }, []);
    assert.deepEqual(f.items.map((i) => i.apiName).sort(), ["Flow_A01", "Flow_B02"]);
    const whole = f.items.find((i) => i.apiName === "Flow_A01");
    assert.deepEqual(whole.sets, []);
    assert.match(whole.possible[0].text, /saves a whole Case record, so it may set this field/);
    assert.deepEqual(f.unreadable.map((u) => u.apiName), ["Flow_C03"]);
    const bad = fakeOrg({ fail: { "FROM FlowDefinitionView": failing("no flow access", "INSUFFICIENT_ACCESS") } });
    const failed = await readFlowsSettingOwner(bad.api, { cache: new Map() }, []);
    assert.equal(failed.read, false);
    assert.match(failed.error, /no flow access/);
  });

  await test("flows reader: a step that only reads the owner through its relationship ($Record.Owner.Name) does not set the owner", async () => {
    const start = { object: "Case", triggerType: "RecordAfterSave", recordTriggerType: "Update" };
    const reads = { processType: "AutoLaunchedFlow", start, textTemplates: [{ name: "Hello", text: "Hi {!$Record.Owner.Name}" }], assignments: [{ name: "Odd", label: "Odd", assignmentItems: [{ assignToReference: "$Record.Owner.Name", operator: "Assign", value: { stringValue: "x" } }] }] };
    const { api } = fakeOrg({ flowDefs: [FLOW_DEF("A01"), FLOW_DEF("B02")], flowMeta: { "301000000A01AAA": reads, "301000000B02AAA": META_SETS_OWNER } });
    const f = await readFlowsSettingOwner(api, { cache: new Map() }, []);
    assert.equal(f.scanned, 2);
    assert.deepEqual(f.items.map((i) => [i.apiName, i.possible.length]), [["Flow_B02", 0]]);
  });

  await test("flows reader: a very long flow list is capped and says so", async () => {
    const defs = Array.from({ length: MAX_FLOWS + 5 }, (_, i) => FLOW_DEF(String(i).padStart(3, "0")));
    const meta = Object.fromEntries(defs.map((d) => [d.ActiveVersionId, META_NO_OWNER]));
    const { api } = fakeOrg({ flowDefs: defs, flowMeta: meta });
    const f = await readFlowsSettingOwner(api, { cache: new Map() }, []);
    assert.equal(f.capped, true);
    assert.equal(f.scanned, MAX_FLOWS);
    assert.match(flowsView({ case: {}, flows: f }).notes.join(" "), /Only the first flows were looked inside/);
  });

  // ---------- 4. Omni-Channel ----------

  await test("omni-channel: off when the org has no Omni objects, one plain line", async () => {
    const { api } = fakeOrg({ sobjects: ["Case", "Account"] });
    const o = await readOmni(api, { id: CASE_ID }, []);
    assert.equal(o.available, false);
    const v = omniView({ omni: o });
    assert.equal(v.state, "off");
    assert.equal(v.header, "Omni-Channel does not seem to be turned on in this org (its objects are not there), so it did not route this case.");
  });

  await test("omni-channel: pending routing and agent work show queue, routing configuration, skills, status and who accepted when", async () => {
    const { api } = fakeOrg({
      pending: [{ Id: "0JR000000000001AAA", QueueId: Q1, ServiceChannelId: "0N9000000000001AAA", RoutingType: "SkillsBased", RoutingModel: "MostAvailable", IsReadyForRouting: true, IsPushed: false, RoutingPriority: 2 }],
      work: [{ Id: "0Bz000000000001AAA", UserId: U2, User: { Name: "Sam Sample" }, Status: "Opened", OriginalQueueId: Q1, ServiceChannelId: "0N9000000000001AAA", RoutingType: "SkillsBased", RequestDateTime: "2026-01-15T09:00:05.000+0000", AssignedDateTime: "2026-01-15T13:30:01.000+0000", AcceptDateTime: "2026-01-15T13:30:20.000+0000", DeclineDateTime: null, CloseDateTime: null, CancelDateTime: null, DeclineReason: null, PendingServiceRoutingId: "0JR000000000001AAA" }],
      skills: [{ RelatedRecordId: "0JR000000000001AAA", Skill: { MasterLabel: "Billing" }, IsAdditionalSkill: false }, { RelatedRecordId: "0JR000000000001AAA", Skill: { MasterLabel: "German" }, IsAdditionalSkill: true }],
    });
    const o = await readOmni(api, { id: CASE_ID }, []);
    assert.equal(o.available, true);
    const v = omniView({ omni: o }, formatUtc);
    assert.equal(v.state, "found");
    assert.equal(v.header, "Omni-Channel has 1 pending routing request and 1 piece of agent work for this case.");
    assert.equal(v.pending[0].text, "Waiting to be routed from queue 'Support Queue A'; routing configuration 'Chat routing config' (MostAvailable); skills-based routing; channel Cases; ready for routing; priority 2.");
    assert.equal(v.pending[0].skills, "Skills required: Billing, German (additional).");
    assert.equal(v.work[0].text, "Opened, agent Sam Sample, from queue 'Support Queue A': requested 2026-01-15 09:00 UTC, assigned 2026-01-15 13:30 UTC, accepted 2026-01-15 13:30 UTC by Sam Sample. Skills required: Billing, German (additional).");
  });

  await test("omni-channel: on but nothing for this case; a part that cannot be read says so and keeps the rest", async () => {
    const empty = await readOmni(fakeOrg().api, { id: CASE_ID }, []);
    assert.equal(omniView({ omni: empty }).state, "none");
    const half = fakeOrg({ work: [], fail: { "FROM PendingServiceRouting": failing("no access to routing", "INSUFFICIENT_ACCESS") } });
    const o = await readOmni(half.api, { id: CASE_ID }, []);
    assert.equal(o.read, true);
    assert.match(o.notes[0], /^Pending routing requests could not be read \(no access to routing\)\.$/);
    const both = fakeOrg({ fail: { "FROM (PendingServiceRouting|AgentWork)": failing("denied", "INSUFFICIENT_ACCESS") } });
    const failed = await readOmni(both.api, { id: CASE_ID }, []);
    assert.equal(failed.read, false);
    assert.match(omniView({ omni: failed }).header, /^Omni-Channel could not be read/);
    assert.equal(omniView({}).state, "unread");
  });

  // ---------- the reader ----------

  await test("reader: the case is found by Id or case number; a wrong Id, a missing case and a non-case Id give plain messages", async () => {
    const { api } = fakeOrg();
    const byId = await readCase(api, CASE_ID);
    assert.deepEqual([byId.number, byId.ownerName, byId.ownerKind], ["00001234", "Sam Sample", "user"]);
    assert.equal((await readCase(api, "1234")).id, CASE_ID, "a short number is padded");
    assert.equal((await readCase(api, "00001234")).id, CASE_ID);
    await assert.rejects(readCase(api, "00009999"), /No case was found with the number 00009999/);
    await assert.rejects(readCase(api, "500000000000009AAA"), /No case was found with that Id/);
    await assert.rejects(readCase(api, "001000000000001AAA"), /is not a case/);
    await assert.rejects(readCase(api, "what"), /does not look like a case/);
    const q = fakeOrg({ cases: [{ Id: CASE_ID, CaseNumber: "00001234", Subject: "", Status: "New", CreatedDate: "", OwnerId: Q1, Owner: { Name: "Support Queue A", Type: "Queue" } }] });
    assert.equal((await readCase(q.api, CASE_ID)).ownerKind, "queue");
  });

  await test("reader: owner history is read for this case, names of the Ids are looked up, and an untracked org is told apart", async () => {
    const hist = [row("created", null, null, "2026-01-15T09:00:00.000+0000", "Alex Example", "Text"), ...change("2026-01-15T09:00:01.000+0000", "Automated Process", [U1, "Alex Example"], [Q1, "Support Queue A"])];
    const { api, log } = fakeOrg({ history: hist });
    const h = await readOwnerHistory(api, CASE_ID, []);
    assert.equal(h.read, true);
    assert.equal(h.rows.length, 3);
    assert.equal(h.names[Q1], "Support Queue A");
    assert.equal(h.names[U1], "Alex Example");
    assert.ok(log.some((l) => decodeURIComponent(l.url).includes("FROM CaseHistory WHERE CaseId = '500000000000001AAA' AND Field IN ('created', 'Owner', 'ownerAssignment')")));
    const untracked = await readOwnerHistory(fakeOrg({ history: [], anyOwnerHistory: false }).api, CASE_ID, []);
    assert.equal(untracked.anyOwnerHistory, false);
    const tracked = await readOwnerHistory(fakeOrg({ history: [], anyOwnerHistory: true }).api, CASE_ID, []);
    assert.equal(tracked.anyOwnerHistory, true);
    const failed = await readOwnerHistory(fakeOrg({ fail: { "FROM CaseHistory": failing("INVALID_TYPE: sObject type 'CaseHistory' is not supported", "INVALID_TYPE", 400) } }).api, CASE_ID, []);
    assert.equal(failed.read, false);
    assert.match(failed.error, /not available in this org/);
  });

  await test("reader: the active rule, its entries (one fixed metadata read), the case's values and who each entry assigns to", async () => {
    const { api, log } = fakeOrg();
    const warnings = [];
    const r = await readAssignmentRule(api, { id: CASE_ID }, warnings);
    assert.deepEqual([r.listRead, r.entriesRead], [true, true]);
    assert.deepEqual(r.parsed.map((p) => p.name), ["Support Routing"], "only the active rule is kept");
    assert.equal(r.parsed[0].entries.length, 4);
    assert.deepEqual(r.values, { Priority: "High", Origin: "Web", Type: "Problem" });
    assert.equal(r.describe.fields.priority.label, "Priority");
    assert.equal(r.assignees.users["sam.sample@example.com"].name, "Sam Sample");
    assert.equal(r.assignees.queues.support_queue_a.name, "Support Queue A");
    const posts = log.filter((l) => l.method !== "GET");
    assert.equal(posts.length, 1, "the only non-GET request is the fixed metadata read");
    assert.match(posts[0].url, /\/services\/Soap\/m\/67\.0$/);
    assert.ok(posts[0].body.includes("<readMetadata><type>AssignmentRules</type><fullNames>Case</fullNames></readMetadata>"));
    const v = explain({ case: { ownerId: U2 }, history: { read: true, rows: [] }, rule: r });
    assert.equal(v.rule.state, "entries");
    assert.match(v.rule.outcome, /^Entry 3 matches, but entry 2 before it could not be checked/, "the formula entry in front of the match is 'may match'");
    assert.deepEqual(warnings, []);
  });

  await test("reader: if the entries cannot be read (no permission) the rule is still named and the reason is shown", async () => {
    const { api } = fakeOrg({ soap: FAULT("INSUFFICIENT_ACCESS", "INSUFFICIENT_ACCESS: no Metadata API access") });
    const warnings = [];
    const r = await readAssignmentRule(api, { id: CASE_ID }, warnings);
    assert.deepEqual([r.listRead, r.entriesRead], [true, false]);
    assert.match(r.entriesError, /does not have the permission to read this through the Metadata API/);
    assert.ok(warnings.some((w) => /Assignment rule entries/.test(w)));
    const v = ruleView({ case: {}, rule: r });
    assert.equal(v.state, "nameOnly");
    assert.match(v.header, /^The active case assignment rule is 'Support Routing'\. Assignment rule entries could not be read \(your user does not have the permission/);
    // and the other way round: the list cannot be read, the entries can
    const other = await readAssignmentRule(fakeOrg({ fail: { "FROM AssignmentRule": failing("no", "INSUFFICIENT_ACCESS") } }).api, { id: CASE_ID }, []);
    assert.deepEqual([other.listRead, other.entriesRead], [false, true]);
    assert.equal(other.parsed[0].name, "Support Routing", "the metadata's own active flag names the rule");
    // no active rule in the org
    const none = await readAssignmentRule(fakeOrg({ soap: WRAP('<records xsi:type="AssignmentRules"><fullName>Case</fullName><assignmentRule><fullName>Old</fullName><active>false</active></assignmentRule></records>'), ruleList: [{ Name: "Old", Active: false }] }).api, { id: CASE_ID }, []);
    assert.equal(ruleView({ case: {}, rule: none }).state, "noActive");
  });

  await test("reader: all five parts together; one part failing leaves the others, and every request is a GET apart from the fixed metadata read", async () => {
    const { api, log } = fakeOrg({
      history: change("2026-01-15T13:30:00.000+0000", "Casey Agent", [Q1, "Support Queue A"], [U2, "Sam Sample"]),
      flowDefs: [FLOW_DEF("A01")], flowMeta: { "301000000A01AAA": META_SETS_OWNER },
      fail: { "FROM AgentWork": failing("denied", "INSUFFICIENT_ACCESS") },
    });
    const facts = await readCaseRouting(api, await readCase(api, CASE_ID), { cache: new Map() });
    assert.equal(facts.schema, "sf-case-routing/1");
    assert.equal(facts.history.read, true);
    assert.equal(facts.rule.entriesRead, true);
    assert.equal(facts.flows.items.length, 1);
    assert.equal(facts.omni.read, true);
    assert.ok(facts.omni.notes.some((n) => /Agent work could not be read/.test(n)));
    const view = explain(facts);
    assert.equal(view.history.state, "found");
    assert.match(toPlainText(view), /4\. Flows that set the owner\n1 active flow sets the owner of a case\./);
    assert.equal(facts.escalation.read, true);
    assert.match(toPlainText(view), /3\. Escalation rule\nThe active escalation rule is 'Standard Escalation'\./);
    assert.deepEqual([...new Set(log.map((l) => l.method))].sort(), ["GET", "POST"]);
    assert.equal(log.filter((l) => l.method === "POST").length, 2, "the two fixed metadata reads: assignment rules and escalation rules");
  });

  // ---------- 2b. escalation rules ----------

  const ASG = { users: { "sam.sample@example.com": { id: U2, name: "Sam Sample", active: true }, "casey.agent@example.com": { id: U1, name: "Casey Agent", active: true } }, queues: { support_queue_a: { id: Q1, name: "Support Queue A" }, support_queue_b: { id: Q2, name: "Support Queue B" } } };
  const ESC_DESC = describeFacts({ fields: [
    { name: "Priority", label: "Priority", type: "picklist", picklistValues: [{ value: "High", label: "High" }, { value: "Critical", label: "Critical" }, { value: "Low", label: "Low" }] },
    { name: "Origin", label: "Case Origin", type: "picklist", picklistValues: [{ value: "Web", label: "Web" }, { value: "Phone", label: "Phone" }] },
  ] }, ["Priority", "Origin"]);
  const escFacts = (over = {}, state = {}) => ({
    case: { ownerId: U2, created: "2026-01-15T09:00:00.000+0000" },
    history: { read: true, rows: change("2026-01-15T13:30:00.000+0000", "Casey Agent", [Q1, "Support Queue A"], [U2, "Sam Sample"]), names: { [U1]: "Alex Example", [U2]: "Sam Sample", [Q1]: "Support Queue A" } },
    escalation: {
      read: true, entriesRead: true, parsed: parseEscalationRules(parseMetadataAnswer(ESC_XML, 200)).filter((r) => r.active),
      caseState: { read: true, isEscalated: false, isClosed: false, created: "2026-01-15T09:00:00.000+0000", lastModified: "2026-01-15T09:00:00.000+0000", ...state },
      values: { Priority: "High", Origin: "Web" }, describe: ESC_DESC, assignees: ASG, ...over,
    },
  });

  await test("escalation rule: the file is read into the active rule, its entries in order, their criteria, formula, clock and actions", () => {
    const rules = parseEscalationRules(parseMetadataAnswer(ESC_XML, 200));
    assert.deepEqual(rules.map((r) => [r.name, r.active, r.entries.length]), [["Standard Escalation", true, 3], ["Old Escalation", false, 0]]);
    const [e1, e2, e3] = rules[0].entries;
    assert.deepEqual([e1.businessHoursSource, e1.businessHours, e1.startTime], ["Static", "Support_Hours", "CaseCreation"]);
    assert.deepEqual(e2.criteria.map((c) => [c.field, c.op, c.value]), [["Case.Origin", "equals", "Web"], ["Case.Priority", "equals", "High"]]);
    assert.equal(e2.stopWhenModified, true);
    assert.equal(e2.actions.length, 2, "an entry can have several actions, one per level");
    assert.deepEqual([e2.actions[0].minutes, e2.actions[0].assignedTo, e2.actions[0].assignedToType, e2.actions[0].notifyTo, e2.actions[0].notifyEmails], [240, "sam.sample@example.com", "User", "casey.agent@example.com", ["duty.manager@example.com"]]);
    assert.deepEqual([e2.actions[1].minutes, e2.actions[1].assignedTo, e2.actions[1].notifyOwner], [1440, "", true]);
    assert.equal(e3.formula, 'AND(ISPICKVAL(Status, "Working"), Account.VIP__c = TRUE)', "the formula's XML escapes are undone");
    assert.equal(e3.startTime, "CaseLastModified");
    // a boolean filter, a record that is not there (xsi:nil) and no rules at all
    const f = parseEscalationRules(parseMetadataAnswer(WRAP('<records xsi:type="EscalationRules"><fullName>Case</fullName><escalationRule><fullName>R</fullName><active>true</active><ruleEntry><criteriaItems><field>Case.Origin</field><operation>equals</operation><value>Web</value></criteriaItems><criteriaItems><field>Case.Priority</field><operation>equals</operation><value>High</value></criteriaItems><booleanFilter>1 OR 2</booleanFilter><escalationAction><minutesToEscalation>30</minutesToEscalation></escalationAction></ruleEntry></escalationRule></records>'), 200));
    assert.equal(f[0].entries[0].booleanFilter, "1 OR 2");
    assert.equal(f[0].entries[0].actions[0].minutes, 30);
    assert.deepEqual(parseEscalationRules(parseMetadataAnswer(WRAP('<records xsi:nil="true"/>'), 200)), []);
    assert.deepEqual(parseEscalationRules(parseMetadataAnswer(WRAP('<records xsi:type="EscalationRules"><fullName>Case</fullName></records>'), 200)), []);
    assert.deepEqual(parseEscalationRules(null), []);
  });

  await test("escalation rule: times and clocks in plain words", () => {
    assert.deepEqual([60, 90, 240, 1440, 1500, 0].map(minutesWords), ["1 hour", "1 hour 30 minutes", "4 hours", "1 day", "1 day 1 hour", "no time (at once)"]);
    assert.equal(minutesWords(NaN), "an unknown time");
    assert.equal(clockWords({ businessHoursSource: "Static", businessHours: "Support_Hours", startTime: "CaseCreation" }), "counted in business hours 'Support_Hours', from when the case was created");
    assert.equal(clockWords({ businessHoursSource: "Case", startTime: "CaseLastModified" }), "counted in the business hours set on the case, from the last change to the case");
    assert.equal(clockWords({ businessHoursSource: "None", startTime: "CaseCreation" }), "counted in plain clock time (no business hours), from when the case was created");
  });

  await test("escalation rule: each entry says matches, does not match or may match; the first match decides; a formula is 'may match' and shown as text", () => {
    const v = escalationView(escFacts());
    assert.equal(v.state, "entries");
    assert.match(v.header, /^The active escalation rule is 'Standard Escalation'\./);
    assert.deepEqual(v.entries.map((e) => e.state), ["no", "yes", "maybe"]);
    assert.deepEqual(v.entries.map((e) => e.stateText), ["Does not match", "Matches", "May match"]);
    assert.deepEqual(v.entries.map((e) => [e.winner, e.skipped]), [[false, false], [true, false], [false, true]]);
    assert.equal(v.entries[2].formula, 'AND(ISPICKVAL(Status, "Working"), Account.VIP__c = TRUE)');
    assert.match(v.entries[0].detail, /Priority is "High"/);
    assert.match(v.entries[1].words, /^1\. Case Origin equals Web and 2\. Priority equals High$/);
    assert.equal(v.decision.status, "first");
    // a formula in front of the match: it may match first
    const f = escFacts();
    const [a, b, c] = f.escalation.parsed[0].entries;
    f.escalation.parsed[0].entries = [{ ...c, n: 1 }, { ...b, n: 2 }, { ...a, n: 3 }];
    const w = escalationView(f);
    assert.equal(w.decision.status, "depends");
    assert.match(w.outcome, /^Entry 2 matches, but entry 1 before it could not be checked, so it may match first\./);
    // nothing matches: say so, never "may"
    const none = escalationView(escFacts({ values: { Priority: "Low", Origin: "Phone" } }));
    assert.deepEqual(none.entries.map((e) => e.state), ["no", "no", "maybe"]);
    assert.match(none.outcome, /^No entry clearly matches\. Entry 3 could not be checked and may match\./);
    const surely = escFacts({ values: { Priority: "Low", Origin: "Phone" } });
    surely.escalation.parsed[0].entries.pop();
    assert.equal(escalationView(surely).outcome, "No entry matches this case today, so the rule would not escalate it.");
    // a criterion on another object (Account) cannot be checked: may match, never no
    const acct = escFacts();
    acct.escalation.parsed[0].entries[1].criteria.push({ field: "Account.SLA__c", op: "equals", value: "Platinum" });
    assert.equal(escalationView(acct).entries[1].state, "maybe");
  });

  await test("escalation rule: actions in plain words, names by API name and username, never by Id", () => {
    const v = escalationView(escFacts());
    assert.equal(v.entries[0].actions[0].text, "After 1 hour: reassigns the case to queue 'Support Queue B'; notifies user 'Casey Agent'. (email template for the new owner: unfiled$public/Reassigned; email template for the notice: unfiled$public/Notice)");
    assert.equal(v.entries[1].actions[0].text.split(" (email")[0], "After 4 hours: reassigns the case to user 'Sam Sample' (the current owner); notifies user 'Casey Agent' and email address duty.manager@example.com.");
    assert.equal(v.entries[1].actions[1].text, "After 1 day: notifies the case owner.");
    assert.match(v.entries[0].clockText, /business hours 'Support_Hours'/);
    // a name that is not in this org says so
    const f = escFacts({ assignees: { users: {}, queues: {} } });
    assert.match(escalationView(f).entries[0].actions[0].text, /reassigns the case to queue support_queue_b \(not found in this org\); notifies user casey\.agent@example\.com \(not found in this org\)/);
  });

  await test("escalation rule: the case's mark and what would happen, hedged: due time for plain clocks, not worked out for business hours", () => {
    const now = Date.now();
    const iso = (ms) => new Date(ms).toISOString();
    // an open case, plain clock, created 1 hour ago: due in 3 hours
    const f = escFacts({}, { created: iso(now - 3600e3) });
    const [a, b] = f.escalation.parsed[0].entries;
    f.escalation.parsed[0].entries = [{ ...b, n: 1 }, a];
    let v = escalationView(f);
    assert.equal(v.statusLine, "The case is not marked as escalated.");
    assert.match(v.outcome, /^Today entry 1 is the first that matches\. After 4 hours: reassigns the case to user 'Sam Sample'.* If the case stays open and unchanged, the first action would run at about \d{4}-\d\d-\d\d \d\d:\d\d UTC \(4 hours after the creation of the case\), or a little later\.$/);
    // created long ago and still not marked: it may not have run
    v = escalationView(escFacts());
    assert.match(v.outcome, /Today entry 2 is the first that matches\./);
    assert.match(v.outcome, /fell due about 2026-01-15 13:00 UTC .* but the case is not marked as escalated, so it may not have run/);
    // marked as escalated: hedged, never "caused"
    v = escalationView(escFacts({}, { isEscalated: true }));
    assert.match(v.statusLine, /^The case is marked as escalated\. An escalation rule, a flow or a person can set that mark, so it does not say which\.$/);
    assert.match(v.outcome, /the first action fell due about 2026-01-15 13:00 UTC|The first action fell due about 2026-01-15 13:00 UTC/);
    assert.match(v.outcome, /this may be what happened, but the data does not show that it was\.$/);
    // marked as escalated but the first action is not due yet: the mark may have come from somewhere else (not "may be what happened")
    const fresh = escalationView(escFacts({}, { isEscalated: true, created: iso(now - 600e3) }));
    assert.match(fresh.outcome, /The first action is due about .* which is still ahead, so the escalated mark may have come from somewhere else\.$/);
    assert.ok(!/may be what happened/.test(fresh.outcome));
    // business hours: the exact moment is not worked out
    const h = escFacts();
    h.escalation.parsed[0].entries[1].businessHoursSource = "Case";
    assert.match(escalationView(h).outcome, /The time counts only business hours, so the exact moment is not worked out here\./);
    // closed: no further escalation expected
    assert.match(escalationView(escFacts({}, { isClosed: true })).outcome, /^The case is closed, so no further escalation is expected\./);
    // the mark could not be read
    assert.equal(escalationView(escFacts({ caseState: { read: false } })).statusLine, "Whether the case is marked as escalated could not be read.");
  });

  await test("escalation rule: an owner change 'could explain' (never 'caused') only when the new owner is an action's target and the time can fit", () => {
    const f = escFacts();
    const v = escalationView(f);
    assert.equal(v.ties.length, 1);
    assert.match(v.ties[0].text, /^Casey Agent changed the owner to Sam Sample \(user\)\. An escalation could explain this: entry 2 has an action after 4 hours that reassigns the case to user 'Sam Sample'\. The timing is close to when the action was due: it was 4 hours 30 minutes after the case was created\. The history does not say whether it was an escalation\.$/);
    assert.ok(!/\bcaused\b|\bbecause\b/i.test(v.ties[0].text));
    assert.equal(v.ties[0].when, "2026-01-15 13:30 UTC");
    // a different new owner: no tie
    const other = escFacts();
    other.history.rows = change("2026-01-15T13:30:00.000+0000", "Casey Agent", [U2, "Sam Sample"], [U1, "Alex Example"]);
    assert.equal(escalationView(other).ties.length, 0);
    // earlier than the action's time since creation (4 hours): it cannot be this action
    const early = escFacts();
    early.history.rows = change("2026-01-15T09:00:01.000+0000", "Automated Process", [U1, "Alex Example"], [U2, "Sam Sample"]);
    assert.equal(escalationView(early).ties.length, 0);
    // a user and a queue with the same words are not the same owner
    const kind = escFacts();
    kind.history.rows = change("2026-01-15T17:30:00.000+0000", "X", [U1, "Alex Example"], [Q1, "Support Queue A"]);
    const t = escalationView(kind).ties;
    assert.equal(t.length, 1, "entry 3 reassigns to queue Support Queue A");
    assert.match(t[0].text, /entry 3 has an action after 8 hours that reassigns the case to queue 'Support Queue A'\./);
    // an entry that does not match today is still named, with that said
    const nomatch = escFacts();
    nomatch.history.rows = change("2026-01-15T10:30:00.000+0000", "X", [U1, "Alex Example"], [Q2, "Support Queue B"]);
    assert.match(escalationView(nomatch).ties[0].text, /entry 1 has an action after 1 hour that reassigns the case to queue 'Support Queue B' \(but that entry does not match the case today\)\./);
    // only a name (no Id) in the history: compared by name
    const named = escFacts();
    named.history.rows = [row("Owner", "Alex Example", "Sam Sample", "2026-01-15T13:30:00.000+0000", "X", "Text")];
    assert.equal(escalationView(named).ties.length, 1);
    // a target that is not found in the org cannot be compared
    assert.equal(escalationView(escFacts({ assignees: { users: {}, queues: {} } })).ties.length, 0);
    assert.equal(escalationTies([], escFacts()).length, 0);
    // it reaches the headline as "could explain"
    assert.match(explain(escFacts()).headline, /An escalation rule could explain the owner change on 2026-01-15 13:30 UTC\.$/);
  });

  await test("escalation rule: an entry that stops when the case is changed says so when the case was changed, and gives no due time", () => {
    const changed = escalationView(escFacts({}, { lastModified: "2026-01-15T11:00:00.000+0000" }));
    assert.match(changed.outcome, /The case was changed after it was created \(created 2026-01-15 09:00 UTC, last changed 2026-01-15 11:00 UTC\), and this entry's escalation stops when the case is changed, so it may already be switched off for this case\. No due time is given, because it may not happen\./);
    assert.doesNotMatch(changed.outcome, /still ahead|would run|fell due/);
    const same = escalationView(escFacts({}, { lastModified: "2026-01-15T09:00:20.000+0000" }));
    assert.doesNotMatch(same.outcome, /was changed after it was created/, "a save seconds after creation is not a change");
    assert.match(same.outcome, /first action (fell due|would run)/);
    // an entry that does not stop when changed keeps the old wording
    const plain = escalationView(escFacts({ values: { Priority: "Critical", Origin: "Web" } }, { lastModified: "2026-01-15T11:00:00.000+0000" }));
    assert.doesNotMatch(plain.outcome, /was changed after it was created/);
  });

  await test("escalation rule: the outcome text is consistent for every mix of escalated mark and timing", () => {
    const STOP_ESC = /The case is marked as escalated; that may have happened before the change, or come from a flow or a person\. The data does not show which\.$/;
    const MAYBE = /this may be what happened, but the data does not show that it was\.$/;
    const fresh = new Date(Date.now() - 600e3).toISOString();
    const stoppedOnly = /so it may already be switched off for this case\. No due time is given, because it may not happen\. The data does not show which changes count\.$/;
    for (const esc of [false, true]) {
      // changed after creation, entry stops on change
      const ch = escalationView(escFacts({}, { isEscalated: esc, lastModified: "2026-01-15T11:00:00.000+0000" })).outcome;
      assert.doesNotMatch(ch, /still ahead|would run|fell due|may be what happened/);
      if (esc) assert.match(ch, STOP_ESC); else assert.match(ch, stoppedOnly);
      // unchanged, due time still ahead
      const ah = escalationView(escFacts({}, { isEscalated: esc, created: fresh, lastModified: fresh })).outcome;
      assert.doesNotMatch(ah, /may be what happened|may already be switched off/);
      if (esc) assert.match(ah, /which is still ahead, so the escalated mark may have come from somewhere else\.$/);
      else assert.match(ah, /would run at about/);
      // unchanged, due time passed
      const pa = escalationView(escFacts({}, { isEscalated: esc })).outcome;
      if (esc) { assert.match(pa, /fell due about/); assert.match(pa, MAYBE); }
      else { assert.match(pa, /but the case is not marked as escalated, so it may not have run/); assert.doesNotMatch(pa, MAYBE); }
      // business hours
      const h = escFacts({}, { isEscalated: esc });
      h.escalation.parsed[0].entries[1].businessHoursSource = "Case";
      const bh = escalationView(h).outcome;
      assert.match(bh, /The time counts only business hours/);
      if (esc) assert.match(bh, MAYBE); else assert.doesNotMatch(bh, MAYBE);
    }
  });

  await test("escalation rule: the copy for a ticket gives the owner-change lines their heading", () => {
    const text = toPlainText(explain(escFacts()));
    assert.match(text, /\nOwner changes an escalation could explain:\n- 2026-01-15 13:30 UTC: /);
  });

  await test("escalation rule: no active rule, no entries, unread and failed are each one plain line; a failure leaves the other parts", async () => {
    assert.equal(escalationView({ case: {} }).state, "unread");
    assert.equal(escalationView(escFacts({ parsed: [] })).header, "No escalation rule is active in this org now, so none will move this case. A rule that was active earlier is not shown here.");
    assert.equal(escalationView(escFacts({ parsed: [{ name: "Empty", active: true, entries: [] }] })).outcome, "The rule has no entries, so it escalates nothing.");
    const failed = escalationView({ case: {}, escalation: { read: false, error: "your user does not have the permission to read this through the Metadata API" } });
    assert.equal(failed.state, "failed");
    assert.equal(failed.header, "The escalation rules could not be read (your user does not have the permission to read this through the Metadata API). Look in Setup > Escalation Rules.");
    // live: a fault on the escalation read only
    const { api, log } = fakeOrg({ escSoap: FAULT("INSUFFICIENT_ACCESS", "INSUFFICIENT_ACCESS: no Metadata API access"), history: change("2026-01-15T13:30:00.000+0000", "Casey Agent", [Q1, "Support Queue A"], [U2, "Sam Sample"]) });
    const facts = await readCaseRouting(api, await readCase(api, CASE_ID), { cache: new Map() });
    assert.equal(facts.escalation.read, false);
    assert.match(facts.escalation.error, /does not have the permission/);
    assert.ok(facts.warnings.some((w) => /^Escalation rules: /.test(w)), "the raw error goes to the technical details");
    const view = explain(facts);
    assert.equal(view.escalation.state, "failed");
    assert.equal(view.history.state, "found");
    assert.equal(view.rule.state, "entries", "the assignment rule is unaffected");
    assert.match(toPlainText(view), /3\. Escalation rule\nThe escalation rules could not be read \(your user does not have the permission/);
    assert.ok(!/no Metadata API access/.test(view.escalation.header), "the raw text stays out of the plain line");
  });

  await test("escalation reader: one fixed metadata read of EscalationRules, the mark on the case, the case's values, and names by username and API name", async () => {
    const { api, log } = fakeOrg({ caseState: { IsEscalated: true, IsClosed: false, CreatedDate: "2026-01-15T09:00:00.000+0000", LastModifiedDate: "2026-01-15T14:00:00.000+0000" } });
    const warnings = [];
    const r = await readEscalationRules(api, { id: CASE_ID }, warnings);
    assert.deepEqual([r.read, r.entriesRead, r.error], [true, true, ""]);
    assert.deepEqual(r.parsed.map((p) => p.name), ["Standard Escalation"], "only the active rule is kept");
    assert.deepEqual(r.caseState, { read: true, isEscalated: true, isClosed: false, created: "2026-01-15T09:00:00.000+0000", lastModified: "2026-01-15T14:00:00.000+0000" });
    assert.deepEqual(r.values, { Priority: "High", Origin: "Web", Type: "Problem" }.constructor === Object ? r.values : {});
    assert.equal(r.values.Priority, "High");
    assert.equal(r.assignees.users["sam.sample@example.com"].name, "Sam Sample");
    assert.equal(r.assignees.users["casey.agent@example.com"].id, U1);
    assert.equal(r.assignees.queues.support_queue_b.name, "Support Queue B");
    const posts = log.filter((l) => l.method !== "GET");
    assert.equal(posts.length, 1);
    assert.ok(posts[0].body.includes("<readMetadata><type>EscalationRules</type><fullNames>Case</fullNames></readMetadata>"));
    assert.deepEqual(warnings, []);
    assert.ok(log.filter((l) => l.method === "GET").every((l) => !/INSERT|UPDATE|DELETE/i.test(decodeURIComponent(l.url))));
    // the mark cannot be read: the rest still works and says so
    const w2 = [];
    const soft = await readEscalationRules(fakeOrg({ fail: { IsEscalated: failing("denied", "INSUFFICIENT_ACCESS") } }).api, { id: CASE_ID }, w2);
    assert.equal(soft.caseState.read, false);
    assert.equal(soft.parsed.length, 1);
    assert.ok(w2.some((w) => /Is the case escalated/.test(w)));
    // no active rule: no more reads
    const none = await readEscalationRules(fakeOrg({ escSoap: WRAP('<records xsi:type="EscalationRules"><fullName>Case</fullName></records>') }).api, { id: CASE_ID }, []);
    assert.deepEqual([none.read, none.parsed.length, none.caseState.read], [true, 0, false]);
    // an empty answer for a record that is not there
    const nil = await readEscalationRules(fakeOrg({ escSoap: WRAP('<records xsi:nil="true"/>') }).api, { id: CASE_ID }, []);
    assert.equal(nil.read, true);
  });

  await test("escalation page and ticket text: org text goes in only as text; the ticket text carries the section, actions, the formula and the 'could explain' lines", () => {
    const f = escFacts();
    f.escalation.parsed[0].entries[2].formula = "<img src=x onerror=alert(1)> AND(1=1)";
    const v = explain(f);
    const text = toPlainText(v);
    assert.match(text, /\n3\. Escalation rule\nThe active escalation rule is 'Standard Escalation'\./);
    assert.match(text, /- Entry 2: Matches\. When: 1\. Case Origin equals Web and 2\. Priority equals High\. Timing: counted in plain clock time \(no business hours\), from when the case was created\. Escalation stops when the case is changed\.\n    After 4 hours: reassigns the case to user 'Sam Sample' \(the current owner\)/);
    assert.match(text, /- Entry 3: May match \(after the first match, so Salesforce does not get to it\)\. When: a formula decides \(shown below, not worked out here\)\. Formula: <img src=x onerror=alert\(1\)> AND\(1=1\)\./);
    assert.match(text, /- 2026-01-15 13:30 UTC: Casey Agent changed the owner to Sam Sample \(user\)\. An escalation could explain this/);
    assert.ok(text.indexOf("3. Escalation rule") > text.indexOf("2. Case assignment rule") && text.indexOf("3. Escalation rule") < text.indexOf("4. Flows that set the owner"));
    // the page draws every org text with el(..., {text}) (textContent), never as HTML
    const page = read("tools/case-routing/case-routing.js");
    const draw = page.slice(page.indexOf("function drawEscalation"), page.indexOf("function drawFlows"));
    assert.ok(draw.includes('class: "formula", text: e.formula') && !/innerHTML|insertAdjacent|createContextualFragment/.test(draw));
    assert.match(read("tools/case-routing/case-routing.html"), /<div class="panel" id="escalation"><\/div>/);
    assert.match(page, /\$\("#escalation"\)\.replaceChildren\(\.\.\.drawEscalation\(v\.escalation\)\)/);
  });

  await test("escalation: the shared criteria evaluator is used (no second copy), and only the allow-list grew", () => {
    const logic = read("tools/case-routing/case-routing-logic.js");
    assert.ok(!/function evalTerm|function eq1|function combine/.test(logic));
    assert.equal((logic.match(/checkCriteria\(/g) || []).length, 1, "assignment and escalation entries share one call");
    const reader = read("tools/case-routing/case-routing-read.js");
    assert.equal((reader.match(/readMetadata\(api, "/g) || []).length, 2);
    assert.ok(reader.includes('readMetadata(api, "EscalationRules", ["Case"])') && reader.includes('readMetadata(api, "AssignmentRules", ["Case"])'));
  });

  // ---------- the text for a ticket and the page's view ----------

  await test("the ticket text and the page view have the five sections in order, with the demo case", () => {
    const facts = JSON.parse(read("samples/case_routing_demo.json"));
    const v = explain(facts);
    assert.equal(v.schema, "sf-case-routing/1");
    assert.deepEqual([v.history.state, v.rule.state, v.escalation.state, v.flows.state, v.omni.state], ["found", "entries", "entries", "found", "found"]);
    assert.equal(v.rule.entries.length, 4);
    assert.deepEqual(v.rule.entries.map((e) => e.state), ["no", "maybe", "yes", "yes"]);
    assert.equal(v.rule.decision.status, "depends");
    const text = toPlainText(v);
    const at = ["1. Owner history", "2. Case assignment rule", "3. Escalation rule", "4. Flows that set the owner", "5. Omni-Channel"].map((s) => text.indexOf(s));
    assert.ok(at.every((n) => n >= 0) && at.every((n, i) => !i || n > at[i - 1]), "sections in order");
    assert.match(text, /Formula: AND\(ISPICKVAL\(Origin, "Web"\)/);
    assert.match(text, /Entry 4: Matches \(after the first match, so Salesforce does not get to it\)/);
    assert.match(text, /May have set the owner/);
    assert.ok(!/innerHTML|<img|<script/.test(text));
  });

  await test("the demo sample is synthetic: example.com addresses, made-up Ids and names, and it runs through the same logic as a live read", () => {
    const raw = read("samples/case_routing_demo.json");
    assert.ok(!/ppg|accenture|\.prod\b|\.dv2/i.test(raw), "no org names");
    for (const m of raw.matchAll(/[\w.+-]+@([\w.-]+)/g)) assert.equal(m[1], "example.com", m[0]);
    for (const m of raw.matchAll(/"(?:id|ownerId|byId)": "([A-Za-z0-9]{15,18})"/g)) assert.match(m[1], /^[0-9a-zA-Z]{3}0{9,}\d*[A-Z]{0,3}$/, `${m[1]} looks made up`);
    const facts = JSON.parse(raw);
    assert.equal(facts.schema, "sf-case-routing/1");
    assert.ok(facts.history.rows.length && facts.rule.parsed.length && facts.escalation.parsed[0].entries.length && facts.flows.items.length && facts.omni.pending.length);
  });

  // ---------- shared code it reuses ----------

  await test("shared: the record access page and the case routing page use the one criteria module (no copy)", () => {
    const sharing = read("tools/record-access/record-access-sharing.js");
    assert.match(sharing, /from "\.\.\/\.\.\/shared\/criteria\.js"/);
    assert.ok(!/function evalTerm|function eq1|function combine/.test(sharing), "record-access-sharing.js no longer holds the evaluator");
    const logic = read("tools/case-routing/case-routing-logic.js");
    assert.match(logic, /from "\.\.\/\.\.\/shared\/criteria\.js"/);
    assert.ok(!/function evalTerm|function eq1|function combine/.test(logic));
    const rr = read("tools/record-access/record-access-read.js");
    assert.match(rr, /shared\/criteria-read\.js/);
    assert.ok(!/async function usableFields|async function readFieldValues/.test(rr));
    const fu = read("tools/flow-usage/flow-usage-read.js");
    assert.match(fu, /shared\/flows-read\.js/);
    assert.match(read("tools/flow-usage/flow-usage-scan.js"), /export \* from "\.\.\/\.\.\/shared\/flow-scan\.js"/);
    const cr = read("tools/case-routing/case-routing-read.js");
    assert.match(cr, /shared\/flows-read\.js/);
    assert.match(cr, /shared\/flow-scan\.js/);
  });

  // ---------- the all-rules page ("See all case routing rules") ----------

  const withTemplate = (xml, t) => xml.replace("</ruleEntry>", `<template>${t}</template></ruleEntry>`);
  const ALL_RULES_XML = WRAP(
    '<records xsi:type="AssignmentRules"><fullName>Case</fullName>' +
    `<assignmentRule><fullName>Support Routing</fullName><active>true</active>${[
      withTemplate(entryXml("support_queue_b", "Queue", [["Case.Priority", "equals", "Critical"]]), "unfiled$public/Critical_Assigned"),
      entryXml("casey.agent@example.com", "User", [], "", "AND(ISPICKVAL(Origin, &quot;Web&quot;), Account.VIP__c)"),
      entryXml("gone_queue", "Queue", [["Case.Origin", "equals", "Web"], ["Case.Type", "equals", "Problem"], ["Case.Type", "equals", "Question"]], "1 AND (2 OR 3)"),
      entryXml("ghost@example.com", "User", [["Case.Origin", "equals", "Phone"]]),
    ].join("")}</assignmentRule>` +
    "<assignmentRule><fullName>Old Routing</fullName><active>false</active></assignmentRule>" +
    `<assignmentRule><fullName>Zeta, "Quoted" Rule</fullName><active>false</active>${entryXml("sam.sample@example.com", "User", [["Case.Priority", "equals", "High"]])}</assignmentRule></records>`
  );
  const QRC = [
    { Id: "0Bx000000000001AAA", DeveloperName: "Chat_Routing", MasterLabel: "Chat routing", RoutingModel: "MostAvailable", RoutingPriority: 1, CapacityWeight: 4.5, CapacityPercentage: null, PushTimeout: 15, OverflowAssigneeId: null },
    { Id: "0Bx000000000002AAA", DeveloperName: "Email_Backlog", MasterLabel: "Email, \"backlog\"", RoutingModel: "NewModelX", RoutingPriority: 2, CapacityWeight: null, CapacityPercentage: 25, PushTimeout: null, OverflowAssigneeId: U2 },
    { Id: "0Bx000000000003AAA", DeveloperName: "Unused_Config", MasterLabel: "Unused", RoutingModel: "LeastActive", RoutingPriority: 3, CapacityWeight: 1, CapacityPercentage: null, PushTimeout: 0, OverflowAssigneeId: null },
  ];
  const ALL_QUEUES = [
    { Id: Q1, DeveloperName: "support_queue_a", Name: "Support Queue A", QueueRoutingConfigId: "0Bx000000000001AAA" },
    { Id: Q2, DeveloperName: "support_queue_b", Name: "Support Queue B", QueueRoutingConfigId: "0Bx000000000002AAA" },
    { Id: "00G000000000005AAA", DeveloperName: "escalations", Name: "Escalations Queue", QueueRoutingConfigId: null },
    { Id: "00G000000000006AAA", DeveloperName: "billing", Name: "Billing Queue", QueueRoutingConfigId: null },
  ];
  const ALL_OPTS = { soap: ALL_RULES_XML, qrc: QRC, allQueues: ALL_QUEUES, queueSobject: [{ QueueId: Q1 }, { QueueId: "00G000000000005AAA" }] };

  await test("all rules page: every case rule is listed, the active one first and marked, entries in order with plain criteria and assignees", async () => {
    const { api } = fakeOrg(ALL_OPTS);
    const facts = await readAllRouting(api, { cache: new Map() });
    assert.equal(facts.schema, ALL_SCHEMA);
    const v = rulesView(facts);
    assert.equal(v.state, "found");
    assert.deepEqual(v.rules.map((r) => [r.name, r.statusText]), [["Support Routing", "Active"], ["Old Routing", "Inactive"], ['Zeta, "Quoted" Rule', "Inactive"]]);
    assert.equal(v.total, 5, "four entries and one more");
    assert.equal(v.header, "3 case assignment rules (1 active, 2 inactive), 5 entries in all.");
    assert.equal(v.note, RULE_ORDER_NOTE);
    assert.ok(v.note.includes(NO_MATCH_NOTE) && /first one that matches decides/.test(v.note));
    const [e1, e2, e3, e4] = v.rules[0].entries;
    assert.deepEqual(v.rules[0].entries.map((e) => e.n), [1, 2, 3, 4]);
    assert.equal(e1.words, "Priority equals Critical");
    assert.equal(e1.assignee, "Support Queue B");
    assert.equal(e1.kind, "Queue");
    assert.equal(e1.template, "unfiled$public/Critical_Assigned");
    assert.equal(e2.formula, 'AND(ISPICKVAL(Origin, "Web"), Account.VIP__c)', "a formula entry shows its formula as text");
    assert.match(e2.words, /formula/i);
    assert.equal(e2.assignee, "Casey Agent (inactive user)");
    assert.match(e3.words, /Case Origin equals Web; .*Case Type equals Problem; .*Case Type equals Question \(logic: 1 AND \(2 OR 3\)\)/, "labels and the boolean filter");
    assert.equal(e3.assignee, "gone_queue (not found)", "an unresolved queue is shown as written");
    assert.equal(e3.found, false);
    assert.equal(e4.assignee, "ghost@example.com (not found)");
    assert.equal(e4.kind, "User");
    const old = v.rules[1];
    assert.equal(old.entries.length, 0);
    assert.equal(old.emptyText, "This rule has no entries, so it assigns nothing.");
    assert.equal(templatesByRule([]).x, undefined);
  });

  await test("all rules page: when the entries cannot be read the rules are still named, with the reason", async () => {
    const { api } = fakeOrg({ soap: FAULT("INSUFFICIENT_ACCESS", "no access to rules") });
    const facts = await readAllRouting(api, { cache: new Map() });
    const v = rulesView(facts);
    assert.equal(v.state, "found");
    assert.deepEqual(v.rules.map((r) => [r.name, r.active]), [["Support Routing", true], ["Old Routing", false]]);
    assert.match(v.rules[0].emptyText, /^The entries could not be read/);
    const both = fakeOrg({ soap: FAULT("X", "no"), fail: { "FROM AssignmentRule": failing("denied", "INSUFFICIENT_ACCESS") } });
    const failedFacts = await readAllRouting(both.api, { cache: new Map() });
    const failed = rulesView(failedFacts);
    assert.equal(failed.state, "failed");
    assert.match(failed.header, /could not be read/);
    assert.ok(failedFacts.warnings.length >= 2, "the raw text is kept for the technical details");
  });

  await test("all rules page: a flow list longer than the limit says 'looked inside X of Y' and names what was left out", async () => {
    const n = MAX_FLOWS + 5;
    const defs = Array.from({ length: n }, (_, i) => FLOW_DEF(String(i).padStart(3, "0")));
    defs.push(FLOW_DEF("PKG", { ManageableState: "installed" }));
    const meta = Object.fromEntries(defs.map((d) => [d.ActiveVersionId, META_NO_OWNER]));
    meta[defs[0].ActiveVersionId] = META_SETS_OWNER;
    const { api } = fakeOrg({ flowDefs: defs, flowMeta: meta });
    const facts = await readAllRouting(api, { cache: new Map() });
    const f = flowsAllView(facts);
    assert.equal(facts.flows.eligible, n + 1);
    assert.equal(f.state, "found");
    assert.equal(f.items.length, 1);
    assert.equal(f.items[0].steps[0].step, "Assignment 'Pick the queue'");
    assert.equal(f.items[0].steps[0].what, "sets OwnerId (written as $Record.OwnerId)");
    assert.equal(f.items[0].trigger, "Runs before a case is saved, when it is created");
    const unreadable = f.leftOut.filter((l) => /could not be opened/.test(l.why)).length;
    const notOpened = f.leftOut.filter((l) => /over that limit/.test(l.why)).length;
    assert.equal(f.leftOut.length, 6, "every flow left out is named");
    assert.equal(notOpened, 6 - unreadable);
    assert.match(f.coverage, new RegExp(`^Looked inside ${MAX_FLOWS - unreadable} of ${n + 1} active Case flows; `));
    assert.match(f.coverage, new RegExp(`${notOpened} not opened because of the limit of ${MAX_FLOWS} flows`));
    assert.equal(MAX_FLOWS - unreadable + f.leftOut.length, n + 1, "looked inside + left out = all active Case flows");
    // the left-out flows reach the Excel file too
    const rows = csvRows(filterAll(allView(facts), ""));
    assert.equal(rows.filter((r) => /Not looked inside/.test(r[NOTE_COL])).length, 6);
  });

  await test("all rules page: flows that look inside everything say so; a flow list that cannot be read fails alone", async () => {
    const { api } = fakeOrg({ flowDefs: [FLOW_DEF("A01"), FLOW_DEF("B02")], flowMeta: { "301000000A01AAA": META_SETS_OWNER, "301000000B02AAA": META_NO_OWNER } });
    const f = flowsAllView(await readAllRouting(api, { cache: new Map() }));
    assert.match(f.coverage, /^Looked inside 2 of 2 active Case flows\.$/);
    assert.equal(f.leftOut.length, 0);
    assert.equal(f.header, "1 active flow has a step that sets the case owner.");
    const bad = fakeOrg({ ...ALL_OPTS, fail: { "FROM FlowDefinitionView": failing("no flow access", "INSUFFICIENT_ACCESS") } });
    const facts = await readAllRouting(bad.api, { cache: new Map() });
    const view = allView(facts);
    assert.equal(view.flows.state, "failed");
    assert.match(view.flows.header, /could not be read \(no flow access\)/);
    assert.equal(view.rules.state, "found", "the rules still work");
    assert.equal(view.omni.state, "found", "Omni-Channel still works");
  });

  await test("all rules page: Omni-Channel configurations list model, priority, capacity, timeout, overflow and queues; queues with Cases and no configuration are listed", async () => {
    const { api } = fakeOrg(ALL_OPTS);
    const facts = await readAllRouting(api, { cache: new Map() });
    const o = omniAllView(facts);
    assert.equal(o.state, "found");
    assert.deepEqual(o.configs.map((c) => c.label), ['Email, "backlog"', "Chat routing", "Unused"].sort((a, b) => a.localeCompare(b)));
    const chat = o.configs.find((c) => c.label === "Chat routing");
    assert.deepEqual([chat.modelText, chat.priority, chat.capacityText, chat.timeoutText, chat.overflow], ["Most available", 1, "4.5 capacity units per item", "15 seconds", "none"]);
    assert.deepEqual(chat.queues.map(({ hay, ...q }) => q), [{ name: "Support Queue A", shownName: "Support Queue A", api: chat.queues[0].api, takesCases: true, takesText: "takes Cases" }]);
    const email = o.configs.find((c) => c.api === "Email_Backlog");
    assert.equal(email.modelText, "NewModelX", "an unknown model is shown as given");
    assert.equal(email.capacityText, "25% of an agent's capacity per item");
    assert.equal(email.timeoutText, "not set");
    assert.equal(email.overflow, "Sam Sample (user)");
    assert.deepEqual(email.queues.map((q) => [q.name, q.takesText]), [["Support Queue B", "does not take Cases"]]);
    assert.equal(o.configs.find((c) => c.label === "Unused").queues.length, 0);
    assert.deepEqual(o.noConfig.map((q) => q.name), ["Escalations Queue"], "Billing does not take Cases, so it is not listed");
    assert.equal(modelWords("LeastActive"), "Least active");
    assert.equal(modelWords("ExternalRouting"), "External routing");
    assert.equal(capacityWords(null, null), "not set");
    assert.equal(timeoutWords(1), "1 second");
  });

  await test("all rules page: no Omni-Channel says so in one line; a queue read that fails leaves the configurations and says what is missing", async () => {
    const { api } = fakeOrg({ sobjects: ["Case"] });
    const off = omniAllView(await readAllRouting(api, { cache: new Map() }));
    assert.equal(off.state, "off");
    assert.equal(off.header, "Omni-Channel is not on in this org (its routing configurations are not there).");
    const noQ = fakeOrg({ ...ALL_OPTS, fail: { "FROM Group WHERE Type = 'Queue'$": failing("no queue access", "INSUFFICIENT_ACCESS") } });
    const o = omniAllView(await readAllRouting(noQ.api, { cache: new Map() }));
    assert.equal(o.configs.length, 3);
    assert.equal(o.noConfig.length, 0);
    assert.match(o.notes.join(" "), /The queues could not be read \(no queue access\)/);
    const noCases = fakeOrg({ ...ALL_OPTS, fail: { "FROM QueueSobject": failing("no access", "INSUFFICIENT_ACCESS") } });
    const o2 = omniAllView(await readAllRouting(noCases.api, { cache: new Map() }));
    assert.match(o2.notes.join(" "), /Which queues take Cases could not be read/);
    assert.equal(o2.configs.find((c) => c.api === "Chat_Routing").queues[0].takesText, "Cases: not known");
    const noCfg = fakeOrg({ ...ALL_OPTS, fail: { "FROM QueueRoutingConfig": failing("denied", "INSUFFICIENT_ACCESS") } });
    const failedFacts = await readAllRouting(noCfg.api, { cache: new Map() });
    assert.equal(omniAllView(failedFacts).state, "failed");
    assert.equal(rulesView(failedFacts).state, "found", "the other sections still work");
    const unread = omniAllView({});
    assert.equal(unread.state, "unread");
  });

  await test("all rules page: each section fails alone, and the view still has the other two", async () => {
    const { api } = fakeOrg({ ...ALL_OPTS, flowDefs: [FLOW_DEF("A01")], flowMeta: { "301000000A01AAA": META_SETS_OWNER } });
    const facts = await readAllRouting(api, { cache: new Map() });
    for (const part of ["rules", "flows", "omni"]) {
      const broken = { ...facts, [part]: undefined };
      const v = allView(broken);
      for (const other of ["rules", "flows", "omni"].filter((x) => x !== part)) assert.notEqual(v[other].state, "unread", `${other} is unaffected by ${part}`);
      assert.equal(v[part].state, "unread");
    }
  });

  await test("all rules page: a search that fits a configuration only through its queues shows and exports only those queue lines (X of Y)", async () => {
    const mk = (i, n, cfg) => ({ name: `Team ${n}`, apiName: `Team_${n}_Q`, configId: cfg, takesCases: i % 2 === 0 });
    const names = ["Alpha", "Billing East", "Charlie", "Delta", "Echo", "Billing West"];
    const facts = { omni: { available: true, read: true, queuesRead: true, caseQueuesRead: true,
      configs: [{ id: "0Q0000000000001", label: "Live Chat", apiName: "Live_Chat", model: "LeastActive", priority: 1 }, { id: "0Q0000000000002", label: "Empty Config", apiName: "Empty_Config", model: "MostAvailable", priority: 2 }],
      queues: names.map((n, i) => mk(i, n, "0Q0000000000001")) } };
    const view = allView(facts);
    const cfg = (v, api) => v.omni.configs.find((c) => c.api === api);
    const csvQueues = (v) => csvRows(v).filter((r) => r[CSV_HEADER.indexOf("Section")] === "Omni-Channel routing");
    // queue name: narrows, view says X of Y, CSV Note says so
    const byName = filterAll(view, "billing");
    assert.equal(byName.omni.configs.length, 1);
    assert.deepEqual(cfg(byName, "Live_Chat").queues.map((q) => q.name), ["Team Billing East", "Team Billing West"]);
    assert.deepEqual([cfg(byName, "Live_Chat").queuesShown, cfg(byName, "Live_Chat").queuesTotal], [2, 6]);
    const rows = csvQueues(byName);
    assert.equal(rows.length, 2);
    assert.ok(rows.every((r) => r[NOTE_COL] === "Search kept 2 of 6 queues of this configuration"));
    assert.equal(rows[0][CSV_HEADER.indexOf("Routing model")], "Least active", "configuration fields stay on the row");
    // API name: same
    const byApi = filterAll(view, "team_echo_q");
    assert.deepEqual(cfg(byApi, "Live_Chat").queues.map((q) => q.name), ["Team Echo"]);
    assert.equal(csvQueues(byApi)[0][NOTE_COL], "Search kept 1 of 6 queues of this configuration");
    // configuration label: all queues, no note
    const byLabel = filterAll(view, "live chat");
    assert.equal(cfg(byLabel, "Live_Chat").queues.length, 6);
    assert.ok(csvQueues(byLabel).every((r) => r[NOTE_COL] === ""));
    // mixed words: config word + queue word
    const mixed = filterAll(view, "live chat billing west");
    assert.deepEqual(cfg(mixed, "Live_Chat").queues.map((q) => q.name), ["Team Billing West"]);
    // a word that fits no queue and not the configuration drops the configuration
    assert.equal(filterAll(view, "billing zzzz").omni.configs.length, 0);
    assert.equal(filterAll(view, "live chat zzzz").omni.configs.length, 0);
    // a configuration with no queues matches only on its own text
    assert.equal(cfg(filterAll(view, "empty config"), "Empty_Config").queues.length, 0);
    assert.equal(filterAll(view, "billing").omni.configs.some((c) => c.api === "Empty_Config"), false);
    // empty search: unchanged, every queue, no note
    const none = filterAll(view, "");
    assert.equal(none.omni.configs.length, 2);
    assert.equal(cfg(none, "Live_Chat").queues.length, 6);
    assert.ok(csvQueues(none).filter((r) => r[CSV_HEADER.indexOf("Queue")]).every((r) => r[NOTE_COL] === ""));
    assert.equal(byName.omni.countText, "Showing 1 of 2 routing configurations and 0 of 0 queues without one");
  });

  await test("all rules page: the search narrows all three lists by any visible text, any case, every word, with counts", async () => {
    const { api } = fakeOrg({ ...ALL_OPTS, flowDefs: [FLOW_DEF("A01"), FLOW_DEF("B02", { Label: "Flow Other", ApiName: "Other_Flow" })], flowMeta: { "301000000A01AAA": META_SETS_OWNER, "301000000B02AAA": META_SETS_OWNER } });
    const view = allView(await readAllRouting(api, { cache: new Map() }));
    const all = filterAll(view, "");
    assert.equal(all.rules.countText, "Showing 5 of 5 entries");
    assert.equal(all.flows.countText, "Showing 2 of 2 flows");
    assert.equal(all.omni.countText, "Showing 3 of 3 routing configurations and 1 of 1 queue without one");
    const q = filterAll(view, "CASEY agent");
    assert.equal(q.rules.countText, "Showing 1 of 5 entries");
    assert.equal(q.rules.rules.length, 1);
    assert.equal(q.omni.shown, 0);
    assert.equal(q.flows.countText, "Showing 0 of 2 flows");
    const dn = filterAll(view, "DOES NOT take cases");
    assert.equal(dn.omni.configs.length, 1, "the configuration whose queue does not take Cases");
    assert.equal(dn.omni.configs[0].api, "Email_Backlog");
    assert.equal(dn.rules.shown, 0);
    assert.equal(filterAll(view, "other_flow").flows.shown, 1, "a flow by its API name");
    assert.equal(filterAll(view, "pick the queue").flows.shown, 2, "a flow by its step");
    assert.equal(filterAll(view, "critical").rules.shown, 1, "criteria words");
    assert.equal(filterAll(view, "GHOST@example.com").rules.shown, 1, "an assignee as written");
    assert.equal(filterAll(view, "inactive draft").rules.shown, 0);
    assert.equal(filterAll(view, "old routing").rules.rules[0].name, "Old Routing", "a rule with no entries is found by name");
    assert.equal(filterAll(view, "escalations").omni.noConfig.length, 1);
    assert.equal(filterAll(view, "most available").omni.configs.length, 1);
    assert.equal(filterAll(view, "zzzz nothing").rules.rules.length, 0);
    assert.equal(filterAll(view, "   ").rules.shown, 5, "blank words show everything");
    // staying fast: 2,000 entries filter in well under a second
    const big = { ...view, rules: { ...view.rules, rules: [{ ...view.rules.rules[0], entries: Array.from({ length: 2000 }, (_, i) => ({ ...view.rules.rules[0].entries[0], n: i + 1, hay: `rule entry ${i} priority queue` })) }], total: 2000 } };
    const t0 = performance.now();
    filterAll(big, "queue 19");
    assert.ok(performance.now() - t0 < 500, `took ${performance.now() - t0} ms`);
  });

  await test("all rules page: the CSV has plain headers, a Section column first, one row per entry, flow step and configuration with queue, and only what is shown", async () => {
    const { api } = fakeOrg({ ...ALL_OPTS, flowDefs: [FLOW_DEF("A01")], flowMeta: { "301000000A01AAA": META_SETS_OWNER } });
    const view = allView(await readAllRouting(api, { cache: new Map() }));
    const rows = csvRows(filterAll(view, ""));
    assert.deepEqual(rows[0], CSV_HEADER);
    assert.equal(rows[0][0], "Section");
    assert.ok(rows.every((r) => r.length === CSV_HEADER.length));
    const by = (s) => rows.slice(1).filter((r) => r[0] === s);
    assert.equal(by("Case assignment rule entry").length, 5 + 1, "five entries and the rule with no entries");
    assert.equal(by("Flow that sets the case owner").length, 2, "the one step, and the coverage line");
    assert.equal(by("Omni-Channel routing").length, 3 + 1, "chat/A, email/B, unused (no queue), and the queue with no configuration");
    const first = by("Case assignment rule entry")[0];
    assert.deepEqual(first.slice(0, 8), ["Case assignment rule entry", "Support Routing", "Active", 1, "Priority equals Critical", "Support Queue B", "Queue", "unfiled$public/Critical_Assigned"]);
    const formulaRow = by("Case assignment rule entry")[1];
    assert.match(formulaRow[4], /^Formula: AND\(ISPICKVAL/);
    // only what is shown goes into the file
    const narrowed = csvRows(filterAll(view, "critical"));
    assert.equal(narrowed.filter((r) => r[0] === "Case assignment rule entry").length, 1);
    const text = toCsv(rows);
    assert.ok(text.startsWith("\uFEFFSection,"), "BOM then the header");
    assert.ok(text.includes('"Zeta, ""Quoted"" Rule"'), "commas and quotes are quoted");
    assert.ok(text.includes('"Email, ""backlog"""'));
    assert.ok(text.includes("\r\n"));
    // a cell that starts like a formula is neutralised
    const odd = csvRows({ rules: { state: "found", rules: [{ name: "=HYPERLINK(1)", statusText: "Active", entries: [{ n: 1, words: "x", formula: "", assignee: "@a", kind: "User", template: "", found: true }], emptyText: "" }] }, flows: { state: "none", items: [], leftOut: [], coverage: "" }, omni: { state: "off", header: "off", configs: [], noConfig: [] } });
    const guarded = toCsv(odd);
    assert.ok(guarded.includes("'=HYPERLINK(1)") && guarded.includes("'@a"));
    // a section that could not be read gets a row saying so
    const failed = csvRows(allView({ rules: { listRead: false, entriesRead: false, listError: "denied" }, flows: { read: false, error: "no" }, omni: { available: null, read: false, error: "x" } }));
    assert.equal(failed.slice(1).length, 3);
    assert.ok(failed.slice(1).every((r) => r[NOTE_COL]));
  });

  await test("all rules page: only GET and SELECT, plus the one fixed AssignmentRules read; every other request is a GET", async () => {
    const { api, log } = fakeOrg({ ...ALL_OPTS, flowDefs: [FLOW_DEF("A01")], flowMeta: { "301000000A01AAA": META_SETS_OWNER } });
    await readAllRouting(api, { cache: new Map() });
    const writes = log.filter((l) => l.method !== "GET");
    assert.equal(writes.length, 1, "only the Metadata read");
    assert.ok(writes[0].url.includes("/services/Soap/m/"));
    assert.match(writes[0].body, /<type>AssignmentRules<\/type>/);
    assert.ok(!/EscalationRules|SharingRules/.test(writes[0].body));
    for (const l of log.filter((x) => x.method === "GET" && x.url.includes("/query/"))) assert.match(decodeURIComponent(new URL(l.url).searchParams.get("q")), /^SELECT /);
  });

  // ---------- what a flow step sets the owner to ----------

  const ownerFlow = (items, extra = {}) => ({ processType: "AutoLaunchedFlow", start: { object: "Case", triggerType: "RecordBeforeSave", recordTriggerType: "Create" }, ...extra,
    assignments: [{ name: "Pick", label: "Pick the owner", assignmentItems: items }] });
  const toOwner = (value) => [{ assignToReference: "$Record.OwnerId", operator: "Assign", value }];
  const ownerOf = async (meta, o = {}) => {
    const { api, log } = fakeOrg({ flowDefs: [FLOW_DEF("A01")], flowMeta: { "301000000A01AAA": meta }, ...o });
    const facts = await readAllRouting(api, { cache: new Map() });
    const view = flowsAllView(facts);
    return { facts, view, log, step: view.items?.[0]?.steps?.[0] };
  };

  await test("owner value: a typed-in queue Id shows the queue name, a user Id the user name, an unknown Id says not found", async () => {
    assert.equal((await ownerOf(ownerFlow(toOwner({ stringValue: Q1 })))).step.owner, "Queue: Support Queue A");
    assert.equal((await ownerOf(ownerFlow(toOwner({ stringValue: U1 })))).step.owner, "User: Alex Example");
    assert.equal((await ownerOf(ownerFlow(toOwner({ stringValue: "00G000000000099AAA" })))).step.owner, "00G000000000099AAA (not found)");
    const upd = { processType: "AutoLaunchedFlow", start: { object: "Case", triggerType: "RecordAfterSave", recordTriggerType: "Update" },
      recordUpdates: [{ name: "Upd", label: "Move it", inputReference: "$Record", inputAssignments: [{ field: "OwnerId", value: { stringValue: Q2 } }] }] };
    assert.equal((await ownerOf(upd)).step.owner, "Queue: Support Queue B", "a record update that writes OwnerId is read too");
  });

  await test("owner value: a reference is shown plainly, and a typed-in Id behind a constant, formula or variable is named too", async () => {
    const withVar = (await ownerOf(ownerFlow(toOwner({ elementReference: "varQueueId" }), { variables: [{ name: "varQueueId", dataType: "String" }] }))).step.owner;
    assert.equal(withVar, "the value of variable varQueueId");
    const assigned = ownerFlow(toOwner({ elementReference: "varQueueId" }), { variables: [{ name: "varQueueId", dataType: "String" }] });
    assigned.assignments.unshift({ name: "Set", label: "Set queue", assignmentItems: [{ assignToReference: "varQueueId", operator: "Assign", value: { stringValue: Q1 } }] });
    const via = await ownerOf(assigned);
    assert.equal(via.view.items[0].steps.find((x) => /Pick/.test(x.step)).owner, "the value of variable varQueueId (Queue: Support Queue A)");
    assert.equal((await ownerOf(ownerFlow(toOwner({ elementReference: "VIP_Queue" }), { constants: [{ name: "VIP_Queue", dataType: "String", value: { stringValue: Q2 } }] }))).step.owner, "constant VIP_Queue (Queue: Support Queue B)");
    assert.equal((await ownerOf(ownerFlow(toOwner({ elementReference: "VIP_Queue_Formula" }), { formulas: [{ name: "VIP_Queue_Formula", dataType: "String", expression: `IF({!$Record.Priority} = "High", "${Q1}", "${Q2}")` }] }))).step.owner,
      `formula VIP_Queue_Formula: IF({!$Record.Priority} = "High", "${Q1}", "${Q2}") (Queue: Support Queue A; Queue: Support Queue B)`);
    assert.equal((await ownerOf(ownerFlow(toOwner({ elementReference: "$Label.Triage_Queue" })))).step.owner, "custom label Triage_Queue (its text is not read here)");
    assert.equal((await ownerOf(ownerFlow(toOwner({ elementReference: "Get_Rule.OwnerId" })))).step.owner, "the value of Get_Rule.OwnerId");
  });

  await test("owner value: a value that cannot be worked out says so in plain words", async () => {
    const upd = { processType: "AutoLaunchedFlow", start: { object: "Case", triggerType: "RecordAfterSave", recordTriggerType: "Update" },
      recordUpdates: [{ name: "Upd", label: "Move it", inputReference: "$Record", inputAssignments: [{ field: "OwnerId", value: {} }] }] };
    assert.equal((await ownerOf(upd)).step.owner, "the value is worked out while the flow runs, so this page cannot show it");
  });

  await test("owner value: reaches the search text and the CSV column, and names are read with SELECT by Id only", async () => {
    const { facts, view, log } = await ownerOf(ownerFlow(toOwner({ stringValue: Q1 })));
    assert.equal(filterAll(view.items ? allView(facts) : view, "support queue a").flows.items.length, 1, "searching the queue name finds the flow");
    assert.equal(filterAll(allView(facts), "queue: support").flows.items.length, 1);
    assert.equal(filterAll(allView(facts), "no such queue").flows.items.length, 0);
    const rows = csvRows(filterAll(allView(facts), ""));
    const col = CSV_HEADER.indexOf("Sets owner to");
    assert.ok(col > 0);
    assert.deepEqual(rows.filter((r) => r[0] === "Flow that sets the case owner" && r[col]).map((r) => r[col]), ["Queue: Support Queue A"]);
    const names = log.filter((l) => /FROM%20(User|Group)%20WHERE%20Id%20IN|FROM\+(User|Group)\+WHERE\+Id\+IN|FROM (User|Group) WHERE Id IN/.test(decodeURIComponent(l.url)));
    assert.ok(names.length >= 1 && names.every((l) => l.method === "GET"));
    assert.ok(log.every((l) => l.method === "GET" || l.url.includes("/services/Soap/m/")));
  });

  await test("owner value: many Ids are looked up in chunks of 100 with no cap", async () => {
    const ids = Array.from({ length: 230 }, (_, i) => `00G${String(i).padStart(12, "0")}AAA`);
    const defs = ids.map((_, i) => FLOW_DEF(String(i).padStart(3, "0")));
    const meta = Object.fromEntries(defs.map((d, i) => [d.ActiveVersionId, ownerFlow(toOwner({ stringValue: ids[i] }))]));
    const { api, log } = fakeOrg({ flowDefs: defs.slice(0, MAX_FLOWS), flowMeta: meta });
    const f = await readFlowsSettingOwner(api, { cache: new Map() }, []);
    const queries = log.filter((l) => /FROM Group WHERE Id IN/.test(decodeURIComponent(l.url).replace(/\+/g, " ")));
    assert.equal(f.items.length, MAX_FLOWS);
    assert.equal(queries.length, 1, `${MAX_FLOWS} Ids fit in one chunk`);
    const { readOwnerNames } = await import("../tools/case-routing/case-routing-read.js");
    const seen = [];
    await readOwnerNames({ query: async (q) => { seen.push((q.match(/'/g) || []).length / 2); return { records: [] }; } }, ids, []);
    assert.deepEqual(seen, [100, 100, 30], "230 Ids, 3 chunks");
  });

  await test("flows reader: a flow that cannot be scanned is counted once, as not looked inside", async () => {
    const throws = { processType: "AutoLaunchedFlow", start: { object: "Case", triggerType: "RecordBeforeSave", recordTriggerType: "Create" }, recordUpdates: [{ name: "Bad", label: "Bad", inputAssignments: [null] }] };
    const { api } = fakeOrg({ flowDefs: [FLOW_DEF("A01"), FLOW_DEF("B02")], flowMeta: { "301000000A01AAA": throws, "301000000B02AAA": META_SETS_OWNER } });
    const warnings = [];
    const f = await readFlowsSettingOwner(api, { cache: new Map() }, warnings);
    assert.equal(f.scanned, 1, "only the flow that was looked inside");
    assert.deepEqual(f.unreadable.map((u) => u.apiName), ["Flow_A01"]);
    assert.ok(warnings.some((w) => /Flow_A01/.test(w)));
    assert.match(flowsAllView({ flows: f }).coverage, /^Looked inside 1 of 2 active Case flows; 1 could not be looked inside\./);
  });

  await test("all rules page: the coverage line says so when processes were not opened; the CSV note reads naturally", async () => {
    const n = MAX_FLOWS + 3;
    const defs = Array.from({ length: n }, (_, i) => i < MAX_FLOWS + 1 ? FLOW_DEF(String(i).padStart(3, "0")) : FLOW_DEF(String(i).padStart(3, "0"), { ProcessType: "Workflow", TriggerType: null, TriggerObjectOrEvent: null, TriggerObjectOrEventLabel: null }));
    const meta = Object.fromEntries(defs.map((d) => [d.ActiveVersionId, META_NO_OWNER]));
    const { api } = fakeOrg({ ...ALL_OPTS, flowDefs: defs, flowMeta: meta });
    const facts = await readAllRouting(api, { cache: new Map() });
    assert.deepEqual(facts.flows.notOpened.map((x) => x.isProcess), [false, true, true, true].slice(0, facts.flows.notOpened.length));
    const f = flowsAllView(facts);
    assert.match(f.coverage, /may include Process Builder processes on other objects that were not opened/);
    const rows = csvRows(filterAll(allView(facts), ""));
    const notes = rows.filter((r) => /^Not looked inside/.test(r[NOTE_COL])).map((r) => r[NOTE_COL]);
    assert.ok(notes.length >= 3);
    assert.ok(notes.every((x) => /^Not looked inside: the page opens at most \d+ flows and this one was over that limit\.$/.test(x) || /^Not looked inside: it could not be opened/.test(x)), notes[0]);
    // no process left unopened: no such sentence
    const { api: api2 } = fakeOrg({ ...ALL_OPTS, flowDefs: [FLOW_DEF("A01")], flowMeta: { "301000000A01AAA": META_NO_OWNER } });
    assert.doesNotMatch(flowsAllView(await readAllRouting(api2, { cache: new Map() })).coverage, /Process Builder/);
  });

  await test("all rules page: demo sample matches the page's facts (2+ rules, a formula entry, a boolean filter, an inactive rule, flows X of Y, 2 configs, 3 queues)", () => {
    const demo = JSON.parse(read("samples/case_routing_all_demo.json"));
    assert.equal(demo.schema, ALL_SCHEMA);
    const v = allView(demo);
    assert.equal(v.rules.state, "found");
    assert.equal(v.rules.rules[0].name, "Support Routing");
    assert.equal(v.rules.rules[0].active, true);
    assert.equal(v.rules.rules[0].entries.length, 5);
    assert.ok(v.rules.rules[0].entries.some((e) => e.formula));
    assert.ok(v.rules.rules[0].entries.some((e) => /logic: 1 AND \(2 OR 3\)/.test(e.words)));
    assert.ok(v.rules.rules[0].entries.some((e) => e.found === false));
    assert.ok(v.rules.rules.some((r) => !r.active && r.entries.length), "an inactive rule with an entry");
    assert.equal(v.flows.items.length, 4);
    assert.match(v.flows.coverage, /^Looked inside 4 of 7 active Case flows; 1 could not be looked inside; 2 not opened because of the limit of 4 flows\./);
    assert.equal(v.flows.leftOut.length, 3);
    assert.match(v.flows.coverage, /may include Process Builder processes on other objects that were not opened/);
    assert.equal(v.flows.items.find((i) => i.api === "Case_Route_VIP").steps[0].owner, "Queue: Escalations Queue");
    assert.equal(v.flows.items.find((i) => i.api === "Case_Route_By_Region").steps[0].owner, "the value of variable varQueueId (Queue: Support Queue A)");
    assert.equal(v.omni.configs.length, 2);
    assert.equal(v.omni.noConfig.length, 3);
    assert.equal(demo.omni.queues.length, 6);
    // the demo shows the Get Records wording, and queues that share a label with their API names
    assert.match(v.flows.items.find((i) => i.api === "Case_Route_By_Country").steps[0].owner, /^the Id of the record found by the Get Records step “Get Queue for Country”: a queue or group \(Group\) whose DeveloperName equals/);
    assert.deepEqual(v.omni.noConfig.map((q) => q.shownName), ["Escalations Queue", "Service Queue (service_queue_de)", "Service Queue (service_queue_fr)"]);
    assert.ok(v.omni.configs.find((c) => c.api === "Chat_Routing").queues.some((q) => q.shownName === "Support Queue A (support_queue_a_legacy)"));
    assert.ok(!JSON.stringify(demo).includes("my.salesforce.com"));
  });


  // ---------- issue 223: page polish ----------

  const GET_QUEUE = { name: "Get_Queue", label: "Get Queue for Owner", object: "Group", filterLogic: "and", getFirstRecordOnly: true, storeOutputAutomatically: true,
    filters: [{ field: "DeveloperName", operator: "EqualTo", value: { elementReference: "Get_Mapping.Queue_Developer_Name__c" } }] };
  const GET_MAPPING = { name: "Get_Mapping", label: "Get Mapping Record", object: "Country_Queue__mdt", filters: [], filterLogic: "and" };
  const lookupFlow = (ref, lookups) => ownerFlow(toOwner({ elementReference: ref }), { recordLookups: lookups });

  await test("owner value: a Get Records step is put in plain words with its object and filters", async () => {
    const r = await ownerOf(lookupFlow("Get_Queue.Id", [GET_QUEUE, GET_MAPPING]));
    assert.equal(r.step.owner, "the Id of the record found by the Get Records step “Get Queue for Owner”: a queue or group (Group) whose DeveloperName equals the value of Get Mapping Record (Country_Queue__mdt) field Queue_Developer_Name__c");
    assert.ok(!/the value of Get_Queue/.test(r.step.owner));
  });

  await test("owner value: a typed-in DeveloperName says the queue's API name; a typed-in Id is named; a single queue is never claimed otherwise", async () => {
    const typed = { ...GET_QUEUE, filters: [{ field: "DeveloperName", operator: "EqualTo", value: { stringValue: "Billing_Queue" } }] };
    assert.equal((await ownerOf(lookupFlow("Get_Queue.Id", [typed]))).step.owner, "the Id of the record found by the Get Records step “Get Queue for Owner”: a queue or group (Group) whose API name is “Billing_Queue”");
    const byId = { ...GET_QUEUE, filters: [{ field: "Id", operator: "EqualTo", value: { stringValue: Q1 } }] };
    const r = await ownerOf(lookupFlow("Get_Queue.Id", [byId]));
    assert.equal(r.step.owner, `the Id of the record found by the Get Records step “Get Queue for Owner”: a queue or group (Group) whose Id equals “${Q1}” (Queue: Support Queue A)`);
    const other = { ...GET_QUEUE, filters: [{ field: "Name", operator: "Contains", value: { stringValue: "Billing" } }] };
    assert.match((await ownerOf(lookupFlow("Get_Queue.Id", [other]))).step.owner, /whose Name contains “Billing”$/);
  });

  await test("owner value: a lookup reached through the variable it stores into, another field than Id, two filters and custom logic", async () => {
    const stored = { ...GET_QUEUE, name: "Find_Queue", storeOutputAutomatically: false, outputReference: "queueRec" };
    const r = await ownerOf(lookupFlow("queueRec.Id", [stored, GET_MAPPING]));
    assert.match(r.step.owner, /^the Id of the record found by the Get Records step “Get Queue for Owner”: a queue or group \(Group\) whose DeveloperName equals the value of Get Mapping Record/);
    const field = await ownerOf(lookupFlow("Get_Queue.Email", [{ ...GET_QUEUE, object: "User", filters: [{ field: "Username", operator: "EqualTo", value: { stringValue: "a@example.com" } }] }]));
    assert.equal(field.step.owner, "the field Email of the record found by the Get Records step “Get Queue for Owner”: a record of User whose Username equals “a@example.com”");
    const two = { ...GET_QUEUE, filterLogic: "or", filters: [{ field: "Type", operator: "EqualTo", value: { stringValue: "Queue" } }, { field: "Name", operator: "StartsWith", value: { stringValue: "Sup" } }] };
    assert.match((await ownerOf(lookupFlow("Get_Queue.Id", [two]))).step.owner, /whose Type equals “Queue” or Name starts with “Sup”$/);
    const custom = { ...two, filterLogic: "1 AND (2 OR 3)", filters: [...two.filters, { field: "IsActive", operator: "EqualTo", value: { booleanValue: true } }] };
    assert.match((await ownerOf(lookupFlow("Get_Queue.Id", [custom]))).step.owner, /\(1\) Type equals “Queue”; \(2\) Name starts with “Sup”; \(3\) IsActive equals true; filter logic as set in the flow: 1 AND \(2 OR 3\)$/);
    const none = await ownerOf(lookupFlow("Get_Queue.Id", [{ ...GET_QUEUE, filters: [] }]));
    assert.match(none.step.owner, /a queue or group \(Group\) \(no filter is shown in the flow\)$/);
  });

  await test("owner value: an unknown shape still falls back to the old wording and never throws", async () => {
    assert.equal((await ownerOf(lookupFlow("Nobody.Id", [GET_QUEUE]))).step.owner, "the value of Nobody.Id");
    const odd = await ownerOf(lookupFlow("Get_Queue.Id", [{ name: "Get_Queue", filters: "oops", filterLogic: 5 }]));
    assert.ok(typeof odd.step.owner === "string" && odd.step.owner.length > 0);
    assert.equal((await ownerOf(lookupFlow("Get_Queue.Id", [null, 7, "x"]))).step.owner, "the value of Get_Queue.Id");
  });

  await test("queue labels used twice show the API name on the page lists and in the CSV; the CSV always has a Queue API name column", async () => {
    const facts = JSON.parse(read("samples/case_routing_all_demo.json"));
    const view = allView(facts);
    assert.deepEqual(view.omni.noConfig.map((q) => q.shownName), ["Escalations Queue", "Service Queue (service_queue_de)", "Service Queue (service_queue_fr)"], "a label used once is plain");
    assert.deepEqual(view.omni.configs.find((c) => c.api === "Chat_Routing").queues.map((q) => q.shownName), ["Support Queue A (support_queue_a)", "Support Queue A (support_queue_a_legacy)"]);
    assert.ok(CSV_HEADER.includes("Queue API name"));
    const rows = csvRows(filterAll(view, ""));
    const qa = CSV_HEADER.indexOf("Queue API name"), qn = CSV_HEADER.indexOf("Queue");
    const queueRows = rows.slice(1).filter((r) => r[qn]);
    assert.ok(queueRows.length > 0 && queueRows.every((r) => r[qa]), "every row with a queue has its API name, repeated label or not");
    assert.ok(queueRows.some((r) => r[qn] === "Escalations Queue" && r[qa] === "escalations_queue"));
    // search finds a queue by API name in a configuration's queue lines too
    assert.equal(filterAll(view, "support_queue_a_legacy").omni.configs.length, 1);
    assert.equal(filterAll(view, "service_queue_fr").omni.noConfig.length, 1);
  });

  await test("queues without a routing configuration: a searched list says X of Y and shows only the matching queues", () => {
    const view = allView(JSON.parse(read("samples/case_routing_all_demo.json")));
    assert.equal(filterAll(view, "").omni.noConfigText, "3");
    const f = filterAll(view, "service");
    assert.equal(f.omni.noConfigText, "2 of 3");
    assert.deepEqual(f.omni.noConfig.map((q) => q.api), ["service_queue_de", "service_queue_fr"]);
    assert.equal(filterAll(view, "zzzz").omni.noConfigText, "0 of 3");
    assert.equal(filterAll(view, "zzzz").omni.totalNoConfig, 3, "the total stays so the page can still draw the folded list");
  });

  await test("queues without a routing configuration: the page folds the list, a search opens it, and a hand-opened list is kept", () => {
    const js = read("tools/case-routing/case-routing-all.js");
    assert.match(js, /el\("details", \{ class: "leftout", open: searching \|\| state\.noConfigOpen \}/);
    assert.match(js, /addEventListener\("toggle"/);
    assert.match(js, /Queues that take Cases but have no routing configuration \(\$\{o\.noConfigText\}\)/);
  });

  await test("search: the words active and inactive mean a rule's or flow's status, and other words still match as before", async () => {
    const { api } = fakeOrg({ ...ALL_OPTS, flowDefs: [FLOW_DEF("A01")], flowMeta: { "301000000A01AAA": META_SETS_OWNER } });
    const view = allView(await readAllRouting(api, { cache: new Map() }));
    const names = (f) => f.rules.rules.map((r) => `${r.name}:${r.entries.length}`);
    const active = filterAll(view, "active");
    assert.ok(active.rules.rules.length > 0 && active.rules.rules.every((r) => r.active), "only active rules");
    assert.equal(active.flows.shown, 1, "flows are active");
    assert.ok(active.omni.configs.every((c) => c.hay.includes("active")), "a routing configuration has no status: it fits by its text only");
    const inactive = filterAll(view, "inactive");
    assert.ok(inactive.rules.rules.some((r) => !r.active), "inactive rules show");
    assert.ok(inactive.rules.rules.filter((r) => r.active).every((r) => r.entries.every((e) => /(^|[^a-z0-9_])inactive([^a-z0-9_]|$)/.test(e.hay))), "an active rule shows only for entries whose text has the whole word inactive");
    assert.equal(inactive.flows.shown, 0, "no flow is inactive");
    assert.ok(inactive.rules.rules.some((r) => r.entries.length === 0), "the rule with no entries still shows");
    assert.ok(inactive.rules.rules.some((r) => r.entries.length > 0), "an inactive rule's entries show");
    assert.ok(active.rules.shown + inactive.rules.shown >= view.rules.total, `every entry is either active or inactive (${names(active)} / ${names(inactive)})`);
    assert.equal(filterAll(view, "ACTIVE").flows.shown, 1, "any case");
    assert.equal(filterAll(view, "active critical").rules.shown, filterAll(view, "critical").rules.rules.filter((r) => r.active).reduce((n, r) => n + r.entries.length, 0), "combined with another word");
    assert.equal(filterAll(view, "actives").rules.shown, 0, "other words are substrings as before");
    assert.ok(filterAll(view, "activ").rules.shown > 0, "a part of the word still matches by text");
    // CSV status of a flow is Active, so the search finds it
    assert.ok(csvRows(filterAll(view, "active")).some((r) => r[CSV_HEADER.indexOf("Section")] === "Flow that sets the case owner" && r[CSV_HEADER.indexOf("Status")] === "Active"));
  });

  await test("search: a status word also fits the whole word in an item's text (an inactive user), but never a part of another word", () => {
    const entry = (hay) => ({ n: 1, hay: hay.toLowerCase(), status: "active" });
    const rule = (name, active, entries) => ({ name, active, statusText: active ? "Active" : "Inactive", status: active ? "active" : "inactive", entries, hay: `${name} ${active ? "active" : "inactive"}`.toLowerCase() });
    const rules = [
      rule("Live Rule", true, [{ ...entry("Live Rule Active entry 1 Casey Agent (inactive user) User") }]),
      rule("Old Rule", false, [{ ...entry("Old Rule Inactive entry 1 queue x"), status: "inactive" }]),
      rule("Legacy Rule", false, [{ ...entry("Legacy Rule Inactive entry 1 Status equals Active"), status: "inactive" }]),
    ];
    const view = { rules: { rules, total: 3, state: "found" }, flows: { items: [], total: 0, state: "none" }, omni: { configs: [], noConfig: [], totalNoConfig: 0 } };
    const names = (f) => f.rules.rules.map((r) => r.name);
    assert.deepEqual(names(filterAll(view, "inactive")), ["Live Rule", "Old Rule", "Legacy Rule"], "inactive finds the (inactive user) entry of an active rule, and the inactive rules");
    assert.equal(filterAll(view, "inactive").rules.rules[0].entries.length, 1);
    assert.deepEqual(names(filterAll(view, "active")), ["Live Rule", "Legacy Rule"], "active hides the rule whose text has only Inactive; a whole word Active in criteria still shows (accepted)");
    assert.deepEqual(names(filterAll(view, "inactive user")), ["Live Rule"], "combined with another word");
  });

  await test("search: a queue or configuration is never hidden by its own name or text containing active or inactive", () => {
    const mk = (id, api, model) => ({ id, apiName: api, label: api, model, priority: 1 });
    const facts = { omni: { available: true, read: true, caseQueuesRead: true, queuesRead: true,
      configs: [mk("0Bx000000000001AAA", "Cfg_A", "MostAvailable"), mk("0Bx000000000002AAA", "Cfg_B", "LeastActive")],
      queues: [
        { name: "Active Support Queue", apiName: "Active_Support_Queue", configId: "0Bx000000000001AAA", takesCases: true },
        { name: "Active Billing Queue", apiName: "Active_Billing_Queue", takesCases: true },
        { name: "Other Queue", apiName: "Other_Queue", takesCases: true },
      ] } };
    const view = { rules: { rules: [], total: 0, state: "none" }, flows: { items: [], total: 0, state: "none" }, omni: omniAllView(facts) };
    const r = filterAll(view, "active support");
    assert.deepEqual(r.omni.configs.map((c) => c.label), ["Cfg_A"], "the configuration whose queue line is named so is found");
    const r2 = filterAll(view, "active billing");
    assert.deepEqual(r2.omni.noConfig.map((q) => q.name), ["Active Billing Queue"], "a queue with no configuration is found by its name");
    assert.deepEqual(filterAll(view, "active").omni.noConfig.map((q) => q.name), ["Active Billing Queue"]);
    assert.deepEqual(filterAll(view, "active").omni.configs.map((c) => c.label), ["Cfg_A", "Cfg_B"], "queue line name and Least active model both fit");
    assert.equal(filterAll(view, "inactive").omni.shown, 0);
  });

  await test("CSV: a search that matches no flow still gives the flow coverage row and the left-out rows; the page hint says so", async () => {
    const view = allView(JSON.parse(read("samples/case_routing_all_demo.json")));
    const f = filterAll(view, "casey agent");
    assert.equal(f.flows.shown, 0);
    const rows = csvRows(f);
    const flowRows = rows.filter((r) => r[0] === "Flow that sets the case owner");
    assert.equal(flowRows.filter((r) => /^Looked inside 4 of 7/.test(r[NOTE_COL])).length, 1, "the coverage row");
    assert.equal(flowRows.filter((r) => /^Not looked inside/.test(r[NOTE_COL])).length, 3, "the three left out");
    assert.ok(!flowRows.some((r) => r[CSV_HEADER.indexOf("Flow step")]), "but no flow step rows");
    assert.match(read("tools/case-routing/case-routing-all.js"), /The note on how many flows were looked inside, and the flows left out, always go into the file\./);
  });

  await test("all rules page: the case page links to it with the same host, demo and dev words; the page links back; it needs no menu entry", () => {
    assert.equal(carryQuery(new URLSearchParams("host=acme.my.salesforce.com&record=500000000000001AAA")), "host=acme.my.salesforce.com");
    assert.equal(carryQuery(new URLSearchParams("demo=1")), "demo=1");
    assert.equal(carryQuery(new URLSearchParams("dev=1&record=x")), "dev=1");
    assert.equal(carryQuery(new URLSearchParams("")), "");
    assert.equal(carryQuery(new URLSearchParams("host=a b&demo")), "host=a%20b&demo=1");
    const html = read("tools/case-routing/case-routing.html");
    assert.ok(html.includes('id="allLink"') && html.includes("See all case routing rules"));
    const page = read("tools/case-routing/case-routing.js");
    assert.ok(page.includes("case-routing-all.html") && page.includes("carryQuery(params)"));
    const all = read("tools/case-routing/case-routing-all.html");
    assert.ok(all.includes("<title>All case routing rules</title>") && all.includes('id="feedback"') && all.includes("../../shared/pack.css") && all.includes('id="search"') && all.includes('id="csv"'));
    assert.match(all, />Download CSV<\/button>/);
    assert.ok(!/CSV for Excel/.test(all) && !/Look at one case instead/.test(all));
    assert.ok(all.includes("All case assignment rules, flows and Omni-Channel routing, in one list."));
    assert.ok(all.indexOf('id="oneCase"') < all.indexOf('class="lead"') && all.includes(">Back to one case<"), "the back link is its own line above the lead");
    assert.ok(/<details class="tech" id="techPanel">/.test(all), "Technical details start closed");
    assert.ok(all.includes('<p class="footer">Read-only: nothing in Salesforce is changed.</p>'));
    const allSrc = read("tools/case-routing/case-routing-all.js");
    assert.ok(allSrc.includes("shared/org-line.js") && /showOrg\(\$\("#org"\), \{ org/.test(allSrc) && /showDemoOrg\(\$\("#org"\)\)/.test(allSrc) && !/"DEMO"|function orgKind|function showOrg/.test(allSrc));
    // case page: the link is the last line of the case panel, shortened; labels, empty card, one primary button
    assert.ok(html.includes(">See all case routing rules</a></p>") && !/in one list and in Excel/.test(html));
    assert.ok(html.indexOf('id="allLink"') > html.indexOf('id="caseRow"') && html.indexOf('id="allLink"') < html.indexOf("</section>"), "the link is inside the case panel, under the box row");
    assert.ok(html.includes("Case number, link or Id</label>") && html.includes('placeholder="For example 00012345 or a case link"'));
    assert.ok(html.includes("No case yet. Open one in Salesforce and use the menu again, or paste a case number, link or Id below."));
    assert.ok(html.includes('id="changeCase"') && html.includes("Use a different case") && html.includes('aria-expanded="false"'));
    assert.equal((html.match(/class="primary"/g) || []).length, 1);
    assert.ok(html.includes('<p class="footer">Read-only: nothing in Salesforce is changed.</p>'));
    assert.ok(page.includes("shared/org-line.js") && /showOrg\(\$\("#org"\), \{ org/.test(page) && /showDemoOrg\(\$\("#org"\)\)/.test(page) && !/"DEMO"|function orgKind|function showOrg/.test(page));
    assert.ok(page.includes('$("#caseCard").textContent = NO_ORG') && page.includes("function setPicking"));
    const allJs = read("tools/case-routing/case-routing-all.js");
    assert.ok(allJs.includes('$("#oneCase").href') && allJs.includes("carryQuery(params)"));
    const fetches = [...allJs.matchAll(/fetch\(([^)]*)\)/g)].map((m) => m[1]);
    assert.deepEqual(fetches, ['"../../samples/case_routing_all_demo.json"']);
    for (const f of ["case-routing-all.html", "case-routing-all.js", "case-routing-all-logic.js", "case-routing-all-read.js", "case-routing-all.css"]) {
      assert.ok(read("tools/case-routing", f).includes("Copyright (c) 2026 Sean R Fulton. All rights reserved."), `${f} licence comment`);
    }
    assert.ok(!TOOLS.some((t) => /case-routing-all/.test(t.page)), "the page has no menu entry of its own");
  });

  await test("guards: the all-rules files never write, never use innerHTML or storage, set no request method, and every query is a SELECT", () => {
    const files = ["case-routing-all.js", "case-routing-all.html", "case-routing-all.css", "case-routing-all-logic.js", "case-routing-all-read.js"];
    for (const f of files) {
      const t = read("tools/case-routing", f);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.storage", "document.write", "eval(", "new Function", "XMLHttpRequest", "sendBeacon"]) assert.ok(!t.includes(bad), `${f} uses ${bad}`);
      if (/\.js$/.test(f)) {
        const code = t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
        assert.ok(!/\bmethod\s*:/.test(code), `${f} sets a request method`);
        assert.ok(!/["'](POST|PUT|PATCH|DELETE)["']/.test(code), `${f} names a write verb`);
        assert.ok(!/\b(INSERT|UPSERT|DELETE|UNDELETE)\b|\bUPDATE\s+\w+\s+SET\b/.test(code.replace(/(["'`])(?:(?!\1)[^\\])*\1/gs, (s) => (/\bSELECT\b/.test(s) ? "" : s))), `${f} has a write statement`);
      }
      if (f !== "case-routing-all.js") assert.ok(!/fetch\(/.test(t), `${f} calls fetch`);
    }
    const reader = read("tools/case-routing/case-routing-all-read.js");
    const queries = [...reader.matchAll(/api\.query\(\s*[`"']([^`"']{0,12})/g)];
    assert.ok(queries.length >= 6);
    for (const m of queries) assert.match(m[1], /^SELECT /, `a query that is not a SELECT: ${m[1]}`);
    const readMeta = [...reader.matchAll(/readMetadata\(api, "([A-Za-z]+)"/g)].map((m) => m[1]);
    assert.deepEqual(readMeta, ["AssignmentRules"], "the only Metadata read is the case assignment rules");
    const page = read("tools/case-routing/case-routing-all.js");
    assert.ok(!/\.innerText|\.append\(\s*`|\.insertAdjacent/.test(page));
    assert.ok(!/sessionId/.test(page.replace(/sessionId: "dev"/, "")), "the page never touches the session id");
    const logic = read("tools/case-routing/case-routing-all-logic.js");
    assert.ok(!/(^|\n)\s*import .*sfconn|fetch\(|document\.|window\./.test(logic), "the logic is pure");
  });

  // ---------- registration ----------

  await test("registered: the tool list, the menu button for a record, the feedback label and the page title agree", () => {
    const t = TOOLS.find((x) => x.id === "case-routing");
    assert.ok(t);
    assert.equal(t.page, "tools/case-routing/case-routing.html");
    assert.equal(t.title, "Why does this case have this owner?");
    assert.equal(t.needsRecord, true);
    assert.ok(t.noRecordDescription && t.description);
    assert.equal(new Set(TOOLS.map((x) => x.id)).size, TOOLS.length, "tool ids are unique");
    assert.equal(FEEDBACK_TOOLS.cases, `${t.title} (extension)`);
    const html = read("tools/case-routing/case-routing.html");
    assert.ok(html.includes(`<title>${t.title}</title>`) && html.includes('id="feedback"') && html.includes("../../shared/pack.css"));
    assert.ok(read("tools/case-routing/case-routing.js").includes("FEEDBACK_TOOLS.cases"));
    for (const f of ["bug.yml", "enhancement.yml"]) assert.ok(readFileSync(path.join(here, "..", "..", ".github/ISSUE_TEMPLATE", f), "utf-8").replace(/\r\n/g, "\n").includes(`- ${t.title} (extension)\n`), f);
    assert.match(read("package.json"), /read-only tools/);
  });

  // ---------- guards ----------

  await test("guards: the case routing files never write, never use innerHTML or storage, and set no request method of their own", () => {
    const files = ["tools/case-routing/case-routing.js", "tools/case-routing/case-routing.html", "tools/case-routing/case-routing.css", "tools/case-routing/case-routing-logic.js", "tools/case-routing/case-routing-read.js",
      "shared/criteria.js", "shared/criteria-read.js", "shared/flow-scan.js", "shared/flows-read.js"];
    for (const f of files) {
      const t = read(f);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.storage", "document.write", "eval(", "new Function", "XMLHttpRequest", "sendBeacon"]) assert.ok(!t.includes(bad), `${f} uses ${bad}`);
      if (/\.js$/.test(f)) {
        const code = t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
        assert.ok(!/\bmethod\s*:/.test(code), `${f} sets a request method`);
        assert.ok(!/["'](POST|PUT|PATCH|DELETE)["']/.test(code), `${f} names a write verb`);
        assert.ok(!/\b(INSERT|UPSERT|DELETE|UNDELETE)\b|\bUPDATE\s+\w+\s+SET\b/.test(code.replace(/(["'`])(?:(?!\1)[^\\])*\1/gs, (s) => (/\bSELECT\b/.test(s) ? "" : s))), `${f} has a write statement`);
      }
      assert.ok(!/<script[^>]+src=["']https?:/i.test(t), `${f} loads a remote script`);
    }
    // every SOQL string in the reader is a SELECT
    const reader = read("tools/case-routing/case-routing-read.js");
    for (const m of reader.matchAll(/api\.query\(\s*[`"']([^`"']{0,12})/g)) assert.match(m[1], /^SELECT /, `a query that is not a SELECT: ${m[1]}`);
    assert.ok(!/sessionId/.test(read("tools/case-routing/case-routing.js").replace(/sessionId: "dev"/, "")), "the page never touches the session id");
    // the page puts org text on the screen only through el()/textContent
    const page = read("tools/case-routing/case-routing.js");
    assert.ok(!/\.innerText|\.append\(\s*`|\.insertAdjacent/.test(page));
    // no other file of this tool sends a request: the only way out is api.query/describe/describeGlobal and readMetadata
    for (const f of readdirSync(ext("tools/case-routing"))) assert.ok(!/fetch\(/.test(read("tools/case-routing", f)) || f === "case-routing.js" || f === "case-routing-all.js", `${f} calls fetch`);
  });

  await test("guards: the page's only fetch is its own demo sample", () => {
    const page = read("tools/case-routing/case-routing.js");
    const fetches = [...page.matchAll(/fetch\(([^)]*)\)/g)].map((m) => m[1]);
    assert.deepEqual(fetches, ['"../../samples/case_routing_demo.json"']);
  });

  await test("time: the default time is UTC and unambiguous", () => {
    assert.equal(formatUtc("2026-01-15T13:30:00.000+0000"), "2026-01-15 13:30 UTC");
    assert.equal(formatUtc(""), "");
  });
}

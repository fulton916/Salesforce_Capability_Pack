// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the "Where is it used?" reader for standard fields in assignment, escalation and criteria-based sharing
// rules (issue #286). Real-shaped SOAP answers go through the real parse (readMetadata with a fake api whose fetch answers).
// Called from run_tests.mjs with its shared `test` function. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { routingRulesReader, readRoutingRules, parseSharingCriteriaRules } from "../tools/flow-usage/flow-usage-routing-read.js";
import { READERS, runReaders } from "../tools/flow-usage/flow-usage-readers.js";
import { parseMetadataAnswer } from "../shared/metadata-read.js";
import { coverageModel } from "../tools/flow-usage/flow-usage-coverage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const sample = () => JSON.parse(text("samples", "flow_usage.json"));

const IND = { kind: "field", object: "Account", field: "Industry", objectLabel: "Account", fieldLabel: "Industry" };
const PRIO = { kind: "field", object: "Case", field: "Priority", objectLabel: "Case", fieldLabel: "Priority" };
const D = {
  Case: { label: "Case", fields: [{ name: "AccountId", relationshipName: "Account", referenceTo: ["Account"] }] },
  Lead: { label: "Lead", fields: [] },
  Account: { label: "Account", fields: [{ name: "ParentId", relationshipName: "Parent", referenceTo: ["Account"] }] },
};
const describe = async (o) => D[o] || null;

// ---------- real-shaped answers ----------
const wrap = (...records) => `<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body><readMetadataResponse><result>${records.join("")}</result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;
const ci = (f, v = "x", op = "equals") => `<criteriaItems><field>${f}</field><operation>${op}</operation><value>${v}</value></criteriaItems>`;
const entry = (inner) => `<ruleEntry><assignedTo>nobody@example.com</assignedTo><assignedToType>User</assignedToType>${inner}</ruleEntry>`;
const ASSIGN = wrap(
  `<records xsi:type="AssignmentRules"><fullName>Case</fullName>` +
    `<assignmentRule><fullName>Route_Case</fullName><active>true</active>${entry(ci("Case.Origin"))}${entry(ci("Account.Industry", "Banking") + ci("Case.Priority", "High"))}${entry(ci("Account.Industry", "Energy"))}</assignmentRule>` +
    `<assignmentRule><fullName>Old_Route</fullName><active>false</active>${entry(ci("Account.Industry", "Energy"))}</assignmentRule>` +
    `<assignmentRule><fullName>Formula_Route</fullName><active>true</active>${entry(ci("Case.Origin") + "<formula>ISPICKVAL(Account.Industry, &quot;Banking&quot;)</formula>")}</assignmentRule>` +
    `<assignmentRule><fullName>Quiet</fullName><active>true</active>${entry(ci("Case.Origin"))}</assignmentRule></records>`,
  `<records xsi:type="AssignmentRules"><fullName>Lead</fullName><assignmentRule><fullName>Lead_Route</fullName><active>true</active>${entry(ci("Lead.Industry"))}</assignmentRule></records>`,
);
const ESC = wrap(`<records xsi:type="EscalationRules"><fullName>Case</fullName><escalationRule><fullName>Esc</fullName><active>false</active><ruleEntry>${ci("Case.Priority", "High")}<escalationAction><minutesToEscalation>60</minutesToEscalation></escalationAction></ruleEntry></escalationRule></records>`);
const sc = (name, label, items) => `<sharingCriteriaRules><fullName>${name}</fullName><accessLevel>Read</accessLevel><label>${label}</label><sharedTo><group>G</group></sharedTo>${items}</sharingCriteriaRules>`;
const SHARE = wrap(`<records xsi:type="SharingRules"><fullName>Account</fullName>` +
  sc("Share_Banking", "Share Banking", ci("Industry", "Banking") + ci("Type", "Customer")) + sc("Share_Type", "Share Type", ci("Type", "Customer")) +
  `<sharingOwnerRules><fullName>Owner_Rule</fullName><accessLevel>Read</accessLevel><label>Owner Rule</label><sharedFrom><role>R</role></sharedFrom><sharedTo><group>G</group></sharedTo></sharingOwnerRules>` +
  `<sharingGuestRules><fullName>Guest_Rule</fullName><accessLevel>Read</accessLevel><label>Guest Rule</label><sharedTo><guestUser>Site</guestUser></sharedTo>${ci("Industry", "Retail")}</sharingGuestRules></records>`);
const FAULT = (code, msg) => `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><soapenv:Fault><faultcode>soapenv:${code}</faultcode><faultstring>${code}: ${msg}</faultstring></soapenv:Fault></soapenv:Body></soapenv:Envelope>`;

/** A fake api: `answers` = {AssignmentRules, EscalationRules, SharingRules} (XML text or a function). Logs every request. */
const fakeApi = (answers, log = []) => ({
  base: "https://x", apiVersion: "60.0", sessionId: "s", metaBase: "http://127.0.0.1:1/sfmeta",
  fetch: async (url, opts = {}) => {
    log.push({ url, method: opts.method || "GET" });
    const u = new URL(url);
    const a = answers[u.searchParams.get("type")];
    const body = typeof a === "function" ? a(u.searchParams.get("names")) : a;
    return { status: 200, text: async () => body };
  },
});
const ok = { AssignmentRules: ASSIGN, EscalationRules: ESC, SharingRules: SHARE };
const go = (api, target, ctx = {}) => readRoutingRules(api, target, { describe, ...ctx });
const names = (r) => r.found.map((f) => `${f.kind}: ${f.name} / ${f.objectLabel} / ${f.how} / ${f.why}`);

export async function run(test) {
  await test("assignment rules: a criteria match is uses, one item per rule, entries named, related-object criteria found", async () => {
    const log = [];
    const r = await go(fakeApi(ok, log), IND);
    assert.equal(r.state, "checked");
    const mine = names(r).filter((n) => n.startsWith("Assignment rule"));
    assert.deepEqual(mine, [
      "Assignment rule: Route_Case / Case / uses / assignment rule; entries 2 and 3 criteria",
      "Assignment rule: Old_Route / Case / uses / assignment rule (inactive); entry 1 criteria",
      "Assignment rule: Formula_Route / Case / mentions / assignment rule; entry 1 formula: Account.Industry through Account",
    ].map((x) => x.replace("entries 2 and 3 criteria", "entries 2 and 3 criteria")));
    assert.ok(!r.found.some((f) => f.name === "Quiet" || f.name === "Lead_Route"), "rules that do not use it are not found");
    assert.deepEqual(log.map((l) => l.method), ["GET", "GET", "GET"], "only GET requests");
  });

  await test("a formula match is mentions and the page gets a note about text matches; criteria beat the formula in how", async () => {
    const r = await go(fakeApi(ok), IND);
    const f = r.found.find((x) => x.name === "Formula_Route");
    assert.equal(f.how, "mentions");
    assert.ok(r.notes.some((n) => /text matches/.test(n)));
  });

  await test("escalation rule: Case.Priority found, inactive says so; Lead and Case assignment read in ONE call, then escalation, then sharing on the target object (Case here)", async () => {
    const log = [];
    const r = await go(fakeApi(ok, log), PRIO);
    assert.deepEqual(names(r), [
      "Assignment rule: Route_Case / Case / uses / assignment rule; entry 2 criteria",
      "Escalation rule: Esc / Case / uses / assignment rule".replace("assignment rule", "escalation rule (inactive); entry 1 criteria"),
    ]);
    assert.equal(log.length, 3);
    assert.ok(log[0].url.includes("type=AssignmentRules") && decodeURIComponent(log[0].url).includes("names=Case,Lead"));
    assert.ok(log[1].url.includes("type=EscalationRules") && decodeURIComponent(log[1].url).endsWith("names=Case"));
    assert.ok(log[2].url.includes("type=SharingRules") && decodeURIComponent(log[2].url).endsWith("names=Case"));
  });

  await test("sharing rules: criteria and guest rules on the target object are uses with the label; owner-based rules are ignored; nothing else is claimed", async () => {
    const r = await go(fakeApi(ok), IND);
    assert.deepEqual(names(r).filter((n) => n.startsWith("Sharing rule")), [
      "Sharing rule: Share Banking / Account / uses / sharing rule; the criteria",
      "Sharing rule: Guest Rule / Account / uses / sharing rule; the criteria",
    ]);
    assert.ok(!JSON.stringify(r.found).includes("Owner Rule"));
    const parsed = parseSharingCriteriaRules(parseMetadataAnswer(SHARE, 200));
    assert.deepEqual(parsed.map((x) => x.name), ["Share_Banking", "Share_Type", "Guest_Rule"], "owner rule left out");
    assert.deepEqual(parsed[0].criteria[0], { field: "Industry", op: "equals", value: "Banking" });
    assert.equal(parsed[0].object, "Account");
  });

  await test("sharing criteria on another object's field of the same name is not claimed (the reader asks only the target's object)", async () => {
    const log = [];
    const r = await go(fakeApi({ ...ok, SharingRules: wrap(`<records xsi:type="SharingRules"><fullName>Lead</fullName>${sc("S", "S", ci("Industry"))}</records>`) }, log), IND);
    assert.ok(!r.found.some((f) => f.kind === "Sharing rule"));
  });

  await test("a rule list with no rules is checked, none found: 3 of 3", async () => {
    const empty = wrap(`<records xsi:nil="true"/>`);
    const r = await go(fakeApi({ AssignmentRules: empty, EscalationRules: empty, SharingRules: empty }), IND);
    assert.equal(r.state, "checked");
    assert.deepEqual([r.found.length, r.read, r.of, r.unread.length], [0, undefined, undefined, 0]);
  });

  await test("all three lists read: the result has no read/of (so the line is not '3 of 3' or 'all 3')", async () => {
    const empty = wrap(`<records xsi:nil="true"/>`);
    const r = await go(fakeApi({ AssignmentRules: empty, EscalationRules: empty, SharingRules: empty }), IND);
    assert.ok(!("read" in r) && !("of" in r));
    assert.equal(r.state, "checked");
  });

  await test("one of three reads failing: checked, 2 of 3, the failed list unread with its reason, the others still found", async () => {
    const noperm = FAULT("INSUFFICIENT_ACCESS", "no access");
    const r = await go(fakeApi({ ...ok, SharingRules: noperm }), IND);
    assert.equal(r.state, "checked");
    assert.deepEqual([r.read, r.of], [2, 3]);
    assert.deepEqual(r.unread, [{ name: "Sharing rules on Account", reason: "noPermission" }]);
    assert.ok(r.found.some((f) => f.name === "Route_Case"));
    const r2 = await go(fakeApi({ ...ok, EscalationRules: FAULT("UNKNOWN_EXCEPTION", "boom") }), IND);
    assert.deepEqual(r2.unread, [{ name: "Escalation rules (Case)", reason: "failed" }]);
    const r3 = await go(fakeApi({ ...ok, AssignmentRules: "<html>not xml" }), IND);
    assert.deepEqual([r3.read, r3.of, r3.unread[0].name, r3.unread[0].reason], [2, 3, "Assignment rules (Case and Lead)", "failed"]);
    // the coverage line must say "X of Y" and never "none found"
    const m = coverageModel({ target: IND, flows: { failed: true }, dep: { status: "standard" }, readers: await runReaders(fakeApi({ ...ok, SharingRules: noperm }), IND, { describe }, [routingRulesReader]) });
    const line = m.lines.find((l) => l.id === "routingRules");
    assert.equal(line.state, "partial");
  });

  await test("all three failing: notChecked with the reason (noPermission only when every one was)", async () => {
    const np = FAULT("INSUFFICIENT_ACCESS", "no");
    const r = await go(fakeApi({ AssignmentRules: np, EscalationRules: np, SharingRules: np }), IND);
    assert.equal(r.state, "notChecked");
    assert.equal(r.reason, "noPermission");
    const r2 = await go(fakeApi({ AssignmentRules: np, EscalationRules: FAULT("UNKNOWN_EXCEPTION", "x"), SharingRules: np }), IND);
    assert.equal(r2.reason, "failed");
    assert.match(r2.raw, /x/);
  });

  await test("a fetch that throws is a failed list, not a crash", async () => {
    const api = fakeApi(ok);
    api.fetch = async () => { throw new Error("offline"); };
    const r = await go(api, IND);
    assert.equal(r.state, "notChecked");
    assert.equal(r.reason, "failed");
  });

  await test("stopped: the rest is not read and is listed as unread 'stopped'; stopped before the first read is notChecked", async () => {
    const log = [];
    let n = 0;
    const r = await go(fakeApi(ok, log), IND, { stopped: () => n++ >= 1 });
    assert.equal(r.state, "checked");
    assert.deepEqual([r.read, r.of, log.length], [1, 3, 1]);
    assert.deepEqual(r.unread.map((u) => [u.name, u.reason]), [["Escalation rules (Case)", "stopped"], ["Sharing rules on Account", "stopped"]]);
    const r0 = await go(fakeApi(ok, log), IND, { stopped: () => true });
    assert.deepEqual([r0.state, r0.reason], ["notChecked", "stopped"]);
  });

  await test("a custom field: criteria on __c and namespaced fields are found; a custom metadata type and a platform event have no sharing rules to ask for", async () => {
    const rules = wrap(`<records xsi:type="AssignmentRules"><fullName>Case</fullName><assignmentRule><fullName>By_Rank</fullName><active>true</active>${entry(ci("Case.ns__Rank__c"))}</assignmentRule></records>`);
    const r = await go(fakeApi({ ...ok, AssignmentRules: rules }), { kind: "field", object: "Case", field: "ns__Rank__c" });
    assert.deepEqual(r.found.map((f) => [f.name, f.how]), [["By_Rank", "uses"]]);
    for (const object of ["Setting__mdt", "Order_Event__e"]) {
      const log = [];
      const m = await go(fakeApi(ok, log), { kind: "field", object, field: "Status__c" });
      assert.deepEqual([m.state, log.length], ["checked", 2], "assignment and escalation rules only");
      assert.equal(m.unread.length, 0);
      assert.ok(m.notes.some((n) => n.includes(`${object} has no sharing rules.`)), object);
    }
  });

  await test("applies to every field, standard or custom, and nothing else", () => {
    assert.equal(routingRulesReader.place, "routingRules");
    assert.equal(routingRulesReader.applies(IND), true);
    assert.equal(routingRulesReader.applies({ kind: "field", object: "Account", field: "Status__c" }), true);
    assert.equal(routingRulesReader.applies({ kind: "text", text: "Industry" }), false);
    assert.equal(routingRulesReader.applies({ kind: "object", object: "Account" }), false);
    assert.equal(routingRulesReader.applies(null), false);
  });

  await test("registered before reports and list views, which stay last", () => {
    const places = READERS.map((r) => r.place);
    assert.ok(places.includes("routingRules"));
    assert.deepEqual(places.slice(-3), ["routingRules", "reports", "listViews"]);
  });

  await test("an org name with markup is carried as plain text in the result (the page shows it with textContent)", async () => {
    const evil = wrap(`<records xsi:type="AssignmentRules"><fullName>Case</fullName><assignmentRule><fullName>Rule_&lt;b&gt;</fullName><active>true</active>${entry(ci("Account.Industry"))}</assignmentRule></records>`);
    const r = await go(fakeApi({ ...ok, AssignmentRules: evil }), IND);
    assert.equal(r.found[0].name, "Rule_<b>");
  });

  await test("demo: the same matching over readers.routingRules in samples/flow_usage.json", async () => {
    const demo = sample().readers;
    const ind = await go(null, IND, { demo });
    assert.equal(ind.state, "checked");
    assert.deepEqual(names(ind), [
      "Assignment rule: Route_By_Industry / Case / uses / assignment rule; entry 2 criteria",
      "Assignment rule: Old_Industry_Routing / Case / uses / assignment rule (inactive); entry 1 criteria",
      "Assignment rule: Formula_Routing / Case / mentions / assignment rule; entry 1 formula: Account.Industry through Account",
      "Escalation rule: Standard_Escalation / Case / uses / escalation rule; entry 1 criteria",
      "Sharing rule: Share Banking Accounts / Account / uses / sharing rule; the criteria",
    ]);
    assert.deepEqual([ind.read, ind.of, ind.unread.length], [undefined, undefined, 0]);
    const lead = await go(null, { kind: "field", object: "Lead", field: "Industry" }, { demo });
    assert.deepEqual(names(lead), ["Assignment rule: Lead_Routing / Lead / uses / assignment rule; entry 1 criteria"]);
    const email = await go(null, { kind: "field", object: "Contact", field: "Email" }, { demo });
    assert.deepEqual(names(email), ["Sharing rule: Share Contacts By Email / Contact / uses / sharing rule; the criteria"], "only the Contact sharing rule, none of the Account ones");
    const out = await runReaders(null, IND, { describe: async () => null, demo }, [routingRulesReader]);
    assert.equal(out[0].result.found.length, 5);
    const none = await go(null, IND, { demo: {} });
    assert.equal(none.state, "notChecked");
  });

  await test("routing reader file: licence first, read-only, no fetch, no HTML insertion, no write verbs, only readMetadata", () => {
    const f = "tools/flow-usage/flow-usage-routing-read.js";
    const t = text(...f.split("/"));
    assert.ok(t.startsWith("// Copyright (c) 2026 Sean R Fulton."), "licence comment first");
    for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.", "document.", "window.", "fetch(", "XMLHttpRequest", "eval(", "method:", "api.query", "api.fetch"]) assert.ok(!t.includes(bad), `${f} contains ${bad}`);
    const code = t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, '""');
    assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT|POST|PATCH|PUT)\b/.test(code), `${f}: a write verb`);
    assert.ok(!/textContent|createElement/.test(code), "no page code here");
    assert.ok(/readMetadata\(api, "AssignmentRules"/.test(t) && /readMetadata\(api, "EscalationRules"/.test(t) && /readMetadata\(api, "SharingRules"/.test(t));
    assert.ok(!/from "\.\.\/(?!\.\.\/shared\/)(?!flow-usage)/.test(t) && !/tools\/record-access|case-routing/.test(code), "no import from another tool");
  });

  await test("the dev page session carries metaBase so the dev server can answer readMetadata", () => {
    assert.ok(text("tools", "flow-usage", "flow-usage.js").includes("metaBase: `${location.origin}/sfmeta`"));
  });
}

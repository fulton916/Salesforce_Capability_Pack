// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Check a flow for common problems". Called from run_tests.mjs with its shared `test` function.
// Every flow, name and Id here is made up.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import { idForms } from "../shared/flow-scan.js";
import {
  CHECKS, RULES, NOT_CHECKED, OLD_BY, API_RULE_TEXT, connectorsOf, buildGraph, loopBodies, checkLoops, checkFaultPaths, looksLikeRecordId, idsInText, checkTypedIds,
  checkApiVersion, checkDescription, checkFlow, judge, orderResults, summarize, summaryLine, csvRows, csvText, csvFileName, filterProblems, CSV_HEADER,
} from "../tools/flow-check/flow-check-logic.js";
import { actionState } from "../tools/flow-check/flow-check-logic.js";
import { readNewestVersion, readFlowList, jobsFor, readFlowContents } from "../tools/flow-check/flow-check-read.js";
import { createDemoFetch } from "../tools/flow-check/flow-check-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");
const sample = JSON.parse(read(ext("samples", "flow_check_demo.json")));

// ---------- helpers ----------

const ref = (t) => ({ targetReference: t });
const el = (name, o = {}) => ({ name, label: `Label of ${name}`, ...o });
/** An Id with the right 18-character ending for a 15-character start. */
const id18 = (t15) => idForms(t15)[1];
const flowOf = (o = {}) => ({ apiVersion: 66, description: "A description.", processType: "AutoLaunchedFlow", start: { connector: ref("A") }, ...o });
const loopsOf = (meta) => checkLoops(meta).map((f) => `${f.stepName}@${f.details}`);
const inLoop = (meta) => checkLoops(meta).map((f) => f.stepName).sort();

/** A fake SfApi on top of the demo org. It logs every request and refuses anything but a plain GET. */
function demoApi(over = {}) {
  const log = [];
  const inner = createDemoFetch(sample);
  const fetchImpl = async (url, init) => {
    assert.ok(!init || (!init.method && !init.body), "only GET");
    log.push(decodeURIComponent(String(url)));
    if (over.fetch) { const r = await over.fetch(String(url)); if (r) return r; }
    return inner(url);
  };
  const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", fetchImpl });
  api.log = log;
  return api;
}
const reply = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });

async function demoRun(api, scope = { kind: "all" }, opts = {}) {
  const { newest } = await readNewestVersion(api);
  const defs = await readFlowList(api);
  const jobs = jobsFor(defs, scope.kind === "one" ? { kind: "one", def: defs.find((d) => d.apiName === scope.apiName) } : scope);
  const { entries, cancelled } = await readFlowContents(api, jobs, opts);
  return { results: entries.map((e) => judge(e, { newest })), asked: jobs.length, cancelled, newest, defs };
}
const byApi = (run, name) => run.results.find((r) => r.def.apiName === name);

export async function run(test) {
  // ---------- registration ----------

  await test("flow check: registered as a developer tool after the first three, with its files, feedback entry and issue forms", () => {
    const t = TOOLS.find((x) => x.id === "flow-check");
    assert.ok(t, "in TOOLS");
    assert.equal(t.title, "Check a flow for common problems");
    assert.equal(t.page, "tools/flow-check/flow-check.html");
    assert.equal(t.group, "developer");
    assert.equal(FEEDBACK_TOOLS.flowcheck, `${t.title} (extension)`);
    const dev = TOOLS.filter((x) => x.group === "developer").map((x) => x.id);
    assert.ok(dev.indexOf("flow-check") > dev.indexOf("recent-changes"), "after the developer tools that came before it"); // a tool added later goes after it
    for (const f of ["flow-check.html", "flow-check.js", "flow-check.css", "flow-check-read.js", "flow-check-logic.js", "flow-check-demo.js"]) assert.ok(readdirSync(ext("tools", "flow-check")).includes(f), f);
    assert.ok(read(ext("tools", "flow-check", "flow-check.js")).includes("FEEDBACK_TOOLS.flowcheck"));
    for (const f of ["bug.yml", "enhancement.yml"]) assert.ok(read(path.join(here, "..", "..", ".github", "ISSUE_TEMPLATE", f)).includes(`- ${FEEDBACK_TOOLS.flowcheck}`), f);
  });

  await test("flow check: every source file starts with the licence comment, and the manifest got no new permission or host", () => {
    for (const f of readdirSync(ext("tools", "flow-check"))) {
      const head = read(ext("tools", "flow-check", f)).split("\n").slice(0, 3).join("\n");
      assert.ok(head.includes("Copyright (c) 2026 Sean R Fulton. All rights reserved."), f);
    }
    assert.ok(read(ext("tests", "flow_check_tests.mjs")).includes("Copyright (c) 2026"));
    const m = JSON.parse(read(ext("manifest.json")));
    assert.deepEqual([...m.permissions].sort(), ["cookies", "storage", "tabs"]);
  });

  await test("flow check: five checks, each with a name; the rules text names every check and states the API version rule", () => {
    assert.deepEqual(CHECKS.map((c) => c.id), ["loop", "fault", "id", "api", "desc"]);
    assert.equal(RULES.length, 5);
    assert.ok(NOT_CHECKED.length >= 4);
    assert.ok(API_RULE_TEXT.includes("9 or more versions") && API_RULE_TEXT.includes("50.0"));
    assert.ok(RULES.some((r) => r.includes(API_RULE_TEXT)));
    assert.equal(OLD_BY, 9);
  });

  // ---------- the connector graph ----------

  await test("flow check: connectorsOf finds connectors anywhere in an element, with no fixed list", () => {
    const node = {
      name: "X", connector: ref("A"), faultConnector: ref("B"), defaultConnector: ref("C"), nextValueConnector: ref("D"), noMoreValuesConnector: ref("E"),
      rules: [{ name: "r1", connector: ref("F") }, { name: "r2", connector: null }],
      scheduledPaths: [{ name: "s", connector: ref("G") }],
      waitEvents: [{ name: "w", connector: ref("H") }],
      myNewConnector: ref("I"), nested: { deeper: [{ customConnector: ref("J") }] },
      processMetadataValues: [{ name: "n", value: { connector: ref("NOT") } }],
      filters: [{ field: "Id", value: { elementReference: "NotAConnector" } }],
    };
    const to = connectorsOf(node).map((e) => e.to).sort();
    assert.deepEqual(to, ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"]);
    assert.deepEqual(connectorsOf({ name: "Y", connector: null, faultConnector: {} }), []);
  });

  // ---------- check 1: loops ----------

  await test("flow check: a record step inside a loop is found and the loop is named; steps before and after the loop are not", () => {
    const meta = flowOf({
      start: { connector: ref("Get_Before") },
      recordLookups: [el("Get_Before", { connector: ref("Each") })],
      loops: [el("Each", { label: "Each Contact", nextValueConnector: ref("Update_In"), noMoreValuesConnector: ref("Create_After") })],
      recordUpdates: [el("Update_In", { connector: ref("Each") })],
      recordCreates: [el("Create_After")],
    });
    const f = checkLoops(meta);
    assert.equal(f.length, 1);
    assert.equal(f[0].stepName, "Update_In");
    assert.equal(f[0].stepType, "Update Records");
    assert.ok(f[0].details.includes("inside the loop 'Each Contact'") || f[0].details.includes("Inside the loop 'Each Contact'"), f[0].details);
    assert.ok(f[0].why && f[0].todo);
  });

  await test("flow check: all four kinds of record step are found in a loop, with their own words", () => {
    const meta = flowOf({
      loops: [el("L", { nextValueConnector: ref("G"), noMoreValuesConnector: null })],
      recordLookups: [el("G", { connector: ref("C") })], recordCreates: [el("C", { connector: ref("U") })],
      recordUpdates: [el("U", { connector: ref("D") })], recordDeletes: [el("D", { connector: ref("L") })],
    });
    const f = checkLoops(meta);
    assert.deepEqual(f.map((x) => x.stepType).sort(), ["Create Records", "Delete Records", "Get Records", "Update Records"]);
    assert.ok(f.find((x) => x.stepName === "G").why.includes("queries"));
    assert.ok(f.find((x) => x.stepName === "U").why.includes("saves"));
  });

  await test("flow check: nested loops name the innermost loop and the outer one; a step in the outer loop only names the outer", () => {
    const meta = flowOf({
      loops: [
        el("Outer", { label: "Each Account", nextValueConnector: ref("Get_In_Outer"), noMoreValuesConnector: ref("Done") }),
        el("Inner", { label: "Each Contact", nextValueConnector: ref("Update_In_Inner"), noMoreValuesConnector: ref("Outer") }),
      ],
      recordLookups: [el("Get_In_Outer", { connector: ref("Inner") })],
      recordUpdates: [el("Update_In_Inner", { connector: ref("Inner") }), el("Done")],
    });
    const f = checkLoops(meta);
    const inner = f.find((x) => x.stepName === "Update_In_Inner");
    const outer = f.find((x) => x.stepName === "Get_In_Outer");
    assert.ok(/'Each Contact'/.test(inner.details) && /'Each Account'/.test(inner.details), inner.details);
    assert.ok(inner.details.indexOf("Each Contact") < inner.details.indexOf("Each Account"), "innermost first");
    assert.ok(/'Each Account'/.test(outer.details) && !/Each Contact/.test(outer.details), outer.details);
    assert.equal(f.find((x) => x.stepName === "Done"), undefined, "after the outer loop");
    assert.equal(f.length, 2);
  });

  await test("flow check: a step reached through a decision (outcome and default path) inside a loop is found", () => {
    const meta = flowOf({
      loops: [el("L", { nextValueConnector: ref("Dec"), noMoreValuesConnector: ref("After") })],
      decisions: [el("Dec", { rules: [{ name: "r", connector: ref("Get_Yes") }], defaultConnector: ref("Update_No") })],
      recordLookups: [el("Get_Yes", { connector: ref("L") }), el("After")],
      recordUpdates: [el("Update_No", { connector: ref("L") })],
    });
    assert.deepEqual(inLoop(meta), ["Get_Yes", "Update_No"]);
  });

  await test("flow check: a step on an error path (fault connector) of a step inside the loop runs once per item too", () => {
    const meta = flowOf({
      loops: [el("L", { nextValueConnector: ref("Make"), noMoreValuesConnector: null })],
      recordCreates: [el("Make", { connector: ref("L"), faultConnector: ref("Log_Error") }), el("Log_Error", { connector: ref("L") })],
    });
    assert.deepEqual(inLoop(meta), ["Log_Error", "Make"]);
  });

  await test("flow check: cycles through go-to connectors end, and a cycle inside a loop body does not hide or repeat a finding", () => {
    const meta = flowOf({
      loops: [el("L", { nextValueConnector: ref("Try"), noMoreValuesConnector: ref("After") })],
      recordUpdates: [el("Try", { connector: ref("Check"), faultConnector: ref("Check") }), el("After")],
      decisions: [el("Check", { rules: [{ name: "again", connector: { isGoTo: true, targetReference: "Try" } }], defaultConnector: ref("L") })],
    });
    assert.deepEqual(inLoop(meta), ["Try"]);
    // a cycle with no loop at all
    const plain = flowOf({ recordUpdates: [el("U", { connector: ref("D") })], decisions: [el("D", { defaultConnector: ref("U") })] });
    assert.deepEqual(checkLoops(plain), []);
    // a loop whose body jumps back to the start of itself and to a step that points at the loop: still terminates
    const self = flowOf({ loops: [el("L", { nextValueConnector: ref("L"), noMoreValuesConnector: ref("L") })] });
    assert.deepEqual(checkLoops(self), []);
  });

  await test("flow check: a step that comes after the loop ends is NOT in the loop, even when it is also the loop's own exit chain", () => {
    const meta = flowOf({
      loops: [el("L", { nextValueConnector: ref("Body"), noMoreValuesConnector: ref("A1") })],
      assignments: [el("Body", { connector: ref("L") })],
      recordUpdates: [el("A1", { connector: ref("A2") }), el("A2")],
    });
    assert.deepEqual(checkLoops(meta), []);
    assert.deepEqual([...loopBodies(buildGraph(meta)).get("L")], ["Body"]);
  });

  await test("flow check: a go-to out of the loop to a step that cannot get back to the loop is NOT in the loop (changed: it used to count); a loop with no body has none", () => {
    const meta = flowOf({
      loops: [el("L", { nextValueConnector: ref("Dec"), noMoreValuesConnector: ref("Shared") })],
      decisions: [el("Dec", { rules: [{ name: "jump", connector: { isGoTo: true, targetReference: "Shared" } }], defaultConnector: ref("L") })],
      recordUpdates: [el("Shared")],
    });
    assert.deepEqual(inLoop(meta), []);
    const empty = flowOf({ loops: [el("E", { noMoreValuesConnector: ref("X") })], recordUpdates: [el("X")] });
    assert.deepEqual(checkLoops(empty), []);
  });

  await test("flow check: error logging after a step in the loop that ends the flow runs once, so only the step in the loop is reported (repro 1)", () => {
    const meta = flowOf({
      loops: [el("L", { nextValueConnector: ref("A"), noMoreValuesConnector: ref("End") })],
      recordUpdates: [el("A", { connector: ref("L"), faultConnector: ref("Log") })],
      recordCreates: [el("Log", { label: "Log error" })],
      assignments: [el("End")],
    });
    assert.deepEqual(inLoop(meta), ["A"]);
  });

  await test("flow check: a decision in the loop whose rule goes to the step after the loop (also L's exit) does not put that step in the loop (repro 2)", () => {
    const meta = flowOf({
      loops: [el("L", { nextValueConnector: ref("D"), noMoreValuesConnector: ref("After") })],
      decisions: [el("D", { rules: [{ name: "r", connector: ref("After") }], defaultConnector: ref("U") })],
      recordUpdates: [el("U", { connector: ref("L") }), el("After")],
    });
    assert.deepEqual(inLoop(meta), ["U"]);
  });

  await test("flow check: a fault handler that goes back to the loop is reported, worded as running for each failing item; the normal step is not worded so", () => {
    const meta = flowOf({
      loops: [el("L", { label: "Each Case", nextValueConnector: ref("Make"), noMoreValuesConnector: null })],
      recordCreates: [el("Make", { connector: ref("L"), faultConnector: ref("Log") }), el("Log", { connector: ref("L") })],
    });
    const f = checkLoops(meta);
    assert.deepEqual(f.map((x) => x.stepName).sort(), ["Log", "Make"]);
    assert.ok(/error path inside the loop 'Each Case'.*each item that fails/i.test(f.find((x) => x.stepName === "Log").details), f.find((x) => x.stepName === "Log").details);
    assert.ok(/^Inside the loop 'Each Case'\.$/.test(f.find((x) => x.stepName === "Make").details));
    // a step reachable on the normal path too is not an error-path-only step
    const both = flowOf({
      loops: [el("L", { nextValueConnector: ref("Make"), noMoreValuesConnector: null })],
      recordCreates: [el("Make", { connector: ref("Log"), faultConnector: ref("Log") }), el("Log", { connector: ref("L") })],
    });
    assert.ok(/^Inside the loop/.test(checkLoops(both).find((x) => x.stepName === "Log").details));
  });

  await test("flow check: a decision in the loop that ends the flow on one branch: that branch's steps are not reported, the branch that returns is", () => {
    const meta = flowOf({
      loops: [el("L", { nextValueConnector: ref("D"), noMoreValuesConnector: null })],
      decisions: [el("D", { rules: [{ name: "stop", connector: ref("Stop_Create") }], defaultConnector: ref("Keep") })],
      recordCreates: [el("Stop_Create", { connector: ref("Stop_Update") })],
      recordUpdates: [el("Stop_Update"), el("Keep", { connector: ref("L") })],
    });
    assert.deepEqual(inLoop(meta), ["Keep"]);
  });

  await test("flow check: nested loops - an inner loop whose exit goes back to the outer loop is in the outer body; an inner body that ends the flow is not in either", () => {
    const meta = flowOf({
      loops: [
        el("Outer", { label: "O", nextValueConnector: ref("Inner"), noMoreValuesConnector: ref("Done") }),
        el("Inner", { label: "I", nextValueConnector: ref("In_Body"), noMoreValuesConnector: ref("Out_Body") }),
      ],
      recordUpdates: [el("In_Body", { connector: ref("Inner"), faultConnector: ref("In_Log") }), el("Out_Body", { connector: ref("Outer") }), el("Done")],
      recordCreates: [el("In_Log")],
    });
    const bodies = loopBodies(buildGraph(meta));
    assert.deepEqual([...bodies.get("Inner")].sort(), ["In_Body"]);
    assert.deepEqual([...bodies.get("Outer")].sort(), ["In_Body", "Inner", "Out_Body"]);
    assert.deepEqual(inLoop(meta), ["In_Body", "Out_Body"]);
    const f = checkLoops(meta);
    assert.ok(/'I'.*'O'/.test(f.find((x) => x.stepName === "In_Body").details));
    assert.ok(/'O'/.test(f.find((x) => x.stepName === "Out_Body").details) && !/'I'/.test(f.find((x) => x.stepName === "Out_Body").details));
  });

  await test("flow check: two loops, one after the other, do not leak into each other; a connector to a missing step is ignored", () => {
    const meta = flowOf({
      loops: [el("L1", { nextValueConnector: ref("U1"), noMoreValuesConnector: ref("L2") }), el("L2", { label: "Second", nextValueConnector: ref("U2"), noMoreValuesConnector: ref("Ghost") })],
      recordUpdates: [el("U1", { connector: ref("L1") }), el("U2", { connector: ref("L2") })],
    });
    const f = checkLoops(meta);
    assert.deepEqual(f.map((x) => x.stepName).sort(), ["U1", "U2"]);
    assert.ok(/Label of L1/.test(f.find((x) => x.stepName === "U1").details));
    assert.ok(/Second/.test(f.find((x) => x.stepName === "U2").details) && !/Label of L1/.test(f.find((x) => x.stepName === "U2").details));
  });

  // ---------- check 2: error paths ----------

  await test("flow check: steps that can have a path for errors but have none are found; steps that have one are not", () => {
    const meta = flowOf({
      recordLookups: [el("G1", { faultConnector: ref("H") }), el("G2")],
      recordCreates: [el("C1")], recordUpdates: [el("U1", { faultConnector: ref("H") })], recordDeletes: [el("D1")],
      actionCalls: [el("Act", { actionType: "apex" }), el("Mail", { actionType: "emailSimple", faultConnector: ref("H") })],
      apexPluginCalls: [el("Plug")],
    });
    const r = checkFaultPaths(meta);
    assert.equal(r.state, "ran");
    assert.deepEqual(r.findings.map((f) => f.stepName).sort(), ["Act", "C1", "D1", "G2", "Plug"]);
    assert.ok(r.findings.every((f) => f.why && f.todo && f.check === "fault"));
  });

  await test("flow check: steps that cannot have a path for errors are never reported (decision, assignment, loop, screen, subflow, wait)", () => {
    const meta = flowOf({
      decisions: [el("D")], assignments: [el("A")], loops: [el("L")], screens: [el("S")], subflows: [el("Sub", { flowName: "Other" })], waits: [el("W")],
      collectionProcessors: [el("Col")], transforms: [el("T")], customErrors: [el("E")], recordRollbacks: [el("R")],
    });
    assert.deepEqual(checkFaultPaths(meta).findings, []);
  });

  await test("flow check: before-save and before-delete flows, Process Builder and orchestrations do not get the error-path check, and say so", () => {
    const steps = { recordLookups: [el("G")] };
    for (const trigger of ["RecordBeforeSave", "RecordBeforeDelete"]) {
      const r = checkFaultPaths(flowOf({ start: { triggerType: trigger, object: "Case" }, ...steps }));
      assert.equal(r.state, "na");
      assert.deepEqual(r.findings, []);
      assert.ok(/before a record is saved/.test(r.note));
    }
    for (const processType of ["Workflow", "InvocableProcess", "CustomEvent", "Orchestrator"]) {
      const r = checkFaultPaths(flowOf({ processType, ...steps }));
      assert.equal(r.state, "na", processType);
      assert.ok(/Process Builder/.test(r.note));
    }
    // an after-save flow is checked
    assert.equal(checkFaultPaths(flowOf({ start: { triggerType: "RecordAfterSave" }, ...steps })).findings.length, 1);
    // the type can also come from the flow list when the contents do not say
    assert.equal(checkFaultPaths(flowOf({ start: {}, ...steps }), { triggerType: "RecordBeforeSave" }).state, "na");
  });

  // ---------- check 3: Ids ----------

  await test("flow check: an 18-character value is an Id only with the right ending and a digit in the first 3", () => {
    const good = id18("0015g00000AbCdE");
    assert.ok(looksLikeRecordId(good), good);
    assert.ok(looksLikeRecordId("301000000000001AAA"));
    // the same start with a wrong ending
    assert.ok(!looksLikeRecordId("0015g00000AbCdEAAA"));
    assert.ok(!looksLikeRecordId(good.slice(0, 17) + (good.at(-1) === "X" ? "Y" : "X")));
    // wrong case in the start changes the ending
    assert.ok(!looksLikeRecordId(id18("0015g00000AbCdE").replace("AbC", "abc")));
    // no digit in the first 3 characters (a name of 18 letters, even with a matching ending)
    const letters = id18("ABCDEFGHIJKLMNO");
    assert.ok(!looksLikeRecordId(letters), letters);
    assert.ok(!looksLikeRecordId("ABCDEFGHIJKLMNOPQR"));
    // the other lengths
    assert.ok(!looksLikeRecordId(`${good}X`) && !looksLikeRecordId(good.slice(0, 17)) && !looksLikeRecordId(""));
    assert.ok(!looksLikeRecordId("001-5g00000AbCdEAAV") && !looksLikeRecordId("001_5g00000AbCdEAAV"));
  });

  await test("flow check: a 15-character value is an Id only with a digit in the first 3, a 0 as 6th character and a letter", () => {
    assert.ok(looksLikeRecordId("0015g00000AbCdE"));
    assert.ok(looksLikeRecordId("00D5g00000XyZ12"));
    assert.ok(!looksLikeRecordId("202612131530000"), "a long number: no letter");
    assert.ok(!looksLikeRecordId("ABC123def456GHI"), "6th character is not 0");
    assert.ok(!looksLikeRecordId("Account00000AbCd"), "16 characters");
    assert.ok(!looksLikeRecordId("AccountContact0A"), "16");
    assert.ok(!looksLikeRecordId("Contact0Account0"), "16");
    assert.ok(!looksLikeRecordId("Abcdef0ghijklmn"), "no digit in the first 3");
    assert.ok(!looksLikeRecordId("0015g_0000AbCdE"), "an underscore");
  });

  await test("flow check: idsInText takes Ids out of formulas and texts, leaves merge fields and look-alikes alone, and lists each Id once", () => {
    const a = id18("0015g00000AbCdE");
    const b = "0035g00000AbCdE";
    const text = `IF({!$Record.Id} = "${a}", "${b}", "${a}") and {!${id18("0065g00000AbCdE")}.Name} and 202612131530000 and ABCDEFGHIJKLMNOPQR`;
    assert.deepEqual(idsInText(text), [a, b]);
    assert.deepEqual(idsInText("see https://example.com/lightning/r/Account/" + a + "/view"), [a]);
    assert.deepEqual(idsInText(null), []);
  });

  await test("flow check: typed Ids are found in typed values, filters, conditions, formulas, text templates and screen text; with the step and where", () => {
    const A = id18("0015g00000AbCdE");
    const B = "0035g00000AbCdE";
    const meta = flowOf({
      assignments: [el("Set", { assignmentItems: [{ assignToReference: "Owner", operator: "Assign", value: { stringValue: A } }] })],
      recordLookups: [el("Get", { object: "Account", filters: [{ field: "RecordTypeId", operator: "EqualTo", value: { stringValue: B } }] })],
      decisions: [el("Dec", { rules: [{ name: "r", label: "Big", conditions: [{ leftValueReference: "Get.Industry", operator: "EqualTo", rightValue: { stringValue: A } }] }] })],
      formulas: [{ name: "Fx", dataType: "String", expression: `IF(true, "${A}", "no")` }],
      textTemplates: [{ name: "Txt", text: `Record ${B} was moved` }],
      screens: [el("Scr", { fields: [{ name: "Info", fieldType: "DisplayText", fieldText: `Open ${A}` }] })],
      recordUpdates: [el("Upd", { inputAssignments: [{ field: "OwnerId", value: { stringValue: B } }] })],
    });
    const f = checkTypedIds(meta);
    assert.equal(f.length, 7);
    const at = (name) => f.filter((x) => x.stepName === name);
    assert.ok(/value assigned to Owner/.test(at("Set")[0].details), at("Set")[0].details);
    assert.ok(/filter on field RecordTypeId/.test(at("Get")[0].details));
    assert.ok(/outcome 'Big': condition on Get.Industry/.test(at("Dec")[0].details));
    assert.ok(/formula/.test(at("Fx")[0].details) && /text/.test(at("Txt")[0].details) && /screen text/.test(at("Scr")[0].details));
    assert.ok(/value for field OwnerId/.test(at("Upd")[0].details));
    assert.equal(at("Fx")[0].value, A);
    assert.equal(at("Txt")[0].value, B);
    assert.ok(/looks like/.test(at("Set")[0].details), "worded as 'looks like'");
    assert.ok(/Account/.test(at("Set")[0].details) && /Contact/.test(at("Txt")[0].details), "known key prefixes named");
    assert.ok(f.every((x) => x.why && x.todo && x.check === "id"));
  });

  await test("flow check: names, labels, API names, references, connectors and the flow's own metadata are never reported as Ids", () => {
    const A = id18("0015g00000AbCdE");
    const meta = flowOf({
      processMetadataValues: [{ name: "OriginalFlowId", value: { stringValue: A } }],
      label: A, description: `Built for ${A}`,
      start: { connector: ref("A"), processMetadataValues: [{ name: "x", value: { stringValue: A } }] },
      assignments: [el(A, { label: A, description: A, assignmentItems: [{ assignToReference: A, operator: "Assign", value: { elementReference: A } }], connector: ref(A) })],
      recordLookups: [el("Get", { object: A, queriedFields: [A], filters: [{ field: A, operator: "EqualTo", value: { elementReference: `Var_${A}` } }], processMetadataValues: [{ name: "n", value: { stringValue: A } }] })],
      variables: [{ name: "Fake_0015g00000AbCdE", dataType: "String", isCollection: false }],
      formulas: [{ name: "F", dataType: "String", expression: `{!${A}.Name} & {!$Record.0015g00000AbCdE__c}` }],
    });
    assert.deepEqual(checkTypedIds(meta), []);
  });

  await test("flow check: values that only look Id-ish are not flagged (numbers, words with digits, 17 and 19 characters, wrong ending)", () => {
    const meta = flowOf({
      assignments: [el("S", { assignmentItems: [
        { assignToReference: "v", operator: "Assign", value: { stringValue: "202612131530000" } },
        { assignToReference: "v", operator: "Assign", value: { stringValue: "ABC123def456GHI" } },
        { assignToReference: "v", operator: "Assign", value: { stringValue: "001ABCDEFGHIJKLMNO" } },
        { assignToReference: "v", operator: "Assign", value: { stringValue: "0015g00000AbCdEAA" } },
        { assignToReference: "v", operator: "Assign", value: { stringValue: "0015g00000AbCdEAAAA" } },
        { assignToReference: "v", operator: "Assign", value: { stringValue: "ACCOUNT_CONTACT_SYNC_2026" } },
        { assignToReference: "v", operator: "Assign", value: { numberValue: 202612131530000 } },
      ] })],
    });
    assert.deepEqual(checkTypedIds(meta), []);
  });

  await test("flow check: the same Id twice in the same place is one finding; in two places, two", () => {
    const A = id18("0015g00000AbCdE");
    const meta = flowOf({ formulas: [{ name: "F", expression: `"${A}" & "${A}"` }, { name: "G", expression: `"${A}"` }] });
    assert.equal(checkTypedIds(meta).length, 2);
  });

  // ---------- check 4: API version ----------

  await test("flow check: API version is flagged at 9 or more versions behind, not at 8; below 50.0 always; the finding says the rule", () => {
    assert.equal(checkApiVersion({ apiVersion: 59.0 }, 68).findings.length, 1, "9 behind");
    assert.equal(checkApiVersion({ apiVersion: 60.0 }, 68).findings.length, 0, "8 behind");
    assert.equal(checkApiVersion({ apiVersion: 68.0 }, 68.0).findings.length, 0);
    assert.equal(checkApiVersion({ apiVersion: 66 }, 68).state, "ran");
    const f = checkApiVersion({ apiVersion: 52.0 }, 68.0).findings[0];
    assert.ok(/52\.0/.test(f.details) && /68\.0/.test(f.details) && /16 versions behind/.test(f.details), f.details);
    const veryOld = checkApiVersion({ apiVersion: 49.0 }, 55.0);
    assert.equal(veryOld.findings.length, 1, "below 50.0 although only 6 behind");
    assert.ok(/below 50\.0/.test(veryOld.findings[0].details));
    assert.equal(checkApiVersion({ apiVersion: "59.0" }, "68.0").findings.length, 1, "text versions");
    assert.equal(checkApiVersion({ apiVersion: 50.0 }, 56.0).findings.length, 0);
  });

  await test("flow check: when the newest version is unknown the check says so: below 50.0 is still flagged, anything else is 'could not', never fine", () => {
    for (const newest of [null, undefined, NaN, 0, "x"]) {
      const old = checkApiVersion({ apiVersion: 45 }, newest);
      assert.equal(old.findings.length, 1);
      assert.ok(/could not ask/.test(old.findings[0].details));
      const other = checkApiVersion({ apiVersion: 66 }, newest);
      assert.equal(other.state, "could-not");
      assert.deepEqual(other.findings, []);
      assert.ok(/could not ask Salesforce/.test(other.note));
    }
    const missing = checkApiVersion({}, 68);
    assert.equal(missing.state, "could-not");
    assert.equal(missing.apiVersion, null);
    assert.equal(checkApiVersion({ apiVersion: "abc" }, 68).state, "could-not");
  });

  // ---------- check 5: description ----------

  await test("flow check: a flow with no, empty or blank description is flagged; one with text is not", () => {
    for (const d of [undefined, null, "", "   \n"]) assert.equal(checkDescription({ description: d }).length, 1, JSON.stringify(d));
    assert.equal(checkDescription({ description: "Does a thing." }).length, 0);
    assert.equal(checkDescription({ description: 5 }).length, 1);
  });

  // ---------- one flow, buckets, summary ----------

  await test("flow check: judge puts a flow in problems, clean or partial, and an unreadable flow is never clean", () => {
    const def = { apiName: "F", label: "F", isActive: true };
    const ok = judge({ def, status: "read", meta: flowOf() }, { newest: 68 });
    assert.equal(ok.bucket, "clean");
    assert.deepEqual(ok.findings, []);
    const partial = judge({ def, status: "read", meta: flowOf() }, { newest: null });
    assert.equal(partial.bucket, "partial", "a check could not be made, so not clean");
    assert.ok(partial.notes.some((n) => n.state === "could-not"));
    const bad = judge({ def, status: "read", meta: flowOf({ description: "" }) }, { newest: 68 });
    assert.equal(bad.bucket, "problems");
    for (const status of ["unreadable", "stopped"]) {
      const j = judge({ def, status, plain: "no" }, { newest: 68 });
      assert.equal(j.bucket, status);
      assert.deepEqual(j.findings, []);
    }
    const before = judge({ def, status: "read", meta: flowOf({ start: { triggerType: "RecordBeforeSave", object: "Case" }, recordLookups: [el("G")] }) }, { newest: 68 });
    assert.equal(before.bucket, "clean");
    assert.ok(before.notes.some((n) => n.state === "na" && n.check === "fault"));
  });

  await test("flow check: the summary counts 'N of M flows checked' and keeps unreadable and stopped flows apart from clean ones", () => {
    const d = (n) => ({ apiName: n, label: n, isActive: true });
    const results = [
      judge({ def: d("A"), status: "read", meta: flowOf({ description: "" }) }, { newest: 68 }),
      judge({ def: d("B"), status: "read", meta: flowOf() }, { newest: 68 }),
      judge({ def: d("C"), status: "unreadable", plain: "This flow comes from an installed package, and Salesforce does not let us look inside it." }, { newest: 68 }),
      judge({ def: d("D"), status: "unreadable", plain: "This flow comes from an installed package, and Salesforce does not let us look inside it." }, { newest: 68 }),
      judge({ def: d("E"), status: "stopped" }, { newest: 68 }),
    ];
    const s = summarize(results, 5);
    assert.equal(s.asked, 5);
    assert.equal(s.read, 2);
    assert.equal(s.withProblems, 1);
    assert.equal(s.clean, 1);
    assert.equal(s.unreadable, 2);
    assert.equal(s.stopped, 1);
    assert.deepEqual(s.reasons.map((r) => r.n), [2]);
    assert.equal(s.byCheck.desc, 1);
    const line = summaryLine(s);
    assert.ok(line.startsWith("2 of 5 flows checked."), line);
    assert.ok(/1 flow had no problems found by these five checks/.test(line), line);
    assert.ok(/2 flows could not be checked/.test(line));
    assert.ok(/You stopped the run: 1 flow was not checked/.test(line));
    // nothing read at all: never "no problems"
    const none = summaryLine(summarize([judge({ def: d("C"), status: "unreadable", plain: "x" }, { newest: 68 })], 1));
    assert.ok(none.startsWith("0 of 1 flow checked."), none);
    assert.ok(!/no problems/i.test(none), none);
  });

  await test("flow check: results are ordered most problems first, then by name", () => {
    const d = (n) => ({ apiName: n, label: n, isActive: true });
    const mk = (n, desc, loops) => judge({ def: d(n), status: "read", meta: flowOf({ description: desc, ...(loops ? { loops: [el("L", { nextValueConnector: ref("U1") })], recordUpdates: [el("U1", { connector: ref("U2"), faultConnector: ref("L") }), el("U2", { faultConnector: ref("L") })] } : {}) }) }, { newest: 68 });
    const o = orderResults([mk("B", ""), mk("A", ""), mk("Z", "x", true), mk("C", "x")]);
    assert.deepEqual(o.problems.map((r) => r.def.apiName), ["Z", "A", "B"]);
    assert.deepEqual(o.clean.map((r) => r.def.apiName), ["C"]);
  });

  await test("flow check: filterProblems filters by kind of problem and flow name, and drops flows left with none", () => {
    const d = (n) => ({ apiName: n, label: n, isActive: true });
    const a = judge({ def: d("Alpha"), status: "read", meta: flowOf({ description: "", apiVersion: 40, recordCreates: [el("C")] }) }, { newest: 68 });
    const b = judge({ def: d("Beta"), status: "read", meta: flowOf({ description: "" }) }, { newest: 68 });
    const all = orderResults([a, b]).problems;
    assert.equal(filterProblems(all, {}).length, 2);
    assert.deepEqual(filterProblems(all, { check: "api" }).map((r) => r.def.apiName), ["Alpha"]);
    assert.equal(filterProblems(all, { check: "api" })[0].shown.length, 1);
    assert.deepEqual(filterProblems(all, { check: "desc" }).map((r) => r.def.apiName).sort(), ["Alpha", "Beta"]);
    assert.deepEqual(filterProblems(all, { words: ["beta"] }).map((r) => r.def.apiName), ["Beta"]);
    assert.deepEqual(filterProblems(all, { check: "loop" }), []);
  });

  // ---------- the file ----------

  await test("flow check: CSV rows - findings, flows with none, flows that could not be checked, stopped flows; every flow's API version; formula guard", () => {
    const d = (n, o = {}) => ({ apiName: n, label: n, isActive: true, processType: "AutoLaunchedFlow", ...o });
    const results = [
      judge({ def: d("Bad"), versionKind: "active", status: "read", meta: flowOf({ apiVersion: 52, description: "", recordLookups: [el("G")] }) }, { newest: 68 }),
      judge({ def: d("Good"), versionKind: "active", status: "read", meta: flowOf({ apiVersion: 67 }) }, { newest: 68 }),
      judge({ def: d("=Cmd"), versionKind: "active", status: "read", meta: flowOf({ apiVersion: 66 }) }, { newest: null }),
      judge({ def: d("Pkg"), versionKind: "active", status: "unreadable", plain: "Installed package." }, { newest: 68 }),
      judge({ def: d("Halt"), versionKind: "active", status: "stopped" }, { newest: 68 }),
    ];
    const rows = csvRows(results);
    assert.deepEqual(rows[0], CSV_HEADER);
    assert.equal(CSV_HEADER.length, 14);
    for (const r of rows) assert.equal(r.length, CSV_HEADER.length);
    const col = (n) => CSV_HEADER.indexOf(n);
    const of = (flow) => rows.filter((r) => r[0] === flow);
    assert.deepEqual(of("Bad").map((r) => r[col("Result")]), ["Problem", "Problem", "Problem"]);
    assert.deepEqual(of("Bad").map((r) => r[col("Check")]), ["Step with no path for errors", "Old API version", "No description"]);
    assert.ok(of("Bad").every((r) => r[col("API version")] === "52.0"));
    assert.equal(of("Good").length, 1);
    assert.equal(of("Good")[0][col("Result")], "No problems found by these five checks");
    assert.equal(of("Good")[0][col("API version")], "67.0");
    const partial = rows.filter((r) => r[col("Flow API name")] === "=Cmd");
    assert.deepEqual(partial.map((r) => r[col("Result")]).sort(), ["Check could not be made", "No problems found by the checks that could be made"].sort());
    assert.equal(of("Pkg")[0][col("Result")], "Flow could not be checked");
    assert.equal(of("Pkg")[0][col("Details")], "Installed package.");
    assert.equal(of("Pkg")[0][col("API version")], "");
    assert.equal(of("Halt")[0][col("Result")], "Not checked (you stopped the run)");
    const text = csvText(results);
    assert.equal(text.charCodeAt(0), 0xfeff, "BOM");
    assert.ok(text.includes("'=Cmd"), "a cell starting with = is guarded");
    assert.equal(csvFileName({ kind: "all" }, "202612131530"), "flow_check_all_active_202612131530.csv");
    assert.equal(csvFileName({ kind: "one", apiName: "ns__My Flow/1" }, "202612131530"), "flow_check_ns__My_Flow_1_202612131530.csv");
    const gapless = of("Bad").find((r) => r[col("Check")] === "Step with no path for errors");
    assert.equal(gapless[col("Step type")], "Get Records");
    assert.equal(gapless[col("Step API name")], "G");
    assert.ok(gapless[col("Why it matters")] && gapless[col("What to do")]);
  });

  // ---------- the real reader on the demo org ----------

  await test("flow check: demo org through the real reader - 13 active flows, 4 that cannot be read are counted apart, never clean", async () => {
    const api = demoApi();
    const r = await demoRun(api);
    assert.equal(r.defs.length, 14);
    assert.equal(r.asked, 13, "all active flows, the inactive one left out");
    const s = summarize(r.results, r.asked);
    assert.equal(s.read + s.unreadable + s.stopped, 13, "every flow is accounted for");
    assert.equal(s.unreadable, 4);
    assert.equal(s.read, 9);
    assert.equal(s.stopped, 0);
    for (const n of ["Welcome_Series", "Order_Sync", "Broken_Read_Flow", "Empty_Contents_Flow"]) {
      const e = byApi(r, n);
      assert.equal(e.bucket, "unreadable", n);
      assert.deepEqual(e.findings, []);
    }
    assert.ok(s.reasons.length >= 3, "package, failed read and no contents have their own reasons");
    assert.ok(byApi(r, "Welcome_Series").plain.includes("installed package"));
    assert.ok(byApi(r, "Broken_Read_Flow").plain.includes("would not let us read"));
    assert.ok(/ErrorId/.test(byApi(r, "Broken_Read_Flow").raw), "the raw text is kept for Technical details");
    const line = summaryLine(s);
    assert.ok(line.startsWith("9 of 13 flows checked."), line);
    assert.ok(/4 flows could not be checked/.test(line));
    // only GET reads: the version list, the flow list and one Tooling query per readable flow version
    assert.ok(api.log.every((u) => /\/services\/data\/(v[\d.]+\/(query|tooling\/query)\/)?(\?|$)/.test(u)), api.log.join("\n"));
    assert.equal(api.log.filter((u) => /tooling\/query/.test(u)).length, 9 + 3, "9 readable, plus the package flow with a 301 Id, the failing one and the one with no contents");
  });

  await test("flow check: the demo flows give the findings they were made for", async () => {
    const r = await demoRun(demoApi());
    const kinds = (n) => byApi(r, n).findings.map((f) => f.check);
    const count = (n, c) => kinds(n).filter((k) => k === c).length;
    // nested loops, typed Ids, no description, old version, steps with no error path
    const sync = byApi(r, "Sync_Account_Contacts");
    assert.equal(sync.bucket, "problems");
    const loops = sync.findings.filter((f) => f.check === "loop");
    assert.deepEqual(loops.map((f) => f.stepName).sort(), ["Get_Contacts", "Update_Contact"]);
    assert.ok(/'Each contact'/.test(loops.find((f) => f.stepName === "Update_Contact").details) && /'Each account'/.test(loops.find((f) => f.stepName === "Update_Contact").details));
    assert.ok(!loops.some((f) => f.stepName === "Log_Run" || f.stepName === "Get_Accounts"), "before and after the loops");
    assert.deepEqual(sync.findings.filter((f) => f.check === "id").map((f) => f.value).sort(), ["0055g00000AbCdEAAV", "0125g0000000AbC"].sort());
    assert.equal(count("Sync_Account_Contacts", "api"), 1);
    assert.equal(count("Sync_Account_Contacts", "desc"), 1);
    assert.deepEqual(sync.findings.filter((f) => f.check === "fault").map((f) => f.stepName).sort(), ["Notify_Admin", "Update_Contact", "Get_Contacts"].sort());
    // a fault path present: not reported
    assert.ok(!byApi(r, "Assign_Case_Owner").findings.some((f) => f.stepName === "Update_Case" || f.stepName === "Get_Queue"));
    assert.deepEqual(byApi(r, "Assign_Case_Owner").findings.filter((f) => f.check === "id").map((f) => f.value).sort(), [id18("00G5g00000AbCdE"), id18("00G5g00000XyZ12"), "00G5g00000AbCdE"].sort());
    // before save
    const before = byApi(r, "Set_Defaults_Before_Save");
    assert.equal(before.bucket, "clean");
    assert.ok(before.notes.some((n) => n.state === "na"));
    // clean flow with look-alikes and a flow-own Id: no findings
    assert.equal(byApi(r, "Clean_Screen_Flow").bucket, "clean");
    assert.deepEqual(byApi(r, "Clean_Screen_Flow").findings, []);
    // cycle through go-to connectors: no findings, and it finished
    assert.equal(byApi(r, "Retry_Update").bucket, "clean");
    // 30 steps with no error path, exactly 9 versions behind
    const big = byApi(r, "Big_Cleanup_Flow");
    assert.equal(big.findings.filter((f) => f.check === "fault").length, 30);
    assert.equal(count("Big_Cleanup_Flow", "api"), 1);
    // below 50.0
    assert.ok(/below 50\.0/.test(byApi(r, "Legacy_Welcome").findings.find((f) => f.check === "api").details));
    // Process Builder: no error-path finding, a note
    assert.ok(!kinds("Opp_Stage_Builder").includes("fault"));
    assert.ok(byApi(r, "Opp_Stage_Builder").notes.some((n) => n.state === "na"));
    // a Get and a Create reached through a decision inside a loop; the Delete after the loop is not in it
    const tasks = byApi(r, "Create_Tasks_Loop");
    assert.deepEqual(tasks.findings.filter((f) => f.check === "loop").map((f) => f.stepName).sort(), ["Create_Item_Task", "Get_Owner"]);
    // the error-logging step on the Create's error path ends the flow, so it runs once: not "inside the loop"
    assert.ok(!tasks.findings.some((f) => f.stepName === "Log_Error"), "Log_Error is not reported at all");
    assert.deepEqual(tasks.findings.filter((f) => f.check === "fault"), []);
  });

  await test("flow check: one flow - an active flow reads its active version, an inactive flow its latest, and a package flow is 'could not be checked'", async () => {
    const api = demoApi();
    const one = await demoRun(api, { kind: "one", apiName: "Assign_Case_Owner" });
    assert.equal(one.asked, 1);
    assert.equal(one.results[0].versionKind, "active");
    assert.equal(summaryLine(summarize(one.results, one.asked)).startsWith("1 of 1 flow checked."), true);
    const draft = await demoRun(demoApi(), { kind: "one", apiName: "Inactive_Draft_Flow" });
    assert.equal(draft.results[0].versionKind, "latest");
    assert.equal(draft.results[0].bucket, "problems");
    const pkg = await demoRun(demoApi(), { kind: "one", apiName: "Welcome_Series" });
    assert.equal(summaryLine(summarize(pkg.results, 1)).startsWith("0 of 1 flow checked."), true);
    assert.ok(!/no problems/i.test(summaryLine(summarize(pkg.results, 1))));
  });

  await test("flow check: an active flow with no usable active version is still listed, as could not be checked (nothing dropped)", async () => {
    const defs = [
      { apiName: "NoVersion", label: "No version", isActive: true, activeVersionId: null, latestVersionId: "301000000000099AAA", namespace: "", managed: false },
      { apiName: "Fine", label: "Fine", isActive: true, activeVersionId: "301000000000098AAA", latestVersionId: "301000000000098AAA", namespace: "", managed: false },
      { apiName: "Off", label: "Off", isActive: false, activeVersionId: null, latestVersionId: "301000000000097AAA", namespace: "", managed: false },
    ];
    const jobs = jobsFor(defs, { kind: "all" });
    assert.equal(jobs.length, 2, "both active flows, not the inactive one");
    assert.equal(jobs.find((j) => j.def.apiName === "NoVersion").versionId, null);
    const api = { query: async () => ({ records: [{ Id: "x", Metadata: flowOf() }] }) };
    const { entries } = await readFlowContents(api, jobs);
    const e = entries.find((x) => x.def.apiName === "NoVersion");
    assert.equal(e.status, "unreadable");
    assert.ok(/did not say which version/.test(e.plain));
    assert.equal(entries.find((x) => x.def.apiName === "Fine").status, "read");
    // one flow that is not active and has no latest version either
    const lone = jobsFor(defs, { kind: "one", def: { ...defs[2], latestVersionId: null } });
    assert.equal(lone.length, 1);
    assert.equal(lone[0].versionId, null);
  });

  await test("flow check: Stop - flows not read are returned as stopped, counted and never listed as clean", async () => {
    const api = demoApi();
    const control = { cancel: false };
    const { newest } = await readNewestVersion(api);
    const defs = await readFlowList(api);
    const jobs = jobsFor(defs, { kind: "all" });
    const { entries, cancelled } = await readFlowContents(api, jobs, { control, onProgress: (done) => { if (done >= 2) control.cancel = true; } });
    assert.equal(cancelled, true);
    const results = entries.map((e) => judge(e, { newest }));
    const s = summarize(results, jobs.length);
    assert.ok(s.stopped > 0, "some flows were not started");
    assert.equal(s.read + s.unreadable + s.stopped, jobs.length, "X of Y: every flow is accounted for");
    assert.ok(s.read >= 1 || s.unreadable >= 1);
    const line = summaryLine(s);
    assert.ok(/You stopped the run/.test(line), line);
    const rows = csvRows(results);
    assert.equal(rows.filter((r) => r[CSV_HEADER.indexOf("Result")] === "Not checked (you stopped the run)").length, s.stopped);
    for (const e of results.filter((x) => x.bucket === "stopped")) assert.deepEqual(e.findings, []);
    // no request was made for a flow that was stopped
    const toolingReads = api.log.filter((u) => /tooling\/query/.test(u)).length;
    assert.ok(toolingReads < 11, `only ${toolingReads} flow reads were made`);
  });

  await test("flow check: a session that ends (401) stops the run with the session message instead of calling every flow unreadable", async () => {
    const api = demoApi({ fetch: async (u) => (/tooling\/query/.test(decodeURIComponent(u)) ? reply(401, [{ message: "Session expired or invalid", errorCode: "INVALID_SESSION_ID" }]) : null) });
    await assert.rejects(() => demoRun(api), (e) => e.status === 401 && /session has expired/.test(e.message));
  });

  await test("flow check: when the version list cannot be read the old-version check says so for flows of 50.0 or more", async () => {
    const api = demoApi({ fetch: async (u) => (/\/services\/data\/$/.test(u) ? reply(500, [{ message: "down", errorCode: "X" }]) : null) });
    const v = await readNewestVersion(api);
    assert.deepEqual(v, { newest: null, listFailed: true });
    const r = await demoRun(demoApi({ fetch: async (u) => (/\/services\/data\/$/.test(u) ? reply(500, [{ message: "down", errorCode: "X" }]) : null) }));
    const clean = byApi(r, "Clean_Screen_Flow");
    assert.equal(clean.bucket, "partial", "not called clean");
    assert.ok(/could not ask Salesforce/.test(clean.notes.find((n) => n.check === "api").text));
    assert.equal(byApi(r, "Legacy_Welcome").findings.filter((f) => f.check === "api").length, 1, "below 50.0 is still known");
    assert.equal(byApi(r, "Sync_Account_Contacts").findings.filter((f) => f.check === "api").length, 0, "52.0: could not say, so not flagged and not called fine");
    const s = summarize(r.results, r.asked);
    assert.ok(s.couldNot.api >= 1);
    assert.ok(csvRows(r.results).some((row) => row[CSV_HEADER.indexOf("Result")] === "Check could not be made"));
  });

  await test("flow check: the flow list read sends one FlowDefinitionView query and reads flows by namespace and API name", async () => {
    const api = demoApi();
    const defs = await readFlowList(api);
    assert.equal(api.log.filter((u) => /FROM FlowDefinitionView/.test(u)).length, 1);
    assert.equal(defs.find((d) => d.apiName === "Welcome_Series").namespace, "mkt");
    assert.equal(defs.find((d) => d.apiName === "Assign_Case_Owner").triggerObjectName, "Case");
  });

  await test("flow check: the sample is made up (example.com addresses, 300/301 test Ids, no real host or token)", () => {
    const text = read(ext("samples", "flow_check_demo.json"));
    assert.ok(!/\.my\.salesforce\.com|\.force\.com|00D[A-Za-z0-9]{12}|sk-|Bearer /.test(text));
    for (const m of text.matchAll(/[A-Za-z0-9._-]+@[A-Za-z0-9.-]+/g)) assert.ok(/@example\.com$/.test(m[0]), m[0]);
    for (const f of sample.flows) assert.ok(/^300000000000\d{3}AAA$/.test(f.def.DurableId), f.def.DurableId);
  });

  // ---------- the page (issue #253) ----------

  await test("flow check: the filled primary button follows the choice, and 'Check this flow' says why it waits", () => {
    const none = actionState({ running: false, ready: true, chosen: false, active: 13 });
    assert.equal(none.primary, "all");
    assert.equal(none.oneReason, "Pick a flow in the list first.");
    assert.equal(none.allDisabled, false);
    const some = actionState({ running: false, ready: true, chosen: true, active: 13 });
    assert.equal(some.primary, "one");
    assert.equal(some.oneReason, "");
    assert.equal(actionState({ running: true, ready: true, chosen: true, active: 13 }).allDisabled, true);
    assert.equal(actionState({ running: false, ready: true, chosen: true, active: 0 }).allDisabled, true);
    const js = read(ext("tools", "flow-check", "flow-check.js"));
    assert.ok(js.includes("setDisabledReason($(\"#checkOne\")") && js.includes("actionState("));
  });

  await test("flow check: page wording - demo fold, org line, heading, search labels, one status line, fold count, Download CSV, footer", () => {
    const html = read(ext("tools", "flow-check", "flow-check.html"));
    const js = read(ext("tools", "flow-check", "flow-check.js"));
    assert.ok(/<details class="demo-try" id="demoHints" hidden>/.test(html));
    assert.ok(js.includes("Things to try in this demo (${DEMO_HINTS.length})"));
    assert.ok(js.includes("showDemoOrg(") && js.includes("showOrg("));
    assert.ok(html.includes("Pick a flow</h2>") && !html.includes("Which flow?"));
    assert.ok(html.includes("Check one flow, or all active flows, for risky steps."));
    assert.ok(/for="flowSearch">Search</.test(html) && /for="textFilter">Search</.test(html));
    assert.ok(html.includes('placeholder="Part of the name, for example case or sync"'));
    assert.ok(html.includes("Selected:") && !html.includes("Chosen:") && !html.includes("chosenrow"));
    assert.ok(html.includes('<button id="checkAll" class="primary"') && !/id="checkOne" class="primary"/.test(html));
    assert.ok(js.includes("What is checked (${RULES.length} checks)") && RULES.length === 5);
    assert.ok(html.includes(">Download CSV<") && !html.includes("CSV for Excel"));
    assert.ok(html.includes("Read-only: nothing in Salesforce is changed. No problems found does not mean no problems: keep testing flows in a sandbox."));
    const css = read(ext("tools", "flow-check", "flow-check.css"));
    assert.ok(/\.flowrow:hover/.test(css) && /cursor: pointer/.test(css));
  });

  // ---------- the guards ----------

  await test("flow check: the tool's files only read - no write words, no request method, no HTML from org text, no storage, no other tool's files", () => {
    const dir = ext("tools", "flow-check");
    for (const f of readdirSync(dir).filter((n) => /\.(js|html)$/.test(n))) {
      const code = read(path.join(dir, f));
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "new Function", "localStorage", "sessionStorage", "chrome.storage", "document.cookie", "XMLHttpRequest", "sendBeacon", "document.write", "indexedDB"]) {
        assert.ok(!code.includes(bad), `${f} uses ${bad}`);
      }
      assert.ok(!/\bmethod\s*:/.test(code), `${f} sets a request method`);
      assert.ok(!/["'`](POST|PUT|PATCH|DELETE)["'`]/.test(code), `${f} names a write verb`);
      assert.ok(!/\bfrom\s+["'][^"']*tools\/(?!flow-check)/.test(code), `${f} imports another tool`);
      assert.ok(!/\bappend\([^)]*:\s*null\)/.test(code), `${f} may print null`);
    }
    const reader = read(path.join(dir, "flow-check-read.js"));
    assert.ok(!/\bapi\.(post|patch|put|del)/i.test(reader));
    for (const f of ["flow-check-logic.js", "flow-check-read.js", "flow-check-demo.js"]) {
      assert.ok(!/\b(document|window|chrome|navigator|location)\./.test(read(path.join(dir, f)).replace(/\/\/.*$/gm, "")), `${f} touches the browser`);
    }
  });
}

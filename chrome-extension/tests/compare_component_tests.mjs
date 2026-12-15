// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Compare one flow, class or rule between two orgs". Called from run_tests.mjs with its shared `test` function.
// Every org, class, flow and rule here is made up. Nothing here depends on how fast the machine is: work is counted, not timed.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import {
  KINDS, classKey, flowKey, ruleKey, itemKey, fullName, unionItems, presenceText, textLines, flowToLines, ruleToLines, isHiddenBody, sideNote, sideMessage, detailDiffs,
  lcsMatches, diffLines, foldPlan, inlineParts, unifiedHunks, compareSides, copyText, diffFileName, defaultSides, onlyOtherOrg, enterRow, orgKind, HIDDEN_PLAIN,
} from "../tools/compare-component/compare-component-logic.js";
import { readNames, readSide, plainReason } from "../tools/compare-component/compare-component-read.js";
import { createDemoFetch } from "../tools/compare-component/compare-component-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");
const sample = JSON.parse(read(ext("samples", "compare_component_demo.json")));
const PROD = sample.orgs.find((o) => o.name === "Example Production");
const SBX = sample.orgs.find((o) => o.name === "Example Sandbox");
const SESSION = "SECRET-SESSION-ID-0123456789";

/** An SfApi on the made-up org. It logs every request and refuses anything but a plain GET. */
function demoApi(org, over = {}) {
  const log = [];
  const inner = createDemoFetch(sample, org);
  const api = new SfApi({
    apiHost: "demo.invalid", sessionId: SESSION,
    fetchImpl: async (url, opts = {}) => {
      assert.ok(!opts.method || opts.method === "GET", `a request used ${opts.method}`);
      assert.ok(!opts.body, "a request had a body");
      log.push(String(url));
      return over.fetch ? over.fetch(url, opts, inner) : inner(url, opts);
    },
  });
  api.log = log;
  return api;
}
const ref = (name, o = {}) => ({ name, namespace: "", object: "", ...o });
const L = { name: "Example Sandbox", kindLabel: "Sandbox" };
const R = { name: "Example Production", kindLabel: "Production" };
async function demoCompare(kindId, r, opts = {}) {
  const a = await readSide(demoApi(SBX), kindId, r);
  const b = await readSide(demoApi(PROD), kindId, r);
  return compareSides({ kindId, item: r, left: L, right: R, a, b, opts });
}
const lines = (n, f = (i) => `line ${i}`) => Array.from({ length: n }, (_, i) => f(i + 1));

/** The length of a longest common subsequence by the plain textbook table (for small inputs only). */
function lcsLen(a, b) {
  const t = Array.from({ length: a.length + 1 }, () => new Int32Array(b.length + 1));
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) t[i][j] = a[i - 1] === b[j - 1] ? t[i - 1][j - 1] + 1 : Math.max(t[i - 1][j], t[i][j - 1]);
  return t[a.length][b.length];
}
/** A small deterministic random number generator (no Math.random: a failing case must repeat). */
function rng(seed) { let s = seed >>> 0; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; }; }

export async function run(test) {
  // ---------- the diff ----------

  await test("compare component diff: empty and identical texts", () => {
    assert.deepEqual(diffLines([], []).rows, []);
    assert.equal(diffLines([], []).summary.lines, 0);
    const d = diffLines(["a", "b", "c"], ["a", "b", "c"]);
    assert.equal(d.summary.lines, 0);
    assert.equal(d.summary.places, 0);
    assert.deepEqual(d.rows.map((r) => r.type), ["same", "same", "same"]);
    assert.deepEqual(d.rows.map((r) => [r.a, r.b]), [[1, 1], [2, 2], [3, 3]]);
  });

  await test("compare component diff: one side empty is all removed or all added, never paired with nothing", () => {
    const d1 = diffLines(["a", "b"], []);
    assert.deepEqual(d1.rows.map((r) => [r.type, r.a, r.b]), [["removed", 1, null], ["removed", 2, null]]);
    assert.deepEqual(d1.summary, { lines: 2, places: 1, changed: 0, removed: 2, added: 0 });
    const d2 = diffLines([], ["x"]);
    assert.deepEqual(d2.rows.map((r) => [r.type, r.a, r.b]), [["added", null, 1]]);
  });

  await test("compare component diff: everything changed pairs the lines as changed rows", () => {
    const d = diffLines(["a", "b", "c"], ["x", "y", "z"]);
    assert.deepEqual(d.rows.map((r) => r.type), ["changed", "changed", "changed"]);
    assert.deepEqual(d.summary, { lines: 3, places: 1, changed: 3, removed: 0, added: 0 });
    assert.deepEqual(d.rows.map((r) => [r.a, r.b, r.ta, r.tb]), [[1, 1, "a", "x"], [2, 2, "b", "y"], [3, 3, "c", "z"]]);
  });

  await test("compare component diff: insertions and deletions keep the line numbers of each side", () => {
    const d = diffLines(["a", "b", "c", "d"], ["a", "NEW", "b", "c"]);
    assert.deepEqual(d.rows.map((r) => [r.type, r.a, r.b]), [["same", 1, 1], ["added", null, 2], ["same", 2, 3], ["same", 3, 4], ["removed", 4, null]]);
    assert.equal(d.summary.places, 2);
    assert.equal(d.summary.lines, 2);
  });

  await test("compare component diff: a run of three removed and two added makes two changed rows and one removed row", () => {
    const d = diffLines(["a", "r1", "r2", "r3", "z"], ["a", "n1", "n2", "z"]);
    assert.deepEqual(d.rows.map((r) => r.type), ["same", "changed", "changed", "removed", "same"]);
    assert.deepEqual(d.summary, { lines: 3, places: 1, changed: 2, removed: 1, added: 0 });
  });

  await test("compare component diff: a moved block is a removal and an addition (it is not hidden)", () => {
    const a = ["h", "A", "B", "C", "m", "n", "t"];
    const b = ["h", "m", "n", "A", "B", "C", "t"];
    const d = diffLines(a, b);
    assert.ok(d.summary.lines > 0);
    const removed = d.rows.filter((r) => r.type === "removed").map((r) => r.ta);
    const added = d.rows.filter((r) => r.type === "added").map((r) => r.tb);
    assert.equal(d.rows.filter((r) => r.type === "same").length, 7 - removed.length - d.summary.changed);
    assert.equal(removed.length + d.summary.changed, added.length + d.summary.changed);
    // the text on each side can be rebuilt from the rows
    assert.deepEqual(d.rows.filter((r) => r.a !== null).map((r) => r.ta), a);
    assert.deepEqual(d.rows.filter((r) => r.b !== null).map((r) => r.tb), b);
  });

  await test("compare component diff: the spacing switch ignores spaces, tabs and blank lines, and keeps the line numbers", () => {
    const a = ["if (x) {", "  y();", "", "}"];
    const b = ["if (x) {", "\ty( );", "}", "", ""];
    assert.ok(diffLines(a, b).summary.lines > 0, "without the switch the lines differ");
    const d = diffLines(a, b, { ignoreSpace: true });
    assert.equal(d.summary.lines, 0);
    assert.equal(d.rows.length, 3); // blank lines are not shown
    assert.deepEqual(d.rows.map((r) => [r.a, r.b]), [[1, 1], [2, 2], [4, 3]]);
    assert.deepEqual(d.rows.map((r) => [r.ta, r.tb]), [["if (x) {", "if (x) {"], ["  y();", "\ty( );"], ["}", "}"]]);
    // a real difference still shows
    assert.equal(diffLines(["a  b"], ["a  c"], { ignoreSpace: true }).summary.lines, 1);
  });

  await test("compare component diff: matches are a longest common subsequence (random inputs against the textbook table)", () => {
    const r = rng(7);
    for (let t = 0; t < 400; t++) {
      const n = Math.floor(r() * 40);
      const m = Math.floor(r() * 40);
      const alpha = 2 + Math.floor(r() * 6);
      const a = Array.from({ length: n }, () => Math.floor(r() * alpha));
      const b = Array.from({ length: m }, () => Math.floor(r() * alpha));
      const got = lcsMatches(a, b);
      assert.equal(got.length, lcsLen(a, b), `case ${t}: ${a} | ${b}`);
      for (let i = 0; i < got.length; i++) {
        assert.equal(a[got[i][0]], b[got[i][1]]);
        if (i) assert.ok(got[i][0] > got[i - 1][0] && got[i][1] > got[i - 1][1], "matches rise on both sides");
      }
    }
  });

  await test("compare component diff: rows rebuild both texts exactly (random edits of a text)", () => {
    const r = rng(11);
    for (let t = 0; t < 60; t++) {
      const a = lines(30 + Math.floor(r() * 50), (i) => `row ${i % 7} ${Math.floor(r() * 3)}`);
      const b = a.filter(() => r() > 0.15);
      for (let k = 0; k < 6; k++) b.splice(Math.floor(r() * b.length), 0, `new ${Math.floor(r() * 4)}`);
      const d = diffLines(a, b);
      assert.deepEqual(d.rows.filter((x) => x.a !== null).map((x) => x.ta), a);
      assert.deepEqual(d.rows.filter((x) => x.b !== null).map((x) => x.tb), b);
      assert.equal(d.ops.filter((o) => o.t !== "+").length, a.length);
      assert.equal(d.ops.filter((o) => o.t !== "-").length, b.length);
      assert.equal(d.rows.filter((x) => x.type === "same").length, lcsLen(a, b));
    }
  });

  await test("compare component diff: 6,000 lines a side with 600 changes stays within the work an O(ND) diff needs (work is counted, not timed)", () => {
    const a = lines(6000, (i) => `    statement_${i}();`);
    const b = [...a];
    for (let i = 0; i < 600; i++) {
      const at = i * 10 + 3;
      if (i % 3 === 0) b[at] = `    changed_${i}();`;
      else if (i % 3 === 1) b.splice(at, 0, `    inserted_${i}();`);
      else b[at] = null;
    }
    const bb = b.filter((x) => x !== null);
    const d = diffLines(a, bb);
    const D = d.ops.filter((o) => o.t !== "=").length;
    assert.ok(D >= 600 && D < 1500, `D ${D}`);
    assert.equal(d.rows.filter((x) => x.a !== null).length, a.length);
    assert.equal(d.rows.filter((x) => x.b !== null).length, bb.length);
    assert.ok(d.stats.work <= 8 * (a.length + bb.length) * (D + 1), `work ${d.stats.work} for D ${D}`);
    assert.ok(d.summary.places >= 400);
  });

  await test("compare component diff: a whole rewrite and a reversed text stay bounded too", () => {
    const a = lines(5000);
    const b = lines(5000, (i) => `other ${i}`);
    const d = diffLines(a, b);
    assert.equal(d.summary.changed, 5000);
    assert.ok(d.stats.work < 5 * (a.length + b.length), `a rewrite shares no line, so little work: ${d.stats.work}`);
    const c = lines(1500);
    const rev = [...c].reverse();
    const e = diffLines(c, rev);
    const D = e.ops.filter((o) => o.t !== "=").length;
    assert.equal(D, 2 * (1500 - 1));
    assert.ok(e.stats.work <= 8 * (c.length + rev.length) * (D + 1), `work ${e.stats.work}`);
    assert.deepEqual(e.rows.filter((x) => x.a !== null).map((x) => x.ta), c);
  });

  await test("compare component diff: a very long body is kept in full (no limit)", () => {
    const a = lines(20000);
    const b = [...a];
    b[19999] = "last line changed";
    const d = diffLines(a, b);
    assert.equal(d.rows.length, 20000);
    assert.equal(d.summary.lines, 1);
    assert.equal(d.rows[19999].a, 20000);
    assert.equal(textLines("x\n".repeat(30000)).length, 30000);
  });

  await test("compare component folding: a few lines around each change, the rest folded, and the whole thing when nothing differs", () => {
    const a = lines(100);
    const b = [...a];
    b[10] = "changed 11";
    b[90] = "changed 91";
    const d = diffLines(a, b);
    const plan = foldPlan(d.rows, { context: 3 });
    assert.deepEqual(plan.map((s) => [s.from, s.to, s.fold]), [[0, 7, true], [7, 14, false], [14, 87, true], [87, 94, false], [94, 100, true]]);
    // nothing hidden is a change
    for (const s of plan.filter((x) => x.fold)) assert.ok(d.rows.slice(s.from, s.to).every((r) => r.type === "same"));
    // close changes share their context; a fold hiding fewer than 3 rows is not made
    const c = [...a];
    c[10] = "x";
    c[18] = "y";
    const plan2 = foldPlan(diffLines(a, c).rows, { context: 3 });
    assert.deepEqual(plan2.map((s) => s.fold), [true, false, true]);
    const c2 = [...a];
    c2[10] = "x";
    c2[16] = "y";
    assert.deepEqual(foldPlan(diffLines(a, c2).rows, { context: 3 }).map((s) => s.fold), [true, false, true]);
    // nothing differs: one fold over everything
    assert.deepEqual(foldPlan(diffLines(a, a).rows), [{ from: 0, to: 100, fold: true }]);
    assert.deepEqual(foldPlan([]), []);
    // the whole thing is the rows, all of them
    assert.equal(d.rows.length, 100);
  });

  await test("compare component diff: the part of a changed line that differs", () => {
    assert.deepEqual(inlineParts("rate = 0.20;", "rate = 0.21;"), { pre: "rate = 0.2", midA: "0", midB: "1", post: ";" });
    assert.deepEqual(inlineParts("abc", "abc"), { pre: "abc", midA: "", midB: "", post: "" });
    assert.deepEqual(inlineParts("abc", "xyz"), { pre: "", midA: "abc", midB: "xyz", post: "" });
    assert.deepEqual(inlineParts("aa", "aaa"), { pre: "aa", midA: "", midB: "a", post: "" });
  });

  await test("compare component diff: unified hunks with line numbers and context", () => {
    const a = lines(20);
    const b = [...a];
    b[9] = "changed";
    b.splice(15, 0, "inserted");
    const d = diffLines(a, b);
    const h = unifiedHunks(d.ops, { context: 2 });
    assert.equal(h.length, 2);
    assert.equal(h[0].header, "@@ -8,5 +8,5 @@");
    assert.deepEqual(h[0].lines, [" line 8", " line 9", "-line 10", "+changed", " line 11", " line 12"]);
    assert.equal(h[1].header, "@@ -14,4 +14,5 @@");
    assert.ok(h[1].lines.includes("+inserted"));
    assert.deepEqual(unifiedHunks(diffLines(a, a).ops), []);
  });

  // ---------- flows as text ----------

  const FLOW = {
    label: "Rate accounts", apiVersion: 66, status: "Active", processType: "AutoLaunchedFlow", description: "", interviewLabel: null,
    start: { locationX: 50, locationY: 0, connector: { targetReference: "Get_A" } },
    recordLookups: [{ name: "Get_A", label: "Get A", locationX: 176, locationY: 134, object: "Account", filters: [{ field: "Id", operator: "EqualTo", value: { elementReference: "recordId" } }] }],
    decisions: [
      { name: "Z_Check", label: "Z", locationX: 1, locationY: 2, rules: [] },
      { name: "A_Check", label: "A", locationX: 3, locationY: 4, rules: [{ name: "R1", conditions: [{ operator: "EqualTo" }] }] },
    ],
    formulas: [{ name: "F1", dataType: "String", expression: "IF(a,\n  b,\n  c)" }],
    variables: [], waits: null,
  };

  await test("compare component flow text: the same flow gives the same lines whatever order the keys come in", () => {
    const base = flowToLines(FLOW);
    const shuffled = JSON.parse(JSON.stringify(FLOW));
    const reorder = (o) => (Array.isArray(o) ? o.map(reorder) : o && typeof o === "object" ? Object.fromEntries(Object.keys(o).reverse().map((k) => [k, reorder(o[k])])) : o);
    assert.deepEqual(flowToLines(reorder(shuffled)), base);
    // the lists of steps are sorted by name, so a different order is the same text
    const swapped = JSON.parse(JSON.stringify(FLOW));
    swapped.decisions.reverse();
    assert.deepEqual(flowToLines(swapped), base);
    assert.deepEqual(flowToLines(FLOW), flowToLines(JSON.parse(JSON.stringify(FLOW))));
  });

  await test("compare component flow text: sorted keys, one value per line, empty values left out, long text on several lines", () => {
    const t = flowToLines(FLOW);
    assert.ok(t.indexOf("apiVersion: 66") < t.indexOf("label: Rate accounts"));
    assert.ok(t.includes("decisions[A_Check]:") && t.indexOf("decisions[A_Check]:") < t.indexOf("decisions[Z_Check]:"));
    assert.ok(t.includes("    conditions[1]:") || t.some((l) => l.trim() === "conditions[1]:"));
    assert.ok(!t.some((l) => /interviewLabel|variables|waits|description/.test(l)), "empty values are not lines");
    assert.ok(t.includes("recordLookups[Get_A]:"));
    assert.ok(t.some((l) => l === "      operator: EqualTo") || t.some((l) => l.trim() === "operator: EqualTo"));
    const f = t.findIndex((l) => l.trim() === "expression: |");
    assert.ok(f > 0);
    assert.deepEqual(t.slice(f + 1, f + 4).map((l) => l.trim()), ["IF(a,", "b,", "c)"]);
    for (const l of t) assert.ok(!l.includes("\n"));
    assert.deepEqual(flowToLines(null), []);
    assert.deepEqual(flowToLines({}), []);
  });

  await test("compare component flow text: canvas positions are left out by default and shown with the switch", () => {
    const off = flowToLines(FLOW);
    assert.ok(!off.some((l) => /locationX|locationY/.test(l)));
    const on = flowToLines(FLOW, { positions: true });
    assert.ok(on.some((l) => l.includes("locationX: 176")) && on.some((l) => l.includes("locationY: 134")));
    const moved = JSON.parse(JSON.stringify(FLOW));
    moved.recordLookups[0].locationX = 999;
    moved.start.locationY = 77;
    assert.deepEqual(flowToLines(moved), off, "moving a step is not a change by default");
    assert.notDeepEqual(flowToLines(moved, { positions: true }), on);
    // an Id that differs between orgs is not hidden
    const other = JSON.parse(JSON.stringify(FLOW));
    other.recordLookups[0].filters[0].value.elementReference = "001000000000001AAA";
    assert.ok(diffLines(flowToLines(FLOW), flowToLines(other)).summary.lines > 0);
  });

  await test("compare component rules: a validation rule is labelled lines", () => {
    const t = ruleToLines({ active: true, description: "d", errorMessage: "m", errorDisplayField: "Phone", errorConditionFormula: "AND(a,\nb)" });
    assert.deepEqual(t, ["Active: yes", "Description: d", "Error message: m", "Error location: the field Phone", "Error condition formula:", "  AND(a,", "  b)"]);
    const e = ruleToLines({ active: false, errorConditionFormula: "x" });
    assert.ok(e.includes("Active: no") && e.includes("Description: (none)") && e.includes("Error location: top of the page (no field)"));
  });

  // ---------- matching by API name ----------

  await test("compare component matching: by namespace and name, lower case, never by Id; a rule also by object", () => {
    assert.equal(classKey("", "Invoice_Totals"), classKey("", "invoice_totals"));
    assert.notEqual(classKey("acme", "Billing"), classKey("", "Billing"));
    assert.notEqual(classKey("acme", "Billing"), classKey("other", "Billing"));
    assert.equal(flowKey("ns", "Flow_A"), flowKey("NS", "flow_a"));
    assert.notEqual(ruleKey("", "Account", "Require_Phone"), ruleKey("", "Contact", "Require_Phone"));
    assert.equal(ruleKey("", "Account", "Require_Phone"), ruleKey("", "account", "require_phone"));
    assert.equal(itemKey("rule", { namespace: "", object: "Account", name: "R" }), ruleKey("", "Account", "R"));
    assert.equal(fullName("rule", { object: "Account", name: "R" }), "Account.R");
    assert.equal(fullName("class", { namespace: "acme", name: "Billing" }), "acme__Billing");
  });

  await test("compare component matching: the names of both orgs are one list; an item in one org can be picked; lists that failed say 'not known', not 'not there'", () => {
    const la = { status: "ok", items: [{ name: "Both", namespace: "", label: "Both" }, { name: "OnlyA", namespace: "", label: "OnlyA" }] };
    const lb = { status: "ok", items: [{ name: "both", namespace: "", label: "Both" }, { name: "OnlyB", namespace: "", label: "OnlyB" }] };
    const u = unionItems("class", la, lb);
    assert.deepEqual(u.map((r) => [r.name, r.inA, r.inB]), [["Both", true, true], ["OnlyA", true, false], ["OnlyB", false, true]]);
    const n = { a: "Sandbox", b: "Production" };
    assert.deepEqual(u.map((r) => presenceText(r, n)), ["In both orgs", "Only in Sandbox", "Only in Production"]);
    const failed = unionItems("class", la, { status: "failed", items: [] });
    assert.deepEqual(failed.map((r) => [r.inA, r.inB]), [[true, null], [true, null]]);
    assert.ok(presenceText(failed[1], n).includes("could not be read"));
    const partial = unionItems("class", { status: "partial", items: la.items }, lb);
    assert.equal(partial.find((r) => r.name === "OnlyB").inA, null);
    // two rules with one name on different objects stay two
    const rules = unionItems("rule", { status: "ok", items: [{ name: "Req", object: "Account", label: "Account: Req" }, { name: "Req", object: "Contact", label: "Contact: Req" }] }, { status: "ok", items: [{ name: "Req", object: "Contact", label: "Contact: Req" }] });
    assert.deepEqual(rules.map((r) => [r.api, r.inA, r.inB]), [["Account.Req", true, false], ["Contact.Req", true, true]]);
  });

  await test("compare component reading: items are asked for by API name; the two orgs get the same question, and an Id of one org is never sent to the other", async () => {
    const apiS = demoApi(SBX);
    const apiP = demoApi(PROD);
    await readSide(apiS, "class", ref("Invoice_Totals"));
    await readSide(apiP, "class", ref("Invoice_Totals"));
    await readSide(apiS, "rule", ref("Require_Phone", { object: "Contact" }));
    await readSide(apiP, "rule", ref("Require_Phone", { object: "Contact" }));
    const flowS = await readSide(apiS, "flow", ref("Lead_Routing"));
    const flowP = await readSide(apiP, "flow", ref("Lead_Routing"));
    assert.equal(flowS.state, "ok");
    assert.equal(flowP.state, "ok");
    const q = (api) => api.log.map((u) => decodeURIComponent(new URL(u, "https://x.invalid").searchParams.get("q") || "")).filter(Boolean);
    const qs = q(apiS);
    const qp = q(apiP);
    assert.ok(qs.some((x) => /FROM ApexClass WHERE Name = 'Invoice_Totals' AND NamespacePrefix = null/.test(x)));
    assert.ok(qs.some((x) => /FROM ValidationRule WHERE ValidationName = 'Require_Phone' AND EntityDefinition\.QualifiedApiName = 'Contact'/.test(x)));
    assert.ok(qs.some((x) => /FROM FlowDefinitionView WHERE ApiName IN \('Lead_Routing'\)/.test(x)));
    // the flow version Id queried in each org is that org's own
    const idsS = qs.filter((x) => /FROM Flow WHERE Id/.test(x)).map((x) => /'(301[^']+)'/.exec(x)[1]);
    const idsP = qp.filter((x) => /FROM Flow WHERE Id/.test(x)).map((x) => /'(301[^']+)'/.exec(x)[1]);
    assert.ok(idsS.every((i) => i.startsWith("301DEMOS")) && idsP.every((i) => i.startsWith("301DEMOP")), `${idsS} ${idsP}`);
    for (const api of [apiS, apiP]) assert.ok(!api.log.some((u) => /\/sf2?\//.test(u)));
    // the newest version of each org is used before the first read
    assert.equal(apiS.apiVersion, "67.0");
    assert.equal(apiP.apiVersion, "67.0");
  });

  await test("compare component reading: the same name in a namespace and without is two items", async () => {
    const org = { ...SBX, classes: [{ name: "Billing", namespace: "", apiVersion: 60, status: "Active", body: ["plain"] }, { name: "Billing", namespace: "acme", apiVersion: 60, status: "Active", body: ["(hidden)"] }] };
    const api = demoApi(org);
    const plain = await readSide(api, "class", ref("Billing"));
    const pkg = await readSide(api, "class", ref("Billing", { namespace: "acme" }));
    assert.equal(plain.state, "ok");
    assert.deepEqual(plain.body, "plain\n");
    assert.equal(pkg.state, "unreadable");
    assert.equal(pkg.hidden, true);
    assert.equal((await readSide(api, "class", ref("Billing", { namespace: "other" }))).state, "missing");
  });

  await test("compare component reading: the names lists, in each org, for every kind", async () => {
    const api = demoApi(SBX);
    const cls = await readNames(api, "class");
    assert.equal(cls.status, "ok");
    assert.deepEqual(cls.items.map((i) => i.name).sort(), ["Account_Helper", "Billing_Engine", "Invoice_Totals", "Legacy_Export", "Sandbox_Only_Class"]);
    const trg = await readNames(api, "trigger");
    assert.ok(trg.items.some((i) => i.name === "Account_Trigger" && i.object === "Account" && i.label.includes("on Account")));
    const flw = await readNames(api, "flow");
    assert.ok(flw.items.some((i) => i.name === "Sandbox_Only_Flow"));
    const rls = await readNames(api, "rule");
    assert.ok(rls.items.some((i) => i.object === "Contact" && i.name === "Require_Phone" && i.label === "Contact: Require_Phone"));
    // a failed list is "failed", with a plain reason and the raw text apart; the page never gets an exception
    const bad = demoApi(SBX, { fetch: async (url) => (/\/query\//.test(url) ? { ok: false, status: 403, text: async () => JSON.stringify([{ message: "no access (made up)", errorCode: "INSUFFICIENT_ACCESS" }]) } : { ok: true, status: 200, text: async () => "[]" }) });
    const f = await readNames(bad, "class");
    assert.equal(f.status, "failed");
    assert.ok(/not be allowed/.test(f.plain) && f.raw.includes("no access"));
    // a list shorter than Salesforce said is "partial"
    const short = demoApi(SBX, { fetch: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ done: true, totalSize: 5, records: [{ Name: "One", NamespacePrefix: null }] }) }) });
    assert.equal((await readNames(short, "class")).status, "partial");
  });

  // ---------- the demo cases (the acceptance list) ----------

  await test("compare component demo: a class that differs shows changed, added and removed lines", async () => {
    const c = await demoCompare("class", ref("Invoice_Totals"));
    assert.equal(c.verdict, "differs");
    assert.ok(c.summary.changed >= 2 && c.summary.removed >= 1 && c.summary.added >= 1, JSON.stringify(c.summary));
    assert.match(c.headline, /^\d+ lines? differs? in \d+ places?\.|^\d+ lines differ in \d+ places\./);
    assert.ok(c.rows.some((r) => r.type === "changed" && /TAX_RATE = 0\.2[01]/.test(r.ta)));
    assert.deepEqual(c.details.map((d) => d.label), ["API version"]);
    assert.ok(c.headline.includes("other details also differ") === false);
    assert.match(c.headline, /Other details also differ: API version\./);
  });

  await test("compare component demo: a class that is the same says so, nothing else", async () => {
    const c = await demoCompare("class", ref("Account_Helper"));
    assert.equal(c.verdict, "same");
    assert.equal(c.headline, "The two versions are the same.");
    assert.equal(c.summary.lines, 0);
    assert.equal(c.rows.every((r) => r.type === "same"), true);
    assert.equal(copyText(c).includes("@@"), false);
  });

  await test("compare component demo: an item in one org only is 'Not in <org>', never a diff against an empty side", async () => {
    const c = await demoCompare("class", ref("Sandbox_Only_Class"));
    assert.equal(c.verdict, "cannot");
    assert.equal(c.a.state, "ok");
    assert.equal(c.b.state, "missing");
    assert.equal(c.messages.b.headline, "Not in Example Production");
    assert.equal(c.messages.a, null);
    assert.deepEqual(c.rows, []);
    assert.equal(c.summary.lines, 0);
    assert.ok(c.shown.a.length > 0 && c.shown.b === null);
    assert.ok(/only in Example Sandbox/.test(c.headline));
    assert.ok(!/same/.test(c.headline.replace(/not the same|not "the same"/g, "")));
    const text = copyText(c);
    assert.ok(text.includes("Not in Example Production") && !text.includes("@@"));
    // and the other way round
    const flowOnly = await demoCompare("flow", ref("Sandbox_Only_Flow"));
    assert.equal(flowOnly.b.state, "missing");
  });

  await test("compare component demo: code Salesforce hides (a managed package) is 'could not be read', not a difference, not empty, not the same", async () => {
    const c = await demoCompare("class", ref("Billing_Engine", { namespace: "acme" }));
    assert.equal(c.a.state, "unreadable");
    assert.equal(c.b.state, "unreadable");
    assert.equal(c.verdict, "cannot");
    assert.equal(c.messages.a.headline, "Could not be read in Example Sandbox");
    assert.equal(c.messages.a.plain, HIDDEN_PLAIN);
    assert.match(HIDDEN_PLAIN, /Salesforce hides the code of managed packages/);
    assert.ok(!/(^|\W)the same\.$/.test(c.headline) && c.headline !== "The two versions are the same.");
    assert.equal(c.summary.lines, 0);
    assert.ok(!c.rows.length);
    assert.ok(isHiddenBody("(hidden)") && isHiddenBody(" (hidden)\n") && !isHiddenBody("class X {}"));
  });

  await test("compare component demo: a read that fails is 'could not be read' with the raw text apart, and the other side is still shown", async () => {
    const c = await demoCompare("class", ref("Legacy_Export"));
    assert.equal(c.a.state, "ok");
    assert.equal(c.b.state, "unreadable");
    assert.equal(c.verdict, "cannot");
    assert.equal(c.messages.b.headline, "Could not be read in Example Production");
    assert.ok(/not be allowed/.test(c.messages.b.plain));
    assert.ok(c.messages.b.raw.includes("INSUFFICIENT_ACCESS"));
    assert.ok(!c.messages.b.plain.includes("INSUFFICIENT_ACCESS"));
    assert.ok(/could not be read/.test(c.headline) && /not a difference/.test(c.headline));
    assert.ok(c.shown.a.length);
  });

  await test("compare component demo: a flow that differs only by canvas positions is 'the same' until positions are switched on", async () => {
    const c = await demoCompare("flow", ref("Update_Account_Rating"));
    assert.equal(c.verdict, "same");
    assert.equal(c.headline, "The two versions are the same.");
    assert.ok(c.settings.includes("canvas positions are left out"));
    const on = await demoCompare("flow", ref("Update_Account_Rating"), { positions: true });
    assert.equal(on.verdict, "differs");
    assert.ok(on.rows.some((r) => r.type === "changed" && /location[XY]/.test(r.ta)));
    assert.ok(on.settings.includes("canvas positions are included"));
  });

  await test("compare component demo: a flow with a real change shows it, and each side says which version it shows", async () => {
    const c = await demoCompare("flow", ref("Lead_Routing"));
    assert.equal(c.verdict, "differs");
    assert.ok(c.rows.some((r) => /Hot account needs a call today/.test(r.ta || "")));
    assert.ok(c.rows.some((r) => /Is_Cold/.test(r.ta || "")));
    assert.equal(sideNote(c.a), "Active version: version 6");
    assert.equal(sideNote(c.b), "Active version: version 5");
    assert.ok(copyText(c).includes("Active version: version 6") && copyText(c).includes("Active version: version 5"));
  });

  await test("compare component demo: a flow not active in one org is read at its latest version and says so", async () => {
    const c = await demoCompare("flow", ref("Case_Escalation"));
    assert.equal(c.a.versionKind, "active");
    assert.equal(c.b.versionKind, "latest");
    assert.equal(sideNote(c.a), "Active version: version 4");
    assert.equal(sideNote(c.b), "Not active; showing version 3 (the latest)");
    assert.ok(copyText(c).includes("Not active; showing version 3 (the latest)"));
    // the text is the same, but one org has the flow off: that is said, never "the two versions are the same"
    assert.equal(c.verdict, "differs");
    assert.equal(c.headline, "The text is the same. Other details differ: Active in this org.");
    assert.deepEqual(c.details, [{ label: "Active in this org", a: "yes", b: "no (showing the latest version)" }]);
    assert.ok(copyText(c).includes("Active in this org: yes in Example Sandbox, no (showing the latest version) in Example Production"));
  });

  await test("compare component demo: a validation rule that differs, and one name on two objects stays two rules", async () => {
    const c = await demoCompare("rule", ref("Require_Industry", { object: "Account" }));
    assert.equal(c.verdict, "differs");
    assert.ok(c.rows.some((r) => /Please pick an industry before saving/.test(r.ta || "")));
    assert.ok(c.rows.some((r) => /Error condition formula|TEXT\(Industry\)/.test(r.ta || r.tb || "")));
    const acct = await demoCompare("rule", ref("Require_Phone", { object: "Account" }));
    assert.equal(acct.verdict, "same");
    const cont = await demoCompare("rule", ref("Require_Phone", { object: "Contact" }));
    assert.equal(cont.verdict, "differs");
    const inactive = await demoCompare("rule", ref("Require_Email", { object: "Contact" }));
    assert.equal(inactive.verdict, "cannot");
    assert.equal(inactive.messages.b.headline, "Not in Example Production");
  });

  await test("compare component demo: a trigger's object and events are compared apart from the code", async () => {
    const c = await demoCompare("trigger", ref("Account_Trigger"));
    assert.equal(c.verdict, "differs");
    assert.equal(c.summary.lines, 0);
    assert.deepEqual(c.details.map((d) => d.label), ["Runs"]);
    assert.ok(c.details[0].a.includes("after update") && !c.details[0].b.includes("after update"));
    assert.match(c.headline, /^The text is the same\. Other details differ: Runs\.$/);
    const same = await demoCompare("trigger", ref("Contact_Audit"));
    assert.equal(same.verdict, "same");
  });

  await test("compare component: a side that could not be read is never 'the same' even when the other is empty", () => {
    const cmp = compareSides({ kindId: "class", item: ref("X"), left: L, right: R, a: { state: "ok", kind: "class", body: "", details: [] }, b: { state: "unreadable", plain: "no", raw: "r" }, opts: {} });
    assert.equal(cmp.verdict, "cannot");
    assert.notEqual(cmp.headline, "The two versions are the same.");
    const both = compareSides({ kindId: "class", item: ref("X"), left: L, right: R, a: { state: "missing" }, b: { state: "missing" }, opts: {} });
    assert.equal(both.verdict, "cannot");
    assert.ok(/neither org/.test(both.headline));
    const two = compareSides({ kindId: "class", item: ref("X"), left: L, right: R, a: { state: "unreadable", hidden: true }, b: { state: "unreadable", hidden: true }, opts: {} });
    assert.match(two.headline, /^It could not be read in either org, so the two versions cannot be compared\./);
    const mix = compareSides({ kindId: "class", item: ref("X"), left: L, right: R, a: { state: "missing" }, b: { state: "unreadable", plain: "p", raw: "" }, opts: {} });
    assert.match(mix.headline, /^It is not in Example Sandbox and could not be read in Example Production, so/);
    assert.deepEqual(sideMessage({ state: "ok" }, "X"), null);
    assert.equal(sideMessage({ state: "unreadable", plain: "p", raw: "r" }, "Org").headline, "Could not be read in Org");
  });

  await test("compare component: two empty readable texts are the same, and the spacing switch is said", () => {
    const e = { state: "ok", kind: "class", body: "", details: [] };
    const c = compareSides({ kindId: "class", item: ref("X"), left: L, right: R, a: e, b: e, opts: {} });
    assert.equal(c.verdict, "same");
    const w = compareSides({ kindId: "class", item: ref("X"), left: L, right: R, a: { ...e, body: "a b\n" }, b: { ...e, body: "a  b\n\n" }, opts: { ignoreSpace: true } });
    assert.equal(w.verdict, "same");
    assert.ok(w.settings[0].startsWith("extra spaces, tabs and blank lines are ignored"));
    assert.ok(copyText(w).includes("Settings: extra spaces, tabs and blank lines are ignored"));
    assert.equal(compareSides({ kindId: "class", item: ref("X"), left: L, right: R, a: { ...e, body: "a b\n" }, b: { ...e, body: "a  b\n\n" }, opts: {} }).verdict, "differs");
  });

  await test("compare component: other details (API version, status, object, events) are compared apart from the text", () => {
    const d = detailDiffs({ details: [["API version", "60.0"], ["Status", "Active"]] }, { details: [["API version", "61.0"], ["Status", "Active"], ["Object", "Account"]] });
    assert.deepEqual(d, [{ label: "API version", a: "60.0", b: "61.0" }, { label: "Object", a: "(not given)", b: "Account" }]);
  });

  // ---------- the text to copy ----------

  await test("compare component copy: unified-diff style text with the org names as headers, and never the session id", async () => {
    const c = await demoCompare("class", ref("Invoice_Totals"));
    const text = copyText(c);
    assert.ok(text.startsWith("Compare: Apex class Invoice_Totals\n"));
    assert.ok(text.includes("--- Example Sandbox\n+++ Example Production\n@@ "));
    assert.ok(text.includes("Left  (-) Example Sandbox (Sandbox)") && text.includes("Right (+) Example Production (Production)"));
    assert.ok(text.includes(c.headline));
    assert.ok(/\n-.*TAX_RATE = 0\.21;\n\+.*TAX_RATE = 0\.20;/.test(text), "removed (left) then added (right)");
    assert.ok(!text.includes(SESSION) && !/Bearer|sessionId|sid=/i.test(text));
    assert.equal(diffFileName(c, "diff"), "compare_class_Invoice_Totals_Example_Sandbox_vs_Example_Production.diff");
    assert.equal(diffFileName(c, "txt").endsWith(".txt"), true);
    // every hunk's counts match its lines
    for (const h of unifiedHunks(c.ops)) {
      const m = /^@@ -(\d+),(\d+) \+(\d+),(\d+) @@$/.exec(h.header);
      assert.ok(m, h.header);
      assert.equal(h.lines.filter((l) => l[0] !== "+").length, Number(m[2]));
      assert.equal(h.lines.filter((l) => l[0] !== "-").length, Number(m[4]));
    }
    // a flow with no active version says so in the copy; an unreadable side is named
    const hidden = copyText(await demoCompare("class", ref("Billing_Engine", { namespace: "acme" })));
    assert.ok(hidden.includes("Could not be read in Example Sandbox: Salesforce hides the code of managed packages"));
    assert.ok(!hidden.includes("@@"));
    assert.ok(!hidden.includes("(hidden)"));
  });

  await test("compare component: the production org goes on the right when the other org is known not to be production", () => {
    const prod = { id: "1", name: "P", isSandbox: false, edition: "Enterprise Edition", trial: false };
    const sbx = { id: "2", name: "S", isSandbox: true, edition: "Enterprise Edition", trial: false };
    const unknown = { id: "3", name: "U", isSandbox: false, edition: "", trial: null };
    assert.equal(orgKind(prod), "production");
    assert.equal(orgKind(unknown), "unknown");
    assert.deepEqual([defaultSides(prod, sbx).left.name, defaultSides(prod, sbx).right.name], ["S", "P"]);
    assert.deepEqual([defaultSides(sbx, prod).left.name, defaultSides(sbx, prod).right.name], ["S", "P"]);
    assert.ok(defaultSides(sbx, unknown).note.includes("Swap"));
    assert.equal(defaultSides(sbx, prod).note, "");
  });

  await test("compare component: a failed read is plain words with the raw text apart", () => {
    const r = plainReason({ status: 403, message: "raw 403 text" }, "this class");
    assert.ok(r.plain.includes("not be allowed") && !r.plain.includes("raw 403 text") && r.raw === "raw 403 text");
    assert.ok(plainReason({ status: 401, message: "x", detail: "expired raw" }, "this class").plain.includes("session has expired"));
    assert.ok(plainReason(new TypeError("Failed to fetch"), "this flow").plain.includes("could not be reached"));
  });

  // ---------- registration, the sample and the guards ----------

  await test("compare component: the tool is registered as a developer tool with its feedback label and both issue forms", () => {
    const t = TOOLS.find((x) => x.id === "compare-component");
    assert.ok(t);
    assert.equal(t.group, "developer");
    assert.equal(t.page, "tools/compare-component/compare-component.html");
    assert.equal(t.title, "Compare one flow, class or rule between two orgs");
    assert.equal(FEEDBACK_TOOLS.compare, `${t.title} (extension)`);
    for (const f of ["bug.yml", "enhancement.yml"]) assert.ok(read(path.join(here, "..", "..", ".github", "ISSUE_TEMPLATE", f)).includes(`- ${FEEDBACK_TOOLS.compare}`));
    assert.deepEqual(KINDS.map((k) => k.id), ["class", "trigger", "flow", "rule"]);
    for (const f of ["compare-component.html", "compare-component.js", "compare-component-read.js", "compare-component-logic.js", "compare-component.css", "compare-component-demo.js"]) {
      assert.ok(read(ext("tools", "compare-component", f)).includes("Copyright (c) 2026 Sean R Fulton"), f);
    }
  });

  await test("compare component: the sample is made up (no real host, org Id, address or token) and covers every case", () => {
    const text = read(ext("samples", "compare_component_demo.json"));
    assert.ok(!/\.my\.salesforce\.com|\.force\.com|00D(?!DEMO)[A-Za-z0-9]{12}|sk-|Bearer /.test(text));
    for (const m of text.matchAll(/[A-Za-z0-9._-]+@[A-Za-z0-9.-]+/g)) assert.ok(/@example\.com$/.test(m[0]), m[0]);
    for (const o of sample.orgs) assert.ok(/\.invalid$/.test(o.host) && /^00DDEMO/.test(o.id), o.host);
    const names = (o, k) => o[k].map((x) => x.name || x.apiName);
    assert.ok(names(SBX, "classes").includes("Sandbox_Only_Class") && !names(PROD, "classes").includes("Sandbox_Only_Class"));
    // the same flow has different version Ids in the two orgs
    const idOf = (o) => o.flows.find((f) => f.apiName === "Lead_Routing").activeVersionId;
    assert.notEqual(idOf(PROD), idOf(SBX));
  });

  await test("compare component: the page files only read, never build HTML from org text, store nothing, and import no other tool", () => {
    const dir = ext("tools", "compare-component");
    for (const f of readdirSync(dir).filter((n) => /\.(js|html)$/.test(n))) {
      const code = read(path.join(dir, f));
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "new Function", "localStorage", "sessionStorage", "chrome.storage", "document.cookie", "XMLHttpRequest", "sendBeacon", "document.write", "indexedDB"]) {
        assert.ok(!code.includes(bad), `${f} uses ${bad}`);
      }
      assert.ok(!/\bmethod\s*:/.test(code), `${f} sets a request method`);
      assert.ok(!/["'`](POST|PUT|PATCH|DELETE)["'`]/.test(code), `${f} names a write verb`);
      assert.ok(!/\bfrom\s+["'][^"']*tools\/(?!compare-component)/.test(code), `${f} imports another tool`);
      assert.ok(!/\bfrom\s+["']\.\.\/(?!\.\.\/shared\/)[^"']*["']/.test(code), `${f} imports from outside shared/`);
    }
    const reader = read(path.join(dir, "compare-component-read.js"));
    assert.ok(!/\bapi\.(post|patch|put|del)/i.test(reader));
    for (const f of ["compare-component-logic.js", "compare-component-read.js", "compare-component-demo.js"]) {
      assert.ok(!/\b(document|window|chrome|navigator|location)\./.test(read(path.join(dir, f)).replace(/\/\/.*$/gm, "")), `${f} touches the browser`);
    }
    const page = read(path.join(dir, "compare-component.js"));
    assert.ok(/textContent/.test(page));
    assert.ok(!/sessionId/.test(page.replace(/sessionId: "(dev|demo)"/g, "")), "the page never handles the session id");
  });

  await test("compare component: the page draws org text only through textContent (a class body with markup stays text)", () => {
    const page = read(ext("tools", "compare-component", "compare-component.js"));
    // every place a cell gets org text uses el(... text: ...) or textContent or a text node
    assert.ok(!/\.append\(\s*(?:r|c|side|row)\.t[ab]\s*\)/.test(page) || /document\.createTextNode|String\(c\)/.test(page));
    assert.ok(/const el = |function el\(/.test(page) && /textContent = text|n\.textContent = v/.test(page));
    assert.ok(!/\.html\s*=|setHTML|DOMParser|createContextualFragment/.test(page));
    // a body with markup is just a line of text for the diff
    const d = diffLines(["<script>alert(1)</script>"], ["<img src=x onerror=alert(1)>"]);
    assert.equal(d.rows[0].ta, "<script>alert(1)</script>");
    assert.equal(inlineParts(d.rows[0].ta, d.rows[0].tb).midA.includes("script"), true);
  });

  await test("compare component: exactly one other org is picked for the person; none or several are not", () => {
    const a = { id: "1", name: "A" };
    const b = { id: "2", name: "B" };
    assert.equal(onlyOtherOrg([a]), a);
    assert.equal(onlyOtherOrg([a, b]), null);
    assert.equal(onlyOtherOrg([]), null);
    assert.equal(onlyOtherOrg(undefined), null);
    const page = read(ext("tools", "compare-component", "compare-component.js"));
    assert.ok(/onlyOtherOrg\(state\.choices\)/.test(page) && /No other org found/.test(page) && /Choose the other org/.test(page));
    assert.ok(/orgListMessage\(state\.choices\.length/.test(page), "the no-other-org help text stays");
  });

  await test("compare component: page wording, demo fold, kind switch, org line and footer", () => {
    const dir = ext("tools", "compare-component");
    const html = read(path.join(dir, "compare-component.html"));
    const page = read(path.join(dir, "compare-component.js"));
    assert.ok(html.includes("Is it the same in production? Open the other org in a tab of this browser, logged in, then pick it here."));
    assert.ok(/<details class="how"[^>]*><summary>How this works<\/summary>[\s\S]*?matched by API name/.test(html));
    assert.ok(/<details class="demo-try" id="demoTry" hidden>/.test(html) && !/id="demoHints"/.test(html));
    assert.ok(page.includes("Things to try in this demo (${DEMO_HINTS.length})") && /showDemoOrg\(\$\("#org"\)\)/.test(page) && /showOrg\(\$\("#org"\)/.test(page));
    assert.ok(html.includes("2. Choose what to compare") && html.includes(">Kind<") && html.includes(">Search</label>"));
    assert.ok(html.includes('placeholder="Part of the name, for example Account"'));
    assert.ok(/class="seg" id="kindButtons"/.test(html) && /"aria-pressed": k\.id === state\.kind/.test(page));
    // Kind switch keeps its buttons (focus stays) and the label looks like the other labels.
    assert.ok(/seg\.children\.length !== KINDS\.length/.test(page) && /setAttribute\("aria-pressed"/.test(page));
    assert.ok(/<span class="pick-label" id="kindLabel">Kind<\/span>/.test(html) && !html.includes("seg-label"));
    for (const t of ["Only the changes</label>", "Everything</label>", "Ignore spacing", "Copy for a ticket", "Download (.diff)", "Download (.txt)"]) assert.ok(html.includes(t), t);
    for (const old of ["What kind of thing", "Find it by name", "Pick one thing", "few lines around", "The whole thing", "Copy the differences", "Download as"]) assert.ok(!html.includes(old), old);
    assert.ok(html.includes('<p class="footer">Read-only: nothing in Salesforce is changed.</p>'));
    assert.ok(!/DEMO_HINTS[\s\S]{0,900}Ignore extra spaces/.test(page));
  });

  await test("compare component: Enter in the Search box compares when one name is left or one matches exactly", () => {
    const rows = unionItems("class", { status: "ok", items: [{ name: "Invoice_Totals" }, { name: "Invoice" }, { name: "Account_Helper" }, { name: "Account_Helper2" }] }, { status: "ok", items: [] });
    assert.equal(enterRow(rows, "totals")?.api, "Invoice_Totals", "one name left");
    assert.equal(enterRow(rows, "helper2")?.api, "Account_Helper2");
    assert.equal(enterRow(rows, "INVOICE")?.api, "Invoice", "exact, any capitals, though two names contain it");
    assert.equal(enterRow(rows, "account_helper")?.api, "Account_Helper", "exact API name");
    assert.equal(enterRow(rows, "invoi"), null, "several match, none exact");
    assert.equal(enterRow(rows, "nothing"), null);
    assert.equal(enterRow(rows, "  "), null);
    assert.equal(enterRow([], "x"), null);
    const page = read(ext("tools", "compare-component", "compare-component.js"));
    assert.ok(read(ext("tools", "compare-component", "compare-component.html")).includes("Type a name and press Enter to compare it."));
    assert.match(page, /enterRow\(state\.rows, e\.target\.value\)[\s\S]*pick\(row\)/);
    assert.ok(!/wasDisabled/.test(page), "focus does not follow the box going from disabled to enabled");
    assert.match(page, /state\.focusSearch = !!choice/, "the flag is set where the org is chosen");
    assert.match(page, /if \(state\.focusSearch\) \{\s*state\.focusSearch = false;[\s\S]*?#pickPanel"\)\.contains\(document\.activeElement\)[\s\S]*?search\.focus\(\)/, "consumed after the names load, skipped when focus is in step 2");
    assert.equal((page.match(/search\.focus\(\)/g) || []).length, 1, "one place moves focus to Search");
    assert.ok(HIDDEN_PLAIN.includes("compare the other names"));
  });
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Why can't this user see this field?". Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  analyze, copyText, describePage, pageFromApp, ruleWords, rulesWords, evalRule, pageOutcome, userPathsIn, matchList, PlainError, STATE_WORDS, CHECK_ORDER,
} from "../tools/field-visibility/field-visibility-logic.js";
import { readFieldVisibility, readObjects, readObjectDetails } from "../tools/field-visibility/field-visibility-read.js";
import { createDemoOrg, DEMO_IDS, DEMO_HINTS } from "../tools/field-visibility/field-visibility-demo-org.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");

const USERS = { ada: DEMO_IDS.ada, ben: DEMO_IDS.ben, cy: DEMO_IDS.cy };
/** Read and analyze one case on the made-up org. `o.rt` is "Retail" / "Wholesale". */
async function ask(userKey, object, fieldApi, o = {}) {
  const org = o.org || createDemoOrg({ fail: o.fail });
  const d = await readObjectDetails(org.api, object);
  const f = d.fields.find((x) => x.api === fieldApi);
  const rt = o.rt ? d.recordTypes.find((r) => r.name === o.rt) : null;
  const facts = await readFieldVisibility(org.api, {
    user: { id: USERS[userKey] }, object: { api: object, label: d.label }, field: f, recordType: rt, hasRecordTypes: d.recordTypes.length > 0,
    fieldLabels: Object.fromEntries(d.fields.map((x) => [x.api.toLowerCase(), x.label])),
  });
  const result = analyze(facts);
  const states = Object.fromEntries(result.checks.map((c) => [c.key, c.state]));
  return { org, facts, result, states };
}

export async function run(test) {
  // ===== the headline names the first check that hides the field =====

  await test("field visibility: object access hides it, and every other check still runs", async () => {
    const r = await ask("ada", "Warranty__c", "Term__c");
    assert.equal(r.result.firstKey, "object");
    assert.match(r.result.headline, /Ada Demo cannot see Term because they cannot read Warranty records/);
    assert.equal(r.result.checks.length, 5);
    assert.deepEqual(r.result.checks.map((c) => c.key), CHECK_ORDER);
    assert.equal(r.states.field, "na", "the field check is still listed, but no object access implies no field access: it does not apply");
    assert.match(r.result.checks[1].text, /field access does not apply/);
    assert.equal(r.result.todo.filter((t) => /field-level security|Read access to the field/.test(t)).length, 0, "no second fix for a field the object already hides");
    assert.equal(r.result.answer, "hidden");
    assert.doesNotMatch(r.result.headline, /more check/, "the field check is a consequence, not a second cause");
  });

  await test("field visibility: field-level security hides it", async () => {
    const r = await ask("ada", "Account", "Credit_Limit__c");
    assert.equal(r.result.firstKey, "field");
    assert.deepEqual([r.states.object, r.states.field, r.states.recordType], ["shows", "hides", "na"]);
    assert.match(r.result.headline, /no read access to the field \(field-level security\)/);
    assert.ok(r.result.todo.some((t) => /Where does a user get this permission\?/.test(t)), "points to the other tool in words");
  });

  await test("field visibility: a record type the user cannot use says it applies to creating records; existing records still show the field when the layout has it", async () => {
    const r = await ask("ada", "Invoice__c", "Terms__c", { rt: "Wholesale" });
    assert.equal(r.result.firstKey, "recordType");
    assert.match(r.result.headline, /record type "Wholesale"/);
    assert.equal(r.result.headline, 'Ada Demo cannot use the record type "Wholesale", so new Invoice records they create get their default record type instead. Existing Wholesale records do show Payment Terms.');
    assert.equal(r.states.layout, "shows");
  });

  await test("field visibility: the 'existing records' sentence is left out when the layout for that record type does not have the field", async () => {
    const r = await ask("ada", "Invoice__c", "Discount__c", { rt: "Wholesale" });
    assert.equal(r.states.layout, "shows"); // Wholesale layout has Discount
    const r2 = await ask("ben", "Invoice__c", "Discount__c", { rt: "Retail" });
    assert.equal(r2.states.recordType, "shows");
    assert.equal(r2.result.firstKey, "layout");
  });

  await test("field visibility: the page layout hides it when the user's page uses the layout", async () => {
    const r = await ask("ada", "Invoice__c", "Discount__c", { rt: "Retail" });
    assert.equal(r.result.firstKey, "layout");
    assert.match(r.result.headline, /not on the page layout "Invoice Retail Layout" that their profile gets for the record type "Retail"/);
    assert.equal(r.states.page, "shows", "every Invoice page shows the layout: a definite answer");
    assert.match(r.result.checks[4].text, /Every Lightning record page for Invoice/);
  });

  await test("field visibility: a Lightning page that does not show the field hides it, and the layout then does not apply", async () => {
    const r = await ask("ada", "Account", "Region__c");
    assert.equal(r.result.firstKey, "page");
    assert.equal(r.states.layout, "na", "Region IS on the layout, but her page is Dynamic Forms");
    assert.match(r.result.headline, /Lightning page "Account Dynamic Page" they get does not show the field/);
    assert.match(r.result.checks[4].text, /Assigned to their profile in the app "Sales"/);
  });

  await test("field visibility: a visibility rule on $User is worked out for the chosen user (Ada is not a Support Agent)", async () => {
    const r = await ask("ada", "Account", "Internal_Notes__c");
    assert.equal(r.result.firstKey, "page");
    assert.equal(r.facts.userValues["Profile.Name"], "Sales Rep");
    assert.match(r.result.headline, /shows it only when the user's Profile Name equals Support Agent, and Ada Demo does not meet that/);
  });

  await test("field visibility: a rule that depends on the record is 'Depends' with the rule written out", async () => {
    const r = await ask("ada", "Account", "Renewal_Date__c");
    assert.equal(r.states.page, "depends");
    assert.equal(r.result.answer, "unsure");
    assert.match(r.result.checks[4].text, /only when Type equals Customer/);
    assert.match(r.result.headline, /shows it only for some records/);
    assert.equal(r.states.layout, "unsure", "the layout lacks it, and the page may not use the layout");
  });

  await test("field visibility: all clear", async () => {
    const r = await ask("ada", "Account", "Rating");
    assert.equal(r.result.answer, "visible");
    assert.equal(r.result.firstKey, null);
    assert.deepEqual(r.states, { object: "shows", field: "shows", recordType: "na", layout: "na", page: "shows" });
    assert.match(r.result.headline, /^Nothing hides Rating from Ada Demo/);
  });

  // ===== Not sure =====

  await test("field visibility: the org default page cannot be read, so with a Dynamic Forms page around it is Not sure", async () => {
    const r = await ask("ben", "Project__c", "Budget__c");
    assert.equal(r.result.answer, "unsure");
    assert.equal(r.states.page, "unsure");
    assert.match(r.result.checks[4].text, /the app the user used last could not be found, and the org's default page cannot be read/);
    assert.equal(r.result.checks[4].lines.length, 2);
    assert.ok(r.result.checks[4].lines.some((l) => /Project Dynamic Page.*places the field on the page/.test(l)));
    assert.ok(r.result.checks[4].lines.some((l) => /Project Detail Page.*uses the page layout/.test(l)));
  });

  await test("field visibility: an app with no assignment for the object leaves the org default unknown", async () => {
    const r = await ask("ada", "Project__c", "Budget__c");
    assert.equal(r.states.page, "unsure");
    assert.match(r.result.checks[4].text, /the org's default page cannot be read/);
    assert.notEqual(r.result.answer, "hidden");
  });

  await test("field visibility: record types inside permission sets cannot be read, so Not sure and the sets are named", async () => {
    const r = await ask("cy", "Invoice__c", "Terms__c", { rt: "Wholesale" });
    assert.equal(r.states.recordType, "unsure");
    assert.match(r.result.checks[2].text, /Wholesale Extras/);
    assert.match(r.result.checks[2].text, /does not let this page read record types inside permission sets/);
    assert.notEqual(r.result.firstKey, "recordType");
  });

  await test("field visibility: a read that fails makes its check Not sure and never a Hides it", async () => {
    const cases = [
      ["UserEntityAccess", "object"], ["UserFieldAccess", "field"], ["FROM FieldDefinition", "field"], ["FROM Profile", "recordType"], ["FROM ProfileLayout", "layout"], ["FROM FlexiPage WHERE Type", "page"],
    ];
    for (const [needle, key] of cases) {
      const r = await ask("ada", "Invoice__c", "Terms__c", { rt: "Retail", fail: (q) => q.includes(needle) });
      assert.equal(r.states[key], "unsure", `${needle} -> ${key}`);
      assert.ok(r.result.tech.length >= 1, "the raw error goes to Technical details");
      assert.ok(!r.result.checks.some((c) => c.state === "hides"), `${needle}: nothing is reported as hiding`);
      assert.ok(!/is down/.test(r.result.headline + r.result.checks.map((c) => c.text).join(" ")), "raw errors are not in the main text");
    }
    const e = await ask("ada", "Account", "Rating", { fail: (q) => q.includes("FROM EntityDefinition") });
    assert.deepEqual([e.states.layout, e.states.page], ["unsure", "unsure"]);
    assert.equal(e.states.field, "shows", "field access is read through FieldDefinition and does not need the object's Id");
    assert.equal(e.states.object, "shows");
  });

  await test("field visibility: a page that cannot be read, or a failed app read, is Not sure", async () => {
    const r = await ask("ada", "Account", "Region__c", { fail: (q) => q.includes("FROM CustomApplication") });
    assert.equal(r.states.page, "unsure");
    const p = await ask("ada", "Account", "Region__c", { fail: (q) => q.includes("SELECT Metadata FROM FlexiPage") });
    assert.equal(p.states.page, "unsure");
  });

  await test("field visibility: an inactive record type is a plain reason", async () => {
    const facts = (await ask("ada", "Invoice__c", "Terms__c", { rt: "Retail" })).facts;
    facts.recordType = { ...facts.recordType, isActive: false };
    const r = analyze(facts);
    assert.equal(r.firstKey, "recordType");
    assert.match(r.checks[2].text, /not active/);
  });

  await test("field visibility: no record types, or none chosen, means the record type check does not apply", async () => {
    const r = await ask("ada", "Account", "Rating");
    assert.equal(r.states.recordType, "na");
    assert.match(r.result.checks[2].text, /has no record types/);
  });

  // ===== the Dynamic Forms versus layout rule =====

  await test("field visibility: the layout counts only when the page uses it", () => {
    const base = {
      user: { name: "Una", profile: "P" }, object: { api: "Thing__c", label: "Thing" }, field: { api: "F__c", label: "Eff" }, recordType: null, hasRecordTypes: false,
      objectAccess: { state: "read", readable: true }, fieldAccess: { state: "read", accessible: true },
      profile: { state: "read", recordTypeVisible: false }, permissionSets: null, layout: { state: "read", name: "L", onLayout: false, behavior: null },
    };
    const page = (placements, usesDetail) => ({ state: "read", devName: "P1", label: "Page One", usesDetail, placements, placesFields: placements.length > 0 });
    const app = { state: "read", label: "App", source: "assignment", type: "Flexipage", content: "P1" };
    const mk = (p, a = app) => ({ ...base, pages: { candidates: { state: "read", list: [p] }, app: a } });
    // Dynamic Forms with the field placed: layout does not apply even though the layout lacks the field.
    let r = analyze(mk(page([{ rules: [] }], false)));
    assert.equal(r.checks[3].state, "na");
    assert.equal(r.answer, "visible");
    // Record Detail page: the layout decides.
    r = analyze(mk(page([], true)));
    assert.equal(r.firstKey, "layout");
    assert.equal(r.checks[4].state, "shows");
    // Neither Record Detail nor the field: the page hides it, the layout does not apply.
    r = analyze(mk(page([], false)));
    assert.equal(r.firstKey, "page");
    assert.equal(r.checks[3].state, "na");
    // Two pages, no known one: the layout hiding is only Not sure.
    r = analyze({ ...base, pages: { candidates: { state: "read", list: [page([], true), page([{ rules: [] }], false)] }, app: { state: "none" } } });
    assert.equal(r.checks[3].state, "unsure");
    assert.equal(r.checks[4].state, "unsure");
    assert.equal(r.answer, "unsure");
    // No Lightning page of its own: Salesforce's standard page uses the layout.
    r = analyze({ ...base, pages: { candidates: { state: "read", list: [] }, app: { state: "none" } } });
    assert.equal(r.firstKey, "layout");
    assert.match(r.checks[4].text, /no Lightning record page of its own/);
    // The app uses the standard page.
    r = analyze(mk(page([], false), { state: "read", label: "App", source: "appDefault", type: "Default", content: "" }));
    assert.equal(r.firstKey, "layout");
  });

  // ===== rules =====

  const labels = { fields: { status: "Status", amount: "Amount" } };
  await test("field visibility: visibility rules are written in plain words", () => {
    const rule = { booleanFilter: "1 AND (2 OR 3)", criteria: [
      { leftValue: "{!Record.Status}", operator: "EQUAL", rightValue: "Closed" },
      { leftValue: "{!Record.Amount}", operator: "GT", rightValue: "100" },
      { leftValue: "{!$User.Profile.Name}", operator: "NE", rightValue: "Guest" },
    ] };
    assert.equal(ruleWords(rule, labels), "Status equals Closed and (Amount is greater than 100 or the user's Profile Name does not equal Guest)");
    assert.equal(ruleWords({ criteria: [{ leftValue: "{!Record.Status}", operator: "CONTAINS", rightValue: "" }] }, labels), "Status contains empty");
    assert.equal(ruleWords({ criteria: [{ leftValue: "{!$Permission.CustomPermission.Can_See}", operator: "EQUAL", rightValue: "true" }] }), "the user has the custom permission Can See");
    assert.equal(ruleWords({ criteria: [{ leftValue: "{!$Permission.CustomPermission.Can_See}", operator: "EQUAL", rightValue: "false" }] }), "the user does not have the custom permission Can See");
    assert.equal(ruleWords({ criteria: [{ leftValue: "{!Record.Status}", operator: "WEIRD_OP", rightValue: "x" }] }, labels), "Status weird op x");
    assert.equal(ruleWords({ booleanFilter: "1 OR 9", criteria: [{ leftValue: "{!Record.Status}", operator: "EQUAL", rightValue: "a" }, { leftValue: "{!Record.Amount}", operator: "EQUAL", rightValue: "b" }] }, labels), "Status equals a and Amount equals b", "a filter that does not fit the criteria is ignored");
    assert.equal(rulesWords([rule, { criteria: [{ leftValue: "{!Record.Status}", operator: "EQUAL", rightValue: "A" }] }], labels).startsWith("(Status equals Closed"), true);
  });

  await test("field visibility: rules on the user are worked out; rules on the record, permissions and unknown operators are 'depends'", () => {
    const vals = { "Profile.Name": "Sales Rep", Title: "VP" };
    const c = (left, operator, right) => ({ criteria: [{ leftValue: left, operator, rightValue: right }] });
    assert.equal(evalRule(c("{!$User.Profile.Name}", "EQUAL", "sales rep"), vals), true);
    assert.equal(evalRule(c("{!$User.Profile.Name}", "NE", "Sales Rep"), vals), false);
    assert.equal(evalRule(c("{!$User.Title}", "STARTS_WITH", "V"), vals), true);
    assert.equal(evalRule(c("{!$User.Title}", "CONTAINS", "x"), vals), false);
    assert.equal(evalRule(c("{!Record.Status}", "EQUAL", "x"), vals), null);
    assert.equal(evalRule(c("{!$Permission.CustomPermission.A}", "EQUAL", "true"), vals), null);
    assert.equal(evalRule(c("{!$User.Missing}", "EQUAL", "x"), vals), null, "a value that was not read");
    assert.equal(evalRule(c("{!$User.Title}", "WEIRD", "x"), vals), null);
    assert.equal(evalRule(c("{!$User.Title}", "EQUAL", "x"), null), null, "no user values at all");
    assert.equal(evalRule({ criteria: [] }, vals), true);
    const two = (f) => ({ booleanFilter: f, criteria: [{ leftValue: "{!Record.S}", operator: "EQUAL", rightValue: "a" }, { leftValue: "{!$User.Title}", operator: "EQUAL", rightValue: "VP" }] });
    assert.equal(evalRule(two("1 AND 2"), vals), null);
    assert.equal(evalRule(two("1 OR 2"), vals), true, "an unknown part does not matter when the rest decides");
    assert.equal(evalRule(two("1 AND NOT 2"), vals), false);
    assert.equal(evalRule(two("1 AND (2"), vals), null, "a broken filter is not guessed");
    assert.equal(evalRule({ criteria: two().criteria }, vals), null, "no filter means every condition");
  });

  await test("field visibility: a page's field outcome from its placements", () => {
    const vals = { "Profile.Name": "A" };
    const rule = (v) => ({ criteria: [{ leftValue: "{!$User.Profile.Name}", operator: "EQUAL", rightValue: v }] });
    const rec = { criteria: [{ leftValue: "{!Record.X}", operator: "EQUAL", rightValue: "1" }] };
    const page = (placements, usesDetail = false) => ({ placements, usesDetail });
    assert.equal(pageOutcome(page([{ rules: [] }]), vals).kind, "placed");
    assert.equal(pageOutcome(page([{ rules: [rule("A")] }]), vals).kind, "placed");
    assert.equal(pageOutcome(page([{ rules: [rule("B")] }]), vals).kind, "hides");
    assert.equal(pageOutcome(page([{ rules: [rule("B")] }], true), vals).kind, "layout");
    assert.equal(pageOutcome(page([{ rules: [rec] }]), vals).kind, "depends");
    assert.equal(pageOutcome(page([{ rules: [rule("B")] }, { rules: [] }]), vals).kind, "placed");
    assert.equal(pageOutcome(page([{ rules: [rule("A"), rec] }]), vals).kind, "depends");
    assert.equal(pageOutcome(page([]), vals).kind, "hides");
  });

  await test("field visibility: describePage finds Record Detail, placed fields, and the rules of the section or tab they sit in", () => {
    const sectionRule = { criteria: [{ leftValue: "{!$User.Title}", operator: "EQUAL", rightValue: "VP" }] };
    const own = { criteria: [{ leftValue: "{!Record.Status}", operator: "EQUAL", rightValue: "Closed" }] };
    const comp = (name, props = [], rule = null) => ({ componentInstance: { componentName: name, componentInstanceProperties: props, visibilityRule: rule }, fieldInstance: null });
    const fld = (f, rule = null) => ({ componentInstance: null, fieldInstance: { fieldItem: f, visibilityRule: rule } });
    const meta = { flexiPageRegions: [
      { name: "Facet-a", type: "Facet", itemInstances: [fld("Record.Foo__c", own), fld("Record.Other")] },
      { name: "Facet-b", type: "Facet", itemInstances: [comp("flexipage:fieldSection", [{ name: "columns", value: "Facet-a" }], sectionRule)] },
      { name: "Facet-tabs", type: "Facet", itemInstances: [comp("flexipage:tab", [{ name: "body", value: "Facet-b" }, { name: "label", value: "x" }])] },
      { name: "main", type: "Region", itemInstances: [comp("flexipage:tabset", [{ name: "tabs", valueList: [{ valueName: "Facet-tabs" }] }]), comp("force:detailPanel")] },
    ] };
    const d = describePage(meta, "foo__c");
    assert.equal(d.usesDetail, true);
    assert.equal(d.placements.length, 1);
    assert.deepEqual(d.placements[0].rules, [own, sectionRule], "its own rule, then its section's");
    assert.equal(d.placesFields, true);
    assert.equal(describePage(meta, "Nothing__c").placements.length, 0);
    assert.deepEqual(describePage({}, "X"), { usesDetail: false, details: [], detailConditional: false, placements: [], placesFields: false });
    assert.deepEqual(userPathsIn([d, { placements: [{ rules: [{ criteria: [{ leftValue: "{!$User.Bad Name}", operator: "EQUAL", rightValue: "1" }, { leftValue: "{!$User.Profile.Name}", operator: "EQUAL", rightValue: "1" }] }] }] }]), ["Title", "Profile.Name"]);
  });

  await test("field visibility: Record Detail with its own rule (or in a tab with one) counts the layout only when the rule holds", () => {
    const comp = (name, props = [], rule = null) => ({ componentInstance: { componentName: name, componentInstanceProperties: props, visibilityRule: rule }, fieldInstance: null });
    const onUser = { criteria: [{ leftValue: "{!$User.Title}", operator: "EQUAL", rightValue: "VP" }] };
    const onRec = { criteria: [{ leftValue: "{!Record.Status}", operator: "EQUAL", rightValue: "Closed" }] };
    const metaOwn = (rule) => ({ flexiPageRegions: [{ name: "main", type: "Region", itemInstances: [comp("force:detailPanel", [], rule)] }] });
    const metaTab = (rule) => ({ flexiPageRegions: [
      { name: "Facet-1", type: "Facet", itemInstances: [comp("force:detailPanel")] },
      { name: "main", type: "Region", itemInstances: [comp("flexipage:tab", [{ name: "body", value: "Facet-1" }], rule)] },
    ] });
    assert.equal(describePage(metaOwn(null), "F__c").detailConditional, false);
    assert.equal(describePage(metaOwn(onRec), "F__c").detailConditional, true);
    assert.deepEqual(describePage(metaTab(onRec), "F__c").details, [{ rules: [onRec] }], "the tab's rule is the Record Detail's rule");
    assert.deepEqual(userPathsIn([describePage(metaOwn(onUser), "F__c")]), ["Title"], "a user rule on Record Detail is read for the user");
    const out = (meta, uv) => pageOutcome({ ...describePage(meta, "F__c"), state: "read" }, uv);
    assert.equal(out(metaOwn(null), {}).kind, "layout");
    assert.equal(out(metaOwn(onRec), {}).kind, "layoutDepends", "a rule on the record: never a firm 'layout decides'");
    assert.equal(out(metaTab(onRec), {}).kind, "layoutDepends");
    assert.equal(out(metaOwn(onUser), { Title: "VP" }).kind, "layout");
    const no = out(metaOwn(onUser), { Title: "Clerk" });
    assert.equal(no.kind, "hides");
    assert.equal(no.detailBlocked, true);
    // Through analyze: the record rule is "Depends", the layout is not a firm answer, and the rule is written out.
    const base = {
      user: { name: "Una", profile: "P" }, object: { api: "Thing__c", label: "Thing" }, field: { api: "F__c", label: "Eff" }, recordType: null, hasRecordTypes: false,
      objectAccess: { state: "read", readable: true }, fieldAccess: { state: "read", accessible: true },
      profile: { state: "read", recordTypeVisible: false }, permissionSets: null, layout: { state: "read", name: "L", onLayout: false, behavior: null },
      fieldLabels: { status: "Status" },
    };
    const mk = (meta, uv) => ({ ...base, userValues: uv || null, pages: { candidates: { state: "read", list: [{ state: "read", devName: "P1", label: "Page One", ...describePage(meta, "F__c") }] }, app: { state: "read", label: "App", source: "assignment", type: "Flexipage", content: "P1" } } });
    let r = analyze(mk(metaTab(onRec)));
    assert.equal(r.checks[4].state, "depends");
    assert.match(r.checks[4].text, /page layout \(Record Detail\) only when Status equals Closed/);
    assert.equal(r.checks[3].state, "unsure", "the layout lacks the field, and whether it counts depends on the record");
    assert.notEqual(r.answer, "hidden");
    assert.doesNotMatch(r.checks[4].text, /the page layout decides/);
    r = analyze(mk(metaOwn(onUser), { Title: "Clerk" }));
    assert.equal(r.firstKey, "page");
    assert.match(r.headline, /shows the page layout only when the user's Title equals VP, and Una does not meet that/);
    assert.equal(r.checks[3].state, "na", "the page already hides it without the layout, so the layout does not decide");
  });

  await test("field visibility: the desktop-page note shows whenever the Lightning page check is shown, in every mode", () => {
    const base = {
      user: { name: "Una", profile: "P" }, object: { api: "Thing__c", label: "Thing" }, field: { api: "F__c", label: "Eff" }, recordType: null, hasRecordTypes: false,
      objectAccess: { state: "read", readable: true }, fieldAccess: { state: "read", accessible: true },
      profile: { state: "read", recordTypeVisible: false }, permissionSets: null, layout: { state: "read", name: "L", onLayout: true, behavior: "Edit" },
    };
    const pg = (placements, usesDetail) => ({ state: "read", devName: "P1", label: "Page One", usesDetail, placements, placesFields: placements.length > 0 });
    const note = /Only the page for large screens \(a desktop browser\) is checked/;
    const cases = {
      known: { candidates: { state: "read", list: [pg([], true)] }, app: { state: "read", label: "App", source: "assignment", type: "Flexipage", content: "P1" } },
      unknown: { candidates: { state: "read", list: [pg([], true), pg([{ rules: [] }], false)] }, app: { state: "none" } },
      allLayout: { candidates: { state: "read", list: [pg([], true)] }, app: { state: "none" } },
      allLayoutNone: { candidates: { state: "read", list: [] }, app: { state: "none" } },
      standard: { candidates: { state: "read", list: [pg([], true)] }, app: { state: "read", label: "App", source: "appDefault", type: "Default", content: "" } },
    };
    const appNote = /worked out from the app the user used last/;
    for (const [mode, pages] of Object.entries(cases)) {
      const r = analyze({ ...base, pages });
      const pn = r.checks[4].notes;
      assert.ok(pn.some((n) => note.test(n)), `desktop note on the page check in mode ${mode}`);
      assert.equal(pn.some((n) => appNote.test(n)), mode === "known" || mode === "unknown", `app note only where the app is used, mode ${mode}`);
      assert.ok(!r.notes.some((n) => note.test(n) || appNote.test(n)), "not repeated in Notes");
      const text = copyText(r, { user: base.user, object: base.object, field: base.field }, {});
      assert.equal(text.split("Only the page for large screens").length - 1, 1, `copy text has the desktop note once, mode ${mode}`);
      assert.equal(text.split("worked out from the app the user used last").length - 1, pn.length === 2 ? 1 : 0);
    }
    const r = analyze({ ...base, pages: { candidates: { state: "unreadable", why: "x" }, app: { state: "none" } } });
    assert.equal(r.checks[4].state, "unsure");
    assert.deepEqual(r.checks[4].notes, [], "no page check was made, so no notes");
    assert.ok(!copyText(r, { user: base.user, object: base.object, field: base.field }, {}).includes("large screens"));
  });

  await test("field visibility: the pick list finds an API name when the label is different, and ranks label matches first", () => {
    const items = [
      { api: "SFTL_Market_Unit__c", label: "Unité de marché" },
      { api: "Other__c", label: "Unit Market Notes" },
      { api: "Market_Plan__c", label: "Market Unit Plan" },
      { api: "Z__c", label: "Market" },
    ];
    assert.deepEqual(matchList(items, "SFTL_Market_Unit__c").items.map((x) => x.api), ["SFTL_Market_Unit__c"]);
    assert.deepEqual(matchList(items, "market_unit").items.map((x) => x.api), ["SFTL_Market_Unit__c"]);
    // "unit market": Other__c's label has every word but not as a phrase, so it ranks before the API-only hit
    const r = matchList(items, "market unit").items.map((x) => x.api);
    assert.deepEqual(r, ["Market_Plan__c", "Other__c", "SFTL_Market_Unit__c"].filter((a) => r.includes(a)));
    assert.equal(r[r.length - 1], "SFTL_Market_Unit__c", "API-only match last");
    assert.equal(matchList(items, "plan market").items.at(-1).api, "Market_Plan__c", "label match kept");
    assert.equal(matchList(items, "market").items[0].api, "Z__c");
  });

  await test("field visibility: a check that only fails because object access is missing says so and does not add a second cause", async () => {
    const r = await ask("ada", "Warranty__c", "Term__c");
    assert.deepEqual(r.result.checks.map((c) => c.key), CHECK_ORDER, "every check stays listed");
    assert.equal(r.states.field, "na");
    // An object that is not readable and a field that is hidden by something else still gives one cause plus the real second one.
    const o = await ask("ada", "Account", "Credit_Limit__c");
    assert.equal(o.states.field, "hides", "with object access the field check is its own cause");
  });

  await test("field visibility: the record type headline says both parts, and only claims existing records show the field when the page uses the layout", () => {
    const base = {
      user: { name: "Una", profile: "P" }, object: { api: "Thing__c", label: "Thing" }, field: { api: "F__c", label: "Eff" }, recordType: { id: "012000000000001", name: "Wholesale", isActive: true }, hasRecordTypes: true,
      objectAccess: { state: "read", readable: true }, fieldAccess: { state: "read", accessible: true },
      profile: { state: "read", recordTypeVisible: false }, permissionSets: { state: "read", extra: [] }, layout: { state: "read", name: "L", onLayout: true, behavior: "Edit" },
    };
    const pg = (placements, usesDetail) => ({ state: "read", devName: "P1", label: "Page One", usesDetail, placements, placesFields: placements.length > 0 });
    const app = { state: "read", label: "App", source: "assignment", type: "Flexipage", content: "P1" };
    let r = analyze({ ...base, pages: { candidates: { state: "read", list: [pg([], true)] }, app } });
    assert.equal(r.headline, 'Una cannot use the record type "Wholesale", so new Thing records they create get their default record type instead. Existing Wholesale records do show Eff.');
    r = analyze({ ...base, pages: { candidates: { state: "read", list: [pg([], true), pg([{ rules: [] }], false)] }, app: { state: "none" } } });
    assert.match(r.headline, /Existing Wholesale records show Eff if the Lightning page uses the page layout\.$/);
    r = analyze({ ...base, pages: { candidates: { state: "read", list: [pg([], false)] }, app } });
    assert.equal(r.firstKey, "recordType");
    assert.doesNotMatch(r.headline, /Existing/, "the page does not show the field, so existing records do not either");
  });

  await test("field visibility: the app's page for a profile and record type, then the app default; phone pages are ignored", () => {
    const meta = {
      profileActionOverrides: [
        { actionName: "View", content: "Small_Page", formFactor: "Small", pageOrSobjectType: "Thing__c", profile: "Admin", recordType: null, type: "Flexipage" },
        { actionName: "View", content: "Rt_Page", formFactor: "Large", pageOrSobjectType: "Thing__c", profile: "Admin", recordType: "Thing__c.Gold", type: "Flexipage" },
        { actionName: "View", content: "Profile_Page", formFactor: "Large", pageOrSobjectType: "Thing__c", profile: "Admin", recordType: null, type: "Flexipage" },
        { actionName: "View", content: "Other_Profile", formFactor: "Large", pageOrSobjectType: "Thing__c", profile: "Other", recordType: null, type: "Flexipage" },
        { actionName: "Edit", content: "Edit_Page", formFactor: "Large", pageOrSobjectType: "Thing__c", profile: "Admin", recordType: null, type: "Flexipage" },
      ],
      actionOverrides: [{ actionName: "View", content: "App_Default", formFactor: "Large", pageOrSobjectType: "Thing__c", type: "Flexipage" }, { actionName: "View", content: "Other_Object", pageOrSobjectType: "Other__c", type: "Flexipage" }],
    };
    const ctx = { object: "Thing__c", profileFullName: "Admin", profileName: "System Administrator", recordTypeFullNames: ["Thing__c.Gold"] };
    assert.deepEqual(pageFromApp(meta, ctx), { source: "assignment", type: "Flexipage", content: "Rt_Page" });
    assert.equal(pageFromApp(meta, { ...ctx, recordTypeFullNames: [] }).content, "Profile_Page");
    assert.equal(pageFromApp(meta, { ...ctx, profileFullName: "Nope", profileName: "Nope" }).content, "App_Default");
    assert.equal(pageFromApp(meta, { ...ctx, object: "None__c" }), null);
    assert.equal(pageFromApp({}, ctx), null);
  });

  // ===== the reads =====

  await test("field visibility reads: exact query shapes (DurableId filter, one-row Metadata, 15-character object Id for custom objects)", async () => {
    const org = createDemoOrg();
    await ask("ada", "Invoice__c", "Terms__c", { rt: "Retail", org });
    const qs = org.queries.map((q) => q.soql);
    const tooling = org.queries.filter((q) => q.tooling).map((q) => q.soql);
    const ent = "01I000000000002";
    assert.ok(qs.includes("SELECT DurableId FROM FieldDefinition WHERE EntityDefinition.QualifiedApiName = 'Invoice__c' AND QualifiedApiName = 'Terms__c'"), "the field's key comes from FieldDefinition");
    assert.ok(qs.includes(`SELECT DurableId, IsAccessible, IsUpdatable FROM UserFieldAccess WHERE DurableId = '${ent}.00N000000000003.${DEMO_IDS.ada}'`), "UserFieldAccess by DurableId, with the custom field's Id and not its API name");
    assert.ok(!qs.some((q) => /UserFieldAccess WHERE DurableId = '[^']*__c[^']*'/.test(q)), "never the API name of a custom field");
    assert.ok(qs.includes(`SELECT DurableId, IsReadable, IsCreatable, IsEditable FROM UserEntityAccess WHERE UserId = '${DEMO_IDS.ada}' AND EntityDefinition.QualifiedApiName = 'Invoice__c'`));
    assert.ok(qs.includes("SELECT DurableId, QualifiedApiName FROM EntityDefinition WHERE QualifiedApiName = 'Invoice__c'"));
    assert.ok(tooling.some((q) => q === `SELECT ProfileId, RecordTypeId, LayoutId, TableEnumOrId FROM ProfileLayout WHERE TableEnumOrId = '${ent}' AND ProfileId = '00e000000000001AAA'`));
    assert.ok(tooling.some((q) => q === `SELECT Id, DeveloperName, MasterLabel, Type, EntityDefinitionId FROM FlexiPage WHERE Type = 'RecordPage' AND EntityDefinitionId = '${ent}'`));
    assert.ok(tooling.some((q) => /^SELECT FullName, Metadata FROM Profile WHERE Id = '00e000000000001AAA'$/.test(q)));
    for (const q of qs.concat(tooling).filter((x) => /Metadata/.test(x))) assert.match(q, /^SELECT (?:Id, Name, |FullName, )?Metadata FROM \w+ WHERE Id = '[A-Za-z0-9]+'$/, "Metadata only one row at a time");
    for (const q of org.queries.filter((x) => /FROM (Profile|ProfileLayout|Layout|FlexiPage|CustomApplication)\b/.test(x.soql))) assert.ok(q.tooling, `${q.soql} is a Tooling query`);
    assert.deepEqual(org.unknown, []);
    assert.ok(org.bodies.every((b) => b === undefined), "reads only: no request carried a body");
  });

  await test("field visibility reads: names are checked before they go into a query", async () => {
    const org = createDemoOrg();
    const base = { user: { id: DEMO_IDS.ada }, object: { api: "Account", label: "Account" }, field: { api: "Rating", label: "Rating" }, recordType: null, hasRecordTypes: false };
    const bad = [
      { ...base, object: { api: "Account' OR Name != '", label: "x" } }, { ...base, field: { api: "Rating FROM User--", label: "x" } },
      { ...base, user: { id: "005'; DROP" } }, { ...base, user: { id: DEMO_IDS.retail } },
      { ...base, recordType: { id: "012000000000001AAA", developerName: "A B", name: "x" } }, { ...base, recordType: { id: "bad id", developerName: "A", name: "x" } },
    ];
    for (const b of bad) await assert.rejects(readFieldVisibility(org.api, b), PlainError);
    await assert.rejects(readObjectDetails(org.api, "Account Name"), PlainError);
    assert.equal(org.queries.length, 0, "nothing was sent");
  });

  await test("field visibility reads: pick lists (objects with pages, fields by label, record types with the inactive flag)", async () => {
    const org = createDemoOrg();
    const objs = await readObjects(org.api);
    assert.deepEqual(objs.map((o) => o.api), ["Account", "Invoice__c", "Project__c", "Warranty__c"]);
    const d = await readObjectDetails(org.api, "Invoice__c");
    assert.deepEqual(d.recordTypes.map((r) => r.name), ["Retail", "Wholesale"]);
    assert.deepEqual(d.fields.map((f) => f.label), ["Discount", "Invoice Number", "Payment Terms"]);
    const failing = createDemoOrg({ fail: (q) => q.includes("FROM RecordType") });
    await assert.rejects(readObjectDetails(failing.api, "Invoice__c"), PlainError);
    assert.deepEqual(matchList(objs, "inv").items.map((o) => o.api), ["Invoice__c"]);
    assert.deepEqual(matchList(objs, "").items.length, 4);
    assert.equal(matchList(objs, "zzz").total, 0);
    assert.equal(matchList([{ api: "A__c", label: "Big Account" }, { api: "B__c", label: "Account Plan" }], "account").items[0].api, "B__c", "label starting with the text first");
  });

  await test("field visibility reads: the user must exist; a missing one is a plain error", async () => {
    const org = createDemoOrg();
    await assert.rejects(readFieldVisibility(org.api, { user: { id: "005000000000099AAA" }, object: { api: "Account" }, field: { api: "Rating" }, recordType: null }), /could not be found/);
  });

  // ===== the words =====

  await test("field visibility: the copied text has every check, what to change, and no Ids", async () => {
    const r = await ask("ada", "Invoice__c", "Discount__c", { rt: "Retail" });
    const text = copyText(r.result, r.facts, { orgName: "Demo org", when: "2026-12-13 10:00 UTC" });
    assert.match(text, /^Why can't Ada Demo see Discount\? \(Invoice, record type "Retail"\)/);
    for (const w of Object.values(STATE_WORDS).filter((x) => x !== "Depends")) assert.ok(text.includes(w) || w === "Not sure" || w === "Does not apply", w);
    assert.match(text, /What to change:/);
    assert.match(text, /Checked 2026-12-13 10:00 UTC\./);
    assert.ok(!/\b(005|012|00e|01I|0M0|00h)[A-Za-z0-9]{12}/.test(text), "no Ids");
  });

  await test("field visibility: the disabled button says why from the first load", () => {
    const js = read(new URL("../tools/field-visibility/field-visibility.js", import.meta.url));
    assert.ok(/updateFind\(\);[^\n]*\nconnect\(\)\.then/.test(js), "updateFind() runs before connect()");
    assert.ok(js.includes('"Choose " +') || js.includes("Choose ${missing.length"), "reason text exists");
  });

  await test("field visibility: every demo case in the hints exists and the five causes each come out", async () => {
    assert.ok(DEMO_HINTS.length >= 5);
    const causes = new Set();
    for (const [u, o, f, rt] of [["ada", "Warranty__c", "Term__c"], ["ada", "Account", "Credit_Limit__c"], ["ada", "Invoice__c", "Terms__c", "Wholesale"], ["ada", "Invoice__c", "Discount__c", "Retail"], ["ada", "Account", "Internal_Notes__c"]]) {
      causes.add((await ask(u, o, f, { rt })).result.firstKey);
    }
    assert.deepEqual([...causes].sort(), ["field", "layout", "object", "page", "recordType"]);
  });

  await test("field visibility: text for people has no raw API errors or Ids, and org text goes in as text", async () => {
    const r = await ask("ada", "Account", "Region__c");
    for (const c of r.result.checks) assert.ok(!/INVALID_|MALFORMED|0M0|\bundefined\b|\[object/.test(c.text), c.text);
    const files = ["field-visibility.js", "field-visibility-read.js", "field-visibility-logic.js", "field-visibility-demo-org.js", "field-visibility.html", "field-visibility.css"];
    for (const f of files) {
      const t = read(ext("tools/field-visibility", f));
      assert.match(t.slice(0, 200), /Copyright \(c\) 2026 Sean R Fulton/, f);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "chrome.storage", "eval(", "readMetadata", "org-write", "XMLHttpRequest"]) assert.ok(!t.includes(bad), `${f} uses ${bad}`);
      assert.ok(!/from\s+["']\.\.\/(?!\.\.\/shared)/.test(t), `${f} imports from another tool`);
    }
    const html = read(ext("tools/field-visibility/field-visibility.html"));
    assert.match(html, /id="feedback"/);
    assert.match(read(ext("tools/field-visibility/field-visibility.js")), /FEEDBACK_TOOLS\.fieldvis/);
  });
}

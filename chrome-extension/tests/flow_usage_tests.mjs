// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the "Where is it used?" page. Called from run_tests.mjs with its shared `test` function.
// Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { parseUrlContext, contextQuery, contextFromParams, pickByDeveloperName } from "../shared/urlcontext.js";
import {
  scanFlow, recordElements, elementsOf, idForms, looksLikeId, plainFlowType, buildResults, summaryLine, possibleTitle, csvRows, csvText, csvFileName, localStamp, startSearchNotes,
  hitText, versionWords, flowKey, startInfo, nameWithApi, uniqueSteps, stepLineText,
} from "../tools/flow-usage/flow-usage-scan.js";
import {
  groupOf, whenWords, compareRunOrder, runBand, runOrderWords, RUN_ORDER_RULE, noOrderBlockText, metaWords, entryConditions, pathWords, scheduleWords, buildObjectView, objectSummary, objectCsvRows, objectCsvText,
  objectCsvFileName, kindWords, OBJECT_CSV_HEADER,
} from "../tools/flow-usage/flow-usage-object.js";
import {
  kindLabel, displayName, normalizeRows, groupItems, splitFlows, placesModel, placesLines, ticketText, flowLists, placesCsvRows, withPlaces, standardText, failureText, capText, OBJECT_NOTE, missedHeading, LIST_LIMIT, versionsNote, unsupportedText,
} from "../tools/flow-usage/flow-usage-places.js";
import { splitApiName, customObjectQuery, customFieldQuery, dependencyQuery, labelQuery, covered, coverage, unreadResult, readPlaces } from "../tools/flow-usage/flow-usage-places-read.js";
import {
  PLACES, REASONS, coverageModel, textHeadline, coverageSummary, coverageLines, coverageTicketText, coverageCsvRows, withCoverage, statusText, flowCounts, fieldHeadline, fieldEmptyText, normalizeReaderResult, OTHER_LABEL,
} from "../tools/flow-usage/flow-usage-coverage.js";
import { READERS, runReaders } from "../tools/flow-usage/flow-usage-readers.js";
import { toCsv } from "../shared/csv.js";
import { readFlowList, NON_QUERYABLE_OBJECTS, pickableObjects, versionsToRead, readFlowVersion, readVersions, whyUnreadable, resolveContext } from "../tools/flow-usage/flow-usage-read.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const text = (...p) => readFileSync(ext(...p), "utf-8");
const sample = () => JSON.parse(text("samples", "flow_usage.json"));

// ---------- helpers ----------

const flt = (field, ref, s) => ({ field, operator: "EqualTo", value: ref ? { elementReference: ref } : { stringValue: s } });
const cond = (left, s) => ({ leftValueReference: left, operator: "EqualTo", rightValue: { stringValue: s } });
const decision = (name, conds) => ({ name, label: name, rules: [{ name: `${name}_r`, label: `${name} rule`, conditions: conds }] });
const T = (field, object = "Account") => ({ kind: "field", object, field });

/** A fake describe: Contact.Account -> Account, Account.Parent -> Account, Account.Owner -> User, Case.Owner -> User or Group. */
const DESCRIBES = {
  Account: { fields: [{ name: "Status__c" }, { name: "ParentId", relationshipName: "Parent", referenceTo: ["Account"] }, { name: "OwnerId", relationshipName: "Owner", referenceTo: ["User"] }],
    childRelationships: [{ relationshipName: "Contacts", childSObject: "Contact" }, { relationshipName: "Cases", childSObject: "Case" }] },
  Contact: { fields: [{ name: "Status__c" }, { name: "AccountId", relationshipName: "Account", referenceTo: ["Account"] }] },
  Case: { fields: [{ name: "AccountId", relationshipName: "Account", referenceTo: ["Account"] }, { name: "OwnerId", relationshipName: "Owner", referenceTo: ["User", "Group"] }] },
  User: { fields: [{ name: "Status__c" }] },
};
const describe = async (o) => DESCRIBES[o] || null;

const scan = (meta, target, d = describe) => scanFlow(meta, target, { describe: d });
const where = (hits) => hits.map((h) => `${h.kind}|${h.element}|${h.action}|${h.field}`);

/** Fake REST API: GET only; `routes` are [regex on the query, handler]. Counts calls, and the most in flight at once. */
function fakeApi(routes, log = []) {
  let inFlight = 0;
  log.maxInFlight = 0;
  const fetchImpl = async (url, opts = {}) => {
    inFlight++;
    log.maxInFlight = Math.max(log.maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 2));
    inFlight--;
    const u = new URL(url);
    const q = u.searchParams.get("q");
    log.push({ method: opts.method || "GET", tooling: /\/tooling\//.test(u.pathname), q, path: u.pathname });
    if (/\/sobjects\/$/.test(u.pathname)) return { ok: true, status: 200, text: async () => JSON.stringify({ sobjects: (routes.objects || []).map((name) => ({ name })) }) };
    const m = u.pathname.match(/\/sobjects\/(\w+)\/describe\/$/);
    if (m) return { ok: true, status: 200, text: async () => JSON.stringify(DESCRIBES[m[1]] || { fields: [] }) };
    if (/\/limits$/.test(u.pathname) && routes.limits) return { ok: true, status: 200, text: async () => JSON.stringify(routes.limits()) };
    const route = routes.find?.(([re]) => re.test(q));
    if (!route) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: `no route for ${q}`, errorCode: "TEST" }]) };
    const r = await route[1](q); // a route may hold its answer back
    if (r && r.fail) return { ok: false, status: r.status || 400, text: async () => JSON.stringify([{ message: r.fail, errorCode: r.code || "TEST" }]) };
    return { ok: true, status: 200, text: async () => JSON.stringify({ done: true, totalSize: r.length, records: r }) };
  };
  return new SfApi({ apiHost: "test.example.com", sessionId: "sid", fetchImpl });
}

export async function run(test) {
  // ---------- the address of the page ----------

  await test("flow urlcontext: Setup field page gives object and field (API names and Ids)", () => {
    const b = "https://acme.lightning.force.com";
    assert.deepEqual(parseUrlContext(`${b}/lightning/setup/ObjectManager/Account/FieldsAndRelationships/Status__c/view`), { object: "Account", field: "Status__c" });
    assert.deepEqual(parseUrlContext(`${b}/lightning/setup/ObjectManager/Widget__c/FieldsAndRelationships/00N000000000001AAA/view`), { object: "Widget__c", field: "00N000000000001AAA" });
    assert.deepEqual(parseUrlContext(`${b}/lightning/setup/ObjectManager/01I000000000001AAA/FieldsAndRelationships/00N000000000001/edit`), { object: "01I000000000001AAA", field: "00N000000000001" });
    assert.deepEqual(parseUrlContext(`${b}/lightning/setup/ObjectManager/ns__Thing__c/FieldsAndRelationships/ns__Size__c/view?x=1#top`), { object: "ns__Thing__c", field: "ns__Size__c" });
  });

  await test("flow urlcontext: object pages, record pages and list views give the object only", () => {
    const b = "https://acme.lightning.force.com";
    assert.deepEqual(parseUrlContext(`${b}/lightning/setup/ObjectManager/Account/FieldsAndRelationships/view`), { object: "Account", field: "" });
    assert.deepEqual(parseUrlContext(`${b}/lightning/setup/ObjectManager/Account/Details/view`), { object: "Account", field: "" });
    assert.deepEqual(parseUrlContext(`${b}/lightning/setup/ObjectManager/01I000000000001AAA/Details/view`), { object: "01I000000000001AAA", field: "" });
    assert.deepEqual(parseUrlContext(`${b}/lightning/r/Account/001000000000001AAA/view`), { object: "Account", field: "" });
    assert.deepEqual(parseUrlContext(`${b}/lightning/r/Widget__c/a00000000000001/related/Things__r/view`), { object: "Widget__c", field: "" });
    assert.deepEqual(parseUrlContext(`${b}/lightning/o/Contact/list?filterName=Recent`), { object: "Contact", field: "" });
    assert.deepEqual(parseUrlContext(`${b}/lightning/o/Contact/home`), { object: "Contact", field: "" });
  });

  await test("flow urlcontext: junk, other pages and odd input give null; the page address is never passed on", () => {
    for (const u of [undefined, null, "", "not a url", "https://x.example.com/", "https://x.example.com/lightning/page/home",
      "https://x.example.com/lightning/setup/ObjectManager/home", "https://x.example.com/lightning/setup/Users/home",
      "https://x.example.com/lightning/r/Account/not-an-id/view", "https://x.example.com/lightning/o/%E0%A4%A/list",
      "https://x.example.com/lightning/o/Bad Name!/list", "javascript:alert(1)"]) {
      assert.equal(parseUrlContext(u), null, String(u));
    }
    assert.equal(contextQuery(null), "");
    assert.equal(contextQuery({ object: "", field: "" }), "");
    assert.equal(contextQuery({ object: "Account", field: "" }), "object=Account");
    assert.equal(contextQuery({ object: "Account", field: "Status__c" }), "object=Account&field=Status__c");
    const p = new URLSearchParams("object=Account&field=Status__c&host=x");
    assert.deepEqual(contextFromParams(p), { object: "Account", field: "Status__c" });
    assert.deepEqual(contextFromParams(new URLSearchParams("object=<script>&field=a b")), { object: "", field: "" });
    assert.deepEqual(contextFromParams(new URLSearchParams("")), { object: "", field: "" });
  });

  await test("flow urlcontext: custom names are settled against the names the org has", () => {
    assert.equal(pickByDeveloperName(["Name", "Size__c", "Size__pc"], "", "Size"), "Size__c");
    assert.equal(pickByDeveloperName(["Name", "ns__Size__c"], "ns", "Size"), "ns__Size__c");
    assert.equal(pickByDeveloperName(["Name", "Thing__mdt", "Other__mdt"], "", "Thing"), "Thing__mdt");
    assert.equal(pickByDeveloperName(["Size__b", "Size__x"], "", "Size"), ""); // two fit, so none
    assert.equal(pickByDeveloperName(["Name"], "", "Size"), "");
  });

  // ---------- Ids ----------

  await test("flow ids: 15 and 18 character forms, and what looks like an Id", () => {
    assert.deepEqual(idForms("001000000000001"), ["001000000000001", "001000000000001AAA"]);
    assert.deepEqual(idForms("00100000000000A"), ["00100000000000A", "00100000000000AAAQ"]);
    assert.deepEqual(idForms("001000000000001AAA"), ["001000000000001AAA", "001000000000001"]);
    assert.deepEqual(idForms("hello"), ["hello"]);
    assert.ok(looksLikeId("001000000000001") && looksLikeId("a0B000000000001AAA"));
    assert.ok(!looksLikeId("Account_Status__c") && !looksLikeId("abcdefghijklmno") && !looksLikeId("") && !looksLikeId("00100000000000"));
  });

  // ---------- which object a name stands for ----------

  await test("flow scan: $Record and $Record__Prior stand for the start object; a different object is not a hit", async () => {
    const meta = {
      start: { object: "Account", triggerType: "RecordAfterSave", recordTriggerType: "Update" },
      decisions: [decision("D", [cond("$Record.Status__c", "x"), cond("$Record__Prior.status__C", "y")])],
    };
    const r = await scan(meta, T("Status__c"));
    assert.equal(r.hits.length, 1); // one step, one field: the two ways of writing it are kept together
    assert.deepEqual(r.hits[0].refs, ["$Record.Status__c", "$Record__Prior.status__C"]);
    assert.ok(r.hits.every((h) => h.confidence === "sure" && h.action === "checks" && h.kind === "Decision"));
    const other = await scan(meta, T("Status__c", "Contact")); // same field name on another object
    assert.equal(other.hits.length + other.possible.length, 0);
  });

  await test("flow scan: SObject variables, Process Builder current/old, and typed Get Records output", async () => {
    const meta = {
      variables: [{ name: "acct", dataType: "SObject", objectType: "Account" }, { name: "myVariable_current", dataType: "SObject", objectType: "Account" },
        { name: "myVariable_old", dataType: "SObject", objectType: "Account" }, { name: "con", dataType: "SObject", objectType: "Contact" }],
      recordLookups: [{ name: "Get_Acc", label: "Get Acc", object: "Account", storeOutputAutomatically: true }],
      formulas: [{ name: "f", expression: "{!myVariable_current.Status__c} <> {!myVariable_old.Status__c}" }],
      textTemplates: [{ name: "t", text: "{!Get_Acc.Status__c} and {!con.Status__c}" }],
      assignments: [{ name: "A", label: "A", assignmentItems: [{ assignToReference: "acct.Status__c", operator: "Assign", value: { stringValue: "x" } }] }],
    };
    const r = await scan(meta, T("Status__c"));
    assert.deepEqual(where(r.hits).sort(), [
      "Assignment|A|sets|Status__c", "Formula|f|uses|Status__c", "Text template|t|uses|Status__c",
    ].sort());
    assert.deepEqual(r.hits.find((h) => h.element === "f").refs, ["myVariable_current.Status__c", "myVariable_old.Status__c"]);
    const contact = await scan(meta, T("Status__c", "Contact"));
    assert.deepEqual(where(contact.hits), ["Text template|t|uses|Status__c"]);
  });

  await test("flow scan: loops (and filter steps) take the type of their collection; Get Records without automatic output is not a name", async () => {
    const meta = {
      recordLookups: [{ name: "Get_Cons", label: "Get", object: "Contact", storeOutputAutomatically: true }, { name: "Get_Manual", label: "Get", object: "Account", outputAssignments: [{ field: "Status__c", assignToReference: "v" }] }],
      loops: [{ name: "Loop_Cons", label: "Loop", collectionReference: "Get_Cons" }],
      collectionProcessors: [{ name: "Filter_Cons", label: "Filter", collectionReference: "Get_Cons", assignNextValueToReference: "currentItem_Filter", conditions: [cond("currentItem_Filter.Status__c", "x")] }],
      textTemplates: [{ name: "t", text: "{!Loop_Cons.Status__c}" }, { name: "u", text: "{!Get_Manual.Status__c}" }],
    };
    const contact = await scan(meta, T("Status__c", "Contact"));
    assert.deepEqual(where(contact.hits).sort(), ["Collection step|Filter_Cons|checks|Status__c", "Text template|t|uses|Status__c"]);
    const account = await scan(meta, T("Status__c", "Account"));
    // The manual lookup names the field in its output list (sure); it has no variable of its own, so "Get_Manual.Status__c" is not a record
    assert.deepEqual(where(account.hits), ["Get Records|Get_Manual|uses|Status__c"]);
    assert.equal(account.possible.length, 0);
  });

  await test("flow scan: relationship paths are followed with describe; polymorphic or unfollowable paths are possible", async () => {
    const meta = {
      start: { object: "Contact" },
      textTemplates: [
        { name: "a", text: "{!$Record.Account.Status__c}" }, // Contact -> Account: sure
        { name: "b", text: "{!$Record.Account.Parent.Status__c}" }, // two steps: sure
        { name: "c", text: "{!$Record.Status__c}" }, // Contact's own field: not Account
        { name: "d", text: "{!$Record.Mystery__r.Status__c}" }, // cannot be followed: possible
      ],
    };
    const r = await scan(meta, T("Status__c"));
    assert.deepEqual(where(r.hits).sort(), ["Text template|a|uses|Status__c", "Text template|b|uses|Status__c"]);
    assert.deepEqual(where(r.possible), ["Text template|d|uses|Status__c"]);
    assert.equal(r.hits[0].ref, "$Record.Account.Status__c");

    const caseMeta = { start: { object: "Case" }, textTemplates: [{ name: "o", text: "{!$Record.Owner.Status__c}" }] };
    const poly = await scan(caseMeta, T("Status__c", "User")); // Owner is a User or a Group
    assert.deepEqual(where(poly.possible), ["Text template|o|uses|Status__c"]);
    assert.equal(poly.hits.length, 0);
    const notPoly = await scan(caseMeta, T("Status__c", "Account")); // Owner is never an Account: no hit at all
    assert.equal(notPoly.hits.length + notPoly.possible.length, 0);

    // A polymorphic relationship pinned to one type ("Owner:User") is followed as that type.
    const pinned = { start: { object: "Case" }, textTemplates: [{ name: "p", text: "{!$Record.Owner:User.Status__c}" }, { name: "q", text: "{!$Record.Owner:Group.Status__c}" }] };
    assert.deepEqual(where((await scan(pinned, T("Status__c", "User"))).hits), ["Text template|p|uses|Status__c"]);
    assert.equal((await scan(pinned, T("Status__c", "Account"))).hits.length, 0);

    const noDescribe = await scan(meta, T("Status__c"), async () => { throw new Error("denied"); });
    assert.equal(noDescribe.hits.length, 0);
    assert.equal(noDescribe.possible.length, 4 - 1); // a, b and d cannot be followed; c is Contact's own field and stays out
  });

  await test("flow scan: names that cannot be tied to an object are possible; $Flow, $Label and plain names are not hits", async () => {
    const meta = {
      variables: [{ name: "anyRecord", dataType: "SObject" }, { name: "txt", dataType: "String" }],
      textTemplates: [{ name: "a", text: "{!anyRecord.Status__c} {!txt.Status__c} {!$Flow.Status__c} {!$Label.Status__c} {!mystery.Status__c}" }],
      screens: [{ name: "S", label: "S", fields: [{ name: "Input1", fieldType: "InputField", defaultValue: "{!Input1.Status__c}" }] }],
    };
    const r = await scan(meta, T("Status__c"));
    assert.equal(r.hits.length, 0);
    assert.deepEqual(r.possible.map((h) => h.refs.slice().sort()), [["anyRecord.Status__c", "mystery.Status__c"]]);
    // A flow with no start object: $Record cannot be tied to anything.
    const screenFlow = await scan({ textTemplates: [{ name: "a", text: "{!$Record.Status__c}" }] }, T("Status__c"));
    assert.equal(screenFlow.possible.length, 1);
  });

  // ---------- records that come out of a screen component, an action or a subflow (issue #366) ----------

  const refs = (list) => list.flatMap((h) => h.refs).sort();
  const component = (name, extra = {}) => ({ name, fieldType: "ComponentInstance", extensionName: "c:recordPicker", storeOutputAutomatically: true, ...extra });
  const dataTable = (object, name = "DataTable1") => component(name, { extensionName: "flowruntime:datatable", dataTypeMappings: [{ typeName: "T", typeValue: object }] });
  const screen = (...fields) => ({ name: "S", label: "S", fields });
  const shows = (...r) => [{ name: "t", text: r.map((x) => `{!${x}}`).join(" ") }];

  await test("flow scan: a field behind a screen component output is possible, also from a component inside a section", async () => {
    const meta = {
      screens: [screen({ name: "Sec", fieldType: "RegionContainer", fields: [{ name: "Col", fieldType: "Region", fields: [component("Nested")] }] },
        component("Picker"), { name: "NoType", fieldType: "ComponentInstance" }, { name: "Choice", fieldType: "ComponentChoice", extensionName: "c:tiles" })],
      textTemplates: shows("Nested.record.Status__c", "Picker.record.Status__c", "NoType.record.Status__c", "Choice.record.Status__c"),
      assignments: [{ name: "A", label: "A", assignmentItems: [{ assignToReference: "v", operator: "Assign", value: { elementReference: "Picker.record.Status__c" } }] }],
      decisions: [decision("D", [cond("Picker.record.Status__c", "x")])],
    };
    const r = await scan(meta, T("Status__c"));
    assert.equal(r.hits.length, 0);
    assert.deepEqual(where(r.possible).sort(), ["Assignment|A|uses|Status__c", "Decision|D|checks|Status__c", "Text template|t|uses|Status__c"]);
    assert.deepEqual(refs(r.possible.filter((h) => h.element === "t")),
      ["Choice.record.Status__c", "Nested.record.Status__c", "NoType.record.Status__c", "Picker.record.Status__c"]);
  });

  await test("flow scan: a field behind an action output is possible", async () => {
    const meta = {
      actionCalls: [{ name: "Apex_Action", label: "Apex", actionType: "apex", storeOutputAutomatically: true }],
      textTemplates: shows("Apex_Action.outputRecord.Status__c"),
      recordCreates: [{ name: "C", label: "C", object: "Case", inputAssignments: [flt("Subject", "Apex_Action.outputRecords[0].Status__c")] }],
    };
    const r = await scan(meta, T("Status__c"));
    assert.equal(r.hits.length, 0);
    assert.deepEqual(where(r.possible).sort(), ["Create Records|C|uses|Status__c", "Text template|t|uses|Status__c"]);
  });

  await test("flow scan: a field behind a subflow output is possible", async () => {
    const meta = {
      subflows: [{ name: "Sub1", label: "Sub1", flowName: "Other", storeOutputAutomatically: true }],
      textTemplates: shows("Sub1.outAccount.Status__c"),
      decisions: [decision("D", [cond("Sub1.outAccount.Parent.Status__c", "x")])],
    };
    const r = await scan(meta, T("Status__c"));
    assert.equal(r.hits.length, 0);
    assert.deepEqual(where(r.possible).sort(), ["Decision|D|checks|Status__c", "Text template|t|uses|Status__c"]);
    assert.equal((await scan(meta, T("Other__c"))).possible.length, 0);
  });

  await test("flow scan: a data table's selected rows are of its object, also through relationships", async () => {
    const meta = {
      screens: [screen({ name: "Sec", fieldType: "RegionContainer", fields: [dataTable("Account")] }),
        { name: "S2", label: "S2", fields: [{ name: "Show", fieldType: "DisplayText", fieldText: "{!DataTable1.firstSelectedRow.Status__c} {!DataTable1.firstSelectedRow.Owner.Status__c}" }] }],
      textTemplates: shows("DataTable1.selectedRows[0].Parent.Status__c"),
      decisions: [decision("D", [cond("datatable1.FirstSelectedRow.status__c", "x")])],
    };
    const account = await scan(meta, T("Status__c"));
    assert.deepEqual(where(account.hits).sort(), ["Decision|D|checks|status__c", "Screen|S2|uses|Status__c", "Text template|t|uses|Status__c"]);
    assert.ok(account.hits.every((h) => h.confidence === "sure"));
    assert.equal(account.possible.length, 0);
    const user = await scan(meta, T("Status__c", "User")); // through Owner
    assert.deepEqual(refs(user.hits), ["DataTable1.firstSelectedRow.Owner.Status__c"]);
    assert.equal(user.possible.length, 0);
  });

  await test("flow scan: a data table of another object is not listed, unless a step cannot be followed", async () => {
    const meta = { screens: [screen(dataTable("Contact"))], textTemplates: shows("DataTable1.firstSelectedRow.Status__c", "DataTable1.selectedRows.Status__c") };
    const other = await scan(meta, T("Status__c"));
    assert.equal(other.hits.length + other.possible.length, 0);
    assert.equal((await scan(meta, T("Status__c", "Contact"))).hits.length, 1);
    const unknownStep = await scan({ ...meta, textTemplates: shows("DataTable1.firstSelectedRow.Mystery__r.Status__c") }, T("Status__c"));
    assert.equal(unknownStep.hits.length, 0);
    assert.equal(unknownStep.possible.length, 1);
  });

  await test("flow scan: any other data table output, or a data table with no object, is possible", async () => {
    const meta = {
      screens: [screen(dataTable("Contact"), component("Untyped", { extensionName: "flowruntime:datatable", dataTypeMappings: null }))],
      textTemplates: shows("DataTable1.someOtherOutput.Status__c", "Untyped.firstSelectedRow.Status__c"),
    };
    const r = await scan(meta, T("Status__c"));
    assert.equal(r.hits.length, 0);
    assert.deepEqual(refs(r.possible), ["DataTable1.someOtherOutput.Status__c", "Untyped.firstSelectedRow.Status__c"]);
  });

  await test("flow scan: a two-part output name, and a plain screen input, are still not listed", async () => {
    const meta = {
      screens: [screen(component("Picker"), dataTable("Account"), { name: "Input1", fieldType: "InputField" })],
      actionCalls: [{ name: "Apex_Action", label: "Apex", actionType: "apex" }],
      subflows: [{ name: "Sub1", label: "Sub1", flowName: "Other" }],
      textTemplates: shows("Picker.Status__c", "DataTable1.Status__c", "Apex_Action.Status__c", "Sub1.Status__c", "Input1.value.Status__c"),
    };
    const r = await scan(meta, T("Status__c"));
    assert.equal(r.hits.length + r.possible.length, 0);
  });

  await test("flow scan: $Setup, $User and bracketed list references", async () => {
    const meta = {
      start: { object: "Account", filterFormula: "{!$Setup.Bypass__c.Flag__c}" },
      variables: [{ name: "cons", dataType: "SObject", objectType: "Contact" }],
      textTemplates: [{ name: "t", text: "{!$User.Status__c} {!cons[0].Status__c} {!cons[$EachItem].Status__c}" }],
    };
    assert.equal((await scan(meta, T("Flag__c", "Bypass__c"))).hits[0].action, "checks");
    assert.equal((await scan(meta, T("Status__c", "User"))).hits.length, 1);
    assert.equal((await scan(meta, T("Status__c", "Contact"))).hits.length, 1); // [0] and [$EachItem] are the same place
    assert.equal((await scan(meta, T("Flag__c", "Other__c"))).hits.length, 0);
  });

  // ---------- each element kind ----------

  await test("flow scan: record elements - get, create, update, delete, start, choice set, transform, custom error", async () => {
    const meta = {
      start: { object: "Account", filters: [flt("Status__c", null, "A")], scheduledPaths: [{ name: "p", label: "Later", recordField: "Status__c" }] },
      recordLookups: [{ name: "G", label: "G", object: "Account", filters: [flt("Status__c", null, "x")], queriedFields: ["Name", "status__c"], sortField: "Status__c" }],
      recordCreates: [{ name: "C", label: "C", object: "Account", inputAssignments: [flt("Status__c", null, "x")] }],
      recordUpdates: [{ name: "U", label: "U", object: "Account", filters: [flt("Status__c", null, "x")], inputAssignments: [flt("Status__c", null, "y")] }],
      recordDeletes: [{ name: "X", label: "X", object: "Account", filters: [flt("Status__c", null, "gone")] }],
      dynamicChoiceSets: [{ name: "Ch", label: "Ch", object: "Account", displayField: "Status__c", valueField: "Id", filters: [flt("Status__c", null, "x")], picklistObject: "Contact", picklistField: "Status__c" }],
      transforms: [{ name: "Tr", label: "Tr", objectType: "Account", transformValues: [{ transformValueActions: [{ outputFieldApiName: "Status__c", value: { stringValue: "z" } }] }] }],
      customErrors: [{ name: "Ce", label: "Ce", customErrorMessages: [{ fieldSelection: "Status__c", errorMessage: "no" }] }],
    };
    const r = await scan(meta, T("Status__c"));
    const w = where(r.hits).map((x) => x.toLowerCase());
    for (const x of [
      "Start|Start|checks|Status__c", "Start|Start|uses|Status__c", "Get Records|G|checks|Status__c", "Get Records|G|uses|Status__c",
      "Create Records|C|sets|Status__c", "Update Records|U|checks|Status__c", "Update Records|U|sets|Status__c", "Delete Records|X|checks|Status__c",
      "Choice set|Ch|uses|Status__c", "Choice set|Ch|checks|Status__c", "Transform|Tr|sets|Status__c", "Custom error|Ce|uses|Status__c",
    ].map((x) => x.toLowerCase())) assert.ok(w.includes(x), `missing ${x} in ${w.join(", ")}`);
    // The choice set's picklist is on Contact, so it counts for Contact.Status__c, and only that one.
    const c = await scan(meta, T("Status__c", "Contact"));
    assert.deepEqual(where(c.hits), ["Choice set|Ch|uses|Status__c"]);
    // a record update that names an object nothing else uses
    assert.ok(r.hits.find((h) => h.element === "Start" && h.part === "Later"));
  });

  await test("flow scan: sets, checks and uses", async () => {
    const meta = {
      start: { object: "Account", filterFormula: "{!$Record.Status__c} = 'x'" },
      assignments: [{ name: "A", label: "A", assignmentItems: [{ assignToReference: "$Record.Status__c", operator: "Assign", value: { elementReference: "$Record.Name" } }] }],
      decisions: [decision("D", [cond("$Record.Status__c", "x")])],
      actionCalls: [{ name: "Act", label: "Act", actionType: "emailSimple", inputParameters: [{ name: "emailBody", value: { elementReference: "$Record.Status__c" } }] }],
      waits: [{ name: "W", label: "W", waitEvents: [{ name: "ev", label: "Event", conditions: [cond("$Record.Status__c", "x")] }] }],
      subflows: [{ name: "Sub", label: "Sub", flowName: "Other", inputAssignments: [{ name: "status", value: { elementReference: "$Record.Status__c" } }] }],
      screens: [{ name: "Scr", label: "Scr", fields: [{ name: "Ft", fieldText: "Now {!$Record.Status__c}" }] }],
      formulas: [{ name: "F", expression: "TEXT({!$Record.Status__c})" }],
      choices: [{ name: "Cho", choiceText: "{!$Record.Status__c}" }],
      loops: [{ name: "Lp", label: "Lp", collectionReference: "$Record.Status__c" }],
    };
    const r = await scan(meta, T("Status__c"));
    const get = (el) => r.hits.filter((h) => h.element === el).map((h) => h.action);
    assert.deepEqual(get("Start"), ["checks"]);
    assert.deepEqual(get("A"), ["sets"]);
    assert.deepEqual(get("D"), ["checks"]);
    assert.deepEqual(get("Act"), ["uses"]);
    assert.deepEqual(get("W"), ["checks"]);
    assert.deepEqual(get("Sub"), ["uses"]);
    assert.deepEqual(get("Scr"), ["uses"]);
    assert.deepEqual(get("F"), ["uses"]);
    assert.deepEqual(get("Cho"), ["uses"]);
    assert.equal(r.hits.find((h) => h.element === "Act").kind, "Send Email");
    assert.equal(r.hits.find((h) => h.element === "Scr").part, "Ft");
    assert.equal(r.hits.find((h) => h.element === "W").part, "Event");
    assert.equal(hitText(r.hits.find((h) => h.element === "A")), "Assignment 'A': sets Status__c");
  });

  await test("flow scan: Dynamic Forms fields on screens, whole-record saves, and a hit counted once", async () => {
    const meta = {
      variables: [{ name: "rec", dataType: "SObject", objectType: "Account" }],
      screens: [{ name: "S", label: "S", fields: [{ name: "Dyn", fieldType: "ObjectProvided", objectFieldReference: "rec.Status__c" }] }],
      recordUpdates: [{ name: "Save", label: "Save", inputReference: "rec" }],
      textTemplates: [{ name: "t", text: "{!rec.Status__c} {!rec.Status__c}" }],
    };
    const r = await scan(meta, T("Status__c"));
    assert.deepEqual(where(r.hits).sort(), ["Screen|S|uses|Status__c", "Text template|t|uses|Status__c"]);
    assert.deepEqual(r.wholeRecord.map((w) => w.element), ["Save"]);
    assert.equal((await scan(meta, T("Status__c", "Contact"))).wholeRecord.length, 0);
  });

  await test("flow scan: field and object names are not case sensitive; namespaces are kept", async () => {
    const meta = { start: { object: "ns__Thing__c" }, textTemplates: [{ name: "t", text: "{!$Record.NS__Size__C}" }, { name: "u", text: "{!$Record.Size__c}" }] };
    const r = await scan(meta, { kind: "field", object: "NS__THING__C", field: "ns__size__c" });
    assert.deepEqual(where(r.hits), ["Text template|t|uses|NS__Size__C"]);
  });

  // ---------- text and Id search ----------

  await test("flow scan: text search is not case sensitive, covers every string, and names the element", async () => {
    const meta = {
      description: "Created for the Gold Tier project",
      start: { object: "Account" },
      decisions: [decision("D", [cond("$Record.Type", "gold tier")])],
      screens: [{ name: "S", label: "S", fields: [{ name: "F", fieldText: "<p>GOLD TIER welcome</p>" }] }],
      textTemplates: [{ name: "Other", text: "silver" }],
    };
    const r = await scan(meta, { kind: "text", text: "Gold Tier" });
    assert.deepEqual(r.hits.map((h) => `${h.kind}|${h.element}`).sort(), ["Decision|D", "Flow settings|", "Screen|S"]);
    assert.ok(r.hits.every((h) => h.confidence === "sure"));
    assert.equal((await scan(meta, { kind: "text", text: "   " })).hits.length, 0);
  });

  await test("flow scan: a record Id is found in its 15 and 18 character forms", async () => {
    const meta = {
      decisions: [decision("Fifteen", [cond("$Record.AccountId", "001000000000001")]), decision("Eighteen", [cond("$Record.AccountId", "001000000000001AAA")])],
      textTemplates: [{ name: "Inside", text: "see /lightning/r/Account/001000000000001AAA/view" }, { name: "Other", text: "001000000000002" }],
    };
    for (const typed of ["001000000000001", "001000000000001AAA"]) {
      const r = await scan(meta, { kind: "text", text: typed });
      assert.deepEqual(r.hits.map((h) => h.element).sort(), ["Eighteen", "Fifteen", "Inside"], typed);
    }
  });

  await test("flow scan: record elements and the trigger are recorded for every flow, whatever was searched for", async () => {
    const meta = {
      start: { object: "Account", triggerType: "RecordAfterSave", recordTriggerType: "Update" },
      variables: [{ name: "v", dataType: "SObject", objectType: "Contact" }],
      recordLookups: [{ name: "G", label: "Get it", object: "Case" }],
      recordCreates: [{ name: "C", label: "Make it", inputReference: "v" }],
      recordUpdates: [{ name: "U", label: "Change it", object: "Account" }, { name: "U2", label: "Unknown", inputReference: "nobody" }],
      recordDeletes: [{ name: "X", label: "Remove it", object: "Opportunity" }],
    };
    const r = await scan(meta, T("Nothing__c"));
    assert.deepEqual(r.records.map((x) => `${x.element}:${x.op}:${x.object}:${x.objectKnown}`),
      ["G:get:Case:true", "C:create:Contact:true", "U:update:Account:true", "U2:update:null:false", "X:delete:Opportunity:true"]);
    assert.equal(r.records[0].kind, "Get Records");
    assert.deepEqual(r.trigger, { object: "Account", triggerType: "RecordAfterSave", recordTriggerType: "Update" });
    assert.deepEqual((await scan(meta, null)).records, recordElements(meta));
    assert.deepEqual((await scan(meta, { kind: "text", text: "zzz" })).trigger, r.trigger);
    assert.equal(elementsOf(meta)[0].kind, "Start");
    assert.deepEqual(await scan({}, T("X")), { hits: [], possible: [], wholeRecord: [], records: [], trigger: { object: null, triggerType: null, recordTriggerType: null } });
  });

  // ---------- results ----------

  const def = (o) => ({ id: "300000000000001AAA", apiName: "F", label: "F", processType: "AutoLaunchedFlow", triggerType: "", triggerObject: "", recordTriggerType: "", isActive: true, namespace: "", managed: false, ...o });

  await test("flow results: plain flow types", () => {
    assert.equal(plainFlowType(def({ triggerType: "RecordAfterSave", recordTriggerType: "CreateAndUpdate", triggerObject: "Account" })), "Runs after a record is created or updated (Account)");
    assert.equal(plainFlowType(def({ triggerType: "RecordBeforeSave", recordTriggerType: "Update" })), "Runs before a record is updated");
    assert.equal(plainFlowType(def({ triggerType: "RecordBeforeDelete" })), "Runs before a record is deleted");
    assert.equal(plainFlowType(def({ processType: "Flow" })), "Screen flow");
    assert.equal(plainFlowType(def({ triggerType: "Scheduled" })), "Scheduled");
    assert.equal(plainFlowType(def({ triggerType: "PlatformEvent" })), "Runs when a platform event arrives");
    assert.equal(plainFlowType(def({ processType: "Workflow" })), "Process Builder");
    assert.equal(plainFlowType(def({})), "Autolaunched flow (started by something else)");
    assert.equal(plainFlowType(def({ processType: "SomethingNew" })), "Something New");
  });

  await test("flow results: summary line, active count, sections, and the same flow counted once", () => {
    const hit = { kind: "Decision", label: "D", element: "D", action: "checks", field: "Status__c", ref: "$Record.Status__c", part: "" };
    const scans = [
      { def: def({ apiName: "B", label: "B flow", isActive: true }), versionKind: "active", hits: [hit], possible: [] },
      { def: def({ apiName: "A", label: "A flow", isActive: false }), versionKind: "latest", hits: [hit], possible: [hit] },
      { def: def({ apiName: "B", label: "B flow", isActive: true }), versionKind: "latest", hits: [hit], possible: [] }, // a draft of the same flow
      { def: def({ apiName: "C", label: "C flow" }), versionKind: "active", hits: [], possible: [hit] },
      { def: def({ apiName: "E", label: "E flow" }), versionKind: "active", error: { plain: "x", raw: "y" } },
      { def: def({ apiName: "N", label: "N flow" }), versionKind: "active", hits: [], possible: [] },
    ];
    const r = buildResults(scans);
    assert.equal(r.flowsSure, 2);
    assert.equal(r.flowsActive, 1);
    assert.equal(r.flowsPossible, 1); // A is also sure, so only C is "more"
    assert.equal(r.flowsPossibleListed, 2);
    assert.equal(possibleTitle(r), "Possible matches (2 flows, 1 already listed above)");
    assert.deepEqual(r.sure.map((s) => s.def.apiName), ["A", "B", "B"]);
    assert.equal(r.unreadable.length, 1);
    assert.equal(summaryLine(r, T("x")), "Used in 2 flows, 1 of them active. 1 more flow may use it (see Possible matches).");
    assert.equal(possibleTitle({ flowsPossible: 2, flowsPossibleListed: 2 }), "Possible matches (2 flows)");
    assert.equal(possibleTitle({ flowsPossible: 0, flowsPossibleListed: 2 }), "Possible matches (2 flows, all already listed above)");
    assert.equal(possibleTitle({ flowsPossible: 0, flowsPossibleListed: 1 }), "Possible matches (1 flow, already listed above)");
    assert.equal(possibleTitle({ flowsPossible: 3, flowsPossibleListed: 3 }), "Possible matches (3 flows)");
    assert.equal(possibleTitle({ flowsPossible: 1 }), "Possible matches (1 flow)");
    assert.equal(summaryLine({ flowsSure: 7, flowsActive: 5, flowsPossible: 0 }, T("x")), "Used in 7 flows, 5 of them active.");
    assert.equal(summaryLine({ flowsSure: 1, flowsActive: 1, flowsPossible: 0 }, T("x")), "Used in 1 flow, and it is active.");
    assert.equal(summaryLine({ flowsSure: 3, flowsActive: 3, flowsPossible: 0 }, T("x")), "Used in 3 flows, all of them active.");
    assert.equal(summaryLine({ flowsSure: 2, flowsActive: 0, flowsPossible: 0 }, T("x")), "Used in 2 flows, none of them active.");
    assert.match(summaryLine({ flowsSure: 0, flowsActive: 0, flowsPossible: 1 }, T("x")), /^No flow that could be read uses it\. 1 more flow may use it/);
    assert.match(summaryLine({ flowsSure: 2, flowsActive: 1, flowsPossible: 0 }, { kind: "text", text: "x" }), /^Found in 2 flows/);
    assert.equal(flowKey({ namespace: "ns", apiName: "Abc" }), "ns__abc");
    assert.match(versionWords("latest", true), /Newer version/);
    assert.match(versionWords("latest", false), /Latest version \(not active\)/);
  });

  await test("flow results: CSV has one row per step, sure before possible, and guards formula cells", () => {
    const hit = (o) => ({ kind: "Update Records", label: "Update", element: "Update_1", action: "sets", field: "Status__c", ref: "Status__c", part: "", ...o });
    const scans = [
      { def: def({ apiName: "A", label: "=HYPERLINK(\"x\")" }), versionKind: "active", hits: [hit({}), hit({ element: "U2", label: "+cmd" })], possible: [hit({ action: "uses" })] },
    ];
    const rows = csvRows(buildResults(scans));
    assert.equal(rows.length, 4);
    assert.equal(rows[0].length, rows[1].length);
    assert.deepEqual(rows.slice(1).map((r) => r[11]), ["Sure", "Sure", "Possible"]);
    const csv = csvText(buildResults(scans));
    assert.ok(csv.includes("\"'=HYPERLINK(\"\"x\"\")\""), csv);
    assert.ok(csv.includes(",'+cmd,"), csv);
    assert.equal(csvFileName(T("Status__c"), "202601011200"), "flows_using_Account.Status__c_202601011200.csv");
    assert.match(csvFileName({ kind: "text", text: "a/b c" }, "1"), /^flows_using_text_a_b_c_1\.csv$/);
  });

  // ---------- reading the org ----------

  await test("flow reads: the list is one SELECT on FlowDefinitionView; a missing optional column falls back", async () => {
    const log = [];
    const rec = { DurableId: "300000000000001AAA", Id: "3dd000000000001AAA", ApiName: "F", Label: "F label", ProcessType: "Flow", IsActive: true, ActiveVersionId: "301000000000001AAA", LatestVersionId: "301000000000002AAA", NamespacePrefix: null, ManageableState: "installed", TriggerObjectOrEventLabel: "Account" };
    const api = fakeApi([[/FROM FlowDefinitionView/, () => [rec]]], log);
    const defs = await readFlowList(api);
    assert.equal(defs[0].id, "300000000000001AAA");
    assert.equal(defs[0].managed, true);
    assert.equal(defs[0].triggerObject, "Account");
    assert.ok(/^SELECT .*DurableId.* FROM FlowDefinitionView$/.test(log[0].q));
    const log2 = [];
    const api2 = fakeApi([[/TriggerOrder/, () => ({ fail: "No such column 'TriggerOrder'", code: "INVALID_FIELD" })], [/FROM FlowDefinitionView/, () => [rec]]], log2);
    assert.equal((await readFlowList(api2)).length, 1);
    assert.equal(log2.length, 2);
    const api3 = fakeApi([[/FROM FlowDefinitionView/, () => ({ fail: "boom", code: "OTHER" })]]);
    await assert.rejects(() => readFlowList(api3), /boom/);
  });

  await test("flow reads: active versions by default; with the tick box also the newest version where it differs", () => {
    const d = (o) => def({ activeVersionId: null, latestVersionId: "301000000000009AAA", ...o });
    const defs = [
      d({ apiName: "On", isActive: true, activeVersionId: "301000000000001AAA", latestVersionId: "301000000000001AAA" }),
      d({ apiName: "OnDraft", isActive: true, activeVersionId: "301000000000002AAA", latestVersionId: "301000000000003AAA" }),
      d({ apiName: "Off", isActive: false }),
      d({ apiName: "Pkg", isActive: true, activeVersionId: "Pkg__Thing-1", latestVersionId: "Pkg__Thing-1" }),
    ];
    const plain = versionsToRead(defs);
    assert.deepEqual(plain.map((j) => `${j.def.apiName}:${j.versionKind}:${j.versionId}`), ["On:active:301000000000001AAA", "OnDraft:active:301000000000002AAA", "Pkg:active:null"]);
    assert.equal(plain[2].badId, "Pkg__Thing-1");
    const all = versionsToRead(defs, { includeInactive: true });
    assert.deepEqual(all.map((j) => `${j.def.apiName}:${j.versionKind}`), ["On:active", "OnDraft:active", "OnDraft:latest", "Off:latest", "Pkg:active"]);
  });

  await test("flow reads: one Tooling query per version, SELECT only, GET only", async () => {
    const log = [];
    const api = fakeApi([[/FROM Flow WHERE Id = '301000000000001AAA'/, () => [{ Id: "301000000000001AAA", Metadata: { start: {} } }]],
      [/FROM Flow WHERE Id = '301000000000002AAA'/, () => [{ Id: "301000000000002AAA", Metadata: null }]]], log);
    assert.deepEqual(await readFlowVersion(api, "301000000000001AAA"), { metadata: { start: {} } });
    assert.deepEqual(await readFlowVersion(api, "301000000000002AAA"), { metadata: null });
    assert.ok(log.every((c) => c.tooling && c.method === "GET" && /^SELECT Id, Metadata FROM Flow WHERE Id = '301\w+'$/.test(c.q)));
    assert.equal(api.calls, 2);
  });

  await test("flow reads: a few at a time, progress reported, one failure does not stop the rest, nothing read twice", async () => {
    const log = [];
    const ids = Array.from({ length: 23 }, (_, i) => `301000000000${String(i).padStart(3, "0")}AAA`);
    const api = fakeApi([[/FROM Flow/, (q) => (q.includes(ids[7]) ? { fail: "INSUFFICIENT_ACCESS", code: "INSUFFICIENT_ACCESS" } : [{ Metadata: { id: q.match(/'(\w+)'/)[1] } }])]], log);
    const cache = new Map();
    const progress = [];
    const jobs = ids.map((id) => ({ versionId: id }));
    const made = await readVersions((id) => readFlowVersion(api, id), jobs, cache, { concurrency: 5, onProgress: (d, t) => progress.push(`${d}/${t}`) });
    assert.equal(made, 23);
    assert.ok(log.maxInFlight <= 5 && log.maxInFlight > 1, `in flight: ${log.maxInFlight}`);
    assert.equal(progress[0], "0/23");
    assert.equal(progress.at(-1), "23/23");
    assert.equal(cache.size, 23);
    assert.match(cache.get(ids[7]).error.message, /INSUFFICIENT_ACCESS/);
    assert.equal(cache.get(ids[8]).metadata.id, ids[8]);
    const before = log.length;
    assert.equal(await readVersions((id) => readFlowVersion(api, id), jobs, cache), 0);
    assert.equal(log.length, before);
  });

  await test("flow reads: flows we cannot look inside are explained in plain words, with the raw text kept separate", () => {
    const job = (o) => ({ def: def({}), versionId: "301000000000001AAA", ...o });
    assert.equal(whyUnreadable(job({}), { metadata: { start: {} } }), null);
    const pkg = whyUnreadable(job({ def: def({ managed: true }) }), { metadata: null });
    assert.match(pkg.plain, /installed package/);
    assert.match(whyUnreadable(job({ versionId: null, badId: "Pkg__Thing-1" }), null).plain, /installed package/);
    const err = whyUnreadable(job({}), { error: new Error("INSUFFICIENT_ACCESS: no") });
    assert.match(err.plain, /would not let us read/);
    assert.equal(err.raw, "INSUFFICIENT_ACCESS: no");
    assert.match(whyUnreadable(job({}), { metadata: null }).plain, /did not return/);
  });

  await test("flow reads: Ids from a Setup address become API names (Tooling CustomField / CustomObject, then the org's names)", async () => {
    const log = [];
    const api = fakeApi([
      [/FROM CustomField WHERE Id = '00N000000000001AAA'/, () => [{ DeveloperName: "Size", NamespacePrefix: null, TableEnumOrId: "01I000000000001AAA" }]],
      [/FROM CustomField WHERE Id = '00N000000000002AAA'/, () => [{ DeveloperName: "Status", NamespacePrefix: null, TableEnumOrId: "Account" }]],
      [/FROM CustomObject WHERE Id = '01I000000000001AAA'/, () => [{ DeveloperName: "Thing", NamespacePrefix: null }]],
    ], log);
    api.describeGlobal = async () => ({ sobjects: [{ name: "Account" }, { name: "Thing__c" }] });
    api.describe = async (o) => (o === "Thing__c" ? { fields: [{ name: "Name" }, { name: "Size__c" }] } : DESCRIBES[o]);
    assert.deepEqual(await resolveContext(api, { object: "01I000000000001AAA", field: "00N000000000001AAA" }), { object: "Thing__c", field: "Size__c", notes: [] });
    assert.deepEqual(await resolveContext(api, { object: "", field: "00N000000000002AAA" }), { object: "Account", field: "Status__c", notes: [] });
    assert.deepEqual(await resolveContext(api, { object: "Account", field: "Status__c" }), { object: "Account", field: "Status__c", notes: [] });
    assert.ok(log.every((c) => c.method === "GET" && (!c.tooling || /^SELECT /.test(c.q))));
    const bad = await resolveContext(fakeApi([[/CustomField/, () => ({ fail: "denied" })]]), { object: "01I000000000001AAA", field: "00N000000000009AAA" });
    assert.equal(bad.field, "");
    assert.equal(bad.notes.length, 1);
  });

  await test("flow reads: the object Activity becomes Task, or Event when only Event has the field (#328)", async () => {
    const F1 = "00N000000000001AAA";
    const fieldRow = (dev, ns = null) => [{ DeveloperName: dev, NamespacePrefix: ns, TableEnumOrId: "Activity" }];
    const mk = (row, task, event, log = []) => {
      const api = fakeApi(row ? [[/FROM CustomField WHERE Id = '00N000000000001AAA'/, () => row]] : [], log);
      api.describe = async (o) => {
        log.push({ described: o });
        if (o === "Task") { if (task === "fail") throw new Error("boom"); return { fields: task.map((name) => ({ name })) }; }
        if (o === "Event") return { fields: event.map((name) => ({ name })) };
        throw new Error(`404 ${o}`);
      };
      return api;
    };
    const described = (log) => log.filter((c) => c.described).map((c) => c.described);
    // Id with object Activity, and Id with an empty object (TableEnumOrId is Activity): Task has it, Event is not asked
    let log = [];
    assert.deepEqual(await resolveContext(mk(fieldRow("Rank"), ["Subject", "Rank__c"], ["Rank__c"], log), { object: "Activity", field: F1 }), { object: "Task", field: "Rank__c", notes: [] });
    assert.deepEqual(described(log), ["Task"]);
    log = [];
    assert.deepEqual(await resolveContext(mk(fieldRow("Rank"), ["Rank__c"], [], log), { object: "", field: F1 }), { object: "Task", field: "Rank__c", notes: [] });
    // only on Event
    log = [];
    assert.deepEqual(await resolveContext(mk(fieldRow("Venue"), ["Subject"], ["Venue__c"], log), { object: "ACTIVITY", field: F1 }), { object: "Event", field: "Venue__c", notes: [] });
    assert.deepEqual(described(log), ["Task", "Event"]);
    // namespaced field
    assert.deepEqual(await resolveContext(mk(fieldRow("Rank", "acme"), ["acme__Rank__c", "Rank__c"], []), { object: "Activity", field: F1 }), { object: "Task", field: "acme__Rank__c", notes: [] });
    // API name in the wrong case: the describe's spelling comes back
    assert.deepEqual(await resolveContext(mk(null, ["Subject"], ["Venue__c"]), { object: "activity", field: "venue__C" }), { object: "Event", field: "Venue__c", notes: [] });
    assert.deepEqual(await resolveContext(mk(null, ["Subject"], []), { object: "Activity", field: "SUBJECT" }), { object: "Task", field: "Subject", notes: [] });
    // on neither: Task, no field, no note
    assert.deepEqual(await resolveContext(mk(fieldRow("Hidden"), ["Subject"], ["Subject"]), { object: "Activity", field: F1 }), { object: "Task", field: "", notes: [] });
    assert.deepEqual(await resolveContext(mk(null, ["Subject"], []), { object: "Activity", field: "Nope__c" }), { object: "Task", field: "", notes: [] });
    // no field: nothing described
    log = [];
    assert.deepEqual(await resolveContext(mk(null, [], [], log), { object: "Activity", field: "" }), { object: "Task", field: "", notes: [] });
    assert.deepEqual(described(log), []);
    // a failing describe: one note, no throw, never Activity or an Id
    const bad = await resolveContext(mk(fieldRow("Rank"), "fail", []), { object: "Activity", field: F1 });
    assert.deepEqual([bad.object, bad.field, bad.notes.length], ["Task", "", 1]);
    // Activity itself is never described
    log = [];
    await resolveContext(mk(fieldRow("Venue"), ["Subject"], ["Venue__c"], log), { object: "Activity", field: F1 });
    assert.ok(!described(log).includes("Activity"));
    // a real Setup address, through the page address and back
    const ctx = contextFromParams(new URLSearchParams(contextQuery(parseUrlContext(
      `https://acme.lightning.force.com/lightning/setup/ObjectManager/Activity/FieldsAndRelationships/${F1}/view`))));
    assert.deepEqual(ctx, { object: "Activity", field: F1 });
    assert.deepEqual(await resolveContext(mk(fieldRow("Venue"), ["Subject"], ["Venue__c"]), ctx), { object: "Event", field: "Venue__c", notes: [] });
  });

  // ---------- the demo sample ----------

  await test("flow sample: sure hits, possible hits and flows we cannot look inside, found by the same code the page uses", async () => {
    const s = sample();
    const defs = s.flows.map((f) => f.def);
    const read = (id) => { for (const f of s.flows) if (id in f.versions) return f.versions[id]; return { error: new Error("missing") }; };
    const desc = async (o) => s.objects[o] || null;
    const search = async (target, includeInactive) => {
      const jobs = versionsToRead(defs, { includeInactive });
      const scans = [];
      for (const job of jobs) {
        const entry = job.versionId ? read(job.versionId) : null;
        const why = whyUnreadable(job, entry);
        const base = { def: job.def, versionKind: job.versionKind };
        scans.push(why ? { ...base, error: why } : { ...base, ...(await scanFlow(entry.metadata, target, { describe: desc })) });
      }
      return buildResults(scans);
    };
    const r = await search(T("Status__c"), false);
    assert.deepEqual(r.sure.map((x) => x.def.apiName).sort(), ["Account_Status_Process", "Account_Status_Router", "Contact_Welcome", "Opportunity_Stage_Notify"]);
    // Generic_Record_Helper cannot say its object; the other two save a whole Account record, so they may set the field
    assert.deepEqual(r.possible.map((x) => x.def.apiName).sort(), ["Account_Bulk_Save", "Account_Nightly_Review", "Generic_Record_Helper"]);
    assert.match(r.possible.find((x) => x.def.apiName === "Account_Bulk_Save").possible[0].detail, /saves a whole Account record, so it may set this field/);
    assert.deepEqual(r.unreadable.map((x) => x.def.apiName).sort(), ["Locked_Down_Flow", "pkg__Packaged_Sync"]);
    assert.equal(r.flowsActive, 4);
    const router = r.sure.find((x) => x.def.apiName === "Account_Status_Router");
    assert.ok(router.hits.some((h) => h.action === "sets" && h.kind === "Update Records"));
    assert.ok(router.hits.some((h) => h.action === "checks" && h.kind === "Start"));
    assert.ok(!router.hits.some((h) => h.element === "Get_Contacts"), "Contact.Status__c is another field");
    const opp = r.sure.find((x) => x.def.apiName === "Opportunity_Stage_Notify");
    assert.deepEqual(opp.hits.map((h) => h.ref).sort(), ["$Record.Account.Parent.Status__c", "$Record.Account.Status__c"]);
    // with the tick box: the inactive flow and the newer draft come in
    const more = await search(T("Status__c"), true);
    assert.ok(more.sure.some((x) => x.def.apiName === "Old_Status_Cleanup" && x.versionKind === "latest"));
    assert.ok(more.sure.some((x) => x.def.apiName === "Account_Owner_Check" && x.versionKind === "latest"));
    assert.ok(!r.sure.some((x) => x.def.apiName === "Account_Owner_Check"));
    // Contact's field of the same name finds the flows that look at Contacts, not the Account ones
    const con = await search(T("Status__c", "Contact"), false);
    // Account_Contact_Sync loops over $Record.Contacts: its loop item is a Contact because Account's describe says so
    assert.deepEqual(con.sure.map((x) => x.def.apiName).sort(), ["Account_Contact_Sync", "Account_Status_Router"]);
    // text and Id search
    const id = await search({ kind: "text", text: "001000000000001AAA" }, false);
    assert.deepEqual(id.sure.map((x) => x.def.apiName), ["Case_Routing"]);
    const owner = await search(T("Name", "User"), false);
    assert.ok(owner.possible.some((x) => x.def.apiName === "Case_Routing"), "a polymorphic Owner might be a User");
  });

  await test("flow sample: stays synthetic (made-up names, placeholder Ids, no org host or address)", () => {
    const raw = text("samples", "flow_usage.json");
    assert.ok(!/\.(my\.)?salesforce\.com|force\.com|@(?!example\.com)\w+\.\w+/i.test(raw), "a real-looking host or address");
    const ids = [...new Set(raw.match(/"[0-9a-zA-Z]{15}(?:[0-9a-zA-Z]{3})?"/g) || [])].map((x) => x.slice(1, -1)).filter(looksLikeId);
    for (const id of ids) assert.match(id, /^(00[0-9A-Za-z]|0M0|09D|0AH|30[01]|01I|01p|01q|066|099|0Rd|0Rb|0Ad|0Ab)0{8,12}\d{1,3}(AAA|BAA)?$/, `not a placeholder Id: ${id}`);
    const s = sample();
    assert.ok(s.flows.length >= 8);
    assert.equal(s.org.isSandbox, true);
    assert.ok(s.flows.every((f) => /^300000000000\d{3}AAA$/.test(f.def.id)));
    assert.ok(s.flows.some((f) => Object.values(f.versions).some((v) => v.metadata === null)), "a flow with no contents");
    assert.ok(s.flows.some((f) => Object.values(f.versions).some((v) => v.error)), "a flow that failed");
  });

  // ---------- Part A fixes ----------

  await test("flow prefill: a Setup page of a custom object and field gets through every step to API names", async () => {
    const url = "https://acme.lightning.force.com/lightning/setup/ObjectManager/01I000000000001AAA/FieldsAndRelationships/00N000000000001AAA/view";
    const ctx = parseUrlContext(url);
    assert.deepEqual(ctx, { object: "01I000000000001AAA", field: "00N000000000001AAA" });
    const q = contextQuery(ctx);
    const back = contextFromParams(new URLSearchParams(q)); // what the flow page reads from its own address
    assert.deepEqual(back, ctx, "the Ids must survive the page address");
    const api = fakeApi([
      [/FROM CustomField WHERE Id = '00N000000000001AAA'/, () => [{ DeveloperName: "Size", NamespacePrefix: null, TableEnumOrId: "01I000000000001AAA" }]],
      [/FROM CustomObject WHERE Id = '01I000000000001AAA'/, () => [{ DeveloperName: "Thing", NamespacePrefix: null }]],
    ]);
    api.describeGlobal = async () => ({ sobjects: [{ name: "Account" }, { name: "Thing__c" }] });
    api.describe = async () => ({ fields: [{ name: "Name" }, { name: "Size__c" }] });
    assert.deepEqual(await resolveContext(api, back), { object: "Thing__c", field: "Size__c", notes: [] });
    // a standard object with a custom field Id
    const std = parseUrlContext("https://acme.lightning.force.com/lightning/setup/ObjectManager/Account/FieldsAndRelationships/00N000000000002/view");
    assert.deepEqual(std, { object: "Account", field: "00N000000000002" });
    const api2 = fakeApi([[/FROM CustomField WHERE Id = '00N000000000002'/, () => [{ DeveloperName: "Status", NamespacePrefix: null, TableEnumOrId: "Account" }]]]);
    api2.describe = async (o) => DESCRIBES[o];
    assert.deepEqual(await resolveContext(api2, contextFromParams(new URLSearchParams(contextQuery(std)))), { object: "Account", field: "Status__c", notes: [] });
    // anything else is still refused
    assert.deepEqual(contextFromParams(new URLSearchParams("object=001000000000001AAA&field=001000000000001AAA")), { object: "", field: "" });
  });

  await test("flow scan: a step that saves a whole record on the target object is a possible match, with plain words", async () => {
    const meta = {
      variables: [{ name: "rec", dataType: "SObject", objectType: "Account" }, { name: "c", dataType: "SObject", objectType: "Contact" }],
      recordUpdates: [{ name: "Save", label: "Save it", inputReference: "rec" }],
      recordCreates: [{ name: "Make", label: "Make it", inputReference: "c" }, { name: "Fields", label: "Fields", inputReference: "rec", inputAssignments: [flt("Status__c", null, "x")] }],
    };
    const r = await scan(meta, T("Status__c"));
    assert.deepEqual(r.possible.map((h) => `${h.element}|${h.confidence}`), ["Save|possible"]);
    assert.equal(r.possible[0].detail, "saves a whole Account record, so it may set this field");
    assert.equal(hitText(r.possible[0]), "Update Records 'Save it': saves a whole Account record, so it may set this field");
    assert.deepEqual(r.hits.map((h) => h.element), ["Fields"]); // field-by-field is still a sure hit
    const results = buildResults([{ def: def({ apiName: "W" }), versionKind: "active", ...r }]);
    assert.equal(results.flowsPossible, 0); // W also has a sure hit (Fields), so it is not "more"
    assert.equal(results.flowsPossibleListed, 1);
    assert.equal(possibleTitle(results), "Possible matches (1 flow, already listed above)");
    const rows = csvRows(results);
    const row = rows.find((x) => x[7] === "Save");
    assert.equal(row[11], "Possible");
    assert.match(row[10], /saves a whole Account record/);
  });

  await test("flow results: the CSV has a row for every flow that could not be looked inside, with the plain reason", () => {
    const hit = { kind: "Decision", label: "D", element: "D", action: "checks", field: "Status__c", ref: "$Record.Status__c", part: "" };
    const r = buildResults([
      { def: def({ apiName: "A" }), versionKind: "active", hits: [hit], possible: [] },
      { def: def({ apiName: "Pkg", label: "Packaged", isActive: true }), versionKind: "active", error: { plain: "This flow comes from an installed package, and Salesforce does not let us look inside it.", raw: "Version id: x" } },
      { def: def({ apiName: "Locked", label: "Locked", isActive: false }), versionKind: "latest", error: { plain: "Salesforce would not let us read this flow.", raw: "denied" } },
    ]);
    const rows = csvRows(r);
    assert.equal(rows.length, 4);
    const pkg = rows.find((x) => x[1] === "Pkg");
    assert.equal(pkg[11], "Could not look inside: This flow comes from an installed package, and Salesforce does not let us look inside it.");
    assert.equal(pkg[5], "");
    assert.match(rows.find((x) => x[1] === "Locked")[11], /^Could not look inside: Salesforce would not let us read/);
    assert.ok(rows.every((x) => x.length === rows[0].length));
    assert.ok(!csvText(r).includes("Version id")); // the raw text stays out of the Excel list
  });

  await test("flow scan: a loop over a related list takes the child object's type from the parent's describe, so its hits are sure", async () => {
    const meta = {
      start: { object: "Account" },
      variables: [{ name: "acct", dataType: "SObject", objectType: "Account" }],
      loops: [
        { name: "Loop_Rec", label: "Loop", collectionReference: "$Record.Contacts", assignNextValueToReference: "oneContact" },
        { name: "Loop_Var", label: "Loop 2", collectionReference: "acct.Cases" },
        { name: "Loop_Unknown", label: "Loop 3", collectionReference: "$Record.Mystery__r" },
      ],
      textTemplates: [{ name: "a", text: "{!Loop_Rec.Status__c} {!oneContact.Status__c}" }, { name: "b", text: "{!Loop_Var.Status__c}" }, { name: "c", text: "{!Loop_Unknown.Status__c}" }],
      recordUpdates: [{ name: "Save_Contact", label: "Save", inputReference: "Loop_Rec" }, { name: "Save_Case", label: "Save case", inputReference: "oneContact2" }],
    };
    const con = await scan(meta, T("Status__c", "Contact"));
    assert.deepEqual(where(con.hits), ["Text template|a|uses|Status__c"]);
    assert.deepEqual(con.hits[0].refs.sort(), ["Loop_Rec.Status__c", "oneContact.Status__c"]);
    assert.deepEqual(where(con.possible).sort(), ["Text template|c|uses|Status__c", "Update Records|Save_Contact|sets|Status__c"]); // an untyped loop stays possible; a whole-record save is possible
    assert.ok(!where(con.hits).some((x) => x.includes("|b|")));
    const kase = await scan(meta, { kind: "field", object: "Case", field: "Status__c" });
    assert.deepEqual(where(kase.hits), ["Text template|b|uses|Status__c"]);
    // the same typing reaches the record steps
    const recs = (await scan(meta, null)).records;
    assert.equal(recs.find((x) => x.element === "Save_Contact").object, "Contact");
    assert.equal(recs.find((x) => x.element === "Save_Case").object, null);
    // without a describe the loop is simply untyped (possible), nothing breaks
    const none = await scan(meta, T("Status__c", "Contact"), async () => { throw new Error("denied"); });
    assert.equal(none.hits.length, 0);
  });

  await test("flow page: unreadable flows get the Flow Builder link only where there is a version Id, and no duplicate raw lines in Notes", () => {
    const page = text("tools/flow-usage/flow-usage.js");
    const fn = page.slice(page.indexOf("function unreadableItem"), page.indexOf("const unreadableHelp"));
    assert.match(fn, /openLink\(s\.versionId\)/);
    assert.match(page, /const builderLink = \(versionId\) => \(HOST && isSalesforceHost\(HOST\) && versionId/); // no Id, no link
    assert.ok(!/notes\.push\(`\$\{job\.def\.label\}: \$\{why\.raw\}`\)/.test(page));
    assert.ok(!page.includes("Version id"));
    assert.match(page, /const unreadableHelp = \(list, isText = false\) => .*\$\{list\.some\(\(s\) => builderLink\(s\.versionId\)\)/);
    const html = text("tools/flow-usage/flow-usage.html");
    assert.ok(!html.includes("Open them in Flow Builder to check"));
    // a package flow has no usable Id, so there is nothing to link
    const pkg = versionsToRead([def({ isActive: true, activeVersionId: "Pkg__Thing-1", latestVersionId: "Pkg__Thing-1" })])[0];
    assert.equal(pkg.versionId, null);
    assert.equal(whyUnreadable(pkg, null).raw, "Version id: Pkg__Thing-1");
  });

  // ---------- Part B: the object view ----------

  const FD = (o) => def({
    triggerType: "RecordAfterSave", recordTriggerType: "CreateAndUpdate", triggerObject: "Account", triggerObjectName: "Account",
    triggerOrder: null, lastModified: "2026-01-15T10:00:00.000+0000", hasAsyncPath: false, activeVersionId: "301000000000001AAA", latestVersionId: "301000000000001AAA", ...o,
  });
  const entry = (d, extra = {}) => ({ def: d, versionId: "301000000000001AAA", versionKind: "active", ...extra });
  const startOf = (o = {}) => startInfo({ start: { object: "Account", triggerType: "RecordAfterSave", recordTriggerType: "Update", ...o } });

  await test("flow object: the group and the 'when it runs' words", () => {
    assert.equal(groupOf(FD({ triggerType: "RecordBeforeSave" })), "before");
    assert.equal(groupOf(FD({ triggerType: "RecordAfterSave" })), "after");
    assert.equal(groupOf(FD({ triggerType: "RecordBeforeDelete" })), "delete");
    assert.equal(groupOf(FD({ triggerType: "", processType: "Workflow" })), "process"); // Process Builder: after the save, before the after-save flows
    assert.equal(groupOf(FD({ triggerType: "Scheduled" })), null);
    assert.equal(groupOf(FD({ triggerType: "", processType: "Flow" })), null);
    const w = (rtt) => whenWords(FD({ recordTriggerType: rtt }));
    assert.equal(w("Create"), "when a record is created");
    assert.equal(w("Update"), "when a record is updated");
    assert.equal(w("CreateAndUpdate"), "when a record is created or updated");
    assert.equal(w("Delete"), "when a record is deleted");
    assert.equal(whenWords(FD({ recordTriggerType: "" })), "when a record is saved");
    assert.equal(whenWords(FD({ recordTriggerType: "" }), { recordTriggerType: "Update" }), "when a record is updated");
    const pb = (t) => whenWords(FD({ triggerType: "", processType: "Workflow", recordTriggerType: "" }), { processTrigger: t });
    assert.equal(pb("onCreateOnly"), "when a record is created");
    assert.equal(pb("onAllChanges"), "when a record is created or updated");
    assert.equal(whenWords(FD({ triggerType: "Scheduled" })), "on a schedule");
    assert.equal(kindWords(FD({ triggerType: "", processType: "Workflow" })), "Process Builder");
    assert.equal(kindWords(FD({})), "Record-triggered flow");
  });

  await test("flow object: entry conditions in plain words; a formula, many conditions and none are said as such", () => {
    const f = (field, op, v) => ({ field, operator: op, value: v });
    const labelOf = (a) => ({ Status__c: "Account Status" }[a]);
    const one = entryConditions({ filters: [f("Status__c", "EqualTo", { stringValue: "Closed" })] }, labelOf);
    assert.deepEqual([one.has, one.simple, one.text], [true, true, "Account Status equals Closed"]);
    assert.equal(entryConditions({ filters: [f("Status__c", "EqualTo", { stringValue: "Closed" })] }).text, "Status__c equals Closed");
    const and = entryConditions({ filterLogic: "and", filters: [f("Type", "NotEqualTo", { stringValue: "Gold" }), f("AnnualRevenue", "GreaterThan", { numberValue: 1000 })] });
    assert.equal(and.text, "Type does not equal Gold and AnnualRevenue is greater than 1000");
    assert.equal(entryConditions({ filterLogic: "or", filters: [f("Type", "EqualTo", { stringValue: "A" }), f("Type", "EqualTo", { stringValue: "B" })] }).text, "Type equals A or Type equals B");
    assert.equal(entryConditions({ filterLogic: "1 AND (2 OR 3)", filters: [f("A", "EqualTo", { stringValue: "1" }), f("B", "IsNull", { booleanValue: true }), f("C", "IsChanged", { booleanValue: true })] }).text,
      "[A equals 1] and ([B is blank] or [C has changed])");
    assert.equal(entryConditions({ filters: [f("Done__c", "EqualTo", { booleanValue: true }), f("Name", "Contains", { stringValue: "x" }), f("Ref", "EqualTo", { elementReference: "$Record.Name" })] }).text,
      "Done__c equals true and Name contains x and Ref equals {!$Record.Name}");
    const formula = entryConditions({ filterLogic: "formula_evaluates_to_true", filterFormula: "{!$Record.A} = 1" });
    assert.deepEqual([formula.has, formula.simple, formula.text], [true, false, "has a formula condition"]);
    const none = entryConditions({ filters: [] });
    assert.deepEqual([none.has, none.simple], [false, true]);
    assert.match(none.text, /^No entry conditions/);
    assert.equal(entryConditions({ filters: Array.from({ length: 8 }, () => f("A", "EqualTo", { stringValue: "x" })) }).text, "has 8 conditions");
    assert.equal(entryConditions({ requireChange: true, filters: [f("A", "EqualTo", { stringValue: "x" })] }).changeOnly, true);
  });

  await test("flow object: scheduled and run-asynchronously paths, and schedules, in words", () => {
    const st = startInfo({ start: { object: "Account", scheduledPaths: [
      { name: "a", label: "Async", pathType: "AsyncAfterCommit" },
      { name: "b", label: "Chase", offsetNumber: 3, offsetUnit: "Days", timeSource: "RecordTriggerEvent" },
      { name: "c", label: "Before renewal", offsetNumber: -1, offsetUnit: "Hours", timeSource: "RecordField", recordField: "Renewal__c" },
    ], schedule: { frequency: "Daily", startDate: "2026-02-01", startTime: "06:00:00.000Z" } } });
    assert.deepEqual(pathWords(st), [
      "Runs asynchronously, after the record is saved", "Chase: 3 days after the time the record is saved", "Before renewal: 1 hour before Renewal__c",
    ]);
    assert.equal(scheduleWords(st), "Runs daily at 06:00, starting 2026-02-01");
    assert.equal(scheduleWords(startInfo({ start: { schedule: { frequency: "Once", startDate: "2026-03-01", startTime: "09:30:00.000Z" } } })), "Runs once on 2026-03-01 at 09:30");
    assert.equal(scheduleWords(startInfo({})), "");
    assert.deepEqual(pathWords(startInfo({})), []);
    // a path with no name has no "Name:" (and no double colon)
    const unnamed = startInfo({ start: { object: "Account", scheduledPaths: [
      { pathType: "AsyncAfterCommit" }, { offsetNumber: 2, offsetUnit: "Hours", timeSource: "RecordTriggerEvent" }, { offsetNumber: 0 },
    ] } });
    assert.deepEqual(pathWords(unnamed), [
      "Runs asynchronously, after the record is saved", "2 hours after the time the record is saved", "at the time the record is saved",
    ]);
    assert.ok(!pathWords(unnamed).some((x) => x.includes(": ")));
    // the async path is said once, even when its own name says it too
    const dup = startInfo({ start: { object: "Account", scheduledPaths: [{ label: "Run asynchronously", pathType: "AsyncAfterCommit" }] } });
    assert.deepEqual(pathWords(dup), ["Runs asynchronously, after the record is saved"]);
    // a scheduled path shows the field's label; without a label it falls back to the API name
    const labels = { Renewal__c: "Renewal Date" };
    assert.equal(pathWords(st, (f) => labels[f])[2], "Before renewal: 1 hour before Renewal Date");
    assert.equal(pathWords(st, () => "")[2], "Before renewal: 1 hour before Renewal__c");
    assert.equal(pathWords(st)[2], "Before renewal: 1 hour before Renewal__c");
  });

  await test("flow object: a scheduled flow reads as one sentence", () => {
    const it = { kind: "Scheduled flow", placed: true, schedule: "Runs daily at 06:00, starting 2026-02-01", when: "on a schedule" };
    assert.equal(metaWords(it), "Scheduled flow: runs daily at 06:00, starting 2026-02-01");
    assert.equal(metaWords({ kind: "Record-triggered flow", placed: true, schedule: "", when: "when a record is created", band: "off" }),
      "Record-triggered flow, runs when a record is created, Not active (does not run)");
    assert.equal(metaWords({ kind: "Record-triggered flow", placed: false }), "Record-triggered flow");
  });

  await test("flow object: run order - 1 to 1000, then no trigger order by API name, then 1001 to 2000, then inactive; the same number by API name", () => {
    const e = (o) => ({ def: FD(o) });
    const sorted = (list) => list.sort(compareRunOrder).map((x) => x.def.apiName);
    // the three bands, whatever order they come in
    assert.deepEqual(sorted([
      e({ apiName: "late", triggerOrder: 1001 }), e({ apiName: "none", triggerOrder: null }),
      e({ apiName: "o1000", triggerOrder: 1000 }), e({ apiName: "o5", triggerOrder: 5 }), e({ apiName: "o2000", triggerOrder: 2000 }),
    ]), ["o5", "o1000", "none", "late", "o2000"]);
    assert.deepEqual([1001, null, 1000].map((o) => runBand(FD({ triggerOrder: o }))), ["high", "none", "low"]);
    // the same number: alphabetical by API name
    assert.deepEqual(sorted([e({ apiName: "B", triggerOrder: 10 }), e({ apiName: "A", triggerOrder: 10 })]), ["A", "B"]);
    assert.deepEqual(sorted([e({ apiName: "Y", triggerOrder: 1500 }), e({ apiName: "X", triggerOrder: 1500 })]), ["X", "Y"]);
    // no trigger order: by API name, whatever the last-changed dates say (activation dates are not available)
    assert.deepEqual(sorted([
      e({ apiName: "Z_old", lastModified: "2026-01-28T00:00:00.000+0000" }), e({ apiName: "A_new", lastModified: "2026-01-01T00:00:00.000+0000" }),
    ]), ["A_new", "Z_old"]);
    // 0 counts as a number (first band), not as blank
    assert.deepEqual(sorted([e({ apiName: "a", triggerOrder: null }), e({ apiName: "b", triggerOrder: 0 })]), ["b", "a"]);
    // flows that are not active come last, whatever their trigger order
    assert.deepEqual(sorted([
      e({ apiName: "Off_1", isActive: false, triggerOrder: 1 }), e({ apiName: "On_late", triggerOrder: 1500 }), e({ apiName: "Off_0", isActive: false }), e({ apiName: "On_none" }),
    ]), ["On_none", "On_late", "Off_0", "Off_1"]);
    assert.equal(runBand(FD({ isActive: false, triggerOrder: 5 })), "off");
  });

  await test("flow object: in a group, bands, trigger order values, an unnumbered block of flows with no order, inactive flows last", () => {
    const view = buildObjectView("Account", [
      entry(FD({ apiName: "Off_Flow", isActive: false, triggerOrder: 5 })), entry(FD({ apiName: "High_B", triggerOrder: 1500 })), entry(FD({ apiName: "None_Z" })),
      entry(FD({ apiName: "Low_20", triggerOrder: 20 })), entry(FD({ apiName: "None_A" })), entry(FD({ apiName: "Low_10_B", triggerOrder: 10 })),
      entry(FD({ apiName: "Low_10_A", triggerOrder: 10 })), entry(FD({ apiName: "High_A", triggerOrder: 1001 })),
      entry(FD({ apiName: "Before_Only", triggerType: "RecordBeforeSave" })),
    ], { objectLabel: "Account" });
    const after = view.groups[1];
    assert.deepEqual(after.items.map((i) => i.apiName), ["Low_10_A", "Low_10_B", "Low_20", "None_A", "None_Z", "High_A", "High_B", "Off_Flow"]);
    assert.deepEqual(after.items.map((i) => i.band), ["low", "low", "low", "none", "none", "high", "high", "off"]);
    assert.deepEqual(after.items.map((i) => i.order), [10, 10, 20, null, null, 1001, 1500, 5]);
    assert.ok(after.items.every((i) => i.position === undefined), "no computed positions");
    assert.equal(after.noOrderCount, 2);
    assert.deepEqual(after.items.map((i) => i.orderKnown), [true, true, true, false, false, true, true, false]);
    // a lone flow with no trigger order: its place is certain
    const lone = view.groups[0].items[0];
    assert.deepEqual([lone.apiName, lone.band, lone.orderKnown, view.groups[0].noOrderCount], ["Before_Only", "none", true, 1]);
    assert.equal(view.unconfirmed, undefined);
    // the words
    const tail = "in the order they were activated\\. This page can't see that date, so they are listed by name\\. .*Flow Trigger Explorer";
    assert.match(noOrderBlockText({ above: true }), new RegExp(`^No trigger order set\\. These flows run after the flows above, ${tail}`));
    assert.match(noOrderBlockText({ below: true }), new RegExp(`^No trigger order set\\. These flows run before the flows below, ${tail}`));
    assert.match(noOrderBlockText({ above: true, below: true }), new RegExp(`^No trigger order set\\. These flows run after the flows above and before the flows below, ${tail}`));
    assert.match(noOrderBlockText({}), new RegExp(`^No trigger order set\\. These flows run ${tail}`));
    assert.ok(!/above|below/.test(noOrderBlockText()), "nothing above or below: no mention");
    assert.match(RUN_ORDER_RULE, /activated/);
    assert.ok(!/created/i.test(RUN_ORDER_RULE));
    // the CSV: the trigger order value and the run-order words
    const rows = objectCsvRows(view);
    const col = (n) => OBJECT_CSV_HEADER.indexOf(n);
    assert.ok(rows.every((r) => r.length === OBJECT_CSV_HEADER.length));
    assert.ok(!OBJECT_CSV_HEADER.includes("Position"));
    const of = (api) => rows.find((r) => r[col("Flow API name")] === api);
    assert.deepEqual(["Low_10_A", "None_A", "High_B", "Off_Flow", "Before_Only"].map((n) => [of(n)[col("Trigger order")], of(n)[col("Run order")]]), [
      [10, "Runs in this order"], ["", "No trigger order: order not known"], [1500, "Runs in this order"], [5, "Not active"], ["", "Runs in this order"],
    ]);
    assert.equal(runOrderWords({}), "");
  });

  await test("flow object: a flow that reads and changes the object is listed once, under change; only-read has flows that change nothing", () => {
    const rec = (element, op) => ({ element, label: element, kind: "Get Records", op, object: "Account", objectKnown: true });
    const other = (n, records) => entry(FD({ apiName: n, label: n, triggerType: "", triggerObjectName: "", triggerObject: "", processType: "AutoLaunchedFlow" }), { start: startOf(), records });
    const view = buildObjectView("Account", [
      other("Both", [rec("g", "get"), rec("u", "update")]), other("OnlyRead", [rec("g", "get")]), other("OnlyChange", [rec("d", "delete")]),
    ], { objectLabel: "Account" });
    assert.deepEqual(view.changes.map((i) => i.apiName), ["Both", "OnlyChange"]);
    assert.deepEqual(view.reads.map((i) => i.apiName), ["OnlyRead"]);
    assert.deepEqual(view.changes[0].steps.map((x) => x.op), ["get", "update"]);
    assert.match(objectSummary(view), /2 more change them and 1 more only reads them\.$/);
    const rows = objectCsvRows(view).slice(1);
    const sectionsOf = (api) => rows.filter((r) => r[OBJECT_CSV_HEADER.indexOf("Flow API name")] === api).map((r) => r[0]);
    assert.deepEqual(sectionsOf("Both"), ["Other flows that change these records", "Other flows that change these records"]);
    assert.deepEqual(sectionsOf("OnlyRead"), ["Other flows that only read these records"]);
  });

  await test("flow object: API names run in plain character order, as Flow Trigger Explorer sorts them", () => {
    const e = (n) => ({ def: FD({ apiName: n }) });
    const sorted = (list) => list.sort(compareRunOrder).map((x) => x.def.apiName);
    assert.deepEqual(sorted([e("Thing_alpha_flow"), e("Thing_Zeta_Flow")]), ["Thing_Zeta_Flow", "Thing_alpha_flow"]);
    assert.deepEqual(sorted([e("Thing_Auto"), e("ThingIntegration")]), ["ThingIntegration", "Thing_Auto"]);
    assert.deepEqual(sorted([e("b_flow"), e("B_flow"), e("a_flow")]), ["B_flow", "a_flow", "b_flow"]);
    assert.deepEqual(sorted([e("X"), e("X")]), ["X", "X"]);
  });

  await test("flow results: names show the API name only when it differs; identical step lines show once", () => {
    assert.equal(nameWithApi("Rating", "Rating"), "Rating");
    assert.equal(nameWithApi("rating", "Rating"), "rating");
    assert.equal(nameWithApi("Close Date", "CloseDate"), "Close Date (CloseDate)");
    assert.equal(nameWithApi("", "CloseDate"), "CloseDate");
    const t = { kind: "field", object: "Account", field: "Rating" };
    const h = (label, action, extra = {}) => ({ kind: "Decision", label, action, field: "Rating", ref: "Rating", ...extra });
    const hits = [h("Check", "checks"), h("Check", "checks"), h("Check", "checks"), h("Check", "sets"), h("Other", "checks")];
    assert.deepEqual(uniqueSteps(hits, t).map((x) => stepLineText(x, t)), [
      "Decision 'Check': checks Rating", "Decision 'Check': sets Rating", "Decision 'Other': checks Rating",
    ]);
    const tt = { kind: "text", text: "x" };
    assert.equal(uniqueSteps([h("A", "uses", { ref: "x" }), h("A", "uses", { ref: "x" }), h("A", "uses", { ref: "y" })], tt).length, 2);
  });

  await test("flow object: approval flows get a plain type in both views", () => {
    assert.equal(plainFlowType(def({ processType: "ApprovalWorkflow" })), "Approval flow");
    assert.equal(plainFlowType(def({ processType: "ApprovalWorkflow", triggerType: "RecordAfterSave" })), "Approval flow");
    assert.equal(kindWords(FD({ processType: "ApprovalWorkflow", triggerType: "" })), "Approval flow");
    assert.equal(kindWords(FD({ processType: "ApprovalWorkflow" })), "Approval flow");
  });

  await test("flow object: Process Builder processes are their own part, between before and after, unnumbered", () => {
    const pb = (n) => FD({ apiName: n, label: n, triggerType: "", processType: "Workflow", triggerOrder: null });
    const view = buildObjectView("Account", [
      entry(FD({ apiName: "After_One" })), entry(pb("Zeta_Process")), entry(FD({ apiName: "Before_One", triggerType: "RecordBeforeSave" })), entry(pb("Alpha_Process")),
    ], { objectLabel: "Account" });
    assert.deepEqual(view.groups.map((g) => g.key), ["before", "after", "delete"]);
    assert.deepEqual(view.process.items.map((i) => i.apiName), ["Alpha_Process", "Zeta_Process"]);
    assert.ok(view.process.items.every((i) => i.band === undefined && i.isProcess));
    assert.deepEqual(view.groups[1].items.map((i) => i.apiName), ["After_One"]);
    assert.match(view.process.help, /run after the record is saved, before the flows below\. Salesforce does not promise an order among them/);
    assert.match(objectSummary(view), /^4 flows run when Account records are saved or deleted/);
    // the CSV: before, then the processes with no position, then after
    const rows = objectCsvRows(view).slice(1);
    assert.deepEqual(rows.map((r) => r[0]), ["Before the record is saved", "Process Builder processes", "Process Builder processes", "After the record is saved"]);
    assert.deepEqual(rows.slice(1, 3).map((r) => [r[1], r[2]]), [["", ""], ["", ""]]);
    // an unreadable process still has its place when its object is known
    const bad = buildObjectView("Account", [entry(pb("Locked"), { error: { plain: "p", raw: "" } })], { objectLabel: "Account" });
    assert.deepEqual(bad.process.items.map((i) => i.apiName), ["Locked"]);
  });

  /** The same steps the page takes: read what the list says, then what the contents say. */
  function entriesFrom(s, { includeInactive = false, read = true } = {}) {
    const defs = s.flows.map((f) => f.def);
    const jobs = versionsToRead(defs, { includeInactive });
    const seen = new Map();
    for (const j of jobs) if (!seen.has(j.def.id) || j.versionKind === "active") seen.set(j.def.id, j);
    const out = [];
    return (async () => {
      for (const j of seen.values()) {
        const v = j.versionId ? s.flows.map((f) => f.versions[j.versionId]).find(Boolean) : null;
        const base = { def: j.def, versionId: j.versionId, versionKind: j.versionKind };
        if (!read) { out.push(base); continue; }
        const why = whyUnreadable(j, v);
        if (why) { out.push({ ...base, error: why }); continue; }
        const r = await scanFlow(v.metadata, null, { describe: async (o) => s.objects[o] || null });
        out.push({ ...base, start: startInfo(v.metadata), records: r.records });
      }
      return out;
    })();
  }

  await test("flow object: the sample's groups, in run order, Process Builder between before and after, and API-name matching", async () => {
    const s = sample();
    const view = buildObjectView("Account", await entriesFrom(s), { objectLabel: "Account" });
    const names = (g) => g.items.map((i) => i.apiName);
    const g = (k) => view.groups.find((x) => x.key === k);
    assert.deepEqual(names(g("before")), ["Account_Defaults_Before_Save", "Account_Validate_Before_Save", "Account_Owner_Check", "Account_Late_Before_Save"]); // both 10: by API name; then none; then 1200
    assert.deepEqual(names(g("after")), ["Account_Notify_After_Save", "Account_Contact_Sync", "Account_Status_Router"]); // 20; then no order, by API name
    assert.deepEqual(names(g("delete")), ["Account_Delete_Guard"]);
    assert.deepEqual(g("after").items.map((i) => i.band), ["low", "none", "none"]);
    assert.equal(g("after").noOrderCount, 2, "the demo shows a block of flows with no trigger order");
    assert.equal(g("before").noOrderCount, 1);
    assert.deepEqual(names(view.process), ["Account_Status_Process"]); // Process Builder: its own part, no position
    assert.equal(view.process.items[0].kind, "Process Builder");
    assert.equal(view.process.items[0].band, undefined);
    assert.equal(view.process.items[0].when, "when a record is created or updated");
    assert.deepEqual(view.scheduled.map((i) => i.apiName), ["Account_Nightly_Review"]);
    assert.equal(view.scheduled[0].schedule, "Runs daily at 06:00, starting 2026-02-01");
    assert.deepEqual(view.changes.map((i) => i.apiName), ["Account_Bulk_Save", "Account_Cleanup_Remove", "Opportunity_Closed_Update_Account"]);
    assert.deepEqual(view.changes.find((i) => i.apiName === "Opportunity_Closed_Update_Account").steps.map((x) => x.op).sort(), ["get", "update"]);
    assert.ok(view.reads.some((i) => i.apiName === "Contact_Welcome"));
    // a flow that both reads and changes Account is listed once, under "change", with its read step too
    assert.ok(!view.reads.some((i) => i.apiName === "Opportunity_Closed_Update_Account"));
    assert.ok(view.reads.every((i) => i.steps.every((x) => x.op === "get")));
    assert.ok(!view.groups.some((x) => names(x).includes("Partner_Account_Welcome")), "another object with the same label is not Account");
    assert.ok(![...view.changes, ...view.reads, ...view.scheduled].some((i) => i.apiName === "Partner_Account_Welcome"));
    assert.deepEqual(view.unreadable.map((i) => i.apiName).sort(), ["Locked_Down_Flow", "pkg__Packaged_Sync"]);
    // the entry conditions
    const cond = (n) => view.groups.flatMap((x) => x.items).find((i) => i.apiName === n).conditions;
    assert.equal(cond("Account_Defaults_Before_Save").text, "Industry is blank");
    assert.equal(cond("Account_Validate_Before_Save").text, "[Type equals Customer] and ([Rating equals Hot] or [Industry equals Banking])");
    assert.equal(cond("Account_Notify_After_Save").text, "has a formula condition");
    assert.equal(cond("Account_Contact_Sync").has, false);
    assert.deepEqual(view.groups.flatMap((x) => x.items).find((i) => i.apiName === "Account_Notify_After_Save").paths,
      ["Follow up: 3 days after the time the record is saved", "Runs asynchronously, after the record is saved"]);
    // inactive flows are left out unless the tick box is on
    assert.ok(!names(g("before")).includes("Old_Status_Cleanup"), "an inactive flow is left out");
    const withInactive = buildObjectView("Account", await entriesFrom(s, { includeInactive: true }), { objectLabel: "Account" });
    const before = withInactive.groups.find((x) => x.key === "before").items;
    assert.deepEqual(before.map((i) => i.apiName), ["Account_Defaults_Before_Save", "Account_Validate_Before_Save", "Account_Owner_Check", "Account_Late_Before_Save", "Old_Status_Cleanup"]);
    assert.ok(before.at(-1).apiName === "Old_Status_Cleanup" && before.at(-1).band === "off" && !before.at(-1).isActive, "the inactive flow shows last, marked not active");
    assert.ok(before.find((i) => i.apiName === "Account_Owner_Check").versionKind === "active");
    // Partner_Account__c has its own flow
    const partner = buildObjectView("Partner_Account__c", await entriesFrom(s), { objectLabel: "Account" });
    assert.deepEqual(partner.groups.flatMap((x) => x.items).map((i) => i.apiName), ["Partner_Account_Welcome"]);
    assert.equal(partner.changes.length + partner.reads.length, 0);
    // the whole-record save of Account_Bulk_Save counts as a change, and the loop item's save is a Contact change
    assert.deepEqual((await buildObjectViewFor(s, "Contact")).changes.map((i) => i.apiName), ["Account_Contact_Sync"]);
  });

  async function buildObjectViewFor(s, object) {
    return buildObjectView(object, await entriesFrom(s), { objectLabel: object });
  }

  await test("flow object: matched by API name, never by label, even when two objects share a label", () => {
    const a = FD({ id: "300000000000001AAA", apiName: "On_Account", triggerObject: "Account", triggerObjectName: "Account" });
    const b = FD({ id: "300000000000002AAA", apiName: "On_Partner", triggerObject: "Account", triggerObjectName: "Partner_Account__c" });
    const c = FD({ id: "300000000000003AAA", apiName: "Label_Only", triggerObject: "Account", triggerObjectName: "" }); // an old org: no API name in the list
    const view = buildObjectView("Account", [entry(a), entry(b), entry(c)], { objectLabel: "Account", partial: true });
    assert.deepEqual(view.groups.flatMap((g) => g.items).map((i) => i.apiName), ["On_Account"]);
    assert.equal(view.pending, 1); // Label_Only waits for its contents; its label is never used to place it
    // when the contents say Account, it is placed by the start element's object
    const full = buildObjectView("Account", [entry(a), entry(b), entry(c, { start: startOf(), records: [] })], { objectLabel: "Account" });
    assert.deepEqual(full.groups.flatMap((g) => g.items).map((i) => i.apiName).sort(), ["Label_Only", "On_Account"]);
    // case does not matter in API names
    assert.equal(buildObjectView("ACCOUNT", [entry(a)], {}).groups[1].items.length, 1);
  });

  await test("flow object: before the contents are read only the list's facts show; an unreadable flow keeps its place when the list names its object", () => {
    const d1 = FD({ apiName: "A1", hasAsyncPath: true });
    const d2 = FD({ apiName: "A2", triggerType: "RecordBeforeSave" });
    const view = buildObjectView("Account", [entry(d1), entry(d2, { error: { plain: "Salesforce would not let us read this flow.", raw: "x" } })], { partial: true, objectLabel: "Account" });
    const after = view.groups[1].items[0];
    assert.equal(after.detailsKnown, false);
    assert.equal(after.conditions, null);
    assert.deepEqual(after.paths, ["Has a path that runs asynchronously"]);
    assert.equal(after.pathsPartial, true);
    const before = view.groups[0].items[0];
    assert.equal(before.unreadable.plain, "Salesforce would not let us read this flow.");
    assert.deepEqual(view.changes.concat(view.reads), []);
    assert.equal(objectSummary(view), "2 flows run when Account records are saved or deleted (2 active).");
    const pend = buildObjectView("Account", [entry(FD({ triggerType: "", triggerObjectName: "", triggerObject: "" }))], { partial: true });
    assert.match(objectSummary(pend), /No flow runs when Account records are saved or deleted\. Still reading 1 other flow to find the rest\.$/);
    // an unreadable flow of no known object is listed apart; one that names another object is not our business
    const other = buildObjectView("Account", [entry(FD({ triggerObjectName: "Case" }), { error: { plain: "p", raw: "" } }), entry(FD({ apiName: "Unk", triggerType: "", triggerObjectName: "" }), { error: { plain: "p", raw: "" } })], { objectLabel: "Account" });
    assert.deepEqual(other.unreadable.map((i) => i.apiName), ["Unk"]);
  });

  await test("flow object: summary line", async () => {
    const view = buildObjectView("Account", await entriesFrom(sample()), { objectLabel: "Account" });
    assert.equal(objectSummary(view), "9 flows run when Account records are saved or deleted (9 active), 1 runs on a schedule, 3 more change them and 1 more only reads them.");
  });

  await test("flow object: the CSV has one row per step, a row for a flow with none, and a row for each flow we could not look inside", async () => {
    const view = buildObjectView("Account", await entriesFrom(sample()), { objectLabel: "Account" });
    const rows = objectCsvRows(view);
    assert.deepEqual(rows[0], OBJECT_CSV_HEADER);
    assert.ok(rows.every((r) => r.length === OBJECT_CSV_HEADER.length));
    const col = (n) => OBJECT_CSV_HEADER.indexOf(n);
    const of = (api) => rows.filter((r) => r[col("Flow API name")] === api);
    assert.equal(of("Account_Defaults_Before_Save").length, 1); // no step on Account: one row for the flow
    assert.deepEqual(of("Account_Defaults_Before_Save")[0].slice(0, 10), [
      "Before the record is saved", 10, "Runs in this order", "Account Defaults (before save)", "Account_Defaults_Before_Save", "Record-triggered flow", "Yes", "When a record is created", "Industry is blank", "",
    ]);
    const nightly = of("Account_Nightly_Review");
    assert.equal(nightly.length, 1);
    assert.equal(nightly[0][col("Section")], "Runs on a schedule");
    assert.equal(nightly[0][col("Runs")], "Runs daily at 06:00, starting 2026-02-01");
    assert.equal(nightly[0][col("What it does")], "updates");
    assert.equal(of("Account_Status_Process")[0][col("Flow type")], "Process Builder");
    const opp = of("Opportunity_Closed_Update_Account");
    assert.deepEqual(opp.map((r) => r[col("Section")]), ["Other flows that change these records", "Other flows that change these records"]); // reads and changes: once, under change
    assert.deepEqual(opp.map((r) => r[col("What it does")]).sort(), ["reads", "updates"]);
    assert.match(of("pkg__Packaged_Sync")[0][col("Note")], /^Could not look inside: This flow comes from an installed package/);
    assert.equal(of("pkg__Packaged_Sync")[0][col("Section")], "Could not look inside (may also use these records)");
    // the order in the file is the order on the page
    const order = rows.slice(1).filter((r) => r[col("Section")] === "After the record is saved").map((r) => [r[col("Flow API name")], r[col("Trigger order")], r[col("Run order")]]);
    assert.deepEqual(order, [
      ["Account_Notify_After_Save", 20, "Runs in this order"], ["Account_Contact_Sync", "", "No trigger order: order not known"], ["Account_Status_Router", "", "No trigger order: order not known"],
    ]);
    assert.equal(of("Account_Status_Process")[0][col("Section")], "Process Builder processes");
    assert.equal(of("Account_Status_Process")[0][col("Run order")], "");
    // a formula-looking flow name is guarded
    const evil = buildObjectView("Account", [entry(FD({ label: "=cmd()", apiName: "E" }), { start: startOf(), records: [] })], {});
    assert.ok(objectCsvText(evil).includes("'=cmd()"));
    assert.equal(objectCsvFileName("Account", "202601011200"), "flows_on_Account_202601011200.csv");
  });

  await test("flow usage: the file name stamp is the person's local time, not UTC", () => {
    // Built from local parts, so it holds in any time zone (in a zone that is not UTC the UTC form would differ).
    const d = new Date(2026, 10, 25, 23, 7); // 25 Nov 2026 23:07 local
    assert.equal(localStamp(d), "202611252307");
    const early = new Date(2026, 0, 2, 0, 5);
    assert.equal(localStamp(early), "202601020005");
    assert.match(localStamp(), /^\d{12}$/);
    assert.equal(csvFileName({ kind: "text", text: "x" }, localStamp(d)), "flows_using_text_x_202611252307.csv");
  });

  await test("flow usage: starting a search drops the technical notes of the one before", () => {
    const first = startSearchNotes(["Starting values: x"]);
    assert.deepEqual(first.tech, ["Starting values: x"]);
    assert.deepEqual(first.pending, []);
    const second = startSearchNotes(first.pending); // a later search: nothing carried over
    assert.deepEqual(second.tech, []);
    const input = ["a"];
    startSearchNotes(input).tech.push("b");
    assert.deepEqual(input, ["a"], "the input list is not changed");
    assert.match(RUN_ORDER_RULE, /^Flows run in this order\./);
  });

  await test("flow object: Process Builder and scheduled flows give their object from their own contents", () => {
    const pb = startInfo({ processType: "Workflow", processMetadataValues: [{ name: "ObjectType", value: { stringValue: "Contact" } }, { name: "TriggerType", value: { stringValue: "onCreateOnly" } }] });
    assert.deepEqual([pb.object, pb.isProcess, pb.processTrigger], ["Contact", true, "onCreateOnly"]);
    assert.equal(startInfo({ processType: "Workflow", variables: [{ name: "myVariable_current", objectType: "Case" }] }).object, "Case");
    assert.equal(startInfo({ start: { object: "Lead", triggerType: "Scheduled" } }).object, "Lead");
    assert.equal(startInfo({ variables: [{ name: "myVariable_current", objectType: "Case" }] }).object, null); // not a process: not guessed
    assert.equal(startInfo(null).object, null);
  });

  await test("flow reads: the list asks for the trigger object's API name and the async-path flag, and drops a column the org rejects", async () => {
    const rec = { DurableId: "300000000000001AAA", ApiName: "F", Label: "F", ProcessType: "AutoLaunchedFlow", TriggerType: "RecordAfterSave", RecordTriggerType: "Update", IsActive: true,
      TriggerObjectOrEventLabel: "Account", TriggerObjectOrEvent: { QualifiedApiName: "Partner_Account__c" }, HasAsyncAfterCommitPath: true, TriggerOrder: 7, LastModifiedDate: "2026-01-01T00:00:00.000+0000" };
    const log = [];
    const defs = await readFlowList(fakeApi([[/FROM FlowDefinitionView/, () => [rec]]], log));
    assert.match(log[0].q, /TriggerObjectOrEvent\.QualifiedApiName/);
    assert.deepEqual([defs[0].triggerObject, defs[0].triggerObjectName, defs[0].hasAsyncPath, defs[0].triggerOrder], ["Account", "Partner_Account__c", true, 7]);
    const log2 = [];
    const api = fakeApi([[/TriggerObjectOrEvent\.Qualified/, () => ({ fail: "No such column 'TriggerObjectOrEvent' on entity 'FlowDefinitionView'", code: "INVALID_FIELD" })], [/FROM FlowDefinitionView/, () => [rec]]], log2);
    const again = await readFlowList(api);
    assert.equal(again.length, 1);
    assert.ok(log2.at(-1).q.includes("TriggerOrder") && !log2.at(-1).q.includes("TriggerObjectOrEvent."), "only the rejected column is left out");
    assert.equal(log2.length, 2);
  });

  await test("flow page: the object view runs when an object is picked, shares the cache, follows the tick box, and downloads its own CSV", () => {
    const page = text("tools/flow-usage/flow-usage.js");
    assert.match(page, /if \(it\.kind === "object"\) \{ setObject\(it\.o\); runObject\(it\.o\)/);
    assert.match(page, /kind: "object", object: o\.name/);
    assert.match(page, /target\.kind === "object" \? doRunObject/);
    assert.match(page, /readVersions\(\(id\) => source\.version\(id\), list\.slice\(i, i \+ READ_SLICE\), state\.cache/); // the same cache as the field search
    assert.match(page, /versionsToRead\(state\.defs, \{ includeInactive: \$\("#inactive"\)\.checked \}\)/);
    assert.ok(!/[Cc]reatedDate|state\.created|unconfirmed/.test(page + text("tools/flow-usage/flow-usage-object.js") + text("tools/flow-usage/flow-usage-read.js")), "no created-date read");
    assert.match(page, /objectCsvRows\(state\.objectView\)/);
    assert.match(page, /if \(!field\) \{ runObject\(obj\)/); // from a record page or list view
    assert.ok(!/TriggerObjectOrEventLabel|\.triggerObject\b/.test(page), "the page never matches on a label");
    const lib = text("tools/flow-usage/flow-usage-object.js");
    assert.ok(!/\.triggerObject\b(?!Name)/.test(lib.replace(/\/\/.*$/gm, "").replace(/\/\*\*[\s\S]*?\*\//g, "")), "flow-usage-object.js never reads the label");
    const html = text("tools/flow-usage/flow-usage.html");
    for (const id of ["objectView", "objSummary", "objSections", "objDownload", "fieldView"]) assert.ok(html.includes(`id="${id}"`), id);
    assert.ok(/id="download"[^>]*>Download CSV<\/button>/.test(html) && /id="objDownload"[^>]*>Download CSV<\/button>/.test(html) && !html.includes("Download for Excel"), "both download buttons read Download CSV");
  });

  // ---------- other places (Salesforce's dependency list) ----------

  const OBJ_ID = "01I000000000001AAA";
  const FLD_ID = "00N000000000001AAA";
  const dep = (type, id, name, ns = null) => ({ MetadataComponentId: id, MetadataComponentName: name, MetadataComponentType: type, MetadataComponentNamespace: ns });
  const placesRoutes = (extra = []) => [
    [/FROM CustomObject WHERE DeveloperName = 'Rec'/, () => [{ Id: OBJ_ID }]],
    [/FROM CustomField WHERE TableEnumOrId = '01I000000000001AAA' AND DeveloperName = 'Amount'/, () => [{ Id: FLD_ID }]],
    [/FROM CustomField WHERE TableEnumOrId = 'Account' AND DeveloperName = 'Status'/, () => [{ Id: "00N000000000002AAA" }]],
    [/FROM MetadataComponentDependency/, () => [
      dep("ApexClass", "01p000000000001AAA", "Reader"), dep("ApexClass", "01p000000000001AAA", "Reader"), dep("ApexTrigger", "01q000000000001AAA", "Trig"),
      dep("CustomField", "00N000000000009AAA", "Double"), dep("ValidationRule", "03d000000000001AAA", "Not_Negative"), dep("PromptVersion", "0Pv000000000001AAA", "Coach"),
      dep("Flow", "301000000000001AAA", "Router"), dep("LookupFilter", "0DG000000000001AAA", "nf_Opportunity_Account"),
    ]],
    [/FROM CustomField WHERE Id IN/, () => [{ Id: "00N000000000009AAA", EntityDefinition: { QualifiedApiName: "Rec__c", Label: "Rec" } }]],
    [/FROM ValidationRule WHERE Id IN/, () => [{ Id: "03d000000000001AAA", EntityDefinition: { QualifiedApiName: "Rec__c", Label: "Rec" } }]],
    [/FROM LookupFilter WHERE Id IN/, () => [{ Id: "0DG000000000001AAA", SourceFieldDefinitionId: "Opportunity.Account" }]],
    [/FROM Flow WHERE Id IN/, () => [{ Id: "301000000000001AAA", DefinitionId: "300000000000001AAA", Definition: { DeveloperName: "Account_Router" } }]],
    ...extra,
  ];
  const FIELD = { kind: "field", object: "Rec__c", field: "Amount__c", objectLabel: "Rec", fieldLabel: "Amount" };

  await test("places: API names split into developer name and namespace; __c, __mdt and __e are covered, other kinds are said to be unsupported", () => {
    assert.deepEqual(splitApiName("Amount__c"), { custom: true, other: false, ns: "", dev: "Amount", suffix: "c" });
    assert.deepEqual(splitApiName("acme__Amount__c"), { custom: true, other: false, ns: "acme", dev: "Amount", suffix: "c" });
    assert.deepEqual(splitApiName("Thing__mdt"), { custom: true, other: false, ns: "", dev: "Thing", suffix: "mdt" });
    assert.equal(splitApiName("acme__Evt__e").ns, "acme");
    assert.equal(splitApiName("Name").custom, false);
    assert.equal(splitApiName("Name").other, false);
    assert.equal(splitApiName("Big__b").custom, false);
    assert.equal(splitApiName("Big__b").other, true);
    assert.equal(covered({ kind: "field", object: "Account", field: "Industry" }), false);
    assert.equal(covered({ kind: "field", object: "Account", field: "Status__c" }), true);
    assert.equal(covered({ kind: "field", object: "Rec__c", field: "Name" }), false);
    assert.equal(covered({ kind: "object", object: "Account" }), false);
    assert.equal(covered({ kind: "object", object: "Rec__c" }), true);
    assert.equal(covered({ kind: "text", text: "x" }), false);
    // a custom metadata type, a platform event and their fields were read from a sandbox and answer like a custom object
    assert.equal(coverage({ kind: "object", object: "Setting__mdt" }), "yes");
    assert.equal(coverage({ kind: "object", object: "Evt__e" }), "yes");
    assert.equal(coverage({ kind: "field", object: "Setting__mdt", field: "Flag__c" }), "yes");
    assert.equal(coverage({ kind: "field", object: "Evt__e", field: "Note__c" }), "yes");
    assert.equal(coverage({ kind: "field", object: "Setting__mdt", field: "DeveloperName" }), "standard");
    // kinds not checked get their own true message, never "custom objects only"
    for (const t of [{ kind: "object", object: "Big__b" }, { kind: "object", object: "Ext__x" }, { kind: "field", object: "Ext__x", field: "Col__c" }, { kind: "field", object: "Big__b", field: "Name__c" }]) {
      assert.equal(coverage(t), "other");
      assert.deepEqual(unreadResult(t), { status: "unsupported" });
    }
    assert.equal(unreadResult({ kind: "object", object: "Rec__c" }), null);
    const m = placesModel({ status: "unsupported" }, { kind: "object", object: "Ext__x", objectLabel: "Ext" });
    assert.equal(m.lead, unsupportedText("Ext"));
    assert.match(m.lead, /__mdt/);
    assert.match(m.lead, /another kind of object/);
    assert.ok(!/custom fields and custom objects only/.test(m.lead));
  });

  await test("places: a custom metadata type and a platform event are looked up like a custom object; their fields through the object's Id", async () => {
    for (const [obj, fld, dev] of [["Setting__mdt", "Flag__c", "Setting"], ["Evt__e", "Note__c", "Evt"]]) {
      const log = [];
      const api = fakeApi([
        [new RegExp(`FROM CustomObject WHERE DeveloperName = '${dev}' AND NamespacePrefix = null`), () => [{ Id: OBJ_ID }]],
        [/FROM CustomField WHERE TableEnumOrId = '01I000000000001AAA' AND DeveloperName = '(Flag|Note)'/, () => [{ Id: FLD_ID }]],
        [/FROM MetadataComponentDependency WHERE RefMetadataComponentId = '(00N|01I)000000000001AAA'/, () => [dep("ApexClass", "01p000000000001AAA", "Reader")]],
      ], log);
      const f = await readPlaces(api, { kind: "field", object: obj, field: fld });
      assert.equal(f.status, "ok");
      assert.equal(f.rows.length, 1);
      const o = await readPlaces(api, { kind: "object", object: obj });
      assert.equal(o.status, "ok");
      assert.ok(log.every((c) => c.method === "GET" && c.tooling));
    }
    const log = [];
    assert.equal((await readPlaces(fakeApi([], log), { kind: "object", object: "Ext__x" })).status, "unsupported");
    assert.equal(log.length, 0, "nothing is asked for a kind that was not checked");
  });

  await test("places: queries escape values, filter by table, and use the namespace or null", () => {
    assert.equal(customObjectQuery("Rec__c"), "SELECT Id FROM CustomObject WHERE DeveloperName = 'Rec' AND NamespacePrefix = null");
    assert.equal(customObjectQuery("acme__Rec__c"), "SELECT Id FROM CustomObject WHERE DeveloperName = 'Rec' AND NamespacePrefix = 'acme'");
    assert.match(customFieldQuery("Account", "Status__c"), /TableEnumOrId = 'Account' AND DeveloperName = 'Status' AND NamespacePrefix = null$/);
    assert.match(customFieldQuery("01I000000000001AAA", "acme__Amount__c"), /TableEnumOrId = '01I000000000001AAA' AND DeveloperName = 'Amount' AND NamespacePrefix = 'acme'$/);
    assert.match(customFieldQuery("A'B", "X'Y__c"), /'A\\'B'.*'X\\'Y'/);
    assert.equal(dependencyQuery(FLD_ID), `SELECT MetadataComponentId, MetadataComponentName, MetadataComponentType, MetadataComponentNamespace FROM MetadataComponentDependency WHERE RefMetadataComponentId = '${FLD_ID}' LIMIT 2000`);
    assert.ok(!/COUNT/.test(dependencyQuery(FLD_ID)));
    assert.equal(labelQuery("ValidationRule", ["a", "b"]), "SELECT Id, EntityDefinition.QualifiedApiName, EntityDefinition.Label FROM ValidationRule WHERE Id IN ('a', 'b')");
  });

  await test("places: a custom field on a custom object is found through the object Id, then one dependency query; everything is a Tooling GET", async () => {
    const log = [];
    const r = await readPlaces(fakeApi(placesRoutes(), log), FIELD);
    assert.equal(r.status, "ok");
    assert.equal(r.rows.length, 8);
    assert.equal(r.objectOf["00N000000000009AAA"].label, "Rec");
    assert.equal(r.objectOf["03d000000000001AAA"].api, "Rec__c");
    assert.deepEqual(r.objectOf["0DG000000000001AAA"], { api: "Opportunity", label: "Opportunity" }, "a lookup filter is on the object that holds the lookup");
    assert.deepEqual(r.flowDefOf["301000000000001AAA"], { defId: "300000000000001AAA", apiName: "Account_Router" });
    assert.ok(log.every((c) => c.method === "GET" && c.tooling));
    assert.equal(log.filter((c) => /MetadataComponentDependency/.test(c.q)).length, 1);
    assert.ok(log.findIndex((c) => /FROM CustomObject/.test(c.q)) < log.findIndex((c) => /FROM CustomField WHERE Table/.test(c.q)));
  });

  await test("places: a custom field on a standard object uses the object's API name; a namespaced one asks for its prefix", async () => {
    const log = [];
    const r = await readPlaces(fakeApi(placesRoutes(), log), { kind: "field", object: "Account", field: "Status__c" });
    assert.equal(r.status, "ok");
    assert.ok(!log.some((c) => /FROM CustomObject/.test(c.q)), "no object lookup for a standard object");
    const log2 = [];
    const api = fakeApi([[/FROM CustomField WHERE TableEnumOrId = 'Account' AND DeveloperName = 'Status' AND NamespacePrefix = 'acme'/, () => [{ Id: FLD_ID }]], [/MetadataComponentDependency/, () => []]], log2);
    assert.equal((await readPlaces(api, { kind: "field", object: "Account", field: "acme__Status__c" })).status, "ok");
  });

  await test("places (#322): a custom field of Task, Event, OpenActivity or ActivityHistory is looked up under TableEnumOrId 'Activity'", async () => {
    for (const object of ["Task", "Event", "OpenActivity", "ActivityHistory"]) {
      const log = [];
      const api = fakeApi([
        [/FROM CustomField WHERE TableEnumOrId = 'Activity' AND DeveloperName = 'Score' AND NamespacePrefix = null/, () => [{ Id: FLD_ID }]],
        [/FROM CustomField WHERE TableEnumOrId = 'Activity' AND DeveloperName = 'Tag' AND NamespacePrefix = 'acme'/, () => [{ Id: FLD_ID }]],
        [/FROM MetadataComponentDependency/, () => [dep("ApexClass", "01p000000000001AAA", "Reader")]],
      ], log);
      const r = await readPlaces(api, { kind: "field", object, field: "Score__c" });
      assert.equal(r.status, "ok", object);
      assert.equal(r.rows.length, 1, object);
      assert.equal((await readPlaces(api, { kind: "field", object, field: "acme__Tag__c" })).status, "ok", `${object}: namespace kept`);
      assert.ok(!log.some((c) => c.q.includes(`TableEnumOrId = '${object}'`)), `${object}: its own name is never used`);
      assert.ok(!log.some((c) => /FROM CustomObject/.test(c.q)), `${object}: no object lookup`);
      assert.ok(log.every((c) => c.method === "GET" && c.tooling));
      assert.equal((await readPlaces(fakeApi([[/FROM CustomField/, () => []]]), { kind: "field", object, field: "Gone__c" })).status, "notfound", `${object}: not found under Activity`);
    }
    // another standard object still uses its own name
    const log = [];
    await readPlaces(fakeApi(placesRoutes(), log), { kind: "field", object: "Account", field: "Status__c" });
    assert.ok(log.some((c) => c.q.includes("TableEnumOrId = 'Account'")) && !log.some((c) => c.q.includes("TableEnumOrId = 'Activity'")));
  });

  await test("places: an object is looked up by its Id and its list is read; a field the org does not list is 'notfound'", async () => {
    const r = await readPlaces(fakeApi(placesRoutes()), { kind: "object", object: "Rec__c" });
    assert.equal(r.status, "ok");
    const nf = await readPlaces(fakeApi([[/FROM CustomObject/, () => [{ Id: OBJ_ID }]], [/FROM CustomField/, () => []]]), FIELD);
    assert.equal(nf.status, "notfound");
    const nobj = await readPlaces(fakeApi([[/FROM CustomObject/, () => []]]), FIELD);
    assert.equal(nobj.status, "notfound");
  });

  await test("places: a standard field or object is answered with no query at all", async () => {
    const log = [];
    const api = fakeApi([], log);
    for (const t of [{ kind: "field", object: "Account", field: "Industry" }, { kind: "field", object: "Rec__c", field: "Name" }, { kind: "object", object: "Account" }]) {
      assert.equal((await readPlaces(api, t)).status, "standard");
    }
    assert.equal(log.length, 0);
    const m = placesModel({ status: "standard" }, { kind: "field", object: "Account", field: "Industry", fieldLabel: "Industry" });
    assert.equal(m.lead, standardText("Industry"));
    assert.match(m.lead, /custom fields and custom objects only/);
    assert.match(m.lead, /flow results still cover it/);
  });

  await test("places: a failed query keeps the flow results alone, says so in one plain line, and keeps the raw text apart", async () => {
    const r = await readPlaces(fakeApi([[/FROM CustomObject/, () => ({ fail: "INSUFFICIENT_ACCESS on MetadataComponentDependency" })]]), FIELD);
    assert.equal(r.status, "failed");
    const m = placesModel(r, FIELD);
    assert.equal(m.lead, failureText);
    assert.match(m.raw, /INSUFFICIENT_ACCESS/);
    assert.ok(!m.lead.includes("INSUFFICIENT"));
    assert.equal(m.groups.length, 0);
    // a failed which-object read is soft
    const soft = await readPlaces(fakeApi(placesRoutes().filter(([re]) => !/ValidationRule WHERE Id/.test(re.source)).concat([[/ValidationRule WHERE Id/, () => ({ fail: "no" })]])), FIELD);
    assert.equal(soft.status, "ok");
    assert.equal(soft.labelsFailed, true);
    assert.match(placesModel(soft, FIELD).notes.join(" "), /could not be read/);
    // an expired session keeps its own words
    const auth = placesModel({ status: "failed", auth: true, error: { message: "Your Salesforce session has expired." } }, FIELD);
    assert.match(auth.lead, /session has expired/);
  });

  await test("places: kinds have plain words; an unknown type is split into words, never dropped", () => {
    assert.equal(kindLabel("ApexClass"), "Apex class");
    assert.equal(kindLabel("ApexPage"), "Visualforce page");
    assert.equal(kindLabel("Layout"), "Page layout");
    assert.equal(kindLabel("FlexiPage"), "Lightning page");
    assert.equal(kindLabel("CustomField"), "Formula or other field");
    assert.equal(kindLabel("WebLink"), "Button or link");
    assert.equal(kindLabel("PromptVersion"), "Prompt version");
    assert.equal(kindLabel("SomeNewThing2"), "Some new thing2");
    assert.equal(kindLabel(""), "Other");
    const g = groupItems(normalizeRows([dep("PromptVersion", "1", "P"), dep("ApexClass", "2", "Z"), dep("ApexClass", "3", "a"), dep("Layout", "4", "L")]));
    assert.deepEqual(g.map((x) => x.label), ["Apex class", "Page layout", "Prompt version"]);
    assert.deepEqual(g[0].items.map((i) => i.shown), ["a", "Z"]);
  });

  await test("places: a repeated type and Id is shown once; a custom field gets __c back and a namespace its prefix", () => {
    const items = normalizeRows([dep("ApexClass", "A", "X"), dep("ApexClass", "A", "X"), dep("ApexTrigger", "A", "X"), dep("CustomField", "F", "Double"), dep("ApexClass", "N", "Thing", "acme")]);
    assert.equal(items.length, 4);
    assert.equal(displayName(items[2]), "Double__c");
    assert.equal(displayName(items[3]), "acme__Thing");
  });

  await test("places: groups carry counts and the object a field or rule is on", () => {
    const r = { status: "ok", rows: [dep("ValidationRule", "V", "Not_Negative"), dep("CustomField", "F", "Double"), dep("ApexClass", "C", "Reader")], objectOf: { V: { api: "Rec__c", label: "Rec" }, F: { api: "Rec__c", label: "Rec" } } };
    const m = placesModel(r, FIELD);
    assert.equal(m.total, 3);
    assert.match(m.lead, /names 3 other places that use Amount/);
    assert.equal(m.groups.find((g) => g.type === "ValidationRule").items[0].objectLabel, "Rec");
    const lines = placesLines(m).join("\n");
    assert.match(lines, /Validation rule \(1\):\n- Not_Negative \(on Rec\)/);
    assert.match(lines, /Apex class \(1\):\n- Reader/);
    assert.ok(!lines.includes("00N") && !lines.includes("03d"), "no raw Ids in the text");
    assert.equal(placesModel({ status: "ok", rows: [] }, FIELD).lead, "Salesforce's dependency list shows nothing else that uses Amount.");
    assert.equal(placesModel({ status: "ok", rows: [dep("Layout", "L", "A")] }, FIELD).lead.includes("1 other place that uses"), true);
  });

  await test("places: 2,000 rows read means the list may be incomplete, and says so (page, text and CSV)", async () => {
    const rows = Array.from({ length: LIST_LIMIT }, (_, i) => dep("ApexClass", `01p${String(i).padStart(12, "0")}AAA`, `C${i}`));
    const r = await readPlaces(fakeApi([[/CustomObject/, () => [{ Id: OBJ_ID }]], [/CustomField WHERE Table/, () => [{ Id: FLD_ID }]], [/MetadataComponentDependency/, () => rows]]), FIELD);
    assert.equal(r.capped, true);
    const m = placesModel(r, FIELD);
    assert.ok(m.notes.includes(capText));
    assert.match(capText, /2,000/);
    assert.match(capText, /may be incomplete/);
    assert.ok(placesLines(m).includes(capText));
    assert.ok(placesCsvRows(m).some((row) => row[0] === capText));
    assert.equal(m.total, 2000);
    const under = await readPlaces(fakeApi(placesRoutes()), FIELD);
    assert.equal(under.capped, false);
  });

  await test("places: flows the flow search already showed are left out; one it did not find has its own heading", () => {
    const r = { status: "ok", rows: [dep("Flow", "1", "Router"), dep("Flow", "2", "Legacy Sync"), dep("ApexClass", "3", "C")] };
    const m = placesModel(r, FIELD, [{ label: "router", apiName: "Account_Router" }]);
    assert.deepEqual(m.missed.map((i) => i.shown), ["Legacy Sync"]);
    assert.ok(!m.groups.some((g) => g.type === "Flow"));
    assert.equal(m.total, 2);
    assert.match(placesLines(m).join("\n"), new RegExp(`${missedHeading} \\(1\\):\\n- Legacy Sync`));
    // an API name matches too; an object search has no flow search to compare with, so flows are an ordinary group
    assert.equal(placesModel(r, FIELD, [{ label: "x", apiName: "Legacy Sync" }, { label: "Router" }]).missed.length, 0);
    const om = placesModel(r, { kind: "object", object: "Rec__c", objectLabel: "Rec" });
    assert.ok(om.groups.some((g) => g.type === "Flow"));
    assert.equal(om.missed.length, 0);
    assert.deepEqual(splitFlows([{ type: "Flow", name: "A" }], null).rest.length, 1);
  });

  await test("places: for an object the short list is explained and points to the fields", () => {
    const m = placesModel({ status: "ok", rows: [dep("QuickAction", "Q", "Rec__c.New")] }, { kind: "object", object: "Rec__c", objectLabel: "Rec" });
    assert.ok(m.notes.includes(OBJECT_NOTE));
    assert.match(OBJECT_NOTE, /short/);
    assert.match(OBJECT_NOTE, /field/);
    assert.ok(!placesModel({ status: "ok", rows: [] }, FIELD).notes.includes(OBJECT_NOTE));
  });

  await test("places: ticket text lists each flow once; a flow both sure and possible is only under 'use it'; counts equal the page's", () => {
    const def = (apiName, label) => ({ apiName, label, namespace: "" });
    const a = def("Flow_A", "Flow A");
    const b = def("Flow_B", "Flow B");
    const r = buildResults([
      { def: a, versionId: "301000000000001AAA", versionKind: "active", hits: [{ kind: "Update", label: "u", element: "u", action: "sets", field: "Amount", ref: "Amount" }], possible: [{ kind: "Get", label: "g", element: "g", action: "uses", field: "Amount", ref: "Amount" }] },
      { def: a, versionId: "301000000000002AAA", versionKind: "latest", hits: [{ kind: "Update", label: "u", element: "u", action: "sets", field: "Amount", ref: "Amount" }], possible: [] },
      { def: b, versionId: "301000000000003AAA", versionKind: "active", hits: [], possible: [{ kind: "Get", label: "g", element: "g", action: "uses", field: "Amount", ref: "Amount" }] },
    ]);
    assert.equal(r.flowsSure, 1);
    const lists = flowLists(r);
    assert.deepEqual(lists, { sure: ["Flow A"], possible: ["Flow B"] });
    const m = placesModel({ status: "ok", rows: [] }, FIELD, []);
    const text = ticketText({ title: "t", flowNames: lists, model: m });
    assert.match(text, /Flows that use it \(1\):\n- Flow A\n\nFlows that may use it \(1\):\n- Flow B\n\nOther places:/);
    assert.equal((text.match(/Flow A/g) || []).length, 1);
    assert.match(ticketText({ title: "t", flowNames: { sure: [], possible: [] }, model: m }), /Flows that use it: none found\./);
  });

  await test("places: the ticket's 'may use it' number equals the page's 'N more flows may use it'", () => {
    const def = (n) => ({ apiName: n, label: n, namespace: "" });
    const hit = { kind: "Update", label: "u", element: "u", action: "sets", field: "Amount", ref: "Amount" };
    const poss = { kind: "Get", label: "g", element: "g", action: "uses", field: "Amount", ref: "Amount" };
    const r = buildResults([
      { def: def("Flow_A"), versionId: "301000000000001AAA", versionKind: "active", hits: [hit], possible: [poss] },
      { def: def("Flow_B"), versionId: "301000000000002AAA", versionKind: "active", hits: [hit], possible: [] },
      { def: def("Flow_C"), versionId: "301000000000003AAA", versionKind: "active", hits: [], possible: [poss] },
    ]);
    assert.equal(flowLists(r).possible.length, 1);
    assert.equal(r.flowsPossible, 1);
    assert.equal(flowLists(r).possible.length, r.flowsPossible);
  });

  await test("places: a field on another kind of object names the object, not the field, as the other kind", () => {
    const t = { kind: "field", object: "Foo__x", objectLabel: "", field: "Bar__c", fieldLabel: "" };
    const m = placesModel({ status: "unsupported" }, t);
    assert.match(m.lead, /Bar__c is on Foo__x, another kind of object, so the other places are not shown/);
    assert.ok(!/Bar__c is another kind/.test(m.lead));
    const m2 = placesModel({ status: "unsupported" }, { ...t, objectLabel: "Foo", fieldLabel: "Bar" });
    assert.match(m2.lead, /Bar is on Foo, another kind of object/);
  });

  await test("places: ticket text and CSV rows carry the same list, with no Ids; the CSV guards formula cells", () => {
    const r = { status: "ok", rows: [dep("ApexClass", "01p000000000001AAA", "Reader"), dep("Report", "00O000000000001AAA", "=HYPERLINK(1)"), dep("Flow", "301000000000009AAA", "Legacy")], objectOf: {} };
    const m = placesModel(r, FIELD, []);
    const text = ticketText({ title: "Where is Amount used?", flowNames: ["Router"], model: m });
    assert.match(text, /^Where is Amount used\?\n\nFlows that use it \(1\):\n- Router\n\nOther places:/);
    assert.match(text, /Apex class \(1\):\n- Reader/);
    assert.ok(!/01p0|00O0|3010/.test(text));
    assert.ok(!ticketText({ title: "t", flowNames: null, model: m }).includes("Flows that"));
    const rows = placesCsvRows(m);
    assert.deepEqual(rows[0].slice(1), ["Kind", "Name", "On object", "Note"]);
    assert.ok(rows.some((row) => row[1] === "Apex class" && row[2] === "Reader"));
    assert.ok(rows.some((row) => row[2] === "Legacy" && row[4] === missedHeading));
    const csv = toCsv(withPlaces([["A"], ["b"]], m));
    assert.ok(csv.includes("'=HYPERLINK(1)"));
    assert.ok(csv.includes("Reader"));
    assert.deepEqual(withPlaces([["A"]], null), [["A"]]);
    assert.equal(placesCsvRows(placesModel({ status: "standard" }, FIELD))[1][0], placesModel({ status: "standard" }, FIELD).lead);
  });

  await test("places: the demo sample has a long list, an unknown type, a repeated row and a flow the search did not find", () => {
    const d = sample().dependencies["Account.Status__c"];
    const rows = d.rows;
    const model = (known) => placesModel({ status: "ok", rows, objectOf: d.objectOf }, { kind: "field", object: "Account", field: "Status__c", fieldLabel: "Account Status" }, known);
    const m = model([{ label: "Account Status Router", apiName: "Account_Status_Router" }]);
    assert.ok(m.total > 40, "long list");
    assert.ok(m.groups.some((g) => g.label === "Prompt version"), "unknown type");
    assert.ok(normalizeRows(rows).length < rows.length, "repeated row");
    assert.deepEqual(m.missed.map((i) => i.shown), ["Legacy Status Sync"]);
    assert.equal(m.missed[0].versions, 3, "the demo flow has several version rows and is listed once");
    assert.ok(rows.filter((r) => r.MetadataComponentType === "Flow").length > new Set(rows.filter((r) => r.MetadataComponentType === "Flow").map((r) => r.MetadataComponentName)).size);
    assert.ok(m.groups.find((g) => g.type === "ValidationRule").items.every((i) => i.objectLabel));
    assert.ok(!JSON.stringify(sample().dependencies).match(/00D|005[0-9A-Za-z]{12}/));
    assert.ok(sample().dependencies["Partner_Account__c"].rows.every((r) => r.MetadataComponentType === "QuickAction"));
  });

  await test("places: the page shows the panel through textContent, reads the list beside the flows, for objects only, and adds it to both downloads", () => {
    const page = text("tools/flow-usage/flow-usage.js");
    const html = text("tools/flow-usage/flow-usage.html");
    for (const id of ["placesPanel", "placesLead", "placesGroups", "placesMissed", "placesNotes", "placesCopy"]) assert.ok(html.includes(`id="${id}"`), id);
    assert.match(page, /if \(target\.kind === "object"\) loadPlaces\(target, my\);\s*\n\s*else loadCoverage\(target, my\)/);
    assert.match(page, /withCoverage\(rows, state\.coverage\)/);
    assert.match(page, /withPlaces\(objectCsvRows\(state\.objectView\), state\.model\)/);
    assert.match(page, /state\.flowsDone !== c\.target\) return/);
    const code = page.slice(page.indexOf("function drawPlaces"), page.indexOf("async function doRun"));
    assert.ok(!/innerHTML|insertAdjacentHTML/.test(code));
    assert.match(code, /textContent = m\.lead/);
    assert.ok(!/00N|01I|\.id\b/.test(code.replace(/\/\/.*$/gm, "")), "no raw Ids drawn");
  });

  // Salesforce lists every saved version of a flow as its own row: 113 rows, 113 version Ids (prefix 301), 13 flows (seen in a sandbox).
  const FLOW_NAMES = Array.from({ length: 13 }, (_, i) => `Sample flow ${String.fromCharCode(65 + i)}`);
  const VERSIONS = [18, 14, 12, 10, 9, 9, 8, 8, 7, 6, 5, 4, 3]; // 113 in all
  const manyVersionRows = () => {
    const rows = [];
    let n = 0;
    FLOW_NAMES.forEach((name, i) => { for (let v = 0; v < VERSIONS[i]; v++) rows.push(dep("Flow", `301${String(++n).padStart(12, "0")}AAA`, name)); });
    for (let i = 0; i < 35; i++) rows.push(dep("ApexClass", `01p${String(i).padStart(12, "0")}AAA`, `Class_${i}`));
    for (let i = 0; i < 8; i++) rows.push(dep("Layout", `00h${String(i).padStart(12, "0")}AAA`, `Account-Layout ${i}`));
    for (let i = 0; i < 7; i++) rows.push(dep("ValidationRule", `03d${String(i).padStart(12, "0")}AAA`, `Rule_${i}`));
    rows.push(dep("LookupFilter", "0DG000000000001AAA", "nf_Opportunity_Account"));
    return rows;
  };

  await test("places: versions of one flow count once (113 version rows, 13 flows, 51 other places)", () => {
    const rows = manyVersionRows();
    assert.equal(rows.filter((r) => r.MetadataComponentType === "Flow").length, 113);
    assert.equal(new Set(rows.filter((r) => r.MetadataComponentType === "Flow").map((r) => r.MetadataComponentId)).size, 113);
    const items = normalizeRows(rows);
    const flows = items.filter((i) => i.type === "Flow");
    assert.equal(flows.length, 13);
    assert.deepEqual(flows.map((f) => f.versions), VERSIONS);
    assert.equal(items.length, 64);
    assert.equal(versionsNote(flows[0]), " (18 versions)");
    assert.equal(versionsNote({ versions: 1 }), "");
    // nothing from the flow search: every flow is listed once, the lead counts each once
    const none = placesModel({ status: "ok", rows }, FIELD, []);
    assert.equal(none.total, 64);
    assert.match(none.lead, /names 64 other places/);
    assert.equal(none.missed.length, 13);
    assert.equal(new Set(none.missed.map((i) => i.shown)).size, 13, "no flow twice");
    assert.equal(none.groups.reduce((n, g) => n + g.items.length, 0), 51);
    // the same count in the ticket text and the CSV
    const lines = placesLines(none);
    assert.ok(lines.includes(`${missedHeading} (13):`));
    assert.equal(lines.filter((l) => l.startsWith("- Sample flow A")).length, 1);
    assert.ok(lines.includes("- Sample flow A (18 versions)"));
    const csv = placesCsvRows(none);
    assert.equal(csv.length - 1, 64);
    assert.equal(csv.filter((r) => r[2] === "Sample flow A").length, 1);
    assert.equal(csv.find((r) => r[2] === "Sample flow A")[4], `${missedHeading} (18 versions)`);
    // the flow search found 5 of them (by label, in any version): only the other 8 are left
    const some = placesModel({ status: "ok", rows }, FIELD, FLOW_NAMES.slice(0, 5).map((n) => ({ label: n, apiName: n.replace(/ /g, "_") })));
    assert.equal(some.missed.length, 8);
    assert.equal(some.total, 51 + 8);
    assert.match(some.lead, /names 59 other places/);
    // all of them found: only the 51 non-flow places remain and no flow heading
    const all = placesModel({ status: "ok", rows }, FIELD, FLOW_NAMES.map((n) => ({ label: n })));
    assert.equal(all.total, 51);
    assert.equal(all.missed.length, 0);
    assert.ok(!placesLines(all).join("\n").includes(missedHeading));
    // an object search has no flow list to compare with: flows are one group, still once each
    const obj = placesModel({ status: "ok", rows }, { kind: "object", object: "Rec__c", objectLabel: "Rec" });
    assert.equal(obj.groups.find((g) => g.type === "Flow").items.length, 13);
    assert.equal(obj.total, 64);
    // no other type repeats per version: the same names with different Ids stay separate
    assert.equal(normalizeRows([dep("ApexClass", "A1", "Same"), dep("ApexClass", "A2", "Same"), dep("ValidationRule", "V1", "Same"), dep("ValidationRule", "V2", "Same")]).length, 4);
  });

  await test("places: versions are joined by the flow they belong to when that was read, even when a version was renamed; the flow search matches by its Id", () => {
    const rows = [dep("Flow", "301000000000001AAA", "Old name"), dep("Flow", "301000000000002AAA", "New name"), dep("Flow", "301000000000003AAA", "Other"), dep("Flow", "301000000000003AAA", "Other")];
    const flowDefOf = { "301000000000001AAA": { defId: "300000000000001AAA", apiName: "The_Flow" }, "301000000000002AAA": { defId: "300000000000001AAA", apiName: "The_Flow" }, "301000000000003AAA": { defId: "300000000000002AAA", apiName: "Other" } };
    const items = normalizeRows(rows, flowDefOf);
    assert.equal(items.length, 2);
    assert.equal(items[0].versions, 2);
    assert.equal(items[1].versions, 1, "the same version Id twice is one version");
    const found = placesModel({ status: "ok", rows, flowDefOf }, FIELD, [{ id: "300000000000001AAA", label: "Renamed again", apiName: "x" }]);
    assert.deepEqual(found.missed.map((i) => i.shown), ["Other"]);
    // the version row of a flow the search found by API name only
    assert.equal(placesModel({ status: "ok", rows, flowDefOf }, FIELD, [{ label: "z", apiName: "The_Flow" }, { label: "Other" }]).missed.length, 0);
  });

  /** The ids of the real flow-usage.html: does each start hidden, and which element with an id is it inside? */
  const PAGE = (() => {
    const out = new Map();
    const stack = [];
    for (const m of text("tools/flow-usage/flow-usage.html").replace(/<!--[^]*?-->/g, "").matchAll(/<(\/?)([a-z][a-z0-9]*)([^>]*)>/gi)) {
      const [, close, tag, attrs] = m;
      if (close) { assert.equal(stack.pop()?.tag, tag, "flow-usage.html: tags do not nest"); continue; }
      const id = attrs.match(/\sid="([^"]*)"/)?.[1];
      const hidden = /\shidden(\s|=|$)/.test(attrs.replace(/"[^"]*"/g, '""'));
      assert.ok(id || !hidden, `a hidden <${tag}> has no id, so the stand-in cannot follow it`);
      if (id) out.set(`#${id}`, { hidden, parent: [...stack].reverse().find((e) => e.id)?.id || null });
      if (!/^(meta|link|input|br|img|hr)$/i.test(tag)) stack.push({ tag, id: id && `#${id}` });
    }
    return out;
  })();
  /** Would the person see it: neither it nor anything around it is hidden. */
  const visible = (nodes, sel) => {
    for (let s = sel; s; s = PAGE.get(s).parent) {
      assert.ok(PAGE.has(s), `${s} is not in flow-usage.html`);
      if (nodes[s] ? nodes[s].hidden : PAGE.get(s).hidden) return false;
    }
    return true;
  };

  /** Load the real page (flow-usage.js) against a fake document and a fake org, wait for `waitFor` to be drawn, run `check(nodes)`. */
  async function withPage({ search, routes, describes = {}, tag, waitFor, check }) {
    const nodes = {};
    const mk = (sel) => {
      const n = { hidden: PAGE.get(sel)?.hidden ?? false, disabled: false, textContent: "", value: "", children: [], handlers: {}, attrs: {}, className: "" };
      n.addEventListener = (t, f) => { (n.handlers[t] ||= []).push(f); };
      n.append = (...c) => { n.children.push(...c); };
      n.replaceChildren = (...c) => { n.children = c; n.textContent = ""; };
      n.setAttribute = (k, v) => { n.attrs[k] = v; if (k === "id") n.id = v; };
      n.removeAttribute = (k) => { delete n.attrs[k]; };
      n.focus = n.select = n.scrollIntoView = () => {};
      n.querySelector = () => mk();
      n.querySelectorAll = (q) => (q === "li[role=option]" ? n.children.filter((c) => c.attrs?.role === "option") : []);
      return n;
    };
    const saved = {};
    const set = (k, v) => { saved[k] = Object.getOwnPropertyDescriptor(globalThis, k); Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true }); };
    class FakeNode {}
    const api = fakeApi(routes);
    const before = Object.keys(describes).map((k) => [k, k in DESCRIBES, DESCRIBES[k]]);
    for (const [k, v] of Object.entries(describes)) DESCRIBES[k] = v;
    set("Node", FakeNode);
    set("location", { search, host: "127.0.0.1:8766", origin: "http://127.0.0.1:8766", protocol: "http:", port: "8766" });
    set("navigator", { userAgent: "test", clipboard: { writeText: async () => {} } });
    set("document", {
      title: "", activeElement: null,
      querySelector: (sel) => (nodes[sel] ||= mk(sel)),
      querySelectorAll: () => [],
      getElementById: (id) => nodes["#findList"]?.children.find((c) => c.id === id) || null,
      createTextNode: (data) => ({ data }),
      createElement: () => { const n = mk(); Object.setPrototypeOf(n, FakeNode.prototype); return n; },
    });
    set("fetch", async (url, opts) => {
      if (/^http:\/\/127\.0\.0\.1:8766\/sf/.test(url)) return api.fetch(url.replace("http://127.0.0.1:8766/sf", "https://test.example.com"), opts);
      throw new Error("no network in tests");
    });
    try {
      await import(`../tools/flow-usage/flow-usage.js?${tag}`);
      const end = Date.now() + 15000;
      while ((nodes[waitFor]?.hidden ?? true) && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
      assert.equal(nodes[waitFor]?.hidden, false, `${waitFor} was not drawn`);
      await check(nodes);
    } finally {
      for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
      for (const [k, had, v] of before) { if (had) DESCRIBES[k] = v; else delete DESCRIBES[k]; }
    }
  }
  const flatNode = (n) => (typeof n === "string" ? n : n?.data !== undefined ? n.data : `${n?.textContent || ""}${n?.attrs?.text ? "" : ""}${(n?.children || []).map(flatNode).join("")}`);

  await test("coverage: the page still draws the list when the flow read fails; the flows line says failed and Salesforce's flow is named", async () => {
    const routes = [
      [/FROM Organization/, () => [{ Id: "00D000000000001AAA", Name: "Test Org", IsSandbox: true }]],
      [/FROM FlowDefinitionView/, () => ({ fail: "INSUFFICIENT_ACCESS: you cannot read flows", code: "INSUFFICIENT_ACCESS" })],
      ...placesRoutes(),
    ];
    routes.objects = ["Rec__c"];
    await withPage({
      search: "?dev=1&object=Rec__c&field=Amount__c", routes, describes: { Rec__c: { fields: [{ name: "Amount__c", label: "Amount" }] } }, tag: "flow-read-fails", waitFor: "#coveragePanel",
      check: (nodes) => {
        const shown = nodes["#coverageList"].children.map(flatNode).join("\n");
        assert.match(nodes["#coverageSummary"].textContent, /^Checked \d+ of 22 places/);
        assert.match(shown, /Flows[\s\S]*?Not checked: the read failed/);
        assert.match(shown, /Flows Salesforce's list names \(1\)Salesforce's list says these use it; the flows could not be read, so open each one and check\./);
        assert.ok(!/flow search (above )?did not find/.test(shown), "no flow search ran, so nothing was 'not found'");
        assert.match(shown, /Opportunity/, "the object a lookup filter is on is shown");
        assert.match(shown, /Validation rules[\s\S]*?Checked: 1 found/);
        assert.match(shown, /Approval processes[\s\S]*?Not checked: needs a kind of read the pack does not do yet/);
        assert.equal(nodes["#placesPanel"]?.hidden ?? true, true, "a field search has no separate 'other places' panel");
        assert.equal(nodes["#error"].hidden, false, "the flow failure is still said");
        assert.equal(nodes["#download"].disabled, false, "the download still has the other places");
      },
    });
  });

  await test("coverage: a standard field on the page lists every place, says which were not checked, and has no download when nothing was found", async () => {
    const flowDef = { ManageableState: "unmanaged", Id: "300000000000001AAA", DurableId: "300000000000001AAA", ApiName: "Account_Router", Label: "Account Router", ActiveVersionId: "301000000000001AAA", LatestVersionId: "301000000000001AAA", IsActive: true, ProcessType: "AutoLaunchedFlow", NamespacePrefix: null };
    const routes = [
      [/FROM Organization/, () => [{ Id: "00D000000000001AAA", Name: "Test Org", IsSandbox: true }]],
      [/FROM FlowDefinitionView/, () => [flowDef, { ...flowDef, Id: "300000000000002AAA", DurableId: "300000000000002AAA", ApiName: "Pkg_Flow", Label: "Pkg Flow", ActiveVersionId: "301000000000002AAA", LatestVersionId: "301000000000002AAA", NamespacePrefix: "pkg" }]],
      [/FROM Flow WHERE Id = '301000000000001AAA'/, () => [{ Id: "301000000000001AAA", Metadata: { processType: "AutoLaunchedFlow", variables: [] } }]],
      [/FROM Flow WHERE Id = '301000000000002AAA'/, () => ({ fail: "no metadata", code: "NOPE" })],
    ];
    routes.objects = ["Account"];
    await withPage({
      search: "?dev=1&object=Account&field=Industry", routes, describes: { Account: { label: "Account", fields: [{ name: "Industry", label: "Industry" }] } }, tag: "standard-field", waitFor: "#coveragePanel",
      check: (nodes) => {
        const lines = nodes["#coverageList"].children;
        assert.equal(lines.length, 22, "one line per place");
        const shown = lines.map(flatNode).join("\n");
        assert.match(shown, /Validation rulesNot checked: the read failed/);
        assert.match(shown, /Buttons and linksNot checked: the read failed/);
        assert.ok(!/this page cannot look here yet/.test(shown), "every place of a standard field that can be read has a reader");
        assert.match(shown, /Flows[\s\S]*?Checked 1 of 2: 0 found; 1 could not be read/);
        assert.match(nodes["#coverageSummary"].textContent, /^Checked 1 of 22 places \(1 only in part\): nothing found\. Not checked: 21 \(see why below\)\. This is not the same as “not used”\.$/);
        assert.ok(!/not used anywhere/i.test(nodes["#coverageSummary"].textContent));
        assert.match(nodes["#summary"].textContent, /^No flow uses it in the 1 of 2 active flows that could be read\. 1 could not be read/);
        assert.ok(!/not used/i.test(nodes["#empty"].textContent), "the empty text does not say not used");
        assert.equal(nodes["#download"].disabled, true, "nothing found: no download");
      },
    });
  });

  // ---------- the page: the flows cannot be read, what is kept, and the search box (issue #365) ----------

  const ORG_ROUTE = [/FROM Organization/, () => [{ Id: "00D000000000001AAA", Name: "Test Org", IsSandbox: true }]];
  const REC_DESCRIBE = { Rec__c: { fields: [{ name: "Amount__c", label: "Amount" }, { name: "Name", label: "Name" }] } };
  const NO_ACCESS = { fail: "INSUFFICIENT_ACCESS: you cannot read flows", code: "INSUFFICIENT_ACCESS" };
  const until = async (f, what) => {
    const end = Date.now() + 10000;
    while (!f()) { if (Date.now() > end) assert.fail(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 5)); }
  };
  /** The search on screen is over (the cost line is written and "Read again" works again). */
  const finished = (nodes) => until(() => /This search used/.test(nodes["#cost"]?.textContent) && nodes["#readAgain"].disabled === false, "the search finishes");
  const press = (nodes, key) => nodes["#find"].handlers.keydown[0]({ key, preventDefault() {} });
  const typeIn = async (nodes, value) => { nodes["#find"].value = value; await nodes["#find"].handlers.input[0](); };
  // A new search starts only after an await, so the last search's cost line is wiped first: otherwise finished() would see it.
  const forgetCost = (nodes) => { if (nodes["#cost"]) nodes["#cost"].textContent = ""; };
  const searchFor = async (nodes, value) => { await typeIn(nodes, value); forgetCost(nodes); press(nodes, "Enter"); };
  const readAgain = (nodes) => { forgetCost(nodes); return nodes["#readAgain"].handlers.click[0](); };
  const shownText = (nodes, sel) => (nodes[sel]?.children || []).map(flatNode).join("\n");

  /** A field or text search whose flows could not be read: the view says so, and holds nothing from a flow search. */
  const assertFieldFlowsNotRead = (nodes, ending = /whether any flow uses it\.$/) => {
    for (const sel of ["#summary", "#searched", "#download"]) assert.ok(visible(nodes, sel), `${sel} can be seen`);
    assert.ok(!visible(nodes, "#objSummary"), "the object view is not on screen");
    assert.match(nodes["#summary"].textContent, /^The flows could not be read, so this page cannot say /);
    assert.match(nodes["#summary"].textContent, ending);
    for (const sel of ["#flows", "#possible", "#unreadable"]) assert.equal(nodes[sel]?.children.length ?? 0, 0, `${sel} is empty`);
    for (const sel of ["#empty", "#possiblePanel", "#unreadablePanel"]) assert.ok(!visible(nodes, sel), `${sel} is hidden`);
    const notes = nodes["#notes"].children.map(flatNode);
    // the fake org also has no answer for some of the other places; those say so here too, and nothing else does
    const rest = notes.filter((t) => !/^(apex|buttons|workflowRules|lightningComponents|routingRules|listViews): /.test(t));
    assert.equal(rest.length, 1, "only technical notes");
    assert.match(rest[0], /^Flows: INSUFFICIENT_ACCESS/);
  };
  const assertObjectFlowsNotRead = (nodes) => {
    for (const sel of ["#objSummary", "#objSearched", "#objDownload"]) assert.ok(visible(nodes, sel), `${sel} can be seen`);
    assert.ok(!visible(nodes, "#summary"), "the field view is not on screen");
    assert.equal(nodes["#objSummary"].textContent, "The flows could not be read, so this page cannot say which flows run on or use Rec__c.");
    assert.match(nodes["#objSearched"].textContent, /^Flows for Rec__c/);
    assert.equal(nodes["#objSections"].children.length, 0, "no flow sections");
    assert.equal(nodes["#objDownload"].disabled, true);
    assert.ok(!/Read \d+ flow/.test(shownText(nodes, "#notes")), "the notes do not claim flows were read");
    assert.match(shownText(nodes, "#notes"), /^Flows: INSUFFICIENT_ACCESS/);
  };

  await test("page: a first field search whose flow read fails shows the answer and the places, whichever arrives first", async () => {
    for (const late of ["flows", "places"]) {
      let release;
      const gate = new Promise((r) => { release = r; });
      const log = [];
      const base = placesRoutes();
      const routes = [
        ORG_ROUTE,
        [/FROM FlowDefinitionView/, async () => { if (late === "flows") await gate; return NO_ACCESS; }],
        [/FROM MetadataComponentDependency/, async () => { if (late === "places") await gate; return base.find(([re]) => re.test("FROM MetadataComponentDependency"))[1](); }],
        ...base.map(([re, f]) => [re, (q) => { log.push(q); return f(q); }]),
      ];
      routes.objects = ["Rec__c"];
      await withPage({
        search: "?dev=1&object=Rec__c&field=Amount__c", routes, describes: REC_DESCRIBE, tag: `first-field-fails-${late}-late`, waitFor: "#find",
        check: async (nodes) => {
          let copied = "";
          globalThis.navigator.clipboard.writeText = async (t) => { copied = t; };
          if (late === "flows") await until(() => log.some((q) => /FROM Flow WHERE Id IN/.test(q)), "the places are read");
          else await until(() => nodes["#error"]?.hidden === false, "the flow read fails");
          await new Promise((r) => setTimeout(r, 30));
          if (late === "places") assert.ok(visible(nodes, "#summary"), "the answer is there before the places are");
          release();
          await finished(nodes);
          assert.ok(visible(nodes, "#coverageSummary"), `the list can be seen (${late} late)`);
          assert.ok(visible(nodes, "#error"), "the failure is said");
          assertFieldFlowsNotRead(nodes);
          assert.equal(nodes["#download"].disabled, false, `the other places can be downloaded (${late} late)`);
          await nodes["#coverageCopy"].handlers.click[0]();
          assert.match(copied, /\n\nThe flows could not be read, so this page cannot say whether any flow uses it\.\n/);
        },
      });
    }
  });

  await test("page: a text search whose flow read fails says so, both as a first search and after an answer", async () => {
    let broken = true;
    const flowDef = { ManageableState: "unmanaged", Id: "300000000000001AAA", DurableId: "300000000000001AAA", ApiName: "Hello_Flow", Label: "Hello Flow", ActiveVersionId: "301000000000001AAA", LatestVersionId: "301000000000001AAA", IsActive: true, ProcessType: "AutoLaunchedFlow", NamespacePrefix: null };
    const routes = [
      ORG_ROUTE,
      [/FROM FlowDefinitionView/, () => (broken ? NO_ACCESS : [flowDef])],
      [/FROM Flow WHERE Id = '301/, () => [{ Id: "301000000000001AAA", Metadata: { processType: "AutoLaunchedFlow", textTemplates: [{ name: "t", text: "hello there" }] } }]],
    ];
    routes.objects = ["Rec__c"];
    await withPage({
      search: "?dev=1", routes, tag: "text-fails", waitFor: "#find",
      check: async (nodes) => {
        await until(() => /\S/.test(nodes["#org"]?.textContent || "") || nodes["#org"]?.children.length, "connected");
        assert.ok(!visible(nodes, "#summary"), "nothing shows before a search");
        await searchFor(nodes, "hello");
        await finished(nodes);
        assertFieldFlowsNotRead(nodes, /whether any flow contains that text\. Apex could not be read\.$/);
        assert.match(nodes["#searched"].textContent, /hello/);
        assert.equal(nodes["#download"].disabled, true, "nothing found in flows or Apex: nothing to download");
        broken = false;
        await searchFor(nodes, "hello");
        await finished(nodes);
        assert.equal(nodes["#flows"].children.length, 1);
        assert.equal(nodes["#download"].disabled, false);
        broken = true;
        await readAgain(nodes);
        await finished(nodes);
        assertFieldFlowsNotRead(nodes, /whether any flow contains that text\. Apex could not be read\.$/);
        assert.equal(nodes["#download"].disabled, true);
      },
    });
  });

  await test("page: a later field search whose flow read fails takes the earlier flows off the screen", async () => {
    let broken = false;
    const def = (i) => ({ ManageableState: "unmanaged", Id: `30000000000000${i}AAA`, DurableId: `30000000000000${i}AAA`, ApiName: `Flow_${i}`, Label: `Flow ${i}`, ActiveVersionId: `30100000000000${i}AAA`, LatestVersionId: `30100000000000${i}AAA`, IsActive: true, ProcessType: "AutoLaunchedFlow", NamespacePrefix: null });
    const meta = {
      1: { processType: "AutoLaunchedFlow", start: { object: "Rec__c" }, textTemplates: [{ name: "a", text: "{!$Record.Amount__c}" }] }, // sure
      2: { processType: "AutoLaunchedFlow", variables: [{ name: "anyRecord", dataType: "SObject" }], textTemplates: [{ name: "b", text: "{!anyRecord.Amount__c}" }] }, // possible
    };
    const routes = [
      ORG_ROUTE,
      [/FROM FlowDefinitionView/, () => (broken ? NO_ACCESS : [def(1), def(2), def(3)])],
      [/FROM Flow WHERE Id = '301000000000001AAA'/, () => [{ Id: "301000000000001AAA", Metadata: meta[1] }]],
      [/FROM Flow WHERE Id = '301000000000002AAA'/, () => [{ Id: "301000000000002AAA", Metadata: meta[2] }]],
      [/FROM Flow WHERE Id = '301000000000003AAA'/, () => ({ fail: "no metadata", code: "NOPE" })], // unreadable
      ...placesRoutes(),
    ];
    routes.objects = ["Rec__c"];
    await withPage({
      search: "?dev=1&object=Rec__c&field=Amount__c", routes, describes: REC_DESCRIBE, tag: "later-field-fails", waitFor: "#coveragePanel",
      check: async (nodes) => {
        await finished(nodes);
        for (const sel of ["#flows", "#possible", "#unreadable"]) assert.equal(nodes[sel].children.length, 1, `${sel} has the first answer`);
        assert.match(nodes["#summary"].textContent, /^Used in 1 flow/);
        broken = true;
        await readAgain(nodes);
        await finished(nodes);
        assertFieldFlowsNotRead(nodes);
        assert.ok(visible(nodes, "#coverageSummary"), "the other places are still shown");
        assert.equal(nodes["#download"].disabled, false);
      },
    });
  });

  await test("page: a first object search whose flow read fails shows that, and the other places", async () => {
    const routes = [ORG_ROUTE, [/FROM FlowDefinitionView/, () => NO_ACCESS], ...placesRoutes()];
    routes.objects = ["Rec__c"];
    await withPage({
      search: "?dev=1&object=Rec__c", routes, describes: REC_DESCRIBE, tag: "first-object-fails", waitFor: "#find",
      check: async (nodes) => {
        await finished(nodes);
        assert.ok(visible(nodes, "#placesLead"), "the other places can be seen");
        assertObjectFlowsNotRead(nodes);
        await searchFor(nodes, "Amount"); // then a field of it, which fails too: the field view takes the object view's place
        await finished(nodes);
        assertFieldFlowsNotRead(nodes);
      },
    });
  });

  await test("page: a later object search whose flow read fails takes the earlier sections off the screen", async () => {
    let broken = false;
    const routes = [ORG_ROUTE, [/FROM FlowDefinitionView/, () => (broken ? NO_ACCESS : [])], ...placesRoutes()];
    routes.objects = ["Rec__c"];
    await withPage({
      search: "?dev=1&object=Rec__c", routes, describes: REC_DESCRIBE, tag: "later-object-fails", waitFor: "#find",
      check: async (nodes) => {
        await finished(nodes);
        assert.ok(visible(nodes, "#objSections") && nodes["#objSections"].children.length > 0, "the first answer");
        assert.equal(nodes["#objDownload"].disabled, false);
        broken = true;
        await readAgain(nodes);
        await finished(nodes);
        assertObjectFlowsNotRead(nodes);
      },
    });
  });

  await test("page: an object search whose flows cannot be read says nothing about flow results under Other places", async () => {
    const DEP = /FROM MetadataComponentDependency/;
    for (const { object, late, lead } of [
      { object: "Account", late: "flows", lead: /cannot list other places for Account\./ }, // standard: the panel needs no read
      { object: "Rec__c", late: "flows", lead: /could not be read\./ }, // the list fails, and is drawn first
      { object: "Rec__c", late: "places", lead: /could not be read\./ }, // the list fails, and is drawn last
    ]) {
      const tag = `object-places-${object}-${late}-late`;
      let release;
      const gate = new Promise((r) => { release = r; });
      let broken = true;
      const routes = [
        ORG_ROUTE,
        [/FROM FlowDefinitionView/, async () => { if (late === "flows") await gate; return broken ? NO_ACCESS : []; }],
        [DEP, async () => { if (late === "places") await gate; return { fail: "boom" }; }],
      ];
      routes.objects = [object];
      await withPage({
        search: `?dev=1&object=${object}`, routes, describes: { [object]: { fields: [] } }, tag, waitFor: "#find",
        check: async (nodes) => {
          let copied = "";
          globalThis.navigator.clipboard.writeText = async (t) => { copied = t; };
          if (late === "flows") await until(() => nodes["#placesPanel"]?.hidden === false, "the places are drawn");
          else await until(() => nodes["#error"]?.hidden === false, "the flow read fails");
          release();
          await finished(nodes);
          const check = async () => {
            assert.ok(visible(nodes, "#placesLead"), tag);
            assert.match(nodes["#placesLead"].textContent, lead, tag);
            assert.ok(!/flow results/i.test(nodes["#placesLead"].textContent), `${tag}: ${nodes["#placesLead"].textContent}`);
            await nodes["#placesCopy"].handlers.click[0]();
            assert.match(copied, lead, tag);
            assert.ok(!/flow results/i.test(copied), `${tag}: ${copied}`);
          };
          await check();
          broken = false; // the flows can be read again: the sentence is true again
          await readAgain(nodes);
          await finished(nodes);
          assert.match(nodes["#placesLead"].textContent, /The flow results (still cover it|are not affected)\.$/, tag);
        },
      });
    }
  });

  await test("page: the label over the search box says the flows could not be read, until a search succeeds", async () => {
    let broken = true;
    const routes = [ORG_ROUTE, [/FROM FlowDefinitionView/, () => (broken ? NO_ACCESS : [])], ...placesRoutes()];
    routes.objects = ["Rec__c"];
    await withPage({
      search: "?dev=1&object=Rec__c", routes, describes: REC_DESCRIBE, tag: "find-label", waitFor: "#find",
      check: async (nodes) => {
        const label = () => nodes["#findLabel"].textContent;
        const again = async (fail) => { broken = fail; await readAgain(nodes); await finished(nodes); };
        await finished(nodes);
        assert.equal(label(), "The flows could not be read. Pick a field of Rec__c to try again");
        await again(false);
        assert.equal(label(), "Showing the flows on Rec__c. Pick a field of Rec__c to see only the flows that use it");
        await searchFor(nodes, "Amount");
        await finished(nodes);
        const onField = "Showing the flows that use Amount of Rec__c. Type another field to change it";
        assert.equal(label(), onField);
        await again(true);
        assert.equal(label(), "The flows could not be read. Pick another field of Rec__c to try again");
        await again(false);
        assert.equal(label(), onField, "the same target, read again");
        broken = true;
        await again(true);
        broken = false;
        await searchFor(nodes, "Name"); // another field, without "Read again"
        await finished(nodes);
        assert.equal(label(), "Showing the flows that use Name of Rec__c. Type another field to change it");
      },
    });
  });

  await test("page: a flow read that fails while the low-calls question is open for a new pick labels the search that failed, not the pick", async () => {
    let release, started = false, left = 10000;
    const gate = new Promise((r) => { release = r; });
    const routes = [ORG_ROUTE, [/FROM FlowDefinitionView/, async () => { started = true; await gate; return NO_ACCESS; }], ...placesRoutes()];
    routes.objects = ["Rec__c"];
    routes.limits = () => ({ DailyApiRequests: { Max: 15000, Remaining: left } });
    await withPage({
      search: "?dev=1&object=Rec__c", routes, describes: REC_DESCRIBE, tag: "fails-under-low-ask", waitFor: "#find",
      check: async (nodes) => {
        await until(() => started, "the first search reads the flows");
        left = 1500;
        await searchFor(nodes, "Amount");
        await until(() => visible(nodes, "#lowWarnText"), "the low-calls question");
        assert.equal(nodes["#findLabel"].textContent, "Showing the flows on Rec__c. Pick a field of Rec__c to see only the flows that use it");
        release();
        await until(() => nodes["#error"]?.hidden === false, "the older search fails");
        assert.ok(visible(nodes, "#lowWarnText"), "the question is still open");
        assert.equal(nodes["#findLabel"].textContent, "The flows could not be read. Pick a field of Rec__c to try again");
      },
    });
  });

  /** A page on Rec__c with no flows, where the org's API calls can be made to run low. */
  const lowRoutes = (limits) => {
    const routes = [ORG_ROUTE, [/FROM FlowDefinitionView/, () => []], ...placesRoutes()];
    routes.objects = ["Rec__c"];
    routes.limits = () => ({ DailyApiRequests: { Max: 15000, Remaining: limits.left } });
    return routes;
  };
  const asked = (nodes) => visible(nodes, "#lowWarnText");

  await test("page: the label over the search box keeps naming the results on screen while the low-calls question is open, and after Cancel", async () => {
    const limits = { left: 10000 };
    await withPage({
      search: "?dev=1&object=Rec__c", routes: lowRoutes(limits), describes: REC_DESCRIBE, tag: "label-low-cancel", waitFor: "#find",
      check: async (nodes) => {
        const label = () => nodes["#findLabel"].textContent;
        const onObject = "Showing the flows on Rec__c. Pick a field of Rec__c to see only the flows that use it";
        await finished(nodes);
        limits.left = 1500;
        await searchFor(nodes, "Name"); // a standard field: not in memory, so the page asks
        await until(() => asked(nodes), "the question");
        assert.equal(label(), onObject, "while the question is open");
        nodes["#lowCancel"].handlers.click[0]();
        assert.equal(label(), onObject, "after Cancel");
        await searchFor(nodes, "Name");
        await until(() => asked(nodes), "the question again");
        nodes["#lowGo"].handlers.click[0]();
        await finished(nodes);
        assert.equal(label(), "Showing the flows that use Name of Rec__c. Type another field to change it");
      },
    });
  });

  await test("page: after a cancelled pick on another object, the label and Read again still name the search on screen", async () => {
    const limits = { left: 10000 };
    let broken = true;
    const routes = [ORG_ROUTE, [/FROM FlowDefinitionView/, () => (broken ? NO_ACCESS : [])], ...placesRoutes()];
    routes.objects = ["Account", "Rec__c"];
    routes.limits = () => ({ DailyApiRequests: { Max: 15000, Remaining: limits.left } });
    await withPage({
      search: "?dev=1&object=Rec__c&field=Amount__c", routes, describes: REC_DESCRIBE, tag: "label-other-object", waitFor: "#coveragePanel",
      check: async (nodes) => {
        const label = () => nodes["#findLabel"].textContent;
        const notRead = "The flows could not be read. What do you want to find?";
        await finished(nodes);
        assert.equal(label(), "The flows could not be read. Pick another field of Rec__c to try again");
        nodes["#objectChipClear"].handlers.click[0]();
        assert.equal(label(), notRead, "no object in the box: no field to pick");
        limits.left = 1500;
        await searchFor(nodes, "Account"); // the flows were never read, so the page asks
        await until(() => asked(nodes), "the question");
        assert.equal(label(), notRead, "while the question is open");
        nodes["#lowCancel"].handlers.click[0]();
        assert.equal(label(), notRead, "after Cancel");
        limits.left = 10000;
        await readAgain(nodes);
        await finished(nodes);
        assert.equal(label(), notRead, "Read again reads Rec__c, not the object in the box");
        broken = false;
        await readAgain(nodes);
        await finished(nodes);
        assert.equal(label(), "Showing the flows that use Amount of Rec__c");
      },
    });
  });

  await test("page: clearing the object leaves no label for the results it hides, and none comes back", async () => {
    for (const how of ["chip", "Backspace"]) {
      const limits = { left: 10000 };
      let broken = false;
      const routes = [ORG_ROUTE, [/FROM FlowDefinitionView/, () => (broken ? NO_ACCESS : [])], ...placesRoutes()];
      routes.objects = ["Rec__c"];
      routes.limits = () => ({ DailyApiRequests: { Max: 15000, Remaining: limits.left } });
      await withPage({
        search: "?dev=1&object=Rec__c", routes, describes: REC_DESCRIBE, tag: `label-clear-${how}`, waitFor: "#find",
        check: async (nodes) => {
          const label = () => nodes["#findLabel"].textContent;
          const clear = () => {
            if (how === "chip") nodes["#objectChipClear"].handlers.click[0]();
            else { nodes["#find"].value = ""; press(nodes, "Backspace"); }
          };
          await finished(nodes);
          broken = true;
          await readAgain(nodes); // a failed object view: hidden by the clear, so no longer described
          await finished(nodes);
          clear();
          assert.ok(!visible(nodes, "#objSummary"));
          assert.equal(label(), "What do you want to find?");
          limits.left = 1500;
          await searchFor(nodes, "Rec"); // the same object again, then Cancel
          await until(() => asked(nodes), "the question");
          assert.equal(label(), "What do you want to find?", "nothing is on screen");
          nodes["#lowCancel"].handlers.click[0]();
          assert.equal(label(), "What do you want to find?");
        },
      });
    }
  });

  await test("page: a text search with an object picked does not offer a field as the retry, and does not claim the object's results", async () => {
    let broken = true;
    const routes = [ORG_ROUTE, [/FROM FlowDefinitionView/, () => (broken ? NO_ACCESS : [])], ...placesRoutes()];
    routes.objects = ["Rec__c"];
    await withPage({
      search: "?dev=1&object=Rec__c", routes, describes: REC_DESCRIBE, tag: "label-text", waitFor: "#find",
      check: async (nodes) => {
        const label = () => nodes["#findLabel"].textContent;
        await finished(nodes);
        await searchFor(nodes, "hello");
        await finished(nodes);
        assert.match(nodes["#searched"].textContent, /hello/);
        assert.equal(label(), "The flows could not be read. What do you want to find?");
        broken = false;
        await readAgain(nodes);
        await finished(nodes);
        assert.equal(label(), "What do you want to find?");
      },
    });
  });

  await test("page: an expired session adds no empty Flows note, for an object search or a field search", async () => {
    const expired = { fail: "Session expired or invalid", code: "INVALID_SESSION_ID", status: 401 };
    const routes = [ORG_ROUTE, [/FROM FlowDefinitionView/, () => expired], ...placesRoutes()];
    routes.objects = ["Rec__c"];
    await withPage({
      search: "?dev=1&object=Rec__c", routes, describes: REC_DESCRIBE, tag: "expired-notes", waitFor: "#find",
      check: async (nodes) => {
        const noNote = (what) => {
          assert.match(nodes["#error"].children.join(""), /session has expired/, what);
          assert.equal(shownText(nodes, "#notes"), "", what);
          assert.ok(!visible(nodes, "#notesPanel"), what);
        };
        await finished(nodes);
        noNote("object search");
        await searchFor(nodes, "Amount");
        await finished(nodes);
        assert.ok(visible(nodes, "#summary"), "the field view");
        noNote("field search");
      },
    });
  });

  /** Fake readers with the same split as the real ones; `reads` counts them by name. */
  const withReaders = async (reads, fn) => {
    const mk = (name, place, applies) => ({ place, applies, read: async () => { reads[name] = (reads[name] || 0) + 1; return { state: "checked", found: name === "apexText" ? [{ name: "Greeter", kind: "Apex class", how: "contains", why: "found once" }] : [], read: 1, of: 1, unread: [] }; } });
    const isField = (t) => t.kind === "field";
    const real = READERS.splice(0, READERS.length, mk("rules", "validationRules", (t) => isField(t) && !/__c$/.test(t.field)), mk("lists", "listViews", isField), mk("apex", "apex", isField), mk("apexText", "apex", (t) => t.kind === "text"));
    try { await fn(); } finally { READERS.splice(0, READERS.length, ...real); }
  };
  /** Search with few calls left: does the page ask first? (An asked question is cancelled.) */
  const asksFor = async (nodes, value) => {
    await searchFor(nodes, value);
    await until(() => asked(nodes) || /This search used/.test(nodes["#cost"].textContent), "the warning, or the search");
    if (!asked(nodes)) { await finished(nodes); return false; }
    nodes["#lowCancel"].handlers.click[0]();
    return true;
  };

  await test("page: after a custom field search a standard field still warns when calls are low; the custom field and a text do not", async () => {
    const limits = { left: 10000 };
    const reads = {};
    await withReaders(reads, () => withPage({
      search: "?dev=1&object=Rec__c&field=Amount__c", routes: lowRoutes(limits), describes: REC_DESCRIBE, tag: "custom-then-standard", waitFor: "#coveragePanel",
      check: async (nodes) => {
        await finished(nodes);
        assert.deepEqual(reads, { lists: 1, apex: 1 }, "a custom field reads several places, not all");
        limits.left = 1500;
        assert.equal(await asksFor(nodes, "Name"), true, "validation rules were never read");
        assert.equal(await asksFor(nodes, "Amount"), false, "the same places again");
        assert.deepEqual(reads, { lists: 1, apex: 1 }, "and the answer was kept");
        assert.equal(await asksFor(nodes, "hello"), false, "Apex is in memory");
        assert.equal(await asksFor(nodes, "Name"), true, "still not everything");
        limits.left = 10000;
        assert.equal(await asksFor(nodes, "Name"), false);
        limits.left = 1500;
        assert.equal(await asksFor(nodes, "Name"), false, "now it is all in memory");
        await readAgain(nodes);
        await until(() => asked(nodes), "Read again forgets which places were read");
      },
    }));
  });

  await test("page: after a text search another text does not warn when calls are low, a field does; two texts never share an answer", async () => {
    const limits = { left: 10000 };
    const reads = {};
    await withReaders(reads, () => withPage({
      search: "?dev=1&object=Rec__c", routes: lowRoutes(limits), describes: REC_DESCRIBE, tag: "text-then-field", waitFor: "#find",
      check: async (nodes) => {
        await finished(nodes);
        limits.left = 1500;
        assert.equal(await asksFor(nodes, "hello"), true, "Apex was not read yet");
        limits.left = 10000;
        assert.equal(await asksFor(nodes, "hello"), false);
        limits.left = 1500;
        assert.equal(await asksFor(nodes, "hello"), false);
        assert.deepEqual(reads, { apexText: 1 });
        assert.equal(await asksFor(nodes, "good bye"), false);
        assert.deepEqual(reads, { apexText: 2 }, "another text is another answer");
        assert.equal(await asksFor(nodes, "Amount"), true, "a custom field needs more places");
      },
    }));
  });

  await test("page: a text search shows the panel with two lines, copies for a ticket, and still shows Apex when the flows cannot be read", async () => {
    let broken = true;
    const routes = [ORG_ROUTE, [/FROM FlowDefinitionView/, () => (broken ? NO_ACCESS : [])],
      [/FROM ApexClass$/, () => [{ Id: "01p000000000001AAA", Name: "Greeter", NamespacePrefix: null, Body: "public class Greeter {\n  String s = 'Hello';\n}" }]], [/FROM ApexTrigger$/, () => []]];
    routes.objects = ["Rec__c"];
    await withPage({
      search: "?dev=1", routes, tag: "text-panel", waitFor: "#find",
      check: async (nodes) => {
        await until(() => /\S/.test(nodes["#org"]?.textContent || "") || nodes["#org"]?.children.length, "connected");
        await typeIn(nodes, "hello");
        assert.match(nodes["#findList"].children.map(flatNode).join("\n"), /Find this text in flows and Apex: “hello”/);
        for (const flows of ["failed", "read"]) {
          await searchFor(nodes, "hello");
          await finished(nodes);
          assert.ok(visible(nodes, "#coverageSummary"), flows);
          const lines = nodes["#coverageList"].children.map(flatNode);
          assert.equal(lines.length, 2, "Flows and Apex");
          assert.match(lines[0], flows === "failed" ? /^FlowsNot checked: the read failed/ : /^Flows/);
          assert.match(lines[1], /^Apex classes and triggersChecked[\s\S]*Greeter: found once, on line 2: “…class Greeter \{ String s = 'Hello'; \}”/);
          assert.match(nodes["#coverageSummary"].textContent, /^A text search looks only in flows and in Apex classes and triggers\. Found in: Apex classes and triggers \(1\)\./);
          assert.ok(!/01p0/.test(lines.join()), "no Id");
          assert.equal(nodes["#download"].disabled, false, "Apex found something");
          let copied = "";
          globalThis.navigator.clipboard.writeText = async (t) => { copied = t; };
          await nodes["#coverageCopy"].handlers.click[0]();
          assert.match(copied, /^Where is the text “hello”\?\n/);
          assert.match(copied, /Greeter: found once, on line 2/);
          broken = false;
          if (flows === "failed") { await readAgain(nodes); await finished(nodes); }
        }
      },
    });
  });

  await test("page: places with an item that failed count as in memory but are read again; permanent reasons are kept", async () => {
    for (const reason of ["failed", "noPermission", "hidden", "notDescribable", "objectNotAvailable"]) {
      const limits = { left: 10000 };
      let reads = 0;
      const real = READERS.splice(0, READERS.length, {
        place: "quickActions", applies: (t) => t.field === "Name",
        read: async () => { reads++; return { state: "checked", found: [], read: 0, of: 1, unread: [{ name: "One", reason }] }; },
      });
      try {
        await withPage({
          search: "?dev=1&object=Rec__c&field=Name", routes: lowRoutes(limits), describes: REC_DESCRIBE, tag: `unread-${reason}`, waitFor: "#coveragePanel",
          check: async (nodes) => {
            await finished(nodes);
            assert.equal(reads, 1);
            limits.left = 1500;
            await searchFor(nodes, "Name");
            await until(() => asked(nodes) || /This search used/.test(nodes["#cost"].textContent), "the warning, or the search");
            assert.ok(!asked(nodes), `${reason}: in memory, so no question`);
            await finished(nodes);
            assert.equal(reads, reason === "failed" ? 2 : 1, `${reason}: only a failed item is tried again`);
          },
        });
      } finally {
        READERS.splice(0, READERS.length, ...real);
      }
    }
  });

  await test("page: in an empty search box nothing is picked; Enter does nothing until ArrowDown", async () => {
    const routes = [ORG_ROUTE, [/FROM FlowDefinitionView/, () => []]];
    routes.objects = ["Account", "Rec__c"];
    await withPage({
      search: "?dev=1", routes, describes: { Account: { label: "Account", fields: [{ name: "Industry", label: "Industry" }] } }, tag: "empty-box", waitFor: "#find",
      check: async (nodes) => {
        const options = () => nodes["#findList"]?.children.filter((c) => c.attrs?.role === "option") || [];
        const selected = () => options().map((o) => o.attrs["aria-selected"]);
        await until(() => nodes["#org"]?.textContent || nodes["#org"]?.children.length, "connected");
        await typeIn(nodes, "Acc"); // typed text: the first match is picked, as before
        assert.deepEqual(selected(), ["true", "false"]); // the object, then "Find this text in flows"
        assert.equal(nodes["#find"].attrs["aria-activedescendant"], "find-opt-0");
        await typeIn(nodes, "");
        assert.deepEqual(selected(), ["false", "false"]);
        assert.ok(!("aria-activedescendant" in nodes["#find"].attrs));
        press(nodes, "Enter");
        assert.ok(!visible(nodes, "#objectChip"), "Enter picked nothing");
        assert.ok(!visible(nodes, "#summary") && !visible(nodes, "#objSummary"), "and started no search");
        press(nodes, "ArrowDown");
        assert.deepEqual(selected(), ["true", "false"]);
        assert.equal(nodes["#find"].attrs["aria-activedescendant"], "find-opt-0");
        press(nodes, "Enter");
        assert.equal(nodes["#objectChipText"].textContent, "Account");
        // the field list of the picked object opens the same way: nothing picked
        await until(() => options().length && !/Account|Rec__c/.test(shownText(nodes, "#findList")), "the field list");
        assert.ok(selected().every((s) => s === "false"));
        assert.ok(!("aria-activedescendant" in nodes["#find"].attrs));
        await finished(nodes);
      },
    });
  });

  await test("page: after a field is chosen its label is selected, so typing replaces it", async () => {
    const routes = lowRoutes({ left: 10000 });
    await withPage({
      search: "?dev=1&object=Rec__c", routes, describes: REC_DESCRIBE, tag: "select-after-choose", waitFor: "#find",
      check: async (nodes) => {
        await finished(nodes);
        const selections = [];
        nodes["#find"].select = () => selections.push(nodes["#find"].value);
        await searchFor(nodes, "amou");
        assert.equal(nodes["#find"].value, "Amount");
        assert.deepEqual(selections, ["Amount"]);
        await finished(nodes);
      },
    });
  });

  await test("flows not read: the other places and the coverage list claim nothing about a flow search", () => {
    const FIELD = { kind: "field", object: "Rec__c", field: "Amount__c", objectLabel: "Rec", fieldLabel: "Amount" };
    const OBJ = { kind: "object", object: "Rec__c", objectLabel: "Rec" };
    for (const status of ["standard", "unsupported", "failed"]) {
      for (const target of [FIELD, OBJ]) {
        assert.match(placesModel({ status }, target, null).lead, /flow results/);
        const lead = placesModel({ status }, target, null, { flowsFailed: true }).lead;
        assert.ok(!/flow results/.test(lead) && /\.$/.test(lead), lead);
      }
    }
    const dep = { status: "ok", rows: [{ MetadataComponentType: "Flow", MetadataComponentId: "301000000000009AAA", MetadataComponentName: "Old Sync" }] };
    const failed = coverageModel({ target: FIELD, flows: { failed: true }, dep });
    const flows = failed.lines.find((l) => l.id === "flows");
    assert.equal(flows.extraHeading, "Flows Salesforce's list names");
    assert.equal(flows.extraHelp, "Salesforce's list says these use it; the flows could not be read, so open each one and check.");
    const ticket = coverageTicketText({ title: "t", headline: "h", model: failed });
    assert.match(ticket, /\n  Flows Salesforce's list names:\n  - Old Sync/);
    const csv = coverageCsvRows(failed);
    assert.equal(csv.find((r) => r[3] === "Old Sync")[5], "Flows Salesforce's list names");
    assert.ok(!/did not find/.test(ticket + JSON.stringify(csv)));
    const searched = coverageModel({ target: FIELD, flows: { failed: false, results: buildResults([]), counts: { total: 0, read: 0, unread: 0 } }, dep }).lines.find((l) => l.id === "flows");
    assert.equal(searched.extraHeading, "Flows Salesforce's list names that the flow search did not find");
    assert.match(searched.extraHelp, /the flow search above did not find them/);
  });

  await test("flows not read: the coverage lines, ticket text and CSV say nothing about flow results", () => {
    const target = { kind: "field", object: "Ext__x", field: "Bar__c", objectLabel: "Ext", fieldLabel: "Bar" };
    const read = { failed: false, results: buildResults([]), counts: { total: 0, read: 0, unread: 0 } };
    for (const status of ["failed", "unsupported"]) {
      const all = (flows) => { const m = coverageModel({ target, flows, dep: { status } }); return [m, coverageTicketText({ title: "t", headline: "h", model: m }) + JSON.stringify(coverageCsvRows(m))]; };
      assert.match(all(read)[1], /The flow results (still cover it|are not affected)\./, status);
      const [m, text] = all({ failed: true });
      assert.match(m.lines.find((l) => l.id === "apex").detail, status === "failed" ? /could not be read\.$/ : /are not shown\.$/, status);
      assert.ok(!/flow results/i.test(text + JSON.stringify(m)), status);
    }
  });

  await test("flows not read: the flows line counts the flows Salesforce's list names in good English", () => {
    const target = { kind: "field", object: "Rec__c", field: "Amount__c", objectLabel: "Rec", fieldLabel: "Amount" };
    const row = (i) => ({ MetadataComponentType: "Flow", MetadataComponentId: `30100000000000${i}AAA`, MetadataComponentName: `Sync ${i}` });
    const detail = (rows) => coverageModel({ target, flows: { failed: true }, dep: { status: "ok", rows } }).lines.find((l) => l.id === "flows").detail;
    assert.match(detail([row(1)]), / Salesforce's own list names 1 flow that uses it\.$/);
    assert.match(detail([row(1), row(2)]), / Salesforce's own list names 2 flows that use it\.$/);
  });

  // ---------- the coverage list (issue #280) ----------

  const CF = { kind: "field", object: "Rec__c", field: "Amount__c", objectLabel: "Rec", fieldLabel: "Amount" };
  const SF = { kind: "field", object: "Account", field: "Industry", objectLabel: "Account", fieldLabel: "Industry" };
  const flowRes = (names = [], possible = [], unread = 0, total = 6) => ({
    failed: false,
    results: { sure: names.map((n2) => ({ def: { apiName: n2.replace(/ /g, "_"), label: n2, id: "300000000000001AAA" }, hits: [] })), possible: possible.map((n2) => ({ def: { apiName: n2.replace(/ /g, "_"), label: n2 }, possible: [] })), unreadable: [], flowsSure: names.length, flowsActive: names.length, flowsPossible: possible.length },
    counts: { total, read: total - unread, unread },
  });
  const lineOf = (m, id) => m.lines.find((l) => l.id === id);

  await test("coverage: 22 places in the agreed order; the six that need a new kind of read are marked; the registry holds the readers in that order", () => {
    assert.deepEqual(PLACES.map((p) => p.label), [
      "Flows", "Validation rules", "Formula fields (also default values and roll-up filters)", "Lookup filters", "Workflow rules and field updates", "Page layouts", "Lightning pages", "Quick actions", "Buttons and links",
      "Apex classes and triggers", "Visualforce pages and components", "Lightning components (LWC and Aura)", "Email templates", "Reports", "List views", "Assignment, escalation and sharing rules",
      "Approval processes", "Paths", "Matching and duplicate rules", "Field sets", "Record type picklist values", "Report types"]);
    assert.deepEqual(PLACES.filter((p) => p.needsNewRead).map((p) => p.id), ["approvalProcesses", "paths", "matchingRules", "fieldSets", "recordTypeValues", "reportTypes"]);
    assert.equal(new Set(PLACES.map((p) => p.id)).size, PLACES.length);
    assert.deepEqual(READERS.map((r) => r.place), ["validationRules", "formulaFields", "lookupFilters", "workflowRules", "pageLayouts", "lightningPages", "quickActions", "buttons", "apex", "apex", "visualforce", "lightningComponents", "emailTemplates", "routingRules", "reports", "listViews"], "Apex twice: a field search and a text search");
    for (const r of READERS) assert.ok(PLACES.some((p) => p.id === r.place));
    assert.deepEqual(Object.keys(REASONS), ["notBuilt", "noPermission", "failed", "tooMany", "needsNewRead", "hidden", "stopped", "notDescribable", "objectNotAvailable"]);
  });

  await test("#316: the object picker offers OpenActivity and ActivityHistory, and no other object that cannot be queried", () => {
    assert.deepEqual(NON_QUERYABLE_OBJECTS, ["OpenActivity", "ActivityHistory"]);
    const list = [
      { name: "Account", label: "Account", queryable: true }, { name: "Odd__c", label: "", queryable: undefined },
      { name: "AccountChangeEvent", label: "Account Change Event", queryable: false },
      { name: "OpenActivity", label: "Open Activity", queryable: false }, { name: "ActivityHistory", queryable: false },
      { name: "openactivity", label: "x", queryable: false }, { name: "OpenActivityFeed", label: "x", queryable: false },
    ];
    assert.deepEqual(pickableObjects(list), [
      { name: "Account", label: "Account" }, { name: "Odd__c", label: "Odd__c" },
      { name: "OpenActivity", label: "Open Activity" }, { name: "ActivityHistory", label: "ActivityHistory" },
    ]);
    assert.deepEqual(pickableObjects(null), []);
  });

  await test("#316: the coverage list says what Open Activity is, only for the two targets", () => {
    const mk = (object, objectLabel) => coverageModel({ target: { kind: "field", object, field: "IsTask", objectLabel, fieldLabel: "Task" }, flows: flowRes([], [], 0, 0), dep: { status: "standard" } });
    for (const [o, l] of [["OpenActivity", "Open Activity"], ["ActivityHistory", "Activity History"]]) {
      const hit = mk(o, l).notes.filter((n) => n.startsWith(`${l} is a read-only list that Salesforce builds from tasks and events.`));
      assert.equal(hit.length, 1);
      assert.match(hit[0], /name Task or Event, so also search the same field there\.$/);
    }
    for (const o of ["Task", "Account", "AccountChangeEvent"]) assert.ok(!mk(o, o).notes.some((n) => /read-only list/.test(n)), o);
  });

  await test("coverage: a standard field has no dependency rows, so every place but flows and the new-read ones says not built yet; never 'not used'", () => {
    const m = coverageModel({ target: SF, flows: flowRes([], [], 94, 100), dep: { status: "standard" } });
    assert.equal(m.lines.length, 22);
    assert.equal(m.other, null);
    for (const l of m.lines) {
      if (l.id === "flows") { assert.equal(l.state, "partial"); assert.equal(statusText(l), "Checked 6 of 100: 0 found; 94 could not be read"); }
      else if (PLACES.find((p) => p.id === l.id).needsNewRead) assert.equal(statusText(l), "Not checked: needs a kind of read the pack does not do yet");
      else assert.equal(statusText(l), "Not checked: this page cannot look here yet", l.id);
    }
    assert.equal(m.summary, "Checked 1 of 22 places (1 only in part): nothing found. Not checked: 21 (see why below). This is not the same as “not used”.");
    assert.equal(m.canDownload, false);
    assert.ok(!coverageLines(m).join("\n").match(/not used anywhere/i));
    assert.match(m.notes.join(" "), /covers custom fields and custom objects only/);
  });

  await test("coverage: a custom field's places the list covers say none found; places it does not cover stay not built; unknown types go to 'Other places'", () => {
    const rows = [dep("Layout", "00h000000000001AAA", "Account Layout"), dep("Report", "00O000000000001AAA", "Pipeline"), dep("LightningComponentBundle", "0Rb000000000001AAA", "amountCard"),
      dep("CustomTab", "01r000000000001AAA", "Tab one"), dep("PromptVersion", "0Pv000000000001AAA", "Coach"), dep("Flow", "301000000000001AAA", "Router"), dep("Flow", "301000000000002AAA", "Legacy")];
    const m = coverageModel({ target: CF, flows: flowRes(["Router"], [], 0, 3), dep: { status: "ok", rows, objectOf: {}, flowDefOf: {} } });
    assert.equal(statusText(lineOf(m, "pageLayouts")), "Checked: 1 found");
    assert.equal(lineOf(m, "pageLayouts").via, "Salesforce's dependency list");
    assert.equal(statusText(lineOf(m, "validationRules")), "Checked: none found");
    assert.equal(statusText(lineOf(m, "listViews")), "Not checked: this page cannot look here yet", "a type the list is not known to cover is never none found");
    assert.equal(statusText(lineOf(m, "lightningComponents")), "Found 1 in Salesforce's list; not fully checked (not built yet)", "rows of a type the list is not known to cover are shown, but never as a full check");
    assert.equal(lineOf(m, "lightningComponents").state, "partial");
    assert.equal(lineOf(m, "lightningComponents").items.length, 1);
    assert.deepEqual(lineOf(m, "reports").notes, ["Salesforce's list may not include every report."]);
    assert.equal(statusText(lineOf(m, "approvalProcesses")), "Not checked: needs a kind of read the pack does not do yet");
    assert.deepEqual(m.other.items.map((i) => i.name).sort(), ["Coach", "Tab one"], "a Tab and an unknown type are shown, never dropped");
    assert.equal(m.other.label, OTHER_LABEL);
    assert.deepEqual(lineOf(m, "flows").extra.map((i) => i.name), ["Legacy"], "the flow the search did not find is listed under Flows");
    assert.equal(m.canDownload, true);
    assert.match(m.summary, /^Checked 22 of 22 places|^Checked \d+ of 22 places/);
    assert.ok(m.notCheckedCount > 0 && !/Not used anywhere/.test(m.summary));
  });

  await test("coverage: a failed, not-found, capped or unsupported dependency read says so on the lines it would cover", () => {
    const f = coverageModel({ target: CF, flows: flowRes(), dep: { status: "failed", error: { message: "boom", raw: "boom raw" } } });
    assert.equal(statusText(lineOf(f, "pageLayouts")), "Not checked: the read failed");
    assert.equal(lineOf(f, "pageLayouts").raw, "boom raw");
    assert.equal(statusText(lineOf(f, "listViews")), "Not checked: this page cannot look here yet");
    const a = coverageModel({ target: CF, flows: flowRes(), dep: { status: "failed", auth: true, error: { message: "Your Salesforce session has expired." } } });
    assert.equal(lineOf(a, "pageLayouts").detail, "Your Salesforce session has expired.");
    assert.equal(lineOf(a, "pageLayouts").raw, "");
    const nf = coverageModel({ target: CF, flows: flowRes(), dep: { status: "notfound" } });
    assert.equal(lineOf(nf, "apex").detail, "Salesforce's dependency list could not be looked up for this one, so the other places are not shown.");
    assert.equal(statusText(lineOf(nf, "apex")), "Not checked: the read failed");
    const cap = coverageModel({ target: CF, flows: flowRes(), dep: { status: "ok", rows: [dep("Layout", "00h000000000001AAA", "L")], capped: true } });
    assert.equal(lineOf(cap, "pageLayouts").state, "partial");
    assert.match(statusText(lineOf(cap, "pageLayouts")), /^Checked the first 2,000 entries only: 1 found; there may be more \(too many to read\)$/);
    assert.equal(cap.allChecked, false);
    const un = coverageModel({ target: { ...CF, object: "Ext__x", field: "Bar__c", objectLabel: "Ext" }, flows: flowRes(), dep: { status: "unsupported" } });
    assert.match(lineOf(un, "pageLayouts").detail, /another kind of object/);
  });

  await test("coverage: 'not used anywhere this page looks' appears only when every place was checked in full and none found it", () => {
    const all = { found: [], read: 1, of: 1, unread: [] };
    const readers = PLACES.filter((p) => p.id !== "flows").map((p) => ({ place: p.id, result: { state: "checked", ...all } }));
    const full = coverageModel({ target: SF, flows: flowRes([], [], 0, 4), dep: { status: "standard" }, readers });
    assert.equal(full.allChecked, true);
    assert.equal(full.summary, "Not used anywhere this page looks: all 22 places were checked in full and none uses it.");
    assert.equal(full.canDownload, false);
    const one = coverageModel({ target: SF, flows: flowRes([], [], 1, 4), dep: { status: "standard" }, readers });
    assert.doesNotMatch(one.summary, /Not used anywhere/);
    const hit = readers.map((r) => (r.place === "pageLayouts" ? { place: r.place, result: { state: "checked", found: [{ name: "Acct Layout" }] } } : r));
    const found = coverageModel({ target: SF, flows: flowRes([], [], 0, 4), dep: { status: "standard" }, readers: hit });
    assert.equal(found.summary, "Checked 22 of 22 places: found in 1.");
    assert.equal(found.canDownload, true);
  });

  await test("coverage: a place reader plugs in with one registry line: found, none, partial, not checked, and a throw", async () => {
    const mkReader = (place, read) => ({ place, applies: (t) => t.kind === "field", read });
    const readers = [
      mkReader("validationRules", async () => ({ state: "checked", found: [{ name: "Amount_Positive", objectLabel: "Opportunity", how: "mentions", why: "formula text" }], read: 12, of: 12, unread: [] })),
      mkReader("quickActions", async () => ({ state: "checked", found: [], read: 3, of: 3 })),
      mkReader("pageLayouts", async () => ({ state: "checked", found: [{ name: "Acct Layout" }], read: 6, of: 9, unread: [{ name: "Old", reason: "noPermission" }, { name: "Older", reason: "noPermission" }, { name: "Odd", reason: "failed" }] })),
      mkReader("lightningPages", async () => ({ state: "notChecked", reason: "noPermission", detail: "You cannot read Lightning pages." })),
      mkReader("reports", async () => { throw new Error("kaboom"); }),
      { place: "listViews", applies: () => false, read: async () => { throw new Error("never called"); } },
      mkReader("emailTemplates", async () => ({ nope: true })),
    ];
    const log = [];
    const results = await runReaders(null, SF, { describe: async () => null, progress: (t) => log.push(t) }, readers);
    assert.equal(log[log.length - 1], "", "the last progress call clears the line, also when a reader threw");
    assert.deepEqual(results.map((r) => r.place), ["validationRules", "quickActions", "pageLayouts", "lightningPages", "reports", "emailTemplates"], "a reader that does not apply is skipped");
    const m = coverageModel({ target: SF, flows: flowRes(), dep: { status: "standard" }, readers: results });
    assert.equal(statusText(lineOf(m, "validationRules")), "Checked all 12: 1 found", "a reader that read everything says how many");
    assert.equal(lineOf(m, "validationRules").items[0].how, "mentions");
    assert.equal(statusText(lineOf(m, "quickActions")), "Checked all 3: none found");
    assert.equal(statusText(lineOf(m, "pageLayouts")), "Checked 6 of 9: 1 found; 3 could not be read (2 no permission, 1 failed)");
    assert.equal(lineOf(m, "pageLayouts").state, "partial");
    assert.equal(statusText(lineOf(m, "lightningPages")), "Not checked: your user is not allowed to read this");
    assert.equal(lineOf(m, "lightningPages").detail, "You cannot read Lightning pages.");
    assert.equal(statusText(lineOf(m, "reports")), "Not checked: the read failed");
    assert.equal(lineOf(m, "reports").raw, "kaboom");
    assert.equal(statusText(lineOf(m, "emailTemplates")), "Not checked: the read failed", "an unusable answer is a failure, not a pass");
    assert.equal(statusText(lineOf(m, "listViews")), "Not checked: this page cannot look here yet");
    // the reader answer is merged with Salesforce's list for a custom field, each item once
    const merged = coverageModel({
      target: CF, flows: flowRes(), dep: { status: "ok", rows: [dep("Layout", "00h000000000001AAA", "Acct Layout"), dep("Layout", "00h000000000002AAA", "Other Layout")] },
      readers: [{ place: "pageLayouts", result: { state: "checked", found: [{ name: "acct layout" }, { name: "Third Layout" }] } }],
    });
    assert.deepEqual(lineOf(merged, "pageLayouts").items.map((i) => i.name).sort(), ["Acct Layout", "Other Layout", "Third Layout"]);
    // a reader that failed does not hide what the dependency list found
    const keep = coverageModel({ target: CF, flows: flowRes(), dep: { status: "ok", rows: [dep("Layout", "00h000000000001AAA", "L1")] }, readers: [{ place: "pageLayouts", result: { state: "notChecked", reason: "failed", detail: "x" } }] });
    assert.equal(lineOf(keep, "pageLayouts").state, "partial");
    assert.equal(lineOf(keep, "pageLayouts").found, 1);
    // unknown places and flows readers are ignored with a note
    const odd = coverageModel({ target: SF, flows: flowRes(), dep: { status: "standard" }, readers: [{ place: "nonsense", result: { state: "checked", found: [] } }, { place: "flows", result: { state: "checked", found: [] } }] });
    assert.equal(odd.notes.filter((x) => /ignored/.test(x)).length, 2);
    assert.deepEqual(normalizeReaderResult({ state: "notChecked", reason: "weird" }).reason, "failed");
    assert.equal(normalizeReaderResult(null).state, "notChecked");
  });

  await test("coverage: the headline counts the flows that could not be read and never says not used", () => {
    const c = (t, u) => ({ total: t, read: t - u, unread: u });
    const none = { flowsSure: 0, flowsActive: 0, flowsPossible: 0 };
    assert.equal(fieldHeadline(none, c(100, 94)), "No flow uses it in the 6 of 100 active flows that could be read. 94 could not be read, so this page cannot say whether they use it.");
    assert.equal(fieldHeadline(none, c(6, 0)), "No flow uses it in the 6 active flows that could be read.");
    assert.equal(fieldHeadline(none, c(6, 6)), "No flow could be read, so this page cannot say whether a flow uses it. 6 active flows could not be read.");
    assert.equal(fieldHeadline({ flowsSure: 2, flowsActive: 2, flowsPossible: 0 }, c(100, 2)), "Used in 2 flows, all of them active. 98 of 100 active flows were read; 2 could not be read.");
    assert.equal(fieldHeadline({ flowsSure: 1, flowsActive: 0, flowsPossible: 2 }, c(5, 0), { activeOnly: false }), "Used in 1 flow, none of them active. All 5 flows were read. 2 more flows may use it (see Possible matches).");
    assert.ok(!/not used/i.test(fieldEmptyText(c(100, 94))) && !/not used/i.test(fieldEmptyText(c(3, 0))));
    const scans = [{ def: { apiName: "A", namespace: "" } }, { def: { apiName: "B" }, error: { plain: "x" } }, { def: { apiName: "B" } }, { def: { apiName: "C" }, error: { plain: "x" } }];
    assert.deepEqual(flowCounts(scans), { total: 3, read: 2, unread: 1 });
  });

  await test("coverage: the ticket text and CSV carry every line, the summary and the items; cells starting with = are guarded", () => {
    const rows = [dep("Layout", "00h000000000001AAA", "=HYPERLINK(\"x\")"), dep("Report", "00O000000000001AAA", "Pipeline")];
    const m = coverageModel({ target: CF, flows: flowRes(["Router"], ["Maybe"], 1, 4), dep: { status: "ok", rows } });
    const ticket = coverageTicketText({ title: "Where is Amount used?", headline: "Used in 1 flow.", model: m });
    assert.match(ticket, /^Where is Amount used\?\n\nUsed in 1 flow\.\n/);
    for (const p of PLACES) assert.ok(ticket.includes(p.label), p.label);
    assert.match(ticket, /Flows: Checked 3 of 4: 1 found, 1 more may use it; 1 could not be read\./);
    assert.match(ticket, /  - Router/);
    assert.match(ticket, /  - Maybe - may use it/);
    assert.match(ticket, /Reports: Checked: 1 found \(Salesforce's dependency list\)\./);
    assert.match(ticket, /Note: Salesforce's list may not include every report\./);
    const csv = toCsv(withCoverage([["A"]], m));
    assert.ok(csv.includes("A\r\n\r\n"), "flow rows, a blank line, then the list");
    assert.ok(csv.includes("Where this page looked,State,Found,Name,On object,Note"));
    assert.ok(csv.includes("Validation rules,Checked,0,,,Checked: none found (Salesforce's dependency list)"));
    assert.ok(csv.includes("Approval processes,Not checked,,,,Not checked: needs a kind of read the pack does not do yet"));
    assert.ok(csv.includes("\"'=HYPERLINK(\"\"x\"\")\""), "the formula guard still applies");
    assert.deepEqual(withCoverage([["A"]], null), [["A"]]);
    assert.equal(coverageCsvRows(null).length, 0);
  });

  const lines22 = (m, state) => m.lines.filter((l) => l.state === state).length;
  await test("coverage: a place the dependency list does not cover but names rows for is a partial line, never a full check; a reader's check makes it full", () => {
    const rows = [dep("WorkflowRule", "01Q000000000001AAA", "Notify owner"), dep("WorkflowFieldUpdate", "04Y000000000001AAA", "Set status"), dep("ApprovalProcess", "04a000000000001AAA", "Big deal")];
    const m = coverageModel({ target: CF, flows: flowRes([], [], 0, 3), dep: { status: "ok", rows } });
    const wf = lineOf(m, "workflowRules");
    assert.equal(wf.state, "partial");
    assert.equal(wf.found, 2);
    assert.equal(statusText(wf), "Found 2 in Salesforce's list; not fully checked (not built yet)");
    assert.equal(statusText(lineOf(m, "approvalProcesses")), "Found 1 in Salesforce's list; not fully checked (needs a new kind of read)");
    assert.equal(m.partialCount, 2);
    assert.equal(m.checkedFull, lines22(m, "checked"), "the two partial lines are not counted as checked in full");
    assert.equal(m.allChecked, false);
    // even when every other place was checked in full, these two keep allChecked false and the summary never says "not used"
    const readers = PLACES.filter((p) => p.id !== "flows" && p.id !== "workflowRules" && p.id !== "approvalProcesses").map((p) => ({ place: p.id, result: { state: "checked", found: [], read: 1, of: 1, unread: [] } }));
    const most = coverageModel({ target: CF, flows: flowRes([], [], 0, 3), dep: { status: "ok", rows }, readers });
    assert.equal(most.allChecked, false);
    assert.doesNotMatch(most.summary, /Not used anywhere/);
    assert.match(most.summary, /2 only in part/);
    assert.ok(coverageLines(most).join("\n").includes("Workflow rules and field updates: Found 2 in Salesforce's list; not fully checked (not built yet)"));
    assert.ok(coverageCsvRows(most).some((r) => r[0] === "Workflow rules and field updates" && r[1] === "Checked in part"));
    // the reader is the real check
    const full = coverageModel({ target: CF, flows: flowRes(), dep: { status: "ok", rows }, readers: [{ place: "workflowRules", result: { state: "checked", found: [{ name: "Notify owner", kind: "Workflow rule" }, { name: "Other rule" }] } }] });
    assert.equal(lineOf(full, "workflowRules").state, "checked");
    assert.equal(lineOf(full, "workflowRules").depPartial, "");
    assert.match(statusText(lineOf(full, "workflowRules")), /^Checked: \d+ found$/);
    // a reader that could not look keeps it partial and gives its own reason
    const no = coverageModel({ target: CF, flows: flowRes(), dep: { status: "ok", rows }, readers: [{ place: "workflowRules", result: { state: "notChecked", reason: "noPermission", detail: "x" } }] });
    assert.equal(statusText(lineOf(no, "workflowRules")), "Found 2 in Salesforce's list; not fully checked (no permission)");
    // no rows from the list: unchanged
    assert.equal(statusText(lineOf(coverageModel({ target: CF, flows: flowRes(), dep: { status: "ok", rows: [] } }), "workflowRules")), "Not checked: this page cannot look here yet");
  });

  await test("coverage: the summary counts 'found in' among the 22 places only and names the extra line separately", () => {
    const both = coverageModel({ target: CF, flows: flowRes(), dep: { status: "ok", rows: [dep("Layout", "00h000000000001AAA", "L"), dep("CustomTab", "01r000000000001AAA", "Tab")] } });
    assert.equal(both.foundPlaces, 1);
    assert.match(both.summary, /: found in 1 and in other places Salesforce lists\./);
    assert.ok(both.foundPlaces <= both.total);
    const only = coverageModel({ target: CF, flows: flowRes(), dep: { status: "ok", rows: [dep("CustomTab", "01r000000000001AAA", "Tab")] } });
    assert.equal(only.foundPlaces, 0);
    assert.match(only.summary, /: nothing found in these places, but Salesforce's list names other places\./);
    assert.equal(only.canDownload, true);
    assert.doesNotMatch(only.summary, /found in 1/);
  });

  await test("coverage: a custom field's page has 16 of 22 places checked when every reader answers, and each component is one line, joined by Id", async () => {
    const target = { kind: "field", object: "Account", field: "Status__c", objectLabel: "Account", fieldLabel: "Account Status" };
    const s = sample();
    const dep = { status: "ok", ...s.dependencies["Account.Status__c"] };
    const readers = await runReaders(null, target, { demo: s.readers });
    assert.deepEqual(readers.map((r) => r.place), ["workflowRules", "buttons", "apex", "lightningComponents", "routingRules", "listViews"]);
    const m = coverageModel({ target, flows: flowRes([], [], 0, 3), dep, readers });
    assert.match(m.summary, /^Checked 16 of 22 places/);
    const before = coverageModel({ target, flows: flowRes([], [], 0, 3), dep, readers: [] });
    assert.match(before.summary, /^Checked 12 of 22 places/);
    const apex = lineOf(m, "apex");
    assert.equal(lineOf(before, "apex").found, 14);
    assert.equal(apex.found, 15, "14 from Salesforce's list and the one that has the name only in quotes");
    assert.equal(new Set(apex.items.map((i) => i.name)).size, 15);
    assert.deepEqual(apex.items.filter((i) => i.how !== "uses").map((i) => i.name), ["Status_Import_Map"]);
    assert.equal(apex.items.find((i) => i.name === "Account_Status_Trigger").objectLabel, "Account", "the reader adds the object the list does not give");
    assert.deepEqual(lineOf(m, "buttons").items.map((i) => i.name), ["Show Status History", "New Open Account (New_Open_Account)", "Close Account (Close_Account)"]);
    for (const id of ["workflowRules", "lightningComponents", "listViews", "routingRules"]) assert.ok(lineOf(m, id).found > 0, `${id}: the demo shows something`);
    const said = coverageLines(m).join("\n") + JSON.stringify(withCoverage([["A"]], m));
    assert.ok(!/\b(00N|00b|01p|01q|0Rb|00Q|00Y|00B|01I)0{6}/.test(said), "no Id in the ticket text or the CSV");
  });

  await test("coverage: two things with one name are two when their Ids differ; without an Id the name and kind decide", () => {
    const read = (found) => [{ place: "listViews", result: { state: "checked", found, read: 2, of: 2, unread: [] } }];
    const v = (o) => ({ name: "All", objectLabel: "", kind: "List view", how: "uses", why: "as a column", ...o });
    const count = (found) => lineOf(coverageModel({ target: CF, flows: flowRes(), dep: { status: "ok", rows: [] }, readers: read(found) }), "listViews").found;
    assert.equal(count([v({ id: "00B000000000001AAA" }), v({ id: "00B000000000002AAA" })]), 2);
    assert.equal(count([v({ id: "00B000000000001AAA" }), v({ id: "00B000000000001" })]), 1, "15 and 18 characters");
    assert.equal(count([v({ id: "00B000000000001AAA" }), v({})]), 1);
  });

  await test("coverage: a text search has two lines, says where it looks and never 'not used'", () => {
    const TX = { kind: "text", text: "hello" };
    const read = (over = {}) => [{ place: "apex", result: { state: "checked", found: [], read: 4, of: 4, unread: [], ...over } }];
    const none = coverageModel({ target: TX, flows: flowRes([], [], 0, 3), dep: null, readers: read() });
    assert.deepEqual(none.lines.map((l) => l.label), ["Flows", "Apex classes and triggers"]);
    assert.equal(none.summary, "A text search looks only in flows and in Apex classes and triggers. Nothing found. The text may still be in a place this search does not look in.");
    assert.equal(none.canDownload, false);
    const hit = coverageModel({ target: TX, flows: flowRes(["Router"], [], 0, 3), dep: null, readers: read({ found: [{ id: "01p000000000001AAA", name: "Greeter", kind: "Apex class", how: "contains", why: "found once, on line 2: “hello”" }] }) });
    assert.equal(hit.summary, "A text search looks only in flows and in Apex classes and triggers. Found in: Flows (1); Apex classes and triggers (1).");
    assert.ok(coverageLines(hit).includes("  - Greeter: found once, on line 2: “hello”"), coverageLines(hit).join("\n"));
    assert.ok(hit.canDownload && withCoverage([["A"]], hit).some((r) => r[3] === "Greeter" && /contains the text/.test(r[5])));
    const broken = coverageModel({ target: TX, flows: { failed: true, raw: "x" }, dep: null, readers: read({ state: "notChecked", reason: "stopped", found: undefined }) });
    assert.match(broken.summary, /Not checked: Flows; Apex classes and triggers \(see why below\)\./);
    const part = coverageModel({ target: TX, flows: flowRes([], [], 2, 3), dep: null, readers: read() });
    assert.match(part.summary, /Checked only in part: Flows\./);
    assert.match(coverageLines(part).join("\n"), /they may contain the text\./);
    for (const m of [none, hit, broken, part]) assert.ok(!/not used|uses it|use the field|custom field/i.test(coverageLines(m).join("\n")), coverageLines(m).join("\n"));
  });

  await test("text headline: flows and Apex in one line, with what could not be read; never 'not used'", () => {
    const hits = (flows, possible = 0) => ({ flowsSure: flows, flowsPossible: possible });
    const fl = (found, read, total, possible) => ({ failed: false, results: hits(found, possible), counts: { total, read, unread: total - read } });
    const ap = (over = {}) => ({ state: "checked", found: 0, read: 57, of: 57, unread: [], unreadCount: 0, reason: "", ...over });
    const part = (unread, over = {}) => ap({ state: "partial", unread, unreadCount: unread.length, read: 54, ...over });
    const no = (reason) => ap({ state: "notChecked", reason, read: null });
    const failed = { failed: true };
    const cases = [
      [{ flows: fl(0, 6, 100), apex: ap({ found: 5 }) }, "Found in 5 Apex classes and triggers. No flow that could be read contains it (6 of 100 active flows were read)."],
      [{ flows: fl(2, 40, 40), apex: ap({ found: 1 }) }, "Found in 2 flows and in 1 Apex class or trigger."],
      [{ flows: fl(1, 40, 40), apex: ap() }, "Found in 1 flow. No Apex class or trigger that could be read contains it (57 read)."],
      [{ flows: fl(2, 40, 41), apex: ap({ found: 1 }) }, "Found in 2 flows and in 1 Apex class or trigger. 1 flow could not be read."],
      [{ flows: fl(0, 40, 100), apex: ap() }, "Not found in the 40 active flows and 57 Apex classes and triggers that could be read. 60 flows could not be read."],
      [{ flows: fl(0, 1200, 1200), apex: ap({ read: 1500 }), activeOnly: false }, "Not found in the 1,200 flows and 1,500 Apex classes and triggers that could be read."],
      [{ flows: fl(0, 1, 1), apex: ap({ read: 1 }) }, "Not found in the 1 active flow and 1 Apex class or trigger that could be read."],
      [{ flows: fl(0, 0, 100), apex: ap() }, "Not found in the 57 Apex classes and triggers that could be read. None of the 100 active flows could be read."],
      [{ flows: fl(0, 0, 0), apex: ap(), activeOnly: false }, "Not found in the 57 Apex classes and triggers that could be read. There are no flows to look in."],
      [{ flows: fl(0, 40, 40), apex: no("failed") }, "Not found in the 40 active flows that could be read. Apex could not be read."],
      [{ flows: fl(2, 40, 40), apex: no("stopped") }, "Found in 2 flows. Apex was not read, because you pressed Stop."],
      [{ flows: fl(0, 40, 40), apex: part([{ name: "A (Apex class)", reason: "hidden" }, { name: "B (Apex class)", reason: "hidden" }]) }, "Not found in the 40 active flows and 54 Apex classes and triggers that could be read. 2 Apex classes and triggers could not be read."],
      [{ flows: fl(0, 40, 40), apex: part([{ name: "Apex triggers (the list could not be read)", reason: "failed" }]) }, "Not found in the 40 active flows and 54 Apex classes and triggers that could be read. Part of Apex could not be read."],
      [{ flows: fl(0, 40, 40), apex: part([{ name: "Apex triggers", reason: "stopped" }], { found: 2 }) }, "Found in 2 Apex classes and triggers. No flow that could be read contains it (40 active flows read). Apex was read only in part, because you pressed Stop."],
      [{ flows: failed, apex: ap({ found: 1 }) }, "Found in 1 Apex class or trigger. The flows could not be read."],
      [{ flows: failed, apex: ap() }, "The flows could not be read, so this page cannot say whether any flow contains that text. Not found in the 57 Apex classes and triggers that could be read."],
      [{ flows: failed, apex: no("failed") }, "The flows could not be read, so this page cannot say whether any flow contains that text. Apex could not be read."],
      [{ flows: fl(0, 6, 100), apex: null }, "No flow that could be read contains it (6 of 100 active flows were read). Apex classes and triggers are still being read."],
      [{ flows: fl(2, 40, 40), apex: null }, "Found in 2 flows. Apex classes and triggers are still being read."],
      [{ flows: fl(0, 40, 40, 1), apex: ap() }, "Not found in the 40 active flows and 57 Apex classes and triggers that could be read. 1 more flow may contain it (see Possible matches)."],
    ];
    for (const [input, want] of cases) {
      assert.equal(textHeadline(input), want);
      assert.ok(!/not used/i.test(textHeadline(input)));
    }
  });

  await test("page: a text search with an Apex hit and no flow hit says so in the headline, the empty box and the ticket", async () => {
    const flowDef = { ManageableState: "unmanaged", Id: "300000000000001AAA", DurableId: "300000000000001AAA", ApiName: "Quiet_Flow", Label: "Quiet Flow", ActiveVersionId: "301000000000001AAA", LatestVersionId: "301000000000001AAA", IsActive: true, ProcessType: "AutoLaunchedFlow", NamespacePrefix: null };
    let release;
    const gate = new Promise((r) => { release = r; });
    const routes = [ORG_ROUTE, [/FROM FlowDefinitionView/, () => [flowDef]],
      [/FROM Flow WHERE Id = '301/, () => [{ Id: "301000000000001AAA", Metadata: { processType: "AutoLaunchedFlow", textTemplates: [{ name: "t", text: "good bye" }] } }]],
      [/FROM ApexClass$/, async () => { await gate; return [{ Id: "01p000000000001AAA", Name: "Greeter", NamespacePrefix: null, Body: "public class Greeter { String s = 'Hello'; }" }]; }], [/FROM ApexTrigger$/, () => []]];
    routes.objects = ["Rec__c"];
    await withPage({
      search: "?dev=1", routes, tag: "text-headline", waitFor: "#find",
      check: async (nodes) => {
        await until(() => /\S/.test(nodes["#org"]?.textContent || "") || nodes["#org"]?.children.length, "connected");
        let copied = "";
        globalThis.navigator.clipboard.writeText = async (t) => { copied = t; };
        await searchFor(nodes, "hello");
        await until(() => /still being read/.test(nodes["#summary"]?.textContent || ""), "the flow answer, before Apex");
        assert.equal(nodes["#summary"].textContent, "No flow that could be read contains it (1 active flow read). Apex classes and triggers are still being read.");
        release();
        await finished(nodes);
        const headline = "Found in 1 Apex class or trigger. No flow that could be read contains it (1 active flow read).";
        assert.equal(nodes["#summary"].textContent, headline);
        assert.ok(!visible(nodes, "#empty"), "no 'no flow contains it' box over an Apex hit");
        await nodes["#coverageCopy"].handlers.click[0]();
        assert.ok(copied.startsWith(`Where is the text “hello”?\n\n${headline}\n`), copied);
        assert.ok(!/was not found/.test(copied), copied);
      },
    });
  });

  await test("coverage: the ticket text and CSV say the unread flows plainly, with no pointer to the page", () => {
    const m = coverageModel({ target: CF, flows: flowRes([], [], 94, 100), dep: { status: "standard" } });
    const text = coverageLines(m).join("\n");
    const csv = toCsv(withCoverage([["A"]], m));
    assert.match(text, /Flows: Checked 6 of 100: 0 found; 94 could not be read\./);
    assert.ok(!/Could not look inside|above/.test(text));
    assert.ok(!/Could not look inside|above/.test(csv));
    assert.ok(csv.includes("Checked 6 of 100: 0 found; 94 could not be read"));
  });

  await test("coverage: the page shows the unread items in plain words, points to the flow list above, and one rule turns the download on", () => {
    const page = readFileSync(new URL("../tools/flow-usage/flow-usage.js", import.meta.url), "utf8");
    assert.match(page, /\$\{u\.name \|\| "One item"\}: \$\{REASONS\[u\.reason\]\?\.short \|\| "could not be read"\}/);
    assert.ok(!/: \$\{u\.reason\}`/.test(page), "never the raw reason key");
    assert.match(page, /The flows that could not be read are listed under “Could not look inside” above\./);
    assert.equal(page.match(/\$\("#download"\)\.disabled = !canDownload\(\)/g).length, 2, "after the flows and after the list");
    for (const k of Object.keys(REASONS)) assert.ok(REASONS[k].short && !/[A-Z]/.test(REASONS[k].short[0]), k);
  });

  await test("coverage: picking a field while the object view is still reading ends with the list drawn and no progress line left", async () => {
    const defs = Array.from({ length: 45 }, (_, i) => {
      const id = String(i + 1).padStart(12, "0");
      return { ManageableState: "unmanaged", Id: `300${id}AAA`, DurableId: `300${id}AAA`, ApiName: `Flow_${i}`, Label: `Flow ${i}`, ActiveVersionId: `301${id}AAA`, LatestVersionId: `301${id}AAA`, IsActive: true, ProcessType: "AutoLaunchedFlow", NamespacePrefix: null };
    });
    let reads = 0;
    const routes = [
      [/FROM Organization/, () => [{ Id: "00D000000000001AAA", Name: "Test Org", IsSandbox: true }]],
      [/FROM FlowDefinitionView/, () => defs],
      [/FROM Flow WHERE Id = '301/, () => { reads++; return [{ Id: "301000000000001AAA", Metadata: { processType: "AutoLaunchedFlow", variables: [] } }]; }],
    ];
    routes.objects = ["Account"];
    await withPage({
      search: "?dev=1&object=Account", routes, describes: { Account: { label: "Account", fields: [{ name: "Industry", label: "Industry" }] } }, tag: "field-during-object", waitFor: "#find",
      check: async (nodes) => {
        const until = async (f) => { const end = Date.now() + 10000; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 5)); };
        await until(() => reads >= 1); // the object view is reading
        assert.ok(reads < 45, "the object view has not finished yet");
        nodes["#find"].value = "Industry";
        await nodes["#find"].handlers.input[0]();
        nodes["#find"].handlers.keydown[0]({ key: "Enter", preventDefault() {} });
        await until(() => nodes["#coveragePanel"]?.hidden === false);
        assert.equal(nodes["#coveragePanel"].hidden, false, "the list was drawn");
        assert.match(nodes["#coverageSummary"].textContent, /^Checked \d+ of 22 places/);
        assert.equal(nodes["#progress"].textContent, "", "no progress line is left");
        assert.equal(nodes["#find"].disabled, false);
        assert.equal(reads, 45, "each flow was read once");
      },
    });
  });

  await test("coverage: the page draws the list through textContent, has one panel for field and text searches, and no download without a find", () => {
    const page = text("tools/flow-usage/flow-usage.js");
    const html = text("tools/flow-usage/flow-usage.html");
    for (const id of ["coveragePanel", "coverageSummary", "coverageList", "coverageNotes", "coverageCopy", "coverageCopyBox"]) assert.ok(html.includes(`id="${id}"`), id);
    const code = page.slice(page.indexOf("function coverageLine"), page.indexOf("$(\"#coverageCopy\")"));
    assert.ok(!/innerHTML|insertAdjacentHTML/.test(code));
    assert.match(code, /textContent = m\.summary/);
    assert.match(page, /const canDownload = \(\) => !!state\.coverage && \(state\.coverage\.canDownload \|\|/);
    assert.match(page, /readerDemo/);
    assert.match(page, /runReaders\(state\.api/);
    assert.ok(!/00N|01I/.test(code.replace(/\/\/.*$/gm, "")), "no raw Ids drawn");
    assert.ok(sample().readers && typeof sample().readers === "object", "the sample has a readers section for demo data");
    assert.ok(sample().objects.Account.fields.some((f) => f.name === "Industry"), "a standard demo field exists");
  });

  // ---------- guards ----------

  await test("flow files: no innerHTML, no storage, no write verbs, no outside hosts; the pure files stay pure", () => {
    const files = [["tools/flow-usage/flow-usage.js"], ["tools/flow-usage/flow-usage.html"], ["tools/flow-usage/flow-usage.css"], ["tools/flow-usage/flow-usage-scan.js"], ["tools/flow-usage/flow-usage-read.js"], ["tools/flow-usage/flow-usage-places.js"], ["tools/flow-usage/flow-usage-places-read.js"], ["tools/flow-usage/flow-usage-coverage.js"], ["tools/flow-usage/flow-usage-readers.js"], ["shared/flow-scan.js"], ["shared/flows-read.js"], ["shared/urlcontext.js"], ["tools/flow-usage/flow-usage-object.js"]];
    for (const f of files) {
      const t = text(...f);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.storage", "document.write", "eval("]) {
        assert.ok(!t.includes(bad), `${f.join("/")} uses ${bad}`);
      }
    }
    for (const f of ["tools/flow-usage/flow-usage-scan.js", "tools/flow-usage/flow-usage-places.js", "tools/flow-usage/flow-usage-coverage.js", "tools/flow-usage/flow-usage-readers.js", "shared/flow-scan.js", "shared/urlcontext.js", "tools/flow-usage/flow-usage-object.js"]) {
      const t = text(...f.split("/"));
      for (const bad of ["document.", "window.", "fetch(", "chrome.", "location.", "XMLHttpRequest"]) assert.ok(!t.includes(bad), `${f} contains ${bad}`);
    }
    for (const f of ["tools/flow-usage/flow-usage-read.js", "tools/flow-usage/flow-usage-places-read.js", "tools/flow-usage/flow-usage-places.js", "tools/flow-usage/flow-usage-coverage.js", "tools/flow-usage/flow-usage-readers.js", "shared/flows-read.js"]) {
      const read = text(f);
      assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT|POST|PATCH|PUT)\b/.test(read.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "")), `${f} has a write verb`);
    }
    const page = text("tools/flow-usage/flow-usage.js");
    assert.ok(!/method:\s*["'](POST|PUT|PATCH|DELETE)/i.test(page));
    assert.ok(!/https?:\/\/(?!\$\{HOST\})/.test(page.replace(/\/\/.*$/gm, "")), "the page names a host other than the org's");
    assert.ok(!/session/i.test(page.replace(/sessionId: "dev"/, "")) || !/(store|save|persist)/i.test(page.match(/.*session.*/gi).join(" ")));
  });

  await test("flow page: links, menu entry, feedback tool and version", () => {
    const popup = text("menu.js") + text("shared/tool-list.js"); // the tool entry lives in the shared list
    assert.match(popup, /page: "tools\/flow-usage\/flow-usage\.html"[\s\S]*?title: "Where is it used\?"[\s\S]*?description: "Find the flows, Apex and layouts that use an object or field\."/);
    assert.match(popup, /contextQuery\(parseUrlContext\(tab\?\.url\)\)/);
    const html = text("tools/flow-usage/flow-usage.html");
    assert.ok(html.indexOf("shared/pack.css") < html.indexOf("flow-usage.css"));
    assert.ok(html.includes('id="feedback"'));
    const page = text("tools/flow-usage/flow-usage.js");
    assert.match(page, /FEEDBACK_TOOLS\.flows/);
    assert.match(page, /isSalesforceHost\(HOST\)/);
    assert.match(page, /builder_platform_interaction\/flowBuilder\.app\?flowId=/);
    assert.match(JSON.parse(text("manifest.json")).version, /^0\.([5-9]|\d\d)\.\d+$/);
    assert.match(JSON.parse(text("manifest.json")).description, /flow/);
    const run = readFileSync(path.join(here, "run_tests.mjs"), "utf-8");
    assert.ok(run.includes("flow_usage_tests.mjs"));
  });

  test("flow usage: a replaced search's flow read failure does not touch the page", () => {
    const page = text("tools/flow-usage/flow-usage.js");
    const pushes = [...page.matchAll(/state\.tech\.push\(`Flows:/g)];
    assert.equal(pushes.length, 2);
    for (const m of pushes) {
      const catchAt = page.lastIndexOf("} catch (e) {", m.index);
      const block = page.slice(catchAt, m.index);
      assert.match(block, /^\} catch \(e\) \{\s*\n\s*if \(my !== state\.seq\) return;/);
    }
  });

  test("flow usage: label, hint with a closed fold, examples row, shared org line and footer", () => {
    const html = text("tools/flow-usage/flow-usage.html");
    const page = text("tools/flow-usage/flow-usage.js");
    assert.ok(html.includes(">What do you want to find?</label>"));
    assert.ok(!/record Id/.test(html) && !/record Id/.test(page));
    const hint = html.match(/<p class="hint" id="findHint">([^]*?)<\/p>/)[1];
    assert.equal((hint.match(/\.(\s|$)/g) || []).length, 2); // one sentence plus a short second line
    assert.match(hint, /record ID/);
    assert.match(html, /<details class="how" id="findHow">\s*<summary>How this works<\/summary>/);
    assert.ok(!/<details class="how"[^>]* open/.test(html));
    assert.ok(html.includes('placeholder="Type part of a name, for example Account"'));
    assert.ok(page.includes('"Type part of a name, for example Status"'));
    assert.match(html, /<div class="examples" id="examples" hidden>/);
    assert.match(html, /<div class="checkrow"><label class="check"><input type="checkbox" id="inactive">/);
    assert.ok(html.includes("Read-only: nothing in Salesforce is changed."));
    assert.match(page, /import \{ showOrg, showDemoOrg \} from "\.\.\/\.\.\/shared\/org-line\.js"/);
    assert.match(page, /showDemoOrg\(\$\("#org"\)\)/);
    assert.ok(!/function orgKind|Made-up sample flows/.test(page));
  });

  test("flow usage: the examples row shows only objects the org has and hides after a pick", () => {
    const page = text("tools/flow-usage/flow-usage.js");
    assert.match(page, /EXAMPLE_OBJECTS = \["Account", "Opportunity", "Case"\]/);
    assert.match(page, /\.filter\(Boolean\)/); // an object missing from the list gets no button
    assert.match(page, /\$\("#examples"\)\.hidden = !found\.length/);
    assert.match(page, /\$\("#examples"\)\.hidden = !!obj \|\|/); // setObject hides it once an object is picked
    assert.match(page, /class: "example", text: o\.label/); // text only
  });
}

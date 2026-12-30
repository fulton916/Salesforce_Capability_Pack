// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the "Where is it used?" readers for standard fields in reports and list views (issue #284), the Stop
// of a long read, and the "Checked all N" words. Called from run_tests.mjs with its shared `test` function. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  reportsReader, readReports, matchReport, tokenMap, fieldHow, reportTokens, poolUntil, andList, REPORT_LIST, REPORT_PRIVATE,
} from "../tools/flow-usage/flow-usage-reports-read.js";
import {
  listViewsReader, readListViews, matchListView, listViewPaths, resolvePath, LIST_VIEW_LIST, LIST_VIEWS_PRIVATE_NOTE,
} from "../tools/flow-usage/flow-usage-listviews-read.js";
import { READERS, runReaders } from "../tools/flow-usage/flow-usage-readers.js";
import { coverageModel, statusText, coverageLines, coverageCsvRows, REASONS, normalizeReaderResult } from "../tools/flow-usage/flow-usage-coverage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const sample = () => JSON.parse(text("samples", "flow_usage.json"));

const STAGE = { kind: "field", object: "Opportunity", field: "StageName", objectLabel: "Opportunity", fieldLabel: "Stage" };
const IND = { kind: "field", object: "Account", field: "Industry", objectLabel: "Account", fieldLabel: "Industry" };
const ANAME = { kind: "field", object: "Account", field: "Name", objectLabel: "Account", fieldLabel: "Account Name" };
const CUSTOM = { kind: "field", object: "Account", field: "Tier__c" };

const col = (entity) => ({ entityColumnName: entity });
const rdesc = (meta, columns, extra = {}) => ({ reportMetadata: { detailColumns: [], groupingsDown: [], groupingsAcross: [], reportFilters: [], buckets: [], aggregates: [], crossFilters: [], ...meta }, reportTypeMetadata: { categories: [{ columns }] }, ...extra });
const err = (errorCode, status, message = "no") => Object.assign(new Error(message), { errorCode, status });

const DESCRIBES = {
  Opportunity: { label: "Opportunity", fields: [{ name: "StageName" }, { name: "AccountId", relationshipName: "Account", referenceTo: ["Account"] }, { name: "OwnerId", relationshipName: "Owner", referenceTo: ["User"] }] },
  Contact: { label: "Contact", fields: [{ name: "AccountId", relationshipName: "Account", referenceTo: ["Account"] }] },
  Task: { label: "Task", fields: [{ name: "WhatId", relationshipName: "What", referenceTo: ["Account", "Opportunity"] }] },
  Case: { label: "Case", fields: [{ name: "OwnerId", relationshipName: "Owner", referenceTo: ["Group", "User"] }] },
  Account: { label: "Account", fields: [{ name: "Industry" }], childRelationships: [{ relationshipName: "Opportunities", childSObject: "Opportunity" }] },
};
const describeOf = (o) => DESCRIBES[o] ?? null;

/** A fake api: `query` by regex routes, `get` by path routes. Logs every call. */
const fakeApi = (queries, gets, log = []) => ({
  apiVersion: "67.0",
  query: async (soql) => {
    log.push({ kind: "query", soql });
    for (const [re, fn] of queries) if (re.test(soql)) return fn(soql);
    throw new Error(`no route for ${soql}`);
  },
  get: async (p) => {
    log.push({ kind: "get", path: p });
    for (const [re, fn] of gets) if (re.test(p)) return fn(p);
    throw err("NOT_FOUND", 404, `no route for ${p}`);
  },
});

const REPORT_ROWS = [
  { Id: "00O000000000001AAA", Name: "Pipeline", DeveloperName: "Pipeline", FolderName: "Sales" },
  { Id: "00O000000000002AAA", Name: "Board Pack", DeveloperName: "Board_Pack", FolderName: "Executive" },
  { Id: "00O000000000003AAA", Name: "Gone", DeveloperName: "Gone", FolderName: "Old" },
  { Id: "00O000000000004AAA", Name: "Cases", DeveloperName: "Cases", FolderName: "Service" },
];
const PIPELINE = rdesc({ detailColumns: ["OPPORTUNITY_NAME", "STAGE_NAME"], reportFilters: [{ column: "STAGE_NAME" }] }, { OPPORTUNITY_NAME: col("Opportunity.Name"), STAGE_NAME: col("Opportunity.StageName") });
const CASES = rdesc({ detailColumns: ["CASE_NUMBER", "ODD_TOKEN"] }, { CASE_NUMBER: col("Case.CaseNumber") });
const reportGets = (over = {}) => [
  [/\/analytics\/reports\/00O000000000001AAA\/describe$/, over.pipeline || (() => PIPELINE)],
  [/\/analytics\/reports\/00O000000000002AAA\/describe$/, () => { throw err("FORBIDDEN", 403, "You don't have sufficient privileges"); }],
  [/\/analytics\/reports\/00O000000000003AAA\/describe$/, () => { throw err("NOT_FOUND", 404, "The requested resource does not exist"); }],
  [/\/analytics\/reports\/00O000000000004AAA\/describe$/, () => CASES],
  [/\/analytics\/reports\/00O000000000009AAA\/describe$/, () => rdesc({ groupingsDown: [{ name: "STAGE_NAME" }] }, { STAGE_NAME: col("Opportunity.StageName") })],
];
const reportQueries = (over = {}) => [
  [/USING SCOPE allPrivate$/, over.priv || (() => ({ records: [REPORT_ROWS[0], { Id: "00O000000000009AAA", Name: "Someone's Draft", FolderName: "Private Reports", OwnerId: "005000000000001AAA" }] }))],
  [/FROM Report$/, () => ({ records: REPORT_ROWS })],
];

const VIEW_ROWS = [
  { Id: "00B000000000001AAA", Name: "All Opportunities", DeveloperName: "AllOpportunities", SobjectType: "Opportunity" },
  { Id: "00B000000000002AAA", Name: "Banking Contacts", DeveloperName: "Banking_Contacts", SobjectType: "Contact" },
  { Id: "00B000000000003AAA", Name: "All", DeveloperName: "AllAccountSharing", SobjectType: null },
  { Id: "00B000000000004AAA", Name: "Secret", DeveloperName: "Secret", SobjectType: "Widget__c" },
  { Id: "00B000000000005AAA", Name: "Open Tasks", DeveloperName: "Open_Tasks", SobjectType: "Task" },
];
const viewGets = () => [
  [/\/sobjects\/Opportunity\/listviews\/00B000000000001AAA\/describe$/, () => ({ columns: [{ fieldNameOrPath: "Name", hidden: false }, { fieldNameOrPath: "StageName", hidden: false }, { fieldNameOrPath: "Account.Name", hidden: false }], whereCondition: null })],
  [/\/sobjects\/Contact\/listviews\/00B000000000002AAA\/describe$/, () => ({ columns: [{ fieldNameOrPath: "Name", hidden: false }], whereCondition: { conjunction: "and", conditions: [{ field: "Title", operator: "equals", values: ["'x'"] }, { conjunction: "or", conditions: [{ field: "Account.Industry", operator: "equals", values: ["'Banking'"] }] }] } })],
  [/\/sobjects\/Widget__c\/listviews\/00B000000000004AAA\/describe$/, () => { throw err("FORBIDDEN", 403, "no access"); }],
  [/\/sobjects\/Task\/listviews\/00B000000000005AAA\/describe$/, () => ({ columns: [{ fieldNameOrPath: "What.Name", hidden: false }, { fieldNameOrPath: "What.Industry", hidden: true }] })],
];
const viewApi = (log) => fakeApi([[/FROM ListView$/, () => ({ records: VIEW_ROWS })]], viewGets(), log);
const describeFn = async (o) => describeOf(o);

const flowRes = () => ({ failed: false, results: { sure: [], possible: [], unreadable: [] }, counts: { total: 0, read: 0, unread: 0 } });
const lineOf = (m, id) => m.lines.find((l) => l.id === id);

export async function run(test) {
  // ---------- report tokens ----------

  await test("reports: tokens map to fields through the report type: STAGE_NAME-style, relationship tokens and the extended info", () => {
    const d = rdesc({}, { STAGE_NAME: col("Opportunity.StageName"), "Opportunity.Owner.Name": col("User.Name") }, { reportExtendedMetadata: { groupingColumnInfo: { "ACCOUNT.NAME": col("Account.Name") } } });
    const m = tokenMap(d);
    assert.equal(m.get("STAGE_NAME"), "Opportunity.StageName");
    assert.equal(m.get("Opportunity.Owner.Name"), "User.Name");
    assert.equal(m.get("ACCOUNT.NAME"), "Account.Name", "the extended metadata fills in");
    assert.equal(m.get("stage_name"), "Opportunity.StageName", "any capitals");
    assert.equal(fieldHow("Opportunity.StageName", STAGE), "uses");
    assert.equal(fieldHow("opportunity.stagename", STAGE), "uses");
    assert.equal(fieldHow("User.Name", ANAME), null, "Owner.Name is a User name, not an Account name");
    assert.equal(fieldHow("Name.Name", ANAME), "may", "polymorphic");
    assert.equal(fieldHow("Name.Name", IND), null, "polymorphic only for the field Name");
    assert.equal(fieldHow("", IND), null);
  });

  await test("reports: every token kind is read: column, grouping, filter, date filter, bucket field, summary, cross filter; formulas and buckets are not fields", () => {
    const meta = {
      detailColumns: ["A", "CDF1"], groupingsDown: [{ name: "B" }, { name: "Bucket_1" }], groupingsAcross: [{ name: "C" }],
      reportFilters: [{ column: "D" }], standardDateFilter: { column: "E" }, buckets: [{ developerName: "Bucket_1", sourceColumnName: "F" }],
      aggregates: ["s!G", "RowCount", "FORMULA1"], crossFilters: [{ relatedEntity: "Opportunity", criteria: [{ column: "H" }] }],
      customDetailFormula: { CDF1: { formula: "A" } }, customSummaryFormula: { FORMULA1: { formula: "G:SUM" } },
    };
    assert.deepEqual(reportTokens(meta).map((t) => `${t.kind}:${t.token}`), ["column:A", "grouping:B", "grouping:C", "filter:D", "date filter:E", "bucket field:F", "summary:G", "cross filter:H"]);
  });

  await test("reports: one find per report; why lists every kind; a polymorphic Name token is 'may'; unmapped tokens are counted, never matched", () => {
    const d = rdesc({
      detailColumns: ["STAGE_NAME", "MYSTERY"], groupingsDown: [{ name: "STAGE_NAME" }], reportFilters: [{ column: "STAGE_NAME" }],
      standardDateFilter: { column: "CLOSE_DATE" }, buckets: [{ developerName: "BF", sourceColumnName: "STAGE_NAME" }],
    }, { STAGE_NAME: col("Opportunity.StageName"), CLOSE_DATE: col("Opportunity.CloseDate") });
    const m = matchReport(d, STAGE);
    assert.equal(m.how, "uses");
    assert.equal(m.why, "as a column, grouping, filter and bucket field");
    assert.deepEqual(m.unmapped, ["MYSTERY"]);
    assert.equal(matchReport(d, IND).how, null, "another field: no find");
    const poly = rdesc({ detailColumns: ["Activity.What.Name"] }, { "Activity.What.Name": col("Name.Name") });
    const p = matchReport(poly, ANAME);
    assert.equal(p.how, "may");
    assert.match(p.why, /Activity\.What\.Name may be Account\.Name/);
    assert.equal(matchReport(poly, IND).how, null);
    const who = rdesc({ detailColumns: ["Activity.Who.Name"] }, { "Activity.Who.Name": col("Name.Name") });
    assert.equal(matchReport(who, ANAME).how, null, "a Who is a Contact or a Lead, never an Account");
    assert.equal(matchReport(who, { kind: "field", object: "Contact", field: "Name" }).how, "may");
    assert.equal(matchReport({}, STAGE).how, null, "an empty describe is no find and does not throw");
  });

  await test("reports: a date filter and a summary alone count; formulas that name the field are 'mentions'", () => {
    const d = rdesc({ standardDateFilter: { column: "CLOSE_DATE" } }, { CLOSE_DATE: col("Opportunity.CloseDate") });
    assert.equal(matchReport(d, { kind: "field", object: "Opportunity", field: "CloseDate" }).why, "as a date filter");
    const s = rdesc({ aggregates: ["s!AMOUNT"] }, { AMOUNT: col("Opportunity.Amount") });
    assert.equal(matchReport(s, { kind: "field", object: "Opportunity", field: "Amount" }).why, "as a summary");
    const f = rdesc({ detailColumns: ["CDF1"], customDetailFormula: { CDF1: { label: "Won", formula: "IF(STAGE_NAME = \"Won\", 1, 0)" } }, customSummaryFormula: { FORMULA1: { label: "Avg", formula: "AMOUNT:SUM/RowCount" } } },
      { STAGE_NAME: col("Opportunity.StageName"), AMOUNT: col("Opportunity.Amount") });
    const m = matchReport(f, STAGE);
    assert.equal(m.how, "mentions");
    assert.equal(m.why, "named in the row-level formula Won");
    assert.equal(matchReport(f, { kind: "field", object: "Opportunity", field: "Amount" }).why, "named in the summary formula Avg");
    assert.deepEqual(m.unmapped, [], "a formula column is not an unmapped field");
    const noToken = rdesc({ customDetailFormula: { CDF1: { formula: "MY_STAGE_NAME_X + 1" } } }, { STAGE_NAME: col("Opportunity.StageName") });
    assert.equal(matchReport(noToken, STAGE).how, null, "only the whole token counts");
  });

  await test("#316, #322: Activity.<field> is 'may' for Task, Event, OpenActivity and ActivityHistory only", async () => {
    const OA = { kind: "field", object: "OpenActivity", field: "Subject", objectLabel: "Open Activity" };
    const AH = { kind: "field", object: "ActivityHistory", field: "Subject" };
    const TK = { kind: "field", object: "Task", field: "Subject" };
    const EV = { kind: "field", object: "Event", field: "Subject" };
    const d = rdesc({ detailColumns: ["SUBJECT"], reportFilters: [{ column: "SUBJECT" }] }, { SUBJECT: col("Activity.Subject") });
    for (const tg of [OA, AH, TK, EV]) {
      const m = matchReport(d, tg);
      assert.equal(m.how, "may");
      assert.match(m.why, new RegExp(`^column Activity\\.Subject may be ${tg.object}\\.Subject \\(a report's activities are open and past tasks and events\\); filter Activity\\.Subject may be`));
    }
    assert.equal(matchReport(d, { kind: "field", object: "OpenActivity", field: "IsTask" }).how, null, "another field");
    for (const o of ["Task", "Event"]) assert.equal(matchReport(d, { kind: "field", object: o, field: "IsTask" }).how, null, `${o}: another field`);
    for (const o of ["Account", "Case", "Contact"]) assert.equal(matchReport(d, { kind: "field", object: o, field: "Subject" }).how, null, `${o} is not an activity object`);
    // a direct Task token stays a sure "uses" for Task, and is nothing for Event
    const direct = rdesc({ detailColumns: ["TS"] }, { TS: col("Task.Subject") });
    assert.equal(matchReport(direct, TK).how, "uses");
    assert.equal(matchReport(direct, EV).how, null);
    // a formula that names such a column is 'may', never 'mentions' or 'uses'
    const f = rdesc({ detailColumns: ["SUBJECT"], customDetailFormula: { F1: { label: "Short", formula: "LEFT(SUBJECT, 3)" } } }, { SUBJECT: col("Activity.Subject") });
    const only = rdesc({ customDetailFormula: { F1: { label: "Short", formula: "LEFT(SUBJECT, 3)" } } }, { SUBJECT: col("Activity.Subject") });
    const mf = matchReport(only, OA);
    assert.equal(mf.how, "may");
    assert.match(mf.why, /^row-level formula Short names Activity\.Subject, which may be OpenActivity\.Subject/);
    assert.equal(matchReport(f, OA).how, "may");
    for (const tg of [TK, EV]) {
      assert.equal(matchReport(only, tg).how, "may", `${tg.object}: formula`);
      assert.match(matchReport(only, tg).why, new RegExp(`^row-level formula Short names Activity\\.Subject, which may be ${tg.object}\\.Subject`));
    }
    assert.equal(matchReport(only, { kind: "field", object: "Account", field: "Subject" }).how, null);
    // readReports: a Task search finds a report that has Activity.Subject as a "may"
    const rows = [{ Id: "00O000000000001AAA", Name: "A", FolderName: "F" }];
    const gets = [[/00O000000000001AAA\/describe$/, () => rdesc({ detailColumns: ["SUBJECT"] }, { SUBJECT: col("Activity.Subject") })]];
    const r = await readReports(fakeApi([[/allPrivate$/, () => ({ records: [] })], [/FROM Report$/, () => ({ records: rows })]], gets), TK, { describe: describeFn });
    assert.deepEqual([r.found.length, r.found[0].how], [1, "may"]);
  });

  await test("#316: a failing report read for OpenActivity is unread, never 'none found'", async () => {
    const OA = { kind: "field", object: "OpenActivity", field: "Subject" };
    const gone = await readReports(fakeApi([[/FROM Report$/, () => { throw new Error("boom"); }]], []), OA, { describe: describeFn });
    assert.equal(gone.state, "notChecked");
    const rows = [{ Id: "00O000000000001AAA", Name: "A", FolderName: "F" }, { Id: "00O000000000002AAA", Name: "B", FolderName: "F" }];
    const gets = [
      [/00O000000000001AAA\/describe$/, () => rdesc({ detailColumns: ["SUBJECT"] }, { SUBJECT: col("Activity.Subject") })],
      [/00O000000000002AAA\/describe$/, () => { throw err("FORBIDDEN", 403); }],
    ];
    const r = await readReports(fakeApi([[/allPrivate$/, () => ({ records: [] })], [/FROM Report$/, () => ({ records: rows })]], gets), OA, { describe: describeFn });
    assert.deepEqual([r.found.length, r.found[0].how, r.read, r.of, r.unread.length], [1, "may", 1, 2, 1]);
  });

  await test("reports: cross filters: a criteria column maps through the relationship's child object; an old-style token is unmapped", () => {
    const d = rdesc({ crossFilters: [{ primaryEntityField: "ACCOUNT_ID", relatedEntity: "Opportunities", criteria: [{ column: "StageName" }] }] }, { ACCOUNT_ID: col("Account.Id") });
    assert.equal(matchReport(d, STAGE, { childObjectOf: (o, rel) => (o === "Account" && rel === "Opportunities" ? "Opportunity" : null) }).why, "as a cross filter on Opportunity");
    const loose = matchReport(d, STAGE);
    assert.equal(loose.how, "may", "without the describe, Opportunities may be Opportunity");
    const direct = rdesc({ crossFilters: [{ relatedEntity: "Opportunity", criteria: [{ column: "StageName" }] }] }, {});
    assert.equal(matchReport(direct, STAGE).how, "uses");
    const old = rdesc({ crossFilters: [{ relatedEntity: "Opportunity", criteria: [{ column: "STAGE_NAME" }] }] }, {});
    const o = matchReport(old, STAGE);
    assert.equal(o.how, null);
    assert.deepEqual(o.unmapped, ["STAGE_NAME"]);
  });

  // ---------- reading reports ----------

  await test("reports: every report is read, private reports of others merged by Id; forbidden and not-found describes are unread by name and folder", async () => {
    const log = [];
    const progress = [];
    const r = await readReports(fakeApi(reportQueries(), reportGets(), log), STAGE, { describe: describeFn, progress: (t) => progress.push(t) });
    assert.equal(r.state, "checked");
    assert.deepEqual(r.found.map((f) => [f.name, f.how, f.why]), [
      ["Pipeline", "uses", "as a column and filter; report in the folder Sales"],
      ["Someone's Draft", "uses", "as a grouping; report in the folder Private Reports"],
    ]);
    assert.equal(r.of, 5, "4 reports + 1 private report of another user (the duplicate is merged)");
    assert.equal(r.read, 3);
    assert.deepEqual(r.unread, [
      { name: "Board Pack (report in the folder Executive)", reason: "noPermission" },
      { name: "Gone (report in the folder Old)", reason: "failed" },
    ]);
    assert.ok(r.notes.includes("Other users' private reports: 1 found and checked with the others."));
    assert.ok(r.notes.some((n) => /1 column name in 1 report could not be matched/.test(n)), "the unmapped token of Cases is counted");
    assert.ok(log.some((c) => c.soql === REPORT_LIST) && log.some((c) => c.soql === REPORT_PRIVATE));
    assert.ok(log.filter((c) => c.kind === "get").every((c) => /^\/services\/data\/v67\.0\/analytics\/reports\/00O\w+\/describe$/.test(c.path)));
    assert.equal(log.filter((c) => c.kind === "get").length, 5, "one describe per report, no cap");
    assert.equal(progress[progress.length - 1], "Reading reports: 5 of 5");
    assert.ok(!REPORT_LIST.includes("LIMIT") && !REPORT_PRIVATE.includes("LIMIT"));
  });

  await test("reports: a failing private-report query still runs the place, says so plainly and counts the list as one unread item", async () => {
    const r = await readReports(fakeApi(reportQueries({ priv: () => { throw err("INSUFFICIENT_ACCESS", 403, "no"); } }), reportGets()), STAGE, { describe: describeFn });
    assert.equal(r.state, "checked");
    assert.equal(r.of, 5);
    assert.equal(r.read, 2);
    assert.ok(r.unread.some((u) => u.name === "Other users' private reports (the list could not be read)" && u.reason === "noPermission"));
    assert.ok(r.notes.some((n) => /could not be listed \(your user does not have the permission “Manage All Private Reports and Dashboards”\), so they were not checked/.test(n)));
    assert.ok(!r.notes.some((n) => /private reports: \d+ found/.test(n)), "no count it does not have");
    const failed = await readReports(fakeApi(reportQueries({ priv: () => { throw new Error("boom"); } }), reportGets()), STAGE, { describe: describeFn });
    assert.ok(failed.notes.some((n) => /\(the read failed\)/.test(n)));
    const none = await readReports(fakeApi(reportQueries({ priv: () => ({ records: [] }) }), reportGets()), STAGE, { describe: describeFn });
    assert.ok(none.notes.includes("Other users' private reports: none found (your user can list them)."));
    assert.equal(none.of, 4);
  });

  await test("reports: the list query failing makes the place not checked with the reason", async () => {
    const r = await readReports(fakeApi([[/./, () => { throw err("INSUFFICIENT_ACCESS", 403); }]], []), STAGE, {});
    assert.equal(r.state, "notChecked");
    assert.equal(r.reason, "noPermission");
  });

  await test("reports: Stop mid-read: no new describe starts, the rest is unread 'stopped', and the line says X of Y", async () => {
    let gets = 0;
    const api = fakeApi(reportQueries({ priv: () => ({ records: [] }) }), reportGets());
    const get = api.get;
    api.get = async (p) => { gets++; return get(p); };
    const r = await readReports(api, STAGE, { describe: describeFn, stopped: () => gets >= 1 });
    assert.equal(gets, 1, "after Stop, no new describe started (the pool waits for the next item before checking)");
    assert.equal(r.of, 4);
    assert.equal(r.read, 1);
    assert.equal(r.unread.filter((u) => u.reason === "stopped").length, 3);
    assert.ok(r.notes.some((n) => n === "You pressed Stop: 3 of 4 reports were not read."));
    const m = coverageModel({ target: STAGE, flows: flowRes(), dep: { status: "standard" }, readers: [{ place: "reports", result: r }] });
    assert.equal(statusText(lineOf(m, "reports")), "Checked 1 of 4: 1 found; 3 could not be read (3 stopped)");
    assert.doesNotMatch(statusText(lineOf(m, "reports")), /none found/);
  });

  await test("poolUntil: at most 4 at a time, every item once, and stops starting new items once stopped", async () => {
    let running = 0;
    let most = 0;
    const seen = [];
    const left = await poolUntil(Array.from({ length: 10 }, (_, i) => i), async (x) => { running++; most = Math.max(most, running); await new Promise((r) => setTimeout(r, 1)); seen.push(x); running--; });
    assert.equal(most, 4);
    assert.deepEqual(seen.sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(left, []);
    let n = 0;
    const left2 = await poolUntil([1, 2, 3, 4, 5, 6], async () => { n++; }, () => n >= 2, 1);
    assert.deepEqual(left2, [2, 3, 4, 5]);
    assert.equal(andList(["a"]), "a");
    assert.equal(andList(["a", "b", "c"]), "a, b and c");
  });

  // ---------- list views ----------

  await test("list views: columns that are not hidden and every filter in a nested whereCondition are read", () => {
    const d = {
      columns: [{ fieldNameOrPath: "Name", hidden: false }, { fieldNameOrPath: "Secret", hidden: true }, { fieldNameOrPath: "Owner.Alias" }],
      whereCondition: { conjunction: "and", conditions: [{ field: "A", operator: "equals", values: [] }, { conjunction: "or", conditions: [{ field: "B" }, { conjunction: "and", conditions: [{ field: "C" }] }] }] },
    };
    assert.deepEqual(listViewPaths(d).map((p) => `${p.kind}:${p.path}`), ["column:Name", "column:Owner.Alias", "filter:A", "filter:B", "filter:C"]);
    assert.deepEqual(listViewPaths({ whereCondition: { field: "X", operator: "equals", values: [] } }).map((p) => p.path), ["X"]);
    assert.deepEqual(listViewPaths(null), []);
  });

  await test("list views: sort fields are read, except the Id that Salesforce adds to every sort", () => {
    const sort = (fieldNameOrPath) => ({ fieldNameOrPath, nullsPosition: "first", sortDirection: "ascending" });
    const d = { columns: [{ fieldNameOrPath: "StageName", hidden: false }], orderBy: [sort("StageName"), sort("Account.Industry"), sort("Id"), sort("Account.Id")] };
    assert.deepEqual(listViewPaths(d).map((p) => `${p.kind}:${p.path}`), ["column:StageName", "sort:StageName", "sort:Account.Industry", "sort:Account.Id"]);
    assert.deepEqual(matchListView(d, "Opportunity", STAGE, describeOf), { how: "uses", why: "as a column and sort", unresolved: 0 });
    assert.equal(matchListView({ orderBy: [sort("Account.Industry")] }, "Contact", IND, describeOf).why, "as a sort (Account.Industry)");
    assert.equal(matchListView({ orderBy: [sort("Id")] }, "Opportunity", { kind: "field", object: "Opportunity", field: "Id" }, describeOf).how, null);
    assert.equal(matchListView({ orderBy: [sort("What.Name")] }, "Task", ANAME, describeOf).why, "sort What.Name may be Account.Name (it can point to several objects)");
  });

  await test("list views: a view that only sorts by the field is found, and the unfollowed note names sort fields", async () => {
    const rows = [{ Id: "00B000000000021AAA", Name: "By Industry", DeveloperName: "By_Industry", SobjectType: "Account" }, { Id: "00B000000000022AAA", Name: "Odd", DeveloperName: "Odd", SobjectType: "Contact" }];
    const sorts = { "00B000000000021AAA": "Industry", "00B000000000022AAA": "Nowhere.Industry" };
    const api = fakeApi([[/FROM ListView$/, () => ({ records: rows })]],
      [[/listviews/, (p) => ({ columns: [], orderBy: [{ fieldNameOrPath: sorts[p.match(/00B\w+/)[0]] }, { fieldNameOrPath: "Id" }] })]]);
    const r = await readListViews(api, IND, { describe: describeFn });
    assert.deepEqual(r.found.map((f) => [f.name, f.how, f.why]), [["By Industry", "uses", "as a sort"]]);
    assert.ok(r.notes.some((n) => n.startsWith("1 column, filter or sort field in 1 list view could not be followed")));
  });

  await test("list views: paths resolve against the view's object: plain field, relationship, polymorphic 'may', and unresolved", () => {
    assert.deepEqual(resolvePath("StageName", "Opportunity", STAGE, describeOf), { how: "uses" });
    assert.equal(resolvePath("StageName", "Lead", STAGE, describeOf), null, "the same name on another object is not the target");
    assert.deepEqual(resolvePath("Account.Industry", "Contact", IND, describeOf), { how: "uses" });
    assert.deepEqual(resolvePath("account.industry", "Contact", IND, describeOf), { how: "uses" }, "any capitals");
    assert.deepEqual(resolvePath("What.Name", "Task", ANAME, describeOf), { how: "may" });
    assert.equal(resolvePath("Owner.Name", "Opportunity", ANAME, describeOf), null, "Owner is a User");
    assert.deepEqual(resolvePath("Account.Industry", "Nothing__c", IND, describeOf), { unresolved: true }, "no describe");
    assert.deepEqual(resolvePath("Missing.Industry", "Contact", IND, describeOf), { unresolved: true }, "no such relationship");
    assert.equal(resolvePath("Account.Name", "Contact", IND, describeOf), null, "another field: not even looked up");
  });

  await test("list views: one find per view; why says column and filter, and names the path", () => {
    const d = { columns: [{ fieldNameOrPath: "StageName", hidden: false }], whereCondition: { field: "StageName", operator: "notEqual", values: [] } };
    assert.deepEqual(matchListView(d, "Opportunity", STAGE, describeOf), { how: "uses", why: "as a column and filter", unresolved: 0 });
    const c = { columns: [{ fieldNameOrPath: "Account.Industry", hidden: false }] };
    assert.equal(matchListView(c, "Contact", IND, describeOf).why, "as a column (Account.Industry)");
    const t = { columns: [{ fieldNameOrPath: "What.Name", hidden: false }] };
    assert.deepEqual(matchListView(t, "Task", ANAME, describeOf), { how: "may", why: "column What.Name may be Account.Name (it can point to several objects)", unresolved: 0 });
    assert.equal(matchListView({ columns: [{ fieldNameOrPath: "Account.Industry" }] }, "Nothing__c", IND, describeOf).unresolved, 1);
  });

  await test("list views: every view is read; a Setup list with no object and a forbidden describe are unread; the private-view note is always there", async () => {
    const log = [];
    const progress = [];
    const r = await readListViews(viewApi(log), IND, { describe: describeFn, progress: (t) => progress.push(t) });
    assert.equal(r.state, "checked");
    assert.deepEqual(r.found.map((f) => [f.name, f.objectLabel, f.how, f.why]), [["Banking Contacts", "Contact", "uses", "as a filter (Account.Industry)"]]);
    assert.equal(r.of, 5);
    assert.equal(r.read, 3);
    assert.deepEqual(r.unread, [
      { name: "All (AllAccountSharing: a list in Setup with no object, which Salesforce cannot describe)", reason: "notDescribable" },
      { name: "Secret (list view of Widget__c)", reason: "noPermission" },
    ]);
    assert.ok(r.notes.includes(LIST_VIEWS_PRIVATE_NOTE));
    assert.ok(log.some((c) => c.soql === LIST_VIEW_LIST) && !LIST_VIEW_LIST.includes("LIMIT"));
    const gets = log.filter((c) => c.kind === "get").map((c) => c.path);
    assert.equal(gets.length, 4, "one describe per view with an object; the Setup list is not asked");
    assert.ok(gets.every((p) => /^\/services\/data\/v67\.0\/sobjects\/\w+\/listviews\/00B\w+\/describe$/.test(p)));
    assert.equal(progress[progress.length - 1], "Reading list views: 5 of 5");
    const name = await readListViews(viewApi(), ANAME, { describe: describeFn });
    assert.deepEqual(name.found.map((f) => [f.name, f.how]), [["All Opportunities", "uses"], ["Open Tasks", "may"]], "the hidden column What.Industry is not read; What.Name is 'may'");
    const stage = await readListViews(viewApi(), STAGE, { describe: describeFn });
    assert.deepEqual(stage.found.map((f) => [f.name, f.why]), [["All Opportunities", "as a column"]]);
  });

  await test("list views: a view of an object not in the org's object list is unread with no request; a failing object list asks every view", async () => {
    const log = [];
    const api = viewApi(log);
    api.describeGlobal = async () => ({ sobjects: [{ name: "Opportunity" }, { name: "Contact" }, { name: "Task" }] });
    const r = await readListViews(api, IND, { describe: describeFn });
    assert.equal(r.of, 5);
    assert.ok(r.unread.some((u) => u.reason === "objectNotAvailable" && /^Secret \(list view of Widget__c; this object is not available to your user/.test(u.name)));
    assert.ok(!log.some((c) => c.kind === "get" && /Widget__c/.test(c.path)), "no describe is sent for it");
    assert.equal(log.filter((c) => c.kind === "get").length, 3);
    const log2 = [];
    const failing = viewApi(log2);
    failing.describeGlobal = async () => { throw new Error("down"); };
    const f = await readListViews(failing, IND, { describe: describeFn });
    assert.equal(f.read, 3, "same as with no object list");
    assert.ok(log2.some((c) => c.kind === "get" && /Widget__c/.test(c.path)));
    const prof = fakeApi([[/FROM ListView$/, () => ({ records: [{ Id: "00B000000000011AAA", Name: "All Profiles", DeveloperName: "All_Profiles", SobjectType: "Profile" }] })]],
      [[/listviews/, () => { throw err("INVALID_TYPE", 400, "sObject type 'Profile' is not supported in describeSoqlListViews."); }]]);
    const p = await readListViews(prof, IND, { describe: describeFn });
    assert.deepEqual(p.unread, [{ name: "All Profiles (list view of Profile; Salesforce cannot describe list views of this object)", reason: "notDescribable" }]);
  });

  await test("list views: Stop mid-read leaves the rest unread 'stopped'; the list query failing is not checked", async () => {
    let n = 0;
    const api = viewApi();
    const get = api.get;
    api.get = async (p) => { n++; return get(p); };
    const r = await readListViews(api, IND, { describe: describeFn, stopped: () => n >= 1 });
    assert.equal(r.of, 5);
    assert.ok(r.read < r.of);
    assert.ok(r.unread.filter((u) => u.reason === "stopped").length >= 3);
    assert.ok(r.notes.some((t) => /^You pressed Stop: \d of 5 list views were not read\.$/.test(t)));
    const f = await readListViews(fakeApi([[/./, () => { throw new Error("down"); }]], []), IND, {});
    assert.equal(f.state, "notChecked");
    assert.equal(f.reason, "failed");
  });

  // ---------- the slot, Stop and the words ----------

  await test("readers: reports and list views are registered last; reports for standard fields only, list views for custom ones too", () => {
    assert.deepEqual(READERS.slice(-2).map((r) => r.place), ["reports", "listViews"]);
    assert.ok(READERS.includes(reportsReader) && READERS.includes(listViewsReader));
    for (const r of [reportsReader, listViewsReader]) {
      assert.equal(r.applies(IND), true);
      assert.equal(r.applies(CUSTOM), r === listViewsReader);
      assert.equal(r.applies({ kind: "text", text: "Industry" }), false);
      assert.equal(r.applies({ kind: "object", object: "Account" }), false);
    }
  });

  await test("runReaders: after Stop no further reader runs; each is 'not checked: stopped'; stopped() reaches the reader", async () => {
    let stop = false;
    let seen = null;
    const mk = (place, fn) => ({ place, applies: () => true, read: fn });
    const out = await runReaders(null, IND, { stopped: () => stop }, [
      mk("validationRules", async (api, t, ctx) => { seen = ctx.stopped; stop = true; return { state: "checked", found: [], read: 1, of: 1 }; }),
      mk("reports", async () => { throw new Error("must not run"); }),
      mk("listViews", async () => { throw new Error("must not run"); }),
    ]);
    assert.equal(typeof seen, "function");
    assert.equal(seen(), true);
    assert.equal(out[0].result.state, "checked");
    assert.deepEqual(out.slice(1).map((r) => [r.place, r.result.state, r.result.reason]), [["reports", "notChecked", "stopped"], ["listViews", "notChecked", "stopped"]]);
    const m = coverageModel({ target: IND, flows: flowRes(), dep: { status: "standard" }, readers: out });
    assert.equal(statusText(lineOf(m, "reports")), "Not checked: you pressed Stop before this place was read");
    assert.equal(REASONS.stopped.short, "stopped");
    const none = await runReaders(null, IND, {}, [mk("reports", async (api, t, ctx) => ({ state: "checked", found: [], read: ctx.stopped() ? 0 : 1, of: 1 }))]);
    assert.equal(none[0].result.read, 1, "with no stopped() in ctx, nothing is stopped");
  });

  await test("words: a reader that read everything says 'Checked all N'; 1 of 1; a partial read keeps 'Checked X of Y'; no count keeps 'Checked:'", () => {
    const mk = (result) => statusText(lineOf(coverageModel({ target: IND, flows: flowRes(), dep: { status: "standard" }, readers: [{ place: "reports", result }] }), "reports"));
    assert.equal(mk({ state: "checked", found: [{ name: "R" }, { name: "S" }], read: 10, of: 10, unread: [] }), "Checked all 10: 2 found");
    assert.equal(mk({ state: "checked", found: [], read: 10, of: 10, unread: [] }), "Checked all 10: none found");
    assert.equal(mk({ state: "checked", found: [], read: 1, of: 1, unread: [] }), "Checked 1 of 1: none found");
    assert.equal(mk({ state: "checked", found: [], read: 0, of: 0, unread: [] }), "Checked: none found");
    assert.equal(mk({ state: "checked", found: [{ name: "R", how: "may" }] }), "Checked: 1 found");
    assert.equal(mk({ state: "checked", found: [], read: 3, of: 4, unread: [{ name: "X", reason: "noPermission" }] }), "Checked 3 of 4: 0 found; 1 could not be read (1 no permission)");
  });

  await test("CSV: the kind is left out of the note when the why already starts with it", () => {
    const m = coverageModel({ target: IND, flows: flowRes(), dep: { status: "standard" }, readers: [
      { place: "formulaFields", result: { state: "checked", found: [{ name: "F", kind: "Formula field", how: "mentions", why: "formula field; Industry on this object" }], read: 1, of: 1 } },
      { place: "reports", result: { state: "checked", found: [{ name: "R", kind: "Report", how: "uses", why: "as a column; report in the folder Sales" }], read: 1, of: 1 } },
    ] });
    const rows = coverageCsvRows(m);
    const note = (name) => rows.find((r) => r[1] === "Found" && r[3] === name)[5];
    assert.equal(note("F"), "mentions it (text match); formula field; Industry on this object");
    assert.equal(note("R"), "Report; uses it; as a column; report in the folder Sales");
  });

  await test("demo: the sample's reports and list views give finds, a 'may', forbidden reports, a Setup list and notes, through the same code", async () => {
    const demo = sample().readers;
    const ind = await readReports(null, IND, { demo });
    assert.deepEqual(ind.found.map((f) => f.name), ["Accounts by Industry", "Pipeline by Stage", "Contacts with Account Sector"]);
    assert.equal(ind.unread.filter((u) => u.reason === "noPermission").length, 2);
    assert.equal(ind.of, 8);
    const name = await readReports(null, ANAME, { demo });
    assert.ok(name.found.some((f) => f.how === "may"));
    const views = await readListViews(null, IND, { demo });
    assert.deepEqual(views.found.map((f) => f.name), ["Banking Accounts", "Contacts by Account Industry"]);
    assert.ok(views.unread.some((u) => u.reason === "notDescribable" && /a list in Setup/.test(u.name)));
    assert.ok(views.unread.some((u) => u.reason === "objectNotAvailable" && /^All Shipments \(list view of Shipment; this object is not available/.test(u.name)));
    const viewsName = await readListViews(null, ANAME, { demo });
    assert.ok(viewsName.found.some((f) => f.how === "may" && f.name === "Open Tasks"));
    const m = coverageModel({ target: IND, flows: flowRes(), dep: { status: "standard" }, readers: [{ place: "reports", result: ind }, { place: "listViews", result: views }] });
    assert.equal(statusText(lineOf(m, "reports")), "Checked 6 of 8: 3 found; 2 could not be read (2 no permission)");
    assert.equal(statusText(lineOf(m, "listViews")), "Checked 7 of 10: 2 found; 3 could not be read (1 no permission, 1 not described by Salesforce, 1 object not available to your user)");
    const ticket = coverageLines(m).join("\n");
    assert.match(ticket, /Could not be read: Executive Pipeline \(report in the folder Executive Reports\): no permission/);
    assert.match(ticket, /Note: Other users' private list views/);
    assert.equal(normalizeReaderResult(ind).state, "checked");
  });

  await test("read-only: the two readers only query and GET (no method, no fetch of their own)", () => {
    for (const f of ["flow-usage-reports-read.js", "flow-usage-listviews-read.js"]) {
      const src = text("tools", "flow-usage", f);
      assert.doesNotMatch(src, /\bfetch\s*\(|method\s*:|innerHTML|\.post\(|\.patch\(|\.delete\(/i, f);
    }
  });
}

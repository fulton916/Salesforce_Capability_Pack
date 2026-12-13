// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "how many records have a value" on "Field list for Excel" (issue 144). Called from run_tests.mjs with its shared `test` function.
// Every name, field and value here is made up.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import {
  countInfo, percentWords, percentNumber, countCell, hasNoValues, noValuesNote, countSummary, classifyCountError, filterRows, facetCounts, fieldTable, fieldsCsv, fieldsTsv,
  buildRows, definitionsFrom, COLUMNS, COUNT_COLUMNS, COUNT_WHO_NOTE, COUNT_COST_NOTE, COUNT_RULE_NOTE, CHECKBOX_WHY,
} from "../tools/field-list/field-list-logic.js";
import { readFields, readCounts, countSoql, COUNT_BATCH, GIVE_UP_AFTER } from "../tools/field-list/field-list-read.js";
import { demoFetch, DEMO_DELAY } from "../tools/field-list/field-list-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");

const reply = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });

/** A fake SfApi on top of the demo org that logs every request (decoded), refuses anything but a plain GET, and lets a test answer first. */
function demoApi(over = {}) {
  const log = [];
  const fetchImpl = async (url, init) => {
    assert.ok(!init || (!init.method && !init.body), "only GET");
    const u = decodeURIComponent(String(url));
    log.push(u);
    if (over.fetch) { const r = await over.fetch(u); if (r) return r; }
    return demoFetch(url);
  };
  const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", fetchImpl });
  api.log = log;
  return api;
}
const countQueries = (api) => api.log.filter((u) => /\/query\/\?q=SELECT COUNT/.test(u)).map((u) => u.replace(/^.*\/query\/\?q=/, ""));

async function load(api, names) {
  const objs = names.map((n) => ({ api: n, label: n }));
  const r = await readFields(api, objs);
  const summaries = new Map(r.objects.map((o) => [o.api, o]));
  return { rows: r.rows, objs: objs.map((o) => ({ ...o, queryable: summaries.get(o.api)?.queryable })), result: r };
}
const cellsOf = (rows, obj, counts) => new Map(rows.filter((r) => r.object === obj).map((r) => [r.api, countCell(r, counts)]));
const F = (name, o = {}) => ({ name, label: name, type: "string", length: 80, custom: /__c$/.test(name), nillable: true, createable: true, aggregatable: true, ...o });
const COUNT_TITLES = ["Records with a value, or checked", "Of records (the ones you can see)", "Percent with a value, or checked", "What was counted", "Count note"];
const [T_N, T_OF, T_PCT, T_WHAT, T_NOTE] = COUNT_TITLES;

export async function run(test) {
  DEMO_DELAY.ms = 0; // the demo is slow on purpose so Stop can be tried; the tests are not

  // ---------- which fields can be counted ----------

  await test("field counts: a field can be counted exactly when Salesforce's description says so; a checkbox is told apart", () => {
    const can = (o) => countInfo(F("X", o));
    assert.equal(can({ type: "string" }).can, true);
    assert.equal(can({ type: "picklist" }).can, true);
    assert.equal(can({ type: "reference" }).can, true);
    assert.equal(can({ type: "double", calculated: true }).can, true, "a formula field is counted");
    assert.equal(can({ type: "textarea", length: 255, aggregatable: true }).can, true, "a text area Salesforce lets be counted");
    assert.equal(can({ type: "string", aggregatable: undefined }).can, true, "a describe without the flag is tried, a refusal is then told per field");
    const no = (o) => { const c = can({ aggregatable: false, ...o }); assert.equal(c.can, false); assert.equal(c.kind, "type"); return c.why; };
    assert.match(no({ type: "textarea", length: 32768, extraTypeInfo: "plaintextarea" }), /^Long text fields cannot be counted by Salesforce$/);
    assert.match(no({ type: "textarea", length: 131072, extraTypeInfo: "richtextarea" }), /^Rich text fields cannot be counted by Salesforce$/);
    assert.match(no({ type: "multipicklist" }), /Salesforce does not allow counting or filtering on this multi-select picklist/);
    assert.match(no({ type: "address" }), /whole address or geolocation/);
    assert.match(no({ type: "location" }), /whole address or geolocation/);
    assert.match(no({ type: "base64" }), /File data fields cannot be counted/);
    assert.match(no({ type: "encryptedstring" }), /Encrypted fields cannot be counted/);
    assert.match(no({ type: "anyType" }), /^Salesforce does not allow counting this field$/);
    assert.match(no({ type: "date" }), /^Salesforce does not allow counting this field$/, "any other field the description flags is refused with a plain sentence");
    // a checkbox is counted by the records where it is checked, one question each, whatever aggregatable says
    for (const agg of [false, true, undefined]) {
      const box = can({ type: "boolean", aggregatable: agg, filterable: true });
      assert.deepEqual([box.can, box.kind], [true, "checkbox"], `aggregatable ${agg}`);
    }
    assert.equal(can({ type: "boolean", aggregatable: false }).kind, "checkbox", "a describe without the filterable flag is tried");
    const locked = can({ type: "boolean", aggregatable: false, filterable: false });
    assert.deepEqual([locked.can, locked.kind, locked.why], [false, "type", CHECKBOX_WHY], "a checkbox Salesforce will not filter on cannot be counted, and says so");
    // a field that cannot be aggregated but can be filtered on is counted by "not empty", one question each
    for (const type of ["multipicklist", "time", "date", "string", "textarea", "url"]) {
      const c = can({ type, aggregatable: false, filterable: true });
      assert.deepEqual([c.can, c.kind], [true, "nonnull"], type);
    }
    // types Salesforce refuses even in a filter (a whole address was refused live although the description says it can be filtered)
    for (const type of ["address", "location", "base64", "encryptedstring", "anyType", "complexvalue", "json"]) {
      const c = can({ type, aggregatable: false, filterable: true });
      assert.deepEqual([c.can, c.kind], [false, "type"], type);
    }
    assert.equal(can({ type: "textarea", length: 32768, extraTypeInfo: "plaintextarea", aggregatable: false, filterable: false }).can, false, "long text that cannot be filtered stays uncountable");
    assert.equal(can({ type: "multipicklist", aggregatable: false, filterable: false }).can, false);
    assert.equal(can({ type: "string", aggregatable: true, filterable: false }).kind, "ok", "aggregatable wins for an ordinary field");
  });

  await test("field counts: every row carries its own count rule, and a field only the definition list has is not guessed at", () => {
    const rows = buildRows({ api: "Thing__c", label: "Thing" }, { fields: [F("A__c"), F("Notes__c", { type: "textarea", length: 32768, extraTypeInfo: "plaintextarea", aggregatable: false }), F("Done__c", { type: "boolean", aggregatable: false })] },
      { state: "ok", byName: definitionsFrom([{ QualifiedApiName: "Extra__c", Label: "Extra", DataType: "Text(10)" }]) });
    const by = (a) => rows.find((r) => r.api === a);
    assert.equal(by("A__c").count.can, true);
    assert.equal(by("Notes__c").count.can, false);
    assert.equal(by("Done__c").count.kind, "checkbox");
    assert.equal(by("Done__c").count.can, true);
    assert.equal(by("Extra__c").definitionOnly, true);
    assert.equal(by("Extra__c").count.can, false);
    assert.match(by("Extra__c").count.why, /not in the object's description/);
    assert.match(by("Extra__c").count.why, /cannot put it in a count question/);
  });

  // ---------- percentages ----------

  await test("field counts: the percentage is rounded so it never says 0% for a count above 0 or 100% for fewer than all", () => {
    assert.equal(percentWords(1204, 5000), "24%");
    assert.equal(percentWords(0, 5000), "0%");
    assert.equal(percentWords(5000, 5000), "100%");
    assert.equal(percentWords(49, 5000), "less than 1%");
    assert.equal(percentWords(1, 1000000), "less than 1%");
    assert.equal(percentWords(50, 5000), "1%");
    assert.equal(percentWords(4985, 5000), "more than 99%");
    assert.equal(percentWords(4999, 5000), "more than 99%");
    assert.equal(percentWords(4950, 5000), "99%");
    assert.equal(percentWords(2500, 5000), "50%");
    assert.equal(percentWords(3, 0), "", "no total, no percent");
    assert.equal(percentWords(3, null), "");
    assert.equal(percentNumber(1204, 5000), "24.08");
    assert.equal(percentNumber(0, 5000), "0");
    assert.equal(percentNumber(5000, 5000), "100");
    assert.equal(percentNumber(4999, 5000), "99.98");
    // the top end: never "100" unless every record has a value
    assert.equal(percentNumber(89999, 90000), "99.998889", "89,999 of 90,000 is not 100");
    assert.equal(percentNumber(9999, 10000), "99.99", "right at the edge of two decimals");
    assert.equal(percentNumber(99999, 100000), "99.999");
    assert.equal(percentNumber(9998, 10000), "99.98");
    assert.equal(percentNumber(999999999, 1000000000), "99.999999", "capped just under 100");
    assert.equal(percentNumber(90000, 90000), "100");
    assert.equal(percentNumber(1, 1), "100");
    for (const total of [200, 9999, 10000, 20001, 90000, 123456, 5000000]) assert.notEqual(percentNumber(total - 1, total), "100", `${total - 1} of ${total}`);
    // the bottom end, next to it
    assert.equal(percentNumber(1, 90000), "0.001111");
    assert.equal(percentNumber(1, 10000), "0.01");
    assert.equal(percentNumber(1, 20000), "0.005");
    assert.equal(percentNumber(1, 50000000), "0.000002");
    assert.notEqual(percentNumber(1, 100000000), "0", "a count above 0 is never 0 in the number column");
    assert.ok(Number(percentNumber(1, 100000000)) > 0);
    assert.equal(percentNumber(5, null), "");
    for (let n = 1; n < 200; n++) assert.notEqual(percentWords(n, 20000), "0%", `${n} of 20000`);
    for (let n = 1; n < 1000; n++) assert.notEqual(percentWords(n, 1000), "100%", `${n} of 1000`);
  });

  // ---------- the words of every state ----------

  await test("field counts: every state has its own words and none shows 0 unless Salesforce counted 0", () => {
    const row = (api) => ({ object: "Thing__c", api });
    const cells = new Map([
      ["a", { state: "counted", n: 1204 }], ["zero", { state: "counted", n: 0 }], ["big", { state: "counted", n: 49 }],
      ["chk", { state: "counted", n: 12, how: "checked" }], ["chk0", { state: "counted", n: 0, how: "checked" }], ["chkall", { state: "counted", n: 4999, how: "checked" }], ["chklow", { state: "counted", n: 49, how: "checked" }],
      ["locked", { state: "type", why: CHECKBOX_WHY }], ["skipped", { state: "notasked", problem: "Not counted: Salesforce kept taking too long on this object, so the rest was not asked.", raw: "QUERY_TIMEOUT" }], ["long", { state: "type", why: "Long text fields cannot be counted by Salesforce" }],
      ["bad", { state: "failed", problem: "Salesforce refused to count this field.", raw: "boom" }], ["stop", { state: "stopped" }], ["none", { state: "norecords" }],
    ]);
    const counts = new Map([["Thing__c", { total: { state: "ok", n: 5000 }, cells, stopped: false }]]);
    const c = (api) => countCell(row(api), counts);
    assert.equal(c("a").text, "1,204 of 5,000 (24%)");
    assert.deepEqual([c("a").n, c("a").of, c("a").pct, c("a").note], ["1204", "5000", "24.08", ""]);
    assert.equal(c("big").text, "49 of 5,000 (less than 1%)");
    assert.equal(c("zero").text, "0 of 5,000 (0%)", "a counted 0 is shown as 0");
    assert.equal(c("zero").n, "0");
    assert.equal(c("chk").text, "Checked on 12 of 5,000 (less than 1%)");
    assert.equal(c("chk").what, "Checked");
    assert.deepEqual([c("chk").n, c("chk").of, c("chk").pct], ["12", "5000", "0.24"]);
    assert.equal(c("a").what, "Has a value");
    assert.equal(c("chk0").text, "Never checked (0 of 5,000)", "a checkbox checked on 0 records is a real result");
    assert.deepEqual([c("chk0").n, c("chk0").what], ["0", "Checked"]);
    assert.equal(c("chklow").text, "Checked on 49 of 5,000 (less than 1%)");
    assert.equal(c("chkall").text, "Checked on 4,999 of 5,000 (more than 99%)");
    assert.equal(c("locked").text, `Not counted: ${CHECKBOX_WHY}`);
    assert.equal(c("skipped").text, "Not counted: Salesforce kept taking too long on this object, so the rest was not asked.");
    assert.ok(!/took too long to count this field/.test(c("skipped").text + c("skipped").note));
    assert.equal(c("skipped").state, "notasked");
    assert.equal(c("skipped").raw, "QUERY_TIMEOUT");
    assert.match(c("long").text, /^Not counted: Long text fields cannot be counted by Salesforce$/);
    assert.equal(c("bad").text, "Could not be counted: Salesforce refused to count this field.");
    assert.equal(c("bad").raw, "boom");
    assert.equal(c("stop").text, "Not counted (stopped)");
    assert.equal(c("none").text, "No records");
    // an object nobody counted says nothing on the page
    const notYet = countCell(row("a"), new Map());
    assert.equal(notYet.state, "notyet");
    assert.equal(notYet.text, "");
    assert.equal(notYet.note, "Not counted yet");
    assert.equal(countCell(row("a"), undefined).state, "notyet");
    // nothing but a real count carries a number
    for (const k of ["locked", "skipped", "long", "bad", "stop", "none"]) {
      const x = c(k);
      assert.equal(x.n, "", k);
      assert.equal(x.pct, "", k);
      assert.equal(x.what, "", k);
      assert.ok(!/(^|[^0-9])0%/.test(x.text) && !/\b0 of\b/.test(x.text), `${k}: ${x.text}`);
    }
    assert.equal(c("none").of, "0");
    assert.equal(c("missing").state, "missing", "a field with no entry is not told as 0");
    assert.match(c("missing").text, /^Not counted$/);
  });

  await test("field counts: when the number of records could not be read, the count stays and the page says there is no percent", () => {
    const counts = new Map([["T", { total: { state: "failed", problem: "Salesforce took too long to count the records of this object (the object has many records). Try again later, for example when fewer people are using the org.", raw: "QUERY_TIMEOUT" }, cells: new Map([["a", { state: "counted", n: 12 }]]), stopped: false }]]);
    const c = countCell({ object: "T", api: "A" }, counts);
    assert.match(c.text, /^12 \(the number of records could not be read, so there is no percent\)$/);
    assert.deepEqual([c.n, c.of, c.pct], ["12", "", ""]);
    assert.match(c.note, /no percent/);
    const sm = countSummary({ api: "T", label: "Thing" }, [{ object: "T", api: "A" }], counts);
    assert.match(sm.line, /^Thing: the number of records could not be read\. 1 field counted\.$/);
    assert.equal(sm.problems.length, 1);
    assert.match(sm.problems[0].text, /took too long.*The counts have no percent/);
    assert.equal(sm.problems[0].raw, "QUERY_TIMEOUT");
  });

  // ---------- what Salesforce said, in words ----------

  await test("field counts: a refusal, a timeout, no access and a lost connection each get plain words; the raw text is kept for Technical details", () => {
    const err = (status, errorCode, message) => Object.assign(new Error(message), { status, errorCode });
    const t = classifyCountError(err(500, "QUERY_TIMEOUT", "Your query request was running for too long."), "object");
    assert.equal(t.kind, "timeout");
    assert.equal(t.wide, true);
    assert.match(t.message, /took too long/);
    assert.equal(t.raw, "Your query request was running for too long.");
    assert.equal(classifyCountError(err(0, "", "The request timed out")).kind, "timeout");
    assert.equal(classifyCountError(err(403, "INSUFFICIENT_ACCESS", "no")).kind, "denied");
    assert.equal(classifyCountError(err(404, "NOT_FOUND", "no")).kind, "gone");
    const f = classifyCountError(err(400, "MALFORMED_QUERY", "\nSELECT COUNT(X) c0 FROM Y\nfield X does not support aggregate operator COUNT"));
    assert.equal(f.kind, "field");
    assert.equal(f.wide, false);
    assert.equal(f.message, "Salesforce refused to count this field.");
    assert.equal(classifyCountError(err(400, "INVALID_FIELD", "Invalid field: 'X'")).kind, "field");
    const r = classifyCountError(err(400, "MALFORMED_QUERY", "Implementation restriction. When querying the Idea Comment object, you must filter using ..."));
    assert.equal(r.kind, "refused");
    assert.equal(r.wide, true);
    assert.match(r.message, /refused to count/);
    assert.equal(classifyCountError(err(400, "BIG_OBJECT_UNSUPPORTED_OPERATION", "Aggregate functions not supported")).kind, "refused");
    assert.equal(classifyCountError(new TypeError("Failed to fetch")).kind, "network");
    const s = classifyCountError(err(401, "INVALID_SESSION_ID", "Session expired"));
    assert.equal(s.kind, "session");
    assert.match(s.message, /session has expired/);
    assert.equal(classifyCountError(err(500, "UNKNOWN_EXCEPTION", "An unexpected error occurred")).kind, "other");
    assert.ok(!/QUERY_TIMEOUT|MALFORMED_QUERY|INVALID_FIELD/.test([t, f, r].map((x) => x.message).join(" ")), "the plain message never holds Salesforce's error code");
  });

  // ---------- the reader ----------

  await test("field counts: the reader asks the number of records first, then fields in batches, GET only, and never asks for a field that cannot be counted", async () => {
    const api = demoApi();
    const { rows, objs } = await load(api, ["Account"]);
    api.log.length = 0;
    const res = await readCounts(api, objs[0], rows);
    const q = countQueries(api);
    assert.equal(q[0], "SELECT COUNT() FROM Account");
    const batchQ = q.slice(1).filter((s) => !/ WHERE /.test(s));
    const oneQ = q.slice(1).filter((s) => / WHERE /.test(s));
    assert.ok(batchQ.every((s) => /^SELECT (COUNT\([A-Za-z0-9_]+\) c\d+(, )?)+ FROM Account$/.test(s)), batchQ.join("\n"));
    assert.ok(oneQ.every((s) => /^SELECT COUNT\(\) FROM Account WHERE [A-Za-z0-9_]+ (= true|!= null)$/.test(s)), oneQ.join("\n"));
    assert.ok(q.slice(1, 1 + batchQ.length).every((s) => !/ WHERE /.test(s)), "the batches go first, the one-by-one questions after");
    const asked = batchQ.flatMap((s) => [...s.matchAll(/COUNT\(([A-Za-z0-9_]+)\)/g)].map((m) => m[1]));
    for (const never of ["Fax_Notes__c", "IsPartner", "Interests__c", "BillingAddress", "Site_Location__c", "UserRecordAccessId", "Is_Hidden_Flag__c"]) assert.ok(!asked.includes(never), `${never} was asked in a batch`);
    const countable = rows.filter((r) => r.count.can && r.count.kind === "ok").length;
    assert.equal(asked.length, countable, `${asked.length} of ${countable} batch fields asked`);
    assert.equal(new Set(asked).size, asked.length, "each field once");
    assert.ok(batchQ.every((s) => (s.match(/COUNT\(/g) || []).length <= COUNT_BATCH));
    assert.equal(batchQ.length, Math.ceil(countable / COUNT_BATCH));
    // one question per checkbox (= true) and per filterable-only field (!= null); a checkbox Salesforce will not filter on is not asked
    const boxes = rows.filter((r) => r.count.kind === "checkbox").map((r) => r.api).sort();
    assert.deepEqual(boxes, ["Do_Not_Call__c", "IsPartner", "Is_VIP__c", "Legacy_Flag__c"]);
    assert.deepEqual(oneQ.filter((s) => /= true$/.test(s)).map((s) => /WHERE (\w+)/.exec(s)[1]).sort(), boxes);
    assert.deepEqual(oneQ.filter((s) => /!= null$/.test(s)).map((s) => /WHERE (\w+)/.exec(s)[1]), ["Interests__c"]);
    assert.equal(q.length, 1 + batchQ.length + oneQ.length);
    assert.deepEqual(res.total, { state: "ok", n: 5000 });
    assert.equal(res.cells.size, rows.length, "every field of the object has an entry");
    const c = cellsOf(rows, "Account", new Map([["Account", res]]));
    assert.equal(c.get("Name").text, "5,000 of 5,000 (100%)");
    assert.equal(c.get("AnnualRevenue").text, "1,204 of 5,000 (24%)");
    assert.equal(c.get("Phone").text, "4,985 of 5,000 (more than 99%)");
    assert.equal(c.get("Website").text, "49 of 5,000 (less than 1%)");
    assert.equal(c.get("Legacy_Code__c").text, "0 of 5,000 (0%)");
    assert.equal(c.get("Fax_Notes__c").text, "Not counted: Long text fields cannot be counted by Salesforce");
    assert.equal(c.get("Interests__c").text, "87 of 5,000 (2%)", "a multi-select picklist is counted by 'not empty'");
    assert.equal(c.get("Interests__c").what, "Has a value");
    assert.equal(c.get("IsPartner").text, "Checked on 310 of 5,000 (6%)");
    assert.equal(c.get("Is_VIP__c").text, "Checked on 4 of 5,000 (less than 1%)");
    assert.equal(c.get("Do_Not_Call__c").text, "Never checked (0 of 5,000)");
    assert.equal(c.get("Is_VIP__c").what, "Checked");
    assert.equal(c.get("Is_Hidden_Flag__c").text, `Not counted: ${CHECKBOX_WHY}`);
    assert.match(c.get("BillingAddress").text, /whole address/);
    assert.match(c.get("BillingStreet").text, / of 5,000 /, "a part of an address is counted on its own");
    assert.match(c.get("UserRecordAccessId").text, /^Not counted: This field is not in the object's description \(it is only in Salesforce's field definition list\)/);
    assert.ok([...c.values()].every((x) => x.state !== "stopped" && x.state !== "failed" && x.state !== "missing" && x.state !== "notasked"));
    // the filter: checked on 0 records (and never counted at all) is "no values or never checked"; a field checked on a few is not
    const counts = new Map([["Account", res]]);
    const none = filterRows(rows, { noValues: true, counts }).map((r) => r.api).sort();
    assert.deepEqual(none, ["Do_Not_Call__c", "Legacy_Code__c", "Legacy_Flag__c", "Review_Note__c", "Site_Location__Latitude__s"]);
    assert.equal(facetCounts(rows, { counts }).noValues, none.length, "the number on the filter equals the rows it shows");
    assert.ok(!none.includes("Is_VIP__c"));
  });

  await test("field counts: an object with 522 fields is counted in several questions, every field answered or told", async () => {
    const api = demoApi();
    const { rows, objs } = await load(api, ["Big_Demo__c"]);
    assert.equal(rows.length, 522);
    api.log.length = 0;
    const res = await readCounts(api, objs[0], rows);
    assert.equal(rows.filter((r) => r.count.can).length, 522, "text and picklist fields");
    const q = countQueries(api);
    assert.equal(q.length, 1 + Math.ceil(522 / COUNT_BATCH), `${q.length} queries`);
    assert.equal(res.cells.size, 522);
    assert.ok([...res.cells.values()].every((c) => c.state === "counted"));
    const longest = Math.max(...q.map((s) => encodeURIComponent(s).length));
    assert.ok(longest < 3000, `the longest query address is ${longest} characters`);
  });

  await test("field counts: a refused field does not hide the others; it gets its own reason, and the batch is split, not dropped", async () => {
    const api = demoApi();
    const { rows, objs } = await load(api, ["Case"]);
    api.log.length = 0;
    const res = await readCounts(api, objs[0], rows, { batchSize: 8 });
    const c = cellsOf(rows, "Case", new Map([["Case", res]]));
    assert.equal(c.get("Escalation_Contact__c").state, "failed");
    assert.equal(c.get("Escalation_Contact__c").text, "Could not be counted: Salesforce refused to count this field.");
    assert.match(c.get("Escalation_Contact__c").raw, /does not support aggregate operator COUNT/);
    assert.equal(c.get("Subject").text, "39,000 of 40,000 (98%)");
    assert.equal(c.get("Product_Area__c").text, "15 of 40,000 (less than 1%)");
    assert.equal(c.get("Resolution_Hours__c").text, "0 of 40,000 (0%)");
    assert.equal(c.get("IsClosed").text, "Checked on 31,000 of 40,000 (78%)");
    // a checkbox Salesforce refuses in a filter gets its own reason and does not stop the others
    assert.equal(c.get("Reviewed__c").state, "failed");
    assert.equal(c.get("Reviewed__c").text, "Could not be counted: Salesforce refused to count this field.");
    assert.match(c.get("Reviewed__c").raw, /No such column/);
    const counted = [...c.values()].filter((x) => x.state === "counted").length;
    const countable = rows.filter((r) => r.count.can).length;
    assert.equal(counted, countable - 2, `${counted} of ${countable} countable fields counted, two refused`);
    assert.equal(res.gaveUp, null, "one refused field is not 'the object keeps failing'");
    const q = countQueries(api);
    const refused = q.filter((s) => s.includes("COUNT(Escalation_Contact__c)"));
    assert.ok(refused.length >= 2 && refused.length <= 5, `the refused field was in ${refused.length} queries`);
    assert.ok(refused.some((s) => (s.match(/COUNT\(/g) || []).length === 1), "it was finally asked alone");
    assert.ok(q.length <= 1 + Math.ceil(countable / 8) + 2 * 3 + 2, `${q.length} queries`);
  });

  await test("field counts: a count that times out is told, never shown as 0, and the reader stops asking after a few in a row", async () => {
    const api = demoApi();
    const { rows, objs } = await load(api, ["Event_Log__c"]);
    api.log.length = 0;
    const res = await readCounts(api, objs[0], rows, { batchSize: 2 });
    assert.equal(res.total.state, "failed");
    assert.match(res.total.problem, /took too long/);
    assert.match(res.total.raw, /running for too long/);
    const counts = new Map([["Event_Log__c", res]]);
    const c = cellsOf(rows, "Event_Log__c", counts);
    const failed = [...c.values()].filter((x) => x.state === "failed");
    const notAsked = [...c.values()].filter((x) => x.state === "notasked");
    assert.ok(failed.length >= 1 && notAsked.length >= 1, `${failed.length} asked, ${notAsked.length} never asked`);
    for (const x of failed) assert.match(x.text, /^Could not be counted: Salesforce took too long/);
    // the fields that were never asked do not claim Salesforce took too long to count them
    for (const x of notAsked) {
      assert.equal(x.text, "Not counted: Salesforce kept taking too long on this object, so the rest was not asked.");
      assert.ok(!/took too long to count/.test(x.text + x.note));
      assert.equal(x.n, "");
    }
    assert.equal(failed.length + notAsked.length, rows.filter((x) => x.count.can).length, "every countable field is one or the other");
    assert.equal(c.get("Is_Test__c").state, "notasked", "the checkbox, which comes after the batches, was never asked");
    assert.match(c.get("Is_Test__c").note, /so the rest was not asked/, "and the file note says so");
    assert.match(countSummary(objs[0], rows, counts).line, /not asked, because the counting of this object kept failing/);
    assert.equal(filterRows(rows, { noValues: true, counts }).length, 0, "none of them is a 'no values' field");
    assert.match(c.get("Message__c").text, /^Not counted: Long text/);
    assert.ok(res.gaveUp, "it says the rest was not tried");
    assert.equal(res.gaveUp.kind, "timeout");
    assert.ok(countQueries(api).length <= GIVE_UP_AFTER + 1, `${countQueries(api).length} queries for ${rows.length} fields, not one per field`);
    assert.ok(!countQueries(api).some((u) => / WHERE /.test(u)), "no one-by-one question was asked after it gave up");
    assert.ok(![...c.values()].some((x) => /(^|[^0-9])0( |%|$)/.test(x.text)), "no cell says 0");
    const sm = countSummary(objs[0], rows, counts);
    assert.match(sm.line, /the number of records could not be read/);
    assert.match(sm.line, /could not be counted/);
  });

  await test("field counts: when only the total could not be read the fields are still counted, with no percent", async () => {
    const api = demoApi({ fetch: async (u) => (/\/query\/\?q=SELECT COUNT\(\) FROM \w+$/.test(u) ? reply(500, [{ message: "Your query request was running for too long.", errorCode: "QUERY_TIMEOUT" }]) : null) });
    const { rows, objs } = await load(api, ["Account"]);
    const res = await readCounts(api, objs[0], rows);
    assert.equal(res.total.state, "failed");
    assert.equal(res.gaveUp, null);
    const c = cellsOf(rows, "Account", new Map([["Account", res]]));
    assert.match(c.get("AnnualRevenue").text, /^1,204 \(the number of records could not be read, so there is no percent\)$/);
    assert.equal(c.get("AnnualRevenue").pct, "");
    assert.equal(c.get("AnnualRevenue").of, "");
  });

  await test("field counts: an object with no records says so and asks no more questions", async () => {
    const api = demoApi();
    const { rows, objs } = await load(api, ["Invoice__c"]);
    api.log.length = 0;
    const res = await readCounts(api, objs[0], rows);
    assert.deepEqual(res.total, { state: "ok", n: 0 });
    assert.equal(countQueries(api).length, 1);
    const counts = new Map([["Invoice__c", res]]);
    const c = cellsOf(rows, "Invoice__c", counts);
    assert.ok([...c.values()].every((x) => x.state === "norecords" && x.text === "No records"));
    assert.match(countSummary(objs[0], rows, counts).line, /^Invoice__c: no records you can see\./);
    assert.equal(filterRows(rows, { noValues: true, counts }).length, 0, "none of them matches 'no values'");
  });

  await test("field counts: Stop ends the counting between questions; fields not counted say so and none is 0", async () => {
    const api = demoApi();
    const { rows, objs } = await load(api, ["Big_Demo__c"]);
    const control = { cancel: false };
    api.log.length = 0;
    const res = await readCounts(api, objs[0], rows, { control, onProgress: (p) => { if (p.stage === "fields" && p.done >= 50) control.cancel = true; } });
    assert.equal(res.stopped, true);
    const counts = new Map([["Big_Demo__c", res]]);
    const c = cellsOf(rows, "Big_Demo__c", counts);
    const stopped = [...c.values()].filter((x) => x.state === "stopped");
    const counted = [...c.values()].filter((x) => x.state === "counted");
    assert.equal(counted.length + stopped.length, 522, `${counted.length} counted and ${stopped.length} stopped of 522`);
    assert.ok(stopped.length > 0 && counted.length > 0);
    assert.ok(stopped.every((x) => x.text === "Not counted (stopped)" && x.n === ""));
    assert.equal(countQueries(api).length, 2, "the total and one batch, then it stopped");
    assert.match(countSummary(objs[0], rows, counts).line, /not counted \(stopped\)/);
    // pressing Stop before the first question asks nothing
    const api2 = demoApi();
    const l2 = await load(api2, ["Account"]);
    api2.log.length = 0;
    const r2 = await readCounts(api2, l2.objs[0], l2.rows, { control: { cancel: true } });
    assert.equal(countQueries(api2).length, 0);
    assert.equal(r2.stopped, true);
    assert.equal(cellsOf(l2.rows, "Account", new Map([["Account", r2]])).get("Name").state, "stopped");
  });

  await test("field counts: an expired session stops the counting and is thrown, whichever question it comes on", async () => {
    const gone = () => reply(401, [{ message: "Session expired or invalid", errorCode: "INVALID_SESSION_ID" }]);
    const { rows, objs } = await load(demoApi(), ["Account"]);
    for (const [name, match] of [["the total", (u) => /SELECT COUNT\(\) FROM/.test(u)], ["a batch", (u) => /SELECT COUNT\(\w+\) c0/.test(u)]]) {
      const api = demoApi({ fetch: async (u) => (match(u) ? gone() : null) });
      await assert.rejects(() => readCounts(api, objs[0], rows), (e) => e.status === 401, name);
    }
    // a 401 in the middle of the batches is thrown too
    let n = 0;
    const big = await load(demoApi(), ["Big_Demo__c"]);
    const api = demoApi({ fetch: async (u) => (/SELECT COUNT\(\w+\) c0/.test(u) && ++n === 2 ? gone() : null) });
    await assert.rejects(() => readCounts(api, big.objs[0], big.rows), (e) => e.status === 401);
  });

  await test("field counts: the one-by-one questions obey Stop, 401 and the give-up rule like the batches, and report progress in fields", async () => {
    const one = (u) => / WHERE \w+ (= true|!= null)$/.test(u);
    const { rows, objs } = await load(demoApi(), ["Account"]);
    const boxCount = rows.filter((r) => r.count.kind === "checkbox" || r.count.kind === "nonnull").length;
    const batchCount = rows.filter((r) => r.count.kind === "ok").length;
    // Stop after the second one-by-one question: the rest say "stopped", the first two are counted
    {
      const api = demoApi();
      const control = { cancel: false };
      const progress = [];
      const res = await readCounts(api, objs[0], rows, { control, onProgress: (p) => { progress.push(p); if (p.stage === "fields" && p.done === batchCount + 2) control.cancel = true; } });
      assert.equal(res.stopped, true);
      const c = cellsOf(rows, "Account", new Map([["Account", res]]));
      const states = rows.filter((r) => r.count.kind === "checkbox" || r.count.kind === "nonnull").map((r) => c.get(r.api).state);
      assert.equal(states.filter((x) => x === "counted").length, 2);
      assert.equal(states.filter((x) => x === "stopped").length, boxCount - 2);
      assert.equal(api.log.filter(one).length, 2, "no question after Stop");
      assert.ok(progress.every((p) => p.total === batchCount + boxCount), "progress counts every field that will be asked, checkboxes included");
      assert.equal(progress.at(-1).done, batchCount + 2);
    }
    // a 401 on a one-by-one question is thrown
    {
      const api = demoApi({ fetch: async (u) => (one(u) ? reply(401, [{ message: "Session expired or invalid", errorCode: "INVALID_SESSION_ID" }]) : null) });
      await assert.rejects(() => readCounts(api, objs[0], rows), (e) => e.status === 401);
    }
    // the batches work, then every one-by-one question times out: it gives up after a few; the asked ones say why, the never asked ones have their own words
    {
      const api = demoApi({ fetch: async (u) => (one(u) ? reply(500, [{ message: "Your query request was running for too long.", errorCode: "QUERY_TIMEOUT" }]) : null) });
      const res = await readCounts(api, objs[0], rows);
      assert.equal(res.gaveUp.kind, "timeout");
      assert.equal(api.log.filter(one).length, GIVE_UP_AFTER, "only a few questions, not one per checkbox");
      const c = cellsOf(rows, "Account", new Map([["Account", res]]));
      const singles = rows.filter((r) => r.count.kind === "checkbox" || r.count.kind === "nonnull").map((r) => c.get(r.api));
      assert.equal(singles.filter((x) => x.state === "failed").length, GIVE_UP_AFTER);
      assert.equal(singles.filter((x) => x.state === "notasked").length, boxCount - GIVE_UP_AFTER);
      for (const x of singles) assert.equal(x.n, "", "none of them is a number");
      assert.ok(singles.filter((x) => x.state === "notasked").every((x) => x.note === "Not counted: Salesforce kept taking too long on this object, so the rest was not asked."));
      assert.ok(c.get("Name").state === "counted", "the batches before it are kept");
      assert.equal(filterRows(rows, { noValues: true, counts: new Map([["Account", res]]) }).some((r) => ["Do_Not_Call__c", "IsPartner"].includes(r.api)), false, "a field never counted is not 'never checked'");
    }
    // a single refused field (not about the object) does not stop the rest, and does not count towards giving up
    {
      const api = demoApi({ fetch: async (u) => (/WHERE (IsPartner|Is_VIP__c|Do_Not_Call__c) = true$/.test(u) ? reply(400, [{ message: "No such column 'X' on entity 'Account'.", errorCode: "INVALID_FIELD" }]) : null) });
      const res = await readCounts(api, objs[0], rows);
      assert.equal(res.gaveUp, null);
      const c = cellsOf(rows, "Account", new Map([["Account", res]]));
      assert.equal(c.get("Legacy_Flag__c").state, "counted");
      assert.equal(c.get("Interests__c").state, "counted");
      assert.equal(c.get("IsPartner").state, "failed");
    }
  });

  await test("field counts: a name that is not a plain API name, or an object that cannot be queried, is never put in a question", async () => {
    const api = demoApi();
    const { rows } = await load(api, ["Account"]);
    api.log.length = 0;
    const odd = await readCounts(api, { api: "Account' OR '1'='1", label: "x" }, rows.map((r) => ({ ...r, object: "Account' OR '1'='1" })));
    assert.equal(odd.total.state, "failed");
    assert.equal(countQueries(api).length, 0);
    assert.ok([...odd.cells.values()].every((c) => c.state !== "counted"));
    const rows2 = rows.map((r) => (r.api === "Legacy_Code__c" ? { ...r, api: "Legacy Code; DROP" } : r));
    const r2 = await readCounts(api, { api: "Account", label: "Account", queryable: true }, rows2);
    assert.ok(!api.log.some((u) => u.includes("DROP")), "the odd field name was not sent");
    assert.equal(r2.cells.get("legacy code; drop").state, "failed");
    api.log.length = 0;
    const nq = await readCounts(api, { api: "Account", label: "Account", queryable: false }, rows);
    assert.equal(countQueries(api).length, 0);
    assert.match(nq.total.problem, /cannot be counted/);
    assert.equal(cellsOf(rows, "Account", new Map([["Account", nq]])).get("Name").state, "failed");
  });

  await test("field counts: the reader sends only GET, only COUNT queries, nothing that changes data", async () => {
    const api = demoApi();
    const { rows, objs } = await load(api, ["Account", "Case"]);
    api.log.length = 0;
    for (const o of objs) await readCounts(api, o, rows);
    assert.ok(countQueries(api).length > 3);
    assert.ok(api.log.every((u) => /\/query\/\?q=SELECT COUNT/.test(u)), "only COUNT queries");
    assert.equal(countSoql("Account", [{ api: "A" }, { api: "B" }]), "SELECT COUNT(A) c0, COUNT(B) c1 FROM Account");
    const src = read("tools", "field-list", "field-list-read.js").replace(/\/\/.*$/gm, "");
    assert.ok(!/\bPOST\b|\bPATCH\b|\bDELETE\b|method\s*:/.test(src));
  });

  // ---------- the filter ----------

  await test("field counts: 'Fields with no values' shows only fields Salesforce counted at 0, and its number equals the rows shown", async () => {
    const api = demoApi();
    const { rows, objs } = await load(api, ["Account", "Case"]);
    const res = await readCounts(api, objs[0], rows);
    const counts = new Map([["Account", res]]);
    const none = filterRows(rows, { noValues: true, counts });
    const expected = rows.filter((r) => r.object === "Account" && res.cells.get(r.api.toLowerCase())?.state === "counted" && res.cells.get(r.api.toLowerCase()).n === 0);
    assert.deepEqual(none.map((r) => r.key).sort(), expected.map((r) => r.key).sort());
    assert.ok(none.some((r) => r.key === "Account.Legacy_Code__c") && none.some((r) => r.key === "Account.Review_Note__c"));
    assert.ok(none.every((r) => r.object === "Account"), "Case was not counted, so none of its fields match");
    assert.ok(!none.some((r) => r.api === "Fax_Notes__c" || r.api === "IsPartner"), "long text and checkbox never match");
    for (const f of [{ counts, object: "Account" }, { counts, custom: true }, { counts }]) {
      assert.equal(facetCounts(rows, f).noValues, filterRows(rows, { ...f, noValues: true }).length, "the number in the box equals the rows shown");
    }
    assert.equal(filterRows(rows, { noValues: true }).length, 0, "no counts, no match");
    assert.equal(hasNoValues(rows.find((r) => r.key === "Account.Legacy_Code__c"), counts), true);
    assert.equal(hasNoValues(rows.find((r) => r.key === "Case.Resolution_Hours__c"), counts), false, "Case is not counted: not 'no values'");
    assert.match(noValuesNote(rows, { counts }), /^Not counted as having no values: \d+ fields of objects you have not counted yet and \d+ fields that could not be counted/);
    assert.ok(!noValuesNote(rows, { counts, object: "Account" }).includes("not counted yet"));
  });

  // ---------- the file ----------

  await test("field counts: the CSV and the Excel text gain count columns only when something was counted; the reason is never in a number column", async () => {
    const api = demoApi();
    const { rows, objs } = await load(api, ["Account", "Case", "Event_Log__c"]);
    // nothing counted: the file is the one it always was
    const plain = fieldTable(rows, { tz: "UTC", counts: new Map() });
    const before = fieldTable(rows, { tz: "UTC" }).header;
    assert.deepEqual(plain.header, before);
    assert.ok(!before.includes(T_N) && before.length >= COLUMNS.length);
    const account = await readCounts(api, objs[0], rows);
    const log = await readCounts(api, objs[2], rows, { batchSize: 2 });
    const counts = new Map([["Account", account], ["Event_Log__c", log]]);
    const t = fieldTable(rows, { tz: "UTC", counts });
    assert.equal(t.header.length, before.length + COUNT_COLUMNS.length);
    const col = (title) => t.header.indexOf(title);
    const get = (key, title) => t.rows[rows.findIndex((r) => r.key === key)][col(title)];
    assert.equal(col(T_N), col("Last changed note") + 1, "after the last-change columns");
    assert.deepEqual(t.header.slice(col(T_N), col(T_N) + 5), COUNT_TITLES);
    // a counted field: three numbers, no note
    assert.deepEqual(COUNT_TITLES.map((x) => get("Account.AnnualRevenue", x)), ["1204", "5000", "24.08", "Has a value", ""]);
    assert.deepEqual([T_N, T_PCT].map((x) => get("Account.Legacy_Code__c", x)), ["0", "0"], "a real 0 is a 0");
    // a checkbox: the number of records where it is checked, and the file says that is what was counted
    assert.deepEqual(COUNT_TITLES.map((x) => get("Account.IsPartner", x)), ["310", "5000", "6.2", "Checked", "Number of records where the box is checked"]);
    assert.deepEqual([T_N, T_WHAT].map((x) => get("Account.Do_Not_Call__c", x)), ["0", "Checked"], "never checked is a real 0");
    assert.deepEqual([T_N, T_WHAT].map((x) => get("Account.Interests__c", x)), ["87", "Has a value"]);
    // long text and a checkbox Salesforce will not filter on: numbers empty, nothing counted, the reason is in the note
    for (const k of ["Account.Fax_Notes__c", "Account.Is_Hidden_Flag__c"]) {
      assert.deepEqual([T_N, T_PCT, T_WHAT].map((x) => get(k, x)), ["", "", ""], k);
      assert.ok(get(k, T_NOTE).length > 20, k);
    }
    assert.equal(get("Account.Fax_Notes__c", T_NOTE), "Long text fields cannot be counted by Salesforce");
    assert.equal(get("Account.Is_Hidden_Flag__c", T_NOTE), CHECKBOX_WHY);
    // an object nobody counted: empty, with a note
    assert.deepEqual(COUNT_TITLES.map((x) => get("Case.Subject", x)), ["", "", "", "", "Not counted yet"]);
    // a timeout: empty numbers, the reason in the note
    assert.deepEqual(COUNT_TITLES.slice(0, 3).map((x) => get("Event_Log__c.Name", x)), ["", "", ""]);
    assert.match(get("Event_Log__c.Name", T_NOTE), /^Could not be counted: Salesforce took too long/);
    // a field the reader never asked says so, in its own words, in the file too
    assert.equal(get("Event_Log__c.Is_Test__c", T_NOTE), "Not counted: Salesforce kept taking too long on this object, so the rest was not asked.");
    assert.equal(get("Event_Log__c.Is_Test__c", T_N), "");
    // the number columns hold only numbers
    for (const title of [T_N, T_OF, T_PCT]) for (const r of t.rows) assert.match(r[col(title)], /^(\d+(\.\d+)?)?$/, title);
    // CSV and Excel text have the same columns
    const csv = fieldsCsv(rows, { tz: "UTC", counts });
    const tsv = fieldsTsv(rows, { tz: "UTC", counts });
    assert.equal(tsv.text.split("\r\n")[0].split("\t").length, t.header.length);
    assert.ok(csv.text.includes(T_N) && tsv.text.includes(T_PCT) && csv.text.includes(T_WHAT));
    assert.equal(csv.table.rows.length, rows.length);
  });

  // ---------- the page ----------

  await test("field counts: the page asks the person to count, says who the counts cover and wires Stop; the notes are in the 'what to know' list", () => {
    const html = read("tools", "field-list", "field-list.html");
    const page = read("tools", "field-list", "field-list.js");
    assert.ok(html.includes("Count how many records have a value"));
    assert.ok(html.includes('id="countStop"') && html.includes('id="countObject"') && html.includes('id="noValues"'));
    assert.match(COUNT_WHO_NOTE, /records you are allowed to see/);
    assert.match(COUNT_WHO_NOTE, /sharing/);
    assert.match(COUNT_WHO_NOTE, /not "all the records in the org"/);
    assert.match(COUNT_COST_NOTE, /Stop/);
    assert.match(COUNT_RULE_NOTE, /never shown as 0/);
    assert.ok(page.includes("COUNT_WHO_NOTE") && page.includes("COUNT_RULE_NOTE"), "in the list of notes");
    assert.ok(/countBtn"\)\.addEventListener\("click", runCount\)/.test(page), "counting starts from the button");
    // counting is never started by reading the fields: showResult does not call it
    const show = page.slice(page.indexOf("function showResult"), page.indexOf("function updateAllTable"));
    assert.ok(show.length > 100 && !show.includes("readCounts") && !show.includes("runCount"));
    assert.equal((page.match(/readCounts\(/g) || []).length, 1, "one call, in runCount");
    assert.ok(!/append\([^)]*:\s*null\)/.test(page), "no append(... : null)");
    assert.ok(page.includes("state.counts = new Map(); // a new read"), "a new read forgets the old counts");
  });

  await test("field counts: the demo org answers the count queries through the real reader (mixed fill, a refused field, 522 fields, a timeout, a long text field, no records)", async () => {
    const api = demoApi();
    const { rows, objs } = await load(api, ["Account", "Case", "Invoice__c", "Big_Demo__c", "Event_Log__c"]);
    const out = {};
    for (const o of objs) out[o.api] = await readCounts(api, o, rows, { batchSize: o.api === "Event_Log__c" ? 2 : undefined });
    assert.equal(out.Account.total.n, 5000);
    assert.equal(out.Invoice__c.total.n, 0);
    assert.equal(out.Big_Demo__c.cells.size, 522);
    assert.equal(out.Event_Log__c.total.state, "failed");
    assert.equal(out.Case.cells.get("escalation_contact__c").state, "failed");
    assert.equal(out.Account.cells.get("fax_notes__c").state, "type");
    const counts = new Map(Object.entries(out));
    for (const r of rows) assert.ok(countCell(r, counts).text.length > 0, r.key);
    DEMO_DELAY.ms = 5;
    const t0 = Date.now();
    const api2 = demoApi();
    const l2 = await load(api2, ["Account"]);
    await readCounts(api2, l2.objs[0], l2.rows);
    DEMO_DELAY.ms = 0;
    assert.ok(Date.now() - t0 >= 10, "the demo answers a count query after a delay, so Stop can be tried");
  });
}

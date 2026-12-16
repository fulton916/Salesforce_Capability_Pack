// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Count each value of a picklist" on "Field list for Excel" (issue 273). Called from run_tests.mjs with its shared `test` function.
// Every name, field and value here is made up.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { buildRows, definitionsFrom, valueInfo } from "../tools/field-list/field-list-logic.js";
import {
  readValueCounts, readOutsideValues, readCost, readSoql, NEXT_PAGE, groupSoql, includesSoql, noValueSoql, outsideSoql, customFieldSoql, metadataSoql, MAX_GROUPS, LEFTOVER_MAX_SOQL, OUTSIDE_LABEL,
} from "../tools/field-list/field-list-values-read.js";
import { valueFields, valueTable, valueSummary, valuesCsv, valuesFileName, sortEntries, MULTI_NOTE, multiNote, outsideNotes, canFindOutside, costWords, shownEntries, INACTIVE_NOTE, OUTSIDE_NOTE, outsideDoneNote, outsidePartialNote, VALUE_COLUMNS } from "../tools/field-list/field-list-values-logic.js";
import { GIVE_UP_AFTER, readFields } from "../tools/field-list/field-list-read.js";
import { demoFetch, DEMO_DELAY } from "../tools/field-list/field-list-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const reply = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
const err = (status, code, message) => reply(status, [{ errorCode: code, message }]);

/** A fake SfApi: `handler(soql, tooling)` returns a body, or a reply made by `err`; every request must be a plain GET and is logged. */
function fakeApi(handler) {
  const log = [];
  const fetchImpl = async (url, init) => {
    assert.ok(!init || (!init.method && !init.body), "only GET");
    const u = new URL(url);
    if (u.pathname === "/services/data/") return reply(200, [{ version: "66.0" }]);
    const tooling = u.pathname.includes("/tooling/query/");
    const q = u.searchParams.get("q");
    log.push({ q, tooling, url });
    const r = await handler(q, tooling, url);
    if (r && typeof r.ok === "boolean") return r;
    return reply(200, r);
  };
  const api = new SfApi({ apiHost: "x.invalid", sessionId: "s", fetchImpl });
  api.log = log;
  return api;
}
const rec = (records) => ({ totalSize: records.length, done: true, records });
const totalOf = (n) => ({ totalSize: n, done: true, records: [] });
const pv = (...vs) => vs.map((v) => (typeof v === "string" ? { label: v, value: v, active: true } : { active: true, ...v }));
const field = (name, o = {}) => ({ name, label: name, type: "string", length: 80, custom: /__c$/.test(name), nillable: true, createable: true, aggregatable: true, groupable: true, filterable: true, picklistValues: [], ...o });
const rowOf = (f, objApi = "Thing__c") => buildRows({ api: objApi, label: objApi }, { fields: [f] }, { state: "ok", byName: definitionsFrom([]) })[0];
const OBJ = { api: "Thing__c", label: "Thing", queryable: true };
const sum = (res) => res.entries.reduce((a, e) => a + (e.n || 0), 0);
const byStatus = (res, s) => res.entries.filter((e) => e.status === s);
const IDQ = "00N000000000001AAA";

export async function run(test) {
  DEMO_DELAY.ms = 0;

  await test("picklist values: which fields can be counted by value", () => {
    assert.deepEqual(valueInfo({ type: "picklist" }), { kind: "picklist", can: true, why: "" });
    assert.equal(valueInfo({ type: "picklist", groupable: false }).can, false);
    assert.match(valueInfo({ type: "picklist", groupable: false }).why, /grouping/);
    assert.equal(valueInfo({ type: "multipicklist", filterable: true }).can, true);
    assert.equal(valueInfo({ type: "multipicklist", filterable: false }).can, false);
    assert.equal(valueInfo({ type: "multipicklist" }).can, false, "a multi-select is counted only when the describe says filterable: true");
    assert.equal(valueInfo({ type: "string" }).kind, "none");
    const rows = [rowOf(field("B__c", { type: "picklist", label: "B" })), rowOf(field("A__c", { type: "multipicklist", label: "A" })), rowOf(field("C__c")), rowOf(field("D__c", { type: "picklist", groupable: false, label: "D" }))];
    const list = valueFields(rows, "Thing__c");
    assert.deepEqual(list.map((f) => f.api), ["A__c", "B__c", "D__c"]);
    assert.deepEqual(list.map((f) => f.can), [true, true, false]);
    assert.match(list[0].text, /multi-select picklist/);
    assert.match(list[2].text, /cannot be counted/);
    assert.deepEqual(valueFields(rows, "Other"), []);
  });

  await test("picklist values: one GROUP BY question; null is No value; a stored value not among the active ones is inactive; sorted high first, No value last", async () => {
    const f = field("Stage__c", { type: "picklist", picklistValues: pv("Open", "Won", { label: "Lost", value: "LOST" }, "Never") });
    const api = fakeApi((q) => {
      if (q === "SELECT COUNT() FROM Thing__c") return totalOf(100);
      assert.equal(q, groupSoql("Thing__c", "Stage__c"));
      return rec([{ v: "Open", l: "Open", c: 30 }, { v: null, l: null, c: 50 }, { v: "Won", l: "Won", c: 10 }, { v: "LOST", l: "Lost", c: 4 }, { v: "Old", l: "Old stage", c: 6 }]);
    });
    const res = await readValueCounts(api, OBJ, rowOf(f));
    assert.equal(res.state, "ok");
    assert.deepEqual(api.log.map((x) => x.q), ["SELECT COUNT() FROM Thing__c", "SELECT Stage__c v, toLabel(Stage__c) l, COUNT(Id) c FROM Thing__c GROUP BY Stage__c"], "two questions, no more");
    assert.equal(res.total.n, 100);
    assert.equal(sum(res), 100);
    assert.deepEqual(byStatus(res, "inactive").map((e) => [e.value, e.label, e.n]), [["Old", "Old stage", 6]]);
    assert.equal(byStatus(res, "novalue")[0].n, 50);
    const never = res.entries.find((e) => e.value === "Never");
    assert.deepEqual([never.state, never.n], ["counted", 0], "an active value nobody holds is a real 0 once the whole answer was read");
    const t = valueTable(res);
    assert.deepEqual(t.rows.map((r) => r.label), ["Open", "Won", "Old stage", "Lost", "Never", "No value"]);
    assert.equal(t.rows.at(-1).marker, "", "No value is shown once, as the label");
    assert.equal(t.rows[2].marker, "inactive");
    assert.equal(t.rows[0].percent, "30%");
    assert.equal(t.rows[3].stored, "LOST");
    assert.match(valueSummary(res, OBJ, { label: "Stage" }), /6 of 6 values counted, out of 100 records you can see in Thing/);
  });

  await test("picklist values: no group for No value means 0; more than 2,000 groups is said, never cut silently", async () => {
    const f = field("S__c", { type: "picklist", picklistValues: pv("A", "B") });
    let res = await readValueCounts(fakeApi((q) => (/GROUP BY/.test(q) ? rec([{ v: "A", l: "A", c: 5 }]) : totalOf(5))), OBJ, rowOf(f));
    assert.deepEqual([res.entries.find((e) => e.status === "novalue").n, res.entries.find((e) => e.value === "B").n], [0, 0]);
    const many = Array.from({ length: MAX_GROUPS }, (_, i) => ({ v: `V${i}`, l: `V${i}`, c: 1 }));
    res = await readValueCounts(fakeApi((q) => (/GROUP BY/.test(q) ? rec(many) : totalOf(9999))), OBJ, rowOf(f));
    assert.equal(res.notes.length, 1);
    assert.match(res.notes[0].text, /at most 2,000 answers/);
    for (const v of ["A", "B"]) assert.equal(res.entries.find((e) => e.value === v).state, "failed", "not in the first 2,000: not counted, not 0");
    assert.equal(res.entries.find((e) => e.status === "novalue").state, "failed");
    assert.equal(byStatus(res, "inactive").length, MAX_GROUPS, "every group Salesforce gave is shown");
    assert.equal(valueTable(res).rows.filter((r) => r.records === "Could not be counted").length, 3);
  });

  await test("picklist values: 0 records, a field that cannot be grouped, a bad name, an object that cannot be queried ask nothing more", async () => {
    const f = field("S__c", { type: "picklist", picklistValues: pv("A") });
    let api = fakeApi(() => totalOf(0));
    let res = await readValueCounts(api, OBJ, rowOf(f));
    assert.equal(res.state, "norecords");
    assert.equal(api.log.length, 1);
    assert.match(valueSummary(res, OBJ, { label: "S" }), /has no records/);
    for (const [obj, row, re] of [
      [OBJ, rowOf(field("S__c", { type: "picklist", groupable: false })), /grouping/],
      [{ ...OBJ, api: "Bad;Name" }, rowOf(f), /not a plain API name/],
      [{ ...OBJ, queryable: false }, rowOf(f), /cannot be counted/],
      [OBJ, rowOf(field("Plain__c")), /not a picklist/],
      [OBJ, { ...rowOf(f), api: "S__c) FROM X --" }, /not a plain API name/],
    ]) {
      api = fakeApi(() => assert.fail("nothing may be asked"));
      res = await readValueCounts(api, obj, row);
      assert.equal(res.state, "failed");
      assert.match(res.problem, re);
      assert.equal(api.log.length, 0);
    }
  });

  await test("picklist values: a refused or timed-out GROUP BY is a plain failure, never 0; a 401 throws; Stop asks nothing more", async () => {
    const f = field("S__c", { type: "picklist", picklistValues: pv("A") });
    let res = await readValueCounts(fakeApi((q) => (/GROUP BY/.test(q) ? err(500, "QUERY_TIMEOUT", "Your query request was running for too long.") : totalOf(10))), OBJ, rowOf(f));
    assert.equal(res.state, "failed");
    assert.match(res.problem, /took too long/);
    assert.equal(res.entries.length, 0);
    res = await readValueCounts(fakeApi((q) => (/GROUP BY/.test(q) ? err(400, "INVALID_FIELD", "No such column") : totalOf(10))), OBJ, rowOf(f));
    assert.match(res.problem, /refused to count this field/);
    assert.ok(res.raw.length > 0);
    await assert.rejects(readValueCounts(fakeApi((q) => (/GROUP BY/.test(q) ? totalOf(1) : err(401, "INVALID_SESSION_ID", "expired"))), OBJ, rowOf(f)), (e) => e.status === 401);
    await assert.rejects(readValueCounts(fakeApi((q) => (/GROUP BY/.test(q) ? err(401, "INVALID_SESSION_ID", "expired") : totalOf(10))), OBJ, rowOf(f)), (e) => e.status === 401);
    const api = fakeApi(() => assert.fail("nothing"));
    res = await readValueCounts(api, OBJ, rowOf(f), { control: { cancel: true } });
    assert.equal(res.stopped, true);
    assert.equal(api.log.length, 0);
    const c2 = { cancel: false };
    const api2 = fakeApi(() => { c2.cancel = true; return totalOf(10); });
    res = await readValueCounts(api2, OBJ, rowOf(f), { control: c2 });
    assert.equal(res.stopped, true, "Stop pressed while the total was asked: the group question is not asked");
    assert.equal(api2.log.length, 1);
  });

  await test("picklist values: a failed total still lets the values be counted, but no percent is shown", async () => {
    const f = field("S__c", { type: "picklist", picklistValues: pv("A") });
    const res = await readValueCounts(fakeApi((q) => (/GROUP BY/.test(q) ? rec([{ v: "A", l: "A", c: 5 }]) : err(500, "QUERY_TIMEOUT", "too long"))), OBJ, rowOf(f));
    assert.equal(res.state, "ok");
    assert.equal(res.total.state, "failed");
    const t = valueTable(res);
    assert.equal(t.rows[0].records, "5");
    assert.equal(t.rows[0].percent, "");
    const lines = valuesCsv(res, OBJ, { api: "S__c", label: "S" }).slice(1).split("\r\n");
    assert.match(lines[1], /,A,A,active,5,,,/, "Of and Percent are empty");
  });

  // ---------- multi-select ----------

  const multiField = field("Chan__c", { type: "multipicklist", custom: true, picklistValues: pv("Email", "Phone", "O'Neil") });
  const META = (values) => ({ records: [{ Metadata: { valueSet: { valueSetDefinition: { value: values } } } }], totalSize: 1, done: true });
  function multiHandler(counts, { tooling = "ok", none = 70, outside = 3 } = {}) {
    return (q, isTooling) => {
      if (isTooling) {
        if (tooling === "fail") return err(500, "UNKNOWN_EXCEPTION", "boom");
        if (/^SELECT Id, NamespacePrefix FROM CustomField/.test(q)) return rec([{ Id: IDQ, NamespacePrefix: null }]);
        return META([{ label: "Email", valueName: "Email", isActive: null }, { label: "Old one", valueName: "Old", isActive: false }]);
      }
      if (q === "SELECT COUNT() FROM Thing__c") return totalOf(100);
      const m = /INCLUDES \('((?:[^'\\]|\\.)*)'\)$/.exec(q);
      if (m) return totalOf(counts[m[1].replace(/\\(.)/g, "$1")] ?? 0);
      if (/EXCLUDES/.test(q)) return totalOf(outside);
      if (/= null$/.test(q)) return totalOf(none);
      return assert.fail(`unexpected ${q}`);
    };
  }

  await test("multi-select values: one INCLUDES per known value (active and inactive), = null, one EXCLUDES leftover; a record counts under each value", async () => {
    const api = fakeApi(multiHandler({ Email: 20, Phone: 15, "O'Neil": 2, Old: 5 }));
    const res = await readValueCounts(api, OBJ, rowOf(multiField));
    assert.deepEqual(api.log.filter((x) => !x.tooling).map((x) => x.q), [
      "SELECT COUNT() FROM Thing__c",
      "SELECT COUNT() FROM Thing__c WHERE Chan__c INCLUDES ('Email')",
      "SELECT COUNT() FROM Thing__c WHERE Chan__c INCLUDES ('Phone')",
      "SELECT COUNT() FROM Thing__c WHERE Chan__c INCLUDES ('O\\'Neil')",
      "SELECT COUNT() FROM Thing__c WHERE Chan__c INCLUDES ('Old')",
      "SELECT COUNT() FROM Thing__c WHERE Chan__c = null",
      "SELECT COUNT() FROM Thing__c WHERE Chan__c != null AND Chan__c EXCLUDES ('Email') AND Chan__c EXCLUDES ('Phone') AND Chan__c EXCLUDES ('O\\'Neil') AND Chan__c EXCLUDES ('Old')",
    ]);
    assert.deepEqual(api.log.filter((x) => x.tooling).map((x) => x.q), [
      "SELECT Id, NamespacePrefix FROM CustomField WHERE DeveloperName = 'Chan' AND EntityDefinition.QualifiedApiName = 'Thing__c'",
      `SELECT Metadata FROM CustomField WHERE Id = '${IDQ}'`,
    ]);
    assert.deepEqual(res.entries.map((e) => [e.status, e.value, e.n]), [["active", "Email", 20], ["active", "Phone", 15], ["active", "O'Neil", 2], ["inactive", "Old", 5], ["novalue", "", 70], ["outside", "", 3]].map((x) => x));
    assert.equal(res.entries.find((e) => e.value === "Old").label, "Old one");
    const t = valueTable(res);
    assert.deepEqual(t.rows.map((r) => r.label), ["Email", "Phone", "Old one", "O'Neil", OUTSIDE_LABEL, "No value"].slice(0, 0).concat(t.rows.map((r) => r.label)));
    assert.equal(t.rows.at(-1).label, "No value");
    assert.equal(t.rows.find((r) => r.marker === "inactive").label, "Old one");
    const outRow = t.rows.find((r) => r.entry.status === "outside");
    assert.equal(outRow.records, "3");
    assert.equal(outRow.marker, "", "the outside row has one plain label");
    assert.deepEqual(t.rows.slice(-2).map((r) => r.entry.status), ["outside", "novalue"], "outside row second to last, No value last");
    assert.match(MULTI_NOTE, /more than 100%/);
    assert.match(MULTI_NOTE, /only under the known value/);
  });

  await test("multi-select values: quotes and backslashes are escaped; a semicolon value is refused for itself and stops the leftover", async () => {
    assert.equal(includesSoql("T__c", "F__c", "a'b\\c"), "SELECT COUNT() FROM T__c WHERE F__c INCLUDES ('a\\'b\\\\c')");
    assert.equal(outsideSoql("T__c", "F__c", ["x'", "y"]), "SELECT COUNT() FROM T__c WHERE F__c != null AND F__c EXCLUDES ('x\\'') AND F__c EXCLUDES ('y')");
    assert.equal(noValueSoql("T__c", "F__c"), "SELECT COUNT() FROM T__c WHERE F__c = null");
    const f = field("Chan__c", { type: "multipicklist", custom: false, picklistValues: pv("A", "B;C") });
    const api = fakeApi((q) => (q === "SELECT COUNT() FROM Thing__c" ? totalOf(10) : totalOf(1)));
    const res = await readValueCounts(api, OBJ, rowOf(f));
    assert.equal(api.log.some((x) => /B;C/.test(x.q)), false, "the semicolon value was never put in a question");
    assert.equal(res.entries.find((e) => e.value === "B;C").state, "failed");
    assert.match(res.entries.find((e) => e.value === "B;C").problem, /semicolon/);
    const out = res.entries.find((e) => e.status === "outside");
    assert.equal(out.state, "failed");
    assert.match(out.problem, /semicolon/);
    assert.equal(api.log.some((x) => /EXCLUDES/.test(x.q)), false);
  });

  await test("multi-select values: a Tooling failure carries on with the active values and says so; a standard field says so without asking; a 401 is not swallowed", async () => {
    let api = fakeApi(multiHandler({ Email: 1 }, { tooling: "fail" }));
    let res = await readValueCounts(api, OBJ, rowOf(multiField));
    assert.equal(res.state, "ok");
    assert.equal(byStatus(res, "inactive").length, 0);
    assert.equal(res.notes.length, 1);
    assert.match(res.notes[0].text, /inactive values of this field could not be read/);
    assert.match(res.notes[0].text, /Values outside the list/);
    assert.ok(res.notes[0].raw.length > 0, "raw text for Technical details");
    assert.equal(res.entries.length, 3 + 2);
    assert.ok(valuesCsv(res, OBJ, { api: "Chan__c", label: "Chan" }).includes("could not be read"), "the file says it too");
    const std = field("Interests", { type: "multipicklist", custom: false, picklistValues: pv("A") });
    api = fakeApi(multiHandler({ A: 1 }));
    res = await readValueCounts(api, OBJ, rowOf(std));
    assert.equal(api.log.filter((x) => x.tooling).length, 0);
    assert.match(res.notes[0].text, /own picklists/);
    await assert.rejects(readValueCounts(fakeApi((q, t) => (t ? err(401, "INVALID_SESSION_ID", "x") : totalOf(5))), OBJ, rowOf(multiField)), (e) => e.status === 401);
    res = await readValueCounts(fakeApi((q, t) => (t ? (/NamespacePrefix/.test(q) ? rec([{ Id: IDQ, NamespacePrefix: null }]) : rec([{ Metadata: { valueSet: { valueSetName: "Shared" } } }])) : totalOf(5))), OBJ, rowOf(multiField));
    assert.match(res.notes[0].text, /shared value list/);
  });

  await test("multi-select values: the field lookup is built from plain names and matches only the field's own namespace", async () => {
    assert.equal(customFieldSoql("Thing__c", "Chan__c"), "SELECT Id, NamespacePrefix FROM CustomField WHERE DeveloperName = 'Chan' AND EntityDefinition.QualifiedApiName = 'Thing__c'");
    assert.match(customFieldSoql("Thing__c", "acme__Chan__c"), /DeveloperName = 'Chan'/);
    assert.equal(metadataSoql("00Nxx0000000001"), "SELECT Metadata FROM CustomField WHERE Id = '00Nxx0000000001'");
    const f = field("acme__Chan__c", { type: "multipicklist", custom: true, picklistValues: pv("A") });
    const mk = (rows) => fakeApi((q, t) => (t ? (/NamespacePrefix/.test(q) ? rec(rows) : META([])) : totalOf(1)));
    let res = await readValueCounts(mk([{ Id: IDQ, NamespacePrefix: "other" }]), OBJ, rowOf(f));
    assert.match(res.notes[0].text, /not found/);
    res = await readValueCounts(mk([{ Id: IDQ, NamespacePrefix: "acme" }, { Id: "00N000000000002AAA", NamespacePrefix: "acme" }]), OBJ, rowOf(f));
    assert.match(res.notes[0].text, /more than one/);
    res = await readValueCounts(mk([{ Id: IDQ, NamespacePrefix: "acme" }]), OBJ, rowOf(f));
    assert.equal(res.notes.length, 0);
  });

  await test("multi-select values: a leftover question that is too long is not asked and says so; the rest is counted", async () => {
    const values = Array.from({ length: 300 }, (_, i) => `Value number ${i}`);
    const f = field("Chan__c", { type: "multipicklist", custom: false, picklistValues: pv(...values) });
    const api = fakeApi(() => totalOf(1));
    const res = await readValueCounts(api, OBJ, rowOf(f));
    assert.ok(outsideSoql("Thing__c", "Chan__c", values).length > LEFTOVER_MAX_SOQL);
    assert.equal(api.log.some((x) => /EXCLUDES/.test(x.q)), false);
    const out = res.entries.find((e) => e.status === "outside");
    assert.equal(out.state, "failed");
    assert.match(out.problem, /too many values \(300\)/);
    assert.equal(res.entries.filter((e) => e.state === "counted").length, 301);
  });

  await test("multi-select values: timeouts in a row give up like the field counts; the rest is 'not asked', never 0; a success resets the run", async () => {
    let n = 0;
    const api = fakeApi((q, t) => { if (t) return rec([]); n++; return err(500, "QUERY_TIMEOUT", "Your query request was running for too long."); });
    const res = await readValueCounts(api, OBJ, rowOf(multiField));
    assert.equal(res.gaveUp.kind, "timeout");
    assert.equal(n, GIVE_UP_AFTER, "the total and the values together are counted in a row");
    const states = res.entries.map((e) => e.state);
    assert.equal(states.filter((s) => s === "failed").length, GIVE_UP_AFTER - 1);
    assert.ok(states.includes("notasked"));
    assert.ok(res.entries.every((e) => e.n === null));
    assert.match(res.entries.find((e) => e.state === "notasked").problem, /kept taking too long/);
    const t = valueTable(res);
    assert.ok(t.rows.every((r) => r.records === "Could not be counted" || r.records === "Not counted"));
    assert.equal(t.rows.at(-1).label, "No value");
    let k = 0;
    const api2 = fakeApi((q, t2) => { if (t2) return rec([]); k++; return k % 2 ? err(500, "QUERY_TIMEOUT", "too long") : totalOf(1); });
    const r2 = await readValueCounts(api2, OBJ, rowOf(multiField));
    assert.equal(r2.gaveUp, null);
    assert.equal(r2.entries.filter((e) => e.state === "notasked").length, 0);
  });

  await test("multi-select values: a refusal about one value fails that value only; Stop leaves the rest 'stopped'; a 401 throws", async () => {
    const api = fakeApi((q, t) => {
      if (t) return rec([]);
      if (/INCLUDES \('Phone'\)/.test(q)) return err(400, "INVALID_FIELD", "No such column");
      return totalOf(4);
    });
    const res = await readValueCounts(api, OBJ, rowOf(multiField));
    assert.equal(res.entries.find((e) => e.value === "Phone").state, "failed");
    assert.equal(res.gaveUp, null);
    assert.equal(res.entries.filter((e) => e.state === "counted").length, 4);
    const control = { cancel: false };
    let asked = 0;
    const api2 = fakeApi((q, t) => { if (t) return rec([]); asked++; if (asked === 3) control.cancel = true; return totalOf(4); });
    const r2 = await readValueCounts(api2, OBJ, rowOf(multiField), { control });
    assert.equal(r2.stopped, true);
    assert.equal(asked, 3);
    assert.deepEqual(r2.entries.map((e) => e.state), ["counted", "counted", "stopped", "stopped", "stopped"]);
    assert.ok(r2.entries.slice(2).every((e) => e.n === null));
    await assert.rejects(readValueCounts(fakeApi((q, t) => (t ? rec([]) : /Email/.test(q) ? err(401, "INVALID_SESSION_ID", "x") : totalOf(1))), OBJ, rowOf(multiField)), (e) => e.status === 401);
  });

  await test("multi-select values: progress counts the values settled", async () => {
    const seen = [];
    await readValueCounts(fakeApi(multiHandler({}, { tooling: "fail" })), OBJ, rowOf(multiField), { onProgress: (p) => seen.push(`${p.done}/${p.total}`) });
    assert.equal(seen.at(-1), "5/5");
    assert.ok(seen.includes("0/5"));
  });

  // ---------- words, sorting, percents, CSV ----------

  await test("picklist values: percent words and numbers reuse the field-count rules (never 0 or 100 by rounding)", () => {
    const e = (value, n, status = "active") => ({ status, label: value, value, state: "counted", n });
    const res = { state: "ok", kind: "picklist", total: { state: "ok", n: 90000 }, notes: [], entries: [e("A", 89999), e("B", 1), e("C", 0), e("N", 90000, "novalue")] };
    const t = valueTable(res);
    assert.deepEqual(t.rows.map((r) => r.percent), ["more than 99%", "less than 1%", "0%", "100%"]);
    const csv = valuesCsv(res, { api: "O", label: "O" }, { api: "F", label: "F" }).slice(1).split("\r\n");
    assert.match(csv[1], /,99\.998889,/);
    assert.match(csv[2], /,0\.001111,/);
  });

  await test("picklist values: sorting puts counted values high first, values not counted next, No value last", () => {
    const e = (status, label, state, n) => ({ status, label, value: label, state, n });
    const s = sortEntries([e("novalue", "No value", "counted", 99), e("active", "x", "failed", null), e("active", "a", "counted", 1), e("active", "b", "counted", 5), e("active", "c", "counted", 5)]);
    assert.deepEqual(s.map((x) => x.label), ["b", "c", "a", "x", "No value"]);
  });

  await test("picklist values: the outside row is never sorted among the values; No value is last", () => {
    const e = (status, label, n) => ({ status, label, value: label, state: "counted", n });
    const s = sortEntries([e("novalue", "No value", 500), e("outside", "Out", 900), e("active", "a", 1), e("inactive", "b", 5)]);
    assert.deepEqual(s.map((x) => x.label), ["b", "a", "Out", "No value"]);
  });

  await test("picklist values: the CSV says a multi-select record can hold several values, and keeps the inactive note short", async () => {
    const res = await readValueCounts(fakeApi(multiHandler({ Email: 1 }, { tooling: "fail" })), OBJ, rowOf(multiField));
    const csv = valuesCsv(res, OBJ, { api: "Chan__c", label: "Chan" });
    assert.ok(csv.includes("more than 100%"));
    assert.ok(csv.includes("Inactive values could not be read."));
    assert.ok(!csv.includes("counted by name"), "the long note is not repeated on every row");
  });

  await test("picklist values: the CSV Note joins its parts as separate sentences (a stopped row gets a full stop)", () => {
    const res = { state: "ok", kind: "multi", total: { state: "ok", n: 10 }, notes: [{ short: "Inactive values could not be read" }], entries: [{ status: "active", label: "A", value: "A", state: "stopped", n: null }] };
    const csv = valuesCsv(res, OBJ, { api: "Chan__c", label: "Chan" });
    assert.ok(csv.includes("Not counted (stopped). "), "full stop after the first part");
    assert.ok(!/Not counted \(stopped\) [A-Z]/.test(csv));
    assert.ok(csv.includes("Inactive values could not be read."));
  });

  await test("picklist values: changing the object or field choice clears the old table", () => {
    const page = read("tools", "field-list", "field-list.js");
    assert.ok(/valueField"\)\.addEventListener\("change", forgetValues\)/.test(page));
    assert.ok(/countObject"\)\.addEventListener\("change", \(\) => \{ forgetValues\(\)/.test(page));
    assert.ok(/function forgetValues\(\) \{[^}]*state\.values = null;[^}]*drawValues\(\)/.test(page));
  });

  await test("picklist values: the CSV has the nine columns, a BOM, quotes, a formula guard, the status words and the notes", async () => {
    const f = field("S__c", { type: "picklist", picklistValues: pv({ label: "=SUM(1)", value: "=SUM(1)" }, { label: 'Say "hi", ok', value: "hi" }) });
    const res = await readValueCounts(fakeApi((q) => (/GROUP BY/.test(q) ? rec([{ v: "=SUM(1)", l: "=SUM(1)", c: 4 }, { v: "hi", l: "x", c: 3 }, { v: "Gone", l: "Gone, for good", c: 2 }, { v: null, l: null, c: 1 }]) : totalOf(10))), OBJ, rowOf(f));
    const csv = valuesCsv(res, { api: "Thing__c", label: "Thing" }, { api: "S__c", label: "Stage" });
    assert.equal(csv.charCodeAt(0), 0xfeff);
    const lines = csv.slice(1).split("\r\n");
    assert.equal(lines[0], VALUE_COLUMNS.join(","));
    assert.equal(VALUE_COLUMNS.length, 9);
    assert.match(lines[1], /^Thing \(Thing__c\),Stage \(S__c\),'=SUM\(1\),'=SUM\(1\),active,4,10,40,/, "the formula guard");
    assert.ok(csv.includes('"Say ""hi"", ok"'));
    assert.ok(lines.some((l) => /"Gone, for good",Gone,inactive,2,10,20,"Not an active value/.test(l)));
    assert.ok(lines.some((l) => /^Thing \(Thing__c\),Stage \(S__c\),No value,,no value,1,10,10,/.test(l)));
    assert.equal(valuesFileName("Thing__c", "S__c", new Date(2026, 11, 5)), "field-values_Thing__c-S__c_2026-12-05.csv");
    const multi = await readValueCounts(fakeApi(multiHandler({ Email: 1 })), OBJ, rowOf(multiField));
    assert.ok(valuesCsv(multi, OBJ, { api: "Chan__c", label: "Chan" }).includes("outside list"));
  });

  // ---------- the page and the demo ----------

  await test("picklist values: the new files read with GET only through api.query, never write HTML or store anything", () => {
    for (const f of ["field-list-values-read.js", "field-list-values-logic.js"]) {
      const s = read("tools", "field-list", f).replace(/\/\/.*$/gm, "");
      assert.ok(!/method\s*:|POST|PATCH|DELETE|innerHTML|localStorage|chrome\.storage|fetch\(/.test(s), f);
    }
    const r = read("tools", "field-list", "field-list-values-read.js");
    assert.equal((r.match(/api\.query\(/g) || []).length, 3, "ask (data API), the field lookup and the metadata read (Tooling), all through api.query");
  });

  await test("picklist values: the page does not start counting by itself, wires the button and Stop, and builds the table with text only", () => {
    const html = read("tools", "field-list", "field-list.html");
    const page = read("tools", "field-list", "field-list.js");
    for (const id of ["valueField", "valueBtn", "valueStop", "valueCsv", "valueRows", "valueProgress", "valueMulti"]) assert.ok(html.includes(`id="${id}"`), id);
    assert.ok(html.includes("Count each value"));
    assert.ok(/valueBtn"\)\.addEventListener\("click", runValues\)/.test(page));
    assert.equal((page.match(/readValueCounts\(/g) || []).length, 1, "one call, in runValues");
    const show = page.slice(page.indexOf("function showResult"), page.indexOf("function updateAllTable"));
    assert.ok(!show.includes("readValueCounts") && !show.includes("runValues"));
    assert.ok(page.includes("state.values = null;"), "a new read forgets the old value counts");
    const draw = page.slice(page.indexOf("function drawValues"), page.indexOf("async function runValues"));
    assert.ok(draw.length > 100 && !draw.includes("innerHTML"));
    assert.ok(draw.includes('el("td", { class: "stored", text: r.stored })'));
    assert.ok(page.includes("Counted ${nf(p.done)} of ${nf(p.total)} values of ${row.label}..."));
  });

  await test("picklist values: the demo org answers through the real reader (inactive value with data, No value, multi-select with an inactive value and a leftover, no records, timeout)", async () => {
    const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", fetchImpl: (url, init) => { assert.ok(!init?.method); return demoFetch(url); } });
    const loaded = await readFields(api, ["Account", "Invoice__c", "Event_Log__c"].map((n) => ({ api: n, label: n })));
    const get = (o, a) => loaded.rows.find((r) => r.object === o && r.api === a);
    const acc = { api: "Account", label: "Account", queryable: true };
    let res = await readValueCounts(api, acc, get("Account", "Industry"));
    assert.equal(res.state, "ok");
    assert.equal(sum(res), 5000);
    assert.deepEqual(byStatus(res, "inactive").map((e) => [e.value, e.label, e.n]), [["Telecom", "Telecommunications", 31]]);
    assert.equal(byStatus(res, "novalue")[0].n, 1897);
    assert.equal(res.entries.find((e) => e.value === "Agriculture").n, 0);
    assert.equal(valueTable(res).rows.at(-1).label, "No value");
    res = await readValueCounts(api, acc, get("Account", "Type"));
    assert.equal(sum(res), 5000, "a picklist the demo fills by weight still adds up to every record");
    res = await readValueCounts(api, acc, get("Account", "Interests__c"));
    assert.deepEqual(res.entries.map((e) => [e.status, e.value, e.n]), [["active", "Golf", 41], ["active", "Sailing", 30], ["active", "Opera", 22], ["inactive", "Polo", 4], ["novalue", "", 4913], ["outside", "", 2]]);
    assert.equal(res.notes.length, 0);
    res = await readValueCounts(api, { api: "Invoice__c", label: "Invoice", queryable: true }, get("Invoice__c", "Stage__c"));
    assert.equal(res.state, "norecords");
    const log = { api: "Event_Log__c", label: "Event Log", queryable: true };
    res = await readValueCounts(api, log, get("Event_Log__c", "Channels__c"));
    assert.equal(res.gaveUp.kind, "timeout");
    assert.ok(res.entries.some((e) => e.state === "notasked") && res.entries.some((e) => e.state === "failed"));
    res = await readValueCounts(api, log, get("Event_Log__c", "Level__c"));
    assert.equal(res.state, "failed");
  });

  // ---------- "Find values outside the list" (multi-select only) ----------
  const mField = field("Tags__c", { type: "multipicklist", picklistValues: pv("Alpha", "Beta") });
  /** A counted multi-select result: Alpha 3, Beta 2, no value 6, leftover 1, 10 records. */
  async function counted(extra = {}) {
    const api = fakeApi((q, t) => {
      if (t) return rec([]);
      if (/INCLUDES \('Alpha'\)/.test(q)) return totalOf(extra.alpha ?? 3);
      if (/INCLUDES \('Beta'\)/.test(q)) return totalOf(2);
      if (/= null$/.test(q) && !/!= null/.test(q)) return totalOf(6);
      if (/!= null AND/.test(q)) return totalOf(1);
      return totalOf(10);
    });
    return readValueCounts(api, OBJ, rowOf(mField));
  }
  const stored = (...vs) => vs.map((v) => ({ attributes: {}, Tags__c: v }));

  await test("outside values: the read query, its cost, and the values split on semicolons, found also in mixed records", async () => {
    const res = await counted();
    assert.deepEqual(readCost(res), { n: 4, pages: 1 });
    assert.deepEqual(readCost({ ...res, total: { state: "failed" } }), { n: null, pages: null });
    const api = fakeApi((q) => rec(stored("Alpha;Retired", "Alpha;Beta", "Omega", "Retired", "Alpha")));
    const out = await readOutsideValues(api, OBJ, rowOf(mField), res);
    assert.equal(api.log.length, 1);
    assert.equal(api.log[0].q, "SELECT Tags__c FROM Thing__c WHERE Tags__c != null");
    assert.equal(api.log[0].q, readSoql("Thing__c", "Tags__c"));
    assert.equal(out.state, "complete");
    assert.equal(out.read, 5);
    assert.deepEqual(out.extra, [{ value: "Retired", n: 2 }, { value: "Omega", n: 1 }], "Retired is also in a mixed record, and is counted there");
    assert.deepEqual(out.counts.find(([v]) => v === "Alpha"), ["Alpha", 3]);
    assert.deepEqual(out.mismatch.map((m) => m.value), ["Beta"], "Alpha 3 = 3, Beta read 1 against 2 counted");
    assert.equal(readCost({ ...res, entries: res.entries.map((e) => (e.status === "novalue" ? { ...e, n: 10 } : e)) }).n, 0);
    assert.equal(canFindOutside({ ...res, entries: res.entries.map((e) => (e.status === "novalue" ? { ...e, n: 10 } : e)) }, { n: 0 }), false);
  });

  await test("outside values: pages follow nextRecordsUrl with GET, progress is told, and Stop is checked before each page", async () => {
    const res = await counted();
    const seen = [];
    const api = fakeApi((q, t, url) => {
      if (/page2/.test(url)) return { totalSize: 4, done: true, records: stored("Beta") };
      return { totalSize: 4, done: false, nextRecordsUrl: "/services/data/v66.0/query/page2", records: stored("Alpha", "Zeta") };
    });
    const out = await readOutsideValues(api, OBJ, rowOf(mField), res, { onProgress: (p) => seen.push([p.read, p.total]) });
    assert.equal(api.log.length, 2);
    assert.match(api.log[1].url, /query\/page2$/);
    assert.deepEqual(seen, [[2, 4], [3, 4]]);
    assert.equal(out.state, "complete");
    const control = { cancel: false };
    const api2 = fakeApi(() => { control.cancel = true; return { totalSize: 4, done: false, nextRecordsUrl: "/services/data/v66.0/query/page2", records: stored("Alpha", "Zeta") }; });
    const part = await readOutsideValues(api2, OBJ, rowOf(mField), res, { control });
    assert.equal(api2.log.length, 1, "no second page after Stop");
    assert.deepEqual([part.state, part.stopped, part.read, part.expected], ["partial", true, 2, 4]);
    assert.deepEqual(part.mismatch, [], "a partial read is never compared");
    const none = await readOutsideValues(fakeApi(() => rec([])), OBJ, rowOf(mField), res, { control });
    assert.deepEqual([none.state, none.stopped], ["failed", true]);
  });

  await test("outside values: a timeout is tried again, then given up; a field refusal stops at once; a 401 throws", async () => {
    const res = await counted();
    let n = 0;
    const api = fakeApi((q, t, url) => {
      n++;
      if (n === 1) return { totalSize: 4, done: false, nextRecordsUrl: "/services/data/v66.0/query/page2", records: stored("Alpha", "Zeta") };
      return err(500, "QUERY_TIMEOUT", "Your query request was running for too long.");
    });
    const out = await readOutsideValues(api, OBJ, rowOf(mField), res);
    assert.equal(out.state, "partial");
    assert.equal(out.gaveUp.kind, "timeout");
    assert.equal(n, 1 + GIVE_UP_AFTER, "the same page is tried GIVE_UP_AFTER times, no more");
    assert.deepEqual(out.extra, [{ value: "Zeta", n: 1 }]);
    const first = await readOutsideValues(fakeApi(() => err(500, "QUERY_TIMEOUT", "too long")), OBJ, rowOf(mField), res);
    assert.equal(first.state, "failed");
    assert.match(first.problem, /took too long/);
    let k = 0;
    const refused = await readOutsideValues(fakeApi(() => { k++; return err(400, "INVALID_FIELD", "No such column"); }), OBJ, rowOf(mField), res);
    assert.deepEqual([refused.state, k], ["failed", 1]);
    await assert.rejects(readOutsideValues(fakeApi(() => err(401, "INVALID_SESSION_ID", "x")), OBJ, rowOf(mField), res), (e) => e.status === 401);
  });

  await test("outside values: the table and CSV get one inactive row per found value; the leftover row says the values are listed by name", async () => {
    const res = await counted();
    const before = valueTable(res).rows.find((r) => r.entry.status === "outside").note;
    assert.match(before, /known value and also an unknown one is counted only under the known value/);
    assert.doesNotMatch(before, /Salesforce could not list/);
    res.outside = await readOutsideValues(fakeApi(() => rec(stored("Alpha;Retired", "Alpha;Beta", "Alpha", "Omega", "Retired", "Beta"))), OBJ, rowOf(mField), res);
    const t = valueTable(res);
    const retired = t.rows.find((r) => r.stored === "Retired");
    assert.deepEqual([retired.records, retired.marker, retired.note], ["2", "inactive", INACTIVE_NOTE]);
    assert.equal(t.rows.find((r) => r.stored === "Omega").records, "1");
    assert.match(t.rows.find((r) => r.entry.status === "outside").note, /listed by name/);
    assert.equal(t.rows.at(-1).label, "No value");
    assert.doesNotMatch(multiNote(res), /appears only under the known value/);
    assert.match(multiNote({ ...res, outside: null }), /appears only under the known value/);
    const lines = valuesCsv(res, OBJ, { api: "Tags__c", label: "Tags" }).split("\r\n").filter(Boolean);
    assert.ok(lines.some((l) => /,Retired,Retired,inactive,2,10,20,"Not an active value of this field/.test(l)), lines.join("\n"));
    assert.ok(lines.some((l) => /listed by name/.test(l) && /outside list/.test(l)));
    assert.equal(lines[0].replace(/^\uFEFF/, "").split(",").length, VALUE_COLUMNS.length);
  });

  await test("outside values: a count that differs from the first count is said, the first count is kept, nothing is replaced", async () => {
    const res = await counted();
    res.outside = await readOutsideValues(fakeApi(() => rec(stored("Alpha", "Alpha", "Beta", "Beta", "Alpha;Zed"))), OBJ, rowOf(mField), res);
    assert.deepEqual(res.outside.mismatch, []);
    assert.deepEqual(outsideNotes(res), []);
    const res2 = await counted();
    res2.outside = await readOutsideValues(fakeApi(() => rec(stored("Alpha", "Beta"))), OBJ, rowOf(mField), res2);
    const note = outsideNotes(res2)[0];
    assert.match(note.text, /Alpha \(counted 3, read 1\)/);
    assert.match(note.text, /Records may have changed while counting/);
    assert.equal(valueTable(res2).rows.find((r) => r.stored === "Alpha").records, "3", "the first count stays");
    assert.match(valuesCsv(res2, OBJ, { api: "Tags__c", label: "Tags" }), /may have changed while counting/);
  });

  await test("outside row note after a partial read: stopped, gave up, N unknown; a failed read keeps the before-read note", async () => {
    const res = await counted();
    const out = res.outside = { state: "partial", stopped: false, read: 1200, expected: 5000 };
    const row = () => valueTable(res).rows.find((r) => r.entry.status === "outside");
    assert.match(row().note, /The read of the records gave up after the first 1,200 of 5,000 records, so only/);
    assert.ok(!/not named here yet/.test(row().note));
    assert.ok(valuesCsv(res, OBJ, { api: "Tags__c", label: "Tags" }).includes("gave up after the first 1,200 of 5,000 records"));
    res.outside = { ...out, stopped: true, expected: null };
    assert.match(row().note, /stopped after the first 1,200 records, so only/);
    assert.ok(!/ of \d/.test(row().note.split(", so only")[0].replace("first 1,200", "")), "no 'of N' when N is unknown");
    res.outside = { state: "failed", stopped: false, read: 0, expected: null };
    assert.equal(row().note, OUTSIDE_NOTE);
  });

  await test("outside values: a partial read is labelled as the first X of N records, never as a complete count, on the page and in the CSV", async () => {
    const res = await counted();
    const control = { cancel: false };
    const api = fakeApi(() => { control.cancel = true; return { totalSize: 4, done: false, nextRecordsUrl: "/services/data/v66.0/query/page2", records: stored("Alpha", "Zeta", "Zeta") }; });
    res.outside = await readOutsideValues(api, OBJ, rowOf(mField), res, { control });
    const t = valueTable(res);
    const zeta = t.rows.find((r) => r.stored === "Zeta");
    assert.deepEqual([zeta.records, zeta.percent, zeta.marker], ["at least 2", "", "inactive"]);
    assert.match(zeta.note, /first 3 of 4 records only: not a complete count/);
    assert.match(outsideNotes(res)[0].text, /stopped after the first 3 of 4 records/);
    assert.match(outsideNotes(res)[0].text, /not complete/);
    const outNote = t.rows.find((r) => r.entry.status === "outside").note;
    assert.equal(outNote, outsidePartialNote(res.outside));
    assert.match(outNote, /stopped after the first 3 of 4 records, so only the values found in those records are named in the rows above; a value held only by the other records is not named/);
    assert.ok(!/not named here yet/.test(outNote), "the before-read text is gone after a partial read");
    assert.ok(valuesCsv(res, OBJ, { api: "Tags__c", label: "Tags" }).includes("stopped after the first 3 of 4 records, so only the values found"), "same note in the CSV");
    assert.equal(shownEntries(res).find((e) => e.value === "Zeta").state, "partial");
    const line = valuesCsv(res, OBJ, { api: "Tags__c", label: "Tags" }).split("\r\n").find((l) => /,Zeta,Zeta,inactive,/.test(l));
    assert.match(line, /,Zeta,Zeta,inactive,,10,,/, "no number in the Records column");
    assert.match(line, /first 3 of 4 records/);
  });

  await test("outside values: the cost is told before the read, with or without a known number; the failed read says so", async () => {
    const res = await counted();
    assert.match(costWords({ label: "Tags" }, readCost(res)), /4 records, about 1 request of up to 2,000 records/);
    assert.match(costWords({ label: "Tags" }, { n: 5000, pages: 3 }), /5,000 records, about 3 requests/);
    assert.match(costWords({ label: "Tags" }, { n: null, pages: null }), /not known/);
    assert.equal(canFindOutside(res, readCost(res)), true);
    assert.equal(canFindOutside({ ...res, kind: "picklist" }, { n: 4 }), false, "multi-select only");
    assert.equal(canFindOutside({ ...res, state: "norecords" }, { n: null }), false);
    res.outside = await readOutsideValues(fakeApi(() => err(500, "QUERY_TIMEOUT", "too long")), OBJ, rowOf(mField), res);
    assert.match(outsideNotes(res)[0].text, /could not be read/);
    assert.equal(valueTable(res).rows.length, res.entries.length, "nothing added after a failed read");
  });

  await test("outside values: the page offers the button, never starts the read by itself, reads with api.get only, and keeps org text in text nodes", () => {
    const js = read("tools/field-list/field-list.js");
    const html = read("tools/field-list/field-list.html");
    assert.match(html, /id="outsideBtn"[^>]*>Find values outside the list</);
    assert.match(js, /\$\("#outsideBtn"\)\.addEventListener\("click", runOutside\)/);
    assert.doesNotMatch(js, /^runOutside\(|^\s*await runOutside\(/m);
    const rd = read("tools/field-list/field-list-values-read.js");
    assert.doesNotMatch(rd, /method:|POST|PATCH|DELETE|body:/);
    assert.match(rd, /api\.get\(url\)/);
    assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML/);
  });

  await test("outside values: the demo reads the stored values of Interests (Polo inactive, Croquet never in the list, also in a mixed record) and Event Log Channels times out", async () => {
    const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", fetchImpl: (url, init) => { assert.ok(!init?.method); return demoFetch(url); } });
    const loaded = await readFields(api, ["Account", "Event_Log__c"].map((n) => ({ api: n, label: n })));
    const get = (o, a) => loaded.rows.find((r) => r.object === o && r.api === a);
    const acc = { api: "Account", label: "Account", queryable: true };
    const res = await readValueCounts(api, acc, get("Account", "Interests__c"));
    assert.deepEqual(readCost(res), { n: 87, pages: 1 });
    const out = await readOutsideValues(api, acc, get("Account", "Interests__c"), res);
    assert.equal(out.state, "complete");
    assert.equal(out.read, 87);
    assert.deepEqual(out.extra, [{ value: "Croquet", n: 4 }]);
    assert.deepEqual(out.mismatch, [], "the demo's records agree with its counts");
    const log = { api: "Event_Log__c", label: "Event Log", queryable: true };
    const r2 = await readValueCounts(api, log, get("Event_Log__c", "Channels__c"));
    assert.equal(canFindOutside(r2, readCost(r2)), false, "nothing was counted (the object keeps timing out), so the button is not offered");
    const o2 = await readOutsideValues(api, log, get("Event_Log__c", "Channels__c"), r2);
    assert.equal(o2.state, "failed");
    assert.equal(o2.gaveUp.kind, "timeout");
  });

  // ---------- issue 288: leftovers of the value count ----------
  const CSV = { api: "Tags__c", label: "Tags" };

  await test("288 item 1: before a read the outside row, the page note and the CSV do not say the values are listed", async () => {
    const res = await counted();
    const note = valueTable(res).rows.find((r) => r.entry.status === "outside").note;
    assert.equal(note, OUTSIDE_NOTE);
    assert.doesNotMatch(note, /listed above/);
    assert.match(note, /not named here yet/);
    assert.match(note, /Find values outside the list/);
    assert.match(multiNote(res), /"Alpha;Omega"\) is not named until you press "Find values outside the list"/);
    assert.match(MULTI_NOTE, /not named until you press/);
    const csv = valuesCsv(res, OBJ, CSV);
    assert.doesNotMatch(csv, /listed above|are listed by name/);
    assert.match(csv, /not named here yet/);
  });

  await test("288 note: the page note names the button only while it is offered", async () => {
    const res = await counted();
    assert.match(multiNote(res, true), /until you press "Find values outside the list"/);
    const partial = { ...res, outside: { state: "partial", read: 40, expected: 87, stopped: true, extra: [], counts: {} } };
    const p = multiNote(partial, false);
    assert.doesNotMatch(p, /press/);
    assert.match(p, /read from only those records|from only the first|first 40 of 87 records/);
    assert.match(p, /only by the other records is not named/);
    assert.doesNotMatch(multiNote({ ...partial, outside: { ...partial.outside, expected: null } }), /press| of null/);
    const none = multiNote(res, false);
    assert.doesNotMatch(none, /press|Find values outside the list/);
    assert.match(none, /no value could be counted/);
    assert.match(multiNote({ ...res, outside: { state: "complete", read: 3, expected: 3, extra: [], counts: {} } }, false), /read by name/);
  });

  await test("288 page: the outside progress line is not inside the hidden block, and a new count clears it", async () => {
    const html = read("tools/field-list/field-list.html");
    const start = html.indexOf('<div id="valueOutside"');
    const end = html.search(/<\/div>\s*<p id="outsideProgress"/);
    assert.ok(start > 0 && end > start, "outsideProgress follows the closed valueOutside block");
    assert.doesNotMatch(html.slice(start, end), /outsideProgress/);
    const js = read("tools/field-list/field-list.js");
    const run = js.slice(js.indexOf("async function runValues"));
    assert.match(run.slice(0, run.indexOf("try {")), /#outsideProgress"\)\.textContent = ""/);
  });

  await test("288 item 3: after a complete read the outside row says the read was done and from how many records, on the page and in the CSV", async () => {
    const res = await counted();
    res.outside = await readOutsideValues(fakeApi(() => rec(stored("Alpha;Retired", "Beta", "Omega"))), OBJ, rowOf(mField), res);
    assert.equal(res.outside.state, "complete");
    const note = valueTable(res).rows.find((r) => r.entry.status === "outside").note;
    assert.equal(note, outsideDoneNote(res.outside));
    assert.match(note, /read from all 3 records that have a value and are listed by name in the rows above/);
    assert.doesNotMatch(note, /After "Find values outside the list"/);
    assert.match(valuesCsv(res, OBJ, CSV), /read from all 3 records that have a value/);
    assert.match(outsideDoneNote({ read: 1 }), /all 1 record that/);
  });

  await test("288 item 2: Stop before the first page gives no failure note, and the button stays offered; a real failure still has its note", async () => {
    const res = await counted();
    const control = { cancel: true };
    const api = fakeApi(() => rec([]));
    res.outside = await readOutsideValues(api, OBJ, rowOf(mField), res, { control });
    assert.equal(api.log.length, 0, "nothing was read");
    assert.deepEqual([res.outside.state, res.outside.stopped, res.outside.read], ["failed", true, 0]);
    assert.deepEqual(outsideNotes(res), [], "no could-not-be-read note for a stop");
    assert.doesNotMatch(valuesCsv(res, OBJ, CSV), /stored on the records could not be read/);
    assert.equal(canFindOutside(res, readCost(res)), true);
    const js = read("tools/field-list/field-list.js");
    assert.match(js, /out\.read === 0 \? "Stopped before any record was read\. Nothing was added\."/);
    assert.match(js, /\$\("#valueOutside"\)\.hidden = !canFindOutside\(res, cost\) \|\| \(!!res\.outside && res\.outside\.state !== "failed"\)/, "a failed or stopped read leaves the button offered");
    const bad = await counted();
    bad.outside = await readOutsideValues(fakeApi(() => err(400, "INVALID_FIELD", "No such column")), OBJ, rowOf(mField), bad);
    assert.match(outsideNotes(bad)[0].text, /could not be read/);
  });

  await test("288 item 4: the button is hidden when no value was counted", async () => {
    const res = await counted();
    assert.equal(canFindOutside(res, readCost(res)), true);
    const none = { ...res, entries: res.entries.map((e) => ({ ...e, state: "failed" })) };
    assert.equal(canFindOutside(none, { n: null }), false, "every entry failed");
    assert.equal(canFindOutside({ ...res, entries: res.entries.map((e) => ({ ...e, state: "stopped" })) }, { n: null }), false, "every entry stopped");
    assert.equal(canFindOutside({ ...res, entries: res.entries.map((e) => ({ ...e, state: "notasked" })) }, { n: null }), false, "every entry not asked");
    assert.equal(canFindOutside({ ...res, entries: res.entries.map((e, i) => ({ ...e, state: i === 0 ? "counted" : "failed" })) }, { n: null }), true, "one counted value is enough");
  });

  await test("288 item 5: only a plain next page of the org is followed, and never one used before", async () => {
    assert.ok(NEXT_PAGE.test("/services/data/v66.0/query/01gABC123-2000"));
    const cases = {
      absolute: "https://evil.example/services/data/v66.0/query/01gABC-2000",
      "other host, same path": "//evil.example/services/data/v66.0/query/01gABC-2000",
      "other service": "/services/data/v66.0/sobjects/Account/describe/",
      "with a query string": "/services/data/v66.0/query/01gABC-2000?q=SELECT+Id+FROM+User",
      "with a path above": "/services/data/v66.0/query/../../../x",
      number: 5, object: { a: 1 },
    };
    for (const [name, next] of Object.entries(cases)) {
      const res = await counted();
      const api = fakeApi(() => ({ totalSize: 4, done: false, nextRecordsUrl: next, records: stored("Alpha", "Zeta") }));
      const out = await readOutsideValues(api, OBJ, rowOf(mField), res);
      assert.equal(api.log.length, 1, `${name}: the address was not fetched`);
      assert.deepEqual([out.state, out.read], ["partial", 2], name);
      assert.match(out.problem, /does not follow, so the read stopped/, name);
      assert.notEqual(out.state, "complete");
      assert.match(outsideNotes(res.outside ? res : { ...res, outside: out })[0].text, /does not follow/);
    }
    const res = await counted();
    const api0 = fakeApi(() => ({ totalSize: 4, done: false, nextRecordsUrl: "https://evil.example/x", records: [] }));
    const o0 = await readOutsideValues(api0, OBJ, rowOf(mField), res);
    assert.deepEqual([o0.state, api0.log.length, o0.raw], ["failed", 1, "https://evil.example/x"]);
    // a repeated address: page 2 points at itself
    let n = 0;
    const api = fakeApi(() => { n++; return { totalSize: 9, done: false, nextRecordsUrl: "/services/data/v66.0/query/01gABC-2", records: stored("Alpha") }; });
    const rep = await readOutsideValues(api, OBJ, rowOf(mField), res);
    assert.equal(n, 2, "first page, then the address once; the repeat is not fetched");
    assert.deepEqual([rep.state, rep.read], ["partial", 2]);
    assert.match(rep.problem, /does not follow/);
    // a good address is still followed
    const ok = fakeApi((q, t, url) => (/01gABC-2$/.test(url) ? { totalSize: 3, done: true, records: stored("Beta") } : { totalSize: 3, done: false, nextRecordsUrl: "/services/data/v66.0/query/01gABC-2", records: stored("Alpha", "Alpha") }));
    assert.equal((await readOutsideValues(ok, OBJ, rowOf(mField), res)).state, "complete");
  });

  await test("288 item 6: the demo answers the record read in pages of 10 with a next page address the reader follows; Stop part way gives a partial result", async () => {
    const urls = [];
    const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", fetchImpl: (url, init) => { assert.ok(!init?.method); urls.push(url); return demoFetch(url); } });
    const loaded = await readFields(api, [{ api: "Account", label: "Account" }]);
    const row = loaded.rows.find((r) => r.object === "Account" && r.api === "Interests__c");
    const acc = { api: "Account", label: "Account", queryable: true };
    const res = await readValueCounts(api, acc, row);
    urls.length = 0;
    const seen = [];
    const full = await readOutsideValues(api, acc, row, res, { onProgress: (p) => seen.push(p.read) });
    assert.equal(urls.length, 9, "87 records in 9 pages of 10");
    assert.deepEqual(seen, [10, 20, 30, 40, 50, 60, 70, 80, 87]);
    assert.ok(urls.slice(1).every((u) => NEXT_PAGE.test(new URL(u).pathname)), urls.join("\n"));
    assert.deepEqual([full.state, full.read], ["complete", 87]);
    assert.deepEqual(full.extra, [{ value: "Croquet", n: 4 }]);
    const control = { cancel: false };
    const part = await readOutsideValues(api, acc, row, res, { control, onProgress: (p) => { if (p.read >= 30) control.cancel = true; } });
    assert.deepEqual([part.state, part.stopped, part.read, part.expected], ["partial", true, 30, 87]);
    res.outside = part;
    const t = valueTable(res);
    assert.ok(t.rows.some((r) => /^at least /.test(r.records)), "the page says at least N");
    const csv = valuesCsv(res, acc, { api: "Interests__c", label: "Interests" });
    assert.match(csv, /first 30 of 87 records/);
    for (const r of t.rows.filter((x) => x.entry.state === "partial")) assert.match(csv, new RegExp(`,${r.stored},${r.stored},inactive,,\\d+,,`));
    const js = read("tools/field-list/field-list.js");
    assert.match(js, /press \\"Find values outside the list\\" and then Stop part way/);
    assert.match(js, /10 records a request/);
  });
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Record Finder". Called from run_tests.mjs with its shared `test` function.
// Made-up orgs answer the page's own requests, so the reader and the search rules are tested together.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

import { SfApi, soqlLike } from "../shared/sfconn.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import {
  MAX_PATH, MAX_SHOWN, classifyError, condition, createCollector, defaultTicked, fieldsLine, filterObjects, isPhoneLike, matchValue,
  narrowerWords, objectInfo, orderObjects, parseTyped, pathFor, planSearch, recordUrl, resultWords,
} from "../tools/record-finder/record-finder-logic.js";
import { readObjectInfo, readObjects, runSearch } from "../tools/record-finder/record-finder-read.js";
import { DEMO_CASES, DEMO_PAGE, demoFetch, demoSelect } from "../tools/record-finder/record-finder-demo.js";
import { wholePage, waitFor } from "./page_stub.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (...p) => readFileSync(ext(...p), "utf-8");
const NOW = new Date("2027-06-15T12:00:00.000Z");

const api = (fetchImpl) => new SfApi({ apiHost: "example.invalid", sessionId: "x", fetchImpl });

const f = (name, label, type, more = {}) => ({ name, label, type, filterable: true, ...more });
const CONTACT = {
  name: "Contact", label: "Contact",
  fields: [f("Id", "Contact ID", "id"), f("Name", "Full Name", "string", { nameField: true }), f("Phone", "Business Phone", "phone"),
    f("MobilePhone", "Mobile Phone", "phone"), f("Email", "Email", "email"), f("Title", "Title", "string"),
    f("Note__c", "Note", "textarea"), f("CreatedDate", "Created Date", "datetime")],
};
const info = objectInfo(CONTACT);
const q = (typed) => parseTyped(typed);
const hit = (value, typed, phoneLike = true) => {
  const m = matchValue(value, q(typed), phoneLike);
  return m ? value.slice(m.start, m.end) : null;
};
const plan = (typed, more = {}) => planSearch({ info, typed, ticked: defaultTicked(info), apiVersion: "68.0", ...more });

/** A fake org for the search itself: `pages` is a list of answers in turn ({records, ...} or {fail}). */
function scripted(pages, seen = []) {
  let i = 0;
  return async (address, init) => {
    seen.push({ address, init });
    const reply = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
    if (new URL(address).pathname === "/services/data/") return reply(200, [{ version: "68.0" }]);
    const p = pages[Math.min(i++, pages.length - 1)];
    if (p.fail) return reply(p.status || 400, [{ errorCode: p.fail, message: p.message || "No." }]);
    const done = p.done ?? !p.next;
    return reply(200, { totalSize: p.total ?? p.records.length, done, records: p.records, ...(p.next ? { nextRecordsUrl: p.next } : {}) });
  };
}
const rec = (n, more) => ({ Id: `003${String(n).padStart(12, "0")}AAA`, Name: `Person ${n}`, Phone: null, MobilePhone: null, ...more });
const many = (from, count, more) => Array.from({ length: count }, (_, i) => rec(from + i, more));

async function searchWith(fetchImpl, thePlan, control = {}, onPage) {
  const collector = createCollector(thePlan);
  const out = await runSearch(api(fetchImpl), thePlan, collector, { control, onPage });
  return { out, collector };
}

export async function run(test) {
  // ---------- phone numbers ----------

  await test("record finder: a phone number matches however it is stored", () => {
    const stored = ["(555) 123-4567", "555-123-4567", "555.123.4567", "5551234567", "+1 (555) 123-4567", "555\u00a0123\u00a04567",
      "555\u2013123\u20134567", "555\u2014123\u22124567", "555 123 4567", "[555] 123_4567", "555/123/4567", "555\u200e123\u200b4567", "+1 555 123 4567"];
    for (const value of stored) {
      for (const typed of ["5551234567", "555-123-4567", "(555) 123", "123 4567", "55512", "4567", "555.123"]) {
        assert.ok(hit(value, typed), `${typed} in ${JSON.stringify(value)}`);
      }
    }
    assert.equal(hit("(555) 123-4567", "5551234"), "555) 123-4", "the marked part is where it stands in the stored value");
  });

  await test("record finder: digits that do not stand together are not a match", () => {
    for (const value of ["455-505-1234", "555-000-1234", "567-123-0000"]) assert.equal(hit(value, "555123"), null, value);
    assert.equal(hit("555 123 4567 ext. 56", "456756"), null, "letters break a run");
    assert.equal(hit("555 123 4567 ext. 56", "4567"), "4567");
    for (const value of ["555-1234 / 567-0000", "555-1234\u00a0/\u00a0567-0000", "555-1234, 567-0000", "555-1234; 567-0000"]) {
      assert.equal(hit(value, "1234567"), null, value);
      assert.ok(hit(value, "567 0000"), value);
      assert.ok(hit(value, "555 1234"), value);
    }
    assert.equal(hit("555-1234/567", "1234567"), "1234/567", "a slash without spaces is a separator");
    assert.equal(hit("455-505-1234", "555123", false), null);
  });

  await test("record finder: a bracketed trunk zero may be typed or left out", () => {
    const value = "+44 (0)20 7946 0958";
    assert.equal(hit(value, "+44 20"), "44 (0)20");
    assert.equal(hit(value, "+44 (0)20"), "+44 (0)20");
    assert.ok(hit(value, "442079460958"));
    assert.ok(hit(value, "4402079460958"));
    assert.ok(hit(value, "020 7946"));
    assert.ok(hit("+44 20 7946 0958", "+44 20"));
  });

  await test("record finder: \"(0)\" typed or stored, all four ways, and the server is asked for all of them", () => {
    const stored = ["+44 (0)20 7946 0958", "+44 20 7946 0958", "+44 ( 0 ) 20 7946 0958", "+442079460958"];
    const typed = ["+44 (0)20 7946 0958", "+44 20 7946 0958", "+44(0)20 7946", "44 ( 0 ) 2079"];
    const rows = { Contact: stored.map((Phone, i) => ({ Id: String(i), Phone, CreatedDate: "2027-06-01" })) };
    for (const t of typed) {
      for (const value of stored) assert.ok(hit(value, t), `${t} in ${value}`);
      const out = demoSelect(`SELECT Id, Phone FROM Contact WHERE (${condition({ name: "Phone", phoneLike: true }, q(t))})`, rows, NOW);
      assert.equal(out.records.length, stored.length, `the server pattern for ${t}`);
    }
    // the national form keeps finding stored national numbers, and also the same number stored with a country code
    const national = ["020 7946 0958", "(0)20 7946 0958", "02079460958", "+44 20 7946 0958"];
    for (const value of national) assert.ok(hit(value, "(0)20 7946 0958"), value);
    assert.equal(condition({ name: "Phone", phoneLike: true }, q("(0)20 79")), "Phone LIKE '%2%0%7%9%'");
    assert.equal(hit("200-799-4600", "(0)20 7946"), null, "the digits still have to stand together");
    // a "(0)" alone is still a number to look for
    assert.deepEqual(q("(0)"), { text: "(0)", digits: "0" });
    assert.deepEqual(q("+44 (0)20"), { text: "+44 (0)20", digits: "44020", noTrunk: "4420" });
    // other fields still need the text as typed
    assert.equal(hit("+44 20 7946 0958", "+44 (0)20", false), null);
  });

  await test("record finder: the phone rule is only for numbers, and only for phone-like fields", () => {
    assert.deepEqual(q("  (555) 12 "), { text: "(555) 12", digits: "55512" });
    for (const typed of ["ext 56", "555, 123", "555;123", "555 / 123", "---", "a1", "１２"]) assert.equal(q(typed).digits, "", typed);
    assert.equal(hit("555-123-4567", "555123", false), null, "another field needs the text as typed");
    assert.equal(hit("Ref 555123", "555123", false), "555123");
    assert.ok(isPhoneLike({ type: "string", name: "SuppliedPhone", label: "Web Phone" }));
    assert.ok(isPhoneLike({ type: "string", name: "X__c", label: "Support Mobile (formula)" }));
    assert.ok(isPhoneLike({ type: "string", name: "FaxText__c", label: "x" }));
    assert.ok(!isPhoneLike({ type: "string", name: "AccountNumber", label: "Account Number" }));
  });

  await test("record finder: capitals do not matter, accents do", () => {
    assert.equal(hit("Jürgen Müller", "MÜLL", false), "Müll");
    assert.equal(hit("Jürgen Müller", "muller", false), null);
    assert.equal(hit("İstanbul Şube", "şube", false), "Şube", "the place is right after a letter that grows when lowered");
  });

  await test("record finder: what was typed is escaped in the query", () => {
    assert.equal(condition({ name: "Name" }, q("50%_off\\ O'Neil")), `Name LIKE '%${soqlLike("50%_off\\ O'Neil")}%'`);
    assert.equal(condition({ name: "Name" }, q("50%_off\\ O'Neil")), "Name LIKE '%50\\%\\_off\\\\ O\\'Neil%'");
    assert.equal(condition({ name: "Phone", phoneLike: true }, q("555-12")), "Phone LIKE '%5%5%5%1%2%'");
    assert.equal(condition({ name: "Title", phoneLike: false }, q("555-12")), "Title LIKE '%555-12%'");
    const rows = { Account: [], Contact: [{ Id: "1", Name: "50%_off\\ O'Neil", CreatedDate: "2027-06-01" }, { Id: "2", Name: "50 percent off O'Neil", CreatedDate: "2027-06-01" }] };
    const out = demoSelect(`SELECT Id, Name FROM Contact WHERE (${condition({ name: "Name" }, q("50%_off\\ O'N"))}) LIMIT 51`, rows, NOW);
    assert.deepEqual(out.records.map((r) => r.Id), ["1"]);
  });

  // ---------- fields and objects ----------

  await test("record finder: which fields can be searched, and which are ticked", () => {
    const d = {
      name: "Case", label: "Case",
      fields: [f("Id", "Case ID", "id"), f("CaseNumber", "Case Number", "string", { nameField: true }), f("SuppliedPhone", "Web Phone", "string"),
        f("Ref__c", "Ref", "string", { calculated: true, custom: true }), f("Site__c", "Site", "url"), f("Kind__c", "Kind", "combobox"),
        f("Description", "Description", "textarea", { filterable: false }), f("Secret__c", "Secret", "encryptedstring"), f("Status", "Status", "picklist"),
        f("Count__c", "Count", "double"), f("Day__c", "Day", "date"), f("ContactId", "Contact", "reference"), f("Flag__c", "Flag", "boolean"),
        f("Gone__c", "Gone", "string", { deprecatedAndHidden: true }), f("CreatedDate", "Created", "datetime", { filterable: false })],
    };
    const i = objectInfo(d);
    assert.deepEqual(i.fields.map((x) => x.name), ["CaseNumber", "SuppliedPhone", "Kind__c", "Ref__c", "Site__c"]);
    assert.deepEqual([...defaultTicked(i)], ["CaseNumber", "SuppliedPhone"]);
    assert.deepEqual(i.fields.filter((x) => x.formula).map((x) => x.name), ["Ref__c"]);
    assert.deepEqual([i.nameField.name, i.hasCreated, i.canDate], ["CaseNumber", true, false]);
    assert.equal(fieldsLine(i, defaultTicked(i)), "2 of 5 fields searched: Case Number, Web Phone.");
    assert.equal(fieldsLine(i, new Set(i.fields.map((x) => x.name))), "All 5 fields searched.");
    assert.match(fieldsLine(i, new Set()), /^0 of 5 fields searched\. Tick at least one/);
    const twins = objectInfo({ name: "X", fields: [f("A__c", "Code", "string"), f("B__c", "Code", "string")] });
    assert.equal(fieldsLine(twins, new Set(["B__c"])), "1 of 2 fields searched: Code (B__c).");
    assert.equal(objectInfo({ name: "Y", fields: [] }).nameField, null);
  });

  await test("record finder: record-number fields are ticked by default, without the phone rule", () => {
    const i = objectInfo({
      name: "Account", label: "Account",
      fields: [f("Name", "Account Name", "string", { nameField: true }), f("Phone", "Phone", "phone"), f("AccountNumber", "Account Number", "string"),
        f("Ref__c", "Ref", "string", { autoNumber: true }), f("Policy_Number__c", "Policy", "string"), f("Code__c", "Serial number", "string"),
        f("Numbered__c", "Numbered", "string"), f("NumberPlate__c", "Number plate", "string"), f("Title", "Title", "string"),
        f("PhoneNumber__c", "Other", "string"), f("Count_Number__c", "Count", "double")],
    });
    assert.deepEqual([...defaultTicked(i)], ["Name", "PhoneNumber__c", "Phone", "AccountNumber", "Policy_Number__c", "Ref__c", "Code__c"]);
    assert.deepEqual(i.fields.filter((x) => x.phoneLike).map((x) => x.name), ["PhoneNumber__c", "Phone"]);
    const soql = planSearch({ info: i, typed: "555-12", ticked: defaultTicked(i), apiVersion: "68.0" }).queries[0].soql;
    for (const name of ["AccountNumber", "Policy_Number__c", "Ref__c", "Code__c"]) assert.ok(soql.includes(`${name} LIKE '%555-12%'`), name);
    assert.ok(soql.includes("Phone LIKE '%5%5%5%1%2%'"));
    assert.equal(matchValue("555 12", q("555-12"), false), null);
  });

  await test("record finder: the usual objects come first, and typing filters by label or API name", () => {
    const o = (name, label) => ({ name, label });
    const list = orderObjects([o("Zed", "Zed"), o("Case", "Case"), o("ActiveCase__c", "Active Case"), o("Opportunity", "Opportunity"), o("Lead", "Lead"), o("Account", "Account"), o("Contact", "Contact"), o("Apple", "Apple")]);
    assert.deepEqual(list.map((x) => x.name), ["Account", "Contact", "Lead", "Opportunity", "Case", "ActiveCase__c", "Apple", "Zed"]);
    assert.deepEqual(filterObjects(list, "case").map((x) => x.name), ["Case", "ActiveCase__c"]);
    assert.deepEqual(filterObjects(list, "active case").map((x) => x.name), ["ActiveCase__c"]);
    assert.equal(filterObjects(list, "").length, list.length);
  });

  await test("record finder: the object list keeps only objects that can be queried", async () => {
    const out = await readObjects(api(async (address) => ({ ok: true, status: 200, text: async () => JSON.stringify(new URL(address).pathname === "/services/data/" ? [{ version: "68.0" }] : { sobjects: [{ name: "B", label: "B", queryable: true }, { name: "Hidden", label: "H", queryable: false }, { name: "Account", label: "Account", queryable: true }] }) })));
    assert.deepEqual(out.map((o) => o.name), ["Account", "B"]);
  });

  // ---------- the queries ----------

  await test("record finder: a text search has LIMIT 51, a phone search has none, and Created narrows both", () => {
    const text = plan("smith");
    assert.equal(text.queries.length, 1);
    assert.equal(text.queries[0].soql, "SELECT Id, Name, CreatedDate, Phone, MobilePhone FROM Contact WHERE (Name LIKE '%smith%' OR Phone LIKE '%smith%' OR MobilePhone LIKE '%smith%') LIMIT 51");
    assert.equal(text.queries[0].loose, false);
    const phone = plan("555");
    assert.ok(!/LIMIT/.test(phone.queries[0].soql));
    assert.equal(phone.queries[0].loose, true);
    assert.ok(!/ORDER BY/.test(phone.queries[0].soql + text.queries[0].soql));
    assert.match(plan("a", { date: "year" }).queries[0].soql, /WHERE CreatedDate = THIS_YEAR AND \(.* OR .*\) LIMIT 51$/);
    for (const [date, literal] of [["month", "THIS_MONTH"], ["90", "LAST_N_DAYS:90"], ["lastyear", "LAST_YEAR"]]) assert.ok(plan("a", { date }).queries[0].soql.includes(`CreatedDate = ${literal} AND (`), date);
    assert.ok(!plan("a", { date: "" }).queries[0].soql.includes("CreatedDate ="));
    const undatable = objectInfo({ ...CONTACT, fields: CONTACT.fields.filter((x) => x.name !== "CreatedDate") });
    assert.ok(!planSearch({ info: undatable, typed: "a", ticked: new Set(["Name"]), date: "year", apiVersion: "68.0" }).queries[0].soql.includes("CreatedDate"));
    // a number with no phone-like field chosen is an ordinary text search
    const titles = planSearch({ info, typed: "555", ticked: new Set(["Title"]), apiVersion: "68.0" });
    assert.ok(/LIKE '%555%'\) LIMIT 51$/.test(titles.queries[0].soql));
    assert.throws(() => plan("   "));
    assert.throws(() => planSearch({ info, typed: "a", ticked: new Set(), apiVersion: "68.0" }));
  });

  await test("record finder: very many fields are asked in parts, so none is left out", () => {
    const wide = objectInfo({ name: "Wide__c", label: "Wide", fields: [f("Name", "Name", "string", { nameField: true }), ...Array.from({ length: 700 }, (_, i) => f(`A_rather_long_field_name_${i}__c`, `F ${i}`, i % 7 ? "string" : "phone"))] });
    const all = new Set(wide.fields.map((x) => x.name));
    for (const typed of ["5551234567", "northern"]) {
      const p = planSearch({ info: wide, typed, ticked: all, apiVersion: "68.0" });
      assert.ok(p.queries.length > 1, typed);
      for (const x of p.queries) assert.ok(pathFor("68.0", x.soql).length <= MAX_PATH, `${pathFor("68.0", x.soql).length}`);
      for (const name of all) assert.equal(p.queries.filter((x) => x.soql.includes(`${name} LIKE`)).length, 1, name);
    }
    // a moderate number stays one query
    const some = new Set(wide.fields.slice(0, 40).map((x) => x.name));
    assert.equal(planSearch({ info: wide, typed: "abc", ticked: some, apiVersion: "68.0" }).queries.length, 1);
  });

  await test("record finder: matches from two parts of one search are put together", () => {
    const p = plan("ann");
    const c = createCollector(p);
    c.add([{ Id: "1", Name: "Ann", Email: null }], false);
    c.add([{ Id: "1", Phone: "ann" }, { Id: "2", Phone: "ann" }], false);
    assert.equal(c.size, 2);
    assert.deepEqual(c.rows("Name")[1].matches.map((m) => m.field), ["Name", "Phone"]);
  });

  // ---------- reading ----------

  await test("record finder: 50 results say nothing more, 51 say there are more; all reads are GET", async () => {
    for (const [n, full] of [[0, false], [50, false], [51, true]]) {
      const seen = [];
      const { out, collector } = await searchWith(scripted([{ records: many(1, n) }], seen), plan("person"));
      assert.equal(out.status, "complete");
      assert.equal(collector.full, full, String(n));
      assert.equal(collector.rows("Name").length, Math.min(n, MAX_SHOWN));
      for (const s of seen) assert.deepEqual(Object.keys(s.init), ["headers"], "no method or body is ever set");
    }
  });

  await test("record finder: a phone search follows every page until 51 real matches or the end", async () => {
    const decoy = { Phone: "455-505-1234" };
    const real = { Phone: "(555) 123-4567" };
    // 40 pages of look-alikes, then one real one: found, no cap on pages
    const pages = Array.from({ length: 40 }, (_, i) => ({ records: many(i * 10 + 1, 10, decoy), total: 401, next: `/services/data/v68.0/query/p${i + 1}` }));
    pages.push({ records: many(1000, 1, real), total: 401 });
    const progress = [];
    const far = await searchWith(scripted(pages), plan("555123"), {}, (p) => progress.push(p.checked));
    assert.equal(far.out.status, "complete");
    assert.equal(far.collector.size, 1);
    assert.deepEqual([progress.length, progress.at(-1)], [40, 400]);
    // stops as soon as 51 real matches are in: the third page is never asked for
    const seen = [];
    const early = await searchWith(scripted([
      { records: many(1, 30, real), total: 200, next: "/services/data/v68.0/query/a" },
      { records: many(31, 30, real), total: 200, next: "/services/data/v68.0/query/b" },
      { records: many(61, 30, real), total: 200 },
    ], seen), plan("555123"));
    assert.equal(early.collector.full, true);
    assert.equal(early.collector.rows("Name").length, 50);
    assert.equal(seen.filter((s) => s.address.includes("/query/")).length, 2);
  });

  await test("record finder: a failed or cut-off answer is a failure, and keeps what was found", async () => {
    const real = { Phone: "555-123-4567" };
    const first = { records: many(1, 3, real), total: 9, next: "/services/data/v68.0/query/a" };
    for (const second of [{ fail: "UNKNOWN_EXCEPTION", status: 500 }, { records: [], total: 9, done: false }, { records: many(4, 1, real), total: 9, done: true }]) {
      const { out, collector } = await searchWith(scripted([first, second]), plan("555123"));
      assert.equal(out.status, "failed", JSON.stringify(second).slice(0, 80));
      assert.ok(collector.size >= 3);
    }
    const odd = await searchWith(async (address) => ({ ok: true, status: 200, text: async () => (new URL(address).pathname === "/services/data/" ? "[{\"version\":\"68.0\"}]" : "<html>") }), plan("x"));
    assert.equal(odd.out.status, "failed");
  });

  await test("record finder: Stop asks for nothing more, also when the answer is late or fails", async () => {
    const control = { stop: false };
    const seen = [];
    const base = scripted([{ records: many(1, 3), total: 9, next: "/services/data/v68.0/query/a" }], seen);
    const { out, collector } = await searchWith(base, plan("person"), control, () => { control.stop = true; });
    assert.equal(out.status, "stopped");
    assert.equal(collector.size, 3);
    assert.equal(seen.filter((s) => s.address.includes("/query/")).length, 1);
    const late = { stop: false };
    const fails = scripted([{ fail: "QUERY_TIMEOUT" }]);
    const r = await searchWith(async (a, i) => { if (a.includes("/query/")) late.stop = true; return fails(a, i); }, plan("person"), late);
    assert.equal(r.out.status, "stopped");
  });

  await test("record finder: why a search failed", () => {
    const kind = (errorCode, message = "x", status = 400) => classifyError({ errorCode, message, status }).kind;
    assert.equal(kind("QUERY_TIMEOUT"), "timeout");
    assert.equal(kind("REQUEST_RUNNING_TOO_LONG"), "timeout");
    assert.equal(kind("UNKNOWN_EXCEPTION", "Your query request was running for too long."), "timeout");
    assert.equal(kind("MALFORMED_QUERY"), "refused");
    assert.equal(kind("INVALID_FIELD"), "refused");
    assert.equal(kind("INVALID_QUERY_FILTER_OPERATOR"), "refused");
    assert.equal(kind("QUERY_TOO_COMPLICATED"), "complicated");
    assert.equal(kind("REQUEST_LIMIT_EXCEEDED"), "limit");
    assert.equal(kind("INVALID_SESSION_ID", "x", 401), "session");
    assert.equal(kind(undefined, "Failed to fetch", undefined), "failed");
  });

  await test("record finder: only a finished search can say that nothing was found", () => {
    const base = { label: "Contact", text: "abc", fields: 3, canDate: true, date: "" };
    assert.equal(resultWords("done", base).headline, "No records found in Contact.");
    for (const state of ["searching", "stopped", "timeout", "refused", "failed", "session", "complicated", "limit"]) {
      for (const size of [0, 2]) {
        const words = resultWords(state, { ...base, size });
        assert.ok(!/no records? (found|match)/i.test([words.headline, ...words.notes].join(" ")), state);
        if (state !== "searching") assert.match(words.notes[0], /did not finish/, state);
      }
    }
    assert.equal(resultWords("done", { ...base, size: 1 }).headline, "1 record found in Contact.");
    assert.equal(resultWords("done", { ...base, size: 2 }).headline, "2 records found in Contact.");
    const more = resultWords("done", { ...base, size: 51 });
    assert.equal(more.headline, "More than 50 records match in Contact. Showing 50.");
    assert.match(more.notes[0], /first 50 Salesforce returned, not the newest or the first by name/);
    assert.match(resultWords("done", { ...base, digits: "555" }).notes[1], /without the country code/);
    assert.match(resultWords("timeout", base).notes[1], /“This year”/);
    assert.ok(!narrowerWords({ canDate: true, date: "year" }).includes("“This year”"));
    assert.ok(!narrowerWords({ canDate: false, date: "" }).includes("Created"));
    assert.match(resultWords("done", { ...base, digits: "555" }).notes[1], /without a leading 0 to find numbers stored with a country code/);
  });

  await test("record finder: only a Created choice inside the current one is suggested", () => {
    const offered = (date) => narrowerWords({ canDate: true, date }).match(/choose (.*) under Created/)?.[1] || "";
    assert.equal(offered(""), "“This year” or “This month”");
    assert.equal(offered("90"), "“This month”");
    assert.equal(offered("year"), "“This month”");
    assert.equal(offered("lastyear"), "");
    assert.equal(offered("month"), "");
    assert.equal(narrowerWords({ canDate: true, date: "lastyear" }), "To search less, tick fewer fields or type a longer part of the value.");
    for (const date of ["", "90", "year", "lastyear", "month"]) {
      const note = resultWords("done", { label: "Contact", size: 51, canDate: true, date }).notes[0];
      assert.equal(note.includes("narrow by Created"), ["", "90", "year"].includes(date), `more than 50, ${date}`);
    }
  });

  await test("record finder: a link for every valid Id, and only to a Salesforce host", () => {
    const id = "003000000000001AAA";
    for (const good of [id, id.slice(0, 15)]) assert.equal(recordUrl("example.my.salesforce.com", good), `https://example.my.salesforce.com/${good}`);
    for (const host of ["evil.example.com", "evil.com/x.salesforce.com", "", null]) assert.equal(recordUrl(host, id), null);
    for (const bad of ["../x", `${id}/x`, "", undefined]) assert.equal(recordUrl("example.my.salesforce.com", bad), null);
  });

  await test("record finder: hasPage follows the describe's record page address", () => {
    assert.equal(objectInfo({ name: "ApexClass", urls: { uiDetailTemplate: "https://example.my.salesforce.com/{ID}" }, fields: [] }).hasPage, true);
    for (const urls of [{}, undefined, { sobject: "/services/data/v68.0/sobjects/ListView" }]) {
      assert.equal(objectInfo({ name: "ListView", urls, fields: [] }).hasPage, false);
    }
  });

  await test("record finder: results for an object that may have no record page say so once, whatever the state", () => {
    const base = { label: "List View", text: "a", fields: 2 };
    const says = (state, more) => resultWords(state, { ...base, ...more }).notes.filter((n) => n === "Salesforce may have no record page for List View. If a link shows an error, that is why.").length;
    for (const state of ["searching", "done", "stopped", "timeout", "failed"]) {
      assert.equal(says(state, { size: 2, hasPage: false }), 1, state);
      assert.equal(says(state, { size: 2, hasPage: true }), 0, state);
      assert.equal(says(state, { size: 0, hasPage: false }), 0, `${state}, nothing shown`);
    }
    assert.equal(says("done", { size: 51, hasPage: false }), 1);
  });

  // ---------- the demo ----------

  await test("record finder demo: fields, formats, look-alikes, accents, formulas, dates and more than 50", async () => {
    const org = api(demoFetch("", { now: NOW }));
    const contact = await readObjectInfo(org, "Contact");
    const find = async (object, typed, { tick, date } = {}) => {
      const i = await readObjectInfo(org, object);
      const p = planSearch({ info: i, typed, ticked: tick ? new Set(tick) : defaultTicked(i), date, apiVersion: org.apiVersion });
      const c = createCollector(p);
      assert.equal((await runSearch(org, p, c)).status, "complete");
      return { rows: c.rows(i.nameField?.name), full: c.full };
    };
    assert.ok(!defaultTicked(contact).has("Email"));
    const names = (await find("Contact", "5551234567")).rows.map((r) => r.title.split(" ")[0]);
    assert.deepEqual(names, ["Avery", "Blake", "Casey", "Devon", "Emery", "Finley", "Gray", "Harper", "Indigo"]);
    assert.deepEqual((await find("Contact", "müller")).rows.map((r) => r.title), ["Jürgen Müller"]);
    assert.deepEqual((await find("Contact", "muller")).rows.map((r) => r.title), ["Jurgen Muller"]);
    assert.deepEqual((await find("Contact", "+44 20")).rows.length, 2);
    assert.equal((await find("Case", "555 123")).rows.length, 2);
    assert.deepEqual((await find("Case", "1287")).rows.map((r) => r.title), ["00001287"]);
    const formula = await find("Account", "north", { tick: ["Region_Code__c"] });
    assert.deepEqual(formula.rows.map((r) => r.matches[0].field), ["Region_Code__c"]);
    const lots = await find("Contact", "555 01");
    assert.equal(lots.full, true);
    assert.equal(lots.rows.length, 50);
    assert.ok(60 > DEMO_PAGE, "the demo pages its answers");
    const month = await find("Contact", "caller", { date: "month" });
    assert.ok(month.rows.length > 0 && month.rows.length < 50);
    assert.ok(month.rows.every((r) => r.record.CreatedDate.startsWith("2027-06")));
    assert.ok((await find("Contact", "caller", { date: "lastyear" })).rows.every((r) => r.record.CreatedDate.startsWith("2026")));
    assert.ok((await readObjectInfo(org, "ContentDocumentLink")).fields.length === 0);
    assert.deepEqual([contact.hasPage, (await readObjectInfo(org, "ListView")).hasPage], [true, false], "the demo has both cases");
    assert.equal((await find("ListView", "open")).rows.length, 2);
    assert.deepEqual(demoSelect("SELECT Id FROM Contact WHERE (Description LIKE '%a%')", { Contact: [] }).error[0], "INVALID_FIELD");
    assert.equal(DEMO_CASES.length, 7);
  });

  // ---------- the page ----------

  const script = pathToFileURL(ext("tools", "record-finder", "record-finder.js")).href;
  const tags = (nodes, tag) => nodes.filter((n) => n.tagName === tag);
  const pick = async ({ $, all }, label) => {
    await waitFor(() => $("#objectCount").textContent !== "", "for the objects");
    $("#object").value = label;
    $("#object").fire("input");
    tags(all("#objectList"), "LI")[0].fire("mousedown");
    await waitFor(() => $("#fieldLine").textContent !== "" || $("#fieldsNote").className.includes("warn"), `for the fields of ${label}`);
  };
  const searchFor = ({ $ }, typed) => {
    $("#text").value = typed;
    $("#text").fire("input");
    $("#text").fire("keydown", { key: "Enter" });
  };
  const settle = ({ $ }) => waitFor(() => $("#results").hidden === false && $("#results").dataset.state !== "searching", "for the answer");
  const everything = ({ $ }) => ["#answer", "#answerNotes", "#slow", "#tableWrap", "#next"].map((s) => $(s).textContent).join(" ");

  await test("record finder page: pick, type, Enter; the table says why each row matched; changes clear the answer", async () => {
    await wholePage(script, "?demo=1", async (page) => {
      const { $, all } = page;
      await pick(page, "Contact");
      assert.equal($("#objectCount").textContent, "5 objects");
      assert.match($("#fieldLine").textContent, /^7 of \d+ fields searched: Full Name, Assistant Phone, /);
      assert.equal($("#search").disabled, true);
      assert.equal($("#why").textContent, "Type part of a value.");
      searchFor(page, "555-123");
      await settle(page);
      assert.equal($("#results").dataset.state, "done");
      assert.equal($("#answer").textContent, "9 records found in Contact.");
      const table = all("#tableWrap");
      assert.equal(tags(table, "TR").length, 10);
      assert.equal(tags(table, "A").length, 0, "no links in the demo");
      assert.ok(tags(table, "MARK").some((m) => m.textContent === "555) 123"));
      assert.match($("#tableWrap").textContent, /Business Phone: \(555\) 123-4567/);
      // typing, ticking and the date each take the old answer away
      $("#text").fire("input");
      assert.equal($("#results").hidden, true);
      assert.equal($("#tableWrap").textContent, "");
      $("#search").fire("click");
      await settle(page);
      $("#date").fire("change");
      assert.equal($("#results").hidden, true);
      $("#search").fire("click");
      await settle(page);
      $("#tickAll").fire("click");
      assert.equal($("#results").hidden, true);
      assert.match($("#fieldLine").textContent, /^All \d+ fields searched\.$/);
      tags(all("#fieldList"), "INPUT").forEach((box) => { box.checked = false; box.fire("change"); });
      assert.equal($("#search").disabled, true);
      assert.equal($("#why").textContent, "Tick at least one field.");
      $("#tickDefault").fire("click");
      searchFor(page, "zzz-nothing");
      await settle(page);
      assert.equal($("#results").dataset.state, "none");
      assert.equal($("#answer").textContent, "No records found in Contact.");
      searchFor(page, "555 01");
      await settle(page);
      assert.equal($("#results").dataset.state, "more");
      assert.equal(tags(all("#tableWrap"), "TR").length, 51);
      await pick(page, "Account");
      assert.equal($("#results").hidden, true, "another object takes the answer away");
      await pick(page, "Content Document Link");
      assert.match($("#fieldsNote").textContent, /has no text or phone fields/);
      assert.equal($("#search").disabled, true);
      await pick(page, "List View");
      searchFor(page, "open");
      await settle(page);
      assert.equal($("#answer").textContent, "2 records found in List View.");
      assert.equal($("#answerNotes").textContent, "Salesforce may have no record page for List View. If a link shows an error, that is why.");
      assert.equal(tags(all("#tableWrap"), "A").length, 0, "no links in the demo");
    });
  });

  await test("record finder page: a timeout offers this year, and it works", async () => {
    await wholePage(script, "?demo=1&case=timeout", async (page) => {
      const { $, all } = page;
      await pick(page, "Contact");
      searchFor(page, "caller");
      await settle(page);
      assert.equal($("#results").dataset.state, "timeout");
      assert.match(everything(page), /took too long/);
      assert.ok(!/no records found/i.test(everything(page)));
      assert.match($("#tech").textContent, /^QUERY_TIMEOUT: /);
      const button = tags(all("#next"), "BUTTON")[0];
      assert.equal(button.textContent, "Search records created this year");
      button.fire("click");
      await settle(page);
      assert.equal($("#date").value, "year");
      assert.equal($("#results").dataset.state, "done");
    });
  });

  await test("record finder page: a later page that fails keeps the matches, and never reads as no records", async () => {
    await wholePage(script, "?demo=1&case=page-failed", async (page) => {
      const { $, all } = page;
      await pick(page, "Contact");
      searchFor(page, "555 01");
      await settle(page);
      assert.equal($("#results").dataset.state, "failed");
      assert.match(everything(page), /The search did not finish/);
      assert.ok(!/no records found/i.test(everything(page)));
      const kept = tags(all("#tableWrap"), "TR").length - 1; // the first page's real matches
      assert.ok(kept > 0 && kept <= DEMO_PAGE, String(kept));
    });
  });

  await test("record finder page: the still-searching line, then Stop keeps the matches; a late answer draws nothing", async () => {
    await wholePage(script, "?demo=1&case=slow&slowms=5&wait=60", async (page) => {
      const { $, all } = page;
      await pick(page, "Contact");
      searchFor(page, "555 01");
      await waitFor(() => $("#slow").textContent !== "", "for the slow line");
      assert.match($("#slow").textContent, /^Still searching\..*2 minutes.*This year/);
      assert.equal($("#stop").hidden, false);
      assert.equal($("#search").disabled, true);
      $("#stop").fire("click");
      assert.equal($("#results").dataset.state, "stopped");
      assert.equal($("#stop").hidden, true);
      assert.match(everything(page), /did not finish/);
      assert.ok(!/no records found/i.test(everything(page)));
      const rows = tags(all("#tableWrap"), "TR").length;
      assert.ok(rows > 1 && rows <= DEMO_PAGE + 1, String(rows)); // the first page's real matches
      await new Promise((r) => setTimeout(r, 100));
      assert.equal($("#results").dataset.state, "stopped");
      assert.equal(tags(all("#tableWrap"), "TR").length, rows);
      // a new search while one is running: only the newest draws
      searchFor(page, "caller");
      searchFor(page, "zzz-nothing");
      await settle(page);
      assert.equal($("#answer").textContent, "No records found in Contact.");
      await new Promise((r) => setTimeout(r, 100));
      assert.equal($("#answer").textContent, "No records found in Contact.");
    });
  });

  await test("record finder page: refused, unreadable fields and unreadable object list are each named", async () => {
    await wholePage(script, "?demo=1&case=refused", async (page) => {
      await pick(page, "Contact");
      searchFor(page, "a");
      await settle(page);
      assert.equal(page.$("#results").dataset.state, "refused");
      assert.match(page.$("#answer").textContent, /does not allow searching this object/);
      assert.match(page.$("#tech").textContent, /^MALFORMED_QUERY: /);
    });
    await wholePage(script, "?demo=1&case=describe-failed", async (page) => {
      await pick(page, "Case");
      assert.match(page.$("#fieldsNote").textContent, /The fields of Case could not be read/);
      assert.match(page.$("#fieldsNote").textContent, /The describe did not answer/);
      assert.equal(page.$("#search").disabled, true);
    });
    await wholePage(script, "?demo=1&case=objects-failed", async ({ $ }) => {
      await waitFor(() => $("#error").textContent !== "", "for the error");
      assert.match($("#error").textContent, /The list of objects could not be read/);
      assert.equal($("#object").placeholder, "Objects could not be read");
    });
  });

  await test("record finder page: with a Salesforce host, every result is a link in a new tab, with a note when there may be no page", async () => {
    const host = "example.my.salesforce.com";
    const saved = globalThis.fetch;
    const answers = demoFetch("");
    const seen = [];
    try {
      globalThis.fetch = async (address, init) => {
        seen.push(init);
        const url = new URL(address);
        if ((url.searchParams.get("q") || "").includes("FROM Organization")) return { ok: true, status: 200, text: async () => JSON.stringify({ totalSize: 1, done: true, records: [{ Id: "00D000000000001AAA", Name: "Sample" }] }) };
        return answers(address.replace("/sf/services", "/services"));
      };
      await wholePage(script, `?dev=1&host=${host}`, async (page) => {
        await pick(page, "Contact");
        searchFor(page, "avery");
        await settle(page);
        const link = tags(page.all("#tableWrap"), "A")[0];
        assert.match(link.getAttribute("href"), new RegExp(`^https://${host}/003[0-9A-Z]{15}$`));
        assert.equal(link.getAttribute("target"), "_blank");
        assert.equal(link.getAttribute("rel"), "noopener noreferrer");
        assert.equal(link.textContent, "Avery Stone");
        assert.ok(!page.$("#answerNotes").textContent.includes("record page"));
        await pick(page, "List View");
        searchFor(page, "open");
        await settle(page);
        const views = tags(page.all("#tableWrap"), "A");
        assert.deepEqual(views.map((a) => a.textContent), ["All Open Cases", "My Open Cases"], "linked even without a record page address");
        for (const a of views) {
          assert.match(a.getAttribute("href"), new RegExp(`^https://${host}/00B[0-9A-Z]{15}$`));
          assert.equal(a.getAttribute("target"), "_blank");
          assert.equal(a.getAttribute("rel"), "noopener noreferrer");
        }
        assert.equal(page.$("#answerNotes").textContent.split("no record page").length, 2, "said once");
      });
      for (const init of seen) assert.ok(!init?.method && !init?.body, "only GET");
    } finally {
      globalThis.fetch = saved;
    }
  });

  await test("record finder: registered before All fields of this record; files have the licence and stay read-only", () => {
    const tool = TOOLS.find((t) => t.id === "record-finder");
    assert.equal(tool.title, "Record Finder");
    assert.equal(tool.section, "setup");
    assert.equal(tool.group, undefined);
    const ids = TOOLS.map((t) => t.id);
    assert.equal(ids.indexOf("record-finder"), ids.indexOf("record-fields") - 1);
    assert.equal(FEEDBACK_TOOLS.recordfinder, "Record Finder (extension)");
    for (const file of readdirSync(ext("tools", "record-finder"))) {
      const text = read("tools", "record-finder", file);
      assert.ok(text.split("\n").slice(0, 3).join("\n").includes("Copyright (c) 2026 Sean R Fulton"), file);
      assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|localStorage|chrome\.storage|readMetadata|org-write|method:/.test(text), file);
      for (const m of text.matchAll(/from "([^"]+)"/g)) assert.ok(/^(\.\/|\.\.\/\.\.\/shared\/)/.test(m[1]), `${file} imports ${m[1]}`);
    }
    assert.ok(!/\b(document|window|fetch|location|chrome|navigator)\b\s*[.(]/.test(read("tools", "record-finder", "record-finder-logic.js")), "the search rules touch no browser");
    assert.ok(read("tools", "record-finder", "record-finder.html").startsWith("<!doctype html>"));
  });
}

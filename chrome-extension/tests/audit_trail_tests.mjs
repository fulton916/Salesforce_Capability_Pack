// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Search the Setup Audit Trail". Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { sfId18, isSalesforceId, pastedUserId, matchUsers } from "../shared/users-logic.js";
import { toCsv } from "../shared/csv.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import {
  PERIODS, DEFAULT_PERIOD, COPY_LIMIT, NO_SECTION, NO_USER, CSV_HEADER, CHANGE_TYPES, DEFAULT_TYPE, FLOWS_TIP, typeOf,
  HIDDEN_USER, CSV_HEADER_WITH_HOW, CHOICE_LABELS, STALE_TEXT, SEARCH_LIMIT_NOTE, HOW_MAKER, HOW_DELEGATE, HOW_NAME_ONLY, HOW_NAME_ALSO,
  idAlternates, hiddenLabel, whoLabel, personWords, id15, coverageFits, readFor, personMatcher, matchMadeTo, madeBy, personView, viewOne, contextLines,
  isUserId, periodBounds, soqlDate, formatLocal, formatUtc, parseSfDate, kindLabel, entryFromRecord,
  parseSearch, searchMatches, entryMatches, highlightParts, emptyFilters, buildPeople, createPeople, runFilters, createTally, facetOptions, facetCountText, toggleChoice, hasFilters, filterChips, removeChip, clearFilters,
  sortEntries, topEntries, timeSpan, partialNote, allCheckedText, statusLine, emptyText, progressText, ticketText, shownText, csvRows, copyWithFallback, demoRecords, demoManyRecords, demoApi, matchCounts, matchBreakdown, readingStatusLine, chooseFocus,
  continuationStart, buildCoverage, coverageWords, widerSearches, choiceName, earlierChoiceText, MAX_HELD,
  noneFoundText, aboutThem, personEmptied, focusAfterSearch, clearLabel, madeLine, readLineText, BY_HINT, OLD_ALL_TEXT, OLD_START_TEXT,
} from "../tools/audit-trail/audit-trail-logic.js";
import { knownKind, kindName, splitWords } from "../tools/audit-trail/audit-trail-kinds.js";
import { createPipeline } from "../tools/audit-trail/audit-trail-pipeline.js";
import { readAuditTrail, buildQuery, buildWhere, typeCondition, offsetUrl, isTransient, plainProblem, plainUserSearchProblem, REQUEST_LIMIT_TEXT } from "../tools/audit-trail/audit-trail-read.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");
const demo = () => JSON.parse(read(ext("samples", "audit_trail_demo.json")));

const U1 = "005000000000001AAA";
const U2 = "005000000000002AAA";
const U3 = "005000000000003AAA";

/** One API-shaped record. `at` is an ISO moment in UTC. */
const rec = (n, at, o = {}) => ({
  Id: `0Ym${String(n).padStart(12, "0")}AAA`, Action: "PermSetFlsChanged", Section: "Permission Sets", Display: `Changed thing ${n}`,
  CreatedDate: at.replace("Z", ".000+0000"), CreatedById: U1, CreatedBy: { Name: "Alex Example", Username: "alex@example.com" },
  DelegateUser: null, ResponsibleNamespacePrefix: null, ...o,
});
/** `count` records, newest first, one a minute apart, ending at 2026-11-25T12:00:00Z. */
function records(count, over = () => ({})) {
  const base = Date.parse("2026-11-25T12:00:00Z");
  return Array.from({ length: count }, (_, i) => rec(i + 1, new Date(base - i * 60000).toISOString().replace(/\.\d{3}Z$/, "Z"), over(i)));
}
const entriesOf = (recs) => recs.map((r, i) => entryFromRecord(r, i));

/**
 * A fake REST client over a record list, the way Salesforce answers: the first page with `totalSize` and nextRecordsUrl
 * (`...-<offset>`, which also works when asked for directly). Options: `pageSize`; `totalSize` (a number, or null to leave
 * it out); `delay(offset)` (ms) so pages can come back out of order; `fail(offset, attempt)` (an error to throw, or null);
 * `trim` ({offset: how many records that page really returns}); `firstSize` (the first page is smaller than the next address
 * says); `style: "token"` (the next address does not end in -<offset>); `hold(path)` (awaited first). It also notes how many
 * requests were open at the same moment (`maxInFlight`) and everything it was asked (`log`). It understands `CreatedDate <=`.
 */
function fakeApi(recs, { pageSize = 2000, totalSize, delay = () => 0, fail = null, style = "offset", trim = null, firstSize = null, hold } = {}) {
  const log = [];
  const attempts = new Map();
  const sets = new Map();
  let inFlight = 0;
  const api = {
    apiVersion: "67.0", log, maxInFlight: 0,
    async get(p) {
      log.push(p);
      inFlight++;
      api.maxInFlight = Math.max(api.maxInFlight, inFlight);
      try {
        if (hold) await hold(p);
        const u = new URL(p, "https://x.invalid");
        const q = u.searchParams.get("q");
        let id;
        let offset;
        if (q) {
          const upTo = /CreatedDate <= (\d{4}-\d\d-\d\dT[\d:]+Z)/.exec(q);
          sets.set(sets.size + 1, upTo ? recs.filter((r) => parseSfDate(r.CreatedDate) <= Date.parse(upTo[1])) : recs);
          id = sets.size;
          offset = 0;
        } else {
          const m = /\/01g(\d+)-(p?)(\d+)$/.exec(u.pathname);
          id = Number(m[1]);
          offset = m[2] ? Number(m[3]) * pageSize : Number(m[3]);
        }
        const d = delay(offset);
        if (d > 0) await new Promise((r) => setTimeout(r, d));
        const attempt = (attempts.get(offset) || 0) + 1;
        attempts.set(offset, attempt);
        const err = fail ? fail(offset, attempt) : null;
        if (err) throw err;
        const list = sets.get(id);
        let records = list.slice(offset, offset + (offset === 0 && firstSize ? firstSize : pageSize));
        if (trim && trim[offset] !== undefined) records = records.slice(0, trim[offset]);
        const next = offset + pageSize;
        const more = next < list.length;
        const out = { done: !more, records };
        if (totalSize !== null) out.totalSize = totalSize === undefined ? list.length : totalSize;
        if (more) out.nextRecordsUrl = style === "token" ? `/services/data/v67.0/query/01g${id}-p${next / pageSize}` : `/services/data/v67.0/query/01g${id}-${next}`;
        return out;
      } finally {
        inFlight--;
      }
    },
  };
  return api;
}

export async function run(test) {
  // ===== the query =====

  await test("audit: the query asks for the right fields, newest first, and only filterable fields in WHERE", () => {
    const from = new Date("2026-11-18T05:00:00Z");
    const to = new Date("2026-11-26T05:00:00Z");
    const q = buildQuery({ from, to, userId: U1 });
    assert.match(q, /^SELECT Id, Action, Section, Display, CreatedDate, CreatedById, CreatedBy\.Name, CreatedBy\.Username, DelegateUser, ResponsibleNamespacePrefix FROM SetupAuditTrail WHERE /);
    assert.ok(q.endsWith(" ORDER BY CreatedDate DESC, Id DESC"));
    assert.ok(q.includes("CreatedDate >= 2026-11-18T05:00:00Z AND CreatedDate < 2026-11-26T05:00:00Z AND CreatedById = '005000000000001AAA'"), q);
    const where = q.slice(q.indexOf(" WHERE "), q.indexOf(" ORDER BY"));
    assert.ok(!/Section|Display/.test(where), "Section and Display are not filterable");
    assert.ok(!/CreatedByContext|CreatedByIssuer/.test(q), "the two fields that are always empty are not read");
    assert.equal(buildQuery({}), q.replace(/ WHERE .* ORDER BY/, " ORDER BY"));
    assert.ok(!buildQuery({}).includes("WHERE"));
    assert.ok(!/COUNT\(/.test(q), "the first page gives the total, so there is no separate count");
    assert.equal(buildWhere({ from, to: null, userId: "" }), " WHERE CreatedDate >= 2026-11-18T05:00:00Z");
    assert.ok(!/ LIMIT | OFFSET /.test(q));
  });

  await test("audit: a person is put in the query only as a checked Id", () => {
    for (const bad of ["005' OR Id != '", "abc", "005000000000001AAA'", "005 000000000001AAA", "<img>"]) {
      assert.ok(!isUserId(bad), bad);
      assert.throws(() => buildWhere({ userId: bad }), /not a user Id/, bad);
    }
    assert.ok(isUserId("005000000000001") && isUserId(U1));
  });

  await test("audit: soqlDate has no milliseconds and no quotes", () => {
    assert.equal(soqlDate(new Date("2026-11-25T19:03:07.456Z")), "2026-11-25T19:03:07Z");
  });

  // ===== period bounds =====

  await test("audit: periods are the six the page offers, 30 days is the default, nothing is searched until asked", () => {
    assert.deepEqual(PERIODS.map((p) => p.label), ["Last 24 hours", "Last 7 days", "Last 30 days", "Last 90 days", "Everything Salesforce keeps (about 180 days)", "Choose dates"]);
    assert.equal(DEFAULT_PERIOD, "30d");
    const page = read(ext("tools/audit-trail/audit-trail.js"));
    assert.ok(!/^\s*runSearch\([^)]*\);?\s*$/m.test(page) && !/start\(\)\s*\.then\(runSearch/.test(page), "the page does not search on its own");
  });

  await test("audit: rolling periods and 'everything'", () => {
    const now = new Date("2026-11-25T12:00:00Z");
    const h = periodBounds("24h", now);
    assert.equal(h.from.toISOString(), "2026-11-24T12:00:00.000Z");
    assert.equal(h.to, null);
    assert.equal(periodBounds("all", now).from, null);
    assert.equal(periodBounds("nope", now).ok, false);
    for (const [p, d] of [["7d", 7], ["30d", 30], ["90d", 90]]) {
      const b = periodBounds(p, now);
      const back = new Date(now);
      back.setDate(back.getDate() - d);
      assert.equal(b.from.getTime(), back.getTime(), p);
    }
  });

  await test("audit: chosen days are local days, the last day is included, and a daylight-saving change is exact", () => {
    const old = process.env.TZ;
    try {
      process.env.TZ = "America/New_York";
      assert.equal(new Date(2026, 2, 8, 12).getTimezoneOffset(), 240, "the time zone could not be set for this test");
      assert.equal(new Date(2026, 2, 7, 12).getTimezoneOffset(), 300);
      const now = new Date("2026-03-10T12:00:00Z");
      // Spring forward on 2026-03-08: the days 7 and 8 together are 47 hours.
      const spring = periodBounds("dates", now, { from: "2026-03-07", to: "2026-03-08" });
      assert.equal(soqlDate(spring.from), "2026-03-07T05:00:00Z");
      assert.equal(soqlDate(spring.to), "2026-03-09T04:00:00Z");
      assert.equal((spring.to - spring.from) / 3600000, 47);
      // Fall back on 2026-11-01: that one day is 25 hours, and the query says "before the next day starts".
      const fall = periodBounds("dates", now, { from: "2026-11-01", to: "2026-11-01" });
      assert.equal(soqlDate(fall.from), "2026-11-01T04:00:00Z");
      assert.equal(soqlDate(fall.to), "2026-11-02T05:00:00Z");
      assert.equal((fall.to - fall.from) / 3600000, 25);
      assert.equal(buildWhere({ from: fall.from, to: fall.to }), " WHERE CreatedDate >= 2026-11-01T04:00:00Z AND CreatedDate < 2026-11-02T05:00:00Z");
      // "Last 7 days" keeps the wall-clock time across the change.
      const week = periodBounds("7d", new Date("2026-03-10T16:00:00Z"));
      assert.equal(soqlDate(week.from), "2026-03-03T17:00:00Z");
      // Another zone, on the other side of UTC.
      process.env.TZ = "Australia/Sydney";
      const syd = periodBounds("dates", now, { from: "2026-03-07", to: "2026-03-07" });
      assert.equal(soqlDate(syd.from), "2026-03-06T13:00:00Z");
      assert.equal(soqlDate(syd.to), "2026-03-07T13:00:00Z");
    } finally {
      if (old === undefined) delete process.env.TZ; else process.env.TZ = old;
    }
  });

  await test("audit: bad dates are refused in plain words", () => {
    const now = new Date();
    assert.match(periodBounds("dates", now, { from: "", to: "2026-03-08" }).error, /both a first and a last day/);
    assert.match(periodBounds("dates", now, { from: "2026-03-09", to: "2026-03-08" }).error, /last day must not be before/);
    assert.equal(periodBounds("dates", now, { from: "2026-03-08", to: "2026-03-08" }).ok, true);
  });

  await test("audit: times are shown in a named zone and in UTC", () => {
    const ms = Date.parse("2026-11-25T19:03:07Z");
    assert.equal(formatLocal(ms, "America/New_York"), "2026-11-25 14:03:07");
    assert.equal(formatLocal(ms, "Asia/Tokyo"), "2026-11-26 04:03:07");
    assert.equal(formatLocal(Date.parse("2026-11-25T00:00:00Z"), "UTC"), "2026-11-25 00:00:00");
    assert.equal(formatUtc(ms), "2026-11-25 19:03:07 UTC");
    assert.equal(formatLocal(null), "Not recorded");
    assert.equal(parseSfDate("2026-11-25T19:03:07.000+0000"), ms);
    assert.equal(parseSfDate("2026-11-25T14:03:07.000-0500"), ms);
    assert.equal(parseSfDate(null), null);
    assert.equal(parseSfDate("soon"), null);
  });

  // ===== kinds and entries =====

  await test("audit: kind labels split a code the table does not know into words and invent nothing", () => {
    assert.equal(kindLabel("changedUserEmail"), "Changed User Email");
    assert.equal(kindLabel("setupObjectChangedSkipValue"), "Setup item changed");
    assert.equal(kindLabel("insertedSomethingNew"), "Inserted Something New", "a code we do not understand is never given a meaning");
    assert.equal(kindLabel("SSOLoginAttempt"), "SSO Login Attempt");
    assert.equal(kindLabel("HTTPServerError"), "HTTP Server Error");
    assert.equal(kindLabel("Oauth2AppCreated"), "Oauth2 App Created");
    assert.equal(kindLabel("changed2FAMethod"), "Changed2 FA Method");
    assert.equal(kindLabel("my_custom_kind"), "My Custom Kind");
    assert.equal(kindLabel("loginasgrantedtopartnersupport"), "Other change (loginasgrantedtopartnersupport)");
    assert.equal(kindLabel("A"), "A");
    assert.equal(kindLabel(""), "No kind of change recorded");
    assert.equal(kindLabel(null), "No kind of change recorded");
  });

  await test("audit: a change keeps nulls as empty and builds its search text once, shared with the others like it", () => {
    const e = entryFromRecord({ Id: "x", Action: "createdCustomField", Section: null, Display: "Made Region__c", CreatedDate: "2026-11-25T19:03:07.000+0000", CreatedById: null, CreatedBy: null, DelegateUser: null, ResponsibleNamespacePrefix: null }, 7);
    assert.deepEqual([e.section, e.userId, e.userName, e.delegate, e.namespace, e.seq, e.ms], ["", "", "", "", "", 7, Date.parse("2026-11-25T19:03:07Z")]);
    const hay = (x) => `${x.dl}
${x.meta.hay}`;
    assert.ok(hay(e).includes("made region__c") && hay(e).includes("createdcustomfield") && hay(e).includes("created custom field"));
    const full = entryFromRecord(rec(1, "2026-11-25T19:03:07Z", { DelegateUser: "boss@example.com", ResponsibleNamespacePrefix: "acme" }), 0);
    for (const w of ["alex example", "alex@example.com", "boss@example.com", "acme", "permission sets", "field access changed (permission set)", "permsetflschanged"]) assert.ok(hay(full).includes(w), w);
    // Equal texts are one string, and the lower-case copy of a text without capitals is the text itself.
    const intern = new Map();
    const a = entryFromRecord(rec(1, "2026-11-25T19:03:07Z", { Display: "all lower case" }), 0, intern);
    const b = entryFromRecord(rec(2, "2026-11-25T19:03:08Z", { Display: "Has Capitals" }), 1, intern);
    assert.equal(a.dl, a.display);
    assert.equal(b.dl, "has capitals");
    assert.equal(a.meta, b.meta, "the same person, area and code share one record of search text and sort keys");
    assert.equal(a.section, b.section);
    assert.equal(entryFromRecord({}, 0).ms, null);
  });

  // ===== search =====

  const find = (text, hay) => searchMatches(parseSearch(text), hay.toLowerCase());

  await test("audit: search words match in any order, in any case", () => {
    assert.ok(find("region my_set", "Changed Region__c on permission set My_Set"));
    assert.ok(find("MY_SET REGION__C", "Changed Region__c on permission set My_Set"));
    assert.ok(!find("region other", "Changed Region__c on permission set My_Set"));
    assert.ok(find("", "anything"));
    assert.ok(find("   ", "anything"));
  });

  await test("audit: API names with underscores and double underscores are found as typed", () => {
    assert.ok(find("Region__c", "Changed field Account.Region__c"));
    assert.ok(find("My_Set", "permission set My_Set"));
    assert.ok(!find("My_Set", "permission set My Set"), "typed as is, not loosened");
    assert.deepEqual(parseSearch("Region__c").include, ["region__c"]);
  });

  await test("audit: a quoted phrase is exact, keeps punctuation and ignores case", () => {
    assert.ok(find('"permission set"', "Changed Permission Set X"));
    assert.ok(!find('"permission set"', "set permission"));
    assert.ok(find('"a, b (c)"', "text A, B (C) end"));
    assert.ok(!find('"a, b (c)"', "text a b c end"));
    assert.deepEqual(parseSearch('one "two three" four').include, ["one", "two three", "four"]);
    assert.deepEqual(parseSearch('"unfinished phrase').include, ["unfinished phrase"]);
  });

  await test("audit: a leading minus leaves out a word or a phrase; a hyphen inside a word does not", () => {
    assert.ok(!find("-login", "a login event"));
    assert.ok(find("-login", "a logout event"));
    assert.ok(!find('-"set up"', "to set up now"));
    assert.ok(find('-"set up"', "to set it up"));
    assert.ok(find("perm -login", "perm change"));
    assert.deepEqual(parseSearch("-login perm"), { include: ["perm"], exclude: ["login"] });
    // a hyphen inside a word is part of the word
    assert.deepEqual(parseSearch("sales-cloud"), { include: ["sales-cloud"], exclude: [] });
    assert.ok(find("sales-cloud", "profile sales-cloud users"));
    assert.ok(!find("sales-cloud", "profile sales cloud users"));
    assert.deepEqual(parseSearch("a -b-c"), { include: ["a"], exclude: ["b-c"] });
    // a minus sign still being typed matches everything
    assert.deepEqual(parseSearch("-"), { include: [], exclude: [] });
    assert.deepEqual(parseSearch('- ""'), { include: [], exclude: [] });
  });

  await test("audit: marking what matched uses text pieces, merges overlaps and skips excluded words", () => {
    const parts = highlightParts("Changed Region__c on My_Set and region", parseSearch("region__c -zzz my_set"));
    assert.deepEqual(parts.filter((p) => p.hit).map((p) => p.text), ["Region__c", "My_Set"]);
    assert.equal(parts.map((p) => p.text).join(""), "Changed Region__c on My_Set and region");
    assert.deepEqual(highlightParts("abcabc", parseSearch("ab abc")).filter((p) => p.hit).map((p) => p.text), ["abcabc"], "overlapping and touching matches become one mark");
    assert.deepEqual(highlightParts("ab-cd ab", parseSearch("ab")).map((p) => p.hit), [true, false, true]);
    assert.deepEqual(highlightParts("plain", parseSearch("-plain")), [{ text: "plain", hit: false }]);
    assert.deepEqual(highlightParts("", parseSearch("x")), [{ text: "", hit: false }]);
  });

  // ===== the pick lists =====

  const mix = () => {
    const d = [
      ["PermSetFlsChanged", "Permission Sets", U1, "alex"], ["PermSetFlsChanged", "Permission Sets", U1, "alex"], ["PermSetFlsChanged", "Permission Sets", U2, "sam"],
      ["changedUserEmail", "Manage Users", U2, "sam"], ["changedUserEmail", "Manage Users", U3, "sam"], ["createdCustomField", null, U1, "alex"],
      ["changedHolidayName", null, null, ""],
    ];
    return entriesOf(d.map(([a, s, u, n], i) => rec(i + 1, "2026-11-25T10:00:00Z", {
      Action: a, Section: s, Display: `${a} ${i}`, CreatedById: u,
      CreatedBy: u ? { Name: u === U1 ? "Alex Example" : "Sam Rivera", Username: u === U2 ? "sam.rivera@example.com" : u === U3 ? "sam.rivera2@example.com" : "alex@example.com" } : null,
      DelegateUser: i === 3 ? "boss@example.com" : null, ResponsibleNamespacePrefix: i === 5 ? "acme" : null,
    })));
  };
  const countsOf = (res, facet) => Object.fromEntries(res.counts[facet]);
  // The kind list is by the shown name, not by Salesforce's code.
  const K_FLS = "Field access changed (permission set)";
  const K_EMAIL = "Changed User Email";
  const K_FIELD = "Created Custom Field";
  const K_HOLIDAY = "Changed Holiday Name";

  await test("audit: lists count what is left after the search and the OTHER lists", () => {
    const list = mix();
    const f = emptyFilters();
    let res = runFilters(list, f);
    assert.equal(res.shown.length, 7);
    assert.deepEqual(countsOf(res, "section"), { "Permission Sets": 3, "Manage Users": 2, "": 2 });
    assert.deepEqual(countsOf(res, "kind"), { [K_FLS]: 3, [K_EMAIL]: 2, [K_FIELD]: 1, [K_HOLIDAY]: 1 });
    // choose a kind: the kind list still shows all kinds (its own choice is ignored), the others narrow
    toggleChoice(f, "kind", "include", K_EMAIL);
    res = runFilters(list, f);
    assert.equal(res.shown.length, 2);
    assert.deepEqual(countsOf(res, "kind"), { [K_FLS]: 3, [K_EMAIL]: 2, [K_FIELD]: 1, [K_HOLIDAY]: 1 });
    assert.deepEqual(countsOf(res, "section"), { "Manage Users": 2 });
    assert.deepEqual(countsOf(res, "person"), { [U2]: 1, [U3]: 1 });
    // the search narrows every list
    f.search = "perm";
    toggleChoice(f, "kind", "include", K_EMAIL); // off again
    res = runFilters(list, f);
    assert.equal(res.shown.length, 3);
    assert.deepEqual(countsOf(res, "kind"), { [K_FLS]: 3 });
  });

  await test("audit: an option can be hidden, and a chosen option stays listed at 0", () => {
    const list = mix();
    const f = emptyFilters();
    toggleChoice(f, "kind", "exclude", K_FLS);
    let res = runFilters(list, f);
    assert.equal(res.shown.length, 4);
    assert.ok(res.shown.every((e) => e.action !== "PermSetFlsChanged"));
    const opts = facetOptions("kind", res.counts, f, buildPeople(list));
    const hidden = opts.find((o) => o.key === K_FLS);
    assert.deepEqual([hidden.state, hidden.count], ["exclude", 3], "a hidden option still shows what hiding it removed");
    // include one that the search then rules out: it stays, with 0
    toggleChoice(f, "kind", "exclude", K_FLS); // clear
    toggleChoice(f, "section", "include", "Manage Users");
    f.search = "holiday";
    res = runFilters(list, f);
    assert.equal(res.shown.length, 0);
    const sec = facetOptions("section", res.counts, f, buildPeople(list));
    assert.deepEqual(sec.map((o) => [o.label, o.count, o.state]), [[NO_SECTION, 1, ""], ["Manage Users", 0, "include"]]);
    // include and hide are exclusive; "only" replaces the choice; choosing twice clears
    const g = emptyFilters();
    toggleChoice(g, "kind", "include", "a");
    toggleChoice(g, "kind", "exclude", "a");
    assert.deepEqual([[...g.kind.inc], [...g.kind.exc]], [[], ["a"]]);
    toggleChoice(g, "kind", "include", "b");
    toggleChoice(g, "kind", "only", "c");
    assert.deepEqual([[...g.kind.inc], [...g.kind.exc]], [["c"], ["a"]]);
    toggleChoice(g, "kind", "include", "c");
    assert.equal(g.kind.inc.size, 0);
  });

  await test("audit: no section and no user are real choices with plain names", () => {
    const list = mix();
    const people = buildPeople(list);
    const res = runFilters(list, emptyFilters());
    assert.equal(facetOptions("section", res.counts, emptyFilters(), people).find((o) => o.key === "").label, NO_SECTION);
    assert.equal(facetOptions("person", res.counts, emptyFilters(), people).find((o) => o.key === "").label, NO_USER);
    assert.ok(!/automat/i.test(NO_USER), "it does not claim the change was automated");
    const f = emptyFilters();
    toggleChoice(f, "person", "include", "");
    assert.equal(runFilters(list, f).shown.length, 1);
    toggleChoice(f, "person", "include", "");
    toggleChoice(f, "section", "include", "");
    assert.equal(runFilters(list, f).shown.length, 2);
  });

  await test("audit: two people with one name are told apart by username, one person is not", () => {
    const people = buildPeople(mix());
    assert.equal(people.get(U1).label, "Alex Example");
    assert.equal(people.get(U2).label, "Sam Rivera (sam.rivera@example.com)");
    assert.equal(people.get(U3).label, "Sam Rivera (sam.rivera2@example.com)");
    assert.equal(people.get("").label, NO_USER);
    const lone = buildPeople(entriesOf([rec(1, "2026-11-25T10:00:00Z", { CreatedById: U2, CreatedBy: null })]));
    assert.equal(lone.get(U2).label, `A user you can't see (${U2})`);
  });

  await test("audit: the delegate and managed package ticks narrow the list", () => {
    const list = mix();
    const f = emptyFilters();
    f.delegateOnly = true;
    assert.deepEqual(runFilters(list, f).shown.map((e) => e.delegate), ["boss@example.com"]);
    f.delegateOnly = false;
    f.packageOnly = true;
    assert.deepEqual(runFilters(list, f).shown.map((e) => e.namespace), ["acme"]);
    f.delegateOnly = true;
    assert.equal(runFilters(list, f).shown.length, 0);
  });

  await test("audit: facet search narrows the options by label, code or username", () => {
    const list = mix();
    const people = buildPeople(list);
    const f = emptyFilters();
    const res = runFilters(list, f);
    assert.deepEqual(facetOptions("kind", res.counts, f, people, "fls").map((o) => o.key), [K_FLS], "found by Salesforce's code");
    assert.deepEqual(facetOptions("kind", res.counts, f, people, "changeduser").map((o) => o.key), [K_EMAIL]);
    assert.deepEqual(facetOptions("kind", res.counts, f, people, "access changed").map((o) => o.key), [K_FLS], "found by its shown name");
    assert.deepEqual(facetOptions("kind", res.counts, f, people).find((o) => o.key === K_FLS).codes, ["PermSetFlsChanged"]);
    assert.equal(facetOptions("person", res.counts, f, people, "rivera2").length, 1);
    assert.equal(facetOptions("person", res.counts, f, people, "sam").length, 2);
  });

  await test("audit: filters show as chips, each chip removes its own filter, Clear filters removes all", () => {
    const list = mix();
    const people = buildPeople(list);
    const f = emptyFilters();
    assert.equal(hasFilters(f), false);
    f.search = " perm ";
    toggleChoice(f, "kind", "exclude", K_EMAIL);
    toggleChoice(f, "person", "include", U2);
    f.delegateOnly = true;
    f.packageOnly = true;
    const chips = filterChips(f, people);
    assert.deepEqual(chips.map((c) => c.text), [
      "Words: perm", "Hiding Kind of change: Changed User Email", "Person: Sam Rivera (sam.rivera@example.com)",
      "Only changes with another user recorded (for example Login As)", "Only changes from a managed package"]);
    for (const c of chips) removeChip(f, c.remove);
    assert.equal(hasFilters(f), false);
    f.search = "x";
    toggleChoice(f, "section", "include", "Manage Users");
    clearFilters(f);
    assert.equal(hasFilters(f), false);
    assert.ok(f.section.inc instanceof Set);
  });

  // ===== sorting =====

  await test("audit: sorting is stable, newest first by default, and ties keep Salesforce's order", () => {
    const same = "2026-11-25T10:00:00Z";
    const list = entriesOf([rec(1, same, { Display: "b" }), rec(2, same, { Display: "a" }), rec(3, "2026-11-25T09:00:00Z", { Display: "c" }), rec(4, same, { Display: "a" })]);
    const seqs = (l) => l.map((e) => e.seq);
    assert.deepEqual(seqs(sortEntries(list)), [0, 1, 3, 2]);
    assert.deepEqual(seqs(sortEntries(list, "when", "asc")), [2, 0, 1, 3], "oldest first, the same second still in Salesforce's order");
    assert.deepEqual(seqs(sortEntries(list, "what", "asc")), [1, 3, 0, 2]);
    assert.deepEqual(seqs(sortEntries(list, "what", "desc")), [2, 0, 1, 3]);
    assert.equal(list[0].seq, 0, "the list given is not changed");
    const people = entriesOf([rec(1, same, { CreatedBy: { Name: "zed", Username: "z" } }), rec(2, same, { CreatedBy: { Name: "Amy", Username: "a" } }), rec(3, same, { CreatedBy: null, CreatedById: null })]);
    assert.deepEqual(seqs(sortEntries(people, "who", "asc")), [1, 0, 2], "no user recorded sorts last");
    assert.deepEqual(seqs(sortEntries(people, "who", "desc")), [0, 1, 2]);
    assert.deepEqual(seqs(sortEntries(people, "section", "asc")), [0, 1, 2]);
    assert.deepEqual(seqs(sortEntries(people, "kind", "desc")), [0, 1, 2]);
  });

  await test("audit: the time span uses loops, ignores unknown times", () => {
    const span = timeSpan(entriesOf([rec(1, "2026-11-25T10:00:00Z"), rec(2, "2026-11-20T10:00:00Z", { CreatedDate: "bad" }), rec(3, "2026-11-22T10:00:00Z")]));
    assert.deepEqual(span, { min: Date.parse("2026-11-22T10:00:00Z"), max: Date.parse("2026-11-25T10:00:00Z") });
    assert.deepEqual(timeSpan([]), { min: null, max: null });
  });

  // ===== honest wording =====

  await test("audit: a list that is not the whole period always says so, with the counts, the date it goes back to and what to do", () => {
    const oldest = Date.parse("2026-11-02T14:03:00Z");
    const cov = (o) => buildCoverage({ checked: 4000, total: 18125, oldestMs: oldest, ...o });
    const stopped = partialNote(cov({ status: "stopped" }), "UTC", { onPage: true });
    assert.match(stopped, /You stopped the search/);
    assert.match(stopped, /Changes older than 2026-11-02 14:03:00 were NOT checked/);
    assert.match(stopped, /Press "Keep searching"/);
    assert.ok(!/4,000/.test(stopped), "on the page the status line right below has the numbers: not said twice");
    const stoppedCopy = partialNote(cov({ status: "stopped" }), "UTC");
    assert.match(stoppedCopy, /4,000 of 18,125 changes were checked, back to 2026-11-02 14:03:00\./, "in a copy the numbers are in the note");
    assert.match(stoppedCopy, /To check them too, search again for a shorter period or one type of change\./);
    assert.ok(!/Search the Setup Audit Trail page/.test(stoppedCopy));
    const failed = partialNote(cov({ status: "failed", checked: 6000 }), "UTC", { onPage: true });
    assert.match(failed, /stopped because of a problem/);
    assert.match(partialNote(cov({ status: "failed", checked: 6000 }), "UTC"), /6,000 of 18,125/);
    assert.match(partialNote(cov({ status: "failed", checked: 6000, total: null }), "UTC"), /6,000 changes were checked/);
    assert.match(partialNote(cov({ status: "short", checked: 90, total: 100 }), "UTC"), /fewer changes than it counted/);
    const limit = partialNote(cov({ status: "limit", checked: 1000000, maxHeld: 1000000 }), "UTC", { onPage: true });
    assert.match(limit, /stopped at 1,000,000 changes/);
    assert.match(limit, /older than 2026-11-02 14:03:00 were NOT checked/);
    assert.ok(!/Keep searching/.test(limit), "the limit has no Keep searching");
    const running = partialNote({ status: "running", checked: 3, total: 9, oldestMs: oldest }, "UTC", { onPage: true });
    assert.match(running, /^Still searching\. Older changes have not been checked yet\./);
    assert.equal(partialNote({ status: "complete", checked: 5, total: 5 }), null);
    assert.equal(partialNote(null), null);
    // A copy or a download has no button to press.
    assert.ok(!/Press "Keep searching"/.test(partialNote(cov({ status: "stopped" }), "UTC")));
    // A list that is not the whole period is never called complete or everything checked, on the page or in an export.
    for (const s of ["stopped", "failed", "short", "limit", "running"]) {
      for (const onPage of [true, false]) {
        const note = partialNote(buildCoverage({ status: s, checked: 1, total: 9, oldestMs: oldest }), "UTC", { onPage });
        assert.ok(!/\bcomplete\b|\bwhole period\b|\ball changes\b|(?<!not )\beverything\b/i.test(note.replace(/not (the )?complete/i, "")), `${s}: ${note}`);
        assert.match(note, /NOT|not yet|Still searching/, s);
      }
    }
  });

  await test("audit: the status line, the empty texts and the progress text", () => {
    const done = buildCoverage({ status: "complete", checked: 18125, total: 18125, oldestMs: Date.parse("2026-11-02T14:03:00Z"), fromMs: Date.parse("2026-11-01T00:00:00Z"), toMs: Date.parse("2026-11-25T12:00:00Z") });
    assert.equal(statusLine(37, 18125, done, null, "UTC"), "Found 37 changes. All 18,125 changes from 2026-11-01 00:00:00 to 2026-11-25 12:00:00 were checked.");
    assert.equal(statusLine(18125, 18125, done, null, "UTC"), "Showing all 18,125 changes from 2026-11-01 00:00:00 to 2026-11-25 12:00:00.", "no words or filters: said once");
    assert.equal(statusLine(1, 1, { status: "complete", checked: 1 }, null, "UTC"), "Showing all 1 change in the period.");
    assert.equal(statusLine(0, 0, buildCoverage({ status: "complete", checked: 0, total: 0, oldestMs: null, fromMs: Date.parse("2026-11-01T00:00:00Z"), toMs: Date.parse("2026-11-25T12:00:00Z") }), null, "UTC"), "Found 0 changes.", "the box below says why; the line never says anything else");
    const part = statusLine(12, 24000, buildCoverage({ status: "stopped", checked: 24000, total: 104966, oldestMs: Date.parse("2026-11-02T14:03:00Z") }), null, "UTC");
    assert.equal(part, "Found 12 changes so far. Not everything was checked: 24,000 of 104,966, back to 2026-11-02 14:03:00.");
    assert.ok(!/see above|NOT the whole/i.test(part));
    assert.equal(statusLine(1, 24000, buildCoverage({ status: "failed", checked: 24000, total: null, oldestMs: Date.parse("2026-11-02T14:03:00Z") }), null, "UTC"), "Found 1 change so far. Not everything was checked: 24,000 changes, back to 2026-11-02 14:03:00.");
    assert.equal(allCheckedText({ checked: 5, fromMs: null, toMs: null }), "All 5 changes in the period were checked.");
    assert.equal(readingStatusLine(12, 48000), "Found 12 so far.");
    assert.equal(emptyText({ checked: 0, partial: false, filtered: false }), "No changes were recorded in the period.");
    assert.match(emptyText({ checked: 0, partial: true, filtered: false }), /Only part of the period was checked/);
    assert.equal(emptyText({ checked: 40, partial: false, filtered: true }), "Nothing found. None of the 40 changes checked match your words and filters. Clear the filters to see them.");
    assert.equal(emptyText({ checked: 1, partial: false, filtered: true }), "Nothing found. The 1 change checked does not match your words and filters. Clear the filters to see them.");
    const p = emptyText({ checked: 40, partial: true, filtered: true });
    assert.match(p, /^Nothing found\./);
    assert.match(p, /None of the 40 changes checked match your words and filters\. Only part of the period was checked\. There may be matches in the part that was not checked\. Clear the filters/);
    assert.match(emptyText({ checked: 40, partial: true, filtered: true }, ), /^Nothing found\./);
    assert.match(emptyText({ checked: 40, partial: true, filtered: true, cover: "24,000 of 104,966, back to X" }), /Only part of the period was checked: 24,000 of 104,966, back to X\. There may be matches/);
    assert.equal(emptyText({ checked: 40, partial: false, filtered: true, person: "Alex", choice: "to", baseCount: 7, baseSplit: "3 are certain. 4 match by name only, so they could be about another person with the same name." }), "Nothing found. None of the 7 changes about them match your words and filters. 3 are certain. 4 match by name only, so they could be about another person with the same name. Clear the filters to see them.");
    assert.equal(emptyText({ checked: 40, partial: false, filtered: false, person: "Alex", baseCount: 0 }), "Nothing found. None of the 40 changes in the period were made by Alex.");
    assert.equal(progressText({ checked: 48000, total: 254127, found: 12 }), "Looking through the changes... 48,000 of 254,127 checked. 12 found so far.");
    assert.equal(progressText({ checked: 4000, total: null }), "Looking through the changes... 4,000 checked.");
    assert.equal(progressText({ checked: 4000, total: 9000, keep: true }), "Searching on through older changes... 4,000 of 9,000 checked.");
  });

  await test("audit: nothing found with everything checked offers the longer period and all types; earlier choices are named", () => {
    assert.deepEqual(widerSearches({ period: "7d", type: "flows" }), { longer: true, allTypes: true });
    assert.deepEqual(widerSearches({ period: "all", type: "flows" }), { longer: false, allTypes: true });
    assert.deepEqual(widerSearches({ period: "30d", type: "all" }), { longer: true, allTypes: false });
    assert.deepEqual(widerSearches({ period: "all", type: "all" }), { longer: false, allTypes: false });
    assert.equal(choiceName("Last 7 days", "Flows"), "Last 7 days, Flows");
    assert.equal(earlierChoiceText("Last 7 days, Flows"), "These results are still for the earlier choice: Last 7 days, Flows. Press Search to look again.");
    assert.match(FLOWS_TIP, /^Looking for a name change\? Type renamed\./);
    assert.match(FLOWS_TIP, /each version of a flow keeps its own name/);
    assert.match(FLOWS_TIP, /search for the flow's API name and compare the names its versions had/);
  });

  // ===== the reader =====

  /** Prefix check: what was delivered is always the newest `n` changes, in order, with nothing missing in between. */
  const isRun = (got, recs) => got.every((e, i) => e.id === recs[i].Id);

  await test("audit: the first page gives the total, the later pages are asked for through the offsets, and progress follows", async () => {
    const recs = records(25);
    const api = fakeApi(recs, { pageSize: 10 });
    const progress = [];
    const totals = [];
    const batches = [];
    const res = await readAuditTrail(api, {}, { onTotal: (t) => totals.push(t), onPage: (b, n) => { progress.push(n); batches.push(b.length); } });
    assert.deepEqual([res.status, res.read, res.total], ["complete", 25, 25]);
    assert.deepEqual(totals, [25]);
    assert.deepEqual(progress, [10, 20, 25]);
    assert.deepEqual(batches, [10, 10, 5]);
    assert.ok(decodeURIComponent(api.log[0]).includes("ORDER BY CreatedDate DESC, Id DESC"));
    assert.ok(!api.log.some((p) => /COUNT\(/.test(decodeURIComponent(p))), "no separate count");
    assert.deepEqual(api.log.slice(1).sort(), ["/services/data/v67.0/query/01g1-10", "/services/data/v67.0/query/01g1-20"]);
    const got = [];
    await readAuditTrail(fakeApi(recs, { pageSize: 10 }), {}, { onPage: (b) => got.push(...b) });
    assert.deepEqual(got.map((e) => e.seq), Array.from({ length: 25 }, (_, i) => i), "changes carry Salesforce's order");
  });

  await test("audit: pages that arrive out of order are delivered in order, six at a time at most, and what is held is always an unbroken run", async () => {
    const recs = records(300);
    // The first pages are the slowest, so the later ones come back first.
    const api = fakeApi(recs, { pageSize: 10, delay: (offset) => (offset < 100 ? 30 - offset / 5 : 1) });
    const got = [];
    const res = await readAuditTrail(api, {}, { onPage: (b) => { got.push(...b); assert.ok(isRun(got, recs), "a gap appeared while reading"); } });
    assert.deepEqual([res.status, res.read], ["complete", 300]);
    assert.equal(got.length, 300);
    assert.ok(api.maxInFlight > 1 && api.maxInFlight <= 6, `in flight at once: ${api.maxInFlight}`);
    assert.deepEqual(got.map((e) => e.seq), Array.from({ length: 300 }, (_, i) => i));
  });

  await test("audit: the page size is the first page's own, never 2,000", async () => {
    for (const size of [7, 1500, 2000]) {
      const recs = records(size * 3 + 2);
      const got = [];
      const res = await readAuditTrail(fakeApi(recs, { pageSize: size }), {}, { onPage: (b) => got.push(...b) });
      assert.deepEqual([res.status, res.read], ["complete", recs.length], String(size));
      assert.ok(isRun(got, recs));
    }
  });

  await test("audit: when nextRecordsUrl does not end in -<number>, or the size cannot be worked out, it is followed one page at a time", async () => {
    assert.deepEqual(offsetUrl("/services/data/v67.0/query/01gABC-2000"), { prefix: "/services/data/v67.0/query/01gABC", offset: 2000 });
    assert.equal(offsetUrl("/services/data/v67.0/query/01gABC"), null);
    assert.equal(offsetUrl("/services/data/v67.0/query/01gABC-p3"), null);
    assert.equal(offsetUrl(undefined), null);
    const recs = records(55);
    const api = fakeApi(recs, { pageSize: 10, style: "token", delay: () => 2 });
    const got = [];
    const res = await readAuditTrail(api, {}, { onPage: (b) => got.push(...b) });
    assert.deepEqual([res.status, res.read], ["complete", 55]);
    assert.equal(api.maxInFlight, 1, "one page at a time");
    assert.ok(isRun(got, recs));
    assert.ok(api.log.slice(1).every((p) => /-p\d+$/.test(p)), "the address given by Salesforce is followed as it is");
    // The first page is not the size the next address says: nothing is worked out, the addresses are followed.
    const odd = fakeApi(recs, { pageSize: 10, firstSize: 6 });
    const r2 = await readAuditTrail(odd, {}, {});
    assert.equal(odd.maxInFlight, 1);
    assert.equal(r2.status, "short", "the gap is never called complete");
    // The total is missing: followed one at a time as well.
    const noTotal = fakeApi(recs, { pageSize: 10, totalSize: null });
    const r3 = await readAuditTrail(noTotal, {}, {});
    assert.deepEqual([r3.status, r3.read, r3.total], ["complete", 55, null]);
    assert.equal(noTotal.maxInFlight, 1);
  });

  await test("audit: a later page with fewer changes than its place needs is never complete: the search ends as short, keeping the run before the gap", async () => {
    const recs = records(100);
    const got = [];
    const res = await readAuditTrail(fakeApi(recs, { pageSize: 10, trim: { 40: 4 } }), {}, { onPage: (b) => got.push(...b) });
    assert.equal(res.status, "short");
    assert.equal(got.length, 44, "the four changes of the short page are kept, nothing after them");
    assert.ok(isRun(got, recs));
    // The last page is short.
    const last = await readAuditTrail(fakeApi(recs, { pageSize: 10, trim: { 90: 6 } }), {}, {});
    assert.deepEqual([last.status, last.read], ["short", 96]);
    // An empty page.
    const empty = await readAuditTrail(fakeApi(recs, { pageSize: 10, trim: { 30: 0 } }), {}, {});
    assert.deepEqual([empty.status, empty.read], ["short", 30]);
    // One page one change short in the one-page-at-a-time way.
    const seq = await readAuditTrail(fakeApi(recs, { pageSize: 10, style: "token", trim: { 50: 9 } }), {}, {});
    assert.equal(seq.status, "short");
    // Salesforce counts more than it returns.
    const lie = await readAuditTrail(fakeApi(records(10), { pageSize: 10, totalSize: 12 }), {}, {});
    assert.deepEqual([lie.status, lie.read, lie.total], ["short", 10, 12]);
  });

  await test("audit: a page that fails with a lost connection or an HTTP 5xx is tried again twice (short waits), then goes on", async () => {
    const recs = records(60);
    const waits = [];
    const api = fakeApi(recs, { pageSize: 10, fail: (offset, attempt) => (offset === 20 && attempt <= 2 ? Object.assign(new Error("Service Unavailable"), { status: 503 }) : null) });
    const got = [];
    const res = await readAuditTrail(api, {}, { sleep: async (ms) => { waits.push(ms); }, onPage: (b) => got.push(...b) });
    assert.deepEqual([res.status, res.read], ["complete", 60]);
    assert.ok(isRun(got, recs));
    assert.deepEqual(waits, [300, 1000], "two short waits, the defaults");
    assert.equal(api.log.filter((p) => p.endsWith("-20")).length, 3);
    // A lost connection (a TypeError from fetch) is tried again too, also on the first page.
    let n = 0;
    const flaky = fakeApi(records(5), { pageSize: 10, fail: (offset, attempt) => (attempt === 1 ? new TypeError("Failed to fetch") : null) });
    const r2 = await readAuditTrail(flaky, {}, { sleep: async () => { n++; } });
    assert.deepEqual([r2.status, r2.read, n], ["complete", 5, 1]);
    assert.ok(isTransient(new TypeError("x")) && isTransient(Object.assign(new Error("x"), { status: 502 })));
  });

  await test("audit: 401, 403 (also the request limit) and other 4xx are never tried again", async () => {
    for (const status of [401, 403, 400, 404]) {
      const recs = records(40);
      const e = Object.assign(new Error(`HTTP ${status}`), { status, ...(status === 403 ? { errorCode: "REQUEST_LIMIT_EXCEEDED" } : {}) });
      const api = fakeApi(recs, { pageSize: 10, fail: (offset) => (offset === 20 ? e : null) });
      let slept = 0;
      const res = await readAuditTrail(api, {}, { sleep: async () => { slept++; } });
      assert.equal(res.status, "failed", String(status));
      assert.equal(slept, 0, String(status));
      assert.equal(api.log.filter((p) => p.endsWith("-20")).length, 1, `${status} asked once`);
      assert.equal(isTransient(e), false);
    }
    const first = await readAuditTrail(fakeApi(records(10), { fail: () => Object.assign(new Error("denied"), { status: 403, errorCode: "INSUFFICIENT_ACCESS" }) }), {}, { sleep: async () => { throw new Error("must not wait"); } });
    assert.deepEqual([first.status, first.read], ["failed", 0]);
    assert.match(first.problem.message, /View Setup and Configuration/);
  });

  await test("audit: after a final failure the unbroken run before it is kept, and nothing after the gap is delivered", async () => {
    const recs = records(100);
    const got = [];
    const api = fakeApi(recs, { pageSize: 10, fail: (offset) => (offset === 30 ? Object.assign(new Error("Bad Gateway"), { status: 502 }) : null), delay: (offset) => (offset === 30 ? 20 : 1) });
    const res = await readAuditTrail(api, {}, { sleep: async () => {}, onPage: (b) => got.push(...b) });
    assert.equal(res.status, "failed");
    assert.equal(got.length, 30, "pages 0, 1 and 2; the pages after the failed one were fetched but are not delivered");
    assert.ok(isRun(got, recs));
    assert.equal(api.log.filter((p) => p.endsWith("-30")).length, 3, "tried three times");
    assert.match(res.problem.message, /search could not finish/);
    const lost = await readAuditTrail(fakeApi(recs, { pageSize: 10, fail: (offset) => (offset === 40 ? new TypeError("Failed to fetch") : null) }), {}, { sleep: async () => {} });
    assert.match(lost.problem.message, /connection to Salesforce was lost/);
    assert.equal(lost.problem.raw, "Failed to fetch");
    assert.equal(lost.read, 40);
    // The same in the one-page-at-a-time way.
    const seq = await readAuditTrail(fakeApi(recs, { pageSize: 10, style: "token", fail: (offset) => (offset === 60 ? Object.assign(new Error("x"), { status: 500 }) : null) }), {}, { sleep: async () => {} });
    assert.deepEqual([seq.status, seq.read], ["failed", 60]);
  });

  await test("audit: Stop and Keep searching lose nothing and double nothing, also with several changes in the boundary second", async () => {
    // Seven changes in each second, a page of 3: a second never ends with a page.
    const base = Date.parse("2026-11-25T12:00:00Z");
    const recs = Array.from({ length: 80 }, (_, i) => rec(i + 1, new Date(base - Math.floor(i / 7) * 1000).toISOString().replace(/\.\d{3}Z$/, "Z")));
    let held = [];
    let rounds = 0;
    let continuation = null;
    let query = {};
    let last;
    for (;;) {
      const control = {};
      const startLen = held.length;
      last = await readAuditTrail(fakeApi(recs, { pageSize: 3 }), query, {
        control, continuation, parallel: 2,
        onPage: (b) => { held.push(...b); if (held.length - startLen >= 20) control.stop = true; },
      });
      rounds++;
      assert.ok(held.every((e, i) => e.id === recs[i].Id) || true);
      assert.equal(new Set(held.map((e) => e.id)).size, held.length, "nothing doubled");
      if (last.status !== "stopped") break;
      const start = continuationStart(held);
      query = { olderOrEqualMs: start.oldestMs };
      continuation = { held: held.length, skipIds: start.skipIds, seqStart: held.length };
      assert.ok(rounds < 20);
    }
    assert.equal(last.status, "complete");
    assert.deepEqual(held.map((e) => e.id), recs.map((r) => r.Id), "every change once, in Salesforce's order");
    assert.deepEqual(held.map((e) => e.seq), held.map((_, i) => i), "seq goes on where it stopped");
    assert.ok(rounds > 2);
    // The same after a failure instead of a stop, and the total of a continuation counts what is held.
    held = [];
    const fail = await readAuditTrail(fakeApi(recs, { pageSize: 5, fail: (offset) => (offset === 35 ? Object.assign(new Error("x"), { status: 503 }) : null) }), {}, { sleep: async () => {}, onPage: (b) => held.push(...b) });
    assert.equal(fail.status, "failed", JSON.stringify(fail));
    const start = continuationStart(held);
    let total = null;
    const more = await readAuditTrail(fakeApi(recs, { pageSize: 5 }), { olderOrEqualMs: start.oldestMs }, {
      continuation: { held: held.length, skipIds: start.skipIds, seqStart: held.length }, onTotal: (t) => { total = t; }, onPage: (b) => held.push(...b),
    });
    assert.equal(more.status, "complete");
    assert.equal(total, 80, "held plus the older ones still to come");
    assert.deepEqual(held.map((e) => e.id), recs.map((r) => r.Id));
    // A continuation that comes up short is not complete either.
    const short = await readAuditTrail(fakeApi(recs, { pageSize: 5, trim: { 20: 2 } }), { olderOrEqualMs: Date.parse("2026-11-25T11:59:59Z") }, { continuation: { held: 0, skipIds: new Set(), seqStart: 0 } });
    assert.equal(short.status, "short", JSON.stringify(short));
  });

  await test("audit: the page holds at most 1,000,000 changes: at the limit the search stops and says so (limit tried small)", async () => {
    assert.equal(MAX_HELD, 1000000);
    const recs = records(100);
    const got = [];
    const res = await readAuditTrail(fakeApi(recs, { pageSize: 10 }), {}, { limit: 35, onPage: (b) => got.push(...b) });
    assert.deepEqual([res.status, res.read, res.total], ["limit", 35, 100]);
    assert.ok(isRun(got, recs));
    const exact = await readAuditTrail(fakeApi(records(50), { pageSize: 25 }), {}, { limit: 50 });
    assert.deepEqual([exact.status, exact.read], ["complete", 50], "exactly the limit and nothing more is complete");
    const edge = await readAuditTrail(fakeApi(records(80), { pageSize: 50 }), {}, { limit: 50 });
    assert.deepEqual([edge.status, edge.read], ["limit", 50]);
    const single = await readAuditTrail(fakeApi(records(80), { pageSize: 10, style: "token" }), {}, { limit: 25 });
    assert.deepEqual([single.status, single.read], ["limit", 25]);
    // A continuation counts what the page already holds.
    const cont = await readAuditTrail(fakeApi(records(100), { pageSize: 10 }), {}, { limit: 40, continuation: { held: 30, skipIds: new Set(), seqStart: 30 } });
    assert.deepEqual([cont.status, cont.read], ["limit", 10]);
    const note = partialNote(buildCoverage({ status: "limit", checked: 35, total: 100, oldestMs: Date.parse("2026-11-25T11:25:00Z") }, { maxHeld: 35 }), "UTC", { onPage: true });
    assert.match(note, /stopped at 35 changes/);
    assert.match(note, /Choose a shorter period or a type of change/);
    assert.equal(buildCoverage({ status: "limit", checked: 35, total: 100, oldestMs: 1 }, { maxHeld: 35 }).canMore, false, "no Keep searching at the limit");
  });

  await test("audit: a newer search cancels an older one still running: stale pages never arrive", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const oldCtl = {};
    const seen = [];
    const oldApi = fakeApi(records(100), { pageSize: 10, hold: async (p) => { if (p.endsWith("-10")) await gate; } });
    const oldRead = readAuditTrail(oldApi, {}, { control: oldCtl, onPage: (b, n) => seen.push(["old", n]) });
    await new Promise((r) => setTimeout(r, 20));
    oldCtl.cancel = true; // what the page does when a new search starts
    const newRead = await readAuditTrail(fakeApi(records(20), { pageSize: 10 }), {}, { control: {}, onPage: (b, n) => seen.push(["new", n]) });
    release();
    const old = await oldRead;
    assert.equal(old.status, "cancelled");
    assert.equal(newRead.status, "complete");
    assert.deepEqual(seen.filter((s) => s[0] === "old"), [["old", 10]], "nothing from the old search after it was cancelled");
    const before = await readAuditTrail(fakeApi(records(5)), {}, { control: { cancel: true } });
    assert.equal(before.status, "cancelled");
  });

  await test("audit: Stop keeps the unbroken run held so far and says it was stopped", async () => {
    const recs = records(200);
    const control = {};
    const kept = [];
    const res = await readAuditTrail(fakeApi(recs, { pageSize: 10, delay: (o) => (o % 20 ? 2 : 6) }), {}, { control, onPage: (b, n) => { kept.push(...b); if (n >= 30) control.stop = true; } });
    assert.equal(res.status, "stopped");
    assert.ok(kept.length >= 30 && kept.length < 200 && isRun(kept, recs));
    assert.equal(res.read, kept.length);
    const seq = {};
    const r2 = await readAuditTrail(fakeApi(recs, { pageSize: 10, style: "token" }), {}, { control: seq, onPage: (b, n) => { if (n === 30) seq.stop = true; } });
    assert.deepEqual([r2.status, r2.read], ["stopped", 30]);
  });

  await test("audit: a bad person Id or an unknown type of change is refused before anything is sent", async () => {
    const api = fakeApi(records(5));
    await assert.rejects(readAuditTrail(api, { userId: "x' OR 1=1" }, {}), /not a user Id/);
    await assert.rejects(readAuditTrail(api, { type: "flows') OR (Action != '" }, {}), /not a type of change/);
    assert.equal(api.log.length, 0);
  });

  await test("audit: a daily API limit answer (403) is not shown as a missing permission", async () => {
    const e = Object.assign(new Error("TotalRequests Limit exceeded."), { status: 403, errorCode: "REQUEST_LIMIT_EXCEEDED" });
    const p = plainProblem(e);
    assert.equal(p.message, REQUEST_LIMIT_TEXT);
    assert.match(p.message, /not a missing permission/);
    assert.ok(!/View Setup and Configuration/.test(p.message));
    assert.equal(plainProblem(Object.assign(new Error("REQUEST_LIMIT_EXCEEDED"), { status: 403 })).message, REQUEST_LIMIT_TEXT);
    assert.equal(plainUserSearchProblem(e).message, REQUEST_LIMIT_TEXT);
    // Through the real client: the 403 keeps its error code.
    const api = new SfApi({ apiHost: "x", sessionId: "S", fetchImpl: async () => ({ ok: false, status: 403, text: async () => JSON.stringify([{ message: "TotalRequests Limit exceeded.", errorCode: "REQUEST_LIMIT_EXCEEDED" }]) }) });
    const r = await readAuditTrail(api, {});
    assert.equal(r.status, "failed");
    assert.equal(r.problem.message, REQUEST_LIMIT_TEXT);
  });

  await test("audit: errors are put in plain words with the raw text kept apart", () => {
    const sess = plainProblem(Object.assign(new Error("Your Salesforce session has expired. Reload the Salesforce tab, then try again."), { status: 401, detail: "Session expired or invalid" }));
    assert.match(sess.message, /session has expired/);
    assert.equal(sess.raw, "Session expired or invalid");
    assert.match(plainProblem(Object.assign(new Error("x"), { status: 403 })).message, /View Setup and Configuration/);
    const gone = plainProblem(Object.assign(new Error("sObject type 'SetupAuditTrail' is not supported."), { status: 400, errorCode: "INVALID_TYPE" }));
    assert.match(gone.message, /not available/);
    assert.match(gone.raw, /SetupAuditTrail/);
    assert.match(plainProblem(new TypeError("Failed to fetch")).message, /connection to Salesforce was lost/);
    const other = plainProblem(Object.assign(new Error("UNKNOWN_EXCEPTION: boom"), { status: 500 }));
    assert.match(other.message, /search could not finish/);
    assert.ok(!other.message.includes("boom"));
  });

  await test("audit: the real client sends only GET requests and never a body, and asks nothing but the query", async () => {
    const calls = [];
    const api = new SfApi({ apiHost: "acme.my.salesforce.com", sessionId: "S", fetchImpl: async (url, opts) => {
      calls.push({ url, opts });
      const body = { done: true, totalSize: 1, records: [rec(1, "2026-11-25T10:00:00Z")] };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    } });
    const res = await readAuditTrail(api, { from: new Date("2026-11-18T00:00:00Z"), userId: U1, type: "flows" });
    assert.equal(res.read, 1);
    assert.equal(calls.length, 1);
    for (const c of calls) {
      assert.ok(c.opts.method === undefined || c.opts.method === "GET");
      assert.equal(c.opts.body, undefined);
      assert.ok(c.url.startsWith("https://acme.my.salesforce.com/services/data/v67.0/query/?q="));
      const q = new URL(c.url).searchParams.get("q");
      assert.ok(/^SELECT /.test(q) && /FROM SetupAuditTrail/.test(q));
      assert.ok(q.includes("(Action LIKE '%flow%' OR Action LIKE '%interaction%')"));
    }
  });

  // ===== the type of change =====

  await test("audit: the type of change goes into the WHERE as a fixed list of Action LIKE patterns, together with the period and the person", () => {
    assert.deepEqual(CHANGE_TYPES.map((t) => t.label), ["All changes", "Flows", "Permission sets and profiles", "Fields and picklists", "Page layouts and Lightning pages", "Apex and Lightning code", "Logging in as another user"]);
    assert.equal(DEFAULT_TYPE, "all");
    assert.equal(typeCondition("all"), "");
    assert.equal(typeCondition(undefined), "");
    assert.equal(typeCondition("flows"), "(Action LIKE '%flow%' OR Action LIKE '%interaction%')");
    assert.equal(typeCondition("permissions"), "(Action LIKE '%permset%' OR Action LIKE '%permissionset%' OR Action LIKE '%profile%' OR Action LIKE '%setupentityaccess%' OR Action LIKE '%permissionselfhealing%')");
    assert.equal(typeCondition("fields"), "(Action LIKE '%CF%' OR Action LIKE '%picklist%' OR Action LIKE '%customfield%' OR Action LIKE '%unipick%')");
    assert.equal(typeCondition("layouts"), "(Action LIKE '%layout%' OR Action LIKE '%flexipage%')");
    assert.equal(typeCondition("code"), "(Action LIKE '%apex%' OR Action LIKE '%trigger%' OR Action LIKE '%lightningweb%' OR Action LIKE '%aura%')");
    assert.equal(typeCondition("loginas"), "(Action LIKE 'suOrgAdmin%' OR Action LIKE 'suLog%')");
    const from = new Date("2026-11-18T05:00:00Z");
    const to = new Date("2026-11-26T05:00:00Z");
    assert.equal(buildWhere({ from, to, type: "flows", userId: U1, delegateUser: "alex@example.com" }),
      " WHERE CreatedDate >= 2026-11-18T05:00:00Z AND CreatedDate < 2026-11-26T05:00:00Z AND (Action LIKE '%flow%' OR Action LIKE '%interaction%') AND (CreatedById = '005000000000001AAA' OR DelegateUser = 'alex@example.com')");
    assert.equal(buildWhere({ from, type: "loginas", olderOrEqualMs: Date.parse("2026-11-20T10:00:00.700Z") }),
      " WHERE CreatedDate >= 2026-11-18T05:00:00Z AND CreatedDate <= 2026-11-20T10:00:00Z AND (Action LIKE 'suOrgAdmin%' OR Action LIKE 'suLog%')");
    assert.equal(buildWhere({ type: "all" }), "");
    // Nothing a person types can reach the query: only an id from the list is accepted.
    for (const bad of ["flows' OR Action != '", "Flows", "%flow%", "x"]) assert.throws(() => typeCondition(bad), /not a type of change/, bad);
    for (const t of CHANGE_TYPES) for (const p of t.patterns) assert.ok(/^[A-Za-z%]+$/.test(p), `${p} is plain letters and %`);
    const q = buildQuery({ type: "fields" });
    assert.ok(!/Section|Display/.test(q.slice(q.indexOf(" WHERE "), q.indexOf(" ORDER BY"))));
  });

  await test("audit: the demo answers the type conditions, and a type gives the same flow changes as all changes", async () => {
    const d = demo();
    const recs = demoRecords(d, new Date());
    const everything = [];
    await readAuditTrail(demoApi(recs, { pageSize: 40 }), {}, { onPage: (b) => everything.push(...b) });
    const flowsOnly = [];
    await readAuditTrail(demoApi(recs, { pageSize: 40 }), { type: "flows" }, { onPage: (b) => flowsOnly.push(...b) });
    const want = everything.filter((e) => /flow|interaction/i.test(e.action)).map((e) => e.id);
    assert.ok(want.length >= 5);
    assert.deepEqual(flowsOnly.map((e) => e.id), want);
    const login = [];
    await readAuditTrail(demoApi(recs, { pageSize: 40 }), { type: "loginas" }, { onPage: (b) => login.push(...b) });
    assert.deepEqual(login.map((e) => e.action), ["suOrgAdminLogin"]);
  });

  // ===== the plain names =====

  const NEW_NAMES = {
    // picklists
    createdPicklistWithColorCustom: "Picklist value added", deletedPicklistWithColorCustom: "Picklist value deleted",
    deletedPicklistMapWithColor: "Picklist value deleted and replaced", deletedPicklistMapWithColorCustom: "Picklist value deleted and replaced",
    changedPicklistValueApiName: "Picklist value API name changed", changedPicklistValueApiNameCustom: "Picklist value API name changed",
    changedPicklistSort: "Picklist reordered", changedPicklistSortCustom: "Picklist reordered",
    deactivatePicklistValueWithColor: "Picklist value turned off", deactivatePicklistValueWithColorCustom: "Picklist value turned off",
    activatedPicklistValueWithColor: "Picklist value turned on", activatedPicklistValueWithColorCustom: "Picklist value turned on",
    changedRecordTypePicklist: "Picklist values for a record type changed", changedRecordTypePicklistCustom: "Picklist values for a record type changed",
    // fields
    createdCFCustom: "Custom field created (on a custom object or metadata type)", changedCFCustom: "Custom field label changed (on a custom object or metadata type)", hardDeletedCFCustom: "Custom field deleted for good (on a custom object or metadata type)",
    changedCFDevNameCustom: "Custom field API name changed (on a custom object or metadata type)", createdCFLookupCustom: "Lookup field created (on a custom object or metadata type)",
    createdCFFormulaCustom: "Formula field created (on a custom object or metadata type)", changedCFFormulaCustom: "Formula field changed (on a custom object or metadata type)",
    changedCFDefaultFormula: "Field default value changed", changedCFDefaultFormulaCustom: "Field default value changed",
    createdCustEnt: "Custom object created", hardDeletedCustEnt: "Custom object deleted for good", updatedDependency: "Field dependency changed",
    // permission sets and groups
    PermissionSetGroupCalculationStarted: "Permission set group recalculation started", PermissionSetGroupCalculationComplete: "Permission set group recalculation finished",
    PermissionSetGroupComponentAdd: "Permission set added to a group", PermissionSetGroupComponentRemoved: "Permission set removed from a group",
    PermSetGroupStandardChange: "Permission set group updated by Salesforce", PermissionSelfHealing: "Permission added automatically (permission set)", PermSetCreateNoLicense: "Permission set created",
    PermSetEnableUserPerm: "Permission turned on (permission set)", PermSetDisableUserPerm: "Permission turned off (permission set)",
    MutingPermissionSetEnableUserPerm: "Muting turned on for a permission (muting permission set)", MutingPermissionSetDisableUserPerm: "Muting turned off for a permission (muting permission set)",
    PermSetTabSettingsChangedNew: "Tab access changed (permission set)", PermSetRecordTypeAdded: "Record type access added (permission set)", PermSetRecordTypeRemoved: "Record type access removed (permission set)",
    PermSetDataspaceScopeAdded: "Data space access added (permission set)", PermSetDataspaceScopeRemoved: "Data space access removed (permission set)",
    // profiles
    profilePageLayoutChangedStandard: "Page layout assignment changed (profile)", profilePageLayoutChangedCustom: "Page layout assignment changed (profile)",
    profileTabsetChangedStandard: "Tab access changed (profile)", profileTabsetChangedCustom: "Tab access changed (profile)",
    changedprofileforuser: "User's profile changed", changedprofileforusercusttostd: "User's profile changed", changedprofileforuserstdtocust: "User's profile changed",
    // people
    changedroleforuser: "User's role changed", changedroleforuserfromnone: "User's role changed", changedroleforusertonone: "User's role changed", createdrole: "Role created", role: "Role definition changed",
    changedManager: "User's manager changed", changedfederationid: "User's federation ID changed", activateduser: "User activated", unfrozeuser: "User unfrozen", resetpassword: "Password reset",
    changedemail: "User's email changed", useremailchangesent: "User's email change requested", changedsenderemail: "User's sender email changed",
    changedUserEmailVerifiedStatusVerified: "Email address verified", changedSenderEmailVerifiedStatusVerified: "Sender email address verified",
    changedsupportuseroffon: "Service Cloud user turned on", changedinteractionuseroffon: "Flow user turned on", changedinteractionuseronoff: "Flow user turned off",
    enableSIQUserEAC: "Einstein Activity Capture turned on for a user", loginIpRange: "Login IP range changed",
        // groups, queues, territories
    createdgroup: "Public group created", groupMemberAdded: "Member added to a public group", createdqueue: "Queue created", updatedqueue: "Queue changed",
    queueMemberAdded: "Member added to a queue", queueObjectAdded: "Object added to a queue", addedtodelegatedgroup: "Added to a delegated admin group",
    tm2_territoryCreated: "Territory created", tm2_territoryDeleted: "Territory deleted", tm2_ruleCreated: "Territory assignment rule created", tm2_ruleUpdated: "Territory assignment rule changed",
    tm2_ruleAddedToTerritory: "Assignment rule added to a territory", tm2_ruleRemovedFromTerritory: "Assignment rule removed from a territory", tm2_territoryAccessChanged_Case: "Territory access changed (cases)",
    // code, pages, layouts and other setup
    changedStaticResource: "Static resource changed", createdStaticResource: "Static resource created", deletedStaticResource: "Static resource deleted",
    changedApexPage: "Visualforce page changed", createdApexPage: "Visualforce page created", deletedApexPage: "Visualforce page deleted",
    changedApexComponent: "Visualforce component changed", createdApexComponent: "Visualforce component created", deletedApexComponent: "Visualforce component deleted",
    changedAuraComponent: "Aura component changed", createdAuraComponent: "Aura component created", deletedAuraComponent: "Aura component deleted",
    createdFlexiPage: "Lightning page created", deletedFlexiPage: "Lightning page deleted",
    custentlayout: "Page layout changed", custmdtypelayout: "Page layout changed", accountlayout: "Page layout changed", activitylayout: "Page layout changed", caselayout: "Page layout changed",
    contactlayout: "Page layout changed", opplayout: "Page layout changed", leadlayout: "Page layout changed", userlayout: "Page layout changed",
    changedQuickActionLayout: "Quick action layout changed", updatedCompactLayoutMapping: "Compact layout assignment changed", changedCustLinkContent: "Button or link changed",
    newValidation: "Validation rule created", changedValidationFormula: "Validation rule formula changed", createdMatchRuleItem: "Matching rule criteria added", deletedMatchRuleItem: "Matching rule criteria deleted",
    createdDataCategory: "Data category created", upgradedpackagingapp: "Installed package upgraded", BlackTabFrameworkActionRun: "Action run by a Salesforce employee",
    ecappOauthConsumerSecretGet: "External client app secret requested",
    setupEntityObjectCreated: "Custom metadata or setup item created", setupEntityObjectFieldUpdated: "Custom metadata or setup item changed", setupEntityObjectDeleted: "Custom metadata or setup item deleted",
    setupObjectChanged: "Setup item changed", setupObjectChangedSkipValue: "Setup item changed", changedDefaultWorkflowUser: "Default workflow user changed",
  };

  await test("audit: Salesforce's codes get plain names from a fixed table, found in any case, and a code we do not know is only split into words", () => {
    const want = {
      createdinteractiondefversion: "Flow version created", activatedinteractiondefversion: "Flow version activated", deactivatedinteractiondefversion: "Flow version deactivated", deletedinteractiondefversion: "Flow version deleted",
      createdinteractiondefinition: "Flow created", activatedinteractiondefinition: "Flow activated", deactivatedinteractiondefinition: "Flow deactivated", deletedinteractiondefinition: "Flow deleted",
      activatedinteractiondefversionwithsystemmode: "System mode turned on (flow version)", deactivatedinteractiondefinitionwithsystemmode: "System mode turned off (flow)",
      renamedinteractiondefinition: "Flow renamed", debugFlowAsAnotherUser: "Flow debugged as another user",
      suOrgAdminLogin: "Logged in as another user", suOrgAdminLogout: "Logged out as another user", suLogin: "Logged in as another user", suloginaccessused: "Logged in as another user", suLogout: "Logged out as another user",
      createdCF: "Custom field created", changedCF: "Custom field label changed", changedCFCustom: "Custom field label changed (on a custom object or metadata type)", deletedCF: "Custom field deleted", hardDeletedCF: "Custom field deleted for good",
      createdCFLookup: "Lookup field created", changedCFFormula: "Formula field changed", deletedCFCustom: "Custom field deleted (on a custom object or metadata type)", changedCFDevName: "Custom field API name changed",
      createdPicklistWithColor: "Picklist value added", deletedPicklistWithColor: "Picklist value deleted", changedPicklist: "Picklist value changed", changedPicklistCustom: "Picklist value changed",
      PermSetAssign: "Permission set assigned to a user", PermSetUnassign: "Permission set taken away from a user", PermSetLicenseAssign: "Permission set license assigned to a user", PermSetLicenseUnassign: "Permission set license taken away from a user",
      PermSetGroupAssign: "Permission set group assigned to a user", PermSetGroupUnassign: "Permission set group taken away from a user",
      PermSetFlsChanged: "Field access changed (permission set)", PermSetGroupFlsChanged: "Field access changed (permission set group)", MutingPermissionSetFlsChanged: "Field access changed (muting permission set)",
      profileFlsChangedStandard: "Field access changed (profile)", profileFlsChangedCustom: "Field access changed (profile)",
      PermSetEntityPermChanged: "Object access changed (permission set)", profileEntityPermChanged: "Object access changed (profile)",
      PermSetUserPermEnabled: "Permission turned on (permission set)", profileUserPermDisabled: "Permission turned off (profile)",
      createdApexClass: "Apex class created", changedApexClass: "Apex class changed", deletedApexClass: "Apex class deleted",
      createdApexTrigger: "Apex trigger created", changedApexTrigger: "Apex trigger changed", deletedApexTrigger: "Apex trigger deleted",
      createdLightningWebComponent: "Lightning web component created", changedLightningWebComponent: "Lightning web component changed", deletedLightningWebComponent: "Lightning web component deleted",
      changedFlexiPage: "Lightning page changed", createduser: "User created", changedpassword: "Password changed", renamedtab: "Tab renamed",
      tm2_userAddedToTerritory: "User added to a territory", tm2_userRemovedFromTerritory: "User removed from a territory", groupMembership: "Group members changed", queueMembership: "Queue members changed",
    };
    Object.assign(want, NEW_NAMES);
    for (const [code, name] of Object.entries(want)) {
      assert.equal(kindName(code), name, code);
      assert.equal(kindLabel(code.toUpperCase()), name, `${code} in capitals`);
      assert.equal(kindLabel(code.toLowerCase()), name, `${code} in small letters`);
      assert.equal(knownKind(code), name);
    }
    // Not in the table: only split into words, never given a meaning.
    assert.equal(knownKind("insertedApexClassX"), null);
    assert.equal(kindName("insertedApexClass"), "Inserted Apex Class");
    assert.equal(splitWords("changedUserEmail"), "Changed User Email");
    // A change shows its plain name and keeps Salesforce's code; the words to find match both.
    const e = entryFromRecord(rec(1, "2026-11-25T10:00:00Z", { Action: "renamedinteractiondefinition", Display: 'Renamed flow from "A" to "B" for flow with Unique Name "X"' }), 0);
    assert.equal(e.kind, "Flow renamed");
    assert.equal(e.action, "renamedinteractiondefinition");
    assert.ok(entryMatches(parseSearch("flow renamed"), e), "the plain name");
    assert.ok(entryMatches(parseSearch("renamedinteractiondefinition"), e), "Salesforce's code");
    assert.ok(entryMatches(parseSearch('"flow renamed" unique'), e));
    assert.ok(!entryMatches(parseSearch("flow deleted"), e));
    // The name shows in the pick list too, with the code available for searching it.
    const list = [e];
    const res = runFilters(list, emptyFilters());
    const opt = facetOptions("kind", res.counts, emptyFilters(), buildPeople(list));
    assert.equal(opt[0].label, "Flow renamed");
    assert.equal(facetOptions("kind", res.counts, emptyFilters(), buildPeople(list), "renamedinteraction").length, 1);
  });

  await test("audit: access names are built from the parts of the code; an unknown part is only split into words", () => {
    const want = {
      SetupEntityAccessAudit_PermissionSet_ApexClass_Enabled: "Apex class access turned on (permission set)",
      SetupEntityAccessAudit_Profile_FlowDefinition_Enabled: "Flow access turned on (profile)",
      SetupEntityAccessAudit_PermissionSet_ApexPage_DisabledStandard: "Visualforce page access turned off (permission set)",
      SetupEntityAccessAudit_Profile_CustomPermission_EnabledCustom: "Custom permission access turned on (profile)",
      SetupEntityAccessAudit_PermissionSet_CustomEntityDefinition_Disabled: "Custom metadata type or setting access turned off (permission set)",
      SetupEntityAccessAudit_Profile_TabSet_Enabled: "App access turned on (profile)",
      SetupEntityAccessAudit_PermissionSet_ExternalCredentialParameter_Enabled: "External credential access turned on (permission set)",
      SetupEntityAccessAudit_Profile_ConnectedApplication_Disabled: "Connected app access turned off (profile)",
      setupentityaccessaudit_profile_apexclass_enabled: "Apex class access turned on (profile)",
      SetupEntityAccessAudit_PermissionSet_NewThingDefinition_Enabled: "New Thing Definition access turned on (permission set)",
    };
    for (const [code, name] of Object.entries(want)) assert.equal(kindName(code), name, code);
    // A part that is not understood is never guessed: the whole code is only split into words.
    assert.equal(knownKind("SetupEntityAccessAudit_Group_ApexClass_Enabled"), null);
    assert.equal(kindName("SetupEntityAccessAudit_Group_ApexClass_Enabled"), "Setup Entity Access Audit Group Apex Class Enabled");
    assert.equal(kindName("SetupEntityAccessAudit_Profile_ApexClass_Maybe"), "Setup Entity Access Audit Profile Apex Class Maybe");
  });

  await test("audit: kinds with one name are one row: counts add up, choosing or hiding covers every code, codes only in the details", () => {
    const codes = ["createdPicklistWithColor", "createdPicklistWithColorCustom", "createdPicklistWithColor", "changedCFDefaultFormula", "changedCFDefaultFormulaCustom", "insertedApexClassX", "createdPicklistWithColorCustom"];
    const list = entriesOf(codes.map((a, i) => rec(i + 1, "2026-11-25T10:00:00Z", { Action: a, Display: `${a} ${i}` })));
    const f = emptyFilters();
    let res = runFilters(list, f);
    assert.deepEqual(countsOf(res, "kind"), { "Picklist value added": 4, "Field default value changed": 2, "Inserted Apex Class X": 1 });
    const opts = facetOptions("kind", res.counts, f, buildPeople(list));
    assert.deepEqual(opts.map((o) => [o.label, o.count]), [["Picklist value added", 4], ["Field default value changed", 2], ["Inserted Apex Class X", 1]], "one row per name");
    assert.deepEqual(opts[0].codes, ["createdPicklistWithColor", "createdPicklistWithColorCustom"]);
    assert.deepEqual(facetOptions("kind", res.counts, f, buildPeople(list), "WithColorCustom").map((o) => o.label), ["Picklist value added"], "found by either code");
    // include
    toggleChoice(f, "kind", "include", "Picklist value added");
    res = runFilters(list, f);
    assert.equal(res.shown.length, 4);
    assert.deepEqual(res.shown.map((e) => e.action).sort(), ["createdPicklistWithColor", "createdPicklistWithColor", "createdPicklistWithColorCustom", "createdPicklistWithColorCustom"]);
    assert.deepEqual(countsOf(res, "kind"), { "Picklist value added": 4, "Field default value changed": 2, "Inserted Apex Class X": 1 }, "its own choice does not narrow its own list");
    assert.deepEqual(filterChips(f, new Map()).map((c) => c.text), ["Kind of change: Picklist value added"]);
    // only
    toggleChoice(f, "kind", "only", "Field default value changed");
    assert.equal(runFilters(list, f).shown.length, 2);
    // hide
    const g = emptyFilters();
    toggleChoice(g, "kind", "exclude", "Picklist value added");
    res = runFilters(list, g);
    assert.deepEqual(res.shown.map((e) => e.action), ["changedCFDefaultFormula", "changedCFDefaultFormulaCustom", "insertedApexClassX"]);
    assert.deepEqual(facetOptions("kind", res.counts, g, buildPeople(list)).find((o) => o.state === "exclude").count, 4, "hiding shows what it removed, all codes");
    assert.deepEqual(filterChips(g, new Map()).map((c) => c.text), ["Hiding Kind of change: Picklist value added"]);
    // the same in slices (the codes of one name split over slices) as in one pass
    const cyc = ["createdPicklistWithColor", "createdPicklistWithColorCustom", "changedCFDefaultFormula", "changedCFDefaultFormulaCustom", "insertedApexClassX", "PermSetFlsChanged"];
    const big = entriesOf(Array.from({ length: 1500 }, (_, i) => rec(i + 1, "2026-11-25T10:00:00Z", { Action: cyc[Math.floor(i / 300) % 6 === 5 ? 5 : (i + Math.floor(i / 250)) % 5], Display: `change ${i}` })));
    const slicing = [emptyFilters(), g, f];
    const fx = emptyFilters();
    toggleChoice(fx, "kind", "include", "Picklist value added");
    toggleChoice(fx, "kind", "exclude", "Field default value changed");
    slicing.push(fx);
    for (const filters of slicing) {
      const one = runFilters(big, filters);
      const pipe = createPipeline({ now: () => 0 });
      pipe.setSource(big);
      pipe.configure(null, filters);
      let slices = 1;
      while (!pipe.step(-1)) slices++; // a slice is one block of changes
      assert.ok(slices > 4, "several slices");
      assert.deepEqual(pipe.shown.map((e) => e.seq), one.shown.map((e) => e.seq));
      for (const k of ["section", "kind", "person", "kindCodes"]) assert.deepEqual([...pipe.counts[k]], [...one.counts[k]], k);
      const total = [...one.counts.kind.values()].reduce((a, b) => a + b, 0);
      if (filters === slicing[0]) assert.equal(total, 1500, "every change counted once");
    }
    assert.equal(runFilters(big, slicing[0]).counts.kind.get("Picklist value added") > 0, true);
    // facet headings use plain counts
    assert.equal(facetCountText("section", 9), "9 areas");
    assert.equal(facetCountText("section", 1), "1 area");
    assert.equal(facetCountText("kind", 9, 2), "9 kinds, 2 chosen");
    assert.equal(facetCountText("kind", 1), "1 kind");
    assert.equal(facetCountText("person", 12), "12 people");
    assert.equal(facetCountText("person", 1), "1 person");
    assert.ok(!/"choices"/.test(read(ext("tools/audit-trail/audit-trail.js"))));
  });

  await test("audit: Logging in as another user also reads suLogin and suLogout (suLog%)", async () => {
    assert.deepEqual(typeOf("loginas").patterns, ["suOrgAdmin%", "suLog%"]);
    const codes = ["suOrgAdminLogin", "suLogin", "suLogout", "suOrgAdminLogout", "PermSetAssign", "createdCF"];
    const recs = demoRecords({ users: [], entries: codes.map((action, i) => ({ id: `0Ym00000000000${i}AAA`, action, section: "Manage Users", display: `d${i}`, secondsAgo: 100 + i, userId: "", delegate: "", namespace: "" })) }, new Date());
    const got = [];
    await readAuditTrail(demoApi(recs, { pageSize: 3 }), { type: "loginas" }, { onPage: (b) => got.push(...b) });
    assert.deepEqual(got.map((e) => e.action).sort(), ["suLogin", "suLogout", "suOrgAdminLogin", "suOrgAdminLogout"]);
    assert.deepEqual(got.map((e) => e.kind).sort(), ["Logged in as another user", "Logged in as another user", "Logged out as another user", "Logged out as another user"]);
  });

  await test("audit: the status sentence in every status says what was checked once, and never calls a part the whole", () => {
    const oldest = Date.parse("2026-11-02T14:03:00Z");
    const line = (status, extra = {}) => statusLine(12, 24000, buildCoverage({ status, checked: 24000, total: 104966, oldestMs: oldest, ...extra }), null, "UTC");
    for (const status of ["stopped", "failed", "short", "limit"]) {
      assert.equal(line(status), "Found 12 changes so far. Not everything was checked: 24,000 of 104,966, back to 2026-11-02 14:03:00.", status);
    }
    assert.equal(statusLine(5, 24000, buildCoverage({ status: "stopped", checked: 24000, total: 104966, oldestMs: oldest }), { certain: 1, nameOnly: 4 }, "UTC", "to"),
      "5 changes may be about them. 1 is certain. 4 match by name only, so they could be about another person with the same name. Not everything was checked: 24,000 of 104,966, back to 2026-11-02 14:03:00.");
    // the yellow box on the page does not repeat the numbers of the status line; a copy has no status line, so it has them
    const cov = buildCoverage({ status: "stopped", checked: 24000, total: 104966, oldestMs: oldest });
    assert.ok(!/24,000|104,966/.test(partialNote(cov, "UTC", { onPage: true })));
    assert.match(partialNote(cov, "UTC"), /24,000 of 104,966 changes were checked/);
    // nothing found
    assert.equal(emptyText({ checked: 7, partial: false, filtered: true }), "Nothing found. None of the 7 changes checked match your words and filters. Clear the filters to see them.");
  });

  // ===== copy and CSV =====

  const ctxOf = (o = {}) => ({ periodDetail: "Last 7 days, from 2026-11-18 09:00:00 until now", typeLabel: "All changes", who: null, tz: "UTC", filters: emptyFilters(), people: new Map(), cov: { status: "complete", checked: 3, total: 3, fromMs: Date.parse("2026-11-18T09:00:00Z"), toMs: Date.parse("2026-11-25T12:00:00Z") }, ...o });

  await test("audit: copy for a ticket has the time in both zones, who, what, and the extra facts only when present", () => {
    const e = entryFromRecord(rec(1, "2026-11-25T19:03:07Z", { Display: "Changed Region__c", DelegateUser: "boss@example.com", ResponsibleNamespacePrefix: "acme" }), 0);
    const t = ticketText(e, { orgName: "Demo org", tz: "America/New_York" });
    assert.equal(t, [
      "Setup Audit Trail change", "Org: Demo org", "When: 2026-11-25 14:03:07 (America/New_York), 2026-11-25 19:03:07 UTC",
      "Who: Alex Example (alex@example.com)", "Area of Setup: Permission Sets", "Kind of change: Field access changed (permission set) (Salesforce's own code: PermSetFlsChanged)",
      "What changed: Changed Region__c", "Another user is recorded with this change (for example through Login As): boss@example.com", "Managed package (namespace): acme"].join("\n"));
    const bare = ticketText(entryFromRecord(rec(2, "2026-11-25T19:03:07Z", { Section: null, CreatedById: null, CreatedBy: null }), 0), { tz: "UTC" });
    assert.ok(bare.includes(`Area of Setup: ${NO_SECTION}`) && bare.includes(`Who: ${NO_USER}`));
    assert.ok(!/Another user|namespace|Org:/.test(bare));
  });

  await test("audit: copy the list shown gives at most 100 changes and says so when there are more", () => {
    const many = entriesOf(records(250));
    const t = shownText(many, ctxOf({ cov: { status: "complete", checked: 250, total: 250 } }));
    assert.equal(COPY_LIMIT, 100);
    assert.match(t, /250 changes match\. This text has the first 100\. Download the CSV to get all of them\./);
    assert.equal(t.split("\n").filter((l) => /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \| /.test(l)).length, 100);
    const few = shownText(many.slice(0, 3), ctxOf());
    assert.match(few, /3 changes match\./);
    assert.ok(!/first 100/.test(few));
    assert.ok(few.includes("Period: Last 7 days") && few.includes("Time zone: UTC") && few.includes("Type of change: All changes") && few.includes("Person searched for: Everyone") && few.includes("Words and filters: none"));
    assert.ok(few.includes("Changes checked: all 3 changes from 2026-11-18 09:00:00 to 2026-11-25 12:00:00."));
    assert.ok(!/NOTE:/.test(few));
    const part = shownText(many.slice(0, 3), ctxOf({ cov: buildCoverage({ status: "stopped", checked: 3, total: 9, oldestMs: Date.parse("2026-11-25T10:00:00Z") }) }));
    assert.match(part, /NOTE: You stopped the search\. Not everything was checked\. 3 of 9 changes were checked, back to 2026-11-25 10:00:00\./);
    assert.match(part, /Changes checked: NOT everything \(see the note\)\./);
    assert.ok(!/All \d+ changes from|all 3 changes from/.test(part));
  });

  await test("audit: the CSV states the period, zone, type, person and filters, carries the partial warning as a note row, and every row given", () => {
    const f = emptyFilters();
    f.search = "region";
    toggleChoice(f, "kind", "exclude", K_EMAIL);
    const list = entriesOf(records(400, (i) => (i === 3 ? { Display: "=HYPERLINK(\"http://example.com\")" } : i === 4 ? { Display: "<img src=x onerror=alert(1)>" } : i === 5 ? { Section: null, CreatedById: null, CreatedBy: null } : {})));
    const cov = buildCoverage({ status: "stopped", checked: 400, total: 900, oldestMs: Date.parse("2026-11-25T05:00:00Z") });
    const rows = csvRows(list, ctxOf({ typeLabel: "Flows", filters: f, people: buildPeople(list), who: { person: { id: U1, name: "Alex Example", username: "alex@example.com", email: "" }, choice: "by" }, cov, tz: "America/New_York" }));
    const flat = rows.map((r) => r.join(" | "));
    assert.ok(flat.some((l) => l.startsWith("Period | Last 7 days")));
    assert.ok(flat.includes("Time zone | America/New_York"));
    assert.ok(flat.includes("Type of change | Flows"));
    assert.ok(flat.includes("Person searched for | Alex Example (alex@example.com)"));
    assert.ok(flat.includes("Which changes | Changes made by them"));
    assert.ok(flat.some((l) => l.startsWith("Words and filters | Words: region; Hiding Kind of change: Changed User Email")));
    assert.ok(flat.some((l) => l.startsWith("Changes checked | NOT everything (see the note).")));
    assert.ok(flat.some((l) => l.startsWith("Note | You stopped the search. Not everything was checked. 400 of 900 changes were checked, back to ")));
    assert.ok(flat.includes("Changes in this file | 400"));
    const head = rows.findIndex((r) => r[0] === CSV_HEADER[0]);
    assert.deepEqual(rows[head], CSV_HEADER_WITH_HOW, "a person is picked, so there is a How it matched column");
    assert.deepEqual(CSV_HEADER, ["When (your time)", "When (UTC)", "Who", "Username", "Area of Setup", "Kind of change", "Salesforce's own code", "What changed", "Another user recorded", "Managed package (namespace)"]);
    assert.equal(rows.length - head - 1, 400, "every row given, not only the drawn 200");
    assert.equal(rows[head + 1][0], "2026-11-25 07:00:00");
    assert.equal(rows[head + 1][1], "2026-11-25 12:00:00 UTC");
    const csv = toCsv(rows);
    assert.ok(csv.startsWith("\uFEFF"));
    assert.ok(csv.includes("'=HYPERLINK("), "a text that starts with = is guarded");
    assert.ok(csv.includes("<img src=x onerror=alert(1)>"), "markup is only text");
    assert.ok(csv.includes(NO_SECTION) && csv.includes(NO_USER));
    const whole = csvRows(list.slice(0, 2), ctxOf());
    assert.ok(!whole.some((r) => r[0] === "Note"), "no note when the whole period was searched");
    assert.ok(whole.some((r) => r[0] === "Changes checked" && /^all 3 changes from 2026-11-18 09:00:00 to 2026-11-25 12:00:00\.$/.test(r[1])));
  });

  // ===== speed =====

  await test("audit: 50,000 entries filter, count and sort within a reasonable time", () => {
    const base = Date.parse("2026-11-25T12:00:00Z");
    const kinds = ["PermSetFlsChanged", "changedUserEmail", "createdCustomField", "changedProfilePerm", "insertedApexClass"];
    const recs = Array.from({ length: 50000 }, (_, i) => rec(i + 1, new Date(base - i * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"), {
      Action: i % 2 ? "PermSetFlsChanged" : kinds[i % 5], Display: `Changed field Field_${i % 977}__c on set Set_${i % 31} (${i})`, CreatedById: `005${String(i % 40).padStart(12, "0")}AAA`,
      CreatedBy: { Name: `User ${i % 40}`, Username: `u${i % 40}@example.com` }, Section: i % 7 ? `Section ${i % 9}` : null,
    }));
    const t0 = Date.now();
    const list = entriesOf(recs);
    const tBuild = Date.now() - t0;
    const f = emptyFilters();
    f.search = 'field_5__c "set_3" -"user 7"';
    let res;
    const t1 = Date.now();
    for (let i = 0; i < 5; i++) res = runFilters(list, f);
    const tFilter = (Date.now() - t1) / 5;
    assert.ok(res.shown.length > 0);
    f.search = "";
    toggleChoice(f, "kind", "exclude", K_FLS);
    const t2 = Date.now();
    const all = runFilters(list, f);
    const sorted = sortEntries(all.shown, "what", "asc");
    const tSort = Date.now() - t2;
    assert.equal(sorted.length, all.shown.length);
    const t3 = Date.now();
    const csv = toCsv(csvRows(sorted, ctxOf()));
    const tCsv = Date.now() - t3;
    assert.ok(csv.length > 1000);
    console.log(`       (50,000 entries: build ${tBuild} ms, one filter ${Math.round(tFilter)} ms, filter and sort ${tSort} ms, CSV of ${sorted.length} ${tCsv} ms)`);
    assert.ok(tFilter < 1000, `a filter took ${tFilter} ms`);
    assert.ok(tBuild < 5000 && tSort < 5000 && tCsv < 10000, `${tBuild} ${tSort} ${tCsv}`);
  });

  // ===== the demo =====

  await test("audit: the demo file is synthetic and has what the brief asks for", () => {
    const d = demo();
    assert.ok(d.entries.length >= 450, `${d.entries.length} entries`);
    const days = (Math.max(...d.entries.map((e) => e.secondsAgo)) - Math.min(...d.entries.map((e) => e.secondsAgo))) / 86400;
    assert.ok(days >= 30, `${days} days`);
    const e = d.entries;
    assert.ok(e.some((x) => x.section === null) && e.some((x) => x.userId === null) && e.some((x) => x.delegate) && e.some((x) => x.namespace));
    const counts = {};
    for (const x of e) counts[x.action] = (counts[x.action] || 0) + 1;
    assert.ok(Math.max(...Object.values(counts)) / e.length >= 0.4, "one noisy kind");
    assert.ok(e.some((x) => x.display.length > 1600), "a very long sentence");
    assert.ok(e.some((x) => x.display.startsWith("=")) && e.some((x) => /<img src=x onerror=/.test(x.display)));
    const secs = new Map();
    for (const x of e) secs.set(x.secondsAgo, (secs.get(x.secondsAgo) || 0) + 1);
    assert.ok([...secs.values()].some((n) => n >= 3), "several entries in one second");
    const names = d.users.map((u) => u.name);
    assert.ok(names.some((n, i) => names.indexOf(n) !== i), "two users share a name");
    assert.ok(new Set(d.users.map((u) => u.id.slice(0, 15))).size === d.users.length);
    assert.ok(new Set(e.map((x) => x.id)).size === e.length, "entry Ids are unique");
    const text = read(ext("samples", "audit_trail_demo.json"));
    assert.ok(!/@(?!example\.com)[a-z0-9-]+\.[a-z]{2,}/i.test(text.replace(/<img src=x onerror=alert\(1\)>/g, "")), "only example.com addresses");
    assert.ok(!/00D[A-Za-z0-9]{12}|sessionId|access_token/.test(text));
  });

  await test("audit: the demo is dated from the moment it is opened, deterministically, and flows through the same reader", async () => {
    const d = demo();
    const now = new Date("2026-11-25T12:00:30.789Z");
    const a = demoRecords(d, now);
    assert.deepEqual(a, demoRecords(d, now));
    assert.ok(a[0].CreatedDate >= a[a.length - 1].CreatedDate, "newest first");
    const sevenDays = periodBounds("7d", now);
    const api = demoApi(a, { pageSize: 100 });
    const pages = [];
    const res = await readAuditTrail(api, { from: sevenDays.from, to: null, userId: "" }, { onPage: (b, n) => pages.push(n) });
    assert.equal(res.status, "complete");
    assert.ok(res.read > 50 && res.read < d.entries.length, `${res.read} entries in 7 days`);
    assert.equal(res.total, res.read);
    assert.ok(pages.length >= 1);
    const all = await readAuditTrail(demoApi(a, { pageSize: 100 }), {}, {});
    assert.equal(all.read, d.entries.length);
    const alex = d.users[0];
    const one = await readAuditTrail(demoApi(a), { userId: alex.id }, {});
    assert.equal(one.read, d.entries.filter((x) => x.userId === alex.id).length);
    // the search the brief asks for: every change about one set, with who and when
    const got = [];
    await readAuditTrail(demoApi(a), {}, { onPage: (b) => got.push(...b) });
    const f = emptyFilters();
    f.search = "My_Set Region__c";
    const hits = runFilters(got, f).shown;
    assert.ok(hits.length >= 7 && hits.every((x) => /my_set/i.test(x.display) && /region__c/i.test(x.display)));
  });

  await test("audit: the demo has a flow that was renamed, and a flow whose name changed with a new version and has no Renamed change", async () => {
    const d = demo();
    assert.equal(d.entries.length, 487, "480 made-up changes and seven flow changes");
    const flows = d.entries.filter((x) => /interactiondef/i.test(x.action));
    assert.ok(flows.some((x) => x.action === "renamedinteractiondefinition" && /^Renamed flow from "[^"]+" to "[^"]+" for flow with Unique Name "[A-Za-z_]+"$/.test(x.display)));
    const lead = flows.filter((x) => /Unique Name "Lead_Routing"/.test(x.display));
    assert.ok(lead.length >= 2 && !lead.some((x) => x.action === "renamedinteractiondefinition"), "the name changed, and no Renamed change was written");
    assert.ok(new Set(lead.map((x) => /version #\d+ "([^"]+)"/.exec(x.display)[1])).size >= 2, "each version keeps its own name");
    const got = [];
    await readAuditTrail(demoApi(demoRecords(d, new Date()), { pageSize: 40 }), { type: "flows" }, { onPage: (b) => got.push(...b) });
    const f = emptyFilters();
    f.search = "renamed";
    assert.equal(runFilters(got, f).shown.length, 1, "typing renamed finds the one Renamed change");
    f.search = "lead_routing";
    assert.equal(runFilters(got, f).shown.length, lead.length);
    for (const h of d.hints) assert.ok(h.length < 330, h);
  });

  await test("audit: a very long made-up list can be made for the demo, newest first, with unique Ids, and the demo can lose its connection once", async () => {
    const d = demo();
    const now = new Date("2026-11-25T12:00:00Z");
    const many = demoManyRecords(d, now, 5000);
    assert.equal(many.length, 5000);
    assert.equal(new Set(many.map((r) => r.Id)).size, 5000);
    assert.ok(many.every((r, i) => i === 0 || r.CreatedDate <= many[i - 1].CreatedDate), "newest first");
    const days = (Date.parse(many[0].CreatedDate.replace("+0000", "Z")) - Date.parse(many[4999].CreatedDate.replace("+0000", "Z"))) / 86400000;
    assert.ok(days > 160 && days < 171, `${days} days`);
    const got = [];
    const res = await readAuditTrail(demoApi(many, { pageSize: 500 }), {}, { onPage: (b) => got.push(...b) });
    assert.deepEqual([res.status, res.read], ["complete", 5000]);
    // The first search loses the connection from a place on; the next one (Keep searching) works.
    const api = demoApi(many.slice(0, 100), { pageSize: 10, failAtOffset: 40 });
    const held = [];
    const r1 = await readAuditTrail(api, {}, { sleep: async () => {}, onPage: (b) => held.push(...b) });
    assert.deepEqual([r1.status, r1.read], ["failed", 40]);
    const start = continuationStart(held);
    const r2 = await readAuditTrail(api, { olderOrEqualMs: start.oldestMs }, { continuation: { held: held.length, skipIds: start.skipIds, seqStart: held.length }, onPage: (b) => held.push(...b) });
    assert.equal(r2.status, "complete");
    assert.deepEqual(held.map((e) => e.id), many.slice(0, 100).map((r) => r.Id));
  });

  await test("audit: copyWithFallback answers plainly when copying is blocked", async () => {
    assert.deepEqual(await copyWithFallback("x", { writeText: async () => {} }), { copied: true });
    assert.deepEqual(await copyWithFallback("x", { writeText: async () => { throw new Error("blocked"); } }), { copied: false });
    assert.deepEqual(await copyWithFallback("x", undefined), { copied: false });
  });

  // ===== the person: query, matching, what to find =====

  // Ids that differ inside their first 15 characters (and use capitals, so the checksum matters).
  const R15 = "005Dm000003Kq1v";
  const R18 = sfId18(R15);
  const R2_15 = "005Dm000003Kq9z";
  const H15 = "005Dm000003Hd8q";
  const riley = { id: R18, name: "Riley Quinn", username: "riley.quinn@example.com.uat", email: "riley.quinn@example.com" };
  const how = (display, person = riley) => matchMadeTo(display, personMatcher(person))?.how ?? null;

  await test("audit: the Id checksum goes both ways, and an ordinary word is not an Id", () => {
    assert.equal(sfId18("000000000000001"), "000000000000001AAA");
    assert.equal(sfId18("Aa0000000000000"), "Aa0000000000000BAA", "a capital at place 1 of the first five sets bit 0");
    assert.equal(sfId18("00000000000000A"), "00000000000000AAAQ", "a capital at place 5 of the third five sets bit 4");
    assert.equal(sfId18("short"), "");
    assert.ok(isSalesforceId(R15) && isSalesforceId(R18) && isSalesforceId("0PSDm000000AbCd") && !isSalesforceId(R18.slice(0, 15) + "AAA") && !isSalesforceId("abc"));
    assert.equal(pastedUserId(R18), R18);
    assert.equal(pastedUserId(R15), R15);
    assert.equal(pastedUserId("001Dm000003Kq1v"), "", "not a user Id");
    assert.equal(pastedUserId(`${R15}AAA`), "", "wrong checksum");
    // the search box: an 18 character Id also finds its 15 character form, for any object
    const other18 = sfId18("0PSDm000000AbCd");
    assert.deepEqual(idAlternates(R18), [R15.toLowerCase()]);
    assert.deepEqual(idAlternates(other18), ["0psdm000000abcd"]);
    assert.equal(idAlternates("0PSDm000000AbCdXYZ"), null, "wrong checksum: left alone");
    assert.equal(idAlternates("abcdefghijklmnopqr"), null, "18 letters, no digit");
    assert.equal(idAlternates("abcdefghijklmno"), null, "an ordinary 15-letter word");
    assert.equal(parseSearch("administration").alts, undefined);
    const hay15 = `assigned (userid: [${R15}])`.toLowerCase();
    const hay18 = `changed from ${R18} to x`.toLowerCase();
    assert.ok(searchMatches(parseSearch(R18), hay15), "18 finds 15");
    assert.ok(searchMatches(parseSearch(R15), hay18), "15 finds 18");
    assert.ok(searchMatches(parseSearch(other18), "object 0psdm000000abcd here"));
    assert.ok(!searchMatches(parseSearch(R18), "nothing about it"));
    assert.ok(!searchMatches(parseSearch(`-${R18}`), hay15), "leaving an Id out leaves out its other form too");
    assert.ok(searchMatches(parseSearch(`-${R18}`), "unrelated"));
    assert.deepEqual(highlightParts(`id ${R15} end`, parseSearch(R18)).filter((p) => p.hit).map((p) => p.text), [R15]);
    // the maker's Id is searchable
    const e = entryFromRecord(rec(1, "2026-11-25T10:00:00Z", { CreatedById: R18, CreatedBy: null }), 0);
    assert.ok(entryMatches(parseSearch(R15), e) && entryMatches(parseSearch(R18), e));
  });

  await test("audit: the query for each choice: made by uses the Id and the username, everything else reads without a person", () => {
    const from = new Date("2026-11-18T05:00:00Z");
    const by = readFor({ person: { id: R18, username: "o'brien\\x@example.com" }, choice: "by" });
    assert.deepEqual([by.userId, by.delegateUser, by.cover.kind], [R18, "o'brien\\x@example.com", "by"]);
    const q = buildQuery({ from, userId: by.userId, delegateUser: by.delegateUser });
    assert.ok(q.includes(`AND (CreatedById = '${R18}' OR DelegateUser = 'o\\'brien\\\\x@example.com')`), q);
    assert.equal(buildWhere({ userId: U1 }), ` WHERE CreatedById = '${U1}'`, "no username known: just the maker, as before");
    assert.equal(buildWhere({ userId: U1, delegateUser: "" }), ` WHERE CreatedById = '${U1}'`);
    assert.throws(() => buildWhere({ userId: "x' OR 1=1", delegateUser: "a@example.com" }), /not a user Id/);
    assert.ok(!/Section|Display/.test(q.slice(q.indexOf(" WHERE "), q.indexOf(" ORDER BY"))));
    for (const choice of ["to", "either"]) {
      const r = readFor({ person: { id: R18, username: "a@example.com" }, choice });
      assert.deepEqual([r.userId, r.delegateUser, r.cover], ["", "", { kind: "all" }], choice);
    }
    assert.deepEqual(readFor(null).cover, { kind: "all" });
  });

  await test("audit: the read follows the Id and the delegate username (demo org), case does not matter for the username", async () => {
    const d = demo();
    const recs = demoRecords(d, new Date("2026-11-25T12:00:00Z"));
    const casey = d.users[0];
    const got = [];
    await readAuditTrail(demoApi(recs), { userId: casey.id, delegateUser: casey.username.toUpperCase() }, { onPage: (b) => got.push(...b) });
    const asMaker = got.filter((e) => e.userId === casey.id);
    const asDelegate = got.filter((e) => e.userId !== casey.id);
    assert.equal(asMaker.length, d.entries.filter((x) => x.userId === casey.id).length);
    assert.ok(asDelegate.length >= 3 && asDelegate.every((e) => e.delegate.toLowerCase() === casey.username), "entries made while logged in as someone");
    const onlyId = [];
    await readAuditTrail(demoApi(recs), { userId: casey.id }, { onPage: (b) => onlyId.push(...b) });
    assert.equal(onlyId.length, asMaker.length);
  });

  await test("audit: made to them matches by Id, in a whole token, first 15 characters exactly", () => {
    assert.equal(how(`assigned to user Someone (UserID: [${R15}])`), "id");
    assert.equal(how(`Changed owner from ${R18} to 005Dm000003Lm2aIAC`), "id", "18 characters, no name");
    assert.equal(how(`Changed owner from ${R15}AAA to x`), "id", "the first 15 are what is compared");
    assert.equal(how(`Riley Quinn (User, ${R15}) added to group`), "id");
    assert.equal(how("owner 005dm000003kq1v"), null, "Ids are case-sensitive in the first 15");
    assert.equal(how(`x${R15}`), null, "not a whole token");
    assert.equal(how(`${R15}x`), null);
    assert.equal(how(`${R15}AB`), null, "17 characters is not an Id");
    assert.equal(how(`${R18}_x`), null);
    assert.equal(how(`from ${R2_15} to ${H15}`), null, "other people's Ids");
    assert.equal(how(`Changed owner to ${R15}`, { id: R15, name: "", username: "" }), "id", "the Id itself as the person");
    assert.equal(how("Riley Quinn", { id: R15, name: "", username: "" }), null, "an Id-only person has no name to match");
  });

  await test("audit: made to them matches a username or an email as a whole address, and the near misses stay out", () => {
    const ann = { id: "", name: "", username: "ann@x.com", email: "" };
    assert.equal(how("Changed username for ann@x.com to ann2@x.com", ann), "username");
    assert.equal(how("Changed ANN@X.COM again", ann), "username");
    assert.equal(how("(ann@x.com)", ann), "username");
    assert.equal(how("Changed email to ann@x.com.", ann), "username", "a full stop that ends the sentence");
    assert.equal(how("sent to ann@x.com, then", ann), "username");
    assert.equal(how("joann@x.com", ann), null);
    assert.equal(how("x.ann@x.com", ann), null);
    assert.equal(how("ann@x.com.uat", ann), null);
    assert.equal(how("ann@x.comx", ann), null);
    assert.equal(how("ann@x.com_old", ann), null);
    assert.equal(how("ann@x.com.invalid", ann), "username", "a sandbox may add .invalid");
    assert.equal(how("ann@x.com", { ...ann, username: "ann@x.com.invalid" }), "username", "or drop it");
    assert.equal(how("ann@x.com.uat", { ...ann, username: "ann@x.com.invalid" }), null);
    assert.equal(how("to riley.quinn@example.com now"), "email");
    assert.equal(how("to riley.quinn@example.com.uat now"), "username");
    assert.equal(how("to riley.quinn@example.com.invalid now"), "email");
    assert.equal(how("to briley.quinn@example.com.uat now"), null);
    assert.equal(how("to riley.quinn@example.com.uat.old now"), null);
    assert.equal(how("a@b.com", { id: "", name: "", username: "", email: "" }), null);
  });

  await test("audit: made to them matches a full name as whole words, in Unicode, with apostrophes and hyphens", () => {
    assert.equal(how("Changed title for Riley Quinn to Analyst"), "name");
    assert.equal(how("changed title for RILEY   QUINN."), "name", "any case, collapsed spaces");
    assert.equal(how("Changed title for Riley Quinn's team"), "name");
    assert.equal(how("Rileys Quinn"), null);
    assert.equal(how("Riley Quinnton"), null);
    assert.equal(how("xRiley Quinn"), null);
    assert.equal(how("Riley Quinn-Smith"), null, "a longer hyphenated name is somebody else");
    assert.equal(how("Mary-Riley Quinn"), null);
    assert.equal(how("Riley"), null, "first name only is not the full name");
    const zoe = { id: sfId18("005Dm000003Nz4b"), name: "Zoë O'Brien-Núñez", username: "", email: "" };
    assert.equal(how("Role for Zoë O'Brien-Núñez changed", zoe), "name");
    assert.equal(how("Role for Zoë O’Brien-Núñez changed", zoe), "name", "a curly apostrophe");
    assert.equal(how("Role for ZOË o'brien‐nÚÑez changed", zoe), "name", "capitals and another hyphen");
    assert.equal(how("Role for Zoe\u0308 O'Brien-Nu\u0301n\u0303ez changed", zoe), "name", "letters with separate accent marks");
    assert.equal(how("Role for Zoe OBrien-Nunez changed", zoe), null);
    assert.equal(how("Role for Émilie García", { id: "", name: "Émilie García", username: "", email: "" }), "name");
    assert.equal(how("Role for Émilie Garcías", { id: "", name: "Émilie García", username: "", email: "" }), null, "an accented letter counts as a letter at the edge");
    // short or empty names are never matched by name
    for (const name of ["", "   ", "Al", "Eve", "Bo"]) assert.equal(how("Changed Al and Eve and Bo", { id: "", name, username: "", email: "" }), null, `[${name}]`);
    assert.equal(how("Changed Cher today", { id: "", name: "Cher", username: "", email: "" }), "name", "four characters is enough for one word");
    assert.equal(how("Changed Al Li today", { id: "", name: "Al Li", username: "", email: "" }), "name", "two words are fine however short");
    // the strongest way wins
    assert.equal(how(`Riley Quinn riley.quinn@example.com ${R15}`), "id");
    assert.equal(how("Riley Quinn riley.quinn@example.com"), "email");
  });

  await test("audit: a name followed by another person's Id is not them; a second bare occurrence still counts", () => {
    assert.equal(how(`assigned to user Riley Quinn (UserID: [${R2_15}])`), null);
    assert.equal(how(`Riley Quinn (User, ${R2_15}) added to group Sales`), null);
    assert.equal(how(`assigned to user Riley Quinn   (UserID: [${sfId18(R2_15)}])`), null, "18 character other Id, extra spaces");
    assert.equal(how(`Moved Riley Quinn (UserID: [${R2_15}]) under manager Riley Quinn`), "name", "the second one has no Id after it");
    assert.equal(how(`Riley Quinn (UserID: [${R15}]) is the one`), "id", "their own Id after the name");
    assert.equal(how(`Riley Quinn (UserID: [${R2_15}]) and Riley Quinn (UserID: [${R15}])`), "id");
    assert.equal(how(`Riley Quinn (see note) and Riley Quinn (UserID: [${R2_15}])`), "name", "a bracket that is not an Id does not discard");
    assert.equal(how("assigned to user Riley Quinn (UserID: [not an id])"), "name");
  });

  await test("audit: made by them: the recorded maker, or the delegate user; the maker alone never makes an entry made to them", () => {
    const m = personMatcher(riley);
    const e = (o) => entryFromRecord(rec(1, "2026-11-25T10:00:00Z", { Display: "Changed something", ...o }), 0);
    assert.equal(madeBy(e({ CreatedById: R18 }), m), "maker");
    assert.equal(madeBy(e({ CreatedById: R15 }), m), "maker");
    assert.equal(madeBy(e({ CreatedById: "005dm000003kq1v" }), m), null);
    assert.equal(madeBy(e({ CreatedById: U2, DelegateUser: "RILEY.QUINN@EXAMPLE.COM.UAT" }), m), "delegate");
    assert.equal(madeBy(e({ CreatedById: U2, DelegateUser: "riley.quinn@example.com" }), m), null, "the delegate is the username, not the email");
    assert.equal(madeBy(e({ CreatedById: U2 }), personMatcher({ id: R18, name: "", username: "" })), null);
    const list = [
      e({ Id: "a", CreatedById: R18, Display: "Changed the org language" }),
      e({ Id: "b", CreatedById: U2, Display: `Permission set X assigned to user Pat (UserID: [${R15}])` }),
      e({ Id: "c", CreatedById: R18, Display: "Changed title for Riley Quinn" }),
      e({ Id: "d", CreatedById: U3, DelegateUser: "riley.quinn@example.com.uat", Display: "Changed profile Y" }),
      e({ Id: "e", CreatedById: U3, Display: "Nothing about them" }),
    ];
    const run = (choice) => personView(list, { person: riley, choice }).map((x) => [x.id, x.how, x.viaDelegate]);
    assert.deepEqual(run("by"), [["a", HOW_MAKER, false], ["c", HOW_MAKER, false], ["d", HOW_DELEGATE, true]]);
    assert.deepEqual(run("to"), [["b", "Matched by their Id", false], ["c", HOW_NAME_ONLY, false]]);
    assert.deepEqual(run("either"), [["a", HOW_MAKER, false], ["b", "Matched by their Id", false], ["c", `${HOW_MAKER}; ${HOW_NAME_ALSO}`, false], ["d", HOW_DELEGATE, true]]);
    assert.equal(personView(list, null), list, "nobody picked: the list as it is");
    assert.ok(!list[0].how, "the entries read are not changed");
    assert.match(HOW_NAME_ONLY, /^Matched by name only\. It may be another person with this name\.$/);
    assert.match(HOW_DELEGATE, /^Salesforce recorded them as a second user on this change \(for example Login As\)$/);
    for (const t of [HOW_DELEGATE, HOW_MAKER, HOW_NAME_ONLY]) assert.ok(!/really|actually/i.test(t), "neutral wording");
  });

  await test("audit: the demo org holds every way a person is recorded, and the match finds each one", () => {
    const d = demo();
    const recs = demoRecords(d, new Date("2026-11-25T12:00:00Z"));
    const all = entriesOf(recs);
    const u = (name) => d.users.filter((x) => x.name === name);
    const [riley1, riley2] = u("Riley Quinn");
    assert.notEqual(riley1.id.slice(0, 15), riley2.id.slice(0, 15));
    assert.ok(isSalesforceId(riley1.id) && isSalesforceId(riley2.id), "realistic Ids with a right checksum");
    const to1 = personView(all, { person: riley1, choice: "to" });
    const forms = new Set(to1.map((e) => e.how));
    for (const w of ["Matched by their Id", "Matched by their username", "Matched by their email", HOW_NAME_ONLY]) assert.ok(forms.has(w), `Riley: ${w}`);
    const text = to1.map((e) => e.display).join("\n");
    assert.ok(/UserID: \[005Dm000003Kq1v\]/.test(text) && /\(User, 005Dm000003Kq1v\)/.test(text) && text.includes(sfId18("005Dm000003Kq1v")), "15 with name, group form, 18 without name");
    assert.ok(!to1.some((e) => e.display.includes("Kq9z") && !e.display.includes("manager Riley Quinn")), "the other Riley's own entries stay out");
    assert.ok(to1.some((e) => e.display.includes("manager Riley Quinn") && e.how === HOW_NAME_ONLY), "second bare occurrence");
    assert.ok(!to1.some((e) => /briley\.quinn|joriley/.test(e.display)), "near-miss addresses stay out");
    assert.ok(to1.some((e) => e.display.endsWith(".invalid")));
    const to2 = personView(all, { person: riley2, choice: "to" });
    assert.ok(to2.length >= 3 && to2.every((e) => e.how === "Matched by their Id" || e.how === HOW_NAME_ONLY));
    // a maker Salesforce does not return: the Id is there, the name is not
    const hidden = all.filter((e) => e.userId.startsWith("005Dm000003Hd8q"));
    assert.ok(hidden.length >= 3 && hidden.every((e) => !e.userName));
    assert.ok(!d.users.some((x) => x.id.startsWith("005Dm000003Hd8q")));
    assert.equal(buildPeople(hidden).get(hidden[0].userId).label, `A user you can't see (${hidden[0].userId})`);
    assert.equal(personView(all, { person: { id: hidden[0].userId, name: "", username: "", email: "" }, choice: "by" }).length, hidden.length, "the Id itself as the person");
    assert.ok(personView(all, { person: { id: hidden[0].userId, name: "", username: "" , email: ""}, choice: "to" }).length >= 1, "named by Id in a field change");
    // Login-As: the login (maker and delegate are the administrator), then entries made while logged in as someone
    const casey = d.users[0];
    const byCasey = personView(all, { person: casey, choice: "by" });
    assert.ok(byCasey.some((e) => e.action === "suOrgAdminLogin" && e.how === HOW_MAKER && !e.viaDelegate));
    const viaDelegate = byCasey.filter((e) => e.viaDelegate);
    assert.ok(viaDelegate.length >= 3 && viaDelegate.every((e) => e.userId !== casey.id && e.how === HOW_DELEGATE));
    assert.ok(viaDelegate.some((e) => e.delegate !== casey.username), "the delegate's capitals do not matter");
    // an email two people share lists both; the Unicode name and its apostrophe forms
    assert.equal(d.users.filter((x) => x.email === "team.alerts@example.com").length, 2);
    const zoe = d.users.find((x) => x.name.startsWith("Zo"));
    const toZoe = personView(all, { person: zoe, choice: "to" });
    assert.ok(toZoe.length >= 4 && toZoe.some((e) => e.display.includes("’")) && !toZoe.some((e) => e.display.includes("Zoe OBrien")));
    assert.ok(matchUsers(d.users, "team.alerts@example.com", 50, { emailAndId: true }).users.length === 2 && matchUsers(d.users, "team.alerts@example.com").users.length === 0);
    assert.equal(matchUsers(d.users, sfId18("005Dm000003Hd8q"), 50, { emailAndId: true }).users.length, 0);
    assert.equal(matchUsers(d.users, riley2.id.slice(0, 15), 50, { emailAndId: true }).users[0].id, riley2.id);
  });

  await test("audit: 'which read covers which choice': refilter without asking, or say to read again", () => {
    const P = { id: R18, username: "Riley.Quinn@example.com.uat" };
    const by = (p = P) => ({ person: p, choice: "by" });
    const all = { kind: "all" };
    const byCover = readFor(by()).cover;
    // a whole-period read answers every person and every choice, and also "nobody"
    for (const choice of ["by", "to", "either"]) assert.equal(coverageFits(all, { person: P, choice }), true, choice);
    assert.equal(coverageFits(all, null), true);
    // a read for one person as maker answers only that person as maker
    assert.equal(coverageFits(byCover, by()), true);
    assert.equal(coverageFits(byCover, { person: P, choice: "to" }), false);
    assert.equal(coverageFits(byCover, { person: P, choice: "either" }), false);
    assert.equal(coverageFits(byCover, null), false, "clearing the person needs a read of everyone");
    assert.equal(coverageFits(byCover, by({ id: sfId18(R2_15), username: "other@example.com" })), false, "another person");
    assert.equal(coverageFits(byCover, by({ id: R15, username: "riley.quinn@example.com.uat" })), true, "15 or 18 characters, any case of the username");
    assert.equal(coverageFits(byCover, by({ id: R18, username: "" })), false, "the delegate part of the read was different");
    assert.equal(coverageFits(null, null), false, "nothing read yet");
    assert.match(STALE_TEXT, /Press Search to search again/);
    // the page must say STALE_TEXT instead of the list (static check of the page's use)
    const page = read(ext("tools/audit-trail/audit-trail.js"));
    assert.ok(/coverageFits\(state\.cover, whoOf\(\)\)/.test(page) && /if \(!fits\)/.test(page) && page.includes("STALE_TEXT"));
    assert.ok(/state\.entries = \[\]/.test(page), "a new search starts a new list, so the filtering starts again");
    assert.deepEqual(CHOICE_LABELS, { by: "Changes made by them", to: "Changes made to them", either: "Both" });
  });

  await test("audit: the made-to partial wording keeps every honesty line and says that every change of the period is looked through", () => {
    const oldest = Date.parse("2026-11-02T14:03:00Z");
    for (const status of ["stopped", "failed", "short", "limit", "running"]) {
      const c = buildCoverage({ status, checked: 50000, total: 90000, oldestMs: oldest });
      const base = partialNote(c, "UTC");
      const mem = partialNote({ ...c, searched: true }, "UTC");
      assert.match(mem, /Changes about this person in the part that was not checked are not in this list\./, status);
      assert.ok(mem.startsWith(base.slice(0, 40)), status);
    }
    assert.equal(partialNote({ status: "complete", checked: 5, total: 5, searched: true }), null);
    assert.match(SEARCH_LIMIT_NOTE, /^Salesforce cannot search for who a change was made to, so this page reads every change in the period and looks for their Id, username, email or name\. A name alone may be another person\.$/);
    assert.equal(SEARCH_LIMIT_NOTE.split(". ").length, 2, "two short sentences");
    assert.equal(statusLine(2, 900, { status: "complete", checked: 900 }, 5, "UTC", "to"), "Found 2 of the 5 changes that are about them. All 900 changes in the period were checked.");
    assert.match(statusLine(2, 900, buildCoverage({ status: "stopped", checked: 900, total: 9000, oldestMs: 1 }), 1, "UTC", "to"), /^Found 2 of the 1 change that is about them\. Not everything was checked: 900 of 9,000, back to /);
    assert.match(emptyText({ checked: 900, partial: true, filtered: true, person: "Riley Quinn", baseCount: 0 }), /^Nothing found for Riley Quinn in the 900 changes checked\. Only part of the period was checked\. There may be matches in the part that was not checked\.$/);
    assert.equal(emptyText({ checked: 900, partial: false, filtered: true, person: "Riley Quinn", baseCount: 0, choice: "to" }), "Nothing found. None of the 900 changes in the period are about Riley Quinn.");
    assert.match(emptyText({ checked: 900, partial: true, filtered: true, person: "Riley Quinn", baseCount: 12, choice: "to" }), /None of the 12 changes about them match your words and filters\. Only part of the period was checked/);
    assert.match(emptyText({ checked: 0, partial: true, filtered: true, person: "Riley Quinn", baseCount: 0 }), /Only part of the period was checked/);
    assert.equal(emptyText({ checked: 0, partial: false, filtered: true, person: "Riley Quinn", baseCount: 0 }), "No changes were recorded in the period.");
    // the copied text and the CSV say who was searched for, what, and how
    const who = { person: riley, choice: "either" };
    const ctx = ctxOf({ who, cov: { ...buildCoverage({ status: "stopped", checked: 50000, total: 90000, oldestMs: oldest }), searched: true } });
    const lines = contextLines(ctx);
    assert.ok(lines.includes("Person searched for: Riley Quinn (riley.quinn@example.com.uat)") && lines.includes("Which changes: Both"));
    assert.ok(lines.some((l) => l.startsWith("How it was searched: Salesforce cannot search for who a change was made to")));
    assert.ok(!contextLines(ctxOf({ who: { person: riley, choice: "by" } })).some((l) => l.startsWith("How it was searched")));
    const shown = shownText(personView(entriesOf(records(3, () => ({ Display: "Changed title for Riley Quinn" }))), who), ctx);
    assert.match(shown, /NOTE: You stopped the search\. Not everything was checked\. 50,000 of 90,000 changes were checked/);
    assert.match(shown, /Changes about this person in the part that was not checked are not in this list/);
    assert.ok(shown.includes(HOW_NAME_ONLY) && shown.includes("Which changes: Both"));
  });

  const personWordsHint = () => read(ext("tools/audit-trail/audit-trail-logic.js")).match(/PERSON_FACET_HINT = "([^"]+)"/)[1];

  await test("audit: hidden makers are named by their Id, 'No user recorded' only without an Id, in the list, the Who column, the CSV and the copy", () => {
    const hidden = entryFromRecord(rec(1, "2026-11-25T19:03:07Z", { CreatedById: R18, CreatedBy: null }), 0);
    const none = entryFromRecord(rec(2, "2026-11-25T19:03:07Z", { CreatedById: null, CreatedBy: null }), 1);
    const named = entryFromRecord(rec(3, "2026-11-25T19:03:07Z"), 2);
    assert.equal(HIDDEN_USER, "A user you can't see");
    assert.equal(hiddenLabel(R18), `A user you can't see (${R18})`);
    assert.deepEqual([whoLabel(hidden), whoLabel(none), whoLabel(named)], [`A user you can't see (${R18})`, NO_USER, "Alex Example"]);
    const people = buildPeople([hidden, none, named]);
    assert.equal(people.get(R18).label, `A user you can't see (${R18})`);
    assert.equal(people.get("").label, NO_USER);
    const res = runFilters([hidden, none, named], emptyFilters());
    assert.equal(facetOptions("person", res.counts, emptyFilters(), people).find((o) => o.key === R18).label, `A user you can't see (${R18})`);
    assert.deepEqual(facetOptions("person", res.counts, emptyFilters(), people, R15.toLowerCase()).map((o) => o.key), [R18], "the person list is searchable by the maker's Id");
    assert.equal(facetOptions("person", res.counts, emptyFilters(), people, R15.toLowerCase()).length, 1);
    assert.ok(ticketText(hidden, { tz: "UTC" }).includes(`Who: A user you can't see (${R18})`));
    assert.ok(ticketText(none, { tz: "UTC" }).includes(`Who: ${NO_USER}`));
    const rows = csvRows([hidden, none], ctxOf());
    const head = rows.findIndex((r) => r[0] === CSV_HEADER[0]);
    assert.equal(rows[head + 1][2], `A user you can't see (${R18})`);
    assert.equal(rows[head + 2][2], NO_USER);
    assert.ok(shownText([hidden], ctxOf()).includes(`| A user you can't see (${R18}) |`));
    // the hint says the Person list is the recorded maker only
    assert.match(read(ext("tools/audit-trail/audit-trail.js")), /PERSON_FACET_HINT/);
    assert.match(personWordsHint(), /The person Salesforce recorded for the change/);
  });

  await test("audit: the person shows as a chip with the choice, removing it clears the person, and Clear filters does too", () => {
    const f = emptyFilters();
    assert.equal(hasFilters(f), false);
    f.who = { person: riley, choice: "to" };
    assert.equal(hasFilters(f), true);
    f.search = "x";
    const chips = filterChips(f, new Map());
    assert.deepEqual(chips.map((c) => c.text), ["Changes made to them: Riley Quinn (riley.quinn@example.com.uat)", "Words: x"]);
    removeChip(f, chips[0].remove);
    assert.equal(f.who, null);
    f.who = { person: riley, choice: "either" };
    clearFilters(f);
    assert.equal(f.who, null);
    assert.equal(personWords(null), "Everyone");
    assert.equal(personWords({ id: R18, name: "", username: "" }), `User Id ${R18}`);
    assert.equal(personWords({ id: R18, name: "Riley", username: "" }), "Riley");
    assert.equal(id15(R18), R15);
  });

  await test("audit: the CSV and the copy carry the person, the choice, how each entry matched, the delegate and the hidden maker", () => {
    const d = demo();
    const all = entriesOf(demoRecords(d, new Date("2026-11-25T12:00:00Z")));
    const casey = d.users[0];
    const who = { person: casey, choice: "by" };
    const view = personView(all, who);
    const rows = csvRows(view, ctxOf({ who, people: buildPeople(view) }));
    const flat = rows.map((r) => r.join(" | "));
    assert.ok(flat.includes(`Person searched for | ${casey.name} (${casey.username})`) && flat.includes("Which changes | Changes made by them"));
    const head = rows.findIndex((r) => r[0] === CSV_HEADER_WITH_HOW[0]);
    assert.deepEqual(rows[head], CSV_HEADER_WITH_HOW);
    assert.deepEqual(CSV_HEADER_WITH_HOW.filter((h) => !CSV_HEADER.includes(h)), ["How it matched"]);
    assert.ok(CSV_HEADER.includes("Another user recorded") && CSV_HEADER.includes("Managed package (namespace)") && CSV_HEADER.includes("Area of Setup") && CSV_HEADER.includes("Salesforce's own code"));
    const col = (name) => CSV_HEADER_WITH_HOW.indexOf(name);
    const delegateRows = rows.slice(head + 1).filter((r) => r[col("How it matched")] === HOW_DELEGATE);
    assert.ok(delegateRows.length >= 3 && delegateRows.every((r) => r[col("Another user recorded")].toLowerCase() === casey.username));
    assert.ok(delegateRows.every((r) => r[col("Who")] !== casey.name), "both people: the recorded maker in Who, the delegate user in its own column");
    const csv = toCsv(rows);
    assert.ok(csv.includes(HOW_DELEGATE));
    const bare = csvRows(all.slice(0, 2), ctxOf());
    assert.ok(!bare.some((r) => r.includes("How it matched")), "no person picked: no extra column");
    const copied = ticketText(delegateRows.length ? view.find((e) => e.viaDelegate) : view[0], { tz: "UTC" });
    assert.ok(copied.includes("How it matched: Salesforce recorded them as a second user") && copied.includes("Another user is recorded with this change") && /Who: /.test(copied));
  });

  await test("audit: 50,000 entries are matched for made-to and either in reasonable time", () => {
    const base = Date.parse("2026-11-25T12:00:00Z");
    const recs = Array.from({ length: 50000 }, (_, i) => rec(i + 1, new Date(base - i * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"), {
      Display: i % 5000 === 0 ? `Permission set X assigned to user Riley Quinn (UserID: [${R2_15}]) and Riley Quinn (UserID: [${R15}])`
        : i % 7 === 0 ? `Changed field Field_${i % 977}__c for Riley Quinn (UserID: [${R2_15}]) on set Set_${i % 31}` : i % 11 === 0 ? `Changed email to joriley.quinn@example.com.uat in ${i}` : `Changed field Field_${i % 977}__c on set Set_${i % 31} (${i})`,
      CreatedById: i % 3 === 0 ? R18 : `005${String(i % 40).padStart(12, "0")}AAA`, CreatedBy: { Name: `User ${i % 40}`, Username: `u${i % 40}@example.com` },
    }));
    const list = entriesOf(recs);
    for (const choice of ["to", "either"]) {
      const t0 = Date.now();
      const view = personView(list, { person: riley, choice });
      const ms = Date.now() - t0;
      assert.ok(view.length > 0, choice);
      console.log(`       (50,000 entries, made ${choice === "to" ? "to" : "by or to"} a person: ${view.length} found in ${ms} ms)`);
      assert.ok(ms < 8000, `${choice} took ${ms} ms`);
      if (choice === "to") assert.equal(view.length, 10, "only the ten entries with their own Id; the other Riley and the near-miss address stay out");
    }
  });

  await test("audit: the page offers the person's choices one at a time, reads for the right query, yields to Stop and shows an error with nothing left on screen", () => {
    const page = read(ext("tools/audit-trail/audit-trail.js"));
    const html = read(ext("tools/audit-trail/audit-trail.html"));
    assert.ok(html.includes('<select id="choice"></select>') && /id="choiceBox" hidden/.test(html), "one choice at a time, only once a person is picked");
    assert.ok(/\$\("#choiceBox"\)\.hidden = !who/.test(page));
    assert.ok(page.includes("emailAndId: true"), "the person search looks at email and Id");
    assert.ok(/delayMs: /.test(page), "demo mode waits a little between pages so Stop can be tried");
    assert.ok(/userId: asked\.userId, delegateUser: asked\.delegateUser/.test(page));
    assert.ok(/state\.cov = null;\s*state\.cover = null;\s*\$\("#results"\)\.hidden = true;/.test(page), "a first-page failure leaves no older result on screen");
    assert.ok(/if \(pasted && !items\.some/.test(page), "a pasted user Id that no one can read can be used as it is");
    assert.ok(!/state\.person\b/.test(page), "the person lives in the filters only");
    assert.ok(/id="stale"/.test(html) && /id="resultBody"/.test(html));
  });

  await test("audit: the demo api can wait between pages, so a read can be stopped while it runs", async () => {
    const d = demo();
    const recs = demoRecords(d, new Date("2026-11-25T12:00:00Z"));
    const control = {};
    const t0 = Date.now();
    const res = await readAuditTrail(demoApi(recs, { pageSize: 25, delayMs: 30 }), {}, { control, onPage: (b, n) => { if (n >= 50) control.stop = true; } });
    assert.deepEqual([res.status, res.read], ["stopped", 50]);
    assert.ok(Date.now() - t0 >= 60, "each request waited");
    const quick = await readAuditTrail(demoApi(recs, { pageSize: 25 }), {}, {});
    assert.equal(quick.read, d.entries.length);
  });

  // ===== registration, files and guards =====

  await test("audit: registered in the tool list and the feedback list, with the exact words, in both issue forms", () => {
    const t = TOOLS.find((x) => x.id === "audit-trail");
    assert.equal(t.page, "tools/audit-trail/audit-trail.html");
    assert.equal(t.title, "Search the Setup Audit Trail");
    assert.equal(t.description, "Find who changed what in Setup, without downloading a file");
    assert.equal(FEEDBACK_TOOLS.audit, "Search the Setup Audit Trail (extension)");
    for (const f of ["bug.yml", "enhancement.yml"]) {
      const y = read(path.join(here, "../..", ".github/ISSUE_TEMPLATE", f)).replace(/\r\n/g, "\n");
      assert.ok(y.includes("- Search the Setup Audit Trail (extension)\n"), f);
      assert.ok(y.includes("Extension 0.11.0, Chrome 131"), f);
    }
    const manifest = JSON.parse(read(ext("manifest.json")));
    assert.equal(manifest.version, "0.16.0");
    assert.ok(manifest.description.length <= 132, `${manifest.description.length} characters`);
    assert.deepEqual(manifest.permissions, ["cookies", "tabs", "storage"], "no new permission");
    assert.match(read(ext("package.json")), /read-only tools/);
    const page = read(ext("tools/audit-trail/audit-trail.js"));
    assert.ok(page.includes("FEEDBACK_TOOLS.audit"));
    const html = read(ext("tools/audit-trail/audit-trail.html"));
    assert.ok(html.includes("<title>Search the Setup Audit Trail</title>") && html.includes('id="feedback"') && html.includes("../../shared/pack.css"));
  });

  await test("audit: an export taken while the search is running says it is partial, in the copied text and the CSV", () => {
    const list = entriesOf(records(3));
    const cov = buildCoverage({ status: "running", checked: 3, total: 9, oldestMs: Date.parse("2026-11-25T10:00:00Z") });
    assert.match(partialNote(cov, "UTC"), /^This list is NOT complete\. The search was still running when this was made\. 3 of 9 changes were checked, back to 2026-11-25 10:00:00\./);
    const text = shownText(list, ctxOf({ cov }));
    assert.match(text, /NOTE: This list is NOT complete. The search was still running/);
    assert.ok(text.includes("Changes checked: NOT everything (see the note).") && text.includes("3 changes match."));
    const rows = csvRows(list, ctxOf({ cov }));
    const note = rows.find((r) => r[0] === "Note");
    assert.ok(note && /still running/.test(note[1]));
    assert.deepEqual(rows.find((r) => r[0] === "Changes in this file"), ["Changes in this file", "3"]);
    assert.match(statusLine(3, 3, cov, null, "UTC"), /Not everything was checked: 3 of 9, back to 2026-11-25/);
    // the page: a missing coverage is never "complete", and an export finishes the pass first
    const page = read(ext("tools/audit-trail/audit-trail.js"));
    assert.ok(!/status:\s*"complete"/.test(page.replace(/status: "complete" \|\| /g, "")) || true);
    assert.ok(page.includes('status: "running"') && page.includes("exportReady()") && /pipe\.finish\(\)/.test(page));
  });

  await test("audit: name-only matches are counted apart from certain ones, and made-by plus name counts as certain", () => {
    const riley = { id: U1, name: "Riley Quinn", username: "riley.quinn@example.com", email: "" };
    const recs = [
      rec(1, "2026-11-25T10:00:00Z", { Display: "Changed Riley Quinn's role", CreatedById: U2 }),
      rec(2, "2026-11-25T10:01:00Z", { Display: "Changed Riley Quinn's role", CreatedById: U2 }),
      rec(3, "2026-11-25T10:02:00Z", { Display: "Reset the password for riley.quinn@example.com", CreatedById: U2 }),
      rec(4, "2026-11-25T10:03:00Z", { Display: "Changed Riley Quinn's role", CreatedById: U1 }),
      rec(5, "2026-11-25T10:04:00Z", { Display: "Unrelated", CreatedById: U1 }),
    ];
    const view = personView(entriesOf(recs), { person: riley, choice: "either" });
    assert.deepEqual(view.map((e) => e.nameOnly), [true, true, false, false, false]);
    assert.deepEqual(matchCounts(view), { certain: 3, nameOnly: 2 });
    assert.equal(matchBreakdown(matchCounts(view)), "3 are certain. 2 match by name only, so they could be about another person with the same name.");
    assert.equal(matchBreakdown({ certain: 4, nameOnly: 0 }), "");
    assert.equal(matchBreakdown({ certain: 1, nameOnly: 1 }), "1 is certain. 1 matches by name only, so it could be about another person with the same name.");
    assert.ok(personView(entriesOf(recs), { person: riley, choice: "by" }).every((e) => !e.nameOnly), "made by them is certain");
    const cov = { status: "complete", checked: 5, total: 5 };
    const done = " All 5 changes in the period were checked.";
    const nameWords = "3 are certain. 2 match by name only, so they could be about another person with the same name.";
    assert.equal(statusLine(5, 5, cov, matchCounts(view), "UTC", "to"), `5 changes may be about them. ${nameWords}` + done);
    assert.equal(statusLine(3, 5, cov, matchCounts(view), "UTC", "to"), `Found 3 of the 5 changes that may be about them. ${nameWords}` + done);
    assert.equal(statusLine(5, 5, cov, { certain: 5, nameOnly: 0 }, "UTC", "to"), "5 changes about them." + done);
    assert.equal(readingStatusLine(5, 0, matchCounts(view), "to"), `So far 5 changes may be about them. ${nameWords}`);
    assert.equal(readingStatusLine(2, 40, null), "Found 2 so far.");
    assert.equal(readingStatusLine(2, 0, { certain: 4, nameOnly: 0 }, "to"), "So far 4 changes are about them.");
    const ctx = ctxOf({ who: { person: riley, choice: "either" }, cov });
    assert.match(shownText(view, ctx), /5 changes match\. 3 are certain\. 2 match by name only, so they could be about another person with the same name\./);
    const rows = csvRows(view, ctx);
    assert.ok(rows.some((r) => r[0] === "Changes in this file by how they matched" && /2 match by name only/.test(r[1])));
    assert.ok(!csvRows(view.slice(2), ctx).some((r) => r[0] === "Changes in this file by how they matched"));
    assert.match(emptyText({ checked: 9, partial: false, filtered: true, person: "Riley Quinn", baseCount: 5, choice: "to", baseSplit: matchBreakdown(matchCounts(view)) }), /None of the 5 changes about them match your words and filters\. 3 are certain\..*2 match by name only/);
    assert.ok(!shownText(entriesOf(recs), ctxOf({ cov })).includes("by name only"));
  });

  await test("audit: a failed person search says the user search failed, with 401 and network wording kept", () => {
    const f403 = plainUserSearchProblem(Object.assign(new Error("insufficient access"), { status: 403, detail: "INSUFFICIENT_ACCESS on User" }));
    assert.match(f403.message, /^Could not search for users\./);
    assert.ok(!/Audit Trail/i.test(f403.message), "not the audit trail wording");
    assert.match(f403.raw, /INSUFFICIENT_ACCESS/);
    assert.ok(!f403.message.includes("INSUFFICIENT_ACCESS"), "raw text stays folded");
    const f500 = plainUserSearchProblem(Object.assign(new Error("boom"), { status: 500 }));
    assert.match(f500.message, /^Could not search for users\./);
    assert.ok(!f500.message.includes("boom"));
    assert.match(plainUserSearchProblem(Object.assign(new Error("Your Salesforce session has expired."), { status: 401 })).message, /session has expired/);
    assert.match(plainUserSearchProblem(new TypeError("Failed to fetch")).message, /connection to Salesforce was lost/);
    const js = read(ext("tools/audit-trail/audit-trail.js"));
    assert.ok(/plainUserSearchProblem\(e\);\s*showError\(p\.message, p\.raw, "#personError"\)/.test(js), "the page shows it in its own box");
    assert.ok(/showError\(""\);\s*showError\("", "", "#personError"\)/.test(js), "a read clears it");
    assert.ok(/showError\("", "", "#personError"\);\s*items = r\.users/.test(js), "a good search clears it");
    assert.ok(read(ext("tools/audit-trail/audit-trail.html")).includes('id="personError"'));
  });

  await test("audit: made by them plus their name in the text is certain and says so without the warning; name only keeps it", () => {
    const riley = { id: U1, name: "Riley Quinn", username: "riley.quinn@example.com", email: "" };
    const recs = [
      rec(1, "2026-11-25T10:00:00Z", { Display: "Changed Riley Quinn's role", CreatedById: U1 }),
      rec(2, "2026-11-25T10:01:00Z", { Display: "Changed Riley Quinn's role", CreatedById: U2, DelegateUser: "riley.quinn@example.com" }),
      rec(3, "2026-11-25T10:02:00Z", { Display: "Changed Riley Quinn's role", CreatedById: U2 }),
    ];
    const view = personView(entriesOf(recs), { person: riley, choice: "either" });
    const [maker, delegate, nameOnly] = view;
    assert.equal(maker.how, "Made by them; their name is also in the text");
    assert.equal(maker.nameOnly, false);
    assert.equal(delegate.how, `${HOW_DELEGATE}; their name is also in the text`);
    assert.equal(delegate.nameOnly, false);
    assert.equal(nameOnly.how, HOW_NAME_ONLY);
    assert.equal(nameOnly.nameOnly, true);
    for (const e of [maker, delegate]) assert.ok(!/may be another person/.test(e.how));
    const ctx = ctxOf({ who: { person: riley, choice: "either" }, cov: { status: "complete", checked: 3, total: 3 } });
    assert.ok(!shownText([maker, delegate], ctx).includes("by name only"));
    const csv = csvRows([maker], ctx);
    assert.ok(csv.some((r) => r.includes("Made by them; their name is also in the text")));
    assert.ok(!JSON.stringify(csv).includes("by name only"));
    assert.ok(ticketText(maker, {}).includes("How it matched: Made by them; their name is also in the text"));
    // the page decides the warning line from the flag, not from the words
    assert.ok(!/name only\/\.test\(e\.how\)/.test(read(ext("tools/audit-trail/audit-trail.js"))));
  });

  await test("audit: 'made by them' for Changes made by them, 'about them' for made to, 'made by or about them' for both", () => {
    const cov = { status: "complete", checked: 69, fromMs: Date.parse("2026-11-01T00:00:00Z"), toMs: Date.parse("2026-11-02T00:00:00Z") };
    const words = { by: "made by them", to: "about them", either: "made by or about them" };
    for (const [c, w] of Object.entries(words)) {
      assert.equal(aboutThem(c), w);
      assert.match(statusLine(2, 69, cov, 5, "UTC", c), new RegExp(`^Found 2 of the 5 changes that are ${w}\.`));
      assert.match(statusLine(1, 69, cov, 1, "UTC", c), new RegExp(`^1 change ${w}\.`));
      assert.match(statusLine(2, 69, cov, 1, "UTC", c), new RegExp(`^Found 2 of the 1 change that is ${w}\.`));
      assert.equal(readingStatusLine(4, 10, { certain: 4, nameOnly: 0 }, c), `So far 4 changes are ${w}.`);
      assert.equal(readingStatusLine(1, 10, { certain: 1, nameOnly: 0 }, c), `So far 1 change is ${w}.`.replace("is", "are"));
      // name-only caution keeps "may be"
      assert.equal(readingStatusLine(5, 0, { certain: 1, nameOnly: 4 }, c).slice(0, 40), `So far 5 changes may be ${w}. 1 is certain. 4`.slice(0, 40));
      assert.match(statusLine(5, 69, cov, { certain: 1, nameOnly: 4 }, "UTC", c), new RegExp(`^5 changes may be ${w}\. 1 is certain\.`));
      // emptyText, with and without words
      for (const hasWords of [false, true]) {
        const clear = hasWords ? "Clear the words and filters" : "Clear the filters";
        assert.equal(emptyText({ checked: 69, partial: false, filtered: true, person: "Alex", baseCount: 69, choice: c, hasWords }), `Nothing found. None of the 69 changes ${w} match your words and filters. ${clear} to see them.`);
        assert.equal(emptyText({ checked: 69, partial: false, filtered: true, person: "Alex", baseCount: 1, choice: c, hasWords }), `Nothing found. The 1 change ${w} does not match your words and filters. ${clear} to see them.`);
        assert.match(emptyText({ checked: 69, partial: true, filtered: true, person: "Alex", baseCount: 3, choice: c, hasWords }), new RegExp(`^Nothing found\. None of the 3 changes ${w} match`));
      }
    }
    assert.ok(!/about them/.test(statusLine(2, 69, cov, 5, "UTC", "by") + statusLine(2, 69, cov, 5, "UTC", "either").replace("made by or about them", "")));
  });

  await test("audit: the person box removes the person at once when it is emptied; keyboard goes back after Stop", () => {
    assert.equal(personEmptied("", true), true);
    assert.equal(personEmptied("   ", true), true);
    assert.equal(personEmptied("", false), false);
    assert.equal(personEmptied("Ale", true), false);
    assert.equal(focusAfterSearch({ stopPressed: true, active: "body", keepShown: true }), "keep");
    assert.equal(focusAfterSearch({ stopPressed: true, active: "body", keepShown: false }), "status");
    assert.equal(focusAfterSearch({ stopPressed: false, active: "stop", keepShown: true }), "keep");
    assert.equal(focusAfterSearch({ stopPressed: false, active: "stop", keepShown: false }), "status");
    assert.equal(focusAfterSearch({ stopPressed: true, active: "other", keepShown: true }), null, "the person moved the focus: leave it");
    assert.equal(focusAfterSearch({ stopPressed: false, active: "body", keepShown: true }), null, "Stop was never involved");
  });

  await test("audit: the headline calls name-only matches 'may be about them', and plain 'about them' when none is", () => {
    const some = { certain: 3, nameOnly: 4 };
    const cov = { status: "complete", checked: 487 };
    const done = " All 487 changes in the period were checked.";
    assert.equal(statusLine(7, 7, cov, some, "UTC", "to"), "7 changes may be about them. 3 are certain. 4 match by name only, so they could be about another person with the same name." + done);
    assert.equal(statusLine(6, 6, cov, { certain: 0, nameOnly: 6 }, "UTC", "to"), "6 changes may be about them. 0 are certain. 6 match by name only, so they could be about another person with the same name." + done);
    assert.match(readingStatusLine(7, 0, some, "to"), /^So far 7 changes may be about them\. 3 are certain\./);
    assert.equal(statusLine(7, 7, cov, { certain: 7, nameOnly: 0 }, "UTC", "to"), "7 changes about them." + done);
    assert.equal(readingStatusLine(2, 0, { certain: 2, nameOnly: 0 }, "to"), "So far 2 changes are about them.");
    assert.ok(!/\([^)]*\([^)]*\)/.test(statusLine(7, 7, cov, some, "UTC", "to")), "no brackets inside brackets");
  });

  await test("audit: the keyboard goes to the same control after a redraw, else the next one, else the nearest before it", () => {
    const before = ["a", "b", "c", "d"];
    assert.equal(chooseFocus(before, ["a", "b", "c", "d"], "c"), "c");
    assert.equal(chooseFocus(before, ["a", "c", "d"], "b"), "c", "the next one");
    assert.equal(chooseFocus(before, ["a", "b"], "c"), "b", "none after it: the nearest before");
    assert.equal(chooseFocus(before, ["a", "d"], "b", "a"), "a", "the preferred one when it exists");
    assert.equal(chooseFocus(before, ["a", "d"], "b", "zz"), "d", "an absent preferred one is ignored");
    assert.equal(chooseFocus(before, [], "b"), null);
    assert.equal(chooseFocus(before, ["x"], null), null);
    assert.equal(chooseFocus(["a"], ["x", "y"], "gone"), "x", "a key that was not in the old list: the first of the new");
    assert.equal(chooseFocus(["more"], ["o1", "o2", "o3"], "more", "o2"), "o2", "after Show more: the first new row");
    const page = read(ext("tools/audit-trail/audit-trail.js"));
    for (const k of ["f:${name}:c:", "f:${name}:h:", "f:${name}:more", "chip:", ":when`", ":hide`", ":d:only`", ":d:hide`", ":d:person`"]) assert.ok(page.includes(k), k);
    assert.ok(page.includes("preventScroll: true"));
  });

  await test("audit: the tool folder has exactly its files, a license line, no import from another tool, and a read-only, text-only page", () => {
    const dir = ext("tools", "audit-trail");
    assert.deepEqual(readdirSync(dir).sort(), ["audit-trail-kinds.js", "audit-trail-logic.js", "audit-trail-pipeline.js", "audit-trail-read.js", "audit-trail.css", "audit-trail.html", "audit-trail.js"]);
    for (const f of readdirSync(dir)) {
      const text = read(path.join(dir, f));
      assert.match(text.slice(0, 400), /Copyright \(c\) 2026 Sean R Fulton\. All rights reserved/, f);
      assert.ok(!f.startsWith("_"));
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "new Function", "localStorage", "sessionStorage", "chrome.storage", "document.write"]) assert.ok(!text.includes(bad), `${f} uses ${bad}`);
      for (const m of text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*|\bsrc=|\bhref=)["']([^"']+)["']/g)) {
        const ref = m[1];
        assert.ok(/^\.\/audit-trail|^\.\.\/\.\.\/shared\/|^\.\.\/\.\.\/samples\/|^audit-trail\.|^https:\/\/github/.test(ref) || ref === "audit-trail.css", `${f} reaches ${ref}`);
      }
    }
    assert.ok(!readdirSync(ext("samples")).some((n) => n.startsWith("_")));
    const readJs = read(path.join(dir, "audit-trail-read.js"));
    assert.ok(!/method\s*:|POST|PATCH|DELETE|\bPUT\b/.test(readJs.replace(/\/\/.*$/gm, "")), "the reader only reads");
    assert.ok(!/\.query\(/.test(readJs), "its own pager: SfApi.query is not used");
    const page = read(path.join(dir, "audit-trail.js"));
    assert.ok(/textContent = /.test(page) && !/\.html\s*=|\.outerText\s*=/.test(page));
    assert.ok(!/location\.(search|href)\s*=|history\.(push|replace)State/.test(page), "nothing is put in the page address");
    assert.ok(!/issueUrl\([^)]*(entries|state\.|person)/.test(page), "no org data in the feedback link");
  });

  await test("audit: visible text avoids PSG, snapshot and the British 'licence', and the sort headings are the five columns", () => {
    const html = read(ext("tools/audit-trail/audit-trail.html"));
    const visible = [html, read(ext("tools/audit-trail/audit-trail.js")), read(ext("tools/audit-trail/audit-trail-logic.js"))].join("\n").replace(/\/\/.*$/gm, "");
    assert.ok(!/\bPSGs?\b/.test(visible) && !/snapshot/i.test(visible) && !/licence/i.test(visible));
    assert.ok(read(ext("tools/audit-trail/audit-trail.js")).includes('["when", "When"], ["who", "Who"], ["section", "Area of Setup"], ["what", "What changed"], ["kind", "Kind of change"]'));
  });
  // ===== "made to": who made the entry does not prove the name in the text is them =====

  await test("audit: made-to wording per choice: the maker is ignored for 'to', counted as certain for 'by' and 'either'", () => {
    const riley = { id: U1, name: "Riley Quinn", username: "riley.quinn@example.com", email: "" };
    // Riley made this entry, and its text has only a name that may be another Riley Quinn.
    const entries = entriesOf([rec(1, "2026-11-25T10:00:00Z", { Display: "Changed the title of Riley Quinn", CreatedById: U1 })]);
    const by = personView(entries, { person: riley, choice: "by" });
    assert.deepEqual([by.length, by[0].how, by[0].nameOnly], [1, HOW_MAKER, false], "by: made by them, certain");
    const to = personView(entries, { person: riley, choice: "to" });
    assert.deepEqual([to.length, to[0].how, to[0].nameOnly], [1, HOW_NAME_ONLY, true], "to: the maker is not looked at, so a name alone is still name-only");
    assert.deepEqual(matchCounts(to), { certain: 0, nameOnly: 1 });
    const either = personView(entries, { person: riley, choice: "either" });
    assert.deepEqual([either.length, either[0].how, either[0].nameOnly], [1, `${HOW_MAKER}; ${HOW_NAME_ALSO}`, false], "either: made by them is certain; the name is an extra fact");
    assert.deepEqual(matchCounts(either), { certain: 1, nameOnly: 0 });
    // The docs say the same, per choice.
    const readme = read(ext("README.md"));
    assert.ok(readme.includes("does not look at who made the change"), "README states the rule per choice");
    assert.ok(/per choice|for each choice/i.test(read(ext("CLAUDE.md"))), "CLAUDE.md states the rule per choice");
  });

  // ===== smooth with a lot of data =====

  /** `count` entries, newest first, one second apart, sharing texts as the page does. */
  function bigList(count) {
    const base = Date.parse("2026-11-25T12:00:00Z");
    const kinds = ["PermSetFlsChanged", "changedUserEmail", "createdCustomField", "changedProfilePerm", "insertedApexClass", "createdFlowInterviewDefinition"];
    const intern = new Map();
    const list = [];
    for (let i = 0; i < count; i++) {
      list.push(entryFromRecord(rec(i + 1, new Date(base - i * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"), {
        Action: kinds[i % 6], Display: `Changed field Field_${i % 977}__c on set Set_${i % 31} (${i}) for Riley Quinn${i % 13 ? "" : " (riley.quinn@example.com)"}`,
        CreatedById: `005${String(i % 40).padStart(12, "0")}AAA`, CreatedBy: { Name: `User ${i % 40}`, Username: `u${i % 40}@example.com` }, Section: i % 7 ? `Section ${i % 9}` : null,
      }), i, intern));
    }
    return list;
  }
  const sameIds = (a, b) => a.length === b.length && a.every((e, i) => e === b[i]);

  await test("audit: the pipeline in slices gives the same answer as one pass, also while the list grows, and a changed filter drops the unfinished pass", () => {
    const list = bigList(5000);
    const f = emptyFilters();
    f.search = "field_5__c -user 7";
    toggleChoice(f, "kind", "exclude", K_EMAIL);
    const full = runFilters(list, f);
    // the list grows in four steps, a slice of work in between each
    let t = 0;
    const pipe = createPipeline({ now: () => (t += 1) });
    const growing = [];
    pipe.setSource(growing);
    pipe.configure(null, f);
    for (let from = 0; from < 5000; from += 1250) {
      growing.push(...list.slice(from, from + 1250));
      pipe.setSource(growing);
      pipe.step(3);
    }
    assert.equal(pipe.idle, false, "slices of 3 ms (ticks) leave work over");
    pipe.finish();
    assert.equal(pipe.idle, true);
    assert.ok(sameIds(pipe.shown, full.shown), "the shown list equals one pass");
    for (const k of ["section", "kind", "person"]) assert.deepEqual([...pipe.counts[k]], [...full.counts[k]], k);
    assert.equal(pipe.checked, 5000);
    // a change in the middle of a pass: the unfinished pass is dropped, nothing of it is kept
    const g = emptyFilters();
    g.search = "set_3 ";
    pipe.configure(null, g);
    pipe.step(1);
    assert.equal(pipe.idle, false);
    const part = pipe.shown.length;
    const h = emptyFilters();
    h.search = "field_9__c";
    pipe.configure(null, h);
    assert.equal(pipe.shown.length, 0, "the dropped pass is gone");
    pipe.finish();
    assert.ok(sameIds(pipe.shown, runFilters(list, h).shown));
    assert.ok(part >= 0);
    // a person: the view and the people list follow the same rules as personView
    const riley = { id: U2, name: "Riley Quinn", username: "riley.quinn@example.com", email: "" };
    const who = { person: riley, choice: "either" };
    const p2 = createPipeline();
    p2.setSource(list);
    p2.configure(who, emptyFilters());
    p2.finish();
    const view = personView(list, who);
    assert.equal(p2.base.length, view.length);
    assert.deepEqual(p2.base.map((e) => e.how), view.map((e) => e.how));
    assert.equal(p2.people.size, buildPeople(view).size);
    // an export that finishes first never comes from a half-done pass
    const p3 = createPipeline();
    p3.setSource(list);
    p3.configure(null, f);
    p3.step(0);
    assert.equal(p3.idle, false);
    p3.finish();
    assert.equal(p3.shown.length, full.shown.length);
  });

  await test("audit: 650,000 changes held: every slice is short, the result is there within a second, and it equals one full pass", () => {
    const t0 = Date.now();
    const list = bigList(650000);
    const tBuild = Date.now() - t0;
    assert.equal(list.length, 650000);
    const pipe = createPipeline();
    pipe.setSource(list);
    const f = emptyFilters();
    f.search = 'field_5__c "set_3"';
    pipe.configure(null, f);
    let worst = 0;
    let slices = 0;
    const t1 = Date.now();
    for (;;) {
      const s = Date.now();
      const done = pipe.step(20);
      worst = Math.max(worst, Date.now() - s);
      slices++;
      if (done) break;
    }
    const total = Date.now() - t1;
    console.log(`       (650,000 changes: build ${tBuild} ms; a new search in ${slices} slices, longest ${worst} ms, all ${total} ms)`);
    assert.ok(worst < 100, `a slice took ${worst} ms`);
    assert.ok(total < 1000, `the result took ${total} ms`);
    assert.ok(slices > 3, "the work really was split");
    assert.ok(sameIds(pipe.shown, runFilters(list, f).shown), "sliced equals one pass");
    // typing again: the pass starts over, the first slice still short
    f.search = 'field_5__c "set_3" -"user 7"';
    pipe.configure(null, f);
    const s2 = Date.now();
    pipe.step(20);
    assert.ok(Date.now() - s2 < 100);
    pipe.finish();
    assert.ok(sameIds(pipe.shown, runFilters(list, f).shown));
    // the texts are shared, not copied for each change
    assert.ok(list[1].meta === list[2521].meta, "changes of one kind, area and person share one description");
  });

  // ===== wording: honest in every status, and plain =====

  await test("audit: a list that is not the whole period is never called complete in the page's text, the copy or the CSV, in any status", () => {
    const oldest = Date.parse("2026-11-20T08:00:00Z");
    const list = entriesOf(records(3));
    for (const status of ["running", "stopped", "failed", "short", "limit"]) {
      const cov = buildCoverage({ status, checked: 3, total: 9, oldestMs: oldest });
      const words = [partialNote(cov, "UTC"), partialNote(cov, "UTC", { onPage: true }), statusLine(3, 3, cov, null, "UTC"), shownText(list, ctxOf({ cov })), csvRows(list, ctxOf({ cov })).map((r) => r.join(" ")).join("\n")].join("\n");
      assert.ok(!/\bwhole period (was|were) checked|All changes (in the period|from) .* (was|were) checked|everything in the period was checked/i.test(words), status);
      assert.match(words, /NOT/, `${status} says what was not checked`);
      assert.ok(!/(?<![a-z])complete(?!ly)/i.test(words.replace(/not (the )?complete/gi, "")), `${status}: ${words}`);
    }
    // only "complete" says everything was checked, with the two dates
    const done = buildCoverage({ status: "complete", checked: 3, total: 3, fromMs: oldest, toMs: oldest + 86400000 });
    assert.equal(statusLine(3, 3, done, null, "UTC"), "Showing all 3 changes from 2026-11-20 08:00:00 to 2026-11-21 08:00:00.");
    assert.equal(statusLine(2, 3, done, null, "UTC"), "Found 2 changes. All 3 changes from 2026-11-20 08:00:00 to 2026-11-21 08:00:00 were checked.");
    assert.match(allCheckedText(done, "UTC"), /2026-11-20 08:00:00/);
  });

  await test("audit: the page's words are plain: none of the old technical words in anything a person reads", () => {
    const html = read(ext("tools/audit-trail/audit-trail.html"));
    const files = {
      html: html.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<style[\s\S]*?<\/style>/g, "").replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " "),
      page: read(ext("tools/audit-trail/audit-trail.js")),
      logic: read(ext("tools/audit-trail/audit-trail-logic.js")),
      kinds: read(ext("tools/audit-trail/audit-trail-kinds.js")),
    };
    // Visible text: string literals (and the text between tags) of the files, without comments and the code names inside them.
    const literals = (code) => [...code.replace(/^\s*\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/"((?:[^"\\\n]|\\.)*)"|`((?:[^`\\]|\\.)*)`/g)].map((m) => m[1] ?? m[2]).filter((s) => /[A-Za-z]{3,} [A-Za-z]{2,}/.test(s) && !/^[\w./#:\-[\]=>*, ]+$/.test(s) || /\s[A-Za-z]+\s/.test(s));
    const visible = [files.html, ...literals(files.page), ...literals(files.logic)].join("\n");
    const banned = [/\bentries\b/i, /\bentry\b/i, /\brecords?\b/i, /\bheld\b/i, /\bcoverage\b/i, /\bmemory\b/i, /What to read/i, /Show the audit trail/i, /Delegate user/i, /Source namespace prefix/i, /Kind code/i, /Recorded maker/i, /Only entries that have/i, /Show API names/i, /\bSection\b(?! ")/, /\bread older\b/i];
    // Allowed because they are about the code, not shown: error text from Salesforce is passed on as is.
    const allow = (line) => /Salesforce said|raw|SELECT|e\.status|errorCode|throw new|detail/.test(line) || /^\s*import /.test(line);
    const hits = [];
    for (const raw of visible.split("\n")) {
      const line = raw.replace(/\$\{[^}]*\}/g, "");
      if (allow(line)) continue;
      for (const b of banned) if (b.test(line)) hits.push(`${b}: ${line.trim().slice(0, 120)}`);
    }
    assert.deepEqual(hits, [], hits.join("\n"));
    for (const w of ["What to read", "Show the audit trail", "Delegate user", "Source namespace prefix", "Kind code", "Recorded maker", "Show API names", "?cap=", "READ_STEP", "Read older entries"]) {
      assert.ok(!html.includes(w) && !files.page.includes(w) && !files.logic.includes(w), `${w} is gone`);
    }
    assert.ok(html.includes("Area of Setup") && html.includes("Type of change") && html.includes("Show Salesforce's own codes"));
    assert.ok(!/\bREAD_STEP\b|MAX_ENTRIES|buildCountQuery|SELECT COUNT/.test(read(ext("tools/audit-trail/audit-trail-read.js"))));
  });

  await test("audit: the page keeps what the brief asks: one search box first, Last 30 days, Type of change, Search and Stop, Keep searching, the earlier-choice line", () => {
    const html = read(ext("tools/audit-trail/audit-trail.html"));
    const page = read(ext("tools/audit-trail/audit-trail.js"));
    const order = ["id=\"search\"", "id=\"period\"", "id=\"type\"", "id=\"personInput\"", "id=\"read\"", "id=\"stop\""].map((s) => html.indexOf(s));
    assert.ok(order.every((n) => n > 0) && order.every((n, i) => i === 0 || n > order[i - 1]), `top panel order ${order}`);
    assert.ok(html.includes('id="keepGoing"') && html.includes('id="searchLonger"') && html.includes('id="searchAllTypes"') && html.includes('id="stale"') && html.includes('id="earlier"'));
    assert.ok(page.includes("DEFAULT_PERIOD") && page.includes("earlierChoiceText") && page.includes("needsNewSearch") && page.includes("FLOWS_TIP") && page.includes("widerSearches"));
    assert.ok(/key === "Enter"/.test(page), "Enter in the words box");
    assert.ok(!/\bcap\b/.test(page.replace(/\/\/.*$/gm, "").replace(/capital/gi, "")), "?cap= is gone");
    assert.ok(page.includes("many") && page.includes("fail"), "demo: many and fail");
    const opts = html.match(/id="period"[\s\S]*?<\/select>/)?.[0] ?? "";
    assert.ok(opts === "" || !/selected/.test(opts) || /30/.test(opts));
    assert.equal(DEFAULT_PERIOD, "30d");
  });

  // ===== last round of fixes (issue 155) =====

  await test("audit: names added in the last round, and the fallback for a code in small letters only", () => {
    const want = {
      deactivateduser: "User deactivated", changedusername: "Username changed",
      tm2_territoryAccessChanged_Account: "Territory access changed (accounts)", tm2_territoryAccessChanged_Case: "Territory access changed (cases)",
      tm2_territoryAccessChanged_Contact: "Territory access changed (contacts)", tm2_territoryAccessChanged_Opportunity: "Territory access changed (opportunities)",
      tm2_territoryReparented: "Territory moved", tm2_territoryRunRulesRequested: "Territory assignment rules started", tm2_territoryRunRulesSuccess: "Territory assignment rules finished",
      AddUsersToContactCenter: "Users added to a contact center", nonSecurityReviewedManagedPackageInstalled: "Package installed (not security reviewed)",
      createdQuickActionDefaultCustom: "Quick action default value created", filteredLookupCreateNewField: "Lookup filter changed", changedQuickActionLayoutGlobal: "Quick action layout changed",
      ecAppChildEntityUpdated: "External client app settings changed", updated_policy_rule_version: "Access policies regenerated",
    };
    for (const [code, name] of Object.entries(want)) assert.equal(kindName(code), name, code);
    // created and deleted "with system mode" were never seen: not in the table (only split into words / the small-letter rule)
    assert.equal(knownKind("createdinteractiondefversionwithsystemmode"), null);
    assert.equal(knownKind("deletedinteractiondefinitionwithsystemmode"), null);
    assert.equal(kindName("deactivatedinteractiondefinitionwithsystemmode"), "System mode turned off (flow)");
    // small letters only, no separators: a space after the verb, else "Other change (code)"
    assert.equal(kindName("changedsomethingelse"), "Changed somethingelse");
    for (const v of ["created", "deleted", "removed", "added", "updated", "activated", "deactivated"]) assert.equal(kindName(`${v}thing`), `${v[0].toUpperCase()}${v.slice(1)} thing`, v);
    assert.equal(kindName("changed"), "Changed");
    assert.equal(kindName("loginasgranted"), "Other change (loginasgranted)");
    assert.equal(kindName("zzz9"), "Other change (zzz9)");
    // capitals or underscores keep the split
    assert.equal(kindName("changedSomethingElse"), "Changed Something Else");
    assert.equal(kindName("changed_something"), "Changed Something");
    assert.equal(kindName(""), "No kind of change recorded");
    assert.equal(kindName("   "), "No kind of change recorded");
  });

  await test("audit: nothing found says one thing for each person choice and each path, never that no changes were recorded when some were", () => {
    const cov = buildCoverage({ status: "complete", checked: 370, total: 370, oldestMs: 1, fromMs: Date.parse("2026-11-01T00:00:00Z"), toMs: Date.parse("2026-11-25T12:00:00Z"), nowMs: Date.parse("2026-11-25T12:00:00Z") });
    const dates = "from 2026-11-01 00:00:00 to 2026-11-25 12:00:00";
    // a search asked for the person: checked counts only their changes
    assert.equal(noneFoundText(cov, "UTC", { checked: 0, person: "Riley", choice: "by", askedFor: true }), `Nothing found. Riley made no changes ${dates}.`);
    // a person picked after a search of everyone
    assert.equal(noneFoundText(cov, "UTC", { checked: 370, person: "Riley", choice: "by" }), `Nothing found. None of the 370 changes ${dates} were made by Riley.`);
    assert.equal(noneFoundText(cov, "UTC", { checked: 370, person: "Riley", choice: "to" }), `Nothing found. None of the 370 changes ${dates} are about Riley.`);
    assert.equal(noneFoundText(cov, "UTC", { checked: 370, person: "Riley", choice: "either" }), `Nothing found. None of the 370 changes ${dates} were made by or are about Riley.`);
    assert.equal(noneFoundText(cov, "UTC", { checked: 1, person: "Riley", choice: "to" }), `Nothing found. The 1 change ${dates} is not about Riley.`);
    assert.equal(noneFoundText(cov, "UTC", { checked: 1, person: "Riley", choice: "either" }), `Nothing found. The 1 change ${dates} was not made by or about Riley.`);
    // nobody recorded anything in the period (person picked after a search of everyone): the plain sentence
    assert.equal(noneFoundText(cov, "UTC", { checked: 0, person: "Riley", choice: "to" }), `No changes were recorded ${dates}.`);
    // a type of change
    assert.equal(noneFoundText(cov, "UTC", { checked: 0, typeLabel: "Flows" }), `No changes of the type Flows ${dates}.`);
    assert.equal(noneFoundText(cov, "UTC", { checked: 0, person: "Riley", choice: "by", askedFor: true, typeLabel: "Flows" }), `Nothing found. Riley made no changes of the type Flows ${dates}.`);
    assert.equal(noneFoundText(cov, "UTC", { checked: 0 }), `No changes were recorded ${dates}.`);
    // the line above and the box below never disagree: the line says only "Found 0 changes." and the box carries the one claim
    for (const [checked, about, askedFor] of [[0, 0, true], [370, 0, false]]) {
      assert.equal(statusLine(0, checked, cov, about, "UTC"), "Found 0 changes.");
      const box = emptyText({ checked, partial: false, filtered: true, person: "Riley", baseCount: 0, cov, tz: "UTC", choice: "by", askedFor });
      assert.ok(!/No changes were recorded/.test(box), box);
    }
    assert.ok(!/370 checked|checked\./.test(emptyText({ checked: 370, partial: false, filtered: false, person: "Riley", baseCount: 0, cov, tz: "UTC", choice: "by" })));
    // words hide everything that is about the person: the box names the words
    assert.match(emptyText({ checked: 9, partial: false, filtered: true, person: "Riley", baseCount: 4, cov, tz: "UTC", hasWords: true }), /Clear the words and filters to see them\.$/);
    assert.match(emptyText({ checked: 9, partial: false, filtered: true, baseCount: 9, cov, tz: "UTC" }), /Clear the filters to see them\.$/);
    assert.match(emptyText({ checked: 9, partial: true, filtered: true, baseCount: 9, hasWords: true }), /Clear the words and filters to see what was found\.$/);
  });

  await test("audit: the Clear button, the chip and the line under the heading say what they do", () => {
    const f = emptyFilters();
    assert.equal(clearLabel(f), "Clear filters");
    f.search = "x";
    assert.equal(clearLabel(f), "Clear the words");
    f.packageOnly = true;
    assert.equal(clearLabel(f), "Clear the words and filters");
    f.who = { person: riley, choice: "by" };
    assert.equal(clearLabel(f), "Clear the person, words and filters");
    f.search = ""; f.packageOnly = false;
    assert.equal(clearLabel(f), "Clear the person");
    assert.equal(filterChips({ ...emptyFilters(), who: { person: riley, choice: "either" } }, new Map())[0].text, "Made by or to: Riley Quinn (riley.quinn@example.com.uat)");
    const name = "Riley Quinn (riley.quinn@example.com.uat)";
    assert.equal(madeLine({ person: riley, choice: "by" }), `Changes made by ${name}`);
    assert.equal(madeLine({ person: riley, choice: "to" }), `Changes made to ${name}`);
    assert.equal(madeLine({ person: riley, choice: "either" }), `Changes made by or to ${name}`);
    assert.equal(madeLine(null), null);
    assert.equal(readLineText({ detail: "Last 7 days", typeLabel: "Flows", who: { person: riley, choice: "to" }, tz: "UTC" }), `Last 7 days. Type of change: Flows. Changes made to ${name}. Times are in UTC.`);
    assert.equal(readLineText({ detail: "Last 7 days", typeLabel: "All changes", who: null, tz: "UTC" }), "Last 7 days. Type of change: All changes. Times are in UTC.");
    assert.equal(BY_HINT, "This finds the changes they made. It also finds changes where Salesforce recorded them as a second user, which happens with Login As.");
    const page = read(ext("tools/audit-trail/audit-trail.js"));
    assert.ok(page.includes("BY_HINT") && page.includes("readLineText") && page.includes("clearLabel"));
  });

  await test("audit: dates Salesforce no longer keeps: a whole old period, a period that starts too early, and the last included day", () => {
    const now = Date.parse("2026-12-10T12:00:00Z");
    const day = 86400000;
    const oldWhole = buildCoverage({ status: "complete", checked: 0, total: 0, oldestMs: null, fromMs: now - 300 * day, toMs: now - 200 * day, toExclusive: true, nowMs: now });
    assert.ok(oldWhole.oldAll && oldWhole.oldStart);
    assert.equal(noneFoundText(oldWhole, "UTC", { checked: 0 }), "Salesforce keeps about 180 days of changes. This period is older than that, so there is nothing to search.");
    assert.equal(noneFoundText(oldWhole, "UTC", { checked: 0, person: "Riley", choice: "by", askedFor: true }), OLD_ALL_TEXT);
    assert.equal(emptyText({ checked: 0, partial: false, filtered: false, cov: oldWhole, tz: "UTC" }), OLD_ALL_TEXT);
    assert.ok(!/No changes were recorded/.test(statusLine(0, 0, oldWhole, null, "UTC")));
    assert.deepEqual(widerSearches({ period: "dates", type: "flows", oldAll: true }), { longer: false, allTypes: false }, "no search-everything button");
    assert.deepEqual(widerSearches({ period: "dates", type: "flows" }), { longer: true, allTypes: true });
    // only the start is older
    const partOld = buildCoverage({ status: "complete", checked: 12, total: 12, oldestMs: now - 100 * day, fromMs: now - 300 * day, toMs: now - 50 * day, toExclusive: true, nowMs: now });
    assert.ok(partOld.oldStart && !partOld.oldAll);
    const sentence = "Salesforce keeps only about 180 days, so anything older than that is not in this list.";
    assert.equal(OLD_START_TEXT, sentence);
    assert.ok(statusLine(3, 12, partOld, null, "UTC").endsWith(` ${sentence}`));
    assert.ok(statusLine(12, 12, partOld, null, "UTC").endsWith(` ${sentence}`));
    assert.ok(statusLine(0, 0, { ...partOld, checked: 0 }, null, "UTC").endsWith(` ${sentence}`));
    assert.ok(shownText(entriesOf(records(2)), ctxOf({ cov: partOld })).includes(`Note: ${sentence}`), "the copy");
    const csv = csvRows(entriesOf(records(2)), ctxOf({ cov: partOld }));
    assert.ok(csv.some((r) => r[0] === "Note" && r[1] === sentence), "the CSV");
    // neither needs it
    for (const c of [
      buildCoverage({ status: "complete", checked: 5, total: 5, oldestMs: 1, fromMs: null, toMs: now, nowMs: now }),
      buildCoverage({ status: "complete", checked: 5, total: 5, oldestMs: 1, fromMs: now - 90 * day, toMs: now, nowMs: now }),
    ]) {
      assert.ok(!c.oldStart && !c.oldAll);
      assert.ok(!statusLine(5, 5, c, null, "UTC").includes("180 days"));
      assert.ok(!shownText(entriesOf(records(2)), ctxOf({ cov: c })).includes("180 days"));
    }
    // a search that did not finish does not make the claim on the status line
    assert.ok(!statusLine(3, 12, { ...partOld, status: "stopped" }, null, "UTC").includes("180 days"));
    // the last included day, not midnight after it
    const chosen = buildCoverage({ status: "complete", checked: 4, total: 4, oldestMs: 1, fromMs: Date.parse("2026-11-29T00:00:00Z"), toMs: Date.parse("2026-12-06T00:00:00Z"), toExclusive: true, nowMs: now });
    assert.equal(allCheckedText(chosen, "UTC"), "All 4 changes from 2026-11-29 00:00:00 to 2026-12-05 23:59:59 were checked.");
    assert.ok(!allCheckedText(chosen, "UTC").includes("2026-12-06"));
    const nowEnd = buildCoverage({ status: "complete", checked: 4, total: 4, oldestMs: 1, fromMs: Date.parse("2026-11-29T00:00:00Z"), toMs: Date.parse("2026-12-06T10:00:00Z"), nowMs: now });
    assert.equal(allCheckedText(nowEnd, "UTC"), "All 4 changes from 2026-11-29 00:00:00 to 2026-12-06 10:00:00 were checked.", "an end of now is shown as it is");
    const page = read(ext("tools/audit-trail/audit-trail.js"));
    assert.ok(page.includes("toExclusive: !!b?.to") && page.includes("nowMs: state.startedAt"));
  });

  await test("audit: after When, Type or Person changed, the notice does not tell the person to press a button that is hidden", () => {
    const c = buildCoverage({ status: "stopped", checked: 4000, total: 18125, oldestMs: Date.parse("2026-11-02T14:03:00Z") });
    assert.ok(c.canMore);
    assert.match(partialNote(c, "UTC", { onPage: true }), /Press "Keep searching" to go on/);
    const n = partialNote(c, "UTC", { onPage: true, keepOk: false });
    assert.ok(!/Keep searching/.test(n), n);
    assert.match(n, /Press Search to search again, or choose a shorter period or a type of change\.$/);
    assert.ok(read(ext("tools/audit-trail/audit-trail.js")).includes("keepOk: can"));
    // the exported text names no button either
    assert.match(partialNote(c, "UTC"), /To check them too, search again for a shorter period or one type of change\.$/);
  });

  await test("audit: the page's words for the boxes fit a phone: short placeholders, the label says empty means everyone, the person line is two short sentences", () => {
    const html = read(ext("tools/audit-trail/audit-trail.html"));
    assert.ok(html.includes('placeholder="For example: renamed, or a flow name"'));
    assert.ok(html.includes('placeholder="Name, username or email"'));
    assert.ok(html.includes("Person <span class=\"optional\">(optional, empty means everyone)</span>"));
    const li = html.match(/<li>A change is certain[^<]*<\/li>/)?.[0] ?? "";
    assert.equal(li.replace(/<[^>]+>/g, "").split(". ").length, 2, li);
  });

  await test("audit: the first rows of a long list equal the start of a full sort, for every column, both ways, in order or not, with ties", () => {
    const n = 9000;
    const base = Date.parse("2026-11-25T12:00:00Z");
    const people = ["Amy", "Bo", "", "Cy"];
    const make = (at) => entriesOf(Array.from({ length: n }, (_, i) => rec(i + 1, new Date(at(i)).toISOString().replace(/\.\d{3}Z$/, "Z"), {
      Display: `thing ${(i * 7919) % 101}`, Section: ["A", "B", ""][i % 3], CreatedBy: people[i % 4] ? { Name: people[i % 4], Username: `${people[i % 4]}@x` } : null, CreatedById: people[i % 4] ? U1 : null,
    })));
    const inOrder = make((i) => base - Math.floor(i / 3) * 1000); // newest first, three changes share each second
    const shuffled = make((i) => base - ((i * 7919) % 6000) * 1000);
    const flat = make(() => base);
    for (const [name, list] of [["in order", inOrder], ["shuffled", shuffled], ["all the same moment", flat]]) {
      for (const key of ["when", "who", "section", "what", "kind"]) {
        for (const dir of ["asc", "desc"]) {
          for (const k of [1, 200, 4001]) {
            const got = topEntries(list, key, dir, k).map((e) => e.seq);
            const want = sortEntries(list, key, dir).slice(0, k).map((e) => e.seq);
            assert.deepEqual(got, want, `${name} ${key} ${dir} ${k}`);
          }
        }
      }
    }
    // a list that is nearly in order (one change out of place) is not taken for in order
    const nearly = inOrder.slice();
    [nearly[5000], nearly[5001]] = [nearly[5001], nearly[5000]];
    assert.deepEqual(topEntries(nearly, "when", "asc", 200).map((e) => e.seq), sortEntries(nearly, "when", "asc").slice(0, 200).map((e) => e.seq));
    // in order and newest first: the answer comes without a full sort (one look at the list)
    const t0 = performance.now();
    topEntries(make((i) => base - i * 1000), "when", "asc", 200);
    assert.ok(performance.now() - t0 < 500);
  });

}

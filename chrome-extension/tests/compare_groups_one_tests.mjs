// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Compare permission set groups", issue 174: custom permissions as their own area, "Comes from"
// (which permission set inside the group gives each thing), and one group on its own.
// Called from run_tests.mjs with its shared `test` function. Everything here is made up.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  compareSnapshots, areaSummary, COUNTED_AREAS, AREA_ORDER, givesCounts, filterRows, toRows, SECTION_TITLES, reportModel,
} from "../tools/compare-groups/compare-groups-logic.js";
import { pickChanged } from "../tools/compare-groups/compare-groups-logic.js";
import { comesFrom, sourcesState, NO_SOURCE } from "../tools/compare-groups/compare-groups-sources.js";
import {
  oneGroup, oneSentence, oneAreaSummary, onePowerful, oneShownRows, oneNarrowOptions, oneTabCount, oneToRows, oneReportModel, ONE_AREAS, TABS_GIVEN, TABS_HIDDEN,
} from "../tools/compare-groups/compare-groups-one-logic.js";
import { validateSnapshot } from "../tools/compare-groups/compare-groups-read.js";
import { buildOneReport, buildReport, reportFileText, serializeNode } from "../tools/compare-groups/compare-groups-report.js";
import { toCsv } from "../shared/csv.js";
import { TOOLS } from "../shared/tool-list.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sample = (n) => JSON.parse(readFileSync(path.join(here, "../samples", n), "utf-8"));
const src = (f) => readFileSync(path.join(here, "../tools/compare-groups", f), "utf-8");
const SA = sample("sample_a.json");
const SB = sample("sample_b.json");
const R = compareSnapshots(SA, SB);

const fakeDoc = (() => {
  class FNode {
    constructor(tag) { this.localName = tag; this.nodeType = 1; this.attributes = []; this.childNodes = []; }
    setAttribute(k, v) { const a = this.attributes.find((x) => x.name === k); if (a) a.value = String(v); else this.attributes.push({ name: k, value: String(v) }); }
    appendChild(c) { this.childNodes.push(c); return c; }
  }
  return { createElement: (t) => new FNode(t), createTextNode: (d) => ({ nodeType: 3, data: String(d) }) };
})();
const plainText = (html) => html.replace(/<style>[^]*?<\/style>/g, "").replace(/<[^>]*>/g, " ");

/** The words a one-group page, report or file must never use: they would mean a comparison. */
const COMPARISON_WORDS = /\b(?:[Dd]ifferen(?:ce|ces|t)|[Ee]xtra|[Oo]nly|vs|A|B)\b/;

/** A saved group as an earlier copy wrote it: no sources, no descriptions. */
function olderFile(s, schema) {
  const f = structuredClone(s);
  f.schema = schema;
  delete f.sources;
  for (const e of Object.values(f.setupAccess)) delete e.description;
  for (const e of Object.values(f.muting?.effective?.setupAccess || {})) delete e.description;
  if (schema !== "sf-psg-snapshot/3") delete f.apiVersion;
  return f;
}

export async function run(test) {
  console.log("compare groups: custom permissions, comes from, one group");

  // ---------- custom permissions ----------

  await test("custom permissions are their own area, right after System permissions, derived from the setup items", () => {
    assert.deepEqual(Object.keys(SECTION_TITLES).slice(0, 4), ["overview", "components", "userPermissions", "customPermissions"]);
    assert.equal(SECTION_TITLES.customPermissions, "Custom permissions");
    assert.deepEqual(COUNTED_AREAS.slice(0, 3), ["userPermissions", "customPermissions", "objectPermissions"]);
    assert.deepEqual(AREA_ORDER.slice(0, 3), ["userPermissions", "customPermissions", "objectPermissions"]);
    const keys = R.sections.customPermissions.map((r) => r.key);
    assert.deepEqual(keys, ["Approve_Discounts", "Can_Submit_Quote", "Can_View_Margin"]);
    assert.ok(R.sections.setupAccess.every((r) => !/Can_Submit|Approve_Discounts|Can_View/.test(r.key)), "Apps and other access holds none");
    assert.ok(R.sections.setupAccess.some((r) => r.group === "Einstein bot" && r.label === "Support Helper"), "a bot is named, not listed by Id");
    assert.equal(R.sections.overview.find((r) => r.label === "Custom permissions turned on").a, 2);
    assert.equal(R.counts.customPermissions.onlyA, 1);
    assert.ok(Object.keys(R.sections).indexOf("customPermissions") < Object.keys(R.sections).indexOf("objectPermissions"));
    assert.ok(R.highlights.find((h) => h.kind === "area" && /custom permission/.test(h.text)));
    assert.match(R.highlights.find((h) => h.kind === "verdict").detail, /^Counts system permissions, custom permissions, objects/);
  });

  await test("custom permissions: the description shows when the org has one, nothing extra when it has none", () => {
    const row = (k) => R.sections.customPermissions.find((r) => r.key === k);
    assert.equal(row("Can_Submit_Quote").description, "Lets a rep send a quote to the customer.");
    assert.equal(row("Approve_Discounts").description, "Lets a manager approve discounts over 10 percent.");
    assert.ok(!("description" in row("Can_View_Margin")));
    const m = reportModel(R, { now: new Date(0) });
    const area = m.areas.find((a) => a.key === "customPermissions");
    const rows = area.parts.flatMap((p) => p.groups.flatMap((g) => g.rows));
    assert.equal(rows.find((r) => r.api === "Approve_Discounts").note, "Lets a manager approve discounts over 10 percent.");
    assert.equal(rows.find((r) => r.api === "Can_View_Margin").note, undefined);
    const csv = toRows(R, "customPermissions", { show: "all" });
    assert.equal(csv[0].at(-3), "Description");
    assert.equal(csv.find((r) => r[3] === "Can_Submit_Quote").at(-3), "Lets a rep send a quote to the customer.");
    assert.equal(csv.find((r) => r[3] === "Can_View_Margin").at(-3), "");
    // a comparison without any description has no Description column
    const bare = compareSnapshots(olderFile(SA, "sf-psg-snapshot/3"), olderFile(SB, "sf-psg-snapshot/3"));
    assert.ok(!toRows(bare, "customPermissions", { show: "all" })[0].includes("Description"));
  });

  await test("custom permissions: panel counts, verdict counts and list rows agree, with the new area, for two different pairs", () => {
    for (const res of [R, compareSnapshots(SB, SA)]) {
      const panel = areaSummary(res).filter((a) => a.counted);
      assert.deepEqual(panel.map((a) => a.key), COUNTED_AREAS);
      for (const a of panel) {
        for (const side of ["a", "b"]) {
          assert.equal(a[side].count, filterRows(res.sections[a.key], { section: a.key, show: side }).length, `${a.key} ${side}`);
        }
      }
      assert.deepEqual({ a: panel.reduce((n, a) => n + a.a.count, 0), b: panel.reduce((n, a) => n + a.b.count, 0) }, givesCounts(res.sections));
      const verdict = res.highlights.find((h) => h.kind === "verdict").text;
      const g = givesCounts(res.sections);
      assert.ok(verdict.includes(String(g.a)) && verdict.includes(String(g.b)), verdict);
    }
  });

  await test("custom permissions removed by muting get the kind Custom permission, with their description", () => {
    const m = R.sections.components.filter((r) => r.part === "muted");
    const c = m.find((r) => r.key === "Can_Approve_Refunds");
    assert.equal(c.kind, "Custom permission");
    assert.equal(c.label, "Approve Refunds");
    assert.equal(c.description, "Lets a person approve a refund without a second check.");
    assert.ok(R.sections.customPermissions.every((r) => r.key !== "Can_Approve_Refunds"), "removed items are not in the Custom permissions list");
  });

  // ---------- old files ----------

  await test("older saved files (schema /1, /2, /3) work for a comparison and for one group, with one note about Comes from", () => {
    for (const schema of ["sf-psg-snapshot/1", "sf-psg-snapshot/2", "sf-psg-snapshot/3"]) {
      const a = validateSnapshot(olderFile(SA, schema));
      const b = validateSnapshot(olderFile(SB, schema));
      assert.equal(sourcesState(a), "none", schema);
      const r = compareSnapshots(a, b);
      assert.equal(r.sections.customPermissions.length, 3, "custom permissions are split out of the setup items at compare time");
      assert.ok(r.sections.customPermissions.every((x) => !x.description && !x.aFrom && !x.bFrom));
      assert.ok(r.sections.objectPermissions.every((x) => !x.aFrom && !x.bFrom));
      const notes = r.highlights.filter((h) => /Comes from/.test(h.text));
      assert.deepEqual(notes.map((n) => n.level), ["info", "info"]);
      assert.ok(notes[0].text.includes("is not recorded in this saved file"));
      assert.deepEqual(toRows(r, null)[0].slice(10), [], "no empty-looking columns");
      const one = oneGroup(a);
      assert.equal(one.counts.customPermissions, 2);
      assert.equal(one.sourcesState, "none");
      assert.equal(one.notes.filter((n) => /not recorded in this saved file/.test(n.text)).length, 1, "said once");
      assert.ok(!oneToRows(one)[0].includes("Comes from"));
      assert.ok(oneShownRows(one, "objectPermissions").every((x) => x.fromText === ""));
    }
  });

  await test("sources of a saved file are read defensively: odd values never break the page", () => {
    const f = structuredClone(SA);
    f.sources = { sets: ["Sales_Core"], userPermissions: { PermissionsApiEnabled: { x: 1 }, PermissionsRunReports: "9,abc,-1,0" }, objectPermissions: "no", fieldPermissions: null };
    const r = compareSnapshots(f, SB);
    const api = r.sections.userPermissions.find((x) => x.key === "PermissionsApiEnabled");
    assert.equal(api.aFrom.text, NO_SOURCE);
    assert.equal(r.sections.userPermissions.find((x) => x.key === "PermissionsRunReports").aFrom.text, "Sales Core", "only positions that exist count");
    assert.equal(comesFrom({ sources: [] }, "userPermissions", "x"), null);
    assert.equal(comesFrom({ sources: { sets: "x" } }, "userPermissions", "x"), null);
    assert.equal(sourcesState({ sources: { failed: true } }), "failed");
    assert.doesNotThrow(() => oneGroup(f));
  });

  // ---------- Comes from ----------

  await test("Comes from: different rights are shown per set, the same rights are kept short, and a missing source says so", () => {
    const a = (r) => r.aFrom.text;
    const obj = (k) => R.sections.objectPermissions.find((x) => x.key === k);
    assert.equal(a(obj("Account")), "Report Runner (Read, Edit), Sales Core (Read, Create)");
    assert.equal(obj("Account").bFrom.text, "Sales Core (Read, Create, Edit), Team Oversight (Read, Delete, View All)");
    assert.equal(a(obj("Contact")), "Sales Core");
    assert.equal(obj("Contact").bFrom.text, "Data Steward (Delete), Sales Core (Read, Create, Edit)");
    assert.equal(R.sections.userPermissions.find((x) => x.key === "PermissionsLightningExperienceUser").aFrom.text, "Sales Core, Widget User");
    const fld = (k) => R.sections.fieldPermissions.find((x) => x.key === k);
    assert.equal(fld("Account.Industry").aFrom.text, "Report Runner (Edit), Sales Core (Read, Edit)");
    assert.equal(fld("Campaign.BudgetedCost").aFrom.text, NO_SOURCE);
    assert.equal(fld("Campaign.BudgetedCost").aFrom.unknown, true);
    const tab = (k) => R.sections.tabs.find((x) => x.key === k);
    assert.equal(tab("Widget__c").aFrom.text, "Widget User");
    assert.equal(tab("Quota__c").aFrom.text, "Widget User", "a hidden tab still names the set that sets it");
    assert.equal(R.sections.customPermissions.find((x) => x.key === "Can_Submit_Quote").aFrom.text, "Sales Core, Widget User");
    // a side that does not have the thing has no line
    assert.equal(obj("Campaign").bFrom, undefined);
    assert.equal(R.sections.customPermissions.find((x) => x.key === "Approve_Discounts").aFrom, undefined);
  });

  await test("Comes from: many sets giving the same thing are cut to three names for a cell, whole in the file", () => {
    const s = structuredClone(SA);
    const sets = Array.from({ length: 7 }, (_, i) => `Set_${i}`);
    s.components = sets.map((n) => ({ id: `0PS${n}`, name: n, label: `Set ${n.slice(4)}`, type: "Regular", isMuting: false, licence: null }));
    s.sources = { sets, userPermissions: { PermissionsApiEnabled: "0,1,2,3,4,5,6" }, objectPermissions: {}, fieldPermissions: {}, setupAccess: {}, tabSettings: {} };
    const f = compareSnapshots(s, SB).sections.userPermissions.find((x) => x.key === "PermissionsApiEnabled").aFrom;
    assert.equal(f.short, "Set 0, Set 1, Set 2 and 4 more");
    assert.equal(f.text, "Set 0, Set 1, Set 2, Set 3, Set 4, Set 5, Set 6");
    const csv = toRows(compareSnapshots(s, SB), "userPermissions", { show: "all" });
    assert.equal(csv.find((r) => r[3] === "PermissionsApiEnabled").at(-2), f.text);
  });

  await test("Comes from: the CSV gets its own columns at the end; the others keep their place", () => {
    const rows = toRows(R, "objectPermissions", { show: "all" });
    assert.deepEqual(rows[0].slice(0, 10), ["Section", "Group", "Item", "API name", "Difference", "Sales Rep", "Sales Manager", "Only Sales Rep", "Only Sales Manager", "Kind of item"]);
    assert.deepEqual(rows[0].slice(10), ["Comes from Sales Rep", "Comes from Sales Manager"]);
    const acct = rows.find((r) => r[3] === "Account");
    assert.equal(acct[10], "Report Runner (Read, Edit), Sales Core (Read, Create)");
    assert.equal(rows.find((r) => r[3] === "Campaign")[11], "");
    // one group with sources and one without: only the first has its column
    const mixed = compareSnapshots(SA, olderFile(SB, "sf-psg-snapshot/3"));
    assert.deepEqual(toRows(mixed, "objectPermissions", { show: "all" })[0].slice(10), ["Comes from Sales Rep"]);
  });

  await test("Comes from: hostile set names and labels stay text everywhere", () => {
    const evil = '<img src=x onerror=alert(1)> & "q"';
    const s = structuredClone(SA);
    s.components = s.components.map((c) => (c.name === "Sales_Core" ? { ...c, label: evil } : c));
    s.psg = { ...s.psg, label: evil, description: evil };
    s.setupAccess["CustomPermission|Can_Submit_Quote"].description = evil;
    const one = oneGroup(s);
    const html = serializeNode(buildOneReport(fakeDoc, oneReportModel(one, { now: new Date(0) })));
    assert.ok(!html.includes("<img"), "escaped, not markup");
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt; &amp; \"q\""));
    const file = reportFileText(fakeDoc, oneReportModel(one, { now: new Date(0) }));
    assert.ok(!/<script|<a |href=|<link|<img/.test(file));
    assert.ok(file.includes("Content-Security-Policy") && file.includes("default-src 'none'"));
    assert.ok(file.includes("&lt;img"));
    // the comparison report too
    const cmp = serializeNode(buildReport(fakeDoc, reportModel(compareSnapshots(s, SB), { now: new Date(0) })));
    assert.ok(!cmp.includes("<img"));
  });

  // ---------- one group ----------

  const ONE = oneGroup(SA);

  await test("one group: the sentence has the totals with the right singular and plural, leaves out what is none, and says when nothing is given", () => {
    assert.equal(oneSentence(ONE), "People in this group get 6 system permissions, 2 custom permissions, access to 5 objects and 10 fields, 4 apps and other items, and 5 tabs.");
    const mk = (over) => oneGroup({ ...structuredClone(SA), muting: null, ...over });
    const bare = { userPermissions: {}, objectPermissions: {}, fieldPermissions: {}, setupAccess: {}, tabSettings: {} };
    assert.equal(oneSentence(mk({ ...bare })), "People in this group get nothing from it: no system permissions, custom permissions, objects, fields, apps or tabs.");
    assert.equal(oneSentence(mk({ ...bare, userPermissions: { PermissionsApiEnabled: "API Enabled" } })), "People in this group get 1 system permission.");
    assert.equal(oneSentence(mk({ ...bare, userPermissions: { PermissionsApiEnabled: "x" }, tabSettings: { Widget__c: "DefaultOn" } })), "People in this group get 1 system permission and 1 tab.");
    assert.equal(oneSentence(mk({ ...bare, objectPermissions: { Account: { Read: true } }, fieldPermissions: { "Account.Rating": { Read: true } },
      setupAccess: { "ApexClass|X": { type: "ApexClass", typeLabel: "Apex class", name: "X" } } })), "People in this group get access to 1 object and 1 field, and 1 app or other item.");
    assert.equal(oneSentence(mk({ ...bare, fieldPermissions: { "Account.Rating": { Read: true }, "Account.Industry": { Read: true } } })), "People in this group get access to 2 fields.");
    // a hidden tab is not something people get
    assert.equal(oneSentence(mk({ ...bare, tabSettings: { A__c: "Hidden", B__c: "DefaultOff" } })), "People in this group get 1 tab.");
  });

  await test("one group: panel counts equal the list rows the click shows, and the rows in the CSV", () => {
    const panel = oneAreaSummary(ONE);
    assert.deepEqual(panel.map((a) => `${a.key}${a.part ? `:${a.part}` : ""}`), [...ONE_AREAS.filter((k) => k !== "components"), "components:sets", "components:muted"]);
    for (const a of panel) {
      const rows = oneShownRows(ONE, a.key, { narrow: a.narrow });
      assert.equal(a.count, rows.length, `${a.key} ${a.part}`);
      const csv = oneToRows(ONE, a.key, { narrow: a.narrow }).slice(1);
      assert.equal(csv.length, rows.length, `${a.key} csv`);
      assert.ok(a.items.length <= 4 && a.count - a.items.length === a.more);
      assert.equal(oneTabCount(ONE, a.key), oneShownRows(ONE, a.key, { narrow: a.key === "tabs" ? TABS_GIVEN : "" }).length);
    }
    // the sentence uses the same counts
    assert.equal(ONE.counts.tabs, panel.find((a) => a.key === "tabs").count);
    // Everything: every row of every list, hidden tabs included
    const all = oneToRows(ONE).slice(1);
    assert.equal(all.length, ONE_AREAS.reduce((n, k) => n + ONE.sections[k].length, 0));
    assert.equal(all.filter((r) => r[0] === "Tab settings").length, ONE.counts.tabs + ONE.counts.tabsHidden);
    // powerful link counts equal their rows
    for (const i of onePowerful(ONE).items.filter((x) => x.link)) assert.equal(i.count, oneShownRows(ONE, "objectPermissions", i.link).length);
    const big = oneGroup(SB);
    for (const i of onePowerful(big).items.filter((x) => x.link)) assert.equal(i.count, oneShownRows(big, "objectPermissions", i.link).length);
  });

  await test("one group: hidden tabs are listed as Hidden, are a choice away, and are not counted as given", () => {
    assert.equal(ONE.counts.tabsHidden, 1);
    const hidden = oneShownRows(ONE, "tabs", { narrow: TABS_HIDDEN });
    assert.deepEqual(hidden.map((r) => [r.key, r.a, r.fromText]), [["Quota__c", "Hidden", ""]]);
    assert.ok(oneShownRows(ONE, "tabs", { narrow: TABS_GIVEN }).every((r) => r.a !== "Hidden"));
    assert.equal(oneShownRows(ONE, "tabs", {}).length, ONE.sections.tabs.length, "no narrowing lists them all");
    assert.deepEqual(oneNarrowOptions(ONE, "tabs", { narrow: TABS_GIVEN }).map((o) => [o.value, o.count]), [[TABS_GIVEN, 5], [TABS_HIDDEN, 1]]);
  });

  await test("one group: powerful access uses the same words and shows a quiet line when there is none", () => {
    const p = onePowerful(oneGroup(SB));
    assert.deepEqual(p.items.map((i) => i.name).slice(0, 3), ["Change every record", "See every record", "API Enabled"]);
    assert.deepEqual(p.items.map((i) => i.kind), ["objects", "objects", "system", "system", "system", "system", "system"]);
    assert.equal(p.items[0].does, "Modify All on Opportunity: people can change or delete every record of this object, whatever the sharing rules say.");
    assert.equal(p.items[1].does, "View All on Account: people can see every record of this object, whatever the sharing rules say.");
    assert.ok(p.items.filter((i) => i.kind === "system").every((i) => i.does));
    const none = oneGroup({ ...structuredClone(SA), userPermissions: { PermissionsRunReports: "Run Reports" }, setupAccess: {}, objectPermissions: { Account: { Read: true } } });
    assert.deepEqual(onePowerful(none), { items: [], quiet: "This group gives no powerful access." });
  });

  await test("one group: search, narrowing, Powerful only and sorting use the shared rules; no Show choice, no comparison", () => {
    assert.deepEqual(oneShownRows(ONE, "fieldPermissions", { search: "annual" }).map((r) => r.key), ["Account.AnnualRevenue"]);
    assert.deepEqual(oneShownRows(ONE, "fieldPermissions", { narrow: "Widget__c" }).map((r) => r.key).sort(), ["Widget__c.Color__c", "Widget__c.Size__c"]);
    assert.ok(oneShownRows(ONE, "userPermissions", { powerful: true }).every((r) => r.highRisk));
    assert.deepEqual(oneNarrowOptions(ONE, "objectPermissions", {}).map((o) => o.value), ["Read", "Create", "Edit"]);
    assert.deepEqual(oneShownRows(ONE, "customPermissions", { search: "margin" }).map((r) => r.key), ["Can_View_Margin"]);
    assert.deepEqual(oneShownRows(ONE, "userPermissions", {}, { col: "from", dir: "asc" }).map((r) => r.fromText).slice(0, 2), ["Report Runner", "Sales Core"]);
    assert.deepEqual(oneShownRows(ONE, "objectPermissions", {}, { col: "a", dir: "desc" }).map((r) => r.key).slice(0, 1), ["Account"]);
    // the description can be searched; the source (Comes from) cannot
    assert.deepEqual(oneShownRows(ONE, "customPermissions", { search: "customer" }).map((r) => r.key), ["Can_Submit_Quote"]);
    assert.deepEqual(oneShownRows(ONE, "objectPermissions", { search: "widget user" }).map((r) => r.key), []);
  });

  await test("one group: What's inside lists the permission sets (not the muting set) and what muting takes away, with where it came from", () => {
    const sets = ONE.sections.components.filter((r) => r.part === "sets");
    assert.deepEqual(sets.map((r) => r.label), ["Report Runner", "Sales Core", "Widget User"]);
    assert.ok(sets.every((r) => r.sub === "needs Salesforce license"));
    assert.equal(ONE.mutingSet, "Sales Rep Muting");
    const muted = ONE.sections.components.filter((r) => r.part === "muted");
    assert.equal(muted.length, 5);
    const byKey = Object.fromEntries(muted.map((r) => [r.key, r]));
    assert.equal(byKey.PermissionsExportReport.fromText, "Report Runner");
    assert.equal(byKey.Opportunity.a, "Delete removed");
    assert.equal(byKey.Opportunity.fromText, "Sales Core");
    assert.equal(byKey["Can_Approve_Refunds"].kind, "Custom permission");
    assert.equal(byKey.Can_Approve_Refunds.fromText, "Widget User");
  });

  await test("one group: the report, the CSV and the page text never use comparison words; the report holds every row", () => {
    const model = oneReportModel(ONE, { now: new Date("2026-12-10T09:30:00Z") });
    const html = serializeNode(buildOneReport(fakeDoc, model));
    const text = plainText(html);
    assert.ok(!COMPARISON_WORDS.test(text), text.match(/.{30}\b(?:[Dd]ifferen\w+|[Ee]xtra|[Oo]nly|vs|A|B)\b.{30}/)?.[0]);
    const csv = toCsv(oneToRows(ONE));
    assert.ok(!COMPARISON_WORDS.test(csv.replace(/[^,\n]*Sales Rep[^,\n]*/g, "")), "csv");
    for (const k of ONE_AREAS) assert.ok(!COMPARISON_WORDS.test(toCsv(oneToRows(ONE, k)).replace(/[^,\n]*Sales Rep[^,\n]*/g, "")), k);
    assert.ok(!COMPARISON_WORDS.test(oneSentence(ONE)));
    for (const n of ONE.notes) assert.ok(!COMPARISON_WORDS.test(n.text), n.text);
    assert.ok(!COMPARISON_WORDS.test(model.howTo.join(" ")));
    const hero = [oneSentence(ONE), ...onePowerful(ONE).items.map((i) => i.does), ...oneAreaSummary(ONE).map((a) => a.title)].join(" ");
    assert.ok(!COMPARISON_WORDS.test(hero), hero);
    // every row of every list is in the report
    const rows = model.areas.reduce((n, a) => n + a.parts.reduce((m, p) => m + (p.groups || [{ rows: p.rows }]).reduce((k, g) => k + g.rows.length, 0), 0), 0);
    assert.equal(rows, model.total);
    assert.equal(model.total, ONE_AREAS.reduce((n, k) => n + ONE.sections[k].length, 0));
    // no org host, no Ids
    assert.ok(!/salesforce\.com|0PG0|0PS0|00D0/.test(html));
    // the file is one safe page
    const file = reportFileText(fakeDoc, model);
    assert.ok(/^<!doctype html>/.test(file) && !/<script|<a |href=|src=/.test(file) && file.includes("Content-Security-Policy"));
    assert.ok(file.includes("<title>Permission set group report: Sales Rep</title>"));
    assert.ok(html.includes("Comes from"));
  });

  await test("one group: a group read live without sources, and a group with nothing, still give an answer", () => {
    const old = oneGroup(olderFile(SA, "sf-psg-snapshot/3"));
    const m = oneReportModel(old, { now: new Date(0) });
    const html = serializeNode(buildOneReport(fakeDoc, m));
    assert.ok(!html.includes("Comes from</th>"), "no column, so no empty-looking answer");
    assert.ok(m.notes.some((n) => /not recorded in this saved file/.test(n)));
    const nothing = oneGroup({ ...structuredClone(SA), muting: null, components: [], userPermissions: {}, objectPermissions: {}, fieldPermissions: {}, setupAccess: {}, tabSettings: {}, sources: { sets: [] } });
    assert.match(oneSentence(nothing), /nothing from it/);
    const empty = serializeNode(buildOneReport(fakeDoc, oneReportModel(nothing, { now: new Date(0) })));
    assert.ok(empty.includes("None."));
    assert.ok(!COMPARISON_WORDS.test(plainText(empty)));
  });

  await test("one group: the same warnings and notes as a comparison (status, version, unread parts)", () => {
    const s = structuredClone(SA);
    s.psg.status = "Outdated";
    s.apiVersion = undefined;
    s.warnings = ["Could not read the names of some fields, so their API names are shown instead.", "Not up to date (Outdated)."];
    const notes = oneGroup(s).notes;
    assert.ok(notes.some((n) => n.level === "warn" && /not finished updating this group \(status: Outdated\)/.test(n.text)));
    assert.ok(notes.some((n) => n.level === "warn" && /earlier copy of this tool/.test(n.text)));
    assert.ok(notes.some((n) => n.level === "warn" && /Could not read the names of some fields.*Try again\./.test(n.text)));
    assert.ok(!notes.some((n) => /^Not up to date/.test(n.text)));
    const blank = structuredClone(SA);
    delete blank.psg.status;
    assert.ok(oneGroup(blank).notes.some((n) => /does not say whether Salesforce had finished/.test(n.text)));
    assert.deepEqual(oneGroup(SA).notes.filter((n) => n.level === "warn"), [], "a clean group has no warning");
  });

  // ---------- the page ----------

  await test("page: one group or two follow the boxes, focus goes to the button, and emptying a box takes its pick away", () => {
    const js = src("compare-groups.js");
    const html = src("compare-groups.html");
    assert.ok(html.includes(">Show access</button>") && !/Show what it gives/.test(js) && /setDisabledReason\(\$\("#compare"\)/.test(js), "one label, with the reason when off");
    assert.ok(html.includes("Second group (optional, to compare)") && html.includes("Choose a permission set group"));
    // the main button sits in one actions row under both boxes; a visible Remove B sits under the second box
    assert.ok(html.indexOf('id="input-b"') < html.indexOf('id="compare"') && /<div class="actions">\s*<button id="compare"/.test(html));
    assert.ok(html.indexOf('id="input-b"') < html.indexOf('id="removeB"') && /removeB"\)\.addEventListener\("click"[^]*clearSide\("b"\)/.test(js));
    const pick = js.slice(js.indexOf("function pick("), js.indexOf("function renderChosen"));
    assert.ok(/\$\("#compare"\)\.focus\(\)/.test(pick) && !/combos\.b\.input\.focus/.test(pick), "after a pick, focus goes to the main button");
    const blur = js.slice(js.indexOf('input.addEventListener("blur"'), js.indexOf('input.addEventListener("keydown"'));
    assert.ok(/!input\.value\.trim\(\) && state\.sides\[side\]\.psgId\) \{ clearSide\(side\)/.test(blur), "an emptied box clears its pick, in demo and live");
    assert.ok(/DEMO_ONE/.test(js) && /params\.has\("one"\)/.test(js), "?demo=1&one=1");
    // the progress steps read right for one group
    assert.ok(/putting the answer together/.test(js) && /stepWords\(n - 1, one\)/.test(js));
    assert.ok(/Finding which permission set gives each thing/.test(js) && /Finding which permission set gives each thing/.test(src("compare-groups-read.js")));
    // the way on to comparing
    assert.ok(/Compare with another group/.test(html) && /compareMore/.test(js));
  });

  await test("page: one-group view has its own panels, its own heading, no side colours and no comparison words in the page's fixed text", () => {
    const html = src("compare-groups.html");
    const js = src("compare-groups.js");
    const css = src("compare-groups.css");
    for (const w of ["Powerful access this group gives", "What this group gives", "Show these objects"]) assert.ok((html + js).includes(w), w);
    const oneHtml = html.slice(html.indexOf('id="onePower"'), html.indexOf('id="detail"'));
    assert.ok(!COMPARISON_WORDS.test(oneHtml.replace(/<[^>]*>/g, " ").replace(/ id=\S+/g, "")), oneHtml);
    const oneJs = js.slice(js.indexOf("// ---------- one group on its own"), js.indexOf("// ---------- the list ----------"));
    assert.ok(!/class: "dot [ab]"|who a|who b|--a\b|--b\b|\bx-[ab]\b/.test(oneJs), "no side colours in the one-group code");
    const oneCss = css.slice(css.indexOf("/* ---- one group on its own"));
    assert.ok(!/var\(--[ab](-bg)?\)/.test(oneCss), "no side colours in the one-group styles");
    assert.ok(/setView\("one"\)/.test(js) && /setView\("compare"\)/.test(js));
    // org text only through text nodes
    assert.ok(!/innerHTML|outerHTML|insertAdjacentHTML/.test(js + src("compare-groups-one-logic.js") + src("compare-groups-sources.js") + src("compare-groups-report.js")));
    assert.ok(!/localStorage|sessionStorage|chrome\.storage/.test(js + src("compare-groups-read.js")));
  });

  await test("files: the new sources are plain functions with the licence line, no storage, no write verbs", () => {
    for (const f of ["compare-groups-one-logic.js", "compare-groups-sources.js"]) {
      const t = src(f);
      assert.ok(t.startsWith("// Copyright (c) 2026 Sean R Fulton. All rights reserved."), f);
      assert.ok(!/\bfetch\b|document\.|window\.|\bmethod\b/.test(t.replace(/\/\/.*$/gm, "")), `${f} is pure`);
    }
    const read = src("compare-groups-read.js").replace(/\/\/.*$/gm, "");
    assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT)\b/i.test(read.replace(/Permissions\w+/g, "")), "SELECT only");
    const entry = TOOLS.find((t) => t.id === "compare-groups");
    assert.ok(/group, set or profile/i.test(entry.description) && !/PSG|snapshot/i.test(entry.description), entry.description);
  });

  // ---------- API name of removed-by-muting items (fix 2) ----------

  await test("muted rows print the real API name; the internal Type|Name key is kept apart for matching and Comes from", () => {
    const m = R.sections.components.filter((r) => r.part === "muted");
    for (const r of m) assert.ok(!r.key.includes("|"), `API name printed as ${r.key}`);
    const c = m.find((r) => r.key === "Can_Approve_Refunds");
    assert.equal(c.sKey, "CustomPermission|Can_Approve_Refunds");
    for (const r of toRows(R, "components")) assert.ok(!String(r["API name"] ?? r.key ?? "").includes("|"));
    assert.ok(!toCsv(toRows(R, "components")).includes("CustomPermission|"), "csv");
    assert.ok(!toCsv(oneToRows(ONE, "components")).includes("CustomPermission|"), "one-group csv");
  });

  await test("two muted items of different types with the same name stay two rows, each with its own Comes from", () => {
    const a = JSON.parse(JSON.stringify(SA));
    const entry = (type, typeLabel) => ({ type, typeLabel, name: "Shared_Name", label: type });
    a.muting.effective.setupAccess = {
      "CustomPermission|Shared_Name": entry("CustomPermission", "Custom permission"),
      "ApexClass|Shared_Name": entry("ApexClass", "Apex class"),
    };
    const res = compareSnapshots(a, SB);
    const rows = res.sections.components.filter((r) => r.part === "muted" && r.key === "Shared_Name");
    assert.equal(rows.length, 2);
    assert.deepEqual(rows.map((r) => r.kind).sort(), ["Apex class", "Custom permission"]);
    assert.deepEqual(rows.map((r) => r.sKey).sort(), ["ApexClass|Shared_Name", "CustomPermission|Shared_Name"]);
    const one = oneGroup(a).sections.components.filter((r) => r.part === "muted" && r.key === "Shared_Name");
    assert.equal(one.length, 2);
  });

  // ---------- a read that was overtaken (fix 1) ----------

  await test("pickChanged: another group, a file, or an emptied side cancels a read; picking the same thing again does not", () => {
    const base = { psgId: "0PG1", fileName: null, groupName: "Sales" };
    assert.equal(pickChanged(base, { ...base }), false);
    assert.equal(pickChanged(base, { ...base, psgId: "0PG2", groupName: "Other" }), true);
    assert.equal(pickChanged(base, { psgId: "", fileName: null, groupName: "" }), true);
    assert.equal(pickChanged({ psgId: "", fileName: null, groupName: "" }, { psgId: "", fileName: "x.json", groupName: "" }), true);
    assert.equal(pickChanged(base, { ...base, groupName: "SALES" }), false);
  });

  await test("page: a read has a run number, answers and errors of an overtaken run are dropped, the button stays off while one is live", () => {
    const page = src("compare-groups.js");
    assert.ok(/const live = \(\) => run === state\.run/.test(page));
    assert.ok(/if \(state\.running\) return;/.test(page));
    assert.ok(/if \(!live\(\)\) return; \/\/ a late error/.test(page));
    assert.ok(/disabled = state\.running/.test(page));
    assert.ok(/if \(state\.running && pickChanged\(before, s\)\) cancelRun\(\)/.test(page));
    assert.ok(/state\.running && pickChanged\(before, state\.sides\[side\]\)/.test(page));
    assert.ok(!/s\.snapshot = await takeSnapshot/.test(page), "the read must not write straight onto the side");
  });

  // ---------- the full From list (fix 3) ----------

  await test("comesFrom: more than three sets gives a fold with the first three, the count and the whole list", () => {
    const s = JSON.parse(JSON.stringify(SA));
    s.components = ["P1", "P2", "P3", "P4", "P5", "P6", "P7"].map((n) => ({ name: n, label: n }));
    s.sources = { ...s.sources, sets: s.components.map((c) => c.name), userPermissions: { PermissionsExportReport: "0,1,2,3,4,5,6" } };
    const f = comesFrom(s, "userPermissions", "PermissionsExportReport");
    assert.equal(f.short, "P1, P2, P3 and 4 more");
    assert.deepEqual(f.fold, { head: "P1, P2, P3", more: 4, all: "P1, P2, P3, P4, P5, P6, P7", unknown: "" });
    s.sources.userPermissions.PermissionsExportReport = "0,1";
    assert.equal(comesFrom(s, "userPermissions", "PermissionsExportReport").fold, null);
  });

  // ---------- the fold everywhere (issue 174, round 2) ----------

  const manySets = (n) => {
    const s = JSON.parse(JSON.stringify(SA));
    s.components = Array.from({ length: n }, (_, i) => ({ name: `S${i + 1}`, label: `Set ${i + 1}` }));
    s.sources = { ...s.sources, sets: s.components.map((c) => c.name), userPermissions: {}, objectPermissions: {}, fieldPermissions: {}, setupAccess: {}, tabSettings: {} };
    return s;
  };

  await test("fold: exactly three sets is not folded, four is", () => {
    const s = manySets(5);
    s.sources.userPermissions.PermissionsExportReport = "0,1,2";
    assert.equal(comesFrom(s, "userPermissions", "PermissionsExportReport").fold, null);
    s.sources.userPermissions.PermissionsExportReport = "0,1,2,3";
    const f = comesFrom(s, "userPermissions", "PermissionsExportReport").fold;
    assert.equal(f.more, 1);
    assert.equal(f.head, "Set 1, Set 2, Set 3");
  });

  await test("fold: sets that give different rights fold too, each name keeps its rights", () => {
    const s = manySets(6);
    s.sources.objectPermissions.Account = { Read: "0,1,2,3,4,5", Edit: "0,2,4" };
    const c = comesFrom(s, "objectPermissions", "Account", ["Read", "Edit"]);
    assert.equal(c.text, "Set 1 (Read, Edit), Set 2 (Read), Set 3 (Read, Edit), Set 4 (Read), Set 5 (Read, Edit), Set 6 (Read)");
    assert.equal(c.short, "Set 1 (Read, Edit), Set 2 (Read), Set 3 (Read, Edit) and 3 more");
    assert.deepEqual(c.fold, { head: "Set 1 (Read, Edit), Set 2 (Read), Set 3 (Read, Edit)", more: 3, all: c.text, unknown: "" });
  });

  await test("fold: the part saying which set could not be told stays visible and is not in the folded text", () => {
    const s = manySets(5);
    s.sources.objectPermissions.Account = { Read: "0,1,2,3,4" }; // nobody gives Edit
    const c = comesFrom(s, "objectPermissions", "Account", ["Read", "Edit"]);
    assert.equal(c.fold.unknown, "Could not tell which permission set gives Edit");
    assert.ok(!c.fold.head.includes("Could not tell") &&!c.fold.all.includes("Could not tell"));
    assert.ok(c.short.endsWith("Could not tell which permission set gives Edit"));
    assert.ok(c.text.endsWith("Could not tell which permission set gives Edit"), "the CSV and the report keep the full text");
  });

  await test("fold: the one-group rows carry the fold, the full text stays in fromText (CSV, report), search does not read it", () => {
    const s = manySets(7);
    s.sources.userPermissions.PermissionsApiEnabled = "0,1,2,3,4,5,6";
    const one = oneGroup(s);
    const row = oneShownRows(one, "userPermissions").find((r) => r.key === "PermissionsApiEnabled");
    assert.equal(row.fromFold.more, 4);
    assert.equal(row.fromText, "Set 1, Set 2, Set 3, Set 4, Set 5, Set 6, Set 7");
    const found = oneShownRows(one, "userPermissions", { search: "set 7" }).map((r) => r.key);
    assert.ok(!found.includes("PermissionsApiEnabled"), "the Comes from text is not searched");
    const csv = toCsv(oneToRows(one));
    assert.ok(String(csv).includes("Set 1, Set 2, Set 3, Set 4, Set 5, Set 6, Set 7"));
  });

  await test("fold: a comparison row is not found by the name of a set that gives it", () => {
    const s = manySets(7);
    s.sources.userPermissions.PermissionsApiEnabled = "0,1,2,3,4,5,6";
    const r = compareSnapshots(s, SB);
    const rows = r.sections.userPermissions;
    assert.ok(!filterRows(rows, { section: "userPermissions", show: "all", search: "set 7" }).some((x) => x.key === "PermissionsApiEnabled"));
  });

  // ---------- search does not read Comes from (issue 174) ----------

  const noSources = (s) => { const f = structuredClone(s); delete f.sources; return f; };
  const WORDS = ["sales", "account", "admin", "read", "api", "report", "case", "view", "standard", "export", "a", "set"];
  const countsOf = (a, b, word) => {
    const cmp = compareSnapshots(a, b);
    const out = {};
    for (const k of Object.keys(cmp.sections)) out[`cmp:${k}`] = filterRows(cmp.sections[k], { section: k, show: "all", search: word }).length;
    for (const g of [["a", a], ["b", b]]) {
      const one = oneGroup(g[1]);
      for (const k of ONE_AREAS) out[`one-${g[0]}:${k}`] = oneShownRows(one, k, { search: word }).length;
    }
    return out;
  };

  await test("search: the matches per area are the same with and without Comes from, in both views", () => {
    assert.ok(SA.sources && SB.sources, "the samples carry sources");
    let seen = 0;
    for (const w of WORDS) {
      const withSrc = countsOf(SA, SB, w);
      const without = countsOf(noSources(SA), noSources(SB), w);
      assert.deepEqual(withSrc, without, `search "${w}"`);
      seen += Object.values(withSrc).reduce((x, y) => x + y, 0);
    }
    assert.ok(seen > 0, "the words do find rows");
  });

  await test("search: a word that only appears in a set name matches nothing outside What's inside", () => {
    const a = structuredClone(SA);
    const old = a.components[0].name;
    a.components[0].name = "Zzqx_Wonder";
    a.components[0].label = "Zzqx Wonder";
    if (a.sources) a.sources.sets = a.sources.sets.map((n) => (n === old ? "Zzqx_Wonder" : n));
    const cmp = compareSnapshots(a, SB);
    const one = oneGroup(a);
    let fromHits = 0;
    for (const k of Object.keys(cmp.sections)) {
      const n = filterRows(cmp.sections[k], { section: k, show: "all", search: "zzqx" }).length;
      if (k === "components") assert.ok(n >= 1, "the set is still found by its own name on What's inside");
      else assert.equal(n, 0, `comparison ${k}`);
      fromHits += cmp.sections[k].filter((r) => String(r.aFrom?.text || "").includes("Zzqx")).length;
    }
    for (const k of ONE_AREAS) {
      const n = oneShownRows(one, k, { search: "zzqx" }).length;
      if (k === "components") assert.ok(n >= 1, "one group: found by its own name on What's inside");
      else assert.equal(n, 0, `one group ${k}`);
      fromHits += one.sections[k].filter((r) => String(r.fromText || "").includes("Zzqx")).length;
    }
    assert.ok(fromHits > 0, "the set name does appear in Comes from text, so the test means something");
  });

  await test("search: a custom permission is still found by its description", () => {
    const rows = R.sections.customPermissions || [];
    const withDesc = rows.find((r) => r.description);
    assert.ok(withDesc, "the samples have a custom permission with a description");
    const word = String(withDesc.description).split(/\W+/).find((w) => w.length > 5);
    assert.ok(filterRows(rows, { section: "customPermissions", show: "all", search: word }).includes(withDesc));
  });

  await test("fold page: one shared fold box for both views, starts closed, never a null child, one-group table stacks on a phone", () => {
    const page = src("compare-groups.js");
    assert.ok(/function foldBox\(f, cls, prefix = ""\)/.test(page));
    assert.ok(/return foldBox\(from\.fold, cls, "From "\)/.test(page) || /foldBox\(from\.fold, cls, "From "\)/.test(page));
    assert.ok(/r\.fromFold && r\.fromText \? foldBox\(/.test(page), "the one-group cell folds too");
    assert.ok(/draw\(false, false\)/.test(page) && !/searchHitsFolded/.test(page), "the search does not open a fold");
    assert.ok(/aria-expanded/.test(page) && /Show fewer permission sets/.test(page) && /more permission sets: show the full list/.test(page));
    assert.ok(!/innerHTML/.test(page));
    const css = src("compare-groups.css");
    const narrow = css.slice(css.lastIndexOf("@media (max-width: 640px)"));
    assert.ok(/table\.one-from tr, table\.one-from th, table\.one-from td \{ display: block/.test(narrow));
    assert.ok(/td\.from-cell \.from-label \{ display: inline/.test(narrow));
    assert.ok(/td\.from-cell \.from-label \{ display: none; \}/.test(css), "the label is hidden above 640px");
    assert.ok(/setAttribute\("role", "table"\)/.test(page) && /\["th", "columnheader"\]/.test(page), "roles keep the table meaning while it is drawn as blocks");
  });
  await test("#259: demo samples have distinct ids, and a list row picks its own item", () => {
    const page = src("compare-groups.js");
    const m = page.match(/const DEMO_FILES = (\{[^\n]*\});/);
    assert.ok(m, "DEMO_FILES found");
    const files = Function(`return ${m[1]}`)();
    let pairs = 0;
    for (const [kind, [fa, fb]] of Object.entries(files)) {
      const a = JSON.parse(readFileSync(path.join(here, "..", "samples", fa), "utf8"));
      const b = JSON.parse(readFileSync(path.join(here, "..", "samples", fb), "utf8"));
      const [ka, kb] = kind === "group" ? [a.psg, b.psg] : [a.psg || a.item || a, b.psg || b.item || b];
      assert.notEqual(ka.id, kb.id, `${kind}: ids differ`);
      if (ka.aggregatePermissionSetId) assert.notEqual(ka.aggregatePermissionSetId, kb.aggregatePermissionSetId, `${kind}: aggregate ids differ`);
      pairs++;
    }
    assert.equal(pairs, Object.keys(files).length);
    const pick = page.slice(page.indexOf("function pick(side, p"), page.indexOf("function clearSide"));
    assert.ok(/s\.psgId = p\.id/.test(pick) && /s\.snapshot = p\.demo/.test(pick) && /s\.status = p\.status/.test(pick), "pick stores the clicked item");
    assert.ok(!/state\.psgs\.find/.test(pick), "no lookup by id after the click");
  });
}

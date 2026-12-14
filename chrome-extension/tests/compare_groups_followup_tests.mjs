// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the follow-ups to issue 174 (issue 176): a visible line when a group has no "Comes from",
// permission sets with the same label kept apart by API name, and the "Comes from" filter of the one-group view.
// Called from run_tests.mjs with its shared `test` function. Everything here is made up.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { comesFrom, setChoices, sourcesGapLine } from "../tools/compare-groups/compare-groups-sources.js";
import {
  oneGroup, oneShownRows, oneNarrowOptions, oneFromOptions, oneFromSets, oneTabCount, oneToRows, oneReportModel, ONE_AREAS, TABS_GIVEN,
} from "../tools/compare-groups/compare-groups-one-logic.js";
import { narrowOptions, compareSnapshots, toRows, reportModel, givesNothing, SUB_MUTED } from "../tools/compare-groups/compare-groups-logic.js";
import { buildOneReport, buildReport, serializeNode } from "../tools/compare-groups/compare-groups-report.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(path.join(here, f), "utf-8");
const SA = JSON.parse(read("../samples/sample_a.json"));
const src = (f) => read(`../tools/compare-groups/${f}`);
const narrowOptionsOf = (res) => narrowOptions(res.sections.components, "components", {}).map((o) => o.label);

/**
 * Sample A with a fourth permission set, Sales_Extra, that has the same label as Sales_Core ("Sales Core").
 * Sales_Core is position 1 and Sales_Extra position 3.
 */
function twin() {
  const s = structuredClone(SA);
  const core = s.components.find((c) => c.name === "Sales_Core");
  s.components.push({ ...structuredClone(core), name: "Sales_Extra", id: "0PS00000000EXTRA" });
  s.sources.sets.push("Sales_Extra");
  const add = (part, key, i) => { s.sources[part][key] = `${s.sources[part][key] ? `${s.sources[part][key]},` : ""}${i}`; };
  add("userPermissions", "PermissionsApiEnabled", 3); // same (no) rights as Sales_Core
  s.sources.userPermissions.PermissionsEditTask = "3"; // only the second one
  s.sources.objectPermissions.Account.Read = "0,1,3"; // Sales_Extra: Read and Edit; Sales_Core: Read and Create
  s.sources.objectPermissions.Account.Edit = "0,3";
  add("fieldPermissions", "Account.Industry", 3);
  s.sources.fieldPermissions["Account.Industry"] = { Edit: "0,1,3", Read: "1" };
  add("setupAccess", "CustomPermission|Can_Submit_Quote", 3);
  s.sources.tabSettings["standard-Account"].DefaultOn = "1,3";
  return s;
}

const fakeDoc = (() => {
  class FNode {
    constructor(tag) { this.localName = tag; this.nodeType = 1; this.attributes = []; this.childNodes = []; }
    setAttribute(k, v) { const a = this.attributes.find((x) => x.name === k); if (a) a.value = String(v); else this.attributes.push({ name: k, value: String(v) }); }
    appendChild(c) { this.childNodes.push(c); return c; }
  }
  return { createElement: (t) => new FNode(t), createTextNode: (d) => ({ nodeType: 3, data: String(d) }) };
})();
const COMPARISON_WORDS = /\b(?:[Dd]ifferen(?:ce|ces|t)|[Ee]xtra|[Oo]nly|vs|A|B)\b/;
const noSources = (s) => { const f = structuredClone(s); delete f.sources; return f; };
const failedSources = (s) => { const f = structuredClone(s); f.sources = { failed: true, error: "boom" }; return f; };

export async function run(test) {
  console.log("compare groups: follow-ups (issue 176)");

  // ---------- a visible line when a group has no Comes from ----------

  await test("sourcesGapLine: names the group and says why; both groups in one line; nothing when all have it", () => {
    assert.equal(sourcesGapLine([[SA, "Rep"], [SA, "Manager"]]), null);
    assert.equal(sourcesGapLine([[noSources(SA), "Rep"], [SA, "Manager"]]), "Which permission set gives each item is not recorded in the saved file of Rep.");
    assert.equal(sourcesGapLine([[SA, "Rep"], [failedSources(SA), "Manager"]]), "Which permission set gives each item could not be read for Manager.");
    assert.equal(sourcesGapLine([[noSources(SA), "Rep"], [noSources(SA), "Manager"]]), "Which permission set gives each item is not recorded in the saved files of Rep and Manager.");
    assert.equal(sourcesGapLine([[failedSources(SA), "Rep"], [failedSources(SA), "Manager"]]), "Which permission set gives each item could not be read for Rep and Manager.");
    assert.equal(sourcesGapLine([[noSources(SA), "Rep"], [failedSources(SA), "Manager"]]),
      "Which permission set gives each item is not recorded in the saved file of Rep, and could not be read for Manager.");
  });

  await test("the comparison page shows that line next to the lists (not Summary, not What's inside), through textContent; the Notes entry stays", () => {
    const page = read("../tools/compare-groups/compare-groups.js");
    assert.ok(/sourcesGapLine\(\[\[state\.result\.a, nameOf\("a"\)\], \[state\.result\.b, nameOf\("b"\)\]\]\)/.test(page));
    assert.ok(/state\.tab === "overview" \|\| state\.tab === "components" \? null/.test(page));
    assert.ok(/\$\("#fromNote"\)\.textContent = /.test(page));
    assert.ok(!/innerHTML/.test(page));
    assert.ok(/id="fromNote"/.test(read("../tools/compare-groups/compare-groups.html")));
  });

  // ---------- same label, different permission sets ----------

  await test("same label: two permission sets stay apart by API name, only the repeated label is written with it", () => {
    const s = twin();
    assert.deepEqual(setChoices(s).map((x) => [x.api, x.name]), [
      ["Report_Runner", "Report Runner"], ["Sales_Core", "Sales Core (Sales_Core)"], ["Sales_Extra", "Sales Core (Sales_Extra)"], ["Widget_User", "Widget User"],
    ]);
    const api = comesFrom(s, "userPermissions", "PermissionsApiEnabled");
    assert.equal(api.text, "Sales Core (Sales_Core), Sales Core (Sales_Extra)");
    assert.deepEqual(api.sets.map((x) => x.api), ["Sales_Core", "Sales_Extra"]);
    assert.equal(comesFrom(s, "userPermissions", "PermissionsEditTask").text, "Sales Core (Sales_Extra)");
    assert.equal(comesFrom(s, "userPermissions", "PermissionsLightningExperienceUser").text, "Sales Core (Sales_Core), Widget User");
    // a group without a repeated label reads as before
    assert.equal(comesFrom(SA, "userPermissions", "PermissionsLightningExperienceUser").text, "Sales Core, Widget User");
  });

  await test("same label: different rights are listed per set; same rights stay short", () => {
    const s = twin();
    const acct = comesFrom(s, "objectPermissions", "Account", ["Read", "Create", "Edit"]);
    assert.equal(acct.text, "Report Runner (Read, Edit), Sales Core (Sales_Core) (Read, Create), Sales Core (Sales_Extra) (Read, Edit)");
    assert.deepEqual(acct.sets.find((x) => x.api === "Sales_Extra").rights, ["Read", "Edit"]);
    const cp = comesFrom(s, "customPermissions", "CustomPermission|Can_Submit_Quote");
    assert.equal(cp.text, "Sales Core (Sales_Core), Sales Core (Sales_Extra), Widget User");
  });

  await test("same label: the fold counts both sets (four sets, three shown, 1 more)", () => {
    const s = twin();
    s.sources.userPermissions.PermissionsApiEnabled = "0,1,2,3";
    const c = comesFrom(s, "userPermissions", "PermissionsApiEnabled");
    assert.equal(c.names.length, 4);
    assert.equal(c.fold.more, 1);
    assert.equal(c.fold.head, "Report Runner, Sales Core (Sales_Core), Sales Core (Sales_Extra)");
    assert.equal(c.fold.all, "Report Runner, Sales Core (Sales_Core), Sales Core (Sales_Extra), Widget User");
    // five sets with one label: still five names
    const t = structuredClone(SA);
    t.sources.sets = ["T1", "T2", "T3", "T4", "T5"];
    t.components = t.sources.sets.map((n) => ({ name: n, label: "Team" }));
    t.sources.userPermissions = { PermissionsApiEnabled: "0,1,2,3,4" };
    const f = comesFrom(t, "userPermissions", "PermissionsApiEnabled");
    assert.equal(f.fold.more, 2);
    assert.equal(f.names.length, 5);
  });

  await test("same label: the one-group CSV and report name both sets", () => {
    const one = oneGroup(twin());
    const row = oneToRows(one, "userPermissions", { search: "Api Enabled" }).find((r) => r[3] === "PermissionsApiEnabled");
    assert.equal(row[5], "Sales Core (Sales_Core), Sales Core (Sales_Extra)");
    const all = oneToRows(one).flat().join("\n");
    assert.ok(all.includes("Sales Core (Sales_Extra)"));
    const model = oneReportModel(one);
    const froms = model.areas.flatMap((a) => a.parts.flatMap((p) => (p.groups || [{ rows: p.rows }]).flatMap((g) => g.rows.map((r) => r.from))));
    assert.ok(froms.some((x) => x.includes("Sales Core (Sales_Core)") && x.includes("Sales Core (Sales_Extra)")));
    const html = serializeNode(buildOneReport(fakeDoc, model));
    assert.ok(html.includes("Sales Core (Sales_Extra)"));
  });

  // ---------- the Comes from filter ----------

  const AREAS = ONE_AREAS;

  await test("filter: for every permission set and every list, the count in the select equals the rows shown equals the rows of the CSV", () => {
    for (const s of [twin(), SA]) {
      const one = oneGroup(s);
      const sets = oneFromSets(one);
      assert.ok(sets.length >= 3);
      for (const k of AREAS) {
        const opts = oneFromOptions(one, k, k === "tabs" ? { narrow: TABS_GIVEN } : {});
        assert.deepEqual(opts.map((o) => o.value), sets.map((x) => x.api), "one entry per permission set");
        for (const o of opts) {
          const f = { from: o.value, ...(k === "tabs" ? { narrow: TABS_GIVEN } : {}) };
          const rows = oneShownRows(one, k, f);
          assert.equal(o.count, rows.length, `${k} ${o.value}`);
          assert.equal(oneToRows(one, k, f).length - 1, rows.length, `csv ${k} ${o.value}`);
          for (const r of rows) assert.ok(r.part === "sets" ? r.key === o.value : r.fromSets.includes(o.value), `${k} ${r.key} is given by ${o.value}`);
          // and no row of that set is missing
          const want = one.sections[k].filter((r) => (r.part === "sets" ? r.key === o.value : r.fromSets.includes(o.value)) && (k !== "tabs" || r.given));
          assert.equal(rows.length, want.length, `${k} ${o.value} complete`);
        }
      }
    }
  });

  await test("filter: counts follow the search and 'Powerful only'; tab counts follow the choice", () => {
    const one = oneGroup(twin());
    const f = { search: "account" };
    for (const k of ["objectPermissions", "fieldPermissions"]) {
      for (const o of oneFromOptions(one, k, f)) assert.equal(o.count, oneShownRows(one, k, { ...f, from: o.value }).length);
    }
    const p = { powerful: true };
    for (const o of oneFromOptions(one, "userPermissions", p)) assert.equal(o.count, oneShownRows(one, "userPermissions", { ...p, from: o.value }).length);
    for (const k of AREAS) {
      for (const x of oneFromSets(one)) assert.equal(oneTabCount(one, k, "", x.api), oneShownRows(one, k, { from: x.api, narrow: k === "tabs" ? TABS_GIVEN : "" }).length);
    }
    // narrow select counts follow the choice too
    const narrow = oneNarrowOptions(one, "objectPermissions", { from: "Sales_Extra" });
    const rows = oneShownRows(one, "objectPermissions", { from: "Sales_Extra" });
    assert.ok(narrow.length && narrow.every((o) => o.count <= rows.length));
    // without a choice nothing changes
    assert.equal(oneShownRows(one, "objectPermissions", {}).length, one.sections.objectPermissions.length);
  });

  await test("filter: sets with the same label are two entries; objects and fields say which rights the set gives", () => {
    const one = oneGroup(twin());
    const names = oneFromOptions(one, "userPermissions").map((o) => o.label);
    assert.ok(names.includes("Sales Core (Sales_Core)") && names.includes("Sales Core (Sales_Extra)"));
    const core = oneShownRows(one, "objectPermissions", { from: "Sales_Core" }).find((r) => r.key === "Account");
    const extra = oneShownRows(one, "objectPermissions", { from: "Sales_Extra" }).find((r) => r.key === "Account");
    assert.deepEqual(core.fromRights.Sales_Core, ["Read", "Create"]);
    assert.deepEqual(extra.fromRights.Sales_Extra, ["Read", "Edit"]);
    assert.ok(!oneShownRows(one, "userPermissions", { from: "Sales_Extra" }).some((r) => r.key === "PermissionsLightningExperienceUser"));
    const csv = oneToRows(one, "objectPermissions", { from: "Sales_Extra" });
    assert.ok(csv[0].includes("Given by Sales Core (Sales_Extra)"));
    const col = csv[0].indexOf("Given by Sales Core (Sales_Extra)");
    assert.equal(csv.find((r) => r[3] === "Account")[col], "Read, Edit");
    // the plain list has no such column
    assert.ok(!oneToRows(one, "objectPermissions", {})[0].some((h) => /^Given by/.test(h)));
  });

  await test("filter: rows whose source could not be told never match a set; muted rows follow the sets that give them", () => {
    const one = oneGroup(SA);
    const unknown = one.sections.fieldPermissions.find((r) => r.key === "Campaign.BudgetedCost");
    assert.ok(unknown && unknown.fromSets.length === 0);
    for (const x of oneFromSets(one)) assert.ok(!oneShownRows(one, "fieldPermissions", { from: x.api }).includes(unknown));
    const muted = one.sections.components.filter((r) => r.part === "muted");
    assert.ok(muted.length);
    for (const x of oneFromSets(one)) {
      const rows = oneShownRows(one, "components", { from: x.api });
      assert.deepEqual(rows.filter((r) => r.part === "muted").map((r) => r.key).sort(), muted.filter((r) => r.fromSets.includes(x.api)).map((r) => r.key).sort());
      assert.deepEqual(rows.filter((r) => r.part === "sets").map((r) => r.key), [x.api]);
    }
  });

  await test("filter: not offered when the group has no Comes from (older file, or the read failed)", () => {
    for (const s of [noSources(SA), failedSources(SA)]) {
      const one = oneGroup(s);
      assert.deepEqual(oneFromSets(one), []);
      assert.deepEqual(oneFromOptions(one, "userPermissions"), []);
      // a leftover choice is ignored, never an empty list
      assert.equal(oneShownRows(one, "userPermissions", { from: "Sales_Core" }).length, one.sections.userPermissions.length);
      assert.ok(!oneToRows(one, "userPermissions", { from: "Sales_Core" })[0].some((h) => /^Given by/.test(h)));
    }
  });

  await test("filter: the page keeps the choice across tabs, clears it with Clear filters, says it in 'Showing' and the empty list, and is not in a comparison", () => {
    const page = read("../tools/compare-groups/compare-groups.js");
    const html = read("../tools/compare-groups/compare-groups.html");
    assert.ok(/id="fromSel"/.test(html) && /id="fromWrap"[^>]*hidden/.test(html) && />Comes from <select/.test(html));
    assert.ok(/"Any permission set"/.test(page));
    // openTab keeps it (it does not touch state.from); resetFilters (Clear filters) and a new group clear it
    const openTab = page.slice(page.indexOf("function openTab"), page.indexOf("function renderTabs"));
    assert.ok(!/state\.from/.test(openTab));
    const reset = page.slice(page.indexOf("function resetFilters"), page.indexOf("function renderResult"));
    assert.ok(/state\.from = ""/.test(reset));
    assert.ok(/function clearFilters\(\) \{\s*resetFilters\(\)/.test(page));
    assert.ok(/state\.from = ""; \/\/ another group/.test(page));
    assert.ok(/Comes from: \$\{oneFromName\(state\.one, state\.from\)\}/.test(page));
    assert.ok(/state\.search\.trim\(\) \|\| state\.powerful \|\| state\.from/.test(page), "Clear filters shows while a set is picked");
    assert.ok(/from: isOne\(\) \? state\.from : ""/.test(page), "a comparison never passes it");
    assert.ok(/oneTabCount\(state\.one, k, state\.search, state\.from\)/.test(page));
    assert.ok(!/innerHTML/.test(page));
    assert.ok(!COMPARISON_WORDS.test("Any permission set Comes from"));
  });

  // ---- issue 226: the "No permissions were found" warning, muted kinds, and the muting hint ----
  const ENTRY = (type, typeLabel, name) => ({ type, typeLabel, name, label: name });
  const base = { components: [{ name: "X" }] };
  await test("givesNothing: the warning only when a group with permission sets gives nothing of any kind", () => {
    assert.equal(givesNothing({ ...base }), true);
    assert.equal(givesNothing({ ...base, userPermissions: {}, objPerms: {}, fldPerms: {}, tabs: {}, setup: {}, setupRecs: [] }), true);
    assert.equal(givesNothing({ components: [] }), false, "no permission sets");
    assert.equal(givesNothing({}), false);
    assert.equal(givesNothing({ ...base, userPermissions: { PermissionsApiEnabled: true } }), false);
    assert.equal(givesNothing({ ...base, objPerms: { Account: { Read: true } } }), false);
    assert.equal(givesNothing({ ...base, fldPerms: { "Account.Industry": {} } }), false, "only fields");
    assert.equal(givesNothing({ ...base, tabs: { "standard-Account": "DefaultOn" } }), false, "only tabs");
    assert.equal(givesNothing({ ...base, setup: { "ApexClass|Foo": ENTRY("ApexClass", "Apex class", "Foo") } }), false, "only setup access");
    assert.equal(givesNothing({ ...base, setup: { "CustomPermission|Cp": ENTRY("CustomPermission", "Custom permission", "Cp") } }), false, "only a custom permission");
    assert.equal(givesNothing({ ...base, setup: {}, setupRecs: [{ SetupEntityId: "01p000000000001AAA" }] }), false, "only unnamed setup records");
    const read = src("compare-groups-read.js");
    assert.ok(/givesNothing\(\{ userPermissions, objPerms, fldPerms, tabs, setup, setupRecs, components \}\)/.test(read));
    assert.ok(read.includes("No permissions were found for this group although it has permission sets. Check the group's status in Setup."));
  });

  const mutedSnap = (typeLabel) => {
    const s = structuredClone(SA);
    s.muting.effective.setupAccess = {
      "ApexClass|Cls_B": { ...ENTRY("ApexClass", "Apex class", "Cls_B"), ...(typeLabel ? {} : { typeLabel: undefined }) },
      "ApexPage|Pg_C": ENTRY("ApexPage", "Visualforce page", "Pg_C"),
      "CustomApplication|App_A": ENTRY("CustomApplication", "App", "App_A"),
      "CustomPermission|CP_2": ENTRY("CustomPermission", "Custom permission", "CP_2"),
    };
    if (!typeLabel) for (const e of Object.values(s.muting.effective.setupAccess)) delete e.typeLabel;
    return s;
  };
  await test("muted Apex classes, pages and apps say what they are: page rows, CSV, report, one group", () => {
    const a = mutedSnap(true);
    const res = compareSnapshots(a, structuredClone(SA));
    const muted = res.sections.components.filter((r) => r.part === "muted");
    const kindOf = (k) => muted.find((r) => r.key === k).kind;
    assert.equal(kindOf("Cls_B"), "Apex class");
    assert.equal(kindOf("Pg_C"), "Visualforce page");
    assert.equal(kindOf("App_A"), "App");
    assert.equal(kindOf("CP_2"), "Custom permission");
    const csv = toRows(res, "components").filter((r) => r[1] === "Removed by muting");
    assert.deepEqual(csv.filter((r) => ["Cls_B", "Pg_C", "App_A"].includes(r[3])).map((r) => r[9]).sort(), ["Apex class", "App", "Visualforce page"]);
    const model = JSON.stringify(reportModel(res, { now: new Date(0) }));
    for (const w of ["Apex class", "Visualforce page"]) assert.ok(model.includes(`"type":"${w}"`), w);
    const one = oneGroup(a).sections.components.filter((r) => r.part === "muted");
    assert.equal(one.find((r) => r.key === "Cls_B").kind, "Apex class");
    const oneHtml = serializeNode(buildOneReport(fakeDoc, oneReportModel(oneGroup(a), { now: new Date(0) })));
    assert.ok(oneHtml.includes("Visualforce page") && oneHtml.includes("Apex class"), "the one-group report");
    // Specific kinds sort together after Tab-like kinds, by their own word, then by name; the order never changes between runs.
    const order = muted.map((r) => r.kind);
    const rank = (k) => ["System permission", "Custom permission", "Object", "Field", "Tab"].includes(k) ? 0 : 1;
    assert.deepEqual(order, [...order].sort((x, y) => rank(x) - rank(y)), "specific kinds come after the other kinds");
    const tail = order.slice(order.findIndex((k) => rank(k) === 1));
    assert.deepEqual(tail, [...tail].sort((x, y) => x.localeCompare(y)), "specific kinds sorted by word");
    assert.deepEqual(compareSnapshots(a, structuredClone(SA)).sections.components.map((r) => r.key), res.sections.components.map((r) => r.key));
    // The narrow list offers one choice per word; filtering by one of them keeps only its rows.
    const opts = narrowOptionsOf(res);
    assert.ok(opts.includes("Apex class") && opts.includes("Visualforce page"));
  });
  await test("muted setup items from an older saved file (no typeLabel) are still 'App or other access'", () => {
    const res = compareSnapshots(mutedSnap(false), structuredClone(SA));
    const muted = res.sections.components.filter((r) => r.part === "muted");
    assert.equal(muted.find((r) => r.key === "Cls_B").kind, "App or other access");
    assert.equal(muted.find((r) => r.key === "App_A").kind, "App or other access");
    assert.equal(muted.find((r) => r.key === "CP_2").kind, "Custom permission");
  });

  await test("a muted setup item or custom permission says 'Removed by muting' where the group lacks it; never-given items do not", () => {
    const a = mutedSnap(true);
    const b = structuredClone(SA);
    b.setupAccess["ApexClass|Cls_B"] = ENTRY("ApexClass", "Apex class", "Cls_B");
    b.setupAccess["ApexClass|Never_Given"] = ENTRY("ApexClass", "Apex class", "Never_Given");
    b.setupAccess["CustomPermission|CP_2"] = ENTRY("CustomPermission", "Custom permission", "CP_2");
    const res = compareSnapshots(a, b);
    const row = (sec, k) => res.sections[sec].find((r) => r.key === k);
    assert.equal(row("setupAccess", "Cls_B").aSub, SUB_MUTED);
    assert.equal(row("setupAccess", "Cls_B").bSub, undefined);
    assert.equal(row("customPermissions", "CP_2").aSub, SUB_MUTED);
    assert.equal(row("setupAccess", "Never_Given").aSub, undefined, "simply not given");
    const csv = toRows(res, "setupAccess").find((r) => r[3] === "Cls_B");
    assert.equal(csv[5], "No · Removed by muting");
    assert.equal(toRows(res, "setupAccess").find((r) => r[3] === "Never_Given")[5], "No");
    const cp = toRows(res, "customPermissions").find((r) => r[3] === "CP_2");
    assert.equal(cp[5], "No · Removed by muting");
    const m = JSON.stringify(reportModel(res, { now: new Date(0) }));
    assert.ok(m.includes("No (Removed by muting)"));
    const page = src("compare-groups.js");
    assert.ok(/access\(r\.a, "", NO, markOf\(r, "a"\), r\.aFrom, r\.aSub\)/.test(page));
    assert.ok(!/innerHTML/.test(page));
  });

  // ---- issue 233: kind and Comes from for muted rows; the Type filter's two parts ----
  const SB = JSON.parse(read("../samples/sample_b.json"));
  const sameName = () => {
    const s = structuredClone(SA);
    s.muting.effective.setupAccess = {
      "ApexClass|QuoteController": ENTRY("ApexClass", "Apex class", "QuoteController"),
      "CustomPermission|QuoteController": ENTRY("CustomPermission", "Custom permission", "QuoteController"),
    };
    s.sources.setupAccess["CustomPermission|QuoteController"] = "2"; // Widget_User
    return s;
  };
  await test("one-group CSV: a 'Kind of item' column at the end, only when a muted row is shown", () => {
    const one = oneGroup(sameName());
    const rows = oneToRows(one);
    assert.equal(rows[0].at(-1), "Kind of item");
    const q = rows.filter((r) => r[3] === "QuoteController" && r[1] === "Removed by muting");
    assert.equal(q.length, 2);
    assert.deepEqual(q.map((r) => r.at(-1)).sort(), ["Apex class", "Custom permission"]);
    assert.ok(rows.slice(1).filter((r) => r[1] !== "Removed by muting").every((r) => r.at(-1) === ""), "empty for other rows");
    assert.deepEqual(rows[0].slice(0, 5), ["Area", "Type or object", "Item", "API name", "What it allows"]);
    const plain = oneToRows(oneGroup(structuredClone(SB)));
    assert.ok(!plain[0].includes("Kind of item"));
    const onlyUsers = oneToRows(one, "userPermissions");
    assert.ok(!onlyUsers[0].includes("Kind of item"), "a list with no muted rows");
  });
  await test("comparison: muted rows say which permission set gives them (CSV, page, report)", () => {
    const res = compareSnapshots(sameName(), structuredClone(SB));
    const rows = res.sections.components.filter((r) => r.part === "muted" && r.key === "QuoteController");
    assert.equal(rows.length, 2);
    const cp = rows.find((r) => r.kind === "Custom permission");
    assert.ok(cp.aFrom && cp.aFrom.text.includes("Widget"), cp.aFrom?.text);
    assert.equal(cp.bFrom, undefined, "B does not have it");
    const csv = toRows(res, "components");
    const head = csv[0];
    const ia = head.indexOf(`Comes from ${res.a.psg.name || "A"}`);
    const fromCols = head.map((h, i) => (/^Comes from/.test(h) ? i : -1)).filter((i) => i >= 0);
    assert.equal(fromCols.length, 2);
    const line = csv.find((r) => r[1] === "Removed by muting" && r[3] === "QuoteController" && r[9] === "Custom permission");
    assert.ok(line[fromCols[0]].includes("Widget"), line[fromCols[0]]);
    assert.equal(line[fromCols[1]], "");
    const model = reportModel(res, { now: new Date(0) });
    const part = model.areas.find((a) => a.key === "components").parts.find((p) => p.title === "Removed by muting");
    const r = part.groups[0].rows.find((x) => x.api === "QuoteController" && x.type === "Custom permission");
    assert.ok(r.cells[0].from.startsWith("From ") && r.cells[0].from.includes("Widget"), r.cells[0].from);
    assert.equal(r.cells[1].from, undefined);
    // the other report areas carry no from
    const other = model.areas.filter((a) => a.key !== "components").flatMap((a) => a.parts.length ? a.parts : [a]).flatMap((p) => (p.groups || []).flatMap((g) => g.rows)).flatMap((x) => x.cells);
    assert.ok(other.every((c) => c.from === undefined));
    const html = serializeNode(buildReport(fakeDoc, model));
    assert.ok(html.includes("From ") && html.includes("r-from"));
    const page = src("compare-groups.js");
    assert.ok(/access\(r\.a, may\("a"\), NO, markOf\(r, "a"\), r\.aFrom\)/.test(page));
  });
  await test("What's inside Type filter: all sets, set types, all removed, muted kinds, each tagged with its part", () => {
    const res = compareSnapshots(mutedSnap(true), structuredClone(SA));
    const opts = narrowOptions(res.sections.components, "components", {});
    const lab = opts.map((o) => o.label);
    assert.equal(lab[0], "All permission sets");
    const iAll = lab.indexOf("All removed by muting");
    assert.ok(iAll > 1);
    const sets = opts.slice(1, iAll), muted = opts.slice(iAll + 1);
    assert.ok(sets.length && muted.length);
    assert.ok(sets.every((o) => o.part === "sets") && muted.every((o) => o.part === "muted"));
    assert.equal(opts[0].part, "sets");
    assert.equal(opts[iAll].part, "muted");
    for (const l of [sets, muted]) assert.deepEqual(l.map((o) => o.label), [...l.map((o) => o.label)].sort((x, y) => x.localeCompare(y)));
    assert.ok(muted.some((o) => o.label === "Apex class"));
    // other sections: no part tag
    assert.ok(narrowOptions(res.sections.setupAccess, "setupAccess", {}).every((o) => o.part === undefined));
    const page = src("compare-groups.js");
    assert.ok(page.includes("optgroup") && !/innerHTML/.test(page));
  });
}

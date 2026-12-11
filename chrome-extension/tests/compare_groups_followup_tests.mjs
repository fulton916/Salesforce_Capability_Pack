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
import { buildOneReport, serializeNode } from "../tools/compare-groups/compare-groups-report.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(path.join(here, f), "utf-8");
const SA = JSON.parse(read("../samples/sample_a.json"));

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
}

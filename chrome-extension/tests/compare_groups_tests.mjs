// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Compare permission set groups": who has extra, the panel, the filters, the Summary labels.
// Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  compareSnapshots, extraOf, givesCounts, areaSummary, AREA_ORDER, COUNTED_AREAS, powerfulAccess, VIEW_ONLY, HIGH_RISK, HIGH_RISK_DOES,
  filterRows, showCounts, narrowOptions, shownRows, tabCount, toRows, summaryInfo, summaryLabel, tabDiffText,
  cellInfo, mutedIntro, diffLines, reportModel, groupStatus, SHOW_MODES, NARROW_SETS, NARROW_MUTED,
} from "../tools/compare-groups/compare-groups-logic.js";
import { buildReport, reportFileText, serializeNode, REPORT_CSS, REPORT_CSP } from "../tools/compare-groups/compare-groups-report.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sample = (n) => JSON.parse(readFileSync(path.join(here, "../samples", n), "utf-8"));
const src = (f) => readFileSync(path.join(here, "../tools/compare-groups", f), "utf-8");

const SA = sample("sample_a.json"); // Sales Rep
const SB = sample("sample_b.json"); // Sales Manager
const R = compareSnapshots(SA, SB);

/** A made-up larger pair: 5,000 fields, 300 objects, 400 tabs and apps, some powerful access on each side. */
function bigPair() {
  const a = structuredClone(SA);
  const b = structuredClone(SB);
  const objs = Array.from({ length: 300 }, (_, i) => `Obj${i}__c`);
  for (const [i, o] of objs.entries()) {
    a.objectPermissions[o] = { Read: true, Create: i % 3 === 0, ViewAllRecords: i % 50 === 0 };
    b.objectPermissions[o] = { Read: true, Edit: i % 4 === 0, ModifyAllRecords: i % 70 === 0, ViewAllRecords: i % 70 === 0 };
    if (i % 11 === 0) delete b.objectPermissions[o];
    a.objectLabels = { ...a.objectLabels, [o]: `Object ${i}` };
  }
  for (let i = 0; i < 5000; i++) {
    const k = `${objs[i % 300]}.Field${i}__c`;
    const ra = i % 5, rb = i % 7;
    if (ra < 3) a.fieldPermissions[k] = { Read: true, Edit: ra === 1 };
    if (rb < 3) b.fieldPermissions[k] = { Read: true, Edit: rb === 1 };
  }
  for (let i = 0; i < 400; i++) {
    if (i % 2) a.tabSettings[`Tab${i}__c`] = ["DefaultOn", "DefaultOff", "Hidden"][i % 3];
    if (i % 3) b.tabSettings[`Tab${i}__c`] = ["DefaultOn", "DefaultOff", "Hidden"][(i + 1) % 3];
    if (i % 4 === 0) a.setupAccess[`App${i}`] = { name: `App${i}`, type: "CustomPermission", typeLabel: "Custom permission", label: `App ${i}` };
    if (i % 5 === 0) b.setupAccess[`App${i}`] = { name: `App${i}`, type: "ApexClass", typeLabel: "Apex class", label: `App ${i}` };
  }
  a.userPermissions.PermissionsAuthorApex = "Author Apex";
  b.userPermissions.PermissionsManageUsers = "Manage Users";
  b.userPermissions.PermissionsViewAllData = "View All Data";
  b.psg = { ...b.psg, developerName: "Big_B", label: "Big B" };
  return compareSnapshots(a, b);
}
const BIG = bigPair();

const fakeDoc = (() => {
  class FNode {
    constructor(tag) { this.localName = tag; this.nodeType = 1; this.attributes = []; this.childNodes = []; }
    setAttribute(k, v) { const a = this.attributes.find((x) => x.name === k); if (a) a.value = String(v); else this.attributes.push({ name: k, value: String(v) }); }
    appendChild(c) { this.childNodes.push(c); return c; }
  }
  return { createElement: (t) => new FNode(t), createTextNode: (d) => ({ nodeType: 3, data: String(d) }) };
})();

const S = (sections) => ({ components: [], userPermissions: [], customPermissions: [], objectPermissions: [], fieldPermissions: [], setupAccess: [], tabs: [], ...sections });

export async function run(test) {
  console.log("compare groups: extra, panel, filters");

  await test("extra: presence rows belong to the group that has the item", () => {
    for (const k of ["userPermissions", "setupAccess", "components"]) {
      assert.deepEqual(extraOf(k, { status: "onlyA" }), { a: true, b: false }, k);
      assert.deepEqual(extraOf(k, { status: "onlyB" }), { a: false, b: true }, k);
      assert.deepEqual(extraOf(k, { status: "same" }), { a: false, b: false }, k);
    }
    // removed by muting in both groups but differently: neither has extra
    assert.deepEqual(extraOf("components", { part: "muted", status: "differ" }), { a: false, b: false });
  });

  await test("extra: objects go to whoever has rights the other lacks, and can be both", () => {
    assert.deepEqual(extraOf("objectPermissions", { status: "differ", aExtra: ["Edit"], bExtra: ["Delete"] }), { a: true, b: true });
    assert.deepEqual(extraOf("objectPermissions", { status: "differ", aExtra: [], bExtra: ["Delete"] }), { a: false, b: true });
    assert.deepEqual(extraOf("objectPermissions", { status: "onlyA", a: ["Read"], b: [], aExtra: ["Read"], bExtra: [] }), { a: true, b: false });
  });

  await test("extra: fields go to the side with more access", () => {
    assert.deepEqual(extraOf("fieldPermissions", { status: "differ", a: "Edit", b: "Read", more: "a" }), { a: true, b: false });
    assert.deepEqual(extraOf("fieldPermissions", { status: "differ", a: "Read", b: "Edit", more: "b" }), { a: false, b: true });
    assert.deepEqual(extraOf("fieldPermissions", { status: "onlyB", a: "No access", b: "Read" }), { a: false, b: true });
  });

  await test("extra: tabs go by what users see (Shown, then Available); Hidden and no setting are equal", () => {
    const t = (a, b) => extraOf("tabs", { status: a === b ? "same" : !a ? "onlyB" : !b ? "onlyA" : "differ", a, b });
    assert.deepEqual(t("Shown", "Available (hidden by default)"), { a: true, b: false });
    assert.deepEqual(t("Available (hidden by default)", "Shown"), { a: false, b: true });
    assert.deepEqual(t("Shown", "Hidden"), { a: true, b: false });
    assert.deepEqual(t("Hidden", "Available (hidden by default)"), { a: false, b: true });
    assert.deepEqual(t("Shown", null), { a: true, b: false });
    assert.deepEqual(t(null, "Available (hidden by default)"), { a: false, b: true });
    // Hidden on one side and no setting on the other: a difference in setup, extra for neither
    assert.deepEqual(t("Hidden", null), { a: false, b: false });
    assert.deepEqual(t(null, "Hidden"), { a: false, b: false });
    assert.equal(tabDiffText({ status: "onlyA", a: "Hidden", b: null }, "A", "B"), "Different: hidden in A, no setting in B");
    assert.equal(tabDiffText({ status: "onlyB", a: null, b: "Hidden" }, "A", "B"), "Different: no setting in A, hidden in B");
  });

  await test("verdict: a tab shown differently counts for the group that shows it more, not for both", () => {
    const res = S({ tabs: [{ status: "differ", a: "Shown", b: "Available (hidden by default)" }, { status: "onlyA", a: "Hidden", b: null }] });
    assert.deepEqual(givesCounts(res.sections ?? res), { a: 1, b: 0 });
  });

  for (const [name, res] of [["the sample groups", R], ["a larger made-up pair", BIG]]) {
    await test(`panel (${name}): the five counted rows add up to the verdict numbers; What's inside is two rows apart`, () => {
      const rows = areaSummary(res);
      const hasMuted = res.sections.components.some((r) => r.part === "muted");
      assert.equal(AREA_ORDER.at(-1), "components");
      assert.deepEqual(rows.map((x) => x.key), [...AREA_ORDER, ...(hasMuted ? ["components"] : [])]);
      assert.deepEqual(rows.slice(-2).map((x) => x.part), hasMuted ? ["sets", "muted"] : ["sets"]);
      assert.deepEqual(rows.slice(-2).map((x) => x.title), hasMuted ? ["Permission sets in the group", "Removed by muting"] : ["Permission sets in the group"]);
      const counted = rows.filter((x) => x.counted);
      assert.deepEqual(counted.map((x) => x.key), COUNTED_AREAS);
      assert.equal(counted.reduce((n, x) => n + x.a.count, 0), res.gives.a);
      assert.equal(counted.reduce((n, x) => n + x.b.count, 0), res.gives.b);
      assert.ok(rows.filter((x) => !x.counted).length >= 1 && rows.filter((x) => !x.counted).every((x) => x.key === "components"));
      assert.equal(rows.at(-1).counted, false);
    });

    await test(`panel (${name}): every cell's count equals the rows its click shows`, () => {
      for (const area of areaSummary(res)) {
        const rows = res.sections[area.key];
        const narrow = area.narrow; // what the click sets for the What's inside rows
        for (const side of ["a", "b"]) {
          const shown = shownRows(rows, area.key, { show: side, narrow });
          assert.equal(shown.length, area[side].count, `${area.key} ${area.part} ${side}`);
          assert.ok(shown.every((r) => extraOf(area.key, r)[side]));
          if (!area.part) assert.equal(showCounts(rows, area.key, {})[side], area[side].count);
          else assert.equal(showCounts(rows, area.key, { narrow })[side], area[side].count);
        }
        assert.equal(shownRows(rows, area.key, { show: "neither", narrow }).length, area.neither, `${area.key} ${area.part} neither`);
        assert.equal(area.differences, shownRows(rows, area.key, { show: "diff", narrow }).length);
        assert.equal(area.same, area.differences === 0);
        // items: at most 4, powerful first, then A to Z; "more" is the rest
        assert.ok(area.a.items.length <= 4 && area.a.items.length + area.a.more === area.a.count);
        const ps = area.b.items.map((i) => i.powerful);
        assert.deepEqual(ps, [...ps].sort((x, y) => y - x), "powerful items come first");
      }
    });
  }

  await test("panel: items say what is extra in plain words", () => {
    const find = (key, side, pred) => areaSummary(R).find((x) => x.key === key)[side].items.find(pred);
    const opp = areaSummary(R).find((x) => x.key === "objectPermissions").b.items.map((i) => i.text);
    assert.ok(opp.some((t) => /^Opportunity \(Delete, View All, Modify All\)$/.test(t)), opp.join("|"));
    const f = areaSummary(R).find((x) => x.key === "fieldPermissions").b.items.map((i) => i.text);
    assert.ok(f.some((t) => /^Account › Annual Revenue \(Edit\)$/.test(t)), f.join("|"));
    const t = areaSummary(BIG).find((x) => x.key === "tabs");
    assert.ok([...t.a.items, ...t.b.items].every((i) => /\((shown by default|available but hidden by default)\)$/.test(i.text)), JSON.stringify(t.a.items));
    assert.ok(find("userPermissions", "b", (i) => i.powerful), "a powerful permission is listed first");
    assert.deepEqual(areaSummary(R).filter((x) => x.key === "components").map((x) => x.title), ["Permission sets in the group", "Removed by muting"]);
  });

  await test("panel: an area with no differences is flagged the same; extra for neither is counted apart", () => {
    const same = compareSnapshots(SA, structuredClone(SA));
    assert.ok(areaSummary(same).every((x) => x.same && !x.a.count && !x.b.count && !x.neither));
    const x = structuredClone(SA);
    const y = structuredClone(SA);
    x.tabSettings.Zed__c = "Hidden";
    const r = compareSnapshots(x, y);
    const tabs = areaSummary(r).find((a) => a.key === "tabs");
    assert.deepEqual([tabs.a.count, tabs.b.count, tabs.neither, tabs.differences], [0, 0, 1, 1]);
    assert.equal(tabCount(r, "tabs", { show: "diff" }), 1, "the tab number counts it too");
    assert.equal(shownRows(r.sections.tabs, "tabs", { show: "diff" }).length, 1);
  });

  await test("tab number is the All differences count; with a search it is the matches under the Show choice", () => {
    for (const res of [R, BIG]) {
      for (const k of AREA_ORDER) {
        assert.equal(tabCount(res, k, { show: "diff" }), shownRows(res.sections[k], k, { show: "diff" }).length, k);
        assert.equal(tabCount(res, k, { show: "a", search: "" }), tabCount(res, k, { show: "diff" }), "no search: always the differences");
        for (const show of ["diff", "a", "b", "same", "all"]) {
          assert.equal(tabCount(res, k, { show, search: "a" }), shownRows(res.sections[k], k, { show, search: "a" }).length, `${k} ${show}`);
        }
      }
    }
    // What's inside: both lists together
    assert.equal(tabCount(R, "components", { show: "diff" }), R.sections.components.filter((r) => r.status !== "same").length);
  });

  await test("Show choices: counts equal the rows listed, with search and narrowing applied", () => {
    for (const k of ["userPermissions", "customPermissions", "objectPermissions", "fieldPermissions", "setupAccess", "tabs", "components"]) {
      for (const f of [{}, { search: "a" }, { search: "account" }, { narrow: k === "objectPermissions" ? "Read" : "" }]) {
        const c = showCounts(BIG.sections[k], k, f);
        for (const m of ["diff", "a", "b", "same", "all", "neither"]) assert.equal(shownRows(BIG.sections[k], k, { ...f, show: m }).length, c[m], `${k} ${m} ${JSON.stringify(f)}`);
        if (!f.narrow) assert.equal(c.all, c.same + c.diff);
      }
    }
    assert.equal(filterRows(R.sections.overview, { section: "overview", show: "a" }).length, R.sections.overview.length, "Summary ignores Show");
    assert.equal(filterRows(R.sections.overview, { section: "overview", search: "users" }).length, 1);
  });

  await test("filters: Objects by right, powerful only, each alone and together", () => {
    const rows = BIG.sections.objectPermissions;
    const f = (o) => shownRows(rows, "objectPermissions", o);
    const del = f({ show: "diff", narrow: "Create" });
    assert.ok(del.length > 0 && del.every((r) => r.aExtra.includes("Create") || r.bExtra.includes("Create")));
    const aOnly = f({ show: "a", narrow: "Create" });
    assert.ok(aOnly.length > 0 && aOnly.every((r) => r.aExtra.includes("Create")));
    // same / everything: either group has the right
    const same = f({ show: "same", narrow: "Read" });
    assert.ok(same.every((r) => r.status === "same" && (r.a.includes("Read") || r.b.includes("Read"))));
    const power = f({ show: "diff", powerful: true });
    assert.ok(power.length > 0 && power.every((r) => [...r.aExtra, ...r.bExtra].some((x) => x === "ViewAllRecords" || x === "ModifyAllRecords")));
    const all = f({ show: "all", powerful: true });
    assert.ok(all.length >= power.length && all.every((r) => [...r.a, ...r.b].some((x) => x === "ViewAllRecords" || x === "ModifyAllRecords")));
    const both = f({ show: "b", powerful: true, narrow: "ModifyAllRecords", search: "object" });
    assert.ok(both.every((r) => r.bExtra.includes("ModifyAllRecords") && /object/i.test(r.label + r.key)));
    assert.ok(both.length > 0);
    // narrowing options only for rights that exist, with counts for the current Show choice
    const opts = narrowOptions(rows, "objectPermissions", { show: "diff" });
    assert.ok(opts.every((o) => o.count > 0));
    assert.equal(opts.find((o) => o.value === "Create").count, del.length);
    assert.ok(!opts.some((o) => o.value === "ViewAllFields"), "no object has View All Fields extra in this pair");
  });

  await test("filters: Fields by object, Apps and What's inside by type, System permissions powerful only", () => {
    const fields = BIG.sections.fieldPermissions;
    const opts = narrowOptions(fields, "fieldPermissions", { show: "diff" });
    assert.ok(opts.length > 100 && opts.every((o) => o.count > 0));
    const one = opts[0];
    const got = shownRows(fields, "fieldPermissions", { show: "diff", narrow: one.value });
    assert.equal(got.length, one.count);
    assert.ok(got.every((r) => r.key.startsWith(`${one.value}.`)));
    const apps = narrowOptions(BIG.sections.setupAccess, "setupAccess", { show: "diff" });
    assert.deepEqual(apps.map((o) => o.value).sort(), [...new Set(BIG.sections.setupAccess.filter((r) => r.status !== "same").map((r) => r.group))].sort());
    const inside = narrowOptions(R.sections.components, "components", { show: "all" });
    assert.ok(inside.some((o) => o.value === "Permission set") && inside.some((o) => o.value === "Object"), JSON.stringify(inside));
    const kind = shownRows(R.sections.components, "components", { show: "all", narrow: "Object" });
    assert.ok(kind.length && kind.every((r) => r.part === "muted" && r.kind === "Object"));
    const pp = shownRows(R.sections.userPermissions, "userPermissions", { show: "all", powerful: true });
    assert.ok(pp.length && pp.every((r) => r.highRisk));
    assert.deepEqual(narrowOptions(R.sections.tabs, "tabs", {}), [], "tabs have no narrowing");
    // the choice in use stays in the list
    assert.ok(narrowOptions(fields, "fieldPermissions", { show: "same", narrow: "NoSuch" }).some((o) => o.value === "NoSuch"));
  });

  await test("CSV: the 'This list' rows are exactly the rows the page filter lists", () => {
    const cases = [
      ["userPermissions", { show: "diff" }], ["userPermissions", { show: "b", powerful: true }],
      ["objectPermissions", { show: "a", narrow: "Create" }], ["objectPermissions", { show: "all", powerful: true, search: "obj1" }],
      ["fieldPermissions", { show: "diff", narrow: "Obj3__c" }], ["fieldPermissions", { show: "neither" }],
      ["setupAccess", { show: "b", narrow: "Apex class" }], ["tabs", { show: "a", search: "tab1" }],
      ["components", { show: "all", narrow: "Field" }], ["components", { show: "a" }], ["overview", { show: "diff", search: "x" }],
    ];
    for (const res of [R, BIG]) for (const [k, f] of cases) {
      const list = shownRows(res.sections[k], k, f);
      const csv = toRows(res, k, f).slice(1);
      assert.deepEqual(csv.map((r) => r[3]), list.map((r) => r.key), `${k} ${JSON.stringify(f)}`);
    }
    // sorted too
    const sorted = toRows(R, "objectPermissions", { show: "diff", sort: { col: "item", dir: "desc" } }).slice(1).map((r) => r[3]);
    assert.deepEqual(sorted, shownRows(R.sections.objectPermissions, "objectPermissions", { show: "diff" }, { col: "item", dir: "desc" }, "Sales Rep", "Sales Manager").map((r) => r.key));
    // All differences and Everything keep their meaning
    const diff = toRows(R, null, { show: "diff" }).slice(1);
    assert.ok(diff.every((r) => r[0] === "Summary" || r[4] !== "Same"));
    assert.equal(toRows(R).length - 1, Object.values(R.sections).reduce((n, rows) => n + rows.length, 0));
    // older callers
    assert.equal(toRows(R, "tabs", { diffOnly: true }).length, toRows(R, "tabs", { show: "diff" }).length);
  });

  await test("powerful panel: Modify All and View All objects, system permissions, and the one quiet line", () => {
    const p = powerfulAccess(R);
    assert.equal(p.a.name, "Sales Rep");
    assert.ok(p.b.items.some((i) => i.kind === "system" && i.name === "View All Data" && i.does === HIGH_RISK_DOES.PermissionsViewAllData));
    const change = p.b.items.find((i) => i.name === "Change every record");
    assert.ok(change && /^Modify All on /.test(change.does));
    // an object with Modify All extra is listed only under "Change every record"; each link opens exactly its objects
    for (const side of ["a", "b"]) for (const i of p[side].items.filter((x) => x.link)) {
      const rows = shownRows(R.sections.objectPermissions, "objectPermissions", i.link);
      assert.equal(rows.length, i.count);
    }
    const big = powerfulAccess(BIG);
    const mod = big.b.items.find((i) => i.name === "Change every record");
    const view = big.b.items.find((i) => i.name === "See every record");
    const modRows = shownRows(BIG.sections.objectPermissions, "objectPermissions", mod.link);
    const viewRows = shownRows(BIG.sections.objectPermissions, "objectPermissions", view.link);
    assert.equal(mod.link.narrow, "ModifyAllRecords");
    assert.equal(view.link.narrow, VIEW_ONLY);
    assert.deepEqual([modRows.length, viewRows.length], [mod.count, view.count]);
    assert.ok(!viewRows.some((r) => r.bExtra.includes("ModifyAllRecords")), "no object is in both lists");
    assert.match(mod.does, /^Modify All on [^,]+, [^,]+, [^,]+ and \d+ more:/);
    assert.ok(big.b.items.filter((i) => i.kind === "objects").length <= 2);
    // quiet line
    assert.equal(p.quiet, "Sales Rep has no powerful access that Sales Manager lacks.");
    assert.equal(p.a.items.length, 0);
    assert.equal(powerfulAccess(BIG).quiet, "", "both groups have some");
    const none = powerfulAccess(compareSnapshots(SA, structuredClone(SA)));
    assert.equal(none.quiet, "Neither group has powerful access the other lacks.");
    const x = structuredClone(SA);
    x.userPermissions.PermissionsManageUsers = "Manage Users";
    assert.equal(powerfulAccess(compareSnapshots(SA, x)).quiet, "Sales Rep (first group) has no powerful access that Sales Rep (second group) lacks.");
  });

  await test("every powerful permission has a plain sentence, and the page shows it under the name", () => {
    for (const k of Object.keys(HIGH_RISK)) {
      assert.ok(typeof HIGH_RISK_DOES[k] === "string" && /\.$/.test(HIGH_RISK_DOES[k]), k);
      assert.ok(!/PSG|snapshot/i.test(HIGH_RISK_DOES[k]));
    }
    assert.deepEqual(Object.keys(HIGH_RISK_DOES).sort(), Object.keys(HIGH_RISK).sort());
    assert.equal(HIGH_RISK_DOES.PermissionsViewAllData, "See every record in the org, whatever the sharing rules say.");
    assert.equal(HIGH_RISK_DOES.PermissionsApiEnabled, "Connect outside tools such as Data Loader, and read or change in bulk the data they already have access to.");
    assert.ok(/HIGH_RISK_DOES\[r\.key\]/.test(src("compare-groups.js")));
  });

  await test("Summary: who has more on count rows, 'Different' on Org, Status and Muting, nothing on Name, API name and Description", () => {
    const rows = Object.fromEntries(R.sections.overview.map((r) => [r.label, r]));
    const lab = (k) => summaryLabel(rows[k], "Sales Rep", "Sales Manager");
    for (const k of ["Name", "API name", "Description"]) assert.equal(lab(k), "", k);
    assert.equal(rows["Muting permission set"].status, "differ");
    assert.equal(lab("Muting permission set"), "Different");
    for (const k of ["Users assigned", "Permission sets in the group", "System permissions turned on", "Objects with access", "Fields with access", "Apps and other access items", "Tabs with a setting"]) {
      const r = rows[k];
      if (r.status !== "differ") { assert.equal(lab(k), "", k); continue; }
      assert.match(lab(k), /^(Sales Rep|Sales Manager) has [\d,]+ more$/, k);
      assert.equal(summaryInfo(r, "Sales Rep", "Sales Manager").side, r.na > r.nb ? "a" : "b");
    }
    assert.equal(lab("System permissions turned on"), `Sales Manager has ${rows["System permissions turned on"].nb - rows["System permissions turned on"].na} more`);
    assert.equal(summaryLabel({ key: "Org", status: "differ" }), "Different");
    assert.equal(summaryLabel({ key: "Status", status: "differ" }), "Different");
    assert.equal(summaryLabel({ key: "Users assigned", status: "differ", na: 4, nb: 4 }), "Different", "equal active users but a different total");
    assert.equal(summaryLabel({ key: "Objects with access", status: "same", na: 3, nb: 3 }), "");
  });

  await test("page wiring: one pure filter for page and CSV, search and Show kept between tabs, narrowing reset", () => {
    const js = src("compare-groups.js");
    const html = src("compare-groups.html");
    assert.ok(/shownRows\(state\.result\.sections\[state\.tab\], state\.tab, filters\(\)/.test(js), "the list is shownRows");
    assert.ok(/toRows\(state\.result, state\.tab, \{ \.\.\.filters\(\), sort/.test(js), "the CSV takes the same filters");
    const open = js.slice(js.indexOf("function openTab"), js.indexOf("function renderTabs"));
    assert.ok(/state\.narrow = startNarrow\(k\)/.test(open) && /state\.powerful = false/.test(open) && !/state\.search = ""/.test(open) && !/state\.show =/.test(open));
    assert.ok(/function resetFilters/.test(js) && /resetFilters\(\);\s*\n\s*state\.allRisks/.test(js), "a new comparison resets the filters");
    assert.ok(/"aria-label": info\.label/.test(js) && /cellInfo\(area, side, name\)/.test(js));
    assert.ok(/matches/.test(js) && html.includes('placeholder="Search all lists…"'));
    assert.ok(html.indexOf("pack.css") < html.indexOf("compare-groups.css"), "its own css comes after the common one");
    for (const w of ["What each group has extra", "Powerful access that only one group has", "Clear filters", "Powerful only"]) assert.ok((html + js).includes(w), w);
    assert.ok(!/Worth a closer look|Where the groups differ/.test(html + js));
    assert.ok(html.includes("take it out of the group's permission sets, or mute it."));
    assert.ok(!/>[^<]*(PSG|snapshot)[^<]*</i.test(html.replace(/<!--.*?-->/gs, "")), "no PSG or snapshot words in the page's text");
    assert.ok(src("compare-groups.css").startsWith("/* Copyright (c) 2026 Sean R Fulton."));
  });

  await test("big groups stay quick: counts and filters over 5,000 fields in one pass", () => {
    assert.ok(BIG.sections.fieldPermissions.length >= 3000);
    const t0 = performance.now();
    for (const q of ["f", "fi", "fie", "field1", "field12", "obj3 field"]) {
      showCounts(BIG.sections.fieldPermissions, "fieldPermissions", { search: q });
      narrowOptions(BIG.sections.fieldPermissions, "fieldPermissions", { show: "diff", search: q });
      shownRows(BIG.sections.fieldPermissions, "fieldPermissions", { show: "a", search: q });
      for (const k of AREA_ORDER) tabCount(BIG, k, { show: "diff", search: q });
    }
    assert.ok(performance.now() - t0 < 1500, `took ${performance.now() - t0} ms`);
  });
  // ---------- removed by muting rows ----------

  await test("What's inside: Removed by muting is its own row, with no side colour and its own wording", () => {
    const rows = areaSummary(R).filter((x) => x.key === "components");
    const muted = rows[1];
    assert.equal(muted.part, "muted");
    assert.equal(muted.counted, false);
    assert.equal(rows[0].counted, false);
    assert.deepEqual([muted.a.count, muted.b.count], [5, 0]);
    assert.deepEqual(cellInfo(muted, "a", "Sales Rep"), { count: 5, headline: "5 removed", empty: "", label: "Removed by muting: 5 only in Sales Rep. Show them" });
    assert.deepEqual(cellInfo(muted, "b", "Sales Manager"), { count: 0, headline: "", empty: "Nothing only here", label: "" });
    assert.equal(cellInfo(rows[0], "a", "Sales Rep").label, "Permission sets in the group: Sales Rep has 1 extra. Show them");
    assert.equal(cellInfo({ part: "sets", title: "T", a: { count: 0 }, b: { count: 0 } }, "b", "X").empty, "Nothing extra");
    // the items name what is removed, never "extra" or "by muting" again
    assert.ok(muted.a.items.every((i) => !/extra|by muting/.test(i.text)), JSON.stringify(muted.a.items));
    // a pair where neither group removes anything by muting has no such row
    const none = structuredClone(SA);
    delete none.muting;
    const other = structuredClone(SB);
    delete other.muting;
    assert.deepEqual(areaSummary(compareSnapshots(none, other)).filter((x) => x.key === "components").map((x) => x.part), ["sets"]);
    // removed in both, but differently: the "set up differently" count stays on the muting row
    const x = structuredClone(SA);
    const y = structuredClone(SA);
    const k = Object.keys(x.muting.effective.objectPermissions)[0];
    y.muting.effective.objectPermissions[k] = { ...y.muting.effective.objectPermissions[k], Edit: !y.muting.effective.objectPermissions[k].Edit };
    y.psg = { ...y.psg, developerName: "Other", label: "Other" };
    const diffly = areaSummary(compareSnapshots(x, y)).find((z) => z.part === "muted");
    assert.ok(diffly.neither > 0 && diffly.a.count === 0 && diffly.b.count === 0, JSON.stringify([diffly.neither, diffly.a.count]));
  });

  await test("What's inside: the Type narrowing has 'All permission sets' and 'All removed by muting', and list, counts and CSV agree", () => {
    for (const res of [R, BIG]) {
      const rows = res.sections.components;
      const opts = narrowOptions(rows, "components", { show: "all" });
      // order (issue 233): All permission sets, the set types, All removed by muting, the muted kinds
      assert.deepEqual([opts[0].value, opts[0].label], [NARROW_SETS, "All permission sets"]);
      const iMuted = opts.findIndex((o) => o.value === NARROW_MUTED);
      assert.ok(iMuted > 0 && opts[iMuted].label === "All removed by muting");
      assert.ok(opts.slice(1, iMuted).every((o) => o.part === "sets") && opts.slice(iMuted + 1).every((o) => o.part === "muted"));
      for (const [v, part] of [[NARROW_SETS, "sets"], [NARROW_MUTED, "muted"]]) {
        const list = shownRows(rows, "components", { show: "all", narrow: v });
        assert.ok(list.length > 0 && list.every((r) => r.part === part));
        assert.equal(opts.find((o) => o.value === v).count, list.length);
        for (const mode of ["diff", "a", "b", "same", "all", "neither"]) {
          assert.equal(showCounts(rows, "components", { narrow: v })[mode], shownRows(rows, "components", { show: mode, narrow: v }).length, `${v} ${mode}`);
        }
        assert.deepEqual(toRows(res, "components", { show: "all", narrow: v }).slice(1).map((r) => r[3]), list.map((r) => r.key), "CSV equals the list");
      }
    }
    // the choice stays in the list when nothing matches it
    assert.ok(narrowOptions([], "components", { narrow: NARROW_MUTED }).some((o) => o.value === NARROW_MUTED && o.label === "All removed by muting"));
  });

  await test("What's inside: a muting row is not tinted as 'has extra' (page wiring)", () => {
    const js = src("compare-groups.js");
    assert.ok(/tint: r\.part !== "muted" && extraOf\(state\.tab, r\)\[side\]/.test(js));
    assert.ok(/\$\{r\.status\} muted/.test(js), "muted rows get a class that turns the side marker off");
    assert.ok(/tr\.muted td:first-child \{ box-shadow: none; \}/.test(src("compare-groups.css")));
    assert.ok(/td\.extra\.lost \{ background: none; \}/.test(src("compare-groups.css")));
    assert.ok(/mutedIntro\(state\.result/.test(js));
    assert.match(mutedIntro({ mutedLegacy: { a: true, b: false } }, "A1", "B1"), /For A1 \(an older saved group file\)/);
  });

  // ---------- page fixes ----------

  await test("no 'null' text: replaceChildren and append are never given a bare null", () => {
    // A call whose arguments hold "cond ? x : null" is only safe when the whole list is filtered: `...[a, b ? c : null].filter(Boolean)`.
    const risky = (js) => [...js.matchAll(/(?:replaceChildren|\.append|\.prepend)\(([^;]*)\)/g)]
      .filter((m) => /:\s*null\s*[,\])]/.test(`${m[1]})`) && !/\.filter\(Boolean\)\s*$/.test(m[1].trim()));
    for (const f of ["compare-groups.js", "compare-groups-report.js"]) assert.deepEqual(risky(src(f)).map((m) => m[0].slice(0, 100)), [], f);
    // the check would have caught the line that printed "null" when both groups have powerful access
    assert.equal(risky('$("#riskGroups").replaceChildren(...blocks.filter(Boolean), p.quiet ? el("p", {}) : null);').length, 1);
    assert.equal(risky('$("#riskGroups").replaceChildren(...[...blocks, p.quiet ? el("p", {}) : null].filter(Boolean));').length, 0);
    assert.equal(risky("box.append(a ? b : null);").length, 1);
  });

  await test("two groups that both have powerful access: nothing says 'null' in the panel data or the report", () => {
    const p = powerfulAccess(BIG);
    assert.equal(p.quiet, "");
    assert.ok(p.a.items.length && p.b.items.length);
    const model = reportModel(BIG, { now: new Date(0) });
    assert.equal(model.powerful.quiet, "");
    const text = serializeNode(buildReport(fakeDoc, model));
    assert.ok(!/>null<|\bnull\b|undefined|\[object/.test(text), text.match(/.{30}(null|undefined|\[object).{30}/)?.[0]);
  });

  await test("search: the redraw timer is cancelled when the results go and does nothing without a result", () => {
    const js = src("compare-groups.js");
    const clear = js.slice(js.indexOf("function clearResults"), js.indexOf("/** Run `change` on one side"));
    assert.ok(/clearTimeout\(searchTimer\)/.test(clear));
    assert.ok(/setTimeout\(\(\) => \{ if \(hasResult\(\)\) \{ renderTabs\(\); renderTable\(\); \} \}, SEARCH_DELAY\)/.test(js));
    assert.ok(js.indexOf("let searchTimer") < js.indexOf("function clearResults"));
  });

  await test("the comment above the Summary item cell says each thing once", () => {
    const js = src("compare-groups.js");
    const c = js.slice(js.indexOf("/** Summary tab first cell"), js.indexOf("function summaryItemCell"));
    assert.ok(!/real text, set apart by a space \(real text/.test(c));
    assert.equal((c.match(/set apart by a space/g) || []).length, 1);
  });

  // ---------- the report ----------

  const fileOf = (res, opts = {}) => reportFileText(fakeDoc, reportModel(res, { now: new Date("2026-12-10T09:30:00Z"), ...opts }));
  const textOf = (html) => html.replace(/<style>[^]*?<\/style>/, "").replace(/<[^>]*>/g, " ");

  for (const [name, res] of [["the sample groups", R], ["a larger made-up pair", BIG]]) {
    await test(`report (${name}): holds every difference, as many as the All differences lists`, () => {
      const m = reportModel(res, { now: new Date(0) });
      assert.deepEqual(m.areas.map((a) => a.key), ["userPermissions", "customPermissions", "objectPermissions", "fieldPermissions", "setupAccess", "tabs", "components"]);
      let total = 0;
      for (const a of m.areas) {
        const inModel = a.parts.reduce((n, p) => n + p.groups.reduce((k, g) => k + g.rows.length, 0), 0);
        assert.equal(a.count, tabCount(res, a.key, { show: "diff" }), a.key);
        assert.equal(inModel, a.count, `${a.key}: every difference is in the model`);
        assert.equal(a.count, shownRows(res.sections[a.key], a.key, { show: "diff" }).length);
        total += inModel;
      }
      assert.equal(m.differences, total);
      // the CSV's All differences has the same rows (its Summary rows aside)
      const csv = toRows(res, null, { show: "diff" }).slice(1).filter((r) => r[0] !== "Summary");
      assert.equal(csv.length, total);
      // every row has its columns, cells and the Difference in words
      for (const a of m.areas) for (const p of a.parts) for (const g of p.groups) for (const r of g.rows) {
        assert.equal(r.cells.length, 2);
        assert.ok(r.name && r.diff.length && r.diff.every((d) => typeof d === "string" && d));
        assert.ok(r.cells.every((c) => typeof c.text === "string" && c.text));
      }
    });
  }

  await test("report: 5,000 differing fields are all in the model, grouped by object, and it builds quickly", () => {
    assert.ok(BIG.sections.fieldPermissions.filter((r) => r.status !== "same").length >= 3000);
    const t0 = performance.now();
    const m = reportModel(BIG, { now: new Date(0) });
    const t1 = performance.now();
    const html = reportFileText(fakeDoc, m);
    const t2 = performance.now();
    const f = m.areas.find((a) => a.key === "fieldPermissions");
    assert.equal(f.count, BIG.sections.fieldPermissions.filter((r) => r.status !== "same").length);
    assert.ok(f.parts[0].groups.length > 100);
    assert.ok(f.parts[0].groups.every((g) => /^.+: \d[\d,]* differences?$/.test(g.title)));
    assert.ok(f.count > 2000, "more than the 2,000 rows the page draws");
    assert.ok(!/Show more|and [\d,]+ more rows/.test(textOf(html)));
    assert.equal((html.match(/<tr>/g) || []).length > f.count, true);
    console.log(`       (report: ${f.count} fields, model ${Math.round(t1 - t0)} ms, file text ${Math.round(t2 - t1)} ms, ${Math.round(html.length / 1024)} KB)`);
    assert.ok(t2 - t0 < 5000);
  });

  await test("report: the group facts are there, with no org host and no Ids", () => {
    const m = reportModel(R, { now: new Date("2026-12-10T09:30:00Z"), timeZone: "UTC", fromFile: { b: true } });
    assert.equal(m.title, "Permission set group comparison");
    assert.deepEqual(m.sides.map((s) => [s.name, s.apiName, s.org, s.orgKind, s.readAt, s.fromFile]),
      [["Sales Rep", "Sales_Rep", "Example Corp (sample)", "Sandbox", "Nov 18, 2026, 3:00 PM UTC", false], ["Sales Manager", "Sales_Manager", "Example Corp (sample)", "Sandbox", "Nov 18, 2026, 3:00 PM UTC", true]]);
    assert.equal(m.sides[0].users, "398 active users (412 in total)");
    assert.equal(m.sides[0].status, "Up to date");
    assert.equal(m.madeAt, "Dec 10, 2026, 9:30 AM UTC");
    assert.equal(reportModel(R, { now: new Date("2026-12-10T09:30:00Z"), timeZone: "America/New_York" }).madeAt, "Dec 10, 2026, 4:30 AM EST");
    assert.equal(reportModel(R, { now: new Date(0), timeZone: "Not/AZone" }).madeAt, "Jan 1, 1970, 12:00 AM UTC", "a bad zone falls back to UTC");
    const html = fileOf(R, { fromFile: { b: true } });
    assert.equal((html.match(/Loaded from a saved file/g) || []).length, 1, "said once, for the side loaded from a file");
    for (const secret of [SA.org.host, SA.org.id, SB.org.id, SA.psg.id, SB.psg.id, "sandbox.my.salesforce.com"].filter(Boolean)) {
      assert.ok(!JSON.stringify(m).includes(secret), `model holds ${secret}`);
      assert.ok(!html.includes(secret), `file holds ${secret}`);
    }
    assert.ok(!/PSG|snapshot/i.test(textOf(html)), "no PSG or snapshot words in the text");
    // a group with no org, no read time and no counts says so, never "undefined"
    const bare = structuredClone(SA);
    delete bare.org; delete bare.takenAt; delete bare.assignments;
    const mb = reportModel(compareSnapshots(bare, SB), { now: new Date(0) });
    assert.deepEqual([mb.sides[0].org, mb.sides[0].orgKind, mb.sides[0].readAt, mb.sides[0].users], ["Not recorded", "", "Not recorded", "Not recorded"]);
  });

  await test("report: warnings come first and in full, other notes go last", () => {
    const a = structuredClone(SA);
    const b = structuredClone(SB);
    a.apiVersion = "66.0"; b.apiVersion = "68.0";
    a.org = { ...a.org, id: "00D000000000AAA" }; b.org = { ...b.org, id: "00D000000000BBB", name: "Other Org" };
    a.warnings = ["Could not read the tab settings."];
    const res = compareSnapshots(a, b);
    const m = reportModel(res, { now: new Date(0) });
    const warns = res.highlights.filter((h) => h.kind === "note" && h.level === "warn").map((h) => h.text);
    assert.ok(warns.length >= 2);
    assert.deepEqual(m.warnings, warns, "the notes in full");
    assert.ok(m.notes.length >= 1 && m.notes.every((n) => !warns.includes(n)));
    const keys = Object.keys(m);
    assert.ok(keys.indexOf("warnings") < keys.indexOf("verdict") && keys.indexOf("verdict") < keys.indexOf("summary") && keys.indexOf("summary") < keys.indexOf("areas"));
    const html = fileOf(res);
    const at = (s) => html.indexOf(s);
    assert.ok(at("These results may be incomplete") > 0 && at("These results may be incomplete") < at('class="r-sides"') && at("These results may be incomplete") < at(m.verdict.text), "the box is above the group facts and the verdict");
    for (const w of warns) assert.ok(html.includes(w.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")), "the whole warning is in the file");
    assert.ok(at(m.notes[0].slice(0, 40)) > at("All differences ("), "other notes come after the differences");
    assert.ok(at("How to read this") > at(m.notes[0].slice(0, 40)));
    // no warning, no box
    assert.ok(!fileOf(R).includes("These results may be incomplete"));
  });

  await test("report: the file is one page with inline styles, no script, no outside links, and a strict policy", () => {
    const html = fileOf(BIG);
    assert.ok(html.startsWith("<!doctype html>\n<html lang=\"en\">"));
    assert.ok(html.includes('<meta charset="utf-8">'));
    assert.ok(html.includes(`<meta http-equiv="Content-Security-Policy" content="${REPORT_CSP}">`));
    assert.equal(REPORT_CSP, "default-src 'none'; style-src 'unsafe-inline'");
    assert.match(html, /<title>Permission set group comparison: Sales Rep and Big B<\/title>/);
    assert.ok(html.includes('<meta name="color-scheme" content="light">'));
    assert.equal((html.match(/<style>/g) || []).length, 1);
    assert.ok(!/<script|<link|<img|<iframe|<form|<a\s|href=|src=|@import|url\(|https?:\/\//i.test(html), html.match(/<script|<link|<img|href=|src=|@import|url\(|https?:\/\//i)?.[0]);
    assert.ok(!/[<&]/.test(REPORT_CSS.replace(/\s+/g, " ")), "the stylesheet has no markup characters");
    assert.ok(!/var\(--/.test(REPORT_CSS), "the report does not use the page's colour tokens, so dark mode cannot reach it");
    for (const w of ["break-inside: avoid", "table-header-group", "overflow-wrap", "@media print", "print-color-adjust"]) assert.ok(REPORT_CSS.includes(w), w);
  });

  await test("report: org text comes out as text, never as markup", () => {
    const EVIL = ["<img src=x onerror=alert(1)>", "</style><script>alert(1)</script>", '"><b onmouseover=x>', "a & b < c > d", "&lt;already&gt;"];
    const a = structuredClone(SA);
    const b = structuredClone(SB);
    a.psg = { ...a.psg, label: EVIL[0], developerName: "Evil_A" };
    b.psg = { ...b.psg, label: EVIL[1], developerName: "Evil_B" };
    a.org = { ...a.org, name: EVIL[2] };
    b.org = { ...b.org, name: EVIL[3] };
    a.objectLabels = { ...a.objectLabels, Account: EVIL[1] };
    a.fieldLabels = { ...a.fieldLabels, "Account.AnnualRevenue": EVIL[0] };
    a.tabSettings = { ...a.tabSettings, "evil-tab": "DefaultOn" };
    a.setupAccess = { ...a.setupAccess, evil: { name: EVIL[4], type: "ApexClass", typeLabel: EVIL[1], label: EVIL[0] } };
    a.warnings = [`Could not read ${EVIL[1]}`];
    const res = compareSnapshots(a, b);
    const html = reportFileText(fakeDoc, reportModel(res, { now: new Date(0) }));
    assert.ok(!html.includes("<img") && !html.includes("<script") && !html.includes("<b onmouse"), "no markup from org text");
    assert.equal((html.match(/<\/style>/g) || []).length, 1, "only the file's own style element closes");
    assert.ok(html.includes("&lt;img src=x onerror=alert(1)&gt;"));
    assert.ok(html.includes("&lt;/style&gt;&lt;script&gt;alert(1)&lt;/script&gt;"));
    assert.ok(html.includes("a &amp; b &lt; c &gt; d"));
    assert.ok(html.includes("&amp;lt;already&amp;gt;"), "an entity typed by the org stays what was typed");
    assert.ok(html.includes('"&gt;&lt;b onmouseover=x&gt;'));
    // also in the title element
    assert.match(html, /<title>Permission set group comparison: &lt;img src=x onerror=alert\(1\)&gt; and &lt;\/style&gt;&lt;script&gt;/);
    // and an attribute value is escaped by the writer
    const n = fakeDoc.createElement("p");
    n.setAttribute("title", 'x" onclick="y');
    assert.equal(serializeNode(n), '<p title="x&quot; onclick=&quot;y"></p>');
    // the builder and the writer never use a markup-parsing API
    for (const f of ["compare-groups-report.js", "compare-groups-logic.js", "compare-groups.js"]) {
      assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write|DOMParser|createContextualFragment/.test(src(f)), f);
    }
  });

  await test("report: sections in page order, each with its count, the Difference in words, and 'No differences.' for an empty area", () => {
    const x = structuredClone(SA);
    const y = structuredClone(SA);
    y.psg = { ...y.psg, developerName: "Copy", label: "Copy" };
    y.tabSettings.Zed__c = "Shown"; // one tab difference only
    x.tabSettings.Zed__c = "Hidden";
    const res = compareSnapshots(x, y);
    const html = fileOf(res);
    const heads = [...html.matchAll(/<h2>([^<]*)<\/h2>/g)].map((m) => m[1]);
    assert.deepEqual(heads.filter((h) => /\(\d/.test(h) && !h.startsWith("All differences")), [
      "System permissions (0 differences)", "Custom permissions (0 differences)", "Objects (0 differences)", "Fields (0 differences)", "Apps and other access (0 differences)", "Tab settings (1 difference)", "What's inside (0 differences)",
    ]);
    assert.equal((html.match(/No differences\./g) || []).length, 6);
    assert.ok(/Different: hidden in Sales Rep|Only Copy|Different: .* in Copy/.test(html) || html.includes("Zed"), "the tab row is listed");
    const big = fileOf(R);
    const order = ["System permissions (", "Custom permissions (", "Objects (", "Fields (", "Apps and other access (", "Tab settings (", "What's inside ("].map((s) => big.indexOf(`<h2>${s}`));
    assert.deepEqual(order, [...order].sort((p, q) => p - q));
    assert.ok(order.every((i) => i > 0));
    assert.ok(big.includes("Only Sales Manager: Delete, View All"), "objects: the rights each group has extra, in words");
    assert.ok(big.includes('<span class="r-api">Account</span>'), "the API name under each name");
    for (const w of ["What each group has extra", "Powerful access that only one group has", "How to read this", "Report made"]) assert.ok(big.includes(w), w);
    assert.ok(big.includes("Sales Rep has no powerful access that Sales Manager lacks."), "the line for a group with none");
    // the verdict and its explanation are the page's
    assert.ok(big.includes(R.highlights.find((h) => h.kind === "verdict").text));
    // a powerful list is complete, not cut at five
    const many = structuredClone(SA);
    const other = structuredClone(SB);
    for (let i = 0; i < 12; i++) many.objectPermissions[`Big${i}__c`] = { Read: true, ModifyAllRecords: true };
    const hp = fileOf(compareSnapshots(many, other));
    assert.ok(hp.includes("All 12: "), "all the objects named");
    for (let i = 0; i < 12; i++) assert.ok(hp.includes(`Big${i}`));
  });

  await test("report: How to read this has the five points, and a muting row has no side tint", () => {
    const html = fileOf(R);
    for (const w of ["what a user in the group ends up with", "minus what its muting permission set removes", "matched by their API names", "differences only", "filters on the page do not change this report"]) {
      assert.ok(html.toLowerCase().includes(w.toLowerCase()), w);
    }
    const m = reportModel(R, { now: new Date(0) });
    const muted = m.areas.find((a) => a.key === "components").parts.find((p) => p.title === "Removed by muting");
    assert.ok(muted.groups[0].rows.every((r) => r.cells.every((c) => c.tint === "")), "no tint on removed by muting");
    const sets = m.areas.find((a) => a.key === "components").parts.find((p) => p.title !== "Removed by muting");
    assert.ok(sets.groups[0].rows.some((r) => r.cells.some((c) => c.tint)), "tint stays on permission sets");
    assert.deepEqual(diffLines("objectPermissions", { status: "differ", aExtra: ["Edit"], bExtra: ["Delete"] }, "A", "B"), ["Only A: Edit", "Only B: Delete"]);
    assert.deepEqual(diffLines("tabs", { status: "differ", a: "Shown", b: "Hidden" }, "A", "B"), ["Different: shown by default in A, hidden in B"]);
    assert.deepEqual(diffLines("fieldPermissions", { status: "differ", more: "b" }, "A", "B"), ["Different: B has more"]);
    assert.deepEqual(diffLines("components", { status: "differ", part: "muted" }, "A", "B"), ["Removed in both groups, but differently"]);
  });

  await test("page wiring: Export report menu, moved CSV items, two menus that close each other, Escape, print and file", () => {
    const html = src("compare-groups.html");
    const js = src("compare-groups.js");
    const css = src("compare-groups.css");
    const menus = [...html.matchAll(/<details class="menu[^"]*">([^]*?)<\/details>/g)].map((m) => m[1]);
    assert.equal(menus.length, 2);
    const ids = (t) => [...t.matchAll(/<button id="(\w+)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(ids(menus[0]), [
      ["reportPrint", "Print or save as PDF"], ["reportHtml", "Web page file, to send or keep (.html)"],
      ["csvDiff", "All differences (CSV for Excel)"], ["csvAll", "Everything (CSV for Excel)"],
    ]);
    assert.ok(menus[0].includes("Export report ▾") && menus[0].includes("Covers all differences, whatever filters are on below."));
    assert.deepEqual(ids(menus[1]), [["csvTab", "This list, as shown (CSV for Excel)"], ["saveA", "Save first group to a file"], ["saveB", "Save second group to a file"]]);
    assert.ok(menus[1].includes("Download ▾"));
    // the Export report menu is in the top panel, right under the verdict
    const hero = html.slice(html.indexOf('class="panel hero"'), html.indexOf('id="extraPanel"'));
    assert.ok(hero.includes("Export report") && hero.indexOf('id="verdictNote"') < hero.indexOf("Export report"));
    // menus
    assert.ok(!/\$\("\.menu"\)/.test(js), "no code assumes one menu");
    assert.ok(/e\.key === "Escape"/.test(js) && /\$\("summary", m\)\.focus\(\)/.test(js));
    assert.ok(/m\.addEventListener\("toggle"/.test(js) && /closest\("details\.menu"\)/.test(js));
    // print
    assert.ok(/afterprint/.test(js) && /window\.print\(\)/.test(js) && !/window\.open\(/.test(js), "no popup window");
    assert.ok(/document\.title = baseName\(\)/.test(js) && /document\.title = title;/.test(js), "the title is set for printing and put back");
    assert.ok(/@media print/.test(css) && /body\.print-report > :not\(#reportHost\)/.test(css));
    assert.ok(/currentReportModel/.test(js) && !/filters\(\)/.test(js.slice(js.indexOf("function currentReportModel"), js.indexOf("function printReport"))), "the report ignores the page's filters");
    assert.ok(/createHTMLDocument/.test(js));
    assert.ok(/big > REPORT_BIG/.test(js) && html.includes('id="reportNote"'), "a very big report says so before it is built");
    assert.ok(html.includes('id="reportHost"'));
    // the file is named like the CSV files
    assert.ok(/download\(`\$\{baseName\(\)\}\.html`/.test(js));
    assert.ok(src("compare-groups-report.js").startsWith("// Copyright (c) 2026 Sean R Fulton."));
    assert.ok(!/>[^<]*(PSG|snapshot)[^<]*</i.test(html.replace(/<!--.*?-->/gs, "")));
  });

  // ---------- fix round: counts, CSV rows, group status notes, report wording ----------

  await test("counts: every option's number is the rows you get by choosing it, and Everything is never smaller", () => {
    const row = (key, a, b) => {
      const aE = a.filter((f) => !b.includes(f));
      const bE = b.filter((f) => !a.includes(f));
      return { key, label: key, status: !a.length ? "onlyB" : !b.length ? "onlyA" : aE.length || bE.length ? "differ" : "same", a, b, aExtra: aE, bExtra: bE };
    };
    const V = "ViewAllRecords", M = "ModifyAllRecords";
    const crafted = [
      row("O1", ["Read", V], ["Read"]),            // A view only, extra
      row("O2", ["Read", V, M], ["Read", M]),      // View All extra for A, but A has Modify All
      row("O3", ["Read", V], ["Read", V]),         // same, both view only
      row("O4", ["Read", V, M], ["Read", V, M]),   // same, modify
      row("O5", ["Read"], ["Read", V]),            // B view only, extra
      row("O6", [], ["Read", V]),                  // only B
      row("O7", ["Read", V], ["Read", M]),         // differ: A view-only extra, B modify extra
    ];
    const cases = [
      ["crafted", crafted, "objectPermissions"],
      ["demo objects", R.sections.objectPermissions, "objectPermissions"],
      ["big objects", BIG.sections.objectPermissions, "objectPermissions"],
    ];
    for (const [k] of Object.entries(R.sections)) if (k !== "objectPermissions" && k !== "overview") { cases.push([k, R.sections[k], k]); if (k !== "fieldPermissions") cases.push([`big ${k}`, BIG.sections[k], k]); }
    let sawViewOnly = 0;
    for (const [name, rows, section] of cases) {
      for (const powerful of [false, true]) {
        const base = { powerful };
        const count = (f) => filterRows(rows, { ...base, ...f, section }).length;
        const all = showCounts(rows, section, { ...base }).all;
        for (const mode of [...SHOW_MODES, "neither"]) {
          assert.equal(showCounts(rows, section, base)[mode], count({ show: mode }), `${name} ${mode} show count`);
          assert.ok(showCounts(rows, section, base)[mode] <= all, `${name} ${mode}: Everything is the largest`);
          const narrows = [""].concat(narrowOptions(rows, section, { ...base, show: mode }).map((o) => o.value));
          if (section === "objectPermissions") narrows.push(VIEW_ONLY);
          for (const narrow of narrows) {
            assert.ok(showCounts(rows, section, { ...base, narrow })[mode] <= showCounts(rows, section, { ...base, narrow }).all, `${name} ${mode} ${narrow}: all >= choice`);
            const opts = narrowOptions(rows, section, { ...base, show: mode, narrow });
            for (const o of opts) {
              assert.equal(o.count, count({ show: mode, narrow: o.value }), `${name} ${mode} option ${o.value}`);
              if (o.value === VIEW_ONLY) sawViewOnly += o.count;
            }
          }
        }
      }
    }
    assert.ok(sawViewOnly > 0, "the View All option was counted somewhere");
    // the case from the page: See every record
    const v = narrowOptions(crafted, "objectPermissions", { show: "all", narrow: VIEW_ONLY }).find((o) => o.value === VIEW_ONLY);
    assert.equal(v.count, 5, "O1, O3, O5, O6, O7 have a group with View All and not Modify All");
    assert.equal(showCounts(crafted, "objectPermissions", { narrow: VIEW_ONLY }).same, 1);
    assert.ok(!filterRows(crafted, { section: "objectPermissions", show: "diff", narrow: VIEW_ONLY }).some((r) => r.key === "O2"), "a group that has Modify All is not view only");
    // without it as the narrowing, it is not a choice
    assert.ok(!narrowOptions(crafted, "objectPermissions", { show: "all" }).some((o) => o.value === VIEW_ONLY));
  });

  await test("CSV: All differences leaves the Summary out and has as many rows as the report", () => {
    for (const res of [R, BIG]) {
      const csv = toRows(res, null, { show: "diff", summary: false }).slice(1);
      assert.ok(!csv.some((r) => r[0] === "Summary"));
      assert.equal(csv.length, reportModel(res).differences);
      assert.ok(toRows(res).slice(1).some((r) => r[0] === "Summary"), "Everything still has the Summary");
    }
    assert.ok(/show: "diff", summary: false/.test(src("compare-groups.js")), "the page asks for it");
  });

  await test("notes: a group that is not Updated gets one warning each; none for Updated; unknown status is not invented", () => {
    const warns = (res) => res.highlights.filter((h) => h.kind === "note" && h.level === "warn").map((h) => h.text);
    assert.equal(warns(compareSnapshots(SA, SB)).filter((t) => /finished updating/.test(t)).length, 0 + (SA.psg.status !== "Updated") + (SB.psg.status !== "Updated"));
    const a = structuredClone(SA), b = structuredClone(SB);
    a.psg.status = "Outdated"; b.psg.status = "Failed";
    a.warnings = ["Not up to date (Outdated). In Setup, open this group and wait for its status to say Updated. Its permissions may not match its permission sets yet.", "Other"];
    const res = compareSnapshots(a, b);
    const w = warns(res);
    const mine = w.filter((t) => /finished updating/.test(t));
    assert.equal(mine.length, 2);
    assert.ok(mine[0].startsWith(`${a.psg.label}: Salesforce has not finished updating this group (status: Outdated)`));
    assert.ok(mine[1].includes("(status: Failed)") && mine[1].includes("compare again."));
    assert.ok(!w.some((t) => /Not up to date/.test(t)), "an older read's own warning is not repeated");
    assert.ok(w.some((t) => t.endsWith("Other")));
    assert.deepEqual(reportModel(res).warnings.filter((t) => /finished updating/.test(t)), mine, "the report's warning box has them");
    const c = structuredClone(SA); delete c.psg.status;
    const cn = warns(compareSnapshots(c, SB));
    assert.ok(!cn.some((t) => /has not finished updating/.test(t) && t.startsWith(`${c.psg.label}:`)), "no claim when the status is missing");
    assert.ok(cn.includes(`${c.psg.label}: the saved file does not say whether Salesforce had finished updating this group, so what is shown for it may be out of date. To be sure, read the group again from its org, then compare.`));
    for (const blank of ["", "  ", null]) {
      const d = structuredClone(SA); d.psg.status = blank;
      assert.ok(warns(compareSnapshots(d, SB)).some((t) => t.includes("does not say whether Salesforce had finished updating")), JSON.stringify(blank));
    }
  });

  await test("notes: a group really read with Outdated, Updating or Failed gives ONE status note, and other warnings stay", async () => {
    const AGG = "0PSAGG000000001AAA", MUTE = "0PSMUTE00000001AAA";
    const fields = [{ name: "PermissionsP001", label: "Perm 1", type: "boolean" }, { name: "Name", label: "Name", type: "string" }];
    const ops = ["Read", "Edit"].map((f) => ({ name: `Permissions${f}`, label: f, type: "boolean" }));
    const routes = (status) => ({
      describe: (s) => ({ fields: s === "PermissionSet" ? fields : s === "ObjectPermissions" ? ops : [] }),
      query: [
        [/FROM PermissionSetGroup WHERE Id/, () => [{ Id: "0PG1", DeveloperName: "Sales", MasterLabel: "Sales", NamespacePrefix: null, Description: "d", Status: status }]],
        [/FROM PermissionSet WHERE PermissionSetGroupId/, () => [{ Id: AGG, Type: "Group" }]],
        [/FROM PermissionSetGroupComponent/, () => [{ PermissionSetId: "0PSC1" }, { PermissionSetId: MUTE }]],
        [/FROM PermissionSet WHERE Id IN/, () => [
          { Id: "0PSC1", Name: "Core", Label: "Core", Type: "Regular", NamespacePrefix: null, LicenseId: "100LIC" },
          { Id: MUTE, Name: "Sales_Muting", Label: "Sales Muting", Type: "Muting", NamespacePrefix: null, LicenseId: null },
        ]],
        [/FROM UserLicense/, () => [{ Id: "100LIC", Name: "Salesforce" }]],
        [/FROM PermissionSetLicense/, () => []],
        [/FROM PermissionSet WHERE Id = /, (q) => [{ Id: q.includes(MUTE) ? MUTE : AGG, ...(q.includes(MUTE) ? {} : { PermissionsP001: true }) }]],
        [/FROM ObjectPermissions/, () => []],
        [/FROM FieldPermissions/, () => []],
        [/FROM SetupEntityAccess/, () => []],
        [/FROM PermissionSetTabSetting/, () => []],
        [/SELECT COUNT\(\) FROM PermissionSetAssignment .*IsActive/, () => Object.assign([], { totalSize: 7 })],
        [/SELECT COUNT\(\) FROM PermissionSetAssignment/, () => Object.assign([], { totalSize: 9 })],
      ],
    });
    const fetchFor = (r) => async (url) => {
      const u = new URL(url);
      let body;
      if (u.pathname === "/services/data/") body = ["67.0"].map((v) => ({ version: v, label: v, url: `/services/data/v${v}` }));
      else if (u.pathname.endsWith("/describe/")) body = r.describe(u.pathname.split("/").at(-3));
      else if (u.pathname.includes("/query")) {
        const q = u.searchParams.get("q");
        const route = r.query.find(([re]) => re.test(q));
        if (!route) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: `no route for ${q}`, errorCode: "TEST" }]) };
        const recs = route[1](q);
        body = { done: true, totalSize: recs.totalSize ?? recs.length, records: Array.isArray(recs) ? recs : [] };
      } else throw new Error(`unexpected url ${url}`);
      return { ok: true, status: 200, text: async () => JSON.stringify(body) };
    };
    const { SfApi } = await import("../shared/sfconn.js");
    const { takeSnapshot } = await import("../tools/compare-groups/compare-groups-read.js");
    const read = (status) => takeSnapshot(new SfApi({ apiHost: "acme.my.salesforce.com", sessionId: "S", fetchImpl: fetchFor(routes(status)) }), "0PG1");
    const statusNotes = (res) => res.highlights.filter((h) => h.kind === "note" && h.level === "warn" && /Outdated|Updating|Failed|not finished updating|Not up to date/.test(h.text)).map((h) => h.text);
    for (const status of ["Outdated", "Updating", "Failed"]) {
      const s = await read(status);
      assert.equal(s.psg.status, status);
      assert.ok(s.warnings.length >= 1, "the reader warns");
      const ok = await read("Updated");
      const res = compareSnapshots(s, ok);
      const notes = statusNotes(res);
      assert.equal(notes.length, 1, `${status}: ${JSON.stringify(notes)}`);
      assert.ok(notes[0].includes(`(status: ${status})`));
      // any other warning the reader made still comes through
      const extra = structuredClone(s); extra.warnings.push("Could not read something.");
      assert.ok(compareSnapshots(extra, ok).highlights.some((h) => h.text.includes(": Could not read something.")));
    }
  });

  await test("report: powerful list puts a colon after the name; only the extra object rights are bold", () => {
    const m = reportModel(BIG);
    const html = serializeNode(buildReport(fakeDoc, m));
    assert.ok(/<b>Change every record:<\/b> Modify All on /.test(html));
    assert.ok(/<b>[^<]*:<\/b> /.test(html));
    const row = m.areas.find((x) => x.key === "objectPermissions").parts[0].groups[0].rows.find((r) => r.cells.some((c) => c.parts));
    const cell = row.cells.find((c) => c.parts);
    assert.equal(cell.parts.map((p) => p.text).join(""), cell.text);
    assert.ok(cell.parts.some((p) => p.bold), "the extra rights are bold");
    assert.ok(/<td class="r-[ab] r-parts">/.test(html) && /<td class="r-[ab] r-parts">[^]*?<b>[A-Z]/.test(html));
    assert.ok(!cell.parts.some((p) => p.bold && p.text === ", "), "separators are not bold");
    assert.ok(REPORT_CSS.includes("td.r-parts { font-weight: 400; }"));
  });
  // ---------- last corrections (issue 160) ----------

  const verdictOf = (res) => res.highlights.find((h) => h.kind === "verdict");

  await test("status: a saved file with no status says it was not recorded; known statuses keep their words; live callers still say unknown", () => {
    for (const st of [undefined, null, "", "   "]) {
      const b = structuredClone(SA);
      b.psg.status = st;
      const res = compareSnapshots(SA, b);
      assert.equal(res.sections.overview.find((r) => r.key === "Status").b, "Not recorded in the saved file", String(st));
      const m = reportModel(res);
      assert.equal(m.sides[1].status, "Not recorded in the saved file");
      assert.ok(!/recalculating|unknown/.test(m.sides[1].status));
    }
    const o = structuredClone(SA);
    o.psg.status = "Outdated";
    const m = reportModel(compareSnapshots(SA, o));
    assert.equal(m.sides[0].status, "Up to date");
    assert.ok(m.sides[1].status.startsWith("Not up to date (Outdated). Salesforce may still be recalculating it"));
    assert.ok(groupStatus(null).startsWith("Not up to date (unknown)"), "the live group list and reader keep their words");
    assert.equal(groupStatus(null, { saved: true }), "Not recorded in the saved file");
  });

  await test("verdict: same access but set up differently says how many; only What's inside differing says so; identical keeps the old sentence", () => {
    assert.equal(verdictOf(compareSnapshots(SA, structuredClone(SA))).text, "Both groups have exactly the same access.");
    assert.equal(verdictOf(compareSnapshots(SA, structuredClone(SA))).level, "good");
    const b = structuredClone(SA);
    b.tabSettings.NewTab__c = "Hidden"; // Hidden against no setting: extra for neither
    const one = compareSnapshots(SA, b);
    assert.equal(givesCounts(one.sections).a + givesCounts(one.sections).b, 0);
    assert.equal(verdictOf(one).text, "Both groups give the same access, but 1 thing is set up differently.");
    assert.equal(verdictOf(one).level, "info");
    b.tabSettings.OtherTab__c = "Hidden";
    assert.equal(verdictOf(compareSnapshots(SA, b)).text, "Both groups give the same access, but 2 things are set up differently.");
    // only What's inside: another permission set that adds no access
    const c = structuredClone(SA);
    c.components.push({ id: "0PSExtra000000000", name: "Extra_Empty", label: "Extra Empty", type: "Regular", isMuting: false, licence: "Salesforce", description: null });
    const inside = compareSnapshots(SA, c);
    assert.equal(verdictOf(inside).text, "Both groups give the same access, but they are built from different permission sets or muting.");
    // summary rows (name, users) never count
    const d = structuredClone(SA);
    d.psg.label = "Other name";
    d.assignments = { active: 1, total: 2 };
    assert.equal(verdictOf(compareSnapshots(SA, d)).text, "Both groups have exactly the same access.");
    // the report says the same sentence
    assert.equal(reportModel(one).verdict.text, verdictOf(one).text);
    // groups that really differ keep their sentences
    assert.ok(/ has everything | doesn't\./.test(verdictOf(R).text));
  });

  await test("search on the Summary tab also matches the values of both groups; other tabs match names only", () => {
    const rows = R.sections.overview;
    const found = (q) => filterRows(rows, { section: "overview", search: q }).map((r) => r.key);
    assert.ok(found("sales").includes("Name"), "searching sales finds the Name row");
    assert.ok(found("Sales Manager").includes("Name"));
    assert.ok(found("Day-to-day").includes("Description"));
    assert.deepEqual(found("zzzz"), []);
    assert.ok(found("users").includes("Users assigned"), "row names still match");
    assert.equal(showCounts(rows, "overview", { search: "sales" }).all, found("sales").length);
    // another tab: a value alone does not match
    const perms = R.sections.userPermissions;
    assert.equal(filterRows(perms, { section: "userPermissions", show: "all", search: "Yes" }).length, 0);
  });

  await test("menus: a download gives focus back to its menu button before the temporary link is clicked; printing too; print keeps headings with the table", () => {
    const js = src("compare-groups.js");
    const fn = js.slice(js.indexOf("function download("), js.indexOf("const safe ="));
    assert.ok(fn.indexOf("closeMenus({ focus: true })") > -1 && fn.indexOf("closeMenus({ focus: true })") < fn.indexOf("a.click()"), "focus is set before a.click() closes the menus without it");
    const pr = js.slice(js.indexOf("async function printReport"), js.indexOf("function saveReportFile"));
    assert.ok(/closeMenus\(\{ focus: true \}\)/.test(pr) && /\$\("summary", \$\("\.report-menu"\)\)\.focus\(\)/.test(pr), "after printing, focus goes back to Export report");
    assert.ok(/@media print[^]*\.report h2, \.report h3, \.report p\.r-small \{ break-after: avoid/.test(REPORT_CSS), "headings and intro stay with the table");
    assert.ok(/@media print[^]*\.report p \{ break-inside: avoid/.test(REPORT_CSS), "an intro paragraph is never split across two pages, so the heading, sub-heading and intro move together");
  });
}

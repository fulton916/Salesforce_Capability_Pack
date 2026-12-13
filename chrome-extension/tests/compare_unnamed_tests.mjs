// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for issue 186: setup items that cannot be named are kept by Id, and Ids differ between orgs, so a comparison
// across two orgs (two live orgs, or a saved file from another org) leaves them out and says how many; one org compares them by Id.
// Called from run_tests.mjs with its shared `test` function. Everything here is made up.
import assert from "node:assert/strict";

import { compareSnapshots, toRows, reportModel, realWarnings, unnamedNotes, unnamedCounts, orgRelation } from "../tools/compare-groups/compare-groups-logic.js";
import { oneGroup, oneNotes } from "../tools/compare-groups/compare-groups-one-logic.js";

const named = (type, typeLabel, name) => [`${type}|${name}`, { type, typeLabel, name, label: null }];
const byId = (type, typeLabel, id) => [`${type}|${id}`, { type, typeLabel, name: id, label: null, byId: true }];

/** A made-up group with some named setup items and some kept by Id. `ids` are the Ids of the unnamed apps and connected apps. */
function snap(orgId, { apps = [], conn = [], cps = [], warnings = [] } = {}) {
  return {
    schema: "sf-psg-snapshot/5", kind: "profile", apiVersion: "68.0",
    org: { id: orgId, name: `Org ${orgId}` },
    psg: { label: "Admin", developerName: "Admin" },
    components: [], muting: null, assignments: { total: 1, active: 1 },
    userPermissions: {}, objectPermissions: {}, fieldPermissions: {}, tabSettings: {},
    setupAccess: Object.fromEntries([
      named("TabSet", "App", "standard__Sales"),
      ...apps.map((i) => byId("TabSet", "App", i)),
      ...conn.map((i) => byId("ConnectedApplication", "Connected app", i)),
      ...cps.map((i) => byId("CustomPermission", "Custom permission", i)),
    ]),
    warnings,
  };
}

const allRows = (r) => ["setupAccess", "customPermissions"].flatMap((k) => r.sections[k]);

export async function run(test) {
  await test("unnamed items: two different orgs leave them out of the rows, the counts and the CSV; the note says how many per side and kind", () => {
    const a = snap("00D000000000001", { apps: ["02uA00000000001", "02uA00000000002", "02uA00000000003"], conn: ["0H4A00000000001"], cps: ["0CPA00000000001"] });
    const b = snap("00D000000000002", { apps: ["02uB00000000001", "02uB00000000002"] });
    const r = compareSnapshots(a, b);
    assert.deepEqual(allRows(r).map((x) => x.key), ["standard__Sales"], "only the named app is a row, and it is the same");
    assert.equal(r.gives.a + r.gives.b, 0);
    assert.ok(!r.highlights.some((h) => h.level === "warn"), "no 'may be incomplete' alert for items that only have an Id");
    const notes = r.highlights.filter((h) => h.kind === "note").map((h) => h.text);
    assert.ok(notes.includes("3 apps in Admin (Org 00D000000000001) and 2 in Admin (Org 00D000000000002) could not be named, so they were not compared."), notes.join("\n"));
    assert.ok(notes.includes("1 connected app in Admin (Org 00D000000000001) could not be named, so it was not compared."), notes.join("\n"));
    assert.ok(notes.includes("1 custom permission in Admin (Org 00D000000000001) could not be named, so it was not compared."), notes.join("\n"));
    // exports agree with the page: no row with a "Name not available" label anywhere
    const csv = toRows(r, null, { show: "all", summary: false }).map((x) => JSON.stringify(x)).join("\n");
    assert.ok(!/Name not available|02uA0|02uB0|0H4A0|0CPA0/.test(csv));
    const model = reportModel(r, { now: new Date("2026-01-01T00:00:00Z"), timeZone: "UTC", fromFile: false });
    assert.ok(model.notes.some((n) => /could not be named, so they were not compared/.test(typeof n === "string" ? n : n.text)), JSON.stringify(model.notes));
    assert.ok(!JSON.stringify(model).includes("02uA0"));
  });

  await test("unnamed items: the side names in the note are the short names when the labels differ", () => {
    const a = snap("00D000000000001", { apps: ["02uA00000000001"] });
    a.psg = { label: "Admin A", developerName: "Admin" };
    const b = snap("00D000000000002", { apps: ["02uB00000000001", "02uB00000000002"] });
    b.psg = { label: "Admin B", developerName: "Admin" };
    const notes = compareSnapshots(a, b).highlights.filter((h) => h.kind === "note").map((h) => h.text);
    assert.ok(notes.includes("1 app in Admin A and 2 in Admin B could not be named, so they were not compared."), notes.join("\n"));
  });

  await test("unnamed items: in one org (same org Id, a live pair or a file from the same org) they are compared by Id, with no incomplete warning", () => {
    const a = snap("00D000000000001", { apps: ["02uA00000000001", "02uA00000000002"] });
    const b = snap("00D000000000001", { apps: ["02uA00000000002", "02uA00000000003"] });
    assert.equal(orgRelation(a, b), "same");
    const r = compareSnapshots(a, b);
    const rows = allRows(r).filter((x) => x.sKey.startsWith("TabSet|02u"));
    assert.deepEqual(rows.map((x) => [x.sKey.slice(7), x.status]).sort(), [["02uA00000000001", "onlyA"], ["02uA00000000002", "same"], ["02uA00000000003", "onlyB"]]);
    assert.ok(!r.highlights.some((h) => h.level === "warn"));
    const notes = r.highlights.filter((h) => h.kind === "note").map((h) => h.text);
    assert.ok(notes.some((t) => /^2 apps in Admin \(first profile\) and 2 in Admin \(second profile\) could not be named, so they are compared by Id \(the same org gives the same Ids\)\.$/.test(t)), notes.join("\n"));
    assert.equal(r.gives.a, 1);
    assert.equal(r.gives.b, 1);
  });

  await test("unnamed items: an 18-character and a 15-character org Id of the same org are the same org", () => {
    assert.equal(orgRelation({ org: { id: "00D000000000001AAA" } }, { org: { id: "00D000000000001" } }), "same");
    assert.equal(orgRelation({ org: { id: "00D000000000001" } }, { org: { id: "00D000000000002" } }), "different");
  });

  await test("unnamed items: when an org is not recorded they are compared by Id and the note says they may show as false differences", () => {
    const a = snap("00D000000000001", { apps: ["02uA00000000001"] });
    const b = snap(null, { apps: ["02uB00000000001"] });
    b.org = null;
    assert.equal(orgRelation(a, b), "unknown");
    const r = compareSnapshots(a, b);
    assert.equal(r.gives.a, 1);
    const notes = r.highlights.filter((h) => h.kind === "note" && /could not be named/.test(h.text));
    assert.equal(notes.length, 1);
    assert.match(notes[0].text, /compared by Id\. If the two come from different orgs, these can show as differences that are not real\./);
    assert.equal(notes[0].level, "info");
  });

  await test("unnamed items: a saved file from another org (one side live, one side a file) is the cross-org case, in either order", () => {
    const live = snap("00D000000000001", { apps: ["02uA00000000001"] });
    const file = snap("00D000000000009", { apps: ["02uF00000000001"] });
    for (const [x, y] of [[live, file], [file, live]]) {
      const r = compareSnapshots(x, y);
      assert.deepEqual(allRows(r).map((row) => row.key), ["standard__Sales"]);
      assert.equal(r.gives.a + r.gives.b, 0);
    }
  });

  await test("unnamed items: items that WERE named still compare across orgs, by API name", () => {
    const a = snap("00D000000000001", { apps: ["02uA00000000001"] });
    const b = snap("00D000000000002");
    a.setupAccess["TabSet|acme__Quotes"] = { type: "TabSet", typeLabel: "App", name: "acme__Quotes", label: "Quotes" };
    const rows = compareSnapshots(a, b).sections.setupAccess;
    assert.deepEqual(rows.map((r) => [r.key, r.status]).sort(), [["acme__Quotes", "onlyA"], ["standard__Sales", "same"]]);
  });

  await test("unnamed items: what muting removes and cannot be named is left out across orgs too", () => {
    const mk = (org, id) => {
      const s = snap(org);
      s.muting = { name: "M", label: "M", effective: { setupAccess: Object.fromEntries([byId("TabSet", "App", id), named("TabSet", "App", "standard__Sales")]) } };
      return s;
    };
    const across = compareSnapshots(mk("00D000000000001", "02uA00000000001"), mk("00D000000000002", "02uB00000000001"));
    assert.deepEqual(across.sections.components.filter((r) => r.part === "muted").map((r) => r.key), ["standard__Sales"]);
    assert.deepEqual(unnamedCounts(mk("00D000000000001", "02uA00000000001")), { App: 1 });
    const same = compareSnapshots(mk("00D000000000001", "02uA00000000001"), mk("00D000000000001", "02uB00000000001"));
    assert.equal(same.sections.components.filter((r) => r.part === "muted").length, 3);
  });

  await test("unnamed items: a name read that FAILED is still a warning (with the incomplete sentence); a plain 'could not be named' is not", () => {
    const failed = "Could not read the names of 2 apps (Salesforce said no), so they are listed by Id.";
    const a = snap("00D000000000001", { apps: ["02uA00000000001", "02uA00000000002"], warnings: [failed] });
    const b = snap("00D000000000002");
    const r = compareSnapshots(a, b);
    const warns = r.highlights.filter((h) => h.level === "warn").map((h) => h.text);
    assert.equal(warns.length, 1);
    assert.ok(warns[0].endsWith(`${failed} These results may be incomplete. Try Compare again.`), warns[0]);
    // the failed items are still left out across orgs
    assert.deepEqual(allRows(r).map((x) => x.key), ["standard__Sales"]);
    assert.ok(oneNotes(a).some((n) => n.level === "warn" && /Salesforce said no/.test(n.text)));
  });

  await test("unnamed items: an older saved file's 'listed by Id' warning is not a warning any more, unless it carries an error", () => {
    const old1 = "3 apps could not be named in this org, so they are listed by Id, which differs between orgs.";
    const old2 = "2 external credential principals could not be named in this org, so they are listed by Id, which differs between orgs. (this tool does not read names for this kind of item)";
    const old3 = "3 apps could not be named in this org, so they are listed by Id, which differs between orgs. (Salesforce said no)";
    const s = snap("00D000000000001", { warnings: [old1, old2, old3, "Not up to date: x", "Could not read something."] });
    assert.deepEqual(realWarnings(s), [old3, "Could not read something."]);
    assert.deepEqual(oneNotes(s).filter((n) => n.level === "warn" && /listed by Id|Could not/.test(n.text)).map((n) => n.text.split(" These")[0]), [old3, "Could not read something."]);
  });

  await test("unnamed items: single view still lists them (by Id) and says so once, as information", () => {
    const s = snap("00D000000000001", { apps: ["02uA00000000001", "02uA00000000002"], conn: ["0H4A00000000001"] });
    const g = oneGroup(s);
    const rows = g.sections.setupAccess.map((r) => r.label);
    assert.equal(rows.filter((l) => /^Name not available \(Id /.test(l)).length, 3);
    const info = g.notes.filter((n) => /could not be named/.test(n.text));
    assert.deepEqual(info.map((n) => [n.level, n.text]), [
      ["info", "2 apps could not be named, so they are shown by Id."],
      ["info", "1 connected app could not be named, so it is shown by Id."],
    ]);
  });

  await test("unnamed items: unnamedNotes words one side, two sides and zero on one side", () => {
    const a = snap("1", { apps: ["x1"] });
    const b = snap("2");
    assert.deepEqual(unnamedNotes("different", [[a, "A"], [b, "B"]]).map((n) => n.text), ["1 app in A could not be named, so it was not compared."]);
    assert.deepEqual(unnamedNotes("different", [[b, "A"], [a, "B"]]).map((n) => n.text), ["1 app in B could not be named, so it was not compared."]);
    assert.deepEqual(unnamedNotes("different", [[b, "A"], [b, "B"]]), []);
  });
}

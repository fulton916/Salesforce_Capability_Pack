// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "What changed recently, with package.xml". Called from run_tests.mjs with its shared `test` function.
// Every name, person and Id here is made up.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import { TYPES, NOT_COVERED, UNNAMED_OBJECT_COMMAND, UNNAMED_OBJECT_GROUP_NOTE, buildComponent, nsName, isObjectId, typeById } from "../tools/recent-changes/recent-changes-types.js";
import { readChanges, buildQuery, buildWhere, soqlDate } from "../tools/recent-changes/recent-changes-read.js";
import {
  PERIODS, periodBounds, filterComponents, groupComponents, packageXml, xmlEscape, setTicks, allTicked, tickedComponents, tickable, whyNotTickable, key, INSTALLED_WHY,
  coverage, coverageLine, emptyText, statusLine, tickSummary, pageOrder, csvRows, csvText, ticketText, LIMITS, UNKNOWN_WHO_GROUP, formatLocal, formatUtc,
} from "../tools/recent-changes/recent-changes-logic.js";
import { demoComponents, demoKinds, demoRead, DEMO_USERS } from "../tools/recent-changes/recent-changes-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");
const NOW = new Date("2026-12-11T12:00:00Z");

// ---------- a fake org: records for each kind, answers only reads ----------

/** The context buildComponent needs, from plain tables. */
const ctxOf = ({ orgNs = "", objects = {}, folders = {}, hidden = [] } = {}) => ({
  orgNs,
  folderHidden: (id) => hidden.includes(id),
  objectApi: (id) => objects[String(id).slice(0, 15)]?.api || "",
  objectLabel: (id) => objects[String(id).slice(0, 15)]?.label || "",
  fieldLabel: () => "",
  folder: (id) => folders[id],
});
const spec = (id) => typeById(id);
const build = (id, rec, c = ctxOf()) => buildComponent(spec(id), rec, c);

/** A fake SfApi: `rows` maps a kind's object name to its records; every request is logged; nothing but reads exists. */
function fakeApi({ rows = {}, versions = ["66.0", "68.0", "67.0"], fail = {}, fullNames = {}, objects = {}, folders = {}, orgNs = "", totalShort = {}, describe = {}, globalNames = ["Account", "Case", "ZZ_Invoice__c"] } = {}) {
  const log = [];
  const api = {
    apiVersion: "67.0", calls: 0, log,
    async get(p) {
      log.push({ kind: "get", path: p });
      if (p === "/services/data/") return versions.map((v) => ({ version: v }));
      throw new Error(`unexpected get ${p}`);
    },
    async describeGlobal() {
      log.push({ kind: "describeGlobal" });
      if (globalNames === null) throw new Error("no list");
      return { sobjects: globalNames.map((name) => ({ name })) };
    },
    async describe(o) {
      log.push({ kind: "describe", object: o });
      if (!describe[o]) throw new Error("no describe");
      return { fields: describe[o] };
    },
    async query(soql, { tooling = false } = {}) {
      log.push({ kind: "query", soql, tooling, version: api.apiVersion });
      if (/FROM Organization/.test(soql)) return { records: [{ NamespacePrefix: orgNs || null }], totalSize: 1 };
      const full = /^SELECT FullName FROM (\w+) WHERE Id = '([^']+)'/.exec(soql);
      if (full) {
        const fn = fullNames[full[2]];
        if (fn instanceof Error) throw fn;
        return { records: fn ? [{ FullName: fn }] : [], totalSize: fn ? 1 : 0 };
      }
      if (/FROM EntityDefinition/.test(soql)) {
        const ids = [...soql.matchAll(/'([^']+)'/g)].map((m) => m[1]);
        const recs = ids.filter((i) => objects[i]).map((i) => ({ DurableId: i, QualifiedApiName: objects[i].api, Label: objects[i].label }));
        return { records: recs, totalSize: recs.length };
      }
      if (/FROM Folder/.test(soql)) {
        const ids = [...soql.matchAll(/'([^']+)'/g)].map((m) => m[1]);
        const recs = ids.filter((i) => folders[i]).map((i) => ({ Id: i, DeveloperName: folders[i].dev, ParentId: folders[i].parent || null, AccessType: folders[i].access || "Shared", NamespacePrefix: folders[i].ns || null }));
        return { records: recs, totalSize: recs.length };
      }
      const m = /FROM (\w+)/.exec(soql);
      if (fail[m[1]]) throw fail[m[1]];
      const recs = rows[m[1]] || [];
      return { records: recs, totalSize: totalShort[m[1]] ?? recs.length };
    },
  };
  return api;
}

const lm = (daysAgo) => new Date(NOW.getTime() - daysAgo * 86400000).toISOString().replace("Z", "+0000");
const by = (n) => ({ Name: n });

export async function run(test) {
  // ---------- names, one trap at a time ----------

  await test("recent changes: the Find button is top-aligned with the boxes (empty label above it), never bottom-aligned, so the open person list cannot move it", () => {
    const html = read(ext("tools", "recent-changes", "recent-changes.html"));
    const css = read(ext("tools", "recent-changes", "recent-changes.css"));
    assert.match(html, /<div class="field actions">\s*<span class="pick-label" aria-hidden="true">/);
    assert.match(css, /\.readrow, \.filters \{[^}]*align-items:\s*flex-start/);
    assert.ok(!/\.readrow \.actions[^{]*\{[^}]*align-self:\s*flex-end/.test(css), "button is not bottom-aligned to the row");
  });

  await test("recent changes: the person list floats over the content (absolute, full width, above) so it never moves the Find button; the button field has no indent", () => {
    const css = read(ext("tools", "recent-changes", "recent-changes.css"));
    const rule = (css.match(/\.readrow \.field\.person \.psg-list \{([^}]*)\}/) || [])[1] || "";
    assert.match(rule, /position:\s*absolute/);
    assert.match(rule, /top:\s*100%/);
    assert.match(rule, /left:\s*0/);
    assert.match(rule, /right:\s*0/);
    assert.match(rule, /z-index:\s*\d+/);
    assert.match(rule, /background:\s*var\(--panel\)/);
    assert.match(rule, /border:\s*1px solid var\(--line\)/);
    assert.match(css, /\.readrow \.field\.actions \{[^}]*padding:\s*0/);
  });

  await test("recent changes: a field on a custom object is named Object.Field__c with the object's API name, not its Id", () => {
    const ctx = ctxOf({ objects: { "01Ixx0000000001": { api: "ZZ_Invoice__c", label: "Invoice" } } });
    assert.ok(isObjectId("01Ixx0000000001AAA") && isObjectId("01Ixx0000000001"));
    assert.ok(!isObjectId("Account") && !isObjectId("CollaborationGroup"), "an object name is not an Id");
    const viaId = build("customField", { Id: "00N1", DeveloperName: "Region", TableEnumOrId: "01Ixx0000000001AAA", EntityDefinition: null, NamespacePrefix: null }, ctx);
    assert.equal(viaId.member, "ZZ_Invoice__c.Region__c");
    assert.equal(viaId.object, "ZZ_Invoice__c");
    const viaName = build("customField", { Id: "00N2", DeveloperName: "Phone2", TableEnumOrId: "Account", EntityDefinition: { QualifiedApiName: "Account" } }, ctx);
    assert.equal(viaName.member, "Account.Phone2__c");
    const lost = build("customField", { Id: "00N3", DeveloperName: "Gone", TableEnumOrId: "01Iyy0000000009AAA", EntityDefinition: null }, ctx);
    assert.equal(lost.member, null);
    assert.match(lost.why, /object/i, "an object that cannot be named gives no member and says why");
  });

  await test("recent changes: a deleted field (renamed with _del), a field set of an object that cannot be customized and an object Salesforce makes are never offered", () => {
    const f = (dev, obj = "Account") => build("customField", { Id: "00N1", DeveloperName: dev, TableEnumOrId: obj, EntityDefinition: { QualifiedApiName: obj } });
    assert.equal(f("Phone2").member, "Account.Phone2__c");
    for (const dev of ["Search_Term_TXT_del", "Search_Term_TXT_del1", "Test_del12"]) {
      assert.equal(f(dev).member, null, dev);
      assert.match(f(dev).why, /deleted field/);
    }
    assert.equal(f("Model_deluxe").member, "Account.Model_deluxe__c", "a name that only contains del is a field");
    assert.equal(f("Probability", "Opportunity__hd").member, null);
    assert.match(f("Probability", "Opportunity__hd").why, /history data/);
    const fs = (customizable) => build("fieldSet", { DeveloperName: "BT_Login", MasterLabel: "BT", EntityDefinition: { QualifiedApiName: "LoginHistory", IsCustomizable: customizable } });
    assert.equal(fs(true).member, "LoginHistory.BT_Login");
    assert.equal(fs(false).member, null);
    assert.match(fs(false).why, /cannot be customized/);
  });

  await test("recent changes: validation rules, record types and workflow items are Object.Name; a namespace goes before the name", () => {
    assert.equal(build("validationRule", { ValidationName: "Needs_Phone", EntityDefinition: { QualifiedApiName: "Account" } }).member, "Account.Needs_Phone");
    assert.equal(build("recordType", { Id: "012", Name: "Support Case", DeveloperName: "Support_Case", SobjectType: "Case" }).member, "Case.Support_Case");
    assert.equal(build("workflowAlert", { DeveloperName: "Big_Deal_Email", Description: "Big deal", EntityDefinition: { QualifiedApiName: "Opportunity" } }).member, "Opportunity.Big_Deal_Email");
    const ns = build("validationRule", { ValidationName: "Check", NamespacePrefix: "acme", EntityDefinition: { QualifiedApiName: "Account" } }, ctxOf({ orgNs: "" }));
    assert.equal(ns.member, "Account.acme__Check");
    assert.equal(nsName("acme", "X"), "acme__X");
    assert.equal(nsName("", "X"), "X");
  });

  await test("recent changes: workflow field updates, tasks and outbound messages, profiles and tabs without a name ask Salesforce for the exact name", () => {
    for (const [id, rec] of [
      ["workflowFieldUpdate", { Name: "Changes the case priority to high.", EntityDefinition: { QualifiedApiName: "Case" } }],
      ["workflowTask", { Subject: "Call back", EntityDefinition: { QualifiedApiName: "Case" } }],
      ["workflowOutbound", { Name: "Sync", EntityDefinition: { QualifiedApiName: "Case" } }],
      ["workflowRule", { Name: "Big deal", TableEnumOrId: "Opportunity" }],
      ["profile", { Name: "System Administrator" }],
      ["customTab", { DeveloperName: null, MasterLabel: "Invoices" }],
    ]) {
      const b = build(id, rec);
      assert.equal(b.member, null, id);
      assert.equal(b.needsFullName, true, `${id} must read the exact name, never build a guess`);
    }
    assert.equal(build("customTab", { DeveloperName: "Welcome", NamespacePrefix: "acme", MasterLabel: "W" }).member, "acme__Welcome");
  });

  await test("recent changes: a layout is Object-Layout name; a special character, a missing object or a missing name never gets a guessed member", () => {
    const plain = build("layout", { Name: "Account Layout", EntityDefinition: { QualifiedApiName: "Account" }, TableEnumOrId: "Account" });
    assert.equal(plain.member, "Account-Account Layout");
    const parens = build("layout", { Name: "Case (Support) Layout", EntityDefinition: { QualifiedApiName: "Case" }, TableEnumOrId: "Case" });
    assert.equal(parens.member, null, "brackets are encoded by Salesforce: not guessed");
    assert.equal(parens.needsFullName, true);
    const amp = build("layout", { Name: "D&B Company Layout", EntityDefinition: { QualifiedApiName: "DandBCompany" }, TableEnumOrId: "DandBCompany" });
    assert.equal(amp.needsFullName, true);
    const noObject = build("layout", { Name: "Close Case Layout", EntityDefinition: null, TableEnumOrId: "CaseClose" });
    assert.equal(noObject.member, null);
    assert.equal(noObject.needsFullName, true, "a layout of an object this page cannot name is not refused: Salesforce is asked, and answers only for a layout a retrieve can give");
    assert.equal(noObject.why, "");
    const asked = build("layout", { Name: "Global Layout", EntityDefinition: null, TableEnumOrId: "Global" }, Object.assign(ctxOf(), { objectInOrg: () => false }));
    assert.equal(asked.needsFullName, true, "the object list not holding Global does not refuse it");
    const approval = build("layout", { Name: "Approval Page Layout: Review 04axx000000001X", EntityDefinition: { QualifiedApiName: "Account" }, TableEnumOrId: "Account" });
    assert.equal(approval.member, null);
    assert.equal(approval.needsFullName, false);
    assert.match(approval.why, /approval process made this layout/);
    const gone = ctxOf();
    gone.objectInOrg = (n) => n === "Account";
    const field = (obj) => build("customField", { Id: "00N9", DeveloperName: "Orig", TableEnumOrId: obj, EntityDefinition: { QualifiedApiName: obj } }, gone);
    assert.equal(field("Account").member, "Account.Orig__c");
    assert.equal(field("Metric").member, null, "a field of an object that is not in the org's list is not offered");
    assert.match(field("Metric").why, /list of objects does not hold the object/);
    assert.ok(!/not turned on/.test(field("Metric").why), "never says what was not read");
    assert.equal(field("Activity").member, "Activity.Orig__c", "Task and Event custom fields are Activity.Name__c in a retrieve; a describe of Activity finds nothing");
    const lay = (obj) => build("layout", { Name: "Web Store Layout", EntityDefinition: { QualifiedApiName: obj }, TableEnumOrId: obj }, gone);
    assert.equal(lay("WebStoreConfig").member, "WebStoreConfig-Web Store Layout", "a layout of an object missing from the object list still comes back in a retrieve");
    gone.objectInOrg = () => undefined;
    assert.match(field("Account").why, /could not be checked/);
    const custom = build("layout", { Name: "Invoice Layout", EntityDefinition: { QualifiedApiName: "ZZ_Invoice__c" }, TableEnumOrId: "01Ixx0000000001" });
    assert.equal(custom.member, "ZZ_Invoice__c-Invoice Layout");
  });

  await test("recent changes: quick actions are global or Object.Name; custom objects only with the endings Salesforce lists", () => {
    assert.equal(build("quickAction", { DeveloperName: "NewTask", SobjectType: "Global" }).member, "NewTask", "a global action has no object in front");
    assert.equal(build("quickAction", { DeveloperName: "NewTask", SobjectType: null }).member, "NewTask");
    assert.equal(build("quickAction", { DeveloperName: "Log_Visit", SobjectType: "Account" }).member, "Account.Log_Visit");
    const objects = { "01Ixx0000000001": { api: "ZZ_Invoice__c", label: "Invoice" }, "01Ixx0000000002": { api: "Opportunity__hd", label: "x" }, "01Ixx0000000003": { api: "Rule__mdt", label: "Rule" } };
    const c = ctxOf({ objects });
    assert.equal(build("customObject", { Id: "01Ixx0000000001AAA", DeveloperName: "ZZ_Invoice" }, c).member, "ZZ_Invoice__c");
    assert.equal(build("customObject", { Id: "01Ixx0000000003AAA", DeveloperName: "Rule" }, c).member, "Rule__mdt");
    const hd = build("customObject", { Id: "01Ixx0000000002AAA", DeveloperName: "Opportunity" }, c);
    assert.equal(hd.member, null);
    assert.match(hd.why, /history data that Salesforce makes itself/);
    const kav = { "01Ixx0000000004": { api: "Knowledge__kav", label: "Knowledge" }, "01Ixx0000000005": { api: "Thing__zzz", label: "Thing" } };
    assert.equal(build("customObject", { Id: "01Ixx0000000004AAA", DeveloperName: "Knowledge" }, ctxOf({ objects: kav })).member, "Knowledge__kav", "a Knowledge article type came back in a retrieve");
    const odd = build("customObject", { Id: "01Ixx0000000005AAA", DeveloperName: "Thing" }, ctxOf({ objects: kav }));
    assert.equal(odd.member, null);
    assert.match(odd.why, /not one this page has compared/, "says what is known, not that Salesforce makes it");
    assert.equal(build("customObject", { Id: "01Ixx0000000009AAA", DeveloperName: "Lost" }, c).member, null, "an object that cannot be looked up gets no member");
  });

  await test("recent changes: email templates, reports and dashboards need their folder; a folder inside a folder is Parent/Folder; a hidden folder is offered with a note; a private one is not", () => {
    const folders = { "00Dxx0000000001": "unfiled$public", "00lxx0000000002": "Sales_Templates", "00lxx0000000003": "Top_Folder/Child_Folder", "005xx0000000004": "private" };
    const ctx = ctxOf({ folders, hidden: ["00lxx0000000003"] });
    const t = (folder) => build("emailTemplate", { DeveloperName: "Welcome", Name: "Welcome", FolderId: folder }, ctx);
    assert.equal(t("00Dxx0000000001").member, "unfiled$public/Welcome");
    assert.equal(t("00lxx0000000002").member, "Sales_Templates/Welcome");
    assert.equal(t("00lxx0000000002").warn, "");
    assert.equal(t("00lxx0000000003").member, "Top_Folder/Child_Folder/Welcome", "a retrieve gave a report in a folder inside a folder under Parent/Folder/Name and not under Folder/Name");
    assert.match(t("00lxx0000000003").warn, /not shared with anyone.*may be left out of the result if you cannot see that folder/);
    assert.match(t("005xx0000000004").why, /private folder/);
    assert.ok(!/never|cannot hold/.test(t("005xx0000000004").why), "says only what was found");
    assert.match(t("00lxx0000000099").why, /look up the folder/, "an unknown folder is not guessed");
    const hid = ctxOf({ folders: { "00lxx0000000005": "Hidden_Reports", "00lxx0000000006": "nameless", "00lxx0000000007": "namespaced" }, hidden: ["00lxx0000000005"] });
    const hidden = build("report", { DeveloperName: "R", Name: "R", OwnerId: "00lxx0000000005" }, hid);
    assert.equal(hidden.member, "Hidden_Reports/R", "a hidden folder is not a reason to refuse: 856 of 891 reports in such folders came back in a retrieve");
    assert.match(hidden.warn, /not shared with anyone/);
    assert.equal(tickable({ ...hidden, type: "report", meta: "Report" }), true);
    assert.match(build("dashboard", { DeveloperName: "D", Title: "D", FolderId: "00lxx0000000005" }, hid).warn, /not shared with anyone/);
    assert.match(build("report", { DeveloperName: "R", Name: "R", OwnerId: "00lxx0000000006" }, hid).why, /no API name/);
    assert.match(build("report", { DeveloperName: "R", Name: "R", OwnerId: "00lxx0000000007" }, hid).why, /folder of an installed package/);
    assert.equal(build("report", { DeveloperName: "Pipeline", Name: "Pipeline", OwnerId: "00lxx0000000002" }, ctx).member, "Sales_Templates/Pipeline");
    assert.equal(build("dashboard", { DeveloperName: "Exec", Title: "Exec", FolderId: "00lxx0000000002" }, ctx).member, "Sales_Templates/Exec");
  });

  await test("recent changes: folders are read with their parents, so a nested folder is named Parent/Folder and a hidden parent counts", async () => {
    const folders = {
      "00lxx0000000010": { dev: "Top", access: "Hidden" },
      "00lxx0000000011": { dev: "Child", parent: "00lxx0000000010", access: "Hidden" },
      "00lxx0000000012": { dev: "Grandchild", parent: "00lxx0000000011", access: "Hidden" },
      "00lxx0000000013": { dev: "Shared_Top", access: "Shared" },
      "00lxx0000000014": { dev: "Pkg_Folder", ns: "acme", access: "Shared" },
      "00lxx0000000015": { dev: "Lonely", parent: "00lxx0000000099", access: "Shared" },
      "00lxx0000000016": { dev: "", access: "Public" },
    };
    const rep = (id, fid) => ({ Id: id, DeveloperName: `R${id}`, Name: id, OwnerId: fid, NamespacePrefix: null, LastModifiedDate: lm(1), LastModifiedBy: by("P") });
    const api = fakeApi({ rows: { Report: ["10", "11", "12", "13", "14", "15", "16"].map((n) => rep(`00Oa${n}`, `00lxx00000000${n}`)) }, folders });
    const res = await readChanges(api, { types: ["report"] });
    const m = Object.fromEntries(res.components.map((c) => [c.id, c]));
    assert.equal(m["00Oa10"].member, "Top/R00Oa10");
    assert.equal(m["00Oa11"].member, "Top/Child/R00Oa11", "one parent");
    assert.equal(m["00Oa12"].member, "Top/Child/Grandchild/R00Oa12", "two parents");
    assert.match(m["00Oa11"].warn, /not shared with anyone/, "a nested folder in a hidden folder");
    assert.equal(m["00Oa13"].member, "Shared_Top/R00Oa13");
    assert.equal(m["00Oa13"].warn, "");
    assert.match(m["00Oa14"].why, /installed package/);
    assert.match(m["00Oa15"].why, /look up the folder/, "a parent that cannot be read is not guessed");
    assert.match(m["00Oa16"].why, /no API name/);
    const folderQueries = api.log.filter((l) => l.kind === "query" && /FROM Folder/.test(l.soql));
    assert.ok(folderQueries.length >= 2 && folderQueries.every((l) => !l.tooling), "parents are read in further steps, with plain reads");
  });

  await test("recent changes: components of installed packages are marked, never ticked; your own namespace and an unknown one are not guessed either", () => {
    const inst = build("apexClass", { Name: "Helper", NamespacePrefix: "acme" }, ctxOf({ orgNs: "" }));
    assert.equal(inst.installed, true);
    assert.equal(inst.member, "acme__Helper");
    assert.equal(tickable({ ...inst, type: "apexClass" }), false, "installed rows are never ticked");
    assert.match(whyNotTickable({ ...inst, type: "apexClass" }), /installed package/);
    const own = build("apexClass", { Name: "Mine", NamespacePrefix: "mine" }, ctxOf({ orgNs: "mine" }));
    assert.equal(own.own, true);
    assert.equal(tickable({ ...own, type: "apexClass" }), false);
    assert.match(whyNotTickable({ ...own, type: "apexClass" }), /your own namespace/);
    const unknown = build("apexClass", { Name: "X", NamespacePrefix: "acme" }, ctxOf({ orgNs: null }));
    assert.equal(unknown.installed, false);
    assert.match(unknown.why, /namespace could not be read/);
    assert.equal(tickable({ ...unknown, type: "apexClass", member: unknown.member }), false, "a name with a namespace is never ticked when the org's own namespace is not known");
    assert.equal(unknown.unsure, true);
  });

  await test("recent changes: every kind has what a package.xml row needs (metadata type, a name, a title)", () => {
    const ids = new Set();
    for (const t of TYPES) {
      assert.ok(t.id && t.label && t.meta && t.from && (t.api === "tooling" || t.api === "data"), t.id);
      assert.ok(!ids.has(t.id), `${t.id} twice`);
      ids.add(t.id);
      assert.equal(typeof t.name, "function", t.id);
    }
    // the 24 kinds named in the brief, plus email templates and Lightning pages
    for (const meta of ["ValidationRule", "CustomField", "ApexClass", "ApexTrigger", "Layout", "CustomObject", "LightningComponentBundle", "AuraDefinitionBundle", "ApexPage", "ApexComponent", "StaticResource", "CustomLabel", "PermissionSet", "PermissionSetGroup", "Profile", "WorkflowRule", "WorkflowAlert", "WorkflowFieldUpdate", "RecordType", "GlobalValueSet", "CustomTab", "CustomApplication", "QuickAction", "Flow", "EmailTemplate", "FlexiPage"]) {
      assert.ok(TYPES.some((t) => t.meta === meta), `${meta} is not read`);
    }
    assert.ok(NOT_COVERED.length >= 3 && NOT_COVERED.every((n) => n.label && n.why), "the page lists what it does not cover");
    assert.equal(typeById("flexiPage").noWho, true, "Lightning pages have no changed-by");
    assert.equal(typeById("permissionSet").where, "IsOwnedByProfile = false AND Type = 'Regular'", "a permission set made for a profile or a group is not a component");
  });

  // ---------- the reads ----------

  await test("recent changes: the query holds the period, the person and the kind's own condition; a kind with no person leaves the person out", () => {
    const from = Date.parse("2026-12-04T10:00:00Z");
    const to = Date.parse("2026-12-11T10:00:00Z");
    assert.equal(soqlDate(from), "2026-12-04T10:00:00Z");
    const apex = buildQuery(spec("apexClass"), { fromMs: from, toMs: to, userId: "005xx000000000AAAA" });
    assert.match(apex, /^SELECT Id, Name, NamespacePrefix, LastModifiedDate, LastModifiedBy\.Name FROM ApexClass WHERE /);
    assert.ok(apex.includes("LastModifiedDate >= 2026-12-04T10:00:00Z") && apex.includes("LastModifiedDate < 2026-12-11T10:00:00Z"));
    assert.ok(apex.includes("LastModifiedById = '005xx000000000AAAA'"));
    const flexi = buildQuery(spec("flexiPage"), { fromMs: from, userId: "005xx000000000AAAA" });
    assert.ok(!flexi.includes("LastModifiedById") && !flexi.includes("LastModifiedBy.Name"), "Lightning pages have neither");
    assert.ok(buildWhere(spec("permissionSet"), { fromMs: from }).startsWith("(IsOwnedByProfile = false AND Type = 'Regular') AND "));
    assert.ok(buildQuery(spec("flow"), {}).includes("Definition.DeveloperName") && !/WHERE/.test(buildQuery(spec("flow"), {})), "no period, no person: no WHERE");
    // a person Id is a quoted literal; a quote inside it cannot break out
    assert.ok(buildWhere(spec("apexClass"), { userId: "x' OR Name != '" }).includes("\\'"));
    for (const t of TYPES) assert.ok(/^SELECT Id, /.test(buildQuery(t, { fromMs: from })), t.id);
  });

  await test("recent changes: a read asks for the newest API version first, uses the Tooling API for setup data, and only reads", async () => {
    const api = fakeApi({ rows: { ApexClass: [{ Id: "01p1", Name: "InvoiceService", NamespacePrefix: null, LastModifiedDate: lm(1), LastModifiedBy: by("Priya Shah") }] } });
    const res = await readChanges(api, { fromMs: NOW.getTime() - 7 * 86400000, types: ["apexClass", "emailTemplate"] });
    assert.equal(api.log[0].path, "/services/data/", "the version list is read before any other request");
    assert.equal(api.apiVersion, "68.0", "the newest version is used, not the default");
    assert.equal(res.apiVersion, "68.0");
    const q = api.log.filter((l) => l.kind === "query" && /FROM (ApexClass|EmailTemplate)/.test(l.soql));
    assert.ok(q.every((l) => l.version === "68.0"), "every kind is read at the newest version");
    assert.equal(q.find((l) => /FROM ApexClass/.test(l.soql)).tooling, true);
    assert.equal(q.find((l) => /FROM EmailTemplate/.test(l.soql)).tooling, false, "email templates come from the data API");
    assert.deepEqual(api.log.filter((l) => !["get", "describe", "query"].includes(l.kind)), [], "only reads");
    assert.equal(res.components.length, 1);
    assert.equal(res.components[0].member, "InvoiceService");
    assert.equal(res.components[0].who, "Priya Shah");
  });

  await test("recent changes: a version list that cannot be read is said so, and the default version is used", async () => {
    const api = fakeApi();
    api.get = async () => { throw new Error("no list"); };
    const res = await readChanges(api, { types: ["apexClass"] });
    assert.equal(res.versionListFailed, true);
    assert.equal(res.apiVersion, "67.0");
  });

  await test("recent changes: a kind that fails or is read in part is listed with its reason, and the others still come", async () => {
    const api = fakeApi({
      rows: { ApexClass: [{ Id: "01p1", Name: "A", LastModifiedDate: lm(1), LastModifiedBy: by("P") }], ApexPage: [{ Id: "066a", Name: "P1", MasterLabel: "P1", LastModifiedDate: lm(1), LastModifiedBy: by("P") }] },
      fail: { ApexTrigger: Object.assign(new Error("INSUFFICIENT_ACCESS: no"), { status: 403 }), StaticResource: Object.assign(new Error("Your Salesforce session has expired"), { status: 401, detail: "raw" }) },
      totalShort: { ApexPage: 5 },
    });
    const res = await readChanges(api, { types: ["apexClass", "apexTrigger", "apexPage", "staticResource"] });
    const k = Object.fromEntries(res.kinds.map((x) => [x.id, x]));
    assert.equal(k.apexClass.status, "ok");
    assert.equal(k.apexTrigger.status, "failed");
    assert.match(k.apexTrigger.problem, /not allowed to read/);
    assert.match(k.staticResource.problem, /session has expired/);
    assert.equal(k.apexPage.status, "incomplete", "fewer rows than Salesforce announced");
    assert.match(k.apexPage.problem, /said 5 but gave 1/);
    assert.equal(res.components.length, 2, "what was read is kept");
    const cov = coverage(res.kinds);
    assert.equal(cov.complete, false);
    assert.equal(cov.problems.length, 3);
    assert.match(coverageLine(cov), /1 of 4 kinds of component were read completely\. 3 were not: Apex triggers, Visualforce pages, Static resources./);
  });

  await test("recent changes: a lost connection or a 5xx is asked again twice; a 401, 403 or other 4xx is not", async () => {
    const waits = [];
    const sleep = async (ms) => { waits.push(ms); };
    const flaky = (errors) => {
      const api = fakeApi({ rows: { ApexClass: [{ Id: "01p1", Name: "A", LastModifiedDate: lm(1), LastModifiedBy: by("P") }] } });
      const orig = api.query;
      let n = 0;
      api.query = async (soql, o) => { if (/FROM ApexClass/.test(soql) && n < errors.length) throw errors[n++]; return orig(soql, o); };
      api.attempts = () => n;
      return api;
    };
    const reset = (e) => Object.assign(new Error("fetch failed"), e);
    let api = flaky([reset({}), reset({ status: 503 })]);
    let res = await readChanges(api, { types: ["apexClass"], sleep });
    assert.equal(res.kinds[0].status, "ok", "worked on the third try");
    assert.deepEqual(waits, [400, 1200]);
    waits.length = 0;
    api = flaky([reset({ status: 500 }), reset({ status: 500 }), reset({ status: 500 })]);
    res = await readChanges(api, { types: ["apexClass"], sleep });
    assert.equal(res.kinds[0].status, "failed", "three failures are reported, not hidden");
    assert.equal(api.attempts(), 3);
    waits.length = 0;
    api = flaky([reset({ status: 403 })]);
    res = await readChanges(api, { types: ["apexClass"], sleep });
    assert.equal(res.kinds[0].status, "failed");
    assert.equal(api.attempts(), 1, "a 403 is not asked again");
    assert.deepEqual(waits, []);
  });

  await test("recent changes: a stopped search says which kinds were not read", async () => {
    const control = { cancel: false };
    const api = fakeApi({ rows: { ApexClass: [{ Id: "01p1", Name: "A", LastModifiedDate: lm(1), LastModifiedBy: by("P") }] } });
    const orig = api.query;
    api.query = async (...a) => { const r = await orig(...a); if (/FROM ApexClass/.test(a[0])) control.cancel = true; return r; };
    const res = await readChanges(api, { types: ["apexClass", "apexTrigger", "apexPage", "lwc", "aura", "staticResource"], control });
    assert.equal(res.cancelled, true);
    assert.ok(res.kinds.some((k) => k.status === "cancelled"), "kinds never started are listed as not read");
    assert.equal(coverage(res.kinds).complete, false);
  });

  await test("recent changes: custom objects, labels and folders are looked up in chunks; an Id that cannot be named leaves a row that cannot be ticked", async () => {
    const api = fakeApi({
      rows: {
        CustomField: [
          { Id: "00N1", DeveloperName: "Region", TableEnumOrId: "01Ixx0000000001AAA", EntityDefinition: null, NamespacePrefix: null, LastModifiedDate: lm(1), LastModifiedBy: by("P") },
          { Id: "00N2", DeveloperName: "Lost", TableEnumOrId: "01Ixx0000000009AAA", EntityDefinition: null, NamespacePrefix: null, LastModifiedDate: lm(2), LastModifiedBy: by("P") },
          { Id: "00N3", DeveloperName: "Phone2", TableEnumOrId: "Account", EntityDefinition: { QualifiedApiName: "Account" }, NamespacePrefix: null, LastModifiedDate: lm(3), LastModifiedBy: by("P") },
        ],
      },
      objects: { "01Ixx0000000001": { api: "ZZ_Invoice__c", label: "Invoice" } },
      describe: { ZZ_Invoice__c: [{ name: "Region__c", label: "Sales region" }], Account: [{ name: "Phone2__c", label: "Second phone" }] },
    });
    const res = await readChanges(api, { types: ["customField"] });
    const byId = Object.fromEntries(res.components.map((c) => [c.id, c]));
    assert.equal(byId["00N1"].member, "ZZ_Invoice__c.Region__c");
    assert.equal(byId["00N1"].label, "Sales region", "the field's label comes from its object's description");
    assert.equal(byId["00N3"].label, "Second phone");
    assert.equal(byId["00N2"].member, null);
    assert.ok(byId["00N2"].why, "a row that cannot be named says why");
    assert.equal(tickable(byId["00N2"]), false);
    const ed = api.log.filter((l) => /FROM EntityDefinition/.test(l.soql));
    assert.equal(ed.length, 1, "one lookup for all the Ids");
    assert.ok(ed[0].soql.includes("'01Ixx0000000001'") && !ed[0].soql.includes("01Ixx0000000001AAA"), "the 15 character form is asked for");
  });

  await test("recent changes: exact names are read one component at a time, and a name that could not be read leaves a row that cannot be ticked", async () => {
    const api = fakeApi({
      rows: {
        Profile: [
          { Id: "00ea", Name: "System Administrator", LastModifiedDate: lm(1), LastModifiedBy: by("M") },
          { Id: "00eb", Name: "Custom: Sales Profile", LastModifiedDate: lm(2), LastModifiedBy: by("M") },
          { Id: "00ec", Name: "Broken", LastModifiedDate: lm(3), LastModifiedBy: by("M") },
          { Id: "00ed", Name: "Throws", LastModifiedDate: lm(4), LastModifiedBy: by("M") },
        ],
      },
      fullNames: { "00ea": "Admin", "00eb": "Custom%3A Sales Profile", "00ed": new Error("boom") },
    });
    const res = await readChanges(api, { types: ["profile"], sleep: async () => {} });
    const m = Object.fromEntries(res.components.map((c) => [c.name, c]));
    assert.equal(m["System Administrator"].member, "Admin", "a profile's name in a package.xml is not always its label");
    assert.equal(m["Custom: Sales Profile"].member, "Custom%3A Sales Profile");
    assert.equal(m.Broken.member, null);
    assert.equal(m.Throws.member, null);
    assert.match(m.Throws.why, /exact name/);
    assert.match(res.kinds[0].note, /2 of 4 exact names could not be read/);
  });

  await test("recent changes: a layout of an object the page cannot name is offered only when Salesforce names it; Salesforce saying it cannot retrieve it is the reason shown", async () => {
    const layout = (id, name, obj, ent = true) => ({ Id: id, Name: name, TableEnumOrId: obj, EntityDefinition: ent ? { QualifiedApiName: obj } : null, NamespacePrefix: null, LastModifiedDate: lm(1), LastModifiedBy: by("P") });
    const refuse = Object.assign(new Error("Cannot retrieve layout from object: WorkGoal"), { status: 400 });
    const rows = { Layout: [layout("00h1", "Account Layout", "Account"), layout("00h2", "Web Store Layout", "WebStoreConfig"), layout("00h3", "Case (Support) Layout", "Case"),
      layout("00h4", "Global Layout", "Global", false), layout("00h5", "Goal Layout", "WorkGoal", false), layout("00h6", "Odd Layout", "OddThing", false)] };
    const api = fakeApi({ rows, fullNames: { "00h3": "Case-Case %28Support%29 Layout", "00h4": "Global-Global Layout", "00h5": refuse, "00h6": new Error("boom") } });
    const res = await readChanges(api, { types: ["layout"] });
    const m = Object.fromEntries(res.components.map((c) => [c.id, c]));
    assert.equal(m["00h1"].member, "Account-Account Layout");
    assert.equal(m["00h2"].member, "WebStoreConfig-Web Store Layout", "an object missing from the org's object list does not refuse its layout");
    assert.equal(m["00h3"].member, "Case-Case %28Support%29 Layout", "the exact name comes from Salesforce");
    assert.equal(m["00h4"].member, "Global-Global Layout", "a layout that belongs to no object of the list is named by Salesforce");
    assert.equal(m["00h5"].member, null);
    assert.match(m["00h5"].why, /Salesforce says a layout of this object cannot be retrieved.*Cannot retrieve layout from object: WorkGoal/);
    assert.ok(!/not turned on/.test(m["00h5"].why), "never says what was not read");
    assert.match(m["00h6"].why, /did not give this component's exact name/, "any other failure keeps the plain failure words");
    assert.match(res.kinds[0].note, /1 of 4 exact names could not be read/);
    assert.match(res.kinds[0].note, /For 1 of 4 layouts Salesforce answered that it cannot retrieve/);
    assert.equal(api.log.filter((l) => l.kind === "describeGlobal").length, 0, "layouts do not wait for the object list");
    const down = fakeApi({ rows, globalNames: null, fullNames: { "00h3": "Case-Case %28Support%29 Layout" } });
    const res2 = await readChanges(down, { types: ["layout"], sleep: async () => {} });
    assert.equal(res2.components.find((c) => c.id === "00h1").member, "Account-Account Layout", "the object comes with the layout, so an unreadable object list changes nothing for layouts");
  });

  await test("recent changes: fields, validation rules and the like still need the org's object list", async () => {
    const f = (id, obj) => ({ Id: id, DeveloperName: "X", TableEnumOrId: obj, EntityDefinition: { QualifiedApiName: obj }, NamespacePrefix: null, LastModifiedDate: lm(1), LastModifiedBy: by("P") });
    const rows = { CustomField: [f("00N1", "Account"), f("00N2", "Activity"), f("00N3", "Goal")] };
    const res = await readChanges(fakeApi({ rows }), { types: ["customField"] });
    const m = Object.fromEntries(res.components.map((c) => [c.id, c]));
    assert.equal(m["00N1"].member, "Account.X__c");
    assert.equal(m["00N2"].member, "Activity.X__c");
    assert.equal(m["00N3"].member, null);
    const down = await readChanges(fakeApi({ rows, globalNames: null }), { types: ["customField"], sleep: async () => {} });
    assert.ok(down.components.filter((c) => c.object !== "Activity").every((c) => !c.member));
    assert.match(down.kinds[0].note, /list of the org's objects could not be read/);
  });

  await test("recent changes: a flow with several changed versions is one component named without a version", async () => {
    const v = (id, n, days, who, dev = "Invoice_Approval") => ({ Id: id, Definition: { DeveloperName: dev, NamespacePrefix: null }, VersionNumber: n, MasterLabel: "Invoice approval", Status: "Active", LastModifiedDate: lm(days), LastModifiedBy: by(who) });
    const api = fakeApi({ rows: { Flow: [v("301a", 1, 5, "A"), v("301b", 2, 3, "B"), v("301c", 3, 1, "C"), v("301d", 1, 2, "D", "Other_Flow"), { Id: "301e", Definition: null, VersionNumber: 1, MasterLabel: "Orphan", LastModifiedDate: lm(1), LastModifiedBy: by("E") }] } });
    const res = await readChanges(api, { types: ["flow"] });
    assert.equal(res.components.length, 3);
    const f = res.components.find((c) => c.member === "Invoice_Approval");
    assert.equal(f.versions, 3);
    assert.equal(f.who, "C", "the newest changed version says who");
    assert.equal(f.ms, Date.parse(lm(1).replace(/([+-])(\d{2})(\d{2})$/, "$1$2:$3")));
    assert.ok(!/\d$/.test(f.member), "no version number in the name");
    const orphan = res.components.find((c) => c.label === "Orphan");
    assert.equal(orphan.member, null);
    assert.equal(tickable(orphan), false);
  });

  await test("recent changes: with a person chosen, Lightning pages are read without a person and have no one recorded", async () => {
    const api = fakeApi({ rows: { FlexiPage: [{ Id: "0Mxa", DeveloperName: "Invoice_Record_Page", MasterLabel: "Invoice record page", NamespacePrefix: null, LastModifiedDate: lm(1) }] } });
    const res = await readChanges(api, { types: ["flexiPage"], userId: "005xx000000000AAAA" });
    const q = api.log.find((l) => /FROM FlexiPage/.test(l.soql));
    assert.ok(!q.soql.includes("LastModifiedById"), "no person in the query: it has none");
    assert.equal(res.components[0].whoKnown, false);
    assert.equal(res.components[0].whoNote, "unknown");
    assert.equal(res.components[0].member, "Invoice_Record_Page");
  });

  // ---------- the period ----------

  await test("recent changes: the period is local days or hours before now, with the time zone said", () => {
    assert.deepEqual(PERIODS.map((p) => p.value), ["24h", "7d", "30d", "90d", "dates"]);
    const d = periodBounds("7d", NOW, {}, "Europe/Paris");
    assert.equal(d.ok, true);
    assert.equal(d.toMs, null);
    assert.ok(d.fromMs < NOW.getTime() && NOW.getTime() - d.fromMs >= 6.9 * 86400000);
    assert.match(d.detail, /Last 7 days: from .* until now \(Europe\/Paris\)/);
    const h = periodBounds("24h", NOW);
    assert.equal(NOW.getTime() - h.fromMs, 24 * 3600 * 1000);
    const days = periodBounds("dates", NOW, { from: "2026-12-01", to: "2026-12-03" }, "UTC");
    assert.equal(days.ok, true);
    assert.equal(days.toMs - days.fromMs, 3 * 86400000 - (days.fromMs % 1) - (new Date(2026, 11, 1).getTimezoneOffset() - new Date(2026, 11, 4).getTimezoneOffset()) * 60000, "three whole days, the last day included");
    assert.match(days.detail, /From 2026-12-01 to 2026-12-03, whole days in UTC/);
    assert.equal(periodBounds("dates", NOW, { from: "2026-12-05", to: "2026-12-01" }).ok, false);
    assert.equal(periodBounds("dates", NOW, { from: "", to: "2026-12-01" }).ok, false);
    assert.equal(periodBounds("nope", NOW).ok, false);
    assert.equal(formatLocal(Date.parse("2026-12-11T12:00:00Z"), "UTC"), "2026-12-11 12:00:00");
    assert.equal(formatUtc(Date.parse("2026-12-11T12:00:00Z")), "2026-12-11 12:00:00 UTC");
    assert.equal(formatLocal(NaN), "Not recorded");
  });

  // ---------- the list, the ticks, the package.xml ----------

  const comp = (o) => ({ type: "apexClass", typeLabel: "Apex classes", meta: "ApexClass", id: "x", label: "L", name: "N", object: "", member: "N", why: "", needsFullName: false, installed: false, own: false, who: "P", whoKnown: true, ms: NOW.getTime(), versions: 0, ...o });

  await test("recent changes: the package.xml holds exactly the ticked components, grouped by type, escaped, sorted, with the org's API version", () => {
    const list = [
      comp({ id: "1", member: "Zed" }), comp({ id: "2", member: "Alpha" }), comp({ id: "3", member: "Alpha" }),
      comp({ id: "4", type: "layout", meta: "Layout", member: "Case-Case %28Support%29 Layout" }),
      comp({ id: "5", type: "emailTemplate", meta: "EmailTemplate", member: "unfiled$public/Welcome" }),
      comp({ id: "6", type: "apexClass", member: 'A&B<C>"D\'E' }),
    ];
    const ticked = new Set(["apexClass:1", "apexClass:2", "apexClass:3", "layout:4", "emailTemplate:5", "apexClass:6"]);
    const xml = packageXml(tickedComponents(list, ticked), "68.0");
    assert.equal(xml.text, [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<Package xmlns="http://soap.sforce.com/2006/04/metadata">',
      "    <types>",
      "        <members>A&amp;B&lt;C&gt;&quot;D&apos;E</members>",
      "        <members>Alpha</members>",
      "        <members>Zed</members>",
      "        <name>ApexClass</name>",
      "    </types>",
      "    <types>",
      "        <members>unfiled$public/Welcome</members>",
      "        <name>EmailTemplate</name>",
      "    </types>",
      "    <types>",
      "        <members>Case-Case %28Support%29 Layout</members>",
      "        <name>Layout</name>",
      "    </types>",
      "    <version>68.0</version>",
      "</Package>",
      "",
    ].join("\n"));
    assert.equal(xml.members, 5, "a name twice is one member");
    assert.equal(xml.types, 3);
    // only the ticked ones: leave one out
    ticked.delete("apexClass:1");
    assert.ok(!packageXml(tickedComponents(list, ticked), "68.0").text.includes("Zed"));
    assert.equal(packageXml([], "68.0").members, 0);
    assert.equal(xmlEscape("a&b"), "a&amp;b");
  });

  await test("recent changes: the package.xml never holds a member that cannot be ticked, even if it is handed over", () => {
    const bad = [comp({ id: "1", member: null, why: "no" }), comp({ id: "2", member: "Pkg__X", installed: true }), comp({ id: "3", member: "Mine__X", own: true }), comp({ id: "4", member: "Fine" })];
    const xml = packageXml(bad, "68.0");
    assert.equal(xml.members, 1);
    assert.equal(xml.left, 3);
    assert.ok(!xml.text.includes("Pkg__X") && !xml.text.includes("Mine__X") && xml.text.includes("<members>Fine</members>"));
    assert.equal(xml.text.includes("null"), false);
  });

  await test("recent changes: ticking one, a whole kind or everything shown never ticks a row that cannot be ticked", () => {
    const rows = [comp({ id: "1" }), comp({ id: "2" }), comp({ id: "3", member: null, why: "x" }), comp({ id: "4", installed: true })];
    let t = setTicks(new Set(), [rows[0]], true);
    assert.deepEqual([...t], ["apexClass:1"]);
    t = setTicks(t, rows, true);
    assert.deepEqual([...t].sort(), ["apexClass:1", "apexClass:2"], "the other two cannot be ticked");
    assert.equal(allTicked(rows, t), true);
    assert.equal(allTicked(rows, new Set(["apexClass:1"])), false);
    assert.equal(allTicked([rows[2]], t), false, "nothing to tick is not 'all ticked'");
    t = setTicks(t, [rows[1]], false);
    assert.deepEqual([...t], ["apexClass:1"]);
    assert.equal(key(rows[0]), "apexClass:1");
  });

  await test("recent changes: filtering by kind and by words, and installed packages are left out unless asked for", () => {
    const list = [
      comp({ id: "1", label: "InvoiceService", name: "InvoiceService", who: "Priya Shah" }),
      comp({ id: "2", type: "layout", typeLabel: "Page layouts", meta: "Layout", label: "Case Layout", name: "Case Layout", object: "Case", member: "Case-Case Layout", who: "Tom Becker" }),
      comp({ id: "3", label: "Helper", name: "acme__Helper", member: "acme__Helper", installed: true }),
    ];
    assert.equal(filterComponents(list, {}).length, 2, "installed left out");
    assert.equal(filterComponents(list, { showInstalled: true }).length, 3);
    assert.equal(filterComponents(list, { types: new Set(["layout"]) }).length, 1);
    assert.deepEqual(filterComponents(list, { words: ["priya"] }).map((c) => c.id), ["1"], "a person's name matches");
    assert.deepEqual(filterComponents(list, { words: ["case", "layout"] }).map((c) => c.id), ["2"], "words in any order, in the object too");
    assert.deepEqual(filterComponents(list, { words: ["nothing"] }), []);
  });

  await test("recent changes: with a person chosen, components with nobody recorded are in their own group; without one they are in their kind", () => {
    const list = [comp({ id: "1", type: "flexiPage", typeLabel: "Lightning pages", meta: "FlexiPage", who: "", whoKnown: false }), comp({ id: "2" })];
    const person = groupComponents(list, { person: true });
    assert.deepEqual(person.map((g) => g.id), ["apexClass", UNKNOWN_WHO_GROUP.id], "the unknown group comes last");
    assert.equal(person[1].label, "Changed in this period, by whom is not known");
    assert.equal(person[1].rows.length, 1, "never silently dropped");
    const everyone = groupComponents(list, { person: false });
    assert.deepEqual(everyone.map((g) => g.id).sort(), ["apexClass", "flexiPage"]);
    const sorted = groupComponents([comp({ id: "a", ms: 1 }), comp({ id: "b", ms: 3 }), comp({ id: "c", ms: 2 })]);
    assert.deepEqual(sorted[0].rows.map((c) => c.id), ["b", "c", "a"], "newest first");
  });

  await test("recent changes: the page never says nothing changed while a kind could not be read, and says who it cannot see", () => {
    const bad = coverage([{ id: "a", label: "Apex classes", status: "ok", count: 0 }, { id: "b", label: "Layouts", status: "failed", count: 0, problem: "Your user is not allowed to read this kind of component." }]);
    const t = emptyText({ cov: bad, person: false, filtered: false, installedHidden: 0 });
    assert.match(t, /does not mean nothing changed/);
    assert.ok(!/None of the kinds/.test(t));
    const ok = coverage([{ id: "a", label: "Apex classes", status: "ok", count: 0 }]);
    assert.match(emptyText({ cov: ok, person: false, filtered: false, installedHidden: 0 }), /None of the kinds this page reads/);
    assert.match(emptyText({ cov: ok, person: true, filtered: false, installedHidden: 0 }), /Someone else may have changed a component after them/);
    assert.match(emptyText({ cov: ok, person: false, filtered: true, installedHidden: 0 }), /Nothing matches the filters/);
    assert.match(emptyText({ cov: ok, person: false, filtered: false, installedHidden: 4 }), /4 from installed packages are left out/);
    const line = statusLine({ shown: 3, found: 10, installedHidden: 2, cov: bad, ticked: 1 });
    assert.match(line, /Showing 3 of 10 components\. 2 from installed packages are left out\. Not everything was read \(1 of 2 kinds\)/);
    assert.match(line, /1 ticked\./);
    const joined = LIMITS.join(" ");
    assert.match(joined, /LAST person who changed/);
    assert.match(joined, /deleted/);
    assert.match(joined, /moves? without a person editing|without a person editing/);
    assert.match(joined, /Lightning pages/);
  });

  await test("recent changes: the CSV and the copied text carry the same rows, say why a row cannot be ticked, and guard Excel formulas", () => {
    const list = [
      comp({ id: "1", label: "=SUM(1)", name: "Safe", member: "Safe", who: "Priya Shah", ms: Date.parse("2026-12-10T08:00:00Z") }),
      comp({ id: "2", type: "flexiPage", typeLabel: "Lightning pages", member: "Page", who: "", whoKnown: false }),
      comp({ id: "3", member: null, why: "No name." }),
      comp({ id: "4", installed: true, member: "acme__Z" }),
    ];
    const rows = csvRows(list, { tz: "UTC" });
    assert.equal(rows.length, 5);
    const rowFor = (label, extra) => rows.slice(1).find((r) => r[1] === label && (!extra || r[4] === extra));
    assert.equal(rowFor("=SUM(1)")[5], "Yes");
    assert.equal(rowFor("L", "")[5].slice(0, 3), "No:");
    assert.match(rowFor("L", "")[5], /^No: No name\./);
    const inst = rows.slice(1).find((r) => r[4] === "acme__Z");
    assert.match(inst[5], /^No: It comes from an installed package/);
    assert.equal(inst[10], "Yes");
    assert.equal(rowFor("=SUM(1)")[8], "2026-12-10 08:00:00 UTC");
    assert.equal(rows.slice(1).find((r) => r[0] === "Lightning pages")[6], "Not recorded by Salesforce");
    const csv = csvText(list, { tz: "UTC" });
    assert.ok(csv.startsWith("﻿"), "a byte order mark so Excel reads UTF-8");
    assert.ok(csv.includes("'=SUM(1)"), "a formula is guarded");
    const cov = coverage([{ id: "a", label: "Apex classes", status: "failed", count: 0, problem: "Not allowed." }]);
    const text = ticketText({ components: list, periodDetail: "Last 7 days", personName: "Priya Shah", cov, tz: "UTC", orgName: "Demo" });
    assert.match(text, /Person: Priya Shah \(Salesforce keeps only the last person/);
    assert.match(text, /Not read completely: Apex classes: Not allowed\./);
    assert.match(text, /Times are in UTC\./);
    assert.equal(text.trim().split("\n").filter((l) => / \| /.test(l)).length, 4);
  });

  // ---------- fix round for issue 140: null text, objects without a name, reports in Unfiled Public, small things ----------

  await test("recent changes: the page never hands a bare null to a native append or replaceChildren", () => {
    // `Node.append(null)` writes the text "null". A call holding "cond ? x : null" is only safe when the whole list is filtered.
    const risky = (js) => [...js.matchAll(/(?:replaceChildren|\.append|\.prepend)\(([^;]*)\)/g)]
      .filter((m) => /:\s*null\s*[,\])]/.test(`${m[1]})`) && !/\.filter\(Boolean\)\s*$/.test(m[1].trim()));
    const dir = ext("tools", "recent-changes");
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".js"))) assert.deepEqual(risky(read(path.join(dir, f))).map((m) => m[0].slice(0, 100)), [], f);
    // the line that printed "null" between every group header and its table is caught by the check
    assert.equal(risky('body.append(g.unknownWho ? el("p", {}) : null, el("div"), more);').length, 1);
    assert.equal(risky("box.append(a ? b : null);").length, 1);
    assert.equal(risky("box.append(...[a, b ? c : null].filter(Boolean));").length, 0);
    // and the group page code builds the group body without it
    assert.ok(!/body\.append\([^)]*\?[^)]*:\s*null/.test(read(path.join(dir, "recent-changes.js"))));
  });

  const unnamedRec = (n, dev = "KQ_Id") => ({ Id: `00N${n}`, DeveloperName: dev, TableEnumOrId: "9sdxx00000000000AA", EntityDefinition: null, NamespacePrefix: null });

  await test("recent changes: a field of an object Salesforce does not name is marked, cannot be ticked, and says why", () => {
    const b = build("customField", unnamedRec(1));
    assert.equal(b.unnamedObject, true);
    assert.equal(b.member, null);
    assert.match(b.why, /object this belongs to/);
    assert.equal(build("customField", { Id: "1", DeveloperName: "A", TableEnumOrId: "Account", EntityDefinition: { QualifiedApiName: "Account" } }).unnamedObject, false);
    // a field that is deleted is refused for its own reason, and is not "unnamed"
    assert.equal(build("customField", unnamedRec(2, "X_del")).unnamedObject, false);
  });

  await test("recent changes: fields of unnamed objects sit together in one group of their own, after the kinds and before 'by whom is not known'", () => {
    const list = [
      comp({ id: "1", type: "customField", typeLabel: "Custom fields", meta: "CustomField", member: "Account.A__c", object: "Account" }),
      ...[2, 3, 4].map((i) => comp({ id: String(i), type: "customField", typeLabel: "Custom fields", meta: "CustomField", member: null, why: "Could not look up the object this belongs to.", unnamedObject: true })),
      comp({ id: "5", type: "flexiPage", typeLabel: "Lightning pages", meta: "FlexiPage", member: "P", who: "", whoKnown: false }),
      comp({ id: "6", type: "apexClass", member: "Z" }),
    ];
    for (const person of [false, true]) {
      const g = groupComponents(list, { person });
      const ids = g.map((x) => x.id);
      assert.deepEqual(ids.slice(0, 2), ["apexClass", "customField"]);
      const apart = g.find((x) => x.apart);
      assert.equal(apart.id, "unnamedObject");
      assert.equal(apart.rows.length, 3);
      assert.match(apart.note, /cannot look up the names of these fields, so it does not offer them/);
      assert.match(apart.note, /Most of them can still be retrieved/);
      assert.ok(apart.note.includes("sf org list metadata --metadata-type CustomField --target-org <alias>"), "says how to get the names");
      assert.equal(apart.noteCommand, UNNAMED_OBJECT_COMMAND, "the page gets the command on its own, to show it as code");
      assert.ok(apart.note.includes(UNNAMED_OBJECT_COMMAND));
      assert.ok(!apart.note.includes("`") && !UNNAMED_OBJECT_GROUP_NOTE.includes("`"), "no backquote in the note shown or copied");
      assert.ok(!/cannot be put in a package|cannot be retrieved/i.test(apart.note), "the false claim is gone");
      assert.equal(g.find((x) => x.id === "customField").rows.length, 1, "the nameable field stays with its kind");
      if (person) assert.deepEqual(ids.slice(-2), ["unnamedObject", "unknownWho"]);
      else assert.deepEqual(ids.slice(-2), ["flexiPage", "unnamedObject"]);
    }
  });

  await test("recent changes: the top says how many are shown, how many can go in a package.xml, and why the rest cannot", () => {
    const list = [
      comp({ id: "1", member: "A" }), comp({ id: "2", member: "B" }),
      comp({ id: "3", member: "acme__C", installed: true }),
      comp({ id: "4", member: null, why: "No name." }),
      ...[5, 6, 7].map((i) => comp({ id: String(i), type: "customField", member: null, why: "Could not look up the object this belongs to.", unnamedObject: true })),
    ];
    const t = tickSummary(list);
    assert.equal(t.shown, 7);
    assert.equal(t.can, 2);
    assert.match(t.text, /^7 components are shown\. 2 can go in a package\.xml\. The other 5 cannot: /);
    assert.match(t.text, /3 are fields of objects Salesforce does not name to this page, so this page cannot look up the names and does not offer them \(listed apart\)/);
    assert.match(t.text, /1 comes from installed packages and is not offered/);
    assert.match(t.text, /1 cannot be named or would not come back in a retrieve/);
    assert.ok(!/Data Cloud/.test(t.text), "the cause is not claimed");
    assert.equal(tickSummary([comp({ member: "A" })]).text, "1 component is shown. 1 can go in a package.xml.");
    assert.equal(tickSummary(list).reasons.reduce((n, r) => n + r.count, 0), 5, "every row that cannot be ticked is counted once");
  });

  await test("recent changes: a kind with a note is never reported as 'read' without the note", () => {
    const okKinds = [{ id: "a", label: "Apex classes", status: "ok", count: 1, note: "" }, { id: "customField", label: "Custom fields", status: "ok", count: 9, note: "6 of 9 belong to objects Salesforce does not name to this page." }];
    const cov = coverage(okKinds);
    assert.equal(cov.complete, true);
    assert.equal(cov.noted, 1);
    assert.match(coverageLine(cov), /^All 2 kinds of component were asked for\. 1 has a note/);
    assert.ok(!/were read\.$/.test(coverageLine(cov)));
    assert.equal(coverageLine(coverage([okKinds[0]])), "All 1 kinds of component were read.");
    const text = ticketText({ components: [], periodDetail: "x", personName: "", cov, tz: "UTC", orgName: "" });
    assert.match(text, /Note: Custom fields: 6 of 9 belong to objects Salesforce does not name/);
  });

  await test("recent changes: the reader finds unnamed objects, counts them in a note on the kind, and every request stays a read", async () => {
    const api = fakeApi({
      rows: { CustomField: [
        { Id: "00N1", DeveloperName: "Region", TableEnumOrId: "01Ixx0000000001AAA", EntityDefinition: null, LastModifiedDate: lm(1), LastModifiedBy: by("Priya Shah") },
        { Id: "00N2", DeveloperName: "KQ_Id", TableEnumOrId: "9sdxx00000000000AA", EntityDefinition: null, LastModifiedDate: lm(1), LastModifiedBy: by("Priya Shah") },
        { Id: "00N3", DeveloperName: "KQ_Id", TableEnumOrId: "9sdyy00000000000AA", EntityDefinition: null, LastModifiedDate: lm(1), LastModifiedBy: by("Priya Shah") },
      ] },
      objects: { "01Ixx0000000001": { api: "ZZ_Invoice__c", label: "Invoice" } }, describe: { ZZ_Invoice__c: [] }, globalNames: ["ZZ_Invoice__c"],
    });
    const r = await readChanges(api, { fromMs: NOW.getTime() - 7 * 86400000, types: ["customField"] });
    const kind = r.kinds[0];
    assert.equal(kind.status, "ok");
    assert.match(kind.note, /^2 of 3 belong to objects Salesforce does not name to this page/);
    assert.equal(r.components.filter((c) => c.unnamedObject).length, 2);
    assert.equal(r.components.filter(tickable).length, 1);
    assert.ok(api.log.every((l) => l.kind !== "post" && (l.kind !== "get" || /^\/services\/data\/$/.test(l.path))), "reads only");
  });

  await test("recent changes: installed rows are counted in one place, and the installed numbers add up to the number in the header", () => {
    const list = [
      comp({ id: "1", member: "A" }),
      comp({ id: "2", member: "acme__B", installed: true }), comp({ id: "3", member: "acme__C", installed: true }),
      comp({ id: "4", type: "customField", member: null, why: "x", unnamedObject: true, installed: true }),
      comp({ id: "5", type: "customField", member: null, why: "x", unnamedObject: true }),
      comp({ id: "6", member: null, why: "No name." }),
    ];
    const t = tickSummary(list);
    const header = statusLine({ shown: 6, found: 6, installedHidden: list.filter((c) => c.installed).length, cov: coverage([{ id: "apexClass", status: "ok", count: 1, note: "" }]), ticked: 0 });
    assert.match(header, /3 from installed packages are left out/);
    const inst = t.reasons.find((r) => r.key === "installed");
    assert.equal(inst.count, 3);
    const m = inst.text.match(/^(\d+) come from installed packages and are not offered \((\d+) with a name, (\d+) without a name\)$/);
    assert.ok(m, inst.text);
    assert.equal(Number(m[2]) + Number(m[3]), Number(m[1]), "named + without a name = installed");
    assert.equal(Number(m[1]), list.filter((c) => c.installed).length, "equals the header number");
    assert.equal(t.reasons.find((r) => r.key === "unnamedObject").count, 1, "an installed row is not counted again as unnamed");
    assert.equal(t.reasons.find((r) => r.key === "other").count, 1, "an installed row is not counted again as cannot be named");
    assert.equal(t.reasons.reduce((n, r) => n + r.count, 0), t.left, "each row counted once");
  });

  await test("recent changes: no org connected: looking up a person says so and sends no read; the installed-package text never says it cannot be retrieved", () => {
    const dir = ext("tools", "recent-changes");
    const js = read(path.join(dir, "recent-changes.js"));
    assert.match(js, /if \(!DEMO && !state\.api\) return \{ rows: \[\], empty: NOT_CONNECTED \};/, "search() checks before it reads");
    assert.match(js, /NOT_CONNECTED = "Not connected to a Salesforce org/);
    assert.ok(js.indexOf("empty: NOT_CONNECTED };") < js.indexOf("await searchUsers("));
    assert.ok(!/cannot be retrieved|cannot give an installed/i.test(INSTALLED_WHY), INSTALLED_WHY);
    for (const f of ["recent-changes-logic.js", "recent-changes-types.js", "recent-changes-read.js", "recent-changes-demo.js"]) {
      assert.ok(!/cannot be put in a package/.test(read(path.join(dir, f))), `${f}: the false claim`);
    }
  });

  await test("recent changes: the note on fields of unnamed objects and the group shown apart agree: the ones from installed packages are said to be left out", async () => {
    const f = (id, ns, dev) => ({ Id: id, DeveloperName: dev, NamespacePrefix: ns, TableEnumOrId: "9sdxx00000000000AA", EntityDefinition: null, LastModifiedDate: lm(1), LastModifiedBy: by("P") });
    const api = fakeApi({ rows: { CustomField: [f("00N1", null, "A"), f("00N2", null, "B"), f("00N3", "acme", "C"), f("00N4", "acme", "D"), f("00N5", "acme", "E")] } });
    const r = await readChanges(api, { types: ["customField"] });
    assert.match(r.kinds[0].note, /^5 of 5 belong to objects Salesforce does not name/);
    assert.match(r.kinds[0].note, /3 of them come from installed packages and show only when you tick the switch/);
    const shown = filterComponents(r.components, { showInstalled: false });
    const apart = groupComponents(shown).find((g) => g.id === "unnamedObject");
    assert.equal(apart.rows.length, 5 - 3, "what the page lists apart is the 5 minus the 3 the note names");
    const all = groupComponents(filterComponents(r.components, { showInstalled: true })).find((g) => g.id === "unnamedObject");
    assert.equal(all.rows.length, 5);
    const none = await readChanges(fakeApi({ rows: { CustomField: [f("00N1", null, "A")] } }), { types: ["customField"] });
    assert.ok(!/installed packages/.test(none.kinds[0].note), "no installed rows, nothing said about them");
  });

  await test("recent changes: a bad range of dates clears the old results, problem box and copy messages; a new search clears the copy messages; the plural; Find waits for the connection", () => {
    const dir = ext("tools", "recent-changes");
    const js = read(path.join(dir, "recent-changes.js"));
    const html = read(path.join(dir, "recent-changes.html"));
    const css = read(path.join(dir, "recent-changes.css"));
    const clear = js.slice(js.indexOf("function clearResults()"), js.indexOf("async function runSearch()"));
    for (const part of ["state.result = null", "state.ticked = new Set()", '$("#results").hidden = true', '$("#problemBox").hidden = true', '$("#groups").replaceChildren()', "clearCopyMessages()"]) assert.ok(clear.includes(part), `clearResults: ${part}`);
    assert.match(clear, /\$\("#copyFallback"\)\.hidden = true[^]*\$\("#copyText"\)\.value = ""[^]*\$\("#copied"\)\.textContent = ""/);
    const run = js.slice(js.indexOf("async function runSearch()"), js.indexOf("// ---------- drawing"));
    assert.match(run, /if \(!bounds\.ok\) \{ clearResults\(\);[^}]*showError\(bounds\.error\)/, "a bad range clears first, then shows the red error");
    assert.match(run, /showError\(""\);\s*clearCopyMessages\(\);/, "a new search clears the old copy message");
    assert.match(js, /\$\{xml\.members === 1 \? "name" : "names"\}\)`/, "The package.xml (1 name)");
    assert.ok(!/\(\$\{nf\(xml\.members\)\} names\)/.test(js));
    // Find and When are off until the page has connected (or is the demo)
    assert.match(html, /<button id="read" class="primary" disabled>/);
    assert.match(html, /<select id="period" disabled>/);
    assert.match(js, /state\.api = new SfApi\(session\);\s*readOffReason = "";\s*setReadReason\(""\)/);
    assert.match(js, /\$\("#demoHintList"\)[^]*setReadReason\(""\);\s*return;/);
    // while it is off, a reason is said next to the button
    assert.match(js, /import \{ setDisabledReason \} from "\.\.\/\.\.\/shared\/button-reason\.js"/);
    assert.match(js, /readOff\("Not connected to a Salesforce org\."\)/);
    assert.match(js, /readOff\("Connecting to the org\.\.\."\)/);
    assert.match(js, /Reading now\. Press Stop to end it\./);
    assert.match(js, /if \(state\.reading \|\| \(!state\.api && !DEMO\)\) return;/, "Enter in the person box cannot start a search before the page is connected");
    // disabled buttons use the shared look: this page's css has no disabled rule of its own and no opacity
    assert.ok(!/:disabled/.test(css) && !/opacity/.test(css), "the page css leaves disabled buttons to pack.css");
  });

  await test("recent changes: a report in Unfiled Public stays tickable and says a retrieve may leave it out; reports elsewhere carry no such note", async () => {
    const rep = (id, owner) => ({ Id: id, DeveloperName: `R_${id}`, Name: `Report ${id}`, OwnerId: owner, LastModifiedDate: lm(1), LastModifiedBy: by("Priya Shah") });
    const api = fakeApi({ rows: { Report: [rep("00Oa1", "00Dxx0000000001AAA"), rep("00Ob2", "00lxx0000000001AAA")] }, folders: { "00lxx0000000001AAA": { dev: "Sales_Reports" } } });
    const r = await readChanges(api, { fromMs: NOW.getTime() - 7 * 86400000, types: ["report"] });
    const a = r.components.find((c) => c.id === "00Oa1");
    const b = r.components.find((c) => c.id === "00Ob2");
    assert.equal(a.member, "unfiled$public/R_00Oa1");
    assert.ok(tickable(a), "still offered");
    assert.match(a.warn, /Unfiled Public.*only the reports the person retrieving may run/);
    assert.equal(b.warn, "");
    assert.equal(packageXml([a, b], "68.0").members, 2);
    const g = groupComponents(r.components);
    assert.match(g[0].note, /Unfiled Public/);
    assert.equal(groupComponents([b])[0].note, "");
    const csv = csvRows([a, b], { tz: "UTC" });
    assert.match(csv.find((x) => x[1] === "Report 00Oa1")[5], /^Yes, but: In Unfiled Public/);
    assert.equal(csv.find((x) => x[1] === "Report 00Ob2")[5], "Yes");
  });

  await test("recent changes: the CSV and the copied list follow the page's group order, not the order they were read in", () => {
    const list = [
      comp({ id: "1", type: "report", typeLabel: "Reports", meta: "Report", label: "R", member: "F/R" }),
      comp({ id: "2", type: "apexClass", label: "A1", member: "A1", ms: NOW.getTime() - 1000 }),
      comp({ id: "3", type: "customField", typeLabel: "Custom fields", meta: "CustomField", label: "U", member: null, why: "x", unnamedObject: true }),
      comp({ id: "4", type: "apexClass", label: "A2", member: "A2", ms: NOW.getTime() }),
      comp({ id: "5", type: "customField", typeLabel: "Custom fields", meta: "CustomField", label: "F", member: "Account.F__c" }),
    ];
    const expect = ["A2", "A1", "F", "R", "U"];
    assert.deepEqual(csvRows(list, { tz: "UTC" }).slice(1).map((r) => r[1]), expect);
    assert.deepEqual(csvRows(list.slice().reverse(), { tz: "UTC" }).slice(1).map((r) => r[1]), expect, "any read order gives the page order");
    const text = ticketText({ components: list, periodDetail: "x", personName: "", cov: coverage([]), tz: "UTC", orgName: "" });
    const lines = text.trim().split("\n").filter((l) => / \| /.test(l)).map((l) => l.split(": ")[1].split(" ")[0]);
    assert.deepEqual(lines, expect);
    assert.deepEqual(pageOrder(list).map((c) => c.label), expect);
  });

  await test("recent changes: Copy and Download package.xml are disabled and look it until something is ticked; empty object labels and sideways scroll are handled in the page", () => {
    const dir = ext("tools", "recent-changes");
    const js = read(path.join(dir, "recent-changes.js"));
    // render() must not switch the two buttons on after updateTicks() switched them off
    const render = js.slice(js.indexOf("function render()"), js.indexOf("function drawGroups"));
    assert.ok(!/"copyXml"|"downloadXml"/.test(render), "render does not enable the package.xml buttons");
    assert.match(render, /updateTicks\(\)/);
    assert.match(js, /\$\("#copyXml"\)\.disabled = !ticked\.length/);
    assert.match(js, /\$\("#downloadXml"\)\.disabled = !ticked\.length/);
    const css = read(path.join(dir, "recent-changes.css"));
    assert.ok(!/:disabled/.test(css), "no page rule for disabled buttons");
    const packCss = read(ext("shared", "pack.css"));
    assert.match(packCss, /button:disabled, button\.primary:disabled \{[^}]*background: var\(--disabled-bg\)[^}]*color: var\(--disabled-text\)/, "disabled buttons use the disabled colours");
    assert.ok(!/button(\.primary)?:disabled[^{]*\{[^}]*opacity/.test(packCss), "disabled buttons are not drawn with opacity");
    // phone widths: an empty cell (no object) is left out, with its label
    assert.match(css, /table\.comps td:empty \{ display: none; \}/);
    // nothing forces the table wider than the page
    assert.ok(!/min-width:\s*[1-9]\d{2,}px/.test(css.replace(/@media[^{]*\{[^]*$/, "")), "no wide min-width on the table");
    assert.match(css, /@media \(max-width: 900px\)[^{]*\{\s*table\.comps \{ min-width: 0/);
  });

  // ---------- the demo, the page and where the tool is registered ----------

  await test("recent changes: the demo covers every name trap, and has one kind that could not be read and one read in part", () => {
    const list = demoComponents(NOW);
    const members = new Set(list.map((c) => c.member));
    assert.ok(members.has("ZZ_Invoice__c.Region__c"), "field on a custom object by API name");
    assert.ok(members.has("Case-Case %28Support%29 Layout") && members.has("DandBCompany-D%26B Company Layout"), "layouts with special characters");
    assert.ok(members.has("Admin") && members.has("Custom%3A Sales Profile"), "a profile whose package.xml name is not its label");
    assert.ok(members.has("unfiled$public/Welcome_Mail") && members.has("Sales_Templates/Quote_Mail"), "email templates with a folder");
    assert.ok(members.has("NewTask") && members.has("Account.Log_Visit"), "a global and an object quick action");
    assert.ok(list.some((c) => c.type === "flow" && c.versions === 3), "a flow with three changed versions as one row");
    assert.ok(list.some((c) => c.installed) && list.some((c) => c.type === "flexiPage" && !c.whoKnown));
    assert.ok(list.some((c) => !c.member && /Salesforce says a layout of this object cannot be retrieved/.test(c.why)), "a layout Salesforce says it cannot retrieve");
    assert.ok(members.has("Global-Global Layout"), "a layout of no listed object, named by Salesforce");
    assert.ok(members.has("Sales_Templates/Renewals/Renewal_Mail"), "a folder inside a folder is Parent/Folder/Name");
    assert.ok(members.has("Activity.Visit_Reason__c"), "a Task or Event field");
    assert.ok(list.some((c) => c.member && /not shared with anyone/.test(c.warn)), "a hidden folder is offered with a note");
    assert.ok(list.some((c) => !c.member && /private folder/.test(c.why)), "a private folder");
    for (const c of list) if (c.member) assert.ok(!/null|undefined/.test(c.member), c.member);
    const kinds = demoKinds(list);
    assert.equal(kinds.length, TYPES.length);
    assert.equal(kinds.filter((k) => k.status === "failed").length, 1);
    assert.equal(kinds.filter((k) => k.status === "incomplete").length, 1);
    assert.equal(coverage(kinds).complete, false);
    // nothing in the demo is real: no 18 character Id, no real domain
    assert.ok(!JSON.stringify(list).match(/\b00[0-9A-Za-z]{13,16}\b/), "no real-looking Id");
  });

  await test("recent changes: the demo read follows the period and the person", () => {
    const all = demoRead(NOW, { fromMs: NOW.getTime() - 7 * 86400000 });
    const day = demoRead(NOW, { fromMs: NOW.getTime() - 24 * 3600 * 1000 });
    assert.ok(day.components.length > 0 && day.components.length < all.components.length);
    assert.ok(day.components.every((c) => c.ms >= NOW.getTime() - 24 * 3600 * 1000));
    const priya = demoRead(NOW, { fromMs: NOW.getTime() - 90 * 86400000, personName: "Priya Shah" });
    assert.ok(priya.components.every((c) => c.who === "Priya Shah" || !c.whoKnown));
    assert.ok(priya.components.some((c) => !c.whoKnown), "Lightning pages come with the person, in their own group");
    assert.equal(DEMO_USERS.length, 3);
    const none = demoRead(NOW, { fromMs: NOW.getTime() + 1000 });
    assert.equal(none.components.length, 0);
  });

  await test("recent changes: the tool is registered as a developer tool everywhere, and the page, its files and its guards are in place", () => {
    const t = TOOLS.find((x) => x.id === "recent-changes");
    assert.ok(t);
    assert.equal(t.title, "What changed recently, with package.xml");
    assert.equal(t.group, "developer");
    assert.equal(t.page, "tools/recent-changes/recent-changes.html");
    assert.equal(FEEDBACK_TOOLS.recent, `${t.title} (extension)`);
    const dir = ext("tools", "recent-changes");
    for (const f of ["recent-changes.html", "recent-changes.js", "recent-changes-read.js", "recent-changes-logic.js", "recent-changes-types.js", "recent-changes-demo.js", "recent-changes.css"]) {
      assert.ok(readdirSync(dir).includes(f), f);
      const text = read(path.join(dir, f));
      assert.match(text, /Copyright \(c\) 2026 Sean R Fulton\. All rights reserved\. No permission is granted to use, copy, modify,/, `${f} has the notice`);
    }
    // the generated package.xml has no notice, and the page only reads: no request method is set anywhere
    for (const f of ["recent-changes.js", "recent-changes-read.js", "recent-changes-logic.js", "recent-changes-types.js", "recent-changes-demo.js"]) {
      const text = read(path.join(dir, f));
      assert.ok(!/method\s*:\s*["'](POST|PUT|PATCH|DELETE)/i.test(text), `${f} sets a write method`);
      assert.ok(!/org-write|metadata-read|chrome\.cookies\.set|XMLHttpRequest/.test(text.replace(/^.*Copyright.*$/m, "")) || f === "recent-changes.js", f);
      assert.ok(!/\bfetch\(/.test(text) || f === "recent-changes.js", `${f} calls fetch outside the page file`);
    }
    assert.ok(!read(path.join(dir, "recent-changes.js")).includes("org-write"), "the page does not use the change panel");
    assert.ok(!packageXml([comp({ member: "A" })], "68.0").text.includes("Copyright"), "the package.xml has no notice");
    const html = read(path.join(dir, "recent-changes.html"));
    for (const id of ["period", "dateFrom", "dateTo", "personInput", "read", "stop", "typeFilter", "textFilter", "showInstalled", "copyXml", "downloadXml", "csv", "tickShown", "untickAll", "notCoveredList", "limitList", "groups", "feedback"]) {
      assert.ok(html.includes(`id="${id}"`), id);
    }
    assert.match(html, /Time zone|time zone|periodNote/);
    const page = read(path.join(dir, "recent-changes.js"));
    assert.match(page, /useNewestVersion|readChanges/, "reads go through the reader");
    assert.ok(!/localStorage|chrome\.storage|innerHTML/.test(page));
  });

  await test("recent changes: no manifest permission, no allow-list type and no storage were added for this tool", () => {
    const manifest = JSON.parse(read(ext("manifest.json")));
    assert.ok(!JSON.stringify(manifest).includes("recent-changes"), "the manifest does not name this tool");
    const meta = read(ext("shared", "metadata-read.js"));
    assert.ok(!/Layout|Profile|CustomField|WorkflowRule/.test(meta.split("META_TYPES")[1] || ""), "the allow-list of Metadata API types is unchanged");
  });

  await test("recent changes: the page follows the shared look: demo fold, org line, makeCombo person box, plain wording, closed limits fold, short footer", () => {
    const dir = ext("tools", "recent-changes");
    const html = read(path.join(dir, "recent-changes.html"));
    const js = read(path.join(dir, "recent-changes.js"));
    const css = read(path.join(dir, "recent-changes.css"));
    // demo help: the shared closed fold with a count, inside the first panel (after the h2), not its own panel
    assert.match(html, /<details class="demo-try" id="demoHints" hidden>\s*<summary id="demoTrySummary">/);
    assert.ok(html.indexOf('id="demoHints"') > html.indexOf('id="readPanel"') && html.indexOf('id="demoHints"') < html.indexOf('id="period"'));
    assert.ok(!/<details class="demo-try"[^>]*\sopen/.test(html), "closed");
    assert.match(js, /Things to try in this demo \(\$\{DEMO_HINTS\.length\}\)/);
    // the org line is the shared one
    assert.match(js, /showDemoOrg\(\$\("#org"\)\)/);
    assert.match(js, /showOrg\(\$\("#org"\), \{ org, host: DEV \? "" : host, dev: DEV \}\)/);
    assert.ok(!/class: "badge demo"|class: `badge \$\{org/.test(js), "no page-own org line");
    // the person box is the shared combo
    assert.match(js, /makeCombo\(\{/);
    assert.match(js, /render: \(u\) => .*renderUser\(u\)/s);
    assert.match(js, /empty: USER_NOT_FOUND/);
    assert.match(js, /minChars: DEMO \? 0 : 2/);
    assert.ok(!/const message = \(m\)|aria-selected/.test(js), "the page keeps no list code of its own");
    // wording
    assert.match(html, /<h2 class="step">Pick a period<\/h2>/);
    assert.match(html, /for="period">Period</);
    assert.deepEqual(PERIODS.map((p) => p.label), ["Last 24 hours", "Last 7 days", "Last 30 days", "Last 90 days", "Choose dates"]);
    assert.match(html, /To \(including this day\)/);
    assert.match(html, /Changed by <span class="optional">\(optional\)<\/span>/);
    assert.match(html, /placeholder="Anyone: name, username or email"/);
    assert.match(js, /`Times use your time zone \(\$\{TZ\}\)\.`/);
    assert.match(html, />Kind<\/label>/);
    assert.match(html, />Search<\/label>/);
    assert.match(html, /placeholder="Part of the name, for example Account"/);
    assert.match(html, />Download CSV</);
    assert.match(html, />Copy for a ticket</, "the copied list is plain lines, not tab-separated");
    assert.ok(!/\t/.test(ticketText({ components: [comp({ member: "A" })], periodDetail: "x", personName: "", cov: coverage([]), tz: "UTC", orgName: "" })), "no tabs in the copied list");
    assert.match(html, />Copy package\.xml</);
    assert.match(html, />Download package\.xml</);
    for (const old of ["What changed, and when?", "Kind of component", "Words to look for", "Download the list (CSV for Excel)", "Copy the list shown", "empty means everyone", "What to know before you trust the list"]) assert.ok(!html.includes(old), old);
    // the limits fold: closed, counted from the real list, shared look
    assert.match(html, /<details class="how">\s*<summary id="limitSummary">/);
    assert.match(js, /Limits of this list \(\$\{limits\.length\}\)/);
    assert.match(js, /const limits = \[\.\.\.LIMITS, /);
    assert.ok(!/\.how summary/.test(css), "the summary uses the shared details.how look");
    // footer
    assert.match(html, /<p class="footer">Read-only: nothing in Salesforce is changed\.<\/p>/);
    assert.match(html, /id="xmlHint">Use the package\.xml with Salesforce CLI, Workbench or an IDE\./);
  });
}

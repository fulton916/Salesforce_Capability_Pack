// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the "Where is it used?" readers for a field in Apex, Visualforce, Lightning components (LWC and
// Aura) and email templates (issue #283), and for a text search in Apex (issue #367). Called from run_tests.mjs with its shared `test` function. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  apexReader, apexTextReader, visualforceReader, lightningComponentsReader, emailTemplatesReader,
  readApex, readVisualforce, readLightningComponents, readEmailTemplates,
  readApexText, matchText, matchCode, matchTemplate, bundlesOf, isHidden, templateKind, CODE_NOTE,
} from "../tools/flow-usage/flow-usage-code-read.js";
import { READERS, runReaders } from "../tools/flow-usage/flow-usage-readers.js";
import { normalizeReaderResult, coverageModel, statusText, coverageLines, coverageCsvRows, REASONS } from "../tools/flow-usage/flow-usage-coverage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const sample = () => JSON.parse(text("samples", "flow_usage.json"));

const IND = { kind: "field", object: "Account", field: "Industry", objectLabel: "Account", fieldLabel: "Industry" };
const EMAIL = { kind: "field", object: "Contact", field: "Email" };
const LSTATUS = { kind: "field", object: "Lead", field: "Status" };
const describeFn = async (o) => ({ Account: { label: "Account", fields: [] }, Lead: { label: "Lead", fields: [] } }[o] || null);

const fakeApi = (routes, log = []) => ({
  query: async (soql, opts = {}) => {
    log.push({ soql, tooling: !!opts.tooling });
    for (const [re, fn] of routes) if (re.test(soql)) return fn(soql);
    throw new Error(`no route for ${soql}`);
  },
});
const denied = () => { const e = new Error("INSUFFICIENT_ACCESS: no"); e.status = 403; e.errorCode = "INSUFFICIENT_ACCESS"; throw e; };

const CLASSES = [
  { Id: "01p000000000001AAA", Name: "CommentOnly", NamespacePrefix: null, Body: "public class CommentOnly {\n  // the Industry is set elsewhere\n}" },
  { Id: "01p000000000002AAA", Name: "StringOnly", NamespacePrefix: null, Body: "public class StringOnly { String h = 'industry'; }" },
  { Id: "01p000000000003AAA", Name: "OtherObject", NamespacePrefix: null, Body: "public class OtherObject { void f(Lead l) { l.Industry = 'x'; } }" },
  { Id: "01p000000000004AAA", Name: "Codes", NamespacePrefix: null, Body: "public class Codes { String IndustryCode; Object o = a.Industry__c; }" },
  { Id: "01p000000000005AAA", Name: "Scorer", NamespacePrefix: null, Body: "public class Scorer { Integer s(Account a) { return a.INDUSTRY == null ? 0 : 1; } }" },
  { Id: "01p000000000006AAA", Name: "Hidden", NamespacePrefix: "acme", Body: "(hidden)" },
  { Id: "01p000000000007AAA", Name: "PostInstall", NamespacePrefix: "acme", Body: "global class PostInstall { void f(Account a) { a.Industry = 'Tech'; } }" },
];
const TRIGGERS = [
  { Id: "01q000000000001AAA", Name: "AccountTrigger", NamespacePrefix: null, TableEnumOrId: "Account", Body: "trigger AccountTrigger on Account (before insert) { for (Account a : Trigger.new) a.Industry = 'x'; }" },
  { Id: "01q000000000002AAA", Name: "WidgetTrigger", NamespacePrefix: null, TableEnumOrId: "01I000000000001AAA", Body: "trigger WidgetTrigger on Widget__c (after update) { /* Industry */ }" },
];
const apexRoutes = (over = {}) => [
  [/^SELECT Id, Name, NamespacePrefix, Body FROM ApexClass$/, over.classes || (() => ({ records: CLASSES }))],
  [/^SELECT Id, Name, NamespacePrefix, TableEnumOrId, Body FROM ApexTrigger$/, over.triggers || (() => ({ records: TRIGGERS }))],
  [/FROM EntityDefinition WHERE DurableId IN/, () => ({ records: [{ DurableId: "01I000000000001AAA", QualifiedApiName: "Widget__c", Label: "Widget" }] })],
];

export async function run(test) {
  // ---------- code matching ----------

  await test("code: a mention in a comment, in quotes, a same-named field on another object all count as mentions, with a why that ranks them", () => {
    const c = matchCode(CLASSES[0].Body, IND);
    assert.deepEqual(c, { how: "mentions", why: "mentions Industry once; Account is not named in it" }, "comment");
    assert.equal(matchCode(CLASSES[1].Body, IND).how, "mentions", "text in quotes, other capitals");
    assert.equal(matchCode(CLASSES[2].Body, IND).why, "mentions Industry once; Account is not named in it", "Lead.Industry is an expected false hit");
    assert.equal(matchCode(CLASSES[4].Body, IND).why, "mentions Industry once; the code also names Account", "any capitals");
  });

  await test("code: a variable or property named like the field (email) matches too; the object named or not is said", () => {
    assert.equal(matchCode("let email = this.email;", EMAIL).why, "mentions Email 2 times; Contact is not named in it");
    assert.equal(matchCode("Contact c; c.Email = x;", EMAIL).why, "mentions Email once; the code also names Contact");
  });

  await test("code: whole words only: IndustryCode, Industry__c and myIndustry do not match Industry", () => {
    assert.equal(matchCode(CLASSES[3].Body, IND), null);
    assert.equal(matchCode("myIndustry = 1; IndustryType__c", IND), null);
    assert.equal(matchCode("x.Industry;", IND).how, "mentions");
    assert.equal(matchCode("", IND), null);
    assert.equal(matchCode(null, IND), null);
  });

  await test("code: a trigger on the target's object says so; a trigger on another object does not", () => {
    assert.equal(matchCode(TRIGGERS[0].Body, IND, { triggerObject: "Account" }).why, "trigger on Account; mentions Industry once");
    assert.equal(matchCode("trigger T on Lead (before insert) { l.Industry = 1; }", IND, { triggerObject: "Lead" }).why, "trigger on Lead; mentions Industry once; Account is not named in it");
  });

  await test("code: an LWC schema import is named, and the files a bundle mentions it in are listed", () => {
    const m = matchCode([{ file: "card.js", text: "import IND from '@salesforce/schema/Account.Industry';" }, { file: "card.html", text: "<template></template>" }], IND);
    assert.deepEqual(m, { how: "mentions", why: "imports Account.Industry; mentions Industry once in card.js" });
    const other = matchCode([{ file: "card.js", text: "import S from '@salesforce/schema/Lead.Industry';" }], IND);
    assert.equal(other.why, "mentions Industry once in card.js; Account is not named in it", "another object's import is only a mention");
  });

  await test("hidden: exactly (hidden) (spaces around allowed), nothing else", () => {
    assert.equal(isHidden("(hidden)"), true);
    assert.equal(isHidden(" (hidden)\n"), true);
    assert.equal(isHidden("// (hidden)\nclass A {}"), false);
    assert.equal(isHidden(null), false);
  });

  // ---------- Apex ----------

  await test("apex: every class and trigger read, REST queries with no LIMIT; hidden code named as unread; a readable managed class is searched; X of Y", async () => {
    const log = [];
    const progress = [];
    const r = await readApex(fakeApi(apexRoutes(), log), IND, { describe: describeFn, progress: (t) => progress.push(t) });
    assert.equal(r.state, "checked");
    assert.deepEqual(r.found.map((f) => [f.name, f.kind, f.how]), [
      ["CommentOnly", "Apex class", "mentions"], ["StringOnly", "Apex class", "mentions"], ["OtherObject", "Apex class", "mentions"],
      ["Scorer", "Apex class", "mentions"], ["acme__PostInstall", "Apex class", "mentions"],
      ["AccountTrigger", "Apex trigger", "mentions"], ["WidgetTrigger", "Apex trigger", "mentions"],
    ]);
    assert.equal(r.found.find((f) => f.name === "AccountTrigger").objectLabel, "Account");
    assert.equal(r.found.find((f) => f.name === "WidgetTrigger").objectLabel, "Widget__c", "a custom object Id is turned into its name");
    assert.match(r.found.find((f) => f.name === "WidgetTrigger").why, /^trigger on Widget__c; mentions Industry once; Account is not named in it$/);
    assert.equal(r.of, 9);
    assert.equal(r.read, 8);
    assert.deepEqual(r.unread, [{ name: "acme__Hidden (Apex class)", reason: "hidden" }]);
    assert.deepEqual(r.notes, [CODE_NOTE]);
    assert.ok(log.filter((l) => !/EntityDefinition/.test(l.soql)).every((l) => !l.tooling && !/LIMIT/i.test(l.soql)), "REST queries, no LIMIT");
    assert.deepEqual(log.slice(0, 2).map((l) => l.soql), ["SELECT Id, Name, NamespacePrefix, Body FROM ApexClass", "SELECT Id, Name, NamespacePrefix, TableEnumOrId, Body FROM ApexTrigger"]);
    assert.ok(progress.length > 0);
  });

  await test("apex: both lists failing is notChecked with the reason; one failing keeps the other and counts the failed list as one unread item", async () => {
    const both = await readApex(fakeApi(apexRoutes({ classes: denied, triggers: denied })), IND, { describe: describeFn });
    assert.equal(both.state, "notChecked");
    assert.equal(both.reason, "noPermission");
    assert.match(both.raw, /Apex classes: INSUFFICIENT_ACCESS/);
    const half = await readApex(fakeApi(apexRoutes({ triggers: () => { throw new Error("boom"); } })), IND, { describe: describeFn });
    assert.equal(half.state, "checked");
    assert.equal(half.found.length, 5);
    assert.equal(half.of, 8);
    assert.equal(half.read, 6);
    assert.deepEqual(half.unread.at(-1), { name: "Apex triggers (the list could not be read)", reason: "failed" });
    const line = coverageModel({ target: IND, flows: { failed: true }, dep: { status: "standard" }, readers: [{ place: "apex", result: half }] }).lines.find((l) => l.id === "apex");
    assert.equal(line.state, "partial", "never shown as fully checked");
    assert.equal(statusText(line), "Checked 6 of 8: 5 found; 2 could not be read (1 hidden code from an installed package, 1 failed)");
  });

  await test("apex: a row with no Body at all is unread (no permission), never skipped", async () => {
    const r = await readApex(fakeApi(apexRoutes({ classes: () => ({ records: [{ Id: "01p000000000009AAA", Name: "NoBody", Body: null }] }), triggers: () => ({ records: [] }) })), IND, { describe: describeFn });
    assert.deepEqual(r.unread, [{ name: "NoBody (Apex class; Salesforce returned no text)", reason: "noPermission" }]);
    assert.equal(r.of, 1);
    assert.equal(r.read, 0);
  });

  // ---------- Visualforce ----------

  await test("visualforce: pages and components searched (REST); hidden markup named; a failed query is notChecked", async () => {
    const log = [];
    const routes = [
      [/^SELECT Id, Name, NamespacePrefix, Markup FROM ApexPage$/, () => ({ records: [
        { Id: "066000000000001AAA", Name: "AcctView", Markup: "<apex:page standardController=\"Account\"><apex:outputField value=\"{!account.Industry}\"/></apex:page>" },
        { Id: "066000000000002AAA", Name: "Plain", Markup: "<apex:page>Hello</apex:page>" },
        { Id: "066000000000003AAA", Name: "Secret", NamespacePrefix: "acme", Markup: "(hidden)" },
      ] })],
      [/^SELECT Id, Name, NamespacePrefix, Markup FROM ApexComponent$/, () => ({ records: [{ Id: "099000000000001AAA", Name: "Picker", Markup: "<apex:component><!-- industry --></apex:component>" }] })],
    ];
    const r = await readVisualforce(fakeApi(routes, log), IND, {});
    assert.deepEqual(r.found.map((f) => [f.name, f.kind, f.why]), [
      ["AcctView", "Visualforce page", "mentions Industry once; the code also names Account"],
      ["Picker", "Visualforce component", "mentions Industry once; Account is not named in it"],
    ]);
    assert.equal(r.of, 4);
    assert.equal(r.read, 3);
    assert.deepEqual(r.unread, [{ name: "acme__Secret (Visualforce page)", reason: "hidden" }]);
    assert.ok(log.every((l) => !l.tooling));
    const failed = await readVisualforce(fakeApi([[/ApexPage|ApexComponent/, () => { throw new Error("down"); }]]), IND, {});
    assert.equal(failed.state, "notChecked");
    assert.equal(failed.reason, "failed");
  });

  // ---------- Lightning components ----------

  await test("lightning components: one item per bundle (LWC and Aura), schema import named, a bundle with a hidden file is unread; Tooling queries", async () => {
    const log = [];
    const lwc = [
      { Id: "0Rd000000000001AAA", FilePath: "lwc/card/card.js", Source: "import IND from '@salesforce/schema/Account.Industry';", LightningComponentBundleId: "0Rb000000000001AAA", LightningComponentBundle: { DeveloperName: "card", NamespacePrefix: null } },
      { Id: "0Rd000000000002AAA", FilePath: "lwc/card/card.html", Source: "<template>{industry}</template>", LightningComponentBundleId: "0Rb000000000001AAA", LightningComponentBundle: { DeveloperName: "card", NamespacePrefix: null } },
      { Id: "0Rd000000000003AAA", FilePath: "lwc/other/other.js", Source: "export default class Other {}", LightningComponentBundleId: "0Rb000000000002AAA", LightningComponentBundle: { DeveloperName: "other", NamespacePrefix: null } },
      { Id: "0Rd000000000004AAA", FilePath: "lwc/chart/chart.js", Source: "(hidden)", LightningComponentBundleId: "0Rb000000000003AAA", LightningComponentBundle: { DeveloperName: "chart", NamespacePrefix: "acme" } },
      { Id: "0Rd000000000005AAA", FilePath: "lwc/chart/chart.js-meta.xml", Source: "<LightningComponentBundle/>", LightningComponentBundleId: "0Rb000000000003AAA", LightningComponentBundle: { DeveloperName: "chart", NamespacePrefix: "acme" } },
    ];
    const aura = [
      { Id: "0Ad000000000001AAA", DefType: "COMPONENT", Source: "<aura:component><aura:attribute name=\"Industry\"/></aura:component>", AuraDefinitionBundleId: "0Ab000000000001AAA", AuraDefinitionBundle: { DeveloperName: "Picker", NamespacePrefix: "ns" } },
      { Id: "0Ad000000000002AAA", DefType: "CONTROLLER", Source: "({ f: function (c) { var a = 'Account'; } })", AuraDefinitionBundleId: "0Ab000000000001AAA", AuraDefinitionBundle: { DeveloperName: "Picker", NamespacePrefix: "ns" } },
    ];
    const routes = [
      [/FROM LightningComponentResource$/, () => ({ records: lwc })],
      [/FROM AuraDefinition$/, () => ({ records: aura })],
    ];
    const r = await readLightningComponents(fakeApi(routes, log), IND, {});
    assert.deepEqual(r.found.map((f) => [f.name, f.kind, f.why]), [
      ["card", "LWC", "imports Account.Industry; mentions Industry 2 times in card.js, card.html"],
      ["ns__Picker", "Aura", "mentions Industry once in component; the code also names Account"],
    ]);
    assert.equal(r.of, 4, "4 bundles, not 7 files");
    assert.equal(r.read, 3);
    assert.deepEqual(r.unread, [{ name: "acme__chart (LWC)", reason: "hidden" }]);
    assert.ok(log.length === 2 && log.every((l) => l.tooling && !/LIMIT/i.test(l.soql)));
    assert.match(log[0].soql, /^SELECT Id, FilePath, Source, LightningComponentBundleId, LightningComponentBundle\.DeveloperName, LightningComponentBundle\.NamespacePrefix FROM LightningComponentResource$/);
    assert.match(log[1].soql, /^SELECT Id, DefType, Source, AuraDefinitionBundleId, AuraDefinitionBundle\.DeveloperName, AuraDefinitionBundle\.NamespacePrefix FROM AuraDefinition$/);
  });

  await test("lightning components: a partly hidden bundle that mentions the field in a readable file is found AND counted as unread", async () => {
    const rows = [
      { Id: "0Rd000000000001AAA", FilePath: "lwc/x/x.js", Source: "(hidden)", LightningComponentBundleId: "0Rb000000000009AAA", LightningComponentBundle: { DeveloperName: "x", NamespacePrefix: "acme" } },
      { Id: "0Rd000000000002AAA", FilePath: "lwc/x/x.html", Source: "<p>{account.Industry}</p>", LightningComponentBundleId: "0Rb000000000009AAA", LightningComponentBundle: { DeveloperName: "x", NamespacePrefix: "acme" } },
    ];
    const r = await readLightningComponents(fakeApi([[/LightningComponentResource/, () => ({ records: rows })], [/AuraDefinition/, () => ({ records: [] })]]), IND, {});
    assert.equal(r.found.length, 1);
    assert.match(r.found[0].why, /\(some of its files are hidden\)$/);
    assert.deepEqual(r.unread, [{ name: "acme__x (LWC)", reason: "hidden" }]);
    assert.equal(bundlesOf(rows, "LWC").length, 1);
  });

  await test("lightning components: the Aura list failing keeps the LWC bundles and counts the failed list", async () => {
    const r = await readLightningComponents(fakeApi([[/LightningComponentResource/, () => ({ records: [] })], [/AuraDefinition/, denied]]), IND, {});
    assert.equal(r.state, "checked");
    assert.deepEqual(r.unread, [{ name: "Aura files (the list could not be read)", reason: "noPermission" }]);
    assert.equal(r.of, 1);
    assert.equal(r.read, 0);
  });

  // ---------- email templates ----------

  const T = (o) => ({ Id: "00X000000000001AAA", Name: "T", DeveloperName: "T", NamespacePrefix: null, TemplateType: "text", UiType: null, Subject: null, Body: null, HtmlValue: null, Markup: null, ...o });

  await test("templates: only the qualified merge field counts; another object's same-named field and a bare name do not", () => {
    assert.deepEqual(matchTemplate(T({ Body: "Status: {!Lead.Status}" }), LSTATUS), { how: "mentions", why: "names Lead.Status in the text body" });
    assert.deepEqual(matchTemplate(T({ HtmlValue: "<p>{{{Lead.Status}}}</p>", Subject: "{{{lead.status}}}" }), LSTATUS), { how: "mentions", why: "names Lead.Status in the subject, HTML body" });
    assert.equal(matchTemplate(T({ Body: "{!Case.Status} Status is open" }), LSTATUS), null, "Case.Status and a bare Status are not Lead.Status");
    assert.equal(matchTemplate(T({ Body: "{!Lead.StatusCode__c} {!MyLead.Status}" }), LSTATUS), null, "whole names only");
    assert.equal(matchTemplate(T({ Markup: "{!relatedTo.Account.Industry}" }), IND).why, "names Account.Industry in the Visualforce markup", "a path ending in Account.Industry");
  });

  await test("templates: Recipient.Field is 'may' for Contact, Lead and User; a Visualforce recipientType decides it", () => {
    assert.deepEqual(matchTemplate(T({ UiType: "SFX", HtmlValue: "Hi {{{Recipient.Status}}}" }), LSTATUS), { how: "may", why: "names Recipient.Status in the HTML body; the recipient may be a Lead" });
    assert.equal(matchTemplate(T({ HtmlValue: "{{{Recipient.Industry}}}" }), IND), null, "an Account is never a recipient");
    assert.equal(matchTemplate(T({ Markup: "<messaging:emailTemplate recipientType=\"Lead\">{!recipient.Status}</messaging:emailTemplate>" }), LSTATUS).how, "mentions");
    assert.equal(matchTemplate(T({ Markup: "<messaging:emailTemplate recipientType=\"Contact\">{!recipient.Status}</messaging:emailTemplate>" }), LSTATUS), null, "the recipient is a Contact");
  });

  await test("templates: relatedTo.Field is 'may' with no relatedToType, 'mentions' when it is the target's object, nothing for another object", () => {
    assert.equal(matchTemplate(T({ Markup: "<messaging:emailTemplate>{!relatedTo.Status}</messaging:emailTemplate>" }), LSTATUS).how, "may");
    const m = matchTemplate(T({ Markup: "<messaging:emailTemplate relatedToType=\"Lead\">{!relatedTo.Status}</messaging:emailTemplate>" }), LSTATUS);
    assert.deepEqual(m, { how: "mentions", why: "names relatedTo.Status in the Visualforce markup; the related record is a Lead" });
    assert.equal(matchTemplate(T({ Markup: "<messaging:emailTemplate relatedToType=\"Case\">{!relatedTo.Status}</messaging:emailTemplate>" }), LSTATUS), null);
    assert.match(matchTemplate(T({ Markup: "<x relatedToType='Account'>{!relatedTo.Industry}</x>" }), IND).why, /is an Account$/);
  });

  await test("templates: kinds, hidden templates, names with namespace; one REST query with every text column", async () => {
    assert.equal(templateKind({ UiType: "SFX", TemplateType: "custom" }), "Lightning template");
    assert.equal(templateKind({ TemplateType: "visualforce" }), "Visualforce template");
    assert.equal(templateKind({ TemplateType: "html" }), "Classic template");
    const log = [];
    const rows = [
      T({ Id: "00X000000000001AAA", Name: "Lead Hello", DeveloperName: "Lead_Hello", Body: "{!Lead.Status}" }),
      T({ Id: "00X000000000002AAA", Name: "Case Done", DeveloperName: "Case_Done", TemplateType: "html", HtmlValue: "{!Case.Status}" }),
      T({ Id: "00X000000000003AAA", Name: "Managed", DeveloperName: "Managed", NamespacePrefix: "acme", TemplateType: "visualforce", Markup: "(hidden)" }),
    ];
    const r = await readEmailTemplates(fakeApi([[/^SELECT Id, Name, DeveloperName, NamespacePrefix, TemplateType, UiType, Subject, Body, HtmlValue, Markup FROM EmailTemplate$/, () => ({ records: rows })]], log), LSTATUS, {});
    assert.deepEqual(r.found, [{ name: "Lead Hello (Lead_Hello)", kind: "Email template", how: "mentions", why: "Classic template; names Lead.Status in the text body" }]);
    assert.deepEqual(r.unread, [{ name: "Managed (acme__Managed) (Email template)", reason: "hidden" }]);
    assert.equal(r.of, 3);
    assert.equal(r.read, 2);
    assert.match(r.notes[0], /Lead\.Status; the same field name on another object is not counted/);
    assert.ok(!log[0].tooling);
    const failed = await readEmailTemplates(fakeApi([[/EmailTemplate/, denied]]), LSTATUS, {});
    assert.deepEqual([failed.state, failed.reason], ["notChecked", "noPermission"]);
  });

  // ---------- the coverage list ----------

  await test("coverage: a reader's notes and the hidden reason survive normalising; the line shows the note, never 'none found' with hidden items", () => {
    const raw = { state: "checked", found: [], read: 2, of: 3, unread: [{ name: "acme__X (Apex class)", reason: "hidden" }], notes: [CODE_NOTE, "", null, 5] };
    const n = normalizeReaderResult(raw);
    assert.deepEqual(n.notes, [CODE_NOTE, "5"]);
    assert.deepEqual(n.unread, [{ name: "acme__X (Apex class)", reason: "hidden" }]);
    assert.deepEqual(normalizeReaderResult({ state: "checked", found: [] }).notes, []);
    assert.ok(REASONS.hidden.short && REASONS.hidden.text);
    const m = coverageModel({ target: IND, flows: { failed: true }, dep: { status: "standard" }, readers: [{ place: "apex", result: raw }] });
    const line = m.lines.find((l) => l.id === "apex");
    assert.equal(line.state, "partial");
    assert.equal(statusText(line), "Checked 2 of 3: 0 found; 1 could not be read (1 hidden code from an installed package)");
    assert.deepEqual(line.notes, [CODE_NOTE, "5"]);
    const ticket = coverageLines(m).join("\n");
    assert.ok(ticket.includes(`  Note: ${CODE_NOTE}`));
    assert.ok(!/none found/i.test(statusText(line)) && !/not used anywhere/i.test(ticket));
    assert.ok(coverageCsvRows(m).some((row) => row[0] === "Apex classes and triggers" && /hidden code from an installed package/.test(row[5])));
  });

  await test("coverage: ticket text and CSV name every unread item with its reason, and the CSV carries the place's notes", () => {
    const unread = [
      { name: "devedapp__DeveloperEditionUtils (Apex class)", reason: "hidden" },
      { name: "acme__Other (Apex class)", reason: "hidden" },
      { name: "Apex classes (list)", reason: "failed" },
    ];
    const raw = { state: "checked", found: [], read: 2, of: 5, unread, notes: [CODE_NOTE] };
    const m = coverageModel({ target: IND, flows: { failed: true }, dep: { status: "standard" }, readers: [{ place: "apex", result: raw }] });
    const ticket = coverageLines(m);
    for (const u of unread) assert.ok(ticket.includes(`  Could not be read: ${u.name}: ${REASONS[u.reason].short}`), u.name);
    assert.ok(ticket.includes("  Could not be read: devedapp__DeveloperEditionUtils (Apex class): hidden code from an installed package"));
    const rows = coverageCsvRows(m);
    const status = rows.find((r) => r[0] === "Apex classes and triggers" && r[1] === "Checked in part");
    assert.ok(status[5].endsWith(`; ${CODE_NOTE}`), "the note is joined to the status row's Note");
    const notRead = rows.filter((r) => r[0] === "Apex classes and triggers" && r[1] === "Could not be read");
    assert.deepEqual(notRead.map((r) => [r[3], r[5]]), unread.map((u) => [u.name, `Not read: ${REASONS[u.reason].short}`]));
    assert.ok(notRead.every((r) => r.length === rows[1].length));
  });

  // ---------- custom fields, and a text search in Apex (issue #367) ----------

  await test("Apex, custom field: a name only in quotes, a namespaced name, and a lookup by its relationship name are found and said", () => {
    const S = { kind: "field", object: "Account", field: "Status__c" };
    assert.equal(matchCode("Map<String, String> m = new Map<String, String>{ 'x' => 'Status__c' };", S).why, "mentions Status__c once; Account is not named in it");
    assert.equal(matchCode("a.Old_Status__c = 1; a.Status__code = 2;", S), null, "only the whole word");
    assert.equal(matchCode("Account a; a.ns__Rank__c = 1;", { ...S, field: "ns__Rank__c" }).how, "mentions");
    const P = { kind: "field", object: "Account", field: "Partner__c" };
    assert.equal(matchCode("Account a; String s = a.Partner__r.Name + a.Partner__r.Code__c;", P).why, "mentions Partner__r (its relationship name) 2 times; the code also names Account");
    assert.equal(matchCode("Account a; a.Partner__c = b.Id; s = a.Partner__r.Name;", P).why, "mentions Partner__c once and Partner__r (its relationship name) once; the code also names Account");
    assert.match(matchCode([{ file: "x.js", text: "import N from '@salesforce/schema/Account.Partner__r.Name';" }], P).why, /^imports Account\.Partner__r; mentions Partner__r/);
    assert.equal(matchCode("Case c; c.Owner.Name = 'x';", { kind: "field", object: "Case", field: "OwnerId" }), null, "a standard lookup is not looked for by its relationship name");
  });

  await test("Apex and Lightning components: every find carries the component's Id, which is the bundle's for a component", async () => {
    const api = fakeApi([[/FROM ApexClass$/, () => ({ records: CLASSES })], [/FROM ApexTrigger$/, () => ({ records: [{ Id: "01q000000000001AAA", Name: "T", NamespacePrefix: null, TableEnumOrId: "Account", Body: "trigger T on Account (before insert) { Industry }" }] })]]);
    const r = await readApex(api, IND, { describe: describeFn });
    assert.ok(r.found.length > 1);
    assert.ok(r.found.every((f) => /^01[pq]0/.test(f.id)));
    const demo = sample().readers;
    const l = await readLightningComponents(null, IND, { demo });
    assert.deepEqual(l.found.map((f) => [f.name, f.id.slice(0, 3)]), [["accountBadge", "0Rb"], ["IndustryPicker", "0Ab"]]);
  });

  await test("Apex, text search: any capitals, inside a word, both Id forms, how many times, which lines and one short piece of the code", () => {
    const body = "public class A {\n  String a = 'Hello World';\r\n  // hello again, helloHELLO\n}";
    assert.deepEqual(matchText(body, "hello"), { how: "contains", why: "found 4 times, on lines 2 and 3: “…ublic class A { String a = 'Hello World'; // hello again, he…”" });
    assert.equal(matchText("x\ry\rfind", "find").why, "found once, on line 3: “x y find”");
    assert.equal(matchText("nothing", "hello"), null);
    assert.equal(matchText("a+b", "a.b"), null, "not a pattern");
    const many = Array.from({ length: 1200 }, () => "// find me").join("\n");
    assert.match(matchText(many, "FIND ME").why, /^found 1,200 times, on 1,200 lines, the first 5 are 1, 2, 3, 4 and 5: “/);
    const id18 = "001000000000001AAA";
    for (const wanted of [id18, id18.slice(0, 15)]) {
      assert.match(matchText(`x = '${id18}'; y = '${id18.slice(0, 15)}';`, wanted).why, /^found 2 times, on line 1:/, `${wanted}: each place once`);
    }
    const long = "x".repeat(200);
    assert.equal(matchText(`${"a".repeat(100)}${long}${"b".repeat(100)}`, long).why, `found once, on line 1: “…${"a".repeat(30)}${long}${"b".repeat(30)}…”`);
  });

  await test("Apex, text search: every class and trigger of the same download; hidden, missing, failed and stopped lists as in a field search", async () => {
    const rows = [{ Id: "01p000000000001AAA", Name: "Has", NamespacePrefix: null, Body: "// hello" }, { Id: "01p000000000002AAA", Name: "Hid", NamespacePrefix: "ns", Body: "(hidden)" }, { Id: "01p000000000003AAA", Name: "Gone", NamespacePrefix: null, Body: null }];
    const target = { kind: "text", text: "Hello" };
    const log = [];
    const routes = (trig) => [[/FROM ApexClass$/, () => ({ records: rows })], [/FROM ApexTrigger$/, trig]];
    const ok = await readApexText(fakeApi(routes(() => ({ records: [{ Id: "01q000000000001AAA", Name: "Trig", TableEnumOrId: "Account", NamespacePrefix: null, Body: "trigger Trig on Account (before insert) { hello(); }" }] })), log), target, { describe: describeFn });
    assert.deepEqual(ok.found.map((f) => [f.name, f.kind, f.objectLabel || "", f.how]), [["Has", "Apex class", "", "contains"], ["Trig", "Apex trigger", "Account", "contains"]]);
    assert.deepEqual([ok.read, ok.of, ok.unread.map((u) => u.reason).sort()], [2, 4, ["hidden", "noPermission"]]);
    const field = [];
    await readApex(fakeApi(routes(() => ({ records: [] })), field), IND, { describe: describeFn });
    assert.deepEqual(log.map((l) => l.soql), field.map((l) => l.soql), "the same queries, so the page holds them once");
    const half = await readApexText(fakeApi(routes(() => denied())), target, { describe: describeFn });
    assert.ok(half.unread.some((u) => u.name === "Apex triggers (the list could not be read)" && u.reason === "noPermission"));
    let n = 0;
    const stop = await readApexText(fakeApi(routes(() => ({ records: [] }))), target, { describe: describeFn, stopped: () => n++ > 0 });
    assert.ok(stop.unread.some((u) => u.name === "Apex triggers" && u.reason === "stopped"));
    const none = await readApexText(fakeApi([]), target, { describe: describeFn, stopped: () => true });
    assert.deepEqual([none.state, none.reason], ["notChecked", "stopped"]);
  });

  await test("demo: a text search finds the class that names the custom field only in quotes", async () => {
    const [{ place, result }] = await runReaders(null, { kind: "text", text: "status__c'" }, { demo: sample().readers });
    assert.equal(place, "apex");
    assert.deepEqual(result.found.map((f) => f.name), ["Status_Import_Map"]);
    assert.match(result.found[0].why, /^found once, on line 4: “/);
  });

  // ---------- registration ----------

  await test("the readers are registered after buttons and links; Apex and Lightning components apply to custom fields too, and Apex to a text search", () => {
    assert.deepEqual(READERS.map((r) => r.place).slice(8, 13), ["apex", "apex", "visualforce", "lightningComponents", "emailTemplates"]);
    for (const r of [apexReader, visualforceReader, lightningComponentsReader, emailTemplatesReader]) {
      assert.equal(r.applies(IND), true);
      assert.equal(r.applies({ kind: "field", object: "Account", field: "Status__c" }), r === apexReader || r === lightningComponentsReader);
      assert.equal(r.applies({ kind: "text", text: "Industry" }), false);
      assert.equal(r.applies({ kind: "object", object: "Account" }), false);
      assert.equal(r.applies(null), false);
    }
    assert.equal(apexTextReader.applies({ kind: "text", text: "Industry" }), true);
    for (const t of [{ kind: "text", text: " " }, IND, { kind: "object", object: "Account" }, null]) assert.equal(apexTextReader.applies(t), false);
  });

  // ---------- the demo ----------

  await test("demo: Account.Industry and Lead.Industry through the same matching; hidden demo items are named; every line has its note", async () => {
    const demo = sample().readers;
    const mine = [apexReader, visualforceReader, lightningComponentsReader, emailTemplatesReader];
    const out = Object.fromEntries((await runReaders(null, IND, { describe: async () => null, demo }, mine)).map((o) => [o.place, o.result]));
    assert.deepEqual(out.apex.found.map((f) => [f.name, f.why]), [
      ["AccountScoring", "mentions Industry once; the code also names Account"],
      ["LeadRouter", "mentions Industry 2 times; Account is not named in it"],
      ["ImportNotes", "mentions Industry 2 times; Account is not named in it"],
      ["AccountTrigger", "trigger on Account; mentions Industry 3 times"],
    ]);
    assert.deepEqual([out.apex.read, out.apex.of], [22, 23]);
    assert.deepEqual(out.apex.unread, [{ name: "acme__ChartHelper (Apex class)", reason: "hidden" }]);
    assert.deepEqual(out.visualforce.found.map((f) => f.name), ["AccountOverview"]);
    assert.deepEqual(out.visualforce.unread, [{ name: "acme__Dashboard (Visualforce page)", reason: "hidden" }]);
    assert.deepEqual(out.lightningComponents.found.map((f) => [f.name, f.kind]), [["accountBadge", "LWC"], ["IndustryPicker", "Aura"]]);
    assert.match(out.lightningComponents.found[0].why, /^imports Account\.Industry/);
    assert.deepEqual(out.lightningComponents.unread, [{ name: "acme__chart (LWC)", reason: "hidden" }]);
    assert.deepEqual(out.emailTemplates.found.map((f) => [f.name, f.how]), [
      ["Account Summary (Account_Summary)", "mentions"], ["Opportunity Won (Opportunity_Won)", "mentions"], ["Account Review (Account_Review)", "mentions"],
    ]);
    assert.deepEqual(out.emailTemplates.unread, [{ name: "Partner Notice (acme__Partner_Notice) (Email template)", reason: "hidden" }]);
    for (const r of Object.values(out)) assert.equal(r.notes.length, 1);
    const lead = Object.fromEntries((await runReaders(null, { kind: "field", object: "Lead", field: "Industry" }, { describe: async () => null, demo }, mine)).map((o) => [o.place, o.result]));
    assert.deepEqual(lead.emailTemplates.found.map((f) => [f.name, f.how]), [["Lead Welcome (Lead_Welcome)", "may"]]);
    const m = coverageModel({ target: IND, flows: { failed: true }, dep: { status: "standard" }, readers: await runReaders(null, IND, { describe: async () => null, demo }) });
    for (const id of ["apex", "visualforce", "lightningComponents", "emailTemplates"]) {
      const l = m.lines.find((x) => x.id === id);
      assert.equal(l.state, "partial", id);
      assert.equal(l.notes.length, 1, id);
      assert.match(statusText(l), /could not be read \(1 hidden code from an installed package\)$/, id);
    }
  });

  await test("demo: placeholder ids only (no real Salesforce Ids) in the new sections", () => {
    const r = sample().readers;
    const ids = JSON.stringify({ a: r.apex, b: r.visualforce, c: r.lightningComponents, d: r.emailTemplates }).match(/\b[0-9A-Za-z]{18}\b/g) || [];
    assert.ok(ids.length > 0);
    for (const id of ids.filter((x) => /\d/.test(x))) assert.match(id, /^(01p|01q|066|099|0Rd|0Rb|0Ad|0Ab|00X)0{9}\d{3}AAA$/, id);
  });

  // ---------- guards ----------

  await test("code reader file: licence first, read-only, no fetch, no HTML insertion, no write verbs, only api.query", () => {
    const f = "tools/flow-usage/flow-usage-code-read.js";
    const t = text(...f.split("/"));
    assert.ok(t.startsWith("// Copyright (c) 2026 Sean R Fulton."), "licence comment first");
    for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.", "document.", "window.", "fetch(", "XMLHttpRequest", "eval(", "method:"]) assert.ok(!t.includes(bad), `${f} contains ${bad}`);
    const code = t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "").replace(/"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, (s) => (/^"SELECT /.test(s) ? s : '""'));
    assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT|POST|PATCH|PUT)\b/.test(code), `${f}: a write verb`);
    assert.ok(!/\bapi\.(get|post|patch|delete|put|fetch)\b/i.test(t), "only api.query is used");
    assert.ok(!/\bLIMIT\b/.test(code), "no LIMIT: every row is read");
    assert.ok(!/textContent|createElement/.test(code), "no page code here");
  });
}

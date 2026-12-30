// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the "Where is it used?" reader of custom buttons and links (issue #367): merge fields in both styles, values filled
// in on a new record, JavaScript, hidden and empty links. Called from run_tests.mjs with its shared `test` function. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { buttonsReader, readButtons, matchLink, mergeExpressions, prefilledFields, linkThing, BUTTONS_NOTE } from "../tools/flow-usage/flow-usage-buttons-read.js";
import { describeBook } from "../tools/flow-usage/flow-usage-formula-read.js";
import { READERS, runReaders } from "../tools/flow-usage/flow-usage-readers.js";
import { coverageModel, coverageLines, coverageCsvRows } from "../tools/flow-usage/flow-usage-coverage.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const sample = () => JSON.parse(text("samples", "flow_usage.json"));

const f = (name, label, relationshipName, referenceTo) => ({ name, label, relationshipName, referenceTo });
const D = {
  Account: { label: "Account", fields: [f("Name", "Account Name"), f("Industry", "Industry"), f("Status__c", "Customer Status"), f("BillingAddress", "Billing Address"), f("BillingCity", "Billing City"), f("Partner__c", "Partner", "Partner__r", ["Partner__c"])] },
  Contact: { label: "Contact", fields: [f("FirstName", "First Name"), f("Status__c", "Status"), f("AccountId", "Account ID", "Account", ["Account"])] },
  Case: { label: "Case", fields: [f("Status", "Status"), f("AccountId", "Account ID", "Account", ["Account"])] },
  Opportunity: { label: "Opportunity", fields: [f("TrackingNumber__c", "Tracking Number"), f("AccountId", "Account ID", "Account", ["Account"])] },
  Partner__c: { label: "Partner", fields: [f("Status__c", "Status"), f("ns__Rank__c", "Rank")] },
};
const describe = async (o) => D[o] || null;
const T = (object, field) => ({ kind: "field", object, field, objectLabel: D[object]?.label || object, fieldLabel: D[object]?.fields.find((x) => x.name === field)?.label || field });
const match = (url, object, target, isCode = false) => matchLink({ url, object, isCode }, target, describeBook(describe));

const fakeApi = (routes, log = []) => ({
  query: async (soql, opts = {}) => {
    log.push({ soql, tooling: !!opts.tooling });
    for (const [re, fn] of routes) if (re.test(soql)) return fn(soql);
    throw new Error(`no route for ${soql}`);
  },
});
const link = (n, Name, over = {}) => ({ Id: `00b00000000000${n}AAA`, Name, MasterLabel: Name.replace(/_/g, " "), EntityDefinitionId: "Account", LinkType: "url", DisplayType: "B", Url: "https://example.com", NamespacePrefix: null, ...over });

export async function run(test) {
  await test("buttons: a merge field in the new style is found by its object, also in a function, through a relationship and through a longer path", async () => {
    const S = T("Account", "Status__c");
    const said = { how: "mentions", why: "Account.Status__c in the URL" };
    assert.deepEqual(await match("https://x.example.com?s={!Account.Status__c}", "Account", S), said);
    assert.deepEqual(await match("https://x.example.com?s={!Account.Status__c}", "Case", S), said, "a related object of the link's object");
    assert.deepEqual(await match('https://x.example.com?s={!IF(ISPICKVAL(Account.Status__c, "New}"), URLENCODE(Account.Name), "")}', "Account", S), said, "a brace in quotes does not end the merge field");
    assert.equal(await match("https://x.example.com?s={!Contact.Status__c}", "Account", S), null, "the same field name on another object");
    assert.equal(await match('https://x.example.com?s={!IF(TRUE, "Account.Status__c", "")}', "Account", S), null, "text in quotes is not a field");
    assert.deepEqual(await match("{!Partner__r.Status__c}", "Account", T("Partner__c", "Status__c")), { how: "mentions", why: "Partner__c.Status__c through Partner__r, in the URL" });
    assert.deepEqual(await match("{!Partner__r.ns__Rank__c}", "Account", T("Partner__c", "ns__Rank__c")), { how: "mentions", why: "Partner__c.ns__Rank__c through Partner__r, in the URL" });
    assert.equal((await match("{!Contact.Account.Industry}", "Contact", T("Account", "Industry"))).how, "mentions");
    assert.deepEqual(await match("{!Partner__r.Status__c}", "Account", T("Account", "Partner__c")), { how: "mentions", why: "Account.Partner__c through Partner__r.Status__c, in the URL" }, "the lookup itself is used too");
    assert.equal((await match("{!$User.Department}", "", T("User", "Department"))).how, "mentions");
  });

  await test("buttons: a merge field in the old style is found by label or API name, whatever the capitals, spaces and underscores", async () => {
    const said = (why) => ({ how: "mentions", why: `${why} in the URL` });
    assert.deepEqual(await match("?t={!Opportunity_Tracking_Number}", "Opportunity", T("Opportunity", "TrackingNumber__c")), said("Opportunity.TrackingNumber__c"));
    assert.deepEqual(await match("?t={!Contact_FirstName}", "Contact", T("Contact", "FirstName")), said("Contact.FirstName"));
    assert.deepEqual(await match("?t={!Account_Customer_Status}", "Account", T("Account", "Status__c")), said("Account.Status__c"));
    assert.deepEqual(await match("?t={!URLENCODE(Account_Industry)}", "Case", T("Account", "Industry")), said("Account.Industry"));
    assert.equal(await match("?t={!Account_Industry_Code}", "Account", T("Account", "Industry")), null, "a longer name is another field");
    assert.equal(await match("?t={!Contact_Status}", "Contact", T("Case", "Status")), null, "another object");
    const zone = { ...T("Account", "Zone__c"), fieldLabel: "Größe (m²)" };
    assert.deepEqual(await match("?t={!Account_Größe_m²}", "Account", zone), said("Account.Zone__c"), "letters outside a-z, and signs left out");
    assert.equal(await match("?t={!Account_Gröe}", "Account", zone), null);
  });

  await test("buttons: a compound address or name that includes the field may be it, in both styles", async () => {
    const why = "Account.BillingAddress, which includes BillingCity, in the URL";
    assert.deepEqual(await match("?a={!Account.BillingAddress}", "Account", T("Account", "BillingCity")), { how: "may", why });
    assert.deepEqual(await match("?a={!Account_BillingAddress}", "Account", T("Account", "BillingCity")), { how: "may", why });
    assert.deepEqual(await match("?a={!Account_BillingAddress}&c={!Account.BillingCity}", "Account", T("Account", "BillingCity")), { how: "mentions", why: `${why}; Account.BillingCity in the URL` }, "both places are named, the surer word wins");
  });

  await test("buttons: a value filled in on a new record is a use on the object in the address, encoded or not, or built in a merge field", async () => {
    const S = T("Contact", "Status__c");
    const said = { how: "uses", why: "fills in Status__c on a new Contact" };
    assert.deepEqual(await match("/lightning/o/Contact/new?defaultFieldValues=AccountId={!Account.Id},Status__c=New", "Account", S), said);
    assert.deepEqual(await match("/lightning/o/Contact/new?defaultFieldValues=AccountId%3D{!Account.Id}%2CStatus__c%3DNew&nooverride=1", "Account", S), said);
    assert.deepEqual(await match("/lightning/o/Contact/new?defaultFieldValues=AccountId%253D1%252CStatus__c%253DNew", "Account", S), said, "encoded twice");
    assert.deepEqual(await match('/lightning/o/Contact/new?defaultFieldValues={!ENCODEDEFAULTFIELDVALUES("AccountId=" & Account.Id & ",Status__c=" & "New")}', "Account", S), said);
    assert.equal(await match("/lightning/o/Contact/new?defaultFieldValues=Status__c=New", "Account", T("Account", "Status__c")), null, "the link's own object is not the one being created");
    assert.equal(await match("/lightning/o/Contact/new?defaultFieldValues=Description=Status__c", "Account", S), null, "a value is not a key");
    assert.equal(await match("/lightning/o/Contact/new?Status__c=New", "Account", S), null, "other text of the address is not looked at");
    assert.deepEqual(await match("{!$Label.New_Page}?defaultFieldValues=Status__c=New", "Account", S), { how: "may", why: "fills in Status__c on a new record, but it does not say which object" });
    assert.deepEqual(prefilledFields('open("/lightning/o/A__c/new?defaultFieldValues=X__c=1"); open("/lightning/o/B__c/new?defaultFieldValues=Y__c=2,Z__c=3");', { isCode: true }).map((p) => [p.object, p.fields.join()]), [["A__c", "X__c"], ["B__c", "Y__c,Z__c"]], "in code each address has its own object");
    assert.deepEqual(mergeExpressions('{!A.B} {!IF(x, "}", 1)} {$!no}'), ["A.B", 'IF(x, "}", 1)']);
  });

  await test("buttons: JavaScript is a text match like Apex, and names the object when the code does", async () => {
    const S = T("Account", "Status__c");
    assert.deepEqual(await match('var a = new sforce.SObject("Account"); a.Status__c = "Closed";', "Account", S, true), { how: "mentions", why: "mentions Status__c once in the JavaScript; the code also names Account" });
    assert.match((await match('var a = {}; a.Status__c = "Closed";', "Case", S, true)).why, /Account is not named in it$/);
    assert.equal(await match("var Status__code = 1;", "Account", S, true), null, "only the whole word");
    assert.equal(await match("https://x.example.com/Status__c", "Account", S), null, "the plain text of a URL is not searched");
    assert.match((await match('var x = "{!Account.Status__c}";', "Account", S, true)).why, /Account\.Status__c in the JavaScript/);
  });

  await test("buttons reader: one query for every row; hidden, empty and template-less links; objects by name, Id or none; X of Y", async () => {
    const log = [];
    const rows = [
      link(1, "Status_Link", { DisplayType: "L", Url: "{!Account.Status__c}" }),
      link(2, "Pkg_Script", { LinkType: "javascript", Url: "False", NamespacePrefix: "acme" }),
      link(3, "No_Text", { Url: null }),
      link(4, "A_Page", { LinkType: "page", Url: null }),
      link(5, "Partner_List", { DisplayType: "M", EntityDefinitionId: "01I000000000001", Url: "/lightning/o/Account/new?defaultFieldValues=Status__c=x" }),
      link(6, "Home_Link", { EntityDefinitionId: "CustomPageItem", DisplayType: "L", Url: "https://x.example.com/{!Account.Status__c}" }),
      link(7, "Lost_Object", { EntityDefinitionId: "01I000000000009AAA", Url: "{!Account.Status__c}" }),
      link(8, "False_Url", { Url: "False" }),
    ];
    const api = fakeApi([[/FROM WebLink$/, () => ({ records: rows })], [/FROM EntityDefinition WHERE DurableId IN/, () => ({ records: [{ DurableId: "01I000000000001", QualifiedApiName: "Partner__c", Label: "Partner" }] })]], log);
    const r = await readButtons(api, T("Account", "Status__c"), { describe });
    assert.equal(log[0].soql, "SELECT Id, Name, MasterLabel, EntityDefinitionId, LinkType, DisplayType, Url, NamespacePrefix FROM WebLink");
    assert.ok(log.every((l) => l.tooling) && log.filter((l) => /WebLink/.test(l.soql)).length === 1, "one query, no LIMIT");
    assert.deepEqual(r.found.map((x) => [x.id, x.name, x.objectLabel, x.kind, x.how, x.why]), [
      ["00b000000000001AAA", "Status Link (Status_Link)", "Account", "Button or link", "mentions", "link; Account.Status__c in the URL"],
      ["00b000000000005AAA", "Partner List (Partner_List)", "Partner", "Button or link", "uses", "list button; fills in Status__c on a new Account"],
      ["00b000000000006AAA", "Home Link (Home_Link)", "", "Button or link", "mentions", "home page link; Account.Status__c in the URL"],
      ["00b000000000007AAA", "Lost Object (Lost_Object)", "", "Button or link", "mentions", "button; Account.Status__c in the URL"],
    ]);
    assert.deepEqual(r.unread.map((u) => u.reason), ["hidden", "noPermission"]);
    assert.match(r.unread[0].name, /acme__Pkg_Script/);
    assert.deepEqual([r.read, r.of], [6, 8]);
    assert.deepEqual(r.notes, [BUTTONS_NOTE]);
    assert.ok(!/01I|00b/.test(JSON.stringify([r.unread, r.found.map((x) => ({ ...x, id: "" }))])), "no Id in what is shown");
    const sure = await readButtons(fakeApi([[/FROM WebLink$/, () => ({ records: [link(1, "New", { Url: "/lightning/o/Account/new?defaultFieldValues=Status__c=x" })] })]]), T("Account", "Status__c"), { describe });
    assert.deepEqual(sure.notes, [], "no note about text matches when there is none");
    assert.deepEqual([linkThing({ DisplayType: "L" }), linkThing({ DisplayType: "M" }), linkThing({})], ["link", "list button", "button or link"]);
  });

  await test("buttons reader: a failed list is not checked; it applies to every field and sits after quick actions", async () => {
    const no = await readButtons(fakeApi([[/WebLink/, () => { const e = new Error("no"); e.status = 403; e.errorCode = "INSUFFICIENT_ACCESS"; throw e; }]]), T("Account", "Industry"), { describe });
    assert.deepEqual([no.state, no.reason], ["notChecked", "noPermission"]);
    assert.equal((await readButtons(null, T("Account", "Industry"), { demo: {} })).state, "notChecked");
    for (const field of ["Industry", "Status__c", "ns__Rank__c"]) assert.equal(buttonsReader.applies({ kind: "field", object: "Account", field }), true, field);
    for (const t of [{ kind: "text", text: "x" }, { kind: "object", object: "Account" }, { kind: "field", object: "Account", field: "" }, null]) assert.equal(buttonsReader.applies(t), false);
    const places = READERS.map((r) => r.place);
    assert.equal(places.indexOf("buttons"), places.indexOf("quickActions") + 1);
  });

  await test("buttons: the dependency list's row and the reader's are one line, joined by Id; no Id in the ticket text or the CSV", async () => {
    const target = T("Account", "Status__c");
    const rows = [{ MetadataComponentId: "00b000000000001", MetadataComponentName: "Delivery Status", MetadataComponentType: "WebLink", MetadataComponentNamespace: null }];
    const api = fakeApi([[/FROM WebLink$/, () => ({ records: [link(1, "DeliveryStatus", { Url: "{!Account.Status__c}" }), link(2, "Delivery_Status", { MasterLabel: "Delivery Status", EntityDefinitionId: "Case", Url: "{!Account.Status__c}" })] })]]);
    const m = coverageModel({ target, flows: { failed: true }, dep: { status: "ok", rows, objectOf: {}, flowDefOf: {} }, readers: await runReaders(api, target, { describe }, [buttonsReader]) });
    const line = m.lines.find((l) => l.id === "buttons");
    assert.deepEqual(line.items.map((i) => [i.name, i.objectLabel, i.how]), [["Delivery Status", "Account", "uses"], ["Delivery Status (Delivery_Status)", "Case", "mentions"]], "the first is one thing with two names; the second is another button");
    assert.equal(line.found, 2);
    assert.ok(!/00b0/.test(coverageLines(m).join("\n") + JSON.stringify(coverageCsvRows(m))), "no Id");
  });

  await test("demo: Account.Status__c has a button of each kind, Account.Industry one in the old style; placeholder Ids only", async () => {
    const demo = sample().readers;
    const go = async (target) => (await runReaders(null, target, { demo }, [buttonsReader]))[0].result;
    const s = await go({ kind: "field", object: "Account", field: "Status__c", objectLabel: "Account", fieldLabel: "Account Status" });
    assert.deepEqual(s.found.map((x) => [x.name, x.how, x.why]), [
      ["Show Status History (Show_Status_History)", "mentions", "button; Account.Status__c in the URL"],
      ["New Open Account (New_Open_Account)", "uses", "list button; fills in Status__c on a new Account"],
      ["Close Account (Close_Account)", "mentions", "button; mentions Status__c once in the JavaScript; the code also names Account"],
    ]);
    assert.deepEqual([s.read, s.of, s.unread[0].reason], [7, 8, "hidden"]);
    const i = await go({ kind: "field", object: "Account", field: "Industry", objectLabel: "Account", fieldLabel: "Industry" });
    assert.deepEqual(i.found.map((x) => x.name), ["New Open Account (New_Open_Account)", "Industry News (Industry_News)"]);
    for (const id of JSON.stringify(demo.buttons).match(/"id":"[^"]+"/g)) assert.match(id, /"(00b|01I)0{9}\d{3}AAA"/);
  });

  await test("buttons reader file: licence first, read-only, no HTML insertion, no LIMIT", () => {
    const t = text("tools", "flow-usage", "flow-usage-buttons-read.js");
    assert.ok(t.startsWith("// Copyright (c) 2026 Sean R Fulton."));
    const code = t.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const bad of ["fetch(", "innerHTML", "insertAdjacentHTML", "document.", "LIMIT", "method:", "localStorage"]) assert.ok(!code.includes(bad), bad);
    assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT|POST|PATCH|PUT)\b/.test(code));
  });
}

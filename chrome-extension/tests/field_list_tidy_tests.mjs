// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for the leftovers of "Field list for Excel" (issue 184): line breaks in the table, the short note on standard fields,
// plain type words for fields only the definition list has, and Required on a custom field with a default value. Every name here is made up.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import {
  typeInfo, isRequired, requiredHasDefault, requiredWords, buildRows, definitionsFrom, definitionType, descriptionNote, STANDARD_NOTE, NOT_READ, REQUIRED_NOTE,
  breakPieces, zoneOnPage, fieldsCsv, lastChangedTitle, FAMILIES, matchObjects, enterTarget, isCommonObject, COMMON_OBJECTS,
} from "../tools/field-list/field-list-logic.js";
import { readDefinitions } from "../tools/field-list/field-list-read.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(path.join(here, "..", "tools", "field-list", ...p), "utf-8");

const F = (name, o = {}) => ({
  name, label: name, type: "string", length: 80, precision: 0, scale: 0, digits: 0, custom: /__c$/.test(name), nillable: true, createable: true, updateable: true,
  defaultedOnCreate: false, defaultValue: null, defaultValueFormula: null, calculated: false, calculatedFormula: null, autoNumber: false, unique: false, externalId: false,
  inlineHelpText: null, picklistValues: [], referenceTo: [], controllerName: null, restrictedPicklist: false, cascadeDelete: false, extraTypeInfo: null, compoundFieldName: null, ...o,
});
const OBJ = { api: "Account", label: "Account" };
const def = (api, o = {}) => ({ QualifiedApiName: api, Label: api, ValueTypeId: "string", ExtraTypeInfo: null, ReferenceTo: { referenceTo: null }, IsCalculated: false, Description: null, LastModifiedDate: null, LastModifiedBy: null, SecurityClassification: null, ...o });

export async function run(test) {
  await test("field list tidy: names are cut only where a line may break, and joined again they are the text", () => {
    for (const s of ["BillingGeocodeAccuracy", "DandBCompany", "Customer_Since__c", "America/New_York", "UserRecordAccessId", "Name", "ISBN13Code", ""]) {
      assert.equal(breakPieces(s).join(""), s, s);
    }
    assert.deepEqual(breakPieces("BillingGeocodeAccuracy"), ["Billing", "Geocode", "Accuracy"]);
    assert.deepEqual(breakPieces("Customer_Since__c"), ["Customer_", "Since_", "_", "c"]);
    assert.deepEqual(breakPieces("Name"), ["Name"], "a short plain word has no break place");
    assert.ok(breakPieces("DandBCompany").length > 1, "a name that is too long for a cell can break between its parts");
  });

  await test("field list tidy: the time zone shows with a space for the underscore on the page only; the file keeps the real name", () => {
    assert.equal(zoneOnPage("(America/New_York)"), "(America/New York)");
    assert.equal(zoneOnPage(""), "");
    assert.match(lastChangedTitle("America/New_York"), /America\/New_York/, "the title (and so the CSV heading) is unchanged");
    const page = read("field-list.js");
    assert.ok(page.includes("zoneOnPage(m[2])"), "the heading on the page uses the page wording");
    assert.ok(!/split\(\/\(\?<=\[\\\/_\]\)\/\)/.test(page), "the zone is no longer cut after an underscore");
  });

  await test("field list tidy: the table breaks long names between parts (wbr nodes, never HTML) and no longer breaks anywhere", () => {
    const page = read("field-list.js");
    const css = read("field-list.css");
    assert.match(page, /document\.createElement\("wbr"\)/);
    assert.ok(page.includes('el("td", { class: "c-type" }, soft(row.typeText))'));
    assert.ok(page.includes('el("span", { class: "api" }, soft(row.api))'));
    assert.ok(!/table\.fields td \{[^}]*overflow-wrap:\s*anywhere/.test(css) && !/^\.api \{[^}]*anywhere/m.test(css), "anywhere would split a word in the middle");
    assert.ok(!/innerHTML|insertAdjacentHTML/.test(page));
  });

  await test("field list tidy: a standard field's note on the page is short (one line at 1024 px); the full wording stays in the fold and the CSV", () => {
    const page = read("field-list.js");
    const m = /function pageNote\(dn\) \{\s*return dn\.text === STANDARD_NOTE \? "([^"]+)" : dn\.text;/.exec(page);
    assert.ok(m, "pageNote is a one-line function");
    assert.equal(m[1], "Standard field");
    assert.ok(m[1].length <= 20);
    assert.ok(!/no description/i.test(m[1]), "a standard field is never called 'no description'");
    const rows = buildRows(OBJ, { fields: [F("Name", { nillable: false })] }, { state: "ok", byName: definitionsFrom([def("Name")]) });
    assert.equal(descriptionNote(rows[0]).text, STANDARD_NOTE, "the Description note column keeps the full wording");
    assert.match(read("field-list-logic.js"), /DEFINITION_NOTE = [^\n]*Standard field/);
    const failed = buildRows(OBJ, { fields: [F("Name")] }, { state: "failed" });
    assert.deepEqual(descriptionNote(failed[0]), { text: NOT_READ, kind: "warn" }, "a failed read still says so, in warn style");
  });

  await test("field list tidy: a field only the definition list has gets plain type words from columns that are not translated", () => {
    const lookup = definitionType(definitionsFrom([def("CampaignId", { ValueTypeId: "id", ReferenceTo: { referenceTo: ["Campaign"] } })]).get("campaignid"));
    assert.deepEqual(lookup, { text: "Lookup (Campaign)", family: "Lookup or master-detail" });
    assert.deepEqual(lookup, typeInfo(F("CampaignId", { type: "reference", referenceTo: ["Campaign"] })), "the same words as a field the describe lists");
    const asText = definitionType(definitionsFrom([def("X", { ValueTypeId: "id", ReferenceTo: JSON.stringify({ referenceTo: ["Campaign"] }) })]).get("x"));
    assert.equal(asText.text, "Lookup (Campaign)", "a ReferenceTo that arrives as text works too");
    const cases = [
      [{ ValueTypeId: "id" }, "Record Id", "Record Id"],
      [{ ValueTypeId: "boolean" }, "Checkbox", "Checkbox"],
      [{ ValueTypeId: "datetime" }, "Date/Time", "Date/Time"],
      [{ ValueTypeId: "date" }, "Date", "Date"],
      [{ ValueTypeId: "integer" }, "Number (whole)", "Number"],
      [{ ValueTypeId: "double" }, "Number", "Number"],
      [{ ValueTypeId: "string" }, "Text or picklist", "Other"],
      [{ ValueTypeId: "somethingnew" }, "Other", "Other"],
      [{ ValueTypeId: null }, "Other", "Other"],
      [{ ValueTypeId: "double", IsCalculated: true }, "Calculated", "Calculated"],
    ];
    for (const [o, text, family] of cases) {
      const t = definitionType(definitionsFrom([def("Z", o)]).get("z"));
      assert.deepEqual(t, { text, family }, JSON.stringify(o));
      assert.ok(FAMILIES.includes(t.family));
    }
  });

  await test("field list tidy: a translated DataType never reaches the type text, the family or the type choice", () => {
    const french = def("CampaignId", { Label: "Campagne", DataType: "Référence(Campagne)", ValueTypeId: "id", ReferenceTo: { referenceTo: ["Campaign"] } });
    const german = def("Odd__c", { DataType: "Verweis(Kampagne)", ValueTypeId: "string" });
    const noType = def("NoType__c", { DataType: "Référence(Quelque chose)", ValueTypeId: undefined });
    const rows = buildRows(OBJ, { fields: [F("Name")] }, { state: "ok", byName: definitionsFrom([french, german, noType, def("Name")]) });
    const extra = rows.filter((r) => r.definitionOnly);
    assert.equal(extra.length, 3);
    for (const r of extra) {
      assert.ok(!/Référence|Verweis|Kampagne|Campagne|Quelque/.test(r.typeText + r.family), `${r.api}: ${r.typeText} / ${r.family}`);
      assert.ok(FAMILIES.includes(r.family));
    }
    const c = extra.find((r) => r.api === "CampaignId");
    assert.equal(c.typeText, "Lookup (Campaign)");
    assert.equal(c.family, "Lookup or master-detail");
    assert.equal(extra.find((r) => r.api === "NoType__c").typeText, "Other");
    assert.equal(c.required, null, "Required stays 'Not known' for a field the describe does not list");
  });

  await test("field list tidy: the definition query asks for the columns that are not translated and not for DataType", async () => {
    const asked = [];
    const api = { query: async (q) => { asked.push(q); return { totalSize: 1, records: [def("UserRecordAccessId", { ValueTypeId: "id", ReferenceTo: { referenceTo: ["UserRecordAccess"] } })] }; } };
    const r = await readDefinitions(api, "Lead");
    assert.equal(r.state, "ok");
    assert.match(asked[0], /ValueTypeId, ExtraTypeInfo, ReferenceTo, IsCalculated/);
    assert.ok(!/DataType/.test(asked[0]));
    assert.equal(definitionType(r.byName.get("userrecordaccessid")).text, "Lookup (UserRecordAccess)");
  });

  await test("field list tidy: a custom field Setup marks Required is Required even with a default value; Salesforce's own filled-in fields are not", () => {
    // as the describe of a throwaway text field, Required, default value formula "x", reported it
    const f = F("ZZ_Required_Default__c", { nillable: false, createable: true, defaultedOnCreate: true, defaultValue: null, defaultValueFormula: "\"x\"", length: 20 });
    assert.equal(isRequired(f), true);
    assert.equal(requiredHasDefault(f), true);
    assert.equal(isRequired(F("Plain__c", { nillable: false })), true);
    assert.equal(requiredHasDefault(F("Plain__c", { nillable: false })), false);
    assert.equal(isRequired(F("OwnerId", { type: "reference", referenceTo: ["User"], nillable: false, defaultedOnCreate: true })), false, "OwnerId stays as it was");
    assert.equal(isRequired(F("Flag__c", { type: "boolean", nillable: false, defaultedOnCreate: true })), false, "a checkbox is never empty");
    assert.equal(isRequired(F("Calc__c", { nillable: false, createable: false, defaultedOnCreate: true })), false);
    assert.equal(isRequired(F("Opt__c", { nillable: true, defaultedOnCreate: true })), false);
    const rows = buildRows(OBJ, { fields: [f, F("Plain__c", { nillable: false }), F("Free__c")] }, { state: "ok", byName: definitionsFrom([]) });
    const w = Object.fromEntries(rows.map((r) => [r.api, requiredWords(r)]));
    assert.deepEqual(w, { ZZ_Required_Default__c: "Yes (has a default)", Plain__c: "Yes", Free__c: "No" });
    assert.equal(requiredWords({ required: null }), "Not known");
    assert.match(REQUIRED_NOTE, /Yes \(has a default\)/);
  });

  await test("field list tidy: the CSV and the Required-only filter agree with the page for a required custom field with a default", () => {
    const f = F("ZZ_Required_Default__c", { nillable: false, defaultedOnCreate: true, defaultValueFormula: "\"x\"" });
    const rows = buildRows(OBJ, { fields: [f, F("Free__c")] }, { state: "ok", byName: definitionsFrom([]) });
    const line = fieldsCsv(rows, { tz: "UTC" }).text.split("\r\n").find((l) => l.includes("ZZ_Required_Default__c"));
    assert.ok(line.includes("Yes (has a default)"), line);
    assert.ok(rows.find((r) => r.api === "ZZ_Required_Default__c").required === true, "the Required-only filter keeps it");
    assert.ok(read("field-list.js").includes('required.startsWith("Yes")'), "the bold style follows both Yes words");
  });

  await test("field list tidy: the demo has a required custom field with a default and a field only the definition list has, with plain type words", async () => {
    const { demoFetch } = await import("../tools/field-list/field-list-demo.js");
    assert.equal(typeof demoFetch, "function");
    assert.match(read("field-list-demo.js"), /Billing_Tier__c[^\n]*defaultedOnCreate: true, defaultValueFormula/);
    assert.match(read("field-list-demo.js"), /UserRecordAccessId[^\n]*ValueTypeId: "id"[^\n]*UserRecordAccess/);
    assert.ok(!/DataType/.test(read("field-list-demo.js")), "the demo no longer hands over a DataType");
  });
  const OBJS = [
    { api: "Zebra__c", label: "Zebra", custom: true }, { api: "Case", label: "Case", custom: false }, { api: "Account", label: "Account", custom: false },
    { api: "Customer_Account__c", label: "Customer Account", custom: true }, { api: "Opportunity", label: "Opportunity", custom: false },
    { api: "Contact", label: "Contact", custom: false }, { api: "Invoice__c", label: "Invoice", custom: true }, { api: "Lead", label: "Lead", custom: false },
  ];

  await test("field list UX: common objects come first in a fixed order, then the rest A to Z; a search keeps the rule", () => {
    assert.deepEqual(COMMON_OBJECTS, ["Account", "Contact", "Lead", "Opportunity", "Case"]);
    const all = matchObjects(OBJS, "");
    assert.deepEqual(all.items.map((o) => o.api), ["Account", "Contact", "Lead", "Opportunity", "Case", "Customer_Account__c", "Invoice__c", "Zebra__c"]);
    assert.equal(all.commonTotal, 5);
    assert.deepEqual(matchObjects(OBJS, "account").items.map((o) => o.api), ["Account", "Customer_Account__c"]);
    assert.deepEqual(matchObjects(OBJS, "o").items.map((o) => o.api).slice(0, 3), ["Account", "Contact", "Opportunity"], "only the common ones that match, in the same order");
    assert.equal(matchObjects(OBJS, "invoice").commonTotal, 0);
    const few = matchObjects([{ api: "Case", label: "Case" }, { api: "Zed__c", label: "Zed" }], "");
    assert.deepEqual(few.items.map((o) => o.api), ["Case", "Zed__c"], "a common object the org lacks is not invented");
    assert.ok(isCommonObject({ api: "Lead" }) && !isCommonObject({ api: "Lead__c" }));
  });

  await test("field list UX: Enter in the object box means the only match or the one exact name; otherwise nothing", () => {
    assert.equal(enterTarget(OBJS, "invoice"), "Invoice__c", "one match");
    assert.equal(enterTarget(OBJS, "inv"), "Invoice__c", "one match, part of a name");
    assert.equal(enterTarget(OBJS, "account"), "Account", "several match, one is exact (label, any capitals)");
    assert.equal(enterTarget(OBJS, "ACCOUNT"), "Account");
    assert.equal(enterTarget(OBJS, "Customer_Account__c"), "Customer_Account__c", "exact API name");
    assert.equal(enterTarget(OBJS, "customer account"), "Customer_Account__c");
    assert.equal(enterTarget(OBJS, "co"), "", "several matches, none exact");
    assert.equal(enterTarget(OBJS, "nothing"), "", "no match");
    assert.equal(enterTarget(OBJS, "  "), "", "an empty box");
    assert.equal(enterTarget([], "x"), "");
    assert.equal(enterTarget([{ api: "A__c", label: "Same" }, { api: "B__c", label: "Same" }], "same"), "", "two exact labels are not one choice");
  });

  await test("field list UX: the page wiring (Enter reads, disabled reason, demo fold, shared org line, footer, wording)", () => {
    const page = read("field-list.js");
    const html = read("field-list.html");
    assert.ok(page.includes('from "../../shared/button-reason.js"') && page.includes('setDisabledReason($("#read"), reason)'));
    assert.ok(page.includes("Pick at least one object first."));
    assert.match(page, /const api = enterTarget\(state\.objects, text\);[\s\S]*choose\(api, true\);\s*runRead\(\);/);
    assert.ok(page.includes("if (!api) return;"), "no match or several: Enter does nothing");
    assert.ok(page.includes('from "../../shared/org-line.js"') && page.includes('showDemoOrg($("#org"))') && page.includes('showOrg($("#org"), { org, host: DEV ? "" : host, dev: DEV })'));
    assert.ok(!page.includes("Made-up org, no org connected"));
    assert.ok(page.includes("`Things to try in this demo (${DEMO_HINTS.length})`"));
    assert.match(html, /<details class="demo-try" id="demoHints" hidden>\s*<summary id="demoTrySummary">/);
    assert.ok(html.indexOf('class="demo-try"') > html.indexOf('id="pickPanel"') && html.indexOf('class="demo-try"') < html.indexOf('id="objSearch"'), "under the intro, above the search");
    assert.ok(html.includes("Read-only: nothing in Salesforce is changed.") && !html.includes("plain text you download"));
    assert.ok(html.includes('placeholder="Type part of a name, for example Account"') && html.includes("Find an object"));
    assert.ok(html.includes("Pick one or more objects to get every field with its type, help text and picklist values."));
    assert.ok(html.includes("Press Enter to get the fields of the only match."));
    assert.ok(page.includes('"Common"') && page.includes('"All other objects"'));
    assert.ok(!/innerHTML|insertAdjacentHTML/.test(page));
  });
}

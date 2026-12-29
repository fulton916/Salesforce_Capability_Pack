// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for shared/metadata-read.js: the pack's one Metadata API read (SOAP readMetadata, allow-listed types).
// Synthetic data only. Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { readMetadata, metadataEnvelope, parseXml, parseMetadataAnswer, METADATA_TYPES, MetadataReadError, xmlEscape } from "../shared/metadata-read.js";
import { parseSharingRules } from "../tools/record-access/record-access-sharing.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);

const WRAP = (inner) => `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body><readMetadataResponse><result>${inner}</result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;

/** A synthetic SharingRules answer: an owner rule, two criteria rules (one with a filter), a territory rule and a guest rule. */
export const RULES_XML = WRAP(
  '<records xsi:type="SharingRules"><fullName>Case</fullName>' +
  "<sharingOwnerRules><fullName>UK_Service_to_EMEA_Sales</fullName><accessLevel>Edit</accessLevel><label>UK Service to EMEA Sales &amp; Friends</label>" +
  "<sharedFrom><roleAndSubordinates>UK_Service</roleAndSubordinates></sharedFrom><sharedTo><roleAndSubordinates>EMEA_Sales</roleAndSubordinates></sharedTo></sharingOwnerRules>" +
  "<sharingCriteriaRules><fullName>East_Region</fullName><accessLevel>Read</accessLevel><label>East region</label><description>Cases in the east</description>" +
  "<sharedTo><group>East_Team</group></sharedTo><criteriaItems><field>Region__c</field><operation>equals</operation><value>East</value></criteriaItems>" +
  "<criteriaItems><field>Priority</field><operation>notEqual</operation><value>Low</value></criteriaItems><booleanFilter>1 AND 2</booleanFilter><includeRecordsOwnedByAll>true</includeRecordsOwnedByAll></sharingCriteriaRules>" +
  "<sharingCriteriaRules><fullName>Big_Deals</fullName><accessLevel>Read</accessLevel><label>Big deals</label><sharedTo><role>Sales_Lead</role></sharedTo>" +
  "<criteriaItems><field>Amount__c</field><operation>greaterThan</operation><value>1000</value></criteriaItems></sharingCriteriaRules>" +
  "<sharingTerritoryRules><fullName>Terr_Rule</fullName><accessLevel>Read</accessLevel><label>Terr rule</label><sharedFrom><territory>North</territory></sharedFrom><sharedTo><territoryAndSubordinates>North_And_Below</territoryAndSubordinates></sharedTo></sharingTerritoryRules>" +
  "<sharingGuestRules><fullName>Guest_Rule</fullName><accessLevel>Read</accessLevel><label>Guest rule</label><sharedTo><guestUser>Site_Guest</guestUser></sharedTo><criteriaItems><field>Public__c</field><operation>equals</operation><value>true</value></criteriaItems></sharingGuestRules>" +
  "</records>"
);

const FAULT = (code, msg) => `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/"><soapenv:Body><soapenv:Fault><faultcode>sf:${code}</faultcode><faultstring>${msg}</faultstring></soapenv:Fault></soapenv:Body></soapenv:Envelope>`;

function apiWith(answer, extra = {}) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    const a = typeof answer === "function" ? answer(url, opts) : answer;
    return { ok: a.status < 400, status: a.status, text: async () => a.text };
  };
  return { api: new SfApi({ apiHost: "acme.my.salesforce.com", sessionId: "00Dxx!SESSION", fetchImpl, ...extra }), calls };
}

/** Every source file of the extension itself (not tests or the dev server). */
function sourceFiles(dir = ext(), out = []) {
  for (const name of readdirSync(dir)) {
    if (["tests", "dev", "samples", "icons", ".git", "node_modules"].includes(name)) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.(js|mjs|html)$/.test(name)) out.push(full);
  }
  return out;
}

export async function run(test) {
  console.log("metadata read");

  await test("readMetadata refuses a type that is not on the allow-list and bad names, without making a request", async () => {
    assert.deepEqual([...METADATA_TYPES], ["SharingRules", "AssignmentRules", "EscalationRules"]);
    const { api, calls } = apiWith({ status: 200, text: RULES_XML });
    for (const [type, names] of [
      ["CustomObject", ["Account"]], ["Flow", ["Account"]], ["sharingrules", ["Account"]], [undefined, ["Account"]],
      ["assignmentrules", ["Case"]], ["AssignmentRule", ["Case"]], ["escalationrules", ["Case"]], ["EscalationRule", ["Case"]], ["EscalationRules", []], ["EscalationRules", ["Case</fullNames><type>X"]], ["EscalationRules", ["Bad name"]], ["Workflow", ["Case"]], ["AutoResponseRules", ["Case"]], ["BusinessProcess", ["Case"]], ["AssignmentRules", []], ["AssignmentRules", ["Case</fullNames><type>X"]], ["AssignmentRules", ["Bad name"]],
      ["SharingRules", []], ["SharingRules", "Account"], ["SharingRules", ["Account</fullNames><type>X"]], ["SharingRules", ["Bad name"]],
      ["SharingRules", ["1Account"]], ["SharingRules", [""]], ["SharingRules", ["A&B"]], ["SharingRules", [null]],
      ["SharingRules", ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K"]], ["SharingRules", ["x".repeat(81)]],
    ]) {
      await assert.rejects(readMetadata(api, type, names), (e) => e instanceof MetadataReadError && e.code === "NOT_ALLOWED", `${type} ${JSON.stringify(names)}`);
    }
    assert.equal(calls.length, 0, "no request was made");
    await readMetadata(api, "SharingRules", ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J"]); // ten is allowed
    assert.equal(calls.length, 1);
  });

  await test("readMetadata allows AssignmentRules (for Case) and sends the same fixed envelope with that type", async () => {
    const { api, calls } = apiWith({ status: 200, text: RULES_XML });
    await readMetadata(api, "AssignmentRules", ["Case"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts.method, "POST");
    assert.equal(calls[0].url, "https://acme.my.salesforce.com/services/Soap/m/67.0");
    assert.ok(calls[0].opts.body.includes("<readMetadata><type>AssignmentRules</type><fullNames>Case</fullNames></readMetadata>"));
    assert.deepEqual(calls[0].opts.headers, { "Content-Type": "text/xml", SOAPAction: '""' });
  });

  await test("readMetadata allows EscalationRules (for Case) and sends the same fixed envelope with that type; the dev server route gets a plain GET", async () => {
    const { api, calls } = apiWith({ status: 200, text: RULES_XML });
    await readMetadata(api, "EscalationRules", ["Case"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].opts.method, "POST");
    assert.equal(calls[0].url, "https://acme.my.salesforce.com/services/Soap/m/67.0");
    assert.ok(calls[0].opts.body.includes("<readMetadata><type>EscalationRules</type><fullNames>Case</fullNames></readMetadata>"));
    assert.deepEqual(calls[0].opts.headers, { "Content-Type": "text/xml", SOAPAction: '""' });
    const dev = apiWith({ status: 200, text: RULES_XML });
    dev.api.metaBase = "http://127.0.0.1:8780/sfmeta";
    await readMetadata(dev.api, "EscalationRules", ["Case"]);
    assert.equal(dev.calls[0].url, "http://127.0.0.1:8780/sfmeta/read?type=EscalationRules&names=Case");
    assert.equal(dev.calls[0].opts.method, undefined);
  });

  await test("readMetadata makes exactly one request: a POST to /services/Soap/m/<version> with the fixed, escaped envelope", async () => {
    const { api, calls } = apiWith({ status: 200, text: RULES_XML });
    api.sessionId = "00D<x>&\"'!tok";
    await readMetadata(api, "SharingRules", ["Account", "My_Object__c"]);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://acme.my.salesforce.com/services/Soap/m/67.0");
    assert.equal(calls[0].opts.method, "POST");
    assert.deepEqual(calls[0].opts.headers, { "Content-Type": "text/xml", SOAPAction: '""' });
    assert.equal(calls[0].opts.redirect, "error", "the body carries the session id: a redirect is never followed");
    assert.equal(
      calls[0].opts.body,
      '<?xml version="1.0" encoding="UTF-8"?><env:Envelope xmlns:env="http://schemas.xmlsoap.org/soap/envelope/" xmlns="http://soap.sforce.com/2006/04/metadata">' +
      "<env:Header><SessionHeader><sessionId>00D&lt;x&gt;&amp;&quot;&apos;!tok</sessionId></SessionHeader></env:Header>" +
      "<env:Body><readMetadata><type>SharingRules</type><fullNames>Account</fullNames><fullNames>My_Object__c</fullNames></readMetadata></env:Body></env:Envelope>"
    );
    assert.equal(xmlEscape(`<a href="x">&'</a>`), "&lt;a href=&quot;x&quot;&gt;&amp;&apos;&lt;/a&gt;");
    // the version follows the api object
    const v = apiWith({ status: 200, text: RULES_XML });
    v.api.apiVersion = "68.0";
    await readMetadata(v.api, "SharingRules", ["Case"]);
    assert.match(v.calls[0].url, /\/services\/Soap\/m\/68\.0$/);
  });

  await test("readMetadata in the dev server: a plain GET to the server's own route, no method, no body", async () => {
    const { api, calls } = apiWith({ status: 200, text: RULES_XML }, { base: "http://127.0.0.1:8780/sf", metaBase: "http://127.0.0.1:8780/sfmeta" });
    await readMetadata(api, "SharingRules", ["Account", "Case"]);
    assert.equal(calls[0].url, "http://127.0.0.1:8780/sfmeta/read?type=SharingRules&names=Account%2CCase");
    assert.equal(calls[0].opts.method, undefined);
    assert.equal(calls[0].opts.body, undefined);
    assert.ok(!JSON.stringify(calls[0].opts).includes("SESSION"));
  });

  await test("a synthetic SharingRules answer is parsed: owner, criteria with a filter, territory and guest rules; entities are decoded", async () => {
    const { api } = apiWith({ status: 200, text: RULES_XML });
    const rules = parseSharingRules(await readMetadata(api, "SharingRules", ["Case"]));
    assert.equal(rules.length, 5);
    const [own, east, big, terr, guest] = rules;
    assert.equal(own.kind, "owner");
    assert.equal(own.label, "UK Service to EMEA Sales & Friends");
    assert.equal(own.devName, "UK_Service_to_EMEA_Sales");
    assert.equal(own.level, "Edit");
    assert.deepEqual(own.from, [{ tag: "roleAndSubordinates", type: "RoleAndSubordinates", name: "UK_Service" }]);
    assert.deepEqual(own.to, [{ tag: "roleAndSubordinates", type: "RoleAndSubordinates", name: "EMEA_Sales" }]);
    assert.equal(east.kind, "criteria");
    assert.deepEqual(east.criteria, [{ field: "Region__c", op: "equals", value: "East" }, { field: "Priority", op: "notEqual", value: "Low" }]);
    assert.equal(east.booleanFilter, "1 AND 2");
    assert.equal(east.description, "Cases in the east");
    assert.deepEqual(east.to, [{ tag: "group", type: "Regular", name: "East_Team" }]);
    assert.deepEqual(big.to, [{ tag: "role", type: "Role", name: "Sales_Lead" }]);
    assert.equal(terr.kind, "territory");
    assert.equal(terr.to[0].type, "TerritoryAndSubordinates");
    assert.equal(guest.kind, "guest");
    assert.equal(guest.to[0].type, "GuestUserGroup");
    assert.equal(guest.to[0].name, "Site_Guest");
    // an answer for a name that does not exist, and one for an object with no rules
    assert.deepEqual(parseMetadataAnswer(WRAP('<records xsi:nil="true"/>'), 200), []);
    assert.deepEqual(parseSharingRules(parseMetadataAnswer(WRAP("<records xsi:type=\"SharingRules\"><fullName>Task</fullName></records>"), 200)), []);
  });

  await test("a SOAP fault, an expired session, a network failure and nonsense each become a short plain reason", async () => {
    const reason = async (answer) => {
      const { api } = apiWith(answer);
      try { await readMetadata(api, "SharingRules", ["Account"]); } catch (e) { assert.ok(e instanceof MetadataReadError); return e; }
      assert.fail("expected an error");
    };
    const denied = await reason({ status: 500, text: FAULT("INSUFFICIENT_ACCESS", "INSUFFICIENT_ACCESS: no access to the metadata api") });
    assert.equal(denied.code, "INSUFFICIENT_ACCESS");
    assert.match(denied.reason, /^your user does not have the permission to read this through the Metadata API/);
    assert.ok(denied.reason.length < 200);
    assert.match((await reason({ status: 500, text: FAULT("INVALID_SESSION_ID", "INVALID_SESSION_ID: Invalid Session ID found in SessionHeader") })).reason, /session has ended/);
    assert.match((await reason({ status: 500, text: FAULT("UNKNOWN_EXCEPTION", "UNKNOWN_EXCEPTION: boom") })).reason, /^UNKNOWN_EXCEPTION: boom/);
    assert.match((await reason({ status: 401, text: "<html>Unauthorized" })).reason, /session has ended/);
    assert.match((await reason({ status: 503, text: "Service unavailable" })).reason, /could not be read \(HTTP 503\)/);
    assert.match((await reason({ status: 403, text: JSON.stringify([{ message: "Only a read of an allowed type", errorCode: "DEV_SERVER" }]) })).reason, /Only a read of an allowed type/);
    assert.match((await reason({ status: 200, text: "<a><b/></a>" })).reason, /unexpected shape/);
    const net = new SfApi({ apiHost: "x.my.salesforce.com", sessionId: "s", fetchImpl: async () => { throw new TypeError("Failed to fetch"); } });
    await assert.rejects(readMetadata(net, "SharingRules", ["Account"]), /no answer from Salesforce: Failed to fetch/);
    assert.throws(() => parseMetadataAnswer("x".repeat(9_000_000), 200), /too long/);
  });

  await test("the small XML reader copes with comments, CDATA, numeric entities, self-closing tags, single quotes; refuses unbalanced text", () => {
    const n = parseXml(`<?xml version="1.0"?><!-- c --><a:r xmlns:a="x" k='v "q"'><a:i>one &#65;&#x42; &lt;b&gt; &amp;amp; &unknown;</a:i><e/><![CDATA[<raw & text>]]></a:r>`);
    assert.equal(n.name, "r");
    assert.equal(n.attrs.k, 'v "q"');
    assert.equal(n.children[0].text, "one AB <b> &amp; &unknown;");
    assert.equal(n.children[1].name, "e");
    assert.equal(n.text, "<raw & text>");
    assert.throws(() => parseXml("<a><b></a>"), /not balanced/);
    assert.throws(() => parseXml("just text"), /no element/);
    assert.throws(() => parseXml("<a>" .repeat(60)));
  });

  await test("guard: across the extension's source, a request method other than GET is set only inside readMetadata", () => {
    // `method:`, the shorthand `{ method, body }` (on one line or a line of its own), a verb as text, `.method =` and the other ways to send
    const verbs = /\bmethod\s*:|(?:^|[{,])\s*method\s*(?=[,}]|$)|["'`](POST|PUT|PATCH|DELETE)["'`]|\.method\s*=|\bXMLHttpRequest\b|sendBeacon/;
    // the guard is shown to see each form, and not to take other words for it
    for (const sends of ['fetch(u, { method: "POST" })', "send(url, { method, body })", "send(url, { headers, method })", "const o = { method }", "  method,", "  method", "\tmethod }", "  headers, method, body,", "o.method = verb;", 'fetch(u, { ["method"]: "PUT" })']) {
      assert.ok(verbs.test(sends), `the guard misses: ${sends}`);
    }
    for (const fine of ["api.method();", "const methods = [];", "{ methodName }", "// the method used", "method.toUpperCase()", "const methodology = 1,"]) {
      assert.ok(!verbs.test(fine), `the guard wrongly catches: ${fine}`);
    }
    const hits = [];
    for (const f of sourceFiles()) {
      const text = readFileSync(f, "utf-8");
      const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
      const lines = code.split("\n");
      lines.forEach((l, i) => { if (verbs.test(l)) hits.push(`${path.relative(ext(), f).replace(/\\/g, "/")}:${i + 1}: ${l.trim()}`); });
    }
    // exactly one in metadata-read.js, and exactly the two (PATCH and POST) in shared/org-write.js (see tests/org_write_tests.mjs)
    assert.equal(hits.length, 3, `expected three hits, found:\n${hits.join("\n")}`);
    assert.match(hits[0], /^shared\/metadata-read\.js:\d+: method: "POST",$/);
    assert.equal(hits.filter((h) => h.startsWith("shared/org-write.js:")).length, 2);
    assert.ok(hits.find((h) => h.startsWith("shared/org-write.js:") && h.includes('method: "PATCH"')) && hits.find((h) => h.startsWith("shared/org-write.js:") && h.includes('method: "POST"')));
    // and that hit sits inside the function readMetadata
    const src = readFileSync(ext("shared", "metadata-read.js"), "utf-8");
    const start = src.indexOf("export async function readMetadata");
    const end = src.indexOf("/** Turn the text of an answer");
    assert.ok(start > 0 && end > start);
    assert.ok(src.slice(start, end).includes('method: "POST"'), "the POST is inside readMetadata");
    assert.equal((src.match(/method: "POST"/g) || []).length, 1);
    // the only allow-listed type, and nothing else sends a body
    assert.ok(!/\bbody\s*:/.test(src.slice(0, start) + src.slice(end)), "no other request body");
    // sfconn itself still sets no method
    assert.ok(!/method/.test(readFileSync(ext("shared", "sfconn.js"), "utf-8").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "")));
  });
}

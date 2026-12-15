// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Will this email be delivered?". Called from run_tests.mjs with its shared `test` function.
// Everything here is made up (example.com style names); nothing comes from a real org.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import { SfApi } from "../shared/sfconn.js";
import { toCsv } from "../shared/csv.js";
import {
  PUBLIC_PROVIDERS, parseAddress, cleanDomain, readParam, resolveReference, flowEmailSteps, alertSender, runnerOf, senderWhy,
} from "../tools/email-check/email-check-senders.js";
import {
  analyze, verifyDomain, todoWords, keyPatterns, patternCovers, keyCovers, outcomeWords, outcomeShort, filterDomains, filterRuntime, filterUnread, lookup, copyText, csvRows, csvText, csvName,
  CSV_HEADER, MARKS, MARK_LABEL, CHECKS_SETUP_SENTENCE, APEX_SENTENCE, NOT_COVERED, SUBSTITUTE_LABEL, FACTS_SCHEMA,
} from "../tools/email-check/email-check-logic.js";
import { readEmailFacts, NON_PERSON_TYPES } from "../tools/email-check/email-check-read.js";
import { demoFacts, DEMO_VARIANTS } from "../tools/email-check/email-check-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const NOW = new Date("2026-12-11T18:00:00Z");
const V = (n) => `301${"0".repeat(11)}${n}AAA`; // the Id of flow version n

// ---------- small builders for flow steps ----------

const S = (v) => ({ stringValue: v });
const R = (v) => ({ elementReference: v });
const P = (name, value) => ({ name, value });
const act = (type, params, extra = {}) => ({ name: extra.name || "Send_it", label: extra.label || "Send it", actionType: type, actionName: extra.actionName || type, inputParameters: params });
const flowMeta = (actions, extra = {}) => ({ actionCalls: actions, constants: [], formulas: [], textTemplates: [], ...extra });
const DEF = { apiName: "Some_Flow", label: "Some flow", triggerType: "RecordAfterSave", processType: "AutoLaunchedFlow" };
const steps = (a, extra, def = DEF) => flowEmailSteps(def, flowMeta([a], extra)).steps[0];

// ---------- a made-up org behind a GET-only fake ----------

/** Rows for each part. `over` replaces parts; a part set to {fail: "text", code} answers with that error. */
function orgRows(over = {}) {
  const flowDef = (n, extra = {}) => ({ Id: `300${n}`, DurableId: `300000000000${n}AAA`, ApiName: `Flow_${n}`, Label: `Flow number ${n}`, ProcessType: "AutoLaunchedFlow", TriggerType: "RecordAfterSave", IsActive: true, ActiveVersionId: V(n), LatestVersionId: V(n), NamespacePrefix: null, ManageableState: "unmanaged", ...extra });
  const send = (type, params) => flowMeta([act(type, params)]);
  const base = {
    keys: [{ Id: "09P000000000001AAA", Domain: "ok.example.com", DomainMatch: "DomainOnly", DomainMatchPattern: "ok.example.com", IsActive: true, Status: "Active", PlatformType: "Salesforce Messaging" }],
    authorized: [],
    owas: [{ Id: "0D2000000000001AAA", Address: "noreply@ok.example.com", IsVerified: true }, { Id: "0D2000000000002AAA", Address: "alerts@bad.example.org", IsVerified: true }],
    users: [
      { Email: "a.one@ok.example.com", UserType: "Standard" }, { Email: "b.two@ok.example.com", UserType: "Standard" }, { Email: "c.three@ok.example.com", UserType: "Standard" },
      { Email: "d.four@bad.example.org", UserType: "Standard" }, { Email: "e.five@bad.example.org", UserType: "Standard" },
      { Email: "guest@site.example.net", UserType: "Guest" }, { Email: "autoproc@00dxx0000000001", UserType: "AutomatedProcess" },
    ],
    flows: [flowDef("1"), flowDef("2"), flowDef("3"), flowDef("4", { TriggerType: "Scheduled" }), flowDef("5", { ActiveVersionId: "MktCloud__Name-1", LatestVersionId: "MktCloud__Name-1" }), flowDef("6", { IsActive: false, ActiveVersionId: null })],
    flowMeta: {
      [V(1)]: send("emailSimple", [P("senderType", S("OrgWideEmailAddress")), P("senderAddress", S("alerts@bad.example.org"))]),
      [V(2)]: send("emailSimple", [P("senderType", S("OrgWideEmailAddress")), P("senderAddress", S("noreply@ok.example.com"))]),
      [V(3)]: send("emailSimple", [P("senderType", S("OrgWideEmailAddress")), P("senderAddress", R("varSender"))]),
      [V(4)]: send("emailSimple", [P("emailBody", S("x"))]),
    },
    alerts: [
      { Id: "01W000000000001AAA", DeveloperName: "Bad_Alert", EntityDefinitionId: "Account", EntityDefinition: { QualifiedApiName: "Account" }, SenderType: "OrgWideEmailAddress" },
      { Id: "01W000000000002AAA", DeveloperName: "Good_Alert", EntityDefinitionId: "Account", EntityDefinition: { QualifiedApiName: "Account" }, SenderType: "OrgWideEmailAddress" },
      { Id: "01W000000000003AAA", DeveloperName: "Runner_Alert", EntityDefinitionId: "Case", EntityDefinition: { QualifiedApiName: "Case" }, SenderType: "CurrentUser" },
    ],
    alertMeta: { "01W000000000001AAA": { senderAddress: "alerts@bad.example.org", senderType: "OrgWideEmailAddress" }, "01W000000000002AAA": { senderAddress: "noreply@ok.example.com" } },
    settings: { enableEmailSpfCompliance: true, enableHtmlEmail: false },
    limits: { SingleEmail: { Max: 5000, Remaining: 4900 }, MassEmail: { Max: 5000, Remaining: 5000 }, DailyWorkflowEmails: { Max: 8040, Remaining: 8000 }, DailyApiRequests: { Max: 100, Remaining: 1 } },
    senderRecords: [],
  };
  return { ...base, ...over };
}

function fakeOrg(over = {}, { versions = ["67.0", "68.0"], onFlowRead } = {}) {
  const rows = orgRows(over);
  const log = [];
  const ok = (records) => ({ ok: true, status: 200, text: async () => JSON.stringify({ done: true, totalSize: records.length, records }) });
  const bad = (status, message, code = "TEST") => ({ ok: false, status, text: async () => JSON.stringify([{ message, errorCode: code }]) });
  const part = (v, build) => (v && v.fail ? bad(v.status || 400, v.fail, v.code) : ok(build(v)));
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    const q = u.searchParams.get("q") || "";
    const tooling = /\/tooling\//.test(u.pathname);
    log.push({ method: opts.method || "GET", path: u.pathname, tooling, q, version: (u.pathname.match(/\/v(\d+\.\d)\//) || [])[1] || "" });
    if (u.pathname === "/services/data/") return { ok: true, status: 200, text: async () => JSON.stringify(versions.map((version) => ({ version }))) };
    if (/\/limits\/$/.test(u.pathname)) return rows.limits && rows.limits.fail ? bad(403, rows.limits.fail) : { ok: true, status: 200, text: async () => JSON.stringify(rows.limits) };
    if (/FROM EmailDomainKey/.test(q)) return part(rows.keys, (v) => v);
    if (/FROM AuthorizedEmailDomain/.test(q)) return part(rows.authorized, (v) => v);
    if (/FROM OrgWideEmailAddress/.test(q)) return part(rows.owas, (v) => v);
    if (/FROM User /.test(q)) return part(rows.users, (v) => v);
    if (/FROM EmailAdministrationSettings/.test(q)) return part(rows.settings && rows.settings.fail ? rows.settings : { x: 1 }, () => [{ Id: "1", Metadata: rows.settings }]);
    if (/FROM FlowDefinitionView/.test(q)) return part(rows.flows, (v) => v);
    const fv = q.match(/FROM Flow WHERE Id = '(\w+)'/);
    if (fv) {
      onFlowRead?.(fv[1]);
      const m = rows.flowMeta[fv[1]];
      if (m === "fail") return bad(400, "The flow could not be read (made-up).");
      return ok([{ Id: fv[1], Metadata: m || null }]);
    }
    if (/FROM WorkflowAlert WHERE Id = '(\w+)'/.test(q)) {
      const id = q.match(/Id = '(\w+)'/)[1];
      const m = rows.alertMeta[id];
      return m === "fail" ? bad(400, "no alert settings (made-up)") : ok([{ Id: id, Metadata: m || null }]);
    }
    if (/FROM WorkflowAlert/.test(q)) return part(rows.alerts, (v) => v);
    if (/FROM SenderEmailAddress/.test(q)) return part(rows.senderRecords, (v) => v);
    return bad(400, `no route for ${q}`);
  };
  const api = new SfApi({ apiHost: "test.example.com", sessionId: "sid", fetchImpl });
  return { api, log, rows };
}

const readOrg = async (over, opts) => {
  const o = fakeOrg(over, opts?.org);
  const facts = await readEmailFacts(o.api, { now: NOW, ...opts?.read });
  return { ...o, facts, model: analyze(facts, { now: NOW }) };
};

const names = (list) => list.map((x) => x.flow?.label ?? x.name);

export async function run(test) {
  // ---------- addresses and domains ----------

  await test("email check: addresses and domains are read plainly, and a bad one is refused", () => {
    assert.deepEqual(parseAddress("  Name.Person@Example.COM "), { address: "name.person@example.com", domain: "example.com" });
    assert.deepEqual(parseAddress("Some One <some@mail.example.org>"), { address: "some@mail.example.org", domain: "mail.example.org" });
    for (const bad of ["", null, undefined, "no-at.example.com", "a@b", "a b@example.com", "a@@example.com", "a@-bad.example.com", "a@example..com", "=cmd@example.com x"]) assert.equal(parseAddress(bad), null, String(bad));
    assert.equal(cleanDomain(" Mail.Example.com "), "mail.example.com");
    assert.equal(cleanDomain("example"), null);
    assert.equal(cleanDomain("a@example.com"), null);
  });

  await test("email check: the public providers are the three the article names; yahoo.com and icloud.com are not", () => {
    assert.deepEqual([...PUBLIC_PROVIDERS].sort(), ["gmail.com", "hotmail.com", "outlook.com"]);
    const ctx = { keys: { state: "read", rows: [] }, authorized: { state: "read", rows: [] } };
    for (const d of PUBLIC_PROVIDERS) assert.equal(verifyDomain(d, ctx).mark, "public", d);
    for (const d of ["yahoo.com", "icloud.com"]) assert.equal(verifyDomain(d, ctx).mark, "notverified", d);
    // a public provider is public even when the lists could not be read
    assert.equal(verifyDomain("gmail.com", { keys: { state: "unreadable" }, authorized: { state: "unreadable" } }).mark, "public");
    // only the exact name: a lookalike is an ordinary domain
    assert.equal(verifyDomain("mail.gmail.com", ctx).mark, "notverified");
  });

  // ---------- DKIM key patterns (checked in a developer org: DomainMatchPattern is a comma list) ----------

  await test("email check: a DKIM key covers what its pattern list says (exact, wildcard, both); a wildcard does not cover the root", () => {
    const only = { domain: "example.com", match: "DomainOnly", pattern: "example.com" };
    const subs = { domain: "example.com", match: "SubdomainsOnly", pattern: "*.example.com" };
    const both = { domain: "example.com", match: "DomainAndSubdomains", pattern: "*.example.com,example.com" };
    assert.equal(keyCovers(only, "example.com"), true);
    assert.equal(keyCovers(only, "mail.example.com"), false);
    assert.equal(keyCovers(subs, "example.com"), false, "a wildcard does not cover the root domain");
    assert.equal(keyCovers(subs, "mail.example.com"), true);
    assert.equal(keyCovers(subs, "a.b.example.com"), true, "labels, plural");
    assert.equal(keyCovers(subs, "notexample.com"), false);
    assert.equal(keyCovers(subs, "example.com.evil.net"), false);
    for (const d of ["example.com", "mail.example.com"]) assert.equal(keyCovers(both, d), true, d);
    assert.equal(keyCovers(both, "other.com"), false);
    assert.equal(keyCovers({ pattern: "EXAMPLE.com , *.Sales.example.com" }, "x.sales.example.com"), true, "case and spaces");
    // a pattern shape this page does not understand is "could not tell", never a guess
    assert.equal(patternCovers("*example.com", "a.example.com"), null);
    assert.equal(patternCovers("a.*.example.com", "a.b.example.com"), null);
    assert.equal(patternCovers("*.*.example.com", "a.b.example.com"), null);
    assert.equal(keyCovers({ pattern: "*example.com" }, "a.example.com"), null);
    assert.equal(keyCovers({ pattern: "*example.com,a.example.com" }, "a.example.com"), true, "another pattern still covers it");
    assert.equal(keyCovers({ pattern: "" , domain: "" }, "example.com"), false);
  });

  await test("email check: without a pattern column the match type and the domain give the same patterns", () => {
    assert.deepEqual(keyPatterns({ domain: "example.com", match: "DomainOnly" }), ["example.com"]);
    assert.deepEqual(keyPatterns({ domain: "example.com", match: "SubdomainsOnly" }), ["*.example.com"]);
    assert.deepEqual(keyPatterns({ domain: "example.com", match: "DomainAndSubdomains" }), ["*.example.com", "example.com"]);
    assert.deepEqual(keyPatterns({ domain: "example.com" }), ["example.com"]);
    assert.deepEqual(keyPatterns({ domain: "example.com", pattern: "a.example.com,b.example.com" }), ["a.example.com", "b.example.com"]);
    assert.deepEqual(keyPatterns({}), []);
  });

  // ---------- every mark ----------

  const KEYS = [
    { id: "k1", domain: "good.example.com", match: "DomainOnly", pattern: "good.example.com", isActive: true, status: "Active", platform: "Salesforce Messaging" },
    { id: "k2", domain: "off.example.com", match: "DomainOnly", pattern: "off.example.com", isActive: false, status: "Inactive", platform: "Salesforce Messaging" },
    { id: "k3", domain: "wide.example.com", match: "DomainAndSubdomains", pattern: "*.wide.example.com,wide.example.com", isActive: true, status: "Active", platform: "Unified Messaging" },
    { id: "k4", domain: "stuck.example.com", match: "DomainOnly", pattern: "stuck.example.com", isActive: true, status: "FailedDnsVerification", platform: "Salesforce Messaging" },
    { id: "k5", domain: "core.example.com", match: "DomainAndSubdomains", pattern: "*.core.example.com,core.example.com", isActive: true, status: "Active", platform: "Salesforce Messaging" },
    { id: "k6", domain: "only.example.com", match: "SubdomainsOnly", pattern: "*.only.example.com", isActive: true, status: "Active", platform: "Salesforce Messaging" },
  ];
  const AUTH = [{ domain: "auth.example.com", ownershipVerified: true }, { domain: "pending.example.com", ownershipVerified: false }];
  const CTX = { keys: { state: "read", rows: KEYS }, authorized: { state: "read", rows: AUTH } };

  await test("email check: mark Verified, by an active DKIM key or by a verified Authorized Email Domain, and it says how", () => {
    let v = verifyDomain("good.example.com", CTX);
    assert.equal(v.mark, "verified");
    assert.deepEqual(v.how, ["an active DKIM key"]);
    v = verifyDomain("auth.example.com", CTX);
    assert.equal(v.mark, "verified");
    assert.deepEqual(v.how, ["a verified Authorized Email Domain entry"]);
    v = verifyDomain("AUTH.example.com", CTX);
    assert.equal(v.mark, "verified", "domain names compare without case");
    v = verifyDomain("core.example.com", CTX);
    assert.deepEqual([v.mark, v.how], ["verified", ["an active DKIM key"]], "a core key whose pattern is the domain itself");
    // either one is enough
    const both = verifyDomain("good.example.com", { keys: CTX.keys, authorized: { state: "read", rows: [{ domain: "good.example.com", ownershipVerified: true }] } });
    assert.deepEqual(both.how, ["an active DKIM key", "a verified Authorized Email Domain entry"]);
  });

  await test("email check: mark Not verified, and why: no entry, an inactive key, a key that is not working, an unverified authorized entry", () => {
    let v = verifyDomain("nothing.example.com", CTX);
    assert.equal(v.mark, "notverified");
    assert.match(v.reason, /no active DKIM key and no verified Authorized Email Domain/);
    v = verifyDomain("off.example.com", CTX);
    assert.equal(v.mark, "notverified", "an inactive DKIM key does not verify");
    assert.match(v.notes.join(" "), /exists but is not working.*Inactive/);
    assert.match(v.fixes.join(" "), /activate it/);
    v = verifyDomain("stuck.example.com", CTX);
    assert.equal(v.mark, "notverified", "active but not in status Active");
    assert.match(v.notes.join(" "), /FailedDnsVerification/);
    v = verifyDomain("pending.example.com", CTX);
    assert.equal(v.mark, "notverified", "an authorized entry whose ownership is not verified does not verify");
    assert.match(v.fixes.join(" "), /Finish verifying/);
    // the root is not covered by a wildcard-only key
    const wildOnly = { keys: { state: "read", rows: [{ id: "k", domain: "example.net", pattern: "*.example.net", isActive: true, status: "Active" }] }, authorized: CTX.authorized };
    v = verifyDomain("example.net", wildOnly);
    assert.equal(v.mark, "notverified", "a bare domain covered only by a *. pattern");
    assert.match(v.notes.join(" "), /wildcard does not cover example\.net itself/);
  });

  await test("email check: a subdomain covered only by a wildcard key is Could not tell, with the reason; never Verified (point 2b)", () => {
    for (const d of ["x.only.example.com", "a.b.only.example.com", "x.core.example.com"]) {
      const v = verifyDomain(d, CTX);
      assert.equal(v.mark, "unknown", d);
      assert.match(v.reason, /wildcard pattern \(\*\.(only|core)\.example\.com\)/);
      assert.match(v.reason, /Salesforce does not say whether a wildcard key verifies subdomains/);
      assert.match(v.fixes.join(" "), /for .* itself|ask Salesforce/);
      assert.ok(todoWords(d, v).length > 0);
      assert.match(outcomeWords(v.mark, "off"), /We cannot say/);
    }
    assert.equal(verifyDomain("only.example.com", CTX).mark, "notverified", "the bare domain of a wildcard-only key");
    assert.equal(verifyDomain("core.example.com", CTX).mark, "verified", "the key also names the bare domain");
    // an exact entry or an authorized domain for the subdomain beats the wildcard
    const both = { keys: CTX.keys, authorized: { state: "read", rows: [{ domain: "x.only.example.com", ownershipVerified: true }] } };
    assert.equal(verifyDomain("x.only.example.com", both).mark, "verified");
    // an inactive wildcard key is not "could not tell": it is not working
    const off = { keys: { state: "read", rows: [{ id: "o", domain: "z.example.com", pattern: "*.z.example.com", isActive: false, status: "Inactive", platform: "Salesforce Messaging" }] }, authorized: CTX.authorized };
    assert.equal(verifyDomain("a.z.example.com", off).mark, "notverified");
  });

  await test("email check: a domain covered only by a Unified Messaging key is Could not tell, with why and what to check; core keys are unchanged (point 2c)", () => {
    for (const d of ["wide.example.com", "deep.sub.wide.example.com"]) {
      const v = verifyDomain(d, CTX);
      assert.equal(v.mark, "unknown", d);
    }
    const v = verifyDomain("wide.example.com", CTX);
    assert.match(v.reason, /Only a DKIM key of platform type "Unified Messaging" covers wide\.example\.com/);
    assert.match(v.reason, /Marketing Cloud Next/);
    assert.match(v.reason, /nothing confirms that they verify email sent from Salesforce itself/);
    assert.match(todoWords("wide.example.com", v).join(" "), /Setup > DKIM Keys.*not of platform type "Unified Messaging"/);
    assert.equal(v.how.length, 0);
    // a core key or a verified authorized domain for the same domain still verifies it
    const core = { keys: { state: "read", rows: [...KEYS, { id: "k9", domain: "wide.example.com", pattern: "wide.example.com", isActive: true, status: "Active", platform: "Salesforce Messaging" }] }, authorized: CTX.authorized };
    assert.equal(verifyDomain("wide.example.com", core).mark, "verified");
    const auth = { keys: CTX.keys, authorized: { state: "read", rows: [{ domain: "wide.example.com", ownershipVerified: true }] } };
    assert.equal(verifyDomain("wide.example.com", auth).mark, "verified");
    // an empty platform (the column was read and says nothing) is an ordinary key
    const blank = { keys: { state: "read", rows: [{ id: "b", domain: "b.example.com", pattern: "b.example.com", isActive: true, status: "Active", platform: "" }] }, authorized: CTX.authorized };
    assert.equal(verifyDomain("b.example.com", blank).mark, "verified");
    // an inactive Unified key does not verify either, and says it is not working
    const dead = { keys: { state: "read", rows: [{ id: "d", domain: "d.example.com", pattern: "d.example.com", isActive: false, status: "Inactive", platform: "Unified Messaging" }] }, authorized: CTX.authorized };
    assert.equal(verifyDomain("d.example.com", dead).mark, "notverified");
    // the platform column missing: no key can be called an ordinary one
    const noPlat = { keys: { state: "read", missingColumns: ["PlatformType"], rows: [{ id: "n", domain: "n.example.com", pattern: "n.example.com", isActive: true, status: "Active", platform: "" }] }, authorized: CTX.authorized };
    const np = verifyDomain("n.example.com", noPlat);
    assert.equal(np.mark, "unknown");
    assert.match(np.reason, /does not show the platform type/);
  });

  await test("email check: DomainMatch and DomainMatchPattern missing: what depends on them is Could not tell, with a note on the page (point 3)", async () => {
    const noCols = { keys: { state: "read", missingColumns: ["DomainMatchPattern", "DomainMatch"], rows: [{ id: "n", domain: "n.example.com", match: "", pattern: "", isActive: true, status: "Active", platform: "Salesforce Messaging" }] }, authorized: CTX.authorized };
    for (const d of ["n.example.com", "sub.n.example.com"]) {
      const v = verifyDomain(d, noCols);
      assert.equal(v.mark, "unknown", d);
      assert.match(v.reason, /columns DomainMatch and DomainMatchPattern are not available/);
    }
    assert.equal(verifyDomain("other.example.net", noCols).mark, "notverified", "no key is for this domain at all");
    assert.equal(verifyDomain("auth.example.com", noCols).mark, "verified", "an authorized domain does not depend on them");
    // the reader says which columns the org rejected
    const o = fakeOrg({});
    const orig = o.api.fetch;
    o.api.fetch = async (url, opts) => {
      const q = new URL(url).searchParams.get("q") || "";
      if (/FROM EmailDomainKey/.test(q) && /DomainMatch/.test(q)) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: `No such column '${/DomainMatchPattern/.test(q) ? "DomainMatchPattern" : "DomainMatch"}' on entity 'EmailDomainKey'`, errorCode: "INVALID_FIELD" }]) };
      return orig(url, opts);
    };
    const f = await readEmailFacts(o.api, { now: NOW });
    assert.equal(f.keys.state, "read");
    assert.deepEqual([...f.keys.missingColumns].sort(), ["DomainMatch", "DomainMatchPattern"]);
    const model = analyze(f, { now: NOW });
    assert.ok(model.parts.some((p) => /DKIM key columns that say which domains and subdomains/.test(p.what)));
    assert.equal(model.incomplete, true);
    assert.match(model.headline.text, /DKIM key coverage columns unread/);
    assert.match(model.lines.join(" "), /DKIM key columns that say which domains and subdomains each key covers could not be read/);
    assert.equal(model.domains.find((d) => d.domain === "ok.example.com").mark, "unknown", "not called verified when the match type is not known");
    assert.match(model.parts.find((p) => /DKIM key columns/.test(p.what)).raw, /DomainMatch/);
    assert.ok(csvRows(model).some((r) => r[0] === "Could not be read" && /DKIM key columns/.test(r[1])));
    assert.match(copyText(model), /DKIM key columns .* could not be read/);
    // a normal org has no missing columns, and no note
    assert.deepEqual((await readOrg()).facts.keys.missingColumns, []);
    assert.ok(!(await readOrg()).model.parts.some((p) => /DKIM key column/.test(p.what)));
  });

  await test("email check: a subdomain of a verified domain is plainly Not verified, with Salesforce's own rule and no hedge (point 2a)", () => {
    const v = verifyDomain("mail.good.example.com", CTX);
    assert.equal(v.mark, "notverified");
    assert.equal(v.lessSure, undefined, "no less-certain flag any more");
    assert.equal(v.parent, "good.example.com");
    assert.match(v.reason, /each domain and subdomain needs its own verification/);
    assert.match(v.reason, /an active DKIM key's domain must match the whole domain of the From address/);
    assert.ok(!/third-party|probably|less certain|Salesforce does not say/i.test(v.reason));
    assert.match(todoWords("mail.good.example.com", v).join(" "), /needs its own entry/);
    // a verified authorized domain is a parent too
    assert.equal(verifyDomain("mail.auth.example.com", CTX).parent, "auth.example.com");
    // an unrelated domain has no parent hint, and is not less certain
    const u = verifyDomain("mail.other.net", CTX);
    assert.equal(u.mark, "notverified");
    assert.equal(u.parent, null);
    // an inactive key's domain is not a verified parent
    assert.equal(verifyDomain("x.off.example.com", CTX).parent, null);
    // a "Unified Messaging" key is not a verified parent either
    assert.equal(verifyDomain("x.wide.example.com", CTX).mark, "unknown");
  });

  await test("email check: mark Could not tell when a list is unreadable, or a pattern is not understood; never Not verified then", () => {
    const unreadable = { state: "unreadable", raw: "INSUFFICIENT_ACCESS" };
    const noKeys = { keys: unreadable, authorized: CTX.authorized };
    const noAuth = { keys: CTX.keys, authorized: unreadable };
    const neither = { keys: unreadable, authorized: unreadable };
    for (const [name, ctx] of [["no keys", noKeys], ["no authorized", noAuth], ["neither", neither]]) {
      const v = verifyDomain("nothing.example.com", ctx);
      assert.equal(v.mark, "unknown", name);
      assert.match(v.reason, /could not read/);
    }
    assert.match(verifyDomain("nothing.example.com", noKeys).reason, /DKIM keys/);
    assert.match(verifyDomain("nothing.example.com", noAuth).reason, /Authorized Email Domains/);
    // a list we can read still verifies
    assert.equal(verifyDomain("auth.example.com", noKeys).mark, "verified");
    assert.equal(verifyDomain("good.example.com", noAuth).mark, "verified");
    assert.equal(verifyDomain("good.example.com", neither).mark, "unknown");
    // a missing context is the same as unreadable
    assert.equal(verifyDomain("good.example.com", {}).mark, "unknown");
    assert.equal(verifyDomain("good.example.com", undefined).mark, "unknown");
    // a pattern this page does not understand
    const odd = { keys: { state: "read", rows: [{ id: "x", domain: "z.example.com", pattern: "*z.example.com", isActive: true, status: "Active" }] }, authorized: { state: "read", rows: [] } };
    const v = verifyDomain("az.example.com", odd);
    assert.equal(v.mark, "unknown");
    assert.match(v.reason, /pattern this page does not understand/);
    assert.equal(verifyDomain("gmail.com", odd).mark, "public");
  });

  // ---------- what a flow step or an alert sends as ----------

  await test("email check: parameters are read as text, reference or nothing; a merge field is a reference", () => {
    const params = [P("a", S("x@example.com")), P("b", R("var")), P("c", S("{!var}@example.com")), P("d", {}), P("e", null), P("f", S("   ")), P("g", { booleanValue: true }), P("h", { inputConfiguratorMode: "Custom", stringValue: "t" })];
    assert.deepEqual(readParam(params, "a"), { kind: "text", value: "x@example.com" });
    assert.deepEqual(readParam(params, "b"), { kind: "reference", value: "var" });
    assert.equal(readParam(params, "c").kind, "reference");
    for (const n of ["d", "e", "f", "missing"]) assert.equal(readParam(params, n).kind, "none", n);
    assert.equal(readParam(params, "g").kind, "other");
    assert.equal(readParam(params, "h").value, "t");
    assert.equal(readParam(undefined, "a").kind, "none");
  });

  await test("email check: a reference is resolved only when the flow fixes it (constant, plain text template, quoted formula); a variable never", () => {
    const meta = {
      constants: [{ name: "kConst", value: S("noreply@example.com") }, { name: "kMerge", value: S("{!x}") }],
      textTemplates: [{ name: "tPlain", text: "info@example.com" }, { name: "tMerge", text: "{!a}@example.com" }],
      formulas: [{ name: "fLit", expression: "\"sales@example.com\"" }, { name: "fCalc", expression: "{!var} & \"@example.com\"" }, { name: "fSingle", expression: "'x@example.com'" }],
      variables: [{ name: "vSet", dataType: "String", value: S("fixed@example.com") }],
    };
    assert.equal(resolveReference("kConst", meta), "noreply@example.com");
    assert.equal(resolveReference("tPlain", meta), "info@example.com");
    assert.equal(resolveReference("fLit", meta), "sales@example.com");
    assert.equal(resolveReference("fSingle", meta), "x@example.com");
    for (const n of ["kMerge", "tMerge", "fCalc", "vSet", "nope"]) assert.equal(resolveReference(n, meta), null, `${n} is not fixed by the flow`);
  });

  await test("email check: Send Email with an org-wide sender: a written address, a constant, a variable (decided when it runs), a missing address", () => {
    const type = P("senderType", S("OrgWideEmailAddress"));
    assert.deepEqual(steps(act("emailSimple", [type, P("senderAddress", S("Help@Example.com"))])).sender, { kind: "address", address: "help@example.com", domain: "example.com" });
    assert.equal(steps(act("emailSimple", [type, P("senderAddress", R("kAddr"))]), { constants: [{ name: "kAddr", value: S("fixed@example.org") }] }).sender.address, "fixed@example.org");
    const viaVar = steps(act("emailSimple", [type, P("senderAddress", R("varAddr"))]), { variables: [{ name: "varAddr", dataType: "String", value: S("looks-fixed@example.org") }] }).sender;
    assert.equal(viaVar.kind, "runtime", "a variable can change while the flow runs: never guessed");
    assert.equal(viaVar.why, "reference");
    assert.equal(viaVar.detail, "varAddr");
    const rec = steps(act("emailSimple", [type, P("senderAddress", R("varSetting.From_Address__c"))])).sender;
    assert.equal(rec.kind, "runtime", "a field of a record variable");
    assert.equal(steps(act("emailSimple", [type, P("senderAddress", S("not an address"))])).sender.kind, "unclear");
    assert.equal(steps(act("emailSimple", [type])).sender.kind, "unclear", "org-wide chosen, no address");
    assert.equal(steps(act("emailSimple", [type, P("senderAddress", { elementReference: "x", inputConfiguratorMode: "Resource" })])).sender.kind, "runtime", "builder mode keys are ignored");
    // the kind of sender can itself be a variable
    assert.equal(steps(act("emailSimple", [P("senderType", R("varType")), P("senderAddress", S("a@example.com"))])).sender.kind, "runtime");
    assert.equal(steps(act("emailSimple", [P("senderType", { booleanValue: true })])).sender.kind, "unclear");
    assert.equal(steps(act("emailSimple", [P("senderType", S("SomethingNew"))])).sender.kind, "unclear");
    assert.match(senderWhy(steps(act("emailSimple", [P("senderType", S("SomethingNew"))])).sender), /SomethingNew/);
  });

  await test("email check: a step with no sender, or the current user, sends as whoever runs the flow (a person, or the Automated Process user)", () => {
    const none = act("emailSimple", [P("emailBody", S("hi"))]);
    const cur = act("emailSimple", [P("senderType", S("CurrentUser"))]);
    for (const a of [none, cur]) {
      const person = steps(a, {}, { ...DEF, triggerType: "RecordAfterSave" }).sender;
      assert.deepEqual([person.kind, person.why], ["runtime", "person"]);
      assert.deepEqual([steps(a, {}, { ...DEF, triggerType: "Scheduled" }).sender.kind, steps(a, {}, { ...DEF, triggerType: "Scheduled" }).sender.why], ["runtime", "automated"]);
      assert.equal(steps(a, {}, { ...DEF, triggerType: "PlatformEvent" }).sender.why, "automated");
      assert.equal(steps(a, { start: { triggerType: "Scheduled" } }, { ...DEF, triggerType: "" }).sender.why, "automated", "the start element is used when the list says nothing");
      assert.equal(steps(a, { start: { triggerType: "RecordAfterSave", scheduledPaths: [{ name: "p" }] } }).sender.why, "mixed");
      assert.equal(steps(a, {}, { ...DEF, triggerType: "", processType: "Flow" }).sender.why, "person", "a screen flow");
    }
    assert.equal(runnerOf({ triggerType: "Scheduled" }, null), "automated");
    assert.equal(runnerOf(null, { start: { scheduledPaths: [] } }), "person");
    assert.equal(steps(act("emailSimple", [P("senderType", S("DefaultWorkflowUser"))])).sender.why, "default");
    assert.match(senderWhy(steps(none, {}, { ...DEF, triggerType: "Scheduled" }).sender), /Automated Process user.*no real email domain/);
    assert.match(senderWhy({ kind: "runtime", why: "default" }), /Default Workflow User/);
    // a sender address set with no kind of sender is not guessed
    assert.equal(steps(act("emailSimple", [P("senderAddress", S("a@example.com"))])).sender.kind, "unclear");
  });

  await test("email check: the other email action (sender record, from address) and email alerts a flow starts", () => {
    const rec = steps(act("sendEmailMessage", [P("senderId", S("35a000000000001AAA")), P("fromAddress", {})])).sender;
    assert.deepEqual(rec, { kind: "record", id: "35a000000000001AAA" });
    assert.equal(steps(act("sendEmailMessage", [P("senderId", S("not an id"))])).sender.kind, "unclear");
    assert.equal(steps(act("sendEmailMessage", [P("senderId", R("varId"))])).sender.kind, "runtime");
    assert.equal(steps(act("sendEmailMessage", [P("fromAddress", S("from@example.com"))])).sender.address, "from@example.com");
    assert.equal(steps(act("sendEmailMessage", [P("fromAddress", R("varFrom"))])).sender.kind, "runtime");
    assert.equal(steps(act("sendEmailMessage", [P("replyToAddress", S("r@example.com"))])).sender.kind, "unclear", "no sender at all is not counted as fine");
    const meta = flowMeta([act("emailAlert", [], { actionName: "Account.My_Alert", label: "Alert step" }), act("apex", [], { actionName: "SomeEmailInvocable" }), act("emailSimple", [P("senderType", S("CurrentUser"))])]);
    const found = flowEmailSteps(DEF, meta);
    assert.deepEqual(found.alertCalls, [{ step: "Alert step", alert: "Account.My_Alert" }]);
    assert.equal(found.steps.length, 1, "an Apex action is not looked at");
    assert.deepEqual(flowEmailSteps(DEF, null), { steps: [], alertCalls: [] });
    assert.deepEqual(flowEmailSteps(DEF, { actionCalls: null }), { steps: [], alertCalls: [] });
  });

  await test("email check: an email alert's sender: an org-wide address, the person who triggers it, the default workflow user, or unclear", () => {
    assert.equal(alertSender({ senderType: "OrgWideEmailAddress", address: "Help@Example.com" }).address, "help@example.com");
    assert.equal(alertSender({ senderType: "OrgWideEmailAddress", address: null }).kind, "unclear");
    assert.equal(alertSender({ senderType: "OrgWideEmailAddress", address: "junk" }).kind, "unclear");
    assert.deepEqual([alertSender({ senderType: "CurrentUser" }).kind, alertSender({ senderType: "CurrentUser" }).why], ["runtime", "person"]);
    assert.equal(alertSender({ senderType: "DefaultWorkflowUser" }).why, "default");
    assert.equal(alertSender({ senderType: "Something" }).kind, "unclear");
    assert.equal(alertSender({}).kind, "unclear");
    assert.match(senderWhy(alertSender({ senderType: "CurrentUser" }), "alert"), /triggers the alert/);
  });

  // ---------- the made-up org: one verified and one unverified domain (done-when) ----------

  await test("email check: a made-up org with a verified and an unverified domain is reported correctly, with the flows and alerts named", async () => {
    const { model, facts } = await readOrg();
    assert.equal(facts.schema, FACTS_SCHEMA);
    const bad = model.domains.find((d) => d.domain === "bad.example.org");
    const good = model.domains.find((d) => d.domain === "ok.example.com");
    assert.equal(good.mark, "verified");
    assert.deepEqual(good.how, ["an active DKIM key"]);
    assert.equal(bad.mark, "notverified");
    assert.deepEqual(names(bad.flows), ["Flow number 1"]);
    assert.deepEqual(names(bad.alerts), ["Account.Bad_Alert"]);
    assert.deepEqual(bad.owas.map((o) => o.address), ["alerts@bad.example.org"]);
    assert.equal(bad.users, 2);
    assert.equal(good.users, 3);
    assert.deepEqual(names(good.flows), ["Flow number 2"]);
    assert.deepEqual(names(good.alerts), ["Account.Good_Alert"]);
    assert.equal(bad.rank, 0);
    assert.equal(model.domains[0].domain, "bad.example.org", "worst first");
    assert.equal(model.headline.tone, "bad");
    assert.match(model.headline.text, /^1 domain is not verified \(in use\)\. Not a full answer: /);
    assert.match(model.headline.text, /not looked into/, "and what was not checked is in the same bold text");
    assert.match(model.lines[1], /^1 flow and 1 email alert send from the domain that is not verified and in use\.$/, "the detail is in the line below");
    assert.match(bad.todo.join(" "), /Verify bad\.example\.org/);
    assert.equal(model.counts.users, 5, "guest and system users are not counted");
    assert.equal(model.skippedUsers, 2);
  });

  await test("email check: flows decided when they run, and flows that could not be looked into, are listed and never counted as fine", async () => {
    const { model } = await readOrg();
    assert.deepEqual(names(model.runtimeFlows), ["Flow number 3", "Flow number 4"]);
    const three = model.runtimeFlows[0].steps[0].why;
    assert.match(three, /varSender/);
    assert.match(model.runtimeFlows[1].steps[0].why, /Automated Process user/);
    assert.deepEqual(names(model.runtimeAlerts), ["Case.Runner_Alert"]);
    assert.deepEqual(names(model.unreadFlows), ["Flow number 5"], "an installed-package version Id could not be read");
    assert.match(model.unreadFlows[0].plain, /installed package/);
    assert.ok(!model.unreadFlows.some((u) => u.flow.apiName === "Flow_6"), "an inactive flow sends nothing and is not listed");
    assert.equal(model.counts.flowsListed, 5, "five active flows");
    assert.equal(model.counts.flowsRead, 4);
    assert.equal(model.incomplete, true);
    assert.match(model.lines.join(" "), /1 flow not looked into/);
    assert.match(model.lines.join(" "), /2 flows and 1 email alert decide who sends only when they run.*not counted as fine/);
    // the same flows are in the copy and the file
    const copy = copyText(model);
    assert.match(copy, /Flow Flow number 3/);
    assert.match(copy, /Flow Flow number 5.*installed package/);
    assert.ok(csvRows(model).some((r) => r[0] === "Sender decided when it runs" && r[1].startsWith("Flow number 4")));
    assert.ok(csvRows(model).some((r) => r[0] === "Could not be looked into" && r[1].startsWith("Flow number 5")));
  });

  await test("email check: everything verified and read is the only way to a plain good answer; anything unread or decided at run time stops it", async () => {
    const clean = await readOrg({
      flows: [], flowMeta: {}, alerts: [{ Id: "01W000000000002AAA", DeveloperName: "Good_Alert", EntityDefinitionId: "Account", SenderType: "OrgWideEmailAddress" }],
      owas: [{ Id: "0D2000000000001AAA", Address: "noreply@ok.example.com", IsVerified: true }],
      users: [{ Email: "a@ok.example.com", UserType: "Standard" }],
    });
    assert.equal(clean.model.headline.tone, "ok");
    assert.match(clean.model.headline.text, /^Every sending domain we found is verified or does not need it\.$/);
    assert.equal(clean.model.incomplete, false);
    assert.equal(csvName(clean.model, new Date(2026, 11, 11)), "email-senders-2026-12-11.csv");
    const withRuntime = await readOrg({ flows: [orgRows().flows[2]], alerts: [], owas: clean.facts.owas.rows.map((r) => ({ Id: r.id, Address: r.address, IsVerified: r.isVerified })), users: [] });
    assert.notEqual(withRuntime.model.headline.tone, "ok");
  });

  // ---------- each unreadable list ----------

  const FAIL = { fail: "INSUFFICIENT_ACCESS: no access (made-up)", status: 403, code: "INSUFFICIENT_ACCESS" };

  await test("email check: DKIM keys unreadable: no domain is called Not verified, and the answer says what is missing", async () => {
    const { model, facts } = await readOrg({ keys: FAIL });
    assert.equal(facts.keys.state, "unreadable");
    assert.match(facts.keys.raw, /INSUFFICIENT_ACCESS/);
    assert.equal(model.counts.notverified, 0);
    assert.ok(model.domains.every((d) => d.mark !== "notverified"));
    assert.equal(model.domains.find((d) => d.domain === "bad.example.org").mark, "unknown");
    assert.equal(model.domains.find((d) => d.domain === "ok.example.com").mark, "unknown", "not called verified either: only the keys said so");
    assert.ok(model.parts.some((p) => /DKIM keys/.test(p.what)));
    assert.match(model.lines.join(" "), /the list of DKIM keys could not be read/);
    assert.notEqual(model.headline.tone, "ok");
    assert.notEqual(model.headline.tone, "bad");
    assert.equal(model.incomplete, true);
    assert.match(csvName(model, new Date(2026, 11, 11)), /-not-complete\.csv$/);
  });

  await test("email check: authorized domains unreadable: a domain the keys verify stays verified; the rest is Could not tell", async () => {
    const { model } = await readOrg({ authorized: FAIL });
    assert.equal(model.domains.find((d) => d.domain === "ok.example.com").mark, "verified");
    assert.equal(model.domains.find((d) => d.domain === "bad.example.org").mark, "unknown");
    assert.ok(model.parts.some((p) => /Authorized Email Domains/.test(p.what)));
    assert.equal(model.counts.notverified, 0);
  });

  await test("email check: org-wide addresses unreadable: said so, no address is called unverified or unlisted", async () => {
    const { model } = await readOrg({ owas: FAIL });
    assert.ok(model.parts.some((p) => /org-wide/.test(p.what)));
    assert.equal(model.counts.owasUnverified, 0);
    assert.ok(model.domains.every((d) => d.missingOwas.length === 0), "without the list we cannot say an address is missing from it");
    assert.equal(model.domains.find((d) => d.domain === "bad.example.org").mark, "notverified", "flows and alerts still show their domain");
    const l = lookup("someone@ok.example.com", model);
    assert.match(l.lines.join(" "), /org-wide addresses could not be read/);
    assert.equal(model.incomplete, true);
  });

  await test("email check: users unreadable: said so; flows and alerts are still checked", async () => {
    const { model } = await readOrg({ users: FAIL });
    assert.ok(model.parts.some((p) => /users/.test(p.what)));
    assert.ok(model.domains.every((d) => d.users === 0));
    assert.equal(model.domains.find((d) => d.domain === "bad.example.org").flows.length, 1);
    assert.equal(model.incomplete, true);
    assert.match(model.lines.join(" "), /the active users' addresses could not be read/);
  });

  await test("email check: flow list unreadable: said so, alerts and addresses are still checked, never an all-clear", async () => {
    const { model } = await readOrg({ flows: FAIL });
    assert.ok(model.parts.some((p) => /the flows/.test(p.what)));
    assert.equal(model.counts.flowsRead, 0);
    assert.equal(model.domains.find((d) => d.domain === "bad.example.org").alerts.length, 1);
    assert.notEqual(model.headline.tone, "ok");
    assert.equal(model.incomplete, true);
  });

  await test("email check: alert list unreadable, and one alert whose settings cannot be read: said so; the alert is not counted as fine", async () => {
    let r = await readOrg({ alerts: FAIL });
    assert.ok(r.model.parts.some((p) => /email alerts/.test(p.what)));
    assert.equal(r.model.incomplete, true);
    r = await readOrg({ alertMeta: { "01W000000000001AAA": "fail", "01W000000000002AAA": { senderAddress: "noreply@ok.example.com" } } });
    assert.deepEqual(names(r.model.unreadAlerts), ["Account.Bad_Alert"]);
    assert.match(r.model.unreadAlerts[0].plain, /would not let us read/);
    assert.match(r.model.unreadAlerts[0].raw, /no alert settings/);
    assert.equal(r.model.domains.find((d) => d.domain === "bad.example.org").alerts.length, 0, "an alert we could not read is not placed under a domain");
    assert.equal(r.model.incomplete, true);
    assert.match(copyText(r.model), /Email alert Account\.Bad_Alert: .*would not let us read/);
  });

  await test("email check: an email alert's name is built Object.AlertName (FullName cannot be asked for on many rows), and a flow that starts it is named with it", async () => {
    const startsAlert = flowMeta([act("emailAlert", [], { actionName: "Account.Bad_Alert", label: "Tell the team" })]);
    const { model, log } = await readOrg({ flowMeta: { ...orgRows().flowMeta, [V(2)]: startsAlert } });
    const alertQueries = log.filter((c) => /FROM WorkflowAlert/.test(c.q) && !/WHERE Id/.test(c.q));
    assert.equal(alertQueries.length, 1);
    assert.ok(!/FullName|Metadata/.test(alertQueries[0].q), "FullName and Metadata are one-row-only columns");
    const bad = model.domains.find((d) => d.domain === "bad.example.org");
    assert.deepEqual(bad.alerts[0].startedBy.map((f) => f.apiName), ["Flow_2"]);
    assert.match(copyText(model), /Account\.Bad_Alert/);
    // a custom object, a namespace, and no relationship column
    const custom = await readOrg({
      alerts: [{ Id: "01W000000000009AAA", DeveloperName: "Shipped", NamespacePrefix: "pkg", EntityDefinitionId: "01I000000000009", EntityDefinition: { QualifiedApiName: "Widget__c" }, SenderType: "CurrentUser" },
        { Id: "01W000000000008AAA", DeveloperName: "Plain", EntityDefinitionId: "Contact", SenderType: "CurrentUser" }],
    });
    assert.deepEqual(custom.facts.alerts.rows.map((r) => r.fullName), ["Widget__c.pkg__Shipped", "Contact.Plain"]);
    const o = fakeOrg();
    const orig = o.api.fetch;
    const asked = [];
    o.api.fetch = async (url, opts) => {
      const q = new URL(url).searchParams.get("q") || "";
      if (/FROM WorkflowAlert/.test(q) && !/WHERE Id/.test(q)) {
        asked.push(q);
        if (/EntityDefinition\./.test(q)) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: "Didn't understand relationship 'EntityDefinition' in field path", errorCode: "INVALID_FIELD" }]) };
      }
      return orig(url, opts);
    };
    const f = await readEmailFacts(o.api, { now: NOW });
    assert.equal(f.alerts.state, "read");
    assert.equal(asked.length, 2);
    assert.ok(!asked[1].includes("EntityDefinition."));
    assert.equal(f.alerts.rows[0].fullName, "Account.Bad_Alert", "the object comes from EntityDefinitionId then");
  });

  await test("email check: a flow whose contents cannot be read is listed, the rest are still checked", async () => {
    const r = await readOrg({ flowMeta: { ...orgRows().flowMeta, [V(1)]: "fail" } });
    assert.ok(names(r.model.unreadFlows).includes("Flow number 1"));
    assert.match(r.model.unreadFlows.find((u) => u.flow.apiName === "Flow_1").plain, /would not let us read/);
    assert.equal(r.model.domains.find((d) => d.domain === "ok.example.com").flows.length, 1, "the other flows were read");
  });

  await test("email check: a flow that returns no contents is listed as not looked into, not as having no email step", async () => {
    const r = await readOrg({ flowMeta: { ...orgRows().flowMeta, [V(2)]: null } });
    assert.ok(names(r.model.unreadFlows).includes("Flow number 2"));
    assert.match(r.model.unreadFlows.find((u) => u.flow.apiName === "Flow_2").plain, /did not return the contents/);
  });

  await test("email check: settings and limits unreadable: said so on the page's model", async () => {
    const { model } = await readOrg({ settings: { fail: "no access (made-up)" }, limits: { fail: "no access (made-up)" } });
    assert.equal(model.substitute.state, "unknown");
    assert.match(model.substitute.text, /could not read/);
    assert.equal(model.limits.state, "unreadable");
    assert.ok(!model.parts.some((p) => /settings|limits/.test(p.what)), "neither changes a verdict, so neither makes the answer incomplete");
  });

  // ---------- the substitute-address setting ----------

  await test("email check: the substitute setting is on, off, or not shown; the outcome words follow it and never say a flat 'blocked' unless it is off", async () => {
    const unknown = (await readOrg()).model;
    assert.equal(unknown.substitute.state, "unknown");
    assert.match(unknown.substitute.text, /not among the ones Salesforce shows.*checked on API version 68\.0.*Setup > Deliverability/);
    assert.ok(unknown.substitute.text.includes(SUBSTITUTE_LABEL));
    const bad = (m) => m.domains.find((d) => d.domain === "bad.example.org");
    assert.match(bad(unknown).outcome, /blocks it, or sends it from a substitute address if that setting is on/);
    assert.match(bad(unknown).outcome, /550 5\.7\.1 Delivery not authorized, message discarded/);
    const on = (await readOrg({ settings: { enableUseSubstituteEmailAddressForUnverifiedDomains: true } })).model;
    assert.equal(on.substitute.state, "on");
    assert.match(bad(on).outcome, /substitute address instead, if the individual address is verified/);
    assert.ok(!/blocks it, or/.test(bad(on).outcome));
    const off = (await readOrg({ settings: { useSubstituteEmailAddress: false } })).model;
    assert.equal(off.substitute.state, "off");
    assert.match(bad(off).outcome, /^Salesforce blocks it: no email is sent and no error shows on screen\./);
    // other switches are never taken for it
    const other = (await readOrg({ settings: { enableVerifyEmailDomainByDkim: true, enableEmailSenderIdCompliance: true } })).model;
    assert.equal(other.substitute.state, "unknown");
    assert.match(outcomeWords("verified", "on"), /as written/);
    assert.match(outcomeWords("public", "off"), /individual address must still be verified/);
    assert.equal(outcomeWords("unknown", "on"), "We cannot say.");
  });

  await test("email check: the setting is read on the org's newest API version, before any other read", async () => {
    const { log } = await readOrg({}, { org: { versions: ["67.0", "69.0", "68.0"] } });
    assert.equal(log[0].path, "/services/data/", "the version list is the first request");
    const rest = log.slice(1);
    assert.ok(rest.every((c) => c.version === "69.0"), `every read at 69.0: ${[...new Set(rest.map((c) => c.version))]}`);
    const settingsCall = rest.find((c) => /EmailAdministrationSettings/.test(c.q));
    assert.ok(settingsCall && settingsCall.tooling);
  });

  // ---------- limits ----------

  await test("email check: the daily email limits are the three email ones, with what is used", async () => {
    const { model } = await readOrg();
    assert.equal(model.limits.state, "read");
    assert.deepEqual(model.limits.rows.map((r) => r.key), ["SingleEmail", "MassEmail", "DailyWorkflowEmails"]);
    assert.equal(model.limits.rows[0].text, "100 used of 5,000 in the last 24 hours");
    assert.equal(model.limits.rows[2].text, "40 used of 8,040 in the last 24 hours");
    const missing = (await readOrg({ limits: { SingleEmail: { Max: 5, Remaining: 5 } } })).model;
    assert.equal(missing.limits.rows[1].text, "This org did not return it.");
  });

  // ---------- the reader ----------

  await test("email check: the reader only sends GET requests, to data and Tooling queries and the limits list", async () => {
    const { log } = await readOrg();
    assert.ok(log.length > 10);
    assert.ok(log.every((c) => c.method === "GET"));
    for (const c of log) {
      if (c.q) assert.match(c.q, /^SELECT /, c.q);
      else assert.ok(c.path === "/services/data/" || /\/limits\/$/.test(c.path), c.path);
    }
  });

  await test("email check: an alert's own settings are read only for an org-wide sender, one request each", async () => {
    const { log } = await readOrg();
    const metaCalls = log.filter((c) => /FROM WorkflowAlert WHERE Id/.test(c.q));
    assert.deepEqual(metaCalls.map((c) => c.q.match(/'(\w+)'/)[1]).sort(), ["01W000000000001AAA", "01W000000000002AAA"], "the CurrentUser alert needs no request");
    assert.ok(metaCalls.every((c) => c.tooling));
  });

  await test("email check: only active flows are read, each version once, and the flow contents are not kept", async () => {
    const seen = [];
    const { log, facts } = await readOrg({}, { org: { onFlowRead: (id) => seen.push(id) } });
    assert.equal(new Set(seen).size, seen.length);
    assert.deepEqual([...seen].sort(), [V(1), V(2), V(3), V(4)]);
    assert.ok(!JSON.stringify(facts).includes("actionCalls"), "the facts hold only the email steps");
    assert.ok(log.filter((c) => /FROM Flow WHERE/.test(c.q)).every((c) => c.tooling));
  });

  await test("email check: users are counted by domain, guest and system users are left out, and a wrong column name is dropped and asked again", async () => {
    assert.deepEqual(NON_PERSON_TYPES.sort(), ["AutomatedProcess", "CloudIntegrationUser", "Guest", "SignupRequest"]);
    const { facts } = await readOrg({ users: [...orgRows().users, { Email: null, UserType: "Standard" }, { Email: "bad address", UserType: "Standard" }] });
    assert.equal(facts.users.total, 9);
    assert.equal(facts.users.skipped, 2);
    assert.equal(facts.users.noAddress, 2);
    assert.equal(facts.users.counted, 5);
    assert.deepEqual(facts.users.domains, { "ok.example.com": 3, "bad.example.org": 2 });
    assert.equal(facts.users.addresses.length, 5);
    // a key column the org does not have
    let first = true;
    const keyQueries = [];
    const o = fakeOrg({});
    const orig = o.api.fetch;
    o.api.fetch = async (url, opts) => {
      const q = new URL(url).searchParams.get("q") || "";
      if (/FROM EmailDomainKey/.test(q)) keyQueries.push(q);
      if (/FROM EmailDomainKey/.test(q) && /PlatformType/.test(q) && first) {
        first = false;
        return { ok: false, status: 400, text: async () => JSON.stringify([{ message: "No such column 'PlatformType' on entity 'EmailDomainKey'", errorCode: "INVALID_FIELD" }]) };
      }
      return orig(url, opts);
    };
    const f = await readEmailFacts(o.api, { now: NOW });
    assert.equal(f.keys.state, "read");
    assert.equal(f.keys.rows.length, 1);
    assert.equal(keyQueries.length, 2);
    assert.ok(keyQueries[0].includes("PlatformType") && !keyQueries[1].includes("PlatformType") && keyQueries[1].includes("DomainMatchPattern"));
  });

  await test("email check: sender records are looked up only when a flow step names one, and give the address", async () => {
    const meta = flowMeta([act("sendEmailMessage", [P("senderId", S("35a000000000001AAA"))])]);
    const withRec = await readOrg({
      flows: [orgRows().flows[0]], flowMeta: { [V(1)]: meta },
      keys: [{ Id: "09P000000000009AAA", Domain: "news.example.net", DomainMatch: "DomainOnly", DomainMatchPattern: "news.example.net", IsActive: false, Status: "Inactive" }],
      senderRecords: [{ Id: "35a000000000001AAA", Username: "info", EmailDomainKeyId: "09P000000000009AAA" }, { Id: "35a000000000002AAA", Username: "other", EmailDomainKeyId: "09P000000000009AAA" }],
      alerts: [], owas: [], users: [],
    });
    assert.ok(withRec.log.some((c) => /FROM SenderEmailAddress/.test(c.q)));
    assert.deepEqual(withRec.facts.senderRecords.rows.map((r) => r.id), ["35a000000000001AAA"], "only the one a flow names");
    const d = withRec.model.domains.find((x) => x.domain === "news.example.net");
    assert.deepEqual(d.addresses, ["info@news.example.net"]);
    assert.equal(d.mark, "notverified", "the key of that sender record is not active");
    assert.match(d.notes.join(" "), /exists but is not working/);
    const none = await readOrg();
    assert.ok(!none.log.some((c) => /FROM SenderEmailAddress/.test(c.q)));
    // a record that cannot be looked up is "unclear", never an address or fine
    const lost = await readOrg({ flows: [orgRows().flows[0]], flowMeta: { [V(1)]: meta }, senderRecords: FAIL, alerts: [], owas: [], users: [] });
    assert.equal(lost.facts.senderRecords.state, "unreadable");
    assert.match(lost.model.runtimeFlows[0].steps[0].why, /could not be looked up/);
  });

  await test("email check: a lost session stops the whole read; any other failure only makes its own part unreadable", async () => {
    const o = fakeOrg();
    const orig = o.api.fetch;
    o.api.fetch = async (url, opts) => (/FROM OrgWideEmailAddress/.test(new URL(url).searchParams.get("q") || "")
      ? { ok: false, status: 401, text: async () => JSON.stringify([{ message: "Session expired or invalid", errorCode: "INVALID_SESSION_ID" }]) }
      : orig(url, opts));
    await assert.rejects(() => readEmailFacts(o.api, { now: NOW }), (e) => e.status === 401);
  });

  await test("email check: Stop leaves what was not read as 'not looked into', says the answer is not complete, and is never an all-clear", async () => {
    let stop = false;
    const { model, facts } = await readOrg({}, { org: { onFlowRead: () => { stop = true; } }, read: { shouldStop: () => stop } });
    assert.equal(facts.stopped, true);
    assert.equal(model.stopped, true);
    assert.equal(model.incomplete, true);
    assert.ok(model.unreadFlows.some((u) => u.stopped && /pressed Stop/.test(u.plain)));
    assert.match(model.lines.join(" "), /you pressed Stop/);
    assert.notEqual(model.headline.tone, "ok");
    assert.match(csvName(model, new Date(2026, 11, 11)), /-not-complete\.csv$/);
    assert.ok(csvRows(model).some((r) => r[0] === "Could not be read" && /stopped/.test(r[4])));
    assert.match(copyText(model), /stopped before it finished/);
  });

  // ---------- the order, the filter and the look-up box ----------

  await test("email check: domains are worst first, and the Needs attention filter keeps everything that is not verified or exempt", () => {
    const m = analyze(demoFacts());
    const ranks = m.domains.map((d) => d.rank);
    assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b));
    assert.ok(m.domains.slice(0, m.counts.notverifiedUsed).every((d) => d.mark === "notverified" && d.used > 0));
    const attention = filterDomains(m, { show: "attention" });
    assert.ok(attention.length > 0 && attention.length < m.domains.length);
    assert.ok(attention.every((d) => d.mark !== "verified" && d.mark !== "public" || d.unverifiedOwas.length || d.missingOwas.length));
    assert.ok(m.domains.filter((d) => d.mark === "notverified" || d.mark === "unknown").every((d) => attention.includes(d)), "nothing unverified is hidden");
    assert.equal(filterDomains(m, { show: "all" }).length, m.domains.length);
    assert.deepEqual(filterDomains(m, { show: "all", search: "WELCOME" }).map((d) => d.domain), ["example-unverified.org"], "search finds a flow name");
    assert.deepEqual(filterDomains(m, { show: "all", search: "unverified_alert" }).map((d) => d.domain), ["example-unverified.org"], "and an alert name");
    assert.deepEqual(filterDomains(m, { show: "all", search: "help@example-unverified" }).map((d) => d.domain), ["example-unverified.org"], "and an address");
    assert.equal(filterDomains(m, { show: "all", search: "no such thing" }).length, 0);
  });

  await test("email check: the look-up box answers for an address, a domain, an org-wide address, a public provider and a bad entry", () => {
    const m = analyze(demoFacts());
    let r = lookup("help@example-unverified.org", m);
    assert.equal(r.ok, true);
    assert.equal(r.mark, "notverified");
    assert.match(r.lines.join(" "), /org-wide address, and Salesforce shows it as verified/);
    assert.match(r.lines.join(" "), /Send welcome email/);
    assert.match(r.lines.join(" "), /Account\.Unverified_Alert/);
    assert.match(r.outcome, /substitute address if that setting is on/);
    assert.match(r.lines.join(" "), /individual address must be verified in every case/);
    r = lookup("  NoReply@Example-Verified.com ", m);
    assert.equal(r.mark, "verified");
    r = lookup("info@example-inactive.net", m);
    assert.match(r.lines.join(" "), /NOT verified/, "an unverified org-wide address is said so");
    assert.match(r.todo.join(" "), /activate it/);
    assert.equal(lookup("someone@gmail.com", m).mark, "public");
    assert.equal(lookup("someone@yahoo.com", m).mark, "notverified");
    r = lookup("example-wide.com", m);
    assert.equal(r.mark, "verified", "a domain on its own");
    assert.equal(r.address, "");
    assert.equal(lookup("@example-auth.com", m).mark, "verified");
    r = lookup("who@never-seen.example.net", m);
    assert.match(r.lines.join(" "), /None of the flows, email alerts, org-wide addresses and active users we could read uses never-seen\.example\.net/);
    assert.match(r.lines.join(" "), /Not checked: .*could not be looked into/, "the demo has unread flows, so the look-up names them");
    assert.ok(!/No flow, email alert, org-wide address or active user/.test(r.lines.join(" ")), "never says nothing uses it while something was not read");
    r = lookup("avery.singh@example-verified.com", m);
    assert.match(r.lines.join(" "), /An active user has this address/);
    for (const bad of ["", "   ", "not an address", "a@b", "http://example.com/x"]) assert.equal(lookup(bad, m).ok, false, String(bad));
    assert.match(lookup("not an address", m).message, /does not look like an email address/);
    // with the lists unreadable the answer is "could not tell", never "not verified"
    const blind = analyze(demoFacts({ variant: "unreadable" }));
    assert.equal(lookup("x@example-unverified.org", blind).mark, "unknown");
    assert.equal(lookup("x@gmail.com", blind).mark, "public");
  });

  // ---------- the demo ----------

  await test("email check: the demo covers every mark and every case the page has to show, with only made-up names", () => {
    const m = analyze(demoFacts({ now: NOW }));
    const bd = (d) => m.domains.find((x) => x.domain === d);
    assert.equal(bd("example-verified.com").mark, "verified");
    assert.equal(bd("example-auth.com").mark, "verified");
    assert.equal(bd("sub.example-wide.com").mark, "unknown", "under a wildcard key only: Salesforce does not say");
    assert.equal(bd("example-wide.com").mark, "verified", "the key also names the bare domain");
    assert.equal(bd("example-unified.com").mark, "unknown", "only a Unified Messaging key");
    assert.equal(bd("example-unverified.org").mark, "notverified");
    assert.ok(bd("example-unverified.org").flows.length >= 1 && bd("example-unverified.org").alerts.length >= 1, "an unverified domain used by a flow and an alert");
    assert.deepEqual([bd("mail.example-verified.com").mark, bd("mail.example-verified.com").parent], ["notverified", "example-verified.com"], "a subdomain of a verified domain");
    assert.equal(bd("gmail.com").mark, "public");
    assert.match(bd("example-inactive.net").notes.join(" "), /not working/, "an inactive DKIM key");
    assert.equal(bd("example-pending.org").mark, "notverified");
    assert.match(bd("example-pending.org").notes.join(" "), /ownership is not verified/);
    assert.ok(m.runtimeFlows.length >= 2, "flows decided when they run");
    assert.ok(m.runtimeFlows.some((r) => r.steps.some((s) => /varFromAddress/.test(s.why))));
    assert.ok(m.runtimeFlows.some((r) => r.steps.some((s) => /Automated Process/.test(s.why))));
    assert.ok(m.runtimeAlerts.length >= 1);
    assert.ok(m.unreadFlows.length >= 1 && m.unreadAlerts.length >= 1);
    assert.equal(bd("example-inactive.net").unverifiedOwas.length, 1);
    assert.ok(bd("mail.example-verified.com").missingOwas.length === 1);
    assert.deepEqual([...new Set(m.domains.map((d) => d.mark))].sort(), [...MARKS].sort(), "every mark");
    // the other demo has every mark but "verified"
    const u = analyze(demoFacts({ variant: "unreadable", now: NOW }));
    assert.ok(u.domains.some((d) => d.mark === "unknown"));
    assert.ok(u.domains.every((d) => d.mark !== "notverified" && d.mark !== "verified"));
    assert.deepEqual(DEMO_VARIANTS.map((v) => v.id), ["all", "unreadable", "nostatus"]);
    // synthetic: every domain or address in the demo is example-style
    const raw = JSON.stringify(demoFacts());
    for (const d of raw.match(/[a-z0-9.-]+\.(?:com|org|net)\b/gi) || []) assert.ok(/example|^gmail\.com$/.test(d), `a real-looking domain in the demo: ${d}`);
  });

  // ---------- the file and the copy ----------

  await test("email check: the file and the page agree: one row per sending domain with the same mark, then the lists that were not counted as fine", () => {
    const m = analyze(demoFacts());
    const rows = csvRows(m);
    assert.deepEqual(rows[0], CSV_HEADER);
    const domainRows = rows.filter((r) => r[0] === "Sending domain");
    assert.deepEqual(domainRows.map((r) => r[1]), filterDomains(m, { show: "all" }).map((d) => d.domain), "same domains, same order as the page's All view");
    for (const [i, d] of m.domains.entries()) {
      assert.equal(domainRows[i][3], d.chip.text);
      assert.equal(domainRows[i][7], d.users);
      assert.equal(domainRows[i][8], d.flows.map((x) => (x.flow.label !== x.flow.apiName ? `${x.flow.label} (${x.flow.apiName})` : x.flow.label)).join("; "));
      assert.equal(domainRows[i][9], d.alerts.map((x) => x.name).join("; "));
    }
    assert.equal(rows.filter((r) => r[0] === "Sender decided when it runs").length, m.runtimeFlows.length + m.runtimeAlerts.length);
    assert.equal(rows.filter((r) => r[0] === "Could not be looked into").length, m.unreadFlows.length + m.unreadAlerts.length);
    assert.ok(rows.every((r) => r.length === CSV_HEADER.length));
    const csv = csvText(m);
    assert.ok(csv.startsWith("﻿"));
    assert.equal(csv, toCsv(rows), "through shared/csv.js");
    assert.match(csvName(m, new Date(2026, 11, 11)), /^email-senders-2026-12-11-not-complete\.csv$/, "demo has unread parts");
    assert.ok(!/example-unverified/.test(csvName(m)), "no org data in the file name");
  });

  await test("email check: the file guards cells that Excel would run as a formula", () => {
    const m = analyze(demoFacts());
    m.domains[0].flows[0].flow.label = "=HYPERLINK(\"http://x\")";
    m.domains[0].flows[0].flow.apiName = "Evil_Flow";
    m.runtimeFlows[0].flow.label = "+cmd";
    const csv = csvText(m);
    assert.ok(csv.includes("'=HYPERLINK"), "a flow name starting with = is guarded");
    assert.ok(csv.includes("'+cmd"));
    assert.ok(!/(^|,|\r\n)=HYPERLINK/.test(csv));
  });

  await test("email check: the copy for a ticket names the problem flows and alerts, says it checks setup only, and what was not checked", () => {
    const m = analyze(demoFacts({ now: NOW }));
    const t = copyText(m, { orgName: "Made-up org" });
    assert.match(t, /^Will this email be delivered\? \(Made-up org\)/);
    assert.ok(t.includes(CHECKS_SETUP_SENTENCE));
    assert.match(t, /example-unverified\.org: Not verified/);
    assert.match(t, /Flows: Send welcome email \(Send_Welcome_Email\)/);
    assert.match(t, /Email alerts: Account\.Unverified_Alert/);
    assert.match(t, /mail\.example-verified\.com: Not verified/);
    assert.ok(!/less certain/.test(t));
    assert.match(t, /Decided when it runs \(not counted as fine\)/);
    assert.match(t, /Not checked:/);
    assert.match(t, /Flow Packaged flow \(Packaged_Flow\)/);
    for (const n of NOT_COVERED) assert.ok(t.includes(n));
    assert.match(t, /Emails sent by Apex code are not covered/);
    assert.ok(!/example-verified\.com: Verified/.test(t), "verified domains are not in the problem list");
  });

  // ---------- what the page says ----------

  await test("email check: the page says plainly that it checks the setup and not delivery, and that Apex is not covered", () => {
    assert.match(CHECKS_SETUP_SENTENCE, /checks the setup.*does not know whether an email was delivered.*Setup > Email Logs/);
    const html = text("tools/email-check/email-check.html");
    assert.match(html, /<title>Will this email be delivered\?<\/title>/);
    assert.ok(html.includes('id="checksSetup"'));
    assert.match(html, /What this page cannot tell you/);
    const js = text("tools/email-check/email-check.js");
    assert.ok(js.includes("CHECKS_SETUP_SENTENCE"));
    assert.ok(NOT_COVERED.some((n) => /Apex code are not covered/.test(n)));
    assert.ok(NOT_COVERED.some((n) => /Gmail or Outlook integration, Einstein Activity Capture or Marketing Cloud/.test(n)));
    assert.ok(NOT_COVERED.some((n) => /deliverability access level/i.test(n)));
    assert.ok(!/countdown|deadline|\bwill start\b|by (January|February|March|April|May|June|July) /i.test(html + js + text("tools/email-check/email-check-logic.js")), "enforcement is on: no countdown or deadline");
  });

  await test("email check: the page's wording is plain: marks in words, raw errors only under Technical details", () => {
    assert.deepEqual(Object.values(MARK_LABEL), ["Verified", "Not verified", "Does not need it (public provider)", "Could not tell"]);
    const js = text("tools/email-check/email-check.js");
    assert.match(js, /Technical details/);
    const html = text("tools/email-check/email-check.html");
    assert.match(html, /id="notesPanel"/);
    // raw text of a failed part is not in the answer lines
    const m = analyze(readyFailed());
    assert.ok(!m.lines.join(" ").includes("INSUFFICIENT_ACCESS"));
    assert.ok(m.parts.some((p) => p.raw.includes("INSUFFICIENT_ACCESS")), "kept for the folded technical details");
  });

  function readyFailed() { return demoFacts({ variant: "unreadable" }); }

  // ---------- the headline never reads as an all-clear while something was not checked (fix round for issue 125) ----------

  const CLEAN = {
    flows: [], flowMeta: {}, alerts: [{ Id: "01W000000000002AAA", DeveloperName: "Good_Alert", EntityDefinitionId: "Account", EntityDefinition: { QualifiedApiName: "Account" }, SenderType: "OrgWideEmailAddress" }],
    owas: [{ Id: "0D2000000000001AAA", Address: "noreply@ok.example.com", IsVerified: true }],
    users: [{ Email: "a@ok.example.com", UserType: "Standard" }],
  };
  const ALLCLEAR = /^(Every sending domain we found is verified or does not need it|We found no sending domain to check)\.$/;
  const flow1 = () => orgRows().flows[0];
  const sendsFrom = (addr) => flowMeta([act("emailSimple", [P("senderType", S("OrgWideEmailAddress")), P("senderAddress", S(addr))])]);

  await test("email check: the clean org's headline is a plain all-clear, and only then", async () => {
    const r = await readOrg(CLEAN);
    assert.match(r.model.headline.text, ALLCLEAR);
    assert.equal(r.model.headline.tone, "ok");
    assert.equal(r.model.incomplete, false);
    assert.equal(csvRows(r.model)[1][0], "Summary");
    assert.equal(csvRows(r.model)[1][3], "Complete");
  });

  // The bold sentence: short, never an all-clear while anything is unchecked, stopped or decided at run time.
  const WORDS = (t) => t.split(/\s+/).length;
  const noStatusKeys = (over = {}) => ({ keys: [{ Id: "09P000000000001AAA", Domain: "ok.example.com", DomainMatch: "DomainOnly", DomainMatchPattern: "ok.example.com", IsActive: true, Status: "Active", PlatformType: "Salesforce Messaging", ...over }] });
  /** An org whose DKIM keys lack the named optional columns (the org answers INVALID_FIELD when asked for them). */
  async function readWithout(cols, over = {}) {
    const o = fakeOrg(over);
    const orig = o.api.fetch;
    o.api.fetch = async (url, opts) => {
      const q = new URL(url).searchParams.get("q") || "";
      if (/FROM EmailDomainKey/.test(q)) {
        const hit = cols.find((c) => new RegExp(`\\b${c}\\b`).test(q));
        if (hit) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: `No such column '${hit}' on entity 'EmailDomainKey'`, errorCode: "INVALID_FIELD" }]) };
      }
      return orig(url, opts);
    };
    const facts = await readEmailFacts(o.api, { now: NOW });
    return { facts, model: analyze(facts, { now: NOW }) };
  }

  await test("email check: the DKIM key Status column missing is a named gap, and a key is never trusted on IsActive alone (hard criterion)", async () => {
    const { facts, model } = await readWithout(["Status"], CLEAN);
    assert.deepEqual(facts.keys.missingColumns, ["Status"]);
    assert.equal(model.domains.find((d) => d.domain === "ok.example.com").mark, "unknown", "an active-looking key is not enough: Could not tell");
    assert.match(model.domains.find((d) => d.domain === "ok.example.com").reason, /does not show the Status of its DKIM keys/);
    assert.match(model.domains.find((d) => d.domain === "ok.example.com").todo.join(" "), /Status Active/);
    assert.ok(model.parts.some((p) => /Status/.test(p.what)));
    assert.equal(model.incomplete, true);
    assert.equal(model.notFull, true);
    const t = model.headline.text;
    assert.ok(!ALLCLEAR.test(t));
    assert.match(t, /^Could not tell for 1 domain \(in use\)\. Not a full answer: DKIM key Status column unread\.$/);
    assert.equal(model.headline.tone, "unsure");
    assert.match(model.lines.join(" "), /Not checked: the DKIM key column that says whether each key is working \(Status\) could not be read/);
    assert.match(copyText(model), /- the DKIM key column that says whether each key is working \(Status\) could not be read\./);
    assert.ok(csvRows(model).some((r) => r[0] === "Could not be read" && /\(Status\)/.test(r[1])));
    assert.equal(csvRows(model)[1][3], "Not a full answer");
    assert.match(csvName(model, new Date(2026, 11, 11)), /-not-complete\.csv$/);
    assert.match(model.parts.find((p) => /Status/.test(p.what)).raw, /did not have the column Status/, "also under Technical details (the page prints raw)");
    // a domain also verified by an Authorized Email Domain stays verified: that does not depend on the Status
    const both = await readWithout(["Status"], { ...CLEAN, authorized: [{ DomainName: "ok.example.com", IsDomainOwnershipVerified: true }] });
    assert.equal(both.model.domains.find((d) => d.domain === "ok.example.com").mark, "verified");
    assert.match(both.model.headline.text, /^No problem found so far\. Not a full answer: DKIM key Status column unread\.$/);
    // a key that is not even marked active is not called verified either, and an unrelated domain stays Not verified
    const inactive = await readWithout(["Status"], { ...CLEAN, keys: noStatusKeys({ IsActive: false }).keys });
    assert.equal(inactive.model.domains.find((d) => d.domain === "ok.example.com").mark, "notverified");
    // the look-up says the same
    assert.equal(lookup("x@ok.example.com", model).mark, "unknown");
    // verifyDomain directly
    const ctx = { keys: { state: "read", missingColumns: ["Status"], rows: [{ id: "k", domain: "d.example.com", match: "DomainOnly", pattern: "d.example.com", isActive: true, status: "", platform: "Salesforce Messaging" }] }, authorized: { state: "read", rows: [] } };
    assert.equal(verifyDomain("d.example.com", ctx).mark, "unknown");
    ctx.keys.missingColumns = [];
    assert.equal(verifyDomain("d.example.com", ctx).mark, "verified", "with the column read, the same row verifies");
    // the demo variant shows it
    const demo = analyze(demoFacts({ variant: "nostatus", now: NOW }));
    assert.ok(demo.domains.every((d) => d.mark !== "verified" || d.how.every((h) => /Authorized/.test(h))), "no domain verified by a key alone");
    assert.match(demo.headline.text, /DKIM key Status column unread/);
  });

  await test("email check: headline over the whole failure matrix: each list failing alone, Stop, run-time senders, unread flows and alerts, each optional DKIM column missing alone and together", async () => {
    const cases = [
      ["DKIM keys unreadable", { keys: FAIL }, /DKIM keys unread/],
      ["authorized domains unreadable", { authorized: FAIL }, /Authorized Email Domains unread/],
      ["org-wide addresses unreadable", { owas: FAIL }, /org-wide addresses unread/],
      ["users unreadable", { users: FAIL }, /users' addresses unread/],
      ["flow list unreadable", { flows: FAIL }, /flows unread/],
      ["alert list unreadable", { alerts: FAIL }, /email alerts unread/],
      ["one flow unread", { flows: [flow1()], flowMeta: { [V(1)]: "fail" } }, /1 flow not looked into/],
      ["one alert unread", { alertMeta: { "01W000000000002AAA": "fail" } }, /1 email alert not looked into/],
      ["a flow that decides at run time", { flows: [orgRows().flows[2]], flowMeta: { [V(3)]: orgRows().flowMeta[V(3)] } }, /1 flow decides the sender at run time/],
      ["an alert that decides at run time", { alerts: [{ Id: "01W000000000003AAA", DeveloperName: "Runner_Alert", EntityDefinitionId: "Case", EntityDefinition: { QualifiedApiName: "Case" }, SenderType: "CurrentUser" }] }, /1 email alert decides the sender at run time/],
    ];
    const check = (name, model, re) => {
      const t = model.headline.text;
      assert.ok(!ALLCLEAR.test(t), `${name}: the headline is an all-clear: ${t}`);
      assert.match(t, re, name);
      assert.match(t, /Not a full answer: /, `${name}: says it is not a full answer, in the bold text`);
      assert.ok(WORDS(t) <= 45, `${name}: short (${WORDS(t)} words): ${t}`);
      assert.notEqual(model.headline.tone, "ok", name);
      assert.equal(model.lines[0], t);
      assert.equal(model.notFull, true, name);
      assert.ok(copyText(model).includes(t), `${name}: the copy for a ticket carries the same headline`);
      const sum = csvRows(model)[1];
      assert.deepEqual([sum[0], sum[3], sum[4]], ["Summary", "Not a full answer", t], `${name}: the file carries it too`);
      assert.match(csvName(model, new Date(2026, 11, 11)), /-not-complete\.csv$/, `${name}: the file name says so`);
      // the same gap is never said twice in the bold text
      assert.equal(t.split("Not a full answer").length, 2, name);
    };
    for (const [name, over, re] of cases) check(name, (await readOrg({ ...CLEAN, ...over })).model, re);
    // each optional DKIM column missing alone, and together
    const colCases = [
      [["DomainMatch"], /^Not a full answer|DKIM key coverage columns unread/],
    ];
    const subsets = [["DomainMatch"], ["DomainMatchPattern"], ["PlatformType"], ["Status"], ["DomainMatch", "DomainMatchPattern"], ["PlatformType", "Status"], ["DomainMatch", "PlatformType"], ["DomainMatchPattern", "Status"], ["DomainMatch", "DomainMatchPattern", "PlatformType", "Status"]];
    void colCases;
    for (const cols of subsets) {
      const r = await readWithout(cols, CLEAN);
      assert.deepEqual([...r.facts.keys.missingColumns].sort(), [...cols].sort(), cols.join("+"));
      const gaps = r.model.parts.length;
      const expectGaps = (cols.includes("DomainMatch") && cols.includes("DomainMatchPattern") ? 1 : 0) + (cols.includes("PlatformType") ? 1 : 0) + (cols.includes("Status") ? 1 : 0);
      assert.equal(gaps, expectGaps, `${cols.join("+")}: parts`);
      if (!expectGaps) {
        // one match column alone is covered by the other: no gap, and the plain answer stands
        assert.match(r.model.headline.text, ALLCLEAR, cols.join("+"));
        assert.equal(r.model.notFull, false);
        continue;
      }
      check(cols.join("+"), r.model, expectGaps === 1 ? /(coverage columns|platform column|Status column) unread/ : /^.*2 lists or columns unread|3 lists or columns unread/);
      assert.equal(r.model.domains.find((d) => d.domain === "ok.example.com").mark, "unknown", `${cols.join("+")}: a key is not trusted when a column it depends on is missing`);
      assert.match(r.model.headline.text, /^Could not tell for 1 domain \(in use\)\./, `${cols.join("+")}: the domain in use is named first`);
    }
    // Stop pressed
    let stop = false;
    const stopped = await readOrg({ ...CLEAN, flows: [flow1()], flowMeta: { [V(1)]: sendsFrom("noreply@ok.example.com") } }, { org: { onFlowRead: () => { stop = true; } }, read: { shouldStop: () => stop } });
    check("stop", stopped.model, /you pressed Stop/);
    assert.match(csvRows(stopped.model)[1][4], /you pressed Stop/);
    // 159 flows could not be looked into: the exact short sentence
    const f = (await readOrg(CLEAN)).facts;
    f.flows = { state: "read", total: 159, activeCount: 159, readCount: 0, steps: [], alertCalls: [], stopped: false, unread: Array.from({ length: 159 }, (_, i) => ({ flow: { key: `|F${i}`, label: `Flow ${i}`, apiName: `F${i}`, namespace: "" }, plain: "Salesforce would not let us read this flow.", raw: "", stopped: false })) };
    const m = analyze(f, { now: NOW });
    assert.equal(m.headline.text, "No problem found so far. Not a full answer: 159 flows not looked into.");
    assert.equal(m.headline.tone, "unsure");
    // several at once
    f.stopped = true;
    f.keys = { state: "unreadable", raw: "x" };
    const many = analyze(f, { now: NOW });
    assert.match(many.headline.text, /Not a full answer: you pressed Stop, DKIM keys unread and 159 flows not looked into\.$/);
    assert.match(many.lines.join("\n"), /Not checked: you pressed Stop, the list of DKIM keys could not be read and 159 flows could not be looked into\./, "the detail is in the line below");
  });

  await test("email check: the headline leads with the most serious finding, names the 'could not tell' domains in use, and never opens with a reassuring clause", async () => {
    // an unverified domain in use leads
    const { model } = await readOrg({ flowMeta: { ...orgRows().flowMeta, [V(2)]: "fail" } });
    assert.equal(model.headline.tone, "bad");
    assert.match(model.headline.text, /^1 domain is not verified \(in use\)\. Not a full answer: /);
    assert.ok(WORDS(model.headline.text) <= 40, model.headline.text);
    // could not tell + something uses it: named in the bold text, and no clause that sounds like an all-clear comes first
    const noAuth = { keys: [{ Id: "09P000000000001AAA", Domain: "w.example.com", DomainMatch: "SubdomainsOnly", DomainMatchPattern: "*.w.example.com", IsActive: true, Status: "Active", PlatformType: "Salesforce Messaging" }] };
    const flowFrom = (addr) => ({ flows: [flow1()], flowMeta: { [V(1)]: sendsFrom(addr) } });
    const unk = (await readOrg({ ...CLEAN, ...noAuth, ...flowFrom("a@x.w.example.com"), owas: [], users: [], alerts: [] })).model;
    assert.equal(unk.domains[0].mark, "unknown");
    assert.equal(unk.counts.unknownUsed, 1);
    assert.equal(unk.headline.text, "1 sender address has no org-wide address; could not tell for 1 domain (in use).");
    assert.equal(unk.headline.tone, "warn");
    assert.ok(!/^No flow|^Every|^No problem/.test(unk.headline.text));
    // used and unused ones: the counts say how many are in use
    const mixed = (await readOrg({ ...CLEAN, ...noAuth, ...flowFrom("a@x.w.example.com"), owas: [], users: [{ Email: "a@y.w.example.com", UserType: "Standard" }], alerts: [] })).model;
    assert.equal(mixed.headline.text, "1 sender address has no org-wide address; could not tell for 2 domains (1 in use).");
    // an unverified domain used only by people, while others could not be told: the one something uses comes first
    const both = (await readOrg({ ...CLEAN, ...noAuth, ...flowFrom("a@x.w.example.com"), owas: [], users: [{ Email: "b@nope.example.net", UserType: "Standard" }], alerts: [] })).model;
    assert.equal(both.headline.text, "1 sender address has no org-wide address; could not tell for 1 domain (in use); 1 domain is not verified (users' addresses only).");
    assert.equal(both.headline.tone, "warn");
    // only people use the unverified domain: warn tone, nothing in use
    const warn = await readOrg({ ...CLEAN, users: [{ Email: "a@ok.example.com", UserType: "Standard" }, { Email: "b@nope.example.net", UserType: "Standard" }], flows: [flow1()], flowMeta: { [V(1)]: "fail" } });
    assert.equal(warn.model.headline.tone, "warn");
    assert.equal(warn.model.headline.text, "1 domain is not verified (users' addresses only). Not a full answer: 1 flow not looked into.");
    assert.match(warn.model.lines.join(" "), /used only by active users' addresses matters when those people send email as themselves/);
    // unverified org-wide address
    const owa = (await readOrg({ ...CLEAN, owas: [{ Id: "0D2000000000001AAA", Address: "noreply@ok.example.com", IsVerified: false }] })).model;
    assert.equal(owa.headline.text, "1 org-wide address is not verified.");
    // the wording for every combination reads as a sentence: no "but", no "so", no repeated gaps
    const combos = [
      await readOrg({ ...CLEAN, ...noAuth, ...flowFrom("a@x.w.example.com") }),
      await readWithout(["Status"], { ...CLEAN, ...flowFrom("a@x.w.example.com") }),
      await readWithout(["PlatformType", "Status"], { ...CLEAN, keys: FAIL }),
      await readOrg({ keys: FAIL, authorized: FAIL }),
    ];
    for (const c of combos) {
      assert.ok(!/ but |, so /.test(c.model.headline.text), c.model.headline.text);
      assert.ok(WORDS(c.model.headline.text) <= 55, c.model.headline.text);
    }
  });

  await test("email check: the headline counts the not verified domains the way the list does, and says how many something uses", async () => {
    const users = [...orgRows().users, { Email: "a@n1.example.net", UserType: "Standard" }, { Email: "a@n2.example.net", UserType: "Standard" }, { Email: "a@n3.example.net", UserType: "Standard" }];
    const { model } = await readOrg({ users, flowMeta: { ...orgRows().flowMeta }, flows: orgRows().flows.slice(0, 4), alerts: orgRows().alerts.slice(0, 2) });
    const listed = model.domains.filter((d) => d.mark === "notverified").length;
    assert.equal(listed, 4);
    assert.equal(model.counts.notverified, listed, "the same number as the list");
    assert.match(model.headline.text, /^4 domains are not verified \(1 in use\)/);
    assert.match(model.lines[1], /^1 flow and 1 email alert send from the domain that is not verified and in use\.$/);
    // when every one of them is used, the plain wording stays
    const same = await readOrg({ users: orgRows().users });
    assert.match(same.model.headline.text, /^1 domain is not verified \(in use\)/);
    // the demo: a few of them used
    const two = analyze(demoFacts({ now: NOW }));
    assert.match(two.headline.text, new RegExp(`^${two.counts.notverified} domains are not verified \\(${two.counts.notverifiedUsed} in use\\)`));
    assert.equal(two.counts.notverified, two.domains.filter((d) => d.mark === "notverified").length);
    assert.equal(two.counts.unknownUsed, two.domains.filter((d) => d.mark === "unknown" && d.used > 0).length);
  });

  await test("email check: the ticket copy names every domain the headline counts, including a not verified domain only active users use", async () => {
    const r = await readOrg({ ...CLEAN, users: [{ Email: "a@ok.example.com", UserType: "Standard" }, { Email: "b@yahoo.com", UserType: "Standard" }, { Email: "c@nope.example.net", UserType: "Standard" }] });
    const counted = r.model.domains.filter((d) => d.mark === "notverified" || d.mark === "unknown").map((d) => d.domain).sort();
    assert.deepEqual(counted, ["nope.example.net", "yahoo.com"]);
    const copy = copyText(r.model);
    const attention = copy.slice(copy.indexOf("Domains that need attention:"));
    for (const d of counted) assert.match(attention, new RegExp(`- ${d.replace(/\./g, "\\.")}:`), `${d} is in the copy`);
    // and for the demo: every not verified or could-not-tell domain
    const m = analyze(demoFacts({ now: NOW }));
    const c2 = copyText(m);
    for (const d of m.domains.filter((x) => x.mark === "notverified" || x.mark === "unknown")) assert.ok(c2.includes(`- ${d.domain}: `), `${d.domain} is in the copy`);
  });

  await test("email check: the file name and the Summary row use the headline's 'not a full answer' rule: also for run-time senders and a stopped check", async () => {
    const rt = await readOrg({ ...CLEAN, flows: [orgRows().flows[2]], flowMeta: { [V(3)]: orgRows().flowMeta[V(3)] } });
    assert.equal(rt.model.incomplete, false, "nothing was unread");
    assert.equal(rt.model.notFull, true, "but a flow decides at run time");
    assert.match(csvName(rt.model, new Date(2026, 11, 11)), /^email-senders-2026-12-11-not-complete\.csv$/);
    assert.equal(csvRows(rt.model)[1][3], "Not a full answer");
    const clean = await readOrg(CLEAN);
    assert.equal(clean.model.notFull, false);
    assert.equal(csvName(clean.model, new Date(2026, 11, 11)), "email-senders-2026-12-11.csv");
    let stop = false;
    const st = await readOrg({ ...CLEAN, flows: [flow1()], flowMeta: { [V(1)]: sendsFrom("noreply@ok.example.com") } }, { org: { onFlowRead: () => { stop = true; } }, read: { shouldStop: () => stop } });
    assert.match(csvName(st.model, new Date(2026, 11, 11)), /-not-complete\.csv$/);
  });

  await test("email check: what happens to the email is said once near the top; each card has the short form", async () => {
    const m = analyze(demoFacts({ now: NOW }));
    const top = m.lines.join("\n");
    assert.equal(top.split("shows no error on screen").length, 2, "the long sentence appears once in the lines");
    for (const d of m.domains) {
      assert.ok(d.outcomeShort.length <= 60, d.outcomeShort);
      assert.ok(!/550|no error on screen|individual address/.test(d.outcomeShort), d.outcomeShort);
    }
    assert.equal(m.domains.filter((d) => d.mark === "notverified").every((d) => d.outcomeShort === "Blocked, or sent from a substitute address."), true);
    assert.equal(outcomeShort("notverified", "off"), "Blocked.");
    assert.equal(outcomeShort("notverified", "on"), "Sent from a substitute address, or blocked.");
    assert.equal(outcomeShort("verified", "on"), "Can send as written.");
    assert.equal(outcomeShort("unknown", "on"), "We cannot say.");
    // the page uses the short form on a card; the look-up keeps the full sentence
    assert.match(text("tools/email-check/email-check.js"), /text: d\.outcomeShort/);
    assert.match(lookup("x@example-unverified.org", m).outcome, /550 5\.7\.1/);
    // 40 domains: the long sentence is not repeated 40 times in what the page shows on cards
    const facts = demoFacts({ now: NOW });
    facts.users.domains = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`bulk${i}.example.net`, 1]));
    const big = analyze(facts, { now: NOW });
    assert.ok(big.domains.length >= 40);
    assert.equal(big.domains.map((d) => d.outcomeShort).join("\n").split("no error on screen").length, 1);
  });

  await test("email check: enableVerifyEmailDomainByDkim is shown as on, off or not read, never used in a verdict", async () => {
    const on = await readOrg({ settings: { enableVerifyEmailDomainByDkim: true } });
    const off = await readOrg({ settings: { enableVerifyEmailDomainByDkim: false } });
    const none = await readOrg({ settings: { enableHtmlEmail: true } });
    const bad = await readOrg({ settings: FAIL });
    assert.equal(on.facts.settings.dkimSwitch, true);
    assert.equal(off.facts.settings.dkimSwitch, false);
    assert.equal(none.facts.settings.dkimSwitch, null);
    assert.equal(on.model.dkimSwitch.state, "on");
    assert.equal(off.model.dkimSwitch.state, "off");
    assert.equal(none.model.dkimSwitch.state, "unread");
    assert.equal(bad.model.dkimSwitch.state, "unread");
    assert.match(on.model.dkimSwitch.text, /enableVerifyEmailDomainByDkim is on\./);
    assert.match(off.model.dkimSwitch.text, /is off\./);
    assert.match(none.model.dkimSwitch.text, /is not read/);
    assert.match(on.model.dkimSwitch.text, /Salesforce's documentation for it could not be checked/);
    // no verdict changes with it
    const sig = (r) => JSON.stringify([r.model.domains.map((d) => [d.domain, d.mark, d.rank]), r.model.headline.text, r.model.counts]);
    assert.equal(sig(on), sig(off));
    assert.equal(sig(on), sig(none));
    assert.equal(sig(on), sig(await readOrg({ settings: { enableVerifyEmailDomainByDkim: true, enableHtmlEmail: false } })));
    // the logic never reads it
    const logic = text("tools/email-check/email-check-logic.js");
    const verdict = logic.slice(logic.indexOf("export function verifyDomain"), logic.indexOf("// ---------- the answer ----------"));
    assert.ok(!/dkimSwitch|DKIM_SWITCH|enableVerifyEmailDomainByDkim/.test(verdict), "no verdict reads it");
    assert.equal((logic.match(/dkimSwitch/g) || []).length, 5, "only the display reads it (the view and the model field)");
    // the page shows it under Technical details
    assert.match(text("tools/email-check/email-check.html"), /<summary>Technical details<\/summary>\s*<p id="dkimSwitch">/);
    assert.match(text("tools/email-check/email-check.js"), /\$\("#dkimSwitch"\)\.textContent = m\.dkimSwitch\.text/);
  });

  await test("email check: every count sentence reads right for 0, 1 and more than 1 of each kind", async () => {
    const alertRow = (n, sender = "CurrentUser") => ({ Id: `01W00000000000${n}AAA`, DeveloperName: `Runner_${n}`, EntityDefinitionId: "Case", EntityDefinition: { QualifiedApiName: "Case" }, SenderType: sender });
    const head = async (over) => (await readOrg({ ...CLEAN, ...over })).model;
    // run-time alerts and flows: 1 alert, 2 alerts, 1 flow, 2 flows, flows and alerts together
    assert.match((await head({ alerts: [alertRow(1)] })).headline.text, /1 email alert decides the sender at run time/);
    assert.match((await head({ alerts: [alertRow(1), alertRow(2)] })).headline.text, /2 email alerts decide the sender at run time/);
    const rt = (n) => ({ ...orgRows(), flows: [orgRows().flows[2], orgRows().flows[3]].slice(0, n), alerts: [], owas: CLEAN.owas, users: CLEAN.users });
    assert.match((await readOrg(rt(1))).model.headline.text, /1 flow decides the sender at run time/);
    assert.match((await readOrg(rt(2))).model.headline.text, /2 flows decide the sender at run time/);
    const both = await readOrg({ ...rt(1), alerts: [alertRow(1)] });
    assert.match(both.model.headline.text, /2 flows or alerts decide the sender at run time/);
    assert.match(both.model.lines.join(" "), /They are not counted as fine/);
    assert.match((await readOrg(rt(1))).model.lines.join(" "), /It is not counted as fine: this page cannot say whether it will be blocked/);
    // unread: 1 and more
    assert.match((await head({ flows: [flow1()], flowMeta: { [V(1)]: "fail" } })).headline.text, /1 flow not looked into/);
    const two = orgRows().flows.slice(0, 2);
    assert.match((await head({ flows: two, flowMeta: { [V(1)]: "fail", [V(2)]: "fail" } })).headline.text, /2 flows not looked into/);
    assert.match((await head({ alertMeta: { "01W000000000002AAA": "fail" } })).headline.text, /1 email alert not looked into/);
    // Could not tell: 1 and 2 domains
    const noAuth = { keys: [{ Id: "09P000000000001AAA", Domain: "w.example.com", DomainMatch: "SubdomainsOnly", DomainMatchPattern: "*.w.example.com", IsActive: true, Status: "Active", PlatformType: "Salesforce Messaging" }] };
    const un = (users) => head({ ...noAuth, users: users.map((e) => ({ Email: e, UserType: "Standard" })), owas: [], alerts: [] });
    assert.match((await un(["a@x.w.example.com"])).headline.text, /^Could not tell for 1 domain\./);
    assert.match((await un(["a@x.w.example.com", "a@y.w.example.com"])).headline.text, /^Could not tell for 2 domains\./);
    // unverified org-wide addresses: 1 and 2
    const owa = (n) => Array.from({ length: n }, (_, i) => ({ Id: `0D200000000000${i}AAA`, Address: `s${i}@ok.example.com`, IsVerified: false }));
    assert.match((await head({ owas: owa(1) })).headline.text, /^1 org-wide address is not verified(\.|;)/);
    assert.match((await head({ owas: owa(2) })).headline.text, /^2 org-wide addresses are not verified(\.|;)/);
    // sender addresses with no org-wide address: 1 and 2
    const noOwa = (n) => ({ ...CLEAN, owas: [], alerts: [], flows: orgRows().flows.slice(0, n), flowMeta: { [V(1)]: sendsFrom("a@ok.example.com"), [V(2)]: sendsFrom("b@ok.example.com") } });
    assert.match((await readOrg(noOwa(1))).model.headline.text, /^1 sender address has no org-wide address\./);
    assert.match((await readOrg(noOwa(2))).model.headline.text, /^2 sender addresses have no org-wide address\./);
    // an unverified domain: 1 flow sends from it, 1 alert, 2 flows
    const bad = (await readOrg({ flows: [flow1()], flowMeta: { [V(1)]: sendsFrom("a@bad.example.org") }, alerts: [] })).model;
    assert.match(bad.headline.text, /^1 domain is not verified \(in use\)/);
    // the copy
    assert.match(copyText(bad), /Counts: 2 sending domains;/);
    assert.match(copyText((await head({ owas: [], users: [{ Email: "a@ok.example.com", UserType: "Standard" }], alerts: [] }))), /Counts: 1 sending domain;/);
    // the missing-address to-do
    const one = analyze(demoFacts({ now: NOW })).domains.find((d) => d.domain === "mail.example-verified.com");
    assert.match(one.todo.join(" "), /no org-wide address exists for that address\. Add and verify it/);
    assert.ok(!/ exists\. Add/.test(one.todo.join(" ")));
    // the look-up lines
    const m = analyze(demoFacts({ now: NOW }));
    assert.match(lookup("x@example-unverified.org", m).lines.join(" "), /In this org, 1 flow, 1 email alert, 1 org-wide address and \d+ active users use an address at example-unverified\.org/);
    assert.match(lookup("x@example-pending.org", m).lines.join(" "), /In this org, 2 active users use an address at example-pending\.org/);
    assert.match(lookup("x@example-auth.com", m).lines.join(" "), /use an address at example-auth\.com/);
    const one1 = analyze({ ...(await readOrg({ ...CLEAN, users: [], alerts: [] })).facts }, { now: NOW });
    assert.match(lookup("x@ok.example.com", one1).lines.join(" "), /In this org, 1 org-wide address uses an address at ok\.example\.com\./);
  });

  await test("email check: a sender with no org-wide address behind it is a problem the headline, the copy, the file row and the file name all say (never 'Every sending domain...' or 'Complete')", async () => {
    // one verified domain, a flow with a fixed sender on it, no org-wide address
    const r = await readOrg({ ...CLEAN, owas: [], users: [], alerts: [], flows: [flow1()], flowMeta: { [V(1)]: sendsFrom("noreply@ok.example.com") } });
    const m = r.model;
    assert.equal(m.counts.owasMissing, 1);
    assert.equal(m.headline.text, "1 sender address has no org-wide address.");
    assert.ok(!ALLCLEAR.test(m.headline.text));
    assert.equal(m.headline.tone, "warn");
    assert.equal(m.problem, true);
    assert.equal(m.notFull, false);
    assert.ok(copyText(m).includes(m.headline.text), "the copy carries it");
    assert.match(copyText(m), /1 sender address with no org-wide address/);
    assert.deepEqual(csvRows(m)[1].slice(0, 5), ["Summary", "Headline", "", "Problem found", m.headline.text]);
    assert.match(csvName(m, new Date(2026, 11, 11)), /^email-senders-2026-12-11-problem-found\.csv$/);
    assert.ok(WORDS(m.headline.text) <= 40);
    // with something not checked, the "No problem found so far" opening is gone too
    const inc = (await readOrg({ ...CLEAN, owas: [], users: [], alerts: [], flows: [flow1(), orgRows().flows[1]], flowMeta: { [V(1)]: sendsFrom("noreply@ok.example.com"), [V(2)]: "fail" } })).model;
    assert.ok(!/No problem found/.test(inc.headline.text), inc.headline.text);
    assert.match(inc.headline.text, /^1 sender address has no org-wide address\. Not a full answer: 1 flow not looked into\.$/);
    assert.match(csvName(inc, new Date(2026, 11, 11)), /-not-complete\.csv$/);
    // an email alert with a fixed sender and no org-wide address counts the same
    const al = (await readOrg({ ...CLEAN, owas: [], users: [], flows: [], alerts: [{ Id: "01W000000000002AAA", DeveloperName: "Good_Alert", EntityDefinitionId: "Account", EntityDefinition: { QualifiedApiName: "Account" }, SenderType: "OrgWideEmailAddress" }] })).model;
    assert.equal(al.headline.text, "1 sender address has no org-wide address.");
    // every problem a card can show is in the headline: counted with the unverified-address one
    for (const d of m.domains) assert.ok(!d.lead || d.unverifiedOwas.length + d.missingOwas.length === 0 || /org-wide address/.test(m.headline.text));
    // the clean org is still a plain all clear and a plain file name
    const clean = await readOrg(CLEAN);
    assert.equal(clean.model.problem, false);
    assert.equal(csvName(clean.model, new Date(2026, 11, 11)), "email-senders-2026-12-11.csv");
  });

  await test("email check: the flows count in the headline includes the flows that start an affected email alert, each flow once", async () => {
    const startsAlert = flowMeta([act("emailAlert", [], { actionName: "Account.Bad_Alert", label: "Tell the team" })]);
    const both = flowMeta([act("emailAlert", [], { actionName: "Account.Bad_Alert", label: "Tell the team" }), act("emailSimple", [P("senderType", S("OrgWideEmailAddress")), P("senderAddress", S("alerts@bad.example.org"))], { name: "Send_two" })]);
    const rows = orgRows();
    const base = { ...CLEAN, owas: rows.owas, users: [], alerts: rows.alerts.slice(0, 1), flows: rows.flows.slice(0, 3), flowMeta: { [V(1)]: sendsFrom("alerts@bad.example.org"), [V(2)]: startsAlert, [V(3)]: both } };
    const m = (await readOrg(base)).model;
    // flow 1 sends directly, flow 2 only starts the alert, flow 3 does both: 3 flows, not 4
    assert.equal(m.counts.flowsAffected, 3);
    assert.equal(m.counts.alertsAffected, 1);
    assert.match(m.lines.join(" "), /3 flows and 1 email alert send from the domain that is not verified and in use/);
    // a flow that starts the alert and nothing else is counted on its own
    const only = (await readOrg({ ...base, flows: rows.flows.slice(1, 2), flowMeta: { [V(2)]: startsAlert } })).model;
    assert.equal(only.counts.flowsAffected, 1);
    assert.match(only.lines.join(" "), /1 flow and 1 email alert send from/);
  });

  await test("email check: the look-up never says nothing uses a domain unless everything was read, and names what was not read", async () => {
    const NONE_UNREAD = /^No flow, email alert, org-wide address or active user in this org uses never-seen\.example\.net\.$/;
    const ask = (model) => lookup("who@never-seen.example.net", model).lines.join(" ");
    const clean = (await readOrg(CLEAN)).model;
    assert.match(lookup("never-seen.example.net", clean).lines.join(" "), /^No flow, email alert, org-wide address or active user in this org uses never-seen\.example\.net\./);
    const cases = [
      ["flows unreadable", { flows: FAIL }, /None of the email alerts, org-wide addresses and active users we could read uses never-seen\.example\.net\. Not checked: the flows could not be read\./],
      ["alerts unreadable", { alerts: FAIL }, /None of the flows, org-wide addresses and active users we could read uses .* Not checked: the email alerts could not be read\./],
      ["org-wide addresses unreadable", { owas: FAIL }, /None of the flows, email alerts and active users we could read uses .* Not checked: the org-wide addresses could not be read\./],
      ["users unreadable", { users: FAIL }, /None of the flows, email alerts and org-wide addresses we could read uses .* Not checked: the active users' addresses could not be read\./],
      ["one flow unread", { flows: [flow1()], flowMeta: { [V(1)]: "fail" } }, /None of the flows, .* we could read uses .* Not checked: 1 flow could not be looked into\./],
      ["one alert unread", { alertMeta: { "01W000000000002AAA": "fail" } }, /Not checked: 1 email alert could not be looked into\./],
      ["a flow decides at run time", { flows: [orgRows().flows[2]], flowMeta: { [V(3)]: orgRows().flowMeta[V(3)] } }, /Not checked: 1 flow decides who sends only when it runs\./],
      ["an alert decides at run time", { alerts: [{ Id: "01W000000000003AAA", DeveloperName: "Runner_Alert", EntityDefinitionId: "Case", EntityDefinition: { QualifiedApiName: "Case" }, SenderType: "CurrentUser" }] }, /Not checked: 1 email alert decides who sends only when it runs\./],
    ];
    for (const [name, over, re] of cases) {
      const t = ask((await readOrg({ ...CLEAN, ...over })).model);
      assert.ok(!NONE_UNREAD.test(t) && !/^No flow, email alert/.test(t), `${name}: overclaims: ${t}`);
      assert.match(t, re, name);
      assert.match(t, /This org may still use never-seen\.example\.net\./, name);
    }
    // Stop
    let stop = false;
    const stopped = await readOrg({ ...CLEAN, flows: [flow1()], flowMeta: { [V(1)]: sendsFrom("noreply@ok.example.com") } }, { org: { onFlowRead: () => { stop = true; } }, read: { shouldStop: () => stop } });
    const st = ask(stopped.model);
    assert.ok(!/^No flow, email alert/.test(st), st);
    assert.match(st, /you pressed Stop/);
    // nothing readable at all
    const none = ask((await readOrg({ flows: FAIL, alerts: FAIL, owas: FAIL, users: FAIL })).model);
    assert.ok(!/^No flow, email alert/.test(none));
    assert.ok(!/(bNo flow|None of the)[^.]* uses never-seen/.test(none), "with nothing read, no sentence says nothing uses the domain");
    assert.match(none, /Nothing we could read shows that this org uses never-seen/);
    assert.match(none, /the flows could not be read/);
  });

  await test("email check: the page's count lines use the right plural: 'Showing N of M sending domains', the download line and the panel counts", () => {
    const js = text("tools/email-check/email-check.js");
    assert.match(js, /sending \$\{plural\(m\.domains\.length, "domain", "domains"\)\}/);
    assert.match(js, /plural\(state\.model\.domains\.length, "domain", "domains"\)/);
  });

  // ---------- the chip and the first line name an address that is not verified ----------

  await test("email check: a verified domain with an unverified org-wide address does not get a plain green Verified (card and look-up)", () => {
    const m = analyze(demoFacts({ now: NOW }));
    const card = m.domains.find((d) => d.domain === "example-auth.com");
    assert.equal(card.mark, "verified", "the domain itself is verified");
    assert.match(card.chip.text, /^Domain verified · org-wide address NOT verified$/);
    assert.equal(card.chip.tone, "notverified");
    assert.match(card.lead, /^The domain is fine, but this org-wide address is NOT verified and cannot send: sales@example-auth\.com\.$/);
    assert.match(copyText(m), /example-auth\.com: Domain verified · org-wide address NOT verified\n    The domain is fine, but this org-wide address is NOT verified/);
    const row = csvRows(m).find((r) => r[0] === "Sending domain" && r[1] === "example-auth.com");
    assert.equal(row[3], card.chip.text);
    assert.match(row[4], /^The domain is fine, but this org-wide address is NOT verified/);
    // look-up of the address, and of the domain on its own
    let r = lookup("sales@example-auth.com", m);
    assert.equal(r.mark, "verified", "the domain mark is still the domain's");
    assert.deepEqual([r.chip.text, r.chip.tone], ["Domain verified · address NOT verified", "notverified"]);
    assert.match(r.lead, /^This org-wide address is NOT verified, so Salesforce cannot send from it/);
    r = lookup("billing@example-auth.com", m);
    assert.deepEqual([r.chip.text, r.chip.tone, r.lead], ["Verified", "verified", ""], "a verified org-wide address keeps the plain chip");
    r = lookup("example-auth.com", m);
    assert.equal(r.chip.text, card.chip.text, "the domain on its own says what the card says");
    assert.equal(r.lead, card.lead);
    // a domain that is not verified keeps its own words, and still names the address
    const inactive = m.domains.find((d) => d.domain === "example-inactive.net");
    assert.match(inactive.chip.text, /^Not verified · org-wide address NOT verified$/);
    assert.equal(inactive.chip.tone, "notverified");
    assert.match(lookup("info@example-inactive.net", m).chip.text, /^Not verified · address NOT verified$/);
    // an address a flow uses with no org-wide address behind it
    const missing = m.domains.find((d) => d.domain === "mail.example-verified.com");
    assert.match(missing.chip.text, /sender address not set up$/);
    assert.match(missing.lead, /no org-wide address exists for it\.$/);
    r = lookup("partners@mail.example-verified.com", m);
    assert.match(r.chip.text, /address not set up$/);
    assert.match(r.lead, /no org-wide address exists for it, so it cannot send/);
    // an ordinary verified domain stays plainly Verified
    const plain = m.domains.find((d) => d.domain === "example-verified.com");
    assert.deepEqual([plain.chip.text, plain.chip.tone, plain.lead], ["Verified", "verified", ""]);
    // the page uses the chip and the lead, not the bare mark
    const js = text("tools/email-check/email-check.js");
    assert.ok(js.includes("d.chip.text") && js.includes("r.chip.text") && js.includes("d.lead") && js.includes("r.lead"));
    assert.ok(!/MARK_LABEL\[/.test(js));
  });

  // ---------- the search covers every list ----------

  await test("email check: the search also covers the flows decided when they run and those not looked into, with honest counts", () => {
    const m = analyze(demoFacts({ now: NOW }));
    const all = filterRuntime(m, "");
    assert.equal(all.total, m.runtimeFlows.length + m.runtimeAlerts.length);
    assert.equal(all.shown, all.total);
    let r = filterRuntime(m, "QUOTE reminder");
    assert.deepEqual([r.shown, r.total, r.flows.map((x) => x.flow.apiName)], [1, all.total, ["Quote_Reminder"]]);
    r = filterRuntime(m, "varFromAddress");
    assert.equal(r.flows.length, 1, "the step's reason is searchable");
    r = filterRuntime(m, "opportunity.owner_alert");
    assert.deepEqual([r.flows.length, r.alerts.length], [0, 1], "an alert decided when it runs");
    assert.equal(filterRuntime(m, "zzz nothing").shown, 0);
    const u = filterUnread(m, "");
    assert.equal(u.total, m.unreadFlows.length + m.unreadAlerts.length);
    assert.equal(filterUnread(m, "packaged_flow").flows.length, 1);
    assert.equal(filterUnread(m, "PACKAGE_ALERT").alerts.length, 1);
    r = filterUnread(m, "package");
    assert.equal(r.shown, 2, "a flow and an alert both match");
    assert.equal(r.total, u.total);
    assert.equal(filterUnread(m, "zzz nothing").shown, 0);
    // the page: one search box drives the three lists and each shows "Showing N of M"
    const js = text("tools/email-check/email-check.js");
    assert.match(js, /filterRuntime\(m, \$\("#domainSearch"\)\.value\)/);
    assert.match(js, /filterUnread\(m, \$\("#domainSearch"\)\.value\)/);
    assert.match(js, /renderDomains\(\); renderRuntime\(\); renderUnread\(\);/);
    assert.match(js, /Showing \$\{nf\(f\.shown\)\} of \$\{nf\(f\.total\)\}/);
    const html = text("tools/email-check/email-check.html");
    assert.ok(html.includes('id="runtimeCount"') && html.includes('id="unreadCount"'));
    // the lists that could not be read and Stop are never filtered away
    assert.match(js, /\.\.\.m\.parts\.map/);
    assert.match(js, /\$\("#unreadPanel"\)\.hidden = !\(f\.total \|\| m\.parts\.length \|\| m\.stopped\)/);
  });

  // ---------- the demo hint and the Apex line ----------

  await test("email check: one first-screen panel; the scope notes are inside the fold at normal weight; the Apex line is above the button", () => {
    const html = text("tools/email-check/email-check.html");
    const js = text("tools/email-check/email-check.js");
    const css = text("tools/email-check/email-check.css");
    const main = html.slice(html.indexOf("<main>"), html.indexOf('id="results"'));
    assert.equal((main.match(/<section class="panel"/g) || []).length, 1, "one panel before the results");
    assert.ok(!html.includes('id="panelAbout"') && !html.includes("What this page checks"));
    assert.match(html, /<h2 class="step">Find the sender addresses that will be blocked<\/h2>/);
    const how = html.slice(html.indexOf('<details class="how">'), html.indexOf("</details>", html.indexOf('<details class="how">')));
    assert.ok(!/<details class="how" open/.test(how) && how.includes("<summary>How this works</summary>"));
    for (const id of ["checksSetup", "apexNote", "readHint"]) assert.ok(how.includes(`id="${id}"`), `${id} is in the fold`);
    assert.ok(!html.includes("strong-note") && !css.includes("strong-note"), "the scope notes are not bold");
    assert.ok(html.indexOf('id="apexNote"') < html.indexOf('id="check"'), "above the button");
    assert.match(js, /\$\("#apexNote"\)\.textContent = APEX_SENTENCE/);
    assert.match(js, /\$\{CHECKS_SETUP_SENTENCE\} \$\{APEX_SENTENCE\}/);
    assert.equal(APEX_SENTENCE, "Emails sent by Apex code are not covered.");
    assert.ok(html.includes('A big org can take a minute.'));
    const lines = copyText(analyze(demoFacts({ now: NOW }))).split("\n");
    assert.ok(lines.indexOf(APEX_SENTENCE) > 0 && lines.indexOf(APEX_SENTENCE) < 5, "near the top of the copy");
    assert.ok(NOT_COVERED.includes(APEX_SENTENCE), "and still in the full list at the bottom");
  });

  await test("email check: the demo chooser is in the one panel with plain wording, and the org line is the shared one", () => {
    const html = text("tools/email-check/email-check.html");
    const js = text("tools/email-check/email-check.js");
    assert.ok(html.indexOf('id="demoKind"') > html.indexOf('id="panelRead"') && html.indexOf('id="demoKind"') < html.indexOf('id="check"'));
    assert.match(html, /<label class="pick-label" for="demoKind">Which made-up org<\/label>/);
    assert.ok(!html.includes("What could be read") && !html.includes("This is a demo: nothing is read"));
    assert.equal(DEMO_VARIANTS[0].label, "A normal org");
    assert.ok(!DEMO_VARIANTS.some((v) => /Every list/.test(v.label)));
    assert.match(js, /import \{ showOrg, showDemoOrg \} from "\.\.\/\.\.\/shared\/org-line\.js"/);
    assert.match(js, /showDemoOrg\(\$\("#org"\)\)/);
    assert.match(js, /showOrg\(\$\("#org"\), \{ org: o, host, dev: DEV \}\)/);
    assert.ok(!/function orgKind/.test(js), "no page-own orgKind");
    assert.ok(!js.includes("Made-up org and senders"));
  });

  await test("email check: the footer is the one shared sentence", () => {
    const html = text("tools/email-check/email-check.html");
    assert.match(html, /<p class="footer">Read-only: nothing in Salesforce is changed\.<\/p>/);
  });

  // ---------- registration and guards ----------

  await test("email check: the tool is registered once, by its exact title, as a main tool, with its feedback entry and files", () => {
    const t = TOOLS.filter((x) => x.id === "email-check");
    assert.equal(t.length, 1);
    assert.equal(t[0].title, "Will this email be delivered?");
    assert.equal(t[0].page, "tools/email-check/email-check.html");
    assert.equal(t[0].group, undefined, "a main tool, not a developer tool");
    assert.equal(FEEDBACK_TOOLS.email, "Will this email be delivered? (extension)");
    for (const f of ["email-check.html", "email-check.js", "email-check-read.js", "email-check-logic.js", "email-check-senders.js", "email-check-demo.js", "email-check.css"]) assert.ok(text("tools/email-check", f).length > 100, f);
  });

  await test("email check: every source file carries the licence line; no innerHTML, storage, write verbs or outside hosts; the pure files stay pure", () => {
    const LICENCE = "Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,";
    const files = ["email-check.html", "email-check.js", "email-check-read.js", "email-check-logic.js", "email-check-senders.js", "email-check-demo.js", "email-check.css"].map((f) => `tools/email-check/${f}`);
    for (const f of files) {
      const t = text(f);
      assert.ok(t.slice(0, 400).includes(LICENCE), `${f} lacks the licence line`);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.storage", "document.write", "eval(", "new Function"]) assert.ok(!t.includes(bad), `${f} uses ${bad}`);
    }
    for (const f of ["email-check-logic.js", "email-check-senders.js", "email-check-demo.js"]) {
      const t = text("tools/email-check", f);
      for (const bad of ["document.", "window.", "fetch(", "chrome.", "location.", "XMLHttpRequest", "navigator"]) assert.ok(!t.includes(bad), `${f} contains ${bad}`);
    }
    const strip = (s) => s.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const f of ["email-check-read.js", "email-check.js", "email-check-logic.js", "email-check-senders.js"]) {
      assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT|POST|PATCH|PUT)\b/.test(strip(text("tools/email-check", f))), `${f} has a write verb`);
    }
    assert.ok(!/method:\s*["'](POST|PUT|PATCH|DELETE)/i.test(text("tools/email-check/email-check.js")));
    assert.ok(!/https?:\/\/(?!\$\{HOST\})/.test(strip(text("tools/email-check/email-check.js"))), "the page names a host other than the org's");
    assert.ok(!/api\.(post|put|patch|delete)\b/.test(text("tools/email-check/email-check-read.js")));
    assert.ok(!text("tools/email-check/email-check-read.js").includes("metadata-read"), "no new metadata allow-list use");
    for (const f of ["email-check.js", "email-check-read.js", "email-check-logic.js", "email-check-senders.js", "email-check-demo.js"]) {
      for (const m of text("tools/email-check", f).matchAll(/from\s+"(\.[^"]+)"/g)) {
        const target = path.posix.normalize(path.posix.join("tools/email-check", m[1]));
        assert.ok(target.startsWith("shared/") || target.startsWith("tools/email-check/"), `${f} imports ${m[1]}`);
      }
    }
  });

  // ---------- fourth fix round: one source for the headline, the Summary row, the file name and the copy ----------

  const D11 = new Date(2026, 11, 11);
  const wildKey = { keys: [{ Id: "09P000000000001AAA", Domain: "w.example.com", DomainMatch: "SubdomainsOnly", DomainMatchPattern: "*.w.example.com", IsActive: true, Status: "Active", PlatformType: "Salesforce Messaging" }] };
  const flowFromAddr = (addr) => ({ flows: [flow1()], flowMeta: { [V(1)]: sendsFrom(addr) } });
  const quiet = { ...CLEAN, flows: [], flowMeta: {}, alerts: [], owas: [], users: [] };

  await test("email check: the Summary row, the file name and the copy follow the headline for every clause it can produce (never Complete while it shows a finding or a gap)", async () => {
    const odd = { users: [{ Email: "a@ok.example.com", UserType: "Standard" }, { Email: "not an address", UserType: "Standard" }] };
    const scenarios = [
      ["not verified, in use", { ...quiet, ...flowFromAddr("a@nope.example.net"), owas: [{ Id: "0D2000000000001AAA", Address: "a@nope.example.net", IsVerified: true }] }],
      ["not verified, users only", { ...quiet, users: [{ Email: "b@nope.example.net", UserType: "Standard" }] }],
      ["could not tell, users only (wildcard)", { ...quiet, ...wildKey, users: [{ Email: "a@x.w.example.com", UserType: "Standard" }] }],
      ["could not tell, in use", { ...quiet, ...wildKey, ...flowFromAddr("a@x.w.example.com"), owas: [{ Id: "0D2000000000001AAA", Address: "a@x.w.example.com", IsVerified: true }] }],
      ["unverified org-wide address", { ...quiet, owas: [{ Id: "0D2000000000001AAA", Address: "noreply@ok.example.com", IsVerified: false }] }],
      ["sender with no org-wide address", { ...quiet, ...flowFromAddr("noreply@ok.example.com") }],
      ["users' addresses unreadable (odd)", { ...quiet, ...odd }],
      ["a list unreadable", { ...quiet, users: FAIL }],
      ["a flow not looked into", { ...quiet, flows: [flow1()], flowMeta: { [V(1)]: "fail" } }],
      ["decided at run time", { ...quiet, flows: [flow1()], flowMeta: { [V(1)]: flowMeta([act("emailSimple", [P("emailBody", S("x"))])]) } }],
      ["send email message from a fixed address, no org-wide address", { ...quiet, flows: [flow1()], flowMeta: { [V(1)]: flowMeta([act("sendEmailMessage", [P("fromAddress", S("noreply@ok.example.com"))])]) } }],
    ];
    const withStop = (await readOrg({ ...quiet, flows: [flow1(), orgRows().flows[1]], flowMeta: { [V(1)]: sendsFrom("a@ok.example.com"), [V(2)]: sendsFrom("a@ok.example.com") } }, { read: { shouldStop: () => true } })).model;
    const models = [["stop", withStop]];
    for (const [name, rows] of scenarios) models.push([name, (await readOrg(rows)).model]);
    for (const [name, m] of models) {
      const t = m.headline.text;
      assert.ok(!ALLCLEAR.test(t), `${name}: the headline is not an all-clear: ${t}`);
      const sum = csvRows(m)[1];
      assert.notEqual(sum[3], "Complete", `${name}: the Summary row says ${sum[3]}`);
      assert.equal(sum[4], t, `${name}: the Summary row carries the headline`);
      assert.notEqual(csvName(m, D11), "email-senders-2026-12-11.csv", `${name}: the file name is not plain`);
      assert.ok(copyText(m).includes(t), `${name}: the copy carries the headline`);
    }
    // and the clean one is still plain
    const clean = (await readOrg({ ...CLEAN })).model;
    assert.ok(ALLCLEAR.test(clean.headline.text));
    assert.equal(csvRows(clean)[1][3], "Complete");
    assert.equal(csvName(clean, D11), "email-senders-2026-12-11.csv");
  });

  await test("email check: the two cases the tester found now say so in the file (could not tell, and not verified, used only by users' addresses)", async () => {
    const unk = (await readOrg({ ...quiet, ...wildKey, users: [{ Email: "a@x.w.example.com", UserType: "Standard" }] })).model;
    assert.equal(unk.headline.text, "Could not tell for 1 domain.");
    assert.equal(csvRows(unk)[1][3], "Not a full answer");
    assert.match(csvName(unk, D11), /^email-senders-2026-12-11-not-complete\.csv$/);
    assert.equal(unk.notFull, true);
    const nv = (await readOrg({ ...quiet, users: [{ Email: "b@nope.example.net", UserType: "Standard" }] })).model;
    assert.equal(nv.headline.text, "1 domain is not verified (users' addresses only).");
    assert.equal(nv.notFull, false);
    assert.equal(nv.problem, true);
    assert.equal(csvRows(nv)[1][3], "Problem found");
    assert.match(csvName(nv, D11), /^email-senders-2026-12-11-problem-found\.csv$/);
    // the lookup and the copy do not drift either
    assert.match(copyText(nv), /Domains that need attention:\n- nope\.example\.net/);
  });

  await test("email check: a Send Email Message step with a fixed from address and no org-wide address is listed as unclear, never as fine (and the headline does not call it missing)", async () => {
    const from = (addr) => ({ ...quiet, flows: [flow1()], flowMeta: { [V(1)]: flowMeta([act("sendEmailMessage", [P("fromAddress", S(addr))])]) } });
    // no org-wide address behind it
    const m = (await readOrg({ ...from("noreply@ok.example.com"), owas: [] })).model;
    assert.equal(m.counts.owasMissing, 0, "we could not confirm that this step needs one, so it is not called missing");
    assert.equal(m.runtimeFlows.length, 1);
    assert.match(m.runtimeFlows[0].steps[0].why, /fixed address noreply@ok\.example\.com, and no org-wide address exists for it\. We could not confirm/);
    assert.equal(m.notFull, true);
    assert.match(m.headline.text, /Not a full answer: 1 flow decides the sender at run time\./);
    assert.ok(m.domains.find((d) => d.domain === "ok.example.com").flows.length === 1, "its domain is still checked");
    assert.equal(csvRows(m)[1][3], "Not a full answer");
    // with an org-wide address behind it, it is fine
    const ok = (await readOrg({ ...from("noreply@ok.example.com"), owas: [{ Id: "0D2000000000001AAA", Address: "noreply@ok.example.com", IsVerified: true }] })).model;
    assert.equal(ok.runtimeFlows.length, 0);
    assert.ok(ALLCLEAR.test(ok.headline.text));
    // org-wide addresses unreadable: still unclear, with that reason
    const un = (await readOrg({ ...from("noreply@ok.example.com"), owas: FAIL })).model;
    assert.match(un.runtimeFlows[0].steps[0].why, /org-wide addresses could not be read/);
    // a sender RECORD (an Id) is not an org-wide address question and stays as it was
    const rec = (await readOrg({ ...quiet, owas: [], flows: [flow1()], flowMeta: { [V(1)]: flowMeta([act("sendEmailMessage", [P("senderId", S("35a000000000001AAA"))])]) }, senderRecords: [{ Id: "35a000000000001AAA", Username: "noreply", EmailDomainKeyId: "09P000000000001AAA" }] })).model;
    assert.equal(rec.runtimeFlows.length, 0);
    // a reference or nothing at all stays unclear/runtime as before
    assert.equal(steps(act("sendEmailMessage", [P("fromAddress", R("varFrom"))])).sender.kind, "runtime");
  });

  await test("email check: users whose address could not be read are a named gap in the Not checked line, the copy, the file and the look-up", async () => {
    const { model: m, facts } = await readOrg({ ...quiet, users: [{ Email: "a@ok.example.com", UserType: "Standard" }, { Email: null, UserType: "Standard" }, { Email: "bad address", UserType: "Standard" }] });
    assert.equal(facts.users.noAddress, 2);
    assert.equal(m.oddUsers, 2);
    assert.equal(m.notFull, true);
    assert.match(m.headline.text, /Not a full answer: 2 users' addresses not read\./);
    assert.match(m.lines.join(" "), /Not checked: 2 active users' addresses could not be read\./);
    assert.match(copyText(m), /Not checked:\n- 2 active users' addresses could not be read\./);
    const row = csvRows(m).find((r) => r[0] === "Could not be read" && /Active users/.test(r[1]));
    assert.ok(row);
    assert.match(row[4], /2 active users' addresses could not be read/);
    assert.match(csvName(m, D11), /-not-complete\.csv$/);
    const l = lookup("x@nobody.example.net", m).lines.join(" ");
    assert.ok(!/No flow, email alert, org-wide address or active user in this org uses/.test(l), l);
    assert.match(l, /2 active users' addresses could not be read\. This org may still use nobody\.example\.net/);
    // one odd user is singular
    const one = (await readOrg({ ...quiet, users: [{ Email: "bad address", UserType: "Standard" }] })).model;
    assert.match(one.lines.join(" "), /1 active user's address could not be read/);
    // with none, nothing changes
    const none = (await readOrg({ ...CLEAN })).model;
    assert.equal(none.oddUsers, 0);
    assert.ok(!/could not be read/.test(copyText(none)));
  });

  await test("email check: when every list is unreadable the look-up also says the flows, alerts, users and org-wide addresses were not read", async () => {
    const m = (await readOrg({ keys: FAIL, authorized: FAIL, owas: FAIL, users: FAIL, flows: FAIL, alerts: FAIL })).model;
    assert.equal(m.counts.domains, 0);
    const res = lookup("x@example.com", m);
    const l = res.lines.join(" ");
    assert.ok(!/No flow, email alert/.test(l), l);
    assert.match(l, /Nothing we could read shows that this org uses example\.com\./);
    for (const w of ["the flows", "the email alerts", "the org-wide addresses", "the active users' addresses"]) assert.ok(l.includes(`${w} could not be read`), `${w}: ${l}`);
    assert.match(l, /This org may still use example\.com/);
    assert.ok(res.reason, "the DKIM reason is still there");
    // when everything was read and the org has no sending domains, it still can say so
    const empty = (await readOrg({ ...quiet })).model;
    assert.match(lookup("x@elsewhere.example.net", empty).lines.join(" "), /No flow, email alert, org-wide address or active user in this org uses elsewhere\.example\.net\./);
  });

  await test("email check: the page loads the shared stylesheet, uses the shared feedback link and names the demo and dev switches like the other pages", () => {
    const html = text("tools/email-check/email-check.html");
    assert.match(html, /href="\.\.\/\.\.\/shared\/pack\.css"/);
    assert.match(html, /id="feedback"/);
    const js = text("tools/email-check/email-check.js");
    assert.match(js, /params\.has\("demo"\)/);
    assert.match(js, /params\.has\("dev"\)/);
    assert.match(js, /useNewestVersion/);
    assert.match(js, /FEEDBACK_TOOLS\.email/);
    assert.match(js, /No org connected\. Open this page from the Salesforce Capability Pack button on a Salesforce tab\./);
    assert.match(text("tools/email-check/email-check-read.js"), /await useNewestVersion\(api\)/);
  });
}

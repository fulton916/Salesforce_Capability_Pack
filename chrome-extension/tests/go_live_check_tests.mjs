// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Did everything reach production?" and for the two-org code it shares with the user access page.
// Called from run_tests.mjs with its shared `test` function. Synthetic data only: the made-up orgs are in samples/go_live_check_demo.json.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import * as shared from "../shared/orgs-logic.js";
import * as userOrgs from "../tools/user-access/user-access-orgs.js";
import { findOtherOrgs } from "../shared/orgs-read.js";
import { toCsv } from "../shared/csv.js";
import {
  KINDS, compareOrgs, accessCandidates, withFieldLabels, allRows, shownRows, hiddenRows, kindCounts, verdict, defaultDirection, orgKind,
  csvRows, csvText, jobExclusion, jobRows, stateWords, fieldRow, ruleRow, flowRow, isGranted, NOT_COMPARED, whyUnreadable, fullName, SAME_ORG_TEXT,
  groupRows, groupRowIds, hiddenGroups, rowMatches, kindLine, missingSummary, isFinding, jobNameShape, jobGroupWords, jobGroupKey, objectNamespace,
  orgKindLabel, readDoneText, jobBaseName, aliveCount, unnamedFieldsText, pageOrderRows, hideLabel, unhideLabel, JOBS_MATCHED,
} from "../tools/go-live-check/go-live-check-logic.js";
import { readOrgFacts, readPermissionable, readFieldLabels, readPaged } from "../tools/go-live-check/go-live-check-read.js";
import { createRunGuard, runComparison } from "../tools/go-live-check/go-live-check-run.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");
const DEMO = JSON.parse(read(ext("samples", "go_live_check_demo.json")));
const org = (name) => DEMO.orgs.find((o) => o.name === name);
const PROD = org("Example Production");
const SBX = org("Example Sandbox");
const PARTNER = org("Example Partner Sandbox");
const clone = (x) => JSON.parse(JSON.stringify(x));
const permMap = (o) => new Map(Object.entries(o?.permissionable || {}));

/** Compare two of the made-up orgs. */
function cmp(from, to, mutate) {
  const f = clone(from.facts);
  const t = clone(to.facts);
  mutate?.(f, t);
  return compareOrgs(f, t, { fromOrg: from, toOrg: to, permissionable: permMap(to) });
}
const ids = (r) => allRows(r).map((x) => x.id).sort();
const byKind = (r, id) => r.kinds.find((k) => k.id === id);

// ---------- a fake org behind a GET-only fetch, so the real SfApi and the real read code run ----------

function fakeOrg({ versions = ["67.0", "68.0"], versionsFail = false, flows = [], rules = [], jobs = [], fields = [], access = [], objects = [], describes = {}, labels = [],
  pageSize = 2, announce = {}, fail = {}, delay = 0, hold = {} } = {}) {
  const log = [];
  const cursors = new Map();
  const json = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  const page = (records, base, kind) => {
    const first = records.slice(0, pageSize);
    let next;
    if (records.length > pageSize) {
      const id = `cur${cursors.size}`;
      cursors.set(id, { records, offset: pageSize });
      next = `${base}/${id}`;
    }
    return { done: !next, totalSize: announce[kind] ?? records.length, records: first, nextRecordsUrl: next };
  };
  const stats = { inflight: 0, max: 0 };
  const fetchImpl = async (url, opts) => {
    stats.inflight++;
    stats.max = Math.max(stats.max, stats.inflight);
    try {
      const q = new URL(url).searchParams.get("q") || "";
      for (const [name, gate] of Object.entries(hold)) if (q.includes(`FROM ${name}`)) await gate; // a query that waits until the test lets it go
      return await inner(url, opts);
    } finally { stats.inflight--; }
  };
  const inner = async (url, opts) => {
    assert.ok(!opts?.method || opts.method === "GET", "only GET");
    const u = new URL(url);
    log.push(u.pathname + u.search);
    if (delay) await new Promise((r) => setTimeout(r, delay));
    if (u.pathname === "/services/data/") {
      if (versionsFail) return json([{ message: "down", errorCode: "X" }], 500);
      return json(versions.map((v) => ({ version: v, label: v, url: `/services/data/v${v}` })));
    }
    const cur = /\/query\/(cur\d+)$/.exec(u.pathname);
    if (cur) {
      const c = cursors.get(cur[1]);
      const records = c.records.slice(c.offset, c.offset + pageSize);
      c.offset += pageSize;
      const more = c.offset < c.records.length;
      return json({ done: !more, totalSize: c.records.length, records, nextRecordsUrl: more ? u.pathname : undefined });
    }
    if (/\/sobjects\/$/.test(u.pathname)) return json({ sobjects: objects.map((name) => ({ name })) });
    const desc = /\/sobjects\/([^/]+)\/describe\/$/.exec(u.pathname);
    if (desc) return describes[desc[1]] ? json({ fields: describes[desc[1]] }) : json([{ message: "not found", errorCode: "NOT_FOUND" }], 404);
    if (u.pathname.includes("/query")) {
      const q = u.searchParams.get("q");
      const base = u.pathname.replace(/\/$/, "");
      const pick = [["FlowDefinitionView", flows], ["ValidationRule", rules], ["CronTrigger", jobs], ["CustomField", fields], ["FieldPermissions", access], ["FieldDefinition", labels]]
        .find(([name]) => q.includes(`FROM ${name}`));
      if (!pick) return json([{ message: `no route for ${q}`, errorCode: "TEST" }], 400);
      const [name, records] = pick;
      if (fail[name]) return json([{ message: fail[name], errorCode: "INSUFFICIENT_ACCESS" }], 403);
      if (/SELECT COUNT\(\)/.test(q)) return json({ done: true, totalSize: announce[`count:${name}`] ?? records.length, records: [] });
      return json(page(records, base, name));
    }
    throw new Error(`unexpected url ${url}`);
  };
  return { api: new SfApi({ apiHost: "org.example.com", sessionId: "fake", fetchImpl }), log, cursors, stats };
}

const fl = (apiName, label, active, { id = "300XXXXXXXXXXXX", ns = null, managed = false } = {}) => ({
  Id: id, DurableId: id, ApiName: apiName, Label: label, ProcessType: "AutolaunchedFlow", IsActive: active, NamespacePrefix: ns, ManageableState: managed ? "installed" : "unmanaged",
});
const vr = (object, name, active, { ns = null } = {}) => ({ Id: "03dXXXXXXXXXXXX", ValidationName: name, Active: active, NamespacePrefix: ns, ManageableState: "unmanaged", EntityDefinition: { QualifiedApiName: object, Label: object } });
const cj = (name, type, state, id = "08eXXXXXXXXXXXX") => ({ Id: id, CronJobDetail: { Name: name, JobType: type }, State: state, CronExpression: "0 0 2 * * ?" });
const cf = (object, dev, { ns = null, id = "00NXXXXXXXXXXXX", managed = false } = {}) => ({ Id: id, DeveloperName: dev, NamespacePrefix: ns, ManageableState: managed ? "installed" : "unmanaged", EntityDefinition: object ? { QualifiedApiName: object, Label: object } : null });
const fp = (field) => ({ Field: field });
const progress = () => {};

export async function run(test) {
  // ---------- the shared two-org code (moved out of the user access folder) ----------

  await test("go-live: the two-org code lives in shared/ and user-access re-exports it unchanged", () => {
    for (const name of ["NO_OTHER_ORG_TEXT", "SAME_ORG_TEXT", "NO_SECOND_DEV_ORG_TEXT", "SAME_DEV_ORG_TEXT", "id15", "sameOrg", "hostOfTab", "groupTabsByOrg", "choiceLabel", "unreadableOrgText", "orgListMessage", "orgSideNames"]) {
      assert.ok(shared[name] !== undefined, `shared/orgs-logic.js has ${name}`);
      assert.equal(userOrgs[name], shared[name], `user-access-orgs.js re-exports ${name}`);
    }
    // wording about persons and custom settings stays in user-access
    assert.ok(userOrgs.CROSS_ORG_NOTE && userOrgs.crossPickerLabels);
    assert.equal(shared.CROSS_ORG_NOTE, undefined);
    assert.equal(shared.crossPickerLabels, undefined);
    const text = read(ext("shared", "orgs-logic.js")) + read(ext("shared", "orgs-read.js"));
    assert.ok(!/person|custom setting/i.test(text.replace(/"User access summary and comparison"|the same person in two orgs|\(the same person in two orgs\)/gi, "").replace(/\/\/.*$/gm, "")), "no person or custom setting wording in the shared code");
  });

  await test("go-live: findOtherOrgs: demo orgs are returned, the open org is never offered, a dev server without a second org says so", async () => {
    const a = await findOtherOrgs({ ownOrgId: "00DDEMOPRD00001AAA", demoOrgs: DEMO.orgs.map((o) => ({ id: o.id, name: o.name, host: o.host, isSandbox: o.isSandbox })) });
    assert.deepEqual(a.choices.map((c) => c.name).sort(), ["Example Partner Sandbox", "Example Sandbox"], "own org (15 and 18 character forms) is left out");
    const b = await findOtherOrgs({});
    assert.equal(b.choices.length, 0);
    assert.match(b.skipped[0].reason, /tab list is not available/);
  });

  // ---------- the made-up orgs: each planted difference once, nothing else, both ways round ----------

  const FORWARD = [
    "flows|case_escalation_notice", "flows|lead_assign_owner", "flows|update_account_rating_v2", "flows|pkg__renewal_reminder",
    "rules|account.require_industry", "rules|opportunity.close_date_check", "rules|opportunity.pkg__margin_check",
    "jobs|nightly account cleanup", "jobs|weekly pipeline digest", "jobs|monthly archive run",
    // one row for a whole object that is missing (its fields are folded under it), one row for each single field
    "fieldsMissing|object:warranty__c", "fieldsMissing|object:acme__invoice__c", "fieldsMissing|object:individualconsent",
    "fieldsMissing|account.churn_risk__c", "fieldsMissing|account.pkg__score__c", "fieldsMissing|account.industry_code__c", "fieldsMissing|account.segment__c",
    "fieldsMissing|account.territory_code__c", "fieldsMissing|contact.acme__loyalty__c",
    "fieldsAccess|opportunity.renewal_date__c", "fieldsAccess|activity.follow_up__c",
    "fieldsAccess|lead.score_band__c", // could not be checked: listed by name, not a difference
  ].sort();
  const REVERSE = [
    "flows|quote_approval_notice", "flows|only_in_prod_flow", "rules|account.only_in_prod_rule", "jobs|quarterly reconciliation", "fieldsMissing|account.prod_only_field__c",
  ].sort();

  await test("go-live: sandbox to production lists each planted difference once and nothing else", () => {
    const r = cmp(SBX, PROD);
    assert.deepEqual(ids(r), FORWARD);
    assert.equal(new Set(ids(r)).size, ids(r).length, "no row twice");
    assert.deepEqual(r.kinds.map((k) => k.state), ["compared", "compared", "compared", "compared", "partial"], "one field cannot be checked; the three fields without an object name are said once in the verdict, not as a partly compared kind");
    const code = (kind, key) => byKind(r, kind).rows.find((x) => x.key === key).code;
    assert.equal(code("flows", "case_escalation_notice"), "missing");
    assert.equal(code("flows", "lead_assign_owner"), "inactive");
    assert.equal(code("rules", "opportunity.close_date_check"), "off");
    assert.equal(code("jobs", "weekly pipeline digest"), "paused");
    assert.equal(code("jobs", "monthly archive run"), "ended");
    assert.equal(code("fieldsMissing", "object:warranty__c"), "objectMissing");
    assert.equal(code("fieldsMissing", "account.churn_risk__c"), "missing");
    assert.equal(code("fieldsAccess", "lead.score_band__c"), "unchecked");
  });

  await test("go-live: production to sandbox lists the planted differences of the other direction and nothing else", () => {
    const r = cmp(PROD, SBX);
    assert.deepEqual(ids(r), REVERSE);
    assert.deepEqual(r.kinds.map((k) => k.state), ["compared", "compared", "compared", "compared", "compared"]);
  });

  await test("go-live: things that are only in the 'to' org, inactive in 'from', or equal are never listed", () => {
    const r = cmp(SBX, PROD);
    const keys = new Set(ids(r));
    assert.ok(!keys.has("flows|only_in_prod_flow"), "only in to");
    assert.ok(!keys.has("flows|old_draft_flow") && !keys.has("flows|quote_approval_notice"), "not active in from");
    assert.ok(!keys.has("rules|case.reason_required") && !keys.has("rules|contact.phone_format"), "same state in both");
    assert.ok(!keys.has("jobs|hourly sync") && !keys.has("jobs|retired report job"), "alive in both / not alive in from");
    assert.ok(!keys.has("fieldsAccess|opportunity.contract_ref__c"), "a field that cannot have access settings is not 'nobody can read'");
    assert.ok(!keys.has("fieldsAccess|activity.call_notes__c"), "activity field access is read through Task and Event");
    assert.ok(!keys.has("fieldsMissing|opportunity.parent_contract__c"));
  });

  await test("go-live: the made-up orgs plant a managed-package item, two flows with one label, and an unreadable list", () => {
    const r = cmp(SBX, PROD);
    const tagged = allRows(r).filter((x) => x.tags.includes("From an installed package")).map((x) => x.id).sort();
    assert.deepEqual(tagged, ["fieldsMissing|account.pkg__score__c", "fieldsMissing|contact.acme__loyalty__c", "fieldsMissing|object:acme__invoice__c", "flows|pkg__renewal_reminder", "rules|opportunity.pkg__margin_check"].sort());
    const same = SBX.facts.lists.flows.rows.filter((f) => f.label === "Update Account Rating");
    assert.equal(same.length, 2);
    assert.notEqual(same[0].apiName, same[1].apiName);
    assert.deepEqual(allRows(r).filter((x) => x.label === "Update Account Rating").map((x) => x.key), ["update_account_rating_v2"], "matched by API name, not by label");
    const p = cmp(PARTNER, PROD);
    assert.equal(byKind(p, "jobs").state, "notCompared");
    assert.equal(PARTNER.facts.lists.jobs.status, "failed");
  });

  await test("go-live: matching ignores case and works with the namespace", () => {
    const mkFlow = (apiName, namespace = "") => flowRow({ apiName, namespace, label: "m", isActive: true, managed: false });
    assert.equal(mkFlow("Mixed_Case_Flow").key, mkFlow("MIXED_case_FLOW").key);
    assert.equal(mkFlow("Renewal_Reminder", "pkg").key, "pkg__renewal_reminder");
    assert.equal(mkFlow("pkg__Renewal_Reminder", "pkg").key, "pkg__renewal_reminder", "a name that already has the prefix is not prefixed twice");
    assert.notEqual(mkFlow("Renewal_Reminder", "pkg").key, mkFlow("Renewal_Reminder").key, "the namespace is part of the name");
    assert.equal(fullName("", "Plain"), "Plain");
    const r = cmp(SBX, PROD, (f, t) => {
      f.lists.flows.rows.push(mkFlow("Mixed_Case_Flow"));
      t.lists.flows.rows.push(mkFlow("MIXED_case_FLOW"));
    });
    assert.deepEqual(ids(r), FORWARD, "the same name in another case is the same flow");
  });

  // ---------- nothing is matched by Id ----------

  await test("go-live: the same item with different Ids in the two orgs is not a difference (read through the real read code)", async () => {
    const mk = (idSuffix) => fakeOrg({
      flows: [fl("Welcome_Flow", "Welcome", true, { id: `300A${idSuffix}` })],
      rules: [{ ...vr("Account", "Needs_Name", true), Id: `03dA${idSuffix}` }],
      jobs: [cj("Nightly Cleanup", "7", "WAITING", `08eA${idSuffix}`)],
      fields: [cf("Account", "Region", { id: `00NA${idSuffix}` })],
      access: [fp("Account.Region__c")],
      objects: ["Account"],
      describes: { Account: [{ name: "Region__c", permissionable: true }] },
    });
    const [f, t] = await Promise.all([readOrgFacts(mk("1111").api), readOrgFacts(mk("2222").api)]);
    const r = compareOrgs(f, t, { fromOrg: { id: "00DAAAAAAAAAAAA", name: "One" }, toOrg: { id: "00DBBBBBBBBBBBB", name: "Two" } });
    assert.deepEqual(ids(r), []);
    assert.ok(r.kinds.every((k) => k.state === "compared"));
  });

  await test("go-live: different items with the same Id in the two orgs are still different (read through the real read code)", async () => {
    const A = fakeOrg({
      flows: [fl("Flow_One", "One", true, { id: "300SAMESAMESAME" })], rules: [{ ...vr("Account", "Rule_One", true), Id: "03dSAMESAMESAME" }],
      jobs: [cj("Job One", "7", "WAITING", "08eSAMESAMESAME")], fields: [cf("Account", "Field_One", { id: "00NSAMESAMESAME" })], access: [], objects: ["Account"],
    });
    const B = fakeOrg({
      flows: [fl("Flow_Two", "Two", true, { id: "300SAMESAMESAME" })], rules: [{ ...vr("Account", "Rule_Two", true), Id: "03dSAMESAMESAME" }],
      jobs: [cj("Job Two", "7", "WAITING", "08eSAMESAMESAME")], fields: [cf("Account", "Field_Two", { id: "00NSAMESAMESAME" })], access: [], objects: ["Account"],
    });
    const [f, t] = await Promise.all([readOrgFacts(A.api), readOrgFacts(B.api)]);
    const r = compareOrgs(f, t, { fromOrg: { id: "00DAAAAAAAAAAAA", name: "One" }, toOrg: { id: "00DBBBBBBBBBBBB", name: "Two" } });
    assert.deepEqual(ids(r), ["fieldsMissing|account.field_one__c", "flows|flow_one", "jobs|job one", "rules|account.rule_one"]);
  });

  await test("go-live: no Id is part of a row or of the matching code", () => {
    const code = read(ext("tools", "go-live-check", "go-live-check-logic.js"));
    assert.ok(!/\.(Id|DurableId|ActiveVersionId)\b|\bId\s*:/.test(code.replace(/\/\/.*$/gm, "")), "the logic never reads an Id field");
    for (const r of allRows(cmp(SBX, PROD))) assert.ok(!("Id" in r) && !("recordId" in r));
    for (const o of DEMO.orgs) for (const l of Object.values(o.facts.lists)) for (const row of l.rows) if (typeof row === "object") assert.ok(!("Id" in row) && !("id" in row), "sample rows carry no Id");
  });

  // ---------- an unreadable or incomplete list is never a difference ----------

  const LISTS_FOR = { flows: ["flows"], rules: ["rules"], jobs: ["jobs"], fields: ["fieldsMissing", "fieldsAccess"], access: ["fieldsAccess"] };
  for (const list of Object.keys(LISTS_FOR)) {
    for (const side of ["from", "to"]) {
      for (const status of ["failed", "partial"]) {
        await test(`go-live: ${list} ${status} in the '${side}' org is "not compared", never a difference`, () => {
          const r = cmp(SBX, PROD, (f, t) => {
            const l = (side === "from" ? f : t).lists[list];
            l.status = status;
            l.reason = "It was made unreadable for this test.";
            if (status === "failed") l.rows = [];
          });
          for (const id of LISTS_FOR[list]) {
            const k = byKind(r, id);
            assert.equal(k.state, "notCompared", `${id} is not compared`);
            assert.equal(k.rows.length, 0, `${id} has no rows`);
            assert.match(k.reason, /made unreadable for this test/);
          }
          for (const k of r.kinds) if (!LISTS_FOR[list].includes(k.id)) assert.notEqual(k.state, "notCompared", `${k.id} is still compared`);
          // the other kinds still list exactly their planted differences
          const expect = FORWARD.filter((x) => !LISTS_FOR[list].includes(x.split("|")[0]));
          assert.deepEqual(ids(r), expect);
          const v = verdict(r);
          assert.notEqual(v.level, "good");
          assert.ok(!/everything|all-clear/i.test(v.text.replace("not an all-clear", "")), v.text);
        });
      }
    }
  }

  await test("go-live: with every list unreadable nothing is a difference and the page never says everything arrived", () => {
    const r = cmp(SBX, PROD, (f) => { for (const l of Object.values(f.lists)) { l.status = "failed"; l.rows = []; l.reason = "No."; } });
    assert.deepEqual(ids(r), []);
    assert.ok(r.kinds.every((k) => k.state === "notCompared"));
    const v = verdict(r);
    assert.equal(v.level, "warn");
    assert.match(v.text, /not an all-clear/);
    assert.ok(!/Everything this page compares/.test(v.text));
  });

  await test("go-live: a list whose version list could not be read is a caveat, not an all-clear", () => {
    const r = cmp(SBX, PROD, (f) => { f.versionListFailed = true; });
    assert.equal(r.caveats.length, 1);
    const none = compareOrgs({ ...clone(PROD.facts), versionListFailed: true }, clone(PROD.facts), { fromOrg: { id: "00DAAAAAAAAAAAA", name: "A" }, toOrg: { id: "00DBBBBBBBBBBBB", name: "B" } });
    assert.deepEqual(ids(none), []);
    assert.equal(verdict(none).level, "warn");
  });

  await test("go-live: the clean case says so, and only then", () => {
    const f = clone(PROD.facts);
    f.lists.fields.rows = f.lists.fields.rows.filter((r) => !r.unknownObject); // an unnamed field is "not compared", never an all-clear (tested below)
    const r = compareOrgs(f, clone(f), { fromOrg: { id: "00DAAAAAAAAAAAA", name: "A" }, toOrg: { id: "00DBBBBBBBBBBBB", name: "B" } });
    assert.deepEqual(ids(r), []);
    assert.equal(verdict(r).level, "good");
    assert.match(verdict(r).text, /see what it does not compare/);
  });

  await test("go-live: a field that cannot be checked for access settings is listed by name in its own group, with why, and is not a difference", () => {
    const cands = accessCandidates(SBX.facts, PROD.facts).map((c) => c.key).sort();
    assert.deepEqual(cands, ["activity.follow_up__c", "lead.score_band__c", "opportunity.contract_ref__c", "opportunity.renewal_date__c"]);
    const unknown = compareOrgs(clone(SBX.facts), clone(PROD.facts), {
      fromOrg: SBX, toOrg: PROD, permissionable: new Map([["opportunity.renewal_date__c", true]]),
      permissionWhy: new Map([["activity.follow_up__c", "object"], ["opportunity.contract_ref__c", "field"], ["lead.score_band__c", "stopped"]]),
    });
    const k = byKind(unknown, "fieldsAccess");
    assert.equal(k.state, "partial");
    assert.deepEqual(k.rows.filter(isFinding).map((x) => x.key), ["opportunity.renewal_date__c"]);
    const un = k.rows.filter((x) => x.unchecked);
    assert.deepEqual(un.map((x) => `${x.object}.${x.api}`).sort(), ["Activity.Follow_Up__c", "Lead.Score_Band__c", "Opportunity.Contract_Ref__c"], "each field by object and name, never only a count");
    for (const x of un) { assert.equal(x.group.title, "Could not be checked"); assert.equal(x.code, "unchecked"); assert.match(x.problem, /not a finding that nobody can read it, and not a finding that somebody can/); assert.match(x.problem, /hidden from the person who ran this page/); }
    assert.match(un.find((x) => x.key === "activity.follow_up__c").problem, /would not describe the object/);
    assert.match(un.find((x) => x.key === "opportunity.contract_ref__c").problem, /does not list this field/);
    assert.match(un.find((x) => x.key === "lead.score_band__c").problem, /stopped before it reached this field/);
    assert.match(k.reason, /3 custom field\(s\) could not be checked/);
    assert.equal(kindCounts(unknown).fieldsAccess.shown, 1, "only the confirmed difference is counted");
    assert.equal(kindCounts(unknown).fieldsAccess.unchecked, 3);
    const v = verdict(unknown);
    assert.ok(v.lines.some((l) => /^3 custom fields could not be checked and are listed by name, not counted as differences\.$/.test(l)), v.lines.join("|"));
    assert.match(v.text, /Not fully compared: custom fields nobody can read\./);
    assert.notEqual(v.level, "good");
    const lines = csvRows(unknown, new Set());
    assert.equal(lines.filter((l) => /could not be checked\)/.test(l[1])).length, 3, "the file lists them by name too");
    assert.ok(lines.some((l) => l[0] === "Note" && /3 custom fields could not be checked for access settings/.test(l[1])));
    // only unchecked rows: not an all-clear, not "no differences" either
    const onlyUnchecked = compareOrgs(clone(SBX.facts), clone(PROD.facts), { fromOrg: SBX, toOrg: PROD, permissionable: new Map([["opportunity.renewal_date__c", false], ["activity.follow_up__c", false], ["opportunity.contract_ref__c", false]]) });
    assert.equal(byKind(onlyUnchecked, "fieldsAccess").rows.filter(isFinding).length, 0);
  });

  await test("go-live: fields that can have no access settings are left out and counted in a note", () => {
    const r = cmp(SBX, PROD);
    assert.ok(r.notes.some((n) => /1 custom field\(s\) were left out of "Custom fields nobody can read" because Salesforce does not let them have access settings/.test(n)), r.notes.join("|"));
  });

  await test("go-live: fields of objects Salesforce gives no name are counted per org, never matched, and said ONCE (top of the page), not in the kind, the notes or the not-compared list", () => {
    const r = cmp(SBX, PROD);
    assert.deepEqual(r.fieldsNotCompared, { n: 3, total: 23, who: "Example Sandbox" }, "only the unnamed fields of 'from' are the ones not compared");
    assert.deepEqual([r.unnamed.from, r.unnamed.to], [3, 1], "counted per org");
    assert.ok(!allRows(r).some((x) => /imported_/.test(x.key)), "never listed or matched");
    const sentence = unnamedFieldsText(3);
    assert.equal(sentence, "3 custom fields belong to objects Salesforce does not name to this page (often Data Cloud objects), so they were not compared.");
    assert.equal(unnamedFieldsText(1), "1 custom field belongs to objects Salesforce does not name to this page (often Data Cloud objects), so it was not compared.");
    const v = verdict(r);
    assert.deepEqual(v.lines.filter((l) => l === sentence), [sentence], "once in the verdict");
    assert.ok(!v.text.includes("Data Cloud"), "not in the short sentence");
    // nowhere else on the page: not in the kind, the notes, the always-shown list; once in the file
    const everywhereElse = [...r.kinds.map((k) => k.reason), ...r.notes, ...r.caveats, ...NOT_COMPARED, ...allRows(r).flatMap((x) => [x.problem, x.fix])].join("\n");
    assert.ok(!/Data Cloud|no object name|not name to this page|could not be assigned/.test(everywhereElse), everywhereElse);
    assert.equal(byKind(r, "fieldsMissing").state, "compared");
    const sayings = (text) => text.split("belong to objects Salesforce does not name").length - 1;
    assert.equal(sayings(v.text + v.lines.join("\n") + r.notes.join("\n")), 1, "once on the whole page");
    const csv = csvRows(r, new Set()).map((l) => l[1]).join("\n");
    assert.equal(sayings(csv), 1, "once in the file");
    // the sentence also stops an all-clear
    const f = clone(PROD.facts);
    const same = compareOrgs(f, clone(f), { fromOrg: { id: "00DAAAAAAAAAAAA", name: "A" }, toOrg: { id: "00DBBBBBBBBBBBB", name: "B" } });
    assert.notEqual(verdict(same).level, "good");
    // 'from' fully named: nothing to say, even if 'to' has unnamed fields (only the count is kept)
    const g = clone(PROD.facts);
    const t = clone(PROD.facts);
    g.lists.fields.rows = g.lists.fields.rows.filter((x) => !x.unknownObject);
    const only = compareOrgs(g, t, { fromOrg: PROD, toOrg: { ...SBX }, permissionable: new Map() });
    assert.equal(only.fieldsNotCompared, null);
    assert.ok(only.unnamed.to > 0 && only.unnamed.from === 0);
    assert.ok(!/Data Cloud/.test(verdict(only).lines.join("|")));
  });

  // ---------- scheduled jobs: which can be matched ----------

  await test("go-live: only jobs a person named are compared; generated names and system types are left out and counted", () => {
    assert.equal(jobExclusion("Nightly Cleanup", "7"), null);
    assert.equal(jobExclusion("Nightly Cleanup", 7), null);
    for (const t of ["A", "3", "5", "E", "G", "K", "o", "q", "s", "|", "1", ""]) assert.equal(jobExclusion("Nightly Cleanup", t), "type", `type ${t}`);
    assert.equal(jobExclusion("39f1f946-2045-4a0e-9a3b-0123456789ab", "7"), "name", "a UUID name");
    assert.equal(jobExclusion("01ZAA000000AbCdEFG", "7"), "name", "a dashboard Id as a name");
    assert.equal(jobExclusion("01ZAA000000AbCd", "7"), "name");
    assert.equal(jobExclusion("Invoice Sync 2026", "7"), null);
    assert.equal(jobExclusion("", "7"), "name");
    const { rows, excluded } = jobRows([
      cj("Nightly Cleanup", "7", "WAITING"), cj("nightly cleanup", "7", "COMPLETE"), cj("Other", "7", "PAUSED"),
      cj("39f1f946-2045-4a0e-9a3b-0123456789ab", "A", "COMPLETE"), cj("39f1f946-2045-4a0e-9a3b-0123456789ab", "7", "WAITING"), cj("CommSitemapJob", "E", "WAITING"),
    ]);
    assert.deepEqual(rows.map((r) => `${r.key}:${r.state}`).sort(), ["nightly cleanup:WAITING", "other:PAUSED"], "one row per name, the live one wins");
    assert.deepEqual(excluded, { type: 2, name: 1, total: 3, groups: { uuid: 2, other: 1 } });
    assert.match(stateWords("COMPLETE"), /will not run again/);
    assert.equal(stateWords("PAUSED_BLOCKED"), "paused");
  });

  await test("go-live: a job paused or ended in 'to' is a difference; a job paused in 'from' is not; the page says which kinds are not compared", () => {
    const r = cmp(SBX, PROD);
    assert.match(r.notes.join("|"), /Scheduled jobs not compared: 6 in Example Sandbox and 3 in Example Production/);
    const jobsNote = r.notes.find((n) => /^Scheduled jobs not compared/.test(n));
    assert.ok(!/dashboard refreshes/.test(jobsNote), "said in the not-compared list, not again in the note");
    assert.ok(!/set up by Salesforce or by installed packages/.test(r.notes.join("|") + NOT_COMPARED.join("|")), "no unproven claim about who set the other jobs up");
    assert.ok(NOT_COMPARED.some((t) => /Scheduled jobs other than scheduled Apex/.test(t)));
  });

  // ---------- reading: versions, paging, totals, failures ----------

  await test("go-live: each org is read at its own newest API version, asked before its first read", async () => {
    const a = fakeOrg({ versions: ["60.0", "68.0"], flows: [fl("F", "F", true)] });
    const b = fakeOrg({ versions: ["60.0", "66.0"], flows: [fl("F", "F", true)] });
    await Promise.all([readOrgFacts(a.api), readOrgFacts(b.api)]);
    assert.equal(a.api.apiVersion, "68.0");
    assert.equal(b.api.apiVersion, "66.0");
    for (const [x, v] of [[a, "68.0"], [b, "66.0"]]) {
      assert.equal(x.log[0], "/services/data/", "the version list is the first call");
      assert.ok(x.log.slice(1).every((u) => u.startsWith(`/services/data/v${v}/`)), `${v}: every read uses the org's version`);
    }
  });

  await test("go-live: when the version list cannot be read the facts say so", async () => {
    const o = fakeOrg({ versionsFail: true, flows: [] });
    const f = await readOrgFacts(o.api);
    assert.equal(f.versionListFailed, true);
    assert.equal(o.api.apiVersion, "67.0");
  });

  await test("go-live: paged lists are read whole; the lists arrive as plain rows", async () => {
    const o = fakeOrg({
      pageSize: 2,
      flows: [fl("A", "A", true), fl("B", "B", false), fl("C", "C", true)],
      rules: [vr("Account", "R1", true), vr("Account", "R2", false), vr("Contact", "R3", true)],
      jobs: [cj("J1", "7", "WAITING"), cj("J2", "A", "COMPLETE"), cj("J3", "7", "PAUSED")],
      fields: [cf("Account", "F1"), cf("Account", "F2"), cf("Contact", "F3"), cf("", "F4")],
      access: [fp("Account.F1__c"), fp("Account.F1__c"), fp("Contact.F3__c"), fp("Account.Name")],
      objects: ["Account", "Contact"],
    });
    const f = await readOrgFacts(o.api);
    assert.deepEqual(Object.fromEntries(Object.entries(f.lists).map(([k, l]) => [k, `${l.status}:${l.rows.length}`])),
      { flows: "ok:3", rules: "ok:3", jobs: "ok:2", fields: "ok:4", access: "ok:3", objects: "ok:2" });
    assert.deepEqual(f.lists.jobs.excluded, { type: 1, name: 0, total: 1, groups: { other: 1 } });
    assert.equal(f.lists.fields.rows.filter((r) => r.unknownObject).length, 1);
    assert.ok(o.cursors.size > 0, "the lists really came in several pages");
  });

  await test("go-live: a list that comes back shorter than Salesforce announced is partial, never ok", async () => {
    for (const [list, announceKey] of [["rules", "ValidationRule"], ["jobs", "CronTrigger"], ["fields", "CustomField"], ["access", "FieldPermissions"]]) {
      const o = fakeOrg({ rules: [vr("Account", "R1", true)], jobs: [cj("J1", "7", "WAITING")], fields: [cf("Account", "F1")], access: [fp("Account.F1__c")], announce: { [announceKey]: 5 } });
      const f = await readOrgFacts(o.api);
      assert.equal(f.lists[list].status, "partial", list);
      assert.match(f.lists[list].reason, /announced 5 rows but only 1 came back/);
    }
    const o = fakeOrg({ flows: [fl("A", "A", true)], announce: { "count:FlowDefinitionView": 9 } });
    assert.equal((await readOrgFacts(o.api)).lists.flows.status, "partial", "flows are cross-checked with a count");
  });

  await test("go-live: a list Salesforce refuses is 'failed' with a plain reason and the raw text apart; the other lists are still read", async () => {
    const o = fakeOrg({ flows: [fl("A", "A", true)], rules: [vr("Account", "R", true)], fail: { FieldPermissions: "not allowed for this user (made up)" } });
    const f = await readOrgFacts(o.api);
    assert.equal(f.lists.access.status, "failed");
    assert.equal(f.lists.access.rows.length, 0);
    assert.match(f.lists.access.reason, /would not let this page read it/);
    assert.ok(!f.lists.access.reason.includes("made up"), "the raw text is not in the plain reason");
    assert.match(f.lists.access.raw, /made up/);
    assert.equal(f.lists.flows.status, "ok");
    assert.equal(f.lists.rules.status, "ok");
    const w = whyUnreadable(Object.assign(new Error("Your Salesforce session has expired. Reload the Salesforce tab, then try again."), { status: 401 }));
    assert.match(w.reason, /session has expired/);
  });

  await test("go-live: Stop leaves the list partial with the reason, and no difference comes from it", async () => {
    const o = fakeOrg({ pageSize: 2, rules: [vr("Account", "R1", true), vr("Account", "R2", true), vr("Account", "R3", true), vr("Account", "R4", true)] });
    const f = await readOrgFacts(o.api, { shouldStop: () => true });
    assert.equal(f.lists.rules.status, "partial");
    assert.match(f.lists.rules.reason, /stopped/);
    assert.equal(f.lists.rules.rows.length, 2, "what was read stays in the list but is never used for a comparison");
    const t = await readOrgFacts(fakeOrg({ rules: [] }).api);
    const r = compareOrgs(f, t, { fromOrg: { id: "00DAAAAAAAAAAAA", name: "A" }, toOrg: { id: "00DBBBBBBBBBBBB", name: "B" } });
    assert.equal(byKind(r, "rules").state, "notCompared");
    assert.equal(byKind(r, "rules").rows.length, 0);
  });

  await test("go-live: readPaged reads every page, counts, and reports the total check", async () => {
    const o = fakeOrg({ pageSize: 3, rules: Array.from({ length: 10 }, (_, i) => vr("Account", `R${i}`, true)) });
    const seen = [];
    const r = await readPaged(o.api, "SELECT ValidationName FROM ValidationRule", { tooling: true, onPage: (n, t) => seen.push([n, t]) });
    assert.equal(r.records.length, 10);
    assert.equal(r.complete, true);
    assert.deepEqual(seen.at(-1), [10, 10]);
    assert.ok(seen.length >= 4, "progress after every page");
  });

  await test("go-live: a big org is compared without freezing (45,000 fields, 180,000 access rows worth of names)", () => {
    const fields = Array.from({ length: 45000 }, (_, i) => fieldRow({ DeveloperName: `F${i}`, EntityDefinition: { QualifiedApiName: `Obj${i % 400}__c`, Label: "x" } }));
    const toFields = fields.filter((_, i) => i % 9 !== 0);
    const granted = fields.filter((_, i) => i % 2 === 0).map((f) => f.key);
    const base = (f, a) => ({ lists: { flows: { status: "ok", rows: [] }, rules: { status: "ok", rows: [] }, jobs: { status: "ok", rows: [], excluded: { total: 0 } }, fields: { status: "ok", rows: f }, access: { status: "ok", rows: a }, objects: { status: "ok", rows: [] } } });
    const t0 = Date.now();
    const r = compareOrgs(base(fields, granted), base(toFields, granted.slice(0, 1000)), { fromOrg: { id: "00DAAAAAAAAAAAA", name: "A" }, toOrg: { id: "00DBBBBBBBBBBBB", name: "B" }, permissionable: new Map() });
    assert.equal(byKind(r, "fieldsMissing").rows.length, 5000);
    assert.ok(Date.now() - t0 < 5000, `took ${Date.now() - t0} ms`);
  });

  // ---------- can a field have access settings at all? ----------

  await test("go-live: readPermissionable asks Salesforce per field; activity fields are described through Task; unknown stays null", async () => {
    const o = fakeOrg({ describes: {
      Opportunity: [{ name: "Renewal_Date__c", permissionable: true }, { name: "Contract_Ref__c", permissionable: false }],
      Task: [{ name: "Follow_Up__c", permissionable: true }],
    } });
    const m = await readPermissionable(o.api, [
      { key: "opportunity.renewal_date__c", object: "Opportunity", apiName: "Renewal_Date__c" },
      { key: "opportunity.contract_ref__c", object: "Opportunity", apiName: "Contract_Ref__c" },
      { key: "opportunity.missing__c", object: "Opportunity", apiName: "Missing__c" },
      { key: "activity.follow_up__c", object: "Activity", apiName: "Follow_Up__c" },
      { key: "nothing.f__c", object: "Nothing__c", apiName: "F__c" },
    ]);
    assert.deepEqual([...m.entries()].sort(), [
      ["activity.follow_up__c", true], ["nothing.f__c", null], ["opportunity.contract_ref__c", false], ["opportunity.missing__c", null], ["opportunity.renewal_date__c", true],
    ]);
    assert.ok(o.log.some((u) => u.includes("/sobjects/Task/describe/")) && !o.log.some((u) => u.includes("/sobjects/Activity/")));
  });

  await test("go-live: a master-detail or required field is never reported as having no access", () => {
    // in 'from' it is readable by someone, in 'to' by no one, and the 'to' org says it cannot have access settings
    const f = clone(SBX.facts);
    const t = clone(PROD.facts);
    const r = compareOrgs(f, t, { fromOrg: SBX, toOrg: PROD, permissionable: new Map([["opportunity.renewal_date__c", false], ["activity.follow_up__c", false], ["opportunity.contract_ref__c", false], ["lead.score_band__c", false]]) });
    assert.equal(byKind(r, "fieldsAccess").rows.length, 0);
    assert.equal(byKind(r, "fieldsAccess").state, "compared");
    assert.ok(r.notes.some((n) => /4 custom field\(s\) were left out/.test(n)));
  });

  await test("go-live: access to activity fields is found through Task or Event", () => {
    const set = new Set(["task.a__c", "event.b__c", "account.c__c"]);
    assert.ok(isGranted(set, "Activity", "A__c") && isGranted(set, "Activity", "B__c") && !isGranted(set, "Activity", "C__c"));
    assert.ok(isGranted(set, "Account", "C__c") && !isGranted(set, "Account", "A__c"));
  });

  await test("go-live: field labels from Setup are applied; a field without one keeps its API name", async () => {
    const o = fakeOrg({ labels: [{ QualifiedApiName: "Churn_Risk__c", Label: "Churn Risk" }] });
    const labels = await readFieldLabels(o.api, [{ key: "account.churn_risk__c", object: "Account", apiName: "Churn_Risk__c" }, { key: "account.other__c", object: "Account", apiName: "Other__c" }]);
    assert.equal(labels.get("account.churn_risk__c"), "Churn Risk");
    assert.ok(!labels.has("account.other__c"));
    const r = withFieldLabels(cmp(SBX, PROD), new Map([["account.churn_risk__c", "Churn Risk"]]));
    const row = byKind(r, "fieldsMissing").rows.find((x) => x.key === "account.churn_risk__c");
    assert.equal(row.label, "Churn Risk");
    assert.equal(row.api, "Churn_Risk__c");
    const failing = fakeOrg({ fail: { FieldDefinition: "no" } });
    assert.equal((await readFieldLabels(failing.api, [{ key: "a.b__c", object: "A", apiName: "B__c" }])).size, 0, "a failed look-up is quiet");
  });

  // ---------- hiding, counts, the file ----------

  await test("go-live: hiding a row removes it from the shown rows, counts and file; bringing it back restores them", () => {
    const r = cmp(SBX, PROD);
    const total = ids(r).length;
    const hidden = new Set(["flows|case_escalation_notice", "rules|account.require_industry"]);
    const c = kindCounts(r, hidden);
    assert.deepEqual([c.flows.total, c.flows.shown, c.flows.hidden], [4, 3, 1]);
    assert.deepEqual([c.rules.total, c.rules.shown, c.rules.hidden], [3, 2, 1]);
    assert.deepEqual([c.jobs.total, c.jobs.shown, c.jobs.hidden], [3, 3, 0]);
    assert.equal(shownRows(r, hidden).length, total - 2);
    assert.equal(hiddenRows(r, hidden).length, 2);
    assert.equal(shownRows(r, new Set()).length, total, "bringing them back");
    const v0 = verdict(r, new Set());
    assert.match(v0.text, /^4 flows, 3 validation rules, 3 scheduled jobs, 3 whole objects and 8 custom fields are missing or switched off in Example Production\./);
    const vh = verdict(r, hidden);
    assert.match(vh.text, /^3 flows, 2 validation rules, 3 scheduled jobs, 3 whole objects and 8 custom fields are missing or switched off in Example Production\./);
    assert.ok(vh.lines.includes("2 differences hidden by you are not counted."), vh.lines.join("|"));
    const lines = csvRows(r, hidden);
    assert.equal(lines.filter((l) => l[0] !== "Note" && l !== lines[0]).length, total - 2);
    assert.ok(lines.some((l) => l[0] === "Note" && /2 differences hidden/.test(l[1])));
    const allHidden = new Set(ids(r));
    assert.match(verdict(r, allHidden).text, /No difference was found.*This is not an all-clear/, "everything hidden: never 'everything arrived' while kinds are partial");
    assert.ok(!/Everything this page compares/.test(verdict(r, allHidden).text));
  });

  await test("go-live: the file and the page agree: same rows, same words, in the same order", () => {
    const r = cmp(SBX, PROD);
    const hidden = new Set(["jobs|monthly archive run"]);
    const lines = csvRows(r, hidden);
    const data = lines.slice(1).filter((l) => l[0] !== "Note");
    const shown = pageOrderRows(r, hidden);
    assert.equal(data.length, shown.length);
    for (const [i, row] of shown.entries()) {
      assert.equal(data[i][1].includes(row.label), true);
      assert.equal(data[i][3], row.api);
      assert.equal(data[i][4], row.problem);
      assert.equal(data[i][5], row.fix);
      assert.equal(data[i][0], KINDS.find((k) => k.id === row.kind).title);
    }
    assert.equal(data[0][6], "Example Sandbox");
    assert.equal(data[0][7], "Example Production");
    const text = csvText(r, hidden);
    assert.ok(text.startsWith("﻿"), "BOM for Excel");
  });

  await test("go-live: a list that is not fully compared says 'partial' in the file too", () => {
    const r = cmp(PARTNER, PROD);
    const lines = csvRows(r, new Set());
    const note = lines.find((l) => l[0] === "Note" && /THIS LIST IS PARTIAL/.test(l[1]));
    assert.ok(note, "a partial note");
    assert.match(note[1], /Scheduled jobs: not compared/);
    assert.match(note[1], /Example Partner Sandbox: the list of scheduled jobs could not be used/);
    const cleanFacts = clone(PROD.facts);
    cleanFacts.lists.fields.rows = cleanFacts.lists.fields.rows.filter((x) => !x.unknownObject);
    const clean = csvRows(compareOrgs(cleanFacts, clone(cleanFacts), { fromOrg: { id: "00DAAAAAAAAAAAA", name: "A" }, toOrg: { id: "00DBBBBBBBBBBBB", name: "B" } }), new Set());
    assert.ok(!clean.some((l) => /PARTIAL/.test(l[1])), "no partial note when everything was compared");
    const v = cmp(PROD, SBX, (f) => { f.versionListFailed = true; });
    assert.ok(csvRows(v, new Set()).some((l) => /MAY BE INCOMPLETE/.test(l[1])));
  });

  await test("go-live: the file guards cells that start with = + - @ (shared/csv.js)", () => {
    const r = cmp(SBX, PROD, (f) => { f.lists.flows.rows.push({ key: "=cmd", apiName: "=cmd|' /c calc'!a0", label: "=HYPERLINK(\"x\")", isActive: true, managed: false }); });
    const lines = csvRows(r, new Set());
    assert.ok(lines.some((l) => l[3] === "=cmd|' /c calc'!a0"), "the unguarded row is in the rows");
    const text = toCsv(lines);
    const line = text.split(/\r?\n/).find((l) => l.includes("calc"));
    assert.ok(line, "the row is in the file");
    assert.ok(line.includes(",\"'=cmd|") || line.includes(",'=cmd|"), "the API name cell starts with an apostrophe, so Excel does not run it");
    assert.ok(!/(^|,)"?=cmd/.test(line), "no cell starts with =");
  });

  await test("go-live: the same org on both sides is refused", () => {
    assert.throws(() => compareOrgs(clone(SBX.facts), clone(SBX.facts), { fromOrg: SBX, toOrg: { ...SBX, id: SBX.id + "AAA" } }), (e) => e.message === SAME_ORG_TEXT);
    assert.ok(SAME_ORG_TEXT.includes("same org"));
  });

  // ---------- direction ----------

  await test("go-live: the production org is 'to'; with neither or both the person is told to choose", () => {
    const org = (id, isSandbox, edition = "Enterprise Edition", trial = false) => ({ id, name: id, isSandbox, edition, trial });
    const sb = org("S", true);
    const pr = org("P", false);
    const sb2 = org("S2", true);
    const pr2 = org("P2", false);
    let d = defaultDirection(pr, sb);
    assert.equal(d.to, pr); assert.equal(d.from, sb); assert.equal(d.choose, false);
    d = defaultDirection(sb, pr);
    assert.equal(d.to, pr); assert.equal(d.from, sb); assert.equal(d.choose, false);
    d = defaultDirection(sb, sb2);
    assert.equal(d.choose, true); assert.match(d.note, /Neither org is production/); assert.equal(d.from, sb);
    d = defaultDirection(pr, pr2);
    assert.equal(d.choose, true); assert.match(d.note, /Both orgs are production/);
    d = defaultDirection({ id: "X" }, { id: "Y" });
    assert.equal(d.choose, true); assert.match(d.note, /could not tell which org is production/);
    assert.equal(orgKind(pr), "production"); assert.equal(orgKind(sb), "sandbox"); assert.equal(orgKind({}), "unknown", "an org with no edition could not be read"); assert.equal(orgKind(null), "");
  });

  await test("go-live: only a real production org is 'Production'; a Developer Edition, trial or scratch org says what it is; an unread org is unknown", () => {
    const o = (over) => ({ id: "00DXXXXXXXXXXXX", name: "X", isSandbox: false, edition: "Enterprise Edition", trial: false, ...over });
    assert.equal(orgKind(o({})), "production");
    assert.equal(orgKind(o({ edition: "Unlimited Edition" })), "production");
    assert.equal(orgKind(o({ isSandbox: true })), "sandbox");
    assert.equal(orgKind(o({ edition: "Developer Edition" })), "developer");
    assert.equal(orgKind(o({ edition: "Enterprise Edition", trial: true })), "trial", "a scratch or trial org has a trial end date");
    assert.equal(orgKind(o({ edition: undefined })), "unknown", "IsSandbox false alone proves nothing: the row may be empty");
    assert.equal(orgKind(o({ edition: "", isSandbox: false })), "unknown");
    assert.equal(orgKind({ id: "X", isSandbox: false }), "unknown");
    assert.equal(orgKind(null), "");
    for (const k of ["developer", "trial", "unknown"]) assert.ok(!/^Production$/.test(orgKindLabel(o({ edition: k === "developer" ? "Developer Edition" : k === "trial" ? "Enterprise Edition" : undefined, trial: k === "trial" }))));
    assert.match(orgKindLabel(o({ edition: "Developer Edition" })), /Developer Edition org \(not production\)/);
    // direction: production is "to" only when the other org is known not to be production
    const prod = o({ id: "P" });
    const dev = o({ id: "D", edition: "Developer Edition" });
    const unk = o({ id: "U", edition: undefined });
    let d = defaultDirection(prod, dev);
    assert.equal(d.to, prod); assert.equal(d.choose, false);
    d = defaultDirection(dev, prod);
    assert.equal(d.to, prod); assert.equal(d.choose, false);
    d = defaultDirection(prod, unk);
    assert.equal(d.choose, true, "an unread org: the person chooses the direction");
    assert.match(d.note, /could not tell which org is production/);
    d = defaultDirection(unk, prod);
    assert.equal(d.choose, true);
    d = defaultDirection(dev, o({ id: "T", trial: true }));
    assert.equal(d.choose, true); assert.match(d.note, /Neither org is production/);
    // the shared reader says the edition and the trial date
    const demoOrgs = DEMO.orgs.map((x) => orgKind(x));
    assert.deepEqual(demoOrgs, ["production", "sandbox", "sandbox"]);
  });

  // ---------- the page, the sample and the registration ----------

  await test("go-live: the tool is registered in the list, the feedback list and both issue forms", () => {
    const t = TOOLS.find((x) => x.id === "go-live-check");
    assert.ok(t, "in tool-list.js");
    assert.equal(t.title, "Did everything reach production?");
    assert.ok(!("group" in t), "a main tool");
    assert.equal(FEEDBACK_TOOLS.golive, "Did everything reach production? (extension)");
    for (const f of ["bug.yml", "enhancement.yml"]) assert.ok(read(ext("..", ".github", "ISSUE_TEMPLATE", f)).includes("- Did everything reach production? (extension)"), f);
    for (const f of ["go-live-check.html", "go-live-check.js", "go-live-check-read.js", "go-live-check-logic.js", "go-live-check-run.js", "go-live-check.css"]) assert.ok(readdirSync(ext("tools", "go-live-check")).includes(f), f);
  });

  await test("go-live: the demo sample is made up (no real Ids, hosts or names) and has the planted kinds", () => {
    const text = read(ext("samples", "go_live_check_demo.json"));
    for (const o of DEMO.orgs) {
      assert.match(o.id, /^00DDEMO/);
      assert.match(o.host, /\.example\.com$/);
      assert.match(o.name, /^Example /);
    }
    assert.equal(DEMO.orgs.length, 3);
    assert.equal(PROD.isSandbox, false);
    assert.equal(SBX.isSandbox, true);
    assert.ok(Object.values(PARTNER.facts.lists).some((l) => l.status === "failed"), "one list that cannot be read");
  });

  await test("go-live: the code only reads: no POST, no PATCH, no storage, no HTML strings, no import from another tool", () => {
    for (const f of ["go-live-check.js", "go-live-check-read.js", "go-live-check-logic.js", "go-live-check-run.js"]) {
      const t = read(ext("tools", "go-live-check", f));
      assert.ok(!/\bDELETE\b/.test(t), `${f} contains DELETE`);
      for (const bad of ["method:", "POST", "PATCH", "PUT ", "innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "chrome.storage", "sessionStorage", "XMLHttpRequest", "eval(", "document.write"]) {
        assert.ok(!t.includes(bad), `${f} contains ${bad}`);
      }
      assert.ok(!/from "\.\.\/(?!\.\.\/shared)/.test(t), `${f} imports from another tool`);
    }
    for (const f of ["orgs-logic.js", "orgs-read.js"]) {
      const t = read(ext("shared", f));
      for (const bad of ["method:", "POST", "PATCH", "innerHTML", "localStorage", "chrome.storage"]) assert.ok(!t.includes(bad), `${f} contains ${bad}`);
    }
    const manifest = JSON.parse(read(ext("manifest.json")));
    assert.deepEqual([...manifest.permissions].sort(), ["cookies", "storage", "tabs"], "no new extension permission");
  });

  await test("go-live: the page says plainly what it does not compare, and every kind has a title and a 'what to do'", () => {
    const joined = NOT_COMPARED.join("\n");
    assert.match(joined, /inside of a flow or a validation rule/);
    assert.match(joined, /only in the "to" org/);
    assert.match(joined, /Standard fields/);
    const r = cmp(SBX, PROD);
    for (const row of allRows(r)) {
      assert.ok(row.problem.length > 20 && row.fix.length > 20, row.id);
      assert.ok(row.problem.includes("Example Sandbox") || row.problem.includes("Example Production"), "names the orgs");
      assert.ok(!/\b(null|undefined|NaN)\b/.test(row.problem + row.fix), row.id);
    }
    assert.equal(KINDS.length, 5);
  });

  await test("go-live: ruleRow and fieldRow build the key from object and name, with the namespace, lowercase", () => {
    assert.equal(ruleRow({ ValidationName: "Chk", NamespacePrefix: "ns", EntityDefinition: { QualifiedApiName: "Account", Label: "Account" }, Active: true }).key, "account.ns__chk");
    assert.equal(fieldRow({ DeveloperName: "Score", NamespacePrefix: "ns", EntityDefinition: { QualifiedApiName: "Account" } }).apiName, "ns__Score__c");
    assert.equal(fieldRow({ DeveloperName: "Score", EntityDefinition: null }).unknownObject, true);
  });

  // ======================================================================================================
  // Fix round: missing objects as one row, groups, search, names for unnamed objects, could-not-be-checked rows,
  // reading while the slow list goes on, changing the org during a read, wording, scheduled jobs.
  // ======================================================================================================

  const A_ORG = { id: "00DAAAAAAAAAAAA", name: "Alpha", host: "alpha.example.com", isSandbox: true, edition: "Enterprise Edition", trial: false };
  const B_ORG = { id: "00DBBBBBBBBBBBB", name: "Bravo", host: "bravo.example.com", isSandbox: false, edition: "Enterprise Edition", trial: false };
  const okL = (rows, extra = {}) => ({ status: "ok", rows, ...extra });
  /** Facts built by hand for the pure comparison. */
  const mkFacts = ({ flows = [], rules = [], jobs = [], fields = [], access = [], objects = [], jobsExcluded, prefixes } = {}) => ({
    versionListFailed: false,
    lists: {
      flows: okL(flows), rules: okL(rules), jobs: okL(jobs, jobsExcluded ? { excluded: jobsExcluded } : {}), fields: okL(fields), access: okL(access), objects: okL(objects, prefixes ? { prefixes } : {}),
    },
  });
  const F = (object, dev, over = {}) => fieldRow({ DeveloperName: dev, NamespacePrefix: over.ns || null, ManageableState: over.managed ? "installed" : "unmanaged", EntityDefinition: object ? { QualifiedApiName: object, Label: over.label || object } : null });

  await test("go-live: a missing object is ONE row with its custom fields folded under it; both numbers are said plainly, in the verdict, the card line and the file", () => {
    const from = mkFacts({
      fields: [F("Gone__c", "A"), F("Gone__c", "B"), F("Gone__c", "C"), F("Account", "Single"), F("Account", "Kept")],
      objects: ["account", "gone__c"],
    });
    const to = mkFacts({ fields: [F("Account", "Kept")], objects: ["account"] });
    const r = compareOrgs(from, to, { fromOrg: A_ORG, toOrg: B_ORG });
    const k = byKind(r, "fieldsMissing");
    assert.deepEqual(k.rows.map((x) => x.id).sort(), ["fieldsMissing|account.single__c", "fieldsMissing|object:gone__c"], "3 fields of a missing object are not 3 rows");
    const o = k.rows.find((x) => x.code === "objectMissing");
    assert.equal(o.fieldCount, 3);
    assert.deepEqual(o.fieldNames, ["A__c", "B__c", "C__c"]);
    assert.equal(o.api, "Gone__c");
    assert.match(o.problem, /The object Gone__c is in Alpha, but not in Bravo\. It has 3 custom fields in Alpha/);
    assert.deepEqual(missingSummary(k.rows), { objects: 1, objectFields: 3, fields: 1 });
    assert.equal(kindLine(k, kindCounts(r).fieldsMissing), "1 whole object missing (with 3 custom fields) and 1 single custom field missing");
    const v = verdict(r);
    assert.equal(v.text, "1 whole object and 1 custom field are missing or switched off in Bravo.");
    assert.ok(v.lines.includes("1 whole object is missing in Bravo. It has 3 custom fields in all (listed under each object)."), v.lines.join("|"));
    const lines = csvRows(r, new Set());
    const orow = lines.find((l) => l[3] === "Gone__c");
    assert.equal(orow[9], "A__c; B__c; C__c", "the file has the folded names");
    assert.match(orow[1], /Object Gone__c \(missing as a whole, 3 custom fields\)/);
    assert.equal(lines.filter((l) => l[0] !== "Note").length - 1, 2, "two data rows");
    assert.ok(lines.some((l) => l[0] === "Note" && /1 whole object missing \(with 3 custom fields, listed under the object\) and 1 single custom field missing from objects that exist in Bravo/.test(l[1])));
  });

  await test("go-live: with the object list unreadable the page does not claim a whole object is missing, and says what is lost", () => {
    const from = mkFacts({ fields: [F("Gone__c", "A"), F("Gone__c", "B"), F("Account", "Single")], objects: ["account", "gone__c"] });
    const to = mkFacts({ fields: [], objects: [] });
    to.lists.objects = { status: "failed", rows: [], reason: "No.", raw: "x" };
    const r = compareOrgs(from, to, { fromOrg: A_ORG, toOrg: B_ORG });
    const k = byKind(r, "fieldsMissing");
    assert.equal(k.state, "compared");
    assert.ok(k.rows.every((x) => x.code === "missing"), "listed one by one, no 'whole object' claim");
    assert.equal(k.rows.length, 3);
    assert.ok(r.notes.some((n) => /The list of objects could not be read in Bravo\. What is lost: the page cannot say that a whole object is missing/.test(n)), r.notes.join("|"));
    assert.ok(r.notes.some((n) => /could not be used in Bravo, so the page cannot say which of the 3 missing custom fields/.test(n)));
  });

  await test("go-live: a field of an object that 'to' has (by its fields) is a single field, even when the object list does not show the object", () => {
    const from = mkFacts({ fields: [F("Hidden_Obj", "X"), F("Hidden_Obj", "Y")], objects: [] });
    const to = mkFacts({ fields: [F("Hidden_Obj", "X")], objects: [] });
    const r = compareOrgs(from, to, { fromOrg: A_ORG, toOrg: B_ORG });
    assert.deepEqual(byKind(r, "fieldsMissing").rows.map((x) => x.id), ["fieldsMissing|hidden_obj.y__c"]);
  });

  // ---------- groups, hiding a group, search ----------

  const groupedResult = () => {
    const from = mkFacts({
      fields: [
        F("Big__c", "A"), F("Big__c", "B"), F("Big__c", "C"), F("Big__c", "D"), F("Big__c", "E"),
        F("acme__Thing__c", "acme__One", { ns: "acme", managed: true }), F("acme__Thing__c", "acme__Two", { ns: "acme", managed: true }),
        F("Account", "Plain1", { label: "Account" }), F("Account", "Plain2", { label: "Account" }), F("Account", "acme__Rating", { ns: "acme", managed: true }),
        F("Contact", "Solo"), F("Contact", "Kept"), F("Lead", "Other", { ns: "zeta", managed: true }),
      ],
      objects: ["account", "contact", "lead", "big__c", "acme__thing__c"],
    });
    const to = mkFacts({ fields: [F("Contact", "Kept"), F("Account", "Anchor"), F("Lead", "Anchor")], objects: ["account", "contact", "lead"] });
    return compareOrgs(from, to, { fromOrg: A_ORG, toOrg: B_ORG });
  };

  await test("go-live: missing fields and objects are grouped by object, installed-package items by namespace, whole objects first", () => {
    const r = groupedResult();
    const k = byKind(r, "fieldsMissing");
    const groups = groupRows(k.rows);
    assert.deepEqual(groups.map((g) => g.title), ["Objects that are missing as a whole", "Account", "Contact", "Installed package acme", "Installed package zeta"]);
    assert.deepEqual(groups[0].rows.map((x) => x.api), ["Big__c"], "the whole object is a row of its own");
    assert.deepEqual(groups[1].rows.map((x) => x.api).sort(), ["Plain1__c", "Plain2__c"]);
    const acme = groups.find((g) => g.title === "Installed package acme");
    assert.deepEqual(acme.rows.map((x) => x.id).sort(), ["fieldsMissing|account.acme__rating__c", "fieldsMissing|object:acme__thing__c"], "a package object and a package field of a standard object share the package group");
    assert.equal(groupRows(byKind(r, "flows").rows).length <= 1 && !groupRows(byKind(r, "flows").rows)[0]?.title, true, "flows have no groups");
  });

  await test("go-live: hiding a whole group hides all its rows; counts, 'hidden' and the file stay in step; a group can be brought back", () => {
    const r = groupedResult();
    const k = byKind(r, "fieldsMissing");
    const ids = groupRowIds(k, "pkg:acme");
    assert.equal(ids.length, 2);
    const hidden = new Set(ids);
    const c = kindCounts(r, hidden).fieldsMissing;
    assert.deepEqual([c.total, c.shown, c.hidden], [k.rows.length, k.rows.length - 2, 2]);
    assert.equal(shownRows(r, hidden).length, allRows(r).length - 2);
    assert.ok(verdict(r, hidden).lines.includes("2 differences hidden by you are not counted."));
    const lines = csvRows(r, hidden);
    assert.equal(lines.filter((l) => l[0] !== "Note").length - 1, allRows(r).length - 2, "the file has exactly the shown rows");
    assert.ok(!lines.some((l) => /acme/.test(l[3])), "no hidden row in the file");
    assert.ok(lines.some((l) => l[0] === "Note" && /2 differences hidden/.test(l[1])));
    assert.deepEqual(hiddenGroups(r, hidden), [{ kind: "fieldsMissing", kindTitle: "Custom fields that are missing", groupId: "pkg:acme", title: "Installed package acme", hidden: 2, total: 2 }]);
    assert.match(kindLine(k, c, hidden), /1 whole object missing \(with 5 custom fields\) and 4 single custom fields missing, 2 hidden/, "the card line counts what is shown");
    for (const id of ids) hidden.delete(id);
    assert.equal(hiddenGroups(r, hidden).length, 0);
    assert.equal(shownRows(r, hidden).length, allRows(r).length);
    // hiding a group never hides a row of another group
    assert.ok(groupRowIds(k, "obj:account").every((id) => !ids.includes(id)));
  });

  await test("go-live: the search finds a name, an API name, an object, a package, or a field folded under an object; every word must match", () => {
    const r = groupedResult();
    const rows = byKind(r, "fieldsMissing").rows;
    const find = (q) => rows.filter((x) => rowMatches(x, q)).map((x) => x.id).sort();
    assert.deepEqual(find("big__c"), ["fieldsMissing|object:big__c"]);
    assert.deepEqual(find("d__c"), ["fieldsMissing|object:big__c"], "a custom field under the object is searched too");
    assert.deepEqual(find("ACME"), ["fieldsMissing|account.acme__rating__c", "fieldsMissing|object:acme__thing__c"], "not case sensitive; the package namespace is searched");
    assert.deepEqual(find("account plain1"), ["fieldsMissing|account.plain1__c"], "every word");
    assert.deepEqual(find("installed package zeta"), ["fieldsMissing|lead.zeta__other__c"], "the group title is searched");
    assert.equal(find("").length, rows.length);
    assert.equal(find("zzzz-nothing").length, 0);
  });

  await test("go-live: installed-package items say install or upgrade the package (namespace named), never deploy; the rest say deploy", () => {
    const from = mkFacts({
      flows: [flowRow({ apiName: "Renewal", namespace: "acme", label: "Renewal", isActive: true, managed: true }), flowRow({ apiName: "Mine", namespace: "", label: "Mine", isActive: true, managed: false })],
      rules: [ruleRow({ ValidationName: "Chk", NamespacePrefix: "acme", ManageableState: "installed", Active: true, EntityDefinition: { QualifiedApiName: "Account", Label: "Account" } }),
        ruleRow({ ValidationName: "Own", Active: true, EntityDefinition: { QualifiedApiName: "Account", Label: "Account" } })],
      fields: [F("Account", "acme__Score", { ns: "acme", managed: true }), F("Account", "Mine"), F("acme__Obj__c", "acme__F", { ns: "acme", managed: true }), F("Anchor", "A")],
      objects: ["account", "acme__obj__c", "anchor"],
    });
    const to = mkFacts({ fields: [F("Anchor", "A")], objects: ["account", "anchor"] });
    const r = compareOrgs(from, to, { fromOrg: A_ORG, toOrg: B_ORG });
    const rows = allRows(r);
    const managedRows = rows.filter((x) => x.tags.includes("From an installed package"));
    assert.deepEqual(managedRows.map((x) => x.id).sort(), ["fieldsMissing|account.acme__score__c", "fieldsMissing|object:acme__obj__c", "flows|acme__renewal", "rules|account.acme__chk"]);
    for (const x of managedRows) {
      assert.match(x.fix, /Install or upgrade the installed package "acme" in Bravo/, x.id);
      assert.ok(!/\bDeploy\b/.test(x.fix), `${x.id}: ${x.fix}`);
    }
    for (const x of rows.filter((y) => !y.tags.length)) assert.match(x.fix, /Deploy/, x.id);
  });

  await test("go-live: validation rules switched off in 'from' are left out like flows that are not active there, and both are counted", () => {
    const rule = (name, active) => ruleRow({ ValidationName: name, Active: active, EntityDefinition: { QualifiedApiName: "Account", Label: "Account" } });
    const flow = (name, active) => flowRow({ apiName: name, label: name, isActive: active, managed: false });
    const from = mkFacts({ rules: [rule("On_Missing", true), rule("Off_Missing", false), rule("Off_Both", false)], flows: [flow("On_F", true), flow("Off_F", false)] });
    const to = mkFacts({ rules: [rule("Off_Both", false)], flows: [] });
    const r = compareOrgs(from, to, { fromOrg: A_ORG, toOrg: B_ORG });
    assert.deepEqual(byKind(r, "rules").rows.map((x) => x.id), ["rules|account.on_missing"], "a rule that is off in from and missing in to is not listed");
    assert.deepEqual(byKind(r, "flows").rows.map((x) => x.id), ["flows|on_f"]);
    assert.ok(r.notes.some((n) => /Validation rules not compared because they are switched off in Alpha: 2 of 3/.test(n)), r.notes.join("|"));
    assert.ok(r.notes.some((n) => /Flows not compared because they are not active in Alpha.*: 1 of 2/.test(n)));
    assert.ok(NOT_COMPARED.some((t) => /Flows and validation rules that are not active/.test(t)));
    assert.ok(!byKind(r, "rules").rows[0].problem.includes("switched off in Alpha too"));
  });

  // ---------- objects Salesforce gives no name: not looked for, not compared ----------

  await test("go-live: no request looks for the names of unnamed objects (one read for the field list, nothing per object); their fields are counted, not compared", async () => {
    const unnamed = (i) => cf("", `Opt_${i}`, { id: `00N00000000000${i}` });
    const mk = (extra = []) => fakeOrg({ fields: [cf("Account", "Region"), unnamed(1), unnamed(2), unnamed(3), ...extra], access: [], objects: ["Account"], pageSize: 2 });
    const from = mk();
    const to = fakeOrg({ fields: [cf("Account", "Region")], access: [], objects: ["Account"] });
    const [f, t] = await Promise.all([readOrgFacts(from.api), readOrgFacts(to.api)]);
    const decoded = from.log.map((u) => decodeURIComponent(u));
    assert.ok(!decoded.some((u) => /FullName|TableEnumOrId|WHERE Id =/.test(u)), "no per-object request and no Id read");
    assert.equal(decoded.filter((u) => /FROM CustomField/.test(u) && /query\/\?q=/.test(u)).length, 1, "one query for the field list (the rest are its pages)");
    assert.equal(f.lists.fields.status, "ok");
    assert.equal(f.lists.fields.nameLookup, undefined);
    assert.equal(f.lists.fields.rows.filter((x) => x.unknownObject).length, 3);
    const r = compareOrgs(f, t, { fromOrg: A_ORG, toOrg: B_ORG });
    assert.deepEqual(r.fieldsNotCompared, { n: 3, total: 4, who: "Alpha" });
    assert.deepEqual(byKind(r, "fieldsMissing").rows, [], "nothing is matched or listed for them");
    const v = verdict(r);
    assert.equal(v.level, "warn", "never an all-clear");
    assert.ok(v.lines.includes(unnamedFieldsText(3)));
    assert.ok(csvRows(r, new Set()).some((l) => l[0] === "Note" && l[1] === unnamedFieldsText(3)));
  });

  await test("go-live: the code has no step that names unnamed objects (no per-object FullName read, no TableEnumOrId, no viaFullName)", () => {
    for (const f of ["go-live-check.js", "go-live-check-read.js", "go-live-check-logic.js", "go-live-check-run.js"]) {
      const t = read(ext("tools", "go-live-check", f)).replace(/\/\/.*$/gm, "");
      for (const bad of ["FullName", "TableEnumOrId", "viaFullName", "nameUnnamedObjects", "nameFieldRow", "nameLookup", "WHERE Id"]) assert.ok(!t.includes(bad), `${f} still has ${bad}`);
    }
  });

  // ---------- reading: each kind as soon as it is read ----------

  await test("go-live: while lists are still coming, the kinds that need them are 'reading', no row is invented, and the verdict is never an all-clear", () => {
    const f = mkFacts({ flows: [flowRow({ apiName: "Only_From", label: "x", isActive: true, managed: false })] });
    delete f.lists.rules; delete f.lists.jobs; delete f.lists.fields; delete f.lists.access; delete f.lists.objects;
    const t = clone(f); t.lists.flows.rows = [];
    const r = compareOrgs(f, t, { fromOrg: A_ORG, toOrg: B_ORG, reading: true, permissionPending: true });
    assert.deepEqual(r.kinds.map((k) => k.state), ["compared", "reading", "reading", "reading", "reading"]);
    assert.equal(r.reading, true);
    assert.deepEqual(byKind(r, "flows").rows.map((x) => x.id), ["flows|only_from"], "the flows are shown already");
    for (const id of ["rules", "jobs", "fieldsMissing", "fieldsAccess"]) assert.equal(byKind(r, id).rows.length, 0);
    const v = verdict(r);
    assert.equal(v.level, "bad");
    assert.match(v.text, /^1 flow is missing or switched off in Bravo so far\./);
    assert.match(v.text, /Still being read: validation rules, scheduled jobs, custom fields that are missing, custom fields nobody can read/);
    assert.match(v.text, /not final yet, and it is not an all-clear/);
    // nothing found yet: still not an all-clear
    const half = () => { const x = mkFacts({ flows: [] }); delete x.lists.rules; delete x.lists.fields; return x; };
    const none = compareOrgs(half(), half(), { fromOrg: A_ORG, toOrg: B_ORG, reading: true });
    const v2 = verdict(none);
    assert.equal(v2.level, "warn");
    assert.match(v2.text, /No difference was found so far.*This is not an all-clear/);
    assert.ok(csvRows(none, new Set()).some((l) => /THIS LIST IS PARTIAL.*still being read/.test(l[1])));
    // once reading is over, a list that never arrived is "not read", not "reading"
    const done = compareOrgs(f, t, { fromOrg: A_ORG, toOrg: B_ORG, reading: false });
    assert.equal(byKind(done, "rules").state, "notCompared");
    // failed list + pending list: the failure wins
    const g = clone(f); g.lists.rules = { status: "failed", rows: [], reason: "No." };
    assert.equal(byKind(compareOrgs(g, t, { fromOrg: A_ORG, toOrg: B_ORG, reading: true }), "rules").state, "notCompared");
    assert.match(kindLine({ state: "reading" }, {}), /Still reading/);
  });

  const sandboxFlows = [fl("Flow_One", "One", true), fl("Flow_Two", "Two", true)];
  const mkLive = (over = {}) => ({
    flows: sandboxFlows, rules: [vr("Account", "Rule_One", true)], jobs: [cj("Nightly", "7", "WAITING")],
    fields: [cf("Account", "Region"), cf("Account", "Extra")], access: [fp("Account.Region__c"), fp("Account.Extra__c")], objects: ["Account"],
    describes: { Account: [{ name: "Region__c", permissionable: true }, { name: "Extra__c", permissionable: true }] }, pageSize: 50, ...over,
  });
  const liveRun = (fromO, toO, run, extra = {}) => runComparison({
    fromOrg: A_ORG, toOrg: B_ORG,
    read: { from: (o) => readOrgFacts(fromO.api, o), to: (o) => readOrgFacts(toO.api, o) },
    readPermissions: (c, o) => readPermissionable(toO.api, c, o), readLabels: (rows, o) => readFieldLabels(fromO.api, rows, o),
    shouldStop: () => run.guard.shouldStop(run.n), isCurrent: () => run.guard.isCurrent(run.n),
    onUpdate: (r, info) => run.updates.push({ r, ...info, at: run.log?.length }), onProgress: () => {}, ...extra,
  });
  const newRun = () => { const guard = createRunGuard(); return { guard, n: guard.begin(), updates: [] }; };
  const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));
  /** Wait until a condition is true, looking again every millisecond. Nothing here depends on how fast the machine is: it ends when the
   *  thing the test needs has happened (the long limit only stops a test that can never get there). */
  const waitFor = async (cond, what, limitMs = 20000) => {
    const t0 = Date.now();
    while (!cond()) {
      if (Date.now() - t0 > limitMs) throw new Error(`gave up waiting for ${what}`);
      await tick(1);
    }
  };
  /** Every list of both orgs that is not held back has been read: 6 lists per org, the held field access list of each org is the only one missing. */
  const allButAccess = (run) => () => run.updates.length >= 10;

  await test("go-live: each kind is shown as soon as it is read while the field access read goes on; the access kind says 'reading'", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const from = fakeOrg(mkLive({ hold: { FieldPermissions: gate } }));
    const to = fakeOrg(mkLive({ flows: [sandboxFlows[0]], access: [fp("Account.Region__c")], hold: { FieldPermissions: gate } }));
    const run = newRun();
    const p = liveRun(from, to, run);
    await waitFor(allButAccess(run), "every list but the field access ones");
    assert.ok(run.updates.length >= 4, `kinds were shown while the slow list was still read: ${run.updates.length} updates`);
    const mid = run.updates.at(-1);
    assert.equal(mid.finished, false);
    assert.equal(byKind(mid.r, "flows").state, "compared");
    assert.deepEqual(byKind(mid.r, "flows").rows.map((x) => x.id), ["flows|flow_two"], "the flows result is there before the access list is");
    assert.equal(byKind(mid.r, "rules").state, "compared");
    assert.equal(byKind(mid.r, "fieldsMissing").state, "compared", "the missing fields do not wait for the field access list");
    assert.equal(byKind(mid.r, "fieldsAccess").state, "reading");
    assert.equal(mid.r.reading, true);
    const vMid = verdict(mid.r);
    assert.match(vMid.text, /^1 flow is missing or switched off in Bravo so far\./);
    assert.match(vMid.text, /Still being read: custom fields nobody can read/);
    assert.match(vMid.text, /not an all-clear/);
    assert.ok(run.updates.every((u) => !u.finished), "nothing is finished while the field access list is held back");
    release();
    const done = await p;
    const last = run.updates.at(-1);
    assert.equal(last.finished, true);
    assert.equal(byKind(done.result, "fieldsAccess").state, "compared");
    assert.deepEqual(byKind(done.result, "fieldsAccess").rows.map((x) => x.id), ["fieldsAccess|account.extra__c"]);
    assert.equal(done.result.reading, false);
    assert.ok(run.updates.filter((u) => u.finished).every((u) => !u.r.reading && u.r.kinds.every((k) => k.state !== "reading")), "an update marked finished has no kind still being read");
  });

  await test("go-live: when nothing is found yet and the slow list is still read, the page never says everything arrived", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const o = () => fakeOrg(mkLive({ hold: { FieldPermissions: gate } }));
    const run = newRun();
    const p = liveRun(o(), o(), run);
    await waitFor(allButAccess(run), "every list but the field access ones");
    const mid = run.updates.at(-1);
    assert.deepEqual(allRows(mid.r), []);
    const v = verdict(mid.r);
    assert.equal(v.level, "warn");
    assert.ok(!/Everything this page compares/.test(v.text));
    release();
    const done = await p;
    assert.equal(verdict(done.result).level, "good", "same orgs, everything read: now it may say so");
  });

  // ---------- changing the org during a read ----------

  await test("go-live: a change during a read stops the old reads at once; nothing is written to the page afterwards; a new compare waits for the old one to end", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const from = fakeOrg(mkLive({ hold: { FieldPermissions: gate }, pageSize: 1, delay: 2 }));
    const to = fakeOrg(mkLive({ hold: { FieldPermissions: gate }, pageSize: 1, delay: 2 }));
    const run = newRun();
    const p1 = run.guard.track(liveRun(from, to, run));
    await waitFor(allButAccess(run), "every list but the field access ones"); // only the two held requests are left: nothing else is in flight
    const before = run.updates.length;
    assert.ok(before >= 10);
    run.guard.cancel(); // the person picked another org or swapped
    const callsAtCancel = from.log.length + to.log.length;
    release();
    await run.guard.idle();
    await p1;
    assert.equal(run.updates.length, before, "no update after the change");
    assert.equal(run.guard.isCurrent(run.n), false);
    assert.ok(from.log.length + to.log.length - callsAtCancel <= 8, `the old reads stopped (${from.log.length + to.log.length - callsAtCancel} more requests)`);
    assert.equal(from.stats.inflight + to.stats.inflight, 0, "no old request is still going");
    // a new compare starts only after the old one has ended
    const order = [];
    const g2 = createRunGuard();
    const n1 = g2.begin();
    let slowDone = false;
    g2.track(new Promise((r) => setTimeout(() => { slowDone = true; order.push("old ended"); r(); }, 30)));
    const n2 = g2.begin();
    assert.equal(g2.isCurrent(n1), false);
    assert.equal(g2.shouldStop(n1), true);
    assert.equal(g2.shouldStop(n2), false);
    await g2.idle();
    order.push("new starts");
    assert.equal(slowDone, true);
    assert.deepEqual(order, ["old ended", "new starts"]);
    // Stop is for the current run only and begin() clears it
    g2.stop();
    assert.equal(g2.shouldStop(n2), true);
    const n3 = g2.begin();
    assert.equal(g2.shouldStop(n3), false);
    g2.cancel();
    assert.equal(g2.shouldStop(n3), true);
  });

  await test("go-live: Stop ends the run with partial lists and says it was stopped; nothing is a difference from a partial list", async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const from = fakeOrg(mkLive({ pageSize: 1, hold: { FieldPermissions: gate } }));
    const to = fakeOrg(mkLive({ pageSize: 1, hold: { FieldPermissions: gate } }));
    const run = newRun();
    const p = liveRun(from, to, run);
    await waitFor(allButAccess(run), "every list but the field access ones"); // the field access reads wait at their first page: Stop comes before it
    run.guard.stop();
    release();
    const done = await p;
    const last = run.updates.at(-1);
    assert.equal(last.finished, true);
    assert.equal(last.stopped, true);
    assert.ok(done.result.kinds.some((k) => k.state === "notCompared" || k.state === "partial"), "something was not compared");
    assert.notEqual(verdict(done.result).level, "good");
  });

  await test("go-live: the page cancels everything on a change of org or direction, and keeps the buttons and the read table in step", () => {
    const page = read(ext("tools", "go-live-check", "go-live-check.js"));
    const fn = (name) => { const i = page.indexOf(`function ${name}(`); return page.slice(i, page.indexOf("\n}\n", i)); };
    const cancel = fn("cancelRun");
    for (const needle of ["guard.cancel()", "state.running = false", '$("#stop").hidden = true', '$("#swap").disabled = false', '$("#readGrid").hidden = true', '$("#readGrid").replaceChildren()', '$("#runStatus").textContent = ""', "state.result = null", '$("#results").hidden = true', "state.hidden = new Set()", "state.prog = { from: {}, to: {} }"]) {
      assert.ok(cancel.includes(needle), `cancelRun does ${needle}`);
    }
    assert.ok(fn("chooseOrg").includes("cancelRun()"), "choosing another org cancels");
    assert.ok(page.slice(page.indexOf('$("#swap").addEventListener')).split("\n").slice(0, 6).join("\n").includes("cancelRun()"), "Swap cancels");
    assert.ok(!/\$\("#swap"\)\.disabled = true/.test(page), "Swap is never left disabled");
    const run = fn("runCompare");
    assert.ok(run.includes("guard.begin()") && run.includes("guard.idle()") && run.includes("guard.track(work)"), "a new compare begins a new run and waits for the old one");
    assert.ok(run.includes("guard.isCurrent(run)"), "only the current run writes to the page");
    assert.ok(!/state\.stop\b/.test(page), "the old shared stop flag is gone");
  });

  await test("go-live: Hide, Bring back and Hide group keep the keyboard focus on a sensible place, and the page has the search box", () => {
    const page = read(ext("tools", "go-live-check", "go-live-check.js"));
    for (const name of ["hideRows", "unhideRow", "unhideGroup"]) {
      const i = page.indexOf(`function ${name}(`);
      const body = page.slice(i, page.indexOf("\n}\n", i));
      assert.ok(/focus\(|refocus\(/.test(body), `${name} sets the focus`);
    }
    assert.ok(page.includes("data-hide-id") && page.includes("data-unhide-id") && page.includes("data-hide-group"));
    assert.ok(/\$\("#unhideAll"\)\.addEventListener\("click", \(\) => \{[^}]*\.focus\(\)/.test(page), "Bring all back sets the focus");
    const html = read(ext("tools", "go-live-check", "go-live-check.html"));
    assert.ok(html.includes('id="search"') && html.includes('type="search"') && html.includes('for="search"'));
    assert.ok(html.includes('id="verdict" tabindex="-1"'), "the verdict can take the focus");
    const css = read(ext("tools", "go-live-check", "go-live-check.css"));
    assert.ok(/@media \(max-width: 640px\)[\s\S]*display: block[\s\S]*attr\(data-label\)/.test(css), "rows become cards in a narrow window");
    assert.ok(page.includes('"data-label": "What to do"'), "every cell has its label for the narrow layout");
  });

  await test("go-live: intro is one sentence with a closed fold, no B badge, command headings, short footer, shared org line", () => {
    const html = read(ext("tools", "go-live-check", "go-live-check.html"));
    const js = read(ext("tools", "go-live-check", "go-live-check.js"));
    assert.ok(html.includes("<p>Open both orgs in this browser, each in its own tab and signed in, then pick the other one here.</p>"));
    assert.ok(/<details class="how">\s*<summary>How this works<\/summary>/.test(html), "a closed How this works fold");
    assert.ok(!/<details class="how" open/.test(html));
    assert.ok(!/API name, not Id/.test(html), "no developer words");
    assert.ok(!/class="side b"/.test(html) && !/>B<\/span>/.test(html), "no B badge");
    assert.ok(html.includes('for="orgB">The other org</label>'));
    assert.ok(html.includes(">1. Pick the other org<") && html.includes(">2. Confirm From and To<"));
    assert.ok(!html.includes("Check the direction"));
    assert.ok(html.includes('<p class="footer">Read-only: nothing in Salesforce is changed.</p>'));
    assert.ok(js.includes('from "../../shared/org-line.js"') && js.includes("showDemoOrg($(\"#org\"))") && js.includes("showOrg($(\"#org\"), { org: o, host, dev: DEV })"));
    assert.ok(!js.includes('text: "DEMO"'), "no page-own demo badge");
  });

  // ---------- scheduled jobs: what each left-out group is ----------

  await test("go-live: left-out scheduled jobs are named only where the look of the name proves it; everything else is 'other scheduled jobs whose names cannot be matched'", () => {
    assert.equal(jobNameShape("39f1f946-2045-4a0e-9a3b-0123456789ab"), "uuid");
    assert.equal(jobNameShape("01ZAA000000AbCdEFG"), "id:01Z");
    assert.equal(jobNameShape("flow_301AA00000x9bLzYAI_9"), "flowid");
    assert.equal(jobNameShape("OmnistudioCronJob"), "plain");
    assert.equal(jobNameShape(" "), "blank");
    assert.equal(jobGroupKey("OmnistudioCronJob"), "other");
    assert.equal(jobGroupKey(""), "other");
    assert.equal(jobExclusion("flow_301AA00000x9bLzYAI_9", "7"), "name");
    const { rows, excluded } = jobRows([
      cj("Nightly Cleanup", "7", "WAITING"),
      cj("OmnistudioCronJob", "5", "WAITING"), cj("Snapshot Nightly", "5", "WAITING"), cj("flow_301AA00000x9bLzYAI_9", "6", "WAITING"), cj("plain flow job", "6", "WAITING"),
      cj("01ZAA000000AbCdEFG", "3", "WAITING"), cj("39f1f946-2045-4a0e-9a3b-0123456789ab", "A", "COMPLETE"),
    ]);
    assert.equal(rows.length, 1);
    assert.deepEqual(excluded, { type: 6, name: 0, total: 6, groups: { other: 3, flowid: 1, "id:01Z": 1, uuid: 1 } });
    assert.equal(jobGroupWords("other", 3), "3 other scheduled jobs whose names cannot be matched between orgs");
    assert.equal(jobGroupWords("other", 1), "1 other scheduled job whose name cannot be matched between orgs");
    assert.equal(jobGroupWords("id:01Z", 2, { "01Z": "Dashboard" }), "2 named by the Id of a Dashboard");
    assert.equal(jobGroupWords("id:0Fa", 2, {}), "2 named by a record Id (starting 0Fa)", "an Id whose prefix is not in the org's own list is not named");
    const f = mkFacts({ jobs: rows, jobsExcluded: excluded, prefixes: { "01Z": "Dashboard" } });
    const r = compareOrgs(f, clone(f), { fromOrg: A_ORG, toOrg: B_ORG });
    const note = r.notes.find((n) => /^Scheduled jobs not compared: 6 in Alpha and 6 in Bravo/.test(n));
    assert.ok(note, r.notes.join("|"));
    assert.match(note, /In Alpha: 1 with a name like flow_<Id>_<number>.*1 named by the Id of a Dashboard.*1 with a generated name.*3 other scheduled jobs whose names cannot be matched between orgs/);
    assert.ok(!/dashboard refreshes/.test(note));
    const everything = note + NOT_COMPARED.join("|");
    for (const bad of [/reporting snapshot/i, /set up by Salesforce/i, /installed packages\./i]) assert.ok(!bad.test(everything), `unproven claim ${bad}`);
    // the old sample shape (counts only) still reads: the whole count is "other"
    const old = mkFacts({ jobs: [], jobsExcluded: { type: 2, name: 1, total: 3 } });
    const r2 = compareOrgs(old, clone(old), { fromOrg: A_ORG, toOrg: B_ORG });
    assert.match(r2.notes.join("|"), /3 other scheduled jobs whose names cannot be matched between orgs/);
  });

  await test("go-live: a failed objects list makes the jobs note still work (the prefixes are only for wording)", () => {
    const f = mkFacts({ jobs: [], jobsExcluded: { type: 0, name: 1, total: 1, groups: { "id:01Z": 1 } } });
    f.lists.objects = { status: "failed", rows: [], reason: "No." };
    const r = compareOrgs(f, clone(f), { fromOrg: A_ORG, toOrg: B_ORG });
    assert.match(r.notes.join("|"), /1 named by a record Id \(starting 01Z\)/);
  });

  // ---------- org type (Production badge) ----------

  await test("go-live: readOrg reports the edition and the trial flag, and falls back to the short query when the trial date cannot be read", async () => {
    const { readOrg } = await import("../shared/sfread.js");
    const mk = (rows, failFirst = false) => ({ query: async (q) => { if (failFirst && /TrialExpirationDate/.test(q)) throw new Error("no such column"); return { records: rows }; } });
    const prod = await readOrg(mk([{ Id: "00DX", Name: "N", IsSandbox: false, OrganizationType: "Enterprise Edition", TrialExpirationDate: null }]), "h");
    assert.deepEqual([prod.isSandbox, prod.edition, prod.trial], [false, "Enterprise Edition", false]);
    assert.equal(orgKind(prod), "production");
    const scratch = await readOrg(mk([{ Id: "00DX", Name: "N", IsSandbox: false, OrganizationType: "Developer Edition", TrialExpirationDate: "2026-12-31T00:00:00.000+0000" }]), "h");
    assert.equal(orgKind(scratch), "developer");
    const trial = await readOrg(mk([{ Id: "00DX", Name: "N", IsSandbox: false, OrganizationType: "Enterprise Edition", TrialExpirationDate: "2026-12-31T00:00:00.000+0000" }]), "h");
    assert.equal(orgKind(trial), "trial");
    const fallback = await readOrg(mk([{ Id: "00DX", Name: "N", IsSandbox: false, OrganizationType: "Enterprise Edition" }], true), "h");
    assert.equal(fallback.trial, null);
    const empty = await readOrg(mk([]), "h");
    assert.equal(orgKind(empty), "unknown", "an empty answer is not 'Production'");
  });

  await test("go-live: readPermissionable says why a field could not be checked (the object, or the field)", async () => {
    const o = fakeOrg({ describes: { Opportunity: [{ name: "Known__c", permissionable: true }] } });
    const why = new Map();
    const m = await readPermissionable(o.api, [
      { key: "opportunity.known__c", object: "Opportunity", apiName: "Known__c" },
      { key: "opportunity.unlisted__c", object: "Opportunity", apiName: "Unlisted__c" },
      { key: "nothing.f__c", object: "Nothing__c", apiName: "F__c" },
    ], { why });
    assert.equal(m.get("opportunity.known__c"), true);
    assert.equal(why.get("opportunity.unlisted__c"), "field");
    assert.equal(why.get("nothing.f__c"), "object");
    assert.ok(!why.has("opportunity.known__c"));
  });

  await test("go-live: labels are looked up for single fields only; a whole missing object keeps its own label", () => {
    const r = groupedResult();
    withFieldLabels(r, new Map([["account.plain1__c", "Plain One"], ["object:big__c", "Never used"]]));
    const rows = byKind(r, "fieldsMissing").rows;
    assert.equal(rows.find((x) => x.key === "account.plain1__c").label, "Plain One");
    assert.equal(rows.find((x) => x.key === "object:big__c").label, "Big__c");
  });

  await test("go-live: a big org with 60 whole objects missing gives 60 object rows, not hundreds of field rows (and stays quick)", () => {
    const fromRows = [];
    for (let o = 0; o < 60; o++) for (let f = 0; f < 4; f++) fromRows.push(F(`Dmo_${o}`, `F${f}`));
    for (let i = 0; i < 125; i++) fromRows.push(F("Account", `Single_${i}`));
    const from = mkFacts({ fields: fromRows, objects: ["account"] });
    const to = mkFacts({ fields: [F("Account", "Anchor")], objects: ["account"] });
    const t0 = Date.now();
    const r = compareOrgs(from, to, { fromOrg: A_ORG, toOrg: B_ORG });
    const k = byKind(r, "fieldsMissing");
    assert.deepEqual(missingSummary(k.rows), { objects: 60, objectFields: 240, fields: 125 });
    assert.equal(k.rows.length, 185);
    assert.match(kindLine(k, kindCounts(r).fieldsMissing), /60 whole objects missing \(with 240 custom fields\) and 125 single custom fields missing/);
    assert.ok(Date.now() - t0 < 3000);
  });

  // ======================================================================================================
  // Second fix round: no naming step, short verdict, jobs with a generated number, unread object list, org type, Hide names.
  // ======================================================================================================

  const jobFacts = (jobs) => { const { rows, excluded } = jobRows(jobs); return mkFacts({ jobs: rows, jobsExcluded: excluded, objects: ["account"] }); };
  const jobIds = (r) => byKind(r, "jobs").rows.map((x) => `${x.code}:${x.key}`).sort();

  await test("go-live: a scheduled job whose name ends in a generated number is matched without it, only when the rest of the name is the same", () => {
    assert.equal(jobBaseName("Nightly_Cleanup_1796955422381"), "Nightly_Cleanup");
    assert.equal(jobBaseName("Nightly Cleanup 1796955422"), "Nightly Cleanup", "a space also separates, 10 digits are enough");
    assert.equal(jobBaseName("Nightly-1796955422381"), "Nightly");
    assert.equal(jobBaseName("Nightly_123456789"), "Nightly_123456789", "9 digits are a number somebody chose, not a timestamp");
    assert.equal(jobBaseName("Nightly1796955422381"), "Nightly1796955422381", "no separator: the name as it is");
    assert.equal(jobBaseName("1796955422381"), "1796955422381", "nothing would be left: the name as it is");
    assert.equal(jobBaseName("_1796955422381"), "_1796955422381");
    assert.equal(jobBaseName("Invoice Sync 2026"), "Invoice Sync 2026");
    // the live case: the same job, a different number in each org, both waiting: NOT a difference
    const r = compareOrgs(jobFacts([cj("Nightly_Cleanup_1796955422381", "7", "WAITING")]), jobFacts([cj("Nightly_Cleanup_1796990369539", "7", "WAITING")]), { fromOrg: A_ORG, toOrg: B_ORG });
    assert.deepEqual(jobIds(r), [], "matched without the generated number");
    assert.ok(r.notes.some((n) => /^2 scheduled job names end in a generated number and were matched without it in this run\.$/.test(n)), r.notes.join("|"));
    assert.ok(!r.notes.some((n) => n.includes("are matched by the name without that number")), "the rule itself is in the not-compared list only");
    // a different rest of the name is a different job
    const other = compareOrgs(jobFacts([cj("Nightly_Cleanup_1796955422381", "7", "WAITING")]), jobFacts([cj("Weekly_Cleanup_1796990369539", "7", "WAITING")]), { fromOrg: A_ORG, toOrg: B_ORG });
    assert.deepEqual(jobIds(other), ["missing:nightly_cleanup"]);
    const row = byKind(other, "jobs").rows[0];
    assert.equal(row.label, "Nightly_Cleanup", "shown by the name without the number");
    assert.ok(row.tags.includes("Matched without the generated number at the end of its name"));
    assert.match(row.problem, /The name ends in a generated number, so it is matched without it\./);
    // a name without a number still matches exactly (case does not matter), and one with a number in only one org matches its base
    assert.deepEqual(jobIds(compareOrgs(jobFacts([cj("Nightly", "7", "WAITING")]), jobFacts([cj("nightly_1796990369539", "7", "WAITING")]), { fromOrg: A_ORG, toOrg: B_ORG })), []);
    // paused or ended in 'to' is still found through the base name
    const paused = compareOrgs(jobFacts([cj("Nightly_1796955422381", "7", "WAITING")]), jobFacts([cj("Nightly_1796990369539", "7", "PAUSED")]), { fromOrg: A_ORG, toOrg: B_ORG });
    assert.deepEqual(jobIds(paused), ["paused:nightly"]);
    // names that are left out for another reason stay left out (a flow job name ends in a number too)
    assert.equal(jobExclusion("flow_301AA00000x9bLzYAI_1796955422381", "7"), "name");
    assert.ok(NOT_COMPARED.includes(JOBS_MATCHED) && /name without that number, and only when the rest of the name is the same/.test(JOBS_MATCHED));
  });

  await test("go-live: each 'does not compare' point is said once on the whole page: the job-matching rule, the reports and refreshes, the unnamed fields", () => {
    const html = readFileSync(new URL("../tools/go-live-check/go-live-check.html", import.meta.url), "utf8");
    const r = cmp(SBX, PROD);
    const v = verdict(r);
    const page = [html, ...NOT_COMPARED, v.text, ...v.lines, ...r.notes, ...r.caveats, ...r.kinds.map((k) => k.reason)].join("\n");
    const count = (text, needle) => text.split(needle).length - 1;
    assert.equal(count(page, "end in a generated number"), 0, "the intro does not repeat the rule");
    assert.equal(count(page, "name ends in a generated number (for example"), 1, "the rule: once");
    assert.equal(count(page, "dashboard refreshes"), 1, "reports and refreshes: once");
    assert.equal(count(page, "belong to objects Salesforce does not name"), 1, "unnamed fields: once");
    // a run where a generated number changed a match: one short line in the notes, not the rule again
    const m = compareOrgs(jobFacts([cj("Nightly_1796955422381", "7", "WAITING")]), jobFacts([cj("Nightly_1796990369539", "7", "WAITING")]), { fromOrg: A_ORG, toOrg: B_ORG });
    const page2 = [html, ...NOT_COMPARED, ...m.notes].join("\n");
    assert.equal(count(page2, "name without that number"), 1, "still once with the note");
    assert.equal(count(page2, "dashboard refreshes"), 1);
  });

  await test("go-live: the read table says how many scheduled jobs were read and kept, and the field access rows read at the end", () => {
    const jobs = jobRows([cj("Nightly_1796955422381", "7", "WAITING"), cj("Nightly_1796955422999", "7", "WAITING"), cj("Other", "7", "WAITING"), cj("a1b2c3d4-0000-0000-0000-000000000000", "7", "WAITING"), cj("Reports", "8", "WAITING")]);
    assert.equal(readDoneText({ status: "ok", rows: jobs.rows, excluded: jobs.excluded }), "5 read, 3 kept for comparison");
    assert.equal(readDoneText({ status: "ok", rows: new Array(5713), rowsRead: 181183 }), "181,183 field access rows read (5,713 fields)");
    assert.equal(readDoneText({ status: "ok", rows: new Array(1), rowsRead: 4 }), "4 field access rows read (1 field)");
    assert.equal(readDoneText({ status: "ok", rows: [1, 2] }), "2 read");
    assert.equal(readDoneText({ status: "partial", rows: [] }), "only partly read");
    assert.equal(readDoneText({ status: "failed", rows: [] }), "could not be read");
    const demo = JSON.parse(readFileSync(new URL("../samples/go_live_check_demo.json", import.meta.url), "utf8"));
    for (const o of demo.orgs) {
      const l = o.facts.lists.jobs;
      if (l.status !== "ok") continue;
      const kept = l.rows.reduce((a, x) => a + (x.states ? x.states.length : 1), 0);
      assert.equal(readDoneText(l), `${kept + l.excluded.total} read, ${kept} kept for comparison`);
    }
  });

  await test("go-live: several jobs of one org with the same base name: their counts are compared, never paired by guess", () => {
    const three = [cj("Sync_1796955422381", "7", "WAITING"), cj("Sync_1796955422999", "7", "WAITING"), cj("Sync_1796955423111", "7", "COMPLETE")];
    const { rows } = jobRows(three);
    assert.equal(rows.length, 1, "one row per base name");
    assert.deepEqual([rows[0].key, rows[0].name, rows[0].states.length, aliveCount(rows[0]), rows[0].stripped], ["sync", "Sync", 3, 2, true]);
    const same = compareOrgs(jobFacts(three), jobFacts([cj("Sync_1796990369539", "7", "WAITING"), cj("Sync_1796990369540", "7", "WAITING")]), { fromOrg: A_ORG, toOrg: B_ORG });
    assert.deepEqual(jobIds(same), [], "2 alive in from, 2 alive in to: equal");
    const fewer = compareOrgs(jobFacts(three), jobFacts([cj("Sync_1796990369539", "7", "WAITING"), cj("Sync_1796990369540", "7", "PAUSED")]), { fromOrg: A_ORG, toOrg: B_ORG });
    assert.deepEqual(jobIds(fewer), ["fewer:sync"]);
    const row = byKind(fewer, "jobs").rows[0];
    assert.match(row.problem, /2 jobs with this name are scheduled in Alpha, but only 1 in Bravo\. The page compares how many, not which one is which\./);
    assert.match(row.fix, /schedule the missing job again/);
    const more = compareOrgs(jobFacts([cj("Sync_1796955422381", "7", "WAITING")]), jobFacts(three), { fromOrg: A_ORG, toOrg: B_ORG });
    assert.deepEqual(jobIds(more), [], "more in 'to' than in 'from' is not a difference");
    // none alive in 'to': named by the state, as before; a row of an older sample (no `states`) counts as one job
    const none = compareOrgs(jobFacts(three), jobFacts([cj("Sync_1796990369539", "7", "COMPLETE")]), { fromOrg: A_ORG, toOrg: B_ORG });
    assert.deepEqual(jobIds(none), ["ended:sync"]);
    assert.equal(aliveCount({ state: "WAITING" }), 1);
    assert.equal(aliveCount({ state: "PAUSED" }), 0);
  });

  await test("go-live: the page and the docs say how jobs with a generated number are matched", () => {
    const html = read(ext("tools", "go-live-check", "go-live-check.html"));
    assert.ok(!/generated number/.test(html), "the rule is in the not-compared list, not in the intro");
    assert.ok(NOT_COMPARED.some((t) => /name ends in a generated number[^.]*matched by the name without that number, and only when the rest of the name is the same/.test(t)));
    const doc = read(ext("docs", "tools", "go-live-check.md"));
    assert.match(doc, /generated number/);
    assert.match(doc, /counts[^.]*never pair/i);
  });

  await test("go-live: an object list that could not be read in either org is named in the verdict; it is never 'good' and never says everything is also in 'to'", () => {
    for (const side of ["from", "to"]) {
      const f = mkFacts({ fields: [F("Account", "X")], objects: ["account"] });
      const t = clone(f);
      (side === "from" ? f : t).lists.objects = { status: "failed", rows: [], reason: "No.", raw: "x" };
      const r = compareOrgs(f, t, { fromOrg: A_ORG, toOrg: B_ORG });
      assert.deepEqual(r.objectsUnread, [side === "from" ? "Alpha" : "Bravo"]);
      const v = verdict(r);
      assert.equal(v.level, "warn", side);
      assert.ok(!/Everything this page compares|is also in/.test(v.text + v.lines.join(" ")), v.text);
      assert.match(v.text, new RegExp(`Not fully compared: the list of objects in ${side === "from" ? "Alpha" : "Bravo"}\\.`));
      assert.ok(v.lines.some((l) => new RegExp(`^The list of objects could not be read in ${side === "from" ? "Alpha" : "Bravo"}, so this page cannot say that a whole object is missing there\\.`).test(l)), v.lines.join("|"));
      assert.ok(csvRows(r, new Set()).some((l) => l[0] === "Note" && /THE LIST OF OBJECTS COULD NOT BE READ/.test(l[1])));
    }
    // both unread, with a difference: still a short count first, the unread part named
    const f = mkFacts({ flows: [flowRow({ apiName: "Only", label: "Only", isActive: true, managed: false })] });
    const t = mkFacts({});
    f.lists.objects = t.lists.objects = { status: "failed", rows: [], reason: "No." };
    const v = verdict(compareOrgs(f, t, { fromOrg: A_ORG, toOrg: B_ORG }));
    assert.equal(v.level, "bad");
    assert.equal(v.text, "1 flow is missing or switched off in Bravo. Not fully compared: the list of objects in Alpha and Bravo.");
  });

  await test("go-live: the verdict starts with the counts per kind, is short, and keeps the details in lines below", () => {
    const v = verdict(cmp(SBX, PROD));
    assert.equal(v.level, "bad");
    assert.equal(v.text, "4 flows, 3 validation rules, 3 scheduled jobs, 3 whole objects and 8 custom fields are missing or switched off in Example Production. Not fully compared: custom fields nobody can read.");
    assert.ok(v.text.length < 220, `short: ${v.text.length} characters`);
    assert.ok(!v.text.includes("("), "no parenthetical in the sentence");
    assert.ok(v.lines.length >= 2 && v.lines.every((l) => l.length < 260 && !/\(.*\(/.test(l)), v.lines.join("|"));
    assert.ok(v.lines.some((l) => /^3 whole objects are missing in Example Production\. They have 7 custom fields in all/.test(l)));
    assert.ok(v.lines.includes("1 custom field could not be checked and is listed by name, not counted as a difference."), v.lines.join("|"));
    // one of each
    const one = mkFacts({ flows: [flowRow({ apiName: "Only", label: "Only", isActive: true, managed: false })], objects: ["account"] });
    assert.equal(verdict(compareOrgs(one, mkFacts({ objects: ["account"] }), { fromOrg: A_ORG, toOrg: B_ORG })).text, "1 flow is missing or switched off in Bravo.");
    assert.equal(verdict(cmp(PROD, SBX)).text, "2 flows, 1 validation rule, 1 scheduled job and 1 custom field are missing or switched off in Example Sandbox.");
  });

  await test("go-live: two orgs with the same name are told apart by host, and no sentence puts a name with brackets inside brackets", () => {
    const x = { id: "00DAAAAAAAAAAAA", name: "Example Corp", host: "local dev server" };
    const y = { id: "00DBBBBBBBBBBBB", name: "Example Corp", host: "second dev server org" };
    const f = mkFacts({ flows: [flowRow({ apiName: "Only", label: "Only", isActive: true, managed: false })], objects: ["account"] });
    const r = compareOrgs(f, mkFacts({ objects: ["account"] }), { fromOrg: x, toOrg: y });
    assert.deepEqual(r.names, { from: "Example Corp (local dev server)", to: "Example Corp (second dev server org)" });
    const v = verdict(r);
    assert.equal(v.text, "1 flow is missing or switched off in Example Corp (second dev server org).");
    assert.ok(!/\([^)]*\(/.test(v.text + v.lines.join(" ")), "no brackets inside brackets");
    for (const t of csvRows(r, new Set()).map((l) => l.join(" "))) assert.ok(!/\([^)]*\([^)]*\)\)/.test(t));
  });

  await test("go-live: an org whose trial date could not be read is 'unknown', never Production by default", () => {
    const o = (over) => ({ id: "00DXXXXXXXXXXXX", name: "X", isSandbox: false, edition: "Enterprise Edition", trial: false, ...over });
    assert.equal(orgKind(o({})), "production");
    assert.equal(orgKind(o({ trial: null })), "unknown");
    assert.equal(orgKind(o({ trial: undefined })), "unknown");
    const noTrial = { id: "X", name: "X", isSandbox: false, edition: "Enterprise Edition" };
    assert.equal(orgKind(noTrial), "unknown", "no trial field at all");
    assert.equal(orgKind(o({ trial: null, isSandbox: true })), "sandbox", "a sandbox is a sandbox either way");
    assert.equal(orgKind(o({ trial: null, edition: "Developer Edition" })), "developer");
    assert.equal(orgKind(o({ trial: true })), "trial");
    assert.match(orgKindLabel(o({ trial: null })), /Type not known/);
    // the direction: an org of unknown type is never taken for production
    const d = defaultDirection(o({ id: "P", trial: null }), o({ id: "S", isSandbox: true }));
    assert.equal(d.choose, true);
    assert.match(d.note, /could not tell which org is production/);
    assert.equal(defaultDirection(o({ id: "P" }), o({ id: "S", isSandbox: true })).choose, false, "a known production org still defaults to 'to'");
  });

  await test("go-live: every Hide button has an accessible name that says what it hides (row, object, group)", () => {
    const r = cmp(SBX, PROD);
    const names = allRows(r).map(hideLabel);
    assert.equal(new Set(names).size, names.length, "no two rows share a name");
    assert.ok(names.every((n) => /^Hide .{6,}/.test(n) && n !== "Hide"));
    const byId = (id) => allRows(r).find((x) => x.id === id);
    assert.match(hideLabel(byId("fieldsMissing|object:warranty__c")), /^Hide object Warranty \(Warranty__c\) with its \d+ custom fields?$/);
    assert.match(hideLabel(byId("rules|account.require_industry")), /^Hide validation rule .* on Account$/);
    assert.match(hideLabel(byId("flows|case_escalation_notice")), /^Hide flow /);
    assert.match(hideLabel(byId("fieldsAccess|lead.score_band__c")), /could not be checked$/);
    assert.equal(unhideLabel(byId("flows|case_escalation_notice")).slice(0, 11), "Bring back ");
    const page = read(ext("tools", "go-live-check", "go-live-check.js"));
    assert.ok(page.includes('"aria-label": hideLabel(r)') && page.includes('"aria-label": unhideLabel(row)'));
    assert.ok(/"aria-label": `Hide the group \$\{g\.title\}/.test(page), "the group button names its group");
    assert.ok(/"aria-label": `Bring back the group/.test(page));
  });

  await test("go-live: the page never hands null, undefined or false to replaceChildren (it would write the word null)", () => {
    const page = readFileSync(new URL("../tools/go-live-check/go-live-check.js", import.meta.url), "utf8");
    assert.ok(/function fill\(/.test(page), "the filtering helper exists");
    assert.ok(/fill\(\$\("#notes"\)/.test(page));
    const calls = [...page.matchAll(/\.replaceChildren\(([\s\S]*?)\);\r?\n/g)].map((m) => m[1]);
    assert.ok(calls.length > 3);
    for (const c of calls) assert.ok(!/:\s*(null|undefined|false)\s*[,)]/.test(c) && !/:\s*(null|undefined|false)\s*$/.test(c), `a possible null child in: ${c.slice(0, 80)}`);
  });

  await test("go-live: the file says 1 difference hidden \"is\" not in it, more than 1 \"are\"", () => {
    const r = cmp(SBX, PROD);
    const all = ids(r);
    const noteOf = (h) => csvRows(r, new Set(h)).filter((l) => l[0] === "Note").map((l) => l[1]).find((t) => /hidden by the person/.test(t));
    assert.equal(noteOf([all[0]]), "1 difference hidden by the person who made this file is not in it.");
    assert.equal(noteOf([all[0], all[1]]), "2 differences hidden by the person who made this file are not in it.");
  });

  await test("go-live: the file rows are in the page's order (kind, then group), not the order of the lists", () => {
    const r = cmp(SBX, PROD);
    const data = csvRows(r, new Set()).slice(1).filter((l) => l[0] !== "Note");
    const page = [];
    for (const k of r.kinds) for (const g of groupRows(k.rows)) for (const row of g.rows) page.push(row);
    assert.equal(data.length, page.length);
    assert.deepEqual(data.map((l) => [l[0], l[3], l[8]]), page.map((row) => [KINDS.find((k) => k.id === row.kind).title, row.api, row.group?.title || ""]));
    const seen = new Set();
    let prev = null;
    for (const l of data) { const g = `${l[0]}|${l[8]}`; if (g !== prev) { assert.ok(!seen.has(g), `group ${g} is split`); seen.add(g); } prev = g; }
  });
}

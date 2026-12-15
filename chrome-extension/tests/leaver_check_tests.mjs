// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "What breaks if this person leaves?". Called from run_tests.mjs with its shared `test` function.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import { parseAssignmentRules, parseEscalationRules } from "../shared/rule-xml.js";
import * as caseRouting from "../tools/case-routing/case-routing-logic.js";
import { cronTypeWords, entryWords, analyze, copyText, csvRows, csvText, csvName, findingsOf, linkUrl, reasonWords, PARTS, NOT_CHECKED, RECORD_OBJECTS, countPartId } from "../tools/leaver-check/leaver-check-logic.js";
import { readLeaverFacts } from "../tools/leaver-check/leaver-check-read.js";
import { DEMO_USERS, demoFacts } from "../tools/leaver-check/leaver-check-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const text = (...p) => readFileSync(ext(...p), "utf-8");
const NOW = new Date("2027-01-05T12:00:00Z");
const PAT = DEMO_USERS[0];
const SAM = DEMO_USERS[1];
const ALEX = DEMO_USERS[2];
const model = (u, o = {}) => analyze(demoFacts(u.id, NOW), { now: NOW, timeZone: "UTC", ...o });

// ---------- a fake GET-only org (rows by query pattern) ----------

const wrap = (...recs) => `<?xml version="1.0"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><soapenv:Body><readMetadataResponse><result>${recs.join("")}</result></readMetadataResponse></soapenv:Body></soapenv:Envelope>`;
const ruleXml = (kind, objectName, rules) => `<records xsi:type="${kind}"><fullName>${objectName}</fullName>${rules}</records>`;
const asgRule = (name, active, entries) => `<assignmentRule><fullName>${name}</fullName><active>${active}</active>${entries.map((e) => `<ruleEntry><assignedTo>${e}</assignedTo><assignedToType>User</assignedToType></ruleEntry>`).join("")}</assignmentRule>`;

function fakeOrg({ user = PAT, rows = {}, fail = {}, flows = [], flowMeta = {}, meta = {}, counts = {} } = {}) {
  const org = { queries: [], urls: [] };
  const json = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  const err = (status, message, errorCode) => json([{ message, errorCode }], status);
  org.fetch = async (url, opts) => {
    assert.ok(!opts?.method && !opts?.body, "only GET");
    const u = new URL(url);
    org.urls.push(u.pathname);
    if (u.pathname === "/services/data/") return json([{ version: "67.0", label: "67.0", url: "/services/data/v67.0" }]);
    const q = u.searchParams.get("q");
    assert.ok(q, `unexpected ${u.pathname}`);
    org.queries.push(q);
    const tooling = u.pathname.includes("/tooling/");
    for (const [re, why] of Object.entries(fail)) if (!re.startsWith("meta:") && new RegExp(re).test(q)) return err(500, why, "UNKNOWN_EXCEPTION");
    const rec = (records) => json({ done: true, totalSize: records.length, records });
    let m;
    if (/FROM User WHERE Id =/.test(q)) return rec([{ Id: user.id, Name: user.name, Username: user.username, IsActive: user.isActive, UserType: "Standard" }]);
    if ((m = /^SELECT COUNT\(\) FROM (\w+) WHERE OwnerId/.exec(q))) return json({ done: true, totalSize: counts[m[1]] ?? 0, records: [] });
    if (/FROM FlowDefinitionView/.test(q)) return rec(flows);
    if (tooling && /FROM Flow WHERE Id = '(\w+)'/.test(q)) { const id = /Id = '(\w+)'/.exec(q)[1]; return rec([{ Id: id, Metadata: flowMeta[id] ?? null }]); }
    if (tooling && /FROM CaseSettings/.test(q)) return rec([{ Id: "000000000000000AAA", Metadata: meta.caseSettings || {} }]);
    for (const [name, list] of [["CronTrigger", rows.cron], ["Dashboard", rows.dashboards], ["OauthToken", rows.oauth], ["LoginHistory", rows.logins], ["ProcessInstanceWorkitem", rows.approvals], ["EmailServicesAddress", rows.emailServices], ["AuthProvider", rows.authProviders], ["Site", rows.sites]]) {
      if (new RegExp(`FROM ${name} WHERE`).test(q)) return rec(list || []);
    }
    if (/FROM User WHERE ManagerId/.test(q)) return rec(rows.managees || []);
    if (/FROM User WHERE DelegatedApproverId/.test(q)) return rec(rows.delegates || []);
    if (/FROM GroupMember WHERE Group\.Type = 'Queue'/.test(q)) return rec(rows.queueMine || []);
    if (/FROM GroupMember WHERE GroupId IN/.test(q)) return rec(rows.queueMembers || []);
    return err(400, `no route for ${q}`, "TEST");
  };
  // The Metadata API read goes through api.fetch as a plain GET to metaBase (the dev server's way); the fake answers that route.
  org.api = new SfApi({ apiHost: "x.example.com", sessionId: "S", fetchImpl: org.fetch, metaBase: "http://dev.example/sfmeta" });
  const inner = org.api.fetch;
  org.api.fetch = async (url, opts) => {
    if (String(url).startsWith("http://dev.example/sfmeta/read")) {
      const t = new URL(url).searchParams.get("type");
      if (fail[`meta:${t}`]) return { ok: false, status: 500, text: async () => "<html>down</html>" };
      return { ok: true, status: 200, text: async () => meta[t] || wrap("") };
    }
    return inner(url, opts);
  };
  return org;
}

export async function run(test) {
  // ---------- logic ----------

  await test("leaver check: a user with one of each dependency has them all in the right group", () => {
    const m = model(PAT);
    const stopParts = new Set(m.stop.map((f) => f.part));
    const ownerParts = new Set(m.owner.map((f) => f.part));
    for (const id of ["cron", "dashboards", "oauth", "programs", "approvals", "emailServices", "authProviders", "escalation"]) assert.ok(stopParts.has(id), `stop: ${id}`);
    for (const id of ["managees", "delegates", "queues", "sites", "caseSettings", "flows", "assignRules", "escalation", ...RECORD_OBJECTS.map((o) => countPartId(o.object))]) assert.ok(ownerParts.has(id), `owner: ${id}`);
    assert.ok(!m.partial);
    assert.match(m.headline.text, /will stop working, and \d+ things need a new owner\./);
    assert.equal(m.headline.tone, "warn");
    assert.ok(!m.stop.some((f) => /Old export/.test(f.what)), "an ended job is not listed");
    assert.ok(m.checked.find((c) => c.id === "cron").text.includes("1 ended job is not counted"));
    for (const f of [...m.stop, ...m.owner]) assert.ok(f.what && f.why && f.where, f.kind);
    assert.equal(m.owner.filter((f) => f.part === "assignRules").length, 2);
    assert.equal(m.owner.filter((f) => f.part === "caseSettings").length, 3);
    assert.equal(m.owner.find((f) => f.part === "managees").items.length, 2);
  });

  await test("leaver check: a user with none gets 'Nothing found in what was checked.' and the list of checks done and not done", () => {
    const m = model(SAM);
    assert.equal(m.headline.text, "Nothing found in what was checked.");
    assert.equal(m.counts.total, 0);
    assert.notEqual(m.headline.tone, "ok", "never green");
    assert.equal(m.checked.length, PARTS.length);
    assert.ok(m.checked.every((c) => c.state === "none"));
    assert.ok(m.notChecked.length >= 6 && m.notChecked === NOT_CHECKED);
    assert.ok(m.notChecked.some((t) => /report subscriptions/i.test(t)) && m.notChecked.some((t) => /Dashboard subscriptions/.test(t)) && m.notChecked.some((t) => /default workflow user/.test(t)));
    assert.ok(m.notes.some((t) => /not an all-clear/.test(t)));
    const copy = copyText(m, { orgName: "Example", timeZone: "UTC" });
    assert.ok(copy.includes("Nothing found in what was checked.") && copy.includes("What was checked:") && copy.includes("What this did not check:"));
  });

  await test("leaver check: a user where some reads fail never gets an all-clear, and the failed parts are named", () => {
    const m = model(ALEX);
    assert.ok(m.partial);
    assert.equal(m.summary, "Not a full answer");
    assert.match(m.headline.text, /Not a full answer/);
    assert.ok(m.stop.some((f) => f.part === "dashboards"), "what was read is still shown");
    assert.deepEqual(m.unreadParts.map((c) => c.id).sort(), ["approvals", "cron"]);
    for (const c of m.unreadParts) { assert.ok(/Could not be checked: /.test(c.text), c.text); assert.ok(!/none found/.test(c.text)); }
    assert.equal(m.unreadFlows.length, 2);
    assert.equal(m.gaps.length, 3);
    const copy = copyText(m);
    assert.ok(/Could not be checked: your user does not have the access to read it/.test(copy));
    assert.ok(copy.includes("Packaged routing") && copy.includes("not a full answer"));
    const f = demoFacts(SAM.id, NOW);
    f.parts.cron = { state: "unreadable", raw: "x" };
    const m2 = analyze(f, { now: NOW });
    assert.notEqual(m2.headline.text, "Nothing found in what was checked.");
    assert.match(m2.headline.text, /^Nothing found so far, but this is not a full answer/);
    assert.equal(m2.headline.tone, "unsure");
  });

  await test("leaver check: stop, a full sign-in summary and unread flows are all gaps; a part that was never read is not 'none'", () => {
    const f = demoFacts(SAM.id, NOW);
    f.parts.flows.stopped = true;
    f.parts.flows.unread = [{ label: "L", apiName: "L", plain: "Not looked into because you pressed Stop.", raw: "", stopped: true }];
    f.parts.programs.capped = true;
    f.parts.dashboards = { state: "stopped" };
    delete f.parts.sites;
    const m = analyze(f, { now: NOW });
    assert.ok(m.partial);
    assert.ok(m.gaps.some((g) => /pressed Stop/.test(g)) && m.gaps.some((g) => /limit of 2,000 groups/.test(g)));
    assert.ok(m.checked.find((c) => c.id === "dashboards").text.includes("you pressed Stop"));
    assert.ok(/Could not be checked: it was not read/.test(m.checked.find((c) => c.id === "sites").text));
    assert.ok(csvName(m, NOW).includes("-not-complete"));
    const g = demoFacts(SAM.id, NOW);
    g.stopped = true;
    const mg = analyze(g, { now: NOW });
    assert.ok(!mg.partial && mg.gaps.length === 0 && !/could not be finished/.test(mg.headline.text), "Stop after everything was read promises no list");
    assert.ok(mg.notes.some((t) => /pressed Stop, but every part had already been read/.test(t)));
  });

  await test("leaver check: 'what was checked' counts things, not findings, and never contradicts the finding", () => {
    const m = model(PAT);
    const cases = m.owner.find((f) => f.part === "count:Case");
    const n = Number(/^([\d,]+) /.exec(cases.what)[1].replace(/,/g, ""));
    assert.ok(n > 1);
    assert.ok(m.checked.find((c) => c.id === "count:Case").text.endsWith(`${n.toLocaleString("en-US")} found`));
    const mg = m.owner.find((f) => f.part === "managees");
    assert.ok(m.checked.find((c) => c.id === "managees").text.includes(`${mg.items.length} found`));
    const ap = m.stop.find((f) => f.part === "approvals");
    assert.ok(m.checked.find((c) => c.id === "approvals").text.includes(`${ap.items.length} found`));
    assert.ok(copyText(m).includes(m.checked.find((c) => c.id === "count:Case").text));
    assert.ok(csvRows(m).some((r) => r[1] === "Checked" && r[2] === m.checked.find((c) => c.id === "count:Case").text));
  });

  await test("leaver check: an empty group whose parts could not be finished does not say 'Nothing found in what was checked.'", () => {
    const f = demoFacts(SAM.id, NOW);
    f.parts.flows.unread = [{ label: "L", apiName: "L", plain: "x", raw: "" }];
    f.parts.escalation = { state: "unreadable", raw: "boom" };
    f.parts.programs.capped = true;
    const m = analyze(f, { now: NOW });
    assert.equal(m.emptyText.owner, "Nothing found, but 2 checks for this group could not be finished (see below).");
    assert.equal(m.emptyText.stop, "Nothing found, but 2 checks for this group could not be finished (see below).");
    const copy = copyText(m);
    assert.ok(!copy.includes("- Nothing found in what was checked."));
    assert.equal(copy.split("Nothing found, but 2 checks for this group").length, 3);
    assert.equal(analyze(demoFacts(SAM.id, NOW), { now: NOW }).emptyText.stop, "Nothing found in what was checked.");
    assert.ok(text("tools", "leaver-check", "leaver-check.js").includes("m.emptyText?.stop"));
  });

  await test("leaver check: dashboard and scheduled report wording is hedged and consistent", () => {
    assert.ok(!text("tools", "leaver-check", "leaver-check-logic.js").includes("stops refreshing and shows an error"));
    const d = model(PAT).stop.find((f) => f.part === "dashboards");
    assert.match(d.why, /may stop refreshing or show an error until someone else is chosen to view it as/);
    assert.ok(NOT_CHECKED.some((t) => /report subscriptions/i.test(t) && /only when Salesforce lists it as a scheduled job/.test(t) && /Setup > Reports/.test(t)));
  });

  await test("leaver check: reasons are plain and never invent a cause", () => {
    assert.match(reasonWords("INSUFFICIENT_ACCESS: no"), /does not have the access/);
    assert.match(reasonWords("sObject type 'X' is not supported"), /does not offer it/);
    assert.match(reasonWords("boom"), /did not answer/);
    assert.match(reasonWords("Not read because you pressed Stop."), /Stop/);
  });

  await test("leaver check: copy for a ticket has the user, both groups, the checks and what was not checked", () => {
    const c = copyText(model(PAT), { orgName: "Example Company", timeZone: "UTC" });
    for (const s of ["What breaks if this person leaves? (Example Company)", "Person: Pat Example (pat.example@example.com)", "Will stop working (", "Needs a new owner (", "Nightly account cleanup", "Riley Report", "What was checked:", "What this did not check:", "Where to change it:"]) assert.ok(c.includes(s), s);
    assert.ok(!c.includes("Old export"));
  });

  await test("leaver check: CSV has one row per finding, note rows for what was not checked, and the file name says not-complete", () => {
    const m = model(PAT);
    const rows = csvRows(m);
    assert.deepEqual(rows[0], ["Group", "Kind", "What", "Details", "Why it matters", "Where to change it"]);
    assert.equal(rows.filter((r) => r[0] === "Will stop working").length, m.stop.length);
    assert.equal(rows.filter((r) => r[0] === "Needs a new owner").length, m.owner.length);
    assert.equal(rows.filter((r) => r[1] === "Not checked").length, NOT_CHECKED.length);
    assert.ok(rows.every((r) => r.length === 6));
    assert.ok(csvText(m).startsWith("﻿"));
    assert.equal(csvName(m, new Date(2027, 0, 5)), "leaver-check-2027-01-05.csv");
    const bad = model(ALEX);
    assert.equal(csvName(bad, new Date(2027, 0, 5)), "leaver-check-2027-01-05-not-complete.csv");
    const b = csvRows(bad);
    assert.ok(b.some((r) => r[1] === "Could not be checked" && /Scheduled jobs/.test(r[2])));
    assert.ok(b.some((r) => r[1] === "Could not be checked" && /Packaged routing/.test(r[2])));
    const f = demoFacts(PAT.id, NOW);
    f.parts.dashboards.rows = [{ id: "01Z000000000001AAA", title: "=HYPERLINK(1)", folder: "" }];
    assert.ok(csvText(analyze(f, { now: NOW })).includes("'=HYPERLINK(1)"));
  });

  await test("leaver check: links are built only for a Salesforce host and a plain Id", () => {
    assert.equal(linkUrl("x.my.salesforce.com", { page: "ScheduledJobs" }), "https://x.my.salesforce.com/lightning/setup/ScheduledJobs/home");
    assert.equal(linkUrl("evil.com", { page: "Queues" }), null);
    assert.equal(linkUrl("x.my.salesforce.com", { page: "Nope" }), null);
    assert.equal(linkUrl("x.my.salesforce.com", { record: { object: "Dashboard", id: "01Z000000000001AAA" } }), "https://x.my.salesforce.com/lightning/r/Dashboard/01Z000000000001AAA/view");
    assert.equal(linkUrl("x.my.salesforce.com", { record: { object: "Dash/../x", id: "01Z000000000001AAA" } }), null);
    assert.equal(linkUrl("x.my.salesforce.com", { record: { object: "Dashboard", id: "bad id" } }), null);
    assert.equal(linkUrl("x.my.salesforce.com", null), null);
  });

  await test("leaver check: the rule parsers moved to shared/ and case routing still exports the same functions", () => {
    assert.equal(caseRouting.parseAssignmentRules, parseAssignmentRules);
    assert.equal(caseRouting.parseEscalationRules, parseEscalationRules);
    assert.ok(!/function parseAssignmentRules|function parseEscalationRules/.test(text("tools/case-routing/case-routing-logic.js")));
  });


  // ---------- issue 190 ----------

  await test("leaver check: only documented scheduled job codes are named; others show their code", () => {
    for (const [c, w] of [["3", "Dashboard refresh"], ["4", "Reporting snapshot"], ["7", "Scheduled Apex"], ["8", "Scheduled report"], ["9", "Batch job"], ["A", "Analytics notification"]]) assert.equal(cronTypeWords(c), w);
    for (const c of ["0", "1", "2", "5", "6", "P", "S", "K", "B", "a"]) assert.equal(cronTypeWords(c), `a kind of scheduled job Salesforce does not name; code ${c}`, c);
    assert.equal(cronTypeWords(""), "scheduled job");
    assert.equal(cronTypeWords(undefined), "scheduled job");
    assert.equal(cronTypeWords("constructor"), "a kind of scheduled job Salesforce does not name; code constructor");
    const f = demoFacts(SAM.id, NOW);
    f.parts.cron.rows = [{ id: "08e1", name: "Job P", type: "P", state: "WAITING" }, { id: "08e2", name: "Job 1", type: "1", state: "WAITING" }];
    const m = analyze(f, { now: NOW });
    assert.deepEqual(m.stop.map((x) => x.what), ["Job P (a kind of scheduled job Salesforce does not name; code P)", "Job 1 (a kind of scheduled job Salesforce does not name; code 1)"]);
  });

  await test("leaver check: a connected app that also signs in as a program is ONE finding, counted once everywhere", () => {
    const m = model(PAT);
    const apps = m.stop.filter((f) => /Billing Sync/.test(f.what));
    assert.equal(apps.length, 1);
    assert.equal(apps[0].kind, "Connected app used by a program");
    assert.match(apps[0].detail, /2 saved sign-ins, used 140 times/);
    assert.match(apps[0].detail, /310 sign-ins in the last 30 days/);
    assert.equal(m.stop.filter((f) => f.part === "programs").length, 1, "only the other program is its own finding");
    assert.ok(m.checked.find((c) => c.id === "oauth").text.endsWith("1 found"));
    assert.match(m.checked.find((c) => c.id === "programs").text, /2 found \(1 is the same app as in the connected apps line above, counted there once\)/);
    const copy = copyText(m);
    assert.equal(copy.split("- Example Billing Sync").length, 2, "copy shows it once");
    assert.equal(csvRows(m).filter((r) => r[2] === "Example Billing Sync").length, 1, "CSV shows it once");
    // the headline counts things: without the join it would be one more
    const f = demoFacts(PAT.id, NOW);
    const n = m.counts.stop;
    f.parts.programs.rows[0].application = "Another app";
    const m2 = analyze(f, { now: NOW });
    assert.equal(m2.counts.stop, n + 1, "a program of a different app stays its own finding");
    assert.equal(m2.stop.filter((x) => x.part === "programs").length, 2);
    assert.equal(m2.stop.find((x) => x.part === "oauth").kind, "Connected app");
    assert.ok(m2.checked.find((c) => c.id === "programs").text.endsWith("2 found"));
    // same app in another case and with spaces joins; a blank or N/A application never joins
    f.parts.programs.rows[0].application = "  EXAMPLE billing sync ";
    assert.equal(analyze(f, { now: NOW }).counts.stop, n);
    f.parts.oauth.rows[0].app = "N/A";
    f.parts.programs.rows[0].application = "N/A";
    assert.equal(analyze(f, { now: NOW }).counts.stop, n + 1);
  });

  await test("leaver check: the guest record owner wording rests on what Salesforce documents", () => {
    const site = model(PAT).owner.find((f) => f.part === "sites");
    assert.ok(!/refuses/.test(site.why), site.why);
    assert.match(site.why, /guest user rules require the default owner to be an active user, and deactivating this person is stopped with an error until another owner is chosen/);
    assert.ok(!/refuses/.test(text("tools", "leaver-check", "leaver-check-logic.js").split("\n").filter((l) => /guest/i.test(l)).join("\n")));
  });

  await test("leaver check: queues say 'direct member' and the public group or role gap is in what was not checked", () => {
    assert.equal(PARTS.find((p) => p.id === "queues").label, "Queues where they are the only direct member");
    assert.ok(NOT_CHECKED.some((t) => /public group or a role/.test(t) && /direct members/.test(t) && /Queues/.test(t)));
    assert.match(model(PAT).owner.find((f) => f.part === "queues").why, /only direct member/);
    assert.ok(model(SAM).checked.find((c) => c.id === "queues").text.includes("none where they are the only direct member"));
    const c = copyText(model(SAM));
    assert.ok(c.includes("only through a public group or a role"));
    assert.ok(csvRows(model(SAM)).some((r) => r[1] === "Not checked" && /public group or a role/.test(r[2])));
  });

  await test("leaver check: rule entries are grouped, one finding per rule, entry numbers in numeric order", () => {
    assert.equal(entryWords([3]), "entry 3");
    assert.equal(entryWords([1, 2]), "entries 1 and 2");
    assert.equal(entryWords([1, 2, 4]), "entries 1, 2 and 4");
    const f = demoFacts(SAM.id, NOW);
    f.parts.assignRules = { state: "read", activeRules: 3, hits: [
      { object: "Case", rule: "Standard", n: 10 }, { object: "Case", rule: "Standard", n: 2 }, { object: "Case", rule: "Standard", n: 4 },
      { object: "Case", rule: "Other", n: 3 }, { object: "Lead", rule: "Standard", n: 1 }, { object: "Case", rule: "Standard", n: 2 },
    ] };
    f.parts.escalation = { state: "read",
      hits: [{ rule: "Esc", n: 2 }, { rule: "Esc", n: 11 }, { rule: "Esc", n: 5 }, { rule: "Esc2", n: 1 }],
      notify: [{ rule: "Esc", n: 3 }, { rule: "Esc", n: 1 }, { rule: "Esc2", n: 2 }] };
    const m = analyze(f, { now: NOW });
    assert.deepEqual(m.owner.filter((x) => x.part === "assignRules").map((x) => x.what), [
      'Case assignment rule "Standard", entries 2, 4 and 10', 'Case assignment rule "Other", entry 3', 'Lead assignment rule "Standard", entry 1']);
    assert.deepEqual(m.owner.filter((x) => x.part === "escalation").map((x) => x.what), ['Case escalation rule "Esc", entries 2, 5 and 11', 'Case escalation rule "Esc2", entry 1']);
    assert.deepEqual(m.stop.filter((x) => x.part === "escalation").map((x) => x.what), ['Case escalation rule "Esc", entries 1 and 3', 'Case escalation rule "Esc2", entry 2']);
    assert.ok(m.checked.find((c) => c.id === "assignRules").text.endsWith("3 found"), "things are rules");
    assert.ok(m.checked.find((c) => c.id === "escalation").text.endsWith("4 found"));
    assert.ok(copyText(m).includes('Case assignment rule "Standard", entries 2, 4 and 10'));
    assert.ok(csvRows(m).some((r) => r[2] === 'Case escalation rule "Esc", entries 1 and 3'));
    assert.match(m.owner.find((x) => x.part === "assignRules").why, /these entries go to this person/);
    assert.match(m.owner.find((x) => x.what.includes('"Other"')).why, /this entry go to this person/);
  });

  await test("leaver check: a group with findings and an unfinished check says there may be more (page model, copy and CSV)", () => {
    const f = demoFacts(PAT.id, NOW);
    f.parts.programs.capped = true;
    f.parts.escalation = { state: "unreadable", raw: "boom" };
    f.parts.flows.unread = [{ label: "L", apiName: "L", plain: "x", raw: "" }];
    const m = analyze(f, { now: NOW });
    assert.equal(m.groupGap.stop, "2 checks for this group could not be finished (see below), so there may be more.");
    assert.equal(m.groupGap.owner, "2 checks for this group could not be finished (see below), so there may be more.");
    const copy = copyText(m);
    assert.equal(copy.split("for this group could not be finished (see below), so there may be more.").length, 3);
    const rows = csvRows(m).filter((r) => /so there may be more/.test(r[3]));
    assert.deepEqual(rows.map((r) => r[2]), ["Will stop working", "Needs a new owner"]);
    assert.ok(text("tools", "leaver-check", "leaver-check.js").includes("m.groupGap?.stop"));
    // one check: singular
    const g = demoFacts(PAT.id, NOW);
    g.parts.programs.capped = true;
    assert.equal(analyze(g, { now: NOW }).groupGap.stop, "1 check for this group could not be finished (see below), so there may be more.");
    assert.equal(analyze(g, { now: NOW }).groupGap.owner, "");
    // nothing unfinished: no line; an empty group keeps its own text and gets no gap line
    const clean = model(PAT);
    assert.deepEqual(clean.groupGap, { stop: "", owner: "" });
    assert.ok(!copyText(clean).includes("so there may be more"));
    assert.ok(!csvRows(clean).some((r) => /so there may be more/.test(r[3])));
    const e = demoFacts(SAM.id, NOW);
    e.parts.programs.capped = true;
    const me = analyze(e, { now: NOW });
    assert.equal(me.groupGap.stop, "");
    assert.match(me.emptyText.stop, /^Nothing found, but 1 check/);
  });

  await test("leaver check: demo dates are relative to the day it runs (past for last run and waiting since, ahead for next run)", () => {
    for (const now of [new Date(), new Date("2030-06-15T12:00:00Z"), NOW]) {
      const f = demoFacts(PAT.id, now);
      const t = (x) => new Date(x).getTime();
      for (const r of f.parts.cron.rows) { if (r.previous) assert.ok(t(r.previous) <= now.getTime(), "last run is in the past"); if (r.next) assert.ok(t(r.next) > now.getTime() && t(r.next) - now.getTime() < 3 * 86400000, "next run is soon"); }
      for (const r of f.parts.approvals.rows) assert.ok(t(r.since) < now.getTime());
      assert.ok(t(f.parts.oauth.rows[0].lastUsed) < now.getTime());
      assert.ok(t(f.parts.programs.rows[0].last) < now.getTime());
      assert.ok(t(f.readAt) <= now.getTime());
    }
    assert.ok(!/20[23]\d-\d\d-\d\dT/.test(text("tools", "leaver-check", "leaver-check-demo.js")), "no fixed dates in the demo");
    assert.deepEqual(demoFacts(PAT.id, NOW), demoFacts(PAT.id, NOW), "same now, same facts");
  });

  // ---------- the reader, against a fake GET-only org ----------

  await test("leaver check reader: one of each dependency is found through GET-only reads", async () => {
    const uid = "005000000000001AAA";
    const def = (n, o = {}) => ({ DurableId: `30000000000000${n}AAA`, ApiName: o.api, Label: o.label, ProcessType: "AutoLaunchedFlow", IsActive: o.active !== false, ActiveVersionId: o.active === false ? null : `30100000000000${n}AAA`, LatestVersionId: `30100000000000${n}AAA`, ManageableState: "unmanaged" });
    const org = fakeOrg({
      rows: {
        cron: [{ Id: "08e000000000001AAA", CronJobDetail: { Name: "Nightly job", JobType: "7" }, State: "WAITING", NextFireTime: "2027-01-06T01:00:00.000Z", PreviousFireTime: null }, { Id: "08e000000000002AAA", CronJobDetail: { Name: "Done", JobType: "7" }, State: "COMPLETE" }],
        dashboards: [{ Id: "01Z000000000001AAA", Title: "Sales", FolderName: "Shared" }],
        oauth: [{ Id: "0Cq1", AppName: "Billing Sync", LastUsedDate: "2027-01-01T00:00:00.000Z", UseCount: 3 }, { Id: "0Cq2", AppName: "Billing Sync", LastUsedDate: "2027-01-03T00:00:00.000Z", UseCount: 4 }],
        logins: [
          { LoginType: "Remote Access 2.0", LoginSubType: "OAuth JWT Bearer", Application: "Billing Sync", Status: "Success", n: 2, m: "2027-01-03T00:00:00.000Z" },
          { LoginType: "Remote Access 2.0", LoginSubType: "OAuth Web Server Flow", Application: "Mobile", Status: "Success", n: 1, m: "2027-01-03T00:00:00.000Z" },
        ],
        approvals: [{ Id: "04i1", CreatedDate: "2026-12-30T00:00:00.000Z", ProcessInstance: { TargetObjectId: "006000000000001AAA", TargetObject: { Name: "Big deal", Type: "Opportunity" }, ProcessDefinition: { Name: "Discount" } } }],
        emailServices: [{ Id: "0Ae1", LocalPart: "orders", EmailDomainName: "example.com", IsActive: true, Function: { FunctionName: "Order intake" } }],
        authProviders: [{ Id: "0SO1", FriendlyName: "Example SSO" }],
        managees: [{ Id: "005000000000011AAA", Name: "Riley Report" }],
        delegates: [{ Id: "005000000000013AAA", Name: "Casey Delegate" }],
        sites: [{ Id: "0DM1", Name: "Help Centre" }],
        queueMine: [{ GroupId: "00G000000000001AAA", Group: { Name: "Alone queue" } }, { GroupId: "00G000000000002AAA", Group: { Name: "Shared queue" } }],
        queueMembers: [{ GroupId: "00G000000000001AAA", UserOrGroupId: uid }, { GroupId: "00G000000000002AAA", UserOrGroupId: uid }, { GroupId: "00G000000000002AAA", UserOrGroupId: "005000000000099AAA" }],
      },
      counts: { Case: 4, Account: 10 },
      flows: [def(1, { api: "Names_pat", label: "Names Pat" }), def(2, { api: "Names_nobody", label: "Names nobody" }), def(3, { api: "By_id", label: "By id" }), def(4, { api: "Off", label: "Off", active: false })],
      flowMeta: {
        "301000000000001AAA": { label: "Names Pat", assignments: [{ name: "Set_owner", label: "Set owner", assignmentItems: [{ assignToReference: "x", value: { stringValue: "PAT.EXAMPLE@example.com" } }] }] },
        "301000000000002AAA": { label: "Names nobody", assignments: [{ name: "A", label: "A", assignmentItems: [] }] },
        "301000000000003AAA": { label: "By id", recordUpdates: [{ name: "Upd", label: "Upd", filters: [{ field: "OwnerId", value: { stringValue: "005000000000001" } }] }] },
      },
      meta: {
        caseSettings: { defaultCaseOwner: "Pat.Example@example.com", defaultCaseOwnerType: "User", defaultCaseUser: "someone.else@example.com", emailToCase: { routingAddresses: [{ routingName: "Support inbox", caseOwner: "pat.example@example.com", caseOwnerType: "User" }, { routingName: "Queue inbox", caseOwner: "pat.example@example.com", caseOwnerType: "Queue" }] } },
        AssignmentRules: wrap(
          ruleXml("AssignmentRules", "Case", asgRule("Standard", "true", ["pat.example@example.com", "other@example.com"]) + asgRule("Old", "false", ["pat.example@example.com"])),
          ruleXml("AssignmentRules", "Lead", asgRule("Web", "true", ["other@example.com", "pat.example@example.com"]))),
        EscalationRules: wrap(ruleXml("EscalationRules", "Case", "<escalationRule><fullName>Esc</fullName><active>true</active><ruleEntry><escalationAction><assignedTo>pat.example@example.com</assignedTo><assignedToType>User</assignedToType></escalationAction></ruleEntry><ruleEntry><escalationAction><notifyTo>pat.example@example.com</notifyTo></escalationAction></ruleEntry></escalationRule>")),
      },
    });
    const facts = await readLeaverFacts(org.api, { id: uid }, { now: NOW });
    assert.ok(org.urls.length > 10);
    assert.ok(org.queries.every((q) => /^SELECT /.test(q)), "SELECT only");
    assert.ok(!org.queries.some((q) => /DeleteToken/.test(q)), "no token column is read");
    const m = analyze(facts, { now: NOW, timeZone: "UTC" });
    assert.ok(!m.partial, JSON.stringify(m.gaps));
    const parts = (arr) => [...new Set(arr.map((f) => f.part))].sort();
    assert.deepEqual(parts(m.stop), ["approvals", "authProviders", "cron", "dashboards", "emailServices", "escalation", "oauth"]);
    assert.deepEqual(parts(m.owner), ["assignRules", "caseSettings", "count:Account", "count:Case", "delegates", "escalation", "flows", "managees", "queues", "sites"]);
    assert.equal(m.stop.filter((f) => f.part === "cron").length, 1, "the finished job is not listed");
    assert.ok(m.stop.find((f) => f.part === "cron").what.includes("Nightly job"));
    assert.match(m.stop.find((f) => f.part === "oauth").detail, /2 saved sign-ins, used 7 times/);
    assert.match(m.stop.find((f) => f.part === "oauth").detail, /As a program: .*2 sign-ins/, "the app that also signs in as a program is one finding");
    assert.equal(m.stop.find((f) => f.part === "programs"), undefined, "Billing Sync is not listed twice; Mobile is a person's own sign-in, not a program");
    assert.deepEqual(m.owner.filter((f) => f.part === "queues").map((f) => f.what), ["Alone queue"]);
    assert.deepEqual(m.owner.filter((f) => f.part === "assignRules").map((f) => f.what).sort(), ['Case assignment rule "Standard", entry 1', 'Lead assignment rule "Web", entry 2']);
    assert.deepEqual(m.owner.filter((f) => f.part === "caseSettings").map((f) => f.kind).sort(), ["Default case owner", "Email-to-case owner"]);
    assert.deepEqual(m.owner.filter((f) => f.part === "flows").map((f) => f.what), ["By id (By_id)", "Names Pat (Names_pat)"]);
    assert.ok(m.owner.find((f) => f.what.startsWith("By id")).detail.startsWith("Names them by Id"));
    assert.ok(m.owner.find((f) => f.what.startsWith("Names Pat")).detail.startsWith("Names them by username"));
    assert.ok(m.owner.some((f) => f.part === "escalation" && /entry 1/.test(f.what)) && m.stop.some((f) => f.part === "escalation" && /entry 2/.test(f.what)));
    assert.ok(m.checked.find((c) => c.id === "programs").text.includes("1 found"));
    assert.equal(m.owner.find((f) => f.part === "count:Case").what, "4 open cases");
    assert.ok(m.checked.find((c) => c.id === "flows").text.includes("3 of 3 active flows looked into"));
  });

  await test("leaver check reader: program sign-ins are ONE summary of all rows (no LIMIT, no raw rows), counted per how and app", async () => {
    const org = fakeOrg({ rows: { logins: [
      { LoginType: "Remote Access 2.0", LoginSubType: "OAuth JWT Bearer", Application: "Billing Sync", Status: "Success", n: 5000, m: "2027-01-03T00:00:00.000Z" },
      { LoginType: "Remote Access 2.0", LoginSubType: "OAuth JWT Bearer", Application: "Billing Sync", Status: "Failed: Missing Consumer Key Parameter", n: 3, m: "2027-01-04T00:00:00.000Z" },
      { LoginType: "Remote Access 2.0", LoginSubType: "OAuth Web Server Flow", Application: "Mobile", Status: "Success", n: 40, m: "2027-01-03T00:00:00.000Z" },
    ] } });
    const facts = await readLeaverFacts(org.api, { id: "005000000000001AAA" }, { now: NOW });
    const q = org.queries.find((x) => /FROM LoginHistory/.test(x));
    assert.match(q, /^SELECT LoginType, LoginSubType, Application, Status, COUNT\(Id\) n, MAX\(LoginTime\) m FROM LoginHistory WHERE UserId = '005000000000001AAA' AND LoginTime >= LAST_N_DAYS:30 AND LoginType IN \(/);
    assert.match(q, /GROUP BY LoginType, LoginSubType, Application, Status$/);
    assert.ok(!/LIMIT|ORDER BY/.test(q), "no row cap");
    const p = facts.parts.programs;
    assert.equal(p.state, "read");
    assert.deepEqual(p.rows.map((r) => [r.application, r.count, r.last]), [["Billing Sync", 5003, "2027-01-04T00:00:00.000Z"]], "counts add up past 2,000; a person's web sign-in is not a program");
    assert.ok(!p.capped && !p.appsUnread);
    assert.ok(!analyze(facts, { now: NOW }).gaps.some((g) => /Program sign-ins/.test(g)));
  });

  await test("leaver check reader: when Salesforce refuses grouping by Application, it asks again without it and says the app names are unknown", async () => {
    const org = fakeOrg({ fail: { "Application, Status": "Grouping by Application is not allowed" }, rows: { logins: [
      { LoginType: "Remote Access 2.0", LoginSubType: "OAuth JWT Bearer", Status: "Success", n: 7, m: "2027-01-03T00:00:00.000Z" },
    ] } });
    const facts = await readLeaverFacts(org.api, { id: "005000000000001AAA" }, { now: NOW });
    const qs = org.queries.filter((x) => /FROM LoginHistory/.test(x));
    assert.equal(qs.length, 2);
    assert.match(qs[1], /^SELECT LoginType, LoginSubType, Status, COUNT\(Id\) n, MAX\(LoginTime\) m FROM LoginHistory/);
    assert.match(qs[1], /GROUP BY LoginType, LoginSubType, Status$/);
    const p = facts.parts.programs;
    assert.equal(p.state, "read");
    assert.equal(p.appsUnread, true);
    assert.deepEqual(p.rows.map((r) => [r.application, r.count]), [["", 7]]);
    const m = analyze(facts, { now: NOW });
    assert.match(m.checked.find((c) => c.id === "programs").text, /app names could not be read/);
  });

  await test("leaver check reader: a summary of 2,000 groups is a named gap, and a refused summary is 'could not be checked', never none", async () => {
    const many = Array.from({ length: 2000 }, (_, i) => ({ LoginType: "Remote Access 2.0", LoginSubType: "OAuth JWT Bearer", Application: `App ${i}`, Status: "Success", n: 1, m: "2027-01-03T00:00:00.000Z" }));
    const org = fakeOrg({ rows: { logins: many } });
    const facts = await readLeaverFacts(org.api, { id: "005000000000001AAA" }, { now: NOW });
    assert.equal(facts.parts.programs.capped, true);
    assert.equal(facts.parts.programs.rows.length, 2000);
    const m = analyze(facts, { now: NOW });
    assert.ok(m.partial && m.gaps.some((g) => /Program sign-ins: .*limit of 2,000 groups/.test(g)));
    assert.equal(m.checked.find((c) => c.id === "programs").state, "partial");
    const org2 = fakeOrg({ fail: { "FROM LoginHistory": "INSUFFICIENT_ACCESS here" } });
    const f2 = await readLeaverFacts(org2.api, { id: "005000000000001AAA" }, { now: NOW });
    assert.equal(f2.parts.programs.state, "unreadable");
    const m2 = analyze(f2, { now: NOW });
    assert.ok(m2.partial && m2.checked.find((c) => c.id === "programs").state === "unread");
    assert.equal(org2.queries.filter((x) => /FROM LoginHistory/.test(x)).length, 2, "the fallback was tried before giving up");
  });

  await test("leaver check reader: a user with nothing gets an answer that lists the checks and is not partial", async () => {
    const org = fakeOrg({ user: SAM });
    const m = analyze(await readLeaverFacts(org.api, { id: SAM.id }, { now: NOW }), { now: NOW });
    assert.equal(m.headline.text, "Nothing found in what was checked.");
    assert.equal(m.checked.length, PARTS.length);
    assert.ok(m.checked.every((c) => c.state === "none"), JSON.stringify(m.checked.filter((c) => c.state !== "none")));
  });

  await test("leaver check reader: failed reads are named and never read as 'none'", async () => {
    const org = fakeOrg({ rows: { managees: [{ Id: "005000000000011AAA", Name: "Riley" }] }, fail: { "FROM CronTrigger": "INSUFFICIENT_ACCESS here", "FROM Lead": "Lead is down", "meta:AssignmentRules": "x", "FROM Site": "no" } });
    const m = analyze(await readLeaverFacts(org.api, { id: PAT.id }, { now: NOW }), { now: NOW });
    assert.ok(m.partial && m.summary === "Not a full answer");
    assert.deepEqual(m.unreadParts.map((c) => c.id).sort(), ["assignRules", "count:Lead", "cron", "sites"]);
    assert.ok(m.owner.some((f) => f.part === "managees"), "the readable part is still shown");
    assert.ok(m.checked.filter((c) => c.state === "unread").every((c) => /Could not be checked: /.test(c.text)));
    assert.ok(m.raws.length >= 3);
    assert.match(m.headline.text, /Not a full answer/);
  });

  await test("leaver check reader: the approvals query falls back when the org refuses the record-name columns", async () => {
    const org = fakeOrg();
    const real = org.api.fetch;
    org.api.fetch = async (url, o) => {
      const q = new URL(url, "http://x").searchParams.get("q") || "";
      if (/ProcessInstance\.TargetObject\.Name/.test(q)) return { ok: false, status: 400, text: async () => JSON.stringify([{ message: "No such column 'Name' on entity 'x'", errorCode: "INVALID_FIELD" }]) };
      return real(url, o);
    };
    const f = await readLeaverFacts(org.api, { id: PAT.id }, { now: NOW });
    assert.equal(f.parts.approvals.state, "read");
  });

  await test("leaver check reader: Stop leaves flows named as not looked into and the answer is not full", async () => {
    const flows = [1, 2, 3].map((n) => ({ DurableId: `30000000000000${n}AAA`, ApiName: `F${n}`, Label: `F${n}`, ProcessType: "AutoLaunchedFlow", IsActive: true, ActiveVersionId: `30100000000000${n}AAA`, LatestVersionId: `30100000000000${n}AAA`, ManageableState: "unmanaged" }));
    const org = fakeOrg({ flows, flowMeta: Object.fromEntries(flows.map((f) => [f.ActiveVersionId, { label: f.Label }])) });
    let stop = false;
    const facts = await readLeaverFacts(org.api, { id: PAT.id }, { now: NOW, progress: (t) => { if (/Looking inside the flows \(0 of/.test(t)) stop = true; }, shouldStop: () => stop });
    const m = analyze(facts, { now: NOW });
    assert.ok(m.partial);
    assert.equal(facts.parts.flows.unread.length, 3);
    assert.ok(facts.parts.flows.unread.every((u) => u.stopped));
    assert.ok(m.gaps.some((g) => /pressed Stop/.test(g)));
    assert.notEqual(m.headline.text, "Nothing found in what was checked.");
  });

  await test("leaver check reader: a bad user Id and a missing user stop with a plain error", async () => {
    await assert.rejects(() => readLeaverFacts(fakeOrg().api, { id: "001000000000001AAA" }, {}), /user Id/);
    const org = fakeOrg();
    const f = org.api.fetch;
    org.api.fetch = async (u, o) => (/FROM(%20|\+)User(%20|\+)WHERE(%20|\+)Id/.test(String(u)) ? { ok: true, status: 200, text: async () => JSON.stringify({ done: true, totalSize: 0, records: [] }) } : f(u, o));
    await assert.rejects(() => readLeaverFacts(org.api, { id: PAT.id }, {}), /not found/);
  });

  // ---------- demo, registration and guards ----------

  await test("leaver check: the demo has a user with each kind, one with none and one with failed reads", () => {
    assert.equal(DEMO_USERS.length, 3);
    for (const u of DEMO_USERS) assert.ok(/@example\.com$/.test(u.username), u.username);
    assert.ok(findingsOf(demoFacts(PAT.id, NOW)).length >= 25);
    assert.equal(findingsOf(demoFacts(SAM.id, NOW)).length, 0);
    assert.equal(model(ALEX).unreadParts.length, 2);
  });

  await test("leaver check: registered in the tool list, feedback and the issue forms", () => {
    const t = TOOLS.find((x) => x.id === "leaver-check");
    assert.ok(t && t.page === "tools/leaver-check/leaver-check.html" && !t.group && t.title === "What breaks if this person leaves?");
    const ids = TOOLS.map((x) => x.id);
    assert.ok(ids.indexOf("leaver-check") === ids.indexOf("email-check") + 1 && TOOLS.find((x) => x.id === "leaver-check").section === "problems", "in Problems and tickets, right after email-check");
    assert.equal(FEEDBACK_TOOLS.leaver, `${t.title} (extension)`);
    for (const f of ["bug.yml", "enhancement.yml"]) assert.ok(readFileSync(path.join(here, "..", "..", ".github", "ISSUE_TEMPLATE", f), "utf-8").includes(`- ${t.title} (extension)`));
  });

  await test("leaver check: licence lines; no innerHTML, storage, write verbs or outside hosts; pure files stay pure; imports stay in shared/ or the folder", () => {
    const LICENCE = "Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,";
    const files = ["leaver-check.html", "leaver-check.js", "leaver-check-read.js", "leaver-check-logic.js", "leaver-check-demo.js", "leaver-check.css"].map((f) => `tools/leaver-check/${f}`);
    files.push("shared/rule-xml.js");
    for (const f of files) {
      const t = text(f);
      assert.ok(t.slice(0, 400).includes(LICENCE), `${f} lacks the licence line`);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.storage", "document.write", "eval(", "new Function"]) assert.ok(!t.includes(bad), `${f} uses ${bad}`);
    }
    for (const f of ["tools/leaver-check/leaver-check-logic.js", "tools/leaver-check/leaver-check-demo.js", "shared/rule-xml.js"]) {
      const t = text(f);
      for (const bad of ["document.", "window.", "fetch(", "chrome.", "location.", "XMLHttpRequest", "navigator"]) assert.ok(!t.includes(bad), `${f} contains ${bad}`);
    }
    const strip = (s) => s.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const f of ["leaver-check-read.js", "leaver-check.js", "leaver-check-logic.js", "leaver-check-demo.js"]) {
      assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT|POST|PATCH|PUT)\b/.test(strip(text("tools/leaver-check", f))), `${f} has a write verb`);
      assert.ok(!/\bmethod\s*:/.test(text("tools/leaver-check", f)));
    }
    assert.ok(!/api\.(post|put|patch|delete)\b/.test(text("tools/leaver-check/leaver-check-read.js")));
    assert.ok(!/https?:\/\/(?!\$\{HOST\})/.test(strip(text("tools/leaver-check/leaver-check.js"))), "the page names a host other than the org's");
    const read = text("tools/leaver-check/leaver-check-read.js");
    assert.deepEqual([...read.matchAll(/readMetadata\(api, "(\w+)"/g)].map((m) => m[1]).sort(), ["AssignmentRules", "EscalationRules"], "the allow-list is only used, not widened");
    for (const f of ["leaver-check.js", "leaver-check-read.js", "leaver-check-logic.js", "leaver-check-demo.js"]) {
      for (const m of text("tools/leaver-check", f).matchAll(/from\s+"(\.[^"]+)"/g)) {
        const target = path.posix.normalize(path.posix.join("tools/leaver-check", m[1]));
        assert.ok(target.startsWith("shared/") || target.startsWith("tools/leaver-check/"), `${f} imports ${m[1]}`);
      }
    }
    assert.ok(!/DeleteToken/.test(strip(read)), "the OAuth token column is never read");
  });

  await test("leaver check: page wording and shared parts (#248)", () => {
    const html = text("tools", "leaver-check", "leaver-check.html");
    const js = text("tools", "leaver-check", "leaver-check.js");
    const hints = (text("tools", "leaver-check", "leaver-check-demo.js").match(/export const DEMO_HINTS = \[([\s\S]*?)\n\];/)[1].match(/^  "/gm) || []).length;
    assert.ok(hints >= 1 && html.includes('<summary id="demoHintTitle">') && !/Things to try in this demo \(\d+\)/.test(html), "the demo fold count is not hard-coded");
    assert.ok(js.includes("`Things to try in this demo (${DEMO_HINTS.length})`"), "the count comes from DEMO_HINTS");
    assert.ok(/<details class="demo-try"[^>]*hidden>/.test(html));
    assert.ok(html.includes('<p class="footer" id="footer">Read-only: nothing in Salesforce is changed.</p>'));
    assert.ok(!html.includes("It only reads"));
    assert.ok(js.includes("makeCombo(") && js.includes("renderUser") && js.includes("USER_NOT_FOUND") && js.includes("focusQuietly"));
    assert.ok(js.includes('setDisabledReason($("#find")') && js.includes("Choose a user first."));
    assert.ok(!js.includes("input.focus()") && !js.includes('"focus", () =>'), "no list opens on focus");
    assert.ok(js.includes("showDemoOrg") && !js.includes("function orgKind"));
  });
}

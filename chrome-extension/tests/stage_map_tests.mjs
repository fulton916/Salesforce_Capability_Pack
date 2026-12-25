// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Opportunity stage map". Called from run_tests.mjs with its shared `test` function.
// Made-up stages are read through a fake org that answers the page's own queries, so reader and rules are tested together.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import { analyze, csvName, csvRows, csvText, decodeValueName, downloadedWords, flaggedRows, headPieces, headWidth, lookLines, oddities, recordTypeWords, shownRows, uncheckedWords, OPEN_HEADER, ariaSort, countWords, emptyWords, isSearching, nextSort, sortTitle } from "../tools/stage-map/stage-map-logic.js";
import { readStageMap, processMetaSoql, STAGE_SOQL, PROCESS_SOQL, RECORD_TYPE_SOQL, OPEN_SOQL } from "../tools/stage-map/stage-map-read.js";
import { DEMO_CASES, demoFetch } from "../tools/stage-map/stage-map-demo.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (...p) => readFileSync(ext(...p), "utf-8");
const NOW = new Date("2027-01-05T12:00:00.000Z");

const api = (fetchImpl) => new SfApi({ apiHost: "example.invalid", sessionId: "x", fetchImpl });
const factsOf = (fetchImpl) => readStageMap(api(fetchImpl), { now: NOW });
const modelOf = async (fetchImpl) => analyze(await factsOf(fetchImpl));
const demo = (caseId) => modelOf(demoFetch(caseId));
const flags = (model) => model.rows.flatMap((r) => r.flags.map((f) => `${r.label}: ${f.code}`));
const row = (model, label) => model.rows.find((r) => r.label === label);

// ---------- a small fake org ----------

const st = (name, prob = 10, cat = "Pipeline", more = {}) => ({ ApiName: name, MasterLabel: name, IsActive: true, IsClosed: false, IsWon: false, DefaultProbability: prob, ForecastCategory: cat, ForecastCategoryName: cat === "Forecast" ? "Commit" : cat === "BestCase" ? "Best Case" : cat, SortOrder: null, ...more });
const WON = st("Closed Won", 100, "Closed", { IsClosed: true, IsWon: true });
const LOST = st("Closed Lost", 0, "Omitted", { IsClosed: true });
const ordered = (...list) => list.map((s, i) => ({ ...s, SortOrder: i + 1 }));
const rt = (id, Name, BusinessProcessId, IsActive = true) => ({ Id: id, Name, IsActive, BusinessProcessId });

function org({ stages, processes = [], recordTypes = [], open = [], fail = null, status = 400, seen = [] }) {
  const answer = (code, body) => ({ ok: code < 300, status: code, text: async () => JSON.stringify(body) });
  const rows = (records) => answer(200, { totalSize: records.length, done: true, records });
  return async (address, init) => {
    seen.push({ address, init });
    const url = new URL(address);
    if (url.pathname.endsWith("/services/data/")) return answer(200, [{ version: "68.0" }]);
    const soql = url.searchParams.get("q");
    if (fail && fail.test(soql)) return answer(status, [{ errorCode: "INSUFFICIENT_ACCESS", message: "No." }]);
    if (soql === STAGE_SOQL) return rows(stages);
    if (soql === PROCESS_SOQL) return rows(processes.map((p) => ({ Id: p.id, Name: p.name, IsActive: p.isActive !== false })));
    if (soql === RECORD_TYPE_SOQL) return rows(recordTypes);
    if (soql === OPEN_SOQL) return rows(open.map(([StageName, n]) => ({ StageName, n })));
    const p = processes.find((x) => soql === processMetaSoql(x.id));
    assert.ok(p, `not understood: ${soql}`);
    assert.ok(url.pathname.includes("/tooling/query"), "Metadata is read with the Tooling API");
    return rows([{ Id: p.id, Metadata: { values: p.values?.map((valueName) => ({ valueName })) ?? null } }]);
  };
}

/** A tidy org: nothing to look at. */
const tidy = (more = {}) => ({
  stages: ordered(st("Prospecting"), st("Negotiation/Review", 90), WON, LOST),
  processes: [{ id: "bp1", name: "Sales", values: ["Prospecting", "Negotiation%2FReview", "Closed Won", "Closed Lost"] }],
  recordTypes: [rt("rt1", "Standard", "bp1")],
  open: [["Prospecting", 3]],
  ...more,
});

export async function run(test) {
  console.log("stage map");

  await test("stage map: names from a sales process are decoded; a run that is not valid stays as it is", () => {
    assert.equal(decodeValueName("Id%2E Decision Makers"), "Id. Decision Makers");
    assert.equal(decodeValueName("Proposal%2FPrice Quote"), "Proposal/Price Quote");
    assert.equal(decodeValueName("ZZ333 Verbal%2C 50%25 %2F Legal appr%2E"), "ZZ333 Verbal, 50% / Legal appr.");
    assert.equal(decodeValueName("ZZ333 Négo %28%2B%29 %26 %27fin%27 %3D %231"), "ZZ333 Négo (+) & 'fin' = #1");
    assert.equal(decodeValueName("100% sure"), "100% sure");
    assert.equal(decodeValueName("%E9 x%2F"), "%E9 x/");
  });

  await test("stage map: 'check this' rules; default stages are not flagged; one entry when two rules hit", () => {
    const defaults = [[10, "Pipeline"], [20, "Pipeline"], [50, "Pipeline"], [60, "Pipeline"], [70, "Pipeline"], [75, "Pipeline"], [90, "Pipeline"]];
    for (const [p, c] of defaults) assert.equal(oddities(st("x", p, c)), "", `${p} ${c}`);
    assert.equal(oddities(WON), "");
    assert.equal(oddities(LOST), "");
    assert.match(oddities({ ...WON, DefaultProbability: 90 }), /^won stage with probability 90%, not 100%$/);
    assert.match(oddities({ ...WON, ForecastCategory: "Pipeline", ForecastCategoryName: "Pipeline" }), /not Closed/);
    assert.match(oddities({ ...LOST, DefaultProbability: 10 }), /^lost stage with probability 10%, not 0%$/);
    assert.match(oddities({ ...LOST, ForecastCategory: "Pipeline", ForecastCategoryName: "Pipeline", DefaultProbability: 5 }), /not 0% and forecast category Pipeline, not Omitted/);
    assert.match(oddities(st("x", 40, "Closed")), /^open stage with forecast category Closed$/);
    assert.match(oddities(st("x", 100)), /probability 100%/);
    assert.match(oddities(st("x", 50, "Omitted")), /Omitted but probability 50%/);
    assert.equal(oddities(st("x", 49, "Omitted")), "");
    assert.match(oddities(st("x", 49, "Forecast")), /Commit but probability 49%/);
    assert.equal(oddities(st("x", 50, "Forecast")), "");
    assert.equal(oddities(st("x", 10, "BestCase")), "");
  });

  await test("stage map: an open stage at 100% says the probability once", () => {
    assert.equal(oddities(st("x", 100, "Omitted")), "open stage with probability 100% and forecast category Omitted");
    assert.equal(oddities(st("x", 75, "Omitted")), "open stage with forecast category Omitted but probability 75%");
    assert.equal(oddities(st("x", 100, "Closed")), "open stage with forecast category Closed and probability 100%");
    assert.equal(oddities(st("x", 40, "Closed")), "open stage with forecast category Closed");
    assert.equal(oddities(st("x", 100, "Forecast")), "open stage with probability 100%");
    assert.equal(oddities(st("x", 30, "Forecast")), "open stage with forecast category Commit but probability 30%");
  });

  await test("stage map: the reader asks its five reads, decodes names and is GET only", async () => {
    const seen = [];
    const facts = await factsOf(org(tidy({ seen })));
    assert.equal(facts.apiVersion, "68.0");
    assert.equal(seen.length, 1 + 4 + 1, "versions, four queries, one Tooling read per process");
    assert.ok(seen.every((s) => !s.init?.method && !s.init?.body), "no method or body is ever set");
    const model = analyze(facts);
    assert.equal(row(model, "Negotiation/Review").cells[0].text, "Yes");
    assert.deepEqual(flags(model), []);
    assert.deepEqual(model.headline, { tone: "good", text: "Nothing needs a look." });
    assert.equal(model.columns[0].processName, "Sales");
    assert.equal(row(model, "Prospecting").open, "3");
    assert.equal(row(model, "Closed Won").open, "0");
    assert.equal(row(model, "Closed Won").type, "Closed won");
    assert.equal(row(model, "Closed Lost").type, "Closed lost");
  });

  await test("stage map: further pages are followed, and rows Salesforce keeps back make the read fail", async () => {
    const base = org(tidy());
    const paged = async (address, init) => {
      const url = new URL(address);
      if (url.pathname.endsWith("/next")) return { ok: true, status: 200, text: async () => JSON.stringify({ totalSize: 2, done: true, records: [{ Id: "rt2", Name: "Second", IsActive: true, BusinessProcessId: "bp1" }] }) };
      if (url.searchParams.get("q") === RECORD_TYPE_SOQL) return { ok: true, status: 200, text: async () => JSON.stringify({ totalSize: 2, done: false, nextRecordsUrl: "/services/data/v68.0/query/next", records: [{ Id: "rt1", Name: "First", IsActive: true, BusinessProcessId: "bp1" }] }) };
      return base(address, init);
    };
    assert.deepEqual((await modelOf(paged)).columns.map((c) => c.name), ["First", "Second"]);
    const short = async (address, init) => (new URL(address).searchParams.get("q") === OPEN_SOQL ? { ok: true, status: 200, text: async () => JSON.stringify({ totalSize: 9, done: true, records: [] }) } : base(address, init));
    const model = await modelOf(short);
    assert.equal(row(model, "Prospecting").open, "not checked");
    assert.match(model.raws.join(" "), /Only 0 of 9 rows/);
  });

  await test("stage map demo: each planted problem is flagged once and nothing else is", async () => {
    const model = await demo("");
    assert.deepEqual(flags(model).sort(), ["Legal Review: no-process", "Pilot: inactive-open", "Verbal Agreement: check"]);
    assert.equal(model.headline.text, "3 stages need a look.");
    assert.equal(model.failed.length, 0);
    assert.equal(row(model, "Pilot").flags[0].text, "Inactive, but still on 3 open opportunities");
    assert.equal(row(model, "Verbal Agreement").flags[0].text, "Check this: open stage with forecast category Commit but probability 30%");
    for (const lookAlike of ["Cold Lead", "Negotiation/Review", "On Hold"]) assert.deepEqual(row(model, lookAlike).flags, [], lookAlike);
    assert.equal(row(model, "Cold Lead").active, "No");
    assert.equal(row(model, "Cold Lead").open, "0");
    assert.deepEqual(model.rows.slice(-2).map((r) => r.label), ["Cold Lead", "Pilot"], "inactive stages follow, by name");
    assert.equal(row(model, "Discovery").apiName, "Discovery_Call");
    assert.deepEqual(model.columns.map((c) => [c.name, c.processName, c.inactive]), [["Enterprise", "New Business", false], ["Mid-Market", "New Business", false], ["Renewal", "Renewal", false], ["Partner Resale", "Partner Sales", true]]);
    assert.equal(row(model, "Value Proposition").processes, "New Business, Services", "a process no record type uses still shows");
    assert.equal(row(model, "Legal Review").processes, "None");
    assert.equal(row(model, "Legal Review").cells[0].text, "No");
    assert.equal(row(model, "Proposal/Price Quote").cells[0].text, "Yes");
    assert.deepEqual(row(model, "Pilot").cells.map((c) => c.text), Array(4).fill("Not listed"), "inactive: never a 'No'");
    assert.equal(row(model, "Pilot").processes, "Not listed");
  });

  await test("stage map demo: no record types gives the full table without columns; no processes, no 'In no sales process'", async () => {
    const model = await demo("no-record-types");
    assert.equal(model.noRecordTypes, true);
    assert.equal(model.columns.length, 0);
    assert.equal(model.rows.length, 12);
    assert.deepEqual(flags(model).sort(), ["Pilot: inactive-open", "Verbal Agreement: check"]);
    assert.equal(row(model, "Legal Review").processes, "No sales processes");
    assert.equal(recordTypeWords(model), "This org has no opportunity record types, so every opportunity offers every active stage.");
  });

  await test("stage map: sales processes but no record types: a stage in none of them is not flagged", async () => {
    const stages = ordered(st("Prospecting"), st("Unused"), WON, LOST);
    const processes = [{ id: "bp1", name: "Sales", values: ["Prospecting", "Closed Won", "Closed Lost"] }];
    const model = await modelOf(org(tidy({ stages, processes, recordTypes: [] })));
    assert.deepEqual(flags(model), []);
    assert.deepEqual(lookLines(row(model, "Unused")), []);
    assert.equal(row(model, "Unused").processes, "None", "the column still says which processes hold it");
    assert.deepEqual(model.headline, { tone: "good", text: "Nothing needs a look." });
    assert.deepEqual(shownRows(model, true), []);

    // a process that cannot be read: still named and never an all-clear, but there is no flag it leaves open
    const partly = await modelOf(org(tidy({ stages, processes, recordTypes: [], fail: /SELECT Id, Metadata/ })));
    assert.deepEqual(flags(partly), []);
    assert.deepEqual(lookLines(row(partly, "Unused")), []);
    assert.equal(row(partly, "Unused").processes, "not checked: Sales");
    assert.ok(partly.failed.includes("The sales process “Sales” could not be read."));
    assert.equal(partly.headline.tone, "unsure");

    // an unread record type list is not "no record types"
    const unread = await modelOf(org(tidy({ stages, processes, recordTypes: [], fail: /FROM RecordType/ })));
    assert.deepEqual(flags(unread), ["Unused: no-process"]);
    assert.match(unread.headline.text, /Not everything could be read/);
  });

  await test("stage map demo: an unread process says 'not read', and no stage is claimed to be in none", async () => {
    const model = await demo("failed-process");
    assert.deepEqual(flags(model).sort(), ["Pilot: inactive-open", "Verbal Agreement: check"]);
    assert.ok(model.failed.includes("The sales process “Renewal” could not be read."));
    assert.match(model.raws.join(" "), /INSUFFICIENT_ACCESS/);
    const legal = row(model, "Legal Review");
    assert.equal(legal.processes, "not checked: Renewal");
    assert.deepEqual(lookLines(legal), ["Not checked: whether it is in a sales process"]);
    assert.equal(legal.cells[model.columns.findIndex((c) => c.name === "Renewal")].text, "not read");
    assert.equal(legal.cells[0].text, "No", "the processes that were read still answer");
    assert.equal(row(model, "Qualification").processes, "New Business; not checked: Renewal");
    assert.match(model.headline.text, /2 stages need a look\. Not everything could be read/);
  });

  await test("stage map demo: many record types, and every listed case loads", async () => {
    assert.equal((await demo("many-record-types")).columns.length, 14);
    for (const c of DEMO_CASES) assert.ok((await demo(c.id)).rows.length, c.id || "main");
  });

  await test("stage map: a stage on open opportunities that is not in the list gets its own row", async () => {
    const model = await modelOf(org(tidy({ open: [["prospecting", 2], ["Old Stage", 4]] })));
    assert.deepEqual(flags(model), ["Old Stage: deleted-open"]);
    assert.equal(model.rows.at(-1).active, "Not in the stage list");
    assert.equal(model.rows.at(-1).flags[0].text, "Not in the stage list, but on 4 open opportunities");
    assert.equal(row(model, "Prospecting").open, "2", "case does not make a second stage");
  });

  await test("stage map: inactive stages are never 'In no sales process' or 'check this'; none open, no flag", async () => {
    const stages = ordered(st("Prospecting"), WON, LOST, st("Gone", 100, "Closed", { IsActive: false }));
    const model = await modelOf(org(tidy({ stages, processes: [{ id: "bp1", name: "Sales", values: ["Prospecting", "Closed Won", "Closed Lost"] }], open: [] })));
    assert.deepEqual(flags(model), []);
  });

  await test("stage map: a failed stage read gives no table and reads nothing else; a 401 stops", async () => {
    const seen = [];
    const model = await modelOf(org(tidy({ fail: /FROM OpportunityStage/, seen })));
    assert.equal(model.stagesUnreadable, true);
    assert.equal(model.rows.length, 0);
    assert.equal(seen.length, 2);
    assert.match(model.failed[0], /stages could not be read/);
    assert.equal((await modelOf(org(tidy({ stages: [] })))).stagesUnreadable, true, "no stages at all is a failed read");
    await assert.rejects(factsOf(org(tidy({ fail: /FROM RecordType/, status: 401 }))), (e) => e.status === 401);
  });

  await test("stage map: after a 401, sales process reads still in flight write no more progress", async () => {
    const base = org(tidy({ processes: ["a", "b", "c"].map((x) => ({ id: `bp${x}`, name: x, values: ["Prospecting"] })) }));
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    const fetchImpl = async (address, init) => {
      const soql = new URL(address).searchParams.get("q");
      if (soql === processMetaSoql("bpa")) return { ok: false, status: 401, text: async () => JSON.stringify([{ errorCode: "INVALID_SESSION_ID", message: "Session expired" }]) };
      if (soql?.startsWith("SELECT Id, Metadata")) await held;
      return base(address, init);
    };
    const said = [];
    await assert.rejects(readStageMap(api(fetchImpl), { now: NOW, progress: (t) => said.push(t) }), (e) => e.status === 401);
    const before = [...said];
    release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(said, before);
  });

  await test("stage map: each failed read is named, its cells say so, and it is never an all-clear", async () => {
    const cases = [
      [/FROM BusinessProcess WHERE TableEnumOrId/, (m) => {
        assert.equal(row(m, "Prospecting").processes, "not checked");
        assert.equal(row(m, "Prospecting").cells[0].text, "not read");
        assert.equal(m.columns[0].processName, "not read");
      }],
      [/SELECT Id, Metadata/, (m) => {
        assert.equal(row(m, "Prospecting").cells[0].text, "not read");
        assert.equal(row(m, "Prospecting").processes, "not checked: Sales");
      }],
      [/FROM RecordType/, (m) => {
        assert.equal(m.recordTypesUnread, true);
        assert.equal(m.noRecordTypes, false);
        assert.equal(csvRows(m)[0][6], "Record types");
        assert.equal(csvRows(m)[1][6], "not checked");
      }],
      [/FROM Opportunity WHERE/, (m) => assert.equal(row(m, "Prospecting").open, "not checked")],
    ];
    for (const [fail, check] of cases) {
      const model = await modelOf(org(tidy({ fail })));
      assert.ok(model.failed.length, String(fail));
      assert.equal(model.headline.tone, "unsure", String(fail));
      assert.ok(!/Nothing needs a look/.test(model.headline.text), String(fail));
      check(model);
    }
  });

  await test("stage map: unread counts leave inactive stages marked 'Not checked'", async () => {
    const stages = ordered(st("Prospecting"), st("Old", 10, "Pipeline", { IsActive: false }));
    const model = await modelOf(org(tidy({ stages, processes: [{ id: "bp1", name: "Sales", values: ["Prospecting"] }], fail: /FROM Opportunity WHERE/ })));
    assert.deepEqual(lookLines(row(model, "Old")), ["Not checked: open opportunities on this inactive stage"]);
    assert.deepEqual(flaggedRows(model), []);
    assert.deepEqual(shownRows(model, true).map((r) => r.label), ["Old"], "not checked is not an all-clear");
    assert.equal(uncheckedWords(model, true), "Includes 1 stage that could not be fully checked: see “Not checked” under “Needs a look”.");
  });

  await test("stage map: the shortened table and its CSV keep the stages that could not be checked, and say so", async () => {
    const model = await demo("failed-process");
    assert.deepEqual(shownRows(model, true).map((r) => r.label), ["Verbal Agreement", "Legal Review", "Pilot"]);
    assert.ok(csvRows(model, { onlyFlagged: true }).some((r) => r[0] === "Legal Review" && r.at(-1) === "Not checked: whether it is in a sales process"));
    assert.equal(uncheckedWords(model, true), "Includes 1 stage that could not be fully checked: see “Not checked” under “Needs a look”.");
    assert.equal(uncheckedWords(model, false), "", "the full table needs no extra words");
    assert.equal(uncheckedWords(await demo(""), true), "");
    assert.equal(downloadedWords(model, true), "Downloaded 3 of 12 rows; the file says what could not be checked.");

    const noList = await modelOf(org(tidy({ fail: /FROM BusinessProcess WHERE TableEnumOrId/ })));
    assert.deepEqual(flaggedRows(noList), []);
    assert.equal(shownRows(noList, true).length, 4, "no sales process list: every active stage stays");
    assert.match(uncheckedWords(noList, true), /^Includes 4 stages /);
  });

  await test("stage map: a name found only on open opportunities is in the summary, and the download counts rows", async () => {
    const one = await modelOf(org(tidy({ open: [["Old Stage", 4]] })));
    assert.equal(one.summary, "4 stages (4 active) plus 1 stage name found only on open opportunities, 1 sales process, 1 record type");
    assert.equal(downloadedWords(one, false), "Downloaded 5 of 5 rows.");
    assert.equal(downloadedWords(one, true), "Downloaded 1 of 5 rows.");
    const two = await modelOf(org(tidy({ open: [["Old Stage", 4], ["Older Stage", 1]] })));
    assert.match(two.summary, /^4 stages \(4 active\) plus 2 stage names found only on open opportunities,/);
    assert.equal((await modelOf(org(tidy()))).summary, "4 stages (4 active), 1 sales process, 1 record type");
  });

  await test("stage map: 'Not listed' is explained wherever the table says it, and only then", async () => {
    const why = "“Not listed”: Salesforce leaves inactive stages out of sales processes.";
    const stages = ordered(st("Prospecting"), st("Negotiation/Review", 90), WON, LOST, st("Old", 10, "Pipeline", { IsActive: false }));
    const none = await modelOf(org(tidy({ stages, recordTypes: [] })));
    assert.equal(row(none, "Old").processes, "Not listed");
    assert.equal(recordTypeWords(none), `This org has no opportunity record types, so every opportunity offers every active stage. ${why}`);
    const unread = await modelOf(org(tidy({ stages, fail: /FROM RecordType/ })));
    assert.equal(row(unread, "Old").processes, "Not listed");
    assert.equal(recordTypeWords(unread), why);
    assert.equal(recordTypeWords(await demo("")), `Each record type has its own column: “Yes” means the stage is in that record type’s sales process. ${why}`);
    const tidyModel = await modelOf(org(tidy()));
    assert.ok(!recordTypeWords(tidyModel).includes("Not listed"));
    assert.equal(recordTypeWords(await modelOf(org(tidy({ fail: /FROM RecordType/ })))), "");
  });

  await test("stage map: a process value that matches no stage is named, and nothing is claimed to be in no process", async () => {
    const model = await modelOf(org(tidy({ processes: [{ id: "bp1", name: "Sales", values: ["Prospecting", "Mystery%2FStage", "Closed Won", "Closed Lost"] }] })));
    assert.match(model.failed[0], /“Mystery\/Stage”/);
    assert.deepEqual(flags(model), []);
    assert.deepEqual(lookLines(row(model, "Negotiation/Review")), ["Not checked: whether it is in a sales process"]);
    assert.equal(row(model, "Negotiation/Review").cells[0].text, "not checked");
    assert.equal(row(model, "Negotiation/Review").processes, "not checked");
  });

  await test("stage map: a record type's process that was not returned means 'not checked', never 'None'", async () => {
    const stages = ordered(st("Prospecting"), st("Held Elsewhere"), WON, LOST, st("Old", 10, "Pipeline", { IsActive: false }));
    const processes = [{ id: "bp1", name: "Sales", values: ["Prospecting", "Closed Won", "Closed Lost"] }];
    for (const [what, list] of [["one other process", processes], ["an empty process list", []]]) {
      const model = await modelOf(org(tidy({ stages, processes: list, recordTypes: [rt("rt1", "Standard", "bp-gone")] })));
      assert.ok(model.failed.includes("The sales process of the record type “Standard” was not returned."), what);
      const held = row(model, "Held Elsewhere");
      assert.deepEqual(flags(model), [], what);
      assert.equal(held.processes, "not checked", what);
      assert.deepEqual(lookLines(held), ["Not checked: whether it is in a sales process"], what);
      assert.equal(held.cells[0].text, "not read", what);
      assert.equal(row(model, "Old").processes, "Not listed", what);
    }
  });

  await test("stage map: one line per process, commas in a name kept; the comma list is unchanged", async () => {
    const name = "Sales, North and South";
    const model = await modelOf(org(tidy({ processes: [{ id: "bp1", name, values: ["Prospecting"] }, { id: "bp2", name: "Renewal", isActive: false, values: ["Prospecting"] }] })));
    assert.deepEqual(row(model, "Prospecting").processLines, [{ name: "Renewal", inactive: true }, { name, inactive: false }]);
    assert.equal(row(model, "Prospecting").processes, `Renewal (inactive), ${name}`);
  });

  await test("stage map: the page is told a process is inactive as a fact; a name that ends in '(inactive)' is left whole", async () => {
    const processes = [{ id: "bp1", name: "Old deals (inactive)", values: ["Prospecting"] }, { id: "bp2", name: "Renewal", isActive: false, values: ["Negotiation%2FReview"] }];
    const model = await modelOf(org(tidy({ processes })));
    assert.deepEqual(row(model, "Prospecting").processLines, [{ name: "Old deals (inactive)", inactive: false }]);
    assert.deepEqual(row(model, "Negotiation/Review").processLines, [{ name: "Renewal", inactive: true }]);
    assert.equal(row(model, "Negotiation/Review").processes, "Renewal (inactive)", "CSV and sorting keep one string");
    for (const search of ["renewal inactive", "renewal (inactive)"]) assert.deepEqual(shownRows(model, false, search).map((r) => r.label), ["Negotiation/Review"], search);
  });

  await test("stage map search: after a failed read the count line says a stage may be missing, once", async () => {
    const note = "Not everything could be read, so a stage may be missing here.";
    const failed = await demo("failed-process");
    const total = failed.rows.length;
    const shown = shownRows(failed, false, "renewal").length;
    assert.ok(shown > 0);
    assert.equal(countWords(failed, shown, "renewal"), `Showing ${shown} of ${total} rows. ${note}`);
    for (const search of ["", " - "]) assert.equal(countWords(failed, total, search), `Showing ${total} of ${total} rows`, "no search: unchanged");
    assert.equal(countWords(failed, 0, "zzz"), `Showing 0 of ${total} rows`, "the sentence in place of the table says it");
    assert.ok(emptyWords(failed, false, "zzz").endsWith(note));
    const fine = await demo("");
    assert.equal(countWords(fine, 2, "renewal"), `Showing 2 of ${fine.rows.length} rows`, "nothing failed: unchanged");
  });

  await test("stage map: a record type column widens gradually with its names, never in a jump", async () => {
    const width = (name, processName) => headWidth({ name: "n".repeat(name), processName: "p".repeat(processName) });
    for (let n = 1; n <= 91; n++) {
      for (const step of [width(n, 40) - width(n - 1, 40), width(40, n) - width(40, n - 1)]) assert.ok(step >= 0 && step <= 1, `at ${n}`);
    }
    assert.ok(width(80, 80) > width(40, 40) && width(80, 80) <= 180);
  });

  await test("stage map: a header name is cut so that no word of up to 20 letters can be split", () => {
    const pieces = (name) => headPieces(name).map((p) => (p.long ? `*${p.text}` : p.text));
    for (const word of ["Manufacturing", "Telecommunications", "Internationalization", "Children's"]) assert.deepEqual(pieces(word), [word]);
    assert.deepEqual(pieces("Process: Telecommunications EMEA"), ["Process: Telecommunications EMEA"]);
    assert.deepEqual(pieces("Manufacturing_EMEA_Telecommunications"), ["Manufacturing_", "EMEA_", "Telecommunications"]);
    assert.deepEqual(pieces("(Internationalization), Ltd"), ["(Internationalization), Ltd"]);
    assert.deepEqual(pieces("Sales(Internationalization)"), ["Sales", "(Internationalization)"]);
    assert.deepEqual(pieces("EnterpriseGovernmentRenewal2027"), ["*EnterpriseGovernmentRenewal2027"]);
    assert.deepEqual(pieces("T_EnterpriseGovernmentRenewal and more"), ["T_", "*EnterpriseGovernmentRenewal", " and more"]);
    assert.deepEqual(pieces("x".repeat(20)), ["x".repeat(20)]);
    assert.deepEqual(pieces("x".repeat(21)), [`*${"x".repeat(21)}`]);
    for (const dash of "-‐‒–—") assert.deepEqual(pieces(`אבגד${dash}😀Te`), [`אבגד${dash}`, "😀", "Te"], dash);
    // punctuation alone, up to the limit of a name, can always break
    for (const c of "_-()[].,!/&+'\"") assert.ok(headPieces(c.repeat(80)).every((p) => p.long || p.text.length <= 2), c);
    for (const name of ["", "A  B", "Négo (fin) / “Plus” – 50%", "x".repeat(80)]) assert.equal(headPieces(name).map((p) => p.text).join(""), name);
  });

  await test("stage map: letters of scripts the browser wraps by itself do not make a word beside them long", () => {
    const pieces = (name) => headPieces(name).map((p) => (p.long ? `*${p.text}` : p.text));
    for (const name of ["株式会社向けTelecommunications", "法人向けInternationalization", "カスタマーInternationalization", "Internationalization株式会社"]) {
      assert.deepEqual(pieces(name), [name]);
    }
    // Han, Hiragana, Katakana, Hangul, Thai, Lao, Khmer, Myanmar
    for (const c of ["社", "け", "カ", "회", "ก", "ກ", "ក", "က"]) {
      const beside = `${c.repeat(25)}Internationalization`;
      assert.deepEqual(pieces(beside), [beside], c);
      assert.deepEqual(pieces(`${c}${"x".repeat(21)}${c}`), [c, `*${"x".repeat(21)}`, c], c);
    }
  });

  await test("stage map: a line may break after an apostrophe or quote, but elisions stay on one line", () => {
    const pieces = (name) => headPieces(name).map((p) => (p.long ? `*${p.text}` : p.text));
    for (const word of ["O'Brien", "L'Oreal", "Children's", "'Counterrevolutionary'", "L'Internationalisation", "d’Internationalisation", "Internationalization'"]) {
      assert.deepEqual(pieces(word), [word]);
    }
    assert.deepEqual(pieces('Renewal"Internationalization"Team'), ['Renewal"', 'Internationalization"', "Team"]);
    assert.deepEqual(pieces("FY2025'Telecommunications"), ["FY2025'", "Telecommunications"]);
    assert.deepEqual(pieces("FY2025’Internationalisation"), ["FY2025’", "Internationalisation"]);
    assert.deepEqual(pieces("2025'Internationalisation"), ["2025'", "Internationalisation"]);
    assert.deepEqual(pieces("Internationalisation''Team"), ["Internationalisation''", "Team"]);
    assert.deepEqual(pieces("Renewal''Internationalization''Team"), ["Renewal''", "Internationalization''", "Team"]);
    assert.deepEqual(pieces("Segment2025'COUNTERREVOLUTIONARY"), ["Segment2025'", "COUNTERREVOLUTIONARY"]);
    assert.deepEqual(pieces("''Counterrevolutionary''Renewals"), ["''Counterrevolutionary''", "Renewals"]);
    assert.deepEqual(pieces(`'${"x".repeat(21)}'`), ["'", `*${"x".repeat(21)}`, "'"]);
  });

  await test("stage map: only an unbroken run of more than 20 may break anywhere, and no break falls inside a word", () => {
    const run = /^(?:(?:[\p{L}\p{N}]\p{M}*){21,}|(?:[\p{P}\p{S}]\p{M}*){21,})$/u;
    const hidden = /(?:[\p{L}\p{N}]\p{M}*){21}|(?:[\p{P}\p{S}]\p{M}*){21}/u;
    const parts = ["", "O", "s", "FY", "FY2025", "2025", "Team", "Internationalisation", "COUNTERREVOLUTIONARY", "x".repeat(21), "x".repeat(30), "e\u0301".repeat(20), "e\u0301".repeat(21), "-".repeat(25)];
    const joins = ["", " ", "'", "’", '"', "''", "_", ".", "(", "'(", ")'", "“", "”"];
    const names = [
      "FY2025'Telecommunications", "FY2025’Internationalisation", "2025'Internationalisation", "Internationalisation''Team",
      "Renewal''Internationalization''Team", "Segment2025'COUNTERREVOLUTIONARY", "''Counterrevolutionary''Renewals",
      "a'".repeat(40), "'".repeat(80), "Négo (fin) / “Plus” – 50%",
      ...parts.flatMap((a) => joins.flatMap((j) => parts.map((b) => `${j}${a}${j}${b}${j}`))),
    ];
    for (const name of names) {
      const pieces = headPieces(name);
      assert.equal(pieces.map((p) => p.text).join(""), name);
      for (const [i, p] of pieces.entries()) {
        assert.ok(p.long ? run.test(p.text) : !hidden.test(p.text), `${name}: ${p.text}`);
        if (i) assert.ok(!(/[\p{L}\p{N}]\p{M}*$/u.test(pieces[i - 1].text) && /^[\p{L}\p{N}]/u.test(p.text)), `${name}: cut inside a word before ${p.text}`);
      }
    }
  });

  await test("stage map: no header cell has a width cap that could split a word; an unseen copy of its words carries the cap", () => {
    const css = read("tools", "stage-map", "stage-map.css");
    const rules = (selector) => css.split("\n").filter((line) => line.startsWith(`${selector} {`)).join(" ");
    for (const cell of ["th.rt", "th.count"]) assert.ok(rules(cell) && !rules(cell).includes("max-width"), cell);
    for (const size of ["th.rt .size", "th.count .size"]) assert.match(rules(size), /max-width: \d+px;/, size);
    assert.match(rules(".tablewrap .size"), /visibility: hidden; min-width: min-content;/);
    assert.match(rules(".tablewrap .shown"), /width: 0; min-width: 100%;/);
    const page = read("tools", "stage-map", "stage-map.js");
    assert.ok(page.includes('el("div", { class: "size", "aria-hidden": "true" }, make()), el("div", { class: "shown" }, show())'));
    assert.ok(page.includes('sortHead("open", { class: "num count" }, () => OPEN_HEADER, true)'));
    // the unseen copy gets the arrow's room, never a second button
    assert.ok(page.includes("headText(() => [content(), sortArrow(col)].flat(), () => sortButton(col, content()))"));
  });

  await test("stage map: the browser cannot split a word in a record type or open count header", () => {
    const css = read("tools", "stage-map", "stage-map.css");
    // both take break-word from the .tablewrap rule unless this one, which is more specific, sets it back
    assert.match(css, /^\.tablewrap th\.rt, \.tablewrap th\.count \{ overflow-wrap: normal; \}$/m);
    const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
    assert.ok(!code.includes("word-break"));
    const anywhere = code.split("\n").filter((line) => /^[^{]*th\.(rt|count)[^{]*\{.*overflow-wrap: (anywhere|break-word)/.test(line));
    assert.deepEqual(anywhere.map((line) => line.split(" {")[0]), ["th.rt .long-word"]);
  });

  await test("stage map: Metadata without a list of stages is a failed read, not an empty process", async () => {
    const model = await modelOf(org(tidy({ processes: [{ id: "bp1", name: "Sales" }] })));
    assert.deepEqual(flags(model), []);
    assert.equal(row(model, "Prospecting").cells[0].text, "not read");
  });

  await test("stage map CSV: the same content as the table, the filter, failed reads named", async () => {
    const model = await demo("");
    const all = csvRows(model);
    assert.equal(all.length, 1 + model.rows.length);
    assert.deepEqual(all[0].slice(0, 6), ["Stage", "API name", "Type", "Active", "Probability", "Forecast category"]);
    assert.equal(all[0][9], "Partner Resale (process: Partner Sales) (inactive record type)");
    assert.equal(all[0].at(-2), OPEN_HEADER);
    const pilot = all.find((r) => r[0] === "Pilot");
    assert.deepEqual([pilot[3], pilot[6], pilot.at(-2), pilot.at(-1)], ["No", "Not listed", "3", "Inactive, but still on 3 open opportunities"]);
    assert.equal(csvRows(model, { onlyFlagged: true }).length, 4);
    assert.equal(shownRows(model, true).length, 3);
    assert.ok(csvText(model).startsWith("﻿Stage,API name,"));
    assert.equal(csvName(model, NOW, { onlyFlagged: true }), "opportunity-stage-map_2027-01-05_needs-a-look.csv");
    const partial = await demo("failed-process");
    const out = csvRows(partial);
    assert.ok(out.some((r) => r.includes("not read")));
    assert.ok(out.some((r) => r[0] === "The sales process “Renewal” could not be read."));
    assert.equal(csvName(partial, NOW), "opportunity-stage-map_2027-01-05_not-complete.csv");
  });

  const labels = (rows) => rows.map((r) => r.label);
  const found = (model, search, only = false) => labels(shownRows(model, only, search));

  await test("stage map search: label, API name, type, state, category, problem, process and record type; every word", async () => {
    const model = await demo("");
    assert.deepEqual(found(model, "discovery"), ["Discovery"], "label");
    assert.deepEqual(found(model, "discovery_call"), ["Discovery"], "API name, punctuation ignored");
    assert.deepEqual(found(model, "won"), ["Closed Won"], "type");
    assert.deepEqual(found(model, "commit"), ["Verbal Agreement"], "forecast category");
    assert.deepEqual(found(model, "no sales process"), ["Legal Review"], "the Needs a look text");
    assert.deepEqual(found(model, "services"), ["Value Proposition", "On Hold", "Closed Won", "Closed Lost"], "a sales process line");
    assert.deepEqual(found(model, "mid-market proposal"), ["Proposal/Price Quote"], "record type where Yes, words in any order");
    assert.deepEqual(found(model, "enterprise legal"), [], "not a record type where the answer is No");
    assert.deepEqual(found(model, "enterprise pilot"), [], "nor where it is Not listed");
    assert.deepEqual(found(model, "proposal zzz"), [], "every word must match");
    assert.equal(found(model, "  ").length, model.rows.length);
    assert.equal(isSearching(" - "), false);
    assert.equal(countWords(model, 3), "Showing 3 of 12 rows");
  });

  await test("stage map search: 'active' does not find inactive stages; 'inactive' does", async () => {
    const model = await demo("");
    const active = found(model, "active");
    assert.equal(active.length, 10);
    assert.ok(!active.includes("Pilot") && !active.includes("Cold Lead"));
    assert.deepEqual(found(model, "Inactive"), ["Cold Lead", "Pilot"]);
    assert.deepEqual(found(model, "active pilot"), []);
  });

  await test("stage map search: a record type whose cell could not be checked still finds the stage", async () => {
    const model = await demo("failed-process");
    const all = found(model, "renewal");
    assert.ok(all.includes("Legal Review"), "not read for the Renewal record type, and in 'not checked: Renewal'");
    const odd = await modelOf(org(tidy({ recordTypes: [rt("rt1", "Zebra", "bp1")], fail: /SELECT Id, Metadata/ })));
    assert.equal(found(odd, "zebra").length, 4);
    assert.equal(found(odd, "not checked").length, 4);
  });

  await test("stage map search: the sentence says what emptied the table, and a failed read is never an all-clear", async () => {
    const model = await demo("");
    const only = "“Show only stages that need a look”";
    assert.equal(emptyWords(model, false, "zzz"), "No stage matches your search.");
    assert.equal(emptyWords(model, true, "zzz"), "No stage matches your search.", "the switch alone leaves rows");
    assert.equal(emptyWords(model, true, "qualification"), `No row matches both your search and ${only}. Turn the switch off to see what your search finds (1 row).`);
    const clean = await modelOf(org(tidy()));
    assert.equal(emptyWords(clean, true), "No stage needs a look.");
    assert.equal(emptyWords(clean, true, "prospecting"), `${only} leaves no rows. Turn it off to see what your search finds (1 row).`);
    assert.equal(emptyWords(clean, true, "zzz"), `No stage matches your search, and ${only} leaves no rows either.`);

    const failed = await modelOf(org(tidy({ fail: /FROM RecordType/ })));
    const warning = " Not everything could be read, so a stage may be missing here.";
    assert.equal(emptyWords(failed, false, "standard"), `No stage matches your search.${warning}`);
    assert.ok(emptyWords(failed, true, "prospecting").endsWith(warning));
    assert.ok(emptyWords(failed, true, "zzz").endsWith(warning));
    assert.equal(emptyWords(failed, true), "No problem was found in what could be read, but not everything could be checked.");
  });

  await test("stage map search: the 'could not be fully checked' count is of the rows shown", async () => {
    const model = await demo("failed-process");
    assert.match(uncheckedWords(model, true, "legal"), /^Includes 1 stage /);
    assert.equal(uncheckedWords(model, true, "verbal"), "");
    assert.equal(uncheckedWords(model, false, "legal"), "");
    assert.equal(downloadedWords(model, true, "legal"), "Downloaded 1 of 12 rows; the file says what could not be checked.");
  });

  // rows made by hand: every kind of value, the unknown ones and ties
  const sortModel = () => {
    const cell = (state) => ({ state, text: state });
    const make = (label, more) => ({ label, apiName: label, deleted: false, type: "Open", active: "Yes", category: "Pipeline", processes: "A", processLines: [{ name: "A", inactive: false }], probabilityValue: 10, openValue: 1, open: "1", probability: "10%", cells: [cell("yes")], flags: [], notChecked: [], ...more });
    return {
      columns: [{ id: "rt1", name: "R" }], rows: [
        make("10 - b", { type: "Closed lost", active: "No", category: "Omitted", processes: "not checked: Z", probabilityValue: null, openValue: null, cells: [cell("none")] }),
        make("2 - a", { type: "–", active: "Not in the stage list", category: "not set", processes: "–", probabilityValue: 100, openValue: 1000, cells: [cell("unread")] }),
        make("c", { type: "Closed won", category: "Best Case", processes: "B", probabilityValue: 9, openValue: 9, cells: [cell("no")], notChecked: ["x"] }),
        make("d", { processes: "not checked", flags: [{ text: "f" }] }),
        make("e", {}),
      ],
    };
  };
  const order = (col, reverse = false) => labels(shownRows(sortModel(), false, "", { col, reverse }));

  await test("stage map sort: each kind of column both ways; unknown values last both ways; ties keep the order", () => {
    const [b, a, c, d, e] = ["10 - b", "2 - a", "c", "d", "e"];
    assert.deepEqual(labels(shownRows(sortModel())), [b, a, c, d, e], "no sort: Salesforce's order");
    const cases = {
      stage: [[a, b, c, d, e], [e, d, c, b, a]], // numeric: 2 before 10
      probability: [[a, d, e, c, b], [c, d, e, a, b]], // 100, 10, 10, 9; not set last
      open: [[a, c, d, e, b], [d, e, c, a, b]],
      category: [[c, b, d, e, a], [d, e, b, c, a]], // "not set" last
      type: [[d, e, c, b, a], [b, c, d, e, a]], // Open, won, lost; "–" last
      active: [[c, d, e, b, a], [b, c, d, e, a]],
      "rt:rt1": [[d, e, c, b, a], [b, c, d, e, a]], // Yes, No, Not listed; unread last
      look: [[d, c, b, a, e], [b, a, e, c, d]],
    };
    for (const [col, [first, second]] of Object.entries(cases)) {
      assert.deepEqual(order(col), first, col);
      assert.deepEqual(order(col, true), second, `${col} reversed`);
    }
    // only "B" (c) and "A" (e) are known; "not checked" and "–" stay last, in their own order
    assert.deepEqual(order("processes"), [e, c, b, a, d]);
    assert.deepEqual(order("processes", true), [c, e, b, a, d]);
  });

  await test("stage map sort: a click sorts, the next reverses; aria-sort and titles are true to the data", () => {
    const model = sortModel();
    assert.deepEqual(nextSort(null, "open"), { col: "open", reverse: false });
    assert.deepEqual(nextSort({ col: "open", reverse: false }, "open"), { col: "open", reverse: true });
    assert.deepEqual(nextSort({ col: "open", reverse: true }, "open"), { col: "open", reverse: false });
    assert.deepEqual(nextSort({ col: "open", reverse: true }, "stage"), { col: "stage", reverse: false });
    const aria = (col) => [false, true].map((reverse) => ariaSort(model, col, { col, reverse }));
    for (const col of ["stage", "category", "processes", "type"]) assert.deepEqual(aria(col), ["ascending", "descending"], col);
    for (const col of ["probability", "open", "active", "look", "rt:rt1"]) assert.deepEqual(aria(col), ["descending", "ascending"], col);
    assert.equal(ariaSort(model, "stage", null), "none");
    assert.equal(sortTitle(model, "open", null), "Click to sort: highest first");
    assert.equal(sortTitle(model, "stage", { col: "stage", reverse: false }), "Sorted: A to Z. Click to sort: Z to A");
    assert.equal(sortTitle(model, "rt:rt1", { col: "rt:rt1", reverse: true }), "Sorted: “Yes” last. Click to sort: “Yes” first");
  });

  await test("stage map sort: the read rows carry numbers, and 'Not listed' comes after 'No'", async () => {
    const model = await demo("");
    const sorted = (col, reverse = false) => shownRows(model, false, "", { col, reverse });
    assert.equal(sorted("open")[0].label, "Qualification");
    assert.equal(sorted("probability")[0].label, "Closed Won");
    assert.equal(sorted("probability", true)[0].label, "Closed Lost");
    const rtId = `rt:${model.columns[0].id}`;
    assert.deepEqual([...new Set(sorted(rtId).map((r) => r.cells[0].text))], ["Yes", "No", "Not listed"]);
    const unread = await modelOf(org(tidy({ fail: /FROM Opportunity WHERE/ })));
    assert.deepEqual(labels(shownRows(unread, false, "", { col: "open", reverse: false })), labels(unread.rows));
    const gone = await modelOf(org(tidy({ open: [["Old Stage", 4000]] })));
    assert.equal(shownRows(gone, false, "", { col: "open", reverse: false })[0].label, "Old Stage");
    assert.equal(shownRows(gone, false, "", { col: "probability", reverse: true }).at(-1).label, "Old Stage");
  });

  await test("stage map CSV: the rows on screen in their order, with '_search' in the name", async () => {
    const model = await demo("failed-process");
    const options = { onlyFlagged: true, search: "review", sort: { col: "stage", reverse: false } };
    const names = csvRows(model, options).slice(1, 1 + shownRows(model, true, "review", options.sort).length).map((r) => r[0]);
    assert.deepEqual(names, labels(shownRows(model, true, "review", options.sort)));
    const plain = csvRows(model, { sort: { col: "stage", reverse: true } }).slice(1, 3).map((r) => r[0]);
    assert.deepEqual(plain, ["Verbal Agreement", "Value Proposition"]);
    assert.equal(csvName(model, NOW, options), "opportunity-stage-map_2027-01-05_needs-a-look_search_not-complete.csv");
    assert.equal(csvName(await demo(""), NOW, { search: "x" }), "opportunity-stage-map_2027-01-05_search.csv");
    assert.equal(csvName(await demo(""), NOW, { search: "  " }), "opportunity-stage-map_2027-01-05.csv");
  });

  await test("stage map: a missing probability or forecast category reads naturally", () => {
    const none = { DefaultProbability: undefined, ForecastCategory: undefined, ForecastCategoryName: undefined };
    assert.equal(oddities({ ...WON, DefaultProbability: null, ForecastCategory: "Pipeline", ForecastCategoryName: "Pipeline" }), "won stage with no probability set and forecast category Pipeline, not Closed");
    assert.equal(oddities({ ...LOST, ...none }), "lost stage with no probability set and no forecast category set");
    assert.equal(oddities({ ...WON, ...none, DefaultProbability: 90 }), "won stage with probability 90%, not 100% and no forecast category set");
    assert.equal(oddities(st("x", 10, "Pipeline", none)), "", "an open stage is flagged as before");
  });

  await test("stage map: registered, its files have the licence, and the page never inserts HTML", () => {
    const tool = TOOLS.find((t) => t.id === "stage-map");
    assert.equal(tool.title, "Opportunity stage map");
    assert.equal(tool.section, "setup");
    assert.equal(tool.needsRecord, undefined);
    assert.equal(tool.group, undefined);
    const ids = TOOLS.map((t) => t.id);
    assert.equal(ids.indexOf("stage-map"), ids.indexOf("field-list") + 1);
    assert.equal(FEEDBACK_TOOLS.stagemap, "Opportunity stage map (extension)");
    for (const f of readdirSync(ext("tools", "stage-map"))) {
      const text = read("tools", "stage-map", f);
      assert.ok(text.split("\n").slice(0, 3).join("\n").includes("Copyright (c) 2026 Sean R Fulton"), f);
      assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML/.test(text), f);
    }
    assert.ok(read("tools", "stage-map", "stage-map.html").startsWith("<!doctype html>"));
  });
}

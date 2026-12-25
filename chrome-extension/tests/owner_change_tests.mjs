// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "What happens if I change this account's owner?". Called from run_tests.mjs with its shared `test` function.
// One made-up account, shaped like the one the rules were measured on, is read through a fake org that answers the page's own
// queries from tables (a very small SOQL reader below), so the queries, the reader and the rules are tested together.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { TOOLS } from "../shared/tool-list.js";
import { FEEDBACK_TOOLS } from "../shared/feedback.js";
import { PARTS, NOT_CHECKED, ROUTES, accountIdFrom, analyze, copyText, countText, csvName, csvRows, csvText, reasonWords } from "../tools/owner-change/owner-change-logic.js";
import { partQueries, readOwnerFacts } from "../tools/owner-change/owner-change-read.js";
import { DEMO_ACCOUNTS, DEMO_HINTS, DEMO_USERS, demoFacts } from "../tools/owner-change/owner-change-demo.js";
import { waitFor, wholePage } from "./page_stub.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const text = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const NOW = new Date("2027-01-05T12:00:00.000Z");
const BEFORE = "2027-01-05T11:30:00.000+0000"; // started, and still running
const AFTER = "2027-01-06T09:00:00.000+0000";
const id = (prefix, n) => `${prefix}${String(n).padStart(12, "0")}AAA`;

const ACCOUNT = id("001", 1);
const OLD = id("005", 1); // the current owner
const OTHER = id("005", 2); // anyone else
const EXTRA = id("005", 3); // a second person on each opportunity team and split
const NEW = id("005", 4);
const GONE = id("005", 5); // inactive

// Names for the made-up records, so the tests read like the live table.
const R = {
  oppOpen: id("006", 1), oppClosed: id("006", 2), otherOppOpen: id("006", 3), otherOppClosed: id("006", 4),
  contact: id("003", 1), otherContact: id("003", 2), caseOpen: id("500", 1), caseClosed: id("500", 2), otherCase: id("500", 3),
  conDraft: id("800", 1), conApproval: id("800", 2), conActive: id("800", 3), otherCon: id("800", 4),
  ordAlone: id("801", 1), ordOnDraft: id("801", 2), ordOnActive: id("801", 3), ordOnOther: id("801", 4), ordActive: id("801", 5), otherOrd: id("801", 6), asset: id("02i", 1),
};

/** The tables of the made-up org. */
function tables() {
  let n = 0;
  const next = (prefix) => id(prefix, ++n);
  const A = ACCOUNT;
  const under = { AccountId: A };
  const opps = [[R.oppOpen, OLD, false], [R.oppClosed, OLD, true], [R.otherOppOpen, OTHER, false], [R.otherOppClosed, OTHER, true]];
  // Salesforce leaves AccountId empty on an activity of a case, a contract or an order
  const accountOf = (what) => (/^(500|80)/.test(what) ? null : A);
  const task = (WhatId, WhoId = null, more = {}) => ({ Id: next("00T"), OwnerId: OLD, IsClosed: false, WhatId, WhoId, AccountId: accountOf(WhatId || ""), ...more });
  const event = (WhatId, StartDateTime, more = {}) => ({ Id: next("00U"), OwnerId: OLD, WhatId, WhoId: null, AccountId: accountOf(WhatId), StartDateTime, ...more });
  const papered = [A, R.oppOpen, R.oppClosed, R.otherOppOpen, R.contact, R.otherContact, R.conDraft, R.conActive, R.ordAlone];
  const paper = (prefix, ParentId, OwnerId = OLD) => ({ Id: next(prefix), ParentId, OwnerId });
  const share = (prefix, more, RowCause = "Manual") => ({ Id: next(prefix), RowCause, ...more });
  return {
    User: [[OLD, "Olive Old", true], [OTHER, "Otto Other", true], [EXTRA, "Ella Extra", true], [NEW, "Nia New", true], [GONE, "Gus Gone", false]].map(([Id, Name, IsActive]) => ({ Id, Name, IsActive })),
    Account: [{ Id: A, Name: "Test Account", OwnerId: OLD, Owner: { Name: "Olive Old", IsActive: true }, ParentId: null }, { Id: id("001", 2), Name: "Child", OwnerId: OTHER, ParentId: A }],
    Opportunity: [...opps.map(([Id, OwnerId, IsClosed]) => ({ Id, OwnerId, IsClosed, ...under })), { Id: id("006", 99), OwnerId: OLD, IsClosed: false, AccountId: id("001", 9) }],
    Contact: [{ Id: R.contact, OwnerId: OLD, ...under }, { Id: R.otherContact, OwnerId: OTHER, ...under }],
    Case: [{ Id: R.caseOpen, OwnerId: OLD, IsClosed: false, ...under }, { Id: R.caseClosed, OwnerId: OLD, IsClosed: true, ...under }, { Id: R.otherCase, OwnerId: OTHER, IsClosed: false, ...under }],
    Contract: [[R.conDraft, OLD, "Draft"], [R.conApproval, OLD, "InApproval"], [R.conActive, OLD, "Activated"], [R.otherCon, OTHER, "Draft"]].map(([Id, OwnerId, StatusCode]) => ({ Id, OwnerId, StatusCode, ...under })),
    Order: [[R.ordAlone, OLD, "Draft", null], [R.ordOnDraft, OLD, "Draft", R.conDraft], [R.ordOnActive, OLD, "Draft", R.conActive], [R.ordOnOther, OLD, "Draft", R.otherCon], [R.ordActive, OLD, "Activated", R.conActive], [R.otherOrd, OTHER, "Draft", null]]
      .map(([Id, OwnerId, StatusCode, ContractId]) => ({ Id, OwnerId, StatusCode, ContractId, ...under })),
    Task: [
      ...[A, R.oppOpen, R.oppClosed, R.otherOppOpen, R.otherOppClosed, R.caseOpen, R.caseClosed, R.otherCase, R.conDraft, R.conActive, R.ordAlone, R.ordOnActive, R.asset].map((w) => task(w)),
      task(null, R.contact, { AccountId: A }), task(null, R.otherContact, { AccountId: A }),
      task(R.oppClosed, R.contact), // on a record that stays, naming a contact that moves: moves
      task(A, R.otherContact), // on the account, naming a contact that stays: moves
      task(R.caseClosed, R.contact), // found through its case and through its contact: once
      task(A, null, { IsClosed: true }), task(A, null, { OwnerId: OTHER }),
    ],
    Event: [event(A, AFTER), event(R.oppClosed, AFTER), event(A, BEFORE), event(A, "2026-11-01T09:00:00.000+0000"), event(A, AFTER, { OwnerId: OTHER })],
    Note: [...papered.map((p) => paper("002", p)), paper("002", A, OTHER)],
    Attachment: [...papered.map((p) => paper("00P", p)), paper("00P", R.caseOpen), paper("00P", R.caseClosed), paper("00P", A, OTHER)],
    ContentDocumentLink: [["PDF"], ["PNG"], ["SNOTE"]].map(([FileType]) => ({ Id: next("06A"), LinkedEntityId: A, ContentDocument: { FileType } })),
    Asset: [{ Id: R.asset, OwnerId: OLD, ...under }],
    AccountTeamMember: [{ Id: next("01M"), UserId: OTHER, User: { Name: "Otto Other" }, TeamMemberRole: "Sales Rep", ...under }, { Id: next("01M"), UserId: EXTRA, User: { Name: "Ella Extra" }, TeamMemberRole: null, ...under }],
    OpportunityTeamMember: opps.flatMap(([OpportunityId, owner]) => [owner, EXTRA].map((UserId) => ({ Id: next("00q"), OpportunityId, UserId, TeamMemberRole: "Rep", Opportunity: under }))),
    OpportunitySplit: opps.flatMap(([OpportunityId, owner]) => [owner, EXTRA].map((SplitOwnerId) => ({ Id: next("1ZS"), OpportunityId, SplitOwnerId, Opportunity: under }))),
    AccountShare: [share("00r", under), share("00r", under, "Owner")],
    ContactShare: [R.contact, R.otherContact].flatMap((ContactId) => [share("03s", { ContactId, Contact: under }), share("03s", { ContactId, Contact: under }, "Owner")]),
    OpportunityShare: opps.map(([OpportunityId]) => share("00t", { OpportunityId, Opportunity: under })),
    CaseShare: [R.caseOpen, R.caseClosed, R.otherCase].map((CaseId) => share("01n", { CaseId, Case: under })),
  };
}

// ---------- the fake org: GET only, answers simple SOQL from the tables ----------

const valueOf = (row, dotted) => dotted.split(".").reduce((x, k) => x?.[k], row) ?? null;
function splitAnd(where) {
  const out = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < where.length; i++) {
    if (where[i] === "(") depth++;
    else if (where[i] === ")") depth--;
    else if (!depth && where.startsWith(" AND ", i)) { out.push(where.slice(from, i)); from = i + 5; }
  }
  return [...out, where.slice(from)];
}
const literal = (t) => (t.startsWith("'") ? t.slice(1, -1) : t === "true" ? true : t === "false" ? false : Date.parse(t));
function select(db, soql) {
  const m = /^SELECT (.+?) FROM (\w+) WHERE (.+)$/.exec(soql);
  assert.ok(m, `not understood: ${soql}`);
  const [, , object, where] = m;
  if (!db[object]) { const e = new Error(`sObject type '${object}' is not supported.`); e.invalidType = true; throw e; }
  const tests = splitAnd(where).map((c) => {
    const inn = /^([\w.]+) IN \((SELECT Id FROM .+)\)$/.exec(c);
    if (inn) { const ids = new Set(select(db, inn[2]).map((r) => r.Id)); return (r) => ids.has(valueOf(r, inn[1])); }
    const cmp = /^([\w.]+) (=|!=|>|<=) (\S+)$/.exec(c);
    assert.ok(cmp, `not understood: ${c}`);
    const [, field, op, raw] = cmp;
    const want = literal(raw);
    return (r) => {
      const have = valueOf(r, field);
      if (op === "=") return have === want;
      if (op === "!=") return have !== want;
      return op === ">" ? Date.parse(have) > want : Date.parse(have) <= want;
    };
  });
  return db[object].filter((r) => tests.every((t) => t(r)));
}

/** `off`: objects the org does not have. `fail`: [[regex, message, code, status]]. `noList`: the list of objects cannot be read. */
function fakeOrg({ change = () => {}, off = [], fail = [], noList = false } = {}) {
  const db = tables();
  change(db);
  for (const o of off) delete db[o];
  const org = { queries: [], db };
  const json = (body, status = 200) => ({ ok: status < 400, status, text: async () => JSON.stringify(body) });
  org.fetch = async (url, opts) => {
    assert.ok(!opts?.method && !opts?.body, "only GET");
    const u = new URL(url);
    if (u.pathname === "/services/data/") return json([{ version: "67.0" }]);
    if (/\/sobjects\/$/.test(u.pathname)) return noList ? json([{ message: "down", errorCode: "SERVER_UNAVAILABLE" }], 503) : json({ sobjects: Object.keys(db).map((name) => ({ name })) });
    const q = u.searchParams.get("q");
    assert.ok(q, `unexpected ${u.pathname}`);
    org.queries.push(q);
    const bad = fail.find(([re]) => re.test(q));
    if (bad) return json([{ message: bad[1], errorCode: bad[2] || "UNKNOWN_EXCEPTION" }], bad[3] || 500);
    try {
      const rows = select(db, q);
      return json({ done: true, totalSize: rows.length, records: /^SELECT COUNT\(\)/.test(q) ? [] : rows });
    } catch (e) {
      if (e.invalidType) return json([{ message: e.message, errorCode: "INVALID_TYPE" }], 400);
      throw e;
    }
  };
  org.api = new SfApi({ apiHost: "x.example.com", sessionId: "S", fetchImpl: org.fetch });
  return org;
}
const read = (o = {}, ids = {}, opts = {}) => readOwnerFacts(fakeOrg(o).api, { accountId: ACCOUNT, ...ids }, { now: NOW, ...opts });
const choose = (route, ...keys) => ({ route, ticks: Object.fromEntries(keys.map((k) => [k, true])) });

/** The answer as {moves: {what: n}, stays: {...}, removed: {...}, may: n}. */
function table(m) {
  const out = { moves: {}, stays: {}, removed: {}, may: 0 };
  for (const l of m.lists) for (const x of l.lines) { if (x.may) out.may += x.n; else out[l.id][x.what] = x.n; }
  return out;
}
const line = (m, list, what) => m.lists.find((l) => l.id === list).lines.find((x) => x.what === what);
const list = (m, l) => m.lists.find((x) => x.id === l);

const X = "Olive Old";
const W = { // the lines' names, short
  account: "The account itself", contacts: `Contacts owned by ${X}`, oContacts: "Contacts owned by other people",
  open: `Open opportunities owned by ${X}`, oOpen: "Open opportunities owned by other people", closed: `Closed opportunities owned by ${X}`, oClosed: "Closed opportunities owned by other people",
  csOpen: `Open cases owned by ${X}`, csClosed: `Closed cases owned by ${X}`, oCases: "Cases owned by other people or queues",
  conEarly: `Contracts of ${X} in draft or waiting for approval`, conActive: `Activated contracts of ${X}`, oCon: "Contracts owned by other people",
  ordMove: `Draft orders of ${X} with no contract, or on a contract that moves`, ordStay: `Draft orders of ${X} on a contract that stays`, ordActive: `Activated orders of ${X}`, oOrd: "Orders owned by other people", ordPlain: `Orders of ${X} that are not activated`,
  act: `Open tasks and upcoming events of ${X}`, done: "Completed tasks", started: "Events that have started or are over", oAct: "Open tasks and upcoming events of other people",
  paper: `Classic notes and attachments of ${X}`, oPaper: "Classic notes and attachments of other people, on the account",
  files: "Files on the account", assets: "Assets", kids: "Child accounts", team: "Account team members",
  tOpen: "Opportunity team members on open opportunities that move", tClosed: "Opportunity team members on closed opportunities that move", tStay: "Opportunity team members on opportunities that stay",
  sOwn: "The opportunity owner's own split, on open opportunities that move", sOthers: "Other people's splits, on open opportunities that move", sWiped: "Opportunity splits on open opportunities that move",
  sClosed: "Opportunity splits on closed opportunities that move", sStay: "Opportunity splits on opportunities that stay",
  shAccount: "Manual shares on the account", shMove: "Manual shares on contacts, opportunities and cases that move", shMay: "Manual shares on contacts, opportunities and cases that stay",
};
const actM = `${W.act}, on a record that moves`;
const actS = `${W.act}, on a record that stays`;
const papM = `${W.paper}, on a record that moves`;
const papS = `${W.paper}, on a record that stays`;

export async function run(test) {
  const facts = await read();
  const at = (route, ...keys) => analyze(facts, choose(route, ...keys));

  // ---------- A and C: nothing ticked ----------

  await test("owner change: Change Owner window with nothing ticked, every kind of record in its list with its count", () => {
    const m = at("window");
    const t = table(m);
    assert.deepEqual(t.moves, {
      [W.account]: 1, [W.contacts]: 1, [W.open]: 1, [W.conEarly]: 2, [W.ordMove]: 2,
      [actM]: 9, // tasks: account, open opportunity, draft contract, order, contact, closed opportunity + contact, account + other contact, closed case + contact; one event
      [papM]: 10, // a note and an attachment on the account, open opportunity, contact, draft contract, order
      [W.sOwn]: 1,
    });
    assert.deepEqual(t.stays, {
      [W.oContacts]: 1, [W.oOpen]: 1, [W.closed]: 1, [W.oClosed]: 1, [W.csOpen]: 1, [W.csClosed]: 1, [W.oCases]: 1, [W.conActive]: 1, [W.oCon]: 1, [W.ordStay]: 2, [W.ordActive]: 1, [W.oOrd]: 1,
      [actS]: 11, // tasks: closed, others' open and closed opportunity, three cases, active contract, order on it, asset, others' contact; one event on the closed opportunity
      [W.done]: 1, [W.started]: 2, [W.oAct]: 2, [papS]: 10, [W.oPaper]: 2, [W.files]: 2, [W.assets]: 1, [W.kids]: 1, [W.tStay]: 3, [W.sOthers]: 1, [W.sStay]: 6,
    });
    assert.deepEqual(t.removed, { [W.team]: 2, [W.tOpen]: 1, [W.shAccount]: 1, [W.shMove]: 2 });
    assert.equal(t.may, 7, "shares on the other contact, three opportunities and three cases");
    assert.ok(!m.partial);
    assert.equal(m.headline.text, "27 items move, 55 stay, 6 are removed. 7 manual shares may also be removed.");
    assert.equal(m.headline.tone, "warn");
    assert.ok(m.boxes.every((b) => b.ticked === false));
  });

  await test("owner change: Mass Transfer with nothing ticked is the same as the window, except that everybody's splits are deleted", () => {
    const w = table(at("window"));
    const m = at("mass");
    const t = table(m);
    const { [W.sOwn]: _own, ...moves } = w.moves;
    const { [W.sOthers]: _others, ...stays } = w.stays;
    assert.deepEqual(t.moves, moves);
    assert.deepEqual(t.stays, stays);
    assert.deepEqual(t.removed, { ...w.removed, [W.sWiped]: 2 });
    assert.match(line(m, "removed", W.sWiped).why, /Everybody's split is deleted, and the new owner gets 100%/);
    assert.match(line(m, "removed", W.sWiped).decided, /"Keep Opportunity Team on opportunities transferred to new owner\." \(not ticked\)/);
    assert.equal(t.may, w.may);
  });

  await test("owner change: Mass Transfer with the keep opportunity team box keeps other people's splits and passes the old owner's share on", () => {
    const t = table(at("mass", "keepOppTeam"));
    assert.equal(t.moves[W.sOwn], 1);
    assert.equal(t.stays[W.sOthers], 1);
    assert.ok(!(W.sWiped in t.removed) && !(W.tOpen in t.removed));
    assert.equal(t.stays[W.tOpen], 1);
  });

  // ---------- D: a plain update ----------

  await test("owner change: a plain update moves only the account, removes the account team and the account's shares, and leaves the rest", () => {
    const m = at("update");
    const t = table(m);
    assert.deepEqual(t.moves, { [W.account]: 1 });
    assert.deepEqual(t.removed, { [W.team]: 2, [W.shAccount]: 1 });
    assert.equal(t.may, 0);
    assert.deepEqual(t.stays, {
      [W.contacts]: 1, [W.oContacts]: 1, [W.open]: 1, [W.oOpen]: 1, [W.closed]: 1, [W.oClosed]: 1, [W.csOpen]: 1, [W.csClosed]: 1, [W.oCases]: 1, [W.conEarly]: 2, [W.conActive]: 1, [W.oCon]: 1,
      [W.ordPlain]: 4, [W.ordActive]: 1, [W.oOrd]: 1, [W.act]: 20, [W.done]: 1, [W.started]: 2, [W.oAct]: 2, [W.paper]: 20, [W.oPaper]: 2, [W.files]: 2, [W.assets]: 1, [W.kids]: 1,
      "Opportunity team members": 4, "Opportunity splits": 8, "Manual shares on contacts, opportunities and cases": 9,
    });
    assert.deepEqual(m.boxes, []);
    const team = line(m, "removed", W.team);
    assert.match(team.why, /no option can keep it/);
    assert.match(team.why, /API version 44 or older keeps the team/);
    assert.ok(!/Tick /.test(JSON.stringify(m.lists)), "no box is offered on a way that has none");
    assert.match(m.route.hint, /A plain update has no options\. The account moves on its own\./);
    assert.match(m.route.hint, /SOAP API can send its own transfer options; ask whoever runs it/);
    assert.deepEqual(table(at("update", "othersOpen", "closed", "allCases", "keepAccountTeam", "keepOppTeam")), t, "ticks from another way do nothing here");
  });

  // ---------- B: each box, on both ways that have it ----------

  for (const route of ["window", "mass"]) {
    await test(`owner change (${route}): open opportunities of other people move when their box is ticked, with what is on them`, () => {
      const base = table(at(route));
      const m = at(route, "othersOpen");
      const t = table(m);
      assert.equal(t.moves[W.oOpen], 1);
      assert.ok(!(W.oOpen in t.stays));
      assert.equal(t.moves[actM], base.moves[actM] + 1, "the old owner's task on it");
      assert.equal(t.moves[papM], base.moves[papM] + 2);
      assert.equal(t.removed[W.tOpen], 2, "their team is removed too");
      assert.match(line(m, "removed", W.tOpen).why, /1 of them is on other people's opportunities, which move because ".+" is ticked/);
      assert.equal(t.removed[W.shMove], 3);
      assert.equal(t.may, 6);
      assert.equal(t.stays[W.oClosed], 1, "closed ones of other people never move");
      if (route === "window") assert.equal(t.moves[W.sOwn], 2, "each opportunity's old owner passes the share on");
      else assert.equal(t.removed[W.sWiped], 4);
      assert.match(line(m, "moves", actM).decided, /\(ticked\) moves 1 of them/);
      assert.equal(table(at(route, "othersOpen", "keepOppTeam")).stays[W.tOpen], 2);
    });

    await test(`owner change (${route}): the current owner's closed opportunities move when ticked${route === "window" ? ", and their team and splits are kept" : " (Mass Transfer, with the keep team box)"}`, () => {
      const base = table(at(route));
      const m = route === "window" ? at(route, "closed") : at(route, "closed", "keepOppTeam");
      const t = table(m);
      assert.equal(t.moves[W.closed], 1);
      assert.equal(t.stays[W.oClosed], 1);
      assert.equal(t.stays[W.tClosed], 1);
      assert.equal(t.stays[W.sClosed], 2);
      assert.equal(t.stays[W.sStay], 4);
      assert.match(line(m, "stays", W.tClosed).why, /The old owner stays on them too, with read access/);
      if (route === "window") {
        assert.equal(line(m, "stays", W.sClosed).why, "They do not change.");
        assert.equal(t.removed[W.tOpen], base.removed[W.tOpen], "only teams on open ones are removed");
      } else {
        assert.equal(line(m, "stays", W.sClosed).why, "The existing splits do not change. The new owner is added with a 0% split.");
        assert.match(line(m, "stays", W.sClosed).decided, /Keep Opportunity Team.+\(ticked\)/);
        assert.match(line(m, "stays", W.tClosed).decided, /Keep Opportunity Team.+\(ticked\)/);
        assert.ok(!m.partial);
      }
      assert.equal(t.moves[actM], base.moves[actM] + 2, "the task and the event on it; the one naming a moving contact moved already");
      assert.equal(t.moves[papM], base.moves[papM] + 2);
      assert.equal(t.removed[W.shMove], 3);
    });

    if (route === "mass") {
      await test("owner change (mass): closed opportunities without the keep team box state no result for their team and splits, they name a gap", () => {
        const m = at("mass", "closed");
        const t = table(m);
        assert.equal(t.moves[W.closed], 1);
        assert.ok(!(W.tClosed in t.stays) && !(W.sClosed in t.stays), "no line states a result");
        const texts = m.gaps.filter((g) => /closed opportunities that move/.test(g));
        assert.equal(texts.length, 2);
        assert.equal(texts[0], `Could not be checked: what happens to 1 opportunity team member on closed opportunities that move. This was not tested without "Keep Opportunity Team on opportunities transferred to new owner." ticked. Salesforce's help page says these teams are kept. With that box ticked they are kept.`);
        assert.equal(texts[1], `Could not be checked: what happens to 2 opportunity splits on closed opportunities that move. This was not tested without "Keep Opportunity Team on opportunities transferred to new owner." ticked. With that box ticked they do not change.`);
        assert.ok(!/help page/.test(texts[1]), "the splits sentence does not cite the help page");
        for (const id of ["stays", "removed"]) for (const g of texts) assert.ok(list(m, id).gaps.includes(g), id);
        assert.ok(m.partial);
        assert.match(m.headline.text, /^This is not a full answer\./);
        assert.match(csvName(m, new Date(2026, 11, 21)), /-not-complete\.csv$/);
        assert.ok(csvRows(m).some((r) => r[0] === "Note" && r[1] === "Could not be checked" && /^what happens to 2 opportunity splits/.test(r[3])));
      });

      await test("owner change (mass): closed opportunities that move, with none on this account, give the plain 'none' entry and no gap", async () => {
        const f = await read({ change: (db) => { db.OpportunityTeamMember = []; db.OpportunitySplit = []; } });
        const m = analyze(f, choose("mass", "closed"));
        assert.ok(!m.gaps.some((g) => /closed opportunities that move/.test(g)));
        assert.ok(list(m, "stays").zeros.some((z) => /opportunity team members on closed opportunities that move/.test(z)));
        assert.ok(list(m, "stays").zeros.some((z) => /opportunity splits on closed opportunities that move/.test(z)));
      });
    }

    await test(`owner change (${route}): keep account team keeps the team, but the account's manual shares still go`, () => {
      const m = at(route, "keepAccountTeam");
      const t = table(m);
      assert.equal(t.stays[W.team], 2);
      assert.ok(!(W.team in t.removed));
      assert.equal(t.removed[W.shAccount], 1);
      assert.equal(line(m, "removed", W.shAccount).decided, "Always, no option changes this");
    });

    await test(`owner change (${route}): keep opportunity teams keeps them, with the old owner on the team`, () => {
      const m = at(route, "keepOppTeam");
      const t = table(m);
      assert.ok(!(W.tOpen in t.removed));
      assert.equal(t.stays[W.tOpen], 1);
      assert.match(line(m, "stays", W.tOpen).why, /The old owner stays on them too, with read access/);
      assert.equal(t.removed[W.shMove], 2, "manual shares go whatever is ticked");
      assert.equal(t.removed[W.shAccount], 1);
    });

    await test(`owner change (${route}): the open cases box moves only the current owner's open cases`, () => {
      const base = table(at(route));
      const t = table(at(route, "openCases"));
      assert.equal(t.moves[W.csOpen], 1);
      assert.equal(t.stays[W.csClosed], 1);
      assert.equal(t.stays[W.oCases], 1);
      assert.equal(t.moves[actM], base.moves[actM] + 1);
      assert.equal(t.moves[papM], base.moves[papM] + 1, "attachments on cases follow");
      assert.equal(t.removed[W.shMove], 3);
    });

    await test(`owner change (${route}): with every box ticked only the shares are removed`, () => {
      const m = at(route, "othersOpen", "closed", "openCases", "allCases", "closedCases", "keepAccountTeam", "keepOppTeam");
      const t = table(m);
      assert.deepEqual(t.removed, { [W.shAccount]: 1, [W.shMove]: 6 });
      assert.equal(t.moves[W.csOpen] + t.moves[W.csClosed], 2);
      assert.deepEqual([t.stays[W.oClosed], t.stays[W.conActive], t.stays[W.oCon], t.stays[W.oCases], t.stays[W.oContacts]], [1, 1, 1, 1, 1], "these never move");
      assert.ok(!/Tick "/.test(JSON.stringify(m.lists)), "nothing left to tick");
    });
  }

  await test("owner change: the window's all-cases box moves open and closed cases, with or without the open box", () => {
    const only = table(at("window", "allCases"));
    assert.equal(only.moves[W.csOpen], 1);
    assert.equal(only.moves[W.csClosed], 1);
    assert.equal(only.stays[W.oCases], 1, "cases of other people never move");
    const both = at("window", "allCases", "openCases");
    assert.deepEqual(table(both), only);
    assert.equal(line(both, "moves", W.csOpen).decided, "\"Transfer account owner's open cases\" (ticked) and \"Transfer all of this account owner's cases\" (ticked)");
    assert.equal(line(both, "moves", W.csClosed).decided, "\"Transfer all of this account owner's cases\" (ticked)");
  });

  await test("owner change: Mass Transfer's closed cases box moves only the closed ones", () => {
    const t = table(at("mass", "closedCases"));
    assert.equal(t.moves[W.csClosed], 1);
    assert.equal(t.stays[W.csOpen], 1);
    assert.deepEqual(table(at("mass", "allCases")), table(at("mass")), "the window's box does nothing here");
    assert.deepEqual(table(at("window", "closedCases")), table(at("window")));
  });

  await test("owner change: every line says what decides it, with the box's exact words and whether it is ticked, and what a tick would do", () => {
    const m = at("window");
    for (const l of m.lists) for (const x of l.lines) assert.ok(x.what && x.n > 0 && x.why && x.decided, x.what);
    assert.equal(line(m, "stays", W.oOpen).decided, "\"Transfer open opportunities owned by others\" (not ticked)");
    assert.match(line(m, "removed", W.team).why, /Tick "Keep account team" to keep them\./);
    assert.match(line(m, "removed", W.tOpen).why, /Tick "Keep opportunity teams with transferred opportunities" to keep them\./);
    assert.match(line(m, "stays", W.closed).why, /Tick "Transfer account owner's closed opportunities" to move them\./);
    assert.match(line(m, "stays", actS).why, /Tick "Transfer account owner's closed opportunities" to move 2 of them\./);
    assert.match(line(m, "stays", actS).why, /Tick "Transfer account owner's open cases" to move 1 of them\./);
    assert.equal(line(m, "stays", actS).decided, "The record they are on, and the boxes named here (not ticked)");
    assert.equal(line(m, "stays", W.conActive).decided, "Always, no option changes this");
    assert.match(line(m, "stays", W.conActive).why, /No box moves them/);
    assert.match(line(at("window", "keepAccountTeam"), "stays", W.team).decided, /"Keep account team" \(ticked\)/);
  });

  await test("owner change: the boxes are Salesforce's own words, in its order", () => {
    assert.deepEqual(ROUTES.map((r) => [r.id, r.label]), [["window", "Change Owner on the account (or in a list view's row menu)"], ["mass", "Setup, Mass Transfer Records"], ["update", "Import, API, Apex or a flow"]]);
    assert.deepEqual(ROUTES[0].boxes.map((b) => b.label), ["Transfer open opportunities owned by others", "Transfer account owner's closed opportunities", "Transfer account owner's open cases", "Transfer all of this account owner's cases", "Keep account team", "Keep opportunity teams with transferred opportunities"]);
    assert.deepEqual(ROUTES[1].boxes.map((b) => b.label), ["Transfer open opportunities not owned by the existing account owner", "Transfer closed opportunities", "Transfer open cases owned by the existing account owner", "Transfer closed cases", "Keep Account Team", "Keep Opportunity Team on opportunities transferred to new owner."]);
    assert.match(ROUTES[0].hint, /Send notification email/);
  });

  // ---------- the details ----------

  await test("owner change: a task found twice is counted once, and an event running now stays", async () => {
    const seen = facts.parts["tasks:cases"].rows.filter((r) => facts.parts["tasks:contacts"].rows.some((x) => x.id === r.id));
    assert.equal(seen.length, 1, "the reader finds it in two places");
    assert.equal(table(at("update")).stays[W.act], 20, "18 open tasks and 2 upcoming events, each once");
    const f = await read({ change: (db) => { db.Event = db.Event.filter((e) => e.StartDateTime === BEFORE); db.Task = []; } });
    const t = table(analyze(f, choose("window")));
    assert.equal(t.stays[W.started], 1);
    assert.ok(!(actM in t.moves) && !(actS in t.stays));
  });

  await test("owner change: an activity moves by the record it is on or by the contact it names", async () => {
    const only = async (WhatId, WhoId) => table(analyze(await read({ change: (db) => { db.Event = []; db.Task = [{ Id: id("00T", 900), OwnerId: OLD, IsClosed: false, WhatId, WhoId, AccountId: ACCOUNT }]; } }), choose("window")));
    assert.equal((await only(R.oppClosed, R.contact)).moves[actM], 1);
    assert.equal((await only(ACCOUNT, R.otherContact)).moves[actM], 1);
    assert.equal((await only(R.oppClosed, R.otherContact)).stays[actS], 1);
    assert.equal((await only(R.asset, null)).stays[actS], 1);
  });

  await test("owner change: the opportunity owner's own line on the team is not a member who is removed; it is counted apart", () => {
    const x = line(at("window"), "removed", W.tOpen);
    assert.equal(x.n, 1);
    assert.match(x.why, /The opportunity owner is also listed on the team; that 1 line is not counted here\./);
    assert.ok(!/Not counted|who is on the team too/.test(JSON.stringify(at("window").lists)));
  });

  await test("owner change: the owner's lines on the team note reads in the plural for several lines (demo Example Corp)", () => {
    for (const route of ["update", "window"]) {
      const m = analyze(demoFacts(DEMO_ACCOUNTS[0].id, "", NOW), choose(route));
      const notes = Object.values(m.lists).flatMap((l) => l.lines).map((x) => x.why).filter((w) => /The opportunity owner is also listed on the team/.test(w || ""));
      assert.ok(notes.some((w) => /; those [\d,]+ lines are not counted here\./.test(w)), route);
    }
  });

  await test("owner change: totals are called items, and a total of 0 with a gap reads '0 so far'", async () => {
    assert.equal(at("window").headline.text.slice(0, 18), "27 items move, 55 ");
    assert.equal(countText({ atLeast: true, total: 0 }), "0 so far");
    assert.equal(countText({ atLeast: true, n: 3 }), "at least 3");
    assert.equal(countText({ atLeast: false, total: 0 }), "0");
    const f = await read({ change: (db) => { for (const o of Object.keys(db)) if (!["Account", "User"].includes(o)) db[o] = []; db.Account.pop(); }, fail: [[/FROM AccountTeamMember/, "no", "INSUFFICIENT_ACCESS"]] });
    const gone = analyze(f, choose("window"));
    assert.equal(list(gone, "removed").total, 0);
    assert.match(gone.headline.text, /0 so far are removed/);
    assert.match(copyText(gone), /Is removed \(0 so far\):/);
    assert.ok(!/at least 0/.test(copyText(gone) + csvText(gone)));
    assert.ok(!/records? (move|stay|are|is)/.test(copyText(at("window"))), "no total says records");
  });

  await test("owner change: account team members are listed by name and role in the answer, the copy and the file", () => {
    const m = at("window");
    assert.deepEqual(line(m, "removed", W.team).items, [{ name: "Otto Other", role: "Sales Rep" }, { name: "Ella Extra", role: "" }]);
    const copy = copyText(m);
    assert.ok(copy.includes("* Otto Other, Sales Rep") && copy.includes("* Ella Extra, no role"));
    const rows = csvRows(m);
    assert.ok(rows.some((r) => r[0] === "Is removed" && r[1] === "Account team member: Otto Other" && r[2] === "" && r[3] === "Sales Rep"));
  });

  await test("owner change: kinds with nothing are gathered in one line per list, never shown as findings", async () => {
    const f = await read({ change: (db) => { for (const o of Object.keys(db)) if (!["Account", "User"].includes(o)) db[o] = []; db.Account.pop(); } });
    const m = analyze(f, choose("window"));
    assert.ok(!m.partial);
    assert.deepEqual(table(m), { moves: { [W.account]: 1 }, stays: {}, removed: {}, may: 0 });
    assert.equal(m.headline.text, "1 item moves, 0 stay, 0 are removed.");
    assert.equal(m.headline.tone, "");
    assert.ok(list(m, "stays").zeros.includes(`open cases owned by ${X}`) && list(m, "stays").zeros.includes("child accounts"));
    assert.ok(list(m, "removed").zeros.includes("account team members") && list(m, "removed").zeros.includes("manual shares on the account"));
    assert.match(copyText(m), /None on this account: contacts owned by Olive Old; /);
    assert.ok(m.lists.every((l) => !l.gaps.length && !l.off.length));
  });

  await test("owner change: notes made with the newer Notes are not counted as files; they are named as not tested", () => {
    const m = at("window");
    assert.equal(line(m, "stays", W.files).n, 2);
    assert.match(m.notChecked[0], /1 note on the account made with the newer Notes .* was not tested/);
    assert.equal(m.notChecked.length, NOT_CHECKED.length + 1);
  });

  // ---------- off, unreadable, stopped ----------

  const noTeams = ["AccountTeamMember", "OpportunityTeamMember", "OpportunitySplit", "Order", "ContactShare", "CaseShare", "Note"];
  for (const noList of [false, true]) {
    await test(`owner change: features the org does not have are named, not a 0 and not a failure (${noList ? "found by trying" : "from the org's list"})`, async () => {
      const org = fakeOrg({ off: noTeams, noList });
      const f = await readOwnerFacts(org.api, { accountId: ACCOUNT }, { now: NOW });
      for (const p of ["accountTeam", "oppTeam", "splits", "orders", "contactShares", "caseShares", "tasks:orders", "events:orders", "attachments:orders", "notes:account"]) assert.equal(f.parts[p].state, "off", p);
      assert.equal(f.parts["tasks:orders"].object, "Order");
      const m = analyze(f, choose("window"));
      assert.ok(!m.partial, m.gaps.join(" | "));
      const removed = list(m, "removed");
      assert.ok(removed.off.includes("Account teams are not turned on in this org (or you cannot see them)."));
      assert.ok(removed.off.some((t) => /^Opportunity teams are not turned on/.test(t)) && removed.off.some((t) => /manual shares on contacts/.test(t)));
      assert.ok(list(m, "stays").off.some((t) => /^Opportunity splits are not turned on/.test(t)) && list(m, "moves").off.some((t) => /^Orders are not turned on/.test(t)));
      assert.ok(!removed.zeros.some((z) => /team/.test(z)), "never 'none'");
      const kept = analyze(f, choose("window", "keepAccountTeam", "keepOppTeam"));
      assert.ok(list(kept, "removed").off.some((t) => /^Account teams/.test(t)) && !list(kept, "stays").off.some((t) => / teams /.test(t)), "a feature that is off is named in one place, whatever is ticked");
      assert.ok(!(W.team in table(m).removed));
      assert.equal(org.queries.some((q) => /FROM AccountTeamMember/.test(q)), noList, "not asked for when the list says it is not there");
      assert.ok(csvRows(m).some((r) => r[0] === "Note" && /Not in this org/.test(r[1]) && /Account teams/.test(r[3])));
      assert.equal(m.raws.length, noList ? 1 : 0);
    });
  }

  await test("owner change: a read that fails is named in its list, makes the count 'at least', and is never an all-clear", async () => {
    const f = await read({ fail: [[/FROM AccountTeamMember/, "no", "INSUFFICIENT_ACCESS"], [/FROM Asset/, "Example failure"], [/FROM Task .*WhatId IN \(SELECT Id FROM Case/, "timeout"]] });
    assert.deepEqual([f.parts.accountTeam.state, f.parts.assets.state, f.parts["tasks:cases"].state], ["unreadable", "unreadable", "unreadable"]);
    const m = analyze(f, choose("window"));
    assert.ok(m.partial);
    assert.match(m.headline.text, /^This is not a full answer\. So far: /);
    assert.match(m.headline.text, /at least 4 are removed/);
    assert.equal(m.headline.tone, "unsure");
    assert.ok(list(m, "removed").gaps.includes("Could not be checked: the account team (your user does not have the access to read it)."));
    assert.ok(list(m, "stays").gaps.includes("Could not be checked: assets (Salesforce did not answer this read)."));
    assert.deepEqual(["moves", "stays", "removed"].filter((l) => list(m, l).gaps.some((g) => /open tasks on its cases/.test(g))), ["stays"], "with no case box ticked they can only stay");
    assert.ok(list(analyze(f, choose("window", "openCases")), "moves").gaps.some((g) => /open tasks on its cases/.test(g)));
    assert.ok(!list(m, "removed").zeros.some((z) => /account team/.test(z)) && !list(m, "stays").zeros.includes("assets"));
    assert.ok(line(m, "stays", actS).atLeast);
    assert.ok(m.raws.some((r) => /Example failure/.test(r)) && !m.gaps.some((g) => /Example failure/.test(g)), "raw text only under Technical details");
    assert.equal(csvName(m, new Date(2027, 0, 5)), "owner-change-2027-01-05-not-complete.csv");
    assert.equal(csvName(at("window"), new Date(2027, 0, 5)), "owner-change-2027-01-05.csv");
    assert.match(copyText(m), /This is not a full answer: some things could not be checked\./);
  });

  await test("owner change: when only some places fail and nothing is found, no 'none' is claimed", async () => {
    const f = await read({ change: (db) => { db.Task = []; db.Event = []; }, fail: [[/FROM Event .*WhoId IN/, "x"]] });
    const m = analyze(f, choose("window"));
    assert.ok(m.lists.every((l) => !l.zeros.some((z) => /open tasks or upcoming events of Olive/.test(z))));
    assert.ok(m.gaps.some((g) => /upcoming events that name its contacts/.test(g)));
  });

  await test("owner change: with the contracts unread, orders on a contract are not guessed", async () => {
    const f = await read({ fail: [[/^SELECT Id, OwnerId, StatusCode FROM Contract/, "x"]] });
    const m = analyze(f, choose("window"));
    const t = table(m);
    assert.equal(t.moves[W.ordMove], 1, "the order with no contract still moves");
    assert.ok(!(W.ordStay in t.stays) && !list(m, "stays").zeros.some((z) => /contract that stays/.test(z)));
    assert.ok(["moves", "stays"].every((l) => list(m, l).gaps.some((g) => /whether 3 draft orders move \(that depends on the contract/.test(g))));
    assert.ok(m.gaps.some((g) => /Could not be checked: the contracts/.test(g)));
    assert.ok(m.gaps.some((g) => /whether \d+ of the current owner's notes and attachments move/.test(g)));
    assert.ok(!(W.conActive in t.stays) && line(m, "moves", W.ordMove).atLeast);
    const plain = analyze(f, choose("update"));
    assert.equal(table(plain).stays[W.ordPlain], 4, "a plain update moves none of them, so that is known");
    assert.ok(!plain.gaps.some((g) => /whether/.test(g)));
  });

  await test("owner change: with the opportunities unread, their teams, splits, shares and activities are not guessed", async () => {
    const f = await read({ fail: [[/^SELECT Id, OwnerId, IsClosed FROM Opportunity/, "x"]] });
    const m = analyze(f, choose("window"));
    const t = table(m);
    for (const k of [W.tOpen, W.tStay, W.sOwn, W.sOthers, W.sStay, W.open]) assert.ok(!(k in t.moves) && !(k in t.stays) && !(k in t.removed), k);
    assert.ok(["stays", "removed"].every((l) => list(m, l).gaps.some((g) => /what happens to 8 opportunity team members/.test(g))));
    assert.ok(m.gaps.some((g) => /what happens to 8 opportunity splits/.test(g)) && list(m, "removed").gaps.some((g) => /whether 4 manual shares are on a record that moves/.test(g)));
    assert.ok(m.gaps.some((g) => /open tasks and upcoming events move \(that depends on the opportunities/.test(g)));
    assert.equal(t.removed[W.shMove], 1, "the share on the moving contact is known");
    assert.equal(table(analyze(f, choose("update"))).stays["Opportunity team members"], 8);
  });

  await test("owner change: a contract or order status that was not tested is not guessed", async () => {
    const f = await read({ change: (db) => { db.Contract[0].StatusCode = "Odd"; } });
    const m = analyze(f, choose("window"));
    assert.ok(m.partial && m.gaps.some((g) => /whether 1 contract moves \(it has a status that was not tested\)/.test(g)) && m.gaps.some((g) => /whether 1 draft order moves/.test(g)));
    assert.equal(table(m).moves[W.conEarly], 1);
    assert.ok(!analyze(f, choose("update")).partial);
  });

  await test("owner change: rows cut short by Salesforce are a failed read, not a smaller number", async () => {
    const org = fakeOrg();
    const real = org.api.fetch;
    org.api.fetch = async (url, o) => (/FROM\+?%20AccountTeamMember|FROM AccountTeamMember/.test(decodeURIComponent(url)) ? { ok: true, status: 200, text: async () => JSON.stringify({ done: true, totalSize: 9, records: [] }) } : real(url, o));
    const f = await readOwnerFacts(org.api, { accountId: ACCOUNT }, { now: NOW });
    assert.equal(f.parts.accountTeam.state, "unreadable");
  });

  await test("owner change: Stop names what was not read, and the answer is not a full one", async () => {
    let stop = false;
    const f = await read({}, {}, { progress: (t) => { if (/\(8 of/.test(t)) stop = true; }, shouldStop: () => stop });
    const states = Object.values(f.parts).map((p) => p.state);
    assert.ok(f.stopped && states.includes("read") && states.includes("stopped") && !states.includes("unreadable"));
    const m = analyze(f, choose("window"));
    assert.ok(m.partial && m.gaps.some((g) => /you pressed Stop before it was read/.test(g)));
    assert.match(m.headline.text, /not a full answer/);
  });

  await test("owner change: an ended session (401) stops the whole read, and a missing account is a plain message", async () => {
    await assert.rejects(() => read({ fail: [[/FROM Case WHERE/, "Session expired", "INVALID_SESSION_ID", 401]] }), (e) => e.status === 401);
    await assert.rejects(() => read({ change: (db) => { db.Account = []; } }), /That account was not found in this org, or you cannot see it/);
  });

  // ---------- the new owner ----------

  await test("owner change: warnings for an inactive new owner, the same owner and one that could not be read; an inactive current owner is only a note", async () => {
    const gone = analyze(await read({}, { newOwnerId: GONE }), choose("window"));
    assert.equal(gone.warnings.length, 1);
    assert.match(gone.warnings[0], /^Gus Gone is inactive\. Salesforce refuses the change \(inactive users cannot own an account\)/);
    assert.match(gone.warnings[0], /window does not find inactive users/);
    const same = analyze(await read({}, { newOwnerId: OLD }), choose("window"));
    assert.match(same.warnings[0], /^Olive Old already owns this account, nothing would change/);
    const fine = analyze(await read({}, { newOwnerId: NEW }), choose("window"));
    assert.deepEqual([fine.warnings, fine.partial, fine.newOwner.name], [[], false, "Nia New"]);
    const unread = analyze(await read({ fail: [[/FROM User WHERE/, "x"]] }, { newOwnerId: NEW }), choose("window"));
    assert.ok(unread.partial && /Could not be checked: whether the new owner is active/.test(unread.warnings[0]));
    const oldGone = analyze(await read({ change: (db) => { db.Account[0].Owner.IsActive = false; } }), choose("window"));
    assert.deepEqual([oldGone.warnings, oldGone.notes], [[], ["Olive Old, the current owner, is inactive. The rules on this page were tested with an active current owner."]]);
  });

  for (const noList of [false, true]) {
    await test(`owner change: an object every org has is never "off": a user who cannot see it gets a gap, not a 0 (${noList ? "found by trying" : "from the org's list"})`, async () => {
      const f = await read({ off: ["Contact", "Contract"], noList });
      for (const p of ["contacts", "othersContacts", "contracts", "tasks:contacts", "tasks:contracts", "events:contracts", "notes:contacts", "attachments:contracts"]) {
        assert.equal(f.parts[p].state, "unreadable", p);
        assert.match(f.parts[p].raw, /INVALID_TYPE/);
      }
      assert.equal(f.parts.orders.state, "read", "a feature that can be off is not touched");
      assert.equal(reasonWords(f.parts.contacts), "this org does not offer it, or your user cannot see it");
      const m = analyze(f, choose("window"));
      assert.ok(m.partial && m.gaps.includes("Could not be checked: the current owner's contacts (this org does not offer it, or your user cannot see it)."));
      assert.match(m.headline.text, /^This is not a full answer\. So far: at least /);
      assert.ok(m.lists.every((l) => !l.off.some((t) => /Contacts|Contracts/.test(t))));
      assert.ok(!list(m, "moves").zeros.some((z) => /contacts/.test(z)) && !list(m, "stays").zeros.some((z) => /contacts|contracts/.test(z)));
      assert.ok(line(m, "moves", W.account).n === 1 && list(m, "moves").atLeast);
      assert.equal(csvName(m, new Date(2027, 0, 5)), "owner-change-2027-01-05-not-complete.csv");
      assert.match(copyText(m), /This is not a full answer/);
    });
  }

  await test("owner change: a person who sees no contacts does not get '1 item moves, 0 stay, 0 are removed.'", async () => {
    const f = await read({ off: ["Contact", "Opportunity", "Case", "Contract", "Task", "Event"] });
    const m = analyze(f, choose("window"));
    assert.match(m.headline.text, /^This is not a full answer\. So far: at least \d+ items? moves?/);
    assert.ok(m.partial && !/: 1 item moves, 0 stay, 0 are removed/.test(m.headline.text));
    assert.ok(m.lists.every((l) => l.atLeast || !l.total));
  });

  await test("owner change: a chosen new owner whose read failed or was stopped is still named, and nothing false is said", async () => {
    for (const org of [{ fail: [[/FROM User WHERE/, "x"]] }]) {
      const m = analyze(await read(org, { newOwnerId: NEW, newOwnerName: "Nia New" }), choose("window"));
      assert.deepEqual([m.newOwner.name, m.newOwner.isActive], ["Nia New", null]);
      assert.equal(m.warnings.length, 1);
      assert.match(m.warnings[0], /^Could not be checked: whether the new owner is active/);
      assert.ok(!m.warnings.some((w) => /inactive\. Salesforce|already owns/.test(w)));
      assert.ok(copyText(m).includes("New owner: Nia New (could not check whether this user is active)"));
      assert.ok(csvRows(m).some((r) => r[1] === "New owner" && r[3] === "Nia New (could not check whether this user is active)"));
      assert.ok(!copyText(m).includes("not chosen"));
    }
    let calls = 0;
    const stopped = await read({}, { newOwnerId: NEW, newOwnerName: "Nia New" }, { shouldStop: () => ++calls > 1 });
    assert.equal(stopped.parts.newOwner.state, "stopped");
    assert.equal(analyze(stopped, choose("window")).newOwner.name, "Nia New");
    const same = analyze(await read({ fail: [[/FROM User WHERE/, "x"]] }, { newOwnerId: OLD, newOwnerName: "Olive Old" }), choose("window"));
    assert.ok(same.warnings.some((w) => /^Olive Old already owns this account/.test(w)), "needs no read");
    const none = analyze(await read({}), choose("window"));
    assert.equal(none.newOwner, null);
    assert.ok(copyText(none).includes("New owner: not chosen"));
  });

  await test("owner change: the note about an inactive current owner is in the copy and the file; an empty owner name is not left blank", async () => {
    const f = await read({ change: (db) => { db.Account[0].Owner.IsActive = false; } });
    const m = analyze(f, choose("window"));
    assert.equal(m.notes.length, 1);
    assert.ok(copyText(m).includes(`Note: ${m.notes[0]}`));
    assert.ok(csvRows(m).some((r) => r[0] === "Note" && r[1] === "Note" && r[3] === m.notes[0]));
    const noName = analyze({ ...f, account: { ...f.account, ownerName: "", ownerActive: null } }, choose("window"));
    assert.ok(copyText(noName).includes("Current owner: name not available"));
    assert.ok(csvRows(noName).some((r) => r[1] === "Current owner" && r[3] === "name not available"));
  });

  await test("owner change: 'what was not checked' says the new owner already on a team or split was not tested", async () => {
    assert.ok(NOT_CHECKED.some((t) => /already on the account team or an opportunity team, or has a split/.test(t) && /not tested/.test(t)));
    assert.ok(copyText(at("window")).includes("already on the account team"));
  });

  await test("owner change: the account box takes an Id or an address and says plainly when it is something else", async () => {
    assert.equal(accountIdFrom(ACCOUNT).id, ACCOUNT);
    assert.equal(accountIdFrom(` https://x.lightning.force.com/lightning/r/Account/${ACCOUNT}/view `).id, ACCOUNT);
    assert.equal(accountIdFrom(ACCOUNT.slice(0, 15)).id, ACCOUNT.slice(0, 15));
    assert.match(accountIdFrom(R.contact).problem, /^That is not an account\./);
    assert.match(accountIdFrom(`${ACCOUNT.slice(0, 15)}AAB`).problem, /typing mistake/);
    assert.match(accountIdFrom("Example Corp").problem, /No record Id was found/);
    assert.ok(accountIdFrom("").problem);
  });

  await test("owner change: Ids are checked before anything is asked", async () => {
    for (const bad of [R.contact, "001' OR Name != '", "", null, `${ACCOUNT.slice(0, 15)}AAB`]) {
      const org = fakeOrg();
      await assert.rejects(() => readOwnerFacts(org.api, { accountId: bad }, { now: NOW }), /does not look like/);
      assert.equal(org.queries.length, 0);
    }
    await assert.rejects(() => readOwnerFacts(fakeOrg().api, { accountId: ACCOUNT, newOwnerId: "005' OR '" }, { now: NOW }), /does not look like/);
    assert.throws(() => partQueries(ACCOUNT, "00G000000000001AAA", NOW), /a user Id/);
  });

  await test("owner change: every part has a query, reads only, and no query joins a subquery with OR", () => {
    const queries = partQueries(ACCOUNT, OLD, NOW);
    assert.deepEqual(queries.map((q) => q.id).sort(), PARTS.map((p) => p.id).filter((x) => x !== "newOwner").sort());
    for (const q of queries) assert.ok(/^SELECT /.test(q.soql) && !/ OR | LIMIT /.test(q.soql), q.soql);
    assert.ok(queries.find((q) => q.id === "events:account").soql.includes("StartDateTime > 2027-01-05T12:00:00Z"));
    assert.ok(!queries.some((q) => q.id === "notes:cases"), "a classic note cannot be on a case");
  });

  // ---------- copy and CSV ----------

  await test("owner change: the copy and the file describe the way and the boxes chosen now", () => {
    const a = at("window", "closed", "keepAccountTeam");
    const copy = copyText(a, { orgName: "Example", timeZone: "UTC" });
    assert.ok(copy.includes("How: Change Owner on the account (or in a list view's row menu)"));
    assert.ok(copy.includes("Boxes ticked: \"Transfer account owner's closed opportunities\", \"Keep account team\""));
    assert.ok(copy.includes(a.headline.text) && copy.includes("Is removed (") && copy.includes("Decided by: ") && copy.includes("What this did not check:"));
    for (const t of a.notChecked) assert.ok(copy.includes(t));
    assert.match(copy, /Read Jan 5, 2027/);
    const rows = csvRows(a);
    assert.deepEqual(rows[0], ["List", "What", "Count", "Why / what happens", "Decided by"]);
    assert.ok(rows.every((r) => r.length === 5));
    assert.ok(rows.some((r) => r[1] === "Boxes" && /closed opportunities/.test(r[3])) && rows.some((r) => r[1] === "How the owner is changed" && r[3] === a.route.label));
    const sum = (l) => rows.filter((r) => r[0] === l && typeof r[2] === "number").reduce((n, r) => n + r[2], 0);
    for (const l of a.lists) assert.equal(sum(l.title), l.total, l.title);
    assert.equal(rows.filter((r) => r[0] === "May also be removed").length, 1);
    assert.equal(rows.filter((r) => r[1] === "Not checked").length, a.notChecked.length);
    const plain = copyText(at("update"));
    assert.ok(plain.includes("How: Import, API, Apex or a flow") && plain.includes("No boxes: this way of changing the owner has no options."));
    assert.ok(copyText(at("mass")).includes("Boxes ticked: none"));
    const evil = analyze({ ...facts, account: { ...facts.account, name: "=1+1" } }, choose("window"));
    assert.ok(csvText(evil).startsWith("﻿List,What,Count"));
  });

  await test("owner change: reasons are plain words", () => {
    assert.equal(reasonWords({ state: "stopped" }), "you pressed Stop before it was read");
    assert.equal(reasonWords({ state: "unreadable", raw: "INVALID_FIELD: No such column 'X'" }), "this org does not offer it, or your user cannot see it");
    assert.equal(reasonWords({ state: "unreadable" }), "Salesforce did not answer this read");
  });

  // ---------- demo, registration and guards ----------

  await test("owner change: the demo accounts run on every way, and show a full answer, a failed read and an inactive owner", () => {
    const run1 = (n, route = "window", nu = "") => analyze(demoFacts(DEMO_ACCOUNTS[n].id, nu, NOW), choose(route));
    for (const n of [0, 1, 2]) for (const r of ROUTES) assert.ok(run1(n, r.id).headline.text);
    assert.ok(!run1(0).partial && run1(0).lists.every((l) => l.lines.length));
    assert.ok(run1(1).partial && list(run1(1), "removed").off.length === 2);
    assert.equal(run1(2).notes.length, 1);
    const gone = DEMO_USERS.find((u) => !u.isActive);
    assert.match(run1(0, "window", gone.id).warnings[0], /is inactive/);
    assert.equal(demoFacts(id("001", 77)), null);
    assert.ok(DEMO_HINTS.length >= 3 && DEMO_USERS.every((u) => /@example\.com$/.test(u.username)));
    for (const p of PARTS) if (p.id !== "newOwner") assert.ok(demoFacts(DEMO_ACCOUNTS[0].id).parts[p.id], p.id);
  });

  await test("owner change: registered in the tool list and the feedback links", () => {
    const t = TOOLS.find((x) => x.id === "owner-change");
    assert.ok(t && t.page === "tools/owner-change/owner-change.html" && t.title === "What happens if I change this account's owner?" && t.needsRecord === true && !t.group);
    assert.equal(FEEDBACK_TOOLS.ownerchange, `${t.title} (extension)`);
  });

  await test("owner change: licence lines; no HTML insertion, storage, write verbs or outside hosts; pure files stay pure; imports stay in shared/ or the folder", () => {
    const LICENCE = "Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,";
    const dir = "tools/owner-change";
    const js = ["owner-change.js", "owner-change-read.js", "owner-change-logic.js", "owner-change-demo.js"];
    for (const f of [...js, "owner-change.html", "owner-change.css"]) {
      const t = text(dir, f);
      assert.ok(t.slice(0, 400).includes(LICENCE), `${f} lacks the licence line`);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "localStorage", "sessionStorage", "chrome.storage", "document.write", "eval(", "new Function"]) assert.ok(!t.includes(bad), `${f} uses ${bad}`);
    }
    for (const f of ["owner-change-logic.js", "owner-change-demo.js"]) for (const bad of ["document.", "window.", "fetch(", "chrome.", "location.", "navigator"]) assert.ok(!text(dir, f).includes(bad), `${f} contains ${bad}`);
    const strip = (s) => s.replace(/\/\*\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    for (const f of js) {
      const t = strip(text(dir, f));
      assert.ok(!/\b(INSERT|UPDATE|DELETE|UPSERT|POST|PATCH|PUT)\b/.test(t) && !/\bmethod\s*:/.test(t) && !/https?:\/\//.test(t), f);
      for (const m of text(dir, f).matchAll(/from\s+"(\.[^"]+)"/g)) {
        const target = path.posix.normalize(path.posix.join(dir, m[1]));
        assert.ok(target.startsWith("shared/") || target.startsWith(`${dir}/`), `${f} imports ${m[1]}`);
        assert.ok(!/org-write|change-panel/.test(target), `${f} must stay read-only`);
      }
    }
  });

  await test("owner change: labels, legends and announcements on the page; no words for developers in the answer", () => {
    const html = text("tools", "owner-change", "owner-change.html");
    for (const x of ['for="accountInput"', 'for="userInput"', "<legend>Way of changing the owner</legend>", "<legend>Boxes you will tick there</legend>", '<p class="footer" id="footer">Read-only: nothing in Salesforce is changed.</p>']) assert.ok(html.includes(x), x);
    assert.ok(/id="headline" role="status"/.test(html) && !/aria-live/.test(html), "only the headline is announced, not the whole page");
    for (const r of ROUTES) for (const nu of ["", GONE]) {
      const m = analyze({ ...facts, newOwner: nu ? { id: nu, name: "Gus Gone", isActive: false } : null }, choose(r.id));
      assert.ok(!/SOQL|AccountTeamMember|OpportunitySplit|RowCause|StatusCode|__c|licence|undefined|null|NaN/.test(copyText(m)), r.id);
    }
  });

  // ---------- the whole page: owner-change.js against a stand-in document, on the demo ----------

  const PAGE = "../tools/owner-change/owner-change.js";
  const answerFor = (at, route = "window", ticks = {}, newOwnerId = "") => analyze(demoFacts(DEMO_ACCOUNTS[at].id, newOwnerId), { route, ticks }).headline.text;

  await test("owner change, the whole page: the demo is answered on load; a box, another way and a new owner redraw; an edit clears it", async () => {
    await wholePage(PAGE, "?demo=1", async ({ $, all, copied }) => {
      await waitFor(() => !$("#results").hidden, "for the answer");
      assert.equal($("#accountInput").value, DEMO_ACCOUNTS[0].id);
      assert.equal($("#headline").textContent, answerFor(0));
      assert.equal($("#lists").kids.length, 3);
      const boxes = () => all("#boxList").filter((n) => n.tagName === "INPUT");
      assert.deepEqual(boxes().map((b) => b.value), ROUTES[0].boxes.map((b) => b.key));
      const listsBefore = $("#lists").textContent;
      const box = boxes()[0];
      box.checked = true;
      box.fire("change");
      assert.equal($("#headline").textContent, answerFor(0, "window", { [box.value]: true }));
      assert.notEqual($("#lists").textContent, listsBefore, "the ticked box moves lines");
      assert.equal(boxes()[0], box, "ticking does not rebuild the boxes");
      all("#routes").find((n) => n.tagName === "INPUT" && n.value === "update").fire("change");
      assert.equal(boxes().length, 0);
      assert.equal($("#boxList").textContent, "There are no boxes this way.");
      assert.equal($("#headline").textContent, answerFor(0, "update", { [box.value]: true }));
      const former = DEMO_USERS.find((u) => !u.isActive);
      $("#userInput").value = former.name;
      $("#userInput").fire("input");
      const option = () => all("#userList").find((n) => n.tagName === "LI" && n.getAttribute("role") === "option");
      await waitFor(option, "for the user found");
      option().fire("mousedown");
      assert.match($("#warnings").textContent, /is inactive/);
      assert.ok($("#accountLine").textContent.includes(former.name));
      $("#copy").click();
      await waitFor(() => $("#copied").textContent !== "", "for the copy");
      assert.equal(copied.length, 1);
      assert.ok(copied[0].includes(former.name), copied[0]);
      $("#accountInput").fire("input");
      assert.equal($("#results").hidden, true);
    });
  });

  await test("owner change, the whole page: a demo hint shows its account; an account the demo does not have says so", async () => {
    await wholePage(PAGE, "?demo=1", async ({ $, all }) => {
      await waitFor(() => !$("#results").hidden, "for the first answer");
      all("#demoHintList").find((n) => n.tagName === "BUTTON" && n.textContent === `Show ${DEMO_ACCOUNTS[1].name}`).click();
      await waitFor(() => !$("#results").hidden && $("#headline").textContent === answerFor(1), "for the second account");
      assert.ok($("#accountLine").textContent.startsWith(DEMO_ACCOUNTS[1].name));
      $("#accountInput").value = id("001", 77);
      $("#accountInput").fire("input");
      $("#show").click();
      await waitFor(() => !$("#error").hidden, "for the message");
      assert.match($("#error").textContent, /^That account is not in this demo\./);
      assert.equal($("#results").hidden, true);
    });
  });
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests (issue 138): every list of people the Einstein Activity Capture page reads is whole or an error, in every incomplete form;
// the plain (lenient) reading is unchanged for the other callers; a refused person who is in the configuration afterwards is said plainly.
// Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { queryPaged, readEacRaw } from "../shared/eac-read.js";
import { buildEacRows } from "../shared/eac-logic.js";
import { readPastedUsers, readEacPermissionAssignments } from "../tools/eac/eac-read.js";
import { fakeId } from "../dev/fake-org.js";
import { judgeAdd, summaryAdd, addResultsCsv, needsLook, RESULT_WORDS, RESULT_ORDER } from "../tools/eac/eac-add-logic.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (...p) => readFileSync(path.join(here, "..", ...p), "utf-8");
const U = (n) => fakeId("005", n), P = (n) => fakeId("00e", n), CONF = fakeId("063", 1);
const user = (n) => ({ Id: U(n), Name: `Person ${n}`, Username: `p${n}@example.test`, Email: `p${n}@example.test`, IsActive: true });

// The org: two connection rows, three assignments (one person, two profiles), two profile names, two members per profile, two with access (one in no configuration).
const DATA = {
  statuses: [{ Id: "s1", UserId: U(1), UserName: "Person 1", ConfigurationName: "Sales", ConnectivityStatus: "ACTIVE" }, { Id: "s2", UserId: U(2), UserName: "Person 2", ConfigurationName: "Sales", ConnectivityStatus: "ACTIVE" }],
  assignments: [{ Id: "a1", AssignedId: U(1), ConfigurationId: CONF }, { Id: "a2", AssignedId: P(1), ConfigurationId: CONF }, { Id: "a3", AssignedId: P(2), ConfigurationId: CONF }],
  names: [user(1), user(2)],
  profiles: [{ Id: P(1), Name: "Profile One" }, { Id: P(2), Name: "Profile Two" }],
  members: [user(3), user(4)],
  access: [{ AssigneeId: U(1) }, { AssigneeId: U(5) }],
  accessNames: [user(5), user(6)],
};
const kindOf = (soql) => (/FROM ActivityUsrConnectionStatus/.test(soql) ? "statuses" : /FROM UserEmailCalendarSync/.test(soql) ? "assignments"
  : /FROM Profile /.test(soql) ? "profiles" : /FROM User WHERE ProfileId/.test(soql) ? "members" : /FROM PermissionSetAssignment WHERE Assignee.IsActive/.test(soql) ? "access"
  : /FROM User WHERE Id IN/.test(soql) ? (soql.includes(U(5)) ? "accessNames" : "names") : /FROM PermissionSetAssignment/.test(soql) ? "perms" : /FROM User WHERE Username/.test(soql) ? "found" : "other");
const nextOf = (kind, i) => `/services/data/v62.0/query/01g${kind}-${i}`;
const stripped = (b, key) => { const c = { ...b }; delete c[key]; return c; };

/** Every incomplete form of an answer: a change of the first page, of every page's total, of the second page, or of the next address. */
const FORMS = {
  "an empty object": { page1: () => ({}) },
  "null": { page1: () => null },
  "no records": { page1: (b) => stripped(b, "records") },
  "not done, no next address": { page1: (b) => stripped({ ...b, done: false }, "nextRecordsUrl") },
  "a total that is too large": { total: +1 },
  "a total that is too small": { total: -1 },
  "the second page fails": { failNext: true },
  "the next address repeats": { repeat: true },
};

/** An org api that answers the page's queries in pages of one record. Every read of `kind` is changed as `form` says. */
function org({ form = null, kind: target = null, data = DATA, log = [] } = {}) {
  const pages = new Map(); // `${kind}-${n}` -> page
  const build = (kind, records) => {
    records.forEach((r, i) => {
      const last = i === records.length - 1;
      let body = { totalSize: records.length, done: last, records: [r], ...(last ? {} : { nextRecordsUrl: nextOf(kind, i + 1) }) };
      if (form && kind === target) {
        if (form.total) body = { ...body, totalSize: records.length + form.total };
        if (form.repeat && i === 1) body = { ...body, done: false, nextRecordsUrl: nextOf(kind, 1) };
        if (form.page1 && i === 0) body = form.page1(body);
      }
      pages.set(`${kind}-${i}`, body);
    });
  };
  return {
    apiVersion: "62.0",
    describeGlobal: async () => ({ sobjects: [] }),
    query: async () => ({ records: [] }),
    get: async (p) => {
      log.push(p);
      const next = /\/query\/01g(\w+)-(\d+)$/.exec(p);
      if (next) {
        if (form?.failNext && next[1] === target) throw new Error("The second page could not be read.");
        return pages.get(`${next[1]}-${next[2]}`);
      }
      const soql = decodeURIComponent(new URL(p, "https://x.example").searchParams.get("q") || "");
      const kind = kindOf(soql);
      build(kind, data[kind] || (kind === "found" || kind === "perms" ? DATA.names : []));
      return pages.get(`${kind}-0`);
    },
  };
}

export async function run(test) {
  console.log("Einstein Activity Capture: every list of people is whole or an error");

  await test("complete lists: the made-up org read whole (strict) has no note and every list", async () => {
    const raw = await readEacRaw(org(), { strict: true });
    assert.equal(raw.partial, "");
    assert.equal(raw.assignments.length, 3);
    assert.equal(raw.accessNote, "");
    assert.deepEqual([...raw.accessUserIds].sort(), [U(1), U(5)].sort());
    assert.equal(raw.unread, false);
    assert.equal(Object.keys(raw.profileMembers).length, 2);
  });

  // the reads of readEacRaw with strict: what each incomplete form does, per read
  const READS = {
    statuses: { page: "partial", note: /could not be read/ },
    assignments: { page: "throws" },
    names: { page: "partial", note: /names of some users/ },
    profiles: { page: "partial", note: /names of the profiles/ },
    members: { page: "partial", note: /users of the profile/ },
    access: { page: "access" },
    accessNames: { page: "access" },
  };
  for (const [kind, want] of Object.entries(READS)) {
    for (const [formName, form] of Object.entries(FORMS)) {
      await test(`strict ${kind}: ${formName} is never a shorter list without a word`, async () => {
        const log = [];
        const a = org({ form, kind, log });
        if (want.page === "throws") { await assert.rejects(readEacRaw(a, { strict: true }), (e) => e instanceof Error && e.message.length > 20); return; }
        const raw = await readEacRaw(a, { strict: true });
        assert.equal(raw.unread, true, "the page is told something was not read");
        if (want.page === "partial") assert.match(raw.partial, want.note);
        else {
          assert.equal(raw.accessUserIds, null, "who has access is unknown, so no list of users in no configuration is drawn");
          assert.match(raw.accessNote, /could not be read/);
          assert.equal(buildEacRows(raw).noConfig, null);
        }
        if (kind === "members") assert.ok(buildEacRows(raw).profileAssignments.length >= 1, "the profile whose users were not read is named as missing");
        assert.ok(log.length < 60, "a repeating next address stops");
      });
    }
  }

  await test("strict: a failure that is not a missing permission field is not taken for one (access list)", async () => {
    let n = 0;
    const base = org();
    const a = { ...base, get: async (p) => {
      const soql = decodeURIComponent(new URL(p, "https://x.example").searchParams.get("q") || "");
      if (/FROM PermissionSetAssignment WHERE Assignee.IsActive/.test(soql)) {
        n++;
        if (n === 1) throw new Error("the first failed");
        if (soql.includes("PermissionsAutomaticActivityCapture = true") && !soql.includes("Std")) return { totalSize: 1, done: true, records: [{ AssigneeId: U(5) }] };
        throw new Error("the second field failed, and not because it is missing");
      }
      return base.get(p);
    } };
    const raw = await readEacRaw(a, { strict: true });
    assert.equal(raw.accessUserIds, null);
    assert.equal(raw.unread, true);
  });

  // the plain reading is as it was
  for (const formName of ["an empty object", "no records", "a total that is too large"]) {
    await test(`lenient (not strict): ${formName} is read as before, for the other pages`, async () => {
      for (const kind of ["names", "profiles", "members", "access"]) {
        const raw = await readEacRaw(org({ form: FORMS[formName], kind }));
        assert.equal(raw.partial, "", kind);
        assert.equal(raw.unread, false, kind);
      }
    });
  }
  await test("lenient: a repeating next address ends (it used to go on without end); a normal answer is unchanged", async () => {
    const repeating = { apiVersion: "62.0", get: async (p) => ({ totalSize: 99, done: false, nextRecordsUrl: nextOf("loop", 1), records: [{ Id: p.length }] }) };
    const out = await queryPaged(repeating, "SELECT Id FROM X");
    assert.ok(out.length >= 1 && out.length <= 3);
    assert.equal((await queryPaged(org(), "SELECT Id FROM User WHERE Id IN ('x')")).length, 2);
    // a lenient page without `done` and with a wrong total is still accepted as before
    assert.equal((await queryPaged({ get: async () => ({ totalSize: 9, records: [{ Id: 1 }] }), apiVersion: "62.0" }, "SELECT Id FROM X")).length, 1);
  });

  // the other reads of the page
  for (const [formName, form] of Object.entries(FORMS)) {
    await test(`pasted names: ${formName} is an error, nobody is "not found" because the answer was short`, async () => {
      await assert.rejects(readPastedUsers(org({ form, kind: "found" }), ["p1@example.test"]), (e) => e.incomplete === true || /second page/.test(e.message));
    });
    await test(`permission assignments: ${formName} is an error, never a shorter list`, async () => {
      await assert.rejects(readEacPermissionAssignments(org({ form, kind: "perms" }), [U(1), U(2)]), (e) => /could not be read/.test(e.message));
    });
  }
  await test("pasted names and permission assignments: a whole answer is read whole", async () => {
    assert.equal((await readPastedUsers(org(), ["p1@example.test"])).length, 2);
    assert.equal((await readEacPermissionAssignments(org(), [U(1), U(2)])).length, 2);
  });
  await test("page: a short read of names or permissions is said in true words, not as the plain error text", () => {
    const src = read("tools/eac/eac.js");
    assert.match(src, /e\?\.incomplete/);
    assert.match(src, /nobody was picked/);
  });
  await test("page: the preview says so when part of the data could not be read, and the data note is shown", () => {
    const src = read("tools/eac/eac.js");
    assert.match(src, /UNREAD_PREVIEW_TEXT/);
    assert.match(src, /eac\.unread/);
  });

  // ---------- point 3: a person Salesforce refused, compared with the configuration read afterwards ----------
  const failed = (n, extra = {}) => ({ index: n, userId: U(n), name: `Person ${n}`, status: "failed", reason: "", message: "No.", errors: [{ message: "Not allowed." }], salesforceFields: [], ...extra });
  const inCfg = (...ns) => ns.map((n) => ({ AssignedId: U(n), ConfigurationId: CONF }));
  await test("refused: in the configuration afterwards is said plainly, not counted as added, and needs a look", () => {
    const rows = judgeAdd({ result: { rows: [failed(1), failed(2)] }, configId: CONF, after: inCfg(1) });
    assert.deepEqual(rows.map((r) => r.kind), ["refusedIn", "refused"]);
    assert.equal(rows[0].result, "Refused, but in the configuration now");
    assert.match(rows[0].words, /Salesforce answered that it refused this, but the person is in the configuration now; we cannot say whether this save did it/);
    assert.equal(rows[0].says, "Not allowed.");
    assert.equal(needsLook(rows).length, 2);
    const s = summaryAdd(rows);
    assert.match(s, /^0 people added and confirmed/);
    assert.match(s, /1 refused by Salesforce but in the configuration now/);
    assert.match(s, /1 refused by Salesforce(\.|$)/);
    assert.match(addResultsCsv(rows), /Refused, but in the configuration now/);
    assert.match(addResultsCsv(rows), /we cannot say whether this save did it/);
    assert.ok(RESULT_ORDER.includes("refusedIn") && RESULT_WORDS.refusedIn);
  });
  await test("refused: when the configuration could not be read again nothing says the person is not in it", () => {
    const rows = judgeAdd({ result: { rows: [failed(1)] }, configId: CONF, after: null });
    assert.equal(rows[0].kind, "refusedUnchecked");
    assert.match(rows[0].words, /could not be read again/);
    assert.match(rows[0].words, /cannot say whether the person is in it/);
    assert.doesNotMatch(`${rows[0].result} ${rows[0].words}`, /is not in|not added\b|did not add/i);
    assert.match(summaryAdd(rows), /1 refused by Salesforce, not checked/);
    assert.ok(RESULT_ORDER.includes("refusedUnchecked") && RESULT_WORDS.refusedUnchecked);
  });
  await test("refused: with the configuration read and the person not in it, it is the plain refusal as before", () => {
    const rows = judgeAdd({ result: { rows: [failed(1)] }, configId: CONF, after: [] });
    assert.equal(rows[0].kind, "refused");
    assert.equal(rows[0].words, RESULT_WORDS.refused[1]);
  });
  await test("login ended and not sent: no sentence says more than is known, whatever was read afterwards", () => {
    const expired = { ...failed(1), expired: true, errors: [], message: "" };
    const notsent = { index: 2, userId: U(2), name: "Person 2", status: "notsent", reason: "", message: "", errors: [], salesforceFields: [] };
    const changed = { index: 3, userId: U(3), name: "Person 3", status: "changed", reason: "Changed since the preview, not added. Now in another configuration.", message: "", errors: [], salesforceFields: [] };
    for (const after of [null, [], inCfg(1, 2, 3)]) {
      const rows = judgeAdd({ result: { rows: [expired, notsent, changed] }, configId: CONF, after });
      const where = JSON.stringify(after);
      for (const r of rows) assert.doesNotMatch(`${r.result} ${r.words}`, /not in the configuration|is not in it/i, `${r.kind} with ${where}`);
      const inAfter = Array.isArray(after) && after.length === 3;
      assert.deepEqual(rows.map((r) => r.kind), inAfter ? ["expiredIn", "notSentIn", "changedIn"] : ["expired", "notSent", "changed"], where);
      if (inAfter) for (const r of rows) {
        assert.match(r.words, /in the configuration now/);
        assert.doesNotMatch(r.words, /Nothing was added/, "the person is in it: nothing says nothing was added");
        assert.equal(needsLook([r]).length, 1);
      }
      assert.match(summaryAdd(rows), /^0 people added and confirmed/);
      assert.ok(RESULT_ORDER.every((k) => RESULT_WORDS[k]) && ["expiredIn", "notSentIn", "changedIn"].every((k) => RESULT_ORDER.includes(k)));
    }
  });
  await test("a person who is in the configuration afterwards is not offered again: the lists read afterwards decide, and the page reads them", () => {
    const src = read("tools/eac/eac-add.js");
    assert.match(src, /after: Array\.isArray\(after\) \? after : null/);
  });

  // ---------- point 2: the summary is heard once ----------
  await test("result: the focused heading is tied to the summary with aria-describedby; the live region says the summary only when the focus was not moved", () => {
    const src = read("tools/eac/eac-add.js");
    assert.match(src, /"aria-describedby": "eacAddSummary"/);
    assert.match(src, /id: "eacAddSummary"/);
    assert.match(src, /if \(!\(lostFocus && focusIf\(head\)\)\) speak\(summaryAdd\(/);
    assert.equal((src.match(/speak\(summaryAdd\(/g) || []).length, 1, "one place says the summary");
  });
}

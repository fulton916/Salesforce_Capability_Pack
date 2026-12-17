// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Edit a related list" (issue 276). Called from run_tests.mjs with its shared `test` function.
// Uses the made-up org of the page's demo (it takes saves in memory); nothing here touches a real org.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SfApi } from "../shared/sfconn.js";
import { useDevStorage } from "../shared/menu-settings.js";
import { planUpdate, savePlan, WriteError, canChangeObject, blockedByName } from "../shared/org-write.js";
import { refusalWords } from "../shared/field-edit-logic.js";
import { makeDemoFetch, IDS, CONTACT, LOCKED_CONTACT, NO_EDIT_CONTACT, BEHIND_CONTACT } from "../tools/related-edit/related-edit-demo.js";
import { readParent, readLists, readListInfo, readDescribes, readRows, readCount, readNames, readEditedRows } from "../tools/related-edit/related-edit-read.js";
import {
  decodeLabel, classifyLists, buildColumns, addableColumns, buildRowsQuery, buildCountQuery, orderClause, capRows, cellText, cellMode, rowLabel, referenceIds,
  planChanges, pendingCounts, pendingHeading, changedSinceAll, sentFromPlan, safeName, judgeEdited, recheckNames, leftOutSentence, sharedLabels, showsNameColumn, CHANGED_LEFT_OUT, GONE_LEFT_OUT, MOVED_LEFT_OUT, MAX_ROWS, UNSUPPORTED_WHY, PARENT_FIELD_WHY, errorWords,
} from "../tools/related-edit/related-edit-logic.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = (...p) => path.join(here, "..", ...p);
const read = (f) => readFileSync(f, "utf-8");
const code = (t) => t.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, ""); // the source without its comments

/** An api on a fresh made-up org, with the stand-in switch on or off. Calls `body(api, log)`, then puts everything back. */
async function withOrg(body, { on = true } = {}) {
  const savedLocation = Object.getOwnPropertyDescriptor(globalThis, "location");
  Object.defineProperty(globalThis, "location", { value: { origin: "http://127.0.0.1:1" }, configurable: true, writable: true });
  useDevStorage({ get: async () => ({ allowChanges: on }) });
  const log = [], fetchImpl = makeDemoFetch();
  const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", base: "http://127.0.0.1:1/sf", fetchImpl: async (url, init) => { log.push({ url: decodeURIComponent(String(url)), init }); return fetchImpl(url, init); } });
  try { return await body(api, log); } finally {
    useDevStorage(null);
    if (savedLocation) Object.defineProperty(globalThis, "location", savedLocation); else delete globalThis.location;
  }
}
/** What the page does to open one list: the parent, the lists, the columns, the rows. */
async function openList(api, parentId, listId, extra = []) {
  const parent = await readParent(api, parentId);
  const raw = await readLists(api, parent.object.name, parent.recordTypeId);
  const describes = await readDescribes(api, raw.map((l) => l.objectApiName).filter((n) => typeof n === "string" && blockedByName(n) === null));
  const lists = classifyLists(raw, (o) => canChangeObject(o, describes.get(o)));
  const entry = [...lists.editable, ...lists.blocked].find((l) => l.id === listId);
  const got = await readListInfo(api, parent.object.name, listId, parent.recordTypeId);
  if (got.unsupported) return { parent, lists, entry, got };
  const describe = describes.get(entry.object) || await api.describe(entry.object);
  const parentField = got.info.fieldApiName || entry.parentField;
  const columns = buildColumns(got.info, describe.fields, { extra, parentField });
  const args = { object: entry.object, columns, parentField, parentId: parent.id, orderedBy: got.info.orderedByInfo, hasRecordType: describe.fields.some((f) => f.name === "RecordTypeId") };
  const { records, query } = await readRows(api, args);
  return { parent, lists, entry, got, describe, columns, args, records, query };
}
const mkRt = () => "012000000003DEMOAA";
const sent = (log) => log.filter((l) => l.init?.body);

export async function run(test) {
  await test("related-edit: a label the UI API sends escaped is decoded as text, never as markup", () => {
    assert.equal(decodeLabel("Notes &amp; Attachments"), "Notes & Attachments");
    assert.equal(decodeLabel("Q&amp;A &lt;b&gt; &#39;x&#39; &#x41; &quot;y&quot;"), "Q&A <b> 'x' A \"y\"");
    assert.equal(decodeLabel("&bogus; &#99999999999; plain"), "&bogus; &#99999999999; plain", "what is not an entity stays as it is");
    assert.equal(decodeLabel(null), "");
    assert.ok(!/innerHTML/.test(code(read(ext("tools/related-edit/related-edit-logic.js")))), "decoding is by text replacement, not by the browser");
  });

  await test("related-edit: the picker offers only lists whose child object may be changed, and says why for the rest", async () => {
    await withOrg(async (api) => {
      const parent = await readParent(api, IDS.account);
      assert.equal(parent.object.name, "Account");
      const raw = await readLists(api, "Account", parent.recordTypeId);
      const describes = await readDescribes(api, raw.map((l) => l.objectApiName).filter((n) => typeof n === "string" && blockedByName(n) === null));
      const { editable, blocked } = classifyLists(raw, (o) => canChangeObject(o, describes.get(o)));
      assert.deepEqual(editable.map((l) => l.id), ["Contacts", "Opportunities", "Cases"]);
      assert.deepEqual(editable.map((l) => l.parentField), ["AccountId", "AccountId", "AccountId"]);
      assert.deepEqual(blocked.map((l) => l.id), ["OpenActivities", "ActivityHistories", "CombinedAttachments", "AccountPartnersFrom", "Site_Visits"]);
      assert.equal(blocked.find((l) => l.id === "CombinedAttachments").label, "Notes & Attachments", "the label is decoded");
      for (const l of blocked) assert.ok(l.why && !l.ok, `${l.id} says why`);
      assert.match(blocked.find((l) => l.id === "OpenActivities").why, /ordinary business records/);
      assert.match(blocked.find((l) => l.id === "Site_Visits").why, /link/, "a list with no link field is named as such");
      assert.equal(blocked.find((l) => l.id === "AccountPartnersFrom").object, "AccountPartner", "a single objectApiNames entry is used");
      assert.deepEqual(classifyLists([{ relatedListId: "bad name!", objectApiName: "Contact", fieldApiName: "AccountId" }, null, { relatedListId: "X", objectApiName: "Contact.Evil", fieldApiName: "AccountId" }], () => ({ ok: true })).editable, [], "names that are not plain are dropped or refused");
    });
  });

  await test("related-edit: the per-list read of a list Salesforce does not describe answers 'unsupported' instead of an error", async () => {
    await withOrg(async (api) => {
      const parent = await readParent(api, IDS.account);
      assert.deepEqual(await readListInfo(api, "Account", "CombinedAttachments", parent.recordTypeId), { unsupported: true });
      assert.ok((await readListInfo(api, "Account", "Contacts", parent.recordTypeId)).info.displayColumns.length > 3);
      await assert.rejects(readListInfo(api, "Account", "Bad/Name", parent.recordTypeId), /plain name/);
      assert.ok(UNSUPPORTED_WHY.length > 20);
    });
  });

  await test("related-edit: the one query that reads the rows has the names checked, the list's order and LIMIT 201", async () => {
    await withOrg(async (api, log) => {
      const r = await openList(api, IDS.account, "Contacts");
      assert.equal(r.query, `SELECT Id, Name, Title, Email, Phone, Level__c, Channel__c, Channel_Detail__c, Last_Contacted__c, Employee_No__c, RecordTypeId, SystemModstamp FROM Contact WHERE AccountId = '${IDS.account}' ORDER BY LastName ASC LIMIT 201`);
      assert.equal(r.records.length, 9);
      const row = log.filter((l) => /FROM Contact WHERE AccountId/.test(l.url));
      assert.equal(row.length, 1, "exactly one query reads the rows");
      assert.ok(!log.some((l) => /\/sobjects\/Contact\/003/.test(l.url)), "never a record GET by Id (it would change Recently viewed)");
      assert.equal(sent(log).length, 0, "reading sends nothing");
      assert.ok(log.every((l) => !l.init?.method || l.init.method === "GET"), "every read is a GET");
    });
    const o = await withOrg((api) => openList(api, IDS.account, "Opportunities"));
    assert.match(o.query, /^SELECT Id, Name, StageName, Amount, CloseDate, SystemModstamp FROM Opportunity WHERE AccountId = '\w+' ORDER BY CloseDate DESC LIMIT 201$/, "no RecordTypeId when the object has none; the list's own order");
    const c = await withOrg((api) => openList(api, IDS.account, "Cases"));
    assert.match(c.query, /SELECT Id, CaseNumber, Contact\.Name, Subject, Priority, CreatedDate, Status, Owner\.Name, SystemModstamp FROM Case .* ORDER BY CreatedDate DESC LIMIT 201$/, "dotted columns are read, each part checked");
    const base = { object: "Contact", columns: [{ key: "Title" }], parentField: "AccountId", parentId: IDS.account, orderedBy: [], hasRecordType: false };
    assert.match(buildRowsQuery(base), /ORDER BY Id LIMIT 201$/, "without a list order: by Id");
    for (const bad of [{ object: "Contact; DELETE" }, { object: "Contact.X" }, { parentField: "Account Id" }, { parentId: "x' OR Name != '" }, { columns: [{ key: "Title, Id FROM User--" }] }, { columns: [{ key: "A..B" }] }]) assert.throws(() => buildRowsQuery({ ...base, ...bad }), Error, JSON.stringify(bad));
    assert.match(buildRowsQuery({ ...base, orderedBy: [{ fieldApiName: "Name; x", isAscending: true }] }), /ORDER BY Id LIMIT 201$/, "a bad order name is dropped, not sent");
    assert.equal(orderClause([{ fieldApiName: "x y", isAscending: true }]), "Id");
    assert.equal(buildCountQuery({ object: "Contact", parentField: "AccountId", parentId: IDS.account }), `SELECT COUNT() FROM Contact WHERE AccountId = '${IDS.account}'`);
    assert.ok(safeName("Contact.Name") && !safeName("Contact..Name") && !safeName("1abc") && !safeName("a b"));
  });

  await test("related-edit: over 200 rows only 200 are shown, with 'Showing 200 of N' (N counted, or 'more than 200' when the count fails)", async () => {
    await withOrg(async (api, log) => {
      const r = await openList(api, IDS.big, "Contacts");
      assert.equal(r.records.length, 201, "the query asks for one more than the cap, to know there is more");
      const total = await readCount(api, r.args);
      assert.equal(total, 230);
      const cap = capRows(r.records, total);
      assert.equal(cap.rows.length, MAX_ROWS);
      assert.equal(cap.text, "Showing 200 of 230");
      assert.ok(cap.over && cap.more);
      assert.equal(capRows(r.records, null).text, "Showing 200 of more than 200", "the count failed");
      assert.equal(capRows(r.records, 201).text, "Showing 200 of 201");
      assert.equal(capRows(r.records.slice(0, 5), null).text, "5 rows");
      assert.equal(capRows(r.records.slice(0, 1), null).text, "1 row");
      assert.equal(capRows([], null).text, "0 rows");
      assert.equal(capRows(r.records.slice(0, 200), null).over, false, "exactly 200 rows is not over the cap");
      assert.equal(await readCount({ count: async () => { throw new Error("x"); } }, r.args), null);
    });
  });

  await test("related-edit: read-only columns say why (compound name, related record's field, formula, link field, dependent picklist without its controller)", async () => {
    await withOrg(async (api) => {
      const c = await openList(api, IDS.account, "Contacts"), by = (cols, k) => cols.find((x) => x.key === k);
      assert.equal(by(c.columns, "Name").editable, false);
      assert.match(by(c.columns, "Name").why, /several parts|Filled in|cannot/i, "the compound Name is read-only");
      for (const k of ["Title", "Email", "Phone", "Level__c", "Channel__c", "Channel_Detail__c", "Last_Contacted__c"]) assert.equal(by(c.columns, k).editable, true, k);
      assert.match(by(c.columns, "Employee_No__c").why, /permission|does not allow/, "a field you may not update");
      // formula (added), parent link, FirstName/LastName (parts of the name) can be added
      const added = buildColumns(c.got.info, c.describe.fields, { extra: ["Age_Text__c", "FirstName", "LastName", "AccountId", "ReportsToId"], parentField: "AccountId" });
      assert.match(by(added, "Age_Text__c").why, /formula/);
      assert.equal(by(added, "AccountId").why, PARENT_FIELD_WHY);
      assert.equal(by(added, "FirstName").editable, true);
      assert.equal(by(added, "ReportsToId").editable, true);
      // a dependent picklist whose controller is not a column is editable: the controller is read with the rows, not shown
      const noCtl = buildColumns({ displayColumns: [{ fieldApiName: "Channel_Detail__c", label: "Channel Detail" }] }, c.describe.fields, { parentField: "AccountId" });
      assert.equal(noCtl[0].editable, true);
      assert.equal(noCtl[0].controller, "Channel__c");
      assert.equal(noCtl.length, 1, "the controller is not drawn as a column");
      // ... and stays read only only when the controlling field itself cannot be read (it is not in the describe)
      const unreadable = buildColumns({ displayColumns: [{ fieldApiName: "Channel_Detail__c", label: "Channel Detail" }] }, c.describe.fields.filter((f) => f.name !== "Channel__c"), { parentField: "AccountId" });
      assert.equal(unreadable[0].editable, false);
      assert.match(unreadable[0].why, /cannot read/);
      // dotted columns of the Cases list
      const k = await openList(api, IDS.account, "Cases");
      const cn = by(k.columns, "Contact.Name"), ow = by(k.columns, "Owner.Name");
      assert.ok(cn.dotted && !cn.editable && ow.dotted && !ow.editable);
      assert.equal(cn.via, "ContactId");
      assert.equal(ow.via, "OwnerId");
      assert.match(cn.why, /related record/);
      assert.match(cn.why, /Contact ID/, "it names the column that changes the link");
      assert.match(by(k.columns, "CaseNumber").why, /auto number/);
      assert.match(by(k.columns, "CreatedDate").why, /Filled in by Salesforce/);
      assert.equal(by(k.columns, "Priority").editable, true);
      // add a column: the lookup field is offered, columns already shown and Id are not
      const offer = addableColumns(k.describe.fields, k.columns).map((f) => f.name);
      assert.ok(offer.includes("ContactId") && offer.includes("Description") === false);
      assert.ok(!offer.includes("Id") && !offer.includes("Subject"));
      const withContact = buildColumns(k.got.info, k.describe.fields, { extra: ["ContactId"], parentField: "AccountId" });
      assert.equal(by(withContact, "ContactId").editable, true);
      // a file's content is never read for many rows
      assert.ok(!buildColumns({ displayColumns: [{ fieldApiName: "Body", label: "Body" }] }, [{ name: "Body", label: "Body", type: "base64" }], {}).length);
    });
  });

  await test("related-edit: with changes off no cell offers an edit or a reason; with changes on only editable columns do", () => {
    const edit = { editable: true, why: "" }, locked = { editable: false, why: "A formula." }, plain = { editable: false, why: "" };
    for (const col of [edit, locked, plain]) assert.equal(cellMode({ active: false, col }), "plain", "switch off (or object not changeable): nothing to edit, no reasons");
    assert.equal(cellMode({ active: true, col: edit }), "edit");
    assert.equal(cellMode({ active: true, col: locked }), "locked");
    assert.equal(cellMode({ active: true, col: plain }), "plain");
    const edSrc = code(read(ext("tools/related-edit/related-edit-edit.js")));
    assert.match(edSrc, /const active = \(\) => allowed && objectCheck\.ok/);
    assert.match(edSrc, /cellMode\(\{ active: active\(\), col \}\)/, "cells ask the shared rule");
    assert.match(edSrc, /hideUnlessAllowed\(\$\("#review"\)\)/, "the Review button is hidden unless changes are on");
    assert.match(edSrc, /\$\("#review"\)\.hidden = !active\(\)/);
    assert.match(edSrc, /watchAllowChanges/);
    assert.match(edSrc, /watchAllowChanges\(async \(\) => \{[\s\S]*?await readSwitch\(\);/, "the switch is read again, not taken from the event");
  });

  await test("related-edit: what a cell shows (picklist label, yes/no, date and time in the viewer's zone, a lookup's name, empty)", () => {
    const f = (type, o = {}) => ({ key: "X", field: { name: "X", type, picklistValues: [{ value: "G", label: "Gold" }], ...o } });
    assert.deepEqual(cellText(f("picklist"), { X: "G" }), { text: "Gold", empty: false });
    assert.equal(cellText(f("picklist"), { X: "Z" }).text, "Z");
    assert.equal(cellText(f("boolean"), { X: true }).text, "Yes");
    assert.equal(cellText(f("boolean"), { X: false }).text, "No");
    assert.deepEqual(cellText(f("string"), { X: null }), { text: "(empty)", empty: true });
    assert.deepEqual(cellText(f("string"), { X: "" }), { text: "(empty)", empty: true });
    assert.equal(cellText(f("time"), { X: "08:30:00.000Z" }).text, "08:30");
    assert.match(cellText(f("datetime"), { X: "2026-11-20T14:30:00.000+0000" }, { locale: "en-US", timeZone: "UTC" }).text, /Nov 20, 2026.*2:30/);
    assert.equal(cellText(f("reference"), { X: "003000000000001DEMOAA" }, { names: new Map([["003000000000001", "Maria"]]) }).text, "Maria");
    assert.equal(cellText({ key: "Contact.Name" }, { Contact: { Name: "Maria" } }).text, "Maria", "a dotted column reads the related record");
    assert.equal(cellText({ key: "Contact.Name" }, { Contact: null }).empty, true);
    assert.equal(cellText(f("multipicklist"), { X: "G;Z" }).text, "Gold; Z");
  });

  await test("related-edit: pending changes count cells and rows; the plan has one change per edited row", () => {
    const p = (value) => ({ value });
    const pending = new Map([["A", new Map([["Title", p("x")], ["Phone", p("1")]])], ["B", new Map([["Title", p(null)]])], ["C", new Map()]]);
    assert.deepEqual(pendingCounts(pending), { cells: 3, rows: 2 });
    assert.equal(pendingHeading({ cells: 3, rows: 2 }), "3 changes waiting in 2 rows");
    assert.equal(pendingHeading({ cells: 1, rows: 1 }), "1 change waiting in 1 row");
    assert.deepEqual(planChanges(pending), [{ id: "A", values: { Title: "x", Phone: "1" } }, { id: "B", values: { Title: null } }], "one change per edited row; an emptied row is left out");
    pending.get("A").delete("Title"); pending.get("A").delete("Phone"); pending.delete("B");
    assert.deepEqual(pendingCounts(pending), { cells: 0, rows: 0 }, "undo of everything leaves nothing");
    assert.deepEqual(planChanges(pending), []);
    // the editor's own source: undo per cell, discard all, the guard, the leave warning
    const s = code(read(ext("tools/related-edit/related-edit-edit.js")));
    assert.ok(/mountChangePanel\(.*fieldLabel: \(n\) => colOf\(n\)\?\.label/.test(s), "the panel gets the grid column labels");
    for (const w of ["undoCell", "discardAll", "function guard", "beforeunload", "Keep my changes", "Wait until it has finished"]) assert.ok(s.includes(w), w);
  });

  await test("related-edit: one plan with one change per row; a row someone else changed since the page read it is named; blocked rows say why", async () => {
    await withOrg(async (api) => {
      const r = await openList(api, IDS.account, "Contacts");
      const byId = new Map(r.records.map((x) => [x.Id, x]));
      const changes = [
        { id: CONTACT(1), values: { Title: "Head Buyer", Phone: "+1 555 0200" } },
        { id: BEHIND_CONTACT, values: { Title: "Senior Analyst" } },
        { id: NO_EDIT_CONTACT, values: { Title: "Observer 2" } },
        { id: CONTACT(6), values: { Title: null } },
        { id: CONTACT(9), values: { Title: "Manager" } },
      ];
      const plan = await planUpdate(api, { object: "Contact", changes });
      assert.equal(plan.rows.length, 5, "one row per edited record");
      assert.equal(plan.counts.toSave, 2);
      assert.equal(plan.rows.find((x) => x.id === NO_EDIT_CONTACT).status, "blocked");
      assert.match(plan.rows.find((x) => x.id === NO_EDIT_CONTACT).reason, /edit access/);
      assert.equal(plan.rows.find((x) => x.id === CONTACT(6)).status, "unchanged", "Kim has no title already");
      assert.equal(plan.rows.find((x) => x.id === CONTACT(9)).status, "unchanged", "the same value is not a change");
      const warn = changedSinceAll(plan, byId);
      assert.equal(warn.list.length, 1);
      assert.match(warn.text, /Changed in Salesforce since this page read it: Pat Placeholder: Title \(this page showed "Analyst", Salesforce has "Changed by a colleague"\)/);
      const kept = new Map([[CONTACT(1), new Map([["Title", { value: "Head Buyer" }], ["Phone", { value: "+1 555 0200" }]])], [BEHIND_CONTACT, new Map([["Title", { value: "Senior Analyst" }]])], [NO_EDIT_CONTACT, new Map([["Title", { value: "x" }]])]]);
      const s = sentFromPlan(kept, plan);
      assert.deepEqual([...s.keys()].sort(), [CONTACT(1), BEHIND_CONTACT].sort(), "only rows the plan holds");
      assert.deepEqual(s.get(CONTACT(1)), ["Title", "Phone"]);
    });
  });

  await test("related-edit: a save goes through the shared plan; Salesforce's refusals map to the row and the field it names; locked and unchanged rows do not stop the rest", async () => {
    await withOrg(async (api, log) => {
      const plan = await planUpdate(api, { object: "Contact", changes: [
        { id: CONTACT(1), values: { Title: "Head Buyer" } },
        { id: CONTACT(2), values: { Phone: "BAD number" } },
        { id: LOCKED_CONTACT, values: { Title: "Chief Auditor" } },
        { id: CONTACT(7), values: { Phone: "+1 555 0300" } },
      ] });
      assert.equal(plan.counts.toSave, 4);
      const result = await savePlan(plan, { count: "4" });
      const by = (id) => result.rows.find((x) => x.id === id);
      assert.equal(by(CONTACT(1)).status, "saved");
      assert.equal(by(CONTACT(7)).status, "saved");
      assert.equal(by(CONTACT(2)).status, "failed");
      const w = refusalWords(by(CONTACT(2)));
      assert.deepEqual([...w.byField.keys()], ["Phone"], "the refusal sits on the field Salesforce names");
      assert.match(w.byField.get("Phone")[0], /Salesforce says: Phone must be a real number/);
      assert.equal(by(LOCKED_CONTACT).status, "failed");
      const wl = refusalWords(by(LOCKED_CONTACT));
      assert.equal(wl.byField.size, 0, "a locked record has no field to blame");
      assert.ok(wl.general.length, "so it is a sentence for the row");
      const writes = sent(log);
      assert.ok(writes.length >= 1);
      for (const x of writes) { assert.equal(x.init.method, "PATCH"); assert.match(x.url, /\/composite\/sobjects$/); assert.equal(JSON.parse(x.init.body).allOrNone, false); }
      // the automation that tidied a number shows up on the next read
      const again = await openList(api, IDS.account, "Contacts");
      assert.equal(again.records.find((x) => x.Id === CONTACT(7)).Phone, "+1-555-0300");
      assert.equal(again.records.find((x) => x.Id === CONTACT(1)).Title, "Head Buyer");
      assert.equal(again.records.find((x) => x.Id === CONTACT(2)).Phone, "+1 555 0102", "a refused row is unchanged");
    });
  });

  await test("related-edit: with changes off the shared plan refuses, so there is nothing to review or save", async () => {
    await withOrg(async (api, log) => {
      await assert.rejects(planUpdate(api, { object: "Contact", changes: [{ id: CONTACT(1), values: { Title: "x" } }] }), (e) => e instanceof WriteError);
      assert.equal(sent(log).length, 0);
      // reading and showing the list still work
      const r = await openList(api, IDS.account, "Contacts");
      assert.equal(r.records.length, 9);
    }, { on: false });
  });

  await test("related-edit: names of the records rows point to are read in a few queries; a lookup column shows them", async () => {
    await withOrg(async (api, log) => {
      const r = await openList(api, IDS.account, "Contacts", ["ReportsToId", "OwnerId"]);
      const ids = referenceIds(r.records, r.columns);
      assert.ok(ids.includes(CONTACT(1)) && ids.length >= 2);
      const names = await readNames(api, ids);
      assert.equal(names.get(CONTACT(1).slice(0, 15)), "Maria Example");
      assert.equal(names.get(ids.find((i) => i.startsWith("005")).slice(0, 15)), "Sam Sample");
      const owner = r.columns.find((c) => c.key === "ReportsToId");
      assert.equal(cellText(owner, r.records.find((x) => x.Id === CONTACT(7)), { names }).text, "Maria Example");
      assert.equal(rowLabel(r.records[0], r.columns, r.describe.fields), r.records[0].Name);
      assert.equal(sent(log).length, 0);
    });
  });

  await test("related-edit: the parent is read with a query; a wrong Id, an Id of no object and an expired login give plain answers", async () => {
    await withOrg(async (api, log) => {
      const p = await readParent(api, IDS.account);
      assert.equal(p.name, "Example Trading Co");
      assert.equal(p.recordTypeId, mkRt());
      assert.ok(log.some((l) => /SELECT Id, Name, RecordTypeId FROM Account WHERE Id = '/.test(l.url)));
      assert.ok(!log.some((l) => /\/sobjects\/Account\/001/.test(l.url)), "no record GET");
      assert.equal((await readParent(api, IDS.big)).recordTypeId, "012000000000000AAA", "an account with no record type asks for the master one");
      await assert.rejects(readParent(api, IDS.notFound), /found no Account record/);
      await assert.rejects(readParent(api, IDS.unknownPrefix), /No object that you can read/);
      await assert.rejects(readParent(api, IDS.expired), (e) => e.status === 401);
      assert.equal(errorWords({ status: 401 }).message.includes("expired"), true);
      assert.equal(errorWords(new TypeError("Failed to fetch")).message.includes("could not be reached"), true);
    });
  });

  await test("related-edit: -read.js and -logic.js send nothing; only -edit.js imports the plan and the panel; no file here sets a request method or inserts HTML", () => {
    const dir = ext("tools/related-edit"), files = readdirSync(dir).filter((f) => f.endsWith(".js"));
    assert.deepEqual(files.sort(), ["related-edit-demo.js", "related-edit-edit.js", "related-edit-logic.js", "related-edit-read.js", "related-edit.js"]);
    const WRITE = /planUpdate|planCreate|savePlan|mountChangePanel|org-write|change-panel|composite|\bmethod\b|"PATCH"|"POST"|"PUT"|"DELETE"|fetch\s*\(|XMLHttpRequest|sendBeacon/;
    for (const f of ["related-edit-read.js", "related-edit-logic.js"]) { const s = code(read(path.join(dir, f))); assert.ok(!WRITE.test(s), `${f} has no write call: ${(WRITE.exec(s) || [])[0]}`); }
    for (const f of files) {
      const s = code(read(path.join(dir, f)));
      assert.ok(!/\bmethod\s*:/.test(s) || f === "related-edit-demo.js" && !/fetch\(/.test(s), `${f} sets no request method`);
      for (const bad of ["innerHTML", "insertAdjacentHTML", "outerHTML", "eval(", "new Function", "localStorage", "chrome.storage", "sessionStorage", "document.write"]) assert.ok(!s.includes(bad), `${f} uses ${bad}`);
      assert.ok(read(path.join(dir, f)).startsWith("// Copyright (c) 2026 Sean R Fulton."), `${f} starts with the licence comment`);
      if (f !== "related-edit-edit.js") assert.ok(!/\b(planUpdate|mountChangePanel|savePlan)\b/.test(s), `${f} does not import the plan or the panel`);
    }
    const page = read(path.join(dir, "related-edit.js"));
    assert.ok(/import \{ canChangeObject, blockedByName \} from "..\/..\/shared\/org-write.js"/.test(page), "the page only borrows the two checks");
    assert.ok(!/\bfetch\s*\(/.test(code(page)), "the page never calls fetch");
    const edit = code(read(path.join(dir, "related-edit-edit.js")));
    assert.ok(/planUpdate\(s\.api, \{ object: s\.object, changes: planChanges\(snapshot\) \}\)/.test(edit), "one planUpdate for the whole list");
    assert.ok(/mountChangePanel\(\$\("#changePanel"\), plan, \{ describeValue/.test(edit), "shown with the shared panel, with values a person recognises");
    assert.ok(!/\bfetch\s*\(/.test(edit) && !/savePlan/.test(edit), "the panel saves; this file does not");
    const html = read(path.join(dir, "related-edit.html"));
    assert.ok(html.includes('id="feedback"') && html.includes("change-panel.css") && html.includes('class="top sticky"') && html.includes('class="demo-try"') && html.includes('class="how"'));
    assert.ok(/^<!doctype html>\r?\n<!-- Copyright \(c\) 2026 Sean R Fulton\./.test(html));
  });

  await test("related-edit: a dependent picklist whose controller is not a column is read with the rows in the same one query (hidden), LIMIT 201", async () => {
    await withOrg(async (api, log) => {
      const parent = await readParent(api, IDS.account);
      const describe = await api.describe("Contact");
      const info = { fieldApiName: "AccountId", displayColumns: [{ fieldApiName: "Name", label: "Name" }, { fieldApiName: "Channel_Detail__c", label: "Channel Detail" }], orderedByInfo: [{ fieldApiName: "LastName", isAscending: true }] };
      const columns = buildColumns(info, describe.fields, { parentField: "AccountId" });
      const args = { object: "Contact", columns, parentField: "AccountId", parentId: parent.id, orderedBy: info.orderedByInfo, hasRecordType: true };
      const { records, query } = await readRows(api, args);
      assert.equal(query, `SELECT Id, Name, Channel_Detail__c, Channel__c, RecordTypeId, SystemModstamp FROM Contact WHERE AccountId = '${IDS.account}' ORDER BY LastName ASC LIMIT 201`);
      assert.equal(log.filter((l) => /FROM Contact WHERE AccountId/.test(l.url)).length, 1, "still one query");
      assert.equal(records[0].Channel__c, "Email", "the controller's value is on the row, so the choices can be filtered by it");
      assert.equal(columns.length, 2, "the controller is not a column");
    });
  });

  await test("related-edit: before a preview the edited rows are read once; a row changed behind the page, moved or deleted is left out and says why", async () => {
    await withOrg(async (api, log) => {
      const r = await openList(api, IDS.account, "Contacts");
      const rows = new Map(r.records.map((x) => [x.Id, x]));
      const names = recheckNames(r.columns, "AccountId");
      assert.deepEqual(names.slice(0, 3), ["Id", "SystemModstamp", "AccountId"]);
      assert.ok(names.includes("Title") && names.includes("Phone") && !names.some((n) => n.includes(".")));
      const ids = [CONTACT(1), BEHIND_CONTACT, CONTACT(100), CONTACT(9999)];
      const fresh = await readEditedRows(api, "Contact", ids, names);
      const q = log.filter((l) => /WHERE Id IN/.test(l.url));
      assert.equal(q.length, 1);
      assert.match(q[0].url, /q=SELECT Id, SystemModstamp, AccountId, Name, Title, Email, Phone, .* FROM Contact WHERE Id IN \('003/);
      assert.ok(!q[0].init?.method || q[0].init.method === "GET", "a read");
      const v = judgeEdited({ ids, rows: new Map([...rows, [CONTACT(100), { Id: CONTACT(100), SystemModstamp: "x" }]]), fresh, columns: r.columns, parentField: "AccountId", parentId: IDS.account, locale: "en-US", timeZone: "UTC" });
      assert.deepEqual(v.include, [CONTACT(1)], "an unchanged row is kept");
      const by = (id) => v.left.find((x) => x.id === id);
      assert.equal(by(BEHIND_CONTACT).kind, "changed");
      assert.ok(by(BEHIND_CONTACT).text.startsWith(CHANGED_LEFT_OUT));
      assert.match(by(BEHIND_CONTACT).text, /Title: Analyst \u2192 Changed by a colleague/);
      assert.match(by(BEHIND_CONTACT).text, /Phone: \+1 555 0103 \u2192 \+1 555 9999/, "a field the person did not edit is named too");
      assert.equal(by(BEHIND_CONTACT).update.SystemModstamp, "2026-12-10T10:00:00.000+0000");
      assert.equal(by(BEHIND_CONTACT).update.Phone, "+1 555 9999");
      assert.equal(by(CONTACT(100)).kind, "moved");
      assert.equal(by(CONTACT(100)).text, MOVED_LEFT_OUT);
      assert.equal(by(CONTACT(9999)).kind, "gone");
      assert.equal(by(CONTACT(9999)).text, GONE_LEFT_OUT);
      // the page takes what Salesforce has now; a second check then lets the row through
      Object.assign(rows.get(BEHIND_CONTACT), by(BEHIND_CONTACT).update);
      const again = judgeEdited({ ids: [BEHIND_CONTACT], rows, fresh: await readEditedRows(api, "Contact", [BEHIND_CONTACT], names), columns: r.columns, parentField: "AccountId", parentId: IDS.account });
      assert.deepEqual(again.include, [BEHIND_CONTACT]);
      assert.deepEqual(again.left, []);
      assert.equal(sent(log).length, 0, "the check sends nothing");
    });
    // a change to a field that is not shown (the stamp differs, no shown value does): said in those words
    const cols = [{ key: "Title", label: "Title", dotted: false, field: { type: "string" } }];
    const v = judgeEdited({ ids: [CONTACT(1)], rows: new Map([[CONTACT(1), { Id: CONTACT(1), Title: "x", SystemModstamp: "1" }]]), fresh: new Map([[CONTACT(1).slice(0, 15), { Id: CONTACT(1), AccountId: IDS.account, Title: "x", SystemModstamp: "2" }]]), columns: cols, parentField: "AccountId", parentId: IDS.account });
    assert.match(v.left[0].text, /Another field or your org's automation changed it/);
    assert.match(leftOutSentence(1, 3), /1 of 3 edited rows was left out/);
    await assert.rejects(readEditedRows({ query: async () => { throw Object.assign(new Error("x"), { status: 400 }); } }, "Contact", [CONTACT(1)], ["Id"]), /nothing was reviewed/);
    await assert.rejects(readEditedRows({}, "Contact", ["bad id"], ["Id"]), /not a Salesforce Id/);
    await assert.rejects(readEditedRows({}, "Contact", [CONTACT(1)], ["Id; DROP"]), /plain API name/);
    // more than 100 edited rows are read in chunks
    await withOrg(async (api, log) => {
      const many = Array.from({ length: 150 }, (_, i) => CONTACT(100 + i));
      const got = await readEditedRows(api, "Contact", many, ["Id", "SystemModstamp"]);
      assert.equal(got.size, 150);
      assert.equal(log.filter((l) => /WHERE Id IN/.test(l.url)).length, 2);
    });
  });

  await test("related-edit: the page's own labels (column label, shared labels, name column) and the review order and keyboard in the editor", async () => {
    await withOrg(async (api) => {
      const r = await openList(api, IDS.account, "Contacts");
      assert.equal(r.columns.find((c) => c.key === "Phone").label, "Phone", "the list's label, not the field's (Business Phone)");
      assert.equal(r.describe.fields.find((f) => f.name === "Phone").label, "Business Phone");
      const plan = await planUpdate(api, { object: "Contact", changes: [{ id: BEHIND_CONTACT, values: { Phone: "+1 555 0000" } }] });
      const byId = new Map([[BEHIND_CONTACT, { ...r.records.find((x) => x.Id === BEHIND_CONTACT), Phone: "+1 555 0001" }]]);
      const w = changedSinceAll(plan, byId, (n) => r.columns.find((c) => c.key === n)?.label);
      assert.match(w.text, /: Phone \(this page showed/, "the grid's label");
      assert.ok(!/Business Phone/.test(w.text));
      assert.equal(showsNameColumn(r.columns, r.describe.fields), true);
      assert.equal(showsNameColumn(r.columns.filter((c) => c.key !== "Name"), r.describe.fields), false);
      assert.equal(sharedLabels([{ label: "Title" }, { label: "Title" }, { label: "Email" }]).has("Title"), true);
      assert.equal(sharedLabels([{ label: "Title" }, { label: "Email" }]).size, 0);
      const added = buildColumns(r.got.info, r.describe.fields, { extra: ["Department"], parentField: "AccountId" });
      assert.deepEqual(added.filter((c) => c.added).map((c) => c.key), ["Department"], "only an added column can be removed");
    });
    const edit = code(read(ext("tools/related-edit/related-edit-edit.js")));
    assert.ok(edit.indexOf("readEditedRows(") < edit.indexOf("planUpdate(s.api"), "the rows are checked before the plan is made");
    assert.match(edit, /e\.target\.tagName === "SELECT"/, "Enter in a picklist applies the value");
    assert.match(edit, /status = \[leftLine, warn\.text/, "the left-out sentence is in the status");
    const page = code(read(ext("tools/related-edit/related-edit.js")));
    assert.match(page, /"aria-label": `Remove column \$\{c\.label\}`/);
    assert.match(page, /c\.added \?/, "only added columns have the control");
    assert.match(page, /pendingInColumn\(c\.key\)/, "a column with waiting changes is not removed");
  });
}

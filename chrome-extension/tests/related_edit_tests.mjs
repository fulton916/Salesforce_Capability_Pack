// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Offline tests for "Edit a related list" (issue 276; copy a value from the parent: issue 330). Called from run_tests.mjs with its shared `test`
// function. Uses the made-up org of the page's demo (it takes saves in memory); nothing here touches a real org.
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
import { sameValue } from "../shared/org-write.js";
import { picklistChoices } from "../shared/field-edit-logic.js";
import { readParentValues, readOwner } from "../tools/related-edit/related-edit-read.js";
import {
  compoundUnits, buildCandidates, judgeCandidates, parentNames, planRow, summarize, previewLines, fillButtonText, filledSentences, groupRefused, codeLabel, oneLine, LINK_WHY, RECORD_TYPE_WHY, MAP_POSITION_WHY,
} from "../tools/related-edit/related-edit-copy-logic.js";
import { createEditor } from "../tools/related-edit/related-edit-edit.js";
import { createCopier } from "../tools/related-edit/related-edit-copy.js";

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
    assert.deepEqual(files.sort(), ["related-edit-copy-logic.js", "related-edit-copy.js", "related-edit-demo.js", "related-edit-edit.js", "related-edit-logic.js", "related-edit-read.js", "related-edit.js"]);
    const WRITE = /planUpdate|planCreate|savePlan|mountChangePanel|org-write|change-panel|composite|\bmethod\b|"PATCH"|"POST"|"PUT"|"DELETE"|fetch\s*\(|XMLHttpRequest|sendBeacon/;
    for (const f of ["related-edit-read.js", "related-edit-logic.js", "related-edit-copy-logic.js"]) { const s = code(read(path.join(dir, f))); assert.ok(!WRITE.test(s), `${f} has no write call: ${(WRITE.exec(s) || [])[0]}`); }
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
    assert.deepEqual(read(path.join(dir, "related-edit-copy.js")).match(/^import .*org-write.*$/gm), ['import { sameValue } from "../../shared/org-write.js";'], "the copy box only borrows the comparison: what it makes are waiting changes");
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

  // ---------- copy a value from the parent record (issue 330) ----------
  const describesOf = async (api, ...names) => Promise.all(names.map(async (n) => (await api.describe(n)).fields));
  const namesOfAll = (r) => new Set([...r.items.flatMap((i) => [...i.parts.map((p) => p.dst.name), ...i.legacy.map((l) => l.text.name), i.to.name]), ...r.refused.flatMap((x) => x.names)]);
  const orgFetch = async (fetchImpl, body) => {
    const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", base: "http://127.0.0.1:1/sf", fetchImpl });
    return body(api);
  };

  await test("related-edit copy: what Account -> Contact offers, and every other contact field is listed with a reason (State and Country picklists on)", async () => {
    await withOrg(async (api) => {
      const [parentFields, childFields] = await describesOf(api, "Account", "Contact");
      const r = buildCandidates({ parentFields, childFields, linkField: "AccountId", parentName: "Account", childName: "Contact" });
      assert.deepEqual(r.items.filter((i) => i.kind === "address").map((i) => i.label), ["Billing address \u2192 Mailing address", "Billing address \u2192 Other address", "Shipping address \u2192 Mailing address", "Shipping address \u2192 Other address"]);
      assert.deepEqual(r.items.filter((i) => i.kind === "owner").map((i) => i.label), ["Owner \u2192 Owner"]);
      assert.deepEqual(r.items.filter((i) => i.kind === "field").map((i) => i.to.name).sort(), ["Description", "Fax", "Nickname__c", "Phone", "Tier__c"]);
      const mail = r.items[0];
      assert.deepEqual(mail.parts.map((p) => p.dst.name), ["MailingStreet", "MailingCity", "MailingPostalCode", "MailingStateCode", "MailingCountryCode"], "the codes, not the text; no map position");
      assert.deepEqual(mail.legacy.map((l) => l.text.name), ["MailingState", "MailingCountry"]);
      const why = (name) => r.refused.find((x) => x.names.includes(name))?.why;
      assert.equal(why("AccountId"), LINK_WHY);
      assert.equal(why("RecordTypeId"), RECORD_TYPE_WHY);
      assert.match(why("Region_Code__c"), /permission|does not allow/, "read only for this person");
      assert.match(why("Level__c"), /different kind of field/);
      assert.match(r.refused.find((x) => x.names.includes("Level__c")).label, /Level \(picklist here, text on Account\)/);
      assert.match(why("Title"), /Account has no field with this API name/);
      assert.match(why("Name"), /several parts/);
      assert.equal(why("MailingLatitude"), MAP_POSITION_WHY);
      assert.match(why("SystemModstamp"), /Filled in by Salesforce/);
      const covered = namesOfAll(r);
      assert.deepEqual(childFields.map((f) => f.name).filter((n) => !covered.has(n) && !compoundUnits(childFields).some((u) => u.name === n || Object.values(u.parts).some((p) => p.name === n))), [], "every field is offered or listed");
      assert.ok(groupRefused(r.refused).length < r.refused.length, "grouped by reason");
      assert.equal(groupRefused(r.refused).reduce((n, [, l]) => n + l.length, 0), r.refused.length, "no reason drops a field: no cap");
      // a related list whose link field has a match on the parent: copying it would move the record
      const self = buildCandidates({ parentFields: childFields, childFields, linkField: "ReportsToId", parentName: "Contact", childName: "Contact" });
      assert.equal(self.refused.find((x) => x.names.includes("ReportsToId")).why, LINK_WHY);
      assert.ok(self.items.some((i) => i.label === "Mailing address \u2192 Other address"), "any other parent offers the addresses it has");
    });
  });

  await test("related-edit copy: what the parent's values rule out (empty address, state text with no code, too long, queue or inactive owner, required, failed check)", async () => {
    await withOrg(async (api) => {
      const [parentFields, childFields] = await describesOf(api, "Account", "Contact");
      const c = buildCandidates({ parentFields, childFields, linkField: "AccountId", parentName: "Account", childName: "Contact" });
      const names = parentNames(c.items);
      const big = await readParentValues(api, "Account", IDS.big, names);
      const objectOf = (id) => ({ "005": "User", "00G": "Group" })[String(id).slice(0, 3)];
      const ctx = { parentName: "Account", childName: "Contact", objectOf, owner: await readOwner(api, big.OwnerId, "Contact") };
      const j = judgeCandidates(c, big, ctx), whyOf = (label) => j.refused.find((x) => x.label === label)?.why || "";
      assert.match(whyOf("Billing address \u2192 Mailing address"), /completely empty/);
      assert.match(whyOf("Shipping address \u2192 Mailing address"), /state written as text \("Yorks"\) but no state code/);
      assert.match(whyOf("Owner"), /owner of Account is a queue, and Contact records cannot be owned by a queue/);
      assert.ok(j.offered.some((i) => i.to.name === "Fax" && i.empty), "an empty value can be copied, and the item says it is empty");
      const acme = await readParentValues(api, "Account", IDS.account, names);
      const owner = await readOwner(api, acme.OwnerId, "Contact");
      assert.deepEqual(owner, { name: "Alex Admin", active: true, queueOk: null });
      const ok = judgeCandidates(c, acme, { ...ctx, owner });
      assert.ok(ok.offered.some((i) => i.kind === "owner"));
      assert.match(ok.refused.find((x) => x.label === "Nickname").why, /longer than the 10 characters/);
      assert.ok(!ok.offered.some((i) => i.to.name === "Nickname__c"));
      assert.match(judgeCandidates(c, acme, { ...ctx, owner: { ...owner, active: false } }).refused.find((x) => x.label === "Owner").why, /inactive user/);
      assert.match(judgeCandidates(c, acme, { ...ctx, owner: { ...owner, active: null } }).refused.find((x) => x.label === "Owner").why, /could not be checked.*read failed/);
      // a queue: only when the child may be owned by one, and this queue for this object; an unread check is never a yes
      const queueable = { ...c, items: c.items.map((i) => (i.kind === "owner" ? { ...i, to: { ...i.to, referenceTo: ["Group", "User"] } } : i)) };
      const q = { ...acme, OwnerId: "00G000000000001AAA" };
      assert.ok(judgeCandidates(queueable, q, { ...ctx, owner: { queueOk: true } }).offered.some((i) => i.kind === "owner"));
      assert.match(judgeCandidates(queueable, q, { ...ctx, owner: { queueOk: false } }).refused.find((x) => x.label === "Owner").why, /not set up to own/);
      assert.match(judgeCandidates(queueable, q, { ...ctx, owner: { queueOk: null } }).refused.find((x) => x.label === "Owner").why, /could not be checked/);
      // parts of an address: a code that cannot be chosen, a part that is too long, a read-only part, a part the parent does not have
      const address = (over) => judgeCandidates(c, { ...acme, ...over }, { ...ctx, owner }).refused.find((x) => x.label === "Billing address \u2192 Mailing address")?.why || "";
      assert.match(address({ BillingStateCode: "ZZ" }), /state code "ZZ" is not a value that can be chosen/);
      assert.match(address({ BillingStateCode: "ON" }), /state code "ON"/, "a state of another country");
      assert.match(address({ BillingCity: "x".repeat(41) }), /longer than the 40 characters/);
      const locked = childFields.map((f) => (f.name === "MailingCity" ? { ...f, updateable: false } : f));
      const half = buildCandidates({ parentFields, childFields: locked, linkField: "AccountId", parentName: "Account", childName: "Contact" });
      assert.ok(!half.items.some((i) => i.to.name === "MailingAddress"), "never half an address");
      assert.match(half.refused.find((x) => x.label === "Billing address \u2192 Mailing address").why, /Mailing City cannot be changed here/);
      const noZip = buildCandidates({ parentFields: parentFields.filter((f) => f.name !== "BillingPostalCode"), childFields, linkField: "AccountId", parentName: "Account", childName: "Contact" });
      assert.match(noZip.refused.find((x) => x.label === "Billing address \u2192 Mailing address").why, /Account's Billing address has no postal code/);
      // single fields: empty onto a required field; decimals the child cannot hold; a lookup to a kind of record the child cannot point to
      const one = (to, from, value, more = {}) => judgeCandidates({ items: [{ id: "f", kind: "field", label: "X", from: { name: "X", label: "X", ...from }, to: { name: "X", label: "X", ...to }, parts: [{ role: "", src: { name: "X", ...from }, dst: { name: "X", label: "X", ...to } }], legacy: [] }], refused: [] }, { X: value }, { ...ctx, ...more });
      assert.match(one({ type: "string", nillable: false }, { type: "string" }, null).refused[0].why, /required, and it is empty on Account/);
      assert.match(one({ type: "currency", precision: 10, scale: 0 }, { type: "currency" }, 1.5).refused[0].why, /does not fit/);
      assert.match(one({ type: "reference", referenceTo: ["Contact"] }, { type: "reference", referenceTo: ["Contact", "User"] }, "005000000000001AAA").refused[0].why, /cannot point to/);
      assert.equal(one({ type: "boolean" }, { type: "boolean" }, false).offered[0].empty, false, "No is a value");
    });
    await assert.rejects(readParentValues({ query: async () => { throw Object.assign(new Error("x"), { status: 400 }); } }, "Account", IDS.account, ["Phone"]), /nothing can be copied/);
    await assert.rejects(readParentValues({ query: async () => ({ records: [] }) }, "Account", IDS.account, ["Phone"]), /no record to copy from/);
    assert.deepEqual(await readOwner({ query: async () => { throw Object.assign(new Error("x"), { status: 400 }); } }, "00G000000000001AAA", "Case"), { name: null, active: null, queueOk: null });
    await assert.rejects(readOwner({ query: async () => { throw Object.assign(new Error("x"), { status: 401 }); } }, IDS.user, "Contact"), (e) => e.status === 401);
  });

  /** The Billing -> Mailing item of an account, ready for planRow, and a row runner. */
  async function billingItem(api, account = IDS.account, over = {}, label = "Billing address \u2192 Mailing address") {
    const [parentFields, childFields] = await describesOf(api, "Account", "Contact");
    const c = buildCandidates({ parentFields, childFields, linkField: "AccountId", parentName: "Account", childName: "Contact" });
    const parent = { ...(await readParentValues(api, "Account", account, parentNames(c.items))), ...over };
    const item = judgeCandidates(c, parent, { parentName: "Account", childName: "Contact", objectOf: () => "User", owner: { active: true } }).offered.find((i) => i.label === label);
    const byName = new Map(childFields.map((f) => [f.name, f]));
    const run = (row, waiting = {}, values = null) => planRow(item, {
      stored: (n) => row[n] ?? null, pending: (n) => (n in waiting ? { value: waiting[n]?.value !== undefined ? waiting[n].value : waiting[n], fromCopy: !!waiting[n]?.fromCopy } : undefined),
      choices: (f, ctl) => (values ? values : picklistChoices(f, { fieldsByName: byName, controllerValue: ctl }).choices), same: sameValue,
    });
    return { item, parent, run };
  }
  const BILLED = { MailingStreet: "1 Harbor Way\r\nSuite 400", MailingCity: "Austin", MailingPostalCode: "73301", MailingStateCode: "TX", MailingCountryCode: "US", MailingState: "Texas", MailingCountry: "United States" };
  const setOf = (r) => Object.fromEntries(r.cells.map((c) => [c.field.name, c.value]));

  await test("related-edit copy: one row of an address: match (line breaks aside), empty, different, partly filled, waiting changes counted", async () => {
    await withOrg(async (api) => {
      const { run } = await billingItem(api);
      assert.deepEqual(run(BILLED), { status: "match", why: "", cells: [] }, "\\r\\n and \\n are the same street");
      const empty = run({});
      assert.equal(empty.status, "fill");
      assert.deepEqual(setOf(empty), { MailingStreet: "1 Harbor Way\nSuite 400", MailingCity: "Austin", MailingPostalCode: "73301", MailingStateCode: "TX", MailingCountryCode: "US" });
      assert.equal(run({ MailingCity: "Austin", MailingCountryCode: "US" }).status, "fill", "only gaps are filled");
      const other = run({ ...BILLED, MailingCity: "Dallas" });
      assert.equal(other.status, "replace");
      assert.deepEqual(setOf(other), { MailingCity: "Austin" }, "only cells that differ");
      const back = run(BILLED, { MailingCity: "Waco" });
      assert.equal(back.status, "remove", "the stored value is already right: only the waiting change goes, and that is not a filled row");
      assert.deepEqual([back.cells[0].drop, back.cells[0].typed], [true, true]);
      assert.equal(run(BILLED, { MailingCity: { value: "Waco", fromCopy: true } }).cells[0].typed, false, "what an earlier copy made was not typed");
      const over = run({ ...BILLED, MailingCity: "Dallas" }, { MailingCity: "Waco" });
      assert.deepEqual([over.status, over.cells[0].drop, over.cells[0].typed], ["replace", false, true], "a typed value replaced by the parent's");
      assert.equal(run({ ...BILLED, MailingCity: "Dallas" }, { MailingCity: "Austin" }).status, "match");
      assert.equal(oneLine(["1 A St\r\nB", "", "Austin"]), "1 A St, B, Austin");
      assert.equal(oneLine([null, ""]), "(empty)");
    });
  });

  await test("related-edit copy: state and country codes: emptying, left over state text, a country change under the same state code, a typed state text", async () => {
    await withOrg(async (api) => {
      const noState = await billingItem(api, IDS.account, {}, "Shipping address \u2192 Mailing address"); // Sydney, AU, no state
      const had = noState.run(BILLED);
      assert.equal(had.status, "replace");
      assert.equal(setOf(had).MailingStateCode, null, "the state is emptied");
      assert.equal(setOf(had).MailingCountryCode, "AU");
      assert.ok(!("MailingState" in setOf(had)), "emptying the code empties the text in Salesforce, so the text is not sent");
      // a state typed as text with no code: the code is already empty, so the text is emptied itself
      const left = noState.run({ MailingCountryCode: "US", MailingCountry: "United States", MailingState: "Tex." });
      assert.equal(left.status, "replace");
      assert.equal(setOf(left).MailingState, null);
      // the same code means another state in another country: Salesforce would empty it when only the country is sent
      const wa = await billingItem(api, IDS.account, { BillingCountryCode: "US", BillingStateCode: "WA" });
      const au = wa.run({ MailingCountryCode: "AU", MailingStateCode: "WA" });
      assert.equal(au.status, "skip");
      assert.match(au.why, /state code \(WA\) stays the same.*Change Mailing Country Code on this row, save, then copy again/);
      assert.match(au.why, /no Mailing Country Code column, add it first with "Add a column", saving any waiting changes before that/);
      assert.deepEqual(au.cells, [], "never half an address");
      assert.equal(wa.run({ MailingCountryCode: "US", MailingStateCode: "WA" }).status, "fill");
      assert.equal(wa.run({ MailingCountryCode: "AU", MailingStateCode: "NSW" }).status, "replace");
      // a waiting change the person typed on the state TEXT would clash with the code; one an earlier copy made is taken back
      const tx = await billingItem(api);
      const typed = tx.run({}, { MailingState: "Texas" });
      assert.equal(typed.status, "skip");
      assert.match(typed.why, /waiting change to Mailing State\/Province.*Undo it first/);
      const mine = tx.run({ MailingState: "Tex.", MailingCountryCode: "US" }, { MailingState: { value: null, fromCopy: true } });
      assert.equal(mine.status, "fill", "with its text waiting to be emptied, the row would hold nothing there");
      assert.equal(mine.cells.find((c) => c.field.name === "MailingState").drop, true);
      // the STORED code decides what is left over: a waiting "empty the code" already empties the text in Salesforce
      const again = noState.run({ ...BILLED, MailingStateCode: "CO", MailingState: "Colorado" }, { MailingStreet: { value: "20 Dock Road", fromCopy: true }, MailingCity: { value: "Sydney", fromCopy: true }, MailingPostalCode: { value: "2000", fromCopy: true }, MailingCountryCode: { value: "AU", fromCopy: true }, MailingStateCode: { value: null, fromCopy: true } });
      assert.deepEqual(again, { status: "match", why: "", cells: [] }, "the same copy twice adds nothing");
      // a text with no code is replaced by the new code's name, so it counts as replaced, not as a gap
      const gaps = { ...BILLED, MailingStateCode: null };
      assert.equal(tx.run({ ...gaps, MailingState: "Ohio" }).status, "replace");
      assert.equal(tx.run({ ...gaps, MailingState: " texas " }).status, "fill", "it already is the name the code gives");
      assert.equal(tx.run({ ...gaps, MailingState: null }).status, "fill");
      const noCodes = { ...gaps, MailingCountryCode: null, MailingState: null };
      assert.equal(tx.run({ ...noCodes, MailingCountry: "USA" }).status, "replace", "the country the same way");
      assert.equal(tx.run({ ...noCodes, MailingCountry: "united states" }).status, "fill");
    });
  });

  await test("related-edit copy: without State and Country picklists the text fields are set, and there are no codes", async () => {
    await withOrg(async () => {
      await orgFetch(makeDemoFetch({ statePicklists: false }), async (api) => {
        const { item, run } = await billingItem(api);
        assert.deepEqual(item.parts.map((p) => p.dst.name), ["MailingStreet", "MailingCity", "MailingPostalCode", "MailingState", "MailingCountry"]);
        assert.deepEqual(item.legacy, []);
        assert.equal(setOf(run({})).MailingState, "Texas");
        assert.equal(setOf(run({})).MailingCountry, "United States");
        assert.equal(run(BILLED).status, "match");
        const { run: toEmpty } = await billingItem(api, IDS.account, { BillingState: null });
        assert.equal(setOf(toEmpty(BILLED)).MailingState, null, "an empty part is emptied");
      });
    });
  });

  await test("related-edit copy: a picklist a row cannot take is skipped with the reason; a lookup, an empty value and the counts' words", async () => {
    await withOrg(async (api) => {
      const { run } = await billingItem(api, IDS.account, {}, "Tier \u2192 Tier");
      assert.equal(run({}, {}, [{ value: "Gold" }]).status, "fill");
      const no = run({ Tier__c: "Silver" }, {}, [{ value: "Silver" }, { value: "Bronze" }]);
      assert.equal(no.status, "skip");
      assert.match(no.why, /Tier does not allow "Gold" for this row's record type/);
      assert.equal(run({ Tier__c: "Gold" }, {}, []).status, "match", "what a row already holds is no change");
      const { run: fax } = await billingItem(api, IDS.account, {}, "Fax \u2192 Fax");
      assert.equal(fax({ Fax: "+1" }).status, "replace");
      assert.equal(setOf(fax({ Fax: "+1" })).Fax, null);
      assert.equal(fax({}).status, "match");
    });
    const sum = summarize([{ status: "replace" }, { status: "fill" }, { status: "match" }, { status: "skip", name: "Pat", why: "because" }]);
    assert.deepEqual([sum.ticked, sum.toFill], [4, 2]);
    assert.deepEqual(previewLines(sum), ["1 holds something different: it will be replaced.", "1 is empty or has gaps: it will be filled.", "1 already matches (no change).", "1 will be skipped."]);
    assert.match(previewLines(sum, { empty: true })[0], /value that will be REMOVED/);
    // "it" or "they" goes with the count, and with no rows nothing "will be" done
    const counted = (n) => previewLines(summarize(["replace", "fill"].flatMap((status) => Array.from({ length: n }, () => ({ status }))))).slice(0, 2);
    assert.deepEqual(counted(5), ["5 hold something different: they will be replaced.", "5 are empty or have gaps: they will be filled."]);
    assert.deepEqual(counted(0), ["0 hold something different.", "0 are empty or have gaps."]);
    assert.equal(fillButtonText(sum), "Fill 2 rows");
    assert.equal(fillButtonText(sum, { empty: true, label: "Fax" }), "Empty Fax in 2 rows");
    const said = filledSentences(sum, { what: "Fax \u2192 Fax", parentName: "Acme" });
    assert.match(said[0], /^Filled 2 of 4 ticked rows from Acme/);
    assert.match(said[2], /1 of 4 skipped: Pat \(because\)/);
    // only removals: not counted as filled, and the typed change is named
    const only = summarize([{ status: "remove", name: "Maria", cells: [{ drop: true, typed: true }] }]);
    assert.deepEqual([only.toFill, only.remove.length, only.typed], [0, 1, 1]);
    assert.equal(fillButtonText(only), "Remove waiting changes in 1 row");
    assert.ok(previewLines(only).includes("1 needs no filling: only a waiting change is removed, because Salesforce already holds what would be copied."));
    assert.ok(previewLines(only).includes("1 change you typed will be replaced or removed (listed below)."));
    const gone = filledSentences(only, { what: "X", parentName: "Acme", typed: [{ name: "Maria", label: "Mailing City", was: "Waco", now: "Austin", removed: true }] });
    assert.match(gone[0], /^Filled 0 of 1 ticked row from Acme \(X\): only waiting changes were removed/);
    assert.ok(!/Review and save/.test(gone[0]));
    assert.match(gone.join(" "), /1 change you typed was replaced or removed\. Maria, Mailing City: your change to "Waco" is removed \(Salesforce already has "Austin"\)\./);
  });

  await test("related-edit copy: a state code is named by its country (the same code is a state in two countries)", () => {
    const country = { name: "MailingCountryCode", type: "picklist", picklistValues: [{ value: "US", label: "United States", active: true }, { value: "AU", label: "Australia", active: true }] };
    const state = { name: "MailingStateCode", type: "picklist", controllerName: "MailingCountryCode", picklistValues: [{ value: "WA", label: "Washington", active: true, validFor: "gA==" }, { value: "WA", label: "Western Australia", active: true, validFor: "QA==" }] };
    assert.equal(codeLabel(state, "WA", country, "AU"), "Western Australia");
    assert.equal(codeLabel(state, "WA", country, "US"), "Washington");
    const col = { key: "MailingStateCode", field: state, controlling: country };
    assert.equal(cellText(col, { MailingStateCode: "WA", MailingCountryCode: "AU" }).text, "Western Australia");
    assert.equal(cellText(col, { MailingStateCode: "WA" }).text, "WA", "when the country is not known the code itself is shown, not a guess");
    const built = buildColumns({ displayColumns: [{ fieldApiName: "MailingStateCode", label: "State" }] }, [country, { ...state, updateable: true }], {});
    assert.equal(built[0].controlling.name, "MailingCountryCode");
  });

  // ---------- the flow: the real editor and the real copy box on a stand-in page ----------
  class TextNode { constructor(t) { this.text = String(t); } get textContent() { return this.text; } }
  class El {
    constructor(tag) {
      Object.assign(this, { tagName: tag.toUpperCase(), attrs: new Map(), kids: [], on: {}, value: "", className: "", dataset: {}, validity: {}, checked: false, indeterminate: false, parent: null, isConnected: false, inert: false });
      const names = () => new Set(this.className.split(" ").filter(Boolean)), put = (s) => { this.className = [...s].join(" "); };
      this.classList = { add: (c) => put(names().add(c)), remove: (c) => { const s = names(); s.delete(c); put(s); }, toggle: (c, on) => { const s = names(); if (on ?? !s.has(c)) s.add(c); else s.delete(c); put(s); }, contains: (c) => names().has(c) };
    }
    setAttribute(k, v) { this.attrs.set(k, String(v)); if (k === "id") this.id = String(v); if (k === "value") this.value = String(v); if (k.startsWith("data-")) this.dataset[k.slice(5)] = String(v); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    removeAttribute(k) { this.attrs.delete(k); }
    get hidden() { return this.attrs.has("hidden"); } set hidden(v) { if (v) this.attrs.set("hidden", ""); else this.attrs.delete("hidden"); }
    get disabled() { return this.attrs.has("disabled"); } set disabled(v) { if (v) this.attrs.set("disabled", ""); else this.attrs.delete("disabled"); }
    append(...k) { for (const c of k) { const n = c instanceof El || c instanceof TextNode ? c : new TextNode(c); n.parent = this; this.kids.push(n); } }
    replaceChildren(...k) { this.kids = []; this.append(...k); } // like a real page: a null child becomes the text "null"
    get firstChild() { return this.kids[0] ?? null; }
    get textContent() { return this.kids.map((k) => k.textContent).join(""); }
    set textContent(v) { this.kids = [new TextNode(v)]; }
    addEventListener(t, f) { (this.on[t] ||= []).push(f); }
    fire(t) { for (const f of this.on[t] || []) f({ key: "", preventDefault() {}, target: this }); }
    click() { if (!this.disabled) this.fire("click"); }
    closest(sel) { let n = this; while (n && n.tagName !== sel.toUpperCase()) n = n.parent; return n || null; }
    // sizes a real page measures: the tick cell 36 wide, the name cell 110, the rest 50; the header row 37 high
    get offsetWidth() { return this.classList.contains("tick") ? 36 : this.classList.contains("c0") ? 110 : this.classList.contains("rec") ? 200 : 50; }
    get offsetHeight() { return 37; }
    get style() { this._style ||= { props: new Map(), setProperty(k, v) { this.props.set(k, v); } }; return this._style; }
    querySelector() { return null; }
    after() {}
    focus() {} scrollIntoView() {} remove() {}
  }
  const walk = (n, out = []) => { out.push(n); if (n.kids) n.kids.forEach((k) => walk(k, out)); return out; };
  const waitFor = async (f, what = "", ms = 3000) => { const end = Date.now() + ms; while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 2)); assert.ok(f(), `waited too long ${what}`); };
  const settle = () => new Promise((r) => setTimeout(r, 40));

  /** The page as related-edit.js puts it together, for the Contacts of the demo account. `rowsShown`: how many of its rows are in the table.
   *  `block(url)`: return true to make that read fail. */
  async function onPage(body, { rowsShown = 5, statePicklists = true, block = () => false, extra = [], fresh = () => {} } = {}) {
    const saved = Object.fromEntries(["location", "document", "addEventListener", "chrome"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
    const store = { on: true }, listeners = new Set(), ids = new Map();
    let head = null;
    const $ = (sel) => { if (!ids.has(sel)) { const n = new El("div"); n.id = sel.slice(1); ids.set(sel, n); } return ids.get(sel); };
    const el = (tag, attrs = {}, ...children) => {
      const n = new El(tag);
      for (const [k, v] of Object.entries(attrs)) { if (v === undefined || v === null || v === false) continue; if (k === "class") n.className = v; else if (k === "text") n.textContent = v; else n.setAttribute(k, v === true ? "" : v); }
      n.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
      return n;
    };
    const all = () => [...ids.values()].flatMap((n) => walk(n));
    put("location", { origin: "http://127.0.0.1:1", search: "" });
    put("document", { activeElement: null, body: null, getElementById: (id) => all().find((n) => n.id === id) || null, querySelector: () => null, createElement: (t) => new El(t), createTextNode: (t) => new TextNode(t) });
    put("addEventListener", () => {});
    put("chrome", { storage: { onChanged: { addListener: (f) => listeners.add(f), removeListener: (f) => listeners.delete(f) } } });
    useDevStorage({ get: async () => ({ allowChanges: store.on }) });
    const log = [], demo = makeDemoFetch({ statePicklists });
    const fetchImpl = async (url, init) => {
      const u = decodeURIComponent(String(url));
      log.push({ url: u, init });
      if (!init?.body && block(u)) return { ok: false, status: 500, text: async () => JSON.stringify([{ message: "blocked in the test", errorCode: "UNKNOWN_EXCEPTION" }]) };
      const res = await demo(url, init);
      if (init?.body || !/FROM\+Contact\+WHERE\+Id\+IN|FROM Contact WHERE Id IN/.test(u)) return res;
      const answer = JSON.parse(await res.text()); // `fresh(record)`: what the read before a copy finds on a row
      answer.records?.forEach(fresh);
      return { ok: res.ok, status: res.status, text: async () => JSON.stringify(answer) };
    };
    const api = new SfApi({ apiHost: "demo.invalid", sessionId: "demo", base: "http://127.0.0.1:1/sf", fetchImpl });
    try {
      const got = await openList(api, IDS.account, "Contacts", extra);
      const shown = got.records.slice(0, rowsShown);
      const state = { api, parent: got.parent, entry: got.entry, info: got.got.info, describe: got.describe, columns: got.columns, extra: [...extra], rows: shown, byId: new Map(shown.map((r) => [r.Id, r])), names: new Map(), token: {}, object: "Contact", parentField: "AccountId" };
      let copier = null, boxes = [];
      const editor = createEditor({ el, $, getState: () => state, rerender: async () => { await editor.prepare("list", state.describe); render(); }, reload: async () => true, onPending: () => copier?.refresh(), locale: "en-US", timeZone: "UTC" });
      const render = () => {
        head = copier.tickHead();
        editor.resetCells();
        const ticks = [];
        const trs = state.rows.map((r) => {
          const tr = el("tr"), th = el("th"), tick = head ? copier.tickCell(r) : null;
          if (tick) { tr.append(tick); ticks.push(walk(tick).find((n) => n.tagName === "INPUT")); }
          tr.append(th); editor.rowHead(th, r);
          for (const c of state.columns) { const td = el("td"); tr.append(td); editor.cell(td, r, c); }
          return tr;
        });
        boxes = ticks;
        $("#gridBody").replaceChildren(...trs);
        editor.afterRender(); copier.draw();
      };
      copier = createCopier({ el, $, getState: () => state, editor, redraw: () => render(), locale: "en-US", timeZone: "UTC" });
      await editor.init();
      await editor.prepare("list", state.describe);
      render();
      const find = (pred) => walk($("#copyBody")).find(pred);
      const page = {
        api, state, editor, $, log, boxes: () => boxes, head: () => head, find,
        /** Types a new value into one cell, the way a person does. */
        type: (name, column, value) => {
          const i = state.rows.findIndex((r) => r.Name === name), c = state.columns.findIndex((x) => x.key === column);
          assert.ok(i >= 0 && c >= 0, `${name} has a ${column} cell`);
          const td = $("#gridBody").kids[i].kids[2 + c];
          walk(td).find((n) => n.tagName === "BUTTON" && n.className.startsWith("cbtn")).click();
          walk(td).find((n) => n.tagName === "INPUT").value = value;
          walk(td).find((n) => n.tagName === "BUTTON" && n.textContent === "Set value").click();
        },
        text: () => $("#copyBody").textContent, redraw: () => render(),
        tick: (name, on = true) => { const i = state.rows.findIndex((r) => r.Name === name); boxes[i].checked = on; boxes[i].fire("change"); },
        open: async () => { $("#copyOpen").click(); await waitFor(() => find((n) => n.tagName === "SELECT" || n.className === "error"), "for the box"); },
        options: () => walk($("#copyBody")).filter((n) => n.tagName === "OPTION" && n.getAttribute("value")).map((n) => n.textContent),
        choose: async (label) => {
          const select = find((n) => n.tagName === "SELECT"), option = walk(select).find((n) => n.tagName === "OPTION" && n.textContent === label);
          assert.ok(option, `"${label}" is offered: ${page.options().join(" / ")}`);
          select.value = option.value; select.fire("change");
          await waitFor(() => !/Reading what the rows hold/.test($("#copyBody").textContent), "for the rows");
        },
        fillButton: () => find((n) => n.tagName === "BUTTON" && /^(Fill|Empty|Remove waiting) /.test(n.textContent)),
        fill: async () => { page.fillButton().click(); await settle(); },
        waiting: () => walk($("#pendingList")).filter((n) => n.tagName === "LI").map((n) => n.kids[0].textContent),
        waitingRows: () => [...new Set(page.waiting().map((t) => t.split(" \u00b7 ")[0]))].sort(),
        switchOff: async () => { store.on = false; for (const f of listeners) f({ allowChanges: { newValue: false } }, "local"); await settle(); },
        /** Someone else saves a value in Salesforce, behind the page. */
        elsewhere: async (id, values) => { const plan = await planUpdate(api, { object: "Contact", changes: [{ id, values }] }); const r = await savePlan(plan, { count: "1" }); assert.equal(r.rows[0].status, "saved"); },
      };
      return await body(page);
    } finally {
      useDevStorage(null);
      for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
    }
  }
  // By last name the first five contacts of the demo account are: Maria Example, Kim Kowalski, Lee Locked, Nia North, Omar Oak.
  const BILL = "Billing address \u2192 Mailing address";

  for (const statePicklists of [true, false]) {
    await test(`related-edit copy, the page (State and Country picklists ${statePicklists ? "on" : "off"}): 3 of 5 ticked, only those 3 get waiting changes; stamps kept; undo and discard put them back`, async () => {
      await onPage(async (page) => {
        assert.equal(page.boxes().length, 5);
        assert.equal(page.$("#copyBox").hidden, false);
        for (const n of ["Maria Example", "Kim Kowalski", "Omar Oak"]) page.tick(n);
        assert.equal(page.$("#tickCount").textContent, "3 of 5 rows ticked");
        await page.open();
        await page.choose(BILL);
        const preview = page.$("#copyBody").textContent;
        assert.match(preview, /On Example Trading Co \(Account\)/);
        assert.match(preview, /Of the 3 ticked rows/);
        assert.match(preview, /1 holds something different: it will be replaced\./, "Kim has another city");
        assert.match(preview, /1 is empty or has gaps: it will be filled\./, "Omar");
        assert.match(preview, /1 already matches \(no change\)\./, "Maria");
        assert.match(preview, /Kim Kowalski now has: 8 Pine Rd, Houston/);
        assert.equal(page.fillButton().textContent, "Fill 2 rows");
        assert.ok(!/null|undefined/.test(preview), "no part that is left out prints as a word (nothing is skipped here)");
        assert.equal(page.waiting().length, 0, "looking changes nothing");
        const before = page.state.rows.map((r) => ({ ...r }));
        const moved = [], box = page.$("#editStatus");
        Object.assign(box, { isConnected: true, focus: (o) => moved.push(["focus", o]), scrollIntoView: (o) => moved.push(["scroll", o]) });
        await page.fill();
        assert.deepEqual(moved, [["focus", { preventScroll: true }], ["scroll", { block: "nearest" }]], "the status box is focused and then scrolled to: focus() alone leaves it behind the sticky header");
        assert.deepEqual(page.waitingRows(), ["Kim Kowalski", "Omar Oak"], "Maria already matched; nobody unticked");
        assert.match(page.$("#editStatus").textContent, /Filled 2 of 3 ticked rows from Example Trading Co/);
        const added = statePicklists ? ["MailingStreet", "MailingCity", "MailingPostalCode", "MailingStateCode", "MailingCountryCode"] : ["MailingStreet", "MailingCity", "MailingPostalCode", "MailingState", "MailingCountry"];
        for (const n of added) assert.ok(page.state.columns.some((c) => c.key === n && c.added), `${n} is now a column`);
        assert.deepEqual(page.state.extra.slice(0, 5), added);
        for (const [i, r] of page.state.rows.entries()) {
          assert.equal(r.SystemModstamp, before[i].SystemModstamp, "the stamp the page read is kept");
          for (const k of Object.keys(before[i])) assert.equal(r[k], before[i][k], `${k} keeps what the page read`);
        }
        assert.equal(page.$("#tickCount").textContent, "3 of 5 rows ticked", "ticks survive the redraw");
        assert.ok(page.boxes()[0].checked);
        assert.equal(sent(page.log).length, 0, "nothing is sent");
        assert.equal(page.log.filter((l) => /FROM Contact WHERE Id IN/.test(l.url)).length, 1, "one read of the rows");
        // per cell Undo, then Discard all, put every filled cell back
        const n = page.waiting().length;
        walk(page.$("#pendingList")).find((x) => x.tagName === "BUTTON" && x.textContent === "Undo").click();
        assert.equal(page.waiting().length, n - 1);
        page.$("#discardAll").click();
        assert.equal(page.waiting().length, 0);
        assert.equal(page.$("#pendingBox").hidden, true);
        // and a second copy onto the same columns works from the same box
        await page.choose(BILL);
        assert.equal(page.fillButton().textContent, "Fill 2 rows");
      }, { statePicklists });
    });
  }

  await test("related-edit copy, the page: owner and an empty value; tick all; Review still leaves out a row that someone else changed after the copy", async () => {
    await onPage(async (page) => {
      page.$("#tickAll").click();
      assert.equal(page.$("#tickCount").textContent, "9 of 9 rows ticked");
      await page.open();
      assert.ok(page.options().includes("Fax \u2192 Fax (empty on the Account)"));
      await page.choose("Fax \u2192 Fax (empty on the Account)");
      assert.match(page.$("#copyBody").textContent, /EMPTIES Fax on the rows that have a value/);
      assert.match(page.$("#copyBody").textContent, /value that will be REMOVED/);
      assert.equal(page.fillButton().textContent, "Empty Fax in 1 row");
      await page.choose("Owner \u2192 Owner");
      assert.match(page.$("#copyBody").textContent, /Alex Admin/);
      page.$("#tickNone").click();
      assert.equal(page.fillButton(), undefined, "no rows ticked, no Fill button");
      page.tick("Maria Example");
      assert.equal(page.fillButton().textContent, "Fill 1 row");
      await page.fill();
      assert.deepEqual(page.waiting(), ["Maria Example \u00b7 Owner ID: Sam Sample \u2192 Alex Admin (005000000002DEMOAA)"]);
      await page.elsewhere(CONTACT(1), { Title: "Changed by someone else" });
      page.$("#review").click();
      await waitFor(() => /left out/.test(page.$("#editStatus").textContent), "for the review check");
      assert.match(page.$("#editStatus").textContent, /1 of 1 edited row was left out because it changed in Salesforce/);
    }, { rowsShown: 9 });
  });

  await test("related-edit copy, the page: a row changed behind the page before the copy is skipped and says so", async () => {
    await onPage(async (page) => {
      await page.elsewhere(CONTACT(7), { Title: "Changed by someone else" }); // Omar
      page.tick("Omar Oak"); page.tick("Kim Kowalski");
      await page.open();
      await page.choose(BILL);
      assert.match(page.$("#copyBody").textContent, /Omar Oak: changed in Salesforce since this page read it: press Refresh to read the list again \(if changes are waiting, save them first/);
      assert.equal(page.fillButton().textContent, "Fill 1 row");
      await page.fill();
      assert.deepEqual(page.waitingRows(), ["Kim Kowalski"]);
      assert.match(page.$("#editStatus").textContent, /Filled 1 of 2 ticked rows/);
      assert.ok(page.editor.pendingInColumn("MailingCity"), "so the column is not removed while changes wait");
    });
  });

  await test("related-edit copy, the page: a read that fails is named, and no count or Fill button is built on it", async () => {
    const counted = (page) => /ticked row/.test(page.$("#copyBody").textContent) || !!page.fillButton();
    await onPage(async (page) => {
      page.tick("Maria Example");
      await page.open();
      assert.match(page.$("#copyBody").textContent, /Salesforce could not read this record's values, so nothing can be copied/);
      assert.equal(page.find((n) => n.tagName === "SELECT"), undefined);
      assert.ok(!counted(page));
    }, { block: (u) => /BillingStreet/.test(u) });
    await onPage(async (page) => {
      page.tick("Maria Example");
      await page.open();
      await page.choose(BILL);
      assert.match(page.$("#copyBody").textContent, /could not read what these rows hold now/);
      assert.ok(!counted(page) && !/already match/.test(page.$("#copyBody").textContent), "never shown as all matching");
    }, { block: (u) => /FROM\+?%?2?0?\s*Contact\s*WHERE\s*Id\s*IN/.test(u.replace(/\+/g, " ")) });
    await onPage(async (page) => {
      page.tick("Maria Example");
      await page.open();
      await page.choose("Tier \u2192 Tier");
      assert.match(page.$("#copyBody").textContent, /did not say which values Tier allows/);
      assert.ok(!counted(page));
    }, { block: (u) => /picklist-values\/\w+\/Tier__c/.test(u) });
    await onPage(async (page) => {
      await page.open();
      assert.ok(!page.options().includes("Owner \u2192 Owner"), "an owner that could not be checked is not offered");
      assert.ok(page.find((n) => n.className === "error" && /^Owner is not offered\. It could not be checked whether the owner of Account is an active user \(the read failed\)/.test(n.textContent)), "named in the open, not only in the folded list");
    }, { block: (u) => /FROM User WHERE Id = /.test(u.replace(/\+/g, " ")) });
  });

  await test("related-edit copy, the page: tick boxes and the box exist only while changes are on; switching off takes them away with the ticks", async () => {
    await onPage(async (page) => {
      page.tick("Maria Example"); page.tick("Kim Kowalski");
      await page.open();
      await page.choose(BILL);
      await page.switchOff();
      assert.equal(page.$("#copyBox").hidden, true);
      assert.equal(page.boxes().length, 0, "no tick column");
      assert.equal(page.$("#copyBody").textContent, "");
      assert.equal(page.waiting().length, 0);
    });
    assert.match(read(ext("tools/related-edit/related-edit.html")), /<section id="copyBox"[^>]*hidden>/, "hidden until the page knows changes are on");
  });

  const SHIP = "Shipping address \u2192 Mailing address"; // Sydney, no state
  await test("related-edit copy, the page: the same copy again has nothing to fill, also after one more row is ticked; Undo still puts things back", async () => {
    await onPage(async (page) => {
      page.tick("Sam Sample");
      await page.open();
      await page.choose(SHIP);
      await page.fill();
      const once = page.waiting();
      assert.ok(once.some((t) => /State\/Province Code: Colorado \u2192 \(empty\)/.test(t)), once.join(" | "));
      await page.choose(SHIP);
      assert.match(page.text(), /0 hold something different/);
      assert.match(page.text(), /1 already matches \(no change\)/);
      assert.ok(!/now has/.test(page.text()));
      assert.equal(page.fillButton(), undefined);
      page.tick("Maria Example");
      assert.match(page.text(), /1 holds something different.*1 already matches/);
      await page.fill();
      assert.deepEqual(page.waiting().filter((t) => t.startsWith("Sam Sample")), once, "nothing was added to the row already copied");
      for (let i = page.waiting().length; i; i--) walk(page.$("#pendingList")).find((x) => x.tagName === "BUTTON" && x.textContent === "Undo").click();
      assert.equal(page.waiting().length, 0);
      await page.choose(SHIP);
      assert.equal(page.fillButton().textContent, "Fill 2 rows", "everything is back as it was");
    }, { rowsShown: 9 });
  });

  await test("related-edit copy, the page: a state written as text with no code is listed as replaced, with the text", async () => {
    await onPage(async (page) => {
      page.tick("Omar Oak"); // stored: Austin, United States, no state code
      await page.open();
      await page.choose(BILL);
      assert.match(page.text(), /1 holds something different: it will be replaced\.0 are empty or have gaps/);
      assert.match(page.text(), /Omar Oak now has: Austin, Ohio, United States/);
    }, { fresh: (r) => { if (r.Id === CONTACT(7)) r.MailingState = "Ohio"; } });
  });

  await test("related-edit copy, the page: a typed change that a copy removes or replaces is said so, and a removal is not a filled row", async () => {
    await onPage(async (page) => {
      page.type("Maria Example", "MailingCity", "Waco"); // Salesforce already has Austin, the parent's city
      assert.equal(page.waiting().length, 1);
      page.tick("Maria Example");
      await page.open();
      await page.choose(BILL);
      assert.match(page.text(), /0 hold something different.*0 are empty or have gaps.*0 already match.*1 needs no filling.*1 change you typed will be replaced or removed/);
      assert.match(page.text(), /Maria Example, Mailing City: your change to "Waco" is removed \(Salesforce already has "Austin"\)/);
      assert.equal(page.fillButton().textContent, "Remove waiting changes in 1 row");
      await page.fill();
      assert.equal(page.waiting().length, 0);
      assert.match(page.$("#editStatus").textContent, /Filled 0 of 1 ticked row from Example Trading Co.*only waiting changes were removed/);
      assert.match(page.$("#editStatus").textContent, /your change to "Waco" is removed/);
      assert.deepEqual(page.state.extra, ["MailingCity"], "no column is added when nothing is filled");

      page.type("Kim Kowalski", "MailingCity", "Waco"); // stored: Houston
      page.tick("Maria Example", false); page.tick("Kim Kowalski");
      await page.choose(BILL);
      assert.match(page.text(), /Kim Kowalski, Mailing City: your change to "Waco" is replaced by "Austin"/);
      assert.equal(page.fillButton().textContent, "Fill 1 row");
      await page.fill();
      assert.match(page.$("#editStatus").textContent, /Filled 1 of 1 ticked row.*1 change you typed was replaced or removed\. Kim Kowalski, Mailing City: your change to "Waco" is replaced by "Austin"/);
    }, { extra: ["MailingCity"] });
  });

  await test("related-edit copy, the page: changes already waiting on other cells and rows are still there after a copy", async () => {
    await onPage(async (page) => {
      page.type("Maria Example", "Title", "Lead buyer"); // a ticked row that already matches
      page.type("Nia North", "Title", "Partner lead"); // a row that is not ticked
      page.type("Omar Oak", "Phone", "+1 555 7777"); // another cell of a row that is filled
      const typed = page.waiting();
      assert.equal(typed.length, 3);
      for (const n of ["Maria Example", "Kim Kowalski", "Omar Oak"]) page.tick(n);
      await page.open();
      await page.choose(BILL);
      assert.ok(!/you typed/.test(page.text()), "the copy touches none of them");
      await page.fill();
      for (const t of typed) assert.ok(page.waiting().includes(t), `still waiting: ${t}`);
      assert.ok(page.waiting().length > typed.length);
    });
  });

  await test("related-edit copy, the page: each tick box sits in a click target of 28 x 28, and a list with no rows has no tick box", async () => {
    await onPage(async (page) => {
      for (const box of [...page.boxes(), walk(page.head()).find((n) => n.tagName === "INPUT")]) assert.deepEqual([box.parent.tagName, box.parent.className], ["LABEL", "tickhit"]);
    });
    assert.match(read(ext("tools/related-edit/related-edit.css")), /\.tickhit \{[^}]*width: 28px; height: 28px;/);
    await onPage(async (page) => {
      assert.equal(page.head(), null);
      assert.equal(page.$("#copyBox").hidden, true);
    }, { rowsShown: 0 });
  });

  await test("related-edit copy, the page: another list that holds the same records starts unticked", async () => {
    await onPage(async (page) => {
      page.tick("Maria Example"); page.redraw();
      assert.equal(page.$("#tickCount").textContent, "1 of 5 rows ticked", "a redraw of the same list keeps the tick");
      page.state.entry = { ...page.state.entry, id: "Former_Contacts" }; // a second list of the parent with the same rows
      page.redraw();
      assert.equal(page.$("#tickCount").textContent, "0 of 5 rows ticked");
      assert.ok(page.boxes().every((b) => !b.checked));
    });
  });

  await test("related-edit copy, the page: Tab and Shift+Tab leave a cell beside the sticky columns and below the sticky header, not under them", async () => {
    const css = read(ext("tools/related-edit/related-edit.css"));
    assert.match(css, /\.tablewrap \{[^}]*scroll-padding-left: var\(--stick-w, 0px\);[^}]*scroll-padding-top: var\(--thead-h, 0px\);/, "the scroll padding is the measured size, not a fixed number");
    assert.match(css, /html \{ scroll-padding-top: calc\(var\(--head-h, 64px\) \+ 8px\); \}/, "the page-wide padding under the page header stays");
    assert.match(read(ext("tools/related-edit/related-edit.html")), /<div class="tablewrap" id="tableWrap"/);
    const page = code(read(ext("tools/related-edit/related-edit.js")));
    assert.match(page, /setProperty\("--stick-w"/);
    assert.match(page, /setProperty\("--thead-h"/);
    assert.match(page, /copier\.draw\(\);\s*measureSticky\(\);/, "measured each time the table is drawn");
    assert.match(page, /new ResizeObserver\(measureSticky\)/, "and again when the table or those cells change size");
  });

  /** The whole of related-edit.js against a stand-in document, on the demo. `search`: the page's address; `copy`: a name of its own, for a fresh module. */
  async function wholePage(search, copy, body) {
    const saved = Object.fromEntries(["location", "document", "addEventListener", "chrome", "navigator", "Node"].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    const put = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
    const ids = new Map(), $ = (sel) => { if (!ids.has(sel)) { const n = new El("div"); n.id = sel.slice(1); ids.set(sel, n); } return ids.get(sel); };
    put("location", { origin: "http://127.0.0.1:1", search, protocol: "test:", hostname: "" });
    put("document", { activeElement: null, body: null, querySelector: (s) => (/^#[\w-]+$/.test(s) ? $(s) : null), querySelectorAll: () => [], getElementById: (id) => [...ids.values()].flatMap((n) => walk(n)).find((n) => n.id === id) || null, createElement: (t) => new El(t), createTextNode: (t) => new TextNode(t) });
    put("addEventListener", () => {});
    put("chrome", { storage: { onChanged: { addListener: () => {}, removeListener: () => {} } } });
    put("navigator", { userAgent: "test", language: "en-US" });
    put("Node", El);
    $("#guardBox").hidden = true; // as in the page's HTML
    $("#results").hidden = true;
    useDevStorage({ get: async () => ({ allowChanges: true }) });
    try {
      await import(`../tools/related-edit/related-edit.js?${copy}`);
      await body($);
    } finally {
      useDevStorage(null);
      for (const [k, d] of Object.entries(saved)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; }
    }
  }

  await test("related-edit copy, the whole page: ticks survive Refresh, and are gone after another list, the same record again or another record", async () => {
    await wholePage("?demo=1", "whole-page", async ($) => {
      const first = () => $("#gridBody").kids[0];
      const count = () => $("#tickCount").textContent;
      const drawn = async (before, what) => waitFor(() => first() && first() !== before && !$("#results").hidden, what);
      const open = async (list) => { const before = first(); $("#listPick").value = list; $("#openList").click(); await drawn(before, `for ${list}`); };
      const tickTwo = () => { for (const tr of $("#gridBody").kids.slice(0, 2)) { const box = walk(tr).find((n) => n.tagName === "INPUT"); box.checked = true; box.fire("change"); } assert.match(count(), /^2 of /); };
      const record = async (id) => { $("#recordInput").value = id; $("#show").click(); await waitFor(() => $("#results").hidden && !$("#show").disabled, "for the record"); };
      await waitFor(() => $("#listPick").kids.length > 0 && !$("#show").disabled, "for the lists");
      await open("Contacts");
      // The tick column and the name column stay at the left; the table keeps their measured width as its scroll padding, so Tab does not stop under them.
      const wrap = $("#tableWrap").style.props;
      assert.deepEqual([wrap.get("--stick-w"), wrap.get("--thead-h")], ["146px", "37px"], "tick column 36 plus name column 110; the header row");
      tickTwo();
      const before = first();
      $("#refresh").click();
      await drawn(before, "for Refresh");
      assert.match(count(), /^2 of 9 /, "the same list read again keeps them");
      await open("Opportunities");
      assert.match(count(), /^0 of /, "another list");
      await open("Contacts");
      assert.match(count(), /^0 of 9 /, "and coming back");
      tickTwo();
      await record(IDS.account);
      await open("Contacts");
      assert.match(count(), /^0 of 9 /, "the same record opened again");
      tickTwo();
      await record(IDS.big);
      await open("Contacts");
      assert.match(count(), /^0 of 200 /, "another record");
    });
  });

  await test("related-edit, the whole page: \"Show its related lists\" works after a list opened straight away (&list=)", async () => {
    await wholePage(`?demo=1&record=${IDS.account}&list=Contacts`, "list-at-once", async ($) => {
      await waitFor(() => !$("#results").hidden, "for the list");
      assert.equal($("#show").disabled, false);
      $("#show").click();
      await waitFor(() => $("#results").hidden && !$("#show").disabled, "for the record to be read again");
    });
  });

  await test("related-edit, the whole page: a bad Id entered while a record is being read leaves \"Show its related lists\" enabled", async () => {
    await wholePage("?demo=1", "bad-id-meanwhile", async ($) => {
      await waitFor(() => $("#listPick").kids.length > 0 && !$("#show").disabled, "for the lists");
      $("#show").click();
      assert.equal($("#show").disabled, true, "the record is still being read");
      $("#recordInput").value = "not an Id";
      for (const f of $("#recordInput").on.keydown) f({ key: "Enter", preventDefault() {} });
      assert.equal($("#error").hidden, false);
      assert.equal($("#show").disabled, false);
    });
  });
}

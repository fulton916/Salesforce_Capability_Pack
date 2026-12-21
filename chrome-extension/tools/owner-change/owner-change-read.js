// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "What happens if I change this account's owner?". GET only: SOQL and the org's list of objects, through
// shared/sfconn.js. Nothing is written and nothing is stored.
//
// `readOwnerFacts(api, {accountId, newOwnerId}, {progress, shouldStop, now})` returns the facts owner-change-logic.js `analyze`
// turns into the answer. Only the account read is fatal (and a 401, which stops everything). Every other part is read on its own:
//   {state: "read", rows | n}, {state: "unreadable", raw}, {state: "stopped"} (not reached after Stop), or
//   {state: "off", object}: the org does not have that object or the user cannot see it (only for features that can be off; for an object
//   every org has, such as Contact, that can only mean "cannot see it", so it is "unreadable"). Only "read" is ever counted.
// Which record moves is decided in the logic, never in a query.

import { soqlString, useNewestVersion } from "../../shared/sfconn.js";
import { isSalesforceId } from "../../shared/users-logic.js";
import { PlainError } from "../../shared/permission-logic.js";
import { FACTS_SCHEMA } from "./owner-change-logic.js";

const str = (x) => (x === undefined || x === null ? "" : String(x));
const MAX_IN_FLIGHT = 6;
const ALWAYS_THERE = new Set(["Contact", "Opportunity", "Case", "Contract", "Task", "Event"]); // never "off": a missing one is a user who cannot see it
const rawOf = (e) => [e?.errorCode, e?.message || String(e || "")].filter(Boolean).join(": ");

export const accountQuery = (id) => `SELECT Id, Name, OwnerId, Owner.Name, Owner.IsActive FROM Account WHERE Id = ${soqlString(id)}`;
export const newOwnerQuery = (id) => `SELECT Id, Name, IsActive FROM User WHERE Id = ${soqlString(id)}`;

/** An Id that is safe to put in a query, with the right prefix. Anything else is refused before any request is sent. */
function checkedId(id, prefix, what) {
  if (typeof id !== "string" || !id.startsWith(prefix) || !isSalesforceId(id)) throw new PlainError(`That does not look like ${what} Id.`);
  return id;
}

/** Every part's query: {id, objects (all must exist), soql, map (a row) or none (a count)}. Exported so tests can see what is asked.
 *  A subquery cannot be joined with OR, so each place an activity or a note can be on is its own query; the logic drops doubles. */
export function partQueries(accountId, ownerId, now) {
  const A = soqlString(checkedId(accountId, "001", "an account"));
  const O = soqlString(checkedId(ownerId, "005", "a user"));
  const at = now.toISOString().replace(/\.\d+Z$/, "Z");
  const children = (object) => `(SELECT Id FROM ${object} WHERE AccountId = ${A})`;
  const rows = (id, objects, soql, map) => ({ id, objects, soql, map });
  const count = (id, object, where) => ({ id, objects: [object], soql: `SELECT COUNT() FROM ${object} WHERE ${where}` });

  const activity = (r) => ({ id: r.Id, whatId: r.WhatId || "", whoId: r.WhoId || "" });
  const activityPlaces = [
    ["account", null, `AccountId = ${A}`], // also covers its opportunities and contacts
    ["cases", "Case", `WhatId IN ${children("Case")}`], // Salesforce leaves AccountId empty on a task of a case
    ["contracts", "Contract", `WhatId IN ${children("Contract")}`],
    ["orders", "Order", `WhatId IN ${children("Order")}`],
    ["contacts", "Contact", `WhoId IN ${children("Contact")}`],
  ];
  const activities = (name, object, open) => activityPlaces.map(([place, parent, where]) => rows(`${name}:${place}`, [object, parent].filter(Boolean), `SELECT Id, WhatId, WhoId FROM ${object} WHERE OwnerId = ${O} AND ${open} AND ${where}`, activity));

  const parentRow = (r) => ({ id: r.Id, parentId: r.ParentId || "" });
  const notePlaces = [["account", null], ["opportunities", "Opportunity"], ["contacts", "Contact"], ["contracts", "Contract"], ["orders", "Order"]];
  const papers = (name, object, places) => places.map(([place, parent]) => rows(`${name}:${place}`, [object, parent].filter(Boolean), `SELECT Id, ParentId FROM ${object} WHERE OwnerId = ${O} AND ParentId ${parent ? `IN ${children(parent)}` : `= ${A}`}`, parentRow));

  const shares = (id, object, field, where) => rows(id, [object], `SELECT Id, ${field} FROM ${object} WHERE ${where} AND RowCause = 'Manual'`, (r) => ({ id: r.Id, parentId: r[field] || "" }));

  return [
    rows("opportunities", ["Opportunity"], `SELECT Id, OwnerId, IsClosed FROM Opportunity WHERE AccountId = ${A}`, (r) => ({ id: r.Id, ownerId: r.OwnerId, isClosed: r.IsClosed === true })),
    rows("contacts", ["Contact"], `SELECT Id FROM Contact WHERE AccountId = ${A} AND OwnerId = ${O}`, (r) => ({ id: r.Id })),
    count("othersContacts", "Contact", `AccountId = ${A} AND OwnerId != ${O}`),
    rows("cases", ["Case"], `SELECT Id, IsClosed FROM Case WHERE AccountId = ${A} AND OwnerId = ${O}`, (r) => ({ id: r.Id, isClosed: r.IsClosed === true })),
    count("othersOpenCases", "Case", `AccountId = ${A} AND OwnerId != ${O} AND IsClosed = false`),
    count("othersClosedCases", "Case", `AccountId = ${A} AND OwnerId != ${O} AND IsClosed = true`),
    rows("contracts", ["Contract"], `SELECT Id, OwnerId, StatusCode FROM Contract WHERE AccountId = ${A}`, (r) => ({ id: r.Id, ownerId: r.OwnerId, status: r.StatusCode || "" })),
    rows("orders", ["Order"], `SELECT Id, OwnerId, StatusCode, ContractId FROM Order WHERE AccountId = ${A}`, (r) => ({ id: r.Id, ownerId: r.OwnerId, status: r.StatusCode || "", contractId: r.ContractId || "" })),
    ...activities("tasks", "Task", "IsClosed = false"),
    ...activities("events", "Event", `StartDateTime > ${at}`),
    count("completedTasks", "Task", `AccountId = ${A} AND IsClosed = true`),
    count("startedEvents", "Event", `AccountId = ${A} AND StartDateTime <= ${at}`),
    count("othersTasks", "Task", `AccountId = ${A} AND OwnerId != ${O} AND IsClosed = false`),
    count("othersEvents", "Event", `AccountId = ${A} AND OwnerId != ${O} AND StartDateTime > ${at}`),
    ...papers("notes", "Note", notePlaces), // a classic note cannot be on a case
    ...papers("attachments", "Attachment", [...notePlaces, ["cases", "Case"]]),
    count("othersNotes", "Note", `ParentId = ${A} AND OwnerId != ${O}`),
    count("othersAttachments", "Attachment", `ParentId = ${A} AND OwnerId != ${O}`),
    rows("files", ["ContentDocumentLink"], `SELECT Id, ContentDocument.FileType FROM ContentDocumentLink WHERE LinkedEntityId = ${A}`, (r) => ({ type: r.ContentDocument?.FileType || "" })),
    count("assets", "Asset", `AccountId = ${A}`),
    count("childAccounts", "Account", `ParentId = ${A}`),
    rows("accountTeam", ["AccountTeamMember"], `SELECT Id, UserId, User.Name, TeamMemberRole FROM AccountTeamMember WHERE AccountId = ${A}`, (r) => ({ id: r.Id, userId: r.UserId, name: r.User?.Name || "", role: r.TeamMemberRole || "" })),
    rows("oppTeam", ["OpportunityTeamMember"], `SELECT Id, UserId, OpportunityId, TeamMemberRole FROM OpportunityTeamMember WHERE Opportunity.AccountId = ${A}`, (r) => ({ id: r.Id, userId: r.UserId, oppId: r.OpportunityId, role: r.TeamMemberRole || "" })),
    rows("splits", ["OpportunitySplit"], `SELECT Id, OpportunityId, SplitOwnerId FROM OpportunitySplit WHERE Opportunity.AccountId = ${A}`, (r) => ({ id: r.Id, oppId: r.OpportunityId, ownerId: r.SplitOwnerId })),
    shares("accountShares", "AccountShare", "AccountId", `AccountId = ${A}`),
    shares("contactShares", "ContactShare", "ContactId", `Contact.AccountId = ${A}`),
    shares("opportunityShares", "OpportunityShare", "OpportunityId", `Opportunity.AccountId = ${A}`),
    shares("caseShares", "CaseShare", "CaseId", `Case.AccountId = ${A}`),
  ];
}

const NEW_NOTE = "SNOTE"; // the file type of a note made with the newer Notes; what happens to those was not tested

async function readPart(api, q) {
  if (!q.map) {
    const n = await api.count(q.soql);
    if (!Number.isInteger(n)) throw new Error("Salesforce did not return a count.");
    return { n };
  }
  const { records, totalSize } = await api.query(q.soql);
  if (records.length < totalSize) throw new Error(`Only ${records.length} of ${totalSize} rows were returned.`);
  const rows = records.map(q.map);
  if (q.id !== "files") return { rows };
  const newNotes = rows.filter((r) => r.type === NEW_NOTE).length;
  return { n: rows.length - newNotes, newNotes };
}

/** Read everything the page needs for one account. Returns facts (schema "sf-owner-change/1"). */
export async function readOwnerFacts(api, { accountId, newOwnerId, newOwnerName } = {}, opts = {}) {
  const progress = opts.progress || (() => {});
  const shouldStop = opts.shouldStop || (() => false);
  const now = opts.now || new Date();
  checkedId(accountId, "001", "an account");
  if (newOwnerId) checkedId(newOwnerId, "005", "a user");
  await useNewestVersion(api);
  const { records } = await api.query(accountQuery(accountId));
  const a = records[0];
  if (!a) throw new PlainError("That account was not found in this org, or you cannot see it.");
  const account = { id: a.Id, name: a.Name || "", ownerId: a.OwnerId, ownerName: a.Owner?.Name || "", ownerActive: a.Owner ? a.Owner.IsActive === true : null };

  // Which objects this org has (as far as the user can see). Not readable: every query is simply tried.
  let known = null;
  let objectListRaw = "";
  if (!shouldStop()) {
    try {
      const list = (await api.describeGlobal())?.sobjects;
      if (Array.isArray(list) && list.length) known = new Set(list.map((o) => o.name));
      else objectListRaw = "The list came back empty.";
    } catch (e) {
      if (e?.status === 401) throw e;
      objectListRaw = rawOf(e);
    }
  }

  const parts = {};
  let newOwner = null;
  let ended = false; // a 401: nothing more is started
  const part = async (objects, fn) => {
    if (ended || shouldStop()) return { state: "stopped" };
    const gone = known ? objects.filter((o) => !known.has(o)) : [];
    const must = gone.find((o) => ALWAYS_THERE.has(o));
    if (must) return { state: "unreadable", raw: `INVALID_TYPE: ${must} is not among the objects this user can see in this org.` };
    if (gone.length) return { state: "off", object: gone[0] };
    try {
      return { state: "read", ...(await fn()) };
    } catch (e) {
      if (e?.status === 401) { ended = true; throw e; }
      if (e?.errorCode === "INVALID_TYPE") {
        const named = /sObject type '(\w+)'/.exec(e.message || "")?.[1];
        const object = objects.includes(named) ? named : objects[objects.length - 1];
        return ALWAYS_THERE.has(object) ? { state: "unreadable", raw: rawOf(e) } : { state: "off", object };
      }
      return { state: "unreadable", raw: rawOf(e) };
    }
  };

  const queries = partQueries(account.id, account.ownerId, now);
  const jobs = queries.map((q) => [q.id, q.objects, () => readPart(api, q)]);
  if (newOwnerId) {
    jobs.unshift(["newOwner", ["User"], async () => {
      const u = (await api.query(newOwnerQuery(newOwnerId))).records[0];
      if (!u) throw new Error("The user was not found.");
      newOwner = { id: u.Id, name: u.Name || "", isActive: u.IsActive === true };
      return {};
    }]);
  }
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const [id, objects, fn] = jobs[next++];
      parts[id] = await part(objects, fn);
      progress(`Reading what is on this account (${++done} of ${jobs.length})…`);
    }
  };
  await Promise.all(Array.from({ length: MAX_IN_FLIGHT }, worker)); // a few at a time, as the browser itself would allow

  // Chosen but not read (it failed or was stopped): still named, with isActive null (not checked), so no false "inactive" warning.
  if (newOwnerId && !newOwner) newOwner = { id: newOwnerId, name: str(newOwnerName) || "The chosen user", isActive: null };

  return {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: api.apiVersion, versionListFailed: api.versionListFailed === true, objectListRaw,
    stopped: Object.values(parts).some((p) => p.state === "stopped"), account, newOwner, parts,
  };
}

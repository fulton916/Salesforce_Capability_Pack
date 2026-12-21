// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// A made-up org for ?demo=1 and the tests: three accounts and the facts the reader would return for each (schema
// "sf-owner-change/1"). Pure: no browser, no network. Every name and Id is invented.

import { FACTS_SCHEMA, PARTS } from "./owner-change-logic.js";

export const DEMO_ORG = { name: "Example Company (made up)" };

const id = (prefix, n) => `${prefix}${String(n).padStart(12, "0")}AAA`;
const PAT = id("005", 1);
const SAM = id("005", 2);
const RILEY = id("005", 3);
const JORDAN = id("005", 4);
const CASEY = id("005", 5);

export const DEMO_USERS = [
  { id: PAT, name: "Pat Example", username: "pat.example@example.com", isActive: true, profile: "Standard User" },
  { id: SAM, name: "Sam Sample", username: "sam.sample@example.com", isActive: true, profile: "Standard User" },
  { id: RILEY, name: "Riley Demo", username: "riley.demo@example.com", isActive: true, profile: "Standard User" },
  { id: JORDAN, name: "Jordan Former", username: "jordan.former@example.com", isActive: false, profile: "Standard User" },
];

export const DEMO_ACCOUNTS = [
  { id: id("001", 1), name: "Example Corp" },
  { id: id("001", 2), name: "Sample Ltd" },
  { id: id("001", 3), name: "Quiet Industries" },
];

export const DEMO_HINTS = [
  { text: "Example Corp has some of everything. Tick a box and watch lines move from one list to another.", account: DEMO_ACCOUNTS[0].id },
  { text: "Sample Ltd: account teams, opportunity teams and splits are turned off, and the contracts could not be read. Nothing is shown as \"none\" for those.", account: DEMO_ACCOUNTS[1].id },
  { text: "Quiet Industries has almost nothing on it, and its owner is inactive.", account: DEMO_ACCOUNTS[2].id },
  { text: "Choose Jordan Former (inactive) as the new owner: Salesforce would refuse that. Then choose the current owner." },
];

const range = (from, n, make) => Array.from({ length: n }, (_, i) => make(from + i));
const COUNTED = new Set(["othersContacts", "othersOpenCases", "othersClosedCases", "completedTasks", "startedEvents", "othersTasks", "othersEvents", "othersNotes", "othersAttachments", "files", "assets", "childAccounts"]);

/** Every part read, with nothing in it. */
export function emptyParts() {
  return Object.fromEntries(PARTS.filter((p) => p.id !== "newOwner").map((p) => [p.id, { state: "read", ...(COUNTED.has(p.id) ? { n: 0 } : { rows: [] }) }]));
}

function exampleCorp(parts, account) {
  const opp = (n, ownerId, isClosed) => ({ id: id("006", n), ownerId, isClosed });
  parts.opportunities.rows = [opp(1, PAT, false), opp(2, PAT, false), opp(3, PAT, true), opp(4, PAT, true), opp(5, PAT, true), opp(6, SAM, false), opp(7, SAM, true)];
  parts.contacts.rows = range(1, 6, (n) => ({ id: id("003", n) }));
  parts.othersContacts.n = 2;
  parts.cases.rows = [{ id: id("500", 1), isClosed: false }, { id: id("500", 2), isClosed: false }, { id: id("500", 3), isClosed: true }];
  parts.othersOpenCases.n = 1;
  parts.othersClosedCases.n = 4;
  parts.contracts.rows = [{ id: id("800", 1), ownerId: PAT, status: "Draft" }, { id: id("800", 2), ownerId: PAT, status: "Activated" }, { id: id("800", 3), ownerId: SAM, status: "Draft" }];
  parts.orders.rows = [
    { id: id("801", 1), ownerId: PAT, status: "Draft", contractId: "" }, { id: id("801", 2), ownerId: PAT, status: "Draft", contractId: id("800", 1) },
    { id: id("801", 3), ownerId: PAT, status: "Draft", contractId: id("800", 2) }, { id: id("801", 4), ownerId: PAT, status: "Activated", contractId: id("800", 2) },
  ];
  const act = (prefix, n, whatId, whoId = "") => ({ id: id(prefix, n), whatId, whoId });
  parts["tasks:account"].rows = [act("00T", 1, account.id), act("00T", 2, id("006", 1), id("003", 1)), act("00T", 3, id("006", 3))];
  parts["tasks:contacts"].rows = [act("00T", 2, id("006", 1), id("003", 1))]; // the same task again: counted once
  parts["tasks:cases"].rows = [act("00T", 4, id("500", 1))];
  parts["events:account"].rows = [act("00U", 1, account.id), act("00U", 2, id("006", 6))];
  parts.completedTasks.n = 31;
  parts.startedEvents.n = 12;
  parts.othersTasks.n = 3;
  parts["notes:account"].rows = [{ id: id("002", 1), parentId: account.id }];
  parts["attachments:opportunities"].rows = [{ id: id("00P", 1), parentId: id("006", 1) }, { id: id("00P", 2), parentId: id("006", 3) }];
  parts.files = { state: "read", n: 8, newNotes: 2 };
  parts.assets.n = 5;
  parts.childAccounts.n = 2;
  parts.accountTeam.rows = [
    { id: id("01M", 1), userId: SAM, name: "Sam Sample", role: "Sales Engineer" }, { id: id("01M", 2), userId: RILEY, name: "Riley Demo", role: "Executive Sponsor" }, { id: id("01M", 3), userId: CASEY, name: "Casey Demo", role: "" },
  ];
  const member = (n, oppId, userId, role) => ({ id: id("00q", n), oppId, userId, role });
  parts.oppTeam.rows = parts.opportunities.rows.flatMap((o, i) => [member(i * 2 + 1, o.id, o.ownerId, "Opportunity Owner"), member(i * 2 + 2, o.id, RILEY, "Sales Engineer")]);
  parts.splits.rows = parts.opportunities.rows.flatMap((o, i) => [{ id: id("1ZS", i * 2 + 1), oppId: o.id, ownerId: o.ownerId }, { id: id("1ZS", i * 2 + 2), oppId: o.id, ownerId: RILEY }]);
  const share = (prefix, n, parentId) => ({ id: id(prefix, n), parentId });
  parts.accountShares.rows = [share("00r", 1, account.id), share("00r", 2, account.id)];
  parts.contactShares.rows = [share("03s", 1, id("003", 1))];
  parts.opportunityShares.rows = [share("00t", 1, id("006", 2)), share("00t", 2, id("006", 3))];
  parts.caseShares.rows = [share("01n", 1, id("500", 2))];
}

function sampleLtd(parts, account) {
  parts.opportunities.rows = [{ id: id("006", 21), ownerId: SAM, isClosed: false }, { id: id("006", 22), ownerId: SAM, isClosed: true }];
  parts.contacts.rows = range(21, 3, (n) => ({ id: id("003", n) }));
  parts.contracts = { state: "unreadable", raw: "INSUFFICIENT_ACCESS: example failure text" };
  parts.orders.rows = [{ id: id("801", 21), ownerId: SAM, status: "Draft", contractId: "" }, { id: id("801", 22), ownerId: SAM, status: "Draft", contractId: id("800", 21) }];
  parts["tasks:account"].rows = [{ id: id("00T", 21), whatId: account.id, whoId: "" }];
  parts.completedTasks.n = 4;
  parts.accountTeam = { state: "off", object: "AccountTeamMember" };
  parts.oppTeam = { state: "off", object: "OpportunityTeamMember" };
  parts.splits = { state: "off", object: "OpportunitySplit" };
  parts.accountShares.rows = [{ id: id("00r", 21), parentId: account.id }];
}

/** The facts of one demo account, or null when the Id is not a demo account. */
export function demoFacts(accountId, newOwnerId = "", now = new Date()) {
  const at = DEMO_ACCOUNTS.findIndex((a) => a.id.slice(0, 15) === String(accountId || "").slice(0, 15));
  if (at < 0) return null;
  const owner = DEMO_USERS[[0, 1, 3][at]];
  const account = { ...DEMO_ACCOUNTS[at], ownerId: owner.id, ownerName: owner.name, ownerActive: owner.isActive };
  const parts = emptyParts();
  if (at === 0) exampleCorp(parts, account);
  if (at === 1) sampleLtd(parts, account);
  if (at === 2) parts.contacts.rows = [{ id: id("003", 31) }];
  const chosen = DEMO_USERS.find((u) => u.id === newOwnerId);
  if (chosen) parts.newOwner = { state: "read" };
  return {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: "67.0", versionListFailed: false, objectListRaw: "", stopped: false,
    account, newOwner: chosen ? { id: chosen.id, name: chosen.name, isActive: chosen.isActive } : null, parts,
  };
}

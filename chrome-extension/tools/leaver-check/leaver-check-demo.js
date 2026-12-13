// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// A made-up org for ?demo=1 and the tests: three people and the facts the reader would return for each (schema
// "sf-leaver-check/1"). Pure: no browser, no network. Every name, Id and address is invented (example.com).

import { FACTS_SCHEMA, PARTS, RECORD_OBJECTS, countPartId } from "./leaver-check-logic.js";

export const DEMO_ORG = { name: "Example Company (made up)" };

export const DEMO_USERS = [
  { id: "005000000000001AAA", name: "Pat Example", username: "pat.example@example.com", isActive: true, profile: "Standard User" },
  { id: "005000000000002AAA", name: "Sam Sample", username: "sam.sample@example.com", isActive: true, profile: "Standard User" },
  { id: "005000000000003AAA", name: "Alex Demo", username: "alex.demo@example.com", isActive: true, profile: "System Administrator" },
];

export const DEMO_HINTS = [
  "Pat Example has one of every kind of dependency: look at both groups.",
  "Sam Sample has nothing the checks found. The answer is still not an all-clear: it lists what was and was not checked.",
  "Alex Demo has some reads that failed (scheduled jobs, approvals, and two flows). Nothing is shown as \"none\" for those.",
];

const DAY = 86400000;
/** An ISO time `days` days from `now` (negative: before it). The demo's dates move with the day it runs, so "last run" is
 *  always in the past and "next run" ahead. */
const at = (now, days, hour) => {
  const d = new Date(now.getTime() + days * DAY);
  if (hour !== undefined) d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
};

const empty = () => Object.fromEntries(PARTS.map((p) => [p.id, { state: "read", rows: [] }]));

/** The parts of a user with nothing found. */
function cleanParts() {
  const parts = empty();
  parts.programs = { state: "read", rows: [], capped: false };
  parts.escalation = { state: "read", hits: [], notify: [] };
  parts.queues = { state: "read", rows: [], memberships: 1 };
  parts.caseSettings = { state: "read", defaultOwner: false, autoUser: false, routing: [] };
  parts.assignRules = { state: "read", hits: [], activeRules: 2 };
  parts.flows = { state: "read", total: 12, readCount: 12, hits: [], unread: [], stopped: false };
  for (const o of RECORD_OBJECTS) parts[countPartId(o.object)] = { state: "read", n: 0 };
  return parts;
}

export function demoFacts(userId, now = new Date()) {
  const user = DEMO_USERS.find((u) => u.id === userId) || DEMO_USERS[0];
  const parts = cleanParts();
  if (user.id === DEMO_USERS[0].id) {
    parts.cron.rows = [
      { id: "08e000000000001AAA", name: "Nightly account cleanup", type: "7", state: "WAITING", next: at(now, 1, 2), previous: at(now, -1, 2) },
      { id: "08e000000000002AAA", name: "Old export (finished)", type: "1", state: "COMPLETE", next: "", previous: at(now, -200, 2) },
    ];
    parts.dashboards.rows = [{ id: "01Z000000000001AAA", title: "Sales Overview", folder: "Shared Dashboards" }];
    parts.oauth.rows = [{ app: "Example Billing Sync", tokens: 2, uses: 140, lastUsed: at(now, -2, 10) }];
    parts.programs.rows = [{ how: "Integration or API (OAuth JWT Bearer)", application: "Example Billing Sync", count: 310, last: at(now, -1, 6) },
      { how: "Integration or API (OAuth Username-Password)", application: "Example Nightly Loader", count: 31, last: at(now, -1, 3) }];
    parts.approvals.rows = [
      { id: "04i000000000001AAA", targetId: "006000000000001AAA", name: "Example Corp renewal", type: "Opportunity", process: "Discount approval", since: at(now, -9, 9) },
      { id: "04i000000000002AAA", targetId: "006000000000002AAA", name: "Sample Ltd expansion", type: "Opportunity", process: "Discount approval", since: at(now, -3, 9) },
    ];
    parts.emailServices.rows = [{ id: "0Ae000000000001AAA", address: "orders@example.com", name: "Order intake", active: true }];
    parts.authProviders.rows = [{ id: "0SO000000000001AAA", name: "Example Single Sign-On" }];
    parts.escalation = { state: "read", hits: [{ rule: "Standard escalation", n: 2 }, { rule: "Standard escalation", n: 5 }], notify: [{ rule: "Standard escalation", n: 1 }, { rule: "Standard escalation", n: 3 }] };
    parts.managees.rows = [{ id: "005000000000011AAA", name: "Riley Report" }, { id: "005000000000012AAA", name: "Jordan Report" }];
    parts.delegates.rows = [{ id: "005000000000013AAA", name: "Casey Delegate" }];
    parts.queues = { state: "read", rows: [{ id: "00G000000000001AAA", name: "Billing questions" }], memberships: 2 };
    parts.sites.rows = [{ id: "0DM000000000001AAA", name: "Example Help Centre" }];
    parts.caseSettings = { state: "read", defaultOwner: true, autoUser: true, routing: ["Support inbox"] };
    const n = { Case: 14, Lead: 3, Opportunity: 6, Account: 25, Contact: 80, Task: 9, Event: 2 };
    for (const o of RECORD_OBJECTS) parts[countPartId(o.object)] = { state: "read", n: n[o.object] };
    parts.flows = { state: "read", total: 12, readCount: 12, hits: [{ label: "Assign new cases", apiName: "Assign_new_cases", by: ["username"], steps: ["Assignment 'Set owner'"] }], unread: [], stopped: false };
    parts.assignRules = { state: "read", hits: [{ object: "Case", rule: "Standard", n: 1 }, { object: "Case", rule: "Standard", n: 3 }, { object: "Case", rule: "Standard", n: 4 }, { object: "Lead", rule: "Web leads", n: 1 }], activeRules: 2 };
  }
  if (user.id === DEMO_USERS[2].id) {
    parts.cron = { state: "unreadable", raw: "INSUFFICIENT_ACCESS: no access to CronTrigger" };
    parts.approvals = { state: "unreadable", raw: "Salesforce answered with an error" };
    parts.dashboards.rows = [{ id: "01Z000000000002AAA", title: "Service Overview", folder: "Shared Dashboards" }];
    parts.flows = { state: "read", total: 12, readCount: 10, hits: [], unread: [
      { label: "Packaged routing", apiName: "pkg__Routing", plain: "This flow comes from an installed package, and Salesforce does not let us look inside it.", raw: "" },
      { label: "Broken flow", apiName: "Broken_flow", plain: "Salesforce would not let us read this flow.", raw: "Example failure text" },
    ], stopped: false };
  }
  return {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: "67.0",
    user: { id: user.id, name: user.name, username: user.username, isActive: user.isActive }, stopped: false, parts,
  };
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke: the Approvals section ("needs attention now"). Approval requests that wait on a person who is inactive or
// frozen, so nobody can answer them. This is a state NOW: the chosen period does not change it. Read-only SELECTs of
// ProcessInstanceWorkitem (checked in a developer org: the polymorphic TargetObject.Name / .Type and Actor.Name work).
// Without "View All Data" Salesforce shows only some approvals and says nothing: the viewer's permission is read once per reading
// (what-broke-viewer.js) and a viewer without it gets "not checked" with a sentence, never a clean answer.
// Queues and groups as approvers are NOT checked: whether a queue has an active member is not a simple, correct read
// (members can be roles, groups of groups), so the page says so instead of guessing.
import { queryRows } from "./what-broke-read.js";
import { viewerOf, viewerNotes } from "./what-broke-viewer.js";
import { cleanText, parseSfDate, groupBy, formatUtc, formatClock, countOf, joinWords, nf } from "./what-broke-logic.js";

export const MAX_ITEMS = 500; // waiting approval steps read (the oldest first)

const FIELDS = "Id, ProcessInstanceId, ActorId, Actor.Name, CreatedDate, ProcessInstance.TargetObjectId, ProcessInstance.TargetObject.Name, ProcessInstance.TargetObject.Type, ProcessInstance.ProcessDefinition.Name, ProcessInstance.SubmittedBy.Name";
export const inactiveQuery = () =>
  `SELECT ${FIELDS} FROM ProcessInstanceWorkitem WHERE ActorId IN (SELECT Id FROM User WHERE IsActive = false) ORDER BY CreatedDate ASC LIMIT ${MAX_ITEMS + 1}`;
export const frozenQuery = () =>
  `SELECT ${FIELDS} FROM ProcessInstanceWorkitem WHERE ActorId IN (SELECT UserId FROM UserLogin WHERE IsFrozen = true) ORDER BY CreatedDate ASC LIMIT ${MAX_ITEMS + 1}`;

const RECORD_ID = /^[A-Za-z0-9]{15,18}$/;

/** Pure: the section's result. `inactive` and `frozen` are the rows of the two reads (`frozen` is null when it could not be
 * read: the section then says so and is not called clean). */
export function buildApprovalResult(inactive, frozen, { capped = false, frozenFailed = false, frozenCapped = false, tz, viewer = null } = {}) {
  const seen = viewer ? viewerNotes("approvals", viewer) : { notChecked: [], gaps: [] }; // without "View All Data" only some approvals are visible
  const items = new Map(); // workitem Id -> {row, inactive, frozen}
  for (const [rows, key] of [[inactive || [], "inactive"], [frozen || [], "frozen"]]) {
    for (const r of rows) {
      const k = r.Id || `${r.ProcessInstanceId}|${r.ActorId}`;
      if (!items.has(k)) items.set(k, { row: r, inactive: false, frozen: false });
      items.get(k)[key] = true;
    }
  }
  const steps = [...items.values()].map(({ row: r, inactive: i, frozen: f }) => ({
    instance: String(r.ProcessInstanceId || r.Id || ""),
    who: cleanText(r.Actor?.Name) || (RECORD_ID.test(String(r.ActorId || "")) ? `a person whose name could not be read (${r.ActorId})` : "a person that could not be identified"),
    why: i && f ? "inactive and frozen" : f ? "frozen" : "inactive",
    since: parseSfDate(r.CreatedDate),
    record: cleanText(r.ProcessInstance?.TargetObject?.Name),
    type: cleanText(r.ProcessInstance?.TargetObject?.Type),
    recordId: String(r.ProcessInstance?.TargetObjectId || ""),
    process: cleanText(r.ProcessInstance?.ProcessDefinition?.Name),
    submitter: cleanText(r.ProcessInstance?.SubmittedBy?.Name),
  }));
  const groups = groupBy(steps, (x) => x.instance).map((g) => {
    const first = g.rows[0];
    const since = Math.min(...g.rows.map((x) => x.since).filter(Number.isFinite));
    const recordName = first.record || (RECORD_ID.test(first.recordId) ? `a record whose name could not be read (${first.recordId})` : "a record that could not be identified");
    return {
      title: `${recordName}${first.type ? ` (${first.type})` : ""}`,
      times: 1, first: Number.isFinite(since) ? since : null, last: Number.isFinite(since) ? since : null,
      whenText: Number.isFinite(since) ? `waiting since ${formatClock(since, tz)}` : "waiting since a time that was not recorded",
      lines: [
        ["Approval", first.process || "not recorded"],
        ["Waiting on", g.rows.map((x) => `${x.who} (${x.why})`).join(", ")],
        ["Waiting since", Number.isFinite(since) ? formatClock(since, tz) : "not recorded"],
        ["Submitted by", first.submitter || "not recorded"],
      ],
      steps: g.rows,
    };
  });
  groups.sort((a, b) => (a.first ?? Infinity) - (b.first ?? Infinity)); // longest waiting first
  const things = groups.length;
  const anyFrozen = steps.some((x) => /frozen/.test(x.why));
  const caps = [];
  if (capped) caps.push(`Only the oldest ${nf(MAX_ITEMS)} approval steps waiting on inactive people were read. There are more, so the count is at least this.`);
  if (frozenCapped) caps.push(`Only the oldest ${nf(MAX_ITEMS)} approval steps waiting on frozen people were read. There are more, so the count is at least this.`);
  const who = anyFrozen ? "inactive or frozen people" : "inactive people";
  const single = things === 1 && steps.length === 1 ? ({ inactive: "an inactive person", frozen: "a frozen person" }[steps[0].why] || "an inactive and frozen person") : "";
  return {
    things,
    phrase: `${countOf(things, ["approval", "approvals"])} waiting on ${single || who}`,
    headline: things
      ? `${countOf(things, ["approval is", "approvals are"])} waiting on ${single || who}: nobody can answer ${things === 1 ? "it" : "them"} until someone else is made the approver.`
      : `No approval is waiting on an inactive${frozenFailed ? "" : " or frozen"} person.`,
    groups,
    info: ["An approval step is listed here when the person it waits on is inactive, or frozen (a frozen person cannot sign in). The oldest wait comes first."],
    caps,
    notChecked: [...(frozenFailed ? ["approvals waiting on frozen people"] : []), ...seen.notChecked],
    gaps: seen.gaps,
    csvRows: steps.map((x) => [x.record || x.recordId, x.type, x.process, x.who, x.why, formatUtc(x.since), x.submitter]),
  };
}

export const approvalsSection = {
  id: "approvals",
  kind: "attention",
  title: "Approvals waiting on inactive people",
  short: "approvals",
  what: "approval requests",
  noun: ["approval waiting on an inactive person", "approvals waiting on inactive people"],
  checked: "We checked approval requests that are waiting right now for an inactive or frozen person. This does not depend on the period.",
  cannotSee: [
    "Approvals that wait on a queue or a group are not checked: whether a queue still has an active member is not a simple read, so this page does not guess.",
  ],
  needs: "the permission \"View All Data\" (and \"Manage Users\" to see who is frozen)",
  setupPath: "/lightning/setup/ApprovalProcesses/home",
  setupLabel: "Open Approval Processes in Setup",
  csvHeader: ["Record", "Type", "Approval", "Waiting on", "Why nobody can answer", "Waiting since (UTC)", "Submitted by"],
  async read(api, bounds, ctx) {
    const viewer = await viewerOf(ctx, api);
    const a = await queryRows(api, inactiveQuery(), { cap: MAX_ITEMS });
    let frozen = null;
    let frozenFailed = false;
    let frozenCapped = false;
    try {
      const f = await queryRows(api, frozenQuery(), { cap: MAX_ITEMS });
      frozen = f.rows;
      frozenCapped = f.capped;
    } catch (e) {
      if (e?.status === 401) throw e;
      frozenFailed = true; // the inactive people were read; whether anyone is frozen could not be
    }
    return buildApprovalResult(a.rows, frozen, { capped: a.capped, frozenFailed, frozenCapped, tz: bounds?.tz, viewer });
  },
};

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What broke: what the person who reads the page may see. Without "Manage Users" (or "Monitor Login History", where the org
// has that permission) Salesforce may return only the viewer's OWN sign-ins and no error; without "View All Data" only some
// approvals. A page that does not ask would say "all clear" for an org it could not see. So once per reading the page reads the
// viewer's permissions (GET only): the current user's Id (shared/current-user.js), then the PermissionSetAssignment rows of that
// user with the PermissionSet permission fields (the profile's own permission set is one of those rows).
//
// Result: {logins, approvals, loginNeed} where logins/approvals is "yes" (has it), "no" (lacks it) or "unknown" (could not
// find out). A lost login (401) is thrown, as everywhere else. A field this org does not have (Monitor Login History) is checked
// with the same helpers as shared/permission-read.js and never breaks the read.
import { currentUserId } from "../../shared/current-user.js";
import { fieldNames, columnState } from "../../shared/permission-read.js";
import { soqlString } from "../../shared/sfconn.js";
import { queryRows } from "./what-broke-read.js";

const MANAGE_USERS = "PermissionsManageUsers";
const MONITOR_LOGINS = "PermissionsMonitorLoginHistory";
const VIEW_ALL = "PermissionsViewAllData";
const MODIFY_ALL = "PermissionsModifyAllData"; // Modify All Data includes View All Data

/** "yes" when any row has one of the columns true, "no" when rows were read and none has, else "unknown". */
function anyOf(rows, columns) {
  if (!rows.length) return "unknown";
  return rows.some((r) => columns.some((c) => r.PermissionSet?.[c] === true)) ? "yes" : "no";
}

/** Read the viewer's permissions. Never throws except for a lost login (401). */
export async function readViewer(api) {
  const unknown = { logins: "unknown", approvals: "unknown", loginNeed: needText(false) };
  let id;
  try {
    id = (await currentUserId(api)).id;
  } catch (e) {
    if ((e.errors || [e]).some((x) => x?.status === 401)) throw (e.errors || [e]).find((x) => x?.status === 401);
    return unknown;
  }
  let hasMonitor = false; // does this org have the permission "Monitor Login History"?
  let monitorKnown = true;
  try {
    const state = await columnState(api, "PermissionSet", MONITOR_LOGINS, await fieldNames(api, "PermissionSet"));
    hasMonitor = state === "yes";
    monitorKnown = state !== "unknown";
  } catch (e) {
    if (e?.status === 401) throw e;
    monitorKnown = false;
  }
  const columns = [MANAGE_USERS, VIEW_ALL, MODIFY_ALL, ...(hasMonitor ? [MONITOR_LOGINS] : [])];
  let rows;
  try {
    ({ rows } = await queryRows(api, `SELECT ${columns.map((c) => `PermissionSet.${c}`).join(", ")} FROM PermissionSetAssignment WHERE AssigneeId = ${soqlString(id)}`, { cap: 2000 }));
  } catch (e) {
    if (e?.status === 401) throw e;
    return { ...unknown, loginNeed: needText(hasMonitor) };
  }
  let logins = anyOf(rows, hasMonitor ? [MANAGE_USERS, MONITOR_LOGINS] : [MANAGE_USERS]);
  // "no" only when it is known that the org has no other permission that would do: if that could not be told, it stays unknown
  if (logins === "no" && !monitorKnown) logins = "unknown";
  return { logins, approvals: anyOf(rows, [VIEW_ALL, MODIFY_ALL]), loginNeed: needText(hasMonitor) };
}

const needText = (monitor) => (monitor ? 'the permission "Manage Users" or "Monitor Login History"' : 'the permission "Manage Users"');

/** The viewer's permissions, read once per reading: `ctx` is the object runSections gives every section of one reading. A
 * section called without one (a test) reads on its own. */
export function viewerOf(ctx, api) {
  if (!ctx || typeof ctx !== "object") return readViewer(api);
  ctx.viewerPromise ??= readViewer(api);
  return ctx.viewerPromise;
}

/** What a section says when the viewer may not see everything: {notChecked: [..], gaps: [..]}, both empty when the viewer has
 * the permission. `what` is "logins", "quiet" or "approvals". The two lists go through the frame's own rules: the section is
 * never clean, and the first sentence, the badge, the headline, the copy and the CSV all say so. */
export function viewerNotes(what, viewer) {
  const state = what === "approvals" ? viewer.approvals : viewer.logins;
  if (state === "yes") return { notChecked: [], gaps: [] };
  const lacks = state === "no";
  if (what === "approvals") {
    return lacks
      ? { notChecked: ["approvals you may not be allowed to see"], gaps: ['Only some approvals may have been visible. Without the permission "View All Data", Salesforce shows you only some approvals and does not say so. Ask an administrator to look, or for the permission.'] }
      : { notChecked: ["whether you may see every approval"], gaps: ['We could not find out whether you have the permission "View All Data". Without it Salesforce shows you only some approvals and does not say so, so some may be missing.'] };
  }
  const need = viewer.loginNeed;
  if (what === "quiet") {
    return lacks
      ? { notChecked: ["other people's sign-ins"], gaps: [`Not checked: only your own sign-ins may be visible to you, so an integration could look quiet, or fine, wrongly. Salesforce shows only your own sign-ins without ${need}. Ask an administrator to look, or for the permission.`] }
      : { notChecked: ["whether you may see everyone's sign-ins"], gaps: [`Not checked: we could not find out whether you have ${need}. Without it only your own sign-ins may be visible, so an integration could look quiet, or fine, wrongly.`] };
  }
  return lacks
    ? { notChecked: ["other people's sign-ins"], gaps: [`Only your own sign-ins may have been visible. Without ${need}, Salesforce may show you just your own sign-ins and does not say so. Ask an administrator to look, or for the permission.`] }
    : { notChecked: ["whether you may see everyone's sign-ins"], gaps: [`We could not find out whether you have ${need}. Without it Salesforce may show you only your own sign-ins and does not say so, so failed sign-ins of others may be missing.`] };
}

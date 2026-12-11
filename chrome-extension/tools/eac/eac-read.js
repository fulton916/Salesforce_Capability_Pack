// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for the Einstein Activity Capture page that the User access page does not need (read-only: SELECT only).
// Never put a WHERE on UserEmailCalendarSync or ActivityUsrConnectionStatus; a WHERE on User or PermissionSetAssignment is fine.
// The main reads (readEacRaw, readUserEac) are in shared/eac-read.js.

import { chunk } from "../../shared/sfconn.js";
import { queryPaged, safeIds, fieldMissing, EAC_PERMISSION_FIELDS } from "../../shared/eac-read.js";
import { userLookupQueries, permissionQuery, permissionRowFrom, PERMISSION_BATCH, PERMISSION_READ_FAILED } from "./eac-changes.js";

export const PERMISSION_INCOMPLETE = "The permission assignments of these users could not be read completely, so no preview was made: it could leave out permissions that must be removed. Try again.";

/**
 * Look up pasted usernames or emails (issue #42): SELECT only, on User (a WHERE on User is fine; never on the two EAC
 * objects), in batches, values escaped by soqlString inside userLookupQueries. Returns the User records found.
 */
export async function readPastedUsers(api, tokens, { onCount = () => {} } = {}) {
  const out = [];
  for (const soql of userLookupQueries(tokens)) {
    out.push(...(await queryPaged(api, soql, () => {}, { strict: true }))); // whole or an error: a short list would call people "not found"
    onCount(out.length);
  }
  return out;
}

/**
 * The permission assignments that give these users Einstein Activity Capture (issue #42, for Remove and Move). SELECT only; the
 * WHERE is on PermissionSetAssignment (never on the two EAC objects); users go in batches of 200. If a permission field does not
 * exist in this org, the other is used (the same fallback as readEacAccessUserIds); if both fail it throws a plain error.
 * Returns the rows as permissionRowFrom gives them.
 */
export async function readEacPermissionAssignments(api, userIds, { onCount = () => {} } = {}) {
  const [a, b] = EAC_PERMISSION_FIELDS;
  const tooShort = (e) => Object.assign(new Error(PERMISSION_INCOMPLETE), { cause: e, raw: e?.message || "", incomplete: true });
  const both = `PermissionSet.${a} = true OR PermissionSet.${b} = true`;
  const alone = [`PermissionSet.${a} = true`, `PermissionSet.${b} = true`];
  const byId = new Map();
  const add = (list) => { for (const r of list) byId.set(r.Id, r); onCount(byId.size); };
  let separate = false;
  let first = null;
  let unread = false; // true once an answer came from the plain query: the flags were not read
  let extra = true; // the session and license fields; dropped for good if this org's API version lacks one
  const ask = async (part, cond) => {
    if (extra) {
      try { return await queryPaged(api, permissionQuery(part, cond, { extra: true }), () => {}, { strict: true }); } catch (e) { if (e?.incomplete) throw tooShort(e); first = first || e; extra = false; }
    }
    try {
      const plain = await queryPaged(api, permissionQuery(part, cond, { extra: false }), () => {}, { strict: true });
      unread = true;
      return plain;
    } catch (e) {
      if (e?.incomplete) throw tooShort(e);
      extra = true; // the plain query fails too, so the extra fields were not the problem (a permission field may be missing)
      throw e;
    }
  };
  for (const part of chunk(safeIds(userIds), PERMISSION_BATCH)) {
    if (!separate) {
      try { add(await ask(part, both)); continue; } catch (e) { if (e?.incomplete) throw e; first = e; separate = true; }
    }
    // One of the two fields may not exist in this org: ask each alone and use every answer that works.
    let worked = false;
    for (const cond of alone) {
      try { add(await ask(part, cond)); worked = true; } catch (e) {
        if (e?.incomplete) throw e;
        if (!fieldMissing(e)) { const err = new Error(PERMISSION_READ_FAILED); err.cause = e; err.raw = e?.message || ""; throw err; } // a broken answer is not a field that does not exist
      }
    }
    if (!worked) {
      const err = new Error(PERMISSION_READ_FAILED);
      err.cause = first;
      err.raw = first?.message || "";
      throw err;
    }
  }
  const rows = [...byId.values()].map(permissionRowFrom);
  // Still an array. `flagsUnread` tells the plan that no set could be checked for activation or a license (issue #90).
  if (unread) { rows.flagsUnread = true; rows.flagsRaw = first?.message || ""; }
  return rows;
}

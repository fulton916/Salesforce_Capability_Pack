// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Read flows from an org (the shared reads live in shared/flows-read.js). Read-only: every call is a GET (a SOQL query or a describe) through SfApi.
// Nothing is written to the org and nothing is stored. The flow contents live in a Map the caller owns,
// in memory, for the page session only.

import { soqlString } from "../../shared/sfconn.js";
import { pickByDeveloperName, isObjectId, isFieldId } from "../../shared/urlcontext.js";

/** Objects the picker offers although describeGlobal says queryable: false (issue #316). Open Activity and Activity History are
 *  read-only lists Salesforce builds from tasks and events; both can be described (37 fields each in a developer org, checked
 *  2026-12-20) and layouts and reports name their fields. Exact API names: no other non-queryable object is offered. */
export const NON_QUERYABLE_OBJECTS = ["OpenActivity", "ActivityHistory"];

/** The four objects Salesforce shows as "Activity" in reports (columns `Activity.<Field>`) and stores custom fields for under
 *  CustomField.TableEnumOrId = "Activity" (issue #322): Task and Event, and the two views built from them. */
export const ACTIVITY_OBJECTS = ["Task", "Event", ...NON_QUERYABLE_OBJECTS];

/** The objects the picker offers, from describeGlobal's `sobjects`: [{name, label}]. Everything with queryable !== false, plus
 *  the NON_QUERYABLE_OBJECTS by exact name. The label falls back to the name. Pure. */
export function pickableObjects(sobjects) {
  return (Array.isArray(sobjects) ? sobjects : [])
    .filter((s) => s && s.name && (s.queryable !== false || NON_QUERYABLE_OBJECTS.includes(s.name)))
    .map((s) => ({ name: s.name, label: s.label || s.name }));
}

export { readFlowList, versionsToRead, readFlowVersion, readVersions, whyUnreadable } from "../../shared/flows-read.js";

const isActivity = (o) => String(o).toLowerCase() === "activity";

/** Turn what a Setup address held (API names or Ids) into API names, using the org. Reads: Tooling CustomObject and CustomField
 *  by Id, then the org's own list of names to settle the suffix. The object "Activity" (it has no describe) becomes Task, or
 *  Event when only Event has the field (#328); a field on neither, or no field, gives Task and "". Returns {object, field,
 *  notes}; a part that cannot be turned into a name comes back "". */
export async function resolveContext(api, { object = "", field = "" } = {}) {
  const notes = [];
  let obj = object;
  let fld = field;
  let parts = null; // developer name and namespace of a custom field given by Id
  try {
    if (isFieldId(fld)) {
      const { records } = await api.query(
        `SELECT DeveloperName, NamespacePrefix, TableEnumOrId FROM CustomField WHERE Id = ${soqlString(fld)}`, { tooling: true });
      const r = records[0];
      fld = "";
      if (r) {
        parts = { dev: r.DeveloperName, ns: r.NamespacePrefix || "" };
        if (r.TableEnumOrId && (!obj || isObjectId(obj))) obj = r.TableEnumOrId; // an object name, or an 01I Id
      }
    }
    if (isObjectId(obj)) {
      const { records } = await api.query(
        `SELECT DeveloperName, NamespacePrefix FROM CustomObject WHERE Id = ${soqlString(obj)}`, { tooling: true });
      const r = records[0];
      const names = r ? (await api.describeGlobal()).sobjects.map((s) => s.name) : [];
      obj = r ? pickByDeveloperName(names, r.NamespacePrefix || "", r.DeveloperName) : "";
    }
    if (isActivity(obj)) {
      // Salesforce files custom activity fields under "Activity", which cannot be described (404): use Task, or Event when only Event has the field (#328).
      const asked = fld.toLowerCase();
      const want = parts ? (names) => pickByDeveloperName(names, parts.ns, parts.dev)
        : fld ? (names) => names.find((n) => n.toLowerCase() === asked) || "" : null;
      obj = "Task";
      fld = "";
      if (want) {
        for (const o of ["Task", "Event"]) {
          const found = want((await api.describe(o)).fields.map((f) => f.name));
          if (found) { obj = o; fld = found; break; }
        }
      }
    } else if (parts && obj) {
      const d = await api.describe(obj);
      fld = pickByDeveloperName(d.fields.map((f) => f.name), parts.ns, parts.dev);
    }
  } catch (e) {
    notes.push(`Could not turn the address of this Setup page into names (${e.message}).`);
    if (isActivity(obj)) obj = "Task";
    if (isObjectId(obj)) obj = "";
    if (isFieldId(fld)) fld = "";
  }
  return { object: obj, field: fld, notes };
}

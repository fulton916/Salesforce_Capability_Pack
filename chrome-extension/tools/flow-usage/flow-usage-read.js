// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Read flows from an org (the shared reads live in shared/flows-read.js). Read-only: every call is a GET (a SOQL query or a describe) through SfApi.
// Nothing is written to the org and nothing is stored. The flow contents live in a Map the caller owns,
// in memory, for the page session only.

import { soqlString } from "../../shared/sfconn.js";
import { pickByDeveloperName, isObjectId, isFieldId } from "../../shared/urlcontext.js";

export { readFlowList, versionsToRead, readFlowVersion, readVersions, whyUnreadable } from "../../shared/flows-read.js";

/** Turn what a Setup address held (API names or Ids) into API names, using the org. Reads: Tooling CustomObject and CustomField
 *  by Id, then the org's own list of names to settle the suffix. Returns {object, field, notes}; a part that cannot be
 *  turned into a name comes back "". */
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
    if (parts && obj) {
      const d = await api.describe(obj);
      fld = pickByDeveloperName(d.fields.map((f) => f.name), parts.ns, parts.dev);
    }
  } catch (e) {
    notes.push(`Could not turn the address of this Setup page into names (${e.message}).`);
    if (isObjectId(obj)) obj = "";
    if (isFieldId(fld)) fld = "";
  }
  return { object: obj, field: fld, notes };
}

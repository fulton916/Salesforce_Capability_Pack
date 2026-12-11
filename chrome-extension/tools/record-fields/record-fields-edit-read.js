// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "All fields of this record", changing a value: the two reads the editing needs. GET only, through SfApi. Nothing is sent from here.
//   - the values a picklist may take for the record's record type (UI API, GET)
//   - the record a pasted Id or address stands for, for a lookup (a query, never a record GET, which would change "Recently viewed")
import { soqlString } from "../../shared/sfconn.js";
import { looksLikeId } from "../../shared/recordid.js";
import { NAME_RE, parseInput } from "./record-fields-logic.js";
import { lookupObjectOk } from "./record-fields-edit-logic.js";

/** What the UI API says a picklist may take for a record type: {values: [{label, value, validFor}], controllerValues} or null when it cannot be read. */
export async function readPicklistUi(api, object, recordTypeId, field) {
  if (!NAME_RE.test(object) || !NAME_RE.test(field) || !looksLikeId(recordTypeId)) return null;
  try {
    const body = await api.get(`/services/data/v${api.apiVersion}/ui-api/object-info/${object}/picklist-values/${recordTypeId}/${field}`);
    return Array.isArray(body?.values) ? { values: body.values, controllerValues: body.controllerValues || {} } : null;
  } catch { return null; }
}

/** The record a lookup's typed text stands for. {ok: true, id, name, objectName, objectLabel} or {ok: false, why}.
 *  Throws only for an expired login or a lost connection. */
export async function readLookup(api, f, text) {
  const p = parseInput(text);
  if (p.error) return { ok: false, why: p.error };
  const objects = (await api.describeGlobal()).sobjects || [];
  const target = objects.find((o) => o.keyPrefix === p.id.slice(0, 3));
  if (!target || !NAME_RE.test(target.name)) return { ok: false, why: "No object that you can read uses the start of that Id, so it is not the Id of a record in this org." };
  const labelOf = (n) => objects.find((o) => o.name === n)?.label || n;
  const fits = lookupObjectOk(f, target.name, labelOf);
  if (!fits.ok) return fits;
  const fail = (e) => {
    if (e?.status === 401 || !e?.status) throw e;
    if (e?.errorCode === "MALFORMED_ID" || (e?.errorCode === "INVALID_QUERY_FILTER_OPERATOR" && /invalid ID/i.test(e?.message || ""))) return { ok: false, why: "Salesforce says that is not a valid record Id. Check it for a typo (an Id of 15 characters is case sensitive)." };
    return { ok: false, why: `Salesforce did not let this page read that ${target.label} record.` };
  };
  let nameField;
  try { nameField = ((await api.describe(target.name)).fields || []).find((x) => x.nameField)?.name; } catch (e) { return fail(e); }
  if (!nameField || !NAME_RE.test(nameField)) return { ok: false, why: `This page cannot read the name of this kind of record: ${target.label}.` };
  try {
    const { records } = await api.query(`SELECT Id, ${nameField} FROM ${target.name} WHERE Id = ${soqlString(p.id)} LIMIT 1`);
    if (!records[0]) return { ok: false, why: `Salesforce found no ${target.label} record with that Id that you can see.` };
    return { ok: true, id: records[0].Id, name: String(records[0][nameField] ?? records[0].Id), objectName: target.name, objectLabel: target.label };
  } catch (e) { return fail(e); }
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for rule criteria (shared by the record access page and the case routing page): which of the wanted fields an object has
// with a type that can be compared, and one record's values of them. SELECT and describe only.

import { soqlString } from "./sfconn.js";

const IDENT = /^[A-Za-z0-9_]+$/;

// Field types whose value can be compared with a text, number, true/false or null written in a rule.
export const SHARING_FIELD_TYPES = new Set(["multipicklist", "string", "picklist", "id", "reference", "boolean", "int", "double", "currency", "percent", "email", "phone", "url", "textarea", "date"]);
export const RULE_FIELD_TYPES = new Set(["string", "picklist", "id", "reference", "boolean", "int", "double", "currency", "percent", "email", "phone", "url", "textarea"]);

/** Of the wanted field names, the ones this object has (by describe, any case) with a type that can be compared. API names only. */
export async function usableFields(api, objectApi, wanted, types = RULE_FIELD_TYPES) {
  if (!wanted.length) return [];
  const d = await api.describe(objectApi);
  const byLower = new Map((d.fields || []).map((f) => [f.name.toLowerCase(), f]));
  return wanted.map((w) => byLower.get(w.toLowerCase())).filter((f) => f && IDENT.test(f.name) && types.has(f.type)).map((f) => f.name);
}

/** One SELECT of the given fields from one record; {fieldName: value} (Salesforce returns ids as 18 characters). */
export async function readFieldValues(api, objectApi, id, fields) {
  if (!fields.length) return {};
  const { records } = await api.query(`SELECT ${fields.join(", ")} FROM ${objectApi} WHERE Id = ${soqlString(id)}`);
  const r = records[0] || {};
  return Object.fromEntries(fields.map((f) => [f, r[f] ?? null]));
}

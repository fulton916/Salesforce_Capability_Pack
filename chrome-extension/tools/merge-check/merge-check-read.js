// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "What happens if I merge these accounts?". GET only, through shared/sfconn.js: describes, SOQL (data and Tooling)
// and the page layouts. Accounts are read with queries only (a record GET would change "Recently viewed"). Nothing is written
// or stored.
//
// `readMergeFacts(api, {ids}, {progress, shouldStop, now})` returns the facts merge-check-logic.js `analyze` turns into the
// answer. Only the account read (with its describe) is fatal, and a 401. Every other part is read on its own:
//   {state: "read", ...}, {state: "unreadable", raw}, {state: "stopped"} (not reached after Stop) or
//   {state: "off", object}: the org does not have that object, or the user cannot see it. Only "read" is ever counted.

import { soqlString, useNewestVersion, chunk } from "../../shared/sfconn.js";
import { isSalesforceId } from "../../shared/users-logic.js";
import { PlainError } from "../../shared/permission-logic.js";
import { NAME_RE } from "../../shared/field-edit-logic.js";
import { currentUserId } from "../../shared/current-user.js";
import { FACTS_SCHEMA, MASTER_RECORD_TYPE, ROW_PARTS, SHARE_LEVELS, rowPartFor, sameId, skipReason, isEmpty } from "./merge-check-logic.js";

const MAX_IN_FLIGHT = 6;
export const MAX_ENCODED_QUERY = 9000; // the encoded address of one account query stays under this
const NAME_BATCH = 100;
const PARENT_LEVELS = 5; // parents per query
const MAX_LEVELS = 50;

const rawOf = (e) => [e?.errorCode, e?.message || String(e || "")].filter(Boolean).join(": ");
const inList = (ids) => `(${ids.map(soqlString).join(",")})`;
const queryUrl = (api, soql) => `/services/data/v${api.apiVersion}/query/?q=${encodeURIComponent(soql)}`;
const accountQuery = (names, ids) => `SELECT ${names} FROM Account WHERE Id IN ${inList(ids)} LIMIT 3`;

/** The field names split into groups whose query address stays under MAX_ENCODED_QUERY characters (Id is added to each). */
export function splitFields(api, ids, names) {
  const groups = [];
  let cur = [];
  for (const n of names) {
    if (cur.length && queryUrl(api, accountQuery(["Id", ...cur, n].join(", "), ids)).length > MAX_ENCODED_QUERY) { groups.push(cur); cur = []; }
    cur.push(n);
  }
  if (cur.length) groups.push(cur);
  return groups;
}

/** All rows of a query, or an error when Salesforce kept some back. */
async function allRows(api, soql, options) {
  const { records, totalSize } = await api.query(soql, options);
  if (records.length < totalSize) throw new Error(`Only ${records.length} of ${totalSize} rows were returned.`);
  return records;
}

/** The accounts, every field. Returns {records, notReturned: [field names]}. */
async function readAccounts(api, ids, fieldNames) {
  const stop = (e) => e?.status === 401 || !e?.status; // an expired login or a lost connection stops the whole read
  try {
    return { records: await allRows(api, accountQuery("FIELDS(ALL)", ids)), answered: fieldNames };
  } catch (e) {
    if (stop(e)) throw e;
    // Salesforce refused FIELDS(ALL): ask for the fields by name, in as many queries as the address needs.
  }
  const rows = new Map();
  const answered = [];
  let first = null;
  let ok = false;
  for (const group of splitFields(api, ids, fieldNames.filter((n) => n !== "Id"))) {
    try {
      for (const r of await allRows(api, accountQuery(["Id", ...group].join(", "), ids))) rows.set(r.Id, { ...rows.get(r.Id), ...r });
      ok = true;
      answered.push(...group);
    } catch (e) {
      if (stop(e)) throw e;
      first ||= e;
    }
  }
  if (!ok) throw new PlainError(`Salesforce did not let this page read the accounts. ${first?.message || ""}`.trim());
  return { records: [...rows.values()], answered: ["Id", ...answered] };
}

/** Every field on a layout: {field: editable}. State and country codes also stand for the text field beside them. */
export function layoutFields(layout) {
  const fields = {};
  const put = (name, editable) => { fields[name] = fields[name] === true || editable; };
  const walk = (c, editable) => {
    if (c?.type === "Field" && c.value) {
      put(c.value, editable);
      const code = /^(.*)(State|Country)Code$/.exec(c.value);
      if (code) put(`${code[1]}${code[2]}`, editable);
    }
    for (const part of c?.components || []) walk(part, editable);
  };
  for (const section of layout?.detailLayoutSections || []) {
    for (const row of section.layoutRows || []) {
      for (const item of row.layoutItems || []) for (const c of item.layoutComponents || []) walk(c, item.editableForUpdate === true);
    }
  }
  return fields;
}

async function readLayouts(api, recordTypes) {
  const base = `/services/data/v${api.apiVersion}/sobjects/Account/describe/layouts`;
  const all = await api.get(base);
  const byId = new Map((all?.layouts || []).map((l) => [l.id, l]));
  const byRecordType = {};
  for (const rt of recordTypes) {
    const mapping = (all?.recordTypeMappings || []).find((m) => sameId(m.recordTypeId, rt));
    let layout = mapping && byId.get(mapping.layoutId);
    if (!layout && mapping) layout = await api.get(`${base}/${rt}`); // several record types: the list can come without the layouts
    if (layout?.detailLayoutSections) byRecordType[rt] = layoutFields(layout);
  }
  if (!Object.keys(byRecordType).length) throw new Error("Salesforce did not return a page layout for these accounts.");
  return { byRecordType };
}

/** The accounts above each account, five levels a query. `end`: "top", "loop", "limit" (50 levels) or "hidden" (cannot be seen). */
async function readChains(api, ids) {
  const select = ["Id", ...Array.from({ length: PARENT_LEVELS }, (_, i) => `${"Parent.".repeat(i)}ParentId`)].join(", ");
  const chains = Object.fromEntries(ids.map((id) => [id, { above: [], end: "" }]));
  let open = ids.map((id) => ({ start: id, at: id }));
  while (open.length) {
    const rows = await allRows(api, `SELECT ${select} FROM Account WHERE Id IN ${inList([...new Set(open.map((o) => o.at))])}`);
    const next = [];
    for (const o of open) {
      const chain = chains[o.start];
      let row = rows.find((r) => sameId(r.Id, o.at));
      if (!row) { chain.end = "hidden"; continue; }
      let found = 0;
      for (let level = 0; level < PARENT_LEVELS && row?.ParentId && !chain.end; level++, row = row.Parent) {
        const parent = row.ParentId;
        if (sameId(parent, o.start) || chain.above.some((x) => sameId(x, parent))) { chain.end = "loop"; break; }
        chain.above.push(parent);
        found++;
        if (chain.above.length >= MAX_LEVELS) chain.end = "limit";
      }
      if (chain.end) continue;
      if (!found) chain.end = "top";
      else next.push({ start: o.start, at: chain.above[chain.above.length - 1] });
    }
    open = next;
  }
  return { chains };
}

/** One row read per object that is read as rows: {soql(ids), map(row)}. */
const ROW_READS = {
  territories: {
    soql: (ids) => `SELECT ObjectId, Territory2Id, Territory2.Name, AssociationCause FROM ObjectTerritory2Association WHERE ObjectId IN ${inList(ids)}`,
    map: (r) => ({ accountId: r.ObjectId, territoryId: r.Territory2Id, name: r.Territory2?.Name || "", cause: r.AssociationCause }),
  },
  roles: {
    soql: (ids) => `SELECT AccountId, ContactId, Role, IsPrimary FROM AccountContactRole WHERE AccountId IN ${inList(ids)}`,
    map: (r) => ({ accountId: r.AccountId, contactId: r.ContactId, role: r.Role || "", primary: r.IsPrimary === true }),
  },
  files: {
    soql: (ids) => `SELECT ContentDocumentId, LinkedEntityId FROM ContentDocumentLink WHERE LinkedEntityId IN ${inList(ids)}`,
    map: (r) => ({ accountId: r.LinkedEntityId, documentId: r.ContentDocumentId }),
  },
  groups: {
    soql: (ids) => `SELECT RecordId, CollaborationGroupId FROM CollaborationGroupRecord WHERE RecordId IN ${inList(ids)}`,
    map: (r) => ({ accountId: r.RecordId, groupId: r.CollaborationGroupId }),
  },
  partners: {
    soql: (ids) => `SELECT AccountFromId, AccountToId FROM Partner WHERE AccountFromId IN ${inList(ids)}`,
    map: (r) => ({ accountId: r.AccountFromId, toId: r.AccountToId }),
  },
  approvals: {
    soql: (ids) => `SELECT TargetObjectId, Status FROM ProcessInstance WHERE TargetObjectId IN ${inList(ids)}`,
    map: (r) => ({ accountId: r.TargetObjectId, status: r.Status }),
  },
  relations: {
    soql: (ids) => `SELECT AccountId, ContactId, Contact.Name, IsDirect, Roles FROM AccountContactRelation WHERE AccountId IN ${inList(ids)}`,
    map: (r) => ({ accountId: r.AccountId, contactId: r.ContactId, contactName: r.Contact?.Name || "", direct: r.IsDirect === true, roles: r.Roles || "" }),
  },
};

/** Manual shares with their access levels. Which level fields there are comes from the describe (ContactAccessLevel is not in
 *  every org). Without the describe the shares are still read, and the levels are named as not compared. */
async function readShares(api, ids) {
  let levels = [];
  let levelRaw = "";
  try {
    const have = new Set(((await api.describe("AccountShare")).fields || []).map((f) => f.name));
    levels = SHARE_LEVELS.filter((n) => have.has(n));
    if (!levels.length) levelRaw = "The describe of AccountShare lists no access level fields.";
  } catch (e) {
    if (e?.status === 401) throw e;
    levelRaw = rawOf(e);
  }
  const extra = levels.map((n) => `, ${n}`).join("");
  const rows = await allRows(api, `SELECT AccountId, UserOrGroupId, UserOrGroup.Name${extra} FROM AccountShare WHERE AccountId IN ${inList(ids)} AND RowCause = 'Manual'`);
  return {
    levelRaw,
    rows: rows.map((r) => ({ accountId: r.AccountId, userOrGroupId: r.UserOrGroupId, name: r.UserOrGroup?.Name || "", levels: Object.fromEntries(levels.map((n) => [n, r[n]])) })),
  };
}

async function readTeam(api, ids) {
  let uniqueFields = [];
  let uniqueRaw = "";
  try {
    const d = await api.describe("AccountTeamMember");
    uniqueFields = (d.fields || []).filter((f) => f.custom && f.unique && NAME_RE.test(f.name)).map((f) => ({ name: f.name, label: f.label || f.name }));
  } catch (e) {
    if (e?.status === 401) throw e;
    uniqueRaw = rawOf(e);
  }
  const extra = uniqueFields.map((f) => `, ${f.name}`).join("");
  const rows = await allRows(api, `SELECT AccountId, UserId, User.Name, TeamMemberRole${extra} FROM AccountTeamMember WHERE AccountId IN ${inList(ids)}`);
  return {
    uniqueFields, uniqueRaw,
    rows: rows.map((r) => ({ accountId: r.AccountId, userId: r.UserId, userName: r.User?.Name || "", role: r.TeamMemberRole || "", unique: Object.fromEntries(uniqueFields.map((f) => [f.name, r[f.name]])) })),
  };
}

/** The count of one lookup per account: a GROUP BY, or one COUNT() per account when Salesforce refuses that. */
async function countKind(api, object, field, ids) {
  const counts = Object.fromEntries(ids.map((id) => [id, 0]));
  try {
    for (const r of await allRows(api, `SELECT ${field} p, COUNT(Id) n FROM ${object} WHERE ${field} IN ${inList(ids)} GROUP BY ${field}`)) {
      const id = ids.find((x) => sameId(x, r.p));
      if (id) counts[id] = r.n;
    }
  } catch (e) {
    if (e?.errorCode !== "MALFORMED_QUERY" && e?.errorCode !== "INVALID_FIELD") throw e;
    for (const id of ids) {
      const n = await api.count(`SELECT COUNT() FROM ${object} WHERE ${field} = ${soqlString(id)}`);
      if (!Number.isInteger(n)) throw new Error("Salesforce did not return a count.");
      counts[id] = n;
    }
  }
  return { counts };
}

/** Run jobs, a few at a time. */
async function pool(jobs) {
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) await jobs[next++]();
  };
  await Promise.all(Array.from({ length: MAX_IN_FLIGHT }, worker));
}

export async function readMergeFacts(api, { ids } = {}, opts = {}) {
  const progress = opts.progress || (() => {});
  const shouldStop = opts.shouldStop || (() => false);
  const now = opts.now || new Date();
  const given = ids || [];
  if (given.length < 2 || given.length > 3 || given.some((id) => typeof id !== "string" || !id.startsWith("001") || !isSalesforceId(id))) throw new PlainError("Give two or three account Ids.");
  await useNewestVersion(api);
  progress("Reading the accounts…");

  const describe = await api.describe("Account");
  const fields = (describe.fields || []).filter((f) => NAME_RE.test(f.name || "")).map((f) => ({ name: f.name, label: f.label || f.name, type: f.type, calculated: f.calculated === true, length: f.length, htmlFormatted: f.htmlFormatted === true, encrypted: f.encrypted === true, compoundFieldName: f.compoundFieldName || null, referenceTo: f.referenceTo || [] }));
  const { records, answered } = await readAccounts(api, given, fields.map((f) => f.name));
  const accounts = given.map((id, i) => {
    const r = records.find((x) => sameId(x.Id, id));
    if (!r) throw new PlainError(`Account ${i + 1} (${id}) was not found in this org, or you cannot see it.`);
    const { attributes, ...values } = r;
    return { id: r.Id, values };
  });
  const all = accounts.map((a) => a.id);
  // A field is returned when its query answered and every account has it.
  const got = new Set(answered);
  const compound = new Set(fields.map((f) => f.compoundFieldName).filter(Boolean));
  const notReturned = fields.filter((f) => !(compound.has(f.name) && f.name !== "Name") && (!got.has(f.name) || accounts.some((a) => a.values[f.name] === undefined))).map((f) => f.name);

  let ended = false; // a 401: nothing more is started
  let known = null; // the objects this user can see (null: the list could not be read, so each one is tried)
  const part = async (object, fn) => {
    if (ended || shouldStop()) return { state: "stopped" };
    if (object && known && !known.has(object)) return { state: "off", object };
    try {
      return { state: "read", ...(await fn()) };
    } catch (e) {
      if (e?.status === 401) { ended = true; throw e; }
      if (object && e?.errorCode === "INVALID_TYPE") return { state: "off", object };
      return { state: "unreadable", raw: rawOf(e) };
    }
  };

  let global = [];
  let objectListRaw = "";
  if (!shouldStop()) {
    try {
      global = (await api.describeGlobal())?.sobjects || [];
      if (global.length) known = new Set(global.map((o) => o.name));
      else objectListRaw = "The list came back empty.";
    } catch (e) {
      if (e?.status === 401) throw e;
      objectListRaw = rawOf(e);
    }
  }

  const parts = {};
  const names = {};
  const nameProblems = [];
  const jobs = [];
  const job = (id, object, fn) => jobs.push(async () => { parts[id] = await part(object, fn); });

  // Names of the lookups that differ, and of every owner.
  const wanted = new Map(); // object name (or "") -> Set of Ids
  for (const f of fields.filter((x) => x.type === "reference")) {
    const values = accounts.map((a) => a.values[f.name]);
    if (f.name !== "OwnerId" && values.every((v) => v === values[0])) continue;
    for (const v of values) {
      if (isEmpty(v)) continue;
      const object = global.find((o) => o.keyPrefix === str3(v))?.name || (f.referenceTo.length === 1 ? f.referenceTo[0] : "");
      if (!wanted.has(object)) wanted.set(object, new Set());
      wanted.get(object).add(v);
    }
  }
  for (const [object, set] of wanted) {
    jobs.push(async () => {
      if (ended || shouldStop()) { nameProblems.push({ what: `Names of ${object || "linked records"}`, raw: "Stopped before they were read." }); return; }
      try {
        if (!object || !NAME_RE.test(object)) throw new Error("The kind of record could not be told from the Id.");
        const nameField = ((await api.describe(object)).fields || []).find((f) => f.nameField)?.name;
        if (!nameField || !NAME_RE.test(nameField)) throw new Error("This kind of record has no name to show.");
        for (const group of chunk([...set], NAME_BATCH)) {
          for (const r of await allRows(api, `SELECT Id, ${nameField} FROM ${object} WHERE Id IN ${inList(group)}`)) if (r[nameField]) names[group.find((x) => sameId(x, r.Id)) || r.Id] = String(r[nameField]);
        }
        const lost = [...set].filter((id) => !names[id]);
        if (lost.length) nameProblems.push({ what: `Names of ${object}`, raw: `${lost.length} of ${set.size} could not be found or seen.` });
      } catch (e) {
        if (e?.status === 401) { ended = true; throw e; }
        nameProblems.push({ what: `Names of ${object || "linked records"}`, raw: rawOf(e) });
      }
    });
  }

  const recordTypes = [...new Set(accounts.map((a) => a.values.RecordTypeId || MASTER_RECORD_TYPE))];
  job("layout", "", () => readLayouts(api, recordTypes));
  job("hierarchy", "", () => readChains(api, all));
  job("rules", "", async () => ({
    rows: (await allRows(api, "SELECT Id, ValidationName, ErrorMessage FROM ValidationRule WHERE Active = true AND EntityDefinition.QualifiedApiName = 'Account'", { tooling: true }))
      .map((r) => ({ id: r.Id, name: r.ValidationName, message: r.ErrorMessage || "", formulaState: "stopped", formula: "", raw: "" })),
  }));
  job("access", "", async () => {
    const { id } = await currentUserId(api);
    const rows = await allRows(api, `SELECT RecordId, HasDeleteAccess, HasEditAccess FROM UserRecordAccess WHERE UserId = ${soqlString(id)} AND RecordId IN ${inList(all)}`);
    return { rows: Object.fromEntries(rows.map((r) => [r.RecordId, { delete: r.HasDeleteAccess === true, edit: r.HasEditAccess === true }])) };
  });
  job("team", ROW_PARTS.team.object, () => readTeam(api, all));
  job("shares", ROW_PARTS.shares.object, () => readShares(api, all));
  for (const [id, read] of Object.entries(ROW_READS)) job(id, ROW_PARTS[id].object, async () => ({ rows: (await allRows(api, read.soql(all))).map(read.map) }));

  // One count per lookup to Account that is not read as rows above.
  const kinds = [];
  const skipped = [];
  const lookups = new Map();
  for (const c of describe.childRelationships || []) {
    const object = c.childSObject, field = c.field;
    if (!object || !field || object.endsWith("ChangeEvent")) continue;
    lookups.set(`${object}.${field}`, { object, field });
  }
  const labelOf = (o) => global.find((x) => x.name === o)?.label || o;
  for (const { object, field } of lookups.values()) {
    const why = skipReason(object, field);
    if (why) { skipped.push({ object, field, why }); continue; }
    if (rowPartFor(object, field)) continue;
    if (!NAME_RE.test(object) || !NAME_RE.test(field)) { skipped.push({ object, field, why: "Its name cannot be put in a query." }); continue; }
    const kind = { id: `${object}.${field}`, object, field, objectLabel: labelOf(object), fieldLabel: field, multiple: false };
    kinds.push(kind);
    jobs.push(async () => Object.assign(kind, await part("", () => countKind(api, object, field, all))));
  }

  // The field is named only when more than one lookup of an object is counted (Task's other lookup is skipped: just "Task").
  for (const k of kinds) k.multiple = kinds.some((x) => x !== k && x.object === k.object);

  /** One query per rule: Salesforce gives `Metadata` only to a query that returns one record. */
  async function readFormulas(rules) {
    let n = 0;
    await pool(rules.map((rule) => async () => {
      if (ended || shouldStop()) return;
      try {
        const [row] = await allRows(api, `SELECT Id, Metadata FROM ValidationRule WHERE Id = ${soqlString(rule.id)}`, { tooling: true });
        if (!row) throw new Error("The rule was not returned.");
        const formula = row.Metadata?.errorConditionFormula;
        Object.assign(rule, { formulaState: "read", formula: typeof formula === "string" ? formula : "" });
      } catch (e) {
        if (e?.status === 401) { ended = true; throw e; }
        Object.assign(rule, { formulaState: "unreadable", raw: rawOf(e) });
      }
      progress(`Reading the validation rule formulas (${++n} of ${rules.length})…`);
    }));
  }

  let done = 0;
  await pool(jobs.map((j) => async () => {
    await j();
    progress(`Reading what is on these accounts (${++done} of ${jobs.length})…`);
  }));

  await readFormulas(parts.rules?.rows || []);

  // Field labels, only where an object has several lookups to Account and there is something to show.
  await pool(kinds.filter((k) => k.multiple && !shouldStop() && (k.state !== "read" || Object.values(k.counts).some(Boolean))).map((k) => async () => {
    try {
      k.fieldLabel = ((await api.describe(k.object)).fields || []).find((f) => f.name === k.field)?.label || k.field;
    } catch (e) {
      if (e?.status === 401) throw e; // otherwise the API name is shown
    }
  }));

  return {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: api.apiVersion, versionListFailed: api.versionListFailed === true, objectListRaw,
    stopped: [...Object.values(parts), ...kinds].some((p) => p.state === "stopped") || (parts.rules?.rows || []).some((r) => r.formulaState === "stopped"),
    accounts, fields: fields.map(({ referenceTo, ...f }) => f), notReturned, names, nameProblems, parts, kinds, skipped,
  };
}

const str3 = (v) => String(v).slice(0, 3);

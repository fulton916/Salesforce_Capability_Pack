// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "Why is this account in this territory, or not?". GET only: SOQL and the Account describe, through shared/sfconn.js.
// Nothing is written and nothing is stored.
//
// `readTerritoryFacts(api, {accountId, modelId}, {progress, shouldStop, now})` returns the facts territory-check-logic.js `analyze`
// turns into the answer (schema "sf-territory-check/1"). Only the account read is fatal (and a 401, which stops everything). Every
// other part is read on its own and has a state: {state: "read"}, {state: "unreadable", raw} or {state: "stopped"}. `tm` is "off"
// when Salesforce answers INVALID_TYPE for Territory2Model.

import { soqlString, chunk, useNewestVersion } from "../../shared/sfconn.js";
import { isSalesforceId } from "../../shared/users-logic.js";
import { PlainError } from "../../shared/permission-logic.js";
import { FACTS_SCHEMA, chooseModel, describeAccount, fieldsNeeded } from "./territory-check-logic.js";

const MAX_IN_FLIGHT = 4;
const PER_QUERY = 200; // Ids in one IN list; the address stays short enough
const rawOf = (e) => [e?.errorCode, e?.message || String(e || "")].filter(Boolean).join(": ");
const key = (id) => String(id || "").slice(0, 15);

/** An Id that is safe to put in a query. Anything else is refused before any request is sent. */
function checkedId(id, what) {
  if (typeof id !== "string" || !isSalesforceId(id)) throw new PlainError(`That does not look like ${what} Id.`);
  return id;
}
const idList = (ids, what) => ids.map((i) => soqlString(checkedId(i, what))).join(", ");

export const Q = {
  account: (id) => `SELECT Id, Name, LastModifiedDate, CreatedDate FROM Account WHERE Id = ${soqlString(id)}`,
  models: () => "SELECT Id, Name, DeveloperName, State, LastRunRulesEndDate, ActivatedDate, CreatedDate FROM Territory2Model",
  members: (id) => `SELECT Territory2Id, AssociationCause, LastModifiedDate, LastModifiedBy.Name FROM ObjectTerritory2Association WHERE ObjectId = ${soqlString(id)}`,
  territories: (modelId) => `SELECT Id, Name, DeveloperName, ParentTerritory2Id FROM Territory2 WHERE Territory2ModelId = ${soqlString(checkedId(modelId, "a territory model"))}`,
  rules: (modelId) => `SELECT Id, MasterLabel, DeveloperName, IsActive, BooleanFilter, ObjectType, LastModifiedDate FROM ObjectTerritory2AssignmentRule WHERE Territory2ModelId = ${soqlString(checkedId(modelId, "a territory model"))}`,
  items: (ids) => `SELECT RuleId, Field, Operation, Value, SortOrder, LastModifiedDate FROM ObjectTerritory2AssignmentRuleItem WHERE RuleId IN (${idList(ids, "a rule")})`,
  links: (ids) => `SELECT RuleId, Territory2Id, IsInherited, LastModifiedDate FROM RuleTerritory2Association WHERE RuleId IN (${idList(ids, "a rule")})`,
  others: (ids) => `SELECT Id, Name, Territory2ModelId FROM Territory2 WHERE Id IN (${idList(ids, "a territory")})`,
  values: (fields, id) => `SELECT ${fields.join(", ")} FROM Account WHERE Id = ${soqlString(id)}`,
};

/** All rows of a query; fewer than Salesforce says there are is a failure, never a shorter list. */
async function all(api, soql) {
  const { records, totalSize } = await api.query(soql);
  if (records.length < totalSize) throw new Error(`Only ${records.length} of ${totalSize} rows were returned.`);
  return records;
}

/** `jobs` run a few at a time; the first failure is thrown. */
async function pooled(jobs) {
  const out = new Array(jobs.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (next < jobs.length && !failed) {
      const i = next++;
      try { out[i] = await jobs[i](); } catch (e) { failed = true; throw e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(MAX_IN_FLIGHT, jobs.length) }, worker));
  return out;
}

const nameAt = (row, dotted) => {
  const [a, b] = dotted.split(".");
  return b ? row[a]?.[b] ?? null : row[a] ?? null;
};

export async function readTerritoryFacts(api, { accountId, modelId } = {}, opts = {}) {
  const progress = opts.progress || (() => {});
  const shouldStop = opts.shouldStop || (() => false);
  const now = opts.now || new Date();
  checkedId(accountId, "an account");
  if (!accountId.startsWith("001")) throw new PlainError("That is not an account Id.");
  await useNewestVersion(api);
  const a = (await api.query(Q.account(accountId))).records[0];
  if (!a) throw new PlainError("That account was not found in this org, or you cannot see it.");

  const facts = {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: api.apiVersion, tm: "on",
    account: { id: a.Id, name: a.Name || "", lastModified: a.LastModifiedDate || "", created: a.CreatedDate || "", values: {} },
    models: [], modelId: "", territories: [], rules: [], items: [], links: [], members: [], otherTerritories: [], describe: null, parts: {},
  };
  const parts = facts.parts;

  /** Run one part unless Stop was pressed. Returns false when it was not read. */
  const part = async (id, fn) => {
    if (shouldStop()) { parts[id] = { state: "stopped" }; return false; }
    try {
      await fn();
      parts[id] = { state: "read" };
      return true;
    } catch (e) {
      if (e?.status === 401) throw e;
      if (id === "models" && e?.errorCode === "INVALID_TYPE") facts.tm = "off";
      parts[id] = { state: "unreadable", raw: rawOf(e) };
      return false;
    }
  };

  progress("Reading the territory models…");
  await part("models", async () => {
    facts.models = (await all(api, Q.models())).map((m) => ({ id: m.Id, name: m.Name || m.DeveloperName || m.Id, state: m.State || "", lastRun: m.LastRunRulesEndDate || "", activated: m.ActivatedDate || "", created: m.CreatedDate || "" }));
  });
  if (facts.tm === "off") return facts;

  progress("Reading the territories the account is in…");
  await part("members", async () => {
    facts.members = (await all(api, Q.members(a.Id))).map((r) => ({ territoryId: r.Territory2Id, cause: r.AssociationCause, lastModified: r.LastModifiedDate || "", by: r.LastModifiedBy?.Name || "" }));
  });

  facts.modelId = facts.models.some((m) => m.id === modelId) ? modelId : chooseModel(facts.models);
  if (!facts.modelId) return facts;

  progress("Reading the territories of the model…");
  const gotTerritories = await part("territories", async () => {
    facts.territories = (await all(api, Q.territories(facts.modelId))).map((t) => ({ id: t.Id, name: t.Name || "", developerName: t.DeveloperName || "", parentId: t.ParentTerritory2Id || "" }));
  });

  progress("Reading the assignment rules…");
  const gotRules = await part("rules", async () => {
    facts.rules = (await all(api, Q.rules(facts.modelId))).map((r) => ({
      id: r.Id, name: r.MasterLabel || "", developerName: r.DeveloperName || "", active: r.IsActive === true, filter: r.BooleanFilter || "", objectType: r.ObjectType || "", lastModified: r.LastModifiedDate || "",
    }));
  });
  // lines and assignments are asked by the Ids of the rules, so without the rules they cannot be asked
  if (!gotRules) {
    parts.items = parts.links = { state: parts.rules.state, raw: "" };
  } else {
    const ids = facts.rules.filter((r) => !r.objectType || r.objectType === "Account").map((r) => r.id);
    const chunked = async (soql) => {
      const jobs = chunk(ids, PER_QUERY).map((c, i, list) => async () => {
        const rows = await all(api, soql(c));
        progress(`Reading the rules (part ${i + 1} of ${list.length})…`);
        return rows;
      });
      return (await pooled(jobs)).flat();
    };
    await part("items", async () => {
      facts.items = (await chunked(Q.items)).map((r) => ({ ruleId: r.RuleId, field: r.Field || "", op: r.Operation || "", value: r.Value ?? "", sortOrder: r.SortOrder, lastModified: r.LastModifiedDate || "" }));
    });
    // links to every rule of the model, so a rule of another object is not mistaken for one that cannot be seen
    await part("links", async () => {
      const every = facts.rules.map((r) => r.id);
      const jobs = chunk(every, PER_QUERY).map((c) => () => all(api, Q.links(c)));
      facts.links = (await pooled(jobs)).flat().map((r) => ({ ruleId: r.RuleId, territoryId: r.Territory2Id, inherited: r.IsInherited === true, lastModified: r.LastModifiedDate || "" }));
    });
  }

  progress("Reading the account's fields…");
  await part("describe", async () => { facts.describe = describeAccount(await api.describe("Account")); });
  if (facts.describe) {
    const { plain, names } = fieldsNeeded(facts.items, facts.describe);
    const read = async (fields) => {
      const row = (await api.query(Q.values(["Id", ...fields], a.Id))).records[0];
      if (!row) throw new Error("The account was not returned.");
      for (const f of fields) facts.account.values[f] = nameAt(row, f);
    };
    let withNames = names.length > 0;
    if (withNames && !shouldStop()) {
      try {
        await read([...plain, ...names]);
        parts.names = parts.values = { state: "read" };
      } catch (e) {
        if (e?.status === 401) throw e;
        parts.names = { state: "unreadable", raw: rawOf(e) };
        withNames = false;
      }
    } else withNames = false;
    if (!withNames) await part("values", () => (plain.length ? read(plain) : Promise.resolve()));
  }

  if (gotTerritories && parts.members?.state === "read") {
    const known = new Set(facts.territories.map((t) => key(t.id)));
    const outside = facts.members.map((m) => m.territoryId).filter((id) => !known.has(key(id)));
    if (outside.length) {
      await part("others", async () => {
        const rows = (await pooled(chunk(outside, PER_QUERY).map((c) => () => all(api, Q.others(c))))).flat();
        facts.otherTerritories = rows.map((t) => ({ id: t.Id, name: t.Name || "", modelId: t.Territory2ModelId || "" }));
      });
    }
  }
  return facts;
}

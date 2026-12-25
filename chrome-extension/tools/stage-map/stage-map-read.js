// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "Opportunity stage map". GET only, through shared/sfconn.js: SOQL (data and Tooling). Nothing is written or stored.
//
// `readStageMap(api, {progress, now})` returns the facts stage-map-logic.js `analyze` turns into the table. Each part is
// read on its own and is {state: "read", ...} or {state: "unreadable", raw}; only a 401 (the login has expired) is fatal.
// Without the stages there is no table, so nothing else is read when they fail.

import { soqlString, useNewestVersion } from "../../shared/sfconn.js";
import { FACTS_SCHEMA } from "./stage-map-logic.js";

export const STAGE_SOQL = "SELECT ApiName, MasterLabel, IsActive, IsClosed, IsWon, DefaultProbability, ForecastCategory, ForecastCategoryName, SortOrder FROM OpportunityStage ORDER BY SortOrder";
export const PROCESS_SOQL = "SELECT Id, Name, IsActive FROM BusinessProcess WHERE TableEnumOrId = 'Opportunity'";
export const RECORD_TYPE_SOQL = "SELECT Id, Name, IsActive, BusinessProcessId FROM RecordType WHERE SobjectType = 'Opportunity'";
export const OPEN_SOQL = "SELECT StageName, COUNT(Id) n FROM Opportunity WHERE IsClosed = false GROUP BY StageName";
/** The stages in one sales process. Tooling returns `Metadata` for one record at a time. */
export const processMetaSoql = (id) => `SELECT Id, Metadata FROM BusinessProcess WHERE Id = ${soqlString(id)}`;

const MAX_IN_FLIGHT = 5;

const rawOf = (e) => [e?.errorCode, e?.message || String(e || "")].filter(Boolean).join(": ");

/** All rows of a query (every page), or an error when Salesforce kept some back. */
async function allRows(api, soql, options) {
  const { records, totalSize } = await api.query(soql, options);
  if (records.length < totalSize) throw new Error(`Only ${records.length} of ${totalSize} rows were returned.`);
  return records;
}

async function part(fn) {
  try {
    return { state: "read", ...(await fn()) };
  } catch (e) {
    if (e?.status === 401) throw e;
    return { state: "unreadable", raw: rawOf(e) };
  }
}

async function readProcesses(api, progress) {
  const list = (await allRows(api, PROCESS_SOQL)).map((p) => ({ id: p.Id, name: p.Name, isActive: p.IsActive === true }));
  let next = 0;
  let done = 0;
  const worker = async () => {
    while (next < list.length) {
      const process = list[next++];
      process.values = await part(async () => {
        const [row] = await allRows(api, processMetaSoql(process.id), { tooling: true });
        const values = row?.Metadata?.values;
        if (!Array.isArray(values)) throw new Error("Salesforce did not return the stages of this sales process.");
        return { names: values.map((v) => v?.valueName).filter((v) => typeof v === "string") };
      });
      progress(`Reading sales processes (${++done} of ${list.length})…`);
    }
  };
  await Promise.all(Array.from({ length: MAX_IN_FLIGHT }, worker));
  return { rows: list };
}

export async function readStageMap(api, { progress = () => {}, now = new Date() } = {}) {
  await useNewestVersion(api);
  progress("Reading the stages…");
  const stages = await part(async () => {
    const rows = await allRows(api, STAGE_SOQL);
    if (!rows.length) throw new Error("Salesforce returned no opportunity stages.");
    return { rows };
  });
  const facts = { schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: api.apiVersion, stages };
  if (stages.state !== "read") return facts;

  progress("Reading sales processes, record types and open opportunities…");
  // A 401 ends the read while sales process reads may still be in flight: they must not write progress after that.
  let over = false;
  [facts.processes, facts.recordTypes, facts.open] = await Promise.all([
    part(() => readProcesses(api, (text) => { if (!over) progress(text); })),
    part(async () => ({ rows: (await allRows(api, RECORD_TYPE_SOQL)).map((r) => ({ id: r.Id, name: r.Name, isActive: r.IsActive === true, processId: r.BusinessProcessId })) })),
    part(async () => ({ rows: (await allRows(api, OPEN_SOQL)).map((r) => ({ stage: r.StageName, n: r.n })) })),
  ]).finally(() => { over = true; });
  return facts;
}

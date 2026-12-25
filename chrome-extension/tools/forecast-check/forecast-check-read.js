// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Reads for "Forecast setup check". GET only, through shared/sfconn.js: SOQL (data and Tooling). Nothing is written or stored.
//
// `readForecastCheck(api, {progress, now})` returns the facts forecast-check-logic.js `analyze` turns into findings. Each
// part is read on its own and is {state: "read", ...} or {state: "unreadable", raw}; only a 401 (the login has expired)
// is fatal. When forecasting is off nothing else is read.
//
// Quotas: without View All Forecasts, Salesforce answers the quota query with 200 and leaves rows out, so the query is
// not run unless the viewer has that permission. The period is read first and the quotas by its Id (a semi-join on Period
// returns no rows, with no error).
//
// An org without Sales Territories may not have the two territory fields, so a type query that fails with INVALID_FIELD is
// run once more without its field; the quota query too, but only when no active type is a territory type (without the
// field, every territory member would look as if they had no quota). A territory type read without its field has no model
// to match, so the territories are then unreadable.

import { chunk, soqlString, useNewestVersion } from "../../shared/sfconn.js";
import { FACTS_SCHEMA } from "./forecast-check-logic.js";

const typesQuery = (fields) => `SELECT Id, DeveloperName, MasterLabel, IsActive, CanDisplayQuotas, RoleType${fields} FROM ForecastingType WHERE IsActive = true`;
export const TYPES_SOQL = typesQuery(", Territory2ModelId");
export const TYPES_SOQL_NO_TERRITORY = typesQuery("");
export const SETTINGS_SOQL = "SELECT IsForecastsEnabled, Metadata FROM ForecastingSettings";
export const ACCESS_SOQL = "SELECT PermissionsViewAllForecasts FROM UserPermissionAccess";
export const PERIOD_SOQL = "SELECT Id, Type, StartDate, EndDate, FullyQualifiedLabel FROM Period WHERE StartDate <= TODAY AND EndDate >= TODAY";
export const USERS_SOQL = "SELECT Id, Name, Username, IsActive, UserRoleId FROM User WHERE ForecastEnabled = true";
export const ROLES_SOQL = "SELECT Id, Name, DeveloperName, ParentRoleId, ForecastUserId FROM UserRole WHERE PortalType = 'None'";
export const TERRITORIES_SOQL = "SELECT Id, Name, DeveloperName, ForecastUserId, ParentTerritory2Id, Territory2ModelId FROM Territory2 WHERE Territory2Model.State = 'Active'";
export const MEMBERS_SOQL = "SELECT UserId, Territory2Id FROM UserTerritory2Association";
export const usersByIdSoql = (ids) => `SELECT Id, Name, Username, IsActive, UserRoleId FROM User WHERE Id IN (${ids.map(soqlString).join(",")})`;
const quotaQuery = (fields, periodId) => `SELECT QuotaOwnerId, ForecastingTypeId${fields} FROM ForecastingQuota WHERE PeriodId = ${soqlString(periodId)}`;
export const quotaSoql = (periodId) => quotaQuery(", Territory2Id", periodId);
export const quotaSoqlNoTerritory = (periodId) => quotaQuery("", periodId);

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
    return { state: "unreadable", raw: rawOf(e), errorCode: e?.errorCode || "" };
  }
}

const list = (api, soql, map) => part(async () => ({ rows: (await allRows(api, soql)).map(map) }));

/** `list`, run once more with `without` (the same query minus its territory field) when Salesforce says INVALID_FIELD.
 *  `refused` is then the first answer. */
async function listTerritoryField(api, soql, without, map) {
  const first = await list(api, soql, map);
  return first.errorCode === "INVALID_FIELD" ? { ...(await list(api, without, map)), refused: first.raw } : first;
}

const userOf = (r) => ({ id: r.Id, name: r.Name || "", username: r.Username || "", isActive: r.IsActive === true, roleId: r.UserRoleId || "" });

async function readSettings(api) {
  const [row] = await allRows(api, SETTINGS_SOQL, { tooling: true });
  if (!row) throw new Error("Salesforce returned no forecast settings.");
  const periodType = row.Metadata?.globalForecastRangeSettings?.periodType;
  const showQuotas = row.Metadata?.globalQuotasSettings?.showQuotas;
  return {
    enabled: row.IsForecastsEnabled !== false,
    periodType: periodType === "Month" || periodType === "Quarter" ? periodType : "",
    showQuotas: showQuotas !== false,
  };
}

export async function readForecastCheck(api, { progress = () => {}, now = new Date() } = {}) {
  await useNewestVersion(api);
  const facts = { schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: api.apiVersion, forecasting: "on" };

  progress("Reading the forecast types…");
  facts.types = await listTerritoryField(api, TYPES_SOQL, TYPES_SOQL_NO_TERRITORY, (t) => ({
    id: t.Id, apiName: t.DeveloperName, label: t.MasterLabel || t.DeveloperName,
    roleType: t.RoleType || "", showsQuotas: t.CanDisplayQuotas !== false, modelId: t.Territory2ModelId || "",
  }));
  if (facts.types.state !== "read" && facts.types.errorCode === "INVALID_TYPE") return { ...facts, forecasting: "off" };

  progress("Reading the forecast settings…");
  facts.settings = await part(() => readSettings(api));
  if (facts.settings.state === "read" && !facts.settings.enabled) return { ...facts, forecasting: "off" };
  const typesRead = facts.types.state === "read";
  if (!typesRead) facts.forecasting = facts.settings.state === "read" ? "on" : "unknown";

  const types = typesRead ? facts.types.rows : [];
  const territoryTypes = types.some((t) => t.roleType === "Y");

  progress("Reading users, roles and territories…");
  const territoryList = () => (facts.types.refused
    ? { state: "unreadable", raw: facts.types.refused }
    : list(api, TERRITORIES_SOQL, (t) => ({ id: t.Id, name: t.Name || "", apiName: t.DeveloperName || "", parentId: t.ParentTerritory2Id || "", managerId: t.ForecastUserId || "", modelId: t.Territory2ModelId || "" })));
  [facts.users, facts.roles, facts.territories, facts.members] = await Promise.all([
    list(api, USERS_SOQL, userOf),
    list(api, ROLES_SOQL, (r) => ({ id: r.Id, name: r.Name || "", apiName: r.DeveloperName || "", parentId: r.ParentRoleId || "", managerId: r.ForecastUserId || "" })),
    territoryTypes ? territoryList() : undefined,
    territoryTypes ? list(api, MEMBERS_SOQL, (m) => ({ userId: m.UserId, territoryId: m.Territory2Id })) : undefined,
  ]);

  // Managers who are not among the users allowed to forecast are read by Id, to see whether they are active.
  const known = new Set(facts.users.state === "read" ? facts.users.rows.map((u) => u.id) : []);
  const models = new Set(types.filter((t) => t.roleType === "Y").map((t) => t.modelId));
  const roleTypes = types.some((t) => t.roleType === "R");
  const managerIds = [...new Set([
    ...((roleTypes && facts.roles.rows) || []).map((r) => r.managerId),
    ...(facts.territories?.rows || []).filter((t) => models.has(t.modelId)).map((t) => t.managerId),
  ].filter((id) => id && !known.has(id)))];
  facts.managers = await part(async () => {
    const rows = [];
    for (const ids of chunk(managerIds, 200)) rows.push(...(await allRows(api, usersByIdSoql(ids))).map(userOf));
    return { rows };
  });

  const quotasWanted = types.some((t) => t.showsQuotas) && !(facts.settings.state === "read" && !facts.settings.showQuotas);
  if (quotasWanted && facts.settings.state === "read" && facts.settings.periodType) {
    progress("Reading quotas…");
    facts.access = await part(async () => {
      const [row] = await allRows(api, ACCESS_SOQL);
      return { viewAll: row?.PermissionsViewAllForecasts === true };
    });
    facts.period = await part(async () => {
      const row = (await allRows(api, PERIOD_SOQL)).find((p) => p.Type === facts.settings.periodType);
      return { row: row ? { id: row.Id, type: row.Type, start: row.StartDate, end: row.EndDate, label: row.FullyQualifiedLabel || "" } : null };
    });
    if (facts.access.viewAll === true && facts.period.row) {
      const periodId = facts.period.row.id;
      const quotaOf = (q) => ({ ownerId: q.QuotaOwnerId, typeId: q.ForecastingTypeId, territoryId: q.Territory2Id || "" });
      facts.quotas = territoryTypes
        ? await list(api, quotaSoql(periodId), quotaOf)
        : await listTerritoryField(api, quotaSoql(periodId), quotaSoqlNoTerritory(periodId), quotaOf);
    }
  }
  return facts;
}

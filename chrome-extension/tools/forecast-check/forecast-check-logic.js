// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Forecast setup check". Pure logic: no browser, no network. The reader (forecast-check-read.js) hands in facts
// (schema "sf-forecast-check/1"); `analyze(facts)` turns them into the five checks the page shows and `csvText` into a file.
//
// The rules:
//   - each check says whether it ran: "checked", "partial", "not-checked" (a read failed or the viewer cannot see it) or
//     "not-used" (the org does not use that part). A check that did not run is never shown as "nothing found";
//   - "Nothing to fix" is only said when every part of every check ran. One exception: when one kind of forecast type
//     (role-based or territory) is simply not active, it is said, followed by which kind was not checked;
//   - a role with no roles below it rolls up to the manager above (Setup offers no Assign or Edit Manager on it), so it is
//     never listed as having no forecast manager;
//   - a quota is judged per forecast type (and per territory), and only when the viewer has View All Forecasts.
//
// Facts: {schema, readAt, apiVersion, forecasting: "on" | "off" | "unknown",
//   types:       {state, rows: [{id, apiName, label, roleType: "R" | "Y", showsQuotas, modelId}]},
//   settings:    {state, enabled, periodType: "Month" | "Quarter" | "", showQuotas},
//   users:       {state, rows: [{id, name, username, isActive, roleId}]}   // everyone allowed to forecast
//   managers:    {state, rows: [users]}                                    // forecast managers not in `users`
//   roles:       {state, rows: [{id, name, parentId, managerId}]},         // not portal roles
//   territories: {state, rows: [{id, name, parentId, managerId, modelId}]},// active models; only for territory types
//   members:     {state, rows: [{userId, territoryId}]},
//   access:      {state, viewAll}, period: {state, row: {id, type, start, end} | null},
//   quotas:      {state, rows: [{ownerId, typeId, territoryId}]}}
// each part is {state: "read", ...} or {state: "unreadable", raw}.

import { isSalesforceHost } from "../../shared/sfconn.js";
import { toCsv } from "../../shared/csv.js";

export const FACTS_SCHEMA = "sf-forecast-check/1";

export const plural = (n, one, many) => (n === 1 ? one : many);
const nf = (n) => Number(n).toLocaleString("en-US");
const str = (x) => (x === undefined || x === null ? "" : String(x));
const byName = (a, b) => str(a.name).localeCompare(str(b.name)) || str(a.username).localeCompare(str(b.username));
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const ok = (p) => p?.state === "read";

/** What the page never looks at, whatever the reads answer. */
export const NEVER_CHECKED = [
  "Quota amounts, and quotas by product family or forecast group: any quota for the person, forecast type (and territory) counts.",
  "Quotas for periods other than the current one.",
  "Delegated forecast managers.",
  "Forecast adjustments.",
  "Whether each forecast manager is the right person.",
  "Whether each forecast manager is still in that role or territory.",
  "People who own opportunities but are not allowed to forecast.",
  "Whether people can open the Forecasts tab (their permissions, and the tab in their apps).",
  "Opportunity setup that feeds the forecast: stage forecast categories, splits, and which territory an opportunity is in.",
  "Partner and customer portal roles, forecast types that are not active, and territory models that are not active.",
  "Users and roles your own access hides from you: if your org limits who you can see, only those you see are counted.",
];

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ymd = (iso) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(str(iso));
  return m ? { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) } : null;
};
const dayText = (p) => `${MONTHS[p.m - 1].slice(0, 3)} ${p.d}, ${p.y}`;

/** The period's name and dates. A calendar month is "December 2026"; anything else (a quarter, a custom fiscal month) is
 *  named by its dates. `choose` is the words for picking it in Setup ("the period December 2026", "the quarter ..."). */
export function periodWords(row) {
  const a = ymd(row?.start);
  const b = ymd(row?.end);
  if (!a || !b) return null;
  const dates = `${dayText(a)} to ${dayText(b)}`;
  const calendarMonth = row.type === "Month" && a.y === b.y && a.m === b.m && a.d === 1 && b.d === new Date(Date.UTC(a.y, a.m, 0)).getUTCDate();
  const name = calendarMonth ? `${MONTHS[a.m - 1]} ${a.y}` : `the ${row.type === "Quarter" ? "quarter" : "month"} ${dates}`;
  return { type: row.type, name, dates, text: calendarMonth ? `${name} (${dates})` : name, choose: calendarMonth ? `the period ${name}` : name };
}

// ---------- which part of a check ran ----------

const part = (label, state, reason = "") => ({ label, state, reason });
const checked = (label) => part(label, "checked");
const notUsed = (label, reason) => part(label, "not-used", reason);
const notChecked = (label, reason) => part(label, "not-checked", reason);

const WHY = {
  types: "the forecast types could not be read",
  noRoleType: "no role-based forecast type is active",
  noTerritoryType: "no territory forecast type is active",
  noModel: "no territories were found in an active territory model for this forecast type",
  roles: "the roles could not be read",
  users: "the users allowed to forecast could not be read",
  managers: "the forecast manager users could not be read",
  territories: "the territories could not be read",
  members: "the territory members could not be read",
  settings: "the forecast settings could not be read, so it is not known whether your org forecasts by month or by quarter",
  quotasOff: "quotas are switched off in Forecasts Settings",
  typeQuotasOff: "quotas are switched off for this forecast type",
  restricted: "you do not have the View All Forecasts permission, so Salesforce would leave quotas out without saying so",
  access: "it could not be read whether you have the View All Forecasts permission",
  periodRead: "the current period could not be read",
  noPeriod: "no current forecast period was found in this org",
  quotas: "the quotas could not be read",
};

function stateOf(parts, found) {
  const bad = parts.some((p) => p.state === "not-checked");
  const ran = parts.some((p) => p.state === "checked");
  if (bad) return ran || found ? "partial" : "not-checked";
  return ran ? "checked" : "not-used";
}

// ---------- the trees ----------

/** For each node, the nodes below it (any depth) that have at least one forecast user. */
function peopleBelow(nodes, usersOf) {
  const children = new Map();
  for (const n of nodes) if (n.parentId) children.set(n.parentId, [...(children.get(n.parentId) || []), n]);
  return (node) => {
    const seen = new Set([node.id]);
    const people = new Map();
    const places = [];
    const queue = [...(children.get(node.id) || [])];
    while (queue.length) {
      const n = queue.shift();
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      const here = usersOf(n.id);
      if (here.length) places.push(n);
      for (const u of here) people.set(u.id, u);
      queue.push(...(children.get(n.id) || []));
    }
    return { people: [...people.values()], places: places.sort(byName) };
  };
}

/** Roles or territories with no forecast manager that have forecast users in them, or only below them.
 *  `judged` leaves out nodes that are never listed. */
function noManager(nodes, usersOf, noun, judged = () => true) {
  const below = peopleBelow(nodes, usersOf);
  const out = [];
  for (const node of [...nodes].sort(byName)) {
    if (node.managerId || !judged(node)) continue;
    const direct = [...usersOf(node.id)].sort(byName);
    if (direct.length) {
      const n = direct.length;
      out.push({ node, kind: "direct", what: `${nf(n)} ${plural(n, "person", "people")} in this ${noun} ${plural(n, "is", "are")} allowed to forecast, and it has no forecast manager.`, items: direct.map((u) => u.name), itemsTitle: "People in it" });
      continue;
    }
    const under = below(node);
    if (!under.people.length) continue;
    const n = under.people.length;
    out.push({
      node, kind: "below",
      what: `Nobody in this ${noun} itself forecasts, but ${nf(n)} ${plural(n, "person", "people")} in ${plural(under.places.length, `a ${noun}`, noun === "role" ? "roles" : "territories")} below it ${plural(n, "does", "do")}. With no forecast manager here, the roll-up has a gap.`,
      items: under.places.map((p) => p.name), itemsTitle: `${capital(noun === "role" ? "roles" : "territories")} below with forecast users`,
    });
  }
  return out;
}

// ---------- the checks ----------

// A forecast manager must be an active person who is allowed to forecast and is in that role or territory. `someone` says
// whether there is one to choose: true, false, or null when that could not be read.
const enableFirst = (name) => `Enable Users on the role “${name}” (put an active user in that role first if it has none)`;
const addFirst = (name) => `add an active person to the territory “${name}” and turn on Allow Forecasting for them`;
const territoryEdit = (name) => `Setup > Territory Models > your active model > View Hierarchy > “${name}” > Edit: choose a Forecast Manager.`;

const FIX = {
  roleAssign: (name, someone) => (someone ? `Setup > Forecasts Hierarchy: Assign Manager on the role “${name}”.` : `Setup > Forecasts Hierarchy: first ${enableFirst(name)}, then Assign Manager.`),
  roleEdit: (name, someone) => {
    if (someone === false) return `Setup > Forecasts Hierarchy: first ${enableFirst(name)}, then Edit Manager and pick that person.`;
    return `Setup > Forecasts Hierarchy: Edit Manager on the role “${name}” and pick an active person.${someone === null ? ` If there is none to pick, first ${enableFirst(name)}.` : ""}`;
  },
  roleUntick: (user, name) => `Setup > Users > ${user}: untick Allow Forecasting. That removes them as the forecast manager of the role “${name}” (a role with no roles below it has no Edit Manager link).`,
  territory: (name, someone) => {
    if (someone === false) return `First ${addFirst(name)}. Then ${territoryEdit(name)}`;
    return `${territoryEdit(name)}${someone === null ? ` If there is nobody to choose, first ${addFirst(name)}.` : ""}`;
  },
  // Enable Users is per role, so it is not offered for a person with no role
  untick: (name, hasRole) => `Setup > Users > ${name}: untick Allow Forecasting${hasRole ? " (or Setup > Forecasts Hierarchy > Enable Users)" : ""}.`,
  quota: (types, period) => `Setup > Forecasts Quotas: choose ${types.join(", then ")}, ${period}, and set the quota. Setting quotas needs the Manage Quotas permission.`,
};

// where a new forecast manager is chosen
const NEW_ROLE_MANAGER = "in Setup > Forecasts Hierarchy";
const NEW_TERRITORY_MANAGER = "on the territory’s page (Setup > Territory Models)";

/** The five checks, in page order. `ctx` is what `analyze` worked out from the facts. */
function runChecks(facts, ctx) {
  const { types, roleTypes, terrTypes, people, active } = ctx;
  const usersRead = ok(facts.users);
  const roles = facts.roles?.rows || [];
  const roleName = new Map(roles.map((r) => [r.id, r.name]));
  const territoriesRead = ok(facts.territories);
  const models = new Set(terrTypes.map((t) => t.modelId));
  const territories = (facts.territories?.rows || []).filter((t) => models.has(t.modelId));
  const terrName = new Map(territories.map((t) => [t.id, t.name]));
  const activeById = new Map(active.map((u) => [u.id, u]));
  const membersOf = new Map(); // territory Id -> active forecast users
  const territoriesOf = new Map(); // user Id -> territory Ids
  for (const m of facts.members?.rows || []) {
    const u = activeById.get(m.userId);
    if (!u || !terrName.has(m.territoryId)) continue;
    membersOf.set(m.territoryId, [...(membersOf.get(m.territoryId) || []), u]);
    territoriesOf.set(u.id, [...(territoriesOf.get(u.id) || []), m.territoryId]);
  }
  const inRole = new Map();
  for (const u of active) if (u.roleId) inRole.set(u.roleId, [...(inRole.get(u.roleId) || []), u]);
  const roleWords = (u) => (!u.roleId ? "no role" : roleName.get(u.roleId) || "role not read");
  const hasRolesBelow = new Set(roles.map((r) => r.parentId).filter(Boolean));
  // is there an active person there who could be chosen as forecast manager? null when that could not be read
  const someoneInRole = (id) => (usersRead ? inRole.has(id) : null);
  const someoneInTerritory = (id) => (usersRead && ok(facts.members) ? membersOf.has(id) : null);

  // why a role or territory part cannot run at all ("" when it can)
  const rolePart = (label) => (!roleTypes.length ? notUsed(label, WHY.noRoleType) : !ok(facts.roles) ? notChecked(label, WHY.roles) : null);
  const terrPart = (label) => {
    if (!terrTypes.length) return notUsed(label, WHY.noTerritoryType);
    if (!territoriesRead) return notChecked(label, WHY.territories);
    return territories.length ? null : notUsed(label, WHY.noModel);
  };
  const typesUnread = !ok(facts.types);
  const checks = [];
  // columns: what the name is, and what the second column says about it ("" for no second column)
  const add = (id, title, why, [nameHeader, contextHeader], parts, findings) => checks.push({ id, title, why, nameHeader, contextHeader, parts, findings, state: stateOf(parts, findings.length) });

  // ---- 1. roles with no forecast manager ----
  {
    const stop = typesUnread ? notChecked("Role forecasts", WHY.types) : rolePart("Role forecasts") || (usersRead ? null : notChecked("Role forecasts", WHY.users));
    const findings = stop ? [] : noManager(roles, (id) => inRole.get(id) || [], "role", (r) => hasRolesBelow.has(r.id)).map((f) => ({
      name: f.node.name, username: "", kind: "Role", place: f.node.name, what: f.what, items: f.items, itemsTitle: f.itemsTitle,
      fix: FIX.roleAssign(f.node.name, someoneInRole(f.node.id)), link: { page: "Forecasting3Role" },
    }));
    add("role-manager", "Roles with no forecast manager",
      "A forecast manager is who sees and adjusts the forecasts rolled up at a role. Only roles with other roles below them are listed: a role with nothing below it rolls up to the manager above, and a top-level role with nothing below it is not judged. If you left a role without one on purpose, ignore it.",
      ["Role", ""], [stop || checked("Role forecasts")], findings);
  }

  // ---- 2. forecast managers who are inactive ----
  {
    const parts = [];
    const findings = [];
    const judge = (label, nodes, kind, fixOf) => {
      const unknown = [];
      for (const node of [...nodes].sort(byName)) {
        if (!node.managerId) continue;
        const m = people.get(node.managerId);
        if (!m) unknown.push(node.name);
        else if (!m.isActive) findings.push({ name: node.name, username: "", kind, place: node.name, what: `Its forecast manager, ${m.name} (${m.username}), is inactive.`, items: [], itemsTitle: "", ...fixOf(node, m) });
      }
      parts.push(unknown.length ? notChecked(label, `${WHY.managers} (${unknown.join(", ")})`) : checked(label));
    };
    const roleStop = typesUnread ? notChecked("Roles", WHY.types) : rolePart("Roles");
    if (roleStop) parts.push(roleStop);
    else judge("Roles", roles, "Role", (role, m) => (hasRolesBelow.has(role.id)
      ? { fix: FIX.roleEdit(role.name, someoneInRole(role.id)), link: { page: "Forecasting3Role" } }
      : { fix: FIX.roleUntick(m.name, role.name), link: { user: m.id } }));
    const terrStop = typesUnread ? notChecked("Territories", WHY.types) : terrPart("Territories");
    if (terrStop) parts.push(terrStop);
    else judge("Territories", territories, "Territory", (t) => ({ fix: FIX.territory(t.name, someoneInTerritory(t.id)), link: { page: "Territory2Models" } }));
    add("inactive-manager", "Forecast managers who are inactive",
      "Salesforce keeps a role’s forecast manager when that person is deactivated, and forecasts then do not roll up correctly. It clears a territory’s forecast manager itself, so a territory should not normally show here.",
      ["Name", "Kind"], parts, findings);
  }

  // ---- 3. inactive users still allowed to forecast ----
  {
    // kinds whose managers could not be looked at, because a read failed
    const unseen = [
      typesUnread || (roleTypes.length && !ok(facts.roles)) ? "a role" : "",
      typesUnread || (terrTypes.length && !territoriesRead) ? "a territory" : "",
    ].filter(Boolean);
    // what to say about the roles and territories this person manages
    const managerWords = (u) => {
      const managed = [
        ...(roleTypes.length ? roles.filter((r) => r.managerId === u.id).sort(byName).map((r) => ({
          words: `the role “${r.name}”`,
          // a role with nothing below it takes no new manager
          needsNew: hasRolesBelow.has(r.id),
          where: NEW_ROLE_MANAGER,
          first: someoneInRole(r.id) === false ? enableFirst(r.name) : "",
        })) : []),
        ...territories.filter((t) => t.managerId === u.id).sort(byName).map((t) => ({
          words: `the territory “${t.name}”`, needsNew: true, where: NEW_TERRITORY_MANAGER, first: someoneInTerritory(t.id) === false ? addFirst(t.name) : "",
        })),
      ];
      let text = "";
      if (managed.length) {
        const needNew = managed.filter((p) => p.needsNew);
        // one place to go for all of them: say it once. Otherwise name each with its place
        const spots = [...new Set(needNew.map((p) => p.where))];
        const where = needNew.length === managed.length && spots.length === 1 ? ` ${spots[0]}` : needNew.map((p) => ` for ${p.words} ${p.where}`).join(" and");
        const first = needNew.map((p) => p.first).filter(Boolean);
        text = ` Also the forecast manager of ${managed.map((p) => p.words).join(" and ")}: unticking it removes them as manager there${needNew.length ? `, so choose a new one${where}` : ""}.${first.length ? ` So that there is someone to choose, first ${first.join(", and ")}.` : ""}`;
      }
      if (unseen.length) text += ` Could not check whether they are ${managed.length ? "also " : ""}the forecast manager of ${unseen.join(" or ")}.`;
      return text;
    };
    const findings = usersRead ? facts.users.rows.filter((u) => !u.isActive).sort(byName).map((u) => ({
      name: u.name, username: u.username, kind: "User", place: roleWords(u),
      what: `Inactive, but Allow Forecasting is still on.${managerWords(u)}`,
      items: [], itemsTitle: "", fix: FIX.untick(u.name, !!u.roleId), link: { user: u.id },
    })) : [];
    add("inactive-allowed", "Inactive users still allowed to forecast",
      "Deactivating a user does not turn off Allow Forecasting, so people who have left stay in the forecast setup.",
      ["User", "Role"], [usersRead ? checked("Users") : notChecked("Users", WHY.users)], findings);
  }

  // ---- 4. active forecast users with no quota for the current period ----
  {
    const parts = [];
    const missing = new Map(); // user Id -> [{type, territory}]
    const need = (u, type, territory = "") => missing.set(u.id, [...(missing.get(u.id) || []), { type, territory }]);
    const have = new Set((facts.quotas?.rows || []).map((q) => `${q.ownerId}|${q.typeId}|${q.territoryId}`));
    const settings = ok(facts.settings) ? facts.settings : null;
    const whyNot = (type) => {
      if (settings && !settings.showQuotas) return notUsed(type.label, WHY.quotasOff);
      if (!type.showsQuotas) return notUsed(type.label, WHY.typeQuotasOff);
      if (type.roleType !== "R" && type.roleType !== "Y") return notUsed(type.label, "this kind of forecast type is not one this page checks");
      if (!settings || !settings.periodType) return notChecked(type.label, WHY.settings);
      if (!ok(facts.access)) return notChecked(type.label, WHY.access);
      if (!facts.access.viewAll) return notChecked(type.label, WHY.restricted);
      if (!ok(facts.period)) return notChecked(type.label, WHY.periodRead);
      if (!facts.period.row) return notChecked(type.label, WHY.noPeriod);
      if (!ok(facts.quotas)) return notChecked(type.label, WHY.quotas);
      if (!usersRead) return notChecked(type.label, WHY.users);
      if (type.roleType === "Y") {
        if (!territoriesRead) return notChecked(type.label, WHY.territories);
        if (!ok(facts.members)) return notChecked(type.label, WHY.members);
        if (!territories.some((t) => t.modelId === type.modelId)) return notUsed(type.label, WHY.noModel);
      }
      return null;
    };
    if (typesUnread) parts.push(notChecked("Quotas", WHY.types));
    else {
      for (const type of types) {
        const stop = whyNot(type);
        parts.push(stop || checked(type.label));
        if (stop) continue;
        for (const u of active) {
          if (type.roleType === "R") {
            if (!have.has(`${u.id}|${type.id}|`)) need(u, type);
            continue;
          }
          for (const id of territoriesOf.get(u.id) || []) {
            const territory = territories.find((t) => t.id === id);
            if (territory.modelId === type.modelId && !have.has(`${u.id}|${type.id}|${id}`)) need(u, type, territory.name);
          }
        }
      }
      if (!roleTypes.length) parts.push(notUsed("Role forecasts", WHY.noRoleType));
      if (!terrTypes.length) parts.push(notUsed("Territory forecasts", WHY.noTerritoryType));
    }
    const period = ctx.period;
    const findings = [...missing.keys()].map((id) => activeById.get(id)).sort(byName).map((u) => {
      const list = missing.get(u.id);
      const items = list.map((m) => (m.territory ? `${m.type.label}, territory ${m.territory}` : m.type.label));
      const fixTypes = [...new Set(list.map((m) => m.type.label))].map((t) => `the forecast type ${t}`);
      return {
        name: u.name, username: u.username, kind: "User", place: roleWords(u),
        what: `No quota for: ${items.join("; ")}.`, items: [], itemsTitle: "", fix: FIX.quota(fixTypes, period?.choose || "the period you are checking"), link: { page: "Forecasting3Quota" },
      };
    });
    add("no-quota", `People with no quota for ${period && parts.some((p) => p.state === "checked") ? period.name : "the current period"}`,
      "Without a quota there is nothing to measure the person’s forecast against. One row per person, listing everything that is missing.",
      ["User", "Role"], parts, findings);
  }

  // ---- 5. territories with no forecast manager ----
  {
    const stop = typesUnread ? notChecked("Territory forecasts", WHY.types)
      : terrPart("Territory forecasts") || (!usersRead ? notChecked("Territory forecasts", WHY.users) : !ok(facts.members) ? notChecked("Territory forecasts", WHY.members) : null);
    const findings = stop ? [] : noManager(territories, (id) => membersOf.get(id) || [], "territory").map((f) => ({
      name: f.node.name, username: "", kind: "Territory", place: f.node.name, what: f.what, items: f.items, itemsTitle: f.itemsTitle,
      fix: FIX.territory(f.node.name, someoneInTerritory(f.node.id)), link: { page: "Territory2Models" },
    }));
    add("territory-manager", "Territories with no forecast manager",
      "A territory forecast rolls up only where a territory has a forecast manager. Territories with no forecast users in or below them are not listed.",
      ["Territory", ""], [stop || checked("Territory forecasts")], findings);
  }
  return checks;
}

// ---------- the model ----------

/** "Not checked: ..." sentences, one per reason, for the parts in `state`. */
function reasonLines(checks, state) {
  const byReason = new Map();
  for (const c of checks) {
    for (const p of c.parts) {
      if (p.state !== state) continue;
      const what = c.parts.length > 1 ? `${c.title} (${p.label})` : c.title;
      byReason.set(p.reason, [...(byReason.get(p.reason) || []), what]);
    }
  }
  return [...byReason].map(([reason, what]) => `${capital(reason)}. Not checked: ${what.join("; ")}.`);
}

const NOBODY = "no active user is allowed to forecast, so nobody is in the forecast. Turn it on in Setup > Users (Allow Forecasting on the user) or Setup > Forecasts Hierarchy > Enable Users.";

const RAW_LABELS = { types: "Forecast types", settings: "Forecast settings", users: "Users", managers: "Forecast manager users", roles: "Roles", territories: "Territories", members: "Territory members", access: "View All Forecasts", period: "Period", quotas: "Quotas" };

export function analyze(facts) {
  const model = {
    readAt: facts.readAt, apiVersion: facts.apiVersion || "", forecasting: facts.forecasting || "on",
    checks: [], total: 0, incomplete: false, nobody: false, period: null, types: null, failed: [], skipped: [], raws: [],
    headline: { tone: "unsure", text: "" },
  };
  if (model.forecasting === "off") {
    model.headline = { tone: "unsure", text: "Forecasting is turned off in this org, so there is nothing to check." };
    return model;
  }
  const types = ok(facts.types) ? [...facts.types.rows].sort((a, b) => str(a.label).localeCompare(str(b.label))) : [];
  const users = ok(facts.users) ? facts.users.rows : [];
  const ctx = {
    types,
    roleTypes: types.filter((t) => t.roleType === "R"),
    terrTypes: types.filter((t) => t.roleType === "Y"),
    people: new Map([...users, ...(facts.managers?.rows || [])].map((u) => [u.id, u])),
    active: users.filter((u) => u.isActive),
    period: facts.period?.row ? periodWords(facts.period.row) : null,
  };
  model.period = ctx.period;
  if (ok(facts.types)) model.types = { role: ctx.roleTypes.map((t) => t.label), territory: ctx.terrTypes.map((t) => t.label) };
  model.checks = runChecks(facts, ctx);
  model.total = model.checks.reduce((n, c) => n + c.findings.length, 0);
  model.failed = reasonLines(model.checks, "not-checked");
  model.skipped = reasonLines(model.checks, "not-used");
  model.incomplete = model.failed.length > 0;
  if (ok(facts.types) && !types.length) model.skipped.unshift("No forecast type is active in this org, so no forecast is being made from any of them.");
  for (const [key, label] of Object.entries(RAW_LABELS)) {
    if (facts[key]?.state === "unreadable") model.raws.push(`${label}: ${facts[key].raw}`);
  }

  // one kind of forecast type simply not active: that alone does not stop "Nothing to fix"
  const kindOff = ctx.roleTypes.length && !ctx.terrTypes.length ? "Territory" : ctx.terrTypes.length && !ctx.roleTypes.length ? "Role-based" : "";
  const onlyKindOff = !!kindOff && model.checks.every((c) => c.parts.every((p) => p.state !== "not-used" || p.reason === WHY.noRoleType || p.reason === WHY.noTerritoryType));

  // the user list was read and holds no active person: every check can be empty and still nothing is forecast
  model.nobody = ok(facts.users) && !ctx.active.length;
  const unsureOn = model.forecasting === "unknown" ? "Could not tell whether forecasting is turned on. " : "";
  if (model.total) {
    model.headline = { tone: "warn", text: `${unsureOn}${nf(model.total)} forecasting ${plural(model.total, "gap", "gaps")} to fix.${model.nobody ? ` Also, ${NOBODY}` : ""}${model.incomplete ? " Not everything could be checked, so there may be more." : ""}` };
  } else if (model.nobody) {
    model.headline = { tone: "warn", text: `${unsureOn}${capital(NOBODY)}${model.incomplete ? " Not everything could be checked." : ""}` };
  } else if (model.incomplete) {
    model.headline = { tone: "unsure", text: `${unsureOn}No gap was found in what could be checked, but not everything could be checked.` };
  } else if (model.skipped.length && !onlyKindOff) {
    model.headline = { tone: "unsure", text: "No gap was found in what was checked. Some parts were not checked: see below." };
  } else model.headline = { tone: "good", text: `Nothing to fix.${kindOff ? ` ${kindOff} forecasts are not switched on, so they were not checked.` : ""}` };
  return model;
}

/** The count beside a check's name. A check that did not run never shows 0. */
export function countWords(check) {
  if (check.state === "not-checked") return "not checked";
  if (check.state === "not-used") return "not used";
  return check.state === "partial" ? `${check.findings.length}, not all checked` : String(check.findings.length);
}

/** The period and forecast types that were looked at, in words. */
export function scopeWords(model) {
  if (model.forecasting === "off") return [];
  const quotaCheck = model.checks.find((c) => c.id === "no-quota");
  const ran = quotaCheck?.parts.some((p) => p.state === "checked");
  const period = model.period
    ? ran ? `Quota period checked: ${model.period.text}, by ${model.period.type.toLowerCase()}.` : `Quotas were not checked. The current period is ${model.period.text}.`
    : "No quota period was checked.";
  const names = (list) => (list.length ? list.join(", ") : "none active");
  const types = model.types ? `Active forecast types: role-based: ${names(model.types.role)}; territory: ${names(model.types.territory)}.` : "Active forecast types: could not be read.";
  return [period, types];
}

// ---------- links ----------

const SETUP_ID = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
/** The Setup pages the page links to, by the name in their address, with the words on the link. */
const SETUP_PAGES = {
  Territory2Models: "Open Territory Models",
  Forecasting3Role: "Open Forecasts Hierarchy",
  Forecasting3Quota: "Open Forecasts Quotas",
  Forecasting3Settings: "Open Forecasts Settings",
};
const isSetupPage = (page) => Object.hasOwn(SETUP_PAGES, page);

/** The Lightning Setup address for a link ({user} a user's Setup page, {page} one of SETUP_PAGES), or null unless the
 *  host is a Salesforce host and the parts look right. */
export function linkUrl(host, link) {
  if (!link || typeof host !== "string" || !host || host.includes("..") || !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(host) || !isSalesforceHost(host)) return null;
  if (isSetupPage(link.page)) return `https://${host}/lightning/setup/${link.page}/home`;
  if (link.user && SETUP_ID.test(link.user) && link.user.startsWith("005")) return `https://${host}/lightning/setup/ManageUsers/page?address=%2F${link.user}%3Fnoredirect%3D1%26isUserEntityOverride%3D1`;
  return null;
}

export const linkWords = (link) => (isSetupPage(link?.page) ? SETUP_PAGES[link.page] : "Open this user in Setup");

// ---------- the file ----------

// one meaning per column: "Name" is the person, role or territory the row is about, "Role or territory" a role or territory name
export const CSV_HEADER = ["Check", "Name", "Username", "Kind", "Role or territory", "What is wrong", "Where to fix it in Setup"];

export function csvRows(model) {
  const rows = [CSV_HEADER];
  const note = (label, text) => [label, "", "", "", "", text, ""];
  for (const c of model.checks) {
    for (const f of c.findings) rows.push([c.title, f.name, f.username, f.kind, f.place, `${f.what}${f.items.length ? ` ${f.itemsTitle}: ${f.items.join("; ")}.` : ""}`, f.fix]);
  }
  if (model.forecasting === "off") rows.push(note("Forecasting is off", model.headline.text));
  else if (model.headline.tone === "good") rows.push(note("Nothing to fix", model.headline.text));
  if (model.nobody) rows.push(note("Nobody is allowed to forecast", capital(NOBODY)));
  for (const c of model.checks) {
    // only a check that ran: never one that was not checked, not used, or ran partly
    if (c.state === "checked" && !c.findings.length) rows.push(note(c.title, "None found."));
    for (const p of c.parts) if (p.state !== "checked") rows.push(note(c.title, `Not checked${c.parts.length > 1 ? ` (${p.label})` : ""}: ${p.reason}.`));
  }
  for (const line of scopeWords(model)) rows.push(note("Checked", line));
  if (model.checks.length) for (const line of NEVER_CHECKED) rows.push(note("Never checked by this page", line));
  return rows;
}

export const csvText = (model) => toCsv(csvRows(model));

export function csvName(model, date = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `forecast-setup-check_${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}${model.incomplete ? "_not-complete" : ""}.csv`;
}

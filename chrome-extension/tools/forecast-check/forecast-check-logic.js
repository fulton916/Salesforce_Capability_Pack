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
// Each finding has two wordings. `what` and `fix` are full sentences that stand on their own (the CSV). `rowWhat`, `short`
// and `extra` are what the page's row shows; `how` holds the full instructions with "the role in the row" in place of a
// name, which the page says once per check. `text` is everything, in lower case, for the search. `places` are the Ids of the
// roles and territories the finding belongs to and `noRole` marks a person without a role: the "Role or territory" filter.
//
// Facts: {schema, readAt, apiVersion, forecasting: "on" | "off" | "unknown",
//   types:       {state, rows: [{id, apiName, label, roleType: "R" | "Y", showsQuotas, modelId}]},
//   settings:    {state, enabled, periodType: "Month" | "Quarter" | "", showQuotas},
//   users:       {state, rows: [{id, name, username, isActive, roleId}]}   // everyone allowed to forecast
//   managers:    {state, rows: [users]}                                    // forecast managers not in `users`
//   roles:       {state, rows: [{id, name, apiName, parentId, managerId}]},// not portal roles
//   territories: {state, rows: [{id, name, apiName, parentId, managerId, modelId}]},// active models; only for territory types
//   members:     {state, rows: [{userId, territoryId}]},
//   access:      {state, viewAll}, period: {state, row: {id, type, start, end, label} | null},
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
/** Adds to the list kept under `key`, without copying it. */
const addTo = (map, key, value) => (map.has(key) ? map.get(key).push(value) : map.set(key, [value]));

/** What the page never looks at, whatever the reads answer. */
export const NEVER_CHECKED = [
  "Quota amounts, and quotas by product family or forecast group: any quota for the person, forecast type (and territory) counts.",
  "Quotas for periods other than the current one.",
  "Delegated forecast managers.",
  "Forecast adjustments.",
  "Whether each forecast manager is the right person.",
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

/** The period's name and dates. Salesforce's own label (`Period.FullyQualifiedLabel`, "December FY 2026", "FQ4 FY 2026") is
 *  used when there is one: it is right for any fiscal year, so it is never built from the dates here. Without it a calendar
 *  month is "December 2026" and anything else (a quarter, a custom fiscal month) is named by its dates. `choose` is the
 *  words for picking it in Setup ("the period “December FY 2026”", "the quarter ..."). */
export function periodWords(row) {
  const a = ymd(row?.start);
  const b = ymd(row?.end);
  if (!a || !b) return null;
  const dates = `${dayText(a)} to ${dayText(b)}`;
  const label = str(row.label).trim();
  if (label) return { type: row.type, name: label, dates, text: `${label} (${dates})`, choose: `the period “${label}”${row.type === "Quarter" ? ` (${dates})` : ""}` };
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
  for (const n of nodes) if (n.parentId) addTo(children, n.parentId, n);
  return (node) => {
    const seen = new Set([node.id]);
    const people = new Map();
    const places = [];
    const queue = [...(children.get(node.id) || [])];
    for (let i = 0; i < queue.length; i++) {
      const n = queue[i];
      if (seen.has(n.id)) continue;
      seen.add(n.id);
      const here = usersOf(n.id);
      if (here.length) places.push(n);
      for (const u of here) people.set(u.id, u);
      for (const c of children.get(n.id) || []) queue.push(c);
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
      const here = `${nf(n)} ${plural(n, "person", "people")} in this ${noun} ${plural(n, "is", "are")} allowed to forecast`;
      out.push({ node, what: `${here}, and it has no forecast manager.`, rowWhat: `${here}.`, items: direct.map((u) => u.name), itemsTitle: "People in it" });
      continue;
    }
    const under = below(node);
    if (!under.people.length) continue;
    const n = under.people.length;
    const m = under.places.length;
    const only = `Nobody in this ${noun} itself is allowed to forecast, but ${nf(n)} ${plural(n, "person is", "people are")}, in ${nf(m)} ${plural(m, noun, noun === "role" ? "roles" : "territories")} below it.`;
    out.push({
      node,
      what: `${only} With no forecast manager here, the roll-up has a gap.`, rowWhat: only,
      items: under.places.map((p) => p.name), itemsTitle: `${capital(noun === "role" ? "roles" : "territories")} below with forecast users`,
    });
  }
  return out;
}

// ---------- the checks ----------

// A forecast manager must be an active person who is allowed to forecast and is in that role or territory. `someone` says
// whether there is one to choose: true, false, or null when that could not be read. `role` and `terr` are the words for the
// place ("the role “X”" in a full sentence, "the role in the row" where the page says it once for a whole check).
const roleNamed = (name) => `the role “${name}”`;
const terrNamed = (name) => `the territory “${name}”`;
const ROLE_IN_ROW = "the role in the row";
const TERR_IN_ROW = "the territory in the row";
const enableFirst = (role) => `Enable Users on ${role} (put an active user in that role first if it has none)`;
const addFirst = (terr) => `add an active person to ${terr} and turn on Allow Forecasting for them`;
const MANAGE_QUOTAS = "Setting quotas needs the Manage Quotas permission.";
const territoryEdit = (spot) => `Setup > Territory Models > your active model > View Hierarchy > ${spot} > Edit: choose a Forecast Manager.`;

const FIX = {
  roleAssign: (role, someone) => (someone ? `Setup > Forecasts Hierarchy: Assign Manager on ${role}.` : `Setup > Forecasts Hierarchy: first ${enableFirst(role)}, then Assign Manager.`),
  roleEdit: (role, someone) => {
    if (someone === false) return `Setup > Forecasts Hierarchy: first ${enableFirst(role)}, then Edit Manager and pick that person.`;
    return `Setup > Forecasts Hierarchy: Edit Manager on ${role} and pick an active person.${someone === null ? ` If there is none to pick, first ${enableFirst(role)}.` : ""}`;
  },
  roleUntick: (who, role) => `Setup > Users > ${who}: untick Allow Forecasting. That removes them as the forecast manager of ${role} (a role with no roles below it has no Edit Manager link).`,
  // `spot` is what to click in the territory model's tree
  territory: (terr, spot, someone) => {
    if (someone === false) return `First ${addFirst(terr)}. Then ${territoryEdit(spot)}`;
    return `${territoryEdit(spot)}${someone === null ? ` If there is nobody to choose, first ${addFirst(terr)}.` : ""}`;
  },
  // Enable Users is per role, so it is not offered for a person with no role
  untick: (who, hasRole) => `Setup > Users > ${who}: untick Allow Forecasting${hasRole ? " (or Setup > Forecasts Hierarchy > Enable Users)" : ""}.`,
  quotaHow: (period) => `Setup > Forecasts Quotas: choose each forecast type listed in the row (and its territory, where one is named), ${period}, and set the quota. ${MANAGE_QUOTAS}`,
  // `missing`: [{type, territory}], one quota each
  quota: (missing, period) => {
    const [one] = missing;
    if (missing.length === 1) return `Setup > Forecasts Quotas: choose the forecast type ${one.type.label}, ${period}, and set the quota${one.territory ? ` for the territory “${one.territory}”` : ""}. ${MANAGE_QUOTAS}`;
    const each = missing.map((m, i) => `(${i + 1}) the forecast type ${m.type.label}${m.territory ? `, territory “${m.territory}”` : ""}`);
    return `Setup > Forecasts Quotas, ${period}: set a separate quota for each of these: ${each.join("; ")}. ${MANAGE_QUOTAS}`;
  },
};

/** One line under "How to fix": `label` is what the rows it belongs to say, `rank` keeps the lines in one order. */
const howLine = (rank, label, text) => ({ rank, label, text });
/** The row's short instruction and the matching "How to fix" line. */
const step = (rank, short, text) => ({ short, how: [howLine(rank, short, text)] });

const assignStep = (someone) => step(someone ? 1 : 2, someone ? "Assign Manager" : "Enable Users first, then Assign Manager", FIX.roleAssign(ROLE_IN_ROW, someone));
const editStep = (someone) => {
  const [rank, short] = someone === false ? [4, "Enable Users first, then Edit Manager"]
    : someone === null ? [5, "Edit Manager (Enable Users first if there is nobody to pick)"] : [3, "Edit Manager"];
  return step(rank, short, FIX.roleEdit(ROLE_IN_ROW, someone));
};
const roleUntickStep = () => step(6, "Untick Allow Forecasting for the manager", FIX.roleUntick("the forecast manager named in the row", ROLE_IN_ROW));
const territoryStep = (someone) => {
  const [rank, short] = someone === false ? [8, "Add a person first, then choose a Forecast Manager"]
    : someone === null ? [9, "Choose a Forecast Manager (add a person first if there is nobody)"] : [7, "Choose a Forecast Manager"];
  return step(rank, short, FIX.territory(TERR_IN_ROW, TERR_IN_ROW, someone));
};

// where a new forecast manager is chosen
const NEW_ROLE_MANAGER = "in Setup > Forecasts Hierarchy";
const NEW_TERRITORY_MANAGER = "on the territory’s page (Setup > Territory Models)";

// ---------- role and territory names ----------

/** The roles or territories, each under a name that is its own. A name that only one of them has stays as it is; a shared one becomes
 *  the path from the top ("Parent > Child > Name"), with the API name added where two paths are still the same. */
function ownNames(territories) {
  const byId = new Map(territories.map((t) => [t.id, t]));
  const counts = new Map();
  for (const t of territories) counts.set(t.name, (counts.get(t.name) || 0) + 1);
  const path = (t) => {
    const names = [];
    const seen = new Set(); // a parent loop stops here
    for (let n = t; n && !seen.has(n.id); n = byId.get(n.parentId)) {
      seen.add(n.id);
      names.push(n.name);
    }
    return names.reverse().join(" > ");
  };
  const labels = territories.map((t) => (counts.get(t.name) > 1 ? path(t) : t.name));
  const uses = new Map();
  for (const label of labels) uses.set(label, (uses.get(label) || 0) + 1);
  return territories.map((t, i) => ({ ...t, rawName: t.name, name: uses.get(labels[i]) > 1 && t.apiName ? `${labels[i]} (${t.apiName})` : labels[i] }));
}

/** The five checks, in page order. `ctx` is what `analyze` worked out from the facts. */
function runChecks(facts, ctx) {
  const { types, roleTypes, terrTypes, people, active } = ctx;
  const usersRead = ok(facts.users);
  const roles = ownNames(facts.roles?.rows || []);
  const roleName = new Map(roles.map((r) => [r.id, r.name]));
  const territoriesRead = ok(facts.territories);
  const models = new Set(terrTypes.map((t) => t.modelId));
  const territories = ownNames((facts.territories?.rows || []).filter((t) => models.has(t.modelId)));
  const territoryById = new Map(territories.map((t) => [t.id, t]));
  const activeById = new Map(active.map((u) => [u.id, u]));
  const membersOf = new Map(); // territory Id -> active forecast users
  const territoriesOf = new Map(); // user Id -> territory Ids
  for (const m of facts.members?.rows || []) {
    const u = activeById.get(m.userId);
    if (!u || !territoryById.has(m.territoryId)) continue;
    addTo(membersOf, m.territoryId, u);
    addTo(territoriesOf, u.id, m.territoryId);
  }
  const inRole = new Map();
  for (const u of active) if (u.roleId) addTo(inRole, u.roleId, u);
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
  const add = (id, title, why, [nameHeader, contextHeader, whatHeader = "What is wrong"], parts, findings, notes = []) => {
    const how = new Map();
    for (const f of findings) {
      for (const line of f.how) how.set(line.label, line);
      f.places = [...new Set((f.places || []).filter(Boolean))];
      f.text = [f.name, f.username, f.kind, f.place, f.what, f.itemsTitle, ...f.items, f.fix, f.short, ...(f.extra || [])].join("\n").toLowerCase();
    }
    checks.push({ id, title, why, nameHeader, contextHeader, whatHeader, parts, findings, notes, how: [...how.values()].sort((a, b) => a.rank - b.rank), state: stateOf(parts, findings.length) });
  };

  // ---- 1. roles with no forecast manager ----
  {
    const stop = typesUnread ? notChecked("Role forecasts", WHY.types) : rolePart("Role forecasts") || (usersRead ? null : notChecked("Role forecasts", WHY.users));
    const findings = stop ? [] : noManager(roles, (id) => inRole.get(id) || [], "role", (r) => hasRolesBelow.has(r.id)).map((f) => ({
      name: f.node.name, username: "", kind: "Role", place: f.node.name, places: [f.node.id], what: f.what, rowWhat: f.rowWhat, items: f.items, itemsTitle: f.itemsTitle,
      fix: FIX.roleAssign(roleNamed(f.node.name), someoneInRole(f.node.id)), ...assignStep(someoneInRole(f.node.id)), link: { page: "Forecasting3Role" },
    }));
    add("role-manager", "Roles with no forecast manager",
      "A forecast manager is who sees and adjusts the forecasts rolled up at a role; without one the roll-up has a gap. Only roles with other roles below them are listed: a role with nothing below it rolls up to the manager above, and a top-level role with nothing below it is not judged. If you left a role without one on purpose, ignore it.",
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
        if (!m) unknown.push({ name: node.name, kind });
        else if (!m.isActive) findings.push({ name: node.name, username: "", kind, place: node.name, places: [node.id], what: `Its forecast manager, ${m.name} (${m.username}), is inactive.`, rowWhat: `Inactive manager: ${m.name} (${m.username})`, items: [], itemsTitle: "", ...fixOf(node, m) });
      }
      parts.push(unknown.length ? { ...notChecked(label, unreadManagers(unknown, label.toLowerCase())), affected: unknown } : checked(label));
    };
    const roleStop = typesUnread ? notChecked("Roles", WHY.types) : rolePart("Roles");
    if (roleStop) parts.push(roleStop);
    else judge("Roles", roles, "Role", (role, m) => (hasRolesBelow.has(role.id)
      ? { fix: FIX.roleEdit(roleNamed(role.name), someoneInRole(role.id)), ...editStep(someoneInRole(role.id)), link: { page: "Forecasting3Role" } }
      : { fix: FIX.roleUntick(m.name, roleNamed(role.name)), ...roleUntickStep(), link: { user: m.id } }));
    const terrStop = typesUnread ? notChecked("Territories", WHY.types) : terrPart("Territories");
    if (terrStop) parts.push(terrStop);
    else judge("Territories", territories, "Territory", (t) => ({ fix: FIX.territory(terrNamed(t.name), `“${t.name}”`, someoneInTerritory(t.id)), ...territoryStep(someoneInTerritory(t.id)), link: { page: "Territory2Models" } }));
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
    // the roles and territories each person is the forecast manager of, looked up once
    const managedBy = new Map();
    const manages = (node, place) => node.managerId && addTo(managedBy, node.managerId, { id: node.id, ...place(node) });
    // a role with nothing below it takes no new manager
    if (roleTypes.length) for (const r of [...roles].sort(byName)) manages(r, () => ({ kind: "role", words: roleNamed(r.name), needsNew: hasRolesBelow.has(r.id), where: NEW_ROLE_MANAGER, someone: someoneInRole(r.id) }));
    for (const t of [...territories].sort(byName)) manages(t, () => ({ kind: "territory", words: terrNamed(t.name), needsNew: true, where: NEW_TERRITORY_MANAGER, someone: someoneInTerritory(t.id) }));
    /** What to say about the roles and territories this person manages: the full sentences, and the row's short form. */
    const managerWords = (u) => {
      const managed = managedBy.get(u.id) || [];
      const rowExtra = [];
      const how = [];
      let text = "";
      if (managed.length) {
        const needNew = managed.filter((p) => p.needsNew);
        // one place to go for all of them: say it once. Otherwise name each with its place
        const spots = [...new Set(needNew.map((p) => p.where))];
        const where = needNew.length === managed.length && spots.length === 1 ? ` ${spots[0]}` : needNew.map((p) => ` for ${p.words} ${p.where}`).join(" and");
        const nobody = needNew.filter((p) => p.someone === false);
        const first = nobody.map((p) => (p.kind === "role" ? enableFirst(p.words) : addFirst(p.words)));
        const all = managed.map((p) => p.words).join(" and ");
        // with nobody to choose, what to do first is said first
        const next = !needNew.length ? "." : first.length ? `. First, so that there is someone to choose, ${first.join(", and ")}. Then choose a new one${where}.` : `, so choose a new one${where}.`;
        text = ` Also the forecast manager of ${all}: unticking it removes them as manager there${next}`;
        how.push(howLine(12, "Also the forecast manager", "Unticking Allow Forecasting removes them as manager there."));
        if (nobody.length) rowExtra.push(`First, so there is someone to choose: ${nobody.map((p) => (p.kind === "role" ? `Enable Users on ${p.words}` : `add a person to ${p.words}`)).join(", and ")}.`);
        if (nobody.some((p) => p.kind === "role")) how.push(howLine(13, "First, Enable Users on the role", `So that there is someone to choose: ${enableFirst(ROLE_IN_ROW)}.`));
        if (nobody.some((p) => p.kind === "territory")) how.push(howLine(14, "First, add a person to the territory", `So that there is someone to choose: ${addFirst(TERR_IN_ROW)}.`));
        if (needNew.length) rowExtra.push(`Then choose a new manager for ${needNew.map((p) => p.words).join(" and ")}.`);
        if (needNew.some((p) => p.kind === "role")) how.push(howLine(15, "Then choose a new manager for the role", `Choose them ${NEW_ROLE_MANAGER}.`));
        if (needNew.some((p) => p.kind === "territory")) how.push(howLine(16, "Then choose a new manager for the territory", `Choose them ${NEW_TERRITORY_MANAGER}.`));
      }
      const rowWhat = managed.length ? `Also the forecast manager of ${managed.map((p) => p.words).join(" and ")}.` : "Allow Forecasting is on.";
      if (unseen.length) text += ` Could not check whether they are ${managed.length ? "also " : ""}the forecast manager of ${unseen.join(" or ")}.`;
      return { text, rowWhat, extra: rowExtra, how, places: managed.map((p) => p.id) };
    };
    const findings = usersRead ? facts.users.rows.filter((u) => !u.isActive).sort(byName).map((u) => {
      const managing = managerWords(u);
      const untick = step(u.roleId ? 10 : 11, `Untick Allow Forecasting${u.roleId ? "" : " (no role)"}`, FIX.untick("the person in the row", !!u.roleId));
      return {
        name: u.name, username: u.username, kind: "User", place: roleWords(u), places: [u.roleId, ...managing.places], noRole: !u.roleId,
        what: `Inactive, but Allow Forecasting is still on.${managing.text}`, rowWhat: managing.rowWhat,
        items: [], itemsTitle: "", fix: FIX.untick(u.name, !!u.roleId), short: untick.short, extra: managing.extra, how: [...untick.how, ...managing.how], link: { user: u.id },
      };
    }) : [];
    const notes = unseen.length && findings.length ? [`Could not check whether the people listed here are the forecast manager of ${unseen.join(" or ")}.`] : [];
    add("inactive-allowed", "Inactive users still allowed to forecast",
      "Deactivating a user does not turn off Allow Forecasting, so people who have left stay in the forecast setup.",
      ["User", "Role"], [usersRead ? checked("Users") : notChecked("Users", WHY.users)], findings, notes);
  }

  // ---- 4. active forecast users with no quota for the current period ----
  {
    const parts = [];
    const missing = new Map(); // user Id -> [{type, territory}]
    const need = (u, type, territory = "", territoryId = "") => addTo(missing, u.id, { type, territory, territoryId });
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
            const territory = territoryById.get(id);
            if (territory.modelId === type.modelId && !have.has(`${u.id}|${type.id}|${id}`)) need(u, type, territory.name, id);
          }
        }
      }
      if (!roleTypes.length) parts.push(notUsed("Role forecasts", WHY.noRoleType));
      if (!terrTypes.length) parts.push(notUsed("Territory forecasts", WHY.noTerritoryType));
    }
    const period = ctx.period;
    const choose = period?.choose || "the period you are checking";
    const quotaStep = step(17, "Set the quota", FIX.quotaHow(choose));
    const findings = [...missing.keys()].map((id) => activeById.get(id)).sort(byName).map((u) => {
      const list = missing.get(u.id);
      const items = list.map((m) => (m.territory ? `${m.type.label}, territory ${m.territory}` : m.type.label));
      return {
        name: u.name, username: u.username, kind: "User", place: roleWords(u), places: [u.roleId, ...list.map((m) => m.territoryId)], noRole: !u.roleId,
        what: `No quota for: ${items.join("; ")}.`, rowWhat: items.join("; "), items: [], itemsTitle: "", fix: FIX.quota(list, choose), ...quotaStep, link: { page: "Forecasting3Quota" },
      };
    });
    add("no-quota", `People with no quota for ${period && parts.some((p) => p.state === "checked") ? period.name : "the current period"}`,
      "Without a quota there is nothing to measure the person’s forecast against. One row per person, listing everything that is missing.",
      ["User", "Role", "No quota for"], parts, findings);
  }

  // ---- 5. territories with no forecast manager ----
  {
    const stop = typesUnread ? notChecked("Territory forecasts", WHY.types)
      : terrPart("Territory forecasts") || (!usersRead ? notChecked("Territory forecasts", WHY.users) : !ok(facts.members) ? notChecked("Territory forecasts", WHY.members) : null);
    const findings = stop ? [] : noManager(territories, (id) => membersOf.get(id) || [], "territory").map((f) => ({
      name: f.node.name, username: "", kind: "Territory", place: f.node.name, places: [f.node.id], what: f.what, rowWhat: f.rowWhat, items: f.items, itemsTitle: f.itemsTitle,
      fix: FIX.territory(terrNamed(f.node.name), `“${f.node.name}”`, someoneInTerritory(f.node.id)), ...territoryStep(someoneInTerritory(f.node.id)), link: { page: "Territory2Models" },
    }));
    add("territory-manager", "Territories with no forecast manager",
      "A territory forecast rolls up only where a territory has a forecast manager. Territories with no forecast users in or below them are not listed.",
      ["Territory", ""], [stop || checked("Territory forecasts")], findings);
  }
  return { checks, roles, territories };
}

// ---------- the "Role or territory" filter ----------

/** The picker's entry for people without a role. */
export const NO_ROLE = "no-role";
/** How many entries the picker draws at once (it says how many there are). */
export const PICKER_ROWS = 50;
/** How many places the browse tree draws below one parent at a time (then "Show 100 more"). */
export const TREE_ROWS = 100;
/** The tree opens its top places at first only when that draws at most this many rows in all. Above it none is opened:
 *  100 top places with 100 below each would be 10,100 rows. */
export const OPEN_ROWS = 500;

/** Worked out once per model: every role and territory with a gap in it or below it (`gaps` counts a finding once, however
 *  many places below it touches), the people with no role, who is directly below whom, the same places with the most gaps
 *  first (`worst`) and the tree to browse them. A parent loop ends a walk. */
function placeIndex(roles, territories, findings) {
  const nodes = new Map([...roles.map((n) => [n.id, { node: n, kind: "Role" }]), ...territories.map((n) => [n.id, { node: n, kind: "Territory" }])]);
  const children = new Map();
  for (const [id, { node }] of nodes) if (nodes.has(node.parentId)) addTo(children, node.parentId, id);
  const gaps = new Map();
  for (const f of findings) {
    const seen = new Set(); // this finding's places and everything above them
    for (const start of f.places) {
      for (let id = start; nodes.has(id) && !seen.has(id); id = nodes.get(id).node.parentId) {
        seen.add(id);
        gaps.set(id, (gaps.get(id) || 0) + 1);
      }
    }
  }
  const above = (id) => {
    const names = [];
    const seen = new Set([id]);
    for (let p = nodes.get(id).node.parentId; nodes.has(p) && !seen.has(p); p = nodes.get(p).node.parentId) {
      seen.add(p);
      names.push(nodes.get(p).node.rawName);
    }
    return names.reverse().join(" > ");
  };
  // how many roles (or territories) have this own name, and how many have it under a parent of the same name
  const parentName = (node) => nodes.get(node.parentId)?.node.rawName || "";
  const sameName = ({ node, kind }) => JSON.stringify([kind, node.rawName]);
  const sameParent = ({ node, kind }) => JSON.stringify([kind, node.rawName, parentName(node)]);
  const uses = new Map();
  for (const entry of nodes.values()) for (const key of [sameName(entry), sameParent(entry)]) uses.set(key, (uses.get(key) || 0) + 1);
  // `name` is the label the rows and the file use; the picker lists `main` and shows `box` once picked
  const options = [...gaps].map(([id, count]) => {
    const entry = nodes.get(id);
    const { node, kind } = entry;
    const path = above(id);
    const main = uses.get(sameParent(entry)) > 1 && node.apiName ? `${node.rawName} (${node.apiName})` : node.rawName;
    const under = uses.get(sameName(entry)) > 1 && parentName(node) ? `, under ${parentName(node)}` : "";
    const box = `${main}${under} (${kind.toLowerCase()})`;
    return { id, name: node.name, own: node.rawName, main, box, kind, path, gaps: count, hasBelow: children.has(id), parent: nodes.has(node.parentId) ? node.parentId : "", search: `${node.name}\n${main}\n${box}\n${path}`.toLowerCase() };
  }).sort((a, b) => a.own.localeCompare(b.own) || a.path.localeCompare(b.path) || a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
  const noRole = findings.filter((f) => f.noRole).length;
  const nobody = "People with no role";
  if (noRole) options.unshift({ id: NO_ROLE, name: nobody, own: nobody, main: nobody, box: nobody, kind: "", path: "", gaps: noRole, hasBelow: false, parent: "", search: nobody.toLowerCase() });
  const worst = [...options].sort((a, b) => b.gaps - a.gaps); // stable: A to Z stays inside the same count
  return { options, children, worst, tree: placeTree(worst) };
}

/** The listed places as a tree to browse. `worst` is every listed place, most gaps first, so every list in it is too.
 *  Returns {byId, parent: id -> parent id ("" at the top), below: id -> ids directly below it, groups: [{key, label, kind}]};
 *  a group's top places are `below.get(key)`. Places whose parents go round in a circle have no top: the first of the
 *  circle then stands at the top, so each place is in the tree exactly once. */
export function placeTree(worst) {
  const byId = new Map(worst.map((o) => [o.id, o]));
  const parent = new Map(worst.map((o) => [o.id, byId.has(o.parent) ? o.parent : ""]));
  const below = new Map();
  for (const o of worst) if (parent.get(o.id)) addTo(below, parent.get(o.id), o.id);
  const reached = new Set();
  const reach = (top) => {
    const from = new Set([top]); // walked in the order things are added
    for (const id of from) {
      reached.add(id);
      for (const c of below.get(id) || []) from.add(c);
    }
  };
  for (const o of worst) if (!parent.get(o.id)) reach(o.id);
  const order = new Map(worst.map((o, i) => [o.id, i]));
  for (const o of worst) {
    if (reached.has(o.id)) continue;
    const walked = new Set();
    let id = o.id;
    for (; !walked.has(id); id = parent.get(id)) walked.add(id);
    let top = id; // `id` is in the circle: go round it once for its first place
    for (let p = parent.get(id); p !== id; p = parent.get(p)) if (order.get(p) < order.get(top)) top = p;
    reach(top);
    const above = parent.get(top);
    const rest = below.get(above).filter((c) => c !== top);
    if (rest.length) below.set(above, rest);
    else below.delete(above);
    parent.set(top, "");
  }
  const groups = [];
  for (const [kind, label] of [["", ""], ["Role", "Roles"], ["Territory", "Territories"]]) {
    const tops = worst.filter((o) => o.kind === kind && !parent.get(o.id)).map((o) => o.id);
    if (!tops.length) continue;
    below.set(`top:${kind}`, tops);
    groups.push({ key: `top:${kind}`, label, kind });
  }
  return { byId, parent, below, groups };
}

/** The key of the list a place is in: its parent's id, or its group's key at the top. */
const listKey = (tree, id) => tree.parent.get(id) || `top:${tree.byId.get(id).kind}`;

/** What the tree has open at first: the top places, so what is directly below them shows, unless that is more than
 *  OPEN_ROWS rows. */
export function openAtFirst(tree) {
  const open = new Set(tree.groups.flatMap((g) => tree.below.get(g.key)).filter((id) => tree.below.has(id)));
  const rows = tree.groups.reduce((n, g) => n + treeRows(tree, g.key, open, new Map()).length, 0);
  return rows > OPEN_ROWS ? new Set() : open;
}

/** Where the browse panel goes and how tall it may be, from the button's top and bottom and the window's height: below
 *  the button, or above it when below is tight and above is roomier. Opening it must never move the page. */
export function panelRoom(top, bottom, height) {
  const below = height - bottom;
  const up = below < 320 && top > below;
  return { up, max: Math.max(160, Math.min(460, Math.floor(up ? top : below) - 12)) };
}

/** Open everything above `id` (`open`) and draw enough of each long list (`limits`) for it to show. */
export function revealPlace(tree, id, open, limits) {
  if (!tree.byId.has(id)) return;
  for (let at = id; at; at = tree.parent.get(at)) {
    if (at !== id) open.add(at);
    const key = listKey(tree, at);
    const needed = Math.ceil((tree.below.get(key).indexOf(at) + 1) / TREE_ROWS) * TREE_ROWS;
    if (needed > (limits.get(key) || TREE_ROWS)) limits.set(key, needed);
  }
}

/** One group's rows as they show now, top to bottom: places {key, id, level, pos, size}, and after the drawn part of a long
 *  list a row {key, more: the list's key, left: how many are not drawn, level}. */
export function treeRows(tree, groupKey, open, limits) {
  const rows = [];
  const lists = [{ key: groupKey, ids: tree.below.get(groupKey) || [], at: 0, level: 1 }]; // the lists we are inside of
  while (lists.length) {
    const list = lists.at(-1);
    const { key, ids, level } = list;
    const drawn = Math.min(limits.get(key) || TREE_ROWS, ids.length);
    if (list.at >= drawn) {
      if (drawn < ids.length) rows.push({ key: `more:${key}`, more: key, left: ids.length - drawn, level });
      lists.pop();
      continue;
    }
    const id = ids[list.at++];
    rows.push({ key: id, id, level, pos: list.at, size: ids.length });
    if (open.has(id) && tree.below.has(id)) lists.push({ key: id, ids: tree.below.get(id), at: 0, level: level + 1 });
  }
  return rows;
}

/** How well a place's own name fits what is typed, best first: it is the text, starts with it (or what the box shows once
 *  picked does, for a picked label typed over), holds every word; else only the path, the API name or the box text matches. */
function pickRank(option, words) {
  const own = searchWords(option.own).join(" ");
  const text = words.join(" ");
  if (own === text) return 0;
  if (own.startsWith(text) || searchWords(option.box).join(" ").startsWith(text)) return 1;
  return words.every((w) => own.includes(w)) ? 2 : 3;
}

/** What the picker lists for what is typed: every word, any order, against the name and the path. The best fits come
 *  first, by name within each rank, and only then is the list cut. With nothing typed: the most gaps first. */
export function pickerRows(places, typed) {
  const words = searchWords(typed);
  let all = places.worst;
  if (words.length) {
    all = places.options.filter((o) => words.every((w) => o.search.includes(w)));
    const rank = new Map(all.map((o) => [o, pickRank(o, words)]));
    all = all.sort((a, b) => rank.get(a) - rank.get(b)); // stable: the order by name stays inside a rank
  }
  return { rows: all.slice(0, PICKER_ROWS), total: all.length, empty: "No role or territory with gaps matches. Try a different word." };
}

/** A test for "does this finding belong to the picked place" (with everything below it when `below`); null for no filter. */
export function placeFilter(places, id, below = true) {
  if (!id) return null;
  if (id === NO_ROLE) return (f) => !!f.noRole;
  const wanted = new Set([id]); // a set is walked in the order things are added, and nothing is added twice
  if (below) for (const p of wanted) for (const c of places.children.get(p) || []) wanted.add(c);
  return (f) => f.places.some((p) => wanted.has(p));
}

/** A check's findings that pass both the search and the filter. */
export function narrow(findings, query, filter) {
  const found = matchFindings(findings, query);
  return filter ? found.filter(filter) : found;
}

/** The names in a folded list that a typed word matches, when the rest of the row does not show that word: up to 5 and how
 *  many more. null when there is nothing to point out. */
export function foldedMatches(check, f, query) {
  if (f.items.length <= 5) return null; // not folded
  const visible = [f.name, f.username, check.contextHeader ? (check.contextHeader === "Kind" ? f.kind : f.place) : "", f.rowWhat, f.itemsTitle, f.short, ...(f.extra || [])].join("\n").toLowerCase();
  const hidden = searchWords(query).filter((w) => !visible.includes(w));
  if (!hidden.length) return null;
  // the names with all of those words (a full name typed); when no one name has them all, the names with any
  const having = (test) => f.items.filter((n) => test.call(hidden, (w) => n.toLowerCase().includes(w)));
  const all = having(Array.prototype.every);
  const names = all.length ? all : having(Array.prototype.some);
  return names.length ? { names: names.slice(0, 5), more: Math.max(0, names.length - 5) } : null;
}

// ---------- the model ----------

/** Why some managers could not be judged. Many names are counted with 3 examples (the whole list is with the check). */
function unreadManagers(unknown, kinds) {
  const list = unknown.slice(0, 3).map((u) => u.name).join(", ");
  return `${WHY.managers} (${unknown.length > 3 ? `${nf(unknown.length)} ${kinds}, for example ${list}` : list})`;
}

/** "Not checked: ..." sentences, one per reason, for the parts in `state`. */
function reasonLines(checks, state) {
  const byReason = new Map();
  for (const c of checks) {
    for (const p of c.parts) {
      if (p.state !== state) continue;
      const what = c.parts.length > 1 ? `${c.title} (${p.label})` : c.title;
      addTo(byReason, p.reason, what);
    }
  }
  return [...byReason].map(([reason, what]) => `${capital(reason)}. Not checked: ${what.join("; ")}.`);
}

const NOBODY = "no active user is allowed to forecast, so nobody is in the forecast. Turn it on in Setup > Users (Allow Forecasting on the user) or Setup > Forecasts Hierarchy > Enable Users.";

/** The checks that only ever find something when an active person is allowed to forecast. */
const NEEDS_PEOPLE = ["role-manager", "no-quota", "territory-manager"];
export const NOBODY_TO_CHECK = "No active user is allowed to forecast, so there was nobody to check.";

const RAW_LABELS = { types: "Forecast types", settings: "Forecast settings", users: "Users", managers: "Forecast manager users", roles: "Roles", territories: "Territories", members: "Territory members", access: "View All Forecasts", period: "Period", quotas: "Quotas" };

export function analyze(facts) {
  const model = {
    readAt: facts.readAt, apiVersion: facts.apiVersion || "", forecasting: facts.forecasting || "on",
    checks: [], places: placeIndex([], [], []), total: 0, incomplete: false, nobody: false, period: null, types: null, failed: [], skipped: [], raws: [],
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
  const { checks, roles, territories } = runChecks(facts, ctx);
  model.checks = checks;
  model.places = placeIndex(roles, territories, checks.flatMap((c) => c.findings));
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
  // the checks that look for active people had nobody to look at: they say that, not "nothing found"
  if (model.nobody) for (const c of checks) c.nobody = NEEDS_PEOPLE.includes(c.id) && (c.state === "checked" || c.state === "partial");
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

/** The count beside a check's name. A check that did not run never shows 0. `matched` is the number a search left. */
export function countWords(check, matched) {
  if (check.state === "not-checked") return "not checked";
  if (check.state === "not-used") return "not used";
  const total = check.findings.length;
  const count = matched === undefined || !total ? nf(total) : `${nf(matched)} of ${nf(total)}`;
  return check.state === "partial" ? `${count}, not all checked` : count;
}

// ---------- search and long lists ----------

/** How many rows of each check the page draws at first, and adds per "Show more". */
export const PAGE_ROWS = 100;

export const searchWords = (query) => str(query).toLowerCase().split(/\s+/).filter(Boolean);

/** The findings that hold every word typed, in any order, ignoring case. All of them when nothing is typed. */
export function matchFindings(findings, query) {
  const words = searchWords(query);
  return words.length ? findings.filter((f) => words.every((w) => f.text.includes(w))) : findings;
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

// one meaning per column: "Name" is the person, role or territory the row is about, "Role or territory" a role or territory name.
// "Row type" lets Excel sort or filter the gaps apart from the rest: "Gap" (one per gap), "Gap, continued", "Not checked" and
// "About this check".
export const CSV_HEADER = ["Row type", "Check", "Name", "Username", "Kind", "Role or territory", "What is wrong", "Where to fix it in Setup"];

/** The longest text put in one cell (Excel holds 32,767 characters). */
export const CELL_LIMIT = 30000;

/** The text in pieces of at most CELL_LIMIT, cut after "; " or a space; joined again they are the text. */
function splitCell(text) {
  const pieces = [];
  let from = 0;
  while (text.length - from > CELL_LIMIT) {
    const window = text.slice(from, from + CELL_LIMIT);
    const list = window.lastIndexOf("; ");
    const space = window.lastIndexOf(" ");
    let size = list > 0 ? list + 2 : space > 0 ? space + 1 : CELL_LIMIT;
    const last = window.charCodeAt(size - 1);
    if (last >= 0xd800 && last <= 0xdbff) size -= 1; // never between the two halves of one character
    pieces.push(text.slice(from, from + size));
    from += size;
  }
  pieces.push(text.slice(from));
  return pieces;
}

/** A row whose long cells run on into further rows of the same check, name, username, kind and place. */
function fitted(row) {
  const what = splitCell(String(row[6]));
  const fix = splitCell(String(row[7]));
  return Array.from({ length: Math.max(what.length, fix.length) }, (_, i) => [i && row[0] === "Gap" ? "Gap, continued" : row[0], ...row.slice(1, 6), what[i] || "", fix[i] || ""]);
}

export function csvRows(model) {
  const rows = [CSV_HEADER];
  const add = (row) => { for (const r of fitted(row)) rows.push(r); };
  const note = (label, text, type = "About this check") => add([type, label, "", "", "", "", text, ""]);
  // every gap first, then what was not checked and what is said about the check
  for (const c of model.checks) {
    for (const f of c.findings) add(["Gap", c.title, f.name, f.username, f.kind, f.place, `${f.what}${f.items.length ? ` ${f.itemsTitle}: ${f.items.join("; ")}.` : ""}`, f.fix]);
  }
  if (model.forecasting === "off") note("Forecasting is off", model.headline.text);
  else if (model.headline.tone === "good") note("Nothing to fix", model.headline.text);
  if (model.nobody) note("Nobody is allowed to forecast", capital(NOBODY));
  for (const c of model.checks) {
    // only a check that ran: never one that was not checked, not used, or ran partly
    if (c.state === "checked" && !c.findings.length) note(c.title, c.nobody ? NOBODY_TO_CHECK : "None found.");
    for (const p of c.parts) {
      if (p.state === "checked") continue;
      note(c.title, `Not checked${c.parts.length > 1 ? ` (${p.label})` : ""}: ${p.reason}.`, "Not checked");
      // one row each, since a cell cannot hold a very long list
      for (const a of p.affected || []) add(["Not checked", c.title, a.name, "", a.kind, "", `Not checked: ${WHY.managers.replace("users", "user")}.`, ""]);
    }
  }
  for (const line of scopeWords(model)) note("Checked", line);
  if (model.checks.length) for (const line of NEVER_CHECKED) note("Never checked by this page", line);
  return rows;
}

export const csvText = (model) => toCsv(csvRows(model));

export function csvName(model, date = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return `forecast-setup-check_${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}${model.incomplete ? "_not-complete" : ""}.csv`;
}

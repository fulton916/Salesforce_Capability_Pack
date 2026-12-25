// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// A made-up org for ?demo=1. It answers the page's own reads (forecast-check-read.js), so the demo runs the real reader
// and rules. Every name, Id and address is invented (example.com).
//
// Planted, at least one of each finding: roles with roles below and no forecast manager (Sales West has forecasters in
// it, Sales EMEA only below it), an inactive manager on a role with nothing below (Sales East), inactive users still
// allowed to forecast, people with no quota, and territories with no forecast manager (Central directly, Europe only
// below). No territory has an inactive manager: Salesforce clears it. Look-alikes that must not be listed: Sales
// Southwest (a forecaster and no manager, but nothing below it), Marketing, South and Unassigned (no forecasters in or
// below them).
//
// The "large" case is a separate made-up company, built in code: about 3,000 people with no quota, several dozen roles,
// two roles and several territories that share a name under different parents, and some inactive users, so every check has findings.

export const DEMO_CASES = [
  { id: "", text: "Sample company with every kind of gap." },
  { id: "forecasting-off", text: "Forecasting is turned off." },
  { id: "no-view-all", text: "You do not have View All Forecasts: quotas are not checked." },
  { id: "failed-read", text: "The roles cannot be read." },
  { id: "no-territory-type", text: "An org with no territory forecasts." },
  { id: "large", text: "A large company: about 3,000 people with no quota." },
];

const id = (prefix, n) => `${prefix}${String(n).padStart(12, "0")}AAA`;
const MODEL = id("0MA", 1);
const ROLE_TYPE = id("0Db", 1);
const TERR_TYPE = id("0Db", 2);

const TYPES = [
  { Id: ROLE_TYPE, DeveloperName: "OpportunityRevenue", MasterLabel: "Opportunity Revenue", IsActive: true, CanDisplayQuotas: true, RoleType: "R", Territory2ModelId: null },
  { Id: TERR_TYPE, DeveloperName: "TerritoryRevenue", MasterLabel: "Territory Revenue", IsActive: true, CanDisplayQuotas: true, RoleType: "Y", Territory2ModelId: MODEL },
];

const role = (n, Name, parent, manager) => ({ Id: id("00E", n), Name, DeveloperName: `${Name.replace(/ /g, "_")}_${n}`, ParentRoleId: parent ? id("00E", parent) : null, ForecastUserId: manager ? id("005", manager) : null });
const ROLES = [
  role(1, "Head of Sales", 0, 1),
  role(2, "Sales West", 1, 0),
  role(3, "Sales EMEA", 1, 0),
  role(4, "Sales Nordics", 3, 4),
  role(5, "Sales East", 1, 7),
  role(6, "Marketing", 1, 0),
  role(7, "Sales Southwest", 2, 0),
];

const user = (n, Name, roleNumber, IsActive = true) => ({ Id: id("005", n), Name, Username: `${Name.toLowerCase().replace(/ /g, ".")}@example.com`, IsActive, UserRoleId: roleNumber ? id("00E", roleNumber) : null });
const USERS = [
  user(1, "Alex Morgan", 1),
  user(2, "Priya Nair", 2),
  user(3, "Tom Becker", 2),
  user(4, "Ingrid Larsen", 4),
  user(5, "Olu Adeyemi", 4),
  user(6, "Jamie Fox", 0),
  user(7, "Dana Reed", 5, false),
  user(8, "Chris Vale", 2, false),
  user(9, "Marco Ruiz", 1, false),
  user(10, "Noah Kim", 7),
];

const territory = (n, Name, parent, manager) => ({ Id: id("0MI", n), Name, DeveloperName: `${Name.replace(/ /g, "_")}_${n}`, ParentTerritory2Id: parent ? id("0MI", parent) : null, ForecastUserId: manager ? id("005", manager) : null, Territory2ModelId: MODEL });
const TERRITORIES = [
  territory(1, "Global Accounts", 0, 1),
  territory(2, "Central", 1, 0),
  territory(3, "Europe", 1, 0),
  territory(4, "Benelux", 3, 5),
  territory(5, "South", 1, 0),
  territory(6, "Unassigned", 1, 0),
];

const MEMBERS = [[1, 1], [2, 2], [3, 2], [5, 4], [4, 4]].map(([u, t]) => ({ UserId: id("005", u), Territory2Id: id("0MI", t) }));

const quota = (u, type, t = 0) => ({ QuotaOwnerId: id("005", u), ForecastingTypeId: type, Territory2Id: t ? id("0MI", t) : null });
// Missing on purpose: Tom (role and Central), Jamie (role), Priya (Central), Ingrid (Benelux).
const QUOTAS = [quota(1, ROLE_TYPE), quota(2, ROLE_TYPE), quota(4, ROLE_TYPE), quota(5, ROLE_TYPE), quota(10, ROLE_TYPE), quota(1, TERR_TYPE, 1), quota(5, TERR_TYPE, 4)];

const SAMPLE = { users: USERS, roles: ROLES, territories: TERRITORIES, members: MEMBERS, quotas: QUOTAS };

const FIRST = "Ada Ben Cara Dev Elin Femi Gita Hugo Ines Jon Kaia Liam Mira Nils Oona Pavel Quinn Rosa Sami Tova Uma Vik Wren Xavi Yara Zane Anya Bruno Celia Dario Edda Felix Greta Hamid Ilse Juno Kofi Lena Matteo Noor Otto Pia Rafa Signe Teo Ursa Vera Wim Yusuf Zita Asha Boris Cleo Dmitri Elsa Farid Gala Henk Ivy Jarek".split(" ");
const LAST = "Abara Brandt Castell Dorsey Eklund Faraday Galindo Hollis Ibarra Jansen Keller Lindqvist Moreau Novak Okafor Pereira Quist Romano Sato Tamm Ueda Varga Weiss Xiong Yilmaz Zeller Ahlberg Bellamy Corwin Duarte Ennis Foss Grady Haugen Ionescu Juarez Kovac Lowry Mbeki Nyberg Ortega Pruitt Rahman Soler Thorne Ulrich Vance Whitlock Yates Zapata Amato Boone".split(" ");
const REGIONS = ["North", "South", "East", "West", "Central", "Pacific", "Atlantic", "Alpine"];
const TEAMS = ["Enterprise", "Commercial", "Public Sector", "Startups", "Renewals", "Partners"];

/** The large company: a head of sales, 8 regions, 6 teams in each, and about 3,200 people in the teams. */
function largeCompany() {
  const users = [];
  const person = (roleNumber, active = true) => {
    const n = users.length;
    users.push(user(n + 1, `${FIRST[n % FIRST.length]} ${LAST[Math.floor(n / FIRST.length) % LAST.length]}`, roleNumber, active));
    return n + 1;
  };
  const head = person(1);
  const roles = [];
  const teamRoles = [];
  let number = 1;
  REGIONS.forEach((region, r) => {
    const regionRole = ++number;
    const leader = person(regionRole, r !== 5); // one region's manager has left
    // two regions have no forecast manager
    roles.push(role(regionRole, `${region} Sales`, 1, r === 2 || r === 6 ? 0 : leader));
    TEAMS.forEach((team, t) => {
      const teamRole = ++number;
      teamRoles.push(teamRole);
      // one team in each of the first three regions has a manager who left, on a role with nothing below it
      const manager = t === 0 && r < 3 ? person(teamRole, false) : 0;
      roles.push(role(teamRole, `${region} ${team}`, regionRole, manager));
    });
  });
  roles.unshift(role(1, "Head of Sales", 0, head));
  // two roles with the same name under different regions (the first two region roles), each with one person
  for (const region of roles.filter((r) => r.ParentRoleId === id("00E", 1)).slice(0, 2)) {
    const n = ++number;
    roles.push({ ...role(n, "Key Accounts", 1, 0), ParentRoleId: region.Id });
    roles.push(role(++number, `Key Accounts Support ${n}`, n, 0));
    person(n);
  }
  for (let n = 0; n < 3100; n++) person(n % 97 === 0 ? 0 : teamRoles[n % teamRoles.length], n % 61 !== 0);

  // territories: the same team names under every region
  const territories = [territory(1, "Worldwide", 0, head)];
  const teamTerritories = [];
  let next = 1;
  REGIONS.forEach((region, r) => {
    const regionTerritory = ++next;
    territories.push(territory(regionTerritory, `${region} Region`, 1, r % 3 === 0 ? 0 : head));
    for (const team of TEAMS.slice(0, 3)) {
      territories.push(territory(++next, team, regionTerritory, 0));
      teamTerritories.push(next);
    }
  });
  const members = [];
  const quotas = [];
  users.forEach((u, n) => {
    if (n % 5 === 0) members.push({ UserId: u.Id, Territory2Id: id("0MI", teamTerritories[n % teamTerritories.length]) });
    if (n % 40 === 7) quotas.push({ QuotaOwnerId: u.Id, ForecastingTypeId: ROLE_TYPE, Territory2Id: null });
  });
  return { users, roles, territories, members, quotas };
}

const pad = (n) => String(n).padStart(2, "0");
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** The calendar month `now` is in, so the demo's "current period" is always right. Its label has the form Salesforce uses
 *  when the fiscal year starts in January. */
function month(now) {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  return { Id: id("026", 1), Type: "Month", FullyQualifiedLabel: `${MONTH_NAMES[m - 1]} FY ${y}`, StartDate: `${y}-${pad(m)}-01`, EndDate: `${y}-${pad(m)}-${pad(new Date(y, m, 0).getDate())}` };
}

const answer = (status, body) => ({ ok: status < 300, status, text: async () => JSON.stringify(body) });
const rows = (records) => answer(200, { totalSize: records.length, done: true, records });
const refused = (errorCode, message) => answer(400, [{ errorCode, message }]);

/** A stand-in for `fetch` for one of DEMO_CASES. */
export function demoFetch(caseId = "", now = new Date()) {
  const noTerritory = caseId === "no-territory-type";
  const { users, roles, territories, members, quotas } = caseId === "large" ? largeCompany() : SAMPLE;
  return async (address) => {
    const url = new URL(address, "https://demo.invalid");
    if (url.pathname.endsWith("/services/data/")) return answer(200, [{ version: "67.0" }]);
    const soql = url.searchParams.get("q") || "";
    if (/FROM ForecastingType/.test(soql)) {
      if (caseId === "forecasting-off") return refused("INVALID_TYPE", "sObject type 'ForecastingType' is not supported.");
      return rows(noTerritory ? TYPES.filter((t) => t.RoleType === "R") : TYPES);
    }
    if (/FROM ForecastingSettings/.test(soql)) return rows([{ IsForecastsEnabled: true, Metadata: { globalForecastRangeSettings: { periodType: "Month" }, globalQuotasSettings: { showQuotas: true } } }]);
    if (/FROM UserPermissionAccess/.test(soql)) return rows([{ PermissionsViewAllForecasts: caseId !== "no-view-all" }]);
    if (/FROM Period/.test(soql)) return rows([month(now)]);
    if (/FROM ForecastingQuota/.test(soql)) return rows(noTerritory ? quotas.filter((q) => !q.Territory2Id) : quotas);
    if (/FROM UserRole/.test(soql)) return caseId === "failed-read" ? refused("INSUFFICIENT_ACCESS", "Made-up refusal: the demo cannot read the roles.") : rows(roles);
    if (/FROM UserTerritory2Association/.test(soql)) return rows(members);
    if (/FROM Territory2 /.test(soql)) return rows(territories);
    if (/FROM User WHERE ForecastEnabled/.test(soql)) return rows(users);
    if (/FROM User WHERE Id IN/.test(soql)) return rows(users.filter((u) => soql.includes(u.Id)));
    return answer(404, [{ errorCode: "NOT_FOUND", message: "The demo does not have this." }]);
  };
}

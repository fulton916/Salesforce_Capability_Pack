// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Why can a user see this record?" Pure reasoning: no browser, no network.
//
// `explain(facts)` takes facts gathered from the org by record-access-read.js (schema
// "sf-record-access/1") and works out every route that gives each user access, written as a short
// chain of plain steps. The verdict is NEVER worked out here: it comes only from Salesforce's own
// UserRecordAccess answer in `user.sf`. Routes are our explanation; when they do not match
// Salesforce's answer the result says so (`mismatch`) and lists likely causes, never a guess as fact.

import { looksLikeId } from "../../shared/recordid.js";
import { ruleSentences } from "./record-access-rules.js";
import { matchRuleRow, ruleWords, terrBare, dayText } from "./record-access-sharing.js";

export { looksLikeId };

export const ACCESS_SCHEMA = "sf-record-access/1";

// ---------- record Ids and links ----------

/** The 18-character form of an Id (the check letters are worked out from the capitals of the 15). */
export function to18(id) {
  if (typeof id !== "string" || id.length !== 15) return id;
  let suffix = "";
  for (let i = 0; i < 3; i++) {
    let n = 0;
    for (let j = 0; j < 5; j++) {
      const c = id[i * 5 + j];
      if (c >= "A" && c <= "Z") n |= 1 << j;
    }
    suffix += "ABCDEFGHIJKLMNOPQRSTUVWXYZ012345"[n];
  }
  return id + suffix;
}

const k = (id) => String(id || "").slice(0, 15); // compare Ids by their first 15 characters

// ---------- levels ----------

const ORDER = ["none", "view", "edit", "full"];
const rank = (l) => Math.max(0, ORDER.indexOf(l));
const tier = (l) => Math.min(rank(l), 2); // edit and full count as the same when checking Salesforce's answer
const higher = (a, b) => (rank(a) >= rank(b) ? a : b);
const lower = (a, b) => (rank(a) <= rank(b) ? a : b);

export const LEVEL_PHRASE = {
  none: "can't see this record",
  view: "can view this record",
  edit: "can edit this record",
  full: "has full access to this record",
};
const LEVEL_SHORT = { none: "can't see it", view: "can view it", edit: "can edit it", full: "has full access to it" };
const SAME_TEXT = {
  none: "Neither user can see this record.",
  view: "Both users can view this record.",
  edit: "Both users can edit this record.",
  full: "Both users have full access to this record.",
};
const GIVES = { view: "view access", edit: "edit access", full: "full access" };

/** What the user can actually do, from Salesforce's own answer (UserRecordAccess): none / view / edit / full;
 *  null when it was not read. "All" counts as full only when the user can also edit and delete (object
 *  permissions can hold a user back even when sharing gives everything). */
export function sfLevel(sf) {
  if (!sf) return null;
  if (!(sf.read || sf.all)) return "none";
  if (!sf.edit) return "view";
  return sf.all && sf.delete ? "full" : "edit";
}

/** What sharing alone gives, from the same answer (HasAllAccess counts, even when the user cannot edit). */
export function sfShareLevel(sf) {
  if (!sf) return null;
  if (sf.all) return "full";
  if (sf.edit) return "edit";
  if (sf.read) return "view";
  return "none";
}

/** Plain-words examples for a list, used in "N members". */
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Exact name match first, the rest in their order. */
export function exactFirst(users, text) {
  const t = String(text || "").trim().toLowerCase();
  if (!t) return users;
  const hit = (u) => String(u.name || "").trim().toLowerCase() === t || String(u.username || "").trim().toLowerCase() === t;
  return [...users.filter(hit), ...users.filter((u) => !hit(u))];
}

/** A share row's access level ("Read", "Edit", "All") as view / edit / full; null when not recognised. */
export function shareLevel(s) {
  const v = String(s || "").toLowerCase();
  if (v === "read") return "view";
  if (v === "edit" || v === "readwrite") return "edit";
  if (v === "all" || v === "full") return "full";
  return null;
}

/** Org-wide default as a level for everyone; null when it gives nothing (Private) or is not recognised. */
function owdLevel(model) {
  switch (model) {
    case "Read": case "ReadSelect": case "ReadOnly": return "view";
    case "ReadWrite": case "ReadWriteTransfer": return "edit";
    case "FullAccess": return "full";
    default: return null;
  }
}

/** The org-wide default in plain words. */
export function owdText(model, plural) {
  const P = plural || "Records";
  switch (model) {
    case "Private": return `${P} are Private: only the owner, people above them in the role hierarchy and people it is shared with can see them.`;
    case "Read": return `${P} are Public Read Only: everyone can see them, but only the owner, people above them and people it is shared with can edit them.`;
    case "ReadWrite": return `${P} are Public Read/Write: everyone can see and edit them.`;
    case "ReadWriteTransfer": return `${P} are Public Read/Write/Transfer: everyone can see, edit and transfer them.`;
    case "FullAccess": return `${P} are Public Full Access: everyone can see, edit and delete them.`;
    case "ControlledByParent": return `${P} get their access from the record they belong to (their parent). Usually, whoever can't see the parent can't see them, but seeing the parent is not always enough: some kinds, such as tasks and events, can also depend on the other records they are linked to.`;
    case undefined: case null: case "": return "The org-wide default could not be read.";
    default: return `The org-wide default for ${P.toLowerCase()} is "${model}".`;
  }
}

// ---------- row causes ----------

const TEAM_WORD = { Account: "account team", Opportunity: "opportunity team", Case: "case team" };

/** What a share row's RowCause means, in plain words. `phrase` is the start of a sentence ("... with X"). */
export function causeInfo(code, objectApi) {
  const c = String(code || "");
  switch (c) {
    case "Owner": return { kind: "owner", phrase: "Owned" };
    case "Manual": return { kind: "manual", phrase: "Shared manually" };
    case "Rule": return { kind: "rule", phrase: "Shared by a sharing rule" };
    case "GuestRule": return { kind: "rule", phrase: "Shared by a guest user sharing rule" };
    case "Team": return { kind: "team", phrase: `Shared through the ${TEAM_WORD[objectApi] || "record team"}` };
    case "ImplicitChild": return { kind: "implicit", phrase: "Shared implicitly", why: "through access to its parent account" };
    case "ImplicitParent": return { kind: "implicit", phrase: "Shared implicitly", why: "because of access to a child record of this record (such as a case, contact or opportunity)" };
    default:
      // Two territory causes can sit on one record (for example Territory and Territory2AssociationManual): word them apart.
      if (/territor/i.test(c)) return { kind: "territory", phrase: /manual/i.test(c) ? "Shared through manual territory assignment (added to the territory by hand)" : "Shared through territory assignment" };
      if (/__c$/.test(c)) return { kind: "apex", phrase: `Shared by the Apex sharing reason '${c.replace(/__c$/, "").replace(/_/g, " ")}'` };
      return { kind: "unknown", phrase: `Shared (reason code '${c}')` };
  }
}

// ---------- the facts, indexed ----------

/** Display names for territories: a name used more than once is told apart by where it sits ("EM (under EMEA Region)"),
 *  and by the whole path when that is still not enough. Never by name alone. */
function territoryNames(items) {
  const byId = new Map(items.map((t) => [k(t.id), t]));
  const count = new Map();
  for (const t of items) count.set(t.name, (count.get(t.name) || 0) + 1);
  const path = (t) => {
    const parts = [t.name];
    const seen = new Set([k(t.id)]);
    let cur = byId.get(k(t.parentId));
    while (cur && !seen.has(k(cur.id))) { parts.unshift(cur.name); seen.add(k(cur.id)); cur = byId.get(k(cur.parentId)); }
    return parts;
  };
  const first = new Map();
  for (const t of items) {
    if (count.get(t.name) < 2) { first.set(k(t.id), t.name); continue; }
    const par = byId.get(k(t.parentId));
    first.set(k(t.id), par ? `${t.name} (under ${par.name})` : `${t.name} (top level)`);
  }
  const used = new Map();
  for (const v of first.values()) used.set(v, (used.get(v) || 0) + 1);
  const out = new Map();
  for (const t of items) {
    const v = first.get(k(t.id));
    out.set(k(t.id), used.get(v) > 1 ? `${t.name} (path: ${path(t).join(" > ")})` : v);
  }
  // Whole paths that are still the same (identical names all the way up): number them.
  const again = new Map();
  for (const v of out.values()) again.set(v, (again.get(v) || 0) + 1);
  const seenNo = new Map();
  for (const t of [...items].sort((x, y) => (k(x.id) < k(y.id) ? -1 : 1))) {
    const v = out.get(k(t.id));
    if (again.get(v) > 1) { const n = (seenNo.get(v) || 0) + 1; seenNo.set(v, n); out.set(k(t.id), `${v.replace(/\)$/, "")}, ${n} of ${again.get(v)})`); }
  }
  return out;
}

function buildCtx(facts) {
  const rec = facts.record || {};
  const roles = new Map((facts.roles || []).map((r) => [k(r.id), r]));
  const terrs = new Map((facts.territories?.items || []).map((t) => [k(t.id), t]));
  const groups = new Map((facts.groups || []).map((g) => [k(g.id), g]));
  const shareUsers = new Map((facts.shareUsers || []).map((u) => [k(u.id), u]));
  const memberRoles = new Map(Object.entries(facts.memberRoles || {}).map(([id, v]) => [k(id), v]));
  const terrNames = territoryNames(facts.territories?.items || []);
  return {
    facts, rec, roles, terrs, groups, shareUsers, memberRoles,
    permsApply: facts.object?.permissionsApply !== false,
    plural: facts.object?.plural || facts.object?.label || "records",
    label: facts.object?.label || "record",
    api: facts.object?.api || rec.object || "",
    hierarchy: facts.object?.grantByHierarchy !== false,
    ownerName: rec.ownerName || "the owner",
    roleName: (id) => roles.get(k(id))?.name || "a role",
    terrName: (id) => terrNames.get(k(id)) || "a territory",
  };
}

/** Names of the Ids in the facts (the owner or owner queue, the users and groups the record is shared with, the chosen users): Map of the
 *  Id's first 15 characters -> name. For a rule's values and for the "Shared with" list. */
function idNames(ctx) {
  const out = new Map();
  const add = (id, name) => { if (id && name) out.set(k(id), name); };
  for (const g of ctx.groups.values()) add(g.id, g.name || g.developerName);
  add(ctx.facts.account?.owner?.id, ctx.facts.account?.owner?.name);
  for (const u of ctx.shareUsers.values()) add(u.id, u.name);
  for (const u of ctx.facts.users || []) add(u.id, u.name);
  add(ctx.rec.ownerId, ctx.rec.ownerName);
  return out;
}

// ---------- what could not be read ----------

/** What could not be read and matters for this user: "groups", "territories" (their assignments), "object" (profile and permission sets),
 *  "childCounts", and the org's lists "roles" (only for a user who has a role) and "territoryList". Facts without `unread` were read in full. */
function unreadFor(u, ctx) {
  const mine = new Set(u.unread || []);
  const org = ctx.facts.unread || [];
  if (org.includes("roles") && u.roleId) mine.add("roles");
  if (org.includes("territories")) mine.add("territoryList");
  return mine;
}

const UNREAD_WORDS = {
  groups: (n) => `${n}'s group memberships`,
  territories: (n) => `${n}'s territory assignments`,
  object: (n) => `${n}'s profile and permission sets`,
  childCounts: (n) => `the child records ${n} owns`,
  roles: () => "the list of roles",
  territoryList: () => "the list of territories",
};
const andList = (xs) => (xs.length <= 1 ? xs[0] || "" : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const unreadWords = (keys, name) => cap(andList(keys.map((x) => UNREAD_WORDS[x](name))));

/** One line for the person's card: what was not read, so a route through it may be missing. null when everything was read. */
function unreadLine(u, name, ctx) {
  const keys = Object.keys(UNREAD_WORDS).filter((x) => unreadFor(u, ctx).has(x));
  return keys.length ? `${unreadWords(keys, name)} could not be read, so a route may be missing.` : null;
}

/** Ids strictly above `id` (parent, grandparent, ...), cycle-safe. */
function above(map, id) {
  const out = [];
  const seen = new Set([k(id)]);
  let cur = map.get(k(id));
  while (cur && cur.parentId) {
    const p = k(cur.parentId);
    if (seen.has(p)) break;
    seen.add(p);
    out.push(p);
    cur = map.get(p);
  }
  return out;
}

const isInternal = (u) => !u.userType || u.userType === "Standard";

function groupName(g, ctx) {
  if (/^Role/.test(g.type)) return ctx.roles.get(k(g.relatedId))?.name || g.name || "a role";
  if (/^Territory/.test(g.type)) return ctx.terrs.has(k(g.relatedId)) ? ctx.terrName(g.relatedId) : g.name || "a territory";
  return g.name || g.developerName || "a group";
}

/** "public group 'X'", "role 'R' and the roles below it", ... */
export function groupLabel(g, ctx) {
  const n = groupName(g, ctx);
  switch (g.type) {
    case "Regular": return `public group '${n}'`;
    case "Queue": return `queue '${n}'`;
    case "Role": return `role '${n}'`;
    case "RoleAndSubordinates": return `role '${n}' and the roles below it`;
    case "RoleAndSubordinatesInternal": return `role '${n}' and the roles below it (internal users)`;
    case "Territory": return `territory '${n}'`;
    case "TerritoryAndSubordinates": return `territory '${n}' and the territories below it`;
    case "Organization": return "all internal users";
    case "GuestUserGroup": return `the guest user of site '${n}'`;
    default: return `group '${n}' (type ${g.type})`;
  }
}


// ---------- which sharing rule made a "Rule" share row ----------

/** The group's kind and the API name of its role, group or territory (what a rule's "shared with" names). null when unknown. */
function ruleTarget(g, ctx) {
  if (/^Role/.test(g.type)) { const a = ctx.roles.get(k(g.relatedId))?.apiName; return a ? { type: g.type, name: a } : null; }
  if (/^Territory/.test(g.type)) { const t = ctx.terrs.get(k(g.relatedId)); return t?.apiName ? { type: g.type, name: t.apiName, model: t.modelApi || "" } : null; }
  if (g.type === "Organization") return { type: g.type, name: "" };
  if (g.type === "Regular" || g.type === "Queue" || g.type === "GuestUserGroup") return g.developerName ? { type: g.type, name: g.developerName } : null;
  return null;
}

/** For a "Rule" share row to a group: which of the object's rules fit it, {res (from matchRuleRow), env}, or null when that cannot be told
 *  (rules not read, or the group's API name not known). `sc` = the account scope for an account row. */
function rulesOfRow(row, target, sc, ctx) {
  const sh = ctx.facts.sharing;
  const objApi = sc ? "Account" : ctx.api;
  const entry = sh?.rules?.[objApi];
  if (!entry || !entry.read) return null;
  const tgt = ruleTarget(target, ctx);
  if (!tgt) return null;
  const roleApi = (id) => ctx.roles.get(k(id))?.apiName;
  const ow = sc ? ctx.facts.account?.owner : { kind: ctx.rec.ownerKind, id: ctx.rec.ownerId, roleId: ctx.rec.ownerRoleId, name: ctx.rec.ownerName };
  const owner = ow ? { kind: ow.kind || "user", id: ow.id, roleId: ow.roleId || null, name: ow.name || "", groupDev: ow.kind === "queue" ? ctx.groups.get(k(ow.id))?.developerName : null } : null;
  const env = {
    owner, values: sh.values?.[objApi], unreadable: sh.unreadable?.[objApi] || [], describe: sh.describes?.[objApi], fromGroups: sh.fromGroups || {}, recordWord: sc ? "account" : "record",
    roleApi, roleChain: (id) => [k(id), ...above(ctx.roles, id)],
    nameOf: (type, api) => {
      const low = (/^Territory/.test(type) ? terrBare(api) : api).toLowerCase();
      if (/^Role/.test(type)) return [...ctx.roles.values()].find((r) => (r.apiName || "").toLowerCase() === low)?.name || api;
      if (/^Territory/.test(type)) { const t = [...ctx.terrs.values()].find((x) => (x.apiName || "").toLowerCase() === low); return t ? ctx.terrName(t.id) : api; }
      if (type === "Regular") return sh.fromGroups?.[api]?.name || [...ctx.groups.values()].find((g) => (g.developerName || "").toLowerCase() === low)?.name || api;
      return api;
    },
  };
  const child = sc ? { Case: "case", Opportunity: "opportunity", Contact: "contact" }[ctx.api] : null;
  if (sc && !child) return null;
  return { res: matchRuleRow(entry.items || [], { target: tgt, level: row.level, child, env, ownerNoun: sc ? "account owner" : "record's owner" }), env };
}

/** The same as words for a route: {lead, extra}, naming the rule (or the rules that fit), or null to keep the plain wording. */
function ruleMatch(row, target, sc, ctx, toLabel) {
  const found = rulesOfRow(row, target, sc, ctx);
  if (!found) return null;
  const { res, env } = found;
  const sh = ctx.facts.sharing;
  const words = ruleWords(res, {
    prefix: sc ? "The account is shared" : "Shared", toLabel, noun: sc ? "accounts" : ctx.plural.toLowerCase(), env,
    objectLabel: sc ? "Account" : ctx.label, objectNames: sc ? ["Account"] : [ctx.label, ctx.api], onAccount: !!sc, level: row.level, recalc: sh.recalc,
  });
  if (words.uncertain && !sh.recalc?.read) ctx.recalcUnread = true;
  return words;
}

/** For one user: every group they are in (directly or through other groups, their role, their territories),
 *  with how they get there. Map of group key -> {kind: user | role | territory | organization | group, ...}. */
function computeReach(u, ctx) {
  const via = new Map();
  const roleChain = u.roleId ? [k(u.roleId), ...above(ctx.roles, u.roleId)] : [];
  const terrChain = new Map(); // territory key (the user's or one above it) -> the user's territory it comes from
  for (const t of u.territoryIds || []) {
    terrChain.set(k(t), k(t));
    for (const a of above(ctx.terrs, t)) if (!terrChain.has(a)) terrChain.set(a, k(t));
  }
  const queue = [];
  const add = (gk, v) => { if (!via.has(gk)) { via.set(gk, v); queue.push(gk); } };

  for (const e of u.memberOf || []) if (k(e.memberId) === k(u.id)) add(k(e.groupId), { kind: "user" });
  for (const g of ctx.groups.values()) {
    const rel = k(g.relatedId);
    const gk = k(g.id);
    if (g.type === "Role" && u.roleId && rel === k(u.roleId)) add(gk, { kind: "role" });
    else if (/^RoleAndSubordinates/.test(g.type) && roleChain.includes(rel)) add(gk, { kind: "role" });
    else if (g.type === "Territory" && terrChain.get(rel) === rel) add(gk, { kind: "territory", territoryId: rel });
    else if (g.type === "TerritoryAndSubordinates" && terrChain.has(rel)) add(gk, { kind: "territory", territoryId: terrChain.get(rel) });
    else if (g.type === "Organization" && isInternal(u)) add(gk, { kind: "organization" });
    else if (g.type === "GuestUserGroup" && rel === k(u.id)) add(gk, { kind: "guest" }); // a site's guest user is in the group named for them
  }
  const parents = new Map(); // member key -> [group key]
  for (const e of u.memberOf || []) {
    const m = k(e.memberId);
    if (!parents.has(m)) parents.set(m, []);
    parents.get(m).push(k(e.groupId));
  }
  // Breadth-first, so the path kept for each group is the shortest. The visited map makes loops harmless.
  for (let i = 0; i < queue.length; i++) {
    for (const p of parents.get(queue[i]) || []) add(p, { kind: "group", from: queue[i] });
  }
  return via;
}

/** Steps from a group the record is shared with down to the user. */
function chainSteps(gk, u, name, via, ctx) {
  const path = [gk];
  const seen = new Set(path);
  while (via.get(path.at(-1))?.kind === "group") {
    const next = via.get(path.at(-1)).from;
    if (seen.has(next)) break;
    seen.add(next);
    path.push(next);
  }
  const grp = (key) => ctx.groups.get(key) || { type: "Regular", name: "a group" };
  const steps = [];
  for (let i = 0; i < path.length - 1; i++) steps.push(`${cap(groupLabel(grp(path[i]), ctx))} includes ${groupLabel(grp(path[i + 1]), ctx)}`);
  const seed = path.at(-1);
  const v = via.get(seed) || {};
  const sg = grp(seed);
  if (v.kind === "user") steps.push(`${name} is a direct member of ${groupLabel(sg, ctx)}`);
  else if (v.kind === "role") {
    const rel = k(sg.relatedId);
    steps.push(rel === k(u.roleId) ? `${name}'s role is '${ctx.roleName(rel)}'` : `${name}'s role '${u.roleName || ctx.roleName(u.roleId)}' is below '${ctx.roleName(rel)}'`);
  } else if (v.kind === "territory") {
    const rel = k(sg.relatedId);
    steps.push(rel === v.territoryId ? `${name} is assigned to territory '${ctx.terrName(rel)}'` : `${name} is assigned to territory '${ctx.terrName(v.territoryId)}', which is below '${ctx.terrName(rel)}'`);
  } else if (v.kind === "organization") steps.push(`${name} is an internal user`);
  else if (v.kind === "guest") steps.push(`${name} is the guest user of site '${groupName(sg, ctx)}'`);
  return steps;
}

const CHILD_WORDS = { Opportunity: ["opportunity", "opportunities"], Case: ["case", "cases"], Contact: ["contact", "contacts"] };
const childParts = (counts) => Object.entries(counts).filter(([, n]) => n > 0).map(([o, n]) => `${n} ${(CHILD_WORDS[o] || [o.toLowerCase(), `${o.toLowerCase()}s`])[n === 1 ? 0 : 1]}`);

const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

// ---------- object access ----------

function objectFlags(u, ctx) {
  if (!u.object || !Array.isArray(u.object.sets)) return null;
  const f = { read: [], edit: [], delete: [], viewAll: [], modifyAll: [], viewAllData: [], modifyAllData: [] };
  // Some objects (Task, Event, ...) have no object permissions at all: a missing row there means "unknown", not "none".
  // For those only the system permissions count (View All Data, Modify All Data give access to every record).
  const counted = ctx.permsApply ? Object.keys(f) : ["viewAllData", "modifyAllData"];
  for (const s of u.object.sets) {
    for (const key of counted) if (s[key]) f[key].push(s);
  }
  return f;
}

const setLabel = (s) => `${s.kind === "profile" ? "profile" : s.kind === "group" ? "permission set group" : "permission set"} '${s.name}'`;
const listLabel = (sets) => andList([...new Set(sets.map(setLabel))]);

/** One line for a permission set (or group) the user has but that does not count now, and what it would give on this object. */
function notCountedText(s, ctx) {
  const obj = s.modifyAllData ? [] : s.modifyAll ? ["Modify All"] : [s.viewAll ? "View All" : s.read ? "Read" : null, s.edit ? "Edit" : null, s.delete ? "Delete" : null].filter(Boolean);
  const sys = s.modifyAllData ? "Modify All Data" : s.viewAllData ? "View All Data" : null;
  const what = [sys, obj.length ? `${andList(obj)} on ${ctx.plural}` : null].filter(Boolean).join(", and ");
  const start = `${cap(setLabel(s))} would give ${what}`;
  return `${start}${s.why === "session" ? " " : ", but "}${whyText(s)}, so it was not counted.`;
}

/** Why an assignment does not count now, as words. */
function whyText(s) {
  if (s.why === "session") return "only while it is activated in a session";
  const day = s.why === "expired" ? dayText(s.expired) : "";
  return `its assignment ${s.why === "expired" ? `expired${day ? ` on ${day}` : ""}` : s.why === "revoked" ? "was revoked" : "is not active"}`;
}

/** "`name` has `perm` only through ..." and what would change it, for a permission the user has only through assignments that do not
 *  count now (`sets`, not empty). */
function onlyNotCounted(sets, name, perm) {
  const because = (s) => (s.why === "session" ? `it counts ${whyText(s)}` : whyText(s));
  const labels = sets.map(setLabel);
  const which = sets.length === 1 ? `${labels[0]}, which does not count now (${because(sets[0])})`
    : sets.every((s) => s.why === "session") ? `${andList(labels)}, which do not count now (they count only while activated in a session)`
      : `${andList(sets.map((s, i) => `${labels[i]} (${because(s)})`))}, which do not count now`;
  const session = sets.filter((s) => s.why === "session");
  const other = sets.filter((s) => s.why !== "session");
  const pick = (list, verb) => (sets.length === 1 ? `${verb} that ${list[0].kind === "group" ? "permission set group" : "permission set"}`
    : list.length === sets.length ? `${verb} one of them` : `${verb} ${andList(list.map(setLabel))}`);
  const change = [
    session.length ? `${pick(session, "Activating")} in a session would change it for that session.` : null,
    other.length ? `${pick(other, "Assigning")} again would change it.` : null,
  ].filter(Boolean).join(" ");
  return { missing: `${name} has ${perm} only through ${which}.`, change };
}

/** The most the user's object permissions allow: none (no Read at all), view, edit or full. null when not read.
 *  Like Salesforce, full access to a record needs Edit and Delete on the object (or Modify All). Edit without
 *  Delete is "edit": the user can change the record but not delete it. */
function objectCap(flags) {
  if (!flags) return null;
  if (flags.modifyAll.length || flags.modifyAllData.length) return "full";
  if (flags.edit.length && flags.delete.length) return "full";
  if (flags.edit.length) return "edit";
  if (flags.read.length || flags.viewAll.length || flags.viewAllData.length) return "view";
  return "none";
}

// ---------- routes ----------

function uniqueNames(users) {
  const names = users.map((u) => u.name);
  return names.map((n, i) => (names.indexOf(n) !== i || names.lastIndexOf(n) !== i ? `${n} (${users[i].username || users[i].id})` : n));
}

/** Members of a group (or queue) whose role is below the user's role, from the facts. null when none or not read. */
function membersBelow(u, gid, ctx) {
  const m = ctx.memberRoles.get(k(gid));
  if (!m || !u.roleId) return null;
  const mine = k(u.roleId);
  const hits = [];
  for (const r of m.roles || []) {
    const i = r.roleId ? above(ctx.roles, r.roleId).indexOf(mine) : -1;
    if (i >= 0) hits.push({ ...r, dist: i });
  }
  if (!hits.length) return null;
  hits.sort((a, b) => a.dist - b.dist);
  return { example: hits[0], total: hits.reduce((n, r) => n + (r.count || 1), 0) };
}

const memberStep = (hit, where, ctx) =>
  `Member '${hit.example.example || "a user"}' (role '${ctx.roleName(hit.example.roleId)}') is in ${where}, directly or through other groups` +
  (hit.total > 1 ? `; ${plural(hit.total - 1, "other member has", "other members have")} a role below this user's too` : "");

/** The user's own territory that sits above territory `rel` (the nearest one), or null. */
function territoryAbove(u, rel, ctx) {
  const mine = new Set((u.territoryIds || []).map(k));
  for (const a of above(ctx.terrs, rel)) if (mine.has(a)) return a;
  return null;
}

/** Does the user reach this territory group: assigned to its territory (or one below it, for "and below"), assigned to
 *  a territory above it, or holding a role above a member's role (territory groups also reach the managers of their members)? */
function reachesTerritoryGroup(g, u, ctx) {
  const rel = k(g.relatedId);
  const mine = (u.territoryIds || []).map(k);
  if (mine.includes(rel) || territoryAbove(u, rel, ctx)) return true;
  if (g.type === "TerritoryAndSubordinates" && mine.some((t) => above(ctx.terrs, t).includes(rel))) return true;
  return !!(g.includeBosses && ctx.hierarchy && u.roleId && membersBelow(u, g.id, ctx));
}

/** Routes that share a topic are the same way in (a group's share row reached as a member or as a manager,
 *  the record's territory reached through a share row or through the territory list), so the other user
 *  is only called "missing" it when they have none of them. */
function shareTopic(target, gk, cause) {
  if (/^Territory/.test(target.type)) return `territory:${target.type}:${k(target.relatedId)}`;
  return `shareGroup:${gk}:${cause}`;
}

const ACCT_CHILD = { Case: "cases", Opportunity: "opportunities", Contact: "contacts" };

/** Cases, Opportunities and Contacts with an account: what the account's own sharing gives to them. null otherwise.
 *  A contact whose org-wide default is Controlled by Parent gets no account scope: its access follows the account itself (the parent flow). */
function acctScope(ctx) {
  const a = ctx.facts.account;
  const many = ACCT_CHILD[ctx.api];
  if (!many || !a || !a.id) return null;
  if (ctx.api === "Contact" && ctx.facts.owd?.internal === "ControlledByParent") return null;
  const name = a.name || "the account";
  return { key: "acct:", many, name, rows: a.rows || [], lead: `The ${ctx.label.toLowerCase()} belongs to account '${name}'` };
}

/** Salesforce's own word for a reason, as the "View Sharing Hierarchy" page labels it (opened from the record: Sharing, then
 *  View Sharing Hierarchy). Only labels that were checked there are listed; a route kind that is not in the list shows no tag.
 *  To add one: check it on that page, then add a line (route key without its "acct:" start, or the whole key for an account
 *  route that has its own entry). */
const SF_LABEL_BY_KIND = {
  shareTerrAbove: "Manager of Territory Member", // assigned to a territory above one the record (or its account) is shared with
  shareBossTerr: "Manager of Territory Member", // role above someone who gets that territory's access
  shareBossGroup: "Manager of Group Member", // a share to a public group that also reaches managers; role above a member
  ownerQueueBoss: "Manager of Queue Member", // role above a member of the owner queue
};
const SF_LABEL_BY_KEY = {
  "acct:ownerRole": "Manager of User", // role above the account owner's role (a case or opportunity)
};

/** Salesforce's label for a route, or null when none has been checked. Works from the route key; `detail` (the route's
 *  detail) settles the one kind whose key is shared: "shareBoss" is confirmed only for an account shared with a specific user. */
export function sfLabelFor(key, detail) {
  const k0 = String(key || "");
  if (SF_LABEL_BY_KEY[k0]) return SF_LABEL_BY_KEY[k0];
  const kind = k0.replace(/^acct:/, "").split(":")[0];
  if (kind === "shareBoss") return detail && detail.type === "shareBoss" && detail.whoId && detail.acct ? "Manager of User" : null;
  return SF_LABEL_BY_KIND[kind] || null;
}

function routesFor(u, name, ctx, sf) {
  const routes = [];
  const notes = [];
  const flags = objectFlags(u, ctx);
  let capLevel = flags && ctx.permsApply ? objectCap(flags) : "full"; // nothing is capped where there are no object permissions
  // Safety net: Salesforce says the user can see the record, so "no Read on the object" cannot be the reason.
  if (capLevel === "none" && sf && sf !== "none") {
    notes.push(`We found no Read access to ${ctx.plural} for ${name} in the profile or permission sets, yet Salesforce says ${name} can see this record. Object permissions were not used to limit the routes below.`);
    capLevel = "full";
  }
  const gate = capLevel === "none";
  const rec = ctx.rec;
  const add = (r) => {
    const raw = r.access;
    const known = raw !== null && raw !== undefined;
    const base = known ? raw : "view";
    const effective = lower(base, capLevel);
    const prior = routes.find((x) => x.key === r.key);
    const route = { ...r, access: known ? raw : null, effective, limited: known && rank(effective) < rank(raw), sfLabel: sfLabelFor(r.key, r.detail) };
    if (prior) { if (rank(effective) > rank(prior.effective)) routes[routes.indexOf(prior)] = route; return; }
    routes.push(route);
  };
  if (gate) return { routes, gate, cap: capLevel, notes };

  const via = computeReach(u, ctx);
  const uk = k(u.id);

  // Owner, queue owner, role above the owner. For objects without object permissions (Task, Event) what an owner may do
  // follows the related record, so the level is not known.
  const ownerLevel = ctx.permsApply ? "full" : null;
  if (rec.ownerKind === "user" && k(rec.ownerId) === uk) {
    add({ key: "owner", kind: "owner", access: ownerLevel, summary: "Owner", steps: [`${name} owns this record`], detail: { type: "owner" } });
  } else if (rec.ownerKind === "queue" && rec.ownerId && via.has(k(rec.ownerId))) {
    const g = ctx.groups.get(k(rec.ownerId)) || { type: "Queue", name: rec.ownerName };
    add({
      key: "ownerQueue", topic: "ownerQueue", kind: "owner", access: ownerLevel, summary: `Owner queue '${rec.ownerName}'`,
      steps: [`The record is owned by queue '${rec.ownerName}'`, ...chainSteps(k(rec.ownerId), u, name, via, ctx)],
      detail: { type: "ownerQueue", name: rec.ownerName, group: g },
    });
  } else if (rec.ownerKind === "queue" && rec.ownerId && u.roleId && ctx.hierarchy) {
    // Role hierarchy over a queue owner: someone above a queue member gets what the queue gets.
    const hit = membersBelow(u, rec.ownerId, ctx);
    const r = hit ? ctx.roleName(hit.example.roleId) : "";
    if (hit) {
      add({
        key: "ownerQueueBoss", topic: "ownerQueue", kind: "hierarchy", access: ownerLevel, summary: `Role above a member of the owner queue`,
        steps: [
          `The record is owned by queue '${rec.ownerName}'`,
          memberStep(hit, `queue '${rec.ownerName}'`, ctx),
          `${name}'s role '${u.roleName || ctx.roleName(u.roleId)}' is above '${r}' in the role hierarchy`,
        ],
        detail: { type: "ownerQueueBoss", name: rec.ownerName },
      });
    } else if (ctx.memberRoles.get(k(rec.ownerId))?.capped) {
      notes.push(`Queue '${rec.ownerName}' has many members, so only some were checked for a role-above route for ${name}.`);
    }
  }
  if (rec.ownerKind === "user" && rec.ownerRoleId && u.roleId && k(rec.ownerId) !== uk && ctx.hierarchy && above(ctx.roles, rec.ownerRoleId).includes(k(u.roleId))) {
    const ownerRole = ctx.roleName(rec.ownerRoleId);
    add({
      key: "ownerRole", kind: "hierarchy", access: ownerLevel, summary: `Role above the owner's role`,
      steps: [`The record is owned by ${ctx.ownerName}`, `${ctx.ownerName}'s role is '${ownerRole}'`, `${name}'s role '${u.roleName || ctx.roleName(u.roleId)}' is above '${ownerRole}' in the role hierarchy`],
      detail: { type: "ownerRole", ownerRole },
    });
  }

  // Share rows: the record's own, then (Cases, Opportunities and Contacts) the rows of its account.
  let cappedTerritories = 0;
  const acct = acctScope(ctx);
  const shareRows = (rows, sc) => {
    const teamRole = sc ? u.accountTeamRole || null : u.teamRole || null;
    const P = sc ? sc.key : "";
    const lead = (steps) => (sc ? [sc.lead, ...steps] : steps);
    const extra = sc ? { acct: true } : {};
    const levelNote = (level) => (sc && level ? `, which gives ${GIVES[level] || "access"} to the account's ${sc.many}` : "");
    for (const row of rows) {
      const info = causeInfo(row.cause, sc ? "Account" : ctx.api);
      if (info.kind === "owner") continue; // the owner has their own route
      if (sc && /^none$/i.test(String(row.level || ""))) continue; // the account gives nothing to its cases or opportunities here
      const level = shareLevel(row.level);
      if (sc && info.kind === "implicit" && !level) continue; // implicit rows on the account count only when they give Read or Edit to this kind of record
      const who = k(row.who);
      const phrase = sc ? `The account is ${info.phrase[0].toLowerCase()}${info.phrase.slice(1)}` : info.phrase;
      const why = info.why ? `, ${sc ? info.why.replace("this record", "the account") : info.why}` : "";
      const withWho = (target, after = "") => `${phrase} with ${target}${after}${why}${levelNote(level)}`;
      if (who === uk) {
        let steps = [withWho(name)];
        if (info.kind === "team") steps = [teamRole ? `${name} is on the ${sc ? "account team" : TEAM_WORD[ctx.api] || "record team"} as '${teamRole}'${levelNote(level)}` : withWho(name)];
        if (!sc && row.cause === "ImplicitParent" && u.childCounts) {
          const parts = childParts(u.childCounts);
          if (parts.length) steps = [`${name} owns ${parts.join(", ")} on this ${ctx.label.toLowerCase()}, so Salesforce gives ${name} implicit access to it`];
        }
        add({ key: `${P}share:${who}:${row.cause}`, topic: `${P}shareUser:${row.cause}`, kind: info.kind, access: level, summary: withWho(name), steps: lead(steps), detail: { type: "shareUser", cause: info.kind, ...extra } });
        continue;
      }
      const target = ctx.groups.get(who);
      if (!target) {
        const other = ctx.shareUsers.get(who);
        if (other && ctx.hierarchy && other.roleId && u.roleId && above(ctx.roles, other.roleId).includes(k(u.roleId))) {
          add({
            key: `${P}shareBoss:${who}:${row.cause}`, kind: "hierarchy", access: level, summary: withWho(other.name, `, who is below ${name} in the role hierarchy`),
            steps: lead([withWho(other.name), `${other.name}'s role is '${ctx.roleName(other.roleId)}'`, `${name}'s role '${u.roleName || ctx.roleName(u.roleId)}' is above '${ctx.roleName(other.roleId)}' in the role hierarchy`]),
            detail: { type: "shareBoss", who: other.name, whoId: other.id, whoRole: ctx.roleName(other.roleId), ...extra },
          });
        }
        continue;
      }
      const gk = k(target.id);
      // A "Rule" row: say which sharing rule (or rules) it comes from, when the object's rules were read.
      const rm = info.kind === "rule" ? ruleMatch(row, target, sc, ctx, groupLabel(target, ctx)) : null;
      const wt = rm ? `${rm.lead}${levelNote(level)}` : withWho(groupLabel(target, ctx));
      const ex = rm ? rm.extra : [];
      if (via.has(gk)) {
        add({
          key: `${P}share:${gk}:${row.cause}`, topic: P + shareTopic(target, gk, row.cause), kind: info.kind, access: level, summary: wt,
          steps: lead([wt, ...ex, ...chainSteps(gk, u, name, via, ctx)]),
          detail: { type: "shareGroup", group: target, cause: info.kind, ...extra },
        });
      } else if (/^Territory/.test(target.type) && target.relatedId && territoryAbove(u, target.relatedId, ctx)) {
        // Access follows the territory hierarchy upward: someone assigned above a territory the record is shared with gets it too.
        const mineT = territoryAbove(u, target.relatedId, ctx);
        add({
          key: `${P}shareTerrAbove:${gk}:${row.cause}`, topic: P + shareTopic(target, gk, row.cause), kind: info.kind, access: level,
          summary: `${wt}, and ${name} is assigned to a territory above it`,
          steps: lead([wt, ...ex, `${name} is assigned to territory '${ctx.terrName(mineT)}', which is above '${ctx.terrName(target.relatedId)}'`]),
          detail: { type: "shareGroup", group: target, cause: info.kind, above: true, ...extra },
        });
      } else if (/^Territory/.test(target.type) && target.relatedId && target.includeBosses) {
        // Territory groups also reach the managers (by role) of the people assigned to them: "Manager of Territory Member".
        const hit = ctx.hierarchy ? membersBelow(u, gk, ctx) : null;
        if (hit) {
          const r = ctx.roleName(hit.example.roleId);
          // Where the example member is assigned: in the shared territory, above it, or (for "and below") under it.
          const sharedName = groupName(target, ctx);
          const tid = hit.example.terrId;
          const where = tid && k(tid) !== k(target.relatedId) && ctx.terrs.has(k(tid))
            ? (above(ctx.terrs, target.relatedId).includes(k(tid))
              ? `territory '${ctx.terrName(tid)}', which is above '${sharedName}'`
              : `territory '${ctx.terrName(tid)}', which is below '${sharedName}'`)
            : `territory '${sharedName}'${!tid && target.type === "TerritoryAndSubordinates" ? " or one below it" : ""}`;
          add({
            key: `${P}shareBossTerr:${gk}:${row.cause}`, topic: P + shareTopic(target, gk, row.cause), kind: "hierarchy", access: level,
            summary: `${wt}, and ${name}'s role is above one of its members`,
            steps: lead([
              wt, ...ex,
              `Member '${hit.example.example || "a user"}' (role '${r}') is assigned to ${where}` + (hit.total > 1 ? `; ${plural(hit.total - 1, "other member has", "other members have")} a role below this user's too` : ""),
              `${name}'s role '${u.roleName || ctx.roleName(u.roleId)}' is above '${r}' in the role hierarchy`,
            ]),
            detail: { type: "shareBossTerritory", group: target, ...extra },
          });
        } else if (ctx.memberRoles.get(gk)?.capped && u.roleId) {
          cappedTerritories++;
        }
      } else if (/^Role/.test(target.type) && ctx.hierarchy && u.roleId && above(ctx.roles, target.relatedId).includes(k(u.roleId))) {
        const r = ctx.roleName(target.relatedId);
        add({
          key: `${P}shareBoss:${gk}:${row.cause}`, topic: P + shareTopic(target, gk, row.cause), kind: "hierarchy", access: level, summary: `${wt}, and ${name}'s role is above it`,
          steps: lead([wt, ...ex, `${name}'s role '${u.roleName || ctx.roleName(u.roleId)}' is above '${r}' in the role hierarchy`]),
          detail: { type: "shareBoss", who: groupLabel(target, ctx), whoRole: r, group: target, ...extra },
        });
      } else if (target.type === "Regular" && target.includeBosses) {
        const mr = ctx.memberRoles.get(gk);
        const hit = ctx.hierarchy ? membersBelow(u, gk, ctx) : null;
        const bossWord = sc ? ", and it also gives access to managers" : ", which also gives access to managers";
        if (hit) {
          const r = ctx.roleName(hit.example.roleId);
          add({
            key: `${P}shareBossGroup:${gk}:${row.cause}`, topic: P + shareTopic(target, gk, row.cause), kind: "hierarchy", access: level,
            summary: `${wt}${bossWord}`,
            steps: lead([
              `${wt}${bossWord}`, ...ex,
              memberStep(hit, "that group", ctx),
              `${name}'s role '${u.roleName || ctx.roleName(u.roleId)}' is above '${r}' in the role hierarchy`,
            ]),
            detail: { type: "shareBossGroup", group: target, ...extra },
          });
        } else if (!mr) {
          notes.push(`The ${sc ? "account" : "record"} is shared with public group '${groupName(target, ctx)}', which also reaches the managers of its members. Its members could not be read, so that was not checked for ${name}.`);
        } else if (mr.capped) {
          notes.push(`Public group '${groupName(target, ctx)}' also reaches the managers of its members, but it has many members, so only some were checked for ${name}. A manager route may have been missed.`);
        }
      } else if (/^Manager/.test(target.type)) {
        notes.push(`The ${sc ? "account" : "record"} is shared with a manager group (${target.type}). That kind of group was not checked for ${name}.`);
      }
    }
  };
  shareRows(ctx.facts.shares?.rows || [], null);
  if (acct) {
    shareRows(acct.rows, acct);
    // The account's owner: their role's setting for account owners gives them access to the account's cases or opportunities.
    const ow = ctx.facts.account?.owner;
    const ownerLevel2 = ow && ow.id ? shareLevel(ow.level) : null; // "None" and unknown give no route
    if (ownerLevel2) {
      const ownerRoleName = ow.roleId ? ctx.roleName(ow.roleId) : "";
      const setting = (who, role) => `${who}'s role${role ? ` '${role}'` : ""} gives account owners ${GIVES[ownerLevel2]} to the account's ${acct.many}`;
      if (k(ow.id) === uk) {
        add({
          key: "acct:owner", topic: "acct:owner", kind: "owner", access: ownerLevel2, summary: `Owner of the account '${acct.name}'`,
          steps: [acct.lead, `${name} owns the account`, setting(name, u.roleName || ownerRoleName)],
          detail: { type: "acctOwner", acct: true },
        });
      } else if (ctx.hierarchy && ow.roleId && u.roleId && above(ctx.roles, ow.roleId).includes(k(u.roleId))) {
        add({
          key: "acct:ownerRole", topic: "acct:owner", kind: "hierarchy", access: ownerLevel2, summary: "Role above the account owner's role",
          steps: [acct.lead, `The account is owned by ${ow.name || "someone"}`, setting(ow.name || "The owner", ownerRoleName), `${name}'s role '${u.roleName || ctx.roleName(u.roleId)}' is above '${ownerRoleName}' in the role hierarchy`],
          detail: { type: "acctOwnerRole", ownerRole: ownerRoleName, ownerId: ow.id, ownerName: ow.name || "the account owner", acct: true },
        });
      }
    }
  }

  if (cappedTerritories) {
    notes.push(`${cappedTerritories === 1 ? "A territory" : `${cappedTerritories} territories`} this ${acct ? "record or its account" : "record"} is shared with also reach${cappedTerritories === 1 ? "es" : ""} the managers of their members, but ${cappedTerritories === 1 ? "it has" : "they have"} many members, so only some were checked for ${name}. A manager route may have been missed.`);
  }

  // Territory (Accounts): the record is in a territory the user is assigned to, or one above it. One route per territory;
  // a territory that a share row of the record already reaches is not listed a second time.
  if (ctx.facts.territories?.on) {
    for (const rt of ctx.facts.territories.record || []) {
      const chain = [k(rt.id), ...above(ctx.terrs, rt.id)];
      const covered = routes.some((r) => r.topic === `territory:Territory:${k(rt.id)}` || chain.some((a) => r.topic === `territory:TerritoryAndSubordinates:${a}`));
      if (covered) continue;
      const mine = (u.territoryIds || []).map(k).find((t) => chain.includes(t));
      if (!mine) continue;
      const how = /rule/i.test(rt.cause || "") ? "by an assignment rule" : /manual/i.test(rt.cause || "") ? "added manually" : null;
      // The level comes from the territory share rows on the record (the group of this territory first, then any territory row).
      const terrRows = [];
      for (const row of ctx.facts.shares?.rows || []) {
        if (causeInfo(row.cause, ctx.api).kind !== "territory") continue;
        const g = ctx.groups.get(k(row.who));
        if (g && /^Territory/.test(g.type)) terrRows.push({ level: shareLevel(row.level), own: k(g.relatedId) === k(rt.id) });
      }
      const pickRows = terrRows.some((x) => x.own) ? terrRows.filter((x) => x.own) : terrRows;
      const terrLevel = pickRows.reduce((m, x) => (x.level && (m === null || rank(x.level) > rank(m)) ? x.level : m), null);
      add({
        key: `territory:${k(rt.id)}`, topic: `territory:Territory:${k(rt.id)}`, kind: "territory", access: terrLevel,
        summary: `The record is in territory '${ctx.terrName(rt.id)}'${how ? ` (${how})` : ""}`,
        steps: [
          `The record is in territory '${ctx.terrName(rt.id)}'${how ? ` (${how})` : ""}`,
          mine === k(rt.id) ? `${name} is assigned to territory '${ctx.terrName(mine)}'` : `${name} is assigned to territory '${ctx.terrName(mine)}', which is above '${ctx.terrName(rt.id)}'`,
        ],
        detail: { type: "territory", name: ctx.terrName(rt.id), id: k(rt.id) },
      });
    }
  }

  // Implicit access through child records (Accounts), when no share row names it.
  if (u.childCounts && !routes.some((r) => r.kind === "implicit")) {
    const parts = childParts(u.childCounts);
    if (parts.length) {
      add({ key: "implicitChild", kind: "implicit", access: "view", summary: "Owns child records", steps: [`${name} owns ${parts.join(", ")} on this ${ctx.label.toLowerCase()}, so Salesforce gives ${name} implicit view access to it`], detail: { type: "implicitChild" } });
    }
  }

  // Org-wide default.
  const model = isInternal(u) ? ctx.facts.owd?.internal : ctx.facts.owd?.external;
  if (owdLevel(model)) {
    add({ key: "owd", kind: "owd", access: owdLevel(model), summary: "Org-wide default", steps: [owdText(model, ctx.plural).replace(/\.$/, ""), `That applies to ${name}`], detail: { type: "owd", model } });
  } else if (model === "ControlledByParent" && rec.parentId) {
    const psf = sfLevel(u.parentSf);
    const parentWhat = `${rec.parentObjectLabel || "parent record"} '${rec.parentName || rec.parentId}'`;
    // Salesforce says the user cannot see this record: seeing the parent is then not enough, so it is no route (parentLine says so).
    if (psf && psf !== "none" && sf !== "none") {
      add({
        key: "parent", kind: "parent", access: psf === "full" ? "edit" : psf, summary: `Access depends on the parent ${rec.parentObjectLabel || "record"}`,
        steps: [`${cap(ctx.plural)} depend on the record they belong to: ${parentWhat}`, `Salesforce says ${name} ${LEVEL_SHORT[psf]} (the parent record)`],
        detail: { type: "parent", parentWhat },
      });
    }
  }

  // View All / Modify All, on the object and in the whole org.
  if (flags) {
    if (flags.modifyAll.length || flags.viewAll.length) {
      const all = flags.modifyAll.length > 0;
      add({
        key: "objectAll", kind: "viewall", access: all ? "full" : "view", summary: `'${all ? "Modify All" : "View All"}' on ${ctx.plural}`,
        steps: [`'${all ? "Modify All" : "View All"}' on ${ctx.plural} is turned on in ${listLabel(all ? flags.modifyAll : flags.viewAll)}`, `${name} has ${listLabel(all ? flags.modifyAll : flags.viewAll)}`],
        detail: { type: "objectAll", all },
      });
    }
    if (flags.modifyAllData.length || flags.viewAllData.length) {
      const all = flags.modifyAllData.length > 0;
      add({
        key: "systemAll", kind: "viewall", access: all ? "full" : "view", summary: `'${all ? "Modify All Data" : "View All Data"}'`,
        steps: [`'${all ? "Modify All Data" : "View All Data"}' is turned on in ${listLabel(all ? flags.modifyAllData : flags.viewAllData)}`, `${name} has ${listLabel(all ? flags.modifyAllData : flags.viewAllData)}, which gives access to every record`],
        detail: { type: "systemAll", all },
      });
    }
  }

  // A team route that only restates the owner (the owner is also a team member) is shown once, as the owner route.
  const ownerRoute = routes.find((r) => r.key === "owner");
  if (ownerRoute && ownerRoute.access !== null) {
    for (let i = routes.length - 1; i >= 0; i--) {
      const r = routes[i];
      if (r.kind === "team" && r.access !== null && rank(r.effective) <= rank(ownerRoute.effective)) routes.splice(i, 1);
    }
  }

  routes.sort((a, b) => rank(b.effective) - rank(a.effective));
  return { routes, gate, cap: capLevel, notes };
}

// ---------- one user ----------

/** The restriction and scoping rules for one user: what was read and, for each rule, what it means for this user and record.
 *  state: "none" (read, no active rules), "found", "failed" (could not be read: `error`), "unread" (older facts without a rules read). */
function ruleView(u, name, ctx, noAccess = false) {
  const rules = ctx.facts.rules;
  const plural = ctx.plural;
  if (!rules) return { state: "unread", header: "Restriction and scoping rules were not read.", lines: [] };
  if (!rules.read) return { state: "failed", error: rules.error || "", header: `Restriction and scoping rules on ${plural} could not be read${rules.error ? ` (${rules.error})` : ""}, so they were not checked.`, lines: [] };
  if (!rules.items?.length) return { state: "none", header: `No restriction or scoping rules on ${plural}.`, lines: [] };
  const lines = ruleSentences(rules, name, u.ruleValues ?? null, rules.recordValues ?? null, { noAccess, names: idNames(ctx) });
  const nR = lines.filter((l) => l.type === "restrict").length;
  const nS = lines.length - nR;
  const parts = [nR ? `${nR} restriction rule${nR === 1 ? "" : "s"}` : null, nS ? `${nS} scoping rule${nS === 1 ? "" : "s"}` : null].filter(Boolean).join(" and ");
  const hiding = lines.some((l) => l.type === "restrict" && l.outcome === "hides");
  const closing = !hiding ? null : noAccess
    ? `By its criteria, a restriction rule would also hide this record from ${name}, but ${name} has no access to it anyway.`
    : `By its criteria, a restriction rule should hide this record from ${name}. This was worked out from the rule's text, not checked by logging in as ${name}.`;
  return { state: "found", header: `${parts} on ${plural}:`, lines, noAccess, closing };
}

const hidingLines = (rv) => rv.lines.filter((l) => l.type === "restrict" && l.outcome === "hides");
const maybeLines = (rv) => rv.lines.filter((l) => l.type === "restrict" && l.outcome === "maybe");

/** Cause sentences for a user Salesforce says cannot see the record. Empty when the rules were read and none can hide it. */
function ruleCauses(rv) {
  if (rv.state === "unread") return ["A restriction rule or scoping rule may hide the record from them (restriction and scoping rules were not read)"];
  if (rv.state === "failed") return [`A restriction rule may hide the record from them (restriction and scoping rules could not be read${rv.error ? `: ${rv.error}` : ""})`];
  // When there is no access anyway, a rule that would also hide the record is not the reason; only a rule we could not check may be.
  return [...hidingLines(rv).filter((l) => !l.wouldAlso).map((l) => `${l.text} This is the likely reason.`), ...maybeLines(rv).map((l) => l.text)];
}

const MAIN_CAUSES = {
  routeButNone: (n) => [
    ...n.ruleCauses,
    "Sharing was changed recently and Salesforce has not finished recalculating it",
    n.inactive ? `${n.name} is inactive or frozen` : "The user is frozen or limited in a way this page does not read",
    "Their object access is limited by something we did not read (for example a muting permission set)",
  ],
  noRouteFound: (ctx, unread) => [
    ...(unread ? [unread.replace(/\.$/, "")] : []),
    "Access through a related record (a parent or child record, a lookup field or an Experience Cloud sharing set)",
    "A kind of sharing this page does not read (manager groups, portal groups)",
    ...(ctx?.facts?.object?.custom ? ["People above in the role hierarchy may not get access on this custom object"] : []),
    "Object permissions that we may have read wrongly. Check the profile and permission sets in Setup",
  ],
};

function analyse(u, name, ctx, side) {
  const sf = sfLevel(u.sf);
  const sfShare = sfShareLevel(u.sf);
  const inactive = u.isActive === false && u.sf == null;
  const { routes, gate, cap: capLevel, notes } = routesFor(u, name, ctx, sf);
  const noAccess = sf === "none" || gate || (sf === null && !routes.length);
  const rv = ruleView(u, name, ctx, noAccess);
  const unreadText = gate ? null : unreadLine(u, name, ctx); // no Read on the object: no route would count anyway
  const known = routes.filter((r) => r.access !== null);
  const unknown = routes.some((r) => r.access === null);
  const best = routes.reduce((m, r) => higher(m, r.effective), "none");
  const bestKnown = known.reduce((m, r) => higher(m, r.effective), "none");
  let mismatch = null;
  if (sf !== null) {
    if (sf === "none" && routes.length) {
      mismatch = {
        kind: "routeButNone",
        text: `We found ${routes.length === 1 ? "a route" : `${routes.length} routes`} that should give ${name} access, but Salesforce says ${name} can't see this record. Salesforce's answer is the one that counts.`,
        causes: MAIN_CAUSES.routeButNone({ name, inactive: u.isActive === false, ruleCauses: ruleCauses(rv) }),
      };
    } else if (sf !== "none" && !routes.length) {
      mismatch = {
        kind: "noRouteFound",
        text: gate
          ? `Salesforce says ${name} ${LEVEL_PHRASE[sf]}, but we found no Read access to ${ctx.plural} for ${name}, so we cannot explain it.`
          : `Salesforce says ${name} ${LEVEL_PHRASE[sf]}, but we found no route that explains it.`,
        causes: MAIN_CAUSES.noRouteFound(ctx, unreadText),
      };
    } else if (sf !== "none" && !unknown && tier(sf) > tier(bestKnown)) {
      mismatch = {
        kind: "routesLower",
        text: `The routes we found explain only ${GIVES[bestKnown] || "view access"}, but Salesforce says ${name} ${LEVEL_PHRASE[sf]}.`,
        causes: MAIN_CAUSES.noRouteFound(ctx, unreadText),
      };
    } else if (sf !== "none" && tier(sf) < tier(best) && !routes.every((r) => r.access === null)) {
      mismatch = {
        kind: "routesHigher",
        text: `The routes we found give more than Salesforce says: they point to ${GIVES[best]}, but Salesforce says ${name} ${LEVEL_PHRASE[sf]}.`,
        causes: MAIN_CAUSES.routeButNone({ name, inactive: u.isActive === false, ruleCauses: ruleCauses(rv) }),
      };
    }
  }
  // a set that does not count now may give Read (the card says which), so "at all" would be wrong then
  const readOff = (u.object?.notCounted || []).filter((s) => s.read || s.viewAll || s.modifyAll || s.viewAllData || s.modifyAllData);
  const readWaits = readOff.length > 0;
  const gateText = gate ? `${name} has no Read access to ${ctx.plural} ${readWaits ? "that counts now" : "at all"} (checked the profile, permission sets and permission set groups), so nothing else can give access.` : null;
  let parentLine = ctx.rec.parentId && (ctx.facts.owd?.internal === "ControlledByParent") && u.parentSf
    ? `On the parent ${ctx.rec.parentObjectLabel || "record"} '${ctx.rec.parentName || ""}', Salesforce says ${name} ${sfLevel(u.parentSf) === "none" ? "can't see it" : LEVEL_SHORT[sfLevel(u.parentSf)]}.` : null;
  if (parentLine && sf === "none" && sfLevel(u.parentSf) !== "none") {
    // The condition "can see the parent" is met but is not enough. Say what else we know, as a likely reason.
    const rr = ctx.rec;
    const whoWhat = `${rr.whoObjectLabel || "record"} '${rr.whoName || ""}'`.replace(" ''", "");
    if (rr.whoId && u.whoSf && sfLevel(u.whoSf) === "none") {
      parentLine += ` That is not enough: ${name} also can't see the ${whoWhat} that this ${ctx.label.toLowerCase()} is about. That is the likely reason, because tasks and events can depend on the other records they are linked to as well.`;
    } else if (rr.whoId && !u.whoSf) {
      parentLine += ` That is not enough on its own. This ${ctx.label.toLowerCase()} is also linked to a ${rr.whoObjectLabel || "person"}, and we could not check whether ${name} can see that.`;
    } else {
      parentLine += ` Seeing the parent is not enough here, so something else stops ${name}. We could not tell what (for example a private item, or another record it is linked to).`;
    }
  }
  // Sharing gives more than the user can use (for example all access, but object permissions allow only viewing).
  let limitText = null;
  if (sf !== null && sfShare === "full" && sf !== "full" && sf !== "none") {
    const can = sf === "view" ? "view" : "edit";
    limitText = capLevel && capLevel !== "full" && tier(capLevel) === tier(sf) && ctx.permsApply
      ? `Sharing gives ${name} full access to this record, but ${name}'s object permissions on ${ctx.plural} only allow ${can === "view" ? "viewing" : "editing, not deleting"}, so ${name} can only ${can} it.`
      : `Sharing gives ${name} full access to this record, but ${name} can only ${can} it. Something other than sharing holds ${name} back (we could not tell what).`;
  }
  // In a test, Salesforce's UserRecordAccess still said "can view" for a user a restriction rule should hide.
  const hides = hidingLines(rv).filter((l) => !l.wouldAlso);
  const ruleSfNote = sf !== null && sf !== "none" && hides.length
    ? `Salesforce's answer above may not include restriction rules (in a test it still said 'can view' for a user a rule should hide). By its criteria, restriction rule${hides.length === 1 ? "" : "s"} ${hides.map((l) => `'${l.name}'`).join(", ")} should hide this record from ${name}, so ${name} may not be able to see it in practice.`
    : null;
  const ruleHideNames = hides.map((l) => `'${l.name}'`);
  const inactiveText = inactive
    ? `${name} is inactive. Salesforce gives no answer for an inactive user, and an inactive user can't log in. The routes below only show what would apply if ${name} were active.`
    : null;
  return {
    key: side, id: u.id, name, username: u.username || "", isActive: u.isActive !== false,
    profile: u.profile || "", roleName: u.roleName || "",
    sfLevel: sf, sfShare, inactive, inactiveText, limitText, rules: rv, ruleSfNote, ruleHideNames,
    sfText: inactive ? "Salesforce gives no answer for an inactive user" : sf === null ? "Salesforce's answer could not be read" : LEVEL_PHRASE[sf],
    routes, gate, gateText, cap: capLevel, mismatch, parentLine, notes, raw: u,
    unreadText, notCounted: (u.object?.notCounted || []).map((s) => notCountedText(s, ctx)),
    gateWhy: gate ? [gateText, ...readOff.map((s) => notCountedText(s, ctx))].join(" ") : null, // "Why the difference" has no card beside it
  };
}

// ---------- the difference ----------

/** When "`y` is not in ...", "has no ..." cannot be said because a read it depends on failed: the sentence that says so, else null.
 *  A group can contain a role or a territory, so being in one depends on those reads too. */
function notReadFor(route, y, yName, ctx) {
  const d = route.detail || {};
  const u = y.raw;
  const unread = unreadFor(u, ctx);
  const need = (question, ...reads) => {
    const failed = reads.filter((x) => unread.has(x));
    return failed.length ? `${unreadWords(failed, yName)} could not be read, so the page cannot say whether ${yName} ${question}.` : null;
  };
  const inGroup = (question) => need(question, "groups") || need(`${question} (a group can include a role or a territory)`, "territories", "roles", "territoryList");
  const TERR = ["territories", "territoryList"];
  switch (d.type) {
    case "ownerQueue": return inGroup(`is in queue '${d.name}'`);
    case "ownerQueueBoss": return inGroup(`is in queue '${d.name}' or above one of its members`);
    case "shareBossGroup": return inGroup(`is in ${groupLabel(d.group, ctx)} or above one of its members`);
    case "ownerRole": return need(`has a role above '${d.ownerRole}'`, "roles");
    case "acctOwnerRole": return need(`has a role above the account owner's role '${d.ownerRole}'`, "roles");
    case "shareBoss": return need(`has a role above '${d.whoRole}'`, "roles");
    case "shareGroup": {
      const rel = groupName(d.group, ctx);
      switch (d.group.type) {
        case "Role": case "Organization": case "GuestUserGroup": return null; // the user's own role and kind are known
        case "RoleAndSubordinates": case "RoleAndSubordinatesInternal": return need(`has the role '${rel}' or a role below it`, "roles");
        case "Territory": return need(`is assigned to territory '${rel}' or one above it`, ...TERR);
        case "TerritoryAndSubordinates": return need(`is assigned to territory '${rel}', one below it or one above it`, ...TERR);
        default: return inGroup(`is in ${groupLabel(d.group, ctx)}`);
      }
    }
    case "shareBossTerritory": return need(`is assigned to ${groupLabel(d.group, ctx)} or to a territory above it, or has a role above one of its members`, ...TERR, "roles");
    case "territory": return need(`is assigned to territory '${d.name}' or one above it`, ...TERR);
    case "objectAll": return need(`has '${d.all ? "Modify All" : "View All"}' on ${ctx.plural}`, "object");
    case "systemAll": return need(`has '${d.all ? "Modify All Data" : "View All Data"}'`, "object");
    case "implicitChild": return need("owns an opportunity, case or contact on this record", "childCounts");
    case "parent": return u.parentSf ? null : `We could not read whether ${yName} can see the parent ${ctx.rec.parentObjectLabel || "record"}.`;
    default: return null;
  }
}

/** What `y` is missing on a route that `x` has. {missing, change}, with `unread: true` when that could not be checked. */
function missingFor(route, y, yName, ctx) {
  const notRead = notReadFor(route, y, yName, ctx);
  if (notRead) return { missing: notRead, change: "", unread: true };
  const d = route.detail || {};
  const u = y.raw;
  const yRole = u.roleName || (u.roleId ? ctx.roleName(u.roleId) : "");
  switch (d.type) {
    case "owner":
      return { missing: `${yName} is not the owner (the owner is ${ctx.ownerName}).`, change: `${yName} would have to be the owner.` };
    case "ownerQueue":
      return { missing: `${yName} is not a member of queue '${d.name}', directly or through another group.`, change: `${yName} would have to be added to queue '${d.name}'.` };
    case "ownerRole":
      return u.roleId
        ? { missing: `${yName}'s role '${yRole}' is not above the owner's role '${d.ownerRole}' in the role hierarchy.`, change: `${yName} would need a role above '${d.ownerRole}'.` }
        : { missing: `${yName} has no role, so the role hierarchy cannot give access.`, change: `${yName} would need a role above '${d.ownerRole}'.` };
    case "ownerQueueBoss":
      return { missing: `${yName} is not a member of queue '${d.name}' and has no role above the role of one of its members.`, change: `Adding ${yName} to queue '${d.name}', or giving ${yName} a role above its members, would change it.` };
    case "shareBossGroup":
      return { missing: `${yName} is not in ${groupLabel(d.group, ctx)} and has no role above the role of one of its members.`, change: `Adding ${yName} to ${groupLabel(d.group, ctx)}, or giving ${yName} a role above its members, would change it.` };
    case "acctOwner":
      return { missing: `${yName} does not own the account (it is owned by ${ctx.facts.account?.owner?.name || "someone else"}).`, change: `${yName} would have to own the account.` };
    case "acctOwnerRole":
      return u.roleId
        ? { missing: `${yName}'s role '${yRole}' is not above the account owner's role '${d.ownerRole}' in the role hierarchy.`, change: `${yName} would need a role above '${d.ownerRole}'.` }
        : { missing: `${yName} has no role, so the role hierarchy cannot give access.`, change: `${yName} would need a role above '${d.ownerRole}'.` };
    case "shareUser":
      if (d.acct && d.cause === "team") return { missing: `${yName} is not on the account team with access to its ${ACCT_CHILD[ctx.api] || "records"}.`, change: `Adding ${yName} to the account team with access to its ${ACCT_CHILD[ctx.api] || "records"} would change it.` };
      if (d.acct) return { missing: `The account is not shared with ${yName} in a way that gives access to its ${ACCT_CHILD[ctx.api] || "records"}.`, change: `Sharing the account with ${yName}, with access to its ${ACCT_CHILD[ctx.api] || "records"}, would change it.` };
      return { missing: `The record is not shared directly with ${yName}.`, change: `Sharing the record with ${yName} would change it.` };
    case "shareBoss":
      return u.roleId
        ? { missing: `${yName}'s role '${yRole}' is not above '${d.whoRole}', so ${yName} does not reach the ${d.acct ? "account" : "record"} through ${d.who}.`, change: `${yName} would need a role above '${d.whoRole}'.` }
        : { missing: `${yName} has no role, so the role hierarchy cannot give access.`, change: `${yName} would need a role above '${d.whoRole}'.` };
    case "shareGroup": {
      const g = d.group;
      const label = groupLabel(g, ctx);
      const rel = groupName(g, ctx);
      switch (g.type) {
        case "Regular": case "Queue":
          return { missing: `${yName} is not in ${label}, directly or through another group.`, change: `Adding ${yName} to ${label} would change it.` };
        case "Role":
          return { missing: u.roleId ? `${yName}'s role '${yRole}' is not '${rel}'.` : `${yName} has no role.`, change: `${yName} would need the role '${rel}'.` };
        case "RoleAndSubordinates": case "RoleAndSubordinatesInternal":
          return { missing: u.roleId ? `${yName}'s role '${yRole}' is not '${rel}' or below it.` : `${yName} has no role.`, change: `${yName} would need the role '${rel}' or a role below it.` };
        case "Territory":
          return { missing: `${yName} is not assigned to territory '${rel}' or one above it.`, change: `Assigning ${yName} to territory '${rel}' (or one above it) would change it.` };
        case "TerritoryAndSubordinates":
          return { missing: `${yName} is not assigned to territory '${rel}', one below it or one above it.`, change: `Assigning ${yName} to territory '${rel}', or one below or above it, would change it.` };
        case "Organization":
          return { missing: `${yName} is not an internal user.`, change: "The record would have to be shared with a group that includes them." };
        default:
          return { missing: `${yName} is not in ${label}.`, change: `${yName} would have to be in ${label}.` };
      }
    }
    case "shareBossTerritory":
      return {
        missing: `${yName} is not assigned to ${groupLabel(d.group, ctx)}, or to a territory above it, and has no role above the role of one of its members.`,
        change: `Assigning ${yName} to that territory (or one above it), or giving ${yName} a role above its members, would change it.`,
      };
    case "owd":
      return { missing: `The org-wide default does not give ${yName} this access.`, change: "The org-wide default would have to change." };
    case "parent":
      return { missing: `${yName} cannot see the parent ${ctx.rec.parentObjectLabel || "record"} ${d.parentWhat ? `(${d.parentWhat})` : ""}, and this record follows it.`.replace(/\s+\./, "."), change: `${yName} would need access to the parent record.` };
    case "objectAll": {
      const off = (u.object?.notCounted || []).filter((s) => s.modifyAll || (!d.all && s.viewAll));
      if (off.length) return onlyNotCounted(off, yName, `'${d.all ? "Modify All" : "View All"}' on ${ctx.plural}`);
      return { missing: `${yName} has no '${d.all ? "Modify All" : "View All"}' on ${ctx.plural} in a profile or permission set.`, change: `A permission set with '${d.all ? "Modify All" : "View All"}' on ${ctx.plural} would change it.` };
    }
    case "systemAll": {
      const off = (u.object?.notCounted || []).filter((s) => s.modifyAllData || (!d.all && s.viewAllData));
      if (off.length) return onlyNotCounted(off, yName, `'${d.all ? "Modify All Data" : "View All Data"}'`);
      return { missing: `${yName} does not have '${d.all ? "Modify All Data" : "View All Data"}'.`, change: `A permission set with '${d.all ? "Modify All Data" : "View All Data"}' would change it.` };
    }
    case "territory":
      return { missing: `${yName} is not assigned to territory '${d.name}' or one above it.`, change: `Assigning ${yName} to territory '${d.name}' (or one above it) would change it.` };
    case "implicitChild": {
      // only the kinds that were counted: an object that is off in the org is left out of childCounts
      const counted = Object.keys(CHILD_WORDS).filter((o) => u.childCounts && o in u.childCounts).map((o) => CHILD_WORDS[o][1]);
      const kinds = counted.length ? counted : Object.values(CHILD_WORDS).map((w) => w[1]);
      const last = kinds.at(-1);
      const words = counted.length && kinds.length < 3 ? `no ${kinds.length > 1 ? `${kinds[0]} or ${last}` : last}` : "no child records (opportunities, cases or contacts)";
      return { missing: `${yName} owns ${words} on this record.`, change: "Owning a child record on it would give read access." };
    }
    default:
      return { missing: `${yName} does not have this route.`, change: "" };
  }
}

/** Does `y` have this kind of route in its own facts? Checked before any "y is not ..." line is printed. */
function hasInFacts(route, y, ctx) {
  const d = route.detail || {};
  const u = y.raw;
  if (d.type === "owner") return ctx.rec.ownerKind === "user" && k(ctx.rec.ownerId) === k(u.id);
  const mine = (u.territoryIds || []).map(k);
  if (d.type === "territory") return mine.some((t) => [d.id, ...above(ctx.terrs, d.id)].includes(t));
  if ((d.type === "shareGroup" || d.type === "shareBossTerritory") && d.group && /^Territory/.test(d.group.type)) return reachesTerritoryGroup(d.group, u, ctx);
  if (d.type === "shareGroup" && d.group) return computeReach(u, ctx).has(k(d.group.id));
  if (d.type === "parent") return !!u.parentSf && sfLevel(u.parentSf) !== "none";
  // Routes that go through a person or group y is part of: y already has the direct form of that route.
  if (d.type === "shareBoss" && d.whoId) return k(d.whoId) === k(u.id); // shared with y, and the other user is above y
  if (d.type === "shareBoss" && d.group) return computeReach(u, ctx).has(k(d.group.id));
  if (d.type === "shareBossGroup" && d.group) return computeReach(u, ctx).has(k(d.group.id));
  if (d.type === "ownerRole") return ctx.rec.ownerKind === "user" && k(ctx.rec.ownerId) === k(u.id);
  if (d.type === "acctOwner" || d.type === "acctOwnerRole") return !!ctx.facts.account?.owner?.id && k(ctx.facts.account.owner.id) === k(u.id);
  if (d.type === "ownerQueue" || d.type === "ownerQueueBoss") return ctx.rec.ownerKind === "queue" && !!ctx.rec.ownerId && computeReach(u, ctx).has(k(ctx.rec.ownerId));
  return false;
}

/** When x's route goes through y itself (a share to y, y as the owner), x gets it because x is above y.
 *  Returns that sentence, or null. Only said when the route itself proves it. */
function viaOther(route, x, y, ctx) {
  const d = route.detail || {};
  const u = y.raw;
  if (d.type === "shareBoss" && d.whoId && k(d.whoId) === k(u.id)) return `${x.name} also reaches this record because ${x.name} is above ${y.name} in the role hierarchy, and ${d.acct ? "the account is shared with" : "the record is shared with"} ${y.name}.`;
  if (d.type === "ownerRole" && ctx.rec.ownerKind === "user" && k(ctx.rec.ownerId) === k(u.id)) return `${x.name} also reaches this record because ${x.name} is above ${y.name}, who owns it.`;
  if (d.type === "acctOwnerRole" && ctx.facts.account?.owner?.id && k(ctx.facts.account.owner.id) === k(u.id)) return `${x.name} also reaches this record because ${x.name} is above ${y.name}, who owns its account.`;
  return null;
}

/** What the difference item says about the level, the same way the person's card does: `limited` (object permissions hold
 *  the route back to `effective`), `inactive` (the user has no answer from Salesforce, so the route only "would" give). */
function levelFields(r, x) {
  return { limited: !!r.limited, effective: r.limited ? r.effective : null, inactive: x.inactive === true };
}

/** The start of a difference item: "Gives edit access", "Would give edit access, limited to view access by object
 *  permissions". Nothing when the level is not known. */
export function givesText(it) {
  if (!it.gives) return "";
  if (it.limited) return `Would give ${it.gives}, limited to ${it.effective} by object permissions`;
  return `${it.inactive ? "Would give" : "Gives"} ${it.gives}`;
}

function difference(x, y, ctx, via) {
  const items = [];
  const topicOf = (r) => r.topic || r.key;
  const keys = new Set(y.routes.map(topicOf));
  for (const r of x.routes) {
    if (keys.has(topicOf(r))) {
      const mine = y.routes.filter((q) => topicOf(q) === topicOf(r)).reduce((m, q) => (rank(q.effective) > rank(m.effective) ? q : m));
      if (rank(mine.effective) >= rank(r.effective)) continue;
      items.push({
        route: r.summary, sfLabel: r.sfLabel || null, gives: r.access ? GIVES[r.access] : null, ...levelFields(r, x),
        missing: [mine.limited
          ? `${y.name} has this route too, but ${y.name}'s object permissions limit it to ${GIVES[mine.effective] || "no access"}.`
          : `${y.name} has this route too, but it gives only ${GIVES[mine.effective] || "no access"}.`], change: [],
      });
      continue;
    }
    if (hasInFacts(r, y, ctx)) { const v = viaOther(r, x, y, ctx); if (v && via) via.push(v); continue; } // y has it after all (for example it was left out of y's routes): never say they lack it
    const m = missingFor(r, y, y.name, ctx);
    items.push({ route: r.summary, sfLabel: r.sfLabel || null, gives: r.access ? GIVES[r.access] : null, ...levelFields(r, x), missing: [m.missing], change: m.change ? [m.change] : [], ...(m.unread ? { unread: true } : {}) });
  }
  return [...items.filter((i) => !i.unread), ...items.filter((i) => i.unread)]; // what could not be checked has its own heading, after what is missing
}

// ---------- explain ----------

/** Rules one user is hidden from but the other is not (a restriction rule that hides, or may hide, it for one only). Short form:
 *  the full rule sentence is already on the user's card. */
function ruleDifferences(a, b) {
  const out = [];
  const hidden = (l) => l && l.type === "restrict" && (l.outcome === "hides" || l.outcome === "maybe");
  a.rules.lines.forEach((la, i) => {
    const lb = b.rules.lines[i];
    if (!lb || la.type !== "restrict" || hidden(la) === hidden(lb)) return;
    const [h, hn, o, on] = hidden(la) ? [la, a.name, lb, b.name] : [lb, b.name, la, a.name];
    const verb = h.outcome === "maybe" ? "may hide it from" : h.wouldAlso ? "would also hide it from" : "hides it from";
    const tail = h.outcome === "maybe" ? " (could not be checked)" : " by its criteria";
    const why = o.outcome === "notApplies" ? `does not apply to ${on}` : `does not hide it from ${on} (the record matches its filter)`;
    out.push(`${h.short} ${verb} ${hn}${tail}; ${why}.`);
  });
  return out;
}

/** Notes about the rules read (one line when they were read, one when they were not). */
function ruleNotes(facts, ctx) {
  const r = facts.rules;
  if (!r) return [];
  if (!r.read) return [`Restriction rules and scoping rules on ${ctx.plural.toLowerCase()} could not be read${r.error ? ` (${r.error})` : ""}, so they were not checked. Your user may not have permission to read them.`];
  return ["Restriction rules and scoping rules are read from the org (active ones on this object only). Only simple criteria are checked against the user's and the record's own values (field, comparison, value; joined by AND or by OR); a rule with anything else is shown as 'may hide it'. This comes from the rule's text, not from logging in as the user. Salesforce's own answer at the top may not include restriction rules (in a test it still said 'can view' for a user a rule should hide)."];
}

/** Work out the routes for one or two users and, with two, why they differ.
 *  `userIds` picks (and orders) users from `facts.users`; without it the first two are used. */
export function explain(facts, userIds) {
  const ctx = buildCtx(facts);
  const all = facts.users || [];
  const chosen = (userIds && userIds.length ? userIds.map((id) => all.find((u) => k(u.id) === k(id))).filter(Boolean) : all).slice(0, 2);
  const names = uniqueNames(chosen);
  const users = chosen.map((u, i) => analyse(u, names[i], ctx, i === 0 ? "a" : "b"));
  const rec = facts.record || {};
  const model = facts.owd?.internal;

  let verdict;
  const said = users.map((u) => (u.inactive
    ? `${u.name} is inactive. Salesforce gives no answer for inactive users, and they can't log in.`
    : u.sfLevel === null ? `Salesforce did not say whether ${u.name} can see this record.`
      : u.ruleHideNames.length ? `Salesforce says ${u.name} ${LEVEL_PHRASE[u.sfLevel]}, but restriction rule${u.ruleHideNames.length === 1 ? "" : "s"} ${u.ruleHideNames.join(", ")} should hide it from ${users.length === 1 ? "them" : u.name}.`
        : `${u.name} ${LEVEL_PHRASE[u.sfLevel]}.`));
  verdict = said.join(" ");
  if (users.length === 2 && users.every((u) => u.sfLevel !== null) && users[0].sfLevel === users[1].sfLevel) {
    const [ua, ub] = users;
    const rulesDiffer = ruleDifferences(ua, ub).length > 0 || ua.ruleHideNames.join("|") !== ub.ruleHideNames.join("|");
    if (!rulesDiffer) verdict += " They have the same access.";
    else {
      const only = ua.ruleHideNames.length && !ub.ruleHideNames.length ? ua : ub.ruleHideNames.length && !ua.ruleHideNames.length ? ub : null;
      const same = `Salesforce gives ${ua.name} and ${ub.name} the same access (${LEVEL_SHORT[ua.sfLevel].replace(/ it$/, "")} this record)`;
      verdict = only
        ? `${same}, but restriction rule ${only.ruleHideNames.join(", ")} should hide it from ${only.name} only.`
        : `${same}, but ${ruleDifferences(ua, ub).length ? "a restriction rule may hide it from one of them only" : "restriction rules treat them differently"}.`;
    }
  }
  for (const u of users) if (u.limitText) verdict += ` ${u.limitText}`;

  let diff = null;
  if (users.length === 2) {
    const [a, b] = users;
    const best = (u) => u.routes.reduce((m, r) => higher(m, r.effective), "none");
    const shareRank = (u) => rank(u.sfShare);
    if (a.inactive || b.inactive) {
      const who = [a, b].filter((u) => u.inactive).map((u) => u.name).join(" and ");
      diff = { same: false, text: `${who} ${a.inactive && b.inactive ? "are" : "is"} inactive, and Salesforce gives no answer for inactive users, so there is nothing to compare. The routes in each card still show what would apply.`, more: null, less: null, items: [], gate: null, levelNote: null };
    } else if (a.sfLevel === null || b.sfLevel === null) {
      diff = { same: false, text: "Salesforce's answer could not be read for both users, so the difference cannot be explained.", more: null, less: null, items: [], gate: null, levelNote: null };
    } else if (a.sfLevel === b.sfLevel && a.sfShare === b.sfShare) {
      diff = { same: true, text: SAME_TEXT[a.sfLevel], more: null, less: null, items: [], gate: null, levelNote: null };
    } else {
      // Order by what sharing gives, then by what the user can do.
      const [x, y] = shareRank(a) !== shareRank(b) ? (shareRank(a) > shareRank(b) ? [a, b] : [b, a]) : rank(a.sfLevel) > rank(b.sfLevel) ? [a, b] : [b, a];
      const via = [];
      const items = y.gate ? [] : difference(x, y, ctx, via);
      const sameDo = x.sfLevel === y.sfLevel;
      const limitedY = y.routes.filter((r) => r.limited);
      const unreadNames = andList([x, y].filter((p) => p.unreadText).map((p) => p.name));
      const levelNote = !y.gate && (x.routes.length || y.routes.length)
        ? `${x.name}'s routes give up to ${GIVES[best(x)] || "no access"}; ${y.name}'s give ${y.routes.length ? `only ${GIVES[best(y)] || "no access"}` : "nothing we could find"}.` +
          (limitedY.length ? ` ${y.name} has a route that would give ${GIVES[limitedY.reduce((m, r) => higher(m, r.access), "view")]}, but ${y.name}'s object permissions on ${ctx.plural} hold ${y.name} to ${GIVES[best(y)] || "no access"}.` : "") +
          (unreadNames ? ` Not everything could be read for ${unreadNames}, so routes may be missing.` : "")
        : null;
      diff = {
        same: false, more: x.name, less: y.name, gate: y.gateWhy, levelNote,
        text: sameDo
          ? `${x.name} and ${y.name} can both ${x.sfLevel === "view" ? "view" : x.sfLevel === "none" ? "do nothing with" : "edit"} this record, but sharing gives ${x.name} more (${GIVES[x.sfShare] || "no access"} against ${GIVES[y.sfShare] || "no access"} for ${y.name}).${x.limitText ? ` ${x.limitText}` : ""}`
          : `${x.name} ${LEVEL_SHORT[x.sfLevel]}; ${y.name} ${LEVEL_SHORT[y.sfLevel]}.`,
        items, via,
        unexplained: !y.gate && !items.length
          ? (x.routes.length ? `${x.name}'s routes are all ones ${y.name} has too, so we cannot say from them what ${y.name} is missing.` : `We found no route that gives ${x.name} more access, so we cannot say what ${y.name} is missing.`)
          : null,
      };
    }
  }

  if (diff) {
    diff.rules = ruleDifferences(users[0], users[1]);
    if (diff.rules.length && diff.same) {
      diff.same = false;
      diff.text = `${diff.text} But a restriction rule should treat them differently (see below), so ${users[0].name} and ${users[1].name} may not see this record alike in practice.`;
    }
  }

  const notes = [
    ...(facts.notes || []),
    ...users.flatMap((u) => u.notes),
    ...(ctx.hierarchy && facts.object?.custom ? ["We could not read whether people above in the role hierarchy get access on this custom object (the 'Grant Access Using Hierarchies' setting). We assumed they do."] : []),
    ...(!ctx.permsApply ? [`Salesforce keeps no object permissions for ${ctx.plural.toLowerCase()}, so Read and Edit on the object were not used. Access follows the owner and the related record, or 'View All Data' or 'Modify All Data'.`] : []),
    ...(users.some((u) => u.mismatch) ? ["Salesforce's answer is the one shown at the top. Routes are our explanation, and they did not match it for everyone (see the lists above)."] : []),
    ...ruleNotes(facts, ctx),
    ...sharingNotes(facts, ctx),
    ...(acctScope(ctx) ? [
      `Access through the account is checked for ${ctx.plural.toLowerCase()}: the account's own sharing (sharing rules, manual shares, the account team, territories) and the account owner, including people above them in the role hierarchy. Salesforce's "View Sharing Hierarchy" page is the place to confirm a route we could not explain.`,
      ...(ctx.facts.account?.truncated ? ["The account has a very long list of sharing rows. Only the first part was read, so a route through the account may be missing."] : []),
    ] : []),
    "Not checked: manager groups (groups made of a user's manager). People above a group's members in the role hierarchy are checked for groups that give access to managers, but only up to a limit on members.",
  ];
  const seen = new Set();
  const uniqNotes = notes.filter((n) => (seen.has(n) ? false : seen.add(n)));

  return {
    schema: ACCESS_SCHEMA,
    record: {
      id: rec.id, objectLabel: facts.object?.label || rec.object || "Record", objectPlural: ctx.plural, name: rec.name || rec.id,
      ownerName: rec.ownerName || "", ownerKind: rec.ownerKind || null,
      owdText: owdText(model, ctx.plural), owdModel: model || null,
      parentId: model === "ControlledByParent" ? rec.parentId || null : null,
      parentLabel: rec.parentObjectLabel || "", parentName: rec.parentName || "",
    },
    users, verdict, difference: diff, sharedWith: sharedWith(ctx), notes: uniqNotes, warnings: facts.warnings || [],
  };
}


/** Notes about sharing rules: what was read, and what was not. Without `facts.sharing` (rules not read) the old sentence stays. */
function sharingNotes(facts, ctx) {
  const sh = facts.sharing;
  if (!sh || !sh.rules) return ["Not checked: Experience Cloud sharing sets, field-level access, and which specific sharing rule gave access (Salesforce only says 'a sharing rule')."];
  const out = ["Not checked: Experience Cloud sharing sets and field-level access."];
  const failed = Object.entries(sh.rules).filter(([, v]) => !v.read);
  for (const [obj, v] of failed) out.push(`Sharing rules for ${obj} could not be read (${v.error || "no reason given"}). A route through a sharing rule says only that a rule gave access, not which one.`);
  if (Object.values(sh.rules).some((v) => v.read)) {
    out.push("Which sharing rule gave access is worked out, not read from the share row (Salesforce does not name the rule there): a rule fits when it shares with the same role, group or territory at the same access level, and the record's owner or field values match its 'from' side or criteria. The rules come from Salesforce's read-only Metadata API. A rule changed or deleted after the share was made may not be found.");
  }
  if (ctx?.recalcUnread) out.push("The Setup Audit Trail could not be read, so the page did not check whether a sharing recalculation is still running.");
  return out;
}

// ---------- who the record is shared with ----------

/** Rows of the "Shared with" list shown (and copied) before "Show all". */
export const SHARED_FIRST = 50;
const ACCESS_WORDS = { view: "View", edit: "Edit", full: "Full access" };
const GROUP_TYPES = {
  Regular: "Public group", Queue: "Queue", Role: "Role", RoleAndSubordinates: "Role and the roles below it",
  RoleAndSubordinatesInternal: "Role and the roles below it (internal users)", Territory: "Territory",
  TerritoryAndSubordinates: "Territory and the territories below it", Organization: "All internal users", GuestUserGroup: "Guest user of a site",
};

/** Why a share row is there, in a few words. `sc` = the account scope for a row of the account. Adds nothing to the notes. */
function sharedWhy(row, target, sc, ctx) {
  const info = causeInfo(row.cause, sc ? "Account" : ctx.api);
  if (info.kind === "team") return cap(TEAM_WORD[sc ? "Account" : ctx.api] || "record team");
  if (info.kind !== "rule") return `${info.phrase}${info.why ? `, ${sc ? info.why.replace("this record", "the account") : info.why}` : ""}`;
  const noun = row.cause === "GuestRule" ? "guest user sharing rule" : "sharing rule";
  const fits = (target && rulesOfRow(row, target, sc, ctx)?.res.candidates.filter((c) => c.state !== "no")) || [];
  const labels = fits.map((c) => c.rule.label || c.rule.devName);
  const names = fits.map((c, i) => `'${labels[i]}'${labels.filter((l) => l === labels[i]).length > 1 ? ` (API name ${c.rule.devName})` : ""}`);
  if (!fits.length) return `A ${noun} (which one is not known)`;
  if (fits.length > 1) return `One of ${fits.length} ${noun}s: ${names.join(", ")}`;
  return fits[0].state === "yes" ? `${cap(noun)} ${names[0]}` : `Probably ${noun} ${names[0]}`;
}

/** Who the record is shared with, from the facts alone: {intro, states, groups: [{title, rows}], total}. A row is {who, type, access (view,
 *  edit, full or null), accessText, why, inactive}. The first group is the record itself (owner, org-wide default, share rows), the
 *  second what comes through its account. `states` are plain sentences on what is missing from the list and why. */
function sharedWith(ctx) {
  const { facts, rec } = ctx;
  const names = idNames(ctx);
  let unnamed = false;
  const noName = (what, id) => { unnamed = true; return `${what} whose name could not be read (${id})`; };
  const accOwner = facts.account?.owner;
  const activeOf = (id) => ctx.shareUsers.get(k(id))?.isActive ?? (facts.users || []).find((u) => k(u.id) === k(id))?.isActive
    ?? (accOwner?.id && k(accOwner.id) === k(id) ? accOwner.isActive : undefined);
  /** {who, type, inactive, apart} for a user or group Id; `apart` tells two of the same name from each other. */
  const whoIs = (id) => {
    const s = String(id || "");
    const g = ctx.groups.get(k(s));
    if (g) {
      const type = GROUP_TYPES[g.type] || (/^Manager/.test(g.type) ? "Manager group" : `Group (type ${g.type})`);
      if (g.type === "Organization") return { who: "All internal users", type };
      const known = /^Role/.test(g.type) ? ctx.roles.get(k(g.relatedId))?.name : /^Territory/.test(g.type) && ctx.terrs.has(k(g.relatedId)) ? ctx.terrName(g.relatedId) : null;
      return { who: known || g.name || g.developerName || noName("A group", s), type, apart: g.developerName ? `API name ${g.developerName}` : "" };
    }
    const name = names.get(k(s));
    if (s.startsWith("00G")) return { who: name || noName("A group", s), type: rec.ownerKind === "queue" && k(rec.ownerId) === k(s) ? "Queue" : "Group" };
    if (!s.startsWith("005")) return { who: name || noName("Someone", s), type: "Not known" };
    const roleId = ctx.shareUsers.get(k(s))?.roleId;
    return { who: name || noName("A user", s), type: "User", inactive: activeOf(s) === false, apart: roleId && ctx.roles.has(k(roleId)) ? `role ${ctx.roleName(roleId)}` : "" };
  };
  const make = (id, access, why) => ({ id: k(id), ...whoIs(id), access, accessText: ACCESS_WORDS[access] || "Not known", why });
  const isNone = (level) => /^none$/i.test(String(level || ""));
  /** The share rows, highest access first, then by name; identical ones once; two of the same name told apart. */
  const list = (rows, sc) => {
    const made = rows.filter((r) => r.cause !== "Owner" && !isNone(r.level)).map((r) => make(r.who, shareLevel(r.level), sharedWhy(r, ctx.groups.get(k(r.who)), sc, ctx)));
    const seen = new Set();
    const once = made.filter((r) => { const key = [r.id, r.access, r.why].join("|"); return seen.has(key) ? false : seen.add(key); });
    return once.sort((a, b) => rank(b.access) - rank(a.access) || a.who.localeCompare(b.who) || a.why.localeCompare(b.why));
  };

  const shares = facts.shares || {};
  const shareState = shares.state || (shares.available ? "read" : "unread");
  const rows = shares.rows || [];
  const model = facts.owd?.internal;
  const byParent = model === "ControlledByParent";
  const own = [];
  const ownerRow = rows.find((r) => r.cause === "Owner");
  const ownerId = rec.ownerId || ownerRow?.who;
  // Without an Owner row: an owner has full access, except where the record follows its parent (then the level is not known).
  if (ownerId) own.push(make(ownerId, ownerRow ? shareLevel(ownerRow.level) : ctx.permsApply && !byParent ? "full" : null, "Owner"));
  if (owdLevel(model)) own.push({ id: "owd", who: "Everyone in the org", type: "All internal users", access: owdLevel(model), accessText: ACCESS_WORDS[owdLevel(model)], why: "Org-wide default" });
  own.push(...list(rows, null));
  const groups = [{ title: null, rows: own }];

  const acct = acctScope(ctx);
  const through = [];
  if (acct) {
    const ow = facts.account.owner;
    if (ow?.id && !isNone(ow.level)) through.push(make(ow.id, shareLevel(ow.level), "Owner of the account"));
    through.push(...list(acct.rows, acct));
    if (through.length) groups.push({ title: `Through account '${acct.name}' (access to its ${acct.many})`, rows: through });
  }
  for (const g of groups) {
    for (const r of g.rows) if (r.apart && g.rows.some((o) => o.id !== r.id && o.who === r.who && o.type === r.type)) r.label = `${r.who} (${r.apart})`;
    g.rows = g.rows.map(({ id, apart, label, inactive, ...r }) => ({ ...r, who: label || r.who, inactive: !!inactive }));
  }

  const P = ctx.plural;
  const many = "Only the first 2000 were read, so this list is not complete.";
  const states = [
    byParent ? `${P} are Controlled by Parent: who can see this record follows ${rec.parentId ? `${rec.parentObjectLabel || "its parent record"} '${rec.parentName || rec.parentId}'. Explain the parent record to see who that is shared with` : "its parent record, which is not known here"}.` : null,
    !model ? "The org-wide default could not be read, so everyone in the org may have access too." : null,
    shareState === "unread" ? "The record's sharing rows could not be read, so this list is not complete. It shows only what is known." : null,
    shareState === "noTable" && !byParent ? `Salesforce has no sharing table for ${P}, so there are no sharing rows to list.` : null,
    shares.truncated ? `The record has more than 2000 sharing rows. ${many}` : null,
    acct && facts.account.unread?.includes("rows") ? `The sharing rows of account '${acct.name}' could not be read, so access through the account is not complete here.` : null,
    acct && facts.account.unread?.includes("owner") ? `The owner of account '${acct.name}' could not be read, so they are not listed.` : null,
    acct && facts.account.truncated ? `The account has more than 2000 sharing rows. ${many}` : null,
    unnamed ? "Some names could not be read, so those rows show the Id." : null,
  ].filter(Boolean);
  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  if (!total && !states.length) states.push("The page found nobody this record is shared with.");
  return {
    intro: [
      "This is who the record is shared with, not everyone who can see it: the members of groups, roles and territories are not listed by name.",
      "People above them in the role hierarchy, and people with View All or Modify All, can also get in, and what a person can do also depends on their object permissions.",
      "To see people by name, open the record in Salesforce and use Sharing, then View Sharing Hierarchy.",
    ],
    states, groups, total,
  };
}

// ---------- plain text for a ticket ----------

export function toPlainText(res) {
  const L = [];
  const r = res.record;
  L.push("Why can a user see this record?");
  L.push(`Record: ${r.objectLabel} "${r.name}"${r.ownerName ? `, owner: ${r.ownerName}` : ""}`);
  L.push(`Default access: ${r.owdText}`);
  L.push("");
  L.push(res.verdict);
  for (const u of res.users) {
    L.push("");
    L.push(`${u.name} ${u.inactive ? "(inactive, no answer from Salesforce)" : u.sfLevel === null ? "(Salesforce's answer not read)" : LEVEL_PHRASE[u.sfLevel]}`);
    if (u.inactiveText) L.push(`  ${u.inactiveText}`);
    if (u.limitText) L.push(`  ${u.limitText}`);
    if (u.gateText) L.push(`  ${u.gateText}`);
    else if (!u.routes.length) L.push(`  No route found that gives access${u.unreadText ? " in what could be read" : ""}.`);
    u.routes.forEach((rt, i) => {
      L.push(`  Route ${i + 1} (${rt.access ? `${u.inactive ? "would give" : "gives"} ${GIVES[rt.access]}${rt.limited ? `, limited to ${GIVES[rt.effective] || "no access"} by object permissions` : ""}` : "how much access it gives is not known"}${rt.sfLabel ? `; Salesforce: ${rt.sfLabel}` : ""}):`);
      L.push(`    ${rt.steps.join(" -> ")}`);
    });
    if (u.unreadText) L.push(`  ${u.unreadText}`);
    for (const t of u.notCounted) L.push(`  ${t}`);
    if (u.parentLine) L.push(`  ${u.parentLine}`);
    if (u.rules && u.rules.state !== "unread") {
      L.push(`  ${u.rules.header}`);
      for (const l of u.rules.lines) L.push(`    - ${l.text}`);
    }
    if (u.ruleSfNote) L.push(`  ${u.ruleSfNote}`);
    if (u.mismatch) {
      L.push(`  Does not match Salesforce: ${u.mismatch.text}`);
      L.push("  Possible reasons:");
      for (const c of u.mismatch.causes) L.push(`    - ${c}`);
    }
  }
  const d = res.difference;
  if (d) {
    L.push("");
    L.push("Why the difference");
    L.push(`  ${d.text}`);
    if (d.gate) L.push(`  ${d.gate}`);
    if (d.levelNote) L.push(`  ${d.levelNote}`);
    for (const it of d.items) {
      L.push(`  - ${it.route}${it.gives ? ` (${givesText(it).replace(/^(\w)/, (c) => c.toLowerCase())})` : ""}${it.sfLabel ? ` (Salesforce: ${it.sfLabel})` : ""}`);
      for (const m of it.missing) L.push(`      ${it.unread ? "Could not be checked" : "Missing"}: ${m}`);
      for (const c of it.change) L.push(`      What would change it: ${c}`);
    }
    for (const v of d.via || []) L.push(`  ${v}`);
    for (const t of d.rules || []) L.push(`  ${t}`);
    if (d.unexplained) L.push(`  ${d.unexplained}`);
  }
  const sw = res.sharedWith;
  L.push("");
  L.push("Shared with");
  for (const t of [...sw.intro, ...sw.states]) L.push(`  ${t}`);
  let left = SHARED_FIRST;
  for (const g of sw.groups) {
    if (g.title && left > 0) L.push(`  ${g.title}:`);
    for (const s of g.rows.slice(0, left)) L.push(`  - ${s.who}${s.inactive ? " (inactive)" : ""} (${s.type}): ${s.accessText}. ${s.why}`);
    left -= Math.min(left, g.rows.length);
  }
  if (sw.total > SHARED_FIRST) L.push(`  And ${sw.total - SHARED_FIRST} more, not listed here. The page can show all ${sw.total}.`);
  L.push("");
  L.push("Notes");
  for (const n of res.notes) L.push(`  - ${n}`);
  return L.join("\n");
}

/**
 * Which record the run button must load first. `typedId` is the Id read from the record box (empty when the box is empty or not a record);
 * `currentId` is the record already chosen. Returns the Id to load, or null when nothing needs loading (box empty, or it names the record already shown).
 * Ids are compared by their first 15 characters, so the 15- and 18-character forms of one Id count as the same record.
 */
export function recordToLoad(typedId, currentId) {
  if (!typedId) return null;
  if (currentId && String(typedId).slice(0, 15) === String(currentId).slice(0, 15)) return null;
  return typedId;
}

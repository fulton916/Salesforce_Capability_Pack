// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Pure logic for "Who has this permission?". No browser, no network.
//
// This is the question of "Where does a user get this permission?" the other way round, and it uses the same rules: every
// person's assignments are turned into the same "units" and judged by the same `collect` (shared/permission-logic.js), so the
// two tools agree for every user. `analyzeOrg(facts, spec)` takes what the reader found (who-has-read.js, schema
// "sf-who-has/1") and returns the people who have the permission, the places it comes from, what does not count, and what
// could not be read. Everything after that (counts, filters, CSV, the copied text) is computed from that result.

import {
  collect, andList, permissionWords, systemApiShort, fieldApiShort, levelLabel, expiryWords, whenStamp, bestAssignment,
  ENDED_NOTE, NOT_CHECKED_NOTE, setupUrl,
} from "../../shared/permission-logic.js";
import { searchWords, matchesWords } from "../../shared/pick.js";
import { toCsv } from "../../shared/csv.js";

export { whenStamp, setupUrl, permissionWords };

export const FACTS_SCHEMA = "sf-who-has/1";
/** The permission lists the person asked about most: the buttons under the box (shown only when the org has the permission). */
export const QUICK_PICKS = [
  { api: "PermissionsModifyAllData", label: "Modify All Data" },
  { api: "PermissionsViewAllData", label: "View All Data" },
  { api: "PermissionsManageUsers", label: "Manage Users" },
  { api: "PermissionsCustomizeApplication", label: "Customize Application" },
  { api: "PermissionsAuthorApex", label: "Author Apex" },
];
/** The copied text lists the people only when there are at most this many. */
export const COPY_PEOPLE_LIMIT = 25;

export const FIELD_OBJECT_NOTE = (spec) =>
  `Field access only works when the person also has ${spec.level === "edit" ? "Edit" : "Read"} on ${spec.objectLabel || spec.object}. That was not checked for each person here: use "Where does a user get this permission?" for one person.`;
export const INACTIVE_NOTE = "Inactive users cannot log in, so they are not counted unless you choose to include them.";
export const UNREAD_PEOPLE_NOTE = "A permission set or group you are not allowed to see cannot be found from this side, so the people who only have it that way are not listed.";

const plural = (n, one, many) => (n === 1 ? one : many);
const fmt = (n) => Number(n).toLocaleString("en-US");

// ---------- who is a person ----------

/** Users that are not people are marked, never hidden. Returns {isPerson, label}. */
export function personKind(user) {
  const type = String(user?.userType || "");
  const profile = String(user?.profile || "");
  if (type === "AutomatedProcess") return { isPerson: false, label: "Automated process" };
  if (/Integration/i.test(type) || /integration|api only/i.test(profile)) return { isPerson: false, label: "Integration user" };
  if (type === "Guest") return { isPerson: false, label: "Site guest user" };
  return { isPerson: true, label: "" };
}

// ---------- from the assignments to the units collect() judges ----------

const push = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };

/**
 * One person's assignment rows -> the units "Where does a user get this permission?" builds for the same person (several rows of one
 * set or group: the best one counts). Rows: {set: id15 | null, group: group Id | null, ExpirationDate, IsActive, IsRevoked}.
 */
export function unitsOf(rows, facts, now) {
  const direct = new Map();
  const groups = new Map();
  for (const r of rows) {
    if (r.group) push(groups, r.group, r);
    else if (r.set) push(direct, r.set, r);
  }
  const units = [];
  for (const [key, list] of direct) {
    const s = (facts.sets || {})[key];
    if (!s) continue; // only sets that were read can be judged (all of them are read)
    const { row, status } = bestAssignment(list, s.activation === true, now);
    units.push({
      kind: s.kind === "profile" ? "profile" : "set", label: s.label, apiName: s.kind === "profile" ? "" : s.apiName, setId15: key, status,
      expires: row.ExpirationDate || null, sessionBased: s.activation === true, activationUnknown: s.activationUnknown === true,
    });
  }
  for (const [gid, list] of groups) {
    const g = (facts.groups || {})[gid];
    if (!g) continue;
    const { row, status } = bestAssignment(list, g.activation === true, now);
    units.push({
      kind: "group", label: g.label, apiName: g.apiName, groupId: gid, status,
      expires: row.ExpirationDate || null, sessionBased: g.activation === true, activationUnknown: g.activationUnknown === true,
    });
  }
  const order = { profile: 0, set: 1, group: 2 };
  return units.sort((a, b) => order[a.kind] - order[b.kind] || a.label.localeCompare(b.label));
}

// ---------- the analysis ----------

const sourceKey = (x) => `${x.kind}:${x.id || x.label}`;
const viaOf = (list) => (list || []).map((v) => ({ label: v.label, kind: v.kind, id: v.id || null, groupId: v.groupId || null }));

/** One place that gives (or covers) the permission, as a person has it. */
function sourceOf(x, how, unknownActivation = false) {
  return {
    recalc: x.recalc || null, activationUnknown: unknownActivation,
    key: sourceKey(x), kind: x.kind, kindWord: x.kindWord, label: x.label, apiName: x.apiName || "", id: x.id || null, groupId: x.groupId || null,
    unnamed: x.unnamed === true, how, direct: x.direct === true, via: viaOf(x.via), reasons: how === "covers" ? x.reasons || [] : x.alsoImplied || [], expires: x.expires || null,
  };
}

const APART = [
  { key: "activation", title: "Needs session activation", hint: "Session-based: it only counts after the person activates it in their session. Not counted." },
  { key: "notActive", title: "Not active", hint: "The assignment has ended or is not active. Not counted." },
  { key: "muted", title: "Removed by muting", hint: "The group would give it, but a muting permission set takes it away. Not counted." },
  { key: "notPassed", title: "In a group but not passed on", hint: "A permission set inside the group has it, but the group's combined permissions do not. Not counted." },
  { key: "notSure", title: "Could not be checked", hint: "These people may have it, but something needed could not be read. They are not counted, so the real number can be higher." },
];
const APART_MAY_LEAVE_OUT = ["muted", "notPassed", "notSure"]; // a group being recalculated can wrongly put people here

// ---------- the caveats (what "Where does a user get this permission?" hedges, said for the whole list) ----------

const groupBeingRecalculated = (shared, x) => {
  const g = x.kind === "group" ? shared.groups[x.groupId] : null;
  return g && g.status && g.status !== "Updated" ? g.status : null;
};
const recalcText = (label, status) => `The group "${label}" is being recalculated (status ${status}), so what is counted for it can be out of date.`;
const unknownActivationText = (kindWord, label) => `We could not read whether the ${kindWord.toLowerCase()} "${label}" is session-based. If it is, it only counts after the person activates it.`;
export const RECALC_STATUS_NOTE = 'A permission set group whose status is not "Updated" (Outdated, Updating or Failed) is being recalculated, so what Salesforce says it gives can be out of date.';


function addTo(map, x, person, extra = {}) {
  const key = sourceKey(x);
  if (!map.has(key)) map.set(key, { key, kind: x.kind, kindWord: x.kindWord, label: x.label, apiName: x.apiName || "", id: x.id || null, groupId: x.groupId || null, unnamed: x.unnamed === true, active: 0, inactive: 0, names: [], ...extra });
  const e = map.get(key);
  if (person.isActive) e.active++; else e.inactive++;
  if (e.names.length < 5 && person.isActive) e.names.push(person.name);
  return e;
}

/**
 * The whole answer for one permission. `spec` = {kind, api | object [, field], level, ...labels}. `facts.assignments` rows are
 * {user, set, group, ExpirationDate, IsActive, IsRevoked}; `facts.users` maps a user Id to {name, username, isActive, profile, userType}.
 * Every person is judged by the same `collect` that "Where does a user get this permission?" uses.
 */
export function analyzeOrg(facts, spec, opts = {}) {
  const now = opts.now || new Date(facts.readAt || Date.now());
  const byUser = new Map();
  for (const r of facts.assignments || []) push(byUser, r.user, r);
  const people = [];
  const sources = new Map();
  const apart = Object.fromEntries(APART.map((a) => [a.key, new Map()]));
  const uncertain = { active: 0, inactive: 0, reasons: new Set() };
  const shared = { sets: facts.sets || {}, groups: facts.groups || {} };
  const risk = { shakyActive: 0, shakyInactive: 0, onlyRecalcActive: 0, onlyRecalcInactive: 0, onlyUnknownActive: 0, onlyUnknownInactive: 0, leftOutActive: 0, leftOutInactive: 0 };
  const recalcGroups = new Map(); // groups being recalculated that someone has an active assignment to
  const unknownPlaces = new Map(); // places whose "session-based or not" could not be read and that give it to someone
  const caveatsOf = {}; // user Id -> every caveat that applies to that person (also people who are not listed)

  for (const [uid, rows] of byUser) {
    const u = (facts.users || {})[uid] || { id: uid, name: "A user that could not be read", username: "", isActive: true, profile: "", userType: "" };
    const kind = personKind(u);
    const person = {
      id: uid, name: u.name || "", username: u.username || "", profile: u.profile || "", isActive: u.isActive !== false, userType: u.userType || "",
      isPerson: kind.isPerson, typeLabel: kind.label, state: "none", sources: [],
    };
    const units = unitsOf(rows, facts, now);
    const c = collect({ units, ...shared }, spec);
    const unknownKeys = new Set(c.unknownActivation.map(sourceKey));
    person.sources = [...c.gives.map((x) => sourceOf(x, "lists", unknownKeys.has(sourceKey(x)))), ...c.implied.map((x) => sourceOf(x, "covers", unknownKeys.has(sourceKey(x))))];
    const counted = person.sources.length > 0;
    const caveats = []; // {text, key (the place it is about, when it is about one)}
    const say = (text, key = null) => { if (!caveats.some((k) => k.text === text && k.key === key)) caveats.push({ text, key }); };
    for (const s of person.sources) {
      if (s.recalc) { say(`Counted through the group "${s.label}", which is being recalculated (status ${s.recalc}), so this can be out of date.`, s.key); }
      if (s.activationUnknown) say(`${unknownActivationText(s.kindWord, s.label)}`, s.key);
    }
    for (const u of units) {
      const status = u.status === "active" ? groupBeingRecalculated(shared, { kind: u.kind, groupId: u.groupId }) : null;
      if (!status) continue;
      const k = `group:${u.groupId}`;
      if (!recalcGroups.has(k)) recalcGroups.set(k, { key: k, label: u.label, apiName: u.apiName || "", groupId: u.groupId, status, assignedActive: 0, assignedInactive: 0, id: u.groupId });
      const rg = recalcGroups.get(k);
      if (person.isActive) rg.assignedActive++; else rg.assignedInactive++;
    }
    for (const x of c.unknownActivation) {
      const k = sourceKey(x);
      if (!unknownPlaces.has(k)) unknownPlaces.set(k, { key: k, kind: x.kind, kindWord: x.kindWord, label: x.label, apiName: x.apiName || "" });
    }
    const allRecalc = counted && person.sources.every((s) => s.recalc);
    const allUnknown = counted && person.sources.every((s) => s.activationUnknown);
    if (counted && person.sources.every((s) => s.recalc || s.activationUnknown)) {
      const t = person.isActive ? "Active" : "Inactive";
      risk[`shaky${t}`]++;
      if (allRecalc) risk[`onlyRecalc${t}`]++;
      else if (allUnknown) risk[`onlyUnknown${t}`]++;
      else risk[`onlyRecalc${t}`]++; // a mix of both kinds is told with the recalculated groups
    }
    if (counted) {
      person.state = "counted";
      for (const s of person.sources) {
        const e = addTo(sources, s, person, { how: s.how, via: s.via, reasons: new Set(), nonPeople: 0, implied: s.how === "covers", recalc: s.recalc, activationUnknown: s.activationUnknown });
        for (const r of s.reasons) e.reasons.add(r);
        if (!person.isPerson && person.isActive) e.nonPeople++;
      }
    }
    let leftOutByRecalc = false;
    for (const a of APART) for (const x of c[a.key]) {
      const status = APART_MAY_LEAVE_OUT.includes(a.key) ? groupBeingRecalculated(shared, x) : null;
      const e = addTo(apart[a.key], x, person, { alsoActive: 0, alsoInactive: 0, recalc: status, ...(a.key === "notSure" ? { text: x.text } : a.key === "muted" || a.key === "notPassed" ? { via: viaOf(x.sets), mutingSets: viaOf(x.mutingSets) } : {}) });
      if (counted) { if (person.isActive) e.alsoActive++; else e.alsoInactive++; }
      if (status) {
        say(`The group "${x.label}" is being recalculated (status ${status}), so ${a.key === "muted" ? "muting may be taking it away wrongly" : "it may in fact give it"} for this person.`, sourceKey(x));
        if (!counted) leftOutByRecalc = true;
      } else if (a.key === "notSure" && x.short) say(`Could not be checked: ${x.short}.`);
    }
    if (leftOutByRecalc) risk[person.isActive ? "leftOutActive" : "leftOutInactive"]++;
    for (const n of c.notes) if (/is still being recalculated/.test(n)) { // a group that gives nothing, but whose answer may change
      const m = /^The group "(.*)" is still being recalculated \(status (\w+)\)/.exec(n);
      if (m && !caveats.some((k) => k.text.includes(`"${m[1]}"`))) say(`The group "${m[1]}" is being recalculated (status ${m[2]}), so the answer for this person may change.`);
    }
    caveatsOf[uid] = caveats.map((k) => k.text);
    person.caveats = caveats;
    if (!counted && c.notSure.length) {
      person.state = "uncertain";
      if (person.isActive) uncertain.active++; else uncertain.inactive++;
      for (const x of c.notSure) if (x.short) uncertain.reasons.add(x.short);
    }
    const hasApart = APART.some((a) => c[a.key].length);
    if (counted || hasApart) people.push(person);
  }
  people.sort((a, b) => a.name.localeCompare(b.name) || a.username.localeCompare(b.username));

  const sourceList = [...sources.values()].map((s) => ({ ...s, reasons: [...s.reasons] })).sort((a, b) => b.active + b.inactive - (a.active + a.inactive) || a.label.localeCompare(b.label));
  const apartList = APART.map((a) => ({ ...a, items: [...apart[a.key].values()].sort((x, y) => y.active + y.inactive - (x.active + x.inactive) || x.label.localeCompare(y.label)) })).filter((a) => a.items.length);

  const counted = people.filter((p) => p.state === "counted");
  const count = (list, f) => list.filter(f).length;
  const counts = {
    active: count(counted, (p) => p.isActive), inactive: count(counted, (p) => !p.isActive),
    nonPeopleActive: count(counted, (p) => p.isActive && !p.isPerson), nonPeopleInactive: count(counted, (p) => !p.isActive && !p.isPerson),
    uncertainActive: uncertain.active, uncertainInactive: uncertain.inactive, ...risk,
  };
  const caveats = {
    recalc: [...recalcGroups.values()].sort((a, b) => a.label.localeCompare(b.label)),
    unknownActivation: [...unknownPlaces.values()].sort((a, b) => a.label.localeCompare(b.label)),
  };

  const problems = (facts.problems || []).filter(Boolean);
  const blocking = problems.filter((p) => p.blocks);
  const reasons = [];
  if (facts.stopped) reasons.push("You stopped reading before it finished.");
  for (const p of blocking) reasons.push(p.text);
  const unread = facts.unreadSources || [];
  if (unread.length) {
    const names = unread.slice(0, 3).map((s) => `${s.kind === "group" ? "permission set group" : s.kind === "profile" ? "profile" : "permission set"} "${s.label}"`);
    reasons.push(`The people assigned through ${unread.length > 3 ? `${names.join(", ")} and ${unread.length - 3} more` : andList(names)} could not be read.`);
  }
  const uncertainTotal = uncertain.active + uncertain.inactive;
  if (uncertainTotal) reasons.push(`${fmt(uncertainTotal)} ${plural(uncertainTotal, "user", "users")} could not be checked${uncertain.reasons.size ? ` (${[...uncertain.reasons].slice(0, 3).join("; ")})` : ""}.`);

  const notes = [];
  if (spec.kind === "field") notes.push(FIELD_OBJECT_NOTE(spec));
  if (spec.kind === "object" && facts.objectPermissionsApply === false) notes.push(`${spec.objectLabel || spec.object} is not controlled by object permissions, so no permission set or profile lists it. Its access is set another way (for example by the record it belongs to).`);
  for (const n of facts.notes || []) notes.push(n);
  for (const p of problems) if (!blocking.includes(p) && !p.covered) notes.push(p.text); // a problem the reasons already name is said once
  if (caveats.recalc.length) notes.push(RECALC_STATUS_NOTE);
  notes.push(INACTIVE_NOTE, UNREAD_PEOPLE_NOTE);
  notes.push(ENDED_NOTE);
  notes.push(NOT_CHECKED_NOTE);

  return {
    spec, people, sources: sourceList, apart: apartList, counts, caveats, caveatsOf, incomplete: { is: reasons.length > 0, reasons },
    // The list is not a complete and certain answer: something could not be read, or some counted people depend on a group being recalculated or on activation that is not known.
    uncertain: reasons.length > 0 || caveats.recalc.length > 0 || caveats.unknownActivation.length > 0,
    notes: [...new Set(notes)], problems, readAt: facts.readAt || null, assignmentRows: (facts.assignments || []).length, stopped: facts.stopped === true,
  };
}

// ---------- the answer in words ----------

/**
 * What the page and the copied text say first. `opts.includeInactive` counts inactive users too.
 * The headline's word says which way the number can be wrong:
 *   "At least": people could be missing (something could not be read, or a muted or not-passed-on group is being recalculated and may wrongly leave people out);
 *   "Up to": some counted people may not really have it (counted only through a group being recalculated, or a place whose session activation could not be read);
 *   "About": both can be true. Otherwise the number is plain.
 */
export function summarize(result, opts = {}) {
  const c = result.counts;
  const inc = opts.includeInactive === true;
  const add = (a, i) => c[a] + (inc ? c[i] : 0);
  const n = c.active + (inc ? c.inactive : 0);
  const nonPeople = c.nonPeopleActive + (inc ? c.nonPeopleInactive : 0);
  const perm = permissionWords(result.spec);
  const incomplete = result.incomplete.is;
  const leftOut = add("leftOutActive", "leftOutInactive");
  const shaky = add("shakyActive", "shakyInactive");
  const low = incomplete || leftOut > 0; // there may be more
  const high = shaky > 0; // there may be fewer
  const lowWhy = incomplete ? "some of it could not be read" : "a group is being recalculated";
  const who = inc ? plural(n, "user has", "users have") : plural(n, "active user has", "active users have");
  const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
  let headline;
  let answer;
  if (!low && !high) {
    answer = n ? "yes" : "no";
    headline = n === 0 ? `No ${inc ? "user" : "active user"} has ${perm}.` : `${fmt(n)} ${who} ${perm}.`;
  } else if (n === 0) {
    answer = "unsure";
    headline = `We found no ${inc ? "user" : "active user"} who has ${perm}, but ${lowWhy}, so there may be some.`;
  } else if (low && high) {
    answer = "about";
    headline = `About ${fmt(n)} ${who} ${perm}. ${cap(lowWhy)} and some of it is not certain (see below), so the real number can be higher or lower.`;
  } else if (low) {
    answer = "atLeast";
    headline = `At least ${fmt(n)} ${who} ${perm}. ${cap(lowWhy)}, so there may be more.`;
  } else {
    answer = "upTo";
    headline = `Up to ${fmt(n)} ${who} ${perm}. Some of it is not certain (see below), so there may be fewer.`;
  }
  const parts = [];
  if (inc && c.inactive) parts.push(`${fmt(c.inactive)} of them ${plural(c.inactive, "is", "are")} inactive.`);
  if (nonPeople) parts.push(`${fmt(nonPeople)} ${plural(nonPeople, "is not a person", "are not people")} (automated process, integration or site guest users); they are marked in the list.`);
  if (!inc && c.inactive) parts.push(`${fmt(c.inactive)} inactive ${plural(c.inactive, "user also has", "users also have")} it and ${plural(c.inactive, "is", "are")} not counted.`);

  // The caveat lines, shown near the headline and in the copied text.
  const caveats = [];
  const groups = result.caveats?.recalc || [];
  if (groups.length) {
    const named = andList(groups.slice(0, 3).map((g) => `"${g.label}" (status ${g.status})`)) + (groups.length > 3 ? ` and ${groups.length - 3} more` : "");
    const only = add("onlyRecalcActive", "onlyRecalcInactive");
    let t = `${fmt(groups.length)} permission set ${plural(groups.length, "group is", "groups are")} being recalculated: ${named}.`;
    t += only
      ? ` ${fmt(only)} ${plural(only, "person is", "people are")} counted only through ${plural(groups.length, "it", "them")}, so the list can be out of date.`
      : ` The list can be out of date for people in ${plural(groups.length, "it", "them")}.`;
    if (leftOut) t += ` A group that is being recalculated can also leave people out wrongly: ${fmt(leftOut)} ${plural(leftOut, "user is", "users are")} not counted because muting removes it or the group does not pass it on, but ${plural(leftOut, "that user", "some of them")} may in fact have it.`;
    caveats.push(t);
  }
  const places = result.caveats?.unknownActivation || [];
  if (places.length) {
    const named = andList(places.slice(0, 3).map((p) => `${p.kindWord.toLowerCase()} "${p.label}"`)) + (places.length > 3 ? ` and ${places.length - 3} more` : "");
    const only = add("onlyUnknownActive", "onlyUnknownInactive");
    let t = `We could not read whether ${named} ${plural(places.length, "is", "are")} session-based.`;
    t += only
      ? ` ${fmt(only)} ${plural(only, "person is", "people are")} counted only through ${plural(places.length, "it", "them")}; if ${plural(places.length, "it is", "they are")} session-based, ${plural(only, "that person", "those people")} only ${plural(only, "has", "have")} it after activating it.`
      : ` If ${plural(places.length, "it is", "they are")} session-based, it only counts after the person activates it.`;
    caveats.push(t);
  }
  return {
    n, headline, detail: parts.join(" "), nonPeople, incomplete, reasons: result.incomplete.reasons, caveats, uncertain: result.uncertain === true, answer,
  };
}

// ---------- the people list ----------

/** The distinct profiles of the counted people, with how many each (for the profile filter). */
export function profileChoices(result, opts = {}) {
  const m = new Map();
  for (const p of result.people) if (p.state === "counted" && (opts.includeInactive || p.isActive)) m.set(p.profile, (m.get(p.profile) || 0) + 1);
  return [...m.entries()].map(([name, n]) => ({ name, n })).sort((a, b) => a.name.localeCompare(b.name));
}

/** The counted people that match the filters: {includeInactive, profile, source (a source key), outside (only people who get it outside their profile), text}. */
export function filterPeople(result, f = {}) {
  const words = searchWords(f.text || "");
  return result.people.filter((p) => {
    if (p.state !== "counted") return false;
    if (!p.isActive && !f.includeInactive) return false;
    if (f.profile && p.profile !== f.profile) return false;
    if (f.source && !p.sources.some((s) => s.key === f.source)) return false;
    if (f.outside && !p.sources.some((s) => s.kind !== "profile")) return false;
    if (words.length && !matchesWords(`${p.name} ${p.username} ${p.profile}`, words)) return false;
    return true;
  });
}

/** The places that give it, counted for the current choice of "include inactive users". */
export function sourceRows(result, opts = {}) {
  return result.sources.map((s) => ({ ...s, count: s.active + (opts.includeInactive ? s.inactive : 0) })).filter((s) => s.count > 0);
}

/** "3 users", or, when some of them are counted through another place anyway, says so with exact numbers. `n` = users, `k` = of them counted elsewhere. */
export function apartCountWords(n, k = 0) {
  const base = `${fmt(n)} ${plural(n, "user", "users")}`;
  if (!k) return base;
  if (k >= n) return n === 1 ? `${base} (still counted through another place)` : `${base} (all still counted through another place)`;
  return `${base}: ${fmt(k)} still ${plural(k, "has", "have")} it through another place, ${fmt(n - k)} ${plural(n - k, "does", "do")} not`;
}

/** The count of one "not counted" item for the current choice of "include inactive users". */
export function apartItemWords(item, includeInactive = false) {
  return apartCountWords(item.active + (includeInactive ? item.inactive : 0), (item.alsoActive || 0) + (includeInactive ? item.alsoInactive || 0 : 0));
}

/** A short caveat for one place (a profile, set or group card): the status of a group being recalculated, or session activation not known. */
export function placeCaveat(s) {
  const out = [];
  if (s.recalc) out.push(`group being recalculated, status ${s.recalc}: can be out of date`);
  if (s.activationUnknown) out.push("session activation could not be read");
  return out.join("; ");
}

const quote = (names) => andList(names.map((n) => `"${n}"`));

/** How one person gets it from one place, in a sentence (no quotes around the kind). */
export function howWords(s, opts = {}) {
  let base;
  if (s.kind === "profile") base = `Profile "${s.label}"`;
  else if (s.kind === "set") base = `Permission set "${s.label}"${s.direct ? " (assigned directly)" : ""}`;
  else base = `Permission set group "${s.label}"`;
  if (s.kind === "group" && s.how === "lists") {
    base += s.via.length ? `, through the permission ${plural(s.via.length, "set", "sets")} ${quote(s.via.map((v) => v.label))}` : ", through a permission set inside it that could not be told";
  }
  if (s.how === "covers") base += `, which includes ${andList(s.reasons.map((r) => `"${r}"`))}`;
  else if (s.reasons.length) base += `, also covered by ${andList(s.reasons.map((r) => `"${r}"`))}`;
  if (s.expires) base += `, until ${expiryWords(s.expires, opts.timeZone)}`;
  return base;
}

/** A person's type for the list: "", "Inactive", "Automated process", ... as small tags. */
export function personTags(p) {
  const tags = [];
  if (!p.isActive) tags.push("Inactive");
  if (!p.isPerson) tags.push(`Not a person: ${p.typeLabel.toLowerCase()}`);
  return tags;
}

// ---------- download and copy ----------

export const CSV_NOTE = "One line for each place a person gets it from, so a person can have several lines.";
export const CSV_HEADER = ["Name", "Username", "Profile", "Active", "Type", "Comes from", "Name of that place", "API name", "How", "Through", "Covered by", "Expires", "Caveat"];
/** Said next to the download button when the file is not a complete, certain list: names only the causes that apply to this answer. */
export function csvNotCompleteNote(result) {
  const causes = [];
  if (result.incomplete?.is) causes.push("something could not be read");
  if (result.caveats?.recalc?.length) causes.push("a group is being recalculated");
  if (result.caveats?.unknownActivation?.length) causes.push("session activation could not be read for a place");
  if (!causes.length) causes.push("some people could not be checked");
  return `This file is not complete or not certain: ${andList(causes)}. The Caveat column says which lines.`;
}

/** One row per person and place. `people` is what the page shows (the filters apply); the header row comes first. */
export function csvRows(people, opts = {}) {
  const rows = [CSV_HEADER];
  for (const p of people) {
    for (const s of p.sources) {
      rows.push([
        p.name, p.username, p.profile, p.isActive ? "Yes" : "No", p.isPerson ? "Person" : p.typeLabel,
        s.kindWord, s.label, s.apiName,
        s.kind === "set" ? (s.direct ? "Assigned directly" : "Assigned") : s.kind === "group" ? "Through a group" : "Profile",
        s.via.map((v) => v.label).join("; "), s.reasons.join("; "), s.expires ? expiryWords(s.expires, opts.timeZone) : "",
        (p.caveats || []).filter((k) => !k.key || k.key === s.key).map((k) => k.text).join(" | "),
      ]);
    }
  }
  return rows;
}
export const csvText = (people, opts) => toCsv(csvRows(people, opts));

/** The file name for the download: no org or user names, only the permission. */
export function csvName(spec, opts = {}) {
  const part = (spec.kind === "system" ? systemApiShort(spec.api) : spec.kind === "object" ? `${spec.object}_${spec.level}` : `${fieldApiShort(spec.field, spec.object)}_${spec.level}`).replace(/[^A-Za-z0-9_-]+/g, "_");
  return `who-has_${part}${opts.complete === false ? "-not-complete" : ""}.csv`; // "-not-complete" as tools/query uses "-not-all"
}

const specLine = (s) => {
  if (s.kind === "system") return `Permission: ${s.label || s.api} (system permission, API name ${systemApiShort(s.api)})`;
  if (s.kind === "object") return `Permission: ${levelLabel(s)} on ${s.objectLabel || s.object} (object, API name ${s.object})`;
  return `Permission: ${levelLabel(s)} on the field ${s.fieldLabel || s.field} of ${s.objectLabel || s.object} (API name ${fieldApiShort(s.field, s.object)})`;
};

/** The plain text for a ticket: the answer and the counts by place; the people only when there are few of them. `ctx` = {orgName, when, timeZone, includeInactive}. */
export function copyText(result, ctx = {}) {
  const sum = summarize(result, { includeInactive: ctx.includeInactive });
  const lines = ["Who has this permission?"];
  if (ctx.orgName) lines.push(`Org: ${ctx.orgName}`);
  lines.push(specLine(result.spec));
  if (ctx.when) lines.push(`Checked: ${ctx.when}`);
  lines.push("", sum.headline);
  if (sum.detail) lines.push(sum.detail);
  for (const r of sum.reasons) lines.push(`- ${r}`);
  for (const t of sum.caveats) lines.push(`- ${t}`);
  const rows = sourceRows(result, { includeInactive: ctx.includeInactive });
  if (rows.length) {
    lines.push("", "WHERE IT COMES FROM (a person with several places is counted in each)");
    for (const s of rows) {
      const extra = s.kind === "group" && s.how === "lists" && s.via.length ? ` (through ${quote(s.via.map((v) => v.label))})` : s.how === "covers" ? ` (covers it through ${andList(s.reasons.map((r) => `"${r}"`))})` : "";
      lines.push(`- ${s.kindWord} "${s.label}"${s.apiName ? ` [${s.apiName}]` : ""}${extra}: ${fmt(s.count)} ${plural(s.count, "user", "users")}${placeCaveat(s) ? ` [${placeCaveat(s)}]` : ""}`);
    }
  }
  if (result.apart.length) {
    lines.push("", "NOT COUNTED");
    for (const a of result.apart) {
      lines.push(`${a.title}:`);
      for (const s of a.items) lines.push(`- ${s.kindWord} "${s.label}": ${apartItemWords(s, ctx.includeInactive)}${placeCaveat(s) ? ` [${placeCaveat(s)}]` : ""}`);
    }
  }
  const counted = filterPeople(result, { includeInactive: ctx.includeInactive });
  if (counted.length && counted.length <= COPY_PEOPLE_LIMIT) {
    lines.push("", "PEOPLE");
    for (const p of counted) {
      lines.push(`- ${p.name}${p.username ? ` (${p.username})` : ""}${p.profile ? `, profile ${p.profile}` : ""}${personTags(p).length ? ` [${personTags(p).join(", ")}]` : ""}`);
      for (const s of p.sources) lines.push(`    ${howWords(s, { timeZone: ctx.timeZone })}`);
      for (const k of p.caveats || []) lines.push(`    Caveat: ${k.text}`);
    }
  } else if (counted.length) {
    lines.push("", `The ${fmt(counted.length)} people are not listed here. Use "Download CSV" on the page for the full list.`);
  }
  if (result.notes.length) {
    lines.push("", "NOTES");
    for (const n of result.notes) lines.push(`- ${n}`);
  }
  return lines.join("\n");
}

// ---------- demo: facts from a made-up org ----------

const flagsOf = (o, keys) => Object.fromEntries(keys.map((k) => [k, o?.[k] === true]));

/**
 * Demo mode only: the facts the reader would return for `spec`, from the made-up org in samples/who_has_demo.json
 * (`sets`, `groups`, `users` with `units`, `bulk` for a few thousand more users, `unreadSources`, `unreadAggregates`).
 */
export function factsFromOrgModel(model, spec, now = new Date("2026-11-23T12:00:00Z")) {
  const sets = {};
  for (const [key, s] of Object.entries(model.sets || {})) {
    const sys = s.sys || {};
    sets[key] = {
      id: key, kind: s.kind || "set", label: s.label, apiName: s.apiName || "", activation: s.session === true, activationUnknown: false,
      sys: { target: spec.kind === "system" ? sys[spec.api] === true : undefined, viewAllData: sys.PermissionsViewAllData === true, modifyAllData: sys.PermissionsModifyAllData === true, viewAllFieldsGlobal: sys.PermissionsViewAllFieldsGlobal === true },
      obj: spec.kind === "system" ? null : flagsOf(s.obj?.[spec.object], ["read", "create", "edit", "delete", "viewAll", "modifyAll", "viewAllFields"]),
      fld: spec.kind === "field" ? flagsOf(s.fld?.[spec.field], ["read", "edit"]) : null,
    };
  }
  const groups = {};
  for (const [key, g] of Object.entries(model.groups || {})) {
    const lost = (model.unreadAggregates || []).includes(key);
    groups[key] = {
      id: key, label: g.label, apiName: g.apiName || "", status: g.status || "Updated", aggregateId15: lost ? null : g.aggregate,
      componentsRead: g.componentsRead !== false && !lost, components: g.components || [], muting: g.muting || [], activation: g.session === true, activationUnknown: false,
    };
  }
  const users = {};
  const assignments = [];
  const add = (u) => {
    users[u.id] = { id: u.id, name: u.name, username: u.username, isActive: u.isActive !== false, profile: u.profile || "", userType: u.userType || "Standard" };
    for (const x of u.units || []) {
      const row = { user: u.id, set: x.kind === "group" ? null : x.ref, group: x.kind === "group" ? x.ref : null, ExpirationDate: x.expires || null, IsActive: x.status === "inactive" ? false : true, IsRevoked: x.status === "revoked" };
      assignments.push(row);
    }
  };
  for (const u of model.users || []) add(u);
  const bulk = model.bulk;
  if (bulk) {
    for (let i = 1; i <= bulk.count; i++) {
      const n = String(i).padStart(4, "0");
      const units = [{ kind: "profile", ref: bulk.profile }];
      if (i % bulk.directEvery === 0) units.push({ kind: "set", ref: bulk.direct });
      if (i % bulk.groupEvery === 0) units.push({ kind: "group", ref: bulk.group });
      add({ id: `005B${String(i).padStart(11, "0")}`, name: `Sample Person ${n}`, username: `person${n}@example.com`, isActive: i % bulk.inactiveEvery !== 0, profile: bulk.profileName, units });
    }
  }
  const unreadSources = (model.unreadSources || []).map((k) => ({ kind: (model.sets[k] || {}).kind === "profile" ? "profile" : "set", key: k, label: (model.sets[k] || model.groups?.[k] || {}).label || k }));
  return {
    schema: FACTS_SCHEMA, readAt: now.toISOString(), apiVersion: "demo", spec: { kind: spec.kind, api: spec.api, object: spec.object, field: spec.field },
    sets, groups, users, assignments, problems: [], notes: [], unreadSources, stopped: false,
    objectPermissionsApply: spec.kind === "system" ? undefined : !(model.noObjectPermissions || []).includes(spec.object),
  };
}

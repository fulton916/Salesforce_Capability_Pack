// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Rules and words shared by "Where does a user get this permission?" (who-grants) and "Who has this permission?" (who-has).
// Pure: no browser, no network. The pick lists, the Setup links, which permissions cover which, how muting takes a permission away,
// what one assignment gives (`collect`) and the plain words. Both tools use this one copy, so they agree for every user.

import { searchWords, matchesWords } from "./pick.js";
import { isSalesforceHost } from "./sfconn.js";

export const OBJECT_LEVELS = [
  { key: "read", label: "Read" },
  { key: "create", label: "Create" },
  { key: "edit", label: "Edit" },
  { key: "delete", label: "Delete" },
  { key: "viewAll", label: "View All" },
  { key: "modifyAll", label: "Modify All" },
];
export const FIELD_LEVELS = [
  { key: "read", label: "Read" },
  { key: "edit", label: "Edit" },
];

export const KIND_CHOICES = [
  { key: "system", label: "A system permission", hint: "for example Modify All Data or View Setup" },
  { key: "object", label: "Access to an object", hint: "Read, Create, Edit, Delete, View All or Modify All" },
  { key: "field", label: "Access to a field", hint: "Read or Edit one field" },
];

export const NOT_CHECKED_NOTE =
  "Not checked in this version: permission set licenses, sharing, and access to Apex classes and Visualforce pages. The user's license can also limit what a permission does.";
export const ENDED_NOTE = "If an assignment ended recently, Salesforce no longer shows it, so it cannot be listed here.";
export const UNLISTED_FIELD_HINT =
  "A field that is not in this list (for example a required field, Name or a system field) is not controlled by field permissions: everyone with access to the object sees it.";

const SPEC_LEVELS = { object: OBJECT_LEVELS, field: FIELD_LEVELS };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

// ---------- the pick lists ----------

const byLabel = (a, b) => a.label.localeCompare(b.label) || a.api.localeCompare(b.api);

/** System permissions: every Permissions... checkbox of PermissionSet, with its label. */
export function systemItems(describe) {
  return (describe?.fields || [])
    .filter((f) => f.type === "boolean" && /^Permissions[A-Za-z0-9_]+$/.test(f.name))
    .map((f) => ({ api: f.name, label: f.label || f.name }))
    .sort(byLabel);
}

function picklist(describe, fieldName) {
  const f = (describe?.fields || []).find((x) => x.name === fieldName);
  return (f?.picklistValues || []).filter((v) => v && v.value);
}

/** Objects that can carry object permissions (or, from FieldPermissions, that have controllable fields). */
export function objectItems(describe) {
  return picklist(describe, "SobjectType").map((v) => ({ api: v.value, label: v.label || v.value })).sort(byLabel);
}

/**
 * The objects to offer for "Access to an object": those with object permissions, plus the objects Salesforce leaves out of that list
 * (Event, Task, Opportunity Product ...) that do have fields in the FieldPermissions list; those carry `noObjectPermissions: true`.
 * Event and Task are always added (fallback labels), even when the FieldPermissions list could not be read (`fieldDescribe` null).
 * An empty first list means it could not be read: nothing is added or flagged then. Pure.
 */
export function mergeObjectList(objectList, fieldDescribe) {
  if (!objectList.length) return objectList;
  const have = new Set(objectList.map((o) => o.api));
  const withFields = new Set(picklist(fieldDescribe, "Field").map((v) => v.value.split(".")[0]));
  const extra = objectItems(fieldDescribe).filter((o) => withFields.has(o.api));
  for (const [api, label] of [["Event", "Event"], ["Task", "Task"]]) if (!extra.some((o) => o.api === api)) extra.push({ api, label });
  return [...objectList, ...extra.filter((o) => !have.has(o.api)).map((o) => ({ ...o, noObjectPermissions: true }))].sort(byLabel);
}

// The system permissions that control Event and Task (the ones confirmed in real orgs).
const ACTIVITY_PERMISSIONS = {
  Event: { noun: "event", apis: ["PermissionsActivitiesAccess", "PermissionsEditEvent"], names: ["Access Activities", "Edit Events"] },
  Task: { noun: "task", apis: ["PermissionsActivitiesAccess", "PermissionsEditTask"], names: ["Access Activities", "Edit Tasks"] },
};

/**
 * What to tell the person who picked an object that has no object permissions: {lead, permissions: [{api, label}], after}.
 * `systemList` is the org's system permission list (null when it could not be read); only permissions found in it get a button (the org's own label). Pure.
 */
export function noObjectPermissionsNote(object, systemList) {
  const name = object.label || object.api;
  const act = ACTIVITY_PERMISSIONS[object.api];
  if (!act) {
    return {
      lead: `${name} has no object permissions of its own in Salesforce, so no profile or permission set lists Read, Create, Edit or Delete for it. Its access is set another way, often by the record it belongs to.`,
      permissions: [],
      after: 'Access to its fields can still be checked with "Access to a field".',
    };
  }
  const permissions = act.apis.map((api) => (systemList || []).find((i) => i.api === api)).filter(Boolean);
  const base = `Salesforce has no Read, Create, Edit or Delete object permissions for ${name}. These system permissions control it:`;
  return {
    lead: permissions.length ? base : `${base} ${andList(act.names)}. Look them up under "A system permission".`,
    permissions: permissions.map((i) => ({ api: i.api, label: i.label })),
    after: `Seeing one particular ${act.noun} also depends on who it is assigned to and the record it relates to.`,
  };
}

/** Fields of one object that field permissions control, from the FieldPermissions "Field" picklist ("Account.Industry"). */
export function fieldItems(describe, objectApi) {
  const prefix = `${objectApi}.`;
  return picklist(describe, "Field")
    .filter((v) => v.value.startsWith(prefix))
    .filter((v, _i, all) => {
      // "Account.Parent" and "Account.ParentId" are one field in FieldPermissions: keep the "...Id" entry only.
      const twin = all.find((w) => w.value === `${v.value}Id`);
      return !(twin && (twin.label || "") === (v.label || ""));
    })
    .map((v) => ({ api: v.value, short: v.value.slice(prefix.length), label: v.label || v.value.slice(prefix.length) }))
    .sort(byLabel);
}

/** The API name of a system permission as people know it: "PermissionsExportReport" -> "ExportReport". The full name stays in the data. */
export function systemApiShort(api) {
  const a = String(api || "");
  return /^Permissions.+/.test(a) ? a.slice("Permissions".length) : a;
}

/** The field part of "Account.Rating" ("Rating"), when the object is the one named. Anything else is returned whole. */
export function fieldApiShort(field, object) {
  const f = String(field || "");
  const prefix = `${object}.`;
  return object && f.startsWith(prefix) && f.length > prefix.length ? f.slice(prefix.length) : f;
}

// "OperatingHours" -> "Operating Hours", so the words of an API name can be told apart.
const camelWords = (s) => String(s || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");

/** 0 label starts with the text, 1 a word of the label starts with each typed word, 2 same with the API name's words too, 3 any other match. */
function rankOf(item, words) {
  const labelWords = searchWords(item.label);
  if (labelWords.join(" ").startsWith(words.join(" "))) return 0;
  const starts = (list, w) => list.some((x) => x.startsWith(w));
  if (words.every((w) => starts(labelWords, w))) return 1;
  const apiWords = searchWords(camelWords(systemApiShort(item.api)));
  if (words.every((w) => starts(labelWords, w) || starts(apiWords, w))) return 2;
  return 3;
}

/** Items whose label or API name contains every typed word (any order). Best matches first (see rankOf); other substring matches are listed last. */
export function matchItems(items, text, limit = 100) {
  const words = searchWords(text);
  const hits = words.length ? items.filter((i) => matchesWords(`${i.label} ${i.api}`, words)) : items.slice();
  if (words.length) {
    const rank = new Map(hits.map((i) => [i, rankOf(i, words)]));
    hits.sort((x, y) => rank.get(x) - rank.get(y) || byLabel(x, y));
  }
  return { items: hits.slice(0, limit), total: hits.length };
}

// ---------- links to Setup ----------

const SETUP_PAGES = {
  set: { page: "PermSets", prefix: "0PS" },
  group: { page: "PermSetGroups", prefix: "0PG" },
  profile: { page: "EnhancedProfiles", prefix: "00e" },
  muting: { prefix: "0QM" }, // no page of its own is used: it is opened through its group
};
const SETUP_ID = /^[A-Za-z0-9]{15,18}$/;
const SETUP_HOST = /^[A-Za-z0-9][A-Za-z0-9.-]*$/; // isSalesforceHost only looks at the end of the text, so a path or a user@ part must be refused here

/**
 * The Lightning Setup address of a profile, permission set, permission set group, or (through its group) a muting permission set.
 * `host` is the validated `?host=` of the page. Returns null unless the host and every Id look right (so no link is shown). Pure.
 * `kind`: "profile" | "set" | "group" | "muting"; a muting set needs `opts.groupId`.
 */
export function setupUrl(host, kind, id, opts = {}) {
  if (typeof host !== "string" || !SETUP_HOST.test(host) || host.includes("..") || !isSalesforceHost(host)) return null;
  const def = SETUP_PAGES[kind];
  if (!def) return null;
  const idOk = (v, prefix) => typeof v === "string" && SETUP_ID.test(v) && v.startsWith(prefix);
  if (!idOk(id, def.prefix)) return null;
  let target = def;
  let targetId = id;
  if (kind === "muting") {
    if (!idOk(opts.groupId, SETUP_PAGES.group.prefix)) return null;
    target = SETUP_PAGES.group;
    targetId = opts.groupId;
  }
  return `https://${host}/lightning/setup/${target.page}/page?address=%2F${targetId}`;
}

// ---------- words ----------

export function levelLabel(spec) {
  const list = SPEC_LEVELS[spec?.kind] || [];
  return (list.find((l) => l.key === spec.level) || {}).label || "";
}

/** The permission as one phrase, for the headline: "Delete on Account", "Modify All Data". */
export function permissionWords(spec) {
  if (spec.kind === "system") return spec.label || spec.api;
  const obj = spec.objectLabel || spec.object;
  if (spec.kind === "object") return `${levelLabel(spec)} on ${obj}`;
  return `${levelLabel(spec)} on the field ${spec.fieldLabel || spec.field} (${obj})`;
}

/** "Oct 1, 2026" from an ISO date or date-time (UTC date). */
export function dateWords(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ""));
  if (!m) return String(iso || "");
  return `${MONTHS[Number(m[2]) - 1]} ${Number(m[3])}, ${m[1]}`;
}

/** An expiry as the person's own date and time with the time zone ("Nov 23, 2026, 8:00 PM EST"). `timeZone` is an IANA name (browser's when omitted). */
export function expiryWords(iso, timeZone) {
  const d = new Date(String(iso || ""));
  if (!iso || Number.isNaN(d.getTime())) return dateWords(iso);
  try {
    const opts = { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" };
    if (timeZone) opts.timeZone = timeZone;
    return d.toLocaleString("en-US", opts);
  } catch {
    return dateWords(iso);
  }
}

export const kindWord = (k) => (k === "profile" ? "Profile" : k === "group" ? "Permission set group" : "Permission set");
/** "A", "A and B", "A, B and C" (the items are already worded, quotes included). Pure. */
export const andList = (items) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
const namesList = (names) => andList(names.map((n) => `"${n}"`));

/** The date and time with its time zone, for the copied text. `timeZone` is an IANA name (or undefined for the browser's). */
export function whenStamp(date, timeZone) {
  try {
    const opts = { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" };
    if (timeZone) opts.timeZone = timeZone;
    return date.toLocaleString("en-US", opts);
  } catch {
    return date.toISOString();
  }
}
// ---------- what a source holds ----------

// A level needs these flags to stay on: if muting takes any of them away, the level goes too.
const DEPENDS = {
  read: ["read"],
  create: ["create", "read"],
  edit: ["edit", "read"],
  delete: ["delete", "read", "edit"],
  viewAll: ["viewAll", "read"],
  modifyAll: ["modifyAll", "read", "edit", "delete", "viewAll"],
};

/** true / false, or null when the set is unknown or its flags could not be read. */
function flagOf(set, spec) {
  if (!set) return null;
  let v;
  if (spec.kind === "system") v = set.sys?.target;
  else if (spec.kind === "object") v = set.obj?.[spec.level];
  else v = set.fld?.[spec.level];
  return typeof v === "boolean" ? v : null;
}

/** True when this muting permission set takes the permission (or one it depends on) away. */
function mutes(muting, spec) {
  if (!muting) return false;
  if (spec.kind === "system") return muting.sys?.target === true;
  if (spec.kind === "object") return (DEPENDS[spec.level] || [spec.level]).some((k) => muting.obj?.[k] === true);
  return muting.fld?.read === true || (spec.level === "edit" && muting.fld?.edit === true);
}

/** Other permissions that cover the one asked about. Each has a `get(set)`: true, false or null. */
function impliers(spec) {
  const vad = { text: "View All Data", get: (s) => s.sys?.viewAllData };
  const mad = { text: "Modify All Data", get: (s) => s.sys?.modifyAllData };
  if (spec.kind === "object") return spec.level === "read" || spec.level === "viewAll" ? [vad, mad] : [mad];
  if (spec.kind === "field" && spec.level === "read") {
    return [
      { text: `View All Fields on ${spec.objectLabel || spec.object}`, get: (s) => s.obj?.viewAllFields },
      { text: "View All Fields (all objects)", get: (s) => s.sys?.viewAllFieldsGlobal },
    ];
  }
  return [];
}
/** The covering permissions that could not be read for this set (null flags), so "no" cannot be said for sure. Only a field's Read has any. */
const impliedUnknown = (set, spec) => (set && set.kind !== "muting" ? impliers(spec).filter((i) => i.get(set) === null).map((i) => i.text) : []);
const impliedReasons = (set, spec) => (set ? impliers(spec).filter((i) => i.get(set) === true).map((i) => i.text) : []);

// ---------- one source ----------

/** The Id a Setup link for this assignment needs: the profile's Id (from its permission set), the set's Id or the group's Id. */
function unitId(u, facts) {
  if (u.kind === "group") return u.groupId || null;
  const set = (facts.sets || {})[u.setId15];
  if (!set) return null;
  return u.kind === "profile" ? set.profileId || null : set.id || null;
}
const ref = (u, facts) => ({ kind: u.kind, kindWord: kindWord(u.kind), label: u.label, apiName: u.apiName || "", unnamed: u.unnamed === true, id: unitId(u, facts), groupId: u.kind === "group" ? u.groupId || null : null });
const setRef = (s, groupId) => ({ label: s.label, apiName: s.apiName || "", kind: s.kind === "muting" ? "muting" : "set", id: s.id || null, groupId: groupId || null });

/** What one assignment holds for the permission, plus which covering permissions could not be read (`unknownImplied`). */
function evalUnit(u, facts, spec) {
  const e = evalUnitCore(u, facts, spec);
  if (e.unreadable) return e;
  const sets = facts.sets || {};
  const holder = u.kind === "group" ? sets[(facts.groups?.[u.groupId] || {}).aggregateId15] : sets[u.setId15];
  return { ...e, unknownImplied: impliedUnknown(holder, spec) };
}

function evalUnitCore(u, facts, spec) {
  const sets = facts.sets || {};
  if (u.kind !== "group") {
    const set = sets[u.setId15];
    const explicit = flagOf(set, spec);
    if (explicit === null && u.unnamed) return { unreadable: `${u.label} could not be checked.`, short: `${u.label.charAt(0).toLowerCase() + u.label.slice(1)} could not be checked`, own: true };
    if (explicit === null) return { unreadable: `${kindWord(u.kind)} "${u.label}" could not be checked.`, short: `${kindWord(u.kind).toLowerCase()} "${u.label}" could not be checked` };
    return { explicit, implied: impliedReasons(set, spec), via: [], viaUnknown: false, notes: [] };
  }

  const g = (facts.groups || {})[u.groupId] || {};
  const agg = sets[g.aggregateId15];
  const aggExplicit = flagOf(agg, spec);
  if (aggExplicit === null) {
    return { unreadable: `The group "${u.label}" could not be checked: its combined permissions could not be read.`, short: `group "${u.label}" could not be checked` };
  }
  const comps = g.componentsRead && Array.isArray(g.components) ? g.components.map((id) => sets[id]).filter(Boolean) : null;
  const mutings = (g.muting || []).map((id) => sets[id]).filter(Boolean);
  const notes = [];
  const compHas = comps ? comps.filter((c) => flagOf(c, spec) === true) : [];

  // Implied access comes from the group's combined permissions; the permission sets inside are named when they can be read.
  const implied = impliedReasons(agg, spec);
  const impliedVia = comps ? comps.filter((c) => impliedReasons(c, spec).length).map((s) => setRef(s)) : [];

  if (aggExplicit) {
    const mutingListsIt = mutings.filter((m) => mutes(m, spec));
    if (mutingListsIt.length) notes.push(`${pick(mutingListsIt.length, "A muting permission set", "Muting permission sets")} in this group (${andList(mutingListsIt.map((m) => `"${m.label}"`))}) ${pick(mutingListsIt.length, "lists", "list")} it, but the group still has it, so muting does not remove it here.`);
    return { explicit: true, implied, impliedVia, via: compHas.map((s) => setRef(s)), viaUnknown: !comps || !compHas.length, viaUnreadable: !comps, notes };
  }

  // The combined permissions do not have it.
  if (!comps) {
    return {
      explicit: false, implied, impliedVia, via: [], viaUnknown: false, notes,
      notSure: { text: `The permission sets inside the group "${u.label}" could not be read, so we cannot say why the group does not give it.`, short: `we could not see inside the group "${u.label}"` },
    };
  }
  if (compHas.length) {
    const mutedBy = mutings.filter((m) => mutes(m, spec));
    if (mutedBy.length) {
      return { explicit: false, implied, impliedVia, via: [], viaUnknown: false, notes, muted: { sets: compHas.map((s) => setRef(s)), mutingSets: mutedBy.map((m) => setRef(m, u.groupId)) } };
    }
    if (g.status && g.status !== "Updated") {
      return {
        explicit: false, implied, impliedVia, via: [], viaUnknown: false, notes,
        notSure: { text: `The group "${u.label}" is still being recalculated (status ${g.status}), so we cannot say yet whether it gives this.`, short: `the group "${u.label}" is still being recalculated`, own: true },
      };
    }
    return {
      explicit: false, implied, impliedVia, via: [], viaUnknown: false, notes,
      notPassed: {
        sets: compHas.map((s) => setRef(s)),
        text: notPassedText(compHas.map((s) => s.label)),
        // On the page the sets are named once, in a list with their links, so this sentence does not repeat them.
        pageText: `The group's combined permissions do not have it, although ${compHas.length === 1 ? "a permission set inside the group has" : "permission sets inside the group have"} it. A likely reason is that muting removes something it depends on.`,
      },
    };
  }
  return { explicit: false, implied, impliedVia, via: [], viaUnknown: false, notes };
}

export function expiryLine(u, tz) {
  return u.expires ? `Expires ${expiryWords(u.expires, tz)}.` : null;
}

// The reason is kept as data (not text) so the time zone is applied when it is shown.
function whyNotActive(u) {
  if (u.status === "expired") return { code: "expired", expires: u.expires || null };
  if (u.status === "revoked") return { code: "revoked" };
  return { code: "inactive" };
}
export function whyText(why, tz) {
  if (why.code === "expired") return `The assignment expired on ${expiryWords(why.expires, tz)}.`;
  if (why.code === "revoked") return "The assignment was removed (revoked).";
  return "The assignment is not active.";
}

/** Everything one run finds for one permission, as lists of sources. Used for the answer and for the object-access check. */
export function collect(facts, spec) {
  const c = { gives: [], implied: [], muted: [], activation: [], notActive: [], notPassed: [], notSure: [], notes: [], unknownActivation: [] };
  for (const u of facts.units || []) {
    const e = evalUnit(u, facts, spec);
    const base = ref(u, facts);
    const g = (facts.groups || {})[u.groupId];
    if (u.kind === "group" && g && g.status && g.status !== "Updated" && !e.notSure) {
      c.notes.push(`The group "${u.label}" is still being recalculated (status ${g.status}). The answer may change when it finishes.`);
    }
    if (e.unreadable) {
      if (u.status === "active") c.notSure.push({ ...base, text: e.unreadable, short: e.short, own: !!e.own }); // an assignment that is not active does not matter
      continue;
    }
    const covers = e.explicit === true || e.implied.length > 0;
    const recalc = u.kind === "group" && g && g.status && g.status !== "Updated" ? g.status : null;
    if (u.status === "active" && !covers && e.unknownImplied?.length) {
      // A covering permission was not read: it could give this, so "not given anywhere" cannot be said.
      const what = andList(e.unknownImplied.map((t) => `"${t}"`));
      c.notSure.push({ ...base, text: `We could not check whether ${what} gives it for ${u.unnamed ? u.label.charAt(0).toLowerCase() + u.label.slice(1) : `${kindWord(u.kind).toLowerCase()} "${u.label}"`}.`, short: `${what} could not be checked` });
    }
    if (u.status === "active" && covers && u.activationUnknown && !u.sessionBased) c.unknownActivation.push(base);
    const viaLabels = e.explicit ? e.via : e.impliedVia || [];

    if (u.status === "active") {
      if (e.explicit) {
        c.gives.push({
          ...base, direct: u.kind === "set", via: e.via, viaUnknown: !!e.viaUnknown, viaUnreadable: !!e.viaUnreadable,
          expires: u.expires || null, alsoImplied: e.implied, recalc,
        });
        c.notes.push(...e.notes);
      } else if (e.implied.length) {
        c.implied.push({ ...base, direct: u.kind === "set", via: e.impliedVia || [], reasons: e.implied, expires: u.expires || null, recalc });
      }
      if (e.muted) c.muted.push({ ...base, sets: e.muted.sets, mutingSets: e.muted.mutingSets });
      if (e.notPassed) c.notPassed.push({ ...base, sets: e.notPassed.sets, text: e.notPassed.text, pageText: e.notPassed.pageText });
      if (e.notSure) c.notSure.push({ ...base, text: e.notSure.text, short: e.notSure.short, own: !!e.notSure.own });
    } else if (covers) {
      if (u.status === "needsActivation") c.activation.push({ ...base, direct: u.kind === "set", via: viaLabels });
      else c.notActive.push({ ...base, direct: u.kind === "set", via: viaLabels, why: whyNotActive(u) });
    }
  }
  return c;
}

/** An error whose message is already plain words for the person (thrown on purpose by the reader). Anything else is shown as the fallback sentence, with its text folded under Technical details. */
export class PlainError extends Error {
  constructor(message) { super(message); this.name = "PlainError"; }
}

/** What to show for a failure: `message` (plain) and `raw` (for the folded Technical details; "" when none). A 401 and a PlainError keep their own wording; a TypeError and the like never reach the main view. Pure. */
export function errorWords(e, fallback) {
  if (e?.status === 401) return { message: e.message, raw: "" };
  if (e instanceof PlainError) return { message: e.message, raw: "" };
  return { message: fallback, raw: e?.message || String(e || "") };
}

/** Raised by the page when finding the session fails, so the connect message can tell it from other failures. */
export class SessionLookupError extends Error {
  constructor(message) { super(message); this.name = "SessionLookupError"; }
}

const LOG_IN_RELOAD = "Log in to the org in this browser, then reload this page.";

/** What to show when the connection fails: `message` (one sentence of what happened, then what to do once) and `raw` (for Technical details). `host` is the host this page was opened for. Pure. */
export function connectErrorWords(e, host) {
  if (e?.status === 401) return { message: "Your Salesforce session has expired. Reload the Salesforce tab (log in if it asks), then reload this page.", raw: "" };
  if (e instanceof SessionLookupError) {
    const m = String(e.message || "").trim();
    if (!m || /^No Salesforce session found/.test(m)) return { message: `No Salesforce session found for ${host || "this org"}. ${LOG_IN_RELOAD}`, raw: "" };
    return { message: `${m} ${LOG_IN_RELOAD}`, raw: "" };
  }
  return { message: `Could not connect to the org. Check your connection, log in to the org in this browser, then reload this page.`, raw: e?.message || String(e || "") };
}

/** `one` for a single thing, `many` for several: "gives" / "give", so a sentence is right whatever the count. */
export const pick = (n, one, many) => (n === 1 ? one : many);

/** The "inside the group" sentence for a group whose parts have it but which does not pass it on. `names` are the labels. Pure. */
export function notPassedText(names) {
  const one = names.length === 1;
  return `${one ? "The permission set" : "The permission sets"} ${namesList(names)} inside the group ${one ? "has" : "have"} it, but the group does not pass it on. A likely reason is that muting removes something it depends on.`;
}

/** Clipboard write with a plain "not copied" answer instead of an error (`clipboard` is navigator.clipboard). */
export async function copyWithFallback(text, clipboard) {
  try {
    if (!clipboard || typeof clipboard.writeText !== "function") return { copied: false };
    await clipboard.writeText(text);
    return { copied: true };
  } catch {
    return { copied: false };
  }
}

// ---------- assignments ----------

// IsActive on an assignment does not say whether a session-based set was activated (seen live: true for a session set
// nobody activated), so a session-based set or group always "needs activation" and is never counted as giving it.
export function assignmentStatus(row, activation, now) {
  if (row.IsRevoked === true) return "revoked";
  if (row.ExpirationDate && new Date(row.ExpirationDate).getTime() <= now.getTime()) return "expired";
  if (activation) return "needsActivation";
  return row.IsActive === false ? "inactive" : "active";
}

const STATUS_RANK = { active: 0, needsActivation: 1, inactive: 2, expired: 3, revoked: 4 };
const laterExpiry = (a, b) => (new Date(b.ExpirationDate || "9999-12-31").getTime() || 0) - (new Date(a.ExpirationDate || "9999-12-31").getTime() || 0);

/** The best of several assignment rows of one set or group: active beats session-based beats the rest; then the later (or no) expiry. */
export function bestAssignment(list, activation, now) {
  return list
    .map((row) => ({ row, status: assignmentStatus(row, activation, now) }))
    .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || laterExpiry(a.row, b.row))[0];
}

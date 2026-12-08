// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Turn one user's access into rows, and compare two users. Pure: no browser or network APIs.
//
// A user's access is the plain JSON object user-access-read.js reads from an org
// (schema "sf-user-access/1"). Items are matched across users by API name (key), never by Id.

import { toCsv } from "../../shared/csv.js";
import { sfId18 } from "../../shared/users-logic.js";
import { EAC_KEY, EAC_TITLE, EAC_ONE, EAC_NOUN, EAC_HELP, eacDetailText } from "../../shared/eac-logic.js";
import { sameOrg, orgSideNames, SAME_ORG_TEXT, CROSS_ORG_NOTE } from "./user-access-orgs.js";

export { toCsv };
export const ACCESS_SCHEMA = "sf-user-access/1";

/** The areas, in display order. `noun` is for "3 permission sets", `one` for "1 permission set". */
export const SECTIONS = [
  { key: "profile", title: "Profile", one: "profile", noun: "profiles", help: "The profile gives the user their base access and decides which user license they have." },
  { key: "role", title: "Role", one: "role", noun: "roles", help: "The role decides which records the user can see through the role hierarchy (for example, records owned by people below them)." },
  { key: "callCenter", title: "Call center", one: "call center", noun: "call centers", help: "The call center the user is assigned to (for example for a phone system built into Salesforce). Most orgs do not use call centers." },
  { key: "permissionSetGroups", title: "Permission set groups", one: "permission set group", noun: "permission set groups", help: "Groups of permission sets assigned to the user. If a group has a muting permission set, that set removes some access and is listed beside the group." },
  { key: "permissionSets", title: "Permission sets", one: "permission set", noun: "permission sets", help: "Permission sets the user has, assigned directly or through a group. Sets that come built into a profile are not shown." },
  { key: "permissionSetLicenses", title: "Permission set licenses", one: "license", noun: "licenses", help: "Licenses that some permission sets need before they work for this user." },
  { key: "publicGroups", title: "Public groups", one: "public group", noun: "public groups", help: "Only groups the user was added to directly. Groups they get through a role or another group are not shown." },
  { key: "queues", title: "Queues", one: "queue", noun: "queues", help: "Only queues the user was added to directly. Queues they get through a role or a group are not shown." },
  { key: "territories", title: "Territories", one: "territory", noun: "territories", help: "Sales territories the user is assigned to." },
  { key: EAC_KEY, title: EAC_TITLE, one: EAC_ONE, noun: EAC_NOUN, help: EAC_HELP },
  { key: "customSettings", title: "Custom settings", one: "custom setting value", noun: "custom setting values", help: "Custom settings can switch things on or off for one user or one profile, for example a “bypass validation rules” box. This list shows only the values that are different from the org default for this user, including values they get from their profile. Settings that are the same for everyone are not shown." },
];

/** Areas that hold a single value (shown as the name, or "no ..."), not a list. */
export const SINGLE_VALUE_KEYS = ["profile", "role", "callCenter"];
/** Areas that older files may not have; they load as empty. */
const OPTIONAL_KEYS = ["callCenter", "customSettings", EAC_KEY];
/** "1 queue", "3 queues". `one` and `many` are the singular and plural nouns. */
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** "1 permission set", "3 permission sets" for an area. */
export function countText(n, sectionKey) {
  const s = SECTIONS.find((x) => x.key === sectionKey);
  return s ? plural(n, s.one, s.noun) : String(n);
}

export const SECTION_KEYS = SECTIONS.map((s) => s.key);
export const SECTION_TITLES = { overview: "Summary", ...Object.fromEntries(SECTIONS.map((s) => [s.key, s.title])) };
export const SECTION_HELP = {
  overview: "A quick look at each area. Click a card above, or a tab, to see the list.",
  ...Object.fromEntries(SECTIONS.map((s) => [s.key, s.help])),
};

// ---------- hierarchy custom settings ----------

const id15 = (v) => (v ? String(v).slice(0, 15) : "");
export const SOURCE_TEXT = { user: "This user", profile: "Their profile", org: "Org default" };

/** A custom setting value in words. A checkbox is never "not set"; an empty value is "Not set". */
export function valueText(type, v) {
  if (type === "boolean") return v === true ? "Checked" : "Not checked";
  if (v === null || v === undefined || v === "") return "Not set";
  return String(v);
}

const normValue = (type, v) => {
  if (type === "boolean") return v === true; // an unset checkbox is the same as unchecked
  return v === null || v === undefined || v === "" ? null : v;
};
/** True when two values of one field mean the same thing. */
export const sameValue = (type, x, y) => normValue(type, x) === normValue(type, y);

export const HIDDEN_TEXT = "Hidden (looks like a key)";
export const HIDDEN_NOTE = "Values that look like a key, token, secret or password, or are in a field named like one, are hidden.";
const SECRET_WORDS = /key|token|secret|password|passwd|pwd|credential|private/i;

// Field types whose values are never hidden by their content.
const NON_TEXT_TYPES = new Set(["boolean", "double", "int", "integer", "long", "currency", "percent", "date", "datetime", "time"]);
// Switches must reach this share of the token's letters and digits. Measured with the seeded tests (2,000 each):
// random text is not hidden in 0.2% (base64, 40 characters), 0.8% (padded base64, 24 to 64), 0.15% (mixed, 32 to 64)
// and 1.15% (mixed, 20 to 31) of cases. Ordinary names stay under it: CustomerSupportQueue2024 12%,
// OpportunityStageMapping2024Q4 17%, EmeaSalesTeam1Group2Region3 26%, Level1Level2Level3Level4 29%. Raising it to 32%
// misses 1.4% of padded base64; lowering it to 28% hides ordinary names such as Level1Level2Level3Level4.
const SWITCH_SHARE = 0.30;

/**
 * True when a piece is plainly a Salesforce Id: 18 characters with the right case checksum, or 15 characters whose
 * 6th character is 0 (the reserved character of a real Id) or that hold 000.
 */
function isRealId(piece) {
  if (piece.length === 18) return sfId18(piece.slice(0, 15)) === piece;
  return piece.length === 15 && /^[A-Za-z0-9]{15}$/.test(piece) && (piece[5] === "0" || piece.includes("000"));
}

const charClass = (c) => (c >= "a" && c <= "z" ? 0 : c >= "A" && c <= "Z" ? 1 : 2);
const shapeOf = (piece) => { let o = "", last = -1; for (const ch of piece) { const k = charClass(ch); if (k !== last) o += k; last = k; } return o; };

/**
 * True when these pieces (the parts of one token between / + = _ - and dots) look like one random key: at least 20
 * letters and digits in all (a piece that is a real Id is left out), not a list, and the letters and digits keep
 * switching between lowercase, uppercase and digit. Switches are counted inside a piece only, and an uppercase to
 * lowercase step right after a single word-start capital is not counted (CustomerSupportQueue: one switch per word).
 */
function randomPieces(pieces) {
  const kept = pieces.filter((p) => p && !isRealId(p));
  const total = kept.reduce((n, p) => n + p.length, 0);
  if (total < 20) return false;
  // A list (Step1/Step2, Q1FY24/Q2FY24, M1/M2): two or more pieces of 2+ characters with the same shape (the same
  // sequence of lower/upper/digit classes) that make up at least half of the token. (Two short pieces of a random
  // key can share a shape by chance, so a few of them are not a list.)
  const byShape = new Map();
  for (const p of kept) {
    if (p.length < 2) continue;
    const sh = shapeOf(p), e = byShape.get(sh) || { n: 0, len: 0 };
    e.n++; e.len += p.length;
    byShape.set(sh, e);
  }
  for (const e of byShape.values()) if (e.n >= 2 && e.len * 2 >= total) return false;
  let switches = 0;
  for (const p of kept) {
    for (let i = 1; i < p.length; i++) {
      const k = charClass(p[i]), prev = charClass(p[i - 1]);
      if (k === prev) continue;
      if (k === 0 && prev === 1 && (i === 1 || charClass(p[i - 2]) !== 1)) continue;
      switches++;
    }
  }
  return switches >= SWITCH_SHARE * total;
}

const TOKEN_CHARS = /^[A-Za-z0-9+/=_-]+$/;
const SPLIT_TOKEN = /[/+=_-]/;
const BASE64URL_PART = /^[A-Za-z0-9_-]{10,}$/;

/**
 * STRICT content check on the WHOLE value (trimmed): does it look like a key? True for one of
 * 1. one random-looking token: no spaces, no ://, only A-Z a-z 0-9 + / = _ -, at least 20 letters and digits, whose
 *    letters and digits keep switching between lowercase, uppercase and digit (see randomPieces; lists and
 *    camel-case names do not count);
 * 2. a hex string or UUID: 32 or more hex digits (dashes allowed) with a digit and a letter;
 * 3. a JWT-like value: 2 or 3 dot-separated parts of 10+ characters, the first starting with eyJ or the parts together
 *    random-looking as in 1;
 * 4. a web address or query string (it has ? & or #) with a parameter named like a secret (key, token, secret,
 *    password, ...) whose value is 8 or more characters.
 * Everything else shows: words, sentences, emails, paths, plain URLs (also with /v1/ and Ids), lists and numbers. A
 * random key inside a URL path is NOT hidden (accepted: judging by shape there hid ordinary addresses too).
 * Only text is checked: a number, boolean or date is never hidden by its content.
 */
export function looksLikeKey(value) {
  if (typeof value !== "string") return false;
  const v = value.trim();
  if (!v) return false;
  if (TOKEN_CHARS.test(v) && randomPieces(v.split(SPLIT_TOKEN))) return true;
  if (/^[0-9a-fA-F-]{32,}$/.test(v)) {
    const hex = v.replace(/-/g, "");
    if (hex.length >= 32 && /[0-9]/.test(hex) && /[a-fA-F]/.test(hex)) return true;
  }
  if (!/\s/.test(v) && v.includes(".")) {
    const parts = v.split(".");
    if (parts.length >= 2 && parts.length <= 3 && parts.every((p) => BASE64URL_PART.test(p))) {
      if (parts[0].startsWith("eyJ") || randomPieces(parts.flatMap((p) => p.split(SPLIT_TOKEN)))) return true;
    }
  }
  if (/[?&#]/.test(v)) {
    for (const part of v.split(/[?&#]/)) {
      const m = /^([^=\s]+)=(.*)$/.exec(part);
      if (m && SECRET_WORDS.test(m[1]) && m[2].length >= 8) return true;
    }
  }
  return false;
}

/** True when a field's value (or org default) is text that looks like a key. */
const keyLikeValue = (type, v) => !NON_TEXT_TYPES.has(type) && looksLikeKey(v);

/** True when a field's API name or label looks secret-like. Checkboxes are never hidden. Over-hiding (e.g. "Keyword") is fine. */
export function isSecretLike(field) {
  if (!field || field.type === "boolean") return false;
  return SECRET_WORDS.test(String(field.name || field.api || "")) || SECRET_WORDS.test(String(field.label || ""));
}

/** A short one-way fingerprint, so two hidden values can be told apart without keeping either one. */
function fingerprint(v) {
  if (v === null || v === undefined || v === "") return "";
  const t = String(v);
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < t.length; i++) {
    const c = t.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 + c + i, 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16)}${h2.toString(16)}${t.length}`;
}

/** True when two items' values are the same. Hidden items are compared by fingerprint (the value itself is not kept). */
function sameItemValue(x, y) {
  if (x.hidden || y.hidden) return !!x.hidden === !!y.hidden && (x.valueId || "") === (y.valueId || "");
  return sameValue(x.type, x.value, y.value);
}

/**
 * Salesforce's hierarchy rule, field by field: the lowest level where the field is not null wins
 * (this user, then their profile, then the org default). `rows` are the setting's rows whose
 * SetupOwnerId is one of the three. A checkbox row always has a value (false counts), so a user
 * row with false beats a profile row with true.
 * Returns one entry per field: {name, label, type, value, source: "user"|"profile"|"org"|null, orgDefault}.
 */
export function resolveHierarchy(fields, rows, { userId, profileId, orgId }) {
  const rowFor = (id) => (id ? rows.find((r) => id15(r.SetupOwnerId) === id15(id)) || null : null);
  const levels = [["user", rowFor(userId)], ["profile", rowFor(profileId)], ["org", rowFor(orgId)]];
  const orgRow = levels[2][1];
  return fields.map((f) => {
    let value = null;
    let source = null;
    for (const [level, row] of levels) {
      const v = row ? row[f.name] : null;
      if (v !== null && v !== undefined) { value = v; source = level; break; }
    }
    const orgDefault = orgRow && orgRow[f.name] !== undefined ? orgRow[f.name] : null;
    return { name: f.name, label: f.label || f.name, type: f.type, value, source, orgDefault };
  });
}

/** A list item for a secret-like field: no value is kept, only the hidden text and a fingerprint for comparing. */
function hiddenItem(setting, r) {
  return {
    key: `${setting.api}.${r.name}`,
    label: `${setting.label}: ${r.label}`,
    setting: { api: setting.api, label: setting.label },
    field: { api: r.name, label: r.label },
    type: r.type,
    hidden: true,
    value: null,
    valueId: fingerprint(r.value),
    valueText: HIDDEN_TEXT,
    source: r.source,
    sourceText: SOURCE_TEXT[r.source] || "",
    orgDefault: null,
    orgDefaultText: HIDDEN_TEXT,
  };
}

/**
 * In a compare, a field hidden on one side is hidden on the other side too (the other value must not show or export).
 * Gives the item in hidden form with its own fingerprint, so compare still tells Same from Different.
 */
function hideLike(item) {
  if (!item || item.hidden || item.type === "boolean") return item;
  return { ...item, hidden: true, value: null, valueId: fingerprint(item.value), valueText: HIDDEN_TEXT, orgDefault: null, orgDefaultText: HIDDEN_TEXT };
}

/** The fields of one setting whose effective value differs from the org default, as list items. */
export function settingItems(setting, fields, rows, ids) {
  return resolveHierarchy(fields, rows, ids)
    .map((r) => ({ ...r, hidden: isSecretLike(r) || keyLikeValue(r.type, r.value) || keyLikeValue(r.type, r.orgDefault) }))
    .filter((r) => !sameValue(r.type, r.value, r.orgDefault))
    .map((r) => r.hidden ? hiddenItem(setting, r) : ({
      key: `${setting.api}.${r.name}`,
      label: `${setting.label}: ${r.label}`,
      setting: { api: setting.api, label: setting.label },
      field: { api: r.name, label: r.label },
      type: r.type,
      value: r.value,
      valueText: valueText(r.type, r.value),
      source: r.source,
      sourceText: SOURCE_TEXT[r.source] || "",
      orgDefault: r.orgDefault,
      orgDefaultText: valueText(r.type, r.orgDefault),
    }));
}

/** Count line for the custom settings area of one user. "" when the file has no such information. */
export function customSettingsLine(access) {
  const info = access?.customSettingsInfo;
  if (!info) return "";
  if (!info.hierarchy) {
    return `This org has no custom settings that can differ by user or profile.${info.capped ? ` (Only the first ${info.examined} of ${info.found} custom settings were checked.)` : ""}`;
  }
  const n = new Set(itemsOf(access, "customSettings").map((i) => i.setting?.api)).size;
  const verb = n === 1 || info.hierarchy === 1 ? "has" : "have";
  let line = `${n} of ${plural(info.hierarchy, "custom setting", "custom settings")} ${verb} a value for this user or their profile that differs from the org default.`;
  if (info.capped) line += ` Only the first ${info.examined} of ${info.found} custom settings were checked; the rest are not shown.`;
  return line;
}

/** Plain note: some fields of special types are never shown. "" when there are none. */
export function customSettingsSkippedNote(...accesses) {
  const n = Math.max(0, ...accesses.map((a) => a?.customSettingsInfo?.skippedFields || 0));
  if (!n) return "";
  return `${plural(n, "field", "fields")} of ${n === 1 ? "a special type is" : "special types are"} not shown.`;
}

/** The one-sentence reason for hidden values. "" when nothing is hidden in any of the given users. */
export function customSettingsHiddenNote(...accesses) {
  return accesses.some((a) => itemsOf(a, "customSettings").some((i) => i.hidden)) ? HIDDEN_NOTE : "";
}

/** Plain note: some custom settings could not be read for this user. "" when all could. */
export function customSettingsFailedNote(access) {
  const n = access?.customSettingsInfo?.failed || 0;
  return n ? `${plural(n, "setting", "settings")} could not be read.` : "";
}

/** True when a custom setting's values could not be read for this user (the whole area, or just this setting). */
const settingUnread = (access, api) =>
  !!access?.unavailable?.customSettings || (access?.customSettingsInfo?.failedSettings || []).includes(api);

/** Check the shape of an access object (a sample file, or what readUserAccess returned). */
export function validateAccess(obj) {
  if (!obj || typeof obj !== "object") throw new Error("Not a user access file.");
  if (obj.schema !== ACCESS_SCHEMA) throw new Error(`Unknown schema ${obj.schema}; expected ${ACCESS_SCHEMA}.`);
  if (!obj.user || !obj.user.name) throw new Error("The file has no user.");
  if (!obj.sections || typeof obj.sections !== "object") throw new Error("The file has no sections.");
  for (const k of SECTION_KEYS) {
    if (obj.sections[k] === undefined && OPTIONAL_KEYS.includes(k)) obj.sections[k] = [];
    if (!Array.isArray(obj.sections[k])) throw new Error(`Section ${k} is missing.`);
    for (const it of obj.sections[k]) if (!it || !it.key) throw new Error(`An item in ${k} has no name.`);
  }
  obj.unavailable = obj.unavailable || {};
  obj.warnings = obj.warnings || [];
  return obj;
}

export const itemsOf = (access, key) => access?.sections?.[key] || [];

/** How the user gets a permission set, in words. */
export function howText(item) {
  const groups = (item.groups || []).map((g) => g.label || g.key);
  const through = groups.length ? `the group${groups.length > 1 ? "s" : ""} ${groups.join(", ")}` : "";
  if (item.direct && through) return `Assigned directly and through ${through}`;
  if (item.direct) return "Assigned directly";
  return through ? `Through ${through}` : "";
}

/** How the user gets a permission set, by API name (never by label): the same in any org. Used for compares across orgs. */
export function howKey(item) {
  const groups = (item.groups || []).map((g) => g.key).sort();
  return `${item.direct ? "direct" : ""}|${groups.join(",")}`;
}

/** Extra words shown next to an item (how it was given, licence, muting). */
export function detailText(sectionKey, item, other = null) {
  if (!item) {
    // A custom setting the other user does not have set differently is at the org default.
    return sectionKey === "customSettings" && other ? `Same as the org default: ${other.orgDefaultText}` : "";
  }
  const parts = [];
  if (sectionKey === "customSettings") {
    parts.push(`Value: ${item.valueText}`, `Comes from: ${(item.sourceText || "").toLowerCase()}`, `Org default: ${item.orgDefaultText}`);
  } else if (sectionKey === "permissionSets") {
    parts.push(howText(item));
    if (item.licence) parts.push(`Needs license: ${item.licence}`);
  } else if (sectionKey === "permissionSetGroups") {
    if (item.muting?.length) parts.push(`Muting permission set${item.muting.length > 1 ? "s" : ""}: ${item.muting.join(", ")}`);
    if (item.status && item.status !== "Updated") parts.push(`Not up to date (${item.status}). In Setup, open this group and wait for its status to say Updated.`);
  } else if (sectionKey === EAC_KEY) {
    parts.push(eacDetailText(item));
  } else if (sectionKey === "profile") {
    if (item.licence) parts.push(`User license: ${item.licence}`);
  }
  return parts.filter(Boolean).join("\n"); // one fact per line (the page keeps the line breaks)
}

/** One user's rows for a list: [{key, label, item, detail}], sorted by label. */
export function singleRows(access, sectionKey) {
  return itemsOf(access, sectionKey)
    .map((item) => ({ key: item.key, label: item.label || item.key, item, detail: detailText(sectionKey, item) }))
    .sort((x, y) => x.label.localeCompare(y.label));
}

/** True when at least one row has something to show in a Details column. */
export const hasDetails = (rows) => rows.some((r) => r.detail);

/** Item count per area for one user. */
export function summarize(access) {
  const counts = {};
  for (const k of SECTION_KEYS) counts[k] = itemsOf(access, k).length;
  return counts;
}

/** The names to show for A and B. Same name twice: add the username. */
export function displayNames(a, b) {
  const x = a.user.name;
  const y = b.user.name;
  if (x !== y) return { a: x, b: y };
  return { a: `${x} (${a.user.username})`, b: `${y} (${b.user.username})` };
}

export function statusText(status, nameA = "A", nameB = "B") {
  return {
    same: "Same", renamed: "Named differently", onlyA: `Only ${nameA}`, onlyB: `Only ${nameB}`, differ: "Different",
    unreadA: `Could not be read for ${nameA}`, unreadB: `Could not be read for ${nameB}`,
  }[status] || status;
}

/**
 * Compare two users. Rows are matched by API name (item.key), never by Id, so users from different orgs compare cleanly.
 * `opts.crossOrg = {a: {id, name, host}, b: {id, name, host}}` (the org Ids must differ, else it throws the plain SAME_ORG_TEXT) marks a compare of one person in two orgs: the two sides are
 * named by org, and "assigned differently" is judged by group API names instead of labels (labels may differ).
 */
export function compareUsers(a, b, opts = {}) {
  const cross = opts.crossOrg || null;
  if (cross && sameOrg(cross.a?.id, cross.b?.id)) throw new Error(SAME_ORG_TEXT);
  const names = cross ? orgSideNames(cross.a, cross.b) : displayNames(a, b);
  const how = cross ? howKey : howText;
  const sections = {};
  const counts = {};
  const unavailable = {};
  let outA = a, outB = b;
  for (const k of SECTION_KEYS) {
    const ma = new Map(itemsOf(a, k).map((i) => [i.key, i]));
    const mb = new Map(itemsOf(b, k).map((i) => [i.key, i]));
    if (k === "customSettings") {
      let converted = false;
      for (const [key, ia] of ma) {
        const ib = mb.get(key);
        if (!ib || !!ia.hidden === !!ib.hidden) continue;
        ma.set(key, hideLike(ia));
        mb.set(key, hideLike(ib));
        converted = true;
      }
      // The result's own copies of the two users carry the hidden form too, so no raw value travels with the result.
      if (converted) {
        outA = { ...outA, sections: { ...outA.sections, customSettings: [...ma.values()] } };
        outB = { ...outB, sections: { ...outB.sections, customSettings: [...mb.values()] } };
      }
    }
    const rows = [];
    for (const key of new Set([...ma.keys(), ...mb.keys()])) {
      const ia = ma.get(key) || null;
      const ib = mb.get(key) || null;
      let status = "same";
      if (k === "customSettings" && ia && !ib && settingUnread(b, ia.setting?.api)) status = "unreadB";
      else if (k === "customSettings" && !ia && ib && settingUnread(a, ib.setting?.api)) status = "unreadA";
      else if (ia && !ib) status = "onlyA";
      else if (!ia && ib) status = "onlyB";
      else if (k === "permissionSets" && how(ia) !== how(ib)) status = "differ";
      else if (k === "customSettings" && !sameItemValue(ia, ib)) status = "differ";
      else if (k === EAC_KEY && eacDetailText(ia) !== eacDetailText(ib)) status = "differ";
      let detailA = detailText(k, ia, ib);
      let detailB = detailText(k, ib, ia);
      if (status === "unreadA") detailA = `Could not be read for ${names.a}`;
      if (status === "unreadB") detailB = `Could not be read for ${names.b}`;
      const row = { key, label: (ia || ib).label || key, a: ia, b: ib, status, detailA, detailB };
      // Across orgs the same API name can carry a different label: that is a difference to fix.
      if (cross && ia && ib) {
        const la = (ia.label || ia.key || "").trim();
        const lb = (ib.label || ib.key || "").trim();
        const part = (it, p) => (it[p]?.label || "").trim();
        if (k === "customSettings" && ia.setting && ib.setting && ia.field && ib.field) {
          // A custom setting has two names: say which one differs, so each note sits under its own column.
          const sa = part(ia, "setting"), sb = part(ib, "setting"), fa = part(ia, "field"), fb = part(ib, "field");
          if (sa !== sb || fa !== fb) {
            row.labelA = la;
            row.labelB = lb;
            if (sa !== sb) row.settingNote = `Setting called “${sb}” in ${names.b}`;
            if (fa !== fb) row.fieldNote = `Field called “${fb}” in ${names.b}`;
            row.labelNote = [row.settingNote, row.fieldNote].filter(Boolean).join("; ");
            row.labelCsv = [sa !== sb ? `setting “${sb}”` : "", fa !== fb ? `field “${fb}”` : ""].filter(Boolean).join(", ");
            if (status === "same") row.status = "renamed";
          }
        } else if (la !== lb) {
          row.labelA = la;
          row.labelB = lb;
          row.labelNote = `Called “${lb}” in ${names.b}`;
          row.labelCsv = lb;
          if (status === "same") row.status = "renamed";
        }
      }
      rows.push(row);
    }
    rows.sort((x, y) => x.label.localeCompare(y.label));
    sections[k] = rows;
    const n = (s) => rows.filter((r) => r.status === s).length;
    counts[k] = { onlyA: n("onlyA"), onlyB: n("onlyB"), same: n("same"), differ: n("differ"), unread: n("unreadA") + n("unreadB"), total: rows.length, totalA: ma.size, totalB: mb.size };
    if (cross) counts[k].renamed = n("renamed");
    const ua = a.unavailable?.[k] || null;
    const ub = b.unavailable?.[k] || null;
    if (ua || ub) unavailable[k] = { a: ua, b: ub };
  }
  const result = { a: outA, b: outB, names, sections, counts, unavailable, verdict: verdict(counts, names, cross ? personName(a, b) : null), notes: notesOf(a, b, names) };
  if (cross) result.notes.push(CROSS_ORG_NOTE);
  if (cross) result.crossOrg = cross;
  return result;
}

/** The person's name for a sentence: the name when both sides have the same one, else "This person". */
const personName = (a, b) => (a.user.name === b.user.name ? a.user.name : "This person");

/**
 * One person in two orgs. `orgA` and `orgB` are {id, name, host}. Refuses the same org on both sides (by org Id)
 * with an Error that holds a plain sentence.
 */
export function compareAcrossOrgs(a, b, orgA, orgB) {
  return compareUsers(a, b, { crossOrg: { a: orgA, b: orgB } });
}

const fmt = (n) => Number(n).toLocaleString("en-US");

/**
 * What one card says when two users are compared. Returns lines: {cls, segs: [{text, bold?, side?}]}.
 * `side` is "a" or "b" (the page colours the user's name); cls "same" is the green tick line.
 * List areas always show the shared count and each user's own count, even when 0.
 * Profile and role show the actual value.
 */
export function userCardLines(result, key) {
  const sec = SECTIONS.find((x) => x.key === key);
  const c = result.counts[key];
  const A = result.names.a;
  const B = result.names.b;
  const line = (cls, ...segs) => ({ cls, segs });
  const T = (text) => ({ text });
  if (SINGLE_VALUE_KEYS.includes(key)) {
    const va = itemsOf(result.a, key)[0]?.label || "None";
    const vb = itemsOf(result.b, key)[0]?.label || "None";
    if (va === vb) return [line("same", T(`✓ Same in both: ${va === "None" ? `no ${sec.one}` : va}`))];
    const show = (v) => (v === "None" ? `no ${sec.one}` : v);
    const both = [line("", { text: A, side: "a" }, T(`: ${show(va)}`)), line("", { text: B, side: "b" }, T(`: ${show(vb)}`))];
    // Same API name, other label (cross-org only): say why this is not a tick.
    if (c.renamed) both.push(line("", T("Named differently in the two orgs")));
    return both;
  }
  const failed = key !== "customSettings" ? [] : [["a", A, result.a], ["b", B, result.b]]
    .filter(([, , acc]) => customSettingsFailedNote(acc))
    .map(([side, name, acc]) => line("", { text: name, side }, T(`: ${customSettingsFailedNote(acc)}`)));
  if (!c.totalA && !c.totalB) return [line("same", T("Neither has any")), ...failed];
  const ren = c.renamed || 0;
  const lines = [
    line("", { text: fmt(c.same + c.differ + ren), bold: true }, T(` ${c.same + c.differ + ren === 1 ? sec.one : sec.noun} both have`)),
    line("", { text: fmt(c.onlyA), bold: true }, T(" only "), { text: A, side: "a" }, T(" has")),
    line("", { text: fmt(c.onlyB), bold: true }, T(" only "), { text: B, side: "b" }, T(" has")),
  ];
  if (key === "permissionSets") lines.push(line("", { text: fmt(c.differ), bold: true }, T(" of those assigned differently (directly or through a group)")));
  if (key === "customSettings") lines.push(line("", { text: fmt(c.differ), bold: true }, T(" of those with a different value for each")));
  if (key === EAC_KEY) lines.push(line("", { text: fmt(c.differ), bold: true }, T(" of those with a different status or settings")));
  if (ren) lines.push(line("", { text: fmt(ren), bold: true }, T(` of those named differently in the two orgs`)));
  if (c.unread) lines.push(line("", { text: fmt(c.unread), bold: true }, T(` not compared (a setting could not be read for one user)`)));
  if (!c.onlyA && !c.onlyB && !c.differ && !ren && !c.unread) lines.push(line("same", T("✓ Same in both")));
  return [...lines, ...failed];
}

/** Header parts for the connected org: [{cls, text}]. Missing values are left out (never "null"). */
export function orgParts(org, host, via) {
  const [kind, cls] = org.isSandbox ? ["Sandbox", "sbx"]
    : /developer|trial/i.test(org.edition || "") ? [org.edition, "sbx"] : ["Production", "prod"];
  return [
    { tag: "strong", cls: "", text: org.name || org.id },
    { tag: "span", cls: `badge ${cls}`, text: kind },
    via ? { tag: "span", cls: "badge demo", text: via } : null,
    host ? { tag: "span", cls: "host", text: host } : null,
  ].filter((p) => p && p.text);
}

function verdict(counts, names, person = null) {
  let onlyA = 0, onlyB = 0, differ = 0, renamed = 0;
  for (const c of Object.values(counts)) { onlyA += c.onlyA; onlyB += c.onlyB; differ += c.differ; renamed += c.renamed || 0; }
  const { a, b } = names;
  if (person) {
    // Items named differently in the two orgs (cross-org only) are a difference of their own.
    const ren = renamed ? ` ${plural(renamed, "item is", "items are")} named differently in the two orgs.` : "";
    if (!onlyA && !onlyB && !differ && !renamed) return { text: `${person} has the same access in ${a} and ${b}.`, level: "good" };
    if (!onlyA && !onlyB && !differ) return { text: `${person} has the same access in ${a} and ${b}, but${ren}`, level: "" };
    if (!onlyA && !onlyB) return { text: `${person} has the same access in ${a} and ${b}, but some of it comes to them in different ways.${ren}`, level: renamed ? "" : "good" };
    if (!onlyB) return { text: `${a} gives ${person} everything ${b} does, and more.${ren}`, level: "" };
    if (!onlyA) return { text: `${b} gives ${person} everything ${a} does, and more.${ren}`, level: "" };
    return { text: `Each org gives ${person} access the other does not (${plural(onlyA + onlyB + differ + renamed, "difference", "differences")} in total).`, level: "" };
  }
  if (!onlyA && !onlyB && !differ) return { text: `${a} and ${b} have the same access.`, level: "good" };
  if (!onlyA && !onlyB) return { text: `${a} and ${b} have the same access, but some of it comes to them in different ways.`, level: "good" };
  if (!onlyB) return { text: `${a} has everything ${b} has, and more.`, level: "" };
  if (!onlyA) return { text: `${b} has everything ${a} has, and more.`, level: "" };
  const total = onlyA + onlyB + differ;
  return { text: `${a} and ${b} each have access the other does not (${plural(total, "difference", "differences")} in total).`, level: "" };
}

function notesOf(a, b, names) {
  const notes = [];
  for (const [side, acc] of [["a", a], ["b", b]]) {
    for (const [k, msg] of Object.entries(acc.unavailable || {})) notes.push(`${names[side]}: ${SECTION_TITLES[k]}: ${msg}`);
    for (const w of acc.warnings || []) notes.push(`${names[side]}: ${w}`);
    const failed = customSettingsFailedNote(acc);
    if (failed) notes.push(`${names[side]}: Custom settings: ${failed}`);
  }
  return notes;
}

/** Detail text for a CSV cell: the on-screen line breaks become "; " so every cell is one line. */
function oneLine(text) {
  return String(text || "").replace(/\n/g, "; ");
}

/** Rows for CSV, comparing two users. `onlySection` limits it to one area. */
export function toRows(result, onlySection = null) {
  const { a: A, b: B } = result.names;
  const head = result.crossOrg ? [`${A} (${result.a.user.name})`, `${B} (${result.b.user.name})`] : [A, B];
  const rows = [["Area", "Item", "API name", "Difference", ...head]];
  for (const k of SECTION_KEYS) {
    if (onlySection && k !== onlySection) continue;
    if (k === "customSettings") {
      const t = SECTION_TITLES[k];
      const line = (x, y) => (x || y) && rows.push([t, "Note", "", "", x, y]);
      line(customSettingsLine(result.a), customSettingsLine(result.b));
      line(customSettingsSkippedNote(result.a, result.b), "");
      line(customSettingsFailedNote(result.a), customSettingsFailedNote(result.b));
      line(customSettingsHiddenNote(result.a, result.b), "");
    }
    for (const r of result.sections[k]) {
      const item = r.labelNote ? `${r.labelA} (${B}: ${r.labelCsv})` : r.label;
      rows.push([SECTION_TITLES[k], item, r.key, statusText(r.status, A, B), r.a ? oneLine(r.detailA) || "Yes" : oneLine(r.detailA) || "No", r.b ? oneLine(r.detailB) || "Yes" : oneLine(r.detailB) || "No"]);
    }
  }
  return rows;
}

/** Rows for CSV, one user. */
export function toRowsSingle(access, onlySection = null) {
  const rows = [["User", "Username", "Area", "Item", "API name", "Details"]];
  for (const k of SECTION_KEYS) {
    if (onlySection && k !== onlySection) continue;
    if (k === "customSettings") {
      for (const note of [customSettingsLine(access), customSettingsSkippedNote(access), customSettingsFailedNote(access), customSettingsHiddenNote(access)]) {
        if (note) rows.push([access.user.name, access.user.username, SECTION_TITLES[k], "Note", "", note]);
      }
    }
    for (const r of singleRows(access, k)) rows.push([access.user.name, access.user.username, SECTION_TITLES[k], r.label, r.key, oneLine(r.detail)]);
  }
  return rows;
}

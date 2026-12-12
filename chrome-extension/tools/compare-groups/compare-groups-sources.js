// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Comes from": which permission set inside a group gives each thing. Pure functions over a saved group
// (a snapshot), no browser or network access.
//
// The snapshot's `sources` part (schema sf-psg-snapshot/4, optional) lists the group's permission sets by API name
// (`sets`) and, for each thing, which of them give it, as a text of positions such as "0,2". The group's own combined
// permission set stays the truth for WHAT the group gives; this only explains it. If the group has something that no
// readable permission set gives, the answer says so ("Could not tell which permission set gives this"), never a guess.

export const NO_SOURCE = "Could not tell which permission set gives this";
export const NOT_RECORDED = "Not recorded in this saved file";
export const NOT_RECORDED_NOTE = "Which permission set gives each item is not recorded in this saved file, so \"Comes from\" is left out.";
export const FAILED_NOTE = "Which permission set gives each item could not be read, so \"Comes from\" is left out. Everything else is complete.";

const FLAG_WORDS = {
  Read: "Read", Create: "Create", Edit: "Edit", Delete: "Delete",
  ViewAllFields: "View All Fields", ViewAllRecords: "View All", ModifyAllRecords: "Modify All",
};

/**
 * "ok" (sources were read), "failed" (the read failed), "none" (an older file, or nothing recorded) or "na" (a single
 * permission set or a profile: nothing is built from other permission sets, so there is no "Comes from" and nothing is missing).
 */
export function sourcesState(s) {
  if (s && (s.kind === "permissionSet" || s.kind === "profile")) return "na";
  const src = s && typeof s === "object" ? s.sources : null;
  if (!src || typeof src !== "object" || Array.isArray(src)) return "none";
  if (src.failed === true) return "failed";
  return Array.isArray(src.sets) ? "ok" : "none";
}

/** The one note a group with no usable sources gets, or null. `name` is put in front when comparing. */
export function sourcesNote(s, name = "") {
  const state = sourcesState(s);
  if (state === "ok" || state === "na") return null;
  const body = state === "failed"
    ? `${FAILED_NOTE}${s.sources.error ? ` (${String(s.sources.error)})` : ""}`
    : NOT_RECORDED_NOTE;
  return name ? `${name}: ${body}` : body;
}

/**
 * One line, shown by the lists of a comparison, for the groups that have no "Comes from": `list` is [[snapshot, name], ...].
 * Null when every group has it. Names the group and says why (an older saved file, or the read failed).
 */
export function sourcesGapLine(list) {
  const missing = list.filter(([s]) => ["none", "failed"].includes(sourcesState(s)));
  if (!missing.length) return null;
  const names = (state) => missing.filter(([s]) => sourcesState(s) === state).map(([, n]) => n || "this group");
  const both = (a) => (a.length === 2 ? `${a[0]} and ${a[1]}` : a.join(", "));
  const none = names("none");
  const failed = names("failed");
  const parts = [];
  if (none.length) parts.push(`is not recorded in the saved ${none.length === 1 ? "file" : "files"} of ${both(none)}`);
  if (failed.length) parts.push(`could not be read for ${both(failed)}`);
  return `Which permission set gives each item ${parts.join(", and ")}.`;
}

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

/** Positions in a text such as "0,2" (anything else gives none). */
function positions(v, count) {
  if (typeof v !== "string" || !v) return [];
  return v.split(",").map((x) => Number(x)).filter((n) => Number.isInteger(n) && n >= 0 && n < count);
}

/** The label of a permission set inside the group, by API name. */
function setLabels(s) {
  const labels = new Map();
  for (const c of s.components || []) if (c && typeof c.name === "string") labels.set(c.name, String(c.label || c.name).replace(/\s+/g, " ").trim());
  return labels;
}

/**
 * The permission sets of the group as [{ api, name }], sorted by name. `name` is the label; a label that two or more sets
 * share is written with the API name too ("Sales (Sales_Core)"), so they stay apart. Empty when the file has no sources.
 */
export function setChoices(s) {
  if (sourcesState(s) !== "ok") return [];
  const labelOf = setLabels(s);
  const list = [...new Set(s.sources.sets.map(String))].map((api) => ({ api, label: labelOf.get(api) || api }));
  const seen = new Map();
  for (const x of list) seen.set(x.label.toLowerCase(), (seen.get(x.label.toLowerCase()) || 0) + 1);
  return list
    .map((x) => ({ api: x.api, name: seen.get(x.label.toLowerCase()) > 1 && x.label !== x.api ? `${x.label} (${x.api})` : x.label }))
    .sort((x, y) => x.name.localeCompare(y.name, "en", { sensitivity: "base", numeric: true }));
}

/**
 * Plain words for who gives what. `bySet` is a Map of set API name to the rights that set gives (an array, empty when the
 * thing has no rights); `display` maps an API name to the name shown. When every set gives the same, only the names are
 * listed; when they differ, each name carries its rights.
 */
function words(bySet, unknownRights, rightsWanted, display) {
  const entries = [...bySet.entries()].map(([api, r]) => [display(api), r, api])
    .sort((x, y) => x[0].localeCompare(y[0], "en", { sensitivity: "base", numeric: true }) || (x[2] < y[2] ? -1 : 1));
  const names = entries.map(([n]) => n);
  let text = "";
  let short = "";
  let fold = null; // set when more than three sets give it: the page shows three and offers the whole list
  if (entries.length) {
    const same = !rightsWanted || entries.every(([, r]) => r.join("|") === entries[0][1].join("|"));
    // One piece per set: its name, with its rights when the sets differ. Sets are told apart by API name, never merged by label.
    const pieces = same ? names : entries.map(([n, r]) => `${n} (${r.join(", ")})`);
    text = pieces.join(", ");
    if (pieces.length > 3) {
      fold = { head: pieces.slice(0, 3).join(", "), more: pieces.length - 3, all: text };
      short = `${fold.head} and ${fold.more} more`;
    } else short = text;
  }
  let unknown = "";
  if (unknownRights === true || (rightsWanted && unknownRights.length === rightsWanted)) unknown = NO_SOURCE;
  else if (Array.isArray(unknownRights) && unknownRights.length) unknown = `Could not tell which permission set gives ${unknownRights.join(", ")}`;
  const join = (a, b) => [a, b].filter(Boolean).join(". ");
  return {
    names, text: join(text, unknown), short: join(short, unknown), unknown: !!unknown, found: entries.length > 0, fold: fold && { ...fold, unknown },
    sets: entries.map(([, rights, api]) => ({ api, rights })), // the sets that give it, by API name, each with the rights it gives
  };
}

/**
 * Which permission sets give one thing in a saved group, or null when the file has no usable sources.
 *   area    userPermissions | customPermissions | setupAccess | objectPermissions | fieldPermissions | tabs
 *   key     the thing's key (setup items and custom permissions: "Type|name")
 *   rights  objects and fields: the rights the group has (for example ["Read", "Edit"]); tabs: the setting (for example ["DefaultOn"])
 * Returns { text, short, names, unknown, found, sets }: `sets` is [{ api, rights }], the permission sets (by API name) that give it; `text` is the whole answer, `short` the same cut to three sets (with `fold` = { head, more, all, rest, unknown } when it was cut; `unknown` is never folded away).
 */
export function comesFrom(s, area, key, rights = null) {
  if (sourcesState(s) !== "ok") return null;
  const src = s.sources;
  const count = src.sets.length;
  const shown = new Map(setChoices(s).map((x) => [x.api, x.name]));
  const display = (api) => shown.get(api) || api;
  const nameAt = (i) => String(src.sets[i]);
  const bySet = new Map();
  const give = (i, right) => {
    const n = nameAt(i);
    if (!bySet.has(n)) bySet.set(n, []);
    if (right && !bySet.get(n).includes(right)) bySet.get(n).push(right);
  };

  if (area === "userPermissions" || area === "customPermissions" || area === "setupAccess") {
    const part = area === "userPermissions" ? src.userPermissions : src.setupAccess;
    for (const i of positions(isObj(part) ? part[key] : null, count)) give(i);
    return words(bySet, !bySet.size, 0, display);
  }

  const part = isObj(src[area === "tabs" ? "tabSettings" : area]) ? src[area === "tabs" ? "tabSettings" : area][key] : null;
  const list = Array.isArray(rights) ? rights : [];
  if (area === "tabs") {
    // A tab is one setting (Shown, Available, Hidden); the sets that give that setting are the answer.
    for (const setting of list) for (const i of positions(isObj(part) ? part[setting] : null, count)) give(i);
    return words(bySet, !bySet.size, 0, display);
  }
  const unknown = [];
  for (const right of list) {
    const at = positions(isObj(part) ? part[right] : null, count);
    if (!at.length) unknown.push(FLAG_WORDS[right] || right);
    for (const i of at) give(i, FLAG_WORDS[right] || right);
  }
  // Rights come out of Map in the order the group lists them, so sets with the same rights compare equal.
  const order = list.map((r) => FLAG_WORDS[r] || r);
  for (const rs of bySet.values()) rs.sort((x, y) => order.indexOf(x) - order.indexOf(y));
  return words(bySet, unknown, list.length, display);
}

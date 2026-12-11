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

/** "ok" (sources were read), "failed" (the read failed) or "none" (an older file, or nothing recorded). */
export function sourcesState(s) {
  const src = s && typeof s === "object" ? s.sources : null;
  if (!src || typeof src !== "object" || Array.isArray(src)) return "none";
  if (src.failed === true) return "failed";
  return Array.isArray(src.sets) ? "ok" : "none";
}

/** The one note a group with no usable sources gets, or null. `name` is put in front when comparing. */
export function sourcesNote(s, name = "") {
  const state = sourcesState(s);
  if (state === "ok") return null;
  const body = state === "failed"
    ? `${FAILED_NOTE}${s.sources.error ? ` (${String(s.sources.error)})` : ""}`
    : NOT_RECORDED_NOTE;
  return name ? `${name}: ${body}` : body;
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
 * Plain words for who gives what. `bySet` is a Map of set label to the rights that set gives (an array, or null when the
 * thing has no rights). When every set gives the same, only the names are listed; when they differ, each name carries its rights.
 */
function words(bySet, unknownRights, rightsWanted) {
  const entries = [...bySet.entries()].sort((x, y) => x[0].localeCompare(y[0], "en", { sensitivity: "base", numeric: true }));
  const names = entries.map(([n]) => n);
  let text = "";
  let short = "";
  let fold = null; // set when more than three sets give it: the page shows three and offers the whole list
  if (entries.length) {
    const same = !rightsWanted || entries.every(([, r]) => r.join("|") === entries[0][1].join("|"));
    // One piece per set: its name, with its rights when the sets differ.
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
  return { names, text: join(text, unknown), short: join(short, unknown), unknown: !!unknown, found: entries.length > 0, fold: fold && { ...fold, unknown } };
}

/**
 * Which permission sets give one thing in a saved group, or null when the file has no usable sources.
 *   area    userPermissions | customPermissions | setupAccess | objectPermissions | fieldPermissions | tabs
 *   key     the thing's key (setup items and custom permissions: "Type|name")
 *   rights  objects and fields: the rights the group has (for example ["Read", "Edit"]); tabs: the setting (for example ["DefaultOn"])
 * Returns { text, short, names, unknown, found }: `text` is the whole answer, `short` the same cut to three sets (with `fold` = { head, more, all, rest, unknown } when it was cut; `unknown` is never folded away).
 */
export function comesFrom(s, area, key, rights = null) {
  if (sourcesState(s) !== "ok") return null;
  const src = s.sources;
  const count = src.sets.length;
  const labelOf = setLabels(s);
  const nameAt = (i) => {
    const n = String(src.sets[i]);
    return labelOf.get(n) || n;
  };
  const bySet = new Map();
  const give = (i, right) => {
    const n = nameAt(i);
    if (!bySet.has(n)) bySet.set(n, []);
    if (right && !bySet.get(n).includes(right)) bySet.get(n).push(right);
  };

  if (area === "userPermissions" || area === "customPermissions" || area === "setupAccess") {
    const part = area === "userPermissions" ? src.userPermissions : src.setupAccess;
    for (const i of positions(isObj(part) ? part[key] : null, count)) give(i);
    return words(bySet, !bySet.size, 0);
  }

  const part = isObj(src[area === "tabs" ? "tabSettings" : area]) ? src[area === "tabs" ? "tabSettings" : area][key] : null;
  const list = Array.isArray(rights) ? rights : [];
  if (area === "tabs") {
    // A tab is one setting (Shown, Available, Hidden); the sets that give that setting are the answer.
    for (const setting of list) for (const i of positions(isObj(part) ? part[setting] : null, count)) give(i);
    return words(bySet, !bySet.size, 0);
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
  return words(bySet, unknown, list.length);
}

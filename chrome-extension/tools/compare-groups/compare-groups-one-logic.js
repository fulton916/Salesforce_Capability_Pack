// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// One permission set group on its own: what it gives, in plain words, with the permission set that gives each thing.
// Pure functions over one saved group (a snapshot), no browser or network access.
//
// The rows are built by the same code that compares two groups (so labels, wording and sorting are identical), and then
// rewritten into rows of one group: one value, no "other group", no status. Nothing a comparison says (differences, who has
// extra, A or B) is carried over, so the page, the report and the files never talk about a comparison here.

import {
  compareSnapshots, filterRows, shownRows, narrowOptions, HIGH_RISK_DOES, FLAG_LABELS, SECTION_TITLES, nameList, VIEW_ONLY,
  NARROW_SETS, NARROW_MUTED, MUTED_GROUP, MUTED_LEGACY, versionNumber, realWarnings, unnamedNotes,
} from "./compare-groups-logic.js";
import { comesFrom, sourcesState, sourcesNote, setChoices } from "./compare-groups-sources.js";
import { searchWords } from "../../shared/pick.js";
import { kindOf, kindWords, isGroupKind, pageTexts, PROFILE_NOT_COMPARED } from "./compare-groups-kinds.js";

/** The lists of one group, in the order the page shows them. */
export const ONE_AREAS = ["userPermissions", "customPermissions", "objectPermissions", "fieldPermissions", "setupAccess", "tabs", "components"];
/** The lists of one permission set or profile: What's inside belongs to groups only. */
export const oneAreasOf = (kind) => (isGroupKind(kind) ? ONE_AREAS : ONE_AREAS.filter((k) => k !== "components"));
export const ONE_TITLES = { ...SECTION_TITLES, components: "What's inside" };

/** The narrowing of the Tabs list: what people get, or the tabs set to Hidden. */
export const TABS_GIVEN = "@given";
export const TABS_HIDDEN = "@hidden";

const EMPTY = { psg: { label: "", developerName: "" }, components: [], userPermissions: {}, objectPermissions: {}, fieldPermissions: {}, setupAccess: {}, tabSettings: {} };
const COLLATOR = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
const num = (n) => n.toLocaleString("en-US");
const plural = (n, one, many = `${one}s`) => `${num(n)} ${n === 1 ? one : many}`;

export const ONE_HELP = {
  userPermissions: "System-wide permissions such as Export Reports or View All Data.",
  customPermissions: "Permissions your org made up, which flows, Apex code and page layouts can check. Each has the description the org gave it.",
  objectPermissions: "What users can do with each kind of record: read, create, edit, delete, and see or change everyone's records.",
  fieldPermissions: "Whether users can see (Read) or change (Edit) each field.",
  setupAccess: "Apps, Visualforce pages, Apex classes, Einstein bots and other things users are allowed to use. Custom permissions have their own list.",
  tabs: "How each tab is set for users: shown, available but hidden by default, or hidden. Hidden tabs are listed but are not counted as something people get.",
  components: "The permission sets this group is built from, and anything its muting permission set removes.",
};

/** The permission sets (API names) that give a row, and the rights each gives: what the "Comes from" filter matches. */
function fromSets(from) {
  const sets = from?.sets || [];
  return { fromSets: sets.map((x) => x.api), fromRights: Object.fromEntries(sets.map((x) => [x.api, x.rights])) };
}

/** Rewrite one row of the shared row builders as a row of one group. */
function oneRow(r, s, section) {
  const out = {
    key: r.key,
    label: r.label,
    group: r.group || "",
    status: "same", // lets the shared filters and sorting treat every row the same way; it is never shown
    a: r.a,
    sub: r.aSub || "",
    fromText: r.aFrom?.text || "",
    fromShort: r.aFrom?.short || "",
    fromUnknown: !!r.aFrom?.unknown,
    fromFold: r.aFrom?.fold || null,
    ...fromSets(r.aFrom),
  };
  if (r.highRisk) out.highRisk = true;
  if (r.description) out.description = r.description;
  if (r.kind) out.kind = r.kind;
  if (r.part) out.part = r.part;
  if (section === "tabs") out.given = r.rawA !== "Hidden";
  if (r.part === "muted") {
    out.legacy = !!r.legacy;
    // What muting takes away is given by a permission set in the group: say which one.
    const from = r.area ? comesFrom(s, r.area, r.sKey || r.key, r.rights) : null;
    if (from) Object.assign(out, { fromText: from.text, fromShort: from.short, fromUnknown: from.unknown, fromFold: from.fold || null, ...fromSets(from) });
  }
  if (section === "tabs" && !out.given) Object.assign(out, { fromText: "", fromShort: "", fromUnknown: false, fromFold: null, fromSets: [], fromRights: {} }); // nothing is given, so nothing comes from anywhere
  return out;
}

/**
 * One group as the page, the report and the files show it.
 * { snapshot, name, sections (rows per list), counts, sourcesState, notes, sets, mutingSet }
 */
export function oneGroup(s) {
  const kind = kindOf(s);
  const W = kindWords(kind);
  const cmp = compareSnapshots(s, { ...EMPTY, ...(kind === "group" ? {} : { kind }) });
  const sections = {};
  for (const k of oneAreasOf(kind)) {
    const rows = cmp.sections[k] || [];
    sections[k] = (k === "components" ? rows.filter((r) => r.part === "muted" || r.group !== "Muting permission set") : rows).map((r) => oneRow(r, s, k));
  }
  const rowsOf = (k, f = () => true) => (sections[k] || []).filter(f).length;
  const counts = {
    userPermissions: rowsOf("userPermissions"),
    customPermissions: rowsOf("customPermissions"),
    objectPermissions: rowsOf("objectPermissions"),
    fieldPermissions: rowsOf("fieldPermissions"),
    setupAccess: rowsOf("setupAccess"),
    tabs: rowsOf("tabs", (r) => r.given), // hidden tabs are listed but are not something people get
    tabsHidden: rowsOf("tabs", (r) => !r.given),
    sets: rowsOf("components", (r) => r.part === "sets"),
    muted: rowsOf("components", (r) => r.part === "muted"),
  };
  const name = s.psg.label || s.psg.developerName || `This ${W.one}`;
  const mutingSet = s.muting ? s.muting.label || s.muting.name || null : null;
  return { kind, snapshot: s, name, sections, counts, mutingSet, notes: oneNotes(s), sourcesState: sourcesState(s) };
}

/** The notes for one group: { level: "warn" | "info", text }. Same causes as the notes of a comparison, without a group name in front. */
export function oneNotes(s) {
  const out = [];
  const kind = kindOf(s);
  const W = kindWords(kind);
  const push = (level, text) => out.push({ level, text });
  const st = s.psg?.status;
  if (isGroupKind(kind) && st !== "Updated") {
    if (typeof st === "string" && st.trim()) push("warn", `Salesforce has not finished updating this group (status: ${st.trim()}), so what is shown may be out of date. In Setup, open the group, wait for its status to say Updated, then read it again.`);
    else push("warn", "The saved file does not say whether Salesforce had finished updating this group, so what is shown may be out of date. To be sure, read the group again from its org.");
  }
  if (versionNumber(s) === null) {
    push("warn", `This saved file was made by an earlier copy of this tool, which did not see the newest Salesforce permissions, so some access may be missing. To fix this, read the ${W.one} again from its org and save its file again.`);
  }
  if (kind === "profile") push("info", PROFILE_NOT_COMPARED);
  for (const w of realWarnings(s)) push("warn", `${w}${/^Could not/.test(w) ? " These results may be incomplete. Try again." : ""}`);
  for (const n of unnamedNotes("same", [[s, ""]])) push(n.level, n.text);
  const n = s.muting?.effective?.nothingToTake;
  if (n) push("info", `The muting permission set has ${plural(n, "more item")}, but ${n === 1 ? "it removes" : "they remove"} nothing, so ${n === 1 ? "it is" : "they are"} not listed.`);
  const src = sourcesNote(s);
  if (src) push("info", src);
  return out;
}

/** "a", "a and b", "a, b and c" is how most sentences here join; this one keeps the comma before the last item, as the summary sentence does. */
function joinList(items) {
  if (items.length <= 1) return items.join("");
  if (items.length === 2) return items[0].includes(" and ") ? `${items[0]}, and ${items[1]}` : `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
}

/**
 * The one sentence with the totals, for example
 * "People in this group get 12 system permissions, 3 custom permissions, access to 40 objects and 310 fields, 8 apps and other items, and 6 tabs."
 * Areas with none are left out; a group that gives nothing says so.
 */
export function oneSentence(one) {
  const c = one.counts;
  const W = kindWords(one.kind);
  const who = W.one === "group" ? "People in this group" : `People with this ${W.one}`;
  const parts = [];
  if (c.userPermissions) parts.push(plural(c.userPermissions, "system permission"));
  if (c.customPermissions) parts.push(plural(c.customPermissions, "custom permission"));
  if (c.objectPermissions || c.fieldPermissions) {
    const bits = [];
    if (c.objectPermissions) bits.push(plural(c.objectPermissions, "object"));
    if (c.fieldPermissions) bits.push(plural(c.fieldPermissions, "field"));
    parts.push(`access to ${bits.join(" and ")}`);
  }
  if (c.setupAccess) parts.push(c.setupAccess === 1 ? "1 app or other item" : `${num(c.setupAccess)} apps and other items`);
  if (c.tabs) parts.push(plural(c.tabs, "tab"));
  if (!parts.length) return `${who} get nothing from it: no system permissions, custom permissions, objects, fields, apps or tabs.`;
  return `${who} get ${joinList(parts)}.`;
}

const byPower = (x, y) => (y.powerful - x.powerful) || COLLATOR.compare(x.label, y.label);

/** The one panel row of an area: { key, part, title, count, items, more, narrow, label }. Each count equals the rows its click shows. */
export function oneAreaSummary(one, shown = 4) {
  const entry = (key, part, title, narrow, rows) => {
    const items = rows.map((r) => {
      const power = key === "userPermissions" ? !!r.highRisk : key === "objectPermissions" && ((r.a || []).includes("ViewAllRecords") || (r.a || []).includes("ModifyAllRecords"));
      const text = key === "fieldPermissions" ? `${r.group || ""} › ${r.label}` : key === "setupAccess" && r.group ? `${r.label} (${r.group})` : r.label;
      return { key: r.key, label: text, text, powerful: power };
    }).sort(byPower);
    return { key, part, title, count: rows.length, items: items.slice(0, shown).map(({ key: k, text, powerful }) => ({ key: k, text, powerful })), more: Math.max(0, items.length - shown), narrow };
  };
  const s = one.sections;
  const list = ONE_AREAS.filter((k) => k !== "components").map((k) =>
    entry(k, "", ONE_TITLES[k], k === "tabs" ? TABS_GIVEN : "", k === "tabs" ? s.tabs.filter((r) => r.given) : s[k]));
  if (!isGroupKind(one.kind)) return list;
  list.push(entry("components", "sets", "Permission sets in the group", NARROW_SETS, s.components.filter((r) => r.part === "sets")));
  if (one.counts.muted) list.push(entry("components", "muted", "Removed by muting", NARROW_MUTED, s.components.filter((r) => r.part === "muted")));
  return list;
}

/** Powerful access the group gives: { items, quiet }. Same words as the comparison uses (HIGH_RISK_DOES, View All and Modify All lines). */
export function onePowerful(one) {
  const items = [];
  const objs = one.sections.objectPermissions;
  const modify = objs.filter((r) => (r.a || []).includes("ModifyAllRecords"));
  const view = objs.filter((r) => (r.a || []).includes("ViewAllRecords") && !(r.a || []).includes("ModifyAllRecords"));
  const order = (list) => [...list].sort((x, y) => /__/.test(x.key) - /__/.test(y.key) || COLLATOR.compare(x.label, y.label)).map((r) => r.label);
  if (modify.length) {
    items.push({ kind: "objects", name: "Change every record", count: modify.length, objects: order(modify), link: { narrow: "ModifyAllRecords" },
      does: `Modify All on ${nameList(order(modify))}: people can change or delete every record of ${modify.length === 1 ? "this object" : "these objects"}, whatever the sharing rules say.` });
  }
  if (view.length) {
    items.push({ kind: "objects", name: "See every record", count: view.length, objects: order(view), link: { narrow: VIEW_ONLY },
      does: `View All on ${nameList(order(view))}: people can see every record of ${view.length === 1 ? "this object" : "these objects"}, whatever the sharing rules say.` });
  }
  for (const r of one.sections.userPermissions) {
    if (r.highRisk) items.push({ kind: "system", name: r.label, key: r.key, does: HIGH_RISK_DOES[r.key] || "", from: r.fromText });
  }
  return { items, quiet: items.length ? "" : `This ${kindWords(one.kind).one} gives no powerful access.` };
}

// ---------- the lists ----------

/** Does a row belong to the permission set `api`? A row whose source could not be told never does. A permission set's own row is that set. */
const givenBy = (r, api) => (r.part === "sets" ? r.key === api : (r.fromSets || []).includes(api));

/** The permission sets one can pick in the "Comes from" filter, [{ api, name }] (empty when the group has no Comes from). */
export function oneFromSets(one) {
  return one.sourcesState === "ok" ? setChoices(one.snapshot) : [];
}

/** The rows of one list under the search, narrowing and Powerful only, before the Comes from filter and the sort. */
function baseRows(one, section, f) {
  let rows = one.sections[section];
  if (section === "tabs" && f.narrow) rows = rows.filter((r) => (f.narrow === TABS_HIDDEN ? !r.given : r.given));
  return shownRows(rows, section, { show: "all", search: f.search || "", narrow: section === "tabs" ? "" : f.narrow || "", powerful: !!f.powerful }, null);
}

/**
 * The rows of one list as it shows them (search, narrowing, Powerful only, Comes from, sort). There is no Show choice: every row is something the group gives.
 * `f.from` is the API name of one permission set inside the group: only what that set gives. It is ignored when the group has no Comes from.
 */
export function oneShownRows(one, section, f = {}, sort = null) {
  let rows = one.sections[section];
  const from = one.sourcesState === "ok" ? f.from || "" : "";
  if (from) rows = rows.filter((r) => givenBy(r, from));
  if (section === "tabs" && f.narrow) rows = rows.filter((r) => (f.narrow === TABS_HIDDEN ? !r.given : r.given));
  return shownRows(rows, section, { show: "all", search: f.search || "", narrow: section === "tabs" ? "" : f.narrow || "", powerful: !!f.powerful }, sort);
}

/** The choices of a list's narrow select, counted under the search, Powerful only and Comes from: [{ value, label, count }]. */
export function oneNarrowOptions(one, section, f = {}) {
  const from = one.sourcesState === "ok" ? f.from || "" : "";
  const rowsIn = from ? one.sections[section].filter((r) => givenBy(r, from)) : one.sections[section];
  if (section === "tabs") {
    const words = searchWords(f.search);
    const rows = words.length ? filterRows(rowsIn, { section, show: "all", search: f.search }) : rowsIn;
    return [
      { value: TABS_GIVEN, label: "Shown or available", count: rows.filter((r) => r.given).length },
      { value: TABS_HIDDEN, label: "Hidden", count: rows.filter((r) => !r.given).length },
    ].filter((o) => o.count || o.value === f.narrow);
  }
  return narrowOptions(rowsIn, section, { show: "all", search: f.search || "", powerful: !!f.powerful, narrow: f.narrow || "" });
}

/**
 * The choices of the Comes from select for the open list: [{ value, label, count }], one per permission set inside the group,
 * each counted among the rows the list shows under the search, narrowing and Powerful only (the rows it would show if picked).
 */
export function oneFromOptions(one, section, f = {}) {
  const sets = oneFromSets(one);
  if (!sets.length) return [];
  const rows = baseRows(one, section, f);
  return sets.map((x) => ({ value: x.api, label: x.name, count: rows.filter((r) => givenBy(r, x.api)).length }));
}

/** The name shown for one permission set of the group (its API name when it is not one of them). */
export function oneFromName(one, api) {
  return oneFromSets(one).find((x) => x.api === api)?.name || api;
}

/** The number on a list's tab: the rows it shows when it is opened (Tabs: the ones people get). With a search, the matches; with a Comes from choice, only what that set gives. */
export function oneTabCount(one, key, search = "", from = "") {
  return oneShownRows(one, key, { search, from, narrow: key === "tabs" ? TABS_GIVEN : "" }).length;
}

// ---------- files ----------

const allows = (v, sub) => {
  if (v === true) return "Yes";
  const text = Array.isArray(v) ? v.map((f) => FLAG_LABELS[f] || f).join(", ") : v === null || v === undefined || v === false ? "" : String(v);
  return sub && text ? `${text} · ${sub}` : text;
};

/** The same lists as rows for CSV: a header, then one row per item. `onlySection` is one list "as shown" (`opts` as for `oneShownRows`); none is everything. */
export function oneToRows(one, onlySection = null, opts = {}) {
  const { sort = null, ...f } = opts;
  const shown = [];
  for (const k of oneAreasOf(one.kind)) {
    if (onlySection && k !== onlySection) continue;
    const rows = onlySection ? oneShownRows(one, k, f, sort) : one.sections[k];
    for (const r of rows) shown.push([k, r]);
  }
  const withFrom = one.sourcesState === "ok";
  const withDesc = shown.some(([, r]) => r.description);
  const withKind = shown.some(([, r]) => r.part === "muted"); // the kind of a removed item (an Apex class and a custom permission can share a name)
  // A list narrowed to one permission set says, for objects and fields, which rights that set gives.
  const pick = withFrom && onlySection && f.from ? f.from : "";
  const withPick = !!pick && (onlySection === "objectPermissions" || onlySection === "fieldPermissions");
  const rows = [["Area", "Type or object", "Item", "API name", "What it allows", ...(withFrom ? ["Comes from"] : []), ...(withPick ? [`Given by ${oneFromName(one, pick)}`] : []), ...(withDesc ? ["Description"] : []), ...(withKind ? ["Kind of item"] : [])]];
  for (const [k, r] of shown) {
    const muted = r.part === "muted";
    rows.push([
      ONE_TITLES[k],
      muted ? (r.legacy ? MUTED_LEGACY : MUTED_GROUP) : r.group || "",
      r.label,
      r.key,
      k === "components" && !muted ? allows("In this group", r.sub) : allows(r.a, muted && r.legacy ? "not confirmed, older saved file" : r.sub),
      ...(withFrom ? [r.fromText || ""] : []),
      ...(withPick ? [(r.fromRights?.[pick] || []).join(", ")] : []),
      ...(withDesc ? [r.description || ""] : []),
      ...(withKind ? [muted ? r.kind || "" : ""] : []),
    ]);
  }
  return rows;
}

// ---------- the report ----------

export const ONE_REPORT_TITLE = "Permission set group report";
export function oneReportWords(kind = "group") {
  if (isGroupKind(kind)) return { title: ONE_REPORT_TITLE, howTo: ONE_HOW_TO };
  const w = kindWords(kind);
  return {
    title: `${w.One} report`,
    howTo: [
      `Access is what a user with the ${w.one} ends up with from it.`,
      "Items are matched by their API names, which are shown under each item.",
      "Hidden tabs are listed as Hidden and are not counted as something people get.",
      "The report was made by reading the org. Nothing was changed.",
    ],
  };
}
export const ONE_HOW_TO = [
  "Access is what a user in the group ends up with: everything its permission sets allow, minus what its muting permission set removes.",
  "Items are matched by their API names, which are shown under each item.",
  "Comes from names the permission sets inside the group that give each item. It explains the lists and does not change them.",
  "Hidden tabs are listed as Hidden and are not counted as something people get.",
  "The report was made by reading the org. Nothing was changed.",
];

function whenText(iso, timeZone) {
  const d = new Date(iso);
  if (!iso || Number.isNaN(d.getTime())) return "Not recorded";
  const fmt = (tz) => new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone: tz }).format(d);
  try { return fmt(timeZone); } catch { return fmt("UTC"); }
}

/** The users line, shared by the page and the report. */
export function oneUsers(s) {
  const n = s.assignments;
  if (!n || typeof n.active !== "number") return "Not recorded";
  return `${num(n.active)} active ${n.active === 1 ? "user" : "users"} assigned (${typeof n.total === "number" ? num(n.total) : "?"} in total)`;
}

/** The permission sets inside the group, as [{ label, license }] (the muting permission set is named apart). */
export function oneSets(s) {
  return (s.components || []).filter((c) => !c.isMuting).map((c) => ({ label: String(c.label || c.name || "").replace(/\s+/g, " ").trim(), license: c.licence || "" }));
}

/**
 * Everything the report of one group says, as plain data (no DOM, no org host, no Ids). Built from the same functions the page uses.
 * `now` is when the report is made; `timeZone` an IANA zone for the dates (UTC when not given); `fromFile` says the group came from a saved file.
 */
export function oneReportModel(one, { now = new Date(), timeZone = "UTC", fromFile = false } = {}) {
  const s = one.snapshot;
  const d = now instanceof Date ? now : new Date(now);
  const from = one.sourcesState === "ok";
  const power = onePowerful(one);
  const summary = oneAreaSummary(one).map((a) => ({ title: a.title, count: a.count, items: a.items.map((i) => ({ text: i.text, powerful: !!i.powerful })), more: a.more }));
  const row = (k, r) => {
    const muted = r.part === "muted";
    return {
      type: k === "setupAccess" || muted ? (muted ? r.kind : r.group) : "",
      name: r.label,
      api: r.key || "",
      tag: k === "userPermissions" && r.highRisk ? "Powerful" : "",
      note: k === "userPermissions" && r.highRisk ? HIGH_RISK_DOES[r.key] || "" : r.description || "",
      allows: k === "components" && !muted ? allows("In the group", r.sub) : allows(r.a, muted && r.legacy ? "not confirmed, older saved file" : r.sub),
      from: r.fromText || "",
    };
  };
  const areas = oneAreasOf(one.kind).map((key) => {
    const all = one.sections[key];
    const out = { key, title: ONE_TITLES[key], count: all.length, parts: [] };
    if (!all.length) return out;
    if (key === "components") {
      const sets = all.filter((r) => r.part === "sets");
      const muted = all.filter((r) => r.part === "muted");
      if (sets.length) out.parts.push({ title: "Permission sets in the group", count: sets.length, intro: "Anyone in the group has everything these allow, minus what the muting permission set removes.", columns: ["name", "allows"], rows: sets.map((r) => row(key, r)) });
      if (muted.length) {
        const old = muted.some((r) => r.legacy);
        out.parts.push({ title: "Removed by muting", count: muted.length, columns: ["type", "name", "allows", ...(from ? ["from"] : [])],
          intro: `People in this group do not have these, even though a permission set in the group allows them.${old ? " For an older saved group file it is not known whether a permission set in the group really allowed them, so those items say \"not confirmed\"." : ""}`,
          rows: muted.map((r) => row(key, r)) });
      }
      return out;
    }
    const columns = [...(key === "setupAccess" ? ["type"] : []), "name", "allows", ...(from ? ["from"] : [])];
    let groups;
    if (key === "fieldPermissions") {
      groups = [];
      for (const r of all) {
        const g = r.group || "Other";
        if (!groups.length || groups.at(-1).name !== g) groups.push({ name: g, rows: [] });
        groups.at(-1).rows.push(row(key, r));
      }
      groups = groups.map((g) => ({ title: `${g.name}: ${num(g.rows.length)} ${g.rows.length === 1 ? "field" : "fields"}`, rows: g.rows }));
    } else {
      groups = [{ title: "", rows: all.map((r) => row(key, r)) }];
    }
    out.parts.push({ title: "", count: all.length, intro: key === "tabs" ? ONE_HELP.tabs : "", columns, groups });
    return out;
  });
  const total = areas.reduce((n, a) => n + a.count, 0);
  const notes = one.notes;
  return {
    kind: "one",
    thing: one.kind,
    words: { one: kindWords(one.kind).one, ones: kindWords(one.kind).ones, One: kindWords(one.kind).One },
    texts: pageTexts(one.kind),
    title: oneReportWords(one.kind).title,
    madeAt: whenText(d.toISOString(), timeZone),
    names: { a: one.name },
    group: {
      name: one.name,
      apiName: s.psg.developerName || "",
      description: s.psg.description || "",
      org: s.org ? s.org.name || "Name not recorded" : "Not recorded",
      orgKind: s.org && typeof s.org.isSandbox === "boolean" ? (s.org.isSandbox ? "Sandbox" : "Not a sandbox") : "",
      readAt: whenText(s.takenAt, timeZone),
      fromFile: !!fromFile,
      users: oneUsers(s),
      facts: isGroupKind(one.kind) ? [] : one.kind === "profile"
        ? [["User license", s.psg.userLicense || "Not recorded"], ["User type", s.psg.userType || "Not recorded"]]
        : [["License", s.psg.license || "None"]],
      status: !isGroupKind(one.kind) ? "" : s.psg.status === "Updated" ? "Up to date" : !(typeof s.psg.status === "string" && s.psg.status.trim()) ? "Not recorded in the saved file" : `Not up to date (${s.psg.status}). Salesforce may still be recalculating it, so the access shown could be out of date.`,
      sets: oneSets(s),
      muting: one.mutingSet,
    },
    warnings: notes.filter((n) => n.level === "warn").map((n) => n.text),
    notes: notes.filter((n) => n.level !== "warn").map((n) => n.text),
    sentence: oneSentence(one),
    summary,
    powerful: { items: power.items.map((i) => ({ name: i.name, does: i.does, objects: i.objects || null })), quiet: power.quiet },
    areas,
    total,
    howTo: oneReportWords(one.kind).howTo,
  };
}

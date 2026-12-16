// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// What the page can look at: permission set groups (the default), single permission sets, or profiles. Pure, no browser or network.
//
// Every word the page, the report and the files say about "the thing" comes from here, so a profile never reads as a "group".
// The snapshot's `kind` is "group" (or missing: files from before this existed), "permissionSet" or "profile".
// The snapshot keeps its `psg` part for all three: `developerName` is the API name that matches across orgs (a group's or
// permission set's Name with namespace, a profile's Profile.Name, never the generated Name of a profile's own permission set),
// `label` is the name people see.

export const KIND_IDS = ["group", "permissionSet", "profile"];

const WORDS = {
  group: { one: "group", ones: "groups", file: "group", filePrefix: "psg", choice: "Permission set groups" },
  permissionSet: { one: "permission set", ones: "permission sets", file: "permission set", filePrefix: "permission-set", choice: "Permission sets" },
  profile: { one: "profile", ones: "profiles", file: "profile", filePrefix: "profile", choice: "Profiles" },
};

/** The kind's name in a sentence that must be clear on any page: "permission set group", not "group". */
const fullName = (kind) => (kindOf(kind) === "group" ? "permission set group" : kindWords(kind).one);

const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/** The kind of a snapshot (or of a kind name): "group" unless it says "permissionSet" or "profile". */
export function kindOf(s) {
  const k = typeof s === "string" ? s : s?.kind;
  return k === "permissionSet" || k === "profile" ? k : "group";
}

/** The words for a kind: one, ones, One, Ones, file, filePrefix, choice. */
export function kindWords(kind) {
  const w = WORDS[kindOf(kind)];
  return { ...w, One: cap(w.one), Ones: cap(w.ones) };
}

/** The sentence said once, for profiles: what this page does not compare. */
export const PROFILE_NOT_COMPARED = "Profiles also have page layouts, record type assignments, default apps, login hours and login IP ranges. This page does not compare those.";

/** Does this kind have parts that only a group has (permission sets inside it, muting, Salesforce's update status)? */
export const isGroupKind = (kind) => kindOf(kind) === "group";

/** One realistic example name per kind and box (the first two match the demo samples). */
const EXAMPLES = {
  group: ["Sales Rep", "Sales Manager"],
  permissionSet: ["Quote Editor", "Quote Approver"],
  profile: ["Standard User", "Sales Lead"],
};

/** Every sentence the page itself says that depends on the kind. The page, its tests and the wording test all read this one place. */
export function pageTexts(kind) {
  const w = kindWords(kind);
  const k = kindOf(kind);
  const power = {
    group: "If the people in the group need it, there is nothing to do. If they don't, take it out of the group's permission sets, or mute it.",
    permissionSet: "If the people who have the permission set need it, there is nothing to do. If they don't, take it out of the permission set.",
    profile: "If the people with the profile need it, there is nothing to do. If they don't, take it out of the profile.",
  }[k];
  const lead = "This access lets people see or change a lot of data, or change how the org works.";
  return {
    choiceHead: "What do you want to look at?",
    stepOne: `Choose a ${k === "group" ? "permission set group" : w.one}`,
    stepTwo: `Compare two ${k === "group" ? "permission set groups" : w.ones}`,
    hintOne: k === "group"
      ? "Choose one group to see what it gives and which permission set gives each thing. Add a second group to compare the two."
      : `Choose one ${w.one} to see what it gives. Add a second ${w.one} to compare the two.`,
    labelA: `First ${w.one}`,
    labelB: `Second ${w.one} (optional, to compare)`,
    placeholderA: `Start typing a name, for example ${EXAMPLES[k][0]}`,
    placeholderB: `Start typing a name, for example ${EXAMPLES[k][1]}`,
    noMatch: `No ${w.one} matches that name.`,
    noneLoaded: `No ${w.ones} loaded yet.`,
    loading: `Loading the list of ${w.ones}…`,
    noneInOrg: `This org has no ${k === "group" ? "permission set groups" : w.ones}, or your user cannot see them.`,
    chooseFirst: `Choose a ${w.one} first.`,
    big: `Large ${w.ones} can take 10 seconds or more.`,
    filesSummary: `Use a saved file instead (for example, a ${w.one} from another org)`,
    fileA: `Saved ${w.file} file for the first ${w.one}`,
    fileB: `Saved ${w.file} file for the second ${w.one} (optional)`,
    notAFile: (name) => `${name} is not a ${w.file} file saved by this tool. Pick a file made with Download → Save … to a file.`,
    noOrg: `No org connected. Open this page from the Salesforce Capability Pack button on a Salesforce tab, or compare two saved ${w.file} files.`,
    listFail: (msg) => `Connected, but could not read the list of ${k === "group" ? "permission set groups" : w.ones}: ${msg}.`,
    extraTitle: `What each ${w.one} has extra`,
    extraHint: `What one ${w.one} gives that the other does not. Click a box to see the list.`,
    riskTitle: `Powerful access that only one ${w.one} has`,
    riskHint: `${lead} ${power}`,
    onePowerTitle: `Powerful access this ${w.one} gives`,
    onePowerHint: `${lead} ${power}`,
    oneGivesTitle: `What this ${w.one} gives`,
    oneGivesCol: `What this ${w.one} gives`,
    compareMore: `Compare with another ${w.one}`,
    saveA: `Save first ${w.one} to a file`,
    saveB: `Save second ${w.one} to a file`,
    saveNamed: (name) => `Save ${name} to a file`,
    menuNoteOne: `Covers everything this ${w.one} gives, whatever filters are on below.`,
    emptyOne: `This ${w.one} gives nothing in this list.`,
    emptyCmp: (n) => `No differences: all ${n} items are the same in both ${w.ones}. Choose “Everything” under Show to see them.`,
    notFound: `This ${w.one} could not be found. It may have been deleted. Reload the page and pick it again.`,
    versionFix: `Reload the page, then read this ${w.one} again.`,
    sameNote: `You picked the same ${w.one} on both sides, so there is nothing to compare. Pick a different ${w.one} on one side.`,
    kindClash: (fileKind, otherKind) => `This file is a saved ${fullName(fileKind)}, but the other side is a ${fullName(otherKind)}. Compare two of the same kind.`,
    steps: k === "group"
      ? null
      : [[`Reading the ${w.one}`, `reading the ${w.one}`], ["Reading permissions", "reading its permissions"], ["Putting it together", `comparing the two ${w.ones}`]],
  };
}

const sameLabel = (t) => String(t || "").trim().toLowerCase();

/** The labels that two or more rows of a picker list share (lower case, to compare). */
export function duplicateLabels(list) {
  const seen = new Map();
  for (const p of list) seen.set(sameLabel(p.label), (seen.get(sameLabel(p.label)) || 0) + 1);
  return new Set([...seen].filter(([, n]) => n > 1).map(([k]) => k));
}

/**
 * The grey line under each name in the picker. A group or permission set shows its API name (and license): that is unique, so
 * two rows with one label differ. A profile shows its license; when two or more profiles share a name (Profile.Name is not unique),
 * those rows also say when they were created and how their description starts, and as a last resort the end of the Id.
 * Rows whose name is not shared stay as they were.
 */
export function decorateList(list, kind) {
  const dup = duplicateLabels(list);
  if (kindOf(kind) !== "profile") return list.map((p) => ({ ...p, extra: [p.developerName, p.sub].filter(Boolean).join(" · ") }));
  const rows = list.map((p) => {
    const bits = [p.sub || ""];
    if (dup.has(sameLabel(p.label))) {
      const d = String(p.description || "");
      bits.push(p.created ? `created ${p.created}` : "", d ? (d.length > 40 ? `${d.slice(0, 40).trim()}…` : d) : "");
    }
    return { ...p, extra: bits.filter(Boolean).join(" · ") };
  });
  // Still the same text on two rows with one name (same day, no description): the end of the Id is the last resort.
  const count = new Map();
  for (const r of rows) if (dup.has(sameLabel(r.label))) count.set(`${sameLabel(r.label)}|${r.extra}`, (count.get(`${sameLabel(r.label)}|${r.extra}`) || 0) + 1);
  return rows.map((r) => (count.get(`${sameLabel(r.label)}|${r.extra}`) > 1 ? { ...r, extra: [r.extra, `Id ending ${String(r.id || "").slice(-6)}`].filter(Boolean).join(" · ") } : r));
}

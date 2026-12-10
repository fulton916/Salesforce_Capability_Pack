// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Pure logic for "Where does a user get this permission?". No browser, no network.
//
// `analyze(facts, spec)` takes what the reader found (see who-grants-read.js, schema "sf-who-grants/1") and the
// permission the person asked about, and returns the answer in plain words: every place that gives it, what
// muting took away, what only counts after activation, what is no longer active, and what could not be checked.
// Facts hold every level of one object (or field), so changing the level needs no new read.


import {
  collect, andList, pick, kindWord, expiryWords, expiryLine, whyText, levelLabel, permissionWords, systemApiShort, fieldApiShort, ENDED_NOTE, NOT_CHECKED_NOTE,
} from "../../shared/permission-logic.js";

// The pick lists, Setup links, rules and words live in shared/permission-logic.js (the "Who has this permission?" tool uses them too).
// They are re-exported here so this tool's own tests and page keep one import.
export {
  OBJECT_LEVELS, FIELD_LEVELS, KIND_CHOICES, NOT_CHECKED_NOTE, ENDED_NOTE, UNLISTED_FIELD_HINT, systemItems, objectItems, mergeObjectList, noObjectPermissionsNote,
  fieldItems, systemApiShort, fieldApiShort, matchItems, setupUrl, levelLabel, permissionWords, dateWords, expiryWords, andList, whenStamp,
  PlainError, errorWords, SessionLookupError, connectErrorWords, notPassedText, copyWithFallback,
} from "../../shared/permission-logic.js";

export const FACTS_SCHEMA = "sf-who-grants/1";


const places = (n) => `${n} place${n === 1 ? "" : "s"}`;


// ---------- the answer ----------

// ---------- errors ----------


function joinNames(items) {
  const names = items.map((i) => (i.unnamed ? i.label.charAt(0).toLowerCase() + i.label.slice(1) : `${i.kindWord.toLowerCase()} "${i.label}"`));
  if (names.length > 3) return `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`;
  if (names.length < 2) return names.join("");
  return andList(names);
}

/** The object access a field needs (Read, or Edit for Edit on the field), or null for other kinds. */
function objectAccessFor(facts, spec) {
  if (spec.kind !== "field") return null;
  const level = spec.level === "edit" ? "edit" : "read";
  const needed = { kind: "object", object: spec.object, objectLabel: spec.objectLabel, level };
  const c = collect(facts, needed);
  const from = [...c.gives, ...c.implied];
  const obj = spec.objectLabel || spec.object;
  const word = level === "edit" ? "Edit" : "Read";
  // Some objects (for example Task and Event) have fields that field permissions control but no object permissions at all.
  if (facts.objectPermissionsApply === false && !from.length) {
    return { level, has: null, notControlled: true, text: `Access to ${obj} is not set by object permissions, so it is not checked here.`, from: [] };
  }
  // A read that failed could be the one that holds the object access, so "no Read" is only said when everything needed was read.
  const blocked = (facts.problems || []).some((p) => p && p.blocks);
  let has = from.length ? true : c.notSure.length || blocked || facts.objectPermissionsApply === null ? null : false;
  let text;
  if (has === true) text = `${word} on ${obj}: yes, from ${joinNames(from)}. ${level === "edit" ? "Edit on a field only works with Edit on its object." : "Field access only works with Read on its object."}`;
  else if (has === false) {
    // Say why, when the object access exists but does not count right now.
    const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
    const parts = [];
    if (c.activation.length) parts.push(`${joinNames(c.activation)} ${pick(c.activation.length, "gives", "give")} it only after session activation.`);
    if (c.muted.length) parts.push(`${joinNames(c.muted)} would give it, but muting removes it.`);
    if (c.notActive.length) parts.push(`${joinNames(c.notActive)} would give it, but ${pick(c.notActive.length, "the assignment has", "the assignments have")} ended or ${pick(c.notActive.length, "is", "are")} not active.`);
    if (c.activation.length) text = `${word} on ${obj}: not right now; ${parts.join(" ")}`;
    else if (parts.length) text = `${word} on ${obj}: no. ${parts.map(cap).join(" ")}`;
    else text = `${word} on ${obj}: no. ${level === "edit" ? "Edit on a field also needs Edit on its object" : "Field access only works with Read on its object"}, so this field access does not work for this user.`;
  }
  else text = `${word} on ${obj}: could not be checked.`;
  return { level, has, text, from: from.map((f) => ({ kindWord: f.kindWord, label: f.label })) };
}

/** Turn the reader's facts and the chosen permission into the answer. Pure. */
export function analyze(facts, spec) {
  const name = facts.user?.name || "This user";
  const perm = permissionWords(spec);
  const problems = (facts.problems || []).filter(Boolean);
  const blocking = problems.filter((p) => p.blocks);
  const c = collect(facts, spec);
  const objectAccess = objectAccessFor(facts, spec);

  const n = c.gives.length + c.implied.length;
  const unsure = blocking.length > 0 || c.notSure.length > 0;
  // Failed reads first; a source is left out of the headline when a failed read already explains it (it stays in the cards and the copied text).
  const sourceReasons = c.notSure.filter((x) => !blocking.length || x.own).map((x) => x.short).filter(Boolean);
  const allReasons = [...new Set([...blocking.map((p) => p.short || p.text.replace(/\.$/, "")), ...sourceReasons])];
  const reasons = allReasons.length > 3 ? [...allReasons.slice(0, 3), `and ${allReasons.length - 3} more`] : allReasons;
  let answer;
  let headline;
  // Hedges for a Yes: the only source is a group still being recalculated, or whether a source is session-based was not read.
  const sources = [...c.gives, ...c.implied];
  const hedges = [];
  if (sources.length === 1 && sources[0].recalc) hedges.push(`The group "${sources[0].label}" is still being recalculated, so this may change.`);
  if (c.unknownActivation.length) hedges.push((c.unknownActivation.length === 1
    ? `We could not check whether ${joinNames(c.unknownActivation)} is session-based; if it is, it only counts after the person activates it.`
    : `We could not check whether ${joinNames(c.unknownActivation)} are session-based; if they are, they only count after the person activates them.`));
  const more = unsure ? " Some access could not be checked, so there may be more." : "";

  const lvlWord = objectAccess ? (objectAccess.level === "edit" ? "Edit" : "Read") : "";
  if (n > 0 && objectAccess && objectAccess.has === false) {
    answer = "notWorking";
    headline = `No. ${name} is given ${perm} in ${places(n)}, but has no ${lvlWord} on ${spec.objectLabel || spec.object}, so it does not work.${more}`;
  } else if (n > 0 && objectAccess && objectAccess.has === null && !objectAccess.notControlled) {
    answer = "yes";
    headline = `Yes. ${name} gets ${perm} from ${places(n)}, but whether they have ${lvlWord} on ${spec.objectLabel || spec.object} could not be checked.${hedges.map((h) => ` ${h}`).join("")}${more}`;
  } else if (n > 0) {
    answer = "yes";
    headline = `Yes. ${name} gets ${perm} from ${places(n)}.${hedges.map((h) => ` ${h}`).join("")}${more}`;
  } else if (unsure) {
    // Something needed could not be read: never a "No", whatever else is known (a muted group, an ended assignment ...).
    answer = "unsure";
    const known = c.muted.length
      ? ` What we do know: ${c.muted.length === 1 ? `the group "${c.muted[0].label}" would give it, but its muting permission set removes it` : `${c.muted.length} groups would give it, but their muting permission sets remove it`}.`
      : "";
    headline = `Not sure. We could not check everything, so we cannot say whether ${name} gets ${perm}: ${reasons.join("; ")}.${known}`;
  } else if (c.muted.length) {
    answer = "muted";
    const one = c.muted.length === 1;
    const who = one ? `the group "${c.muted[0].label}"` : `${c.muted.length} groups`;
    headline = `No. ${name} does not get ${perm}: ${who} would give it, but ${one ? "its muting permission set removes" : "their muting permission sets remove"} it.`;
  } else if (c.notPassed.length) {
    answer = "no";
    headline = `No. ${name} does not get ${perm}: ${c.notPassed.length === 1 ? `the group "${c.notPassed[0].label}" has it inside but does not pass it on` : `${c.notPassed.length} groups have it inside but do not pass it on`}.`;
  } else if (c.activation.length) {
    answer = "no";
    headline = `No. ${name} does not get ${perm} right now: it is in a session-based ${c.activation.length === 1 ? "assignment" : "assignments"} that ${c.activation.length === 1 ? "has" : "have"} to be activated first.`;
  } else if (c.notActive.length) {
    answer = "no";
    headline = c.notActive.length === 1
      ? `No. ${name} does not get ${perm}: the only assignment that included it has ended or is not active.`
      : `No. ${name} does not get ${perm}: the ${c.notActive.length} assignments that included it have ended or are not active.`;
  } else {
    answer = "no";
    headline = `No. ${name} does not get ${perm}: not given anywhere.`;
  }

  const notes = [...new Set([...c.notes, ...hedges.slice(sources.length === 1 && sources[0].recalc ? 1 : 0), ...(facts.notes || [])])];
  if (facts.objectPermissionsApply === false && spec.kind === "object") notes.push(`${spec.objectLabel || spec.object} is not controlled by object permissions, so no permission set or profile lists it. Its access is set another way (for example by the record it belongs to).`);
  for (const p of problems) notes.push(p.text);
  if (answer !== "yes") notes.push(ENDED_NOTE);
  notes.push(NOT_CHECKED_NOTE);

  return {
    answer, headline, places: n, spec,
    user: facts.user || {},
    inactiveUser: facts.user?.isActive === false,
    inactiveNote: facts.user?.isActive === false ? `${name} is an inactive user. They cannot log in, so nothing here applies right now.` : "",
    gives: c.gives, implied: c.implied, muted: c.muted, activation: c.activation, notActive: c.notActive, notPassed: c.notPassed, notSure: c.notSure,
    objectAccess, notes, problems,
  };
}

// ---------- what the page and the copied text show ----------

const LINK_WORDS = { profile: "profile", set: "permission set", group: "permission set group", muting: "muting permission set" };
const LINK_CAPTION = { profile: "Profile", set: "Permission set", group: "Permission set group", muting: "Muting permission set" };

/** One link description for a named thing, or null (unnamed, no Id, unknown kind): {kind, id, groupId, own, caption, text, label}. `text` is what the link says; `label` is the accessible name (it starts with `text`); the page adds the address. */
function linkOf(t) {
  if (!t || t.unnamed || !t.id || !LINK_WORDS[t.kind]) return null;
  const muting = t.kind === "muting"; // a muting set has no page of its own: its group's page opens
  const text = muting ? "Open the group in Setup" : "Open in Setup";
  const label = muting ? `${text}: the permission set group that holds the muting permission set ${t.label}` : `${text}: ${LINK_WORDS[t.kind]} ${t.label}`;
  return { kind: t.kind, id: t.id, groupId: t.groupId || null, own: t.own === true, caption: `${LINK_CAPTION[t.kind]} "${t.label}"`, text, label };
}

/** One link description per named thing (no repeats). */
function linksOf(things) {
  const seen = new Set();
  const out = [];
  for (const t of things) {
    const l = linkOf(t);
    if (!l) continue;
    const key = `${l.kind}:${l.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(l);
  }
  return out;
}

const viaText = (via) => andList(via.map((v) => `"${v.label}"`));

/**
 * The sections in the order they are shown. Each item has a title, a small API name and `lines` (plain sentences: what the copied text uses).
 * For the page an item also has `body`: the same facts in order, as a sentence (string) or a named list `{label, items: [{text, link}]}`
 * (each permission set or muting set named once, with its "Open in Setup" link when it has one), and `links` (the card's own link first). Pure.
 */
export function sectionsOf(r, opts = {}) {
  const tz = opts.timeZone;
  const out = [];
  const title = (x) => (x.unnamed ? x.label : `${x.kindWord}: ${x.label}`); // an unnamed set is a sentence, not a name
  // The things a card names, as data for "Open in Setup" links (the page adds the host; no Ids or links go into the copied text).
  const links = (x, more = []) => linksOf([{ ...x, own: true }, ...more.map((m) => ({ ...m, own: false }))]);
  const list = (label, things) => ({ label, items: things.map((t) => ({ text: `"${t.label}"`, link: linkOf({ ...t, own: false }) })) });
  /** A card: `add(copySentence, pageEntry)` adds to the copied lines and to the page's body (the page entry defaults to the sentence; null leaves it out of the page). */
  const card = (x, more = []) => {
    const lines = [];
    const body = [];
    const add = (sentence, entry) => {
      if (sentence) lines.push(sentence);
      const e = entry === undefined ? sentence : entry;
      if (e) body.push(e);
    };
    return { add, build: () => ({ title: title(x), apiName: x.apiName, lines, body, links: links(x, more) }) };
  };

  if (r.gives.length) {
    out.push({
      key: "gives", title: "Gives it",
      items: r.gives.map((x) => {
        const c = card(x, x.via);
        if (x.kind === "profile") c.add("The user's profile.");
        else if (x.kind === "set") c.add("Assigned directly.");
        else if (x.via.length) c.add(`Through ${x.via.length === 1 ? "this permission set" : "these permission sets"} inside the group: ${viaText(x.via)}.`, list("Given inside the group by:", x.via));
        else c.add(x.viaUnreadable ? "The group gives it. We could not read the permission sets inside, so we cannot tell which one." : "The group gives it, but we could not tell which permission set inside.");
        if (x.alsoImplied?.length) c.add(`It is also covered by ${andList(x.alsoImplied.map((t) => `"${t}"`))}, which it includes.`);
        c.add(expiryLine(x, tz));
        return c.build();
      }),
    });
  }
  if (r.implied.length) {
    out.push({
      key: "implied", title: "Also covers it", hint: "These do not list it, but another permission they include covers it. They count as giving it.",
      items: r.implied.map((x) => {
        const c = card(x, x.via);
        c.add(`Covered by ${x.reasons.join(" and ")}.`);
        if (x.kind === "group" && x.via.length) c.add(`That permission is in ${x.via.length === 1 ? "this permission set" : "these permission sets"} inside the group: ${viaText(x.via)}.`, list("Held inside the group by:", x.via));
        if (x.kind === "set") c.add("Assigned directly.");
        c.add(expiryLine(x, tz));
        return c.build();
      }),
    });
  }
  if (r.muted.length) {
    out.push({
      key: "muted", title: "Removed by muting", hint: r.answer === "unsure"
        ? "These would give it, but a muting permission set takes it away. They do not count, but something else might give it."
        : "These would give it, but a muting permission set takes it away. They do not count.",
      items: r.muted.map((x) => {
        const c = card(x, [...x.sets, ...x.mutingSets]);
        c.add(`${x.sets.length === 1 ? "This permission set inside the group gives it" : "These permission sets inside the group give it"}: ${viaText(x.sets)}.`, list("Given inside the group by:", x.sets));
        c.add(`${x.mutingSets.length === 1 ? "This muting permission set takes it away" : "These muting permission sets take it away"}: ${viaText(x.mutingSets)}.`, list("Taken away by:", x.mutingSets));
        return c.build();
      }),
    });
  }
  if (r.notPassed.length) {
    out.push({
      key: "notPassed", title: "In a group but not passed on", hint: "The permission set inside has it, but the group's combined permissions do not. They do not count.",
      items: r.notPassed.map((x) => {
        const c = card(x, x.sets);
        c.add(x.text, x.pageText || x.text);
        c.add(null, list("Held inside the group by:", x.sets));
        return c.build();
      }),
    });
  }
  if (r.activation.length) {
    out.push({
      key: "activation", title: "Needs session activation", hint: "Session-based: it only counts after the person activates it in their session. Not counted as giving it.",
      items: r.activation.map((x) => {
        const c = card(x, x.via);
        if (x.kind === "group") {
          if (x.via.length) c.add(`Contains it through: ${viaText(x.via)}.`, list("Contained in the group by:", x.via));
          else c.add("The group contains it.");
        } else if (x.direct) c.add("Assigned directly.");
        return c.build();
      }),
    });
  }
  if (r.notActive.length) {
    out.push({
      key: "notActive", title: "Not active", hint: "These contain it, but the assignment has ended or is not active. They do not count.",
      items: r.notActive.map((x) => {
        const c = card(x, x.via);
        c.add(whyText(x.why, tz));
        if (x.kind === "group" && x.via.length) c.add(`Contains it through: ${viaText(x.via)}.`, list("Contained in the group by:", x.via));
        return c.build();
      }),
    });
  }
  if (r.notSure.length) {
    out.push({
      key: "notSure", title: "Could not be checked", hint: "The answer above may change once these are known.",
      items: r.notSure.map((x) => { const c = card(x); c.add(x.text); return c.build(); }),
    });
  }
  return out;
}

/** The plain text for a ticket. `ctx` = {orgName, when (a ready-made date and time with its time zone), timeZone (IANA, for expiry dates; the browser's when omitted)}. */
export function copyText(r, ctx = {}) {
  const lines = [];
  const u = r.user || {};
  lines.push("Where does a user get this permission?");
  if (ctx.orgName) lines.push(`Org: ${ctx.orgName}`);
  lines.push(`User: ${u.name || ""}${u.username ? ` (${u.username})` : ""}${r.inactiveUser ? " - inactive" : ""}`);
  const s = r.spec;
  if (s.kind === "system") lines.push(`Permission: ${s.label || s.api} (system permission, API name ${systemApiShort(s.api)})`);
  else if (s.kind === "object") lines.push(`Permission: ${levelLabel(s)} on ${s.objectLabel || s.object} (object, API name ${s.object})`);
  else lines.push(`Permission: ${levelLabel(s)} on the field ${s.fieldLabel || s.field} of ${s.objectLabel || s.object} (API name ${fieldApiShort(s.field, s.object)})`);
  if (ctx.when) lines.push(`Checked: ${ctx.when}`);
  lines.push("", r.headline);
  if (r.inactiveNote) lines.push(r.inactiveNote);
  for (const sec of sectionsOf(r, { timeZone: ctx.timeZone })) {
    lines.push("", `${sec.title.toUpperCase()}${sec.hint ? ` (${sec.hint})` : ""}`);
    for (const it of sec.items) {
      lines.push(`- ${it.title}${it.apiName ? ` [${it.apiName}]` : ""}`);
      for (const l of it.lines) lines.push(`    ${l}`);
    }
  }
  if (r.objectAccess) lines.push("", "OBJECT ACCESS", `- ${r.objectAccess.text}`);
  if (r.notes.length) {
    lines.push("", "NOTES");
    for (const n of r.notes) lines.push(`- ${n}`);
  }
  return lines.join("\n");
}

// ---------- demo: facts from a made-up org ----------

const flagsOf = (o, keys) => Object.fromEntries(keys.map((k) => [k, o?.[k] === true]));

/**
 * Demo mode only. Builds the same facts the reader returns, for any permission, from a small made-up org
 * (samples/who_grants_demo.json): `model.sets` (each with `sys`, `obj` and `fld` flags), `model.groups`, and per user `units`.
 * Anything the model does not list is "off".
 */
export function factsFromModel(model, userId, spec) {
  const u = (model.users || []).find((x) => x.id === userId);
  if (!u) throw new Error("This demo user was not found.");
  const sets = {};
  for (const [key, s] of Object.entries(model.sets || {})) {
    const sys = s.sys || {};
    sets[key] = {
      id: key, kind: s.kind || "set", label: s.label, apiName: s.apiName || "",
      sys: { target: spec.kind === "system" ? sys[spec.api] === true : undefined, viewAllData: sys.PermissionsViewAllData === true, modifyAllData: sys.PermissionsModifyAllData === true, viewAllFieldsGlobal: sys.PermissionsViewAllFieldsGlobal === true },
      obj: spec.kind === "system" ? null : { ...flagsOf(s.obj?.[spec.object], ["read", "create", "edit", "delete", "viewAll", "modifyAll", "viewAllFields"]) },
      fld: spec.kind === "field" ? flagsOf(s.fld?.[spec.field], ["read", "edit"]) : null,
    };
  }
  const groups = {};
  for (const [key, g] of Object.entries(model.groups || {})) {
    groups[key] = { id: key, label: g.label, apiName: g.apiName || "", status: g.status || "Updated", aggregateId15: g.aggregate, componentsRead: g.componentsRead !== false, components: g.components || [], muting: g.muting || [] };
  }
  const units = (u.units || []).map((x) => {
    if (x.kind === "group") {
      const g = groups[x.ref];
      return { kind: "group", label: g.label, apiName: g.apiName, groupId: x.ref, status: x.status || "active", expires: x.expires || null, sessionBased: x.status === "needsActivation" };
    }
    const s = sets[x.ref];
    return { kind: x.kind, label: s.label, apiName: x.kind === "profile" ? "" : s.apiName, setId15: x.ref, status: x.status || "active", expires: x.expires || null, sessionBased: x.status === "needsActivation" };
  });
  return {
    schema: FACTS_SCHEMA, readAt: model.readAt || "2026-11-23T12:00:00Z", apiVersion: "demo",
    user: { id: u.id, name: u.name, username: u.username, isActive: u.isActive !== false, profile: u.profile || "" },
    spec: { kind: spec.kind, api: spec.api, object: spec.object, field: spec.field },
    units, sets, groups, problems: [], notes: [], objectPermissionsApply: !(model.noObjectPermissions || []).includes(spec.object),
  };
}

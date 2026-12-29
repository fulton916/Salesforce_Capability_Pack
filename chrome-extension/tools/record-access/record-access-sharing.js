// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Which sharing rule?" for the record access page. Pure: no browser, no network.
//
// A sharing row whose cause is "Rule" does not say which rule made it. Here the object's sharing rules (read through the
// Metadata API by record-access-read.js, `parseSharingRules` below) are matched to the row: a rule fits when it shares WITH the
// row's group (same kind of group and the same API name of the role, group or territory, never an Id) at the row's access level.
// Then the rule's "from" side is checked against the record: an owner rule against the record's owner (role, role chain, group),
// a criteria rule against the record's own field values (the checking itself is shared/criteria.js). Anything that cannot be worked out is "maybe", never a fact.

import { checkCriteria, fieldLabelOf } from "../../shared/criteria.js";

const kid = (n, name) => (n ? n.children.find((c) => c.name === name) : null);
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const txt = (n) => (n ? n.text.trim() : "");

const SIDE_TYPES = {
  group: "Regular", role: "Role", roleAndSubordinates: "RoleAndSubordinates", roleAndSubordinatesInternal: "RoleAndSubordinatesInternal",
  territory: "Territory", territoryAndSubordinates: "TerritoryAndSubordinates", allInternalUsers: "Organization", queue: "Queue", guestUser: "GuestUserGroup",
};
const RULE_KINDS = { sharingCriteriaRules: "criteria", sharingOwnerRules: "owner", sharingTerritoryRules: "territory", sharingGuestRules: "guest" };
const OTHER_WORDS = { allCustomerPortalUsers: "all customer portal users", allPartnerUsers: "all partner users", managers: "managers", managerSubordinates: "managers and their subordinates" };

/** One side of a rule (sharedFrom or sharedTo): a list of {tag, type, name}; `type` is a share-row group type, or "other". */
function sides(node) {
  return (node ? node.children : []).map((c) => ({ tag: c.name, type: SIDE_TYPES[c.name] || "other", name: txt(c) }));
}

/** The `records` nodes of a SharingRules answer (from readMetadata) as plain rule objects:
 *  {kind: criteria|owner|territory|guest, devName, label, description, level, account: {case, contact, opportunity}|null,
 *   from: [], to: [], criteria: [{field, op, value}], booleanFilter}. */
export function parseSharingRules(recordNodes) {
  const out = [];
  for (const rec of recordNodes || []) {
    for (const n of rec.children) {
      const kind = RULE_KINDS[n.name];
      if (!kind) continue;
      const acc = kid(n, "accountSettings");
      out.push({
        kind, devName: txt(kid(n, "fullName")), label: txt(kid(n, "label")), description: txt(kid(n, "description")),
        level: txt(kid(n, "accessLevel")),
        account: acc ? { case: txt(kid(acc, "caseAccessLevel")), contact: txt(kid(acc, "contactAccessLevel")), opportunity: txt(kid(acc, "opportunityAccessLevel")) } : null,
        from: sides(kid(n, "sharedFrom")), to: sides(kid(n, "sharedTo")),
        criteria: kids(n, "criteriaItems").map((c) => ({ field: txt(kid(c, "field")), op: txt(kid(c, "operation")), value: txt(kid(c, "value")) })),
        booleanFilter: txt(kid(n, "booleanFilter")),
      });
    }
  }
  return out;
}

/** The distinct field names the criteria of these rules use (plain API names only). */
export function criteriaFields(rules) {
  const set = new Set();
  for (const r of rules || []) for (const c of r.criteria || []) if (/^[A-Za-z][A-Za-z0-9_]*$/.test(c.field)) set.add(c.field);
  return [...set];
}

/** The API names of the public groups the owner rules share from (their members are read to tell who is in them). */
export function fromGroupNames(rules) {
  const set = new Set();
  for (const r of rules || []) if (r.kind === "owner") for (const s of r.from) if (s.type === "Regular" && /^[A-Za-z][A-Za-z0-9_]*$/.test(s.name)) set.add(s.name);
  return [...set];
}


// ---------- the from side of an owner rule against the record's owner ----------

/** One side as words, for example "role 'UK Service' and the roles below it". `env.nameOf(type, apiName)` gives the label (or the API name). */
export function sideText(s, env) {
  const n = s.name ? env.nameOf(s.type, s.name) : "";
  switch (s.type) {
    case "Regular": return `public group '${n}'`;
    case "Queue": return `queue '${n}'`;
    case "Role": return `role '${n}'`;
    case "RoleAndSubordinates": return `role '${n}' and the roles below it`;
    case "RoleAndSubordinatesInternal": return `role '${n}' and the roles below it (internal users)`;
    case "Territory": return `territory '${n}'`;
    case "TerritoryAndSubordinates": return `territory '${n}' and the territories below it`;
    case "Organization": return "all internal users";
    case "GuestUserGroup": return `the guest user of site '${n}'`;
    default: return OTHER_WORDS[s.tag] || `${s.tag}${s.name ? ` '${s.name}'` : ""}`;
  }
}

function ownerInSide(s, env) {
  const o = env.owner;
  if (!o) return "maybe";
  const lc = (x) => String(x || "").toLowerCase();
  switch (s.type) {
    case "Role": case "RoleAndSubordinates": case "RoleAndSubordinatesInternal": {
      if (o.kind === "queue") return "no";
      if (!o.roleId) return "no";
      const chain = s.type === "Role" ? [o.roleId] : env.roleChain(o.roleId);
      const apis = chain.map((id) => env.roleApi(id));
      if (apis.includes(undefined) || apis.includes("")) return apis.some((a) => lc(a) === lc(s.name)) ? "yes" : "maybe"; // some role names unknown
      return apis.some((a) => lc(a) === lc(s.name)) ? "yes" : "no";
    }
    case "Queue":
      return o.kind === "queue" ? (o.groupDev ? (lc(o.groupDev) === lc(s.name) ? "yes" : "no") : "maybe") : "no";
    case "Regular": {
      const g = env.fromGroups?.[s.name];
      if (!g || o.kind !== "user") return o.kind === "queue" ? "maybe" : "maybe";
      if (g.members.some((m) => String(m.id).slice(0, 15) === String(o.id).slice(0, 15))) return "yes";
      return g.members.some((m) => m.isGroup) || g.capped ? "maybe" : "no"; // a group inside a group, or a long list, could hold the owner
    }
    case "Organization": return o.kind === "user" ? "yes" : "no";
    default: return "maybe"; // territories and the rest are not checked
  }
}

/** Is the owner inside the "from" side of this rule? {state: yes|no|maybe}. */
export function checkFromSide(rule, env) {
  const states = (rule.from || []).map((s) => ownerInSide(s, env));
  if (!states.length) return { state: "maybe" };
  return { state: states.includes("yes") ? "yes" : states.includes("maybe") ? "maybe" : "no" };
}

// ---------- which rules fit a share row ----------

const lcs = (x) => String(x || "").toLowerCase();
/** Sharing and guest rules do not share a record whose number is blank, for "less than" and "greater than" (seen live). Capitals count in the
 *  criteria on text fields (seen live for a Text field; Salesforce Help, "Sharing Rule Types"), and a value in double quotes is one value. */
const CRIT_OPTS = { blankNumberIsNo: true, textCase: true, quotedValues: true };

/** A territory named in a rule is written "<model DeveloperName>.<territory DeveloperName>"; the share row's group knows only the territory. */
export const terrBare = (name) => { const s = String(name || ""); const i = s.lastIndexOf("."); return i < 0 ? s : s.slice(i + 1); };
const terrModel = (name) => { const s = String(name || ""); const i = s.lastIndexOf("."); return i < 0 ? "" : s.slice(0, i); };

/** Does the side of a rule name this group (kind and API name; a territory by its own name, and by its model too when both are known)? */
function sideIsTarget(s, target) {
  if (s.type !== target.type) return false;
  if (s.type === "Organization") return true;
  if (/^Territory/.test(s.type)) {
    if (lcs(terrBare(s.name)) !== lcs(target.name)) return false;
    const m = terrModel(s.name);
    return !(m && target.model && lcs(m) !== lcs(target.model));
  }
  return lcs(s.name) === lcs(target.name);
}

/** Rules that share WITH this group at this level, each with what the record says about its "from" side.
 *  `target` = {type, name} (the row's group: its kind and the API name of its role, group or territory; name "" for all internal users).
 *  `level` = the row's access level text. `child` = null, or "case" / "opportunity" / "contact" for an account row.
 *  Returns {total, candidates: [{rule, state, text}], notChecked: [rule]}. */
export function matchRuleRow(rules, { target, level, child, env, ownerNoun }) {
  const candidates = [];
  const otherLevel = [];
  const notChecked = [];
  for (const rule of rules) {
    const guestTarget = target.type === "GuestUserGroup";
    // A guest rule can only make a guest user's row, so it is never matched, nor listed as "not checked", on another row.
    if (rule.kind === "guest" && !guestTarget) continue;
    const toOther = !guestTarget && rule.to.some((s) => s.type === "other");
    const toHere = rule.to.some((s) => sideIsTarget(s, target));
    if (!toHere) { if (toOther) notChecked.push(rule); continue; }
    const ruleLevel = child ? rule.account?.[child] : rule.level;
    let state = "maybe";
    let text = "";
    if (rule.kind === "criteria" || rule.kind === "guest") {
      const c = checkCriteria(rule, env.values, env.describe, CRIT_OPTS);
      const hidden = (env.unreadable || []).filter((f) => (rule.criteria || []).some((t) => lcs(t.field) === lcs(f)));
      state = c.state;
      text = c.state === "yes" ? `The ${env.recordWord} matches the rule's criteria (${c.words})`
        : c.state === "no" ? `The ${env.recordWord} does not match the rule's criteria (${c.words}${c.detail ? `; ${c.detail}` : ""})`
        : `The rule's criteria (${c.words}) could not all be checked against the ${env.recordWord}, so it may match`
          + (hidden.length ? `. You cannot read ${hidden.map((f) => `the field '${fieldLabelOf(f, env.describe)}'`).join(" or ")} (no field access, or a type of field that rules cannot be checked on), so the page cannot say whether the ${env.recordWord} matches it` : "");
    } else if (rule.kind === "owner") {
      state = checkFromSide(rule, env).state;
      const from = rule.from.map((s) => sideText(s, env)).join(" or ");
      const who = env.owner?.name ? `, ${env.owner.name},` : "";
      text = state === "yes" ? `The ${ownerNoun}${who} is in ${from}: this matches the rule`
        : state === "no" ? `The ${ownerNoun}${who} is not in ${from}: this does not match the rule`
        : `Whether the ${ownerNoun}${who} is in ${from} could not be checked, so it may match`;
    } else {
      text = "This kind of rule (by territory or for guests) was not checked against the record, so it may match";
    }
    if (lcs(ruleLevel) !== lcs(level)) { otherLevel.push({ rule, state, text, ruleLevel }); continue; }
    candidates.push({ rule, state, text });
  }
  return { total: rules.length, candidates, otherLevel, notChecked };
}

const LEVEL_WORDS = { read: "Read only", edit: "Read/Write", all: "Full Access" };
export const ruleLevelWords = (l) => LEVEL_WORDS[lcs(l)] || String(l || "access level not shown");

/** What a rule shares, from its "from" side, in words ("records owned by role 'X' and the roles below it"). */
export function fromText(rule, noun, env) {
  if (rule.kind === "owner") return `${noun} owned by ${rule.from.map((s) => sideText(s, env)).join(" or ") || "someone"}`;
  if (rule.kind === "territory") return `${noun} in ${rule.from.map((s) => sideText(s, env)).join(" or ") || "a territory"}`;
  if (rule.kind === "criteria" || rule.kind === "guest") {
    const c = checkCriteria(rule, {}, env.describe, CRIT_OPTS);
    return `${noun} where ${c.words}`;
  }
  return noun;
}

/** One plain sentence, only on the uncertain outcomes (several rules fit, none fits, the one rule says the record does not match). */
export const RULE_MAY_HAVE_CHANGED = "The rule or the record may have changed since this share was made, or Salesforce may still be updating its shares.";

// ---------- an unfinished sharing recalculation (read from the Setup Audit Trail) ----------

const RECALC_KINDS = {
  recalcSharingRuleStart: { family: "object", start: true }, recalcSharingRuleComplete: { family: "object", start: false },
  recalcSingleSharingRuleStart: { family: "rule", start: true }, recalcSingleSharingRuleComplete: { family: "rule", start: false },
};
export const RECALC_ACTIONS = Object.keys(RECALC_KINDS);
/** A Salesforce date-time as milliseconds (NaN when it is not one). */
export const stamp = (iso) => Date.parse(String(iso || "").replace(/([+-]\d\d)(\d\d)$/, "$1:$2"));

/** From Setup Audit Trail rows ({action, display, created}): the recalculations that started and have no completion yet.
 *  Key = all-rules or single-rule + the text after the first ": " in the display (the object label, or the rule's name).
 *  A start is open when no completion with the same key is dated the same second or later. Completions with no start are ignored.
 *  Returns [{kind: "object"|"rule", what, started}], oldest first. */
export function openRecalcs(rows) {
  const done = new Map(); // key -> latest completion time
  const starts = [];
  for (const r of rows || []) {
    const info = RECALC_KINDS[r?.action];
    const t = stamp(r?.created);
    if (!info || Number.isNaN(t)) continue;
    const disp = String(r.display || "");
    const i = disp.indexOf(": ");
    const what = i >= 0 ? disp.slice(i + 2).trim() : "";
    const key = `${info.family}|${what}`;
    const plain = !!what && (info.family === "object" ? /^Initiated sharing rule recalculation: /.test(disp) : /^Initiated .+ Rule recalculation: /i.test(disp));
    if (info.start) starts.push({ key, kind: info.family, what, plain, ruleObject: info.family === "rule" ? recalcRuleObject(disp) : "", started: r.created, t });
    else done.set(key, Math.max(done.get(key) ?? -Infinity, t));
  }
  const seen = new Set();
  const open = [];
  for (const s of starts.sort((a, b) => a.t - b.t)) {
    if ((done.get(s.key) ?? -Infinity) >= s.t || seen.has(s.key)) continue;
    seen.add(s.key);
    open.push({ kind: s.kind, what: s.what, plain: s.plain, ...(s.kind === "rule" ? { ruleObject: s.ruleObject } : {}), started: s.started });
  }
  return open;
}

/** The object label in "Initiated <Object> <Criteria|Owner|Territory> Rule recalculation: <rule>"; "" for the guest form or anything else. */
export function recalcRuleObject(display) {
  const m = /^Initiated (.+?) (?:Criteria|Owner|Territory) Rule recalculation: /i.exec(String(display || ""));
  return m ? m[1].trim() : "";
}

/** Keeps the open recalculations that concern the route: a whole-object one whose object is in `objectNames` (labels or API names),
 *  a single-rule one whose rule name is in `ruleNames` (labels or API names of the rules the route looked at) or whose own text
 *  names the route's object (`ruleObject`; a deleted or renamed rule is no longer read); case and spaces ignored.
 *  An entry the page cannot place (no name after the colon, or not the known English wording: `plain === false`, or a single-rule
 *  entry with no object in its text, like the guest form, and a name that is not a rule read) is kept with `unsure: true`.
 *  A known-wording entry for another object or rule is dropped. */
export function recalcsForRoute(open, { objectNames = [], ruleNames = [] } = {}) {
  const norm = (s) => String(s ?? "").trim().toLowerCase();
  const objs = new Set(objectNames.map(norm).filter(Boolean));
  const rules = new Set(ruleNames.map(norm).filter(Boolean));
  const out = [];
  for (const o of open || []) {
    if (!o.what || o.plain === false) { out.push({ ...o, unsure: true }); continue; }
    if (o.kind === "rule") {
      // a deleted, renamed or moved rule is no longer read, so its own text naming the route's object counts too
      const ro = norm(o.ruleObject);
      if (rules.has(norm(o.what)) || (ro && objs.has(ro))) out.push({ ...o, unsure: false });
      else if (!ro) out.push({ ...o, unsure: true });
    } else if (objs.has(norm(o.what))) out.push({ ...o, unsure: false });
  }
  return out;
}

const pad = (n) => String(n).padStart(2, "0");
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "12 Dec 2026", in the person's local time; "" when the date is not known. */
export function dayText(iso) {
  const d = new Date(stamp(iso));
  return Number.isNaN(d.getTime()) ? "" : `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/** "14:05 today", "14:05 yesterday" or "14:05 on 12 Dec", in the person's local time. */
export function recalcWhen(iso, now = new Date()) {
  const d = new Date(stamp(iso));
  if (Number.isNaN(d.getTime())) return "an unknown time";
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  return diff === 0 ? `${hm} today` : diff === 1 ? `${hm} yesterday` : `${hm} on ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}

/** The plain sentence that replaces RULE_MAY_HAVE_CHANGED when a recalculation has started and not finished; "" when none is open. */
export function recalcSentence(recalc, now = new Date()) {
  const open = recalc?.read ? recalc.open || [] : [];
  if (!open.length) return "";
  const forObj = recalc.objectLabel ? ` ${recalc.objectLabel}` : "";
  const item = (o) => (o.unsure ? (forObj ? `sharing rules the page could not match to${forObj}` : "sharing rules the page could not place")
    : o.kind === "rule" ? (o.what ? `the sharing rule '${o.what}'` : "a sharing rule") : o.what ? `sharing rules for ${o.what}` : "sharing rules");
  if (open.length === 1 && open[0].unsure) return `Salesforce started recalculating sharing rules at ${recalcWhen(open[0].started, now)} and the Setup Audit Trail shows no finish yet; the page could not tell whether it concerns${forObj} sharing rules, so shares may still be catching up.`;
  if (open.length === 1) return `Salesforce started recalculating ${item(open[0])} at ${recalcWhen(open[0].started, now)} and the Setup Audit Trail shows no finish yet, so its shares may still be catching up.`;
  const shown = open.slice(0, 3).map((o) => `${item(o)} (at ${recalcWhen(o.started, now)})`);
  const more = open.length > 3 ? ` and ${open.length - 3} more` : "";
  return `Salesforce started recalculating ${shown.join(", ")}${more}, and the Setup Audit Trail shows no finish for them yet, so shares may still be catching up.`;
}

const ruleName = (r) => `'${r.label || r.devName}'`;

/** The words for a route: {lead, extra}. `lead` replaces "Shared by a sharing rule with <group>"; `extra` are further steps.
 *  prefix: "Shared" or "The account is shared". toLabel: the row's group in words. noun: "cases", "accounts" ... */
export function ruleWords(res, { prefix, toLabel, noun, env, objectLabel, objectNames, onAccount, level, recalc, now }) {
  const considered = [...res.candidates, ...(res.otherLevel || [])].flatMap((c) => [c.rule.label, c.rule.devName]);
  const mine = recalc?.read
    ? { ...recalc, objectLabel, open: recalcsForRoute(recalc.open, { objectNames: objectNames || [objectLabel], ruleNames: considered }) }
    : recalc;
  const hint = recalcSentence(mine, now) || RULE_MAY_HAVE_CHANGED;
  const likely = res.candidates.filter((c) => c.state !== "no");
  const ruledOut = res.candidates.filter((c) => c.state === "no");
  const where = onAccount ? "the account" : "the record";
  const lvl = (c) => `${ruleLevelWords(c.rule.level)}${onAccount ? " on the account" : ""}`;
  const extra = [];
  const rowLevel = ruleLevelWords(level);
  const otherText = (res.otherLevel || []).filter((c) => c.state !== "no").map((c) =>
    `Rule ${ruleName(c.rule)} shares with this group at ${ruleLevelWords(c.ruleLevel)}, not ${rowLevel}; Salesforce keeps the highest level on the share row. ${c.text}`);
  for (const r of res.notChecked.slice(0, 5)) {
    extra.push(`Not checked: rule ${ruleName(r)} shares with ${r.to.map((s) => sideText(s, env)).join(" or ")}, a kind of group this page does not match`);
  }
  if (likely.length === 1) {
    const c = likely[0];
    return {
      lead: `${prefix} by sharing rule ${ruleName(c.rule)}: ${fromText(c.rule, noun, env)} are shared with ${toLabel} (${lvl(c)})`,
      extra: [c.text, ...otherText, ...extra],
    };
  }
  if (likely.length > 1) {
    const dup = new Set(likely.map((c) => c.rule.label).filter((l, i, a) => a.indexOf(l) !== i));
    const listed = likely.map((c) => {
      const nm = ruleName(c.rule) + (dup.has(c.rule.label) ? ` (API name ${c.rule.devName})` : "");
      return `Rule ${nm}: ${fromText(c.rule, noun, env)} are shared with ${toLabel}. ${c.text}`;
    });
    if (ruledOut.length) listed.push(`Ruled out: ${ruledOut.map((c) => ruleName(c.rule)).join(", ")} (${where} does not match their conditions)`);
    return {
      lead: `${prefix} by a sharing rule with ${toLabel} (${lvl(likely[0])}). It is one of these ${likely.length} rules, and Salesforce's share row does not say which`,
      extra: [hint, ...listed, ...otherText, ...extra],
      uncertain: true,
    };
  }
  const reason = res.total
    ? ruledOut.length
      ? `${ruledOut.length === 1 ? "One rule shares" : `${ruledOut.length} rules share`} with this group at this level, but ${where} does not match ${ruledOut.length === 1 ? "it" : "them"}`
      : otherText.length
        ? `${otherText.length === 1 ? "One rule shares" : `${otherText.length} rules share`} with this group, but not at the level of this row`
        : `${res.total} sharing rule${res.total === 1 ? "" : "s"} read for ${objectLabel}, none shares with this group at this level`
    : `No sharing rules were found for ${objectLabel}`;
  return {
    lead: `${prefix} by a sharing rule with ${toLabel} (no matching rule found)`,
    extra: [`${reason}. Look in Setup > Sharing Settings, under the ${objectLabel} sharing rules`, hint, ...ruledOut.map((c) => `${ruleName(c.rule)}: ${c.text}`), ...otherText, ...extra],
    uncertain: true,
  };
}

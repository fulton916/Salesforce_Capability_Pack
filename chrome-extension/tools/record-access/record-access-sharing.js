// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Which sharing rule?" for the record access page. Pure: no browser, no network.
//
// A sharing row whose cause is "Rule" does not say which rule made it. Here the object's sharing rules (read through the
// Metadata API by record-access-read.js, `parseSharingRules` below) are matched to the row: a rule fits when it shares WITH the
// row's group (same kind of group and the same API name of the role, group or territory, never an Id) at the row's access level.
// Then the rule's "from" side is checked against the record: an owner rule against the record's owner (role, role chain, group),
// a criteria rule against the record's own field values. Anything that cannot be worked out is "maybe", never a fact.

const kid = (n, name) => (n ? n.children.find((c) => c.name === name) : null);
const kids = (n, name) => (n ? n.children.filter((c) => c.name === name) : []);
const txt = (n) => (n ? n.text.trim() : "");

const SIDE_TYPES = {
  group: "Regular", role: "Role", roleAndSubordinates: "RoleAndSubordinates", roleAndSubordinatesInternal: "RoleAndSubordinatesInternal",
  territory: "Territory", territoryAndSubordinates: "TerritoryAndSubordinates", allInternalUsers: "Organization", queue: "Queue",
};
const RULE_KINDS = { sharingCriteriaRules: "criteria", sharingOwnerRules: "owner", sharingTerritoryRules: "territory", sharingGuestRules: "guest" };
const OTHER_WORDS = { guestUser: "guest users", allCustomerPortalUsers: "all customer portal users", allPartnerUsers: "all partner users", managers: "managers", managerSubordinates: "managers and their subordinates" };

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

// ---------- the criteria of a rule against the record's values ----------

const OP_WORDS = {
  equals: "equals", notEqual: "does not equal", lessThan: "is less than", greaterThan: "is greater than", lessOrEqual: "is at most", greaterOrEqual: "is at least",
  contains: "contains", notContain: "does not contain", startsWith: "starts with", includes: "includes", excludes: "excludes", within: "is within",
};
const isNum = (s) => s !== "" && Number.isFinite(Number(s));
const norm = (s) => String(s ?? "").trim().toLowerCase();
const looksId = (s) => /^[A-Za-z0-9]{15,18}$/.test(s);
const sameId = (a, b) => looksId(a) && looksId(b) && a.slice(0, 15) === b.slice(0, 15);
const STRINGY = new Set(["string", "textarea", "email", "phone", "url", "combobox"]);
const NUMERIC = new Set(["int", "double", "currency", "percent", "long"]);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** What the page knows about one field of the object (from describe): {field: {name, label, type, picklist: [{value, label}]}|null, recordTypes: [{id, name, developerName}]|null}. */
function fieldMeta(name, desc) {
  const f = desc?.fields?.[String(name).toLowerCase()] || null;
  return { field: f, recordTypes: desc?.recordTypes || null, isRT: String(name).toLowerCase() === "recordtypeid" };
}

/** The label of a field in words (the describe label, else the API name). */
export function fieldLabelOf(name, desc) {
  return desc?.fields?.[String(name).toLowerCase()]?.label || name;
}

/** Is the record's value `rv` (text, "" when empty) the same as ONE written value `w`? "yes", "no" (only when certain) or "maybe".
 *  Salesforce writes a picklist by its LABEL and a record type by its NAME in a rule, while the record holds the API value and the Id. */
function eq1(rv, w, meta) {
  if (rv === "" || w === "") return rv === w ? "yes" : "no"; // an empty field is certain whatever its type
  if (norm(rv) === norm(w)) return "yes";
  if (meta.isRT) {
    const rts = meta.recordTypes;
    if (!rts) return sameId(rv, w) ? "yes" : "maybe";
    const rt = rts.find((r) => sameId(r.id, rv));
    if (!rt) return sameId(rv, w) ? "yes" : "maybe";
    const is = (r) => norm(r.name) === norm(w) || norm(r.developerName) === norm(w) || sameId(r.id, w);
    if (is(rt)) return "yes";
    return rts.some(is) ? "no" : "maybe";
  }
  const f = meta.field;
  const type = f?.type;
  if (!type) return "maybe";
  if (STRINGY.has(type)) return "no";
  if (type === "picklist" || type === "multipicklist") {
    const list = f.picklist || [];
    const hit = list.find((p) => norm(p.value) === norm(rv));
    if (!hit) return "maybe"; // a value the describe does not list
    if (norm(hit.label) === norm(w)) return "yes";
    return list.some((p) => norm(p.value) === norm(w) || norm(p.label) === norm(w)) ? "no" : "maybe";
  }
  if (type === "boolean") {
    const v = { true: true, false: false }[norm(w)];
    if (v === undefined) return "maybe";
    return (norm(rv) === "true") === v ? "yes" : "no";
  }
  if (NUMERIC.has(type)) return isNum(rv) && isNum(w) ? (Number(rv) === Number(w) ? "yes" : "no") : "maybe";
  if (type === "id" || type === "reference") return looksId(rv) && looksId(w) ? (sameId(rv, w) ? "yes" : "no") : "maybe";
  if (type === "date") return ISO_DATE.test(rv) && ISO_DATE.test(w) ? (rv === w ? "yes" : "no") : "maybe";
  return "maybe";
}

const flip = (v) => (v === "yes" ? "no" : v === "no" ? "yes" : "maybe");
const anyOf = (xs) => (xs.includes("yes") ? "yes" : xs.every((x) => x === "no") ? "no" : "maybe");

function evalTerm(op, recordValue, ruleValue, meta) {
  if (recordValue === undefined) return "maybe"; // the field could not be read
  const rv = recordValue === null ? "" : String(recordValue).trim();
  const wanted = String(ruleValue).split(",").map((v) => v.trim());
  const lc = (s) => s.toLowerCase();
  const multi = meta.field?.type === "multipicklist";
  const have = multi || op === "includes" || op === "excludes" ? rv.split(";").map((v) => v.trim()).filter(Boolean) : [rv];
  // does the record equal one of the written values (a multi-select: does it hold one of them)
  const equalsAny = () => {
    if (multi && rv !== "") {
      const w = wanted.filter(Boolean);
      const grid = have.map((h) => w.map((x) => eq1(h, x, meta)));
      const haveCovered = grid.map((r) => anyOf(r));
      const wantCovered = w.map((_, j) => anyOf(grid.map((r) => r[j])));
      if (have.length === w.length && haveCovered.every((x) => x === "yes") && wantCovered.every((x) => x === "yes")) return "yes";
      return haveCovered.includes("maybe") || wantCovered.includes("maybe") ? "maybe" : "no";
    }
    return anyOf(wanted.map((w) => eq1(rv, w, meta)));
  };
  const textHit = (test) => {
    const words = [rv];
    const type = meta.field?.type;
    if (type === "picklist") { const hit = (meta.field.picklist || []).find((p) => norm(p.value) === norm(rv)); if (hit?.label) words.push(hit.label); }
    const hit = wanted.some((v) => words.some((x) => test(lc(x), lc(v))));
    if (hit) return "yes";
    return type && (STRINGY.has(type) || type === "picklist") ? "no" : "maybe";
  };
  switch (op) {
    case "equals": return equalsAny();
    case "notEqual": return flip(equalsAny());
    case "contains": return textHit((x, v) => x.includes(v));
    case "notContain": return flip(textHit((x, v) => x.includes(v)));
    case "startsWith": return textHit((x, v) => x.startsWith(v));
    case "includes": case "excludes": {
      const r = anyOf(wanted.flatMap((w) => (have.length ? have : [""]).map((h) => eq1(h, w, meta))));
      return op === "includes" ? r : flip(r);
    }
    case "lessThan": case "greaterThan": case "lessOrEqual": case "greaterOrEqual": {
      const w = String(ruleValue).trim();
      let a, b;
      if (isNum(rv) && isNum(w) && (!meta.field || NUMERIC.has(meta.field.type))) { a = Number(rv); b = Number(w); }
      else if (meta.field?.type === "date" && ISO_DATE.test(rv) && ISO_DATE.test(w)) { a = rv; b = w; }
      else return "maybe"; // other dates and text are not compared
      return (op === "lessThan" ? a < b : op === "greaterThan" ? a > b : op === "lessOrEqual" ? a <= b : a >= b) ? "yes" : "no";
    }
    default: return "maybe";
  }
}

/** Three-valued logic over the numbered terms. `filter` like "1 AND (2 OR 3)"; empty means all terms joined by AND. */
function combine(results, filter) {
  const AND = (xs) => (xs.includes("no") ? "no" : xs.includes("maybe") ? "maybe" : "yes");
  const OR = (xs) => (xs.includes("yes") ? "yes" : xs.includes("maybe") ? "maybe" : "no");
  if (!filter) return AND(results);
  const toks = filter.toUpperCase().match(/\d+|AND|OR|NOT|\(|\)|\S/g) || [];
  let i = 0;
  const bad = { error: true };
  const orExpr = () => { const xs = [andExpr()]; while (toks[i] === "OR") { i++; xs.push(andExpr()); } return OR(xs); };
  const andExpr = () => { const xs = [unary()]; while (toks[i] === "AND") { i++; xs.push(unary()); } return AND(xs); };
  const unary = () => {
    if (toks[i] === "NOT") { i++; const v = unary(); return v === "yes" ? "no" : v === "no" ? "yes" : "maybe"; }
    if (toks[i] === "(") { i++; const v = orExpr(); if (toks[i] !== ")") throw bad; i++; return v; }
    if (/^\d+$/.test(toks[i] || "")) { const r = results[Number(toks[i++]) - 1]; if (!r) throw bad; return r; }
    throw bad;
  };
  try {
    const v = orExpr();
    return i === toks.length ? v : "maybe";
  } catch {
    return "maybe";
  }
}

/** Does the record's own data meet the criteria of this rule? `values` = {Field: value} as read (a field that was not read is absent).
 *  `desc` = the object's describe facts ({fields: {lowercase name: {label, type, picklist}}, recordTypes}), or nothing when it could not be read.
 *  {state: yes|no|maybe, words, detail}. */
export function checkCriteria(rule, values, desc) {
  const terms = rule.criteria || [];
  const word = (c) => `${fieldLabelOf(c.field, desc)} ${OP_WORDS[c.op] || c.op} ${c.value === "" ? "(empty)" : c.value}`;
  const words = terms.map(word).join(rule.booleanFilter ? "; " : " and ") + (rule.booleanFilter && terms.length > 1 ? ` (logic: ${rule.booleanFilter})` : "");
  if (!terms.length) return { state: "maybe", words: "no criteria were listed", detail: "" };
  const lookup = (f) => (values && Object.prototype.hasOwnProperty.call(values, f) ? values[f] : undefined);
  const results = terms.map((c) => evalTerm(c.op, lookup(c.field), c.value, fieldMeta(c.field, desc)));
  const state = combine(results, rule.booleanFilter);
  const shown = (c) => {
    const v = lookup(c.field);
    if (v === null) return "empty";
    if (v === undefined) return "not read";
    const f = desc?.fields?.[c.field.toLowerCase()];
    const lab = f?.type === "picklist" ? (f.picklist || []).find((p) => norm(p.value) === norm(v))?.label : null;
    return `"${lab || v}"`;
  };
  const failing = terms.filter((_, i) => results[i] === "no").slice(0, 2).map((c) => `${fieldLabelOf(c.field, desc)} is ${shown(c)}`).join(" and ");
  return { state, words, detail: failing };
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
    const toOther = rule.kind === "guest" || rule.to.some((s) => s.type === "other");
    const toHere = rule.to.some((s) => sideIsTarget(s, target));
    if (!toHere) { if (toOther) notChecked.push(rule); continue; }
    const ruleLevel = child ? rule.account?.[child] : rule.level;
    let state = "maybe";
    let text = "";
    if (rule.kind === "criteria") {
      const c = checkCriteria(rule, env.values, env.describe);
      state = c.state;
      text = c.state === "yes" ? `The ${env.recordWord} matches the rule's criteria (${c.words})`
        : c.state === "no" ? `The ${env.recordWord} does not match the rule's criteria (${c.words}${c.detail ? `; ${c.detail}` : ""})`
        : `The rule's criteria (${c.words}) could not all be checked against the ${env.recordWord}, so it may match`;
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
  if (rule.kind === "criteria") {
    const c = checkCriteria(rule, {}, env.describe);
    return `${noun} where ${c.words}`;
  }
  return noun;
}

/** One plain sentence, only on the uncertain outcomes (several rules fit, none fits, the one rule says the record does not match). */
export const RULE_MAY_HAVE_CHANGED = "The rule or the record may have changed since this share was made, or Salesforce may still be updating its shares.";

const ruleName = (r) => `'${r.label || r.devName}'`;

/** The words for a route: {lead, extra}. `lead` replaces "Shared by a sharing rule with <group>"; `extra` are further steps.
 *  prefix: "Shared" or "The account is shared". toLabel: the row's group in words. noun: "cases", "accounts" ... */
export function ruleWords(res, { prefix, toLabel, noun, env, objectLabel, onAccount, level }) {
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
      extra: [RULE_MAY_HAVE_CHANGED, ...listed, ...otherText, ...extra],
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
    extra: [`${reason}. Look in Setup > Sharing Settings, under the ${objectLabel} sharing rules`, RULE_MAY_HAVE_CHANGED, ...ruledOut.map((c) => `${ruleName(c.rule)}: ${c.text}`), ...otherText, ...extra],
  };
}

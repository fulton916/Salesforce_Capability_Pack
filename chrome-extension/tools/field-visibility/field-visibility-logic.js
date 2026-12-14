// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Why can't this user see this field?": the logic. Pure: no browser, no network.
//
// `analyze(facts)` turns what field-visibility-read.js read into five checks, in this order:
//   object (can they read the object), field (field-level security), recordType, layout (page layout), page (Lightning page).
// Every check always runs. The headline names the FIRST check that hides the field; the list below shows every check.
// A check is "shows" | "hides" | "unsure" (something could not be read) | "depends" (a visibility rule on the page
// that depends on the record) | "na" (does not apply).

export const FACTS_SCHEMA = "sf-field-visibility/1";
export const CHECK_ORDER = ["object", "field", "recordType", "layout", "page"];
export const STATE_WORDS = { shows: "Shows it", hides: "Hides it", unsure: "Not sure", depends: "Depends", na: "Does not apply" };

/** Names that go into SOQL: an API name (namespace and __c allowed) and a Salesforce Id. */
export const SAFE_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;
export const ID_RE = /^[A-Za-z0-9]{15}(?:[A-Za-z0-9]{3})?$/;
const USER_PATH = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*){0,2}$/;

const lc = (s) => String(s ?? "").toLowerCase();
const same15 = (a, b) => !!a && !!b && String(a).slice(0, 15) === String(b).slice(0, 15);
const DETAIL_COMPONENTS = new Set(["force:detailPanel"]);

/** An error whose message is already plain words (thrown on purpose by the reader). */
export class PlainError extends Error {
  constructor(message) { super(message); this.name = "PlainError"; }
}

// ---------- the pick lists ----------

/** Items whose label or API name match every typed word, best first: label starts with the text, a label word starts with it, label contains the text, every word is in the label, and last the ones found only through the API name. */
export function matchList(items, text, limit = 100) {
  const words = lc(text).split(/\s+/).filter(Boolean);
  const all = items.map((it) => ({ it, label: lc(it.label), api: lc(it.api) }));
  const hits = all.filter((x) => words.every((w) => x.label.includes(w) || x.api.includes(w)));
  const rank = (x) => {
    const t = words.join(" ");
    if (!t) return 0;
    if (x.label.startsWith(t)) return 0;
    if (words.every((w) => x.label.split(/[\s_]+/).some((p) => p.startsWith(w)))) return 1;
    if (x.label.includes(t)) return 2;
    if (words.every((w) => x.label.includes(w))) return 3;
    return 4; // found only through the API name (for example a label in another language)
  };
  hits.sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label));
  return { items: hits.slice(0, limit).map((x) => x.it), total: hits.length };
}

// ---------- Lightning page contents ----------

/** The facet (region) names a component points at through its properties. */
function facetNames(c) {
  const out = [];
  for (const p of c.componentInstanceProperties || []) {
    if (typeof p.value === "string") out.push(p.value);
    for (const v of Array.isArray(p.valueList) ? p.valueList : []) out.push(typeof v === "string" ? v : v?.valueName);
  }
  return out.filter((x) => typeof x === "string" && x);
}

/**
 * What one Lightning record page does with one field (`fieldApi` without the object). `meta` is the FlexiPage Metadata.
 * Returns {usesDetail, details: [{rules}], detailConditional, placements: [{rules}], placesFields}: `usesDetail` = it has the Record Detail component (which
 * shows the page layout); `details` = each Record Detail with the rules that apply to it (its own, then its tab's or section's); each placement is the field put on the page itself (Dynamic Forms) with every visibility rule that
 * applies to it (its own, then those of the section, tab or column it sits in).
 */
export function describePage(meta, fieldApi) {
  const regions = Array.isArray(meta?.flexiPageRegions) ? meta.flexiPageRegions : [];
  const known = new Set(regions.map((r) => r.name));
  const owner = new Map(); // facet name -> {rule, region} of the component that holds it
  for (const r of regions) {
    for (const it of r.itemInstances || []) {
      const c = it.componentInstance;
      if (!c) continue;
      for (const f of facetNames(c)) if (known.has(f) && !owner.has(f)) owner.set(f, { rule: c.visibilityRule || null, region: r.name });
    }
  }
  const chain = (region) => {
    const rules = [];
    const seen = new Set();
    let cur = region;
    while (cur && owner.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      const o = owner.get(cur);
      if (o.rule) rules.push(o.rule);
      cur = o.region;
    }
    return rules;
  };
  const want = `record.${lc(fieldApi)}`;
  const details = [];
  const placements = [];
  let placesFields = false;
  for (const r of regions) {
    for (const it of r.itemInstances || []) {
      const c = it.componentInstance;
      const f = it.fieldInstance;
      if (c && DETAIL_COMPONENTS.has(c.componentName)) details.push({ rules: [c.visibilityRule, ...chain(r.name)].filter(Boolean) });
      if (f) {
        placesFields = true;
        if (lc(f.fieldItem) === want) placements.push({ rules: [f.visibilityRule, ...chain(r.name)].filter(Boolean) });
      }
    }
  }
  return { usesDetail: details.length > 0, details, detailConditional: details.length > 0 && details.every((d) => d.rules.length > 0), placements, placesFields };
}

/** The app's Lightning page for this object, profile and record type, from the app's Metadata. Returns {source, type, content} or null.
 *  `ctx`: {object, profileFullName, profileName, recordTypeFullNames: [..]} (the names the record type may be written with). Large screens only. */
export function pageFromApp(meta, ctx) {
  const view = (x) => lc(x?.actionName) === "view" && (!x.formFactor || lc(x.formFactor) === "large") && lc(x.pageOrSobjectType) === lc(ctx.object);
  const profiles = [ctx.profileFullName, ctx.profileName].filter(Boolean).map(lc);
  const rts = (ctx.recordTypeFullNames || []).map(lc);
  const mine = (Array.isArray(meta?.profileActionOverrides) ? meta.profileActionOverrides : []).filter((x) => view(x) && profiles.includes(lc(x.profile)));
  const withRt = rts.length ? mine.find((x) => x.recordType && rts.includes(lc(x.recordType))) : null;
  const withoutRt = mine.find((x) => !x.recordType);
  const hit = withRt || withoutRt;
  if (hit) return { source: "assignment", type: hit.type || "Flexipage", content: hit.content || "" };
  const dflt = (Array.isArray(meta?.actionOverrides) ? meta.actionOverrides : []).find(view);
  if (dflt) return { source: "appDefault", type: dflt.type || "Flexipage", content: dflt.content || "" };
  return null;
}

// ---------- visibility rules ----------

const OPS = {
  EQUAL: ["equals", "eq"], EQ: ["equals", "eq"], NE: ["does not equal", "ne"], NOTEQUAL: ["does not equal", "ne"], NOT_EQUAL: ["does not equal", "ne"],
  GT: ["is greater than", "gt"], GE: ["is greater than or equal to", "ge"], GTE: ["is greater than or equal to", "ge"],
  LT: ["is less than", "lt"], LE: ["is less than or equal to", "le"], LTE: ["is less than or equal to", "le"],
  CONTAINS: ["contains", "contains"], NOT_CONTAINS: ["does not contain", "ncontains"], NOTCONTAINS: ["does not contain", "ncontains"],
  STARTS_WITH: ["starts with", "starts"], STARTSWITH: ["starts with", "starts"], ENDS_WITH: ["ends with", "ends"], ENDSWITH: ["ends with", "ends"],
  IN: ["is one of", "in"], NOT_IN: ["is not one of", "nin"],
};
const opInfo = (op) => OPS[String(op || "").toUpperCase()] || [lc(op).replace(/_/g, " ") || "compares with", null];

const humanPath = (p) => String(p).split(".").map((s) => s.replace(/__c$/i, "").replace(/_/g, " ")).join(" ");

/** The words for one side of a rule: a merge field like {!Record.Status} or {!$User.Profile.Name}, or a typed value. `labels.fields`: lower-case API name -> label. */
export function valueWords(v, labels = {}) {
  const s = String(v ?? "").trim();
  const m = /^\{!\s*(.*?)\s*\}$/.exec(s);
  if (!m) return s === "" ? "empty" : s;
  const inner = m[1];
  if (/^Record\./i.test(inner)) {
    const api = inner.slice(7);
    return labels.fields?.[lc(api)] || humanPath(api);
  }
  if (/^\$User\./i.test(inner)) return `the user's ${humanPath(inner.slice(6))}`;
  if (/^\$Permission\.CustomPermission\./i.test(inner)) return `custom permission ${humanPath(inner.slice(29))}`;
  return humanPath(inner.replace(/^\$/, ""));
}

function criterionWords(c, labels) {
  const left = String(c.leftValue ?? "").trim();
  const right = lc(String(c.rightValue ?? "").trim());
  const perm = /^\{!\s*\$Permission\.CustomPermission\.([A-Za-z0-9_]+)\s*\}$/i.exec(left);
  const [op] = opInfo(c.operator);
  if (perm && (right === "true" || right === "false") && /^(equal|eq|ne|notequal|not_equal)$/i.test(String(c.operator))) {
    const has = (right === "true") === /^(equal|eq)$/i.test(String(c.operator));
    return `the user ${has ? "has" : "does not have"} the custom permission ${humanPath(perm[1])}`;
  }
  return `${valueWords(left, labels)} ${op} ${valueWords(c.rightValue, labels)}`;
}

/** One rule in plain words, without a lead-in: "Status equals Closed and Amount is greater than 100". */
export function ruleWords(rule, labels = {}) {
  const parts = (rule?.criteria || []).map((c) => criterionWords(c, labels));
  if (!parts.length) return "the rule's conditions are met";
  const f = String(rule.booleanFilter || "").trim();
  if (f && /^[\d\s()ANDORNT]+$/i.test(f) && f.match(/\d+/g).every((n) => Number(n) >= 1 && Number(n) <= parts.length)) {
    return f.replace(/\d+/g, (n) => parts[Number(n) - 1]).replace(/\bAND\b/gi, "and").replace(/\bOR\b/gi, "or").replace(/\bNOT\b/gi, "not");
  }
  return parts.join(" and ");
}

/** Several rules that all apply to one field (its own, its section's) in one sentence part. */
export function rulesWords(rules, labels = {}) {
  const w = rules.map((r) => ruleWords(r, labels));
  return w.map((x) => (w.length > 1 && /\b(and|or)\b/.test(x) ? `(${x})` : x)).join(" and ");
}

const userPathOf = (v) => { const m = /^\{!\s*\$User\.([A-Za-z0-9_.]+)\s*\}$/i.exec(String(v ?? "").trim()); return m ? m[1] : null; };

/** Every `$User.` value (for example "Profile.Name") the rules of these pages look at, once each, and only names safe to put into a query. */
export function userPathsIn(pages) {
  const out = new Map();
  for (const p of pages) {
    for (const pl of [...(p.placements || []), ...(p.details || [])]) {
      for (const r of pl.rules || []) {
        for (const c of r.criteria || []) {
          const path = userPathOf(c.leftValue);
          if (path && USER_PATH.test(path)) out.set(lc(path), path);
        }
      }
    }
  }
  return [...out.values()];
}

function compare(a, op, b) {
  const x = lc(a).trim();
  const y = lc(b).trim();
  const nx = Number(a);
  const ny = Number(b);
  const num = String(a).trim() !== "" && String(b).trim() !== "" && Number.isFinite(nx) && Number.isFinite(ny);
  switch (op) {
    case "eq": return num ? nx === ny : x === y;
    case "ne": return num ? nx !== ny : x !== y;
    case "gt": return num ? nx > ny : null;
    case "ge": return num ? nx >= ny : null;
    case "lt": return num ? nx < ny : null;
    case "le": return num ? nx <= ny : null;
    case "contains": return x.includes(y);
    case "ncontains": return !x.includes(y);
    case "starts": return x.startsWith(y);
    case "ends": return x.endsWith(y);
    case "in": return b.split(",").map((s) => lc(s).trim()).includes(x);
    case "nin": return !b.split(",").map((s) => lc(s).trim()).includes(x);
    default: return null;
  }
}

/** true / false, or null when it cannot be told from the user alone (a value of the record, a custom permission, a device, a value that was not read). */
function evalCriterion(c, userValues) {
  const path = userPathOf(c.leftValue);
  if (!path || !userValues) return null;
  const key = Object.keys(userValues).find((k) => lc(k) === lc(path));
  if (key === undefined || /^\{!/.test(String(c.rightValue ?? ""))) return null;
  const [, op] = opInfo(c.operator);
  if (!op) return null;
  return compare(String(userValues[key] ?? ""), op, String(c.rightValue ?? ""));
}

const and3 = (a, b) => (a === false || b === false ? false : a === null || b === null ? null : true);
const or3 = (a, b) => (a === true || b === true ? true : a === null || b === null ? null : false);

/** The rule for the user: true, false or null (depends). Three-valued: an unknown part only matters when the rest does not decide. */
export function evalRule(rule, userValues) {
  const vals = (rule?.criteria || []).map((c) => evalCriterion(c, userValues));
  if (!vals.length) return true;
  const f = String(rule.booleanFilter || "").trim();
  if (!f) return vals.reduce(and3, true);
  const tokens = f.match(/\d+|AND|OR|NOT|\(|\)/gi) || [];
  let i = 0;
  let bad = false;
  const expr = () => { let v = term(); while (lc(tokens[i]) === "or") { i++; v = or3(v, term()); } return v; };
  const term = () => { let v = factor(); while (lc(tokens[i]) === "and") { i++; v = and3(v, factor()); } return v; };
  const factor = () => {
    const t = tokens[i++];
    if (lc(t) === "not") { const v = factor(); return v === null ? null : !v; }
    if (t === "(") { const v = expr(); if (tokens[i++] !== ")") bad = true; return v; }
    const n = Number(t);
    if (!Number.isInteger(n) || n < 1 || n > vals.length) { bad = true; return null; }
    return vals[n - 1];
  };
  const v = expr();
  return bad || i !== tokens.length ? null : v;
}

const evalPlacement = (pl, userValues) => pl.rules.map((r) => evalRule(r, userValues)).reduce(and3, true);

/** Does the page show Record Detail (the page layout) for this user? "none" (no Record Detail), true, false, or null (a rule on the record decides). */
function detailValue(page, userValues) {
  const ds = page.details || (page.usesDetail ? [{ rules: [] }] : []);
  if (!ds.length) return "none";
  return ds.map((d) => evalPlacement(d, userValues)).reduce(or3, false);
}

/**
 * What one page does with the field for this user. kind: "placed" (the field is on the page and its rules let the user see it),
 * "depends" (a rule that depends on the record puts the field on the page), "layout" (the page shows the page layout and does not place
 * the field itself, or places it only for someone else), "layoutDepends" (the same, but Record Detail has a rule on the record, so the
 * layout counts only when that holds), "hides" (neither; `detailBlocked` = Record Detail is there but its rule keeps this user out).
 */
export function pageOutcome(page, userValues) {
  let placed = "none";
  if (page.placements.length) {
    const vs = page.placements.map((pl) => evalPlacement(pl, userValues));
    placed = vs.includes(true) ? true : vs.includes(null) ? null : false;
  }
  if (placed === true) return { kind: "placed" };
  const dv = detailValue(page, userValues);
  if (placed === null) return { kind: "depends", alsoLayout: dv === true || dv === null, alsoLayoutConditional: dv === null };
  if (dv === true) return { kind: "layout", ruleBlocked: placed === false };
  if (dv === null) return { kind: "layoutDepends", ruleBlocked: placed === false };
  return { kind: "hides", ruleBlocked: placed === false, detailBlocked: dv === false };
}

// ---------- the answer ----------

const FIND_WHERE = "To see which profile, permission set or group gives or takes away this access, use \"Where does a user get this permission?\" in this extension.";

/** Which Lightning page the user gets, as far as it can be told. */
function resolvePage(facts) {
  const cands = facts.pages?.candidates;
  if (!cands || cands.state !== "read") return { mode: "unreadable", why: cands?.why || "The Lightning pages of this object could not be read." };
  const list = cands.list || [];
  const uv = facts.userValues || null;
  const out = (p) => (p.state === "read" ? pageOutcome(p, uv) : null);
  const app = facts.pages?.app || { state: "none" };
  if (app.state === "read" && app.type) {
    const t = lc(app.type);
    if (t === "flexipage") {
      const m = list.find((p) => lc(p.devName) === lc(app.content) || lc(p.devName).endsWith(`__${lc(app.content)}`));
      if (m) return m.state === "read" ? { mode: "known", page: m, outcome: out(m), app } : { mode: "unreadable", why: `The Lightning page "${m.label}" could not be read.` };
      return { mode: "unknown", reason: `the app points to a page (${app.content}) that is not a record page of this object`, app };
    }
    if (t === "default" || t === "standard") return { mode: "standard", app };
    return { mode: "unknown", reason: "the app uses a custom page (not a Lightning record page)", app };
  }
  if (list.length && list.every((p) => p.state === "read" && out(p).kind === "layout")) return { mode: "allLayout", app };
  if (!list.length) return { mode: "allLayout", app, none: true };
  let reason = "the org's default page cannot be read";
  if (app.state === "none") reason = "the app the user used last could not be found, and the org's default page cannot be read";
  else if (app.state === "unreadable") reason = "the app the user used last could not be read, and the org's default page cannot be read";
  return { mode: "unknown", reason, app };
}

/** Is a person's name a plain label for the page? */
const pageLabel = (p) => p.label || p.devName;

function appLine(app) {
  if (app?.state !== "read") return "";
  return `${app.source === "assignment" ? "Assigned to their profile" : "The app's default page"} in the app "${app.label}" (the app they used last; they may use other apps)`;
}

/** The rules on Record Detail in plain words. */
const detailWords = (p, labels) => (p.details || []).map((d) => rulesWords(d.rules, labels)).filter(Boolean).join(", or when ");

function outcomeLine(p, o, labels) {
  const rules = p.placements.map((pl) => rulesWords(pl.rules, labels)).filter(Boolean);
  if (o.kind === "placed") return "places the field on the page, so it shows";
  if (o.kind === "depends") return `places the field, shown only when ${rules.join(", or when ")}${o.alsoLayout ? `; it also shows the page layout${o.alsoLayoutConditional ? ` (only when ${detailWords(p, labels)})` : ""}` : ""}`;
  if (o.kind === "layoutDepends") return `shows the page layout (Record Detail) only when ${detailWords(p, labels)}`;
  if (o.kind === "layout") return o.ruleBlocked ? `places the field only when ${rules.join(", or when ")}, which this user does not meet; it uses the page layout` : "uses the page layout (Record Detail)";
  if (o.detailBlocked) return `shows the page layout (Record Detail) only when ${detailWords(p, labels)}, which this user does not meet${o.ruleBlocked ? `, and places the field only when ${rules.join(", or when ")}, which they do not meet either` : ""}`;
  return o.ruleBlocked ? `places the field only when ${rules.join(", or when ")}, which this user does not meet` : "does not show Record Detail and does not place the field";
}

export function analyze(facts) {
  const u = facts.user?.name || "This user";
  const objL = facts.object?.label || facts.object?.api || "the object";
  const fldL = facts.field?.label || facts.field?.api || "the field";
  const rt = facts.recordType || null;
  const labels = { fields: facts.fieldLabels || {} };
  const checks = {};
  const set = (key, c) => { checks[key] = { key, state: c.state, title: c.title, text: c.text, todo: c.todo || [], lines: c.lines || [], headline: c.headline || "" }; };
  const why = (part) => part?.why || "Salesforce did not answer.";

  // 1. Object
  {
    const a = facts.objectAccess;
    const title = `Can ${u} read ${objL} records?`;
    if (a?.state === "read") {
      if (a.readable) set("object", { state: "shows", title, text: `Yes. ${u} can read ${objL} records.` });
      else {
        set("object", {
          state: "hides", title, text: `No. ${u} cannot read ${objL} records, so no field of ${objL} is visible to them.`,
          todo: [`Give ${u} Read access to ${objL} (on their profile or a permission set), or remove a muting that takes it away. ${FIND_WHERE}`],
          headline: `${u} cannot see ${fldL} because they cannot read ${objL} records at all.`,
        });
      }
    } else if (a?.state === "none") set("object", { state: "unsure", title, text: `Salesforce did not list any access to ${objL} for this user. ${objL} may not be controlled by object access.` });
    else set("object", { state: "unsure", title, text: `Could not check this. ${why(a)}` });
  }

  // 2. Field
  {
    const a = facts.fieldAccess;
    const title = `Can ${u} read the field ${fldL}? (field-level security)`;
    if (facts.objectAccess?.state === "read" && !facts.objectAccess.readable) {
      const seen = a?.state === "read" ? ` Salesforce also reports ${a.accessible ? "read access" : "no read access"} to ${fldL} in field-level security, but that adds nothing while the object cannot be read.` : "";
      set("field", { state: "na", title, text: `${u} cannot read ${objL} records, so field access does not apply: without object access no field is visible.${seen}` });
    } else if (a?.state === "read") {
      if (a.accessible) set("field", { state: "shows", title, text: `Yes. ${u} can read ${fldL}${a.updatable ? " and change it" : " (they cannot change it)"}.` });
      else {
        set("field", {
          state: "hides", title, text: `No. Field-level security gives ${u} no access to ${fldL}.`,
          todo: [`Give ${u} Read access to the field ${fldL} on a profile or permission set (Setup > Object Manager > ${objL} > Fields & Relationships > ${fldL} > Set Field-Level Security), or remove a muting that takes it away. ${FIND_WHERE}`],
          headline: `${u} cannot see ${fldL} because they have no read access to the field (field-level security).`,
        });
      }
    } else if (a?.state === "none") set("field", { state: "unsure", title, text: `Salesforce did not list field access for ${fldL}. Some fields are not controlled by field-level security.` });
    else set("field", { state: "unsure", title, text: `Could not check this. ${why(a)}` });
  }

  // 4 and 5. Page layout and Lightning page: the layout counts only when the user's page shows it.
  const page = resolvePage(facts);
  let relevance = "maybe"; // does the layout decide? yes | no | maybe
  {
    const title = `Does ${u}'s Lightning page show ${fldL}?`;
    const known = page.mode === "known";
    if (known) {
      const p = page.page;
      const o = page.outcome;
      const how = appLine(page.app);
      const lead = `${u} gets the Lightning page "${pageLabel(p)}". ${how}.`;
      if (o.kind === "placed") { relevance = "no"; set("page", { state: "shows", title, text: `${lead} It places ${fldL} on the page (Dynamic Forms), so it shows.` }); }
      else if (o.kind === "depends") {
        relevance = "maybe";
        const words = p.placements.map((pl) => rulesWords(pl.rules, labels)).join(", or when ");
        set("page", { state: "depends", title, text: `${lead} It places ${fldL} on the page, but only when ${words}. That depends on the record, so this page cannot say for one user.${o.alsoLayout ? ` The page also shows the page layout${o.alsoLayoutConditional ? `, but only when ${detailWords(p, labels)}` : ""}, so the field shows there if the layout has it.` : ""}`, todo: [`Look at the rule on ${fldL} in the Lightning page "${pageLabel(p)}" (Lightning App Builder > select the field > Set Component Visibility). The field shows only when ${words}.`] });
      } else if (o.kind === "layoutDepends") {
        relevance = "maybe";
        const dw = detailWords(p, labels);
        set("page", { state: "depends", title, text: `${lead} It shows the page layout (Record Detail) only when ${dw}${o.ruleBlocked ? `, and places ${fldL} only when ${p.placements.map((pl) => rulesWords(pl.rules, labels)).join(", or when ")}, which this user does not meet` : ""}. That depends on the record, so the page layout counts only for records where that holds.`, todo: [`Look at the rule on the Record Detail component of the Lightning page "${pageLabel(p)}" (Lightning App Builder > select it > Set Component Visibility). The page layout counts only when ${dw}.`] });
      } else if (o.kind === "layout") {
        relevance = "yes";
        set("page", { state: "shows", title, text: `${lead} It shows the page layout (Record Detail)${o.ruleBlocked ? `, and places ${fldL} only when ${p.placements.map((pl) => rulesWords(pl.rules, labels)).join(", or when ")}, which this user does not meet` : ""}. So the page layout decides: see the check above.` });
      } else {
        relevance = "no";
        const words = p.placements.map((pl) => rulesWords(pl.rules, labels)).join(", or when ");
        const dw = detailWords(p, labels);
        set("page", {
          state: "hides", title,
          text: o.detailBlocked ? `${lead} It shows the page layout (Record Detail) only when ${dw}, and ${u} does not meet that${o.ruleBlocked ? `. It places ${fldL} only when ${words}, which ${u} does not meet either` : `, and it does not place ${fldL} on the page`}, so the field is not there.` : o.ruleBlocked ? `${lead} It places ${fldL} on the page, but only when ${words}, and ${u} does not meet that.` : `${lead} It does not show the page layout (Record Detail) and does not place ${fldL} on the page, so the field is not there.`,
          todo: [o.detailBlocked ? `Change the rule on the Record Detail component of the Lightning page "${pageLabel(p)}" (Lightning App Builder), or the value it looks at, so ${u} meets it; or add ${fldL} to the page.` : o.ruleBlocked ? `Change the rule on ${fldL} in the Lightning page "${pageLabel(p)}" (Lightning App Builder), or the value it looks at, so ${u} meets it.` : `Add ${fldL} to the Lightning page "${pageLabel(p)}" in Lightning App Builder, or add the Record Detail component to it.`],
          headline: o.detailBlocked ? `${u} cannot see ${fldL} because the Lightning page "${pageLabel(p)}" shows the page layout only when ${dw}, and ${u} does not meet that.` : o.ruleBlocked ? `${u} cannot see ${fldL} because the Lightning page "${pageLabel(p)}" shows it only when ${words}, and ${u} does not meet that.` : `${u} cannot see ${fldL} because the Lightning page "${pageLabel(p)}" they get does not show the field.`,
        });
      }
    } else if (page.mode === "allLayout" || page.mode === "standard") {
      relevance = "yes";
      const why2 = page.mode === "standard" ? "The app uses Salesforce's standard page for this object, which shows the page layout."
        : page.none ? `${objL} has no Lightning record page of its own, so Salesforce's standard page is used. It shows the page layout.`
          : `Every Lightning record page for ${objL} (${facts.pages.candidates.list.length}) shows the page layout (Record Detail) and does not place ${fldL} itself, so whichever page ${u} gets shows the page layout.`;
      set("page", { state: "shows", title, text: `${why2} The page layout decides: see the check above.` });
    } else if (page.mode === "unknown") {
      relevance = "maybe";
      const list = facts.pages.candidates.list;
      const lines = list.map((p) => (p.state === "read" ? `"${pageLabel(p)}": ${outcomeLine(p, pageOutcome(p, facts.userValues || null), labels)}` : `"${pageLabel(p)}": could not be read`));
      set("page", {
        state: "unsure", title,
        text: `Could not tell which Lightning page ${u} gets: ${page.reason}. ${objL} has ${list.length === 1 ? "this Lightning record page" : `these ${list.length} Lightning record pages`}, and what each does with ${fldL} is listed below.`,
        lines, todo: [`Find out which Lightning page ${u} gets (Setup > Object Manager > ${objL} > Lightning Record Pages > the page > Activation), then check that page.`],
      });
    } else {
      relevance = "maybe";
      set("page", { state: "unsure", title, text: `Could not check the Lightning page. ${page.why}` });
    }
  }

  // 3. Record type (worked out after the page, because what existing records show depends on whether the page uses the layout)
  {
    const title = rt ? `Can ${u} use the record type "${rt.name}"?` : "Can the user use the record type?";
    const layoutFact = facts.layout?.state === "read" ? facts.layout : null;
    const existing = layoutFact && layoutFact.onLayout && relevance !== "no"
      ? ` Existing ${rt?.name} records ${relevance === "yes" ? `do show ${fldL}.` : `show ${fldL} if the Lightning page uses the page layout.`}`
      : "";
    if (!facts.hasRecordTypes) set("recordType", { state: "na", title: "Can the user use the record type?", text: `${objL} has no record types, so this does not apply.` });
    else if (!rt) set("recordType", { state: "na", title: "Can the user use the record type?", text: "No record type was chosen, so this does not apply." });
    else {
      const p = facts.profile;
      const lead = `A record type applies when someone creates a record: ${u} gets their default record type for a new ${objL} instead of "${rt.name}".`;
      const hide = (text, todo) => set("recordType", {
        state: "hides", title, text: `${text} ${lead}${existing}`.trim(), todo,
        headline: `${u} cannot use the record type "${rt.name}", so new ${objL} records they create get their default record type instead.${existing}`,
      });
      if (rt.isActive === false) hide(`The record type "${rt.name}" is not active, so nobody can use it for new records.`, [`Activate the record type "${rt.name}" if people should still create records of that type (Setup > Object Manager > ${objL} > Record Types).`]);
      else if (p?.state !== "read") set("recordType", { state: "unsure", title, text: `Could not check which record types their profile gives. ${why(p)}` });
      else if (p.recordTypeVisible) set("recordType", { state: "shows", title, text: `Yes. ${u}'s profile (${facts.user.profile}) gives them the record type "${rt.name}".` });
      else {
        const ps = facts.permissionSets;
        if (ps?.state !== "read") set("recordType", { state: "unsure", title, text: `${u}'s profile (${facts.user.profile}) does not give the record type "${rt.name}". Permission sets can give it too, and they could not be checked. ${why(ps)}` });
        else if (ps.extra.length) {
          set("recordType", {
            state: "unsure", title,
            text: `${u}'s profile (${facts.user.profile}) does not give the record type "${rt.name}". ${u} also has ${ps.extra.length === 1 ? "this permission set or group" : `these ${ps.extra.length} permission sets or groups`}, which can give record types: ${ps.extra.join(", ")}. Salesforce does not let this page read record types inside permission sets, so it cannot say. Open them in Setup and look for "${rt.name}".`,
            todo: [`Check whether one of ${u}'s permission sets gives the record type "${rt.name}" (Setup > Permission Sets > the set > Object Settings > ${objL}).`],
          });
        } else hide(`${u}'s profile (${facts.user.profile}) does not give the record type "${rt.name}", and ${u} has no permission sets that could.`, [`Add the record type "${rt.name}" to ${u}'s profile or to a permission set, if they should create records of that type.`]);
      }
    }
  }

  // 4. Layout (after the page, because the page says whether the layout counts)
  {
    const l = facts.layout;
    const rtWords = rt ? `the record type "${rt.name}"` : "records with no record type";
    const title = `Is ${fldL} on the page layout ${u}'s profile gets for ${rt ? `"${rt.name}"` : "this object"}?`;
    const entry = { title };
    if (relevance === "no") set("layout", { ...entry, state: "na", text: `The Lightning page ${u} gets does not use the page layout for this field, so the layout does not decide.` });
    else if (l?.state === "read") {
      const lay = `the page layout "${l.name}" that ${u}'s profile gets for ${rtWords}`;
      if (l.onLayout) set("layout", { ...entry, state: "shows", text: `Yes. ${lay[0].toUpperCase()}${lay.slice(1)} includes ${fldL}${l.behavior === "Readonly" ? " (read-only)" : ""}.${relevance === "maybe" ? " This counts when the user's Lightning page shows the page layout." : ""}` });
      else if (relevance === "maybe") set("layout", { ...entry, state: "unsure", text: `${lay[0].toUpperCase()}${lay.slice(1)} does not include ${fldL}. That hides it only if the user's Lightning page shows the page layout, and that could not be settled (see the next check).`, todo: [`If the page shows the page layout, add ${fldL} to the page layout "${l.name}" (Setup > Object Manager > ${objL} > Page Layouts).`] });
      else {
        set("layout", {
          ...entry, state: "hides", text: `No. ${lay[0].toUpperCase()}${lay.slice(1)} does not include ${fldL}.`,
          todo: [`Add ${fldL} to the page layout "${l.name}" (Setup > Object Manager > ${objL} > Page Layouts), or assign ${u}'s profile another layout for ${rt ? `"${rt.name}"` : "this object"}.`],
          headline: `${u} cannot see ${fldL} because it is not on the page layout "${l.name}" that their profile gets for ${rtWords}.`,
        });
      }
    } else if (l?.state === "none") set("layout", { ...entry, state: "unsure", text: `No page layout was found for ${u}'s profile and ${rtWords}.` });
    else set("layout", { ...entry, state: "unsure", text: `Could not check the page layout. ${why(l)}` });
  }

  const ordered = CHECK_ORDER.map((k) => checks[k]);
  const first = ordered.find((c) => c.state === "hides");
  const others = ordered.filter((c) => c.state === "hides" && c !== first);
  const unclear = ordered.filter((c) => c.state === "unsure" || c.state === "depends");
  let headline;
  let answer;
  if (first) {
    answer = "hidden";
    headline = first.headline;
    if (others.length) headline += ` ${others.length === 1 ? "One more check" : `${others.length} more checks`} also hide${others.length === 1 ? "s" : ""} it (see below).`;
  } else if (unclear.length) {
    answer = "unsure";
    const names = unclear.map((c) => ({ object: "object access", field: "field access", recordType: "the record type", layout: "the page layout", page: "the Lightning page" }[c.key]));
    headline = `Nothing found that hides ${fldL} from ${u}, but ${names.length === 1 ? "one check is" : "some checks are"} not settled: ${names.join(", ")}.${checks.page.state === "depends" ? ` The Lightning page shows it only for some records.` : ""}`;
  } else {
    answer = "visible";
    headline = `Nothing hides ${fldL} from ${u}: they can read the object and the field, and it is on the page. If they still cannot see it, check that they open the same record type and app, and that the field has a value (empty fields can be hidden on some pages).`;
  }
  const todo = ordered.filter((c) => c.state === "hides").flatMap((c) => c.todo).concat(ordered.filter((c) => c.state === "unsure" || c.state === "depends").flatMap((c) => c.todo));
  const tech = technicalDetails(facts);
  const notes = [];
  if (facts.user?.isActive === false) notes.push(`${u} is not an active user, so they cannot sign in at all.`);
  // These two belong to the Lightning page check, so they sit on that row (and under it in the copy text), not in Notes.
  checks.page.notes = [];
  if (page.mode === "known" || page.mode === "unknown") checks.page.notes.push("The Lightning page is worked out from the app the user used last. They may use other apps, which can have other pages.");
  if (page.mode !== "unreadable") checks.page.notes.push("Only the page for large screens (a desktop browser) is checked, not the phone or tablet page.");
  return { answer, headline, checks: ordered, todo, notes, tech, firstKey: first?.key || null, pageMode: page.mode };
}

function technicalDetails(facts) {
  const raws = [];
  const walk = (name, part) => { if (part && part.state === "unreadable" && part.raw) raws.push(`${name}: ${part.raw}`); };
  for (const k of ["objectAccess", "fieldAccess", "profile", "permissionSets", "layout"]) walk(k, facts[k]);
  walk("lightning pages", facts.pages?.candidates);
  walk("app", facts.pages?.app);
  for (const p of facts.pages?.candidates?.list || []) walk(`page ${p.devName}`, p);
  for (const x of facts.extraProblems || []) raws.push(x);
  return raws;
}

// ---------- copy ----------

const STAMP = (d) => d.toISOString().slice(0, 16).replace("T", " ") + " UTC";
export const whenStamp = (d) => STAMP(d);

/** Plain text for a ticket: the headline, every check, what to change. No Ids. */
export function copyText(result, facts, { orgName = "", when = "" } = {}) {
  const lines = [];
  const rt = facts.recordType ? `, record type "${facts.recordType.name}"` : "";
  lines.push(`Why can't ${facts.user?.name || "this user"} see ${facts.field?.label || facts.field?.api}? (${facts.object?.label || facts.object?.api}${rt})`);
  if (orgName) lines.push(`Org: ${orgName}`);
  lines.push("", result.headline, "", "What was checked:");
  result.checks.forEach((c, i) => {
    lines.push(`${i + 1}. ${c.title}  [${STATE_WORDS[c.state]}]`, `   ${c.text}`);
    for (const l of c.lines) lines.push(`   - ${l}`);
    for (const n of c.notes || []) lines.push(`   Note: ${n}`);
  });
  if (result.todo.length) { lines.push("", "What to change:"); for (const t of result.todo) lines.push(`- ${t}`); }
  if (result.notes.length) { lines.push("", "Notes:"); for (const n of result.notes) lines.push(`- ${n}`); }
  if (when) lines.push("", `Checked ${when}.`);
  return lines.join("\n");
}

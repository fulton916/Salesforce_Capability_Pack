// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Criteria of a rule (field, operation, value, with an optional boolean filter) checked against ONE record's own values, in plain
// words. Pure: no browser, no network. Shared by the record access page (sharing rule criteria) and the case routing page
// (case assignment rule entries). The answer is three-valued: "yes", "no" (only when certain) or "maybe"; anything that cannot be
// worked out is "maybe", never a guess.
//
// Salesforce writes a picklist by its LABEL and a record type by its NAME in a rule, while the record holds the API value and the Id,
// so `desc` (the object's describe facts, see `describeFacts`) maps between them.
//
// Option `blankNumberIsNo` of `checkCriteria` (default off): a blank NUMERIC field (int, double, currency, percent, long) then gives "no" for
// lessThan and greaterThan, never "maybe" (seen live: Salesforce sharing rules do not share a record whose number is blank). lessOrEqual and
// greaterOrEqual on a blank stay "maybe" (not verified), and so do dates and text. The record access page turns it on for sharing and guest
// rules; the case routing page does not pass it, so its answers are exactly what they were.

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

function evalTerm(op, recordValue, ruleValue, meta, opts = {}) {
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
      if (opts.blankNumberIsNo && rv === "" && (op === "lessThan" || op === "greaterThan") && meta.field && NUMERIC.has(meta.field.type)) return "no";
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
 *  `opts.blankNumberIsNo` (see the header) is off unless the caller turns it on. {state: yes|no|maybe, words, detail}. */
export function checkCriteria(rule, values, desc, opts = {}) {
  const terms = rule.criteria || [];
  const word = (c) => `${fieldLabelOf(c.field, desc)} ${OP_WORDS[c.op] || c.op} ${c.value === "" ? "(empty)" : c.value}`;
  const words = terms.map(word).join(rule.booleanFilter ? "; " : " and ") + (rule.booleanFilter && terms.length > 1 ? ` (logic: ${rule.booleanFilter})` : "");
  if (!terms.length) return { state: "maybe", words: "no criteria were listed", detail: "" };
  const lookup = (f) => (values && Object.prototype.hasOwnProperty.call(values, f) ? values[f] : undefined);
  const results = terms.map((c) => evalTerm(c.op, lookup(c.field), c.value, fieldMeta(c.field, desc), opts));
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

/** The criteria of a rule in plain words, with the field LABELS from `desc`. With `numbered` each term gets its number, so a boolean
 *  filter such as "1 AND (2 OR 3)" can be read: "1. Origin equals Email; 2. Priority equals High (logic: 1 AND 2)". */
export function criteriaWords(rule, desc, { numbered = false } = {}) {
  const terms = rule.criteria || [];
  if (!terms.length) return "no criteria were listed";
  const word = (c, i) => `${numbered && terms.length > 1 ? `${i + 1}. ` : ""}${fieldLabelOf(c.field, desc)} ${OP_WORDS[c.op] || c.op} ${c.value === "" ? "(empty)" : c.value}`;
  return terms.map(word).join(rule.booleanFilter ? "; " : " and ") + (rule.booleanFilter && terms.length > 1 ? ` (logic: ${rule.booleanFilter})` : "");
}

/** What the criteria need from an object's describe: each wanted field's label, type and picklist (value and label), and the record types.
 *  `d` is the answer of the describe call; `wanted` the field API names the rules use. */
export function describeFacts(d, wanted) {
  const byLower = new Map((d.fields || []).map((f) => [String(f.name).toLowerCase(), f]));
  const fields = {};
  for (const w of wanted) {
    const f = byLower.get(w.toLowerCase());
    if (f) fields[w.toLowerCase()] = { name: f.name, label: f.label || f.name, type: f.type, picklist: (f.picklistValues || []).map((p) => ({ value: p.value, label: p.label ?? p.value })) };
  }
  const recordTypes = (d.recordTypeInfos || []).filter((r) => r.recordTypeId).map((r) => ({ id: r.recordTypeId, name: r.name || "", developerName: r.developerName || "" }));
  return { fields, recordTypes };
}

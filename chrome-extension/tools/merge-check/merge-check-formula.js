// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Works out whether the kept account of a merge breaks a validation rule. Pure: no browser, no network, no eval.
//
// `evaluateRule(formula, {fields, values, notReturned})` returns {mark: "refuse" | "pass" | "unknown", why}. A validation
// rule's formula is TRUE when the record is bad, so TRUE is "refuse" and FALSE is "pass". Only the forms listed in
// docs/tools/merge-check.md are worked out. Everything else is "unknown", and when in doubt it is "unknown": a rule that
// was not worked out must never be shown as passing. It never throws.

export const SYSTEM_FIELDS = new Set(["Id", "IsDeleted", "MasterRecordId", "SystemModstamp", "LastModifiedDate", "LastModifiedById", "LastActivityDate", "LastViewedDate", "LastReferencedDate", "PhotoUrl"]);
export const CREATED_FIELDS = new Set(["CreatedDate", "CreatedById"]);
// A merge can change these on the kept account, or their value at the merge is not known.
const CHANGED_BY_MERGE = new Set([...SYSTEM_FIELDS, ...CREATED_FIELDS, "IsPartner", "IsCustomerPortal"].map((n) => n.toLowerCase()));

const MAX_DEPTH = 100;
// Functions that cannot fail while running. Any other function, and any calculation, could.
const NO_FAIL = new Set(["AND", "OR", "NOT", "ISBLANK", "ISNULL", "ISPICKVAL", "TEXT", "ISCHANGED", "ISNEW", "PRIORVALUE", "BEGINS", "CONTAINS", "INCLUDES", "LEN", "TODAY", "NOW"]);
const TEXT_TYPES = new Set(["string", "phone", "email", "url", "textarea"]);
const NUMBER_TYPES = new Set(["int", "double", "currency"]);
const BLANK_TYPES = new Set([...TEXT_TYPES, ...NUMBER_TYPES, "percent", "date", "datetime", "time", "reference", "id"]);
const SHORT_TEXTAREA = 255;
const SHOWN_VALUE = 60;

const NOT_READ = "the formula could not be read completely by this page";
const notWorkedOut = (what) => `it uses ${what}, which this page does not work out`;
const CALCULATION = "it does a calculation or joins text, which this page does not work out";
const OTHER_COMPARISON = "it compares things in a way this page does not work out";
// && before || was measured in one test org only, so a mix without parentheses is still not worked out.
const MIXED_AND_OR = new Error("it mixes && and || without parentheses, which this page does not work out");

// ---------- reading the formula ----------

const TOKEN = /(\s+)|(\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*')|((?:\d+(?:\.\d+)?|\.\d+)(?![A-Za-z0-9_$.]))|([A-Za-z_$][A-Za-z0-9_$]*(?:\.[A-Za-z_$][A-Za-z0-9_$]*)*(?![A-Za-z0-9_$.]))|(==|<>|!=|<=|>=|&&|\|\||\/(?!\*)|[=<>!&+\-*^(),])/y;

function tokens(formula) {
  const out = [];
  TOKEN.lastIndex = 0;
  while (TOKEN.lastIndex < formula.length) {
    const at = TOKEN.lastIndex;
    const m = TOKEN.exec(formula);
    if (!m) throw new Error(NOT_READ);
    const [all, space, comment, string, number, name, op] = m;
    if (space || comment) continue;
    if (string) {
      const value = string.slice(1, -1).replace(/\\([\s\S])/g, (whole, c) => {
        if (c !== '"' && c !== "'" && c !== "\\") throw new Error(NOT_READ);
        return c;
      });
      out.push({ t: "string", value, at });
    } else if (number) out.push({ t: "number", value: number, at });
    else if (name) out.push({ t: "name", value: name, at });
    else out.push({ t: "op", value: op || all, at });
  }
  return out;
}

/** A node with its depth and whether anything under it could fail while running. */
function node(k, args, more = {}) {
  let depth = 1;
  let risky = k === "arith" || (k === "call" && !NO_FAIL.has(more.name));
  for (const a of args) {
    depth = Math.max(depth, a.depth + 1);
    risky ||= a.risky;
  }
  if (depth > MAX_DEPTH) throw new Error(NOT_READ);
  return { k, args, depth, risky, ...more };
}

function parse(formula) {
  const list = tokens(formula);
  let pos = 0;
  let nesting = 0;
  const peek = () => list[pos];
  const isOp = (...ops) => peek()?.t === "op" && ops.includes(peek().value);
  const expect = (op) => {
    if (!isOp(op)) throw new Error(NOT_READ);
    pos++;
  };

  // A run of the same level is one node, so a long chain does not count as deep.
  const chain = (next, ops, make) => () => {
    const args = [next()];
    while (isOp(...ops)) { pos++; args.push(next()); }
    return args.length === 1 ? args[0] : make(args);
  };
  const compare = (next, ops) => () => {
    let left = next();
    while (isOp(...ops)) {
      const op = list[pos++].value;
      left = node("cmp", [left, next()], { op: op === "==" ? "=" : op === "!=" ? "<>" : op });
    }
    return left;
  };
  const arith = (args) => node("arith", args);

  const unary = () => {
    if (++nesting > MAX_DEPTH) throw new Error(NOT_READ);
    let out;
    if (isOp("!")) {
      pos++;
      out = node("not", [unary()]);
    } else if (isOp("-", "+")) {
      const sign = list[pos++];
      // A minus directly on a number is a number; any other sign is a calculation.
      if (sign.value === "-" && peek()?.t === "number" && peek().at === sign.at + 1) out = number(`-${list[pos++].value}`);
      else out = arith([unary()]);
    } else out = primary();
    nesting--;
    return out;
  };
  const number = (text) => node("lit", [], { type: "number", value: Number(text), inexact: text.replace(/[-.]/g, "").replace(/^0+/, "").length > 15 });
  const power = chain(unary, ["^"], arith);
  const product = chain(power, ["*", "/"], arith);
  const sum = chain(product, ["+", "-", "&"], arith);
  const relation = compare(sum, ["<", "<=", ">", ">="]);
  const equality = compare(relation, ["=", "==", "<>", "!="]);
  // Stops the whole rule wherever the mix sits: it is thrown while reading, before anything is worked out.
  const or = () => {
    let bareAnd = false;
    const and = chain(equality, ["&&"], (args) => {
      bareAnd = true;
      return node("and", args);
    });
    return chain(and, ["||"], (args) => {
      if (bareAnd) throw MIXED_AND_OR;
      return node("or", args);
    })();
  };

  function primary() {
    const tok = list[pos++];
    if (!tok) throw new Error(NOT_READ);
    if (tok.t === "number") return number(tok.value);
    if (tok.t === "string") return node("lit", [], { type: "text", value: tok.value });
    if (tok.t === "op") {
      if (tok.value !== "(") throw new Error(NOT_READ);
      const inner = or();
      expect(")");
      return inner;
    }
    const upper = tok.value.toUpperCase();
    if (isOp("(")) {
      pos++;
      const args = [];
      if (!isOp(")")) {
        args.push(or());
        while (isOp(",")) { pos++; args.push(or()); }
      }
      expect(")");
      return node("call", args, { name: upper });
    }
    if (upper === "TRUE" || upper === "FALSE") return node("lit", [], { type: "bool", value: upper === "TRUE" });
    return node("name", [], { name: tok.value });
  }

  const out = or();
  if (pos < list.length) throw new Error(NOT_READ);
  return out;
}

// ---------- the values ----------

const unknown = (stop) => ({ v: null, why: [], stop });
const known = (v, why = []) => ({ v, why, stop: "" });
const isBlank = (v) => v === null || v === "";
/** A value as the "why" shows it: on one line, shortened. Comparisons use the value as it is. */
const shown = (value) => {
  const v = value.replace(/\s+/g, " ");
  return `"${v.length > SHOWN_VALUE ? `${v.slice(0, SHOWN_VALUE)}…` : v}"`;
};
const labelOf = (f) => (f.type === "reference" ? String(f.label || f.name).replace(/ ID$/, "") : f.label || f.name);
const valueWords = (f, v) => {
  if (isBlank(v)) return `${labelOf(f)} is empty`;
  // A raw Id tells an admin nothing.
  if (f.type === "reference" || f.type === "id") return `${labelOf(f)} is filled in`;
  return `${labelOf(f)} is ${typeof v === "string" ? shown(v) : v}`;
};

/** The field a name stands for, with the kept account's value: {f, value}, or {stop}. */
function fieldOf(name, record) {
  if (name.startsWith("$")) return { stop: notWorkedOut(name.split(".")[0]) };
  if (name.includes(".")) return { stop: `it reads ${name}, which is on another record` };
  if (name.toUpperCase() === "NULL") return { stop: notWorkedOut("NULL") };
  const key = name.toLowerCase();
  if (CHANGED_BY_MERGE.has(key)) return { stop: `it uses ${name}, a field that a merge can change or that this page does not work out` };
  const f = record.fields.get(key);
  if (!f) return { stop: `${name} is a field you cannot see or does not exist` };
  if (f.calculated) return { stop: `${labelOf(f)} is a formula or roll-up field, which Salesforce works out again at the merge` };
  if (f.type === "encryptedstring" || f.encrypted) return { stop: `${labelOf(f)} is encrypted` };
  if (f.type === "address" || f.type === "location" || record.compound.has(f.name)) return { stop: `${labelOf(f)} is a field made of several parts` };
  const value = record.values[f.name];
  if (record.notReturned.has(f.name) || value === undefined) return { stop: `Salesforce did not return the value of ${labelOf(f)}` };
  return { f, value };
}

/** Why an expression that has no value here stopped the rule. */
function stopFor(n, record) {
  if (n.k === "arith") return CALCULATION;
  const r = evaluate(n, record);
  return r.v === null ? r.stop : OTHER_COMPARISON;
}

/** true, false, or null when the two differ only in letter case or in spaces and line breaks. */
function sameText(a, b) {
  if (a === b) return true;
  const plain = (s) => s.normalize("NFKC").replace(/[\s\u200B-\u200D\u2060\uFEFF]+/g, "").toUpperCase().toLowerCase();
  return plain(a) === plain(b) ? null : false;
}
const caseOrSpaces = (f) => `${labelOf(f)} differs from the text in the rule only in capital letters or spaces`;

/** One side of a comparison that is a field, or TEXT(picklist): {f, value, picked} or {stop}. null: it is neither. */
function operand(n, record) {
  if (n.k === "name") return fieldOf(n.name, record);
  if (n.k !== "call" || n.name !== "TEXT" || n.args.length !== 1 || n.args[0].k !== "name") return null;
  const found = fieldOf(n.args[0].name, record);
  if (found.stop) return found;
  if (found.f.type !== "picklist") return { stop: "it uses TEXT on a field that is not a picklist" };
  return { ...found, picked: true };
}

function compare(n, record) {
  const [a, b] = n.args;
  const aLit = a.k === "lit", bLit = b.k === "lit";
  if (aLit && bLit) return unknown(OTHER_COMPARISON);
  const sides = [a, b].map((x) => (x.k === "lit" ? null : operand(x, record) || { stop: x.k === "call" && x.name !== "TEXT" ? callStop(x, record) : stopFor(x, record) }));
  const stopped = sides.find((s) => s?.stop);
  if (stopped) return unknown(stopped.stop);
  if (!aLit && !bLit) return unknown("it compares two fields, which this page does not work out");
  const lit = aLit ? a : b;
  const { f, value, picked } = sides[aLit ? 1 : 0];
  const label = labelOf(f);
  const equality = n.op === "=" || n.op === "<>";
  const mismatch = `it compares ${label} with a kind of value this page does not work out`;
  const answer = (equal) => (n.op === "=" ? equal : !equal);

  if (f.type === "boolean" && !picked) {
    if (!equality || lit.type !== "bool" || typeof value !== "boolean") return unknown(mismatch);
    return known(answer(value === lit.value), [`${label} is ${value ? "checked" : "not checked"}`]);
  }
  if (f.type === "percent") return unknown(`${label} is a percent field, which a formula reads differently from what this page is given`);
  if (f.type === "date" || f.type === "datetime" || f.type === "time") return unknown(`${label} is a date or time, which this page does not compare`);
  if (f.type === "reference" || f.type === "id") return unknown(`${label} is a lookup or Id field, which this page does not compare`);
  if (f.type === "picklist" && !picked) return unknown(`${label} is a picklist compared without TEXT or ISPICKVAL`);
  if (f.type === "textarea" && !picked && !(f.length <= SHORT_TEXTAREA && !f.htmlFormatted)) return unknown(`${label} is long or rich text, which this page does not compare`);
  const text = picked || TEXT_TYPES.has(f.type);
  if (!text && !NUMBER_TYPES.has(f.type)) return unknown(mismatch);
  if (lit.type !== (text ? "text" : "number")) return unknown(mismatch);
  if (text && !equality) return unknown("it compares text with < or >, which this page does not work out");
  if (isBlank(value)) return unknown(`${label} is empty, and this page does not work out how Salesforce compares an empty value`);
  if (typeof value !== (text ? "string" : "number")) return unknown(mismatch);
  const why = [valueWords(f, value)];
  if (text) {
    if (!lit.value.trim()) return unknown(`it compares ${label} with an empty text, which this page does not work out`);
    const equal = sameText(value, lit.value);
    return equal === null ? unknown(caseOrSpaces(f)) : known(answer(equal), why);
  }
  if (lit.inexact || !(Math.abs(value) < 1e15) || !(Math.abs(lit.value) < 1e15)) return unknown(`${label} is compared with a number too long for this page to compare exactly`);
  const [x, y] = aLit ? [lit.value, value] : [value, lit.value];
  const result = { "=": x === y, "<>": x !== y, "<": x < y, "<=": x <= y, ">": x > y, ">=": x >= y }[n.op];
  return known(result, why);
}

function isBlankCall(n, record) {
  const found = n.args.length === 1 ? operand(n.args[0], record) : null;
  if (!found) return unknown(n.args.length === 1 ? stopFor(n.args[0], record) : "ISBLANK does not have one value to look at");
  if (found.stop) return unknown(found.stop);
  const { f, value, picked } = found;
  if (!picked && !BLANK_TYPES.has(f.type)) return unknown(`it uses ISBLANK on ${labelOf(f)}, a kind of field this page does not work that out for`);
  return known(isBlank(value), [valueWords(f, value)]);
}

function isPickval(n, record) {
  const [field, lit] = n.args;
  if (n.args.length !== 2 || field.k !== "name" || lit.k !== "lit" || lit.type !== "text") return unknown("it uses ISPICKVAL in a way this page does not work out");
  const found = fieldOf(field.name, record);
  if (found.stop) return unknown(found.stop);
  const { f, value } = found;
  if (f.type !== "picklist" || !(isBlank(value) || typeof value === "string")) return unknown("it uses ISPICKVAL on a field that is not a picklist");
  const why = [valueWords(f, value)];
  if (isBlank(value) || lit.value === "") return known(isBlank(value) && lit.value === "", why);
  const equal = sameText(value, lit.value);
  return equal === null ? unknown(caseOrSpaces(f)) : known(equal, why);
}

/** AND (decides on false) and OR (decides on true). */
function combine(args, decider, record) {
  if (!args.length) return unknown("AND or OR has nothing in it");
  const results = args.map((a) => evaluate(a, record));
  // An unknown part that could fail while running leaves the whole thing unknown, whatever the other parts say.
  const failing = results.find((r, i) => r.v === null && args[i].risky);
  if (failing) return unknown(failing.stop);
  const deciding = results.filter((r) => r.v === decider);
  if (deciding.length) return known(decider, deciding.flatMap((r) => r.why));
  const open = results.find((r) => r.v === null);
  if (open) return unknown(open.stop);
  return known(!decider, results.flatMap((r) => r.why));
}

function negate(args, record) {
  if (args.length !== 1) return unknown("NOT does not have one value to turn around");
  const r = evaluate(args[0], record);
  return r.v === null ? r : known(!r.v, r.why);
}

/** Why a function used where a value is compared stopped the rule. */
function callStop(n, record) {
  const r = call(n, record);
  return r.v === null ? r.stop : `it compares the result of ${n.name} with something, which this page does not work out`;
}

function call(n, record) {
  if (n.name === "AND") return combine(n.args, false, record);
  if (n.name === "OR") return combine(n.args, true, record);
  if (n.name === "NOT") return negate(n.args, record);
  if (n.name === "ISBLANK") return isBlankCall(n, record);
  if (n.name === "ISPICKVAL") return isPickval(n, record);
  return unknown(notWorkedOut(n.name));
}

/** A yes or no: {v: true | false | null, why: [what decided it], stop: what stopped it}. */
function evaluate(n, record) {
  if (n.k === "and") return combine(n.args, false, record);
  if (n.k === "or") return combine(n.args, true, record);
  if (n.k === "not") return negate(n.args, record);
  if (n.k === "call") return call(n, record);
  if (n.k === "cmp") return compare(n, record);
  if (n.k === "arith") return unknown(CALCULATION);
  if (n.k === "lit") return n.type === "bool" ? known(n.value) : unknown("it is not a yes or no question this page can read");
  const found = fieldOf(n.name, record);
  if (found.stop) return unknown(found.stop);
  const { f, value } = found;
  if (f.type !== "boolean" || typeof value !== "boolean") return unknown(`${labelOf(f)} is used as a yes or no but is not a checkbox`);
  return known(value, [`${labelOf(f)} is ${value ? "checked" : "not checked"}`]);
}

export function evaluateRule(formula, { fields = [], values = {}, notReturned = [] } = {}) {
  const mark = (m, why) => ({ mark: m, why });
  try {
    if (typeof formula !== "string" || !formula.trim()) return mark("unknown", "Salesforce does not show this rule's formula");
    const record = {
      fields: new Map(fields.map((f) => [f.name.toLowerCase(), f])),
      // Name is made of parts for a person account, but its own value is what a formula reads.
      compound: new Set(fields.map((f) => f.compoundFieldName).filter((n) => n && n !== "Name")),
      values,
      notReturned: new Set(notReturned),
    };
    const r = evaluate(parse(formula), record);
    if (r.v === null) return mark("unknown", r.stop || NOT_READ);
    const why = [...new Set(r.why)].join("; ") || `the formula is always ${r.v ? "true" : "false"}`;
    return mark(r.v ? "refuse" : "pass", why);
  } catch (e) {
    return mark("unknown", e === MIXED_AND_OR ? e.message : NOT_READ);
  }
}

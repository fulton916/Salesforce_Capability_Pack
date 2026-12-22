// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The logic of "Why is this account in this territory, or not?". Pure: no browser, no network.
//
// `analyze(facts)` turns what territory-check-read.js read (schema "sf-territory-check/1") into the answer for every territory of the
// chosen model, and `territoryAnswer(model, id)` into the words for one of them. Every rule line is checked by `checkCriteria` of
// shared/criteria.js (this file only adapts what goes in, see `adaptLine`), and so is the filter logic of a rule.
// The rules here were measured in a Developer Edition org, see docs/tools/territory-check.md. Do not add one from memory.

import { checkCriteria, OP_WORDS } from "../../shared/criteria.js";
import { recordIdFromUrl } from "../../shared/recordid.js";

export const FACTS_SCHEMA = "sf-territory-check/1";
export const CRITERIA_OPTIONS = { blankOrderIsNo: true, blankDateIsNo: true, emptyLimitIsNo: true, numberList: true, textOrder: true, dateTimes: true };

export const NOT_CHECKED = [
  "Whether Setup's \"Run Rules\" button also uses rules that are switched off. It was not tested: this page ignores them, as saving an account does.",
  "The territories of opportunities and leads.",
  "Who can see the account, and what they can do with it, because of the territory.",
  "The check uses the account, the rules and the territories as they are now, not as they were when the account was last saved.",
];

export const SAVE_BOX = "Evaluate this account against territory rules on save";
export const ADVICE = `What to do: open the account, choose Edit, tick "${SAVE_BOX}" and save it, or run the rules for this model in Setup.`;
export const PLANNING_ADVICE = "What to do: run the rules for this model in Setup.";
/** What to do depends on the model's state. Saving an account runs the rules of the active model only; for any other state than Active and
 *  Planning it was not checked whether rules can be run, so there is no advice. */
const adviceFor = (state) => (state === "Active" ? ADVICE : state === "Planning" ? PLANNING_ADVICE : "");

export const plural = (n, one, many) => (n === 1 ? one : many);
const lower = (s) => String(s ?? "").toLowerCase();
const key = (id) => String(id || "").slice(0, 15);
const AND_LIST = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);

export function dateTimeText(iso, timeZone) {
  const at = new Date(iso || "");
  if (Number.isNaN(at.getTime())) return "a date that is not known";
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timeZone || undefined, day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute}`;
}

// ---------- the account typed or passed in ----------

/** {id} of an account, from an Id or a link; otherwise {problem} in plain words. */
export function accountIdFrom(input) {
  const s = String(input ?? "").trim();
  if (!s) return { problem: "Enter an account Id or paste the address of the account page." };
  const id = recordIdFromUrl(s);
  if (!id) return { problem: "That is not an account Id or the address of an account page." };
  if (!id.startsWith("001")) return { problem: "That is another kind of record, not an account. Open an account and copy its address." };
  return { id };
}

/** The model to show first: the active one, else the newest (by the date it was made, then by its Id). "" when there is none. */
export function chooseModel(models) {
  const list = models || [];
  const active = list.find((m) => m.state === "Active");
  if (active) return active.id;
  const newest = [...list].sort((a, b) => String(b.created || "").localeCompare(String(a.created || "")) || String(b.id).localeCompare(String(a.id)));
  return newest[0]?.id || "";
}

// ---------- the account's fields ----------

/** What the page keeps of the Account describe: {fields: {lowercase name: {name, label, type, relationshipName, picklist}}, recordTypes, multiCurrency}. */
export function describeAccount(d) {
  const fields = {};
  for (const f of d?.fields || []) {
    fields[lower(f.name)] = { name: f.name, label: f.label || f.name, type: f.type, relationshipName: f.relationshipName || "", picklist: (f.picklistValues || []).map((p) => ({ value: p.value, label: p.label ?? p.value })) };
  }
  const recordTypes = (d?.recordTypeInfos || []).filter((r) => r.recordTypeId).map((r) => ({ id: r.recordTypeId, name: r.name || "", developerName: r.developerName || "" }));
  return { fields, recordTypes, multiCurrency: !!fields.currencyisocode };
}

const PREFIX = /^account\./i;
const IDENT = /^[A-Za-z][A-Za-z0-9_]*$/;
/** "Account.Industry" -> "Industry"; null when the line is not about the account itself. */
export function fieldOf(itemField) {
  const s = String(itemField || "");
  if (!PREFIX.test(s)) return null;
  const name = s.slice(8);
  return IDENT.test(name) ? name : null;
}

/** The key of a field's value in `facts.account.values`: a reference is read by the name it points to. "" when it cannot be read. */
export function valueKey(meta) {
  if (!meta) return "";
  if (meta.type !== "reference") return meta.name;
  return IDENT.test(meta.relationshipName || "") ? `${meta.relationshipName}.Name` : "";
}

const TEXT_TYPES = new Set(["string", "textarea", "email", "phone", "url", "combobox", "picklist"]);
const NUMBER_TYPES = new Set(["int", "double", "currency", "long"]);
const DATE_TYPES = new Set(["date", "datetime"]);
const EQUALITY = ["equals", "notEqual"];
const TEXTUAL = ["contains", "notContain", "startsWith"];
const ORDERING = ["lessThan", "greaterThan", "lessOrEqual", "greaterOrEqual"];
const isNumber = (s) => s !== "" && Number.isFinite(Number(s));

/** Field names to SELECT for these rule lines: `plain` are the account's own fields, `names` the names a reference points to. */
export function fieldsNeeded(items, describe) {
  const plain = new Set();
  const names = new Set();
  for (const it of items || []) {
    const name = fieldOf(it.field);
    const meta = name && describe?.fields?.[lower(name)];
    if (!meta || !IDENT.test(meta.name)) continue;
    if (meta.type === "reference") { if (valueKey(meta)) names.add(valueKey(meta)); }
    else plain.add(meta.name);
  }
  return { plain: [...plain], names: [...names] };
}

/** One rule line as `checkCriteria` can read it: {meta (the field type it is checked as), value (the account's, or undefined: may match),
 *  written (the rule's), why (why it cannot be worked out, or "")}. */
function adaptLine(item, describe, values) {
  const name = fieldOf(item.field);
  const meta = name ? describe?.fields?.[lower(name)] : null;
  const written = item.value === null || item.value === undefined ? "" : String(item.value);
  // `unseen`: something was not read or not seen, as opposed to a comparison that cannot be certain
  const no = (why, unseen = false) => ({ name, meta: { name: name || "", label: meta?.label || name || item.field, type: "unknown", picklist: [] }, value: undefined, written, why, unseen, real: meta });
  if (!name) return no("this line is not about a field of the account itself", true);
  if (!describe) return no("the account's fields could not be read", true);
  if (!meta) return no("this field was not read: it is not among the fields you can see", true);
  const k = valueKey(meta);
  if (!k) return no("this kind of field was not tested");
  if (!values || !Object.prototype.hasOwnProperty.call(values, k)) return no("the account's value could not be read", true);
  const raw = values[k];
  const t = meta.type;
  const op = item.op;
  const list = written.split(",").map((v) => v.trim());
  const ok = (type, value, shownWritten = written) => ({ name, meta: { ...meta, type }, value: value === null || value === undefined ? null : String(value), written: shownWritten, why: "", real: meta });
  if (t === "reference") return [...EQUALITY, ...TEXTUAL, ...ORDERING].includes(op) ? ok("string", raw) : no("this comparison of a name was not tested");
  if (t === "multipicklist") return [...EQUALITY, "includes", "excludes"].includes(op) ? ok("string", raw) : no("this comparison on a multi-select field was not tested");
  if (TEXT_TYPES.has(t)) return [...EQUALITY, ...TEXTUAL, ...ORDERING].includes(op) ? ok("string", raw) : no("this comparison was not tested");
  if (t === "boolean") {
    if (!EQUALITY.includes(op) || !list.every((v) => v === "1" || v === "0")) return no("this comparison on a checkbox was not tested");
    return ok("string", raw === true ? "1" : raw === false ? "0" : raw);
  }
  if (NUMBER_TYPES.has(t)) {
    if (t === "currency" && describe.multiCurrency) return no("this org uses several currencies, and amounts were not tested with that");
    if (![...EQUALITY, ...ORDERING].includes(op)) return no("this comparison on a number was not tested");
    if (list.length > 1 && !list.every(isNumber)) return no("the rule's list of numbers has an empty or unusual part");
    return ok(t, raw);
  }
  if (DATE_TYPES.has(t)) {
    if (![...EQUALITY, ...ORDERING].includes(op)) return no("this comparison on a date was not tested");
    const blank = raw === null || raw === undefined || raw === "";
    if (written.trim() === "") return op === "equals" ? ok(t, raw) : no("an empty rule value with this comparison on a date was not tested");
    if (!blank && !list.every((v) => (t === "date" ? /^\d{4}-\d{2}-\d{2}( 00:00:00)?$/ : /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/).test(v))) {
      return no("the rule compares with a word such as TODAY, so the answer depends on the day the rules ran");
    }
    // a date is stored as "2026-12-31 00:00:00": only the day counts
    return ok(t, raw, t === "date" ? list.map((v) => v.replace(/ 00:00:00$/, "")).join(",") : written);
  }
  return no("this kind of field was not tested");
}

// ---------- the words of one line ----------

const rawBlank = (v) => v === null || v === undefined || v === "";

/** A picklist value as the account holds it, with its label where that differs (each value of a multi-select): the value is what a rule is
 *  compared with, the label is what people know it by. */
function picklistText(v, meta) {
  const values = meta.type === "multipicklist" ? String(v).split(";") : [String(v)];
  const label = (x) => (meta.picklist || []).find((p) => lower(p.value) === lower(x) && p.label !== p.value)?.label;
  if (!values.some(label)) return `"${v}"`;
  return AND_LIST(values.map((x) => (label(x) ? `"${x}" (label "${label(x)}")` : `"${x}"`)));
}

function accountText(line, values) {
  const k = valueKey(line.real);
  if (!k || !values || !Object.prototype.hasOwnProperty.call(values, k)) return "not read";
  const v = values[k];
  if (rawBlank(v)) return "empty";
  if (line.real.type === "boolean") return v === true ? "ticked" : "not ticked";
  // in UTC, like the rule's value next to it
  if (line.real.type === "datetime") return Number.isNaN(Date.parse(v)) ? `"${v}"` : `${new Date(v).toISOString().slice(0, 19).replace("T", " ")} (UTC)`;
  if (line.real.type === "picklist" || line.real.type === "multipicklist") return picklistText(v, line.real);
  if (NUMBER_TYPES.has(line.real.type)) return String(v);
  return `"${v}"`;
}

/** The rule's value in words. Salesforce reads a comma as "or" (also in a number), so the parts of a list are shown apart. */
function writtenText(item, meta) {
  const written = item.value === null || item.value === undefined ? "" : String(item.value);
  const one = (v) => {
    if (v === "") return "(empty)";
    if (meta?.type === "boolean") return v === "1" ? "ticked" : v === "0" ? "not ticked" : v;
    if (meta?.type === "date") return v.replace(/ 00:00:00/g, "");
    if (meta?.type === "datetime" && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(v)) return `${v} (UTC)`;
    return v;
  };
  return written.includes(",") ? written.split(",").map((v) => one(v.trim())).join(" or ") : one(written);
}

/** The written value of a number line when it looks like one number with thousands separators ("1,000"), else "". */
function commaNumber(item, meta) {
  const written = String(item.value ?? "").trim();
  return meta && NUMBER_TYPES.has(meta.type) && /^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(written) ? written : "";
}

/** Why a written value can never match, or "". */
function hintFor(item, meta, describe) {
  const written = item.value === null || item.value === undefined ? "" : String(item.value);
  const parts = written.split(",").map((v) => v.trim()).filter(Boolean);
  if (!meta || !parts.length) return "";
  const number = commaNumber(item, meta);
  if (number) return `Salesforce reads the comma as "or": this is ${writtenText(item, meta)}, not the one number ${number}.`;
  if (meta.type === "multipicklist" || meta.type === "picklist") {
    const values = new Set(meta.picklist.map((p) => lower(p.value)));
    const hit = parts.map((w) => meta.picklist.find((p) => lower(p.label) === lower(w) && !values.has(lower(w)))).filter(Boolean);
    if (!hit.length) return "";
    return `${AND_LIST(hit.map((p) => `"${p.label}" is the label of the value "${p.value}"`))}. Salesforce compares the value, not the label, so what the rule holds does not match that choice.`;
  }
  if (meta.type !== "reference") return "";
  const what = lower(meta.name) === "recordtypeid" ? "record type" : "record";
  if (parts.some((w) => /^[A-Za-z0-9]{15}([A-Za-z0-9]{3})?$/.test(w) && /^0[0-9A-Za-z]{2}/.test(w))) {
    return `The rule holds an Id. Salesforce compares the ${what}'s name, so an Id never matches.`;
  }
  if (what === "record type") {
    const rts = describe?.recordTypes || [];
    const api = parts.find((w) => rts.some((r) => lower(r.developerName) === lower(w) && lower(r.name) !== lower(w)) && !rts.some((r) => lower(r.name) === lower(w)));
    if (api) return `"${api}" is the API name of a record type. Salesforce compares its name, so it never matches.`;
  }
  return "";
}

export const RESULT_WORDS = { yes: "Yes", no: "No", maybe: "May match" };

// ---------- which lines decided a "no" ----------

// Salesforce allows at most 10 lines in a rule (measured, see docs/tools/territory-check.md), so the exact way below always applies.
const EXACT_LINES = 12;

/** The filter logic applied to given line answers, by `checkCriteria` itself: each line becomes a stand-in that gives that answer. */
function logicSays(answers, filter) {
  const desc = { fields: {} };
  const values = {};
  const criteria = answers.map((a, i) => {
    desc.fields[`x${i}`] = { name: `x${i}`, label: "", type: "string", picklist: [] };
    if (a !== "maybe") values[`x${i}`] = a === "yes" ? "y" : "n";
    return { field: `x${i}`, op: "equals", value: "y" };
  });
  return checkCriteria({ criteria, booleanFilter: filter }, values, desc).state;
}

/** The positions of the lines that caused a rule's "no". Without filter logic that is every "No" line. With filter logic it is the lines of
 *  every smallest set of lines that, answered the other way (yes <-> no), would stop the rule from saying no. So a "No" in an OR that another
 *  line meets is not marked, and a "Yes" under NOT is. With more than EXACT_LINES lines the sets are too many to try, and no line is marked. */
function decidingLines(answers, filter) {
  if (!filter) return new Set(answers.flatMap((a, i) => (a === "no" ? [i] : [])));
  const known = answers.flatMap((a, i) => (a === "maybe" ? [] : [i]));
  if (known.length > EXACT_LINES) return new Set();
  const found = [];
  const sets = Array.from({ length: (1 << known.length) - 1 }, (_, i) => known.filter((_, j) => ((i + 1) >> j) & 1)).sort((a, b) => a.length - b.length);
  for (const set of sets) {
    const turned = answers.map((a, i) => (set.includes(i) ? (a === "yes" ? "no" : "yes") : a));
    if (!found.some((f) => f.every((i) => set.includes(i))) && logicSays(turned, filter) !== "no") found.push(set);
  }
  return new Set(found.flat());
}

/** The lines of a rule with `fails` (it caused the rule's "no") and `note`. Worked out once, only for rules that are shown or named. */
function marked(r) {
  if (!r.decided) {
    r.decided = true;
    const deciding = r.result === "no" ? decidingLines(r.lines.map((l) => l.result), r.filter) : new Set();
    r.lines.forEach((l, i) => {
      l.fails = deciding.has(i);
      l.note = l.fails && l.result === "yes" ? "The logic counts this match against the rule." : "";
    });
  }
  return r.lines;
}

// ---------- the rules ----------

function evaluateRule(rule, items, describe, values, itemsRead) {
  const sorted = [...items].sort((a, b) => Number(a.sortOrder) - Number(b.sortOrder));
  const terms = [];
  const vals = {};
  const desc = { fields: {}, recordTypes: null };
  const lines = sorted.map((item, i) => {
    const a = adaptLine(item, describe, values);
    const f = `l${i}`;
    desc.fields[f] = { ...a.meta, name: f };
    if (a.value !== undefined) vals[f] = a.value;
    const term = { field: f, op: item.op, value: a.written };
    terms.push(term);
    const result = checkCriteria({ criteria: [term], booleanFilter: "" }, vals, desc, CRITERIA_OPTIONS).state;
    const meta = a.real;
    return {
      n: Number(item.sortOrder) || i + 1, label: meta?.label || a.name || item.field, opWords: OP_WORDS[item.op] || item.op, value: writtenText(item, meta),
      account: accountText({ real: meta }, values), result, why: result === "maybe" ? a.why || "this comparison is not certain" : "", unseen: result === "maybe" && !!a.unseen, hint: hintFor(item, meta, describe), commaNumber: commaNumber(item, meta),
    };
  });
  const filter = String(rule.filter || "").trim();
  const numbers = sorted.map((i) => Number(i.sortOrder));
  const fits = numbers.every((n, i) => n === i + 1) && (filter.match(/\d+/g) || []).every((n) => Number(n) >= 1 && Number(n) <= numbers.length);
  let result = "maybe";
  let problem = "";
  if (!itemsRead) problem = "The lines of this rule could not be read.";
  else if (!lines.length) problem = "No lines of this rule were found.";
  else if (!fits) problem = "The numbers of the filter logic do not fit the lines of this rule, so it could not be worked out.";
  else result = checkCriteria({ criteria: terms, booleanFilter: filter }, vals, desc, CRITERIA_OPTIONS).state;
  return { id: rule.id, name: rule.name || rule.developerName || rule.id, active: rule.active === true, filter, lines, result, problem, changed: latest([rule.lastModified, ...items.map((i) => i.lastModified)]) };
}

const latest = (dates) => dates.filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b)).pop() || "";

// ---------- the territories ----------

const readOk = (facts, part) => facts.parts?.[part]?.state === "read";

/** Parents first. Territories in a loop (or under one) are left out of the order and marked `loop`; a missing parent is marked `lost`. */
function order(territories) {
  const children = new Map(territories.map((t) => [key(t.id), []]));
  const roots = [];
  for (const t of territories) {
    const p = t.parentId ? children.get(key(t.parentId)) : null;
    if (p) p.push(key(t.id));
    else roots.push(key(t.id));
  }
  const out = [...roots];
  for (let i = 0; i < out.length; i++) out.push(...children.get(out[i]));
  return { out, children };
}

function buildTerritories(list) {
  const byKey = new Map(list.map((t) => [key(t.id), { id: t.id, name: t.name || t.developerName || t.id, developerName: t.developerName || "", parentId: t.parentId || "", path: [], loop: false, lost: false }]));
  const { out, children } = order(list);
  const reached = new Set(out);
  for (const k of out) {
    const t = byKey.get(k);
    const parent = t.parentId ? byKey.get(key(t.parentId)) : null;
    t.lost = !!t.parentId && !parent;
    t.path = parent ? [...parent.path, parent.name] : t.lost ? ["(a parent you cannot see)"] : [];
  }
  for (const [k, t] of byKey) if (!reached.has(k)) { t.loop = true; t.path = ["(parents in a circle)"]; }
  return { byKey, out, children };
}

export const pathText = (t) => [...t.path, t.name].join(" > ");

/**
 * Everything the page shows for the chosen model. Each rule is evaluated once, each territory once.
 */
export function analyze(facts, { timeZone = "" } = {}) {
  const account = facts.account || {};
  const models = facts.models || [];
  const model = models.find((m) => m.id === facts.modelId) || null;
  const failures = PART_WORDS.filter(([id]) => facts.parts?.[id] && facts.parts[id].state !== "read")
    .map(([id, words]) => ({ part: id, words, state: facts.parts[id].state, raw: facts.parts[id].raw || "" }));

  const rulesRead = readOk(facts, "rules") && readOk(facts, "items") && readOk(facts, "links");
  // lines and assignments are not asked without the rules, so only when the rules were read is one of the two named on its own
  const noLines = !readOk(facts, "items");
  const noLinks = !readOk(facts, "links");
  const rulesUnread = rulesRead ? "" : !readOk(facts, "rules") || (!noLines && !noLinks) ? "The rules could not be read"
    : noLines && noLinks ? "The lines of the rules and which rule is assigned to which territory could not be read"
      : noLines ? "The lines of the rules could not be read" : "Which rule is assigned to which territory could not be read";
  const allRules = new Map((facts.rules || []).map((r) => [key(r.id), r]));
  const itemsBy = new Map();
  for (const i of facts.items || []) {
    const k = key(i.ruleId);
    if (!itemsBy.has(k)) itemsBy.set(k, []);
    itemsBy.get(k).push(i);
  }
  const describe = readOk(facts, "describe") ? facts.describe : null;
  const values = facts.account?.values || {};
  const evaluated = new Map();
  const ruleOf = (k) => {
    if (!evaluated.has(k)) {
      const r = allRules.get(k);
      evaluated.set(k, evaluateRule(r, itemsBy.get(k) || [], describe, values, readOk(facts, "items")));
    }
    return evaluated.get(k);
  };

  const linksBy = new Map();
  for (const l of facts.links || []) {
    const k = key(l.territoryId);
    if (!linksBy.has(k)) linksBy.set(k, []);
    linksBy.get(k).push(l);
  }

  const { byKey, out, children } = buildTerritories(facts.territories || []);

  // 1. the rules assigned to each territory
  for (const [k, t] of byKey) {
    const rules = [];
    let hidden = 0;
    let hiddenOwnOnly = false;
    t.hiddenDown = false;
    for (const l of linksBy.get(k) || []) {
      const r = allRules.get(key(l.ruleId));
      if (!r) { hidden++; if (l.inherited) t.hiddenDown = true; else hiddenOwnOnly = true; continue; }
      if (r.objectType && r.objectType !== "Account") continue;
      rules.push({ rule: ruleOf(key(r.id)), inherited: l.inherited === true, linkChanged: l.lastModified || "" });
    }
    t.rules = rules;
    t.hidden = hidden;
    t.hiddenOwnOnly = hiddenOwnOnly;
  }

  // 1b. what comes down from above: every switched-on rule that "also applies to territories below" of every territory above, once each.
  // `out` has parents first. A territory in a circle of parents gets none: there is no "above" to follow.
  const NOTHING = new Map();
  for (const k of out) {
    const t = byKey.get(k);
    const parent = t.parentId ? byKey.get(key(t.parentId)) : null;
    let down = parent ? parent.down : NOTHING;
    if (parent) {
      const added = parent.rules.filter((x) => x.rule.active && x.inherited).map((x) => ({ from: parent, rule: x.rule, linkChanged: x.linkChanged }));
      if (parent.hiddenDown) added.push({ from: parent, hidden: true, rule: { id: `hidden ${parent.id}`, name: "(one you cannot see)", active: true, filter: "", lines: [], result: "maybe", problem: "This rule could not be found." } });
      if (added.length) down = new Map([...down, ...added.map((p) => [p.rule.id, p])]);
    }
    t.down = down;
    t.lostAbove = t.lost || !!parent?.lostAbove;
  }

  // 1c. each territory's own answer: its own switched-on rules and those from above. With no rule of its own it gets nobody.
  for (const t of byKey.values()) {
    const active = t.rules.filter((x) => x.rule.active);
    const mine = new Set(active.map((x) => x.rule.id));
    t.above = active.length || t.hidden ? [...(t.down || NOTHING).values()].filter((p) => !mine.has(p.rule.id)) : [];
    const counted = [...active, ...t.above];
    let own;
    if (!rulesRead) own = "maybe";
    else if (!active.length && !t.hidden) own = "no";
    else if (counted.some((x) => x.rule.result === "no")) own = "no";
    else if (t.hidden || t.lostAbove || t.loop) own = "maybe"; // something that may hold a further condition could not be seen
    else own = counted.every((x) => x.rule.result === "yes") ? "yes" : "maybe";
    t.own = own;
    t.inheritOnly = active.length > 0 && active.every((x) => x.inherited) && !t.hiddenOwnOnly;
  }

  // 2. what is true anywhere below each territory (children are done before their parents)
  for (let i = out.length - 1; i >= 0; i--) {
    const t = byKey.get(out[i]);
    t.below = { yes: null, maybe: null };
    for (const c of children.get(out[i])) {
      const ch = byKey.get(c);
      t.below.yes ||= ch.own === "yes" ? ch : ch.below.yes;
      t.below.maybe ||= ch.own === "maybe" ? ch : ch.below.maybe;
    }
  }

  // 3. what the rules say, and what is so
  const members = new Map((facts.members || []).map((m) => [key(m.territoryId), m]));
  const membersRead = readOk(facts, "members");
  for (const [k, t] of byKey) {
    let result = t.own;
    t.takers = [];
    t.takersSure = false;
    t.why = t.own === "no" ? (counted(t).some((x) => x.rule.result === "no") ? "line" : "noRule") : t.own === "maybe" ? "maybe" : "rules";
    if (t.own !== "no" && t.inheritOnly && !t.loop) {
      if (t.below.yes) { result = "no"; t.why = "lower"; }
      else if (t.below.maybe) { result = "maybe"; t.why = "lowerMaybe"; }
    }
    t.result = result;
    const m = members.get(k);
    t.member = m || null;
    t.inNow = !membersRead ? "unknown" : m ? (m.cause === "Territory2Manual" ? "manual" : "rule") : "no";
  }

  // who below really takes it, once every territory has its answer: the ones that get it by the rules, else the ones that may
  for (const [k, t] of byKey) {
    if (t.why !== "lower" && t.why !== "lowerMaybe") continue;
    const under = [];
    const next = [...children.get(k)];
    while (next.length) {
      const c = next.pop();
      under.push(byKey.get(c));
      for (const g of children.get(c)) next.push(g);
    }
    const yes = under.filter((x) => x.result === "yes");
    t.takersSure = yes.length > 0;
    t.takers = (yes.length ? yes : under.filter((x) => x.result === "maybe")).sort((a, b) => pathText(a).localeCompare(pathText(b)));
  }

  // was an undecided answer left open because something was not read or not seen? (not: a comparison that cannot be certain)
  const unseenHere = (t) => !!t.hidden || t.lostAbove || t.loop || counted(t).some((x) => x.rule.result === "maybe" && (x.hidden || !!x.rule.problem || x.rule.lines.some((l) => l.unseen)));
  for (const t of byKey.values()) t.unseen = t.result === "maybe" && (unseenHere(t) || (t.why === "lowerMaybe" && t.takers.some(unseenHere)));

  const all = [...byKey.values()].sort((a, b) => pathText(a).localeCompare(pathText(b)));
  const inNow = all.filter((t) => t.member);
  const disagree = all.filter((t) => (t.result === "yes" && t.inNow === "no") || (t.result === "no" && t.inNow === "rule"));
  const undecided = all.filter((t) => t.result === "maybe" && t.inNow !== "manual");
  const known = new Set(byKey.keys());
  const elsewhere = (facts.members || []).filter((m) => !known.has(key(m.territoryId)));
  const others = (facts.otherTerritories || []).map((o) => ({ name: o.name, modelName: models.find((x) => x.id === o.modelId)?.name || "another model" }));

  return {
    account, models, model, modelId: facts.modelId || "", tm: facts.tm || "on", readAt: facts.readAt, apiVersion: facts.apiVersion,
    failures, parts: facts.parts || {}, territories: byKey, all, inNow, disagree, undecided, others, othersUnnamed: Math.max(0, elsewhere.length - others.length),
    memberCount: (facts.members || []).length, rulesRead, rulesUnread, membersRead, territoriesRead: readOk(facts, "territories"), complete: !failures.length, raws: failures.filter((f) => f.raw).map((f) => `${f.words}: ${f.raw}`),
    timeZone,
  };
}

export const failureText = (f) => `${f.state === "stopped" ? "Not read, because you pressed Stop" : "Could not be read"}: ${f.words[0].toLowerCase()}${f.words.slice(1)}.`;

const PART_WORDS = [
  ["models", "The list of territory models"],
  ["members", "The territories the account is in"],
  ["territories", "The territories of this model"],
  ["rules", "The assignment rules"],
  ["items", "The lines of the rules"],
  ["links", "Which rule is assigned to which territory"],
  ["describe", "The list of account fields"],
  ["values", "The account's field values"],
  ["names", "The names behind the account's lookup fields"],
  ["others", "The names of territories in other models"],
];

// ---------- the answer for one territory ----------

const ownActive = (t) => t.rules.filter((x) => x.rule.active);
/** The switched-on rules that count for a territory: its own first, then the ones from above. */
const counted = (t) => [...ownActive(t), ...(t.above.length && (ownActive(t).length || t.hidden) ? t.above : [])];
/** A line's value as the headline quotes it. For a number that looks like it has thousands separators, the short form of the comma hint is
 *  kept in `said`, to go at the end of the headline, because the headline is what people paste. */
function quote(said, x, l) {
  if (l.commaNumber) said.add(` Note: "${l.commaNumber}" in the rule "${x.rule.name}" means ${l.value}, because Salesforce reads the comma as "or".`);
  return l.value;
}
const named = (t) => `"${t.name}" (${pathText(t)})`;
const OR_LIST = (xs) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} or ${xs[xs.length - 1]}`);
const ruleWords = (x) => `the rule "${x.rule.name}"${x.from ? ` of "${x.from.name}" above it` : ""}`;

/** A rule with filter logic that says "no": each line that decided it, with its Yes or No and the account's value. Facts only: what to change
 *  is not said. */
function logicFailText(x, said) {
  const r = x.rule;
  const lines = marked(r).filter((l) => l.fails).map((l) => `line ${l.n} (${l.label} ${l.opWords} ${quote(said, x, l)}) is ${RESULT_WORDS[l.result]}, ${l.label} is ${l.account}${l.result === "yes" ? ", and the logic counts that against the rule" : ""}`);
  return `${ruleWords(x)} does not match its filter logic ${r.filter}${lines.length ? `: ${lines.join("; ")}` : ""}`;
}

/** Why the account does not meet the rules of `t`, with the account's values. A rule without filter logic needs all its lines, so its failed
 *  lines are what it needs; a rule with filter logic names its deciding lines (`logicFailText`). */
function failedText(t, said) {
  const failed = counted(t).filter((x) => x.rule.result === "no");
  const texts = failed.map((x) => {
    const r = x.rule;
    if (r.filter) return logicFailText(x, said);
    const why = marked(r).filter((l) => l.fails);
    if (why.length === 1) {
      const l = why[0];
      return `${l.label} is ${l.account} and ${ruleWords(x)} needs ${l.label} ${l.opWords} ${quote(said, x, l)}`;
    }
    return `${ruleWords(x)} does not match: ${why.map((l) => `${l.label} is ${l.account} (needs: ${l.opWords} ${quote(said, x, l)})`).join("; ")}`;
  });
  return texts.join(failed.some((x) => x.rule.filter) ? ". Also, " : "; also ");
}

/** Why the answer of a territory could not be decided: every line that may match, with the account's value and the reason. */
function doubtText(t, said) {
  const out = [];
  for (const x of counted(t)) {
    const r = x.rule;
    if (r.result !== "maybe") continue;
    if (x.hidden) { out.push(`the account may match a rule of "${x.from.name}" above it that counts here too, but that rule could not be found`); continue; }
    const lines = r.lines.filter((l) => l.result === "maybe");
    if (r.problem) out.push(`${ruleWords(x)} may match (${r.problem.replace(/\.$/, "")})`);
    else if (!lines.length) out.push(`${ruleWords(x)} may match (its filter logic ${r.filter} could not be worked out)`);
    else for (const l of lines) out.push(`line ${l.n} of ${ruleWords(x)} may match: ${l.label} is ${l.account} and the line needs ${l.label} ${l.opWords} ${quote(said, x, l)} (${l.why})`);
  }
  if (t.hidden) out.push("the account may match a rule assigned here that could not be found (you may not be able to see it, or it was removed)");
  if (t.lostAbove) out.push("the account may match or miss a rule of a territory above that cannot be seen");
  if (t.loop) out.push("the parent territories form a circle, so the account may match or miss rules from above or below");
  return out.join("; ");
}

/** `"A"` or `"A" and "B"`, the territory's own rules first, then the ones from above with where they come from. */
function ruleNames(t) {
  const own = ownActive(t).map((x) => `"${x.rule.name}"`);
  const above = t.above.filter((x) => !x.hidden).map((x) => `"${x.rule.name}" of "${x.from.name}"`);
  return `${own.length === 1 ? "the rule" : "the rules"} ${AND_LIST(own)}${above.length ? `, and from above ${AND_LIST(above)}` : ""}`;
}

/** No rule that is switched on: name the switched-off ones that are assigned, and say whether the account matches each. */
function switchedOffText(t) {
  const off = t.rules.filter((x) => !x.rule.active).map((x) => `"${x.rule.name}" (the account ${x.rule.result === "yes" ? "matches it" : x.rule.result === "no" ? "does not match it" : "may match it"})`);
  return off.length ? ` Assigned but switched off: ${AND_LIST(off)}.` : "";
}

const manualWho = (m, tz) => `added by hand${m.by ? ` by ${m.by}` : ""} on ${dateTimeText(m.lastModified, tz)}`;

/** Who below takes an account that `t` therefore does not get. */
function takersText(t) {
  if (t.takersSure) return `${AND_LIST(t.takers.map(named))} ${t.takers.length === 1 ? "takes" : "take"} this one`;
  return `a territory below it takes this one, although it could not be decided which: ${OR_LIST(t.takers.map(named))}`;
}

/** Why the rules say what they say, as one sentence without the territory's name in front. */
function ruleSentence(t, m, said) {
  if (!m.rulesRead) return `${m.rulesUnread}, so what they say could not be checked.`;
  if (t.result === "yes") return `The rules say it should be there: it matches ${ruleNames(t)}.`;
  if (t.why === "noRule") return `No rule that is switched on is assigned to it, so the rules put no account there.${switchedOffText(t)}`;
  if (t.why === "line") return `The rules do not match: ${failedText(t, said)}.`;
  if (t.why === "lower") return `It only takes an account that no territory below it takes, and ${takersText(t)}.`;
  if (t.why === "lowerMaybe") {
    const here = t.own === "maybe" ? ` In doubt here: ${doubtText(t, said)}.` : "";
    const there = t.takers.length === 1 ? `In doubt there: ${doubtText(t.takers[0], said)}.` : t.takers.map((x) => `In doubt in "${x.name}": ${doubtText(x, said)}.`).join(" ");
    return `It only takes an account that no territory below it takes, and it could not be decided whether ${OR_LIST(t.takers.map(named))} takes this one. ${there}${here}`;
  }
  return `In doubt: ${doubtText(t, said)}.`;
}

function headline(t, m, said) {
  const tz = m.timeZone;
  if (t.inNow === "manual") {
    const would = !m.rulesRead ? "Whether the rules would put it there could not be checked." : t.result === "yes" ? "The rules would put it there too." : t.result === "no" ? "The rules would not put it there." : "Whether the rules would put it there could not be decided.";
    const doubt = m.rulesRead && t.result === "maybe" ? ` ${ruleSentence(t, m, said)}` : "";
    return { tone: "in", text: `The account is in ${t.name}. It was ${manualWho(t.member, tz)}. ${would}${doubt}` };
  }
  if (t.inNow === "rule") {
    if (!m.rulesRead) return { tone: "unsure", text: `The account is in ${t.name}, put there by a rule. ${m.rulesUnread}, so which rule put it there could not be checked.` };
    if (!t.rules.length && !t.hidden) return { tone: "warn", text: `The account is in ${t.name}, put there by a rule, but no rules were found for this territory. They may be hidden from you, or have been removed.` };
    if (t.result === "yes") return { tone: "in", text: `The account is in ${t.name}, by ${ruleNames(t)}.` };
    if (t.result === "no") return { tone: "warn", text: `The account is in ${t.name}, put there by a rule, but the rules as they are now would not put it there. ${ruleSentence(t, m, said)}` };
    return { tone: "unsure", text: `The account is in ${t.name}, put there by a rule. Whether it still matches could not be decided. ${ruleSentence(t, m, said)}` };
  }
  if (t.inNow === "unknown") return { tone: "unsure", text: `Could not check whether the account is in ${t.name}. ${ruleSentence(t, m, said)}` };
  if (!m.rulesRead) return { tone: "unsure", text: `The account is not in ${t.name}. ${m.rulesUnread}, so why could not be checked.` };
  if (t.result === "yes") return { tone: "warn", text: `The account is not in ${t.name}, although the rules say it should be.` };
  if (t.result === "maybe") return { tone: "unsure", text: `The account is not in ${t.name}. Whether the rules would put it there could not be decided. ${ruleSentence(t, m, said)}` };
  if (t.why === "line") return { tone: "out", text: `Not in ${t.name}, because ${failedText(t, said)}.` };
  if (t.why === "lower") return { tone: "out", text: `Not in ${t.name}, because ${t.name} only takes an account that no territory below it takes, and ${takersText(t)}.` };
  return { tone: "out", text: `Not in ${t.name}: no rule that is switched on is assigned to it, so the rules put no account there.${switchedOffText(t)}` };
}

/** Possible explanations when the rules and what is so do not agree, from the facts only; worded as possibilities. */
function explanations(t, m) {
  const tz = m.timeZone;
  const missing = t.result === "yes" && t.inNow === "no";
  const extra = t.result === "no" && t.inNow === "rule";
  if (!missing && !extra) return [];
  const when = (d) => dateTimeText(d, tz);
  const ruleChanged = latest([...t.rules, ...t.above].flatMap((x) => [x.rule.changed, x.linkChanged]));
  const whose = t.above.length ? "a rule of this territory or one from above that counts for it" : "a rule of this territory";
  const active = m.model?.state === "Active"; // only then does saving an account run the rules
  const saved = m.account.lastModified || "";
  const created = m.account.created || "";
  const lastRun = m.model?.lastRun || "";
  const after = (a, b) => a && b && Date.parse(a) > Date.parse(b);
  const out = [];
  if (m.model && m.model.state !== "Active") out.push("This model is not active, so saving an account does not run its rules. This could be why.");
  if (after(ruleChanged, saved)) out.push(`It could be because ${whose}, one of its lines or its assignment was changed on ${when(ruleChanged)}, after the account was last saved (${when(saved)}).`);
  else if (ruleChanged) out.push(`The latest change to ${t.above.length ? "the rules that count for this territory" : "this territory's rules"} (${when(ruleChanged)}) was before the account was last saved (${when(saved)}).`);
  if (t.why === "lower" && extra) {
    const names = t.takers.map((x) => `"${x.name}"`);
    out.push(`It could be because ${t.takersSure ? AND_LIST(names) : `the territory below that takes it (${OR_LIST(names)})`} did not take this account when the rules last ran for it.`);
  }
  if (active) out.push(`It could be because the account was saved without ticking "${SAVE_BOX}": then the territories it has stay as they were.`);
  if (active && missing && created && !after(ruleChanged, created)) out.push(`It could be because the account was created (${when(created)}) while running the rules for new accounts is turned off in Territory Settings.`);
  if (!lastRun) out.push("The rules of this model were never run from Setup.");
  else out.push(`The rules of this model were last run from Setup on ${when(lastRun)}, ${after(saved, lastRun) ? "before" : "after"} the account was last saved${after(ruleChanged, lastRun) ? " and before the latest rule change" : ""}.`);
  if (active && extra) out.push(`Saving the account with "${SAVE_BOX}" ticked would take it out of this territory if it still does not match.`);
  return out;
}

function ruleView(x) {
  const r = x.rule;
  return {
    name: r.name, active: r.active, onText: r.active ? "Switched on" : "Switched off: ignored when an account is saved",
    scopeText: x.inherited ? "Also applies to territories below" : "Only this territory",
    lines: marked(r), logic: r.filter, problem: r.problem, result: r.result,
    resultText: r.result === "yes" ? "The account matches this rule" : r.result === "no" ? "The account does not match this rule" : "The account may match this rule",
  };
}

/** The answer for one territory of the model, or null. */
export function territoryAnswer(m, id) {
  const t = m.territories.get(key(id));
  if (!t) return null;
  const said = new Set();
  const head = headline(t, m, said);
  const notes = [];
  if (t.lost) notes.push("A parent of this territory could not be seen, so its path is not complete.");
  if (t.loop) notes.push("The parent territories of this territory form a circle.");
  if (t.inNow === "manual") notes.push("An account added by hand stays in the territory whether or not the rules match it.");
  if (t.hidden) notes.push(`${t.hidden} ${plural(t.hidden, "rule assigned here could not be", "rules assigned here could not be")} found: you may not be able to see ${plural(t.hidden, "it", "them")}, or ${plural(t.hidden, "it was", "they were")} removed.`);
  if (t.inheritOnly && t.why !== "lower" && t.why !== "lowerMaybe" && t.result === "yes") notes.push("All its rules also apply to territories below, so it takes the account only because no territory below it takes it.");
  const why = explanations(t, m);
  return {
    id: t.id, name: t.name, path: pathText(t), headline: head.text + [...said].join(""), tone: head.tone, notes,
    rules: [...t.rules.map(ruleView), ...t.above.map((p) => ({ ...ruleView({ rule: p.rule, inherited: true }), scopeText: `From "${p.from.name}" above: it applies to territories below, and is not assigned to this territory itself` }))],
    explanations: why, advice: why.length ? adviceFor(m.model?.state) : "", ruleSays: t.result,
    noRules: m.rulesRead && !t.rules.length && !t.hidden,
    unread: m.failures.map(failureText),
  };
}

/** How the account came to be in one territory, for list 3. */
export function howText(t, m) {
  if (t.member.cause === "Territory2Manual") return `Added by hand${t.member.by ? ` by ${t.member.by}` : ""} on ${dateTimeText(t.member.lastModified, m.timeZone)}`;
  const names = ownActive(t).map((x) => `"${x.rule.name}"`);
  const above = t.above.filter((x) => !x.hidden).map((x) => `"${x.rule.name}" of "${x.from.name}"`);
  if (!m.rulesRead) return "By a rule (which one could not be checked)";
  if (!names.length) return "By a rule, but no switched-on rule was found (hidden from you, or removed)";
  return `By a rule: ${AND_LIST(names)}${above.length ? `; from above: ${AND_LIST(above)}` : ""}${t.result === "no" ? " (does not match now)" : t.result === "maybe" ? " (may not match now)" : ""}`;
}

/** True when the line under list 5 is a warning: a read failed, or an undecided territory is undecided because something was not seen. */
export const disagreeWarns = (m) => !m.complete || m.undecided.some((t) => t.unseen);

/** The line under list 5 when nothing disagrees, or a count of what could not be decided. */
export function disagreeSummary(m) {
  const count = `${m.undecided.length} ${plural(m.undecided.length, "territory", "territories")} could not be decided.`;
  if (!m.complete) return `Not everything could be read, so this cannot be an all-clear.${m.undecided.length ? ` ${count}` : ""}`;
  if (!m.undecided.length) return m.disagree.length ? "" : "None: the rules and the account's territories agree in every territory of this model.";
  const open = `${m.disagree.length ? "" : "No disagreement was found where the rules are certain. "}${count}`;
  return disagreeWarns(m) ? `${open} Something that decides ${plural(m.undecided.length, "it", "them")} could not be seen, so this cannot be an all-clear.` : open;
}

/** Where the account is when the model's territories are not known (no model, or a read that failed): only how many territories it is in,
 *  never "none in this model" or anything about other models. "" when the names are known, or the account's rows were not read. */
export function unnamedText(m) {
  if (m.tm === "off" || !m.membersRead || (m.model && m.territoriesRead)) return "";
  const n = m.memberCount;
  if (!n && m.parts.models?.state === "read" && !m.models.length) return "This org has no territory model, so no account is in a territory.";
  return `The account is in ${n} ${plural(n, "territory", "territories")} (all models together).${n ? ` ${plural(n, "Its name", "Their names")} could not be read.` : ""}`;
}

export function otherModelsText(m) {
  if (!m.model || !m.territoriesRead) return ""; // without the model's territories nothing is known about "other models"
  const named = m.others.map((o) => `${o.name} (${o.modelName})`);
  if (m.othersUnnamed) named.push(`${m.othersUnnamed} more that could not be named`);
  return named.length ? `The account is also in territories of other models: ${named.join(", ")}.` : "";
}

// ---------- copy for a ticket ----------

export function copyText(m, answer, { orgName = "" } = {}) {
  const tz = m.timeZone;
  const out = ["Why is this account in this territory, or not?"];
  if (orgName) out.push(`Org: ${orgName}`);
  out.push(`Account: ${m.account.name || "name not available"} (${m.account.id})`);
  if (m.tm === "off") out.push("Territory Management (Sales Territories) is not turned on in this org, or this user cannot see it.");
  if (m.model) out.push(`Territory model: ${m.model.name} (${m.model.state})${m.model.state === "Active" ? "" : ": not active, so saving an account does not run its rules"}`);
  if (answer) {
    out.push("", `Checked territory: ${answer.path}`, answer.headline);
    for (const n of answer.notes) out.push(n);
    for (const r of answer.rules) {
      out.push("", `Rule "${r.name}" (${r.onText}; ${r.scopeText}): ${r.resultText}`);
      for (const l of r.lines) out.push(`  ${l.n}. ${l.label} ${l.opWords} ${l.value}. Account: ${l.account}. ${RESULT_WORDS[l.result]}${l.why ? ` (${l.why})` : ""}${l.fails ? (r.logic && r.lines.filter((x) => x.fails).length > 1 ? " This line counted against the rule." : " This line is why the rule does not match.") : ""}${l.note ? ` Note: ${l.note}` : ""}${l.hint ? ` Note: ${l.hint}` : ""}`);
      if (r.logic) out.push(`  Filter logic: ${r.logic}`);
      if (r.problem) out.push(`  ${r.problem}`);
    }
    if (answer.explanations.length) out.push("", "Possible explanations:", ...answer.explanations.map((e) => `  - ${e}`), ...(answer.advice ? [answer.advice] : []));
  }
  if (m.tm !== "off") out.push("", "Territories the account is in now:");
  if (m.tm === "off") { /* said above */ }
  else if (!m.membersRead) out.push("  Could not be checked.");
  else if (unnamedText(m)) out.push(`  ${unnamedText(m)}`);
  else if (!m.inNow.length) out.push("  None in this model.");
  else for (const t of m.inNow) out.push(`  - ${pathText(t)}: ${howText(t, m)}`);
  if (otherModelsText(m)) out.push(`  ${otherModelsText(m)}`);
  if (m.territoriesRead && m.model) out.push("", `Rules and territories that do not agree: ${m.disagree.length ? m.disagree.map(pathText).join("; ") : "none found"}. ${disagreeSummary(m)}`.trim());
  if (m.failures.length) out.push("", "Not read:", ...m.failures.map((f) => `  - ${failureText(f)}`));
  out.push("", "What this did not check:", ...NOT_CHECKED.map((t) => `  - ${t}`));
  out.push("", `Read ${dateTimeText(m.readAt, tz)}${m.apiVersion ? ` (API version ${m.apiVersion})` : ""}. Read-only.`);
  return out.join("\n");
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Does a formula use one STANDARD field? Pure: no browser, no network. Used by the validation rule reader and the formula
// field reader (flow-usage-formula-read.js). Salesforce's dependency list does not cover standard fields, so the formula
// text itself is read here.
//
// The rule: comments and text in quotes are dropped first. What is left is split into "merge field paths" (names joined by
// dots, for example Industry, Account.Industry, Account.Parent.Industry, $User.Department). A bare name is a field of the
// object the formula sits on (`home`). A path is followed from `home` one relationship at a time using the objects' describes.
// A find in formula TEXT is "mentions" (the name appears in the text; method approved for #281); "may" = the path points at
// several kinds of object (Owner, What) or could not be followed. "uses" is only for structured metadata (a roll-up summary,
// a lookup filter or workflow rule field, a field update): see matchRollup and matchFieldRef.

const IDENT = /[A-Za-z0-9_]/;
const TOKEN = /\$?[A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*/g;

/** The global variables whose fields are fields of a standard object. Any other `$` name never matches a standard field. */
export const GLOBAL_OBJECTS = { $user: "User", $organization: "Organization", $profile: "Profile", $userrole: "UserRole", $recordtype: "RecordType" };

const lc = (s) => String(s ?? "").trim().toLowerCase();
const eq = (a, b) => lc(a) === lc(b) && lc(a) !== "";

/** A standard field has no "__" in its API name (custom fields end __c, __r ...; packaged ones start ns__). */
export const isStandardField = (apiName) => !!String(apiName ?? "").trim() && !String(apiName).includes("__");

/** The API name of a custom field row from Tooling CustomField: DeveloperName + "__c", with the namespace in front. */
export function customFieldApiName(row) {
  const dev = String(row?.DeveloperName ?? "");
  const ns = String(row?.NamespacePrefix ?? "");
  return ns ? `${ns}__${dev}__c` : `${dev}__c`;
}

/** Drop /* comments *\/ and "..." / '...' text (a backslash escapes the next character). Each becomes one space.
 *  A comment or text that is never closed drops the rest. */
export function stripFormula(text) {
  const s = String(text ?? "");
  let out = "";
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (c === "/" && s[i + 1] === "*") {
      const end = s.indexOf("*/", i + 2);
      out += " ";
      i = end < 0 ? s.length : end + 2;
    } else if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < s.length && s[j] !== c) j += s[j] === "\\" ? 2 : 1;
      out += " ";
      i = j + 1;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

/** The merge field paths in a formula: [[segment, ...], ...]. Function names (a name followed by "(") are left out. */
export function formulaTokens(text) {
  const clean = stripFormula(text);
  const out = [];
  TOKEN.lastIndex = 0;
  let m;
  while ((m = TOKEN.exec(clean))) {
    const prev = clean[m.index - 1];
    if (prev && (IDENT.test(prev) || prev === ".")) continue; // part of a number or a longer name
    if (/^\s*\(/.test(clean.slice(m.index + m[0].length))) continue; // a function call, e.g. TEXT(
    out.push(m[0].split("."));
  }
  return out;
}

/** A sync lookup (object API name -> describe or null, case-insensitive) from a Map, a plain object or a function. */
export function makeLookup(src) {
  if (typeof src === "function") return (name) => src(name) || null;
  const map = new Map();
  const entries = src instanceof Map ? [...src.entries()] : Object.entries(src || {});
  for (const [k, v] of entries) map.set(lc(k), v);
  return (name) => map.get(lc(name)) || null;
}

/** Follow `segs` (the last one is the field) from `start`. `verb` is "mentions" (formula text) or "uses" (structured data).
 *  Returns {found, missing}. */
function walk(start, startShown, segs, target, lookup, verb = "mentions") {
  const last = segs[segs.length - 1];
  const missing = new Set();
  const fieldName = `${target.object}.${target.field}`;
  if (!eq(last, target.field)) return { found: null, missing };
  if (segs.length === 1) {
    if (!eq(start, target.object)) return { found: null, missing };
    return { found: { how: verb, why: startShown ? `${fieldName} through ${startShown}` : `${target.field} on this object` }, missing };
  }
  let cands = [{ obj: start, poly: null }];
  let unresolved = false;
  for (let i = 0; i < segs.length - 1; i++) {
    const next = [];
    for (const c of cands) {
      const d = lookup(c.obj);
      if (!d || !Array.isArray(d.fields)) { unresolved = true; missing.add(c.obj); continue; }
      const f = d.fields.find((x) => eq(x.relationshipName, segs[i]));
      if (!f) continue;
      const refs = (f.referenceTo || []).filter(Boolean);
      for (const r of refs) next.push({ obj: r, poly: c.poly || (refs.length > 1 ? refs : null) });
    }
    cands = next;
  }
  const path = [startShown, ...segs.slice(0, -1)].filter(Boolean).join(".");
  let may = null;
  for (const c of cands) {
    if (!eq(c.obj, target.object)) continue;
    if (!c.poly) return { found: { how: verb, why: `${fieldName} through ${path}` }, missing: new Set() };
    may = may || { how: "may", why: `${path} can point to ${c.poly.join(", ")}` };
  }
  if (may) return { found: may, missing: new Set() };
  if (unresolved && eq(segs[segs.length - 2], target.object)) {
    return { found: { how: "may", why: `could not follow the path ${path}` }, missing };
  }
  return { found: null, missing: unresolved ? missing : new Set() };
}

/** Does the text of `formula` (sitting on object `home`) mention `target` ({object, field})? `lookup`: see makeLookup.
 *  Returns {found: null | {how: "mentions" | "may", why}, missing: Set of object names whose describe would have helped}.
 *  A sure mention wins over a "may". The caller may fetch the missing describes and ask again. */
export function matchFormula(formula, { home, target, lookup }) {
  if (typeof formula !== "string" || !formula.trim()) return { found: null, missing: new Set() };
  const look = typeof lookup === "function" ? lookup : makeLookup(lookup);
  let may = null;
  const missing = new Set();
  for (const segs of formulaTokens(formula)) {
    let r;
    if (segs[0].startsWith("$")) {
      const obj = GLOBAL_OBJECTS[lc(segs[0])];
      if (!obj || segs.length < 2) continue;
      r = walk(obj, segs[0], segs.slice(1), target, look);
    } else {
      r = walk(home, "", segs, target, look);
    }
    for (const m of r.missing) missing.add(m);
    if (r.found?.how === "mentions") return { found: r.found, missing: new Set() };
    if (r.found && !may) may = r.found;
  }
  return { found: may, missing };
}

/** A field reference kept as structured data (not formula text), such as a lookup filter or workflow criteria field:
 *  "Account.Name", "$Source.Account__r.Industry", "$User.Department", "Contact.Account.Industry".
 *  `roots` names what the first part may be: {"account": {object: "Account", shown: ""}, "$source": {object: "Contact", shown: "$Source"}}
 *  (keys in any case; the global variables of GLOBAL_OBJECTS are always known). A reference whose first part is not a root never matches.
 *  Returns {found: null | {how: "uses" | "may", why}, missing} like matchFormula. */
export function matchFieldRef(ref, { roots = {}, target, lookup }) {
  const segs = String(ref ?? "").trim().split(".").map((x) => x.trim());
  if (segs.length < 2 || segs.some((x) => !x)) return { found: null, missing: new Set() };
  const look = typeof lookup === "function" ? lookup : makeLookup(lookup);
  const table = new Map(Object.entries(roots).map(([k, v]) => [lc(k), v]));
  let root = table.get(lc(segs[0]));
  if (!root && GLOBAL_OBJECTS[lc(segs[0])]) root = { object: GLOBAL_OBJECTS[lc(segs[0])], shown: segs[0] };
  if (!root) return { found: null, missing: new Set() };
  if (!root.object) { // the object behind the root is unknown (for example $Source when the lookup field could not be placed)
    return eq(segs[segs.length - 1], target.field) ? { found: { how: "may", why: `could not tell which object ${segs[0]} is` }, missing: new Set() } : { found: null, missing: new Set() };
  }
  return walk(root.object, root.shown, segs.slice(1), target, look, "uses");
}

/** Does a roll-up summary field (its Tooling Metadata) use `target`? It does when the field it adds up, or a field in its filter,
 *  is Object.Field of the target (ignoring capitals). Returns null or {how: "uses", why}. */
export function matchRollup(meta, target) {
  if (!meta || typeof meta !== "object") return null;
  const same = (ref) => {
    const parts = String(ref ?? "").split(".");
    return parts.length === 2 && eq(parts[0], target.object) && eq(parts[1], target.field);
  };
  const name = `${target.object}.${target.field}`;
  if (same(meta.summarizedField)) return { how: "uses", why: `adds up ${name}` };
  if ((meta.summaryFilterItems || []).some((f) => same(f?.field))) return { how: "uses", why: `filters on ${name}` };
  return null;
}

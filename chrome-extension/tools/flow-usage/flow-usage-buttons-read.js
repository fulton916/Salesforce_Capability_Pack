// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// The place reader "buttons" for any field, standard or custom (issue #367): every custom button and link on every object, and
// every home page link. Salesforce's dependency list covers custom fields here; its rows and these are joined by Id.
//
// One Tooling query, every row, no LIMIT: WebLink with its Url, which holds the URL template or, for LinkType "javascript", the
// code. EntityDefinitionId is an object name, a 01I Id for a custom object, or "CustomPageItem" for a home page link (no object).
// The JavaScript of an installed package comes back as the word False: hidden, so unread. A URL or JavaScript link with no Url at
// all is unread too. The other link types (a Visualforce page, an s-control, a flow) have no template: read, nothing to find.
//
// What counts (matchLink, pure except for the describes it asks for):
// - Merge fields, two styles, also inside functions:
//   - `{!Account.Industry}`: the first part is an object (the link's own or a related one) or a relationship of the link's object
//     (`{!Partner__r.Status__c}`), or a global ($User.Department). Both readings are tried with the formula matcher
//     (flow-usage-formula-match.js), so a longer path and a lookup used through its relationship name work as in a formula.
//   - `{!Opportunity_Tracking_Number}`, the older one: object, underscore, field, each by label or by API name (without __c). Compared
//     with capitals, spaces and punctuation left out.
//   A merge field is text, so "mentions"; a path that cannot be followed, or a compound field that includes the target
//   (`{!Account.BillingAddress}` for BillingCity), is "may".
// - A Lightning "new record" address with values filled in (`/lightning/o/Contact/new?defaultFieldValues=Status__c=New,...`): the
//   field named as a key is used on that object ("uses"). The value can be URL-encoded, or built in a merge field with
//   ENCODEDEFAULTFIELDVALUES and text in quotes. When the address does not say the object: "may".
// - The JavaScript itself: the field's name as a whole word, with the same words as Apex (matchCode).
// Any other plain text of a URL is not looked at.
//
// Read-only: Tooling SOQL through the `api` the page passes in, and describes (cached by the page). In ?demo=1 `api` is null and the
// synthetic data under "readers.buttons" in samples/flow_usage.json goes through the SAME matching.

import { formulaTokens, pinnedTokens, matchFormula, matchFieldRef } from "./flow-usage-formula-match.js";
import { errorResult, describeBook, resolveWithBook, describeSource, appliesToField, whyWith, unreadName, nameWithApi } from "./flow-usage-formula-read.js";
import { toolingQuery, objectsById, entityRows, isCustomObjectId, id15, same, combine, compoundOf, fillObjectLabels } from "./flow-usage-layouts-read.js";
import { matchCode } from "./flow-usage-code-read.js";

const LINKS = "SELECT Id, Name, MasterLabel, EntityDefinitionId, LinkType, DisplayType, Url, NamespacePrefix FROM WebLink";
const HOME_PAGE = "CustomPageItem";
const KIND = "Button or link";
export const BUTTONS_NOTE = "Mentions are text matches of a merge field or of the JavaScript of a button or link. In JavaScript, a comment or the same field name on another object also matches.";

const lc = (s) => String(s ?? "").trim().toLowerCase();
const THINGS = { L: "link", B: "button", M: "list button" };
/** What a WebLink row is, in words. */
export const linkThing = (row) => (row?.EntityDefinitionId === HOME_PAGE ? "home page link" : THINGS[String(row?.DisplayType ?? "").toUpperCase()] || "button or link");

// ---------- the text of a link, taken apart (pure) ----------

/** One merge field, `{!...}`. A closing brace inside text in quotes does not end it. */
const MERGE = /\{!((?:"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|[^}"'])*)\}/g;
const QUOTED = /"((?:\\[\s\S]|[^"\\])*)"|'((?:\\[\s\S]|[^'\\])*)'/g;
const GAP = "\u0000"; // stands where a value comes from a merge field

/** The merge field expressions of a text, without `{!` and `}`. */
export const mergeExpressions = (text) => [...String(text ?? "").matchAll(MERGE)].map((m) => m[1]);

/** The text with each merge field replaced by what it says in quotes, the rest of it as gaps. */
const withQuotedText = (text) => String(text ?? "").replace(MERGE, (_, expr) => {
  const words = [...expr.matchAll(QUOTED)].map((m) => (m[1] ?? m[2] ?? "").replace(/\\([\s\S])/g, "$1").replace(/[&#]/g, GAP));
  return `${GAP}${words.map((w) => w + GAP).join("")}`;
});

const decodeOnce = (s) => s.replace(/(?:%[0-9a-f]{2})+/gi, (m) => { try { return decodeURIComponent(m); } catch { return m; } });
const decodeAll = (s) => { let v = s; for (let i = 0; i < 3; i++) { const d = decodeOnce(v); if (d === v) break; v = d; } return v; };

const SLASH = "(?:/|%2F)";
const NEW_RECORD = new RegExp(`${SLASH}lightning${SLASH}o${SLASH}([^/?#%\\s]+)${SLASH}new(?![A-Za-z0-9_])`, "gi");

/** The values a "new record" address fills in: [{object: API name or "" when the address does not say it, fields: [name]}].
 *  `isCode`: the text is JavaScript, so a value also ends at a quote or a line end. */
export function prefilledFields(text, { isCode = false } = {}) {
  const s = withQuotedText(text);
  const pages = [...s.matchAll(NEW_RECORD)].map((m) => ({ at: m.index, object: /^[A-Za-z]\w*$/.test(m[1]) ? m[1] : "" }));
  const value = isCode ? /defaultFieldValues(?:=|%3D)([^&#"'`\r\n]*)/gi : /defaultFieldValues(?:=|%3D)([^&#]*)/gi;
  return [...s.matchAll(value)].map((m) => ({
    object: pages.filter((p) => p.at < m.index).pop()?.object || "",
    fields: decodeAll(m[1]).split(/[,&\u0000]/).filter((part) => part.includes("=")).map((part) => part.slice(0, part.indexOf("=")).trim()).filter(Boolean),
  }));
}

// ---------- matching ----------

const plain = (s) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** "ns__Tracking_Number__c" -> "Tracking_Number". */
const bareName = (api) => String(api ?? "").replace(/__[a-z]+$/i, "").replace(/^[A-Za-z0-9]+__(?=.)/, "");

/** Every way the older style can write object + field: labels and API names, with capitals, spaces and punctuation left out. */
function oldNames(target, field, describe) {
  const f = (describe?.fields || []).find((x) => same(x?.name, field));
  const objects = [target.objectLabel, describe?.label, target.object, bareName(target.object)].map(plain).filter(Boolean);
  const fields = [same(field, target.field) ? target.fieldLabel : "", f?.label, field, bareName(field)].map(plain).filter(Boolean);
  return new Set(objects.flatMap((o) => fields.map((x) => o + x)));
}

const OLD_STYLE = /^[\p{L}_][\p{L}\p{N}_]*$/u;

/** The strongest find in one merge field expression, or null. */
async function matchMerge(expr, home, target, book) {
  const name = `${target.object}.${target.field}`;
  const compound = compoundOf(target.object, target.field);
  const included = `${target.object}.${compound}, which includes ${target.field}`;
  const finds = [];
  const add = (f) => { if (f) finds.push({ how: f.how === "may" ? "may" : "mentions", why: f.why }); };
  // the older style; a label can hold letters a formula name cannot, so an expression that is one name is taken whole
  const paths = formulaTokens(expr);
  const old = [...paths.filter((p) => p.length === 1).map((p) => p[0]), ...(OLD_STYLE.test(expr.trim()) ? [expr.trim()] : [])].filter((t) => t.includes("_")).map(plain);
  if (old.length) {
    const d = book.lookup(target.object);
    const [whole, part] = [oldNames(target, target.field, d), compound ? oldNames(target, compound, d) : new Set()];
    if (old.some((t) => whole.has(t))) add({ how: "mentions", why: name });
    else if (old.some((t) => part.has(t))) add({ how: "may", why: included });
  }
  // the first part is an object
  for (const p of [...paths, ...pinnedTokens(expr)]) {
    if (p.length < 2 || p[0].startsWith("$") || /__r$|:/i.test(p[0])) continue;
    if (p.length === 2 && same(p[0], target.object)) {
      if (same(p[1], target.field)) add({ how: "mentions", why: name });
      else if (compound && same(p[1], compound)) add({ how: "may", why: included });
      continue;
    }
    add(await resolveWithBook(book, (lookup) => matchFieldRef(p.join("."), { roots: { [p[0]]: { object: p[0], shown: p[0] } }, target, lookup })));
  }
  // the first part is a relationship or a field of the link's own object, or a global
  add(await resolveWithBook(book, (lookup) => matchFormula(expr, { home, target, lookup })));
  if (compound) {
    const c = await resolveWithBook(book, (lookup) => matchFormula(expr, { home, target: { ...target, field: compound }, lookup }));
    if (c) add({ how: "may", why: c.how === "may" ? c.why : included });
  }
  return finds.find((f) => f.how === "mentions") || finds[0] || null;
}

/** Does a button or link use the field? `link`: {url, isCode, object} (`object`: the API name of the object it sits on, "" for a home
 *  page link). Returns {how, why} or null. Async: a path may need an object's describe. */
export async function matchLink({ url, isCode = false, object = "" }, target, book) {
  if (typeof url !== "string" || !url.trim()) return null;
  await book.fill([target.object]); // its labels, for the older style of merge field
  const finds = [];
  const where = isCode ? "in the JavaScript" : "in the URL";
  const exprs = mergeExpressions(url);
  for (const expr of exprs) {
    const f = await matchMerge(expr, object, target, book);
    if (f) finds.push({ how: f.how, why: `${f.why}${/ /.test(f.why) ? "," : ""} ${where}` });
  }
  for (const p of prefilledFields(url, { isCode })) {
    if (!p.fields.some((x) => same(x, target.field))) continue;
    if (!p.object) finds.push({ how: "may", why: `fills in ${target.field} on a new record, but it does not say which object` });
    else if (same(p.object, target.object)) finds.push({ how: "uses", why: `fills in ${target.field} on a new ${target.objectLabel || target.object}` });
  }
  if (isCode) {
    // merge fields were read above, so here they only say which objects the code names
    const code = url.replace(MERGE, " ");
    const named = exprs.flatMap((e) => formulaTokens(e)).filter((p) => p.length > 1 && !same(p[0], target.field) && !/__r$/i.test(p[0])).map((p) => p[0]).join(" ");
    if (matchCode(code, target)) finds.push(matchCode([{ file: "the JavaScript", text: code }, { file: "", text: named }], target));
  }
  return combine(finds);
}

// ---------- the data source ----------

function linkSource(api, demo) {
  if (!api) {
    const d = demo?.buttons;
    if (!d || !Array.isArray(d.links)) return null;
    return {
      list: async () => d.links.map((l) => ({ Id: l.id, Name: l.name, MasterLabel: l.label, EntityDefinitionId: l.entity, LinkType: l.type, DisplayType: l.display, Url: l.url ?? null, NamespacePrefix: l.namespace || null })),
      objects: async (ids) => (d.objects || []).filter((o) => ids.includes(id15(o.id))).map((o) => ({ DurableId: o.id, QualifiedApiName: o.name, Label: o.label })),
    };
  }
  return { list: async () => (await toolingQuery(api)(LINKS)).records, objects: entityRows(api) };
}

export async function readButtons(api, target, { describe, progress = () => {}, demo = null } = {}) {
  const src = linkSource(api, demo);
  if (!src) return { state: "notChecked", reason: "failed", detail: "No button or link data to read.", raw: "no api and no demo data" };
  progress("Reading buttons and links");
  let rows;
  try { rows = await src.list(); } catch (e) { return errorResult(e, "the list of buttons and links"); }
  const objects = await objectsById(src.objects, rows.map((r) => r.EntityDefinitionId));
  const getDescribe = describeSource(api, describe, demo);
  const book = describeBook((o) => getDescribe(o), { "": null }); // a home page link sits on no object: never ask for it
  const found = [];
  const unread = [];
  for (const row of rows) {
    const name = nameWithApi(row.MasterLabel, row.NamespacePrefix ? `${row.NamespacePrefix}__${row.Name}` : row.Name);
    const entity = String(row.EntityDefinitionId ?? "");
    const object = entity === HOME_PAGE ? "" : isCustomObjectId(entity) ? objects.get(id15(entity))?.name || "" : entity;
    const type = lc(row.LinkType);
    if (type !== "url" && type !== "javascript") continue; // no template to look in
    const thing = linkThing(row);
    if (row.Url == null) unread.push({ name: unreadName(name, `${thing}; Salesforce returned no text`), reason: "noPermission" });
    else if (type === "javascript" && lc(row.Url) === "false") unread.push({ name: unreadName(name, thing), reason: "hidden" });
    else {
      const m = await matchLink({ url: row.Url, isCode: type === "javascript", object }, target, book);
      if (m) found.push({ id: row.Id, name, objectLabel: object, kind: KIND, how: m.how, why: whyWith(thing, m.why) });
    }
  }
  await fillObjectLabels(found.filter((f) => f.objectLabel), api, describe, demo);
  return { state: "checked", found, read: rows.length - unread.length, of: rows.length, unread, notes: found.some((f) => f.how !== "uses") ? [BUTTONS_NOTE] : [] };
}

export const buttonsReader = {
  place: "buttons",
  applies: appliesToField,
  read: (api, target, ctx) => readButtons(api, target, ctx),
};

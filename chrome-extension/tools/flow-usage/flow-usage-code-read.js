// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// Four place readers (issue #283): "apex" and "lightningComponents" for any field, "visualforce" and "emailTemplates" for a
// STANDARD field; and one for a text or record Id search in Apex (issue #367). Salesforce's dependency list does not cover standard
// fields. For a custom field it does not cover Lightning components, and it misses Apex that names the field only in quotes (seen
// live: a class that named six custom fields inside quotes was missing for all six). So these read the text of every Apex class and
// trigger, every Visualforce page and component, every LWC and Aura file and every email template, and look for the name in it.
//
// The method (approved in #275) is a plain text search, so every find is "mentions" (or "may"), never "uses":
// - Code (Apex, Visualforce, LWC, Aura): the field's API name as a whole word, any capitals (`\bIndustry\b`; IndustryCode and
//   Industry__c do not match). A comment, text in quotes, a variable or property with the same name (`email`) and the same
//   field name on another object ALL match: the code is not parsed. The `why` helps rank the finds: whether the code also names
//   the target's object ("the code also names Account" / "Account is not named in it"), "trigger on Account" for a trigger on
//   the target's object, and "imports Account.Industry" for an LWC schema import (`@salesforce/schema/Account.Industry`).
//   Code usually goes through a custom lookup by its relationship name, so for Partner__c the whole word Partner__r counts too and
//   the `why` says so. Not for a standard lookup: "Owner" for OwnerId would be mostly noise.
// - Text or a record Id in Apex (`matchText`): the rule of the flow text search (scanText in shared/flow-scan.js), so both parts of
//   the page agree: any capitals, also inside a longer word, an Id in its 15 and 18 character forms.
// - Email templates: merge fields are always qualified, so only `Object.Field` counts (`{!Lead.Status}`, `{{{Lead.Status}}}`,
//   also at the end of a path such as `relatedTo.Account.Industry`); a bare `Status` or another object's `Case.Status` does not.
//   `Recipient.Field` / `recipient.Field` (target Contact, Lead or User) and `relatedTo.Field` (Visualforce templates) name a
//   record whose object the template may not say: "mentions" when the template's `recipientType` / `relatedToType` is the
//   target's object, not counted when it names another object, "may" when it names none.
// - Code from an installed (managed) package comes back as exactly "(hidden)". Such an item is counted in "X of Y" and listed
//   by name under `unread` with the reason "hidden". Hidden is decided by the text, not by the namespace: a managed class can
//   be readable (a post-install script, for example). An LWC or Aura bundle is unread when any of its files is hidden.
//
// Reads (all GET + SOQL through `api.query`, which follows nextRecordsUrl; every row, no LIMIT, no caps, no samples):
//   Apex:       REST `SELECT Id, Name, NamespacePrefix, Body FROM ApexClass` and `... TableEnumOrId, Body FROM ApexTrigger`
//   Visualforce: REST `SELECT Id, Name, NamespacePrefix, Markup FROM ApexPage` and `... FROM ApexComponent`
//   Lightning:  Tooling `LightningComponentResource` (LWC files) and Tooling `AuraDefinition` (Aura files), one item per bundle
//   Templates:  REST `SELECT Id, Name, DeveloperName, NamespacePrefix, TemplateType, UiType, Subject, Body, HtmlValue, Markup FROM EmailTemplate`
// A place reads two lists (classes and triggers, pages and components, LWC and Aura). When both fail the place is
// notChecked (the reason from the error). When ONE fails, what the other returned is used and the failed list is counted as one
// unread item ("Apex triggers (the list could not be read)"), the same way page layouts count a failed compact layout list
// (#282). Its size is unknown, so "X of Y" then counts it as one: the line says "Checked X of Y" with 1 could not be read, never
// "Checked: none found", and the item is named under "Could not be read".
//
// Every checked result carries one `notes` line that explains why a text match is "mentions". In ?demo=1 `api` is null and the
// synthetic data under "readers" in samples/flow_usage.json goes through the SAME matching.
//
// Stop: `stopped()` is checked before each list; a list not asked for is one unread item with the reason "stopped".

import { looksLikeId, idForms } from "../../shared/flow-scan.js";
import { reasonOf, rawOf, errorResult, appliesToStandardField, appliesToField, whyWith, unreadName, nameWithApi } from "./flow-usage-formula-read.js";
import { toolingQuery, objectsById, entityRows, isCustomObjectId, id15, same, fillObjectLabels } from "./flow-usage-layouts-read.js";

export const HIDDEN = "(hidden)";
/** Salesforce's placeholder for the code of an installed (managed) package. */
export const isHidden = (text) => typeof text === "string" && text.trim() === HIDDEN;

const esc = (s) => String(s ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A whole-word, any-capitals pattern for one name. */
export const wordRe = (name, flags = "i") => new RegExp(`\\b${esc(name)}\\b`, flags);
const nsName = (ns, name) => (ns ? `${ns}__${name}` : String(name ?? ""));
const count = (text, re) => (typeof text === "string" ? (text.match(new RegExp(re.source, "gi")) || []).length : 0);
const timesWord = (k) => (k === 1 ? "once" : `${k.toLocaleString("en-US")} times`);
const lc = (s) => String(s ?? "").toLowerCase();
const aOr = (word) => `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;

export const CODE_NOTE = "Mentions are text matches: a comment, text in quotes, a variable with the same name, or a field with the same name on another object also matches.";
export const TEXT_NOTE = "This is a plain text search: a comment and text in quotes also count.";
export const templateNote = (target) =>
  `Mentions are text matches of the merge field ${target.object}.${target.field}; the same field name on another object is not counted. A recipient or related-record field counts as “may use it” when the template does not say which object it is.`;

// ---------- matching (pure) ----------

/** Does this code (Apex, Visualforce, LWC or Aura text) mention the field? `texts`: one string or [{file, text}].
 *  `triggerObject`: the object a trigger is on (API name). Returns {how: "mentions", why} or null. */
export function matchCode(texts, target, { triggerObject = "" } = {}) {
  const files = typeof texts === "string" || texts == null ? [{ file: "", text: texts }] : texts;
  // a custom lookup is also named by its relationship: Partner__r for Partner__c
  const names = /__c$/i.test(target.field) ? [target.field, target.field.replace(/__c$/i, "__r")] : [target.field];
  const hits = files.filter((f) => names.some((name) => count(f.text, wordRe(name)) > 0));
  if (!hits.length) return null;
  const said = names.map((name, i) => ({ words: i ? `${name} (its relationship name)` : name, k: hits.reduce((s, f) => s + count(f.text, wordRe(name)), 0) }))
    .filter((x) => x.k).map((x) => `${x.words} ${timesWord(x.k)}`);
  const where = hits.some((f) => f.file) ? ` in ${hits.map((f) => f.file).filter(Boolean).join(", ")}` : "";
  const parts = [];
  const onTarget = triggerObject && same(triggerObject, target.object);
  if (triggerObject) parts.push(`trigger on ${triggerObject}`);
  const imports = names.filter((name) => files.some((f) => count(f.text, new RegExp(`@salesforce/schema/${esc(target.object)}\\.${esc(name)}\\b`)) > 0));
  if (imports.length) parts.push(`imports ${imports.map((name) => `${target.object}.${name}`).join(" and ")}`);
  parts.push(`mentions ${said.join(" and ")}${where}`);
  if (!onTarget && !imports.length) {
    const objRe = wordRe(target.object);
    parts.push(files.some((f) => typeof f.text === "string" && objRe.test(f.text)) ? `the code also names ${target.object}` : `${target.object} is not named in it`);
  }
  return { how: "mentions", why: parts.join("; ") };
}

const LINES_SHOWN = 5;
const SNIPPET_SIDE = 30; // characters shown on each side of the text, as in the flow search

/** Does this code contain the text (or the record Id, in both forms)? Returns {how: "contains", why} or null. The why says how many
 *  times, on which lines (the first few, and then how many lines in all) and one short piece of the code. */
export function matchText(body, text) {
  const wanted = String(text ?? "").trim();
  if (typeof body !== "string" || !wanted) return null;
  const low = lc(body);
  const at = new Map(); // where it starts -> how long it is (the 18 character form of an Id starts with its 15 character form)
  for (const form of (looksLikeId(wanted) ? idForms(wanted) : [wanted]).map(lc)) {
    for (let i = low.indexOf(form); i >= 0; i = low.indexOf(form, i + form.length)) at.set(i, Math.max(at.get(i) || 0, form.length));
  }
  if (!at.size) return null;
  const starts = [...at.keys()].sort((a, b) => a - b);
  const lines = [];
  let line = 1;
  let seen = 0;
  for (const s of starts) {
    line += (low.slice(seen, s).match(/\r\n|\r|\n/g) || []).length;
    seen = s;
    if (lines[lines.length - 1] !== line) lines.push(line);
  }
  const shown = lines.slice(0, LINES_SHOWN);
  const list = shown.length > 1 ? `${shown.slice(0, -1).join(", ")} and ${shown[shown.length - 1]}` : String(shown[0]);
  const where = lines.length > shown.length ? `on ${lines.length.toLocaleString("en-US")} lines, the first ${shown.length} are ${list}` : `on ${lines.length === 1 ? "line" : "lines"} ${list}`;
  const from = Math.max(0, starts[0] - SNIPPET_SIDE);
  const to = starts[0] + at.get(starts[0]) + SNIPPET_SIDE;
  const piece = `${from > 0 ? "…" : ""}${body.slice(from, to).replace(/\s+/g, " ").trim()}${to < body.length ? "…" : ""}`;
  return { how: "contains", why: `found ${timesWord(starts.length)}, ${where}: “${piece}”` };
}

const TEMPLATE_PARTS = [["Subject", "subject"], ["Body", "text body"], ["HtmlValue", "HTML body"], ["Markup", "Visualforce markup"]];
const RECIPIENT_OBJECTS = ["Contact", "Lead", "User"];
const attrOf = (markup, attr) => (typeof markup === "string" ? markup.match(new RegExp(`\\b${attr}\\s*=\\s*["']([^"']*)["']`, "i"))?.[1]?.trim() || "" : "");

/** What kind of email template a row is, in words. */
export function templateKind(row) {
  if (String(row?.UiType ?? "").toUpperCase() === "SFX") return "Lightning template";
  if (lc(row?.TemplateType) === "visualforce") return "Visualforce template";
  return "Classic template";
}

/** Does an email template name the field? `row`: an EmailTemplate row. Returns {how, why} or null. */
export function matchTemplate(row, target) {
  const qualified = new RegExp(`(?<!\\w)${esc(target.object)}\\.${esc(target.field)}\\b`, "i");
  const recipientRe = new RegExp(`(?<![\\w.$])recipient\\.${esc(target.field)}\\b`, "i");
  const relatedRe = new RegExp(`(?<![\\w.$])relatedTo\\.${esc(target.field)}\\b`, "i");
  const where = (re) => TEMPLATE_PARTS.filter(([k]) => typeof row?.[k] === "string" && re.test(row[k])).map(([, w]) => w);
  const finds = [];
  const q = where(qualified);
  if (q.length) finds.push({ how: "mentions", why: `names ${target.object}.${target.field} in the ${q.join(", ")}` });
  if (RECIPIENT_OBJECTS.some((o) => same(o, target.object))) {
    const r = where(recipientRe);
    if (r.length) {
      const type = attrOf(row?.Markup, "recipientType");
      if (!type) finds.push({ how: "may", why: `names Recipient.${target.field} in the ${r.join(", ")}; the recipient may be ${aOr(target.object)}` });
      else if (same(type, target.object)) finds.push({ how: "mentions", why: `names recipient.${target.field} in the ${r.join(", ")}; the recipient is ${aOr(target.object)}` });
    }
  }
  const rel = where(relatedRe);
  if (rel.length) {
    const type = attrOf(row?.Markup, "relatedToType");
    if (!type) finds.push({ how: "may", why: `names relatedTo.${target.field} in the ${rel.join(", ")}; the related record may be ${aOr(target.object)}` });
    else if (same(type, target.object)) finds.push({ how: "mentions", why: `names relatedTo.${target.field} in the ${rel.join(", ")}; the related record is ${aOr(target.object)}` });
  }
  if (!finds.length) return null;
  const how = finds.some((f) => f.how === "mentions") ? "mentions" : "may";
  return { how, why: finds.map((f) => f.why).join("; ") };
}

// ---------- reading (shared by the four places) ----------

/** Load several lists; a failed one is remembered, never thrown. Returns [{what, rows} | {what, error} | {what, stopped: true}]. */
async function loadLists(lists, stopped = () => false) {
  const out = [];
  for (const l of lists) {
    if (stopped()) { out.push({ what: l.what, stopped: true }); continue; }
    try { out.push({ what: l.what, rows: (await l.load()) || [] }); } catch (e) { out.push({ what: l.what, error: e }); }
  }
  return out;
}

/** Turn loaded lists into a reader result. `toItems(list)` -> [{id, name, kind, hidden?, missing?, find?, objectLabel?}]
 *  (`find` = a match or null; `id` = the component's Id, never shown). `place` = words for errors ("Apex classes and triggers"). */
async function finish(loaded, toItems, { place, note, api, describe, demo }) {
  const failed = loaded.filter((l) => l.error);
  const notAsked = loaded.filter((l) => l.stopped);
  if (notAsked.length === loaded.length) return { state: "notChecked", reason: "stopped" };
  if (failed.length + notAsked.length === loaded.length) {
    const r = errorResult(failed[0].error, `the ${place}`);
    r.raw = failed.map((f) => `${f.what}: ${rawOf(f.error)}`).join("\n");
    return r;
  }
  const items = [];
  for (const l of loaded) if (l.rows) items.push(...(await toItems(l)));
  const found = [];
  const unread = [];
  for (const it of items) {
    if (it.hidden) unread.push({ name: unreadName(it.name, it.kind), reason: "hidden" });
    else if (it.missing) unread.push({ name: unreadName(it.name, `${it.kind}; Salesforce returned no text`), reason: "noPermission" });
    if (it.find) found.push({ ...(it.id ? { id: it.id } : {}), name: it.name, kind: it.kind, how: it.find.how, why: it.hidden ? `${it.find.why} (some of its files are hidden)` : it.find.why, ...(it.objectLabel ? { objectLabel: it.objectLabel } : {}) });
  }
  for (const f of failed) unread.push({ name: unreadName(f.what, "the list could not be read"), reason: reasonOf(f.error) });
  for (const l of notAsked) unread.push({ name: l.what, reason: "stopped" });
  await fillObjectLabels(found.filter((f) => f.objectLabel), api, describe, demo);
  const of = items.length + failed.length + notAsked.length;
  const result = { state: "checked", found, read: of - unread.length, of, unread, notes: [note] };
  if (failed.length) result.raw = failed.map((f) => `${f.what}: ${rawOf(f.error)}`).join("\n");
  return result;
}

const noData = (what) => ({ state: "notChecked", reason: "failed", detail: `No ${what} data to read.`, raw: "no api and no demo data" });
const restQuery = (api) => (soql) => api.query(soql);

// ---------- Apex ----------

const APEX_CLASSES = "SELECT Id, Name, NamespacePrefix, Body FROM ApexClass";
const APEX_TRIGGERS = "SELECT Id, Name, NamespacePrefix, TableEnumOrId, Body FROM ApexTrigger";

function apexSource(api, demo) {
  if (!api) {
    const d = demo?.apex;
    if (!d) return null;
    return {
      classes: async () => (d.classes || []).map((c) => ({ Id: c.id, Name: c.name, NamespacePrefix: c.namespace || null, Body: c.body ?? null })),
      triggers: async () => (d.triggers || []).map((t) => ({ Id: t.id, Name: t.name, NamespacePrefix: t.namespace || null, TableEnumOrId: t.object, Body: t.body ?? null })),
      objects: async (ids) => (d.objects || []).filter((o) => ids.includes(id15(o.id))).map((o) => ({ DurableId: o.id, QualifiedApiName: o.name, Label: o.label })),
    };
  }
  const q = restQuery(api);
  return { classes: async () => (await q(APEX_CLASSES)).records, triggers: async () => (await q(APEX_TRIGGERS)).records, objects: entityRows(api) };
}

/** Every Apex class and trigger, each looked at with `find(body, triggerObject)`. A field search and a text search share this read. */
async function readApexWith(api, { describe, progress = () => {}, demo = null, stopped }, note, find) {
  const src = apexSource(api, demo);
  if (!src) return noData("Apex");
  progress("Reading Apex classes and triggers");
  const loaded = await loadLists([{ what: "Apex classes", load: src.classes }, { what: "Apex triggers", load: src.triggers }], stopped);
  const trig = loaded.find((l) => l.what === "Apex triggers" && l.rows);
  const objects = await objectsById(src.objects, trig ? trig.rows.map((r) => r.TableEnumOrId) : []);
  const objectName = (t) => (isCustomObjectId(t) ? objects.get(id15(t))?.name || String(t ?? "") : String(t ?? ""));
  return finish(loaded, async (l) => l.rows.map((row) => {
    const isTrigger = l.what === "Apex triggers";
    const kind = isTrigger ? "Apex trigger" : "Apex class";
    const name = nsName(row.NamespacePrefix, row.Name ?? row.Id);
    const obj = isTrigger ? objectName(row.TableEnumOrId) : "";
    if (isHidden(row.Body)) return { name, kind, hidden: true };
    if (typeof row.Body !== "string") return { name, kind, missing: true };
    return { id: row.Id, name, kind, objectLabel: obj, find: find(row.Body, obj) };
  }), { place: "Apex classes and triggers", note, api, describe, demo });
}

export const readApex = (api, target, ctx = {}) => readApexWith(api, ctx, CODE_NOTE, (body, triggerObject) => matchCode(body, target, { triggerObject }));
/** A text or record Id search in Apex: `target` is {kind: "text", text}. */
export const readApexText = (api, target, ctx = {}) => readApexWith(api, ctx, TEXT_NOTE, (body) => matchText(body, target.text));

// ---------- Visualforce ----------

const VF_PAGES = "SELECT Id, Name, NamespacePrefix, Markup FROM ApexPage";
const VF_COMPONENTS = "SELECT Id, Name, NamespacePrefix, Markup FROM ApexComponent";

function vfSource(api, demo) {
  if (!api) {
    const d = demo?.visualforce;
    if (!d) return null;
    const rows = (list) => (list || []).map((p) => ({ Id: p.id, Name: p.name, NamespacePrefix: p.namespace || null, Markup: p.markup ?? null }));
    return { pages: async () => rows(d.pages), components: async () => rows(d.components) };
  }
  const q = restQuery(api);
  return { pages: async () => (await q(VF_PAGES)).records, components: async () => (await q(VF_COMPONENTS)).records };
}

export async function readVisualforce(api, target, { describe, progress = () => {}, demo = null } = {}) {
  const src = vfSource(api, demo);
  if (!src) return noData("Visualforce");
  progress("Reading Visualforce pages and components");
  const loaded = await loadLists([{ what: "Visualforce pages", load: src.pages }, { what: "Visualforce components", load: src.components }]);
  return finish(loaded, async (l) => l.rows.map((row) => {
    const kind = l.what === "Visualforce pages" ? "Visualforce page" : "Visualforce component";
    const name = nsName(row.NamespacePrefix, row.Name ?? row.Id);
    if (isHidden(row.Markup)) return { name, kind, hidden: true };
    if (typeof row.Markup !== "string") return { name, kind, missing: true };
    return { name, kind, find: matchCode(row.Markup, target) };
  }), { place: "Visualforce pages and components", note: CODE_NOTE, api, describe, demo });
}

// ---------- Lightning components (LWC and Aura) ----------

const LWC_FILES = "SELECT Id, FilePath, Source, LightningComponentBundleId, LightningComponentBundle.DeveloperName, LightningComponentBundle.NamespacePrefix FROM LightningComponentResource";
const AURA_FILES = "SELECT Id, DefType, Source, AuraDefinitionBundleId, AuraDefinitionBundle.DeveloperName, AuraDefinitionBundle.NamespacePrefix FROM AuraDefinition";

function lightningSource(api, demo) {
  if (!api) {
    const d = demo?.lightningComponents;
    if (!d) return null;
    return {
      lwc: async () => (d.lwc || []).map((f) => ({ Id: f.id, FilePath: f.file, Source: f.source ?? null, LightningComponentBundleId: f.bundleId, LightningComponentBundle: { DeveloperName: f.bundle, NamespacePrefix: f.namespace || null } })),
      aura: async () => (d.aura || []).map((f) => ({ Id: f.id, DefType: f.defType, Source: f.source ?? null, AuraDefinitionBundleId: f.bundleId, AuraDefinitionBundle: { DeveloperName: f.bundle, NamespacePrefix: f.namespace || null } })),
    };
  }
  const q = toolingQuery(api);
  return { lwc: async () => (await q(LWC_FILES)).records, aura: async () => (await q(AURA_FILES)).records };
}

/** Group file rows into bundles: [{id, name, kind, files: [{file, text}]}] (`id` = the bundle's), in the order bundles first appear. Pure. */
export function bundlesOf(rows, kind) {
  const isLwc = kind === "LWC";
  const by = new Map();
  for (const r of rows || []) {
    const id = String((isLwc ? r.LightningComponentBundleId : r.AuraDefinitionBundleId) ?? "");
    const b = (isLwc ? r.LightningComponentBundle : r.AuraDefinitionBundle) || {};
    const key = id || `${b.NamespacePrefix || ""}__${b.DeveloperName || ""}`;
    if (!by.has(key)) by.set(key, { ...(id ? { id } : {}), name: nsName(b.NamespacePrefix, b.DeveloperName ?? id), kind, files: [] });
    const file = isLwc ? String(r.FilePath ?? "").split("/").pop() : String(r.DefType ?? "").toLowerCase();
    by.get(key).files.push({ file, text: r.Source });
  }
  return [...by.values()];
}

export async function readLightningComponents(api, target, { describe, progress = () => {}, demo = null, stopped } = {}) {
  const src = lightningSource(api, demo);
  if (!src) return noData("Lightning component");
  progress("Reading Lightning components");
  const loaded = await loadLists([{ what: "LWC files", load: src.lwc }, { what: "Aura files", load: src.aura }], stopped);
  return finish(loaded, async (l) => bundlesOf(l.rows, l.what === "LWC files" ? "LWC" : "Aura").map((b) => {
    const hidden = b.files.some((f) => isHidden(f.text));
    const readable = b.files.filter((f) => typeof f.text === "string" && !isHidden(f.text));
    const missing = !hidden && readable.length < b.files.length;
    return { id: b.id, name: b.name, kind: b.kind, hidden, missing, find: readable.length ? matchCode(readable, target) : null };
  }), { place: "Lightning components", note: CODE_NOTE, api, describe, demo });
}

// ---------- email templates ----------

const TEMPLATES = "SELECT Id, Name, DeveloperName, NamespacePrefix, TemplateType, UiType, Subject, Body, HtmlValue, Markup FROM EmailTemplate";

function templateSource(api, demo) {
  if (!api) {
    const d = demo?.emailTemplates;
    if (!d) return null;
    return {
      templates: async () => (d.templates || []).map((t) => ({
        Id: t.id, Name: t.name, DeveloperName: t.developerName, NamespacePrefix: t.namespace || null, TemplateType: t.type, UiType: t.uiType || null,
        Subject: t.subject ?? null, Body: t.body ?? null, HtmlValue: t.html ?? null, Markup: t.markup ?? null,
      })),
    };
  }
  return { templates: async () => (await restQuery(api)(TEMPLATES)).records };
}

export async function readEmailTemplates(api, target, { describe, progress = () => {}, demo = null } = {}) {
  const src = templateSource(api, demo);
  if (!src) return noData("email template");
  progress("Reading email templates");
  const loaded = await loadLists([{ what: "email templates", load: src.templates }]);
  return finish(loaded, async (l) => l.rows.map((row) => {
    const name = nameWithApi(row.Name, nsName(row.NamespacePrefix, row.DeveloperName ?? row.Id));
    const kind = "Email template";
    if (TEMPLATE_PARTS.some(([k]) => isHidden(row[k]))) return { name, kind, hidden: true };
    const m = matchTemplate(row, target);
    return { name, kind, find: m ? { how: m.how, why: whyWith(templateKind(row), m.why) } : null };
  }), { place: "email templates", note: templateNote(target), api, describe, demo });
}

// ---------- the readers ----------

export const apexReader = { place: "apex", applies: appliesToField, read: (api, target, ctx) => readApex(api, target, ctx) };
export const apexTextReader = { place: "apex", applies: (target) => target?.kind === "text" && !!String(target.text ?? "").trim(), read: (api, target, ctx) => readApexText(api, target, ctx) };
export const visualforceReader = { place: "visualforce", applies: appliesToStandardField, read: (api, target, ctx) => readVisualforce(api, target, ctx) };
export const lightningComponentsReader = { place: "lightningComponents", applies: appliesToField, read: (api, target, ctx) => readLightningComponents(api, target, ctx) };
export const emailTemplatesReader = { place: "emailTemplates", applies: appliesToStandardField, read: (api, target, ctx) => readEmailTemplates(api, target, ctx) };

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "Edit a related list", copy a value from the parent record: the pure part (no browser, no network, nothing sent).
// What can be copied from the parent into a row of the list, why the rest cannot, and what one copy would do to each row.
// Three steps: buildCandidates (the two describes), judgeCandidates (the parent's values), planRow (one row's values).
// `same(type, a, b)` is the comparison a save is judged by; the caller passes it in.
import { compoundParents, whyNotEditable, readNumber, picklistChoices } from "../../shared/field-edit-logic.js";

export const isEmpty = (v) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length);
const TEXTY = new Set(["string", "textarea", "url", "email", "phone", "picklist", "combobox"]); // Salesforce trims these when saving
const NUMBERS = new Set(["int", "long", "double", "currency", "percent"]);
const clean = (f, v) => (isEmpty(v) ? null : typeof v === "string" && TEXTY.has(f.type) ? v.trim() || null : v);

const ADDRESS_ROLES = ["Street", "City", "PostalCode", "State", "Country"];
const ROLE_WORDS = { Street: "street", City: "city", PostalCode: "postal code", State: "state", Country: "country" };
const PART = /(Street|City|PostalCode|StateCode|CountryCode|State|Country|Latitude|Longitude|GeocodeAccuracy)(__s)?$/;
const TYPE_WORDS = { string: "text", textarea: "long text", email: "email", phone: "phone", url: "web address", picklist: "picklist", multipicklist: "multi-select picklist", combobox: "combo box", boolean: "checkbox", int: "number", long: "number", double: "number", currency: "currency", percent: "percent", date: "date", datetime: "date and time", time: "time", reference: "lookup", id: "record Id" };
const typeWord = (t) => TYPE_WORDS[t] || t;

export const MAP_POSITION_WHY = "Latitude, longitude and accuracy (the map position) are not copied with an address.";
export const LINK_WHY = "This is the link that puts the record in this list: copying it would move the record.";
export const RECORD_TYPE_WHY = "A record type belongs to one object, and this page does not change record types.";

/** A field's label without the " ID" Salesforce puts on lookups ("Owner ID" -> "Owner"). */
export const shortLabel = (f) => (f.type === "reference" ? String(f.label || f.name).replace(/ ID$/, "") : f.label || f.name);
const addressLabel = (f) => String(f.label || f.name).replace(/ Address$/, " address");

/** The compound address and location fields of an object, each with its parts by role. */
export function compoundUnits(fields) {
  const out = [];
  for (const c of fields) {
    if (c.type !== "address" && c.type !== "location") continue;
    const parts = {};
    for (const f of fields) {
      if (f.name === c.name || f.compoundFieldName !== c.name) continue;
      const m = PART.exec(f.name);
      if (m) parts[m[1]] = f;
    }
    out.push({ name: c.name, kind: c.type, field: c, label: c.type === "address" ? addressLabel(c) : c.label || c.name, parts });
  }
  return out;
}

/** The roles an address has ("State" whether it is kept as text, as a code, or both). */
const rolesOf = (u) => ADDRESS_ROLES.filter((r) => u.parts[r] || u.parts[`${r}Code`]);

/** One parent address onto one child address: {item} or {why}. With State and Country picklists the codes are set, not the text. */
function addressPair(src, dst, { parentName, childName, linkField }) {
  const roles = rolesOf(dst), srcRoles = rolesOf(src);
  for (const r of roles) if (!srcRoles.includes(r)) return { why: `${parentName}'s ${src.label} has no ${ROLE_WORDS[r]} that you can see.` };
  for (const r of srcRoles) if (!roles.includes(r)) return { why: `${dst.label} on a ${childName} has no ${ROLE_WORDS[r]} that you can see.` };
  const parts = [], legacy = [];
  for (const role of roles) {
    const coded = role === "State" || role === "Country";
    const sc = coded ? src.parts[`${role}Code`] : null, dc = coded ? dst.parts[`${role}Code`] : null;
    if (coded && !!sc !== !!dc) return { why: `The two addresses do not keep the ${ROLE_WORDS[role]} the same way (a code on one, only text on the other).` };
    const s = sc || src.parts[role], d = dc || dst.parts[role];
    const why = d.name === linkField ? LINK_WHY : whyNotEditable(d, {});
    if (why) return { why: `${d.label} cannot be changed here: ${why}` };
    if (s.type !== d.type) return { why: `${d.label} is not the same kind of field on both records.` };
    parts.push({ role, code: !!sc, src: s, dst: d, srcText: sc ? src.parts[role] || null : null, dstText: dc ? dst.parts[role] || null : null });
    // The text beside a code: a row can still hold a text with no code (from before the picklists were turned on).
    if (dc && dst.parts[role] && !whyNotEditable(dst.parts[role], {})) legacy.push({ role, code: dc, text: dst.parts[role] });
  }
  if (!parts.length) return { why: "This address has no parts that can be copied." };
  return { item: { id: `a:${src.name}>${dst.name}`, kind: "address", label: `${src.label} \u2192 ${dst.label}`, from: src, to: dst, parts, legacy } };
}

/** Step 1, from the two describes alone. Returns {items, refused}. Every field of the child ends up in an item, in `refused`,
 *  or is a part of an address that is. `refused`: [{label, why, names: [child field names]}]. */
export function buildCandidates({ parentFields, childFields, linkField, parentName, childName }) {
  const items = [], refused = [], byParent = new Map(parentFields.map((f) => [f.name, f]));
  const childUnits = compoundUnits(childFields), parentUnits = compoundUnits(parentFields), covered = new Set();
  const namesOf = (u) => [u.name, ...Object.values(u.parts).map((f) => f.name)];
  const say = (label, why, names) => refused.push({ label, why, names });

  // Offered by source, then by target, with the ones people mean first: Billing before Shipping as a source, Mailing first as a target.
  const by = (order) => (a, b) => { const rank = (u) => { const i = order.indexOf(u.name); return i < 0 ? order.length : i; }; return rank(a) - rank(b); };
  const sources = parentUnits.filter((u) => u.kind === "address").sort(by(["BillingAddress", "ShippingAddress", "MailingAddress", "OtherAddress"]));
  for (const dst of childUnits.filter((u) => u.kind === "address").sort(by(["MailingAddress", "BillingAddress", "ShippingAddress", "OtherAddress"]))) {
    for (const n of namesOf(dst)) covered.add(n);
    if (!sources.length) say(dst.label, `${parentName} has no address that you can see.`, namesOf(dst));
    for (const src of sources) {
      const r = addressPair(src, dst, { parentName, childName, linkField });
      if (r.item) items.push(r.item); else say(`${src.label} \u2192 ${dst.label}`, r.why, namesOf(dst));
    }
    for (const role of ["Latitude", "Longitude", "GeocodeAccuracy"]) if (dst.parts[role]) say(dst.parts[role].label || dst.parts[role].name, MAP_POSITION_WHY, [dst.parts[role].name]);
  }
  for (const dst of childUnits.filter((u) => u.kind === "location")) {
    for (const n of namesOf(dst)) covered.add(n);
    const src = parentUnits.find((u) => u.kind === "location" && u.name === dst.name);
    const roles = ["Latitude", "Longitude"];
    if (!src || !roles.every((r) => src.parts[r] && dst.parts[r])) { say(dst.label, `${parentName} has no location field with this API name that you can see.`, namesOf(dst)); continue; }
    const bad = roles.map((r) => [dst.parts[r], whyNotEditable(dst.parts[r], {})]).find(([, why]) => why);
    if (bad) { say(dst.label, `${bad[0].label} cannot be changed here: ${bad[1]}`, namesOf(dst)); continue; }
    items.push({ id: `l:${dst.name}`, kind: "location", label: `${src.label} \u2192 ${dst.label}`, from: src, to: dst, parts: roles.map((r) => ({ role: r, src: src.parts[r], dst: dst.parts[r] })), legacy: [] });
  }

  const compounds = compoundParents(childFields);
  for (const f of childFields) {
    if (covered.has(f.name)) continue;
    const label = shortLabel(f), no = (why) => say(label, why, [f.name]);
    if (f.name === linkField) { no(LINK_WHY); continue; }
    if (f.name === "RecordTypeId") { no(RECORD_TYPE_WHY); continue; }
    const fixed = whyNotEditable(f, { isParent: compounds.has(f.name) });
    if (fixed) { no(fixed); continue; }
    const p = byParent.get(f.name);
    if (!p) { no(`${parentName} has no field with this API name that you can see.`); continue; }
    if (p.type !== f.type) { say(`${label} (${typeWord(f.type)} here, ${typeWord(p.type)} on ${parentName})`, `${parentName} has a field with this API name, but it is a different kind of field.`, [f.name]); continue; }
    if (p.htmlFormatted || p.extraTypeInfo === "richtextarea") { no(`On ${parentName} this is rich text (HTML), which would show as markup in a plain text field.`); continue; }
    if (f.type === "reference" && !(p.referenceTo || []).some((o) => (f.referenceTo || []).includes(o))) { no("The two fields point to different kinds of record."); continue; }
    const kind = f.name === "OwnerId" ? "owner" : "field";
    items.push({ id: `f:${f.name}`, kind, label: `${shortLabel(p)} \u2192 ${label}`, from: p, to: f, parts: [{ role: "", src: p, dst: f }], legacy: [] });
  }
  const rank = (i) => (i.kind !== "address" ? 9 : ["BillingAddress", "ShippingAddress"].indexOf(i.from.name) + 1 || 3);
  items.sort((a, b) => rank(a) - rank(b)); // by source: the sort keeps the target order within it
  return { items, refused };
}

/** The parent fields step 2 needs: every part an item copies from, and the state and country text beside a code. */
export function parentNames(items) {
  return [...new Set(items.flatMap((i) => i.parts.flatMap((p) => [p.src.name, p.srcText?.name])).filter(Boolean))];
}

/** A picklist code as a person reads it, among the values that go with `controllerValue` (a state code means another state in another country). */
export function codeLabel(f, value, controller, controllerValue) {
  if (isEmpty(value)) return "";
  const list = controller ? picklistChoices(f, { fieldsByName: new Map([[controller.name, controller]]), controllerValue }).choices : picklistChoices(f, {}).choices;
  return list.find((c) => c.value === value)?.label || String(value);
}

/** What the parent holds for one item, part by part: [{role, dst, src, value, text}]; `text` is what a person reads for a code. */
function sourceValues(item, parent) {
  const out = item.parts.map((p) => ({ ...p, value: clean(p.src, parent[p.src.name]) }));
  const country = out.find((x) => x.role === "Country" && x.code);
  for (const x of out) if (x.code) x.text = codeLabel(x.dst, x.value, x.role === "State" ? country?.dst : null, country?.value);
  return out;
}

/** Why the parent's values of an address cannot be copied, or null. */
function addressWhy(item, values, parent, parentName) {
  for (const x of values) {
    if (x.code && x.value === null && x.srcText && !isEmpty(parent[x.srcText.name])) return `${parentName} has a ${ROLE_WORDS[x.role]} written as text ("${String(parent[x.srcText.name]).slice(0, 40)}") but no ${ROLE_WORDS[x.role]} code, so the address cannot be copied. Fix it on ${parentName} first.`;
  }
  if (values.every((x) => x.value === null)) return `${item.from.label} is completely empty on ${parentName}.`;
  const country = values.find((x) => x.code && x.role === "Country");
  for (const x of values) {
    if (x.value === null) { if (x.dst.nillable === false) return `${x.dst.label} is required, and it is empty on ${parentName}.`; continue; }
    if (x.code) {
      const controller = x.role === "State" ? country?.dst : null;
      const ok = picklistChoices(x.dst, controller ? { fieldsByName: new Map([[controller.name, controller]]), controllerValue: country.value } : {}).choices.some((c) => c.value === x.value);
      if (!ok) return `${parentName}'s ${ROLE_WORDS[x.role]} code "${x.value}" is not a value that can be chosen for ${x.dst.label}.`;
    } else if (x.dst.length > 0 && String(x.value).length > x.dst.length) return `${parentName}'s ${ROLE_WORDS[x.role]} is longer than the ${x.dst.length} characters ${x.dst.label} allows.`;
  }
  return null;
}

/** Why the parent's value of one field cannot be copied, or null. `ctx`: {parentName, childName, objectOf(id), owner}. */
function fieldWhy(item, value, ctx) {
  const d = item.to, { parentName } = ctx;
  if (value === null) return d.nillable === false && d.type !== "boolean" ? `This field is required, and it is empty on ${parentName}.` : null;
  if (TEXTY.has(d.type) && d.type !== "picklist" && d.length > 0 && String(value).length > d.length) return `${parentName}'s value is longer than the ${d.length} characters this field allows.`;
  if (NUMBERS.has(d.type) && !readNumber(d, String(value)).ok) return `${parentName}'s value does not fit this field: ${readNumber(d, String(value)).why}`;
  if (d.type === "reference") {
    if (item.kind === "owner" && String(value).startsWith("00G")) {
      if (!(d.referenceTo || []).includes("Group")) return `The owner of ${parentName} is a queue, and ${ctx.childName} records cannot be owned by a queue.`;
      if (ctx.owner?.queueOk === false) return `The owner of ${parentName} is a queue that is not set up to own ${ctx.childName} records.`;
      if (ctx.owner?.queueOk !== true) return `The owner of ${parentName} is a queue, and it could not be checked whether that queue may own ${ctx.childName} records (the read failed).`;
      return null;
    }
    const srcTo = item.from.referenceTo || [];
    if (!srcTo.every((o) => (d.referenceTo || []).includes(o))) {
      const object = ctx.objectOf?.(value);
      if (!object) return "It could not be checked what kind of record this value points to.";
      if (!(d.referenceTo || []).includes(object)) return `${parentName}'s value points to a kind of record (${object}) this field cannot point to.`;
    }
    if (item.kind === "owner") {
      if (ctx.owner?.active === false) return `The owner of ${parentName} is an inactive user, who cannot be made the owner of a record.`;
      if (ctx.owner?.active !== true) return `It could not be checked whether the owner of ${parentName} is an active user (the read failed).`;
    }
  }
  return null;
}

/** Step 2, with the parent record as read. Returns {offered: [item + {values, empty}], refused} (the refusals added to step 1's). */
export function judgeCandidates(candidates, parent, ctx) {
  const offered = [], refused = [...candidates.refused];
  for (const item of candidates.items) {
    let why, values;
    if (item.kind === "address") { values = sourceValues(item, parent); why = addressWhy(item, values, parent, ctx.parentName); }
    else if (item.kind === "location") {
      values = sourceValues(item, parent);
      const filled = values.filter((x) => x.value !== null).length;
      why = !filled ? `${item.from.label} is empty on ${ctx.parentName}.` : filled < values.length ? `${item.from.label} on ${ctx.parentName} holds only half a map position.` : null;
    } else { values = sourceValues(item, parent); why = fieldWhy(item, values[0].value, ctx); }
    const names = item.kind === "field" || item.kind === "owner" ? [item.to.name] : [item.to.name, ...item.parts.map((p) => p.dst.name)];
    if (why) refused.push({ label: item.kind === "field" || item.kind === "owner" ? shortLabel(item.to) : item.label, why, names, failed: /could not be checked/.test(why) }); // `failed`: a read did not answer
    else offered.push({ ...item, values, empty: values.every((x) => x.value === null) });
  }
  return { offered, refused };
}

/** The refusals grouped by their reason, in the order first seen: [[why, [labels]]]. */
export function groupRefused(refused) {
  const by = new Map();
  for (const r of refused) by.set(r.why, [...(by.get(r.why) || []), r.label]);
  return [...by];
}

/** Every child field a copy of this item looks at: the fields it sets, the text beside a code, and controlling fields. */
export function readNamesFor(item) {
  return [...new Set([...item.parts.flatMap((p) => [p.dst.name, p.dst.controllerName, p.dstText?.name]), ...item.legacy.flatMap((l) => [l.code.name, l.text.name])].filter(Boolean))];
}

/** What copying `item` would do to one row.
 *  `stored(name)`: what Salesforce has; `pending(name)`: the waiting change {value, fromCopy} or undefined (not fromCopy: the person typed it);
 *  `choices(field, controllerValue)`: the values a picklist may take for this row ([{value}]).
 *  Returns {status: "match"|"fill"|"replace"|"remove"|"skip", why, cells: [{field, value, label, drop, fromCopy, typed}]}. A cell with `drop`
 *  removes a waiting change (the row's stored value is already right); every other cell becomes a waiting change. `typed`: the cell replaces or
 *  removes a change the person typed. "remove": every cell is a `drop`, so nothing is filled. */
export function planRow(item, { stored, pending, choices, same }) {
  const held = (f) => { const p = pending(f.name); return p ? p.value : stored(f.name) ?? null; };
  const asText = (v) => (Array.isArray(v) ? v.join(";") : v);
  const lower = (v) => String(v).trim().toLowerCase();
  const skip = (why) => ({ status: "skip", why, cells: [] });
  const wanted = item.values.map((x) => ({ field: x.dst, value: x.value, label: x.code ? x.text : undefined, part: x }));

  // A waiting change typed by the person on the state or country TEXT would clash with the code.
  for (const l of item.legacy) {
    const p = pending(l.text.name), x = item.values.find((v) => v.role === l.role);
    if (p && !p.fromCopy) return skip(`you have a waiting change to ${l.text.label}, which would clash with the ${ROLE_WORDS[l.role]} code. Undo it first`);
    if (p && x.value !== null) wanted.push({ field: l.text, value: stored(l.text.name) ?? null, drop: true });
    // Text left over with no code. It is the STORED code that counts: emptying a stored code empties its text in Salesforce, so a waiting
    // "empty the code" (from an earlier copy, say) leaves nothing to do for the text.
    else if (x.value === null && isEmpty(stored(l.code.name)) && !isEmpty(held(l.text))) wanted.push({ field: l.text, value: null });
  }

  // Seen in a developer org: a save that sends a new country code and no state code EMPTIES the state, even when the code is valid in both
  // countries. A save sends only what changes, so a state code the row already has cannot travel with a new country.
  const state = item.values.find((x) => x.code && x.role === "State"), country = item.values.find((x) => x.code && x.role === "Country");
  if (state && country && state.value !== null && same(state.dst.type, stored(state.dst.name) ?? null, state.value) && !same(country.dst.type, stored(country.dst.name) ?? null, country.value)) {
    const label = country.dst.label;
    return skip(`its country would change while its state code (${state.value}) stays the same, and Salesforce empties the state when only the country is sent. Change ${label} on this row, save, then copy again (if the table has no ${label} column, add it first with "Add a column", saving any waiting changes before that: adding a column asks to discard them)`);
  }

  const cells = [];
  let replaces = false;
  for (const w of wanted) {
    const f = w.field, cur = held(f);
    if (same(f.type, asText(cur), asText(w.value))) continue;
    if ((f.type === "picklist" || f.type === "multipicklist") && !w.part?.code && !isEmpty(w.value)) {
      const ctl = f.controllerName ? held({ name: f.controllerName }) : null;
      if (f.controllerName && isEmpty(ctl)) return skip(`${f.label} depends on another field that is empty on this row`);
      const allowed = new Set((choices(f, ctl) || []).map((c) => c.value)), has = new Set(String(asText(cur) ?? "").split(";").filter(Boolean));
      const unfit = String(w.value).split(";").filter((v) => v && !allowed.has(v) && !(f.type === "multipicklist" && has.has(v)));
      if (unfit.length) return skip(`${f.label} does not allow "${unfit.join("\", \"")}" for this row's ${f.controllerName ? "record type and controlling value" : "record type"}`);
    }
    // A state or country written as text with no code (from before the picklists) is replaced by the new code's name, unless it already says that.
    const text = w.part?.code ? w.part.dstText : null;
    const otherText = !!text && !isEmpty(w.value) && isEmpty(stored(f.name)) && !isEmpty(held(text)) && lower(held(text)) !== lower(w.label);
    if (!isEmpty(cur) || otherText) replaces = true;
    const back = same(f.type, asText(stored(f.name) ?? null), asText(w.value)); // the stored value is already right: only the waiting change goes
    const p = pending(f.name);
    cells.push({ field: f, value: w.value, label: w.label, drop: back, fromCopy: true, typed: !!p && !p.fromCopy });
  }
  const status = !cells.length ? "match" : cells.every((c) => c.drop) ? "remove" : replaces ? "replace" : "fill";
  return { status, why: "", cells };
}

/** The counts over the ticked rows. `results`: [{id, name, status, why, ...}]. */
export function summarize(results) {
  const by = (s) => results.filter((r) => r.status === s);
  const fill = by("fill"), replace = by("replace"), remove = by("remove"), match = by("match"), skip = by("skip");
  const typed = [...fill, ...replace, ...remove].reduce((n, r) => n + (r.cells || []).filter((c) => c.typed).length, 0);
  return { ticked: results.length, fill, replace, remove, match, skip, typed, toFill: fill.length + replace.length };
}

const rows = (n) => `${n} row${n === 1 ? "" : "s"}`;
/** The lines that say what the copy would do, before it is done. */
export function previewLines(sum, { empty = false } = {}) {
  const n = sum.replace.length;
  const then = (count, what) => (count ? `: ${count === 1 ? "it" : "they"} will be ${what}.` : "."); // nothing "will be" done to no rows
  const out = [
    empty ? `${n} hold${n === 1 ? "s" : ""} a value that will be REMOVED.` : `${n} hold${n === 1 ? "s" : ""} something different${then(n, "replaced")}`,
  ];
  if (!empty) out.push(`${sum.fill.length} ${sum.fill.length === 1 ? "is" : "are"} empty or ha${sum.fill.length === 1 ? "s" : "ve"} gaps${then(sum.fill.length, "filled")}`);
  out.push(`${sum.match.length} already match${sum.match.length === 1 ? "es" : ""} (no change).`);
  const r = sum.remove.length;
  if (r) out.push(`${r} need${r === 1 ? "s" : ""} no filling: only a waiting change is removed, because Salesforce already holds what would be copied.`);
  if (sum.typed) out.push(`${sum.typed} change${sum.typed === 1 ? "" : "s"} you typed will be replaced or removed (listed below).`);
  if (sum.skip.length) out.push(`${sum.skip.length} will be skipped.`);
  return out;
}
export const fillButtonText = (sum, { empty = false, label = "" } = {}) => (!sum.toFill ? `Remove waiting changes in ${rows(sum.remove.length)}` : empty ? `Empty ${label} in ${rows(sum.toFill)}` : `Fill ${rows(sum.toFill)}`);
/** One change the person typed that a copy replaces or removes. `t`: {name, label, was, now, removed}. */
export const typedLine = (t) => `${t.name}, ${t.label}: your change to "${t.was}" ${t.removed ? `is removed (Salesforce already has "${t.now}")` : `is replaced by "${t.now}"`}`;
/** The sentences after a copy: "Filled X of Y ticked rows ...". A row where only a waiting change was removed is not counted as filled. */
export function filledSentences(sum, { what, parentName, typed = [] }) {
  const done = `Filled ${sum.toFill} of ${sum.ticked} ticked row${sum.ticked === 1 ? "" : "s"} from ${parentName} (${what})`;
  const out = [sum.toFill ? `${done}. Nothing is saved yet: check the marked cells, then press Review and save.` : `${done}: only waiting changes were removed. Nothing was sent to Salesforce.`];
  if (sum.remove.length) out.push(`In ${rows(sum.remove.length)} only a waiting change was removed, because Salesforce already holds what would be copied: ${sum.remove.map((r) => r.name).join("; ")}.`);
  if (typed.length) out.push(`${typed.length} change${typed.length === 1 ? "" : "s"} you typed ${typed.length === 1 ? "was" : "were"} replaced or removed. ${typed.map(typedLine).join("; ")}.`);
  if (sum.match.length) out.push(`${sum.match.length} already matched, so nothing changed there.`);
  if (sum.skip.length) out.push(`${sum.skip.length} of ${sum.ticked} skipped: ${sum.skip.map((r) => `${r.name} (${r.why})`).join("; ")}.`);
  return out;
}

/** The values of an address (or anything with parts) as one line: "1 Main St, Austin, Texas, 73301, United States". */
export function oneLine(values) {
  const got = values.filter((v) => !isEmpty(v)).map((v) => String(v).replace(/\s*[\r\n]+\s*/g, ", "));
  return got.length ? got.join(", ") : "(empty)";
}

// Copyright (c) 2026 Sean R Fulton. All rights reserved. No permission is granted to use, copy, modify,
// or distribute this software without written permission.

// "All fields of this record", changing a value (only with "Allow changes to Salesforce" on): the pure rules. No browser, no network.
// Which field may be changed and why not, what a person types for each kind of field and how it is checked and turned into the
// value that goes to planUpdate, the allowed picklist values, time zones, what changed since the page read, what a save did,
// and what Salesforce refused. Nothing here sends anything.
import { sameValue } from "../../shared/org-write.js";
import { formatDateTime, MASTER_RECORD_TYPE_ID } from "./record-fields-logic.js";

export const EDIT_OFF_NOTE = "Editing can be turned on in the extension's Settings (\"Allow changes to Salesforce\").";
export const SWITCHED_OFF_NOTE = "Changes to Salesforce were turned off in Settings, so editing was closed and the changes that were not saved were dropped. No save was running at that moment.";
export const SWITCHED_OFF_SAVING_NOTE = "Changes to Salesforce were turned off in Settings. A save that was already under way may still finish: its result is shown here when it ends. No more editing is possible.";
export const NOT_SENT_OFF_NOTE = "Changes to Salesforce were turned off in Settings just as you pressed Save, so nothing was sent. The changes that were not saved were dropped.";
export const OFF_AFTER_SAVE_NOTE = "Changes to Salesforce were turned off in Settings meanwhile, so there is no more editing and the changes that were not saved were dropped.";
export const SAVED_READING_NOTE = "Your change WAS saved. The record is being read again.";
export const REREAD_NOTE = "The record was read again while the preview was being made, so the preview was dropped. Review your changes again.";
export const TRIM_NOTE = "Spaces or line breaks at the start or end were removed, as Salesforce does.";
/** Every sentence the page writes only because the switch went off (a later switch-on clears these and nothing else). */
export const OFF_NOTES = [SWITCHED_OFF_NOTE, SWITCHED_OFF_SAVING_NOTE, NOT_SENT_OFF_NOTE];
/** The status after the switch went off with no save running. `status`: what is shown now; `lastSave`: the first sentence of the last save's result.
 *  The result of a save (also a refused or unknown one) stays, with the switched-off sentence after it; anything else is replaced by that sentence. "Your changes are kept below" is dropped from it: they are not kept any more. */
export const statusAfterSwitchOff = (status, lastSave) => (lastSave && status.includes(lastSave) ? [...status.filter((t) => !OFF_NOTES.includes(t) && t !== OFF_AFTER_SAVE_NOTE).map((t) => t.replace(/ ?Your changes are kept below(?:: correct them and review again)?\./, "")), SWITCHED_OFF_NOTE] : [SWITCHED_OFF_NOTE]);
/** A time of day for reading: "08:30" (seconds only when they are not zero), from "08:30:00.000Z". */
export const timeText = (s) => { const m = /^(\d\d):(\d\d)(?::(\d\d))?/.exec(String(s ?? "")); return m ? `${m[1]}:${m[2]}${+m[3] ? `:${m[3]}` : ""}` : String(s ?? ""); };
/** The labels of fields that were changed too, each with its API name in brackets when another field has the same label. */
export const labelsWithNames = (names, fields) => names.map((n) => { const f = fields.find((x) => x.name === n), l = f?.label || n; return f && fields.filter((x) => (x.label || x.name) === l).length > 1 ? `${l} (${n})` : l; });
export const ALTERED_NOTE = "Your changes were altered, so review them again.";
export const SAVED_NOT_READ_NOTE = "Your change WAS saved. The record could not be read again, so the values below are from before the save and may be out of date. Reload the Salesforce tab if you have been away a while, then press Refresh to see what Salesforce has now.";
/** Of the pending changes taken when the review began (`snapshot`: [{name, ...}]), the ones the plan really held. A save is judged by this, never by what is pending later. */
export function sentFromPlan(snapshot, plan) {
  const names = new Set((plan?.rows?.[0]?.fields || []).map((f) => f.field));
  return snapshot.filter((p) => names.has(p.name));
}
export const RT_NOT_CONSIDERED ="The record type could not be considered";
const SYSTEM = /^(CreatedById|CreatedDate|LastModifiedById|LastModifiedDate|SystemModstamp|IsDeleted|LastViewedDate|LastReferencedDate|LastActivityDate|MasterRecordId)$/;
const AUTOMATION_SKIP = /^(LastModifiedById|LastModifiedDate|SystemModstamp|LastViewedDate|LastReferencedDate|LastActivityDate)$/;
const CAN = new Set(["boolean", "string", "textarea", "email", "phone", "url", "int", "long", "double", "currency", "percent", "date", "datetime", "time", "picklist", "multipicklist", "reference", "combobox"]);
const NUMBERS = new Set(["int", "long", "double", "currency", "percent"]);
const MIN_DAY = "1700-01-01", MAX_DAY = "4000-12-31";

/** The names of fields that are the whole of other fields (an address, a name, a geolocation): their parts are changed, not them. */
export const compoundParents = (fields) => new Set(fields.map((f) => f.compoundFieldName).filter((n, i) => n && n !== fields[i].name));

/** Plain words for why a field cannot be changed here, or null when it may be. `isParent`: other fields are its parts. `returned`: Salesforce gave its value. */
export function whyNotEditable(f, { isParent = false, returned = true } = {}) {
  if (f.type === "base64") return "Files cannot be changed on this page.";
  if (f.type === "id") return "The record Id cannot be changed.";
  if (f.name === "RecordTypeId") return "The record type cannot be changed on this page.";
  if (f.type === "encryptedstring") return "Encrypted text cannot be changed on this page.";
  if (f.type === "textarea" && (f.htmlFormatted || f.extraTypeInfo === "richtextarea")) return "Rich text (HTML) cannot be changed on this page.";
  if (isParent || f.type === "address" || f.type === "location") return "Made of several parts: change the parts.";
  if (f.autoNumber) return "Filled in by Salesforce (auto number).";
  if (f.calculated) return f.calculatedFormula ? "A formula: Salesforce works out the value." : "Salesforce works out this value.";
  if (SYSTEM.test(f.name)) return "Filled in by Salesforce.";
  if (f.updateable !== true) return "You do not have permission to change it, or Salesforce does not allow it.";
  if (!CAN.has(f.type)) return "This page does not change this kind of field.";
  if (!returned) return "Salesforce did not return its value, so it is not known.";
  return null;
}

// ---------- long text: what is sent ----------
// A browser's box gives every line break back as \n, but a stored text can have \r\n, \n and a lone \r side by side (the API and imports allow it).
// What the person did not touch is sent back byte for byte: the typed lines are matched with the stored lines, and every kept line keeps the break
// it was stored with. Spaces and line breaks at the two ends are removed with .trim(): Salesforce does that itself (seen in a developer org on
// 2026-12-10: a long text area and a text field, created and updated through the REST API, kept no leading or trailing spaces, tabs or line
// breaks), so nothing is lost that Salesforce would keep.
export const BREAKS_NOTE = "Some line breaks in this text could not be kept as they were stored (they are too different to match line by line, or a lone carriage return cannot stay next to an empty line), so they were set to the kind before them. The text itself is as typed. Check it after saving.";
const LONG_DIFF_STEPS = 1500; // the line difference gives up after this many edits; the page then says so when it matters
const splitStored = (s) => {
  const lines = [], breaks = [], re = /\r\n|\n|\r/g;
  let from = 0, m;
  while ((m = re.exec(s))) { lines.push(s.slice(from, m.index)); breaks.push(m[0]); from = m.index + m[0].length; }
  lines.push(s.slice(from));
  return { lines, breaks };
};
/** The pairs [i, j] of equal items of two lists of whole numbers that make the longest common run set (Myers' difference), or null when more than `maxD` edits are needed. */
function matchLists(a, b, maxD = LONG_DIFF_STEPS) {
  const n = a.length, m = b.length;
  if (!n || !m) return [];
  const max = Math.min(n + m, maxD), off = max + 1, v = new Int32Array(2 * max + 3), rounds = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1, y = x - k;
      while (x < n && y < m && a[x] === b[y]) { x++; y++; }
      v[off + k] = x;
      if (x >= n && y >= m) found = d;
    }
    rounds.push(v.slice(off - d, off + d + 1));
  }
  if (found < 0) return null;
  const out = [];
  let x = n, y = m;
  for (let d = found; d > 0; d--) {
    const prev = rounds[d - 1], k = x - y, pk = k === -d || (k !== d && prev[k - 1 + d - 1] < prev[k + 1 + d - 1]) ? k + 1 : k - 1, px = prev[pk + d - 1], py = px - pk;
    const sx = pk === k + 1 ? px : px + 1, sy = pk === k + 1 ? py + 1 : py;
    while (x > sx && y > sy) { x--; y--; out.push([x, y]); }
    x = px; y = py;
  }
  while (x > 0 && y > 0) { x--; y--; out.push([x, y]); }
  return out.reverse();
}
/** The long text as it is sent, with what the page must tell: {text, uncertain}.
 *  `raw`: the box's text (any line breaks); `current`: the stored value. Ends are trimmed. Each typed line is matched with a stored line (the common
 *  beginning, the common end, and in between the lines both have, in the same order); a line that is kept keeps the break stored after it.
 *  Decisions: where lines were changed, added, removed or moved (a block of A stored and B typed lines with nothing in common), the typed lines
 *  take the breaks of the stored lines of the block one by one from its start (a changed word keeps its line's break); a line without a stored break
 *  (new, or the stored last line) takes the kind of the break before it, else the first kind after it, else \r\n. Equal lines in a row (many empty
 *  lines) are matched from the start and the end first, so only the lines in the middle of a change can be taken for one another.
 *  `uncertain`: the text is too different to match line by line AND has lines in common AND the stored breaks there are of more than one kind. */
export function sentLongTextPlan(raw, current) {
  const typed = String(raw ?? "").replace(/\r\n?/g, "\n").trim(), stored = current === null || current === undefined ? "" : String(current);
  if (typed === stored.replace(/\r\n?/g, "\n")) return { text: stored, uncertain: false }; // typed back to what it was
  const t = typed.split("\n"), { lines: s, breaks } = splitStored(stored), n = s.length, m = t.length;
  let p = 0;
  while (p < n && p < m && s[p] === t[p]) p++;
  let q = 0;
  while (q < n - p && q < m - p && s[n - 1 - q] === t[m - 1 - q]) q++;
  const from = new Int32Array(m).fill(-1); // for each typed line, the stored line it stands for
  const eq = new Uint8Array(m); // 1: the line is equal to its stored line (not only taking its place)
  for (let i = 0; i < p; i++) { from[i] = i; eq[i] = 1; }
  for (let i = 0; i < q; i++) { from[m - q + i] = n - q + i; eq[m - q + i] = 1; }
  const a0 = p, a1 = n - q, b0 = p, b1 = m - q; // the middle: stored lines [a0, a1), typed lines [b0, b1)
  let uncertain = false;
  if (a1 > a0 && b1 > b0) {
    const ids = new Map(), id = (x) => { let i = ids.get(x); if (i === undefined) ids.set(x, i = ids.size); return i; };
    const sa = Int32Array.from({ length: a1 - a0 }, (_, i) => id(s[a0 + i])), tb = Int32Array.from({ length: b1 - b0 }, (_, i) => id(t[b0 + i]));
    const pairs = matchLists(sa, tb);
    const gap = (i0, j0, i1, j1) => { for (let k = 0; k < Math.min(i1 - i0, j1 - j0); k++) from[b0 + j0 + k] = a0 + i0 + k; }; // positional, from the start of the block
    if (pairs) {
      let i = 0, j = 0;
      for (const [x, y] of pairs) { gap(i, j, x, y); from[b0 + y] = a0 + x; eq[b0 + y] = 1; i = x + 1; j = y + 1; }
      gap(i, j, a1 - a0, b1 - b0);
    } else {
      gap(0, 0, a1 - a0, b1 - b0);
      const mine = new Set(sa), shared = tb.some((x) => mine.has(x)), kinds = new Set(breaks.slice(a0, a1));
      uncertain = shared && kinds.size > 1;
    }
  }
  const kinds = [];
  for (let i = 0; i < m - 1; i++) kinds.push(from[i] >= 0 && from[i] < n - 1 ? breaks[from[i]] : null);
  const firstKnown = kinds.find((k) => k !== null) || "\r\n";
  let last = firstKnown;
  for (let i = 0; i < m - 1; i++) { if (kinds[i] === null) kinds[i] = last; else last = kinds[i]; }
  // A lone \r followed by an empty line and a \n would be read as ONE \r\n (one line less than typed): the break of the empty line becomes \r (the beginning is never touched; when that line was kept as stored, the page says so).
  for (let i = 0; i + 1 < m - 1; i++) {
    if (kinds[i] === "\r" && t[i + 1] === "" && kinds[i + 1] === "\n") { kinds[i + 1] = "\r"; if (eq[i + 1]) uncertain = true; }
  }
  let text = "";
  for (let i = 0; i < m; i++) text += t[i] + (i < m - 1 ? kinds[i] : "");
  return { text, uncertain };
}
/** The long text as it is sent (see sentLongTextPlan). */
export const sentLongText = (raw, current) => sentLongTextPlan(raw, current).text;
/** Under the box of a long text: how many characters are sent (a \r\n counts as two), and the hint about line breaks when near or over the limit. */
export function longTextCount(f, raw, current) {
  const { text: sent, uncertain } = sentLongTextPlan(raw, current), n = sent.length, two = sent.includes("\r\n"), near = f.length > 0 && n >= f.length * 0.9;
  const typed = String(raw ?? "").replace(/\r\n?/g, "\n");
  return {
    n, over: f.length > 0 && n > f.length, uncertain,
    text: [f.length > 0 ? `${n.toLocaleString("en-US")} of ${f.length.toLocaleString("en-US")} characters.` : "", two && near ? "Each line break counts as two characters." : "", typed !== typed.trim() ? "Spaces or line breaks at the start or end will be removed, as Salesforce does." : "", uncertain ? BREAKS_NOTE : ""].filter(Boolean).join(" "),
  };
}

/** Which input a field gets. */
export function inputKind(f) {
  const t = f.type;
  if (["boolean", "date", "datetime", "time", "picklist", "multipicklist", "email", "phone", "url"].includes(t)) return t;
  if (NUMBERS.has(t)) return "number";
  return t === "reference" ? "lookup" : t === "textarea" ? "longtext" : "text";
}

// ---------- time zones ----------
export const browserZone = () => new Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
const pad = (n, w = 2) => String(n).padStart(w, "0");
function wallParts(ms, timeZone) {
  const o = {};
  for (const p of new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(ms)) o[p.type] = p.value;
  return o;
}
/** How many ms the zone is ahead of UTC at this moment. */
export function offsetAt(ms, timeZone) {
  const o = wallParts(ms, timeZone);
  return Date.UTC(+o.year, +o.month - 1, +o.day, +o.hour % 24, +o.minute, +o.second) - Math.floor(ms / 1000) * 1000;
}
/** The wall clock text ("2026-03-29T12:00:00") a moment has in the zone. */
export function instantToWall(ms, timeZone) {
  const o = wallParts(ms, timeZone);
  return `${o.year}-${o.month}-${o.day}T${pad(+o.hour % 24)}:${o.minute}:${o.second}`;
}
/** The moment a wall clock text ("2026-03-29T12:00" or with seconds) means in the zone.
 *  {ms} or {ms, twice: true} (the clock shows it twice when it goes back: the first one is used) or {gap: true} (the clock skips it). */
export function wallToInstant(text, timeZone) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(String(text).trim());
  if (!m || +m[2] < 1 || +m[2] > 12 || +m[3] < 1 || +m[4] > 23 || +m[5] > 59 || +(m[6] || 0) > 59) return { bad: true };
  const wall = Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0));
  if (new Date(wall).getUTCDate() !== +m[3]) return { bad: true }; // 31 February
  const cands = [...new Set([wall - offsetAt(wall - 864e5, timeZone), wall - offsetAt(wall + 864e5, timeZone)])].filter((c) => wall - c === offsetAt(c, timeZone));
  if (!cands.length) return { gap: true };
  return cands.length > 1 ? { ms: Math.min(...cands), twice: true } : { ms: cands[0] };
}
/** "Europe/Berlin, CET, UTC+01:00" for a moment. */
export function zoneLabel(ms, timeZone) {
  const short = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "short" }).formatToParts(ms).find((p) => p.type === "timeZoneName")?.value || "";
  const off = offsetAt(ms, timeZone) / 60000, a = Math.abs(off);
  return [timeZone, short, `UTC${off < 0 ? "-" : "+"}${pad(Math.floor(a / 60))}:${pad(a % 60)}`].filter(Boolean).join(", ");
}

// ---------- picklists ----------
const bit = (b64, i) => { try { const s = atob(b64 || ""); return i >= 0 && (i >> 3) < s.length && (s.charCodeAt(i >> 3) & (0x80 >> (i & 7))) !== 0; } catch { return false; } };
const ctlText = (v) => (v === null || v === undefined || v === "" ? "" : String(v));

/** The record type to ask the UI API about: the record's own, or the master one when it has none. */
export const recordTypeFor = (record) => (typeof record?.RecordTypeId === "string" && record.RecordTypeId ? record.RecordTypeId : MASTER_RECORD_TYPE_ID);

/** The values a picklist may take now. `ui`: the UI API's answer for the record type ({values, controllerValues}) or null when it could not be read.
 *  `controllerValue`: the controlling field's value as it will be after this change. Returns {choices: [{value, label}], source, needs}
 *  (`needs`: the label of the controlling field when a dependent picklist has no controlling value yet). */
export function picklistChoices(f, { ui = null, fieldsByName = new Map(), controllerValue = null } = {}) {
  const dependent = !!f.controllerName, ctl = dependent ? fieldsByName.get(f.controllerName) : null, c = ctlText(controllerValue);
  const pick = (list, source) => ({ choices: list.map((v) => ({ value: v.value, label: v.label || v.value })), source });
  if (dependent && c === "") return { choices: [], source: ui ? "ui" : "describe", needs: ctl?.label || f.controllerName };
  if (ui && Array.isArray(ui.values)) {
    if (!dependent) return pick(ui.values, "ui");
    const idx = ui.controllerValues?.[c];
    return pick(Number.isInteger(idx) ? ui.values.filter((v) => Array.isArray(v.validFor) && v.validFor.includes(idx)) : [], "ui");
  }
  const active = (f.picklistValues || []).filter((v) => v.active !== false);
  if (!dependent) return pick(active, "describe");
  const idx = !ctl ? -1 : ctl.type === "boolean" ? (c === "true" ? 1 : 0) : (ctl.picklistValues || []).findIndex((v) => v.value === c);
  return pick(active.filter((v) => bit(v.validFor, idx)), "describe");
}
export const DESCRIBE_NOTE = `${RT_NOT_CONSIDERED}: Salesforce did not say which values this record's record type allows, so every active value of the field is shown (for a dependent picklist, only those that fit its controlling field).`;

/** The labels for a stored picklist or multi-select value ("A;B"): label (or the value itself when the list does not know it). */
export function picklistLabels(f, value) {
  const label = (v) => (f.picklistValues || []).find((p) => p.value === v)?.label || v;
  return String(value ?? "").split(";").filter(Boolean).map(label);
}

/** A stored picklist value as a person reads it: its label, and the stored code in brackets when the two differ. */
const labelWithCode = (f, v) => { const label = (f?.picklistValues || []).find((p) => p.value === v)?.label; return label && label !== v ? `${label} (${v})` : v; };

/** The dependent fields whose value no longer fits once the pending controlling fields change.
 *  `choicesFor(dependentField, controllerValue)` gives the allowed [{value}] (or null when unknown). Returns plain sentences. */
export function dependentWarnings({ pending, fields, record, choicesFor }) {
  const out = [];
  for (const d of fields) {
    if (!d.controllerName || !pending.has(d.controllerName)) continue;
    const ctlNew = pending.get(d.controllerName).value;
    const mine = pending.has(d.name) ? pending.get(d.name).value : record[d.name];
    const held = Array.isArray(mine) ? mine : ctlText(mine).split(";").filter(Boolean);
    if (!held.length) continue;
    const allowed = choicesFor(d, ctlNew);
    if (!allowed) continue;
    const misfit = held.filter((v) => !allowed.some((a) => a.value === v));
    const ctl = fields.find((x) => x.name === d.controllerName);
    if (misfit.length) out.push(`${d.label} holds ${misfit.map((v) => `"${labelWithCode(d, v)}"`).join(", ")}, which does not fit ${ctl?.label || d.controllerName} = ${ctlText(ctlNew) ? labelWithCode(ctl, ctlText(ctlNew)) : "(empty)"}. Change ${d.label} too.`);
  }
  return out;
}

// ---------- what the person types ----------
const emptyWhy = (f) => (f.nillable === false ? `${f.label} needs a value.` : `Type a value, or use "Make empty" to clear ${f.label}.`);
const realDay = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s); if (!m) return false; const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])); return d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3]; };

/** A number as typed (digits and one dot), checked against the field's decimals and size. {ok, value} (the text, never rounded) or {ok:false, why}. */
export function readNumber(f, text) {
  const s = String(text ?? "").trim();
  if (s === "") return { ok: false, why: emptyWhy(f) };
  const m = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(s);
  if (!m) return { ok: false, why: `${f.label} needs a plain number such as 1234.5: digits and one dot, no commas, spaces or letters.` };
  const frac = (m[3] || "").replace(/0+$/, ""), whole = m[2].replace(/^0+(?=\d)/, "");
  const scale = f.type === "int" || f.type === "long" ? 0 : Number.isInteger(f.scale) && f.precision > 0 ? f.scale : null;
  if (scale !== null && frac.length > scale) return { ok: false, why: `${f.label} allows ${scale ? `${scale} decimal place${scale === 1 ? "" : "s"}` : "a whole number only"}. This page never rounds a value.` };
  if (f.precision > 0 && scale !== null && (whole === "0" ? 0 : whole.length) > f.precision - scale) return { ok: false, why: `${f.label} allows ${f.precision - scale} digits before the decimal point.` };
  if (whole.length + frac.length > 15) return { ok: false, why: `${f.label} has more digits than this page can send exactly.` };
  return { ok: true, value: s.replace(/^\+/, "") };
}
/** How a field's number rule reads under the input. */
export function numberHint(f) {
  const scale = f.type === "int" || f.type === "long" ? 0 : Number.isInteger(f.scale) && f.precision > 0 ? f.scale : null;
  return `A plain number${scale === 0 ? ", whole" : scale ? `, up to ${scale} decimal place${scale === 1 ? "" : "s"}` : ""}${f.type === "percent" ? " (without the % sign)" : ""}.`;
}

/** Checks what the person gave for a field and turns it into the value for planUpdate.
 *  `raw`: text from the input (a list of values for a multi-select; {id, name, objectLabel} for a checked lookup).
 *  ctx: {timeZone, locale, choices (picklists), current (the stored value), many (a lookup may point to several objects)}.
 *  Returns {ok, value, display, stored, note} or {ok:false, why}. */
export function readInput(f, raw, ctx = {}) {
  const bad = (why) => ({ ok: false, why });
  const good = (value, display, stored = "", note = "") => ({ ok: true, value, display, stored: stored === display ? "" : stored, note });
  const kind = inputKind(f);
  const text = typeof raw === "string" ? raw.trim() : raw;
  if (kind === "boolean") return text === "true" ? good(true, "Yes") : text === "false" ? good(false, "No") : bad("Choose Yes or No.");
  if (kind === "multipicklist") {
    const list = Array.isArray(raw) ? raw : [];
    if (!list.length) return bad(emptyWhy(f));
    const now = new Set(ctlText(ctx.current).split(";").filter(Boolean));
    const unfit = list.filter((v) => !(ctx.choices || []).some((c) => c.value === v) && !now.has(v));
    if (unfit.length) return bad(`${f.label} does not allow ${unfit.map((v) => `"${v}"`).join(", ")} for this record.`);
    const labelOf = (v) => (ctx.choices || []).find((c) => c.value === v)?.label || picklistLabels(f, v)[0];
    return good(list, list.map(labelOf).join("; "), list.join(";"));
  }
  if (kind === "picklist") {
    if (text === "" || text === undefined) return bad(emptyWhy(f));
    const hit = (ctx.choices || []).find((c) => c.value === text);
    if (!hit && text !== ctlText(ctx.current)) return bad(`${f.label} does not allow "${text}" for this record.`);
    return good(text, hit?.label || picklistLabels(f, text)[0], text);
  }
  if (kind === "lookup") {
    if (!raw || typeof raw !== "object" || typeof raw.id !== "string") return bad("Paste a record Id or the address of a record, then check it.");
    return good(raw.id, ctx.many && raw.objectLabel ? `${raw.name} (${raw.objectLabel})` : String(raw.name), raw.id);
  }
  if (typeof text !== "string" || text === "") return bad(emptyWhy(f));
  if (kind === "number") { const n = readNumber(f, text); return n.ok ? good(n.value, n.value) : n; }
  if (kind === "date") {
    if (!realDay(text)) return bad(`${f.label} needs a real date.`);
    return text < MIN_DAY || text > MAX_DAY ? bad(`${f.label} needs a date between ${MIN_DAY} and ${MAX_DAY}.`) : good(text, text);
  }
  if (kind === "time") {
    const m = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(text);
    return m && +m[1] < 24 && +m[2] < 60 && +(m[3] || 0) < 60 ? good(`${m[1]}:${m[2]}:${m[3] || "00"}`, timeText(text), `${m[1]}:${m[2]}:${m[3] || "00"}`) : bad(`${f.label} needs a time such as 14:30.`);
  }
  if (kind === "datetime") {
    const zone = ctx.timeZone || browserZone(), w = wallToInstant(text, zone);
    if (w.bad) return bad(`${f.label} needs a real date and time.`);
    if (w.gap) return bad(`That time does not exist on that day in ${zone}: the clocks skip it. Pick another time.`);
    const iso = new Date(w.ms).toISOString();
    if (iso.slice(0, 10) < MIN_DAY || iso.slice(0, 10) > MAX_DAY) return bad(`${f.label} needs a date between ${MIN_DAY} and ${MAX_DAY}.`);
    return good(iso, formatDateTime(iso, ctx.locale, zone), iso, w.twice ? "This time happens twice that day (the clocks go back). The first one is used." : "");
  }
  const long = kind === "longtext" && typeof raw === "string";
  const plan = long ? sentLongTextPlan(raw, ctx.current) : null, s = long ? plan.text : typeof raw === "string" ? raw.trim() : "";
  const shown = long ? s.replace(/\r\n?/g, "\n") : s; // what a person reads: the line breaks as the box has them
  if (f.length > 0 && s.length > f.length) return bad(`${f.label} allows ${f.length.toLocaleString("en-US")} characters, and this has ${s.length.toLocaleString("en-US")}. This page never shortens text.`);
  if (kind === "email" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) return bad(`${f.label} needs an email address such as name@example.com.`);
  if (kind === "url" && /\s/.test(s)) return bad(`${f.label} needs an address without spaces.`);
  const trimmed = typeof raw === "string" && (long ? raw.replace(/\r\n?/g, "\n") !== shown : raw !== s);
  return good(s, shown, "", [trimmed ? TRIM_NOTE : "", plan?.uncertain ? BREAKS_NOTE : ""].filter(Boolean).join(" "));
}

/** What the input starts with, from the stored value. */
export function initialInput(f, stored, ctx = {}) {
  const kind = inputKind(f);
  if (stored === null || stored === undefined) return kind === "multipicklist" ? [] : kind === "boolean" ? "false" : "";
  if (kind === "boolean") return stored === true || stored === "true" ? "true" : "false";
  if (kind === "multipicklist") return String(stored).split(";").filter(Boolean);
  if (kind === "datetime") { const ms = Date.parse(String(stored).replace(/([+-]\d\d)(\d\d)$/, "$1:$2")); return Number.isNaN(ms) ? "" : instantToWall(ms, ctx.timeZone || browserZone()); }
  if (kind === "time") return timeText(stored);
  return kind === "longtext" ? String(stored).replace(/\r\n?/g, "\n") : String(stored); // the box keeps \n; the stored kind of line break is put back when sending
}

/** A pending change as one line: "Phone: 555 -> 777". */
export const pendingLine = (p, oldText) => `${p.label}: ${oldText} → ${p.display}${p.stored ? ` (${p.stored})` : ""}`;

// ---------- before and after a save ----------
/** The fields of a preview whose old value is not what the page read: someone (or automation) changed them since. */
export function changedSinceRead(plan, record) {
  return plan.rows.flatMap((r) => r.fields).filter((x) => !sameValue(x.type, record[x.field], x.old)).map((x) => ({ field: x.field, label: x.label, page: x.old === null ? "" : String(record[x.field] ?? ""), now: x.oldText }));
}
export const changedSinceText = (list) => (list.length ? `Changed in Salesforce since this page read it: ${list.map((x) => `${x.label} (this page showed "${x.page || "(empty)"}", Salesforce has "${x.now || "(empty)"}")`).join("; ")}. The preview below uses what Salesforce has now.` : "");

const differs = (type, a, b) => (typeof a === "object" && a !== null) || (typeof b === "object" && b !== null) ? JSON.stringify(a) !== JSON.stringify(b) : !sameValue(type, a, b);
/** After a save and a new read. `sent`: [{name, type, value}]. Returns {typed: Map(name -> "same" | "different"), automation: [field names]}
 *  (automation: other fields that are not what they were before the save, apart from the stamps). */
export function afterSave(sent, before, after, fields) {
  const typed = new Map(sent.map((s) => [s.name, sameValue(s.type, after[s.name], Array.isArray(s.value) ? s.value.join(";") : s.value) ? "same" : "different"]));
  const automation = fields.filter((f) => !typed.has(f.name) && !AUTOMATION_SKIP.test(f.name) && f.name in before && f.name in after && differs(f.type, before[f.name], after[f.name])).map((f) => f.name);
  return { typed, automation };
}

/** What Salesforce said about one record's result row: {general: [sentences], byField: Map(field API name -> [sentences])}.
 *  Each sentence is our plain words followed by Salesforce's own message. */
export function refusalWords(row) {
  const general = [], byField = new Map();
  if (!row || row.status === "saved") return { general, byField };
  if (!row.errors?.length) { general.push(row.reason || "Salesforce did not save this."); return { general, byField }; }
  for (const e of row.errors) {
    const line = [e.words, e.message ? `Salesforce says: ${e.message}` : ""].filter(Boolean).join(" ");
    if (!e.fields?.length) general.push(line);
    for (const n of e.fields || []) byField.set(n, [...(byField.get(n) || []), line]);
  }
  return { general, byField };
}

/** Whether a lookup field may point at this object: {ok} or {ok:false, why}. `labelOf` gives an object's label. */
export function lookupObjectOk(f, objectName, labelOf = (n) => n) {
  const to = f.referenceTo || [];
  if (to.includes(objectName)) return { ok: true };
  return { ok: false, why: `${f.label} can only point to ${to.map(labelOf).join(" or ") || "another kind of record"}, not to this kind of record: ${labelOf(objectName)}.` };
}
